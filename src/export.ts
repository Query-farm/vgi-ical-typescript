import { batchFromColumns, binary, defineAggregate, utf8 } from "@query-farm/vgi";
import ICAL from "ical.js";
import { DateTime } from "luxon";
import { canonical } from "./details.ts";
import { propertyText, readCalendar, timestamp } from "./engine.ts";
import { type Docs, metadata } from "./sql.ts";

const MAX_EVENTS = 10000;
const MAX_BYTES = 16 * 1024 * 1024;
const FIELDS = new Set([
  "uid",
  "dtstart",
  "dtend",
  "dtstamp",
  "all_day",
  "summary",
  "description",
  "location",
  "status",
  "organizer",
  "attendees",
  "categories",
  "url",
  "sequence",
  "rrule",
  "rdate",
  "exdate",
  "recurrence_id",
  "duration",
  "transparency",
  "created",
  "last_modified",
  "tzid",
  "timezone_definition",
]);
export interface ExportState {
  events: string[];
  bytes: number;
}
export function exportState(): ExportState {
  return { events: [], bytes: 0 };
}
function string(value: unknown, name: string, required = false): string | null {
  if (value == null && !required) return null;
  if (typeof value !== "string" || (required && !value.trim())) throw new Error(`${name} must be a nonempty string`);
  if (value.includes("\0")) throw new Error(`${name} must not contain NUL`);
  return value;
}
function safeToken(value: string, name: string): string {
  if (/[\r\n\0]/.test(value)) throw new Error(`${name} must not contain line breaks or NUL`);
  return value;
}
function dateProperty(name: string, value: unknown, date: boolean, tzid: string | null): ICAL.Property {
  const original = (string(value, name, true) as string).replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T");
  const source = original.includes("T") ? original.replace(/([+-]\d{2})$/, "$1:00") : original;
  const parsed = DateTime.fromISO(source, { zone: "UTC", setZone: true });
  if (!parsed.isValid || parsed.millisecond !== 0)
    throw new Error(`${name} must be a valid ISO date/time at whole-second precision`);
  if (date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(source)) throw new Error(`${name} must be YYYY-MM-DD for an all-day event`);
    return new ICAL.Property([name, {}, "date", source]);
  }
  if (!source.includes("T")) throw new Error(`${name} must include a time`);
  if (tzid) {
    if (/(Z|[+-]\d{2}:?\d{2})$/i.test(source))
      throw new Error(`${name} with tzid must be local time without an offset`);
    return new ICAL.Property([name, { tzid }, "date-time", parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss")]);
  }
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(source))
    throw new Error(`${name} needs an explicit UTC offset, or tzid with timezone_definition`);
  return new ICAL.Property([name, {}, "date-time", parsed.toUTC().toFormat("yyyy-MM-dd'T'HH:mm:ss'Z'")]);
}
export function exportEvent(input: string): string {
  const data: unknown = JSON.parse(input);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("event_json must be a JSON object");
  const row = data as Record<string, unknown>;
  for (const key of Object.keys(row)) if (!FIELDS.has(key)) throw new Error(`Unsupported export field: ${key}`);
  const uid = safeToken(string(row.uid, "uid", true) as string, "uid");
  if (row.all_day != null && typeof row.all_day !== "boolean") throw new Error("all_day must be boolean");
  const allDay = row.all_day === true;
  const tzid = string(row.tzid, "tzid");
  if (tzid) safeToken(tzid, "tzid");
  if (tzid && allDay) throw new Error("All-day dates must not specify tzid");
  const calendar = new ICAL.Component("vcalendar");
  calendar.addPropertyWithValue("version", "2.0");
  calendar.addPropertyWithValue("prodid", "-//Query Farm//vgi-ical-typescript//EN");
  if (tzid) {
    const definition = string(row.timezone_definition, "timezone_definition", true) as string;
    const zone = ICAL.Component.fromString(definition);
    if (
      zone.name !== "vtimezone" ||
      propertyText(zone, "tzid") !== tzid ||
      !zone.getAllSubcomponents().some((c) => c.name === "standard" || c.name === "daylight")
    )
      throw new Error("timezone_definition must contain one matching VTIMEZONE with observances");
    calendar.addSubcomponent(zone);
  } else if (row.timezone_definition != null) throw new Error("timezone_definition requires tzid");
  const event = new ICAL.Component("vevent");
  calendar.addSubcomponent(event);
  event.addPropertyWithValue("uid", uid);
  event.addProperty(dateProperty("dtstart", row.dtstart, allDay, tzid));
  event.addProperty(dateProperty("dtstamp", row.dtstamp, false, null));
  if (row.dtend != null && row.duration != null) throw new Error("Specify only one of dtend or duration");
  if (row.dtend != null) event.addProperty(dateProperty("dtend", row.dtend, allDay, tzid));
  if (row.recurrence_id != null) event.addProperty(dateProperty("recurrence-id", row.recurrence_id, allDay, tzid));
  for (const [field, property] of [
    ["created", "created"],
    ["last_modified", "last-modified"],
  ] as const)
    if (row[field] != null) event.addProperty(dateProperty(property, row[field], false, null));
  for (const name of ["summary", "description", "location", "status", "organizer", "url"] as const) {
    const value = string(row[name], name);
    if (name === "status" && value != null && !["CONFIRMED", "TENTATIVE", "CANCELLED"].includes(value))
      throw new Error("status must be CONFIRMED, TENTATIVE or CANCELLED");
    if (value != null)
      event.addPropertyWithValue(name, ["organizer", "url", "status"].includes(name) ? safeToken(value, name) : value);
  }
  if (row.transparency != null) {
    if (row.transparency !== "OPAQUE" && row.transparency !== "TRANSPARENT")
      throw new Error("transparency must be OPAQUE or TRANSPARENT");
    event.addPropertyWithValue("transp", row.transparency);
  }
  if (row.sequence != null) {
    if (!Number.isInteger(row.sequence) || Number(row.sequence) < 0 || Number(row.sequence) > 2147483647)
      throw new Error("sequence must be a nonnegative signed 32-bit integer");
    event.addPropertyWithValue("sequence", row.sequence as number);
  }
  if (row.duration != null) {
    const value = safeToken(string(row.duration, "duration", true) as string, "duration");
    const duration = ICAL.Duration.fromString(value);
    if (duration.toSeconds() <= 0 || (allDay && (duration.hours || duration.minutes || duration.seconds)))
      throw new Error("duration must be positive, with whole days or weeks for all-day events");
    event.addPropertyWithValue("duration", duration);
  }
  if (row.rrule != null) {
    const source = safeToken(string(row.rrule, "rrule", true) as string, "rrule").toUpperCase();
    const parts = new Map<string, string>();
    const allowed = new Set([
      "FREQ",
      "UNTIL",
      "COUNT",
      "INTERVAL",
      "BYSECOND",
      "BYMINUTE",
      "BYHOUR",
      "BYDAY",
      "BYMONTHDAY",
      "BYYEARDAY",
      "BYWEEKNO",
      "BYMONTH",
      "BYSETPOS",
      "WKST",
    ]);
    for (const part of source.split(";")) {
      const [key, value, extra] = part.split("=");
      if (!key || !value || extra || !allowed.has(key) || parts.has(key))
        throw new Error("Invalid or duplicate RRULE part");
      parts.set(key, value);
    }
    for (const name of ["COUNT", "INTERVAL"]) {
      const value = parts.get(name);
      if (value != null && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2147483647))
        throw new Error(`RRULE ${name} must be a positive signed 32-bit integer`);
    }
    const until = parts.get("UNTIL");
    if (until && (!/^\d{8}(T\d{6}Z)?$/.test(until) || !DateTime.fromISO(until, { zone: "UTC" }).isValid))
      throw new Error("RRULE UNTIL must be a valid calendar date or UTC date-time");
    const rule = ICAL.Recur.fromString(source);
    if (rule.count && rule.until) throw new Error("RRULE cannot contain both COUNT and UNTIL");
    if (rule.until && rule.until.isDate !== allDay) throw new Error("RRULE UNTIL must match the DTSTART value type");
    if (rule.until && !allDay && rule.until.zone !== ICAL.Timezone.utcTimezone)
      throw new Error("Date-time RRULE UNTIL must be UTC");
    event.addPropertyWithValue("rrule", rule);
  }
  for (const name of ["rdate", "exdate", "attendees", "categories"] as const) {
    const values = row[name];
    if (values == null) continue;
    if (!Array.isArray(values)) throw new Error(`${name} must be an array`);
    for (const item of values) {
      const value = string(item, name, true) as string;
      if (name === "rdate" || name === "exdate") event.addProperty(dateProperty(name, value, allDay, tzid));
      else
        event.addPropertyWithValue(
          name === "attendees" ? "attendee" : "categories",
          name === "attendees" ? safeToken(value, name) : value,
        );
    }
  }
  // Reparse under the same scoped timezone resolver as the reader before accepting it.
  const document = readCalendar(new TextEncoder().encode(calendar.toString()));
  const parsed = document.calendar?.getFirstSubcomponent("vevent");
  if (!parsed) throw new Error("Could not serialize the event");
  const start = timestamp(parsed, "dtstart", document);
  const end = timestamp(parsed, "dtend", document);
  if (start == null || (row.dtend != null && (end == null || end <= start)))
    throw new Error("Exported event end must follow its valid start");
  return calendar.toString();
}
export function addExport(state: ExportState, input: string): void {
  const event = exportEvent(input);
  const bytes = Buffer.byteLength(event);
  if (state.events.length + 1 > MAX_EVENTS || state.bytes + bytes > MAX_BYTES)
    throw new Error("Calendar export limit exceeded: 10000 events or 16 MiB per group");
  state.events.push(event);
  state.bytes += bytes;
}
export function combineExport(a: ExportState, b: ExportState): ExportState {
  if (a.events.length + b.events.length > MAX_EVENTS || a.bytes + b.bytes > MAX_BYTES)
    throw new Error("Calendar export limit exceeded: 10000 events or 16 MiB per group");
  return { events: [...a.events, ...b.events], bytes: a.bytes + b.bytes };
}
/** Fold on Unicode code points, counting the continuation space toward 75 octets. */
export function foldCalendar(text: string): string {
  return `${text
    .replace(/\r?\n[ \t]/g, "")
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => {
      let output = "",
        part = "",
        size = 0;
      for (const char of line) {
        const n = Buffer.byteLength(char);
        if (size + n > 75) {
          output += `${part}\r\n`;
          part = " ";
          size = 1;
        }
        part += char;
        size += n;
      }
      return output + part;
    })
    .join("\r\n")}\r\n`;
}
export function finishExport(state: ExportState, name: string): Uint8Array {
  const calendar = new ICAL.Component("vcalendar");
  calendar.addPropertyWithValue("version", "2.0");
  calendar.addPropertyWithValue("prodid", "-//Query Farm//vgi-ical-typescript//EN");
  calendar.addPropertyWithValue("x-wr-calname", name);
  const zones = new Map<string, string>(),
    events = new Map<string, ICAL.Component>();
  for (const fragment of state.events) {
    const source = ICAL.Component.fromString(fragment);
    for (const zone of source.getAllSubcomponents("vtimezone")) {
      const id = propertyText(zone, "tzid") as string,
        text = zone.toString();
      if (zones.has(id) && zones.get(id) !== text) throw new Error(`Conflicting VTIMEZONE definitions for ${id}`);
      zones.set(id, text);
    }
    const event = source.getFirstSubcomponent("vevent");
    if (!event) throw new Error("Export event is missing");
    const key = canonical([propertyText(event, "uid"), event.getFirstProperty("recurrence-id")?.toJSON() ?? null]);
    if (events.has(key)) throw new Error("Export requires unique UID and RECURRENCE-ID pairs");
    events.set(key, event);
  }
  for (const [, definition] of [...zones].sort(([a], [b]) => a.localeCompare(b)))
    calendar.addSubcomponent(ICAL.Component.fromString(definition));
  for (const [, event] of [...events].sort(([a], [b]) => a.localeCompare(b))) calendar.addSubcomponent(event);
  const result = new TextEncoder().encode(foldCalendar(calendar.toString()));
  if (result.byteLength > MAX_BYTES) throw new Error("Calendar export exceeds 16 MiB");
  return result;
}

