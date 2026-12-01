import ICAL from "ical.js";
import { DateTime } from "luxon";
import {
  type CalendarDocument,
  type CalendarInput,
  eventRow,
  propertyText,
  propertyTimestamp,
  readCalendar,
  timeMillis,
  timestamp,
  validPeriods,
} from "./engine.ts";
import type { SqlRow } from "./spool.ts";

export const DEFAULT_MAX_OCCURRENCES = 10_000;
export const DEFAULT_MAX_STEPS = 100_000;
export interface OccurrenceOptions {
  start: number;
  end: number;
  maxOccurrences?: number;
  maxSteps?: number;
  /** Internal interval queries include events already running at the lower bound. */
  overlap?: boolean;
  calendarZone?: string;
}
export interface ExpandedOccurrence {
  row: SqlRow;
  component: ICAL.Component;
  start: ICAL.Time;
  end: ICAL.Time;
}
export function occurrenceMillis(time: ICAL.Time, zone?: string): number {
  if (zone && (time.isDate || time.zone === ICAL.Timezone.localTimezone)) {
    const dt = DateTime.fromObject(
      {
        year: time.year,
        month: time.month,
        day: time.day,
        hour: time.isDate ? 0 : time.hour,
        minute: time.isDate ? 0 : time.minute,
        second: time.isDate ? 0 : time.second,
      },
      { zone },
    );
    return (
      dt
        .getPossibleOffsets()
        .sort((a, b) => a.toMillis() - b.toMillis())[0]
        ?.toMillis() ?? dt.toMillis()
    );
  }
  return timeMillis(time);
}
export function validateWindow(options: OccurrenceOptions): void {
  if (!Number.isFinite(options.start) || !Number.isFinite(options.end) || options.start >= options.end)
    throw new Error("window_start must be before window_end, and neither may be NULL");
  if (options.end - options.start > 3660 * 86400000) throw new Error("Occurrence windows may span at most 3660 days");
  for (const [name, value, max] of [
    ["max_occurrences", options.maxOccurrences ?? DEFAULT_MAX_OCCURRENCES, 100_000],
    ["max_steps", options.maxSteps ?? DEFAULT_MAX_STEPS, 1_000_000],
  ] as const) {
    if (!Number.isInteger(value) || value < 1 || value > max)
      throw new Error(`${name} must be an integer from 1 to ${max}`);
  }
}
function clone(component: ICAL.Component): ICAL.Component {
  const copy = new ICAL.Component(structuredClone(component.toJSON()));
  copy.parent = component.parent;
  return copy;
}
function asTime(value: unknown, field: string): ICAL.Time {
  if (!(value instanceof ICAL.Time)) throw new Error(`Occurrence expansion needs a valid ${field}`);
  return value;
}
function key(time: ICAL.Time): string {
  return `${time.isDate ? "D" : "T"}:${timeMillis(time)}`;
}
function cancelled(component: ICAL.Component): boolean {
  return propertyText(component, "status")?.toUpperCase() === "CANCELLED";
}
function revision(component: ICAL.Component): number {
  return Number(component.getFirstPropertyValue("sequence") ?? 0);
}

function mergeException(master: ICAL.Component, exception: ICAL.Component): ICAL.Component {
  const merged = clone(master);
  merged.removeAllProperties("rrule");
  merged.removeAllProperties("rdate");
  merged.removeAllProperties("exdate");
  const names = new Set(exception.getAllProperties().map((p) => p.name));
  for (const name of names) merged.removeAllProperties(name);
  for (const property of exception.getAllProperties())
    merged.addProperty(new ICAL.Property(structuredClone(property.toJSON())));
  if (exception.getAllSubcomponents("valarm").length) {
    merged.removeAllSubcomponents("valarm");
    for (const alarm of exception.getAllSubcomponents("valarm")) merged.addSubcomponent(clone(alarm));
  }
  if (!names.has("dtstart"))
    merged.updatePropertyWithValue("dtstart", exception.getFirstPropertyValue("recurrence-id"));
  if (!names.has("dtend") && !names.has("duration")) {
    const duration = new ICAL.Event(master, { exceptions: [] }).duration;
    merged.removeAllProperties("dtend");
    merged.updatePropertyWithValue("duration", duration);
  } else if (names.has("duration")) merged.removeAllProperties("dtend");
  else merged.removeAllProperties("duration");
  return merged;
}

