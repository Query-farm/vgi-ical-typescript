/**
 * Assemble the functions into the catalog DuckDB attaches.
 *
 * To add a function: extend `functions.ts` and register it in CALENDAR_FUNCTIONS.
 */

import type { CatalogDescriptor, VgiFunction } from "@query-farm/vgi";
import { exampleCalendars } from "./examples.ts";
import { calendarAggregate } from "./export.ts";
import { FEATURE_FUNCTIONS } from "./feature-functions.ts";
import { CALENDAR_FUNCTIONS } from "./functions.ts";
import { CATALOG_COMMENT, CATALOG_NAME, CATALOG_TAGS, SCHEMA_COMMENT, SCHEMA_TAGS, SOURCE_URL } from "./meta.ts";

export const FUNCTIONS: VgiFunction[] = [...CALENDAR_FUNCTIONS, ...FEATURE_FUNCTIONS, calendarAggregate];

interface Example {
  description: string;
  sql: string;
}

/**
 * Publish each function's examples as `vgi.example_queries` (with descriptions).
 *
 * Overloads share one SQL name, so their examples are merged per name.
 * Returns every example, for the schema-level list.
 */
function stampExampleQueries(functions: VgiFunction[]): Example[] {
  const byName = new Map<string, Example[]>();
  for (const fn of functions) {
    const bucket = byName.get(fn.meta.name) ?? [];
    byName.set(fn.meta.name, bucket);
    for (const ex of fn.meta.examples ?? []) {
      if (!bucket.some((e) => e.sql === ex.sql)) bucket.push({ description: ex.description, sql: ex.sql });
    }
  }
  for (const fn of functions) {
    fn.meta.tags = { ...fn.meta.tags, "vgi.example_queries": JSON.stringify(byName.get(fn.meta.name)) };
  }
  return [...byName.values()].flat();
}

const ALL_EXAMPLES = stampExampleQueries(FUNCTIONS);
// Keep schema discovery concise; every function retains its complete examples.
const SCHEMA_EXAMPLES = ALL_EXAMPLES.filter((example) =>
  /ical_inspect\(|ical_occurrence_rows\(|ical_available_slots\(|ical_calendar\(/.test(example.sql),
);

export const CATALOG: CatalogDescriptor = {
  name: CATALOG_NAME,
  comment: CATALOG_COMMENT,
  sourceUrl: SOURCE_URL,
  tags: CATALOG_TAGS,
  schemas: [
    {
      path: ["main"],
      comment: SCHEMA_COMMENT,
      functions: FUNCTIONS,
      views: [exampleCalendars],
      tags: { ...SCHEMA_TAGS, "vgi.example_queries": JSON.stringify(SCHEMA_EXAMPLES) },
    },
  ],
};
