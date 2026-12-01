import { bool, field, int32, list, schema, timestampMicros, utf8 } from "@query-farm/vgi";
import { column } from "./meta.ts";

export const EVENT_SCHEMA = schema([
  column("uid", utf8(), "VEVENT unique identifier (UID)."),
  column("summary", utf8(), "Event title (SUMMARY)."),
  column("description", utf8(), "Event description (DESCRIPTION)."),
  column("dtstart", timestampMicros("UTC"), "Start instant in UTC; midnight UTC for all-day dates."),
  column("dtend", timestampMicros("UTC"), "Explicit DTEND in UTC; NULL if absent. DURATION is not expanded."),
  column("all_day", bool, "True when DTSTART is DATE-valued."),
  column("location", utf8(), "Free-text event location."),
  column("status", utf8(), "Event status, usually CONFIRMED, TENTATIVE or CANCELLED."),
  column("organizer", utf8(), "ORGANIZER URI, usually mailto:."),
  column("attendees", list(field("item", utf8())), "ATTENDEE URIs in source order; empty list when absent."),
  column("rrule", utf8(), "Recurrence rule; occurrences are not expanded."),
  column("sequence", int32, "Revision sequence number; NULL when absent or outside INTEGER range."),
  column("categories", list(field("item", utf8())), "Category tags in source order; empty list when absent."),
  column("url", utf8(), "Associated event URL."),
  column("created", timestampMicros("UTC"), "Creation instant in UTC."),
  column("last_modified", timestampMicros("UTC"), "Last modification instant in UTC."),
]);
export const TODO_SCHEMA = schema([
  column("uid", utf8(), "VTODO unique identifier (UID)."),
  column("summary", utf8(), "To-do title (SUMMARY)."),
  column("due", timestampMicros("UTC"), "Due instant in UTC; midnight UTC for all-day dates."),
  column("status", utf8(), "NEEDS-ACTION, IN-PROCESS, COMPLETED or CANCELLED."),
  column("priority", int32, "Priority 0–9, lower is higher priority; NULL when absent."),
  column("percent_complete", int32, "Completion percentage 0–100; NULL when absent."),
]);

export const DIAGNOSTIC_SCHEMA = schema([
  column("component", utf8(), "Component type, or NULL for a document-level problem."),
  column("uid", utf8(), "Affected component UID, when available."),
  column("property", utf8(), "Affected property name, when available."),
  column("severity", utf8(), "error for unreadable documents; warning for lossy fields or components."),
  column("code", utf8(), "Stable diagnostic code, such as read_error, parse_error or unknown_timezone."),
  column("reason", utf8(), "Explanation of the parse failure or lossy conversion."),
]);
export const OCCURRENCE_SCHEMA = schema([
  ...EVENT_SCHEMA.fields.map((f) =>
    f.name === "dtend"
      ? column("dtend", timestampMicros("UTC"), "Occurrence end, computed from DTEND, DURATION or RFC defaults.")
      : f.name === "rrule"
        ? column("rrule", utf8(), "Source recurrence rule; this row represents one expanded occurrence.")
        : f,
  ),
  column("recurrence_id", timestampMicros("UTC"), "Original recurrence slot, before any override moved it."),
  column("is_override", bool, "True when a recurrence exception supplies this occurrence."),
]);
