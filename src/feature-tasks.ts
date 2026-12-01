export const FEATURE_TASKS = [
  {
    name: "feature_ical_properties",
    prompt:
      "Using the documented feature calendar, return the owning UID, property name and decoded JSON values for X-PROJECT, ordered by component path and property index.",
  },
  {
    name: "feature_ical_attendees",
    prompt:
      "Using the documented feature calendar, list attendee common name, participation status, user type and RSVP flag, ordered by common name.",
  },
  {
    name: "feature_ical_alarms",
    prompt:
      "Using the documented feature calendar, list owner UID, alarm action, relative trigger duration, trigger relationship and repeat count, ordered by component path.",
  },
  {
    name: "feature_ical_freebusy",
    prompt:
      "Using the documented feature calendar, return published free/busy UID, busy type and start in epoch microseconds, ordered by start and UID.",
  },
  {
    name: "feature_ical_diff",
    prompt:
      "Compare the documented feature calendar with the same feed after changing Planning to Updated planning. Return UID, change type and changed property, ordered by component, UID and property.",
  },
  {
    name: "feature_ical_occurrence_rows",
    prompt:
      "Use two rows of the documented feature calendar with source IDs 1 and 2. Expand occurrences starting between 08:00 and 13:00 UTC on January 1, 2024, and return each source ID and occurrence count ordered by ID.",
  },
  {
    name: "feature_ical_busy_periods",
    prompt:
      "Using the documented feature calendar and UTC calendar timezone, return interval source, busy type and start in epoch microseconds for January 1, 2024 from 08:00 to 13:00 UTC, ordered by start and source.",
  },
  {
    name: "feature_ical_available_slots",
    prompt:
      "Using the documented feature calendar and UTC calendar timezone, find available intervals of at least thirty minutes between 08:00 and 13:00 UTC on January 1, 2024. Return start in epoch microseconds and duration in minutes, ordered by start.",
  },
  {
    name: "feature_ical_calendar",
    prompt:
      "Generate one calendar named Exported from two SQL event objects with UIDs event-0 and event-1, title Planning, start January 1, 2024 at 09:00 UTC and timestamp December 1, 2023 at midnight UTC. Return its parsed event count.",
  },
];
