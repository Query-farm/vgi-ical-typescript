import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ICAL from "ical.js";
import { inspectCalendar, parseCalendar, readCalendar } from "../src/engine.ts";
import { occurrences } from "../src/occurrences.ts";
import { BATCH_ROWS, PageStore, type StoredRow } from "../src/spool.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const cal = (...lines: string[]) =>
  bytes(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:test", ...lines, "END:VCALENDAR"].join("\r\n"));
const event = (uid: string, ...lines: string[]) => ["BEGIN:VEVENT", `UID:${uid}`, ...lines, "END:VEVENT"].join("\r\n");
const window = { start: Date.parse("2024-01-01T00:00:00Z"), end: Date.parse("2024-02-01T00:00:00Z") };
const expand = (input: Uint8Array, options = window) =>
  [...occurrences(input, options)].sort((a, b) => Number(a.dtstart) - Number(b.dtstart));
const starts = (rows: ReturnType<typeof expand>) => rows.map((row) => new Date(Number(row.dtstart)).toISOString());

test("metadata only never converts dates or hydrates event properties", () => {
  const conversion = spyOn(ICAL.Time.prototype, "toUnixTime");
  try {
    const info = readCalendar(
      cal(event("a", "DTSTART;TZID=America/New_York:20240101T090000"), "BEGIN:VTODO", "END:VTODO"),
    ).info;
    expect(info).toMatchObject({ valid: true, event_count: 1, todo_count: 1 });
    expect(conversion).not.toHaveBeenCalled();
  } finally {
    conversion.mockRestore();
  }
});

test("inspection parses once and reports field-level loss", () => {
  const parse = spyOn(ICAL, "parse");
  try {
    const info = inspectCalendar(
      cal(event("bad", "DTSTART;TZID=Missing/Zone:20240101T090000", "DTEND:20240230T090000Z", "SEQUENCE:2147483648")),
    );
    expect(parse).toHaveBeenCalledTimes(1);
    expect(info.valid).toBe(true);
    expect(info.diagnostics.map((d) => [d.uid, d.property, d.code])).toEqual([
      ["bad", "DTSTART", "unknown_timezone"],
      ["bad", "DTEND", "invalid_datetime"],
      ["bad", "SEQUENCE", "invalid_integer"],
    ]);
  } finally {
    parse.mockRestore();
  }
});

test("unreadable paths and invalid documents have distinct diagnostics", () => {
  expect(inspectCalendar("/does/not/exist.ics").diagnostics[0]?.code).toBe("read_error");
  expect(inspectCalendar(bytes("garbage")).diagnostics[0]?.code).toBe("parse_error");
  expect(inspectCalendar(cal()).diagnostics).toEqual([]);
});

test("malformed integer syntax is never silently converted to zero", () => {
  for (const value of ["abc", "12abc", "", "1.5"]) {
    const input = cal(event("bad", `SEQUENCE:${value}`));
    expect(inspectCalendar(input)).toMatchObject({ valid: false, event_count: 0 });
    expect(parseCalendar(input).events).toEqual([]);
  }
});

test("inspection checks repeated properties and every date in a list", () => {
  const input = cal(
    event(
      "bad",
      "DTSTART:20240101T090000Z",
      "EXDATE:20240102T090000Z,20240230T090000Z",
      "EXDATE;TZID=Missing/Zone:20240103T090000",
    ),
  );
  expect(inspectCalendar(input).diagnostics.map((d) => d.code)).toEqual(["invalid_datetime", "unknown_timezone"]);
  expect(() => expand(input)).toThrow("valid EXDATE");
  expect(() => expand(cal(event("bad", "DTSTART:20240101T090000Z", "DTEND:20240230T100000Z")))).toThrow("valid DTEND");
});

test("Outlook Windows timezone identifiers use CLDR default mapping", () => {
  expect(parseCalendar(cal(event("a", "DTSTART;TZID=Eastern Standard Time:20240701T090000"))).events[0]?.dtstart).toBe(
    Date.parse("2024-07-01T13:00:00Z"),
  );
});

test("invalid periods and negative event durations cannot produce normalized occurrences", () => {
  for (const period of ["20240230T090000Z/PT1H", "20240101T100000Z/20240101T090000Z"]) {
    const input = cal(event("bad", "DTSTART:20240101T090000Z", `RDATE;VALUE=PERIOD:${period}`));
    expect(inspectCalendar(input).diagnostics[0]?.code).toBe("invalid_datetime");
    expect(() => expand(input)).toThrow("valid RDATE period");
  }
  expect(() => expand(cal(event("bad", "DTSTART:20240101T090000Z", "DURATION:-PT1H")))).toThrow("end must not precede");
  const input = cal(event("bad", "SEQUENCE:1", "SEQUENCE:2147483648"));
  expect(inspectCalendar(input).diagnostics[0]?.code).toBe("invalid_integer");
});

test("RRULE COUNT, UNTIL, RDATE union, EXDATE and duplicate elimination", () => {
  const rows = expand(
    cal(
      event(
        "a",
        "DTSTART:20240101T090000Z",
        "DURATION:PT1H",
        "RRULE:FREQ=DAILY;COUNT=3",
        "RDATE:20240101T090000Z,20240105T090000Z",
        "EXDATE:20240102T090000Z",
      ),
    ),
  );
  expect(starts(rows)).toEqual(["2024-01-01T09:00:00.000Z", "2024-01-03T09:00:00.000Z", "2024-01-05T09:00:00.000Z"]);
  expect(rows.every((row) => Number(row.dtend) - Number(row.dtstart) === 3600000)).toBe(true);
  expect(expand(cal(event("a", "DTSTART:20240101T090000Z", "RRULE:FREQ=DAILY;UNTIL=20240102T090000Z")))).toHaveLength(
    2,
  );
});

test("RDATE-only includes DTSTART and PERIOD supplies its own end", () => {
  const rows = expand(
    cal(event("a", "DTSTART:20240101T090000Z", "RDATE;VALUE=PERIOD:20240105T100000Z/20240105T123000Z")),
  );
  expect(starts(rows)).toEqual(["2024-01-01T09:00:00.000Z", "2024-01-05T10:00:00.000Z"]);
  expect(rows[1]?.dtend).toBe(Date.parse("2024-01-05T12:30:00Z"));
});

test("exceptions retain source fields, cancellation suppresses slots, other UIDs do not interfere", () => {
  const rows = expand(
    cal(
      event("a", "SUMMARY:Master", "DTSTART:20240101T090000Z", "DURATION:PT1H", "RRULE:FREQ=DAILY;COUNT=3"),
      event("a", "RECURRENCE-ID:20240102T090000Z", "DTSTART:20240102T110000Z"),
      event("a", "RECURRENCE-ID:20240103T090000Z", "STATUS:CANCELLED"),
      event("other", "DTSTART:20240101T090000Z", "RRULE:FREQ=DAILY;COUNT=3"),
    ),
  );
  const a = rows.filter((row) => row.uid === "a");
  expect(starts(a)).toEqual(["2024-01-01T09:00:00.000Z", "2024-01-02T11:00:00.000Z"]);
  expect(a[1]).toMatchObject({
    summary: "Master",
    recurrence_id: Date.parse("2024-01-02T09:00:00Z"),
    is_override: true,
    dtend: Date.parse("2024-01-02T12:00:00Z"),
  });
  expect(rows.filter((row) => row.uid === "other")).toHaveLength(3);
});

test("overrides moved into the window are included, moved out are excluded", () => {
  const rows = expand(
    cal(
      event("a", "DTSTART:20231201T090000Z", "RRULE:FREQ=MONTHLY;COUNT=4"),
      event("a", "RECURRENCE-ID:20240201T090000Z", "DTSTART:20240110T090000Z"),
      event("a", "RECURRENCE-ID:20240101T090000Z", "DTSTART:20240310T090000Z"),
    ),
  );
  expect(starts(rows)).toEqual(["2024-01-10T09:00:00.000Z"]);
});

test("THISANDFUTURE shifts later slots and duration; single overrides still win", () => {
  const rows = expand(
    cal(
      event("a", "DTSTART:20240101T090000Z", "DURATION:PT1H", "RRULE:FREQ=DAILY;COUNT=4"),
      event("a", "RECURRENCE-ID;RANGE=THISANDFUTURE:20240102T090000Z", "DTSTART:20240102T100000Z", "DURATION:PT2H"),
      event("a", "RECURRENCE-ID:20240103T090000Z", "DTSTART:20240103T120000Z"),
    ),
  );
  expect(starts(rows)).toEqual([
    "2024-01-01T09:00:00.000Z",
    "2024-01-02T10:00:00.000Z",
    "2024-01-03T12:00:00.000Z",
    "2024-01-04T10:00:00.000Z",
  ]);
  expect(rows[3]?.dtend).toBe(Date.parse("2024-01-04T12:00:00Z"));
});

test("cancelled series and THISANDFUTURE cancellation", () => {
  expect(expand(cal(event("a", "DTSTART:20240101T090000Z", "STATUS:CANCELLED", "RRULE:FREQ=DAILY;COUNT=3")))).toEqual(
    [],
  );
  expect(
    expand(
      cal(
        event("a", "DTSTART:20240101T090000Z", "RRULE:FREQ=DAILY;COUNT=3"),
        event("a", "RECURRENCE-ID;RANGE=THISANDFUTURE:20240102T090000Z", "STATUS:CANCELLED"),
      ),
    ),
  ).toHaveLength(1);
});

test("all-day defaults, window endpoints and duplicate revisions", () => {
  const rows = expand(
    cal(
      event("a", "SEQUENCE:1", "DTSTART;VALUE=DATE:20240101", "RRULE:FREQ=DAILY;COUNT=3"),
      event("a", "SEQUENCE:2", "DTSTART;VALUE=DATE:20240101", "RRULE:FREQ=DAILY;COUNT=2"),
    ),
    { start: window.start, end: Date.parse("2024-01-02T00:00:00Z") },
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ all_day: true, dtend: Date.parse("2024-01-02T00:00:00Z"), sequence: 2 });
});

