import ICAL from "ical.js";
import { type CalendarDocument, type CalendarInput, propertyText, readCalendar, timestamp } from "./engine.ts";
import type { SqlRow } from "./spool.ts";

export interface ComponentEntry {
  component: ICAL.Component;
  path: string;
  owner: ICAL.Component;
}
export function* components(
  component: ICAL.Component,
  path = "VCALENDAR",
  owner = component,
): Generator<ComponentEntry> {
  if (component.hasProperty("uid")) owner = component;
  yield { component, path, owner };
  const counts = new Map<string, number>();
  for (const child of component.getAllSubcomponents()) {
    const index = counts.get(child.name) ?? 0;
    counts.set(child.name, index + 1);
    yield* components(child, `${path}/${child.name.toUpperCase()}[${index}]`, owner);
  }
}
function identity(entry: ComponentEntry, document: CalendarDocument): SqlRow {
  return {
    component_path: entry.path,
    component: entry.component.name.toUpperCase(),
    uid: propertyText(entry.owner, "uid"),
    recurrence_id: timestamp(entry.owner, "recurrence-id", document),
  };
}
export function canonical(value: unknown): string {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => [k, sorted(x)]),
      );
    return v;
  };
  return JSON.stringify(sorted(value));
}
export function* properties(input: CalendarInput): Generator<SqlRow> {
  const document = readCalendar(input);
  if (!document.calendar) return;
  for (const entry of components(document.calendar)) {
    let index = 0;
    for (const property of entry.component.getAllProperties()) {
      const raw = property.toJSON();
      yield {
        ...identity(entry, document),
        property_index: index++,
        property: property.name.toUpperCase(),
        value_type: property.type,
        values_json: canonical(raw.slice(3)),
        parameters_json: canonical(raw[1]),
      };
    }
  }
}
function parameter(property: ICAL.Property, name: string): string | null {
  const value = property.getParameter(name);
  return value == null ? null : Array.isArray(value) ? value.join(",") : String(value);
}
function parameters(property: ICAL.Property, name: string): string[] {
  const value = property.getParameter(name);
  return value == null ? [] : Array.isArray(value) ? value.map(String) : [String(value)];
}
export function* attendees(input: CalendarInput): Generator<SqlRow> {
  const document = readCalendar(input);
  if (!document.calendar) return;
  for (const entry of components(document.calendar)) {
    let index = 0;
    for (const property of entry.component.getAllProperties("attendee")) {
      yield {
        ...identity(entry, document),
        attendee_index: index++,
        uri: String(property.getFirstValue() ?? ""),
        common_name: parameter(property, "cn"),
        role: parameter(property, "role") ?? "REQ-PARTICIPANT",
        participation_status: parameter(property, "partstat") ?? "NEEDS-ACTION",
        rsvp: (parameter(property, "rsvp") ?? "FALSE").toUpperCase() === "TRUE",
        user_type: parameter(property, "cutype") ?? "INDIVIDUAL",
        delegated_to: parameters(property, "delegated-to"),
        delegated_from: parameters(property, "delegated-from"),
        member_of: parameters(property, "member"),
        sent_by: parameter(property, "sent-by"),
        language: parameter(property, "language"),
      };
    }
  }
}
export function* alarms(input: CalendarInput): Generator<SqlRow> {
  const document = readCalendar(input);
  if (!document.calendar) return;
  for (const entry of components(document.calendar)) {
    if (entry.component.name !== "valarm") continue;
    const alarm = entry.component;
    const trigger = alarm.getFirstProperty("trigger");
    const relative = trigger?.type === "duration";
    const repeat = alarm.getFirstPropertyValue("repeat");
    yield {
      ...identity(entry, document),
      action: propertyText(alarm, "action"),
      description: propertyText(alarm, "description"),
      summary: propertyText(alarm, "summary"),
      trigger_type: trigger?.type ?? null,
      trigger_at: trigger?.type === "date-time" ? timestamp(alarm, "trigger", document) : null,
      trigger_duration: relative ? String(trigger.getFirstValue()) : null,
      related: relative ? (parameter(trigger, "related") ?? "START") : null,
      repeat_count: typeof repeat === "number" && repeat >= 0 && repeat <= 2147483647 ? repeat : null,
      repeat_duration: propertyText(alarm, "duration"),
      attendees: alarm.getAllProperties("attendee").map((p) => String(p.getFirstValue())),
      attachments: alarm.getAllProperties("attach").map((p) => String(p.getFirstValue())),
    };
  }
}