export const EXPORT_DOC: Docs = {
  name: "ical_calendar",
  title: "Build a calendar from SQL rows",
  category: "events",
  description: "Aggregate event JSON objects into a deterministic UTF-8 iCalendar document for each SQL group.",
  detail:
    "event_json is JSON text made from SQL rows; calendar_name is a constant display name. Required event fields: uid, dtstart and dtstamp. Timed values use ISO strings with explicit offsets and are serialized in UTC. all_day=true uses YYYY-MM-DD start/end dates. Zoned recurrences use local ISO times plus tzid and one matching timezone_definition VTIMEZONE string. Optional fields include dtend or duration, summary, description, location, status, organizer, attendees and categories arrays, url, sequence, rrule, rdate and exdate arrays, recurrence_id, transparency, created and last_modified. UID is preserved and must be unique with recurrence_id. Unsupported fields, invalid values and conflicting timezone definitions raise errors. Null event rows are skipped; an empty group returns a valid empty calendar. Limits are 10000 events and 16 MiB per group. Output is a `BLOB` with CRLF and UTF-8-safe line folding. It can be saved by the SQL client.",
  sql: `SELECT ical.main.ical_event_count(ical.main.ical_calendar(to_json(struct_pack(uid := 'event-' || i, dtstart := '2024-01-01T09:00:00Z', dtstamp := '2023-12-01T00:00:00Z', summary := 'Planning'))::VARCHAR, 'Exported')) FROM range(2) t(i)`,
  expected: [[2]],
};
export const calendarAggregate = defineAggregate<{ calendar_name: string }, ExportState>({
  name: EXPORT_DOC.name,
  description: EXPORT_DOC.description,
  args: { event_json: utf8(), calendar_name: utf8() },
  constParams: ["calendar_name"],
  outputType: binary(),
  nullHandling: "DEFAULT",
  onBind: ({ args }) => {
    string(args.calendar_name, "calendar_name", true);
    return binary();
  },
  initialState: exportState,
  update: ({ groupIds, columns, ensureState }) => {
    for (let i = 0; i < groupIds.length; i++) {
      const value = columns[0]?.get(i);
      if (value != null) addExport(ensureState(groupIds[i] as bigint), String(value));
    }
  },
  combine: combineExport,
  finalize: ({ groupIds, states, outputSchema, args }) =>
    batchFromColumns(
      { result: groupIds.map((id) => finishExport(states.get(id) ?? exportState(), args.calendar_name)) },
      outputSchema,
    ),
  tags: metadata(EXPORT_DOC),
  examples: [{ sql: EXPORT_DOC.sql, description: EXPORT_DOC.description }],
});
for (const spec of calendarAggregate.argumentSpecs)
  spec.doc =
    spec.name === "event_json"
      ? "Event JSON object; uid, dtstart and dtstamp are required. Null rows are skipped."
      : "Constant calendar display name for this aggregate invocation.";
