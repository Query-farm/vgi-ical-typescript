"""Deterministic, hand-written ICS corpus shared by the Java and TypeScript workers."""
from pathlib import Path
ROOT = Path(__file__).parent / 'data'
ROOT.mkdir(exist_ok=True)
def event(uid, *props):
    return ['BEGIN:VEVENT', f'UID:{uid}', *props, 'END:VEVENT']
def feed(name, *parts):
    lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:compatibility-fixture', f'X-WR-CALNAME:{name}']
    for part in parts:
        lines.extend(part)
    lines.append('END:VCALENDAR')
    (ROOT / f'{name}.ics').write_bytes(('\r\n'.join(lines)+'\r\n').encode())
zone = ['BEGIN:VTIMEZONE', 'TZID:Custom/Eastern', 'BEGIN:DAYLIGHT', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'END:DAYLIGHT', 'BEGIN:STANDARD', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'END:STANDARD', 'END:VTIMEZONE']
feed('recurring-timezone', zone, event('winter','DTSTART;TZID=Custom/Eastern:20240115T090000'), event('summer','DTSTART;TZID=Custom/Eastern:20240715T090000'))
feed('outlook', event('outlook','SUMMARY:Outlook meeting','DTSTART;TZID=Eastern Standard Time:20240715T090000'))
feed('historical', event('old-utc','DTSTART:19000101T120000Z'), event('old-zone','DTSTART;TZID=America/New_York:19000101T120000'), event('leap','DTSTART;VALUE=DATE:20000229'))
feed('folded-unicode',event('unicode','SUMMARY:Café ☕','DESCRIPTION:First\\nSecond\\,Third\\;Fourth','LOCATION:A long room',' name','CATEGORIES:Engineering,Planning'))
feed('recurrence-components',event('repeat','DTSTART:20240101T090000Z','RRULE:FREQ=DAILY;COUNT=3','RDATE:20240107T090000Z','EXDATE:20240102T090000Z'),event('repeat','RECURRENCE-ID:20240103T090000Z','DTSTART:20240103T120000Z'))
feed('floating',event('wall','DTSTART:20240115T090000','DTEND:20240115T100000'))
feed('duration',event('duration','DTSTART:20240115T090000Z','DURATION:PT2H'))
feed('minimal',event('minimal'))
feed('invalid-date',event('bad-date','DTSTART:20240230T090000Z'))
feed('invalid-integer',event('bad-int','DTSTART:20240101T090000Z','SEQUENCE:abc'))
feed('integer-overflow',event('overflow','SEQUENCE:2147483648'))
feed('unknown-timezone',event('unknown','DTSTART;TZID=Missing/Zone:20240101T090000'))
feed('escaped-category',event('category','CATEGORIES:One\\,Two,Three'))
(ROOT/'broken-envelope.ics').write_text('BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:broken\nEND:VTODO\nEND:VCALENDAR\n')
feed('empty')
