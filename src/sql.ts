import { batchFromRows, binary, defineTableFunction, utf8, type VgiFunction, type VgiSchema } from "@query-farm/vgi";
import type { CalendarInput } from "./engine.ts";
import { objectTags } from "./meta.ts";
import { type Cursor, emptyCursor, pageStore, type SqlRow, type StoredRow } from "./spool.ts";
export const INPUTS = [
  { name: "path", type: utf8(), doc: "Worker-local path to an ICS file. NULL yields NULL scalars or no rows." },
  { name: "content", type: binary(), doc: "Raw UTF-8 ICS document bytes. NULL yields NULL scalars or no rows." },
];
export function batch(rows: SqlRow[], schema: VgiSchema) {
  const timestamps = schema.fields.filter((f) => f.type.typeId === 10).map((f) => f.name);
  for (const row of rows)
    for (const key of timestamps) if (typeof row[key] === "number") row[key] = BigInt(row[key]) * 1000n;
  return batchFromRows(rows, schema);
}
export function* stored(rows: Iterable<object>, parent = 0): Generator<StoredRow> {
  for (const row of rows) yield { row: { ...row } as SqlRow, parent };
}
function resultColumns(schema: VgiSchema): string {
  return JSON.stringify(
    schema.fields.map((f) => ({
      name: f.name,
      type:
        (
          {
            2: "INTEGER",
            3: "DOUBLE",
            4: "BLOB",
            5: "VARCHAR",
            6: "BOOLEAN",
            10: "TIMESTAMP WITH TIME ZONE",
            12: "VARCHAR[]",
          } as Record<number, string>
        )[f.type.typeId] ?? "VARCHAR",
      description: f.metadata.get("comment"),
    })),
  );
}
export interface Docs {
  name: string;
  title: string;
  description: string;
  category: "events" | "todos" | "metadata";
  sql: string;
  expected: unknown[][];
  detail?: string;
}
export function metadata(docs: Docs, schema?: VgiSchema) {
  const inputs =
    docs.name === "ical_calendar"
      ? ""
      : docs.name === "ical_diff"
        ? "Two overloads accept either two `VARCHAR` worker-local file paths or two `BLOB` snapshots. The examples use the `BLOB` overload."
        : "Two alternative overloads accept `path VARCHAR` (a worker-local file) or `content BLOB` (raw ICS bytes). Pass one feed argument, not both path and content. The examples use the `BLOB` overload; cast inline ICS text to `BLOB`. File access occurs on the worker host, including over HTTP.";
  const columns = schema
    ? `Output columns: ${schema.fields.map((f) => `${f.name}: ${f.metadata.get("comment")?.replace(/\b(INTEGER|DATE)\b/g, "`$1`")}`).join(" ")}`
    : "";
  const detail = [docs.description, docs.detail, inputs, columns].filter(Boolean).join("\n\n");
  return {
    ...objectTags({
      title: docs.title,
      category: docs.category,
      keywords: `icalendar, calendar, ${docs.category}, ${docs.name}`,
      docLlm: detail,
      docMd: `## ${docs.name}\n\n${detail}`,
    }),
    ...(schema ? { "vgi.result_columns_schema": resultColumns(schema) } : {}),
    "vgi.executable_examples": JSON.stringify([
      { sql: docs.sql, description: docs.description, expected_result: docs.expected },
    ]),
  };
}

export function table(docs: Docs, schema: VgiSchema, rows: (input: CalendarInput) => Iterable<object>): VgiFunction[] {
  return INPUTS.map((input) =>
    defineTableFunction<Record<string, CalendarInput>, Cursor>({
      name: docs.name,
      description: `${docs.description} Reads ${input.name === "path" ? "a worker-local file" : "supplied document bytes"}.`,
      args: { [input.name]: input.type },
      argDocs: { [input.name]: input.doc },
      onBind: () => ({ outputSchema: schema }),
      initialState: emptyCursor,
      process: (params, state, out) => {
        const store = pageStore();
        if (!state.id)
          Object.assign(
            state,
            store.write(params.initResponse.execution_id, stored(rows(params.args[input.name] ?? null))),
          );
        if (state.next >= state.total) {
          store.drop(state);
          out.finish();
          return;
        }
        const page = store.read(state);
        state.next++;
        out.emit(batch(page.rows, schema));
      },
      tags: metadata(docs, schema),
      examples: [{ sql: docs.sql, description: docs.description }],
    }),
  );
}
