import {
  bool,
  defineRowTransformFunction,
  defineScalarFunction,
  defineTableFunction,
  field,
  int32,
  list,
  moreOutputMetadata,
  type OutputCollector,
  parentRowsMetadata,
  type RowTransformProcessParams,
  struct,
  timestampMicros,
  utf8,
  type VgiDataType,
  type VgiFunction,
  type VgiSchema,
} from "@query-farm/vgi";
import {
  type CalendarInfo,
  type CalendarInput,
  calendarRows,
  inspectCalendar,
  type RowKind,
  readCalendar,
} from "./engine.ts";
import { DEFAULT_MAX_OCCURRENCES, DEFAULT_MAX_STEPS, occurrences, validateWindow } from "./occurrences.ts";
import { SAMPLE_BLOB_SQL } from "./samples.ts";
import { DIAGNOSTIC_SCHEMA, EVENT_SCHEMA, OCCURRENCE_SCHEMA, TODO_SCHEMA } from "./schemas.ts";
import { BATCH_ROWS, type Cursor, emptyCursor, pageStore, type StoredRow } from "./spool.ts";
import { batch, type Docs, INPUTS, metadata, stored, table } from "./sql.ts";

export { BATCH_ROWS };

function parseRows(input: CalendarInput, kind: RowKind) {
  return calendarRows(readCalendar(input), kind);
}
function scalar(
  docs: Docs,
  returns: VgiDataType,
  value: (info: CalendarInfo) => unknown,
  inspect = false,
): VgiFunction[] {
  return INPUTS.map((input) =>
    defineScalarFunction({
      name: docs.name,
      description: `${docs.description} Reads ${input.name === "path" ? "a worker-local file" : "supplied document bytes"}.`,
      params: { [input.name]: input.type },
      argDocs: { [input.name]: input.doc },
      returns,
      compute: (batch) =>
        Array.from((batch.getChildAt(0) ?? []) as Iterable<CalendarInput>, (input) =>
          input == null ? null : value(inspect ? inspectCalendar(input) : readCalendar(input).info),
        ),
      tags: metadata(docs),
      examples: [{ sql: docs.sql, description: docs.description }],
    }),
  );
}
const EVENT_DOC: Docs = {
  name: "ical_events",
  title: "Calendar events",
  category: "events",
  description: "Parse one feed into one row per VEVENT, including UTC times and attendees.",
  sql: `SELECT summary, location FROM ical.main.ical_events(${SAMPLE_BLOB_SQL}) ORDER BY summary`,
  expected: [["Sprint Planning", "Conference Room A"]],
};
const TODO_DOC: Docs = {
  name: "ical_todos",
  title: "Calendar to-dos",
  category: "todos",
  description: "Parse one feed into one row per VTODO, including due time, status and completion.",
  sql: `SELECT summary, percent_complete FROM ical.main.ical_todos(${SAMPLE_BLOB_SQL}) WHERE status IS DISTINCT FROM 'COMPLETED' ORDER BY summary`,
  expected: [["Write release notes", 40]],
};
const DIAGNOSTIC_DOC: Docs = {
  name: "ical_diagnostics",
  title: "Calendar diagnostics",
  category: "metadata",
  description: "Report unreadable documents, invalid properties and unknown timezones with structured diagnostic rows.",
  detail:
    "An empty result means no diagnostics; a null argument produces no rows. Validity remains a parseability check: a parseable document may have warnings. Each row identifies the component UID, property, severity, code and reason.",
  sql: "SELECT severity, code FROM ical.main.ical_diagnostics('garbage'::BLOB) ORDER BY severity, code",
  expected: [["error", "parse_error"]],
};
const INSPECT_TYPE = struct([
  field("valid", bool),
  field("calendar_name", utf8()),
  field("event_count", int32),
  field("todo_count", int32),
  field("error", utf8()),
  field("diagnostics", list(field("item", struct(DIAGNOSTIC_SCHEMA.fields)))),
]);

