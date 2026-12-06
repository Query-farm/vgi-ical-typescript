import { field, type VgiDataType, type VgiField } from "@query-farm/vgi";
import { FEATURE_TASKS } from "./feature-tasks.ts";

export const CATALOG_NAME = "ical";
export const VERSION = "0.1.1";
export const SOURCE_URL = "https://github.com/Query-farm/vgi-ical-typescript";
export const CATALOG_COMMENT = "Parse iCalendar feeds into events, to-dos and calendar metadata for SQL analysis.";
export const CATALOG_DOC_LLM =
  "An iCalendar parser powered by ICAL.js and Luxon, using vgi-typescript. " +
  "Start with ical.main.example_calendars to browse sample feeds. " +
  "Read event and to-do records from files or document bytes, correlate feed columns with their source rows, inspect diagnostics, or expand recurrences within a bounded window. " +
  "Readers accept worker-local paths or `BLOB` document bytes; cast ICS text to `BLOB`. No network or credentials are needed. " +
  "Explore attendee details, nested properties, reminder definitions and published free/busy periods; compare feed snapshots or aggregate SQL event objects into calendar bytes. " +
  "Availability functions require a calendar timezone and include overlapping intervals. Null feeds give null scalar results or no table rows. Raw readers fail softly on unreadable feeds; availability and snapshot comparisons reject unreadable documents. " +
  "Timestamps are UTC `TIMESTAMPTZ`. All-day dates use midnight UTC; floating times use the worker's local zone (TZ). " +
  "Embedded VTIMEZONE definitions take precedence over IANA and Outlook timezone names. Unknown zones yield NULL timestamps in raw readers and errors in recurrence expansion. " +
  "Raw readers preserve component records, RRULE and explicit DTEND; occurrence expansion computes durations and applies exceptions. " +
  "Metadata scalars count components without converting event rows; detailed inspection reports field warnings. " +
  "This is a parser, not a strict RFC validator; parser-specific acceptance may differ from iCal4j.";
export const CATALOG_DOC_MD =
  `# iCalendar for SQL\n\n${CATALOG_DOC_LLM}\n\n` +
  "Use event self-joins to find overlapping meetings, join events with due to-dos, or audit a directory with read_blob and the scalar helpers. " +
  "The format is [iCalendar (RFC 5545)](https://www.rfc-editor.org/rfc/rfc5545), parsed by [ICAL.js](https://github.com/kewisch/ical.js).";
export const SCHEMA_COMMENT = "Calendar event and to-do readers, scalar feed metadata and built-in example calendars.";
export const SCHEMA_CATEGORIES = [
  { name: "events", title: "Events", description: "VEVENT records and meeting analysis." },
  { name: "todos", title: "To-dos", description: "VTODO records and due-date analysis." },
  { name: "metadata", title: "Calendar metadata", description: "Feed validation, names, counts and examples." },
] as const;
type Category = (typeof SCHEMA_CATEGORIES)[number]["name"];
export function objectTags(opts: {
  title: string;
  category: Category;
  keywords: string;
  docLlm: string;
  docMd: string;
}): Record<string, string> {
  return {
    "vgi.title": opts.title,
    "vgi.category": opts.category,
    "vgi.keywords": JSON.stringify(opts.keywords.split(",").map((word) => word.trim())),
    "vgi.doc_llm": opts.docLlm,
    "vgi.doc_md": opts.docMd,
    domain: "calendar",
    topic: "icalendar",
  };
}
export function column(name: string, type: VgiDataType, comment: string, nullable = true): VgiField {
  return field(name, type, nullable, new Map([["comment", comment]]));
}
export const AGENT_TEST_TASKS = [
  ...FEATURE_TASKS,
  {
    name: "audit_feeds",
    prompt:
      "Audit the built-in example calendars: return name, validity, parsed calendar name and parsed event count, ordered by name. Name the output columns name, valid, calendar, events, in that order.",
  },
  {
    name: "event_titles",
    prompt:
      "Using the documented Team Calendar BLOB example, list event summaries and locations ordered by summary. Name the output columns summary, location, in that order.",
  },
  {
    name: "open_todos",
    prompt:
      "Using the documented Team Calendar BLOB example, list summaries and percent_complete of to-dos not yet completed, ordered by summary. Name the output columns summary, percent_complete, in that order.",
  },
  {
    name: "inspect_feeds",
    prompt:
      "Inspect the example calendars in one parsing pass per feed. Return source name, parsed event count, to-do count and diagnostic count, ordered by source name. Name the output columns name, event_count, todo_count, diagnostic_count, in that order.",
  },
  {
    name: "explain_bad_feed",
    prompt:
      "Explain why the document bytes 'garbage' cannot be read as a calendar. Return diagnostic severity and code, ordered by both. Name the output columns severity, code, in that order.",
  },
  {
    name: "events_by_source",
    prompt:
      "Parse the feed column of all example calendars and return each source name with its event count, ordered by source name. Name the output columns name, event_count, in that order.",
  },
  {
    name: "todos_by_source",
    prompt:
      "Parse the feed column of all example calendars and return each source name with its to-do count, ordered by source name. Name the output columns name, todo_count, in that order.",
  },
  {
    name: "january_occurrences",
    prompt:
      "Using the documented Team Calendar BLOB example, expand event starts from January 15, 2024 inclusive to January 30 exclusive, both midnight UTC. Return summary and start time in epoch microseconds, ordered by start time and summary. Name the output columns summary, start_us, in that order.",
  },
];
export const CATALOG_TAGS: Record<string, string> = {
  "vgi.title": "iCalendar",
  "vgi.subtitle": "Parse events, to-dos and calendar metadata with TypeScript.",
  "vgi.doc_llm": CATALOG_DOC_LLM,
  "vgi.doc_md": CATALOG_DOC_MD,
  "vgi.source_url": SOURCE_URL,
  "vgi.icon_url": "https://query.farm/media-kit/products/vgi/vgi-logo.png",
  "vgi.license": "MIT",
  "vgi.author": "Query.Farm",
  "vgi.copyright": "Copyright 2026 Query Farm LLC",
  "vgi.keywords": JSON.stringify(["icalendar", "ics", "events", "todos", "calendar", "typescript"]),
  "vgi.support_contact": `${SOURCE_URL}/issues`,
  "vgi.support_policy_url": `${SOURCE_URL}#support`,
  "vgi.agent_test_tasks": JSON.stringify(AGENT_TEST_TASKS),
};
export const SCHEMA_TAGS = {
  "vgi.title": "iCalendar Functions",
  domain: "calendar",
  topic: "icalendar",
  "vgi.keywords": JSON.stringify(["icalendar", "ics", "events", "todos", "metadata"]),
  "vgi.doc_llm": CATALOG_DOC_LLM,
  "vgi.doc_md": CATALOG_DOC_MD,
  "vgi.categories": JSON.stringify(SCHEMA_CATEGORIES),
};
