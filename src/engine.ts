import { readFileSync } from "node:fs";
import ICAL from "ical.js";
import { DateTime, IANAZone } from "luxon";
import { findIana } from "windows-iana";
export type CalendarInput = string | Uint8Array | null;
export interface EventRow {
  uid: string | null;
  summary: string | null;
  description: string | null;
  /** Epoch milliseconds internally; converted to Arrow microseconds at emission. */
  dtstart: number | null;
  dtend: number | null;
  all_day: boolean;
  location: string | null;
  status: string | null;
  organizer: string | null;
  attendees: string[];
  rrule: string | null;
  sequence: number | null;
  categories: string[];
  url: string | null;
  created: number | null;
  last_modified: number | null;
}
export interface TodoRow {
  uid: string | null;
  summary: string | null;
  due: number | null;
  status: string | null;
  priority: number | null;
  percent_complete: number | null;
}
export interface ParseResult {
  events: EventRow[];
  todos: TodoRow[];
  calendarName: string | null;
  error: string | null;
}

export interface Diagnostic {
  component: string | null;
  uid: string | null;
  property: string | null;
  severity: string;
  code: string;
  reason: string;
}
export interface CalendarInfo {
  valid: boolean;
  calendar_name: string | null;
  event_count: number;
  todo_count: number;
  error: string | null;
  diagnostics: Diagnostic[];
}
export interface CalendarDocument {
  calendar: ICAL.Component | null;
  info: CalendarInfo;
}
export type CalendarRow = EventRow | TodoRow;
export type RowKind = "events" | "todos";

export function propertyText(component: ICAL.Component, name: string): string | null {
  const value = component.getFirstPropertyValue(name);
  return value == null || String(value) === "" ? null : String(value);
}

function reason(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1024);
}
export function report(
  document: CalendarDocument,
  component: ICAL.Component | null,
  property: string | null,
  code: string,
  message: string,
  severity = "warning",
): void {
  document.info.diagnostics.push({
    component: component?.name.toUpperCase() ?? null,
    uid: component ? propertyText(component, "uid") : null,
    property: property?.toUpperCase() ?? null,
    severity,
    code,
    reason: message.slice(0, 1024),
  });
}

/** CLDR's world/default mapping for Outlook names; embedded definitions still win. */
export function ianaZone(tzid: string): string | null {
  if (IANAZone.isValidZone(tzid)) return tzid;
  return findIana(tzid, "001").find((zone) => IANAZone.isValidZone(zone)) ?? null;
}

function wallTime(time: ICAL.Time, zone?: string): DateTime {
  const date = DateTime.fromObject(
    { year: time.year, month: time.month, day: time.day, hour: time.hour, minute: time.minute, second: time.second },
    { zone },
  );
  return date.isValid ? (date.getPossibleOffsets().sort((a, b) => a.toMillis() - b.toMillis())[0] ?? date) : date;
}

/** A per-calendar ICAL timezone resolver, including IANA rules for recurrence arithmetic. */
function installZones(calendar: ICAL.Component): void {
  const embedded = calendar.getTimeZoneByID.bind(calendar);
  const cache = new Map<string, ICAL.Timezone>();
  calendar.getTimeZoneByID = (tzid: string) => {
    const original = embedded(tzid);
    if (original) return original;
    const cached = cache.get(tzid);
    if (cached) return cached;
    const name = ianaZone(tzid);
    if (!name) return original;
    const zone = new ICAL.Timezone({ tzid });
    zone.utcOffset = (time) => wallTime(time, name).offset * 60;
    cache.set(tzid, zone);
    return zone;
  };
}

export function timeMillis(time: ICAL.Time): number {
  if (time.isDate)
    return DateTime.fromObject({ year: time.year, month: time.month, day: time.day }, { zone: "UTC" }).toMillis();
  if (time.zone === ICAL.Timezone.localTimezone) return wallTime(time).toMillis();
  const name = ianaZone(time.zone.tzid);
  // Embedded zones carry a component and must not be replaced with an IANA rule.
  if (name && !time.zone.component) return wallTime(time, name).toMillis();
  return time.toUnixTime() * 1000;
}

export function timestamp(
  component: ICAL.Component,
  name: string,
  document: CalendarDocument,
  diagnose = true,
): number | null {
  const property = component.getFirstProperty(name);
  if (!property) return null;
  return propertyTimestamp(component, property, document, 0, diagnose);
}

