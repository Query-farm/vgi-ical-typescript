export const FEATURES_FEED = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Query Farm//Features//EN",
  "X-WR-CALNAME:Demo",
  "BEGIN:VEVENT",
  "UID:demo",
  "DTSTAMP:20231201T000000Z",
  "SUMMARY:Planning",
  "DTSTART:20240101T090000Z",
  "DTEND:20240101T100000Z",
  "RRULE:FREQ=DAILY;COUNT=2",
  'ATTENDEE;CN="Alice Example";PARTSTAT=ACCEPTED:mailto:alice@example.com',
  'ATTENDEE;CN="Room A";CUTYPE=ROOM;RSVP=TRUE:mailto:room@example.com',
  "X-PROJECT:Calendar",
  "BEGIN:VALARM",
  "ACTION:DISPLAY",
  "DESCRIPTION:Prepare",
  "TRIGGER:-PT15M",
  "REPEAT:2",
  "DURATION:PT5M",
  "END:VALARM",
  "END:VEVENT",
  "BEGIN:VFREEBUSY",
  "UID:busy",
  "ORGANIZER:mailto:alice@example.com",
  "FREEBUSY;FBTYPE=BUSY-UNAVAILABLE:20240101T110000Z/20240101T120000Z",
  "END:VFREEBUSY",
  "END:VCALENDAR",
].join("\r\n");
export function blobSql(feed: string): string {
  return `array_to_string([${feed
    .split(/\r?\n/)
    .map((line) => `'${line.replaceAll("'", "''")}'`)
    .join(",")}], chr(10))::BLOB`;
}
export const FEATURES_SQL = blobSql(FEATURES_FEED);
export const START_SQL = "TIMESTAMPTZ '2024-01-01 08:00:00+00'";
export const END_SQL = "TIMESTAMPTZ '2024-01-01 13:00:00+00'";
