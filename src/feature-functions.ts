import {
  defineRowTransformFunction,
  defineTableFunction,
  int32,
  iterRows,
  moreOutputMetadata,
  type OutputCollector,
  parentRowsMetadata,
  timestampMicros,
  utf8,
  type VgiDataType,
  type VgiFunction,
  type VgiSchema,
} from "@query-farm/vgi";
import { availableSlots, busyPeriods, calendarZone, freebusy } from "./availability.ts";
import {
  ALARM_SCHEMA,
  ATTENDEE_SCHEMA,
  AVAILABLE_SCHEMA,
  BUSY_SCHEMA,
  DIFF_SCHEMA,
  FREEBUSY_SCHEMA,
  PROPERTY_SCHEMA,
} from "./detail-schemas.ts";
import { alarms, attendees, diff, properties } from "./details.ts";
import type { CalendarInput } from "./engine.ts";
import { blobSql, END_SQL, FEATURES_FEED, FEATURES_SQL, START_SQL } from "./feature-samples.ts";
import { occurrences, validateWindow } from "./occurrences.ts";
import { OCCURRENCE_SCHEMA } from "./schemas.ts";
import { type Cursor, emptyCursor, pageStore } from "./spool.ts";
import { batch, type Docs, INPUTS, metadata, stored, table } from "./sql.ts";