test("daily recurrences stay at local time over DST, including UTC exceptions", () => {
  const rows = expand(
    cal(
      event(
        "a",
        "DTSTART;TZID=America/New_York:20240309T090000",
        "DURATION:PT1H",
        "RRULE:FREQ=DAILY;COUNT=3",
        "EXDATE:20240310T130000Z",
      ),
    ),
    { start: Date.parse("2024-03-01Z"), end: Date.parse("2024-04-01Z") },
  );
  expect(starts(rows)).toEqual(["2024-03-09T14:00:00.000Z", "2024-03-11T13:00:00.000Z"]);
});

test("limits fail instead of returning partial output, and invalid bounds fail early", () => {
  const input = cal(event("a", "DTSTART:20240101T090000Z", "RRULE:FREQ=DAILY"));
  expect(() => [...occurrences(input, { ...window, maxOccurrences: 2 })]).toThrow("max_occurrences");
  expect(() => [...occurrences(input, { ...window, maxSteps: 2 })]).toThrow("max_steps");
  expect(() => [...occurrences(input, { ...window, end: window.start })]).toThrow("window_start");
  expect(() => [...occurrences(input, { ...window, end: window.start + 3661 * 86400000 })]).toThrow("3660 days");
  expect(() => expand(cal(event("a", "DTSTART;TZID=Unknown/Zone:20240101T090000")))).toThrow("valid DTSTART");
});

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ical-spool-test-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
test("page store supports cross-process resume, replay, bounded cursors and cleanup", () => {
  const path = join(dir, "test.sqlite");
  const store = new PageStore(path);
  const cursor = store.write(
    new Uint8Array([1]),
    Array.from({ length: BATCH_ROWS * 2 + 3 }, (_, i) => ({ row: { uid: String(i) }, parent: i % 3 })),
  );
  expect(JSON.stringify(cursor).length).toBeLessThan(100);
  expect(cursor.total).toBe(3);
  expect(store.read(cursor)).toEqual(store.read(cursor));
  writeFileSync(join(dir, "cursor.json"), JSON.stringify(cursor));
  const code = `import {PageStore} from ${JSON.stringify(join(import.meta.dir, "../src/spool.ts"))}; const store = new PageStore(process.argv[1]); const c = JSON.parse(await Bun.file(process.argv[2]).text()); c.next=2; console.log(JSON.stringify(store.read(c))); store.close();`;
  const child = Bun.spawnSync([process.execPath, "-e", code, path, join(dir, "cursor.json")]);
  expect(child.exitCode).toBe(0);
  expect(JSON.parse(child.stdout.toString()).rows).toHaveLength(3);
  store.drop(cursor);
  expect(() => store.read(cursor)).toThrow("expired");
  store.close();
});
test("abandoned pages expire, and a failing iterator leaves no partial spool", () => {
  const path = join(dir, "expiry.sqlite");
  const store = new PageStore(path, 1000);
  const cursor = store.write(new Uint8Array([2]), [{ row: { uid: "one" } }]);
  expect(store.sweep(Date.now() + 2000)).toBe(1);
  expect(() => store.read(cursor)).toThrow("expired");
  function* failing(): Generator<StoredRow> {
    for (let i = 0; i < 1100; i++) yield { row: { i } };
    throw new Error("limit");
  }
  expect(() => store.write(new Uint8Array([3]), failing())).toThrow("limit");
  const db = new Database(path);
  expect(db.query("SELECT count(*) AS n FROM pages").get()).toEqual({ n: 0 });
  db.close();
  store.close();
});