export function propertyTimestamp(
  component: ICAL.Component,
  property: ICAL.Property,
  document: CalendarDocument,
  index = 0,
  diagnose = true,
): number | null {
  const name = property.name;
  try {
    const raw: unknown = property.toJSON()[3 + index];
    if (typeof raw !== "string" || !DateTime.fromISO(raw, { zone: "UTC" }).isValid)
      throw new Error("Invalid calendar date/time");
    if (property.type === "date" || raw.endsWith("Z")) return DateTime.fromISO(raw, { zone: "UTC" }).toMillis();
    const tzid = property.getParameter("tzid");
    if (typeof tzid === "string" && !document.calendar?.getTimeZoneByID(tzid)) {
      if (diagnose) report(document, component, name, "unknown_timezone", `Unrecognized timezone: ${tzid}`);
      return null;
    }
    const time = property.getValues()[index];
    if (!(time instanceof ICAL.Time)) throw new Error("Expected a calendar date/time");
    const millis = timeMillis(time);
    if (!Number.isFinite(millis)) throw new Error("Invalid or out-of-range calendar date/time");
    return millis;
  } catch (error) {
    if (diagnose) report(document, component, name, "invalid_datetime", reason(error));
    return null;
  }
}

function integer(
  component: ICAL.Component,
  name: string,
  document: CalendarDocument,
  property = component.getFirstProperty(name),
): number | null {
  const raw = property?.getFirstValue();
  const value = raw == null ? null : String(raw).trim();
  if (value == null) return null;
  const n = Number(value);
  if (/^[+-]?\d+$/.test(value) && Number.isInteger(n) && n >= -2147483648 && n <= 2147483647) return n;
  report(document, component, name, "invalid_integer", "Expected an integer within the signed 32-bit range");
  return null;
}

export function validPeriods(component: ICAL.Component, property: ICAL.Property, document: CalendarDocument): boolean {
  try {
    const tzid = property.getParameter("tzid");
    if (typeof tzid === "string" && !document.calendar?.getTimeZoneByID(tzid)) {
      report(document, component, property.name, "unknown_timezone", `Unrecognized timezone: ${tzid}`);
      return false;
    }
    for (const raw of property.toJSON().slice(3)) {
      if (!Array.isArray(raw) || raw.length !== 2) throw new Error("Expected a period start and end or duration");
      for (const [index, value] of raw.entries()) {
        if (index === 1 && typeof value === "string" && value.startsWith("P")) continue;
        if (typeof value !== "string" || !DateTime.fromISO(value, { zone: "UTC" }).isValid)
          throw new Error("Invalid period date/time");
      }
    }
    for (const value of property.getValues()) {
      if (!(value instanceof ICAL.Period) || !(timeMillis(value.getEnd()) > timeMillis(value.start)))
        throw new Error("A period must end after its start");
    }
    return true;
  } catch (error) {
    report(document, component, property.name, "invalid_datetime", reason(error));
    return false;
  }
}

export function eventRow(component: ICAL.Component, document: CalendarDocument): EventRow {
  return {
    uid: propertyText(component, "uid"),
    summary: propertyText(component, "summary"),
    description: propertyText(component, "description"),
    dtstart: timestamp(component, "dtstart", document),
    dtend: timestamp(component, "dtend", document),
    all_day: component.getFirstProperty("dtstart")?.type === "date",
    location: propertyText(component, "location"),
    status: propertyText(component, "status"),
    organizer: propertyText(component, "organizer"),
    attendees: component
      .getAllProperties("attendee")
      .map((p) => String(p.getFirstValue() ?? ""))
      .filter((value) => value.trim().length > 0),
    rrule: propertyText(component, "rrule"),
    sequence: integer(component, "sequence", document),
    categories: component
      .getAllProperties("categories")
      .flatMap((p) => p.getValues())
      .map((value) => String(value).trim())
      .filter(Boolean),
    url: propertyText(component, "url"),
    created: timestamp(component, "created", document),
    last_modified: timestamp(component, "last-modified", document),
  };
}
function todoRow(component: ICAL.Component, document: CalendarDocument): TodoRow {
  return {
    uid: propertyText(component, "uid"),
    summary: propertyText(component, "summary"),
    due: timestamp(component, "due", document),
    status: propertyText(component, "status"),
    priority: integer(component, "priority", document),
    percent_complete: integer(component, "percent-complete", document),
  };
}