/** Expand start instants in [start,end). Budgets cover the entire feed, including
 * candidates before the window. Throw on exhaustion, never return a truncated series.
 */
export function* occurrences(input: CalendarInput, options: OccurrenceOptions): Generator<SqlRow> {
  for (const item of expandedOccurrences(readCalendar(input), options)) yield item.row;
}

export function* expandedOccurrences(
  document: CalendarDocument,
  options: OccurrenceOptions,
): Generator<ExpandedOccurrence> {
  validateWindow(options);
  if (!document.calendar) return;
  const maxRows = options.maxOccurrences ?? DEFAULT_MAX_OCCURRENCES;
  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  let emitted = 0;
  let steps = 0;
  const deadline = performance.now() + 10_000;
  function budget(): void {
    if (++steps > maxSteps)
      throw new Error(`Occurrence expansion exceeded max_steps=${maxSteps}; narrow the window or increase the limit`);
    if (performance.now() > deadline) throw new Error("Occurrence expansion exceeded its 10-second work deadline");
  }
  function output(
    component: ICAL.Component,
    recurrenceId: ICAL.Time,
    start: ICAL.Time,
    end: ICAL.Time,
    overridden: boolean,
  ): ExpandedOccurrence | null {
    const millis = occurrenceMillis(start, options.calendarZone);
    if (!Number.isFinite(millis)) throw new Error("Occurrence expansion encountered an invalid start date");
    const endMillis = occurrenceMillis(end, options.calendarZone);
    if (!Number.isFinite(endMillis) || endMillis < millis) throw new Error("Occurrence end must not precede its start");
    if (
      (options.overlap ? endMillis <= options.start || endMillis <= millis : millis < options.start) ||
      millis >= options.end ||
      cancelled(component)
    )
      return null;
    if (++emitted > maxRows)
      throw new Error(
        `Occurrence expansion exceeded max_occurrences=${maxRows}; narrow the window or increase the limit`,
      );
    return {
      component,
      start,
      end,
      row: {
        ...eventRow(component, document),
        dtstart: millis,
        dtend: endMillis,
        all_day: start.isDate,
        recurrence_id: timeMillis(recurrenceId),
        is_override: overridden,
      },
    };
  }
  const groups = new Map<string | symbol, ICAL.Component[]>();
  for (const component of document.calendar.getAllSubcomponents("vevent")) {
    // Validate before ICAL.Time normalizes impossible dates or treats an unknown
    // timezone as floating. Check every RDATE/EXDATE, not just the first value.
    for (const property of component.getAllProperties()) {
      if (!["dtstart", "dtend", "recurrence-id", "rdate", "exdate"].includes(property.name)) continue;
      if (property.type === "date" || property.type === "date-time") {
        for (let i = 3; i < property.toJSON().length; i++) {
          if (propertyTimestamp(component, property, document, i - 3) == null)
            throw new Error(
              `Occurrence expansion needs a valid ${property.name.toUpperCase()}; inspect ical_diagnostics`,
            );
        }
      }
    }
    for (const property of component.getAllProperties("rdate")) {
      if (property.type === "period" && !validPeriods(component, property, document))
        throw new Error("Occurrence expansion needs a valid RDATE period; inspect ical_diagnostics");
    }
    const uid = propertyText(component, "uid") ?? Symbol("anonymous");
    const group = groups.get(uid) ?? [];
    group.push(component);
    groups.set(uid, group);
  }
  for (const components of groups.values()) {
    budget();
    const masters = components.filter((component) => !component.hasProperty("recurrence-id"));
    const master = masters.sort((a, b) => revision(a) - revision(b)).at(-1);
    if (master && cancelled(master)) continue;
    const exceptions = new Map<string, ICAL.Component>();
    for (const component of components
      .filter((c) => c.hasProperty("recurrence-id"))
      .sort((a, b) => revision(a) - revision(b))) {
      const rid = asTime(component.getFirstPropertyValue("recurrence-id"), "RECURRENCE-ID");
      exceptions.set(key(rid), component);
    }
    if (!master) {
      for (const exception of exceptions.values()) {
        budget();
        if (cancelled(exception)) continue;
        if (timestamp(exception, "dtstart", document) == null)
          throw new Error("Occurrence override has an invalid DTSTART; inspect ical_diagnostics");
        const item = new ICAL.Event(exception, { exceptions: [] });
        const row = output(exception, item.recurrenceId, item.startDate, item.endDate, true);
        if (row) yield row;
      }
      continue;
    }
    if (timestamp(master, "dtstart", document) == null)
      throw new Error("Occurrence series has an invalid DTSTART; inspect ical_diagnostics");
    const item = new ICAL.Event(master, { exceptions: [] });
    const excluded = new Set(
      master
        .getAllProperties("exdate")
        .flatMap((p) => p.getValues())
        .map((value) => key(asTime(value, "EXDATE"))),
    );
    const normalized = new Map<string, ICAL.Component>();
    let earliestShift = 0;
    for (const [id, exception] of exceptions) {
      budget();
      const merged = mergeException(master, exception);
      const rid = asTime(merged.getFirstPropertyValue("recurrence-id"), "RECURRENCE-ID");
      if (!rid.isDate) merged.updatePropertyWithValue("recurrence-id", rid.convertToZone(item.startDate.zone));
      if (timestamp(merged, "dtstart", document) == null)
        throw new Error("Occurrence override has an invalid DTSTART; inspect ical_diagnostics");
      const override = new ICAL.Event(merged, { exceptions: [] });
      item.relateException(override);
      normalized.set(id, merged);
      if (override.modifiesFuture())
        earliestShift = Math.min(earliestShift, timeMillis(override.startDate) - timeMillis(override.recurrenceId));
      // Include overrides moved into the window from outside the master iteration window.
      if (!excluded.has(id)) {
        const row = output(merged, override.recurrenceId, override.startDate, override.endDate, true);
        if (row) yield row;
      }
    }
    const expansion = clone(master);
    const horizon = options.end - earliestShift + 2 * 86400000;
    // Stop the library's internal search at a finite horizon, including sparse/impossible rules.
    for (const property of expansion.getAllProperties("rrule")) {
      const rule = property.getFirstValue();
      if (!(rule instanceof ICAL.Recur)) throw new Error("Invalid recurrence rule");
      const until = ICAL.Time.fromJSDate(new Date(horizon), true);
      if (!rule.until || timeMillis(rule.until) > horizon) rule.until = until;
      property.setValue(rule);
    }
    const periods = new Map<string, ICAL.Period>();
    // RecurExpansion expects Time RDATEs. Preserve PERIOD end/duration separately.
    for (const property of [...expansion.getAllProperties("rdate")]) {
      if (property.type !== "period") continue;
      expansion.removeProperty(property);
      for (const value of property.getValues()) {
        if (!(value instanceof ICAL.Period)) throw new Error("Invalid RDATE period");
        periods.set(key(value.start), value);
        expansion.addPropertyWithValue("rdate", value.start);
      }
    }
    // DTSTART belongs to the recurrence set even for an RDATE-only series.
    expansion.addPropertyWithValue("rdate", item.startDate.clone());
    const iterator = new ICAL.RecurExpansion({ component: expansion, dtstart: item.startDate });
    const seen = new Set<string>();
    while (true) {
      budget();
      const next = iterator.next();
      if (!next) break;
      if (timeMillis(next) >= horizon) break;
      const id = key(next);
      if (seen.has(id)) continue;
      seen.add(id);
      if (normalized.has(id) || excluded.has(id)) continue;
      const details = item.getOccurrenceDetails(next);
      const period = periods.get(id);
      const end = period && details.item === item ? period.getEnd() : details.endDate;
      const row = output(details.item.component, next, details.startDate, end, details.item !== item);
      if (row) yield row;
    }
  }
}
