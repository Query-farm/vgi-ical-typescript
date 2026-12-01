/** Reconstruct the original all-JSON-pages continuation strategy with the same
 * parser, schema and SDK as the current worker, to isolate the paging change.
 */
import { batchFromRows, defineTableFunction, utf8 } from "@query-farm/vgi";
import { serve } from "../src/cli.ts";
import { parseCalendar } from "../src/engine.ts";
import { EVENT_SCHEMA } from "../src/schemas.ts";
import { BATCH_ROWS, type SqlRow } from "../src/spool.ts";

const legacy = defineTableFunction<{ path: string }, { loaded: boolean; pages: string[]; next: number }>({
  name: "ical_events",
  description: "Benchmark baseline: complete result retained in continuation state.",
  args: { path: utf8() },
  onBind: () => ({ outputSchema: EVENT_SCHEMA }),
  initialState: () => ({ loaded: false, pages: [], next: 0 }),
  process: (params, state, out) => {
    if (!state.loaded) {
      const rows = parseCalendar(params.args.path).events;
      for (let i = 0; i < rows.length; i += BATCH_ROWS) state.pages.push(JSON.stringify(rows.slice(i, i + BATCH_ROWS)));
      state.loaded = true;
    }
    const page = state.pages[state.next++];
    if (!page) return out.finish();
    const rows = JSON.parse(page) as SqlRow[];
    for (const row of rows)
      for (const key of ["dtstart", "dtend", "created", "last_modified"])
        if (typeof row[key] === "number") row[key] = BigInt(row[key]) * 1000n;
    out.emit(batchFromRows(rows, EVENT_SCHEMA));
  },
});
serve(
  { name: "ical", schemas: [{ path: ["main"], functions: [legacy] }] },
  { version: "benchmark", doc: "Original paging strategy benchmark" },
);