function rowTransforms(kind: RowKind, schema: VgiSchema): VgiFunction[] {
  const name = kind === "events" ? "ical_event_rows" : "ical_todo_rows";
  const docs: Docs = {
    name,
    title: kind === "events" ? "Events from feed columns" : "To-dos from feed columns",
    category: kind,
    description: `Parse a column of calendar feeds into ${kind}, preserving source-row association in correlated joins.`,
    detail:
      "Use a correlated lateral join to project source columns alongside parsed fields, as in the executable example. Each input row may produce zero or many output rows. A left lateral join retains sources with no rows. Output continues in bounded batches.",
    sql: `SELECT f.name, count(*) AS rows FROM ical.main.example_calendars f, LATERAL ical.main.${name}(f.feed::BLOB) r GROUP BY f.name ORDER BY f.name`,
    expected: [
      ["ops_calendar", kind === "events" ? 2 : 1],
      ["team_calendar", 1],
    ],
  };
  const emit = (_params: RowTransformProcessParams, state: Cursor, out: OutputCollector) => {
    const page = state.next < state.total ? pageStore().read(state) : { rows: [], parents: [] };
    state.next++;
    out.emit(
      batch(page.rows, schema),
      moreOutputMetadata(state.next < state.total, parentRowsMetadata(page.parents, page.rows.length)),
    );
  };
  return INPUTS.map((input) =>
    defineRowTransformFunction<Record<string, never>, Cursor>({
      name,
      description: `${docs.description} Reads ${input.name === "path" ? "paths" : "document bytes"}.`,
      args: { [input.name]: input.type },
      argDocs: { [input.name]: input.doc },
      inputRowsPerCall: 16,
      onBind: () => ({ outputSchema: schema }),
      initialState: emptyCursor,
      process: (params, inputBatch, out, state) => {
        const store = pageStore();
        if (state.id) store.drop(state);
        function* allRows(): Generator<StoredRow> {
          const column = inputBatch.getChildAt(0);
          for (let i = 0; i < inputBatch.numRows; i++)
            yield* stored(parseRows((column?.get(i) as CalendarInput) ?? null, kind), i);
        }
        Object.assign(state, store.write(params.initResponse.execution_id, allRows()));
        emit(params, state, out);
      },
      resume: emit,
      tags: metadata(docs, schema),
      examples: [{ sql: docs.sql, description: docs.description }],
    }),
  );
}

interface OccurrenceArgs {
  [name: string]: CalendarInput | number | bigint;
  window_start: number | bigint;
  window_end: number | bigint;
  max_occurrences: number;
  max_steps: number;
}
function windowOptions(args: OccurrenceArgs) {
  return {
    start: args.window_start == null ? NaN : Number(args.window_start) / 1000,
    end: args.window_end == null ? NaN : Number(args.window_end) / 1000,
    maxOccurrences: args.max_occurrences,
    maxSteps: args.max_steps,
  };
}
function occurrenceFunctions(): VgiFunction[] {
  const docs: Docs = {
    name: "ical_occurrences",
    title: "Calendar occurrences",
    category: "events",
    description:
      "Expand recurring events into a bounded window of occurrence start instants, applying exclusions, overrides and cancellations.",
    detail:
      "window_start is inclusive and window_end exclusive, both UTC instants. Windows may span at most 3660 days. max_occurrences defaults to 10000 (maximum 100000); max_steps defaults to 100000 (maximum 1000000), including candidates before the window. Budget exhaustion raises an error without returning a partial series. RRULE/RDATE/EXDATE and RECURRENCE-ID overrides are supported, including RANGE=THISANDFUTURE and RDATE periods. Highest SEQUENCE wins for duplicate revisions. Unknown zones or invalid recurrence dates raise an error. Invalid documents and NULL feeds produce no rows. DTEND is computed from explicit end, duration, or RFC defaults. recurrence_id identifies the original slot, is_override marks exceptions. Work deadline checks run between library iterator steps.",
    sql: `SELECT summary, epoch_us(dtstart) AS start_us FROM ical.main.ical_occurrences(${SAMPLE_BLOB_SQL}, TIMESTAMPTZ '2024-01-15 00:00:00+00', TIMESTAMPTZ '2024-01-30 00:00:00+00') ORDER BY dtstart, summary`,
    expected: [
      ["Sprint Planning", 1705311000000000],
      ["Sprint Planning", 1705915800000000],
      ["Sprint Planning", 1706520600000000],
    ],
  };
  return INPUTS.map((input) =>
    defineTableFunction<OccurrenceArgs, Cursor>({
      name: docs.name,
      description: `${docs.description} Reads ${input.name === "path" ? "a worker-local file" : "supplied document bytes"}.`,
      args: {
        [input.name]: input.type,
        window_start: timestampMicros("UTC"),
        window_end: timestampMicros("UTC"),
        max_occurrences: int32,
        max_steps: int32,
      },
      argDefaults: { max_occurrences: DEFAULT_MAX_OCCURRENCES, max_steps: DEFAULT_MAX_STEPS },
      argConstraints: { max_occurrences: { ge: 1, le: 100_000 }, max_steps: { ge: 1, le: 1_000_000 } },
      argDocs: {
        [input.name]: input.doc,
        window_start: "Inclusive lower bound on occurrence start instants.",
        window_end:
          "Exclusive upper bound on occurrence start instants; the window must satisfy the documented span limit.",
        max_occurrences: "Maximum output occurrences; exceeding it fails the query.",
        max_steps:
          "Maximum expansion candidates across the feed, including before the window; exceeding it fails the query.",
      },
      onBind: ({ args }) => {
        validateWindow(windowOptions(args));
        return { outputSchema: OCCURRENCE_SCHEMA };
      },
      initialState: emptyCursor,
      process: (params, state, out) => {
        const store = pageStore();
        if (!state.id)
          Object.assign(
            state,
            store.write(
              params.initResponse.execution_id,
              stored(occurrences((params.args[input.name] as CalendarInput) ?? null, windowOptions(params.args))),
            ),
          );
        if (state.next >= state.total) {
          store.drop(state);
          out.finish();
          return;
        }
        const page = store.read(state);
        state.next++;
        out.emit(batch(page.rows, OCCURRENCE_SCHEMA));
      },
      tags: metadata(docs, OCCURRENCE_SCHEMA),
      examples: [{ sql: docs.sql, description: docs.description }],
    }),
  );
}

