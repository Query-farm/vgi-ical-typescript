import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Arguments, VgiClient } from "@query-farm/vgi";
import { subprocessConnect } from "@query-farm/vgi-rpc";
import { Settings } from "luxon";
import { parseCalendar } from "../src/engine.ts";
import { BATCH_ROWS } from "../src/functions.ts";
import { TEAM_FEED } from "../src/samples.ts";

const ROOT = join(import.meta.dir, "..");
const fixture = (name: string) => join(ROOT, "test/sql/data", `${name}.ics`);
const bytes = (source: string) => new TextEncoder().encode(source);
const calendar = (...lines: string[]) =>
  bytes(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:test", ...lines, "END:VCALENDAR", ""].join("\r\n"));
const event = (...lines: string[]) =>
  parseCalendar(calendar("BEGIN:VEVENT", "UID:test", ...lines, "END:VEVENT")).events[0];

test("rich event and todo retain every original field", () => {
  const parsed = parseCalendar(fixture("team"));
  expect(parsed.error).toBeNull();
  expect(parsed.calendarName).toBe("Team Calendar");
  expect(parsed.events).toEqual([
    {
      uid: "event-1@query.farm",
      summary: "Sprint Planning",
      description: "Plan the next two-week sprint.",
      dtstart: Date.parse("2024-01-15T09:30:00Z"),
      dtend: Date.parse("2024-01-15T10:30:00Z"),
      all_day: false,
      location: "Conference Room A",
      status: "CONFIRMED",
      organizer: "mailto:alice@query.farm",
      attendees: ["mailto:bob@query.farm", "mailto:carol@query.farm"],
      rrule: "FREQ=WEEKLY;BYDAY=MO",
      sequence: 3,
      categories: ["Engineering", "Planning"],
      url: "https://cal.query.farm/events/event-1",
      created: Date.parse("2024-01-01T08:00:00Z"),
      last_modified: Date.parse("2024-01-10T12:00:00Z"),
    },
  ]);
  expect(parsed.todos).toEqual([
    {
      uid: "todo-1@query.farm",
      summary: "Write release notes",
      due: Date.parse("2024-01-20T17:00:00Z"),
      status: "NEEDS-ACTION",
      priority: 2,
      percent_complete: 40,
    },
  ]);
  expect(parseCalendar(readFileSync(fixture("team")))).toEqual(parsed);
});

test("calendar names prefer X-WR-CALNAME, then nonblank PRODID", () => {
  expect(parseCalendar(calendar()).calendarName).toBe("test");
  expect(parseCalendar(calendar("X-WR-CALNAME:  ")).calendarName).toBe("test");
  expect(parseCalendar(calendar("X-WR-CALNAME:My calendar")).calendarName).toBe("My calendar");
  expect(parseCalendar(bytes("BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR")).calendarName).toBeNull();
});

test("missing fields, repeated fields, lists and durations", () => {
  expect(event()).toMatchObject({
    dtstart: null,
    dtend: null,
    all_day: false,
    sequence: null,
    attendees: [],
    categories: [],
  });
  expect(event("SUMMARY:first", "SUMMARY:second", "DURATION:PT1H", "SEQUENCE:2147483648")).toMatchObject({
    summary: "first",
    dtend: null,
    sequence: null,
  });
  expect(event("CATEGORIES:One, Two", "CATEGORIES:Three\\,Four", "ATTENDEE:")).toMatchObject({
    categories: ["One", "Two", "Three,Four"],
    attendees: [],
  });
});

test("unfolds lines and decodes Unicode and escaped text", () => {
  expect(event("SUMMARY:Café ", " continuation", "DESCRIPTION:First\\nSecond\\,Third\\;Fourth\\\\End")).toMatchObject({
    summary: "Café continuation",
    description: "First\nSecond,Third;Fourth\\End",
  });
  expect(parseCalendar(bytes(TEAM_FEED.replaceAll("\r\n", "\n"))).events).toHaveLength(1);
});

test("all-day dates stay at midnight UTC independently of local zone", () => {
  const zone = Settings.defaultZone;
  try {
    Settings.defaultZone = "Pacific/Honolulu";
    expect(parseCalendar(fixture("holiday")).events[0]).toMatchObject({
      dtstart: Date.parse("2024-07-04T00:00:00Z"),
      all_day: true,
    });
  } finally {
    Settings.defaultZone = zone;
  }
});

test("floating dates follow the worker zone; invalid dates do not roll over", () => {
  const zone = Settings.defaultZone;
  try {
    Settings.defaultZone = "America/New_York";
    expect(event("DTSTART:20240115T090000")?.dtstart).toBe(Date.parse("2024-01-15T14:00:00Z"));
    expect(event("DTSTART:20240230T090000")?.dtstart).toBeNull();
    expect(event("DTSTART;TZID=Unknown/Zone:20240115T090000")?.dtstart).toBeNull();
  } finally {
    Settings.defaultZone = zone;
  }
});

test("IANA zones handle winter, summer, gaps and ambiguous hours", () => {
  for (const [local, utc] of [
    ["20240115T090000", "2024-01-15T14:00:00Z"],
    ["20240715T090000", "2024-07-15T13:00:00Z"],
    ["20241103T013000", "2024-11-03T05:30:00Z"],
    ["20240310T023000", "2024-03-10T07:30:00Z"],
  ])
    expect(event(`DTSTART;TZID=America/New_York:${local}`)?.dtstart).toBe(Date.parse(utc ?? ""));
});

test("embedded timezones take precedence and do not leak between calendars", () => {
  expect(parseCalendar(fixture("zoned")).events[0]?.dtstart).toBe(Date.parse("2024-01-15T14:00:00Z"));
  const custom = calendar(
    "BEGIN:VTIMEZONE",
    "TZID:America/New_York",
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    "TZOFFSETFROM:+0230",
    "TZOFFSETTO:+0230",
    "END:STANDARD",
    "END:VTIMEZONE",
    "BEGIN:VEVENT",
    "DTSTART;TZID=America/New_York:20240115T090000",
    "END:VEVENT",
  );
  expect(parseCalendar(custom).events[0]?.dtstart).toBe(Date.parse("2024-01-15T06:30:00Z"));
  expect(event("DTSTART;TZID=America/New_York:20240115T090000")?.dtstart).toBe(Date.parse("2024-01-15T14:00:00Z"));
});

test("recurrence is preserved without expansion and duplicate UIDs retain separate rows", () => {
  const result = parseCalendar(
    calendar(
      "BEGIN:VEVENT",
      "UID:same",
      "RRULE:FREQ=DAILY;COUNT=50",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:same",
      "RECURRENCE-ID:20240101T000000Z",
      "END:VEVENT",
    ),
  );
  expect(result.events).toHaveLength(2);
  expect(result.events[0]?.rrule).toBe("FREQ=DAILY;COUNT=50");
});

test("empty calendar is valid, malformed envelopes and unreadable inputs fail softly", () => {
  expect(parseCalendar(calendar())).toMatchObject({ events: [], todos: [], error: null });
  for (const input of [
    null,
    "missing-file.ics",
    TEAM_FEED,
    bytes(""),
    bytes("garbage"),
    bytes("BEGIN:VCALENDAR\n"),
    bytes("BEGIN:VCARD\nEND:VCARD"),
    bytes(TEAM_FEED.replace("END:VEVENT", "END:VTODO")),
    new Uint8Array([255, 254]),
  ]) {
    const parsed = parseCalendar(input);
    expect(parsed.error).not.toBeNull();
    expect(parsed.events).toEqual([]);
    expect(parsed.todos).toEqual([]);
  }
});

describe("Arrow subprocess transport", () => {
  let client: VgiClient;
  beforeAll(() => {
    client = new VgiClient(subprocessConnect([process.execPath, "run", join(ROOT, "src/worker.ts")]));
  });
  afterAll(() => client?.close());

  test("typed BLOB input retains timestamps, arrays and integer values", async () => {
    const pages: Record<string, unknown>[][] = [];
    for await (const page of client.tableFunctionRows({
      functionName: "ical_events",
      arguments: new Arguments([readFileSync(fixture("team"))]),
      int64: "bigint",
    }))
      pages.push(page);
    expect(pages.flat()).toHaveLength(1);
    expect(pages[0]?.[0]).toMatchObject({
      summary: "Sprint Planning",
      sequence: 3,
      dtstart: Date.parse("2024-01-15T09:30:00Z"),
    });
    expect(Array.from(pages[0]?.[0]?.attendees as Iterable<string>)).toEqual([
      "mailto:bob@query.farm",
      "mailto:carol@query.farm",
    ]);
  });

  test("large feed crosses batch boundaries without losing or duplicating rows", async () => {
    const count = BATCH_ROWS * 2 + 19;
    const source = calendar(
      ...Array.from({ length: count }, (_, i) => `BEGIN:VEVENT\r\nUID:${i}\r\nDTSTART:20240115T093000Z\r\nEND:VEVENT`),
    );
    const uids: string[] = [];
    let pages = 0;
    for await (const page of client.tableFunctionRows({
      functionName: "ical_events",
      arguments: new Arguments([source]),
    })) {
      pages++;
      expect(page.length).toBeLessThanOrEqual(BATCH_ROWS);
      uids.push(...page.map((row) => String(row.uid)));
    }
    expect(pages).toBe(3);
    expect(uids).toEqual(Array.from({ length: count }, (_, i) => String(i)));
  });
});
