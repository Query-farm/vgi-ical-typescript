export const FEATURE_TASKS = [
  {
    name: "feature_ical_properties",
    prompt:
      "Using the Demo calendar embedded in the BLOB example for ical.main.ical_properties, return the owning UID, property name and decoded JSON values for X-PROJECT, ordered by component path and property index. Name the output columns uid, property, values_json, in that order.",
  },
  {
    name: "feature_ical_attendees",
    prompt:
      "Using the Demo calendar embedded in the BLOB example for ical.main.ical_attendees, list attendee common name, participation status, user type and RSVP flag, ordered by common name. Name the output columns common_name, participation_status, user_type, rsvp, in that order.",
  },
  {
    name: "feature_ical_alarms",
    prompt:
      "Using the Demo calendar embedded in the BLOB example for ical.main.ical_alarms, list owner UID, alarm action, relative trigger duration, trigger relationship and repeat count, ordered by component path. Name the output columns uid, action, trigger_duration, related, repeat_count, in that order.",
  },
  {
    name: "feature_ical_freebusy",
    prompt:
      "Using the Demo calendar embedded in the BLOB example for ical.main.ical_freebusy, return published free/busy UID, busy type and start in epoch microseconds, ordered by start and UID. Name the output columns uid, busy_type, start_us, in that order.",
  },
  {
    name: "feature_ical_diff",
    prompt:
      "Compare the Demo calendar embedded in the BLOB example for ical.main.ical_diff with the same feed after changing Planning to Updated planning. Return UID, change type and changed property, ordered by component, UID and property. Name the output columns uid, change, property, in that order.",
  },
  {
    name: "feature_ical_occurrence_rows",
    prompt:
      "Use two rows of the Demo calendar embedded in the BLOB example for ical.main.ical_occurrence_rows with source IDs 1 and 2. Expand occurrences starting between 08:00 and 13:00 UTC on January 1, 2024, and return each source ID and occurrence count ordered by ID. Name the output columns id, occurrence_count, in that order.",
  },
  {
    name: "feature_ical_busy_periods",
    prompt:
      "Using the Demo calendar embedded in the BLOB example for ical.main.ical_busy_periods and UTC calendar timezone, return interval source, busy type and start in epoch microseconds for January 1, 2024 from 08:00 to 13:00 UTC, ordered by start and source. Name the output columns source, busy_type, start_us, in that order.",
  },
  {
    name: "feature_ical_available_slots",
    prompt:
      "Using the Demo calendar embedded in the BLOB example for ical.main.ical_available_slots and UTC calendar timezone, find available intervals of at least thirty minutes between 08:00 and 13:00 UTC on January 1, 2024. Return start in epoch microseconds and duration in minutes, ordered by start. Name the output columns start_us, duration_minutes, in that order.",
  },
  {
    name: "feature_ical_calendar",
    prompt:
      "Generate one calendar named Exported from two SQL event objects with UIDs event-0 and event-1, title Planning, start January 1, 2024 at 09:00 UTC and timestamp December 1, 2023 at midnight UTC. Return its parsed event count. Name the output columns event_count, in that order.",
  },
];