const WINDOW_TYPES = { window_start: timestampMicros("UTC"), window_end: timestampMicros("UTC") };
const LIMIT_TYPES = { max_occurrences: int32, max_steps: int32 };
const LIMIT_DEFAULTS = { max_occurrences: 10000, max_steps: 100000 };
const LIMIT_CONSTRAINTS = { max_occurrences: { ge: 1, le: 100000 }, max_steps: { ge: 1, le: 1000000 } };
const WINDOW_DOCS = {
  window_start: "Inclusive lower window bound.",
  window_end: "Exclusive upper window bound; the window must satisfy the documented span limit.",
  max_occurrences: "Output limit per feed; exhaustion raises an error.",
  max_steps: "Work limit per feed, including generated candidates before the window.",
};
function options(args: Record<string, unknown>) {
  return {
    start: args.window_start == null ? NaN : Number(args.window_start) / 1000,
    end: args.window_end == null ? NaN : Number(args.window_end) / 1000,
    maxOccurrences: args.max_occurrences as number,
    maxSteps: args.max_steps as number,
  };
}
function emitPage(state: Cursor, schema: VgiSchema, out: OutputCollector): void {
  if (state.next >= state.total) {
    pageStore().drop(state);
    out.finish();
    return;
  }
  const page = pageStore().read(state);
  state.next++;
  out.emit(batch(page.rows, schema));
}
function argumentTable(
  docs: Docs,
  schema: VgiSchema,
  args: Record<string, VgiDataType>,
  argDocs: Record<string, string>,
  rows: (args: Record<string, unknown>) => Iterable<object>,
  bounded = false,
  slots = false,
): VgiFunction {
  return defineTableFunction<Record<string, unknown>, Cursor>({
    name: docs.name,
    description: docs.description,
    args,
    argDocs,
    argDefaults: bounded ? { ...LIMIT_DEFAULTS, ...(slots ? { min_minutes: 30 } : {}) } : {},
    argConstraints: bounded ? { ...LIMIT_CONSTRAINTS, ...(slots ? { min_minutes: { ge: 1, le: 5270400 } } : {}) } : {},
    onBind: ({ args }) => {
      if (bounded) {
        validateWindow(options(args));
        calendarZone(args.calendar_timezone as string);
      }
      return { outputSchema: schema };
    },
    initialState: emptyCursor,
    process: (params, state, out) => {
      if (!state.id)
        Object.assign(state, pageStore().write(params.initResponse.execution_id, stored(rows(params.args))));
      emitPage(state, schema, out);
    },
    tags: metadata(docs, schema),
    examples: [{ sql: docs.sql, description: docs.description }],
  });
}
export const FEATURE_DOCS: Docs[] = [
  {
    name: "ical_properties",
    title: "Calendar properties",
    category: "metadata",
    description:
      "Read decoded properties and parameters from every component, including custom fields and nested alarms.",
    detail:
      "Component paths and property indexes preserve source positions. Values and parameters are JSON text. A null or unreadable feed gives no rows; dates in values_json retain their original local representation and parameters.",
    sql: `SELECT uid, property, values_json FROM ical.main.ical_properties(${FEATURES_SQL}) WHERE property = 'X-PROJECT' ORDER BY component_path, property_index`,
    expected: [["demo", "X-PROJECT", '["Calendar"]']],
  },
  {
    name: "ical_attendees",
    title: "Calendar attendees",
    category: "events",
    description: "Read participant addresses, names, response status, roles, resource types and delegation details.",
    detail:
      "Includes attendees on nested components; component_path distinguishes alarm recipients from event participants. RFC defaults are applied to omitted role, status, user type and RSVP. A null or unreadable feed gives no rows.",
    sql: `SELECT common_name, participation_status, user_type, rsvp FROM ical.main.ical_attendees(${FEATURES_SQL}) ORDER BY common_name`,
    expected: [
      ["Alice Example", "ACCEPTED", "INDIVIDUAL", false],
      ["Room A", "NEEDS-ACTION", "ROOM", true],
    ],
  },
  {
    name: "ical_alarms",
    title: "Calendar reminders",
    category: "events",
    description: "Read alarm actions, relative or absolute triggers, repeat settings, recipients and attachments.",
    detail:
      "One row per VALARM; owner UID and recurrence identifier link it to an event or to-do. Relative triggers remain signed RFC durations; RELATED defaults to START. Absolute triggers are UTC instants. Repetitions are additional firings after the original alarm. This reader exposes definitions without expanding reminder times. A null or unreadable feed gives no rows.",
    sql: `SELECT uid, action, trigger_duration, related, repeat_count FROM ical.main.ical_alarms(${FEATURES_SQL}) ORDER BY component_path`,
    expected: [["demo", "DISPLAY", "-PT15M", "START", 2]],
  },
  {
    name: "ical_freebusy",
    title: "Published free and busy periods",
    category: "events",
    description: "Read published VFREEBUSY periods, including their free or busy classification and owner.",
    detail:
      "One row per period with UTC date-times; duration-valued ends are resolved. FREE periods are included. Invalid periods raise an error; a null or unreadable document gives no rows.",
    sql: `SELECT uid, busy_type, epoch_us(dtstart) FROM ical.main.ical_freebusy(${FEATURES_SQL}) ORDER BY dtstart, uid`,
    expected: [["busy", "BUSY-UNAVAILABLE", 1704106800000000]],
  },
  {
    name: "ical_diff",
    title: "Calendar changes",
    category: "metadata",
    description:
      "Compare two feed snapshots and report added, removed and changed components with field-level differences.",
    detail:
      "Matches component type, UID (TZID for timezones) and typed RECURRENCE-ID. Folding, line endings, property order and parameter order are ignored. Property values, timezone parameters and revisions remain significant. Added and removed components produce one row; changes produce one row per property, with nested components represented as values. Ambiguous duplicate identities, missing identifiers or unreadable documents raise errors. A null input produces no rows. Both arguments must have the same input type.",
    sql: `SELECT uid, change, property FROM ical.main.ical_diff(${FEATURES_SQL}, ${blobSql(FEATURES_FEED.replace("SUMMARY:Planning", "SUMMARY:Updated planning"))}) ORDER BY component, uid, property`,
    expected: [["demo", "changed", "SUMMARY"]],
  },
  {
    name: "ical_occurrence_rows",
    title: "Occurrences from feed columns",
    category: "events",
    description:
      "Expand columns of calendar feeds and window bounds into occurrences while preserving source-row association.",
    detail:
      "Use correlated lateral joins to retain source columns. Window bounds may vary per input row; they select start instants inclusively at the lower bound and exclusively at the upper. Recurrence semantics match the single-feed occurrence reader. Each feed has independent max_occurrences and max_steps budgets; windows span at most 3660 days. A null feed gives no rows; null or invalid window bounds raise an error.",
    sql: `SELECT f.id, count(*) FROM (VALUES (1, ${FEATURES_SQL}), (2, ${FEATURES_SQL})) f(id, feed), LATERAL ical.main.ical_occurrence_rows(f.feed, ${START_SQL}, ${END_SQL}) o GROUP BY f.id ORDER BY f.id`,
    expected: [
      [1, 1],
      [2, 1],
    ],
  },
  {
    name: "ical_busy_periods",
    title: "Blocking calendar intervals",
    category: "events",
    description:
      "Derive blocking intervals from recurring events and published free/busy periods within a timezone-aware window.",
    detail:
      "Includes events that started before the lower bound and still overlap it. Intervals are clipped to the window and remain separate for conflict analysis. Cancelled and transparent events and FREE periods do not block time; tentative events block as BUSY-TENTATIVE. calendar_timezone is required for floating and all-day values. Empty valid calendars have no busy intervals; unreadable documents raise an error and a null input gives no rows. Recurrence limits apply per feed; windows span at most 3660 days.",
    sql: `SELECT source, busy_type, epoch_us(dtstart) FROM ical.main.ical_busy_periods(${FEATURES_SQL}, ${START_SQL}, ${END_SQL}, 'UTC') ORDER BY dtstart, source`,
    expected: [
      ["VEVENT", "BUSY", 1704099600000000],
      ["VFREEBUSY", "BUSY-UNAVAILABLE", 1704106800000000],
    ],
  },
  {
    name: "ical_available_slots",
    title: "Available calendar intervals",
    category: "events",
    description: "Find maximal available intervals after merging all blocking periods in a bounded calendar window.",
    detail:
      "All busy types block, including tentative intervals. Overlapping and adjacent busy intervals are merged. min_minutes filters maximal gaps; it defaults to 30. Business hours are expressed through the supplied window. calendar_timezone is required for all-day and floating events. An empty valid calendar makes the whole window available; null feeds give no rows and unreadable feeds raise errors. Recurrence limits apply per feed; windows span at most 3660 days.",
    sql: `SELECT epoch_us(dtstart), duration_minutes FROM ical.main.ical_available_slots(${FEATURES_SQL}, ${START_SQL}, ${END_SQL}, 'UTC') ORDER BY dtstart`,
    expected: [
      [1704096000000000, 60],
      [1704103200000000, 60],
      [1704110400000000, 60],
    ],
  },
];
function doc(name: string): Docs {
  const value = FEATURE_DOCS.find((d) => d.name === name);
  if (!value) throw new Error(name);
  return value;
}