function propertyMap(component: ICAL.Component): Record<string, unknown> {
  const fields: Record<string, string[]> = {};
  for (const property of component.getAllProperties()) {
    const raw = structuredClone(property.toJSON());
    if (["categories", "rdate", "exdate"].includes(property.name))
      raw.splice(
        3,
        raw.length - 3,
        ...raw.slice(3).sort((a: unknown, b: unknown) => canonical(a).localeCompare(canonical(b))),
      );
    const name = property.name.toUpperCase();
    fields[name] ??= [];
    fields[name].push(canonical(raw.slice(1)));
  }
  for (const child of component.getAllSubcomponents()) {
    const name = child.name.toUpperCase();
    fields[name] ??= [];
    fields[name].push(canonical(propertyMap(child)));
  }
  return Object.fromEntries(
    Object.entries(fields).map(([name, values]) => [name, values.sort().map((s) => JSON.parse(s))]),
  );
}
function snapshot(
  input: CalendarInput,
): Map<
  string,
  { component: string; uid: string | null; recurrence_id: string | null; fields: Record<string, unknown> }
> {
  const document = readCalendar(input);
  if (!document.calendar) throw new Error(`Cannot compare an unreadable calendar: ${document.info.error}`);
  const result = new Map<
    string,
    { component: string; uid: string | null; recurrence_id: string | null; fields: Record<string, unknown> }
  >();
  for (const component of [document.calendar, ...document.calendar.getAllSubcomponents()]) {
    const uid = propertyText(component, component.name === "vtimezone" ? "tzid" : "uid");
    if (component !== document.calendar && !uid)
      throw new Error("Calendar diff requires UID on components, or TZID on timezones");
    const rid = component.getFirstProperty("recurrence-id");
    const recurrenceId = rid ? canonical(rid.toJSON().slice(1)) : null;
    const key = canonical([component.name, uid, recurrenceId]);
    if (result.has(key)) throw new Error("Calendar diff requires unique component UID and RECURRENCE-ID pairs");
    let fields = propertyMap(component);
    // Top-level children are compared independently, not duplicated in the root diff.
    if (component === document.calendar) {
      const root = new ICAL.Component(["vcalendar", structuredClone(component.toJSON()[1]), []]);
      fields = propertyMap(root);
    }
    result.set(key, { component: component.name.toUpperCase(), uid, recurrence_id: recurrenceId, fields });
  }
  return result;
}
export function* diff(before: CalendarInput, after: CalendarInput): Generator<SqlRow> {
  if (before == null || after == null) return;
  const left = snapshot(before),
    right = snapshot(after);
  for (const key of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const a = left.get(key),
      b = right.get(key),
      item = b ?? a;
    if (!item) continue;
    if (!a || !b) {
      yield {
        component: item.component,
        uid: item.uid,
        recurrence_key: item.recurrence_id,
        change: a ? "removed" : "added",
        property: null,
        before_json: a ? canonical(a.fields) : null,
        after_json: b ? canonical(b.fields) : null,
      };
      continue;
    }
    for (const property of [...new Set([...Object.keys(a.fields), ...Object.keys(b.fields)])].sort()) {
      const oldValue = a.fields[property],
        newValue = b.fields[property];
      if (canonical(oldValue ?? null) === canonical(newValue ?? null)) continue;
      yield {
        component: item.component,
        uid: item.uid,
        recurrence_key: item.recurrence_id,
        change: "changed",
        property,
        before_json: oldValue == null ? null : canonical(oldValue),
        after_json: newValue == null ? null : canonical(newValue),
      };
    }
  }
}
