import { bool, field, float64, int32, list, schema, timestampMicros, utf8 } from "@query-farm/vgi";
import { column } from "./meta.ts";

const text = (name: string, doc: string) => column(name, utf8(), doc);
const texts = (name: string, doc: string) => column(name, list(field("item", utf8())), doc);
const instant = (name: string, doc: string) => column(name, timestampMicros("UTC"), doc);
const identity = [
  text("component_path", "Position within the document, including nested component indexes."),
  text("component", "Component type."),
  text("uid", "Owning component UID, when present."),
  instant("recurrence_id", "Original recurrence identifier, when present."),
];
export const PROPERTY_SCHEMA = schema([
  ...identity,
  column("property_index", int32, "Zero-based property position in this component."),
  text("property", "Uppercase property name, including custom names."),
  text("value_type", "iCalendar value type."),
  text("values_json", "JSON array of decoded jCal values; preserves repeated and structured values."),
  text("parameters_json", "JSON object of decoded property parameters."),
]);
export const ATTENDEE_SCHEMA = schema([
  ...identity,
  column("attendee_index", int32, "Zero-based attendee position in this component."),
  text("uri", "Calendar address, often a mailto URI."),
  text("common_name", "Attendee display name from CN."),
  text("role", "Participation role; defaults to REQ-PARTICIPANT."),
  text("participation_status", "Response status; defaults to NEEDS-ACTION."),
  column("rsvp", bool, "Whether a response is requested; defaults to false."),
  text("user_type", "Calendar user type; defaults to INDIVIDUAL; ROOM and RESOURCE identify bookings."),
  texts("delegated_to", "Delegatee addresses."),
  texts("delegated_from", "Delegator addresses."),
  texts("member_of", "Group membership addresses."),
  text("sent_by", "Address acting on behalf of this attendee."),
  text("language", "Language of the display name."),
]);
export const ALARM_SCHEMA = schema([
  ...identity,
  text("action", "Alarm action, such as DISPLAY or EMAIL."),
  text("description", "Reminder description."),
  text("summary", "Reminder summary."),
  text("trigger_type", "duration for relative triggers or date-time for absolute triggers."),
  instant("trigger_at", "Absolute trigger instant, or NULL for relative triggers."),
  text("trigger_duration", "Signed RFC duration relative to the associated start or end."),
  text("related", "START or END for a relative trigger; defaults to START."),
  column("repeat_count", int32, "Number of additional repetitions, when present."),
  text("repeat_duration", "Interval between additional repetitions."),
  texts("attendees", "Reminder recipient addresses."),
  texts("attachments", "Attachment references or encoded data."),
]);
export const DIFF_SCHEMA = schema([
  text("component", "Changed component type."),
  text("uid", "UID or timezone TZID; NULL for calendar properties."),
  text("recurrence_key", "JSON recurrence identifier including its value type and parameters."),
  text("change", "added, removed or changed."),
  text("property", "Changed property or nested component name; NULL for whole-component changes."),
  text("before_json", "Canonical old property or component data, or NULL when absent."),
  text("after_json", "Canonical new property or component data, or NULL when absent."),
]);
export const FREEBUSY_SCHEMA = schema([
  text("uid", "Free/busy component UID."),
  text("organizer", "Owner's calendar address."),
  instant("dtstart", "Period start instant."),
  instant("dtend", "Exclusive period end instant."),
  text("busy_type", "FREE, BUSY, BUSY-TENTATIVE, BUSY-UNAVAILABLE or a custom type; defaults to BUSY."),
]);
export const BUSY_SCHEMA = schema([
  text("uid", "Source event or free/busy UID."),
  text("summary", "Event summary when available."),
  instant("recurrence_id", "Original event recurrence slot."),
  instant("dtstart", "Blocking interval start, clipped to the requested window."),
  instant("dtend", "Exclusive blocking interval end, clipped to the window."),
  text("source", "VEVENT or VFREEBUSY."),
  text("busy_type", "Busy classification. FREE periods are excluded."),
]);
export const AVAILABLE_SCHEMA = schema([
  instant("dtstart", "Start of a maximal available interval."),
  instant("dtend", "Exclusive end of the interval."),
  column("duration_minutes", float64(), "Length of the available interval in minutes."),
]);
