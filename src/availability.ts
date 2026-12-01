import ICAL from "ical.js";
import {
  type CalendarDocument,
  type CalendarInput,
  ianaZone,
  propertyText,
  readCalendar,
  timeMillis,
  validPeriods,
} from "./engine.ts";
import { expandedOccurrences, type OccurrenceOptions, validateWindow } from "./occurrences.ts";
import type { SqlRow } from "./spool.ts";

export function calendarZone(zone: string): string {
  const resolved = typeof zone === "string" ? ianaZone(zone) : null;
  if (!resolved) throw new Error("calendar_timezone must be a recognized IANA or Outlook timezone name");
  return resolved;
}
function* freebusyDocument(document: CalendarDocument): Generator<SqlRow> {
  for (const component of document.calendar?.getAllSubcomponents("vfreebusy") ?? []) {
    for (const property of component.getAllProperties("freebusy")) {
      if (!validPeriods(component, property, document)) throw new Error("Invalid FREEBUSY period");
      for (const value of property.getValues()) {
        if (!(value instanceof ICAL.Period)) throw new Error("Expected a FREEBUSY period");
        if (
          value.start.isDate ||
          value.start.zone !== ICAL.Timezone.utcTimezone ||
          value.getEnd().zone !== ICAL.Timezone.utcTimezone
        )
          throw new Error("FREEBUSY periods must use UTC date-times");
        yield {
          uid: propertyText(component, "uid"),
          organizer: propertyText(component, "organizer"),
          dtstart: timeMillis(value.start),
          dtend: timeMillis(value.getEnd()),
          busy_type: String(property.getParameter("fbtype") ?? "BUSY").toUpperCase(),
        };
      }
    }
  }
}
export function* freebusy(input: CalendarInput): Generator<SqlRow> {
  yield* freebusyDocument(readCalendar(input));
}

export function* busyPeriods(input: CalendarInput, options: OccurrenceOptions, zone: string): Generator<SqlRow> {
  validateWindow(options);
  const resolved = calendarZone(zone);
  if (input == null) return;
  const document = readCalendar(input);
  if (!document.calendar)
    throw new Error(`Cannot determine availability from an unreadable calendar: ${document.info.error}`);
  // Bind floating civil times to this calendar's explicit zone before recurrence
  // matching, so UTC exclusions/overrides also identify the correct local slot.
  for (const event of document.calendar.getAllSubcomponents("vevent")) {
    for (const property of event.getAllProperties()) {
      if (
        property.type === "date-time" &&
        !property.getParameter("tzid") &&
        property
          .toJSON()
          .slice(3)
          .some((v: unknown) => typeof v === "string" && !v.endsWith("Z"))
      )
        property.setParameter("tzid", resolved);
    }
  }
  let count = 0;
  const limit = options.maxOccurrences ?? 10000;
  function bounded(row: SqlRow): SqlRow {
    if (++count > limit) throw new Error(`Busy periods exceeded max_occurrences=${limit}`);
    return {
      ...row,
      dtstart: Math.max(Number(row.dtstart), options.start),
      dtend: Math.min(Number(row.dtend), options.end),
    };
  }
  for (const item of expandedOccurrences(document, { ...options, overlap: true, calendarZone: resolved })) {
    if (propertyText(item.component, "transp")?.toUpperCase() === "TRANSPARENT") continue;
    yield bounded({
      uid: item.row.uid,
      summary: item.row.summary,
      recurrence_id: item.row.recurrence_id,
      dtstart: item.row.dtstart,
      dtend: item.row.dtend,
      source: "VEVENT",
      busy_type: String(item.row.status).toUpperCase() === "TENTATIVE" ? "BUSY-TENTATIVE" : "BUSY",
    });
  }
  for (const row of freebusyDocument(document)) {
    if (row.busy_type === "FREE" || Number(row.dtstart) >= options.end || Number(row.dtend) <= options.start) continue;
    yield bounded({ ...row, summary: null, recurrence_id: null, source: "VFREEBUSY" });
  }
}
export function* availableSlots(
  input: CalendarInput,
  options: OccurrenceOptions,
  zone: string,
  minMinutes: number,
): Generator<SqlRow> {
  if (!Number.isInteger(minMinutes) || minMinutes < 1 || minMinutes > 5270400)
    throw new Error("min_minutes must be between 1 and 5270400");
  const busy = [...busyPeriods(input, options, zone)].sort((a, b) => Number(a.dtstart) - Number(b.dtstart));
  if (input == null) return;
  let cursor = options.start;
  for (const row of busy) {
    const start = Number(row.dtstart),
      end = Number(row.dtend);
    if (start - cursor >= minMinutes * 60000)
      yield { dtstart: cursor, dtend: start, duration_minutes: (start - cursor) / 60000 };
    cursor = Math.max(cursor, end);
  }
  if (options.end - cursor >= minMinutes * 60000)
    yield { dtstart: cursor, dtend: options.end, duration_minutes: (options.end - cursor) / 60000 };
}