const transforms = INPUTS.map((input) => {
  const docs = doc("ical_occurrence_rows");
  const emit = (_params: unknown, state: Cursor, out: OutputCollector) => {
    const page = state.next < state.total ? pageStore().read(state) : { rows: [], parents: [] };
    state.next++;
    out.emit(
      batch(page.rows, OCCURRENCE_SCHEMA),
      moreOutputMetadata(state.next < state.total, parentRowsMetadata(page.parents, page.rows.length)),
    );
  };
  return defineRowTransformFunction<Record<string, unknown>, Cursor>({
    name: docs.name,
    description: `${docs.description} Reads ${input.name === "path" ? "paths" : "document bytes"}.`,
    args: { [input.name]: input.type, ...WINDOW_TYPES },
    namedArgs: LIMIT_TYPES,
    argDefaults: LIMIT_DEFAULTS,
    argConstraints: LIMIT_CONSTRAINTS,
    argDocs: { [input.name]: input.doc, ...WINDOW_DOCS },
    inputRowsPerCall: 16,
    onBind: () => ({ outputSchema: OCCURRENCE_SCHEMA }),
    initialState: emptyCursor,
    process: (params, inputBatch, out, state) => {
      const store = pageStore();
      if (state.id) store.drop(state);
      function* rows() {
        let index = 0;
        const names = inputBatch.schema.fields.map((field) => field.name);
        for (const row of iterRows(inputBatch)) {
          yield* stored(
            occurrences(
              (row[names[0] ?? ""] as CalendarInput) ?? null,
              options({ ...params.args, window_start: row[names[1] ?? ""], window_end: row[names[2] ?? ""] }),
            ),
            index++,
          );
        }
      }
      Object.assign(state, store.write(params.initResponse.execution_id, rows()));
      emit(params, state, out);
    },
    resume: emit,
    tags: metadata(docs, OCCURRENCE_SCHEMA),
    examples: [{ sql: docs.sql, description: docs.description }],
  });
});
export const FEATURE_FUNCTIONS: VgiFunction[] = [
  ...table(doc("ical_properties"), PROPERTY_SCHEMA, properties),
  ...table(doc("ical_attendees"), ATTENDEE_SCHEMA, attendees),
  ...table(doc("ical_alarms"), ALARM_SCHEMA, alarms),
  ...table(doc("ical_freebusy"), FREEBUSY_SCHEMA, freebusy),
  ...transforms,
  ...INPUTS.flatMap((input) => [
    argumentTable(
      {
        ...doc("ical_diff"),
        description: `${doc("ical_diff").description} Reads ${input.name === "path" ? "file paths" : "document bytes"}.`,
      },
      DIFF_SCHEMA,
      { before_feed: input.type, after_feed: input.type },
      { before_feed: `Earlier snapshot. ${input.doc}`, after_feed: `Later snapshot. ${input.doc}` },
      (a) => diff(a.before_feed as CalendarInput, a.after_feed as CalendarInput),
    ),
    ...[false, true].map((slots) => {
      const docs = doc(slots ? "ical_available_slots" : "ical_busy_periods");
      return argumentTable(
        {
          ...docs,
          description: `${docs.description} Reads ${input.name === "path" ? "a file path" : "document bytes"}.`,
        },
        slots ? AVAILABLE_SCHEMA : BUSY_SCHEMA,
        {
          [input.name]: input.type,
          ...WINDOW_TYPES,
          calendar_timezone: utf8(),
          ...LIMIT_TYPES,
          ...(slots ? { min_minutes: int32 } : {}),
        },
        {
          [input.name]: input.doc,
          ...WINDOW_DOCS,
          calendar_timezone: "IANA or Outlook timezone for all-day dates and floating times.",
          ...(slots ? { min_minutes: "Minimum available interval length in minutes." } : {}),
        },
        (args) =>
          slots
            ? availableSlots(
                args[input.name] as CalendarInput,
                options(args),
                args.calendar_timezone as string,
                args.min_minutes as number,
              )
            : busyPeriods(args[input.name] as CalendarInput, options(args), args.calendar_timezone as string),
        true,
        slots,
      );
    }),
  ]),
];