export const CALENDAR_FUNCTIONS: VgiFunction[] = [
  ...table(EVENT_DOC, EVENT_SCHEMA, (input) => parseRows(input, "events")),
  ...table(TODO_DOC, TODO_SCHEMA, (input) => parseRows(input, "todos")),
  ...scalar(
    {
      name: "ical_calendar_name",
      title: "Calendar name",
      category: "metadata",
      description: "Return X-WR-CALNAME, falling back to PRODID; NULL for unreadable feeds.",
      sql: `SELECT ical.main.ical_calendar_name(${SAMPLE_BLOB_SQL})`,
      expected: [["Team Calendar"]],
    },
    utf8(),
    (info) => info.calendar_name,
  ),
  ...scalar(
    {
      name: "ical_event_count",
      title: "Calendar event count",
      category: "metadata",
      description: "Count VEVENT components without expanding recurrence; zero for unreadable feeds.",
      sql: `SELECT ical.main.ical_event_count(${SAMPLE_BLOB_SQL})`,
      expected: [[1]],
    },
    int32,
    (info) => info.event_count,
  ),
  ...scalar(
    {
      name: "is_valid_ical",
      title: "Calendar validity",
      category: "metadata",
      description: "True if the document parses as an iCalendar feed; false for unreadable or malformed feeds.",
      detail:
        "Returns `BOOLEAN`, or NULL for a NULL argument. Byte input must be valid UTF-8 and contain exactly one complete VCALENDAR with balanced component boundaries; empty bytes, invalid UTF-8, truncated or mismatched components and ICAL.js parse errors return false. The path overload also returns false for file-read failures. True means structural parseability, not full RFC 5545 compliance: individual date fields can still be invalid. Use ical_inspect for field diagnostics. Parsing buffers the complete feed and imposes no input byte limit.",
      sql: `SELECT ical.main.is_valid_ical(${SAMPLE_BLOB_SQL}) AS valid, ical.main.is_valid_ical('not a calendar'::BLOB) AS malformed, ical.main.is_valid_ical(NULL::BLOB) AS missing`,
      expected: [[true, false, null]],
    },
    bool,
    (info) => info.valid,
  ),
  ...scalar(
    {
      name: "ical_inspect",
      title: "Calendar inspection",
      category: "metadata",
      description:
        "Inspect one feed in one parse, returning validity, name, event and to-do counts, error and structured diagnostics.",
      detail:
        "Returns `STRUCT(valid BOOLEAN, calendar_name VARCHAR, event_count INTEGER, todo_count INTEGER, error VARCHAR, diagnostics STRUCT(component VARCHAR, uid VARCHAR, property VARCHAR, severity VARCHAR, code VARCHAR, reason VARCHAR)[])`. A null argument returns null. Unreadable or malformed documents return valid=false, null name, zero counts, an error message and an error diagnostic. Valid documents have error=NULL; warnings identify fields that row conversion would lose. Counts count parsed components, not expanded occurrences. An empty diagnostics list means no detected problems.",
      sql: `SELECT info.calendar_name, info.event_count, info.todo_count, len(info.diagnostics) FROM (SELECT ical.main.ical_inspect(${SAMPLE_BLOB_SQL}) AS info)`,
      expected: [["Team Calendar", 1, 1, 0]],
    },
    INSPECT_TYPE,
    (info) => info,
    true,
  ),
  ...table(DIAGNOSTIC_DOC, DIAGNOSTIC_SCHEMA, (input) => (input == null ? [] : inspectCalendar(input).diagnostics)),
  ...rowTransforms("events", EVENT_SCHEMA),
  ...rowTransforms("todos", TODO_SCHEMA),
  ...occurrenceFunctions(),
];
