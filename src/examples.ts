import type { ViewDescriptor } from "@query-farm/vgi";
import { CATALOG_DOC_LLM, objectTags } from "./meta.ts";
import { OPS_FEED, sqlText, TEAM_FEED } from "./samples.ts";

export const AUDIT_SQL =
  "SELECT name, ical.main.is_valid_ical(feed::BLOB) AS valid, " +
  "ical.main.ical_calendar_name(feed::BLOB) AS calendar, ical.main.ical_event_count(feed::BLOB) AS events " +
  "FROM ical.main.example_calendars ORDER BY name";
const examples = [{ sql: AUDIT_SQL, description: "Audit the built-in feeds using all three scalar helpers." }];
export const exampleCalendars: ViewDescriptor = {
  name: "example_calendars",
  definition: `SELECT * FROM (VALUES
    ('team_calendar', 'Team Calendar', 1, 1, 'A weekly Sprint Planning event and an open release-notes to-do.', ${sqlText(TEAM_FEED)}),
    ('ops_calendar', 'Ops Calendar', 2, 1, 'A deploy, a retro and an open changelog to-do.', ${sqlText(OPS_FEED)})
  ) AS t(name, calendar_name, event_count, todo_count, description, feed)`,
  comment: "Curated example iCalendar feeds, ready to browse without files or credentials.",
  columnComments: {
    name: "Short sample identifier.",
    calendar_name: "Display name from X-WR-CALNAME.",
    event_count: "Number of VEVENT components.",
    todo_count: "Number of VTODO components.",
    description: "What the sample contains.",
    feed: "Raw ICS text; cast to BLOB for scalar helpers.",
  },
  tags: {
    ...objectTags({
      title: "Example iCalendar feeds",
      category: "metadata",
      keywords: "examples, samples, feeds, calendar, registry",
      docLlm: `Browse these samples first. ${CATALOG_DOC_LLM}`,
      docMd: `## Example calendars\n\n${CATALOG_DOC_LLM}`,
    }),
    "vgi.example_queries": JSON.stringify(examples),
    "vgi.executable_examples": JSON.stringify([
      {
        ...examples[0],
        expected_result: [
          ["ops_calendar", true, "Ops Calendar", 2],
          ["team_calendar", true, "Team Calendar", 1],
        ],
      },
    ]),
  },
};
