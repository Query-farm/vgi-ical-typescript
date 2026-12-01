import { expect, test } from "bun:test";
import ICAL from "ical.js";
import { availableSlots, busyPeriods, freebusy } from "../src/availability.ts";
import { alarms, attendees, diff, properties } from "../src/details.ts";
import { parseCalendar } from "../src/engine.ts";
import { addExport, combineExport, exportEvent, exportState, finishExport } from "../src/export.ts";
import { FEATURES_FEED } from "../src/feature-samples.ts";
import { occurrences } from "../src/occurrences.ts";

const bytes = (value: string) => new TextEncoder().encode(value);
const feed = (...items: string[]) =>
  bytes(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:test", ...items, "END:VCALENDAR"].join("\r\n"));
const event = (uid: string, ...properties: string[]) =>
  ["BEGIN:VEVENT", `UID:${uid}`, ...properties, "END:VEVENT"].join("\r\n");
const window = { start: Date.parse("2024-01-01T08:00:00Z"), end: Date.parse("2024-01-01T13:00:00Z") };
const intervals = (rows: Iterable<Record<string, unknown>>) =>
  [...rows].map((r) => [new Date(Number(r.dtstart)).toISOString(), new Date(Number(r.dtend)).toISOString()]);
const defaultEvent = { uid: "export-1", dtstart: "2024-01-01T09:00:00Z", dtstamp: "2023-12-01T00:00:00Z" };

test("attendee parameters, RFC defaults and delegation retain component identity", () => {
  const input = feed(
    event(
      "owner",
      'ATTENDEE;CN="Doe, Jane";DELEGATED-TO="mailto:a@example.com","mailto:b@example.com";ROLE=OPT-PARTICIPANT;PARTSTAT=DELEGATED;RSVP=TRUE:mailto:jane@example.com',
      "BEGIN:VALARM",
      "ACTION:EMAIL",
      "TRIGGER:-PT5M",
      "ATTENDEE:mailto:alarm@example.com",
      "END:VALARM",
    ),
  );
  const rows = [...attendees(input)];
  expect(rows[0]).toMatchObject({
    uid: "owner",
    common_name: "Doe, Jane",
    role: "OPT-PARTICIPANT",
    participation_status: "DELEGATED",
    rsvp: true,
    delegated_to: ["mailto:a@example.com", "mailto:b@example.com"],
  });
  expect(rows[1]).toMatchObject({
    component: "VALARM",
    uid: "owner",
    role: "REQ-PARTICIPANT",
    participation_status: "NEEDS-ACTION",
    rsvp: false,
  });
  expect(rows[0]?.component_path).not.toBe(rows[1]?.component_path);
});
test("property reader preserves parameters, repeated values, extensions and nested paths", () => {
  const rows = [
    ...properties(
      feed(
        event(
          "a",
          "X-TEST;X-PARAM=one:value",
          "CATEGORIES:A,B",
          "CATEGORIES:C",
          "BEGIN:VALARM",
          "ACTION:DISPLAY",
          "TRIGGER:-PT15M",
          "END:VALARM",
        ),
      ),
    ),
  ];
  expect(rows.find((r) => r.property === "X-TEST")).toMatchObject({
    values_json: '["value"]',
    parameters_json: '{"x-param":"one"}',
  });
  expect(rows.filter((r) => r.property === "CATEGORIES").map((r) => r.values_json)).toEqual(['["A","B"]', '["C"]']);
  expect(rows.find((r) => r.property === "TRIGGER")).toMatchObject({
    component_path: "VCALENDAR/VEVENT[0]/VALARM[0]",
    uid: "a",
  });
});
test("alarm definitions cover relative end triggers, absolute triggers, repeats and todo ownership", () => {
  const input = feed(
    "BEGIN:VTODO",
    "UID:todo",
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER;RELATED=END:-PT10M",
    "REPEAT:3",
    "DURATION:PT2M",
    "END:VALARM",
    "BEGIN:VALARM",
    "ACTION:EMAIL",
    "TRIGGER;VALUE=DATE-TIME:20240101T120000Z",
    "ATTENDEE:mailto:a@example.com",
    "ATTACH:https://example.com/document",
    "END:VALARM",
    "END:VTODO",
  );
  expect([...alarms(input)]).toMatchObject([
    {
      uid: "todo",
      trigger_type: "duration",
      trigger_duration: "-PT10M",
      related: "END",
      repeat_count: 3,
      repeat_duration: "PT2M",
      trigger_at: null,
    },
    {
      uid: "todo",
      trigger_type: "date-time",
      trigger_at: Date.parse("2024-01-01T12:00:00Z"),
      related: null,
      attendees: ["mailto:a@example.com"],
      attachments: ["https://example.com/document"],
    },
  ]);
});
test("free/busy periods handle durations, classifications and invalid bounds", () => {
  const input = feed(
    "BEGIN:VFREEBUSY",
    "UID:fb",
    "FREEBUSY:20240101T090000Z/PT1H,20240101T110000Z/PT30M",
    "FREEBUSY;FBTYPE=FREE:20240101T120000Z/PT1H",
    "END:VFREEBUSY",
  );
  expect([...freebusy(input)].map((r) => [r.busy_type, Number(r.dtend) - Number(r.dtstart)])).toEqual([
    ["BUSY", 3600000],
    ["BUSY", 1800000],
    ["FREE", 3600000],
  ]);
  expect([...busyPeriods(input, window, "UTC")]).toHaveLength(2);
  expect(() => [
    ...freebusy(feed("BEGIN:VFREEBUSY", "FREEBUSY:20240101T100000Z/20240101T090000Z", "END:VFREEBUSY")),
  ]).toThrow("Invalid FREEBUSY");
});
test("busy intervals include ongoing events, clip bounds, and exclude transparency/cancellation", () => {
  const input = feed(
    event("ongoing", "DTSTART:20231231T230000Z", "DTEND:20240101T090000Z"),
    event("clear", "DTSTART:20240101T080000Z", "DTEND:20240101T130000Z", "TRANSP:TRANSPARENT"),
    event("cancel", "DTSTART:20240101T080000Z", "STATUS:CANCELLED"),
    event("tentative", "DTSTART:20240101T120000Z", "DTEND:20240101T150000Z", "STATUS:TENTATIVE"),
  );
  const rows = [...busyPeriods(input, window, "UTC")];
  expect(rows.map((r) => [r.uid, r.busy_type])).toEqual([
    ["ongoing", "BUSY"],
    ["tentative", "BUSY-TENTATIVE"],
  ]);
  expect(intervals(rows)).toEqual([
    ["2024-01-01T08:00:00.000Z", "2024-01-01T09:00:00.000Z"],
    ["2024-01-01T12:00:00.000Z", "2024-01-01T13:00:00.000Z"],
  ]);
});
test("availability merges overlapping and adjacent intervals and filters by gap length", () => {
  const input = feed(
    event("a", "DTSTART:20240101T090000Z", "DTEND:20240101T100000Z"),
    event("b", "DTSTART:20240101T093000Z", "DTEND:20240101T110000Z"),
    event("c", "DTSTART:20240101T110000Z", "DTEND:20240101T123000Z"),
  );
  expect(intervals(availableSlots(input, window, "UTC", 45))).toEqual([
    ["2024-01-01T08:00:00.000Z", "2024-01-01T09:00:00.000Z"],
  ]);
  expect([...availableSlots(feed(), window, "UTC", 30)]).toEqual([
    { dtstart: window.start, dtend: window.end, duration_minutes: 300 },
  ]);
  expect([...availableSlots(null, window, "UTC", 30)]).toEqual([]);
  expect(() => [...availableSlots(bytes("garbage"), window, "UTC", 30)]).toThrow("unreadable calendar");
  expect(() => [...availableSlots(feed(), window, "Missing/Zone", 30)]).toThrow("calendar_timezone");
});
test("all-day availability uses the requested timezone through a 23-hour DST day", () => {
  const w = { start: Date.parse("2024-03-10T00:00:00Z"), end: Date.parse("2024-03-12T00:00:00Z") };
  const input = feed(event("day", "DTSTART;VALUE=DATE:20240310"));
  expect(intervals(busyPeriods(input, w, "America/New_York"))).toEqual([
    ["2024-03-10T05:00:00.000Z", "2024-03-11T04:00:00.000Z"],
  ]);
});
test("floating recurrences and UTC exclusions use the chosen calendar zone", () => {
  const w = { start: Date.parse("2024-03-09T00:00:00Z"), end: Date.parse("2024-03-12T00:00:00Z") };
  const input = feed(
    event(
      "floating",
      "DTSTART:20240309T090000",
      "DURATION:PT1H",
      "RRULE:FREQ=DAILY;COUNT=3",
      "EXDATE:20240310T130000Z",
    ),
  );
  expect(intervals(busyPeriods(input, w, "America/New_York"))).toEqual([
    ["2024-03-09T14:00:00.000Z", "2024-03-09T15:00:00.000Z"],
    ["2024-03-11T13:00:00.000Z", "2024-03-11T14:00:00.000Z"],
  ]);
});
test("calendar diff ignores folding and property order but reports semantic fields", () => {
  const a = feed(event("a", "SUMMARY:Long name", "DESCRIPTION:Before", "CATEGORIES:A,B"));
  const b = bytes(
    new TextDecoder()
      .decode(feed(event("a", "CATEGORIES:B,A", "DESCRIPTION:Before", "SUMMARY:Long ", " name")))
      .replaceAll("\r\n", "\n"),
  );
  expect([...diff(a, b)]).toEqual([]);
  const changed = [
    ...diff(a, feed(event("a", "SUMMARY:Long name", "DESCRIPTION:After", "CATEGORIES:A,B"), event("b", "SUMMARY:New"))),
  ];
  expect(changed.map((r) => [r.uid, r.change, r.property])).toEqual([
    ["a", "changed", "DESCRIPTION"],
    ["b", "added", null],
  ]);
  expect([...diff(feed(event("gone")), feed())][0]).toMatchObject({ uid: "gone", change: "removed", after_json: null });
  expect(() => [...diff(feed(event("a"), event("a")), feed())]).toThrow("unique");
  expect(() => [...diff(bytes("garbage"), feed())]).toThrow("unreadable");
});
test("calendar diff distinguishes recurrence overrides and detects nested alarm changes", () => {
  const a = bytes(FEATURES_FEED),
    b = bytes(FEATURES_FEED.replace("TRIGGER:-PT15M", "TRIGGER:-PT30M"));
  expect([...diff(a, b)].map((r) => r.property)).toEqual(["VALARM"]);
  const old = feed(event("same", "SUMMARY:Master"), event("same", "RECURRENCE-ID:20240101T090000Z", "SUMMARY:Old"));
  const next = feed(event("same", "RECURRENCE-ID:20240101T090000Z", "SUMMARY:New"), event("same", "SUMMARY:Master"));
  expect([...diff(old, next)]).toHaveLength(1);
});
test("export round-trips offsets, escaped text, lists and recurrence without changing UIDs", () => {
  const state = exportState();
  addExport(
    state,
    JSON.stringify({
      ...defaultEvent,
      dtstart: "2024-01-01 10:00:00+01",
      dtend: "2024-01-01T11:00:00+01:00",
      summary: "Café ☕\nA, B; C\\D",
      categories: ["A,B", "C"],
      attendees: ["mailto:a@example.com"],
      rrule: "FREQ=DAILY;COUNT=2",
    }),
  );
  const result = finishExport(state, "My calendar");
  expect(parseCalendar(result)).toMatchObject({
    calendarName: "My calendar",
    events: [
      {
        uid: "export-1",
        summary: "Café ☕\nA, B; C\\D",
        dtstart: Date.parse("2024-01-01T09:00:00Z"),
        categories: ["A,B", "C"],
      },
    ],
  });
  expect([...occurrences(result, { start: window.start, end: Date.parse("2024-01-03T00:00:00Z") })]).toHaveLength(2);
});
test("export folds Unicode at 75 octets with CRLF and preserves all-day dates", () => {
  const state = exportState();
  const summary = "🌍Café".repeat(80);
  addExport(
    state,
    JSON.stringify({ ...defaultEvent, all_day: true, dtstart: "2024-03-10", dtend: "2024-03-11", summary }),
  );
  const output = finishExport(state, "Unicode");
  const text = new TextDecoder().decode(output);
  expect(text.endsWith("\r\n")).toBe(true);
  expect(text.split("\r\n").every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
  expect(parseCalendar(output).events[0]).toMatchObject({
    summary,
    all_day: true,
    dtstart: Date.parse("2024-03-10T00:00:00Z"),
  });
});
test("export preserves embedded timezone rules for recurring wall times", () => {
  const definition = [
    "BEGIN:VTIMEZONE",
    "TZID:Custom/Eastern",
    "BEGIN:DAYLIGHT",
    "DTSTART:19700308T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU",
    "TZOFFSETFROM:-0500",
    "TZOFFSETTO:-0400",
    "END:DAYLIGHT",
    "BEGIN:STANDARD",
    "DTSTART:19701101T020000",
    "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
    "TZOFFSETFROM:-0400",
    "TZOFFSETTO:-0500",
    "END:STANDARD",
    "END:VTIMEZONE",
  ].join("\r\n");
  const state = exportState();
  addExport(
    state,
    JSON.stringify({
      ...defaultEvent,
      dtstart: "2024-03-09T09:00:00",
      duration: "PT1H",
      rrule: "FREQ=DAILY;COUNT=3",
      tzid: "Custom/Eastern",
      timezone_definition: definition,
    }),
  );
  const output = finishExport(state, "Zoned");
  expect(
    [
      ...occurrences(output, { start: Date.parse("2024-03-09T00:00:00Z"), end: Date.parse("2024-03-12T00:00:00Z") }),
    ].map((r) => new Date(Number(r.dtstart)).toISOString()),
  ).toEqual(["2024-03-09T14:00:00.000Z", "2024-03-10T13:00:00.000Z", "2024-03-11T13:00:00.000Z"]);
});
test("export combines deterministically and rejects duplicates and lossy or invalid fields", () => {
  const a = exportState(),
    b = exportState();
  addExport(a, JSON.stringify(defaultEvent));
  addExport(b, JSON.stringify({ ...defaultEvent, uid: "export-2" }));
  expect(finishExport(combineExport(a, b), "Combined")).toEqual(finishExport(combineExport(b, a), "Combined"));
  expect(() => finishExport(combineExport(a, a), "Duplicate")).toThrow("unique");
  for (const changes of [
    { uid: null },
    { uid: "x\r\nEND:VEVENT" },
    { dtstart: "2024-02-30T09:00:00Z" },
    { dtstart: "2024-01-01T09:00:00" },
    { dtstart: "2024-01-01T09:00:00.123Z" },
    { dtend: "2024-01-01T08:00:00Z" },
    { typo: "data" },
    { duration: "-PT1H" },
    { status: "UNKNOWN" },
    { rrule: "FREQ=DAILY;COUNT=0" },
    { rrule: "FREQ=DAILY;INTERVAL=0" },
    { rrule: "FREQ=DAILY;COUNT=-1" },
    { rrule: "FREQ=DAILY;UNTIL=20240230T000000Z" },
    { tzid: "America/New_York", dtstart: "2024-01-01T09:00:00" },
  ])
    expect(() => exportEvent(JSON.stringify({ ...defaultEvent, ...changes }))).toThrow();
  expect(parseCalendar(finishExport(exportState(), "Empty"))).toMatchObject({ events: [], error: null });
  expect(() => combineExport({ events: Array(10000).fill(""), bytes: 0 }, { events: [""], bytes: 0 })).toThrow("limit");
});
test("missing UIDs cannot collide with real recurrence series identifiers", () => {
  const input = feed(
    event("anonymous:0", "DTSTART:20240101T090000Z"),
    "BEGIN:VEVENT",
    "DTSTART:20240101T100000Z",
    "END:VEVENT",
  );
  expect([...occurrences(input, window)]).toHaveLength(2);
  expect(ICAL.Component.fromString(exportEvent(JSON.stringify(defaultEvent))).name).toBe("vcalendar");
});