function checkEnvelope(source: string): void {
  const stack: string[] = [];
  let roots = 0;
  for (const line of source.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
    // ICAL.js uses parseInt and silently turns malformed integers into zero.
    // Reject invalid syntax before that information is lost (as iCal4j does).
    const numeric = /^(SEQUENCE|PRIORITY|PERCENT-COMPLETE|REPEAT)(?:;[^:]*)?:(.*)$/i.exec(line);
    if (numeric && !/^[+-]?\d+$/.test(numeric[2]?.trim() ?? ""))
      throw new Error(`Invalid integer syntax in ${numeric[1]?.toUpperCase()}`);
    const match = /^(BEGIN|END):([^\s]+)$/i.exec(line);
    if (!match) continue;
    const name = match[2]?.toUpperCase();
    if (!name) continue;
    if (match[1]?.toUpperCase() === "BEGIN") {
      if (stack.length === 0 && (++roots !== 1 || name !== "VCALENDAR")) throw new Error("Expected one VCALENDAR");
      stack.push(name);
    } else if (stack.pop() !== name) throw new Error("Mismatched calendar component");
  }
  if (roots !== 1 || stack.length !== 0) throw new Error("Incomplete VCALENDAR");
}

/** Parse structure and counts only: no event rows, list hydration or timestamp conversion. */
export function readCalendar(input: CalendarInput): CalendarDocument {
  const document: CalendarDocument = {
    calendar: null,
    info: { valid: false, calendar_name: null, event_count: 0, todo_count: 0, error: null, diagnostics: [] },
  };
  let phase = "parse_error";
  try {
    if (input == null) throw new Error("NULL input");
    phase = typeof input === "string" ? "read_error" : "parse_error";
    const bytes = typeof input === "string" ? readFileSync(input) : input;
    phase = "parse_error";
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    checkEnvelope(source);
    const calendar = new ICAL.Component(ICAL.parse(source));
    if (calendar.name !== "vcalendar") throw new Error("Expected VCALENDAR");
    installZones(calendar);
    document.calendar = calendar;
    const name = propertyText(calendar, "x-wr-calname");
    const prodid = propertyText(calendar, "prodid");
    document.info.calendar_name = name?.trim() ? name : prodid?.trim() ? prodid : null;
    // Counting jCal component names avoids hydrating every property of every row.
    for (const component of calendar.jCal[2] as unknown[][]) {
      if (component[0] === "vevent") document.info.event_count++;
      if (component[0] === "vtodo") document.info.todo_count++;
    }
    document.info.valid = true;
  } catch (error) {
    document.calendar = null;
    document.info.error = reason(error);
    report(document, null, null, phase, document.info.error, "error");
  }
  return document;
}

export function* calendarRows(document: CalendarDocument, kind: RowKind): Generator<CalendarRow> {
  for (const component of document.calendar?.getAllSubcomponents(kind === "events" ? "vevent" : "vtodo") ?? []) {
    try {
      yield kind === "events" ? eventRow(component, document) : todoRow(component, document);
    } catch (error) {
      report(document, component, null, "skipped_component", reason(error));
    }
  }
}

/** Detailed validation is opt-in. It reports lossy fields without retaining event rows. */
export function inspectCalendar(input: CalendarInput): CalendarInfo {
  const document = readCalendar(input);
  for (const component of document.calendar?.getAllSubcomponents() ?? []) {
    if (component.name !== "vevent" && component.name !== "vtodo") continue;
    for (const property of component.getAllProperties()) {
      try {
        if (property.type === "date" || property.type === "date-time") {
          for (let i = 3; i < property.toJSON().length; i++) propertyTimestamp(component, property, document, i - 3);
        } else if (property.type === "period") validPeriods(component, property, document);
        else if (property.type === "integer") integer(component, property.name, document, property);
        else property.getValues();
      } catch (error) {
        report(document, component, property.name, "invalid_property", reason(error));
      }
    }
  }
  return document.info;
}

/** Compatibility facade for in-process users. SQL scans use the row iterator. */
export function parseCalendar(input: CalendarInput): ParseResult {
  const document = readCalendar(input);
  return {
    events: [...calendarRows(document, "events")] as EventRow[],
    todos: [...calendarRows(document, "todos")] as TodoRow[],
    calendarName: document.info.calendar_name,
    error: document.info.error,
  };
}
