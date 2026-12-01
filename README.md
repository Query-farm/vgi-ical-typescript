# vgi-ical-typescript

A TypeScript reimplementation of [vgi-ical](https://github.com/Query-farm/vgi-ical),
using [vgi-typescript](https://github.com/Query-farm/vgi-typescript),
[ICAL.js](https://github.com/kewisch/ical.js) and [Luxon](https://moment.github.io/luxon/).
Parse iCalendar files into events, to-dos and metadata from SQL.

The SQL catalog remains `ical`, preserving the Java worker's five functions,
VARCHAR/BLOB overloads, output column names and types, and `example_calendars`
view. It also provides inspection, diagnostics, feed-column transforms, recurrence
expansion, attendee/property/alarm readers, availability, snapshot diffs, and
calendar generation from SQL groups. The runtime is Bun 1.3+;
dependencies come from npm and are locked in `bun.lock`. Java is needed only
for the optional differential test.

## Released worker

Download a standalone executable from the
[GitHub releases](https://github.com/Query-farm/vgi-ical-typescript/releases).
Archives include the Bun runtime; installing Bun or npm dependencies is unnecessary.
Builds are provided for Linux x86-64/ARM64, macOS ARM64, and Windows x86-64,
with SHA-256 checksums, Sigstore signatures, and build provenance.

After loading the VGI extension as shown below, attach the versioned release:

```sql
ATTACH 'ical' AS ical
  (TYPE vgi, LOCATION 'github-auto://Query-farm/vgi-ical-typescript@v0.1.0');
```

## Run locally

```sh
make build                    # bun install --frozen-lockfile
```

In stock DuckDB **2.0.0**:

```sql
SET allow_extension_repositories = 'allowed';
CREATE EXTENSION REPOSITORY IF NOT EXISTS query_farm
  WITH PREFIX 'https://duckdb-extensions.query.farm';
INSTALL vgi FROM query_farm;
LOAD vgi FROM query_farm;

ATTACH 'ical' AS ical
  (TYPE vgi, LOCATION '/absolute/path/vgi-ical-typescript/bin/vgi-ical-worker');

SELECT name, ical.main.ical_calendar_name(feed::BLOB) AS calendar,
       ical.main.ical_event_count(feed::BLOB) AS events,
       ical.main.is_valid_ical(feed::BLOB) AS valid
FROM ical.main.example_calendars
ORDER BY name;
```

Replace the absolute launcher path for other installations. In Haybarn
**2.0.1rc3**, use `INSTALL vgi FROM community; LOAD vgi;` before the same ATTACH.
For later DuckDB sessions use `LOAD vgi FROM query_farm`.

From the project directory these committed fixtures are ready to query:

```sql
SELECT summary, dtstart, location
FROM ical.main.ical_events('test/sql/data/team.ics')
ORDER BY dtstart;

SELECT summary, due, status, percent_complete
FROM ical.main.ical_todos('test/sql/data/team.ics')
ORDER BY due;

SELECT parse_filename(filename) AS file,
       ical.main.is_valid_ical(content) AS valid,
       ical.main.ical_event_count(content) AS events
FROM read_blob('test/sql/data/*.ics') ORDER BY file;
```

Input paths resolve in the **worker's working directory**. For HTTP workers
this is the server's filesystem. Prefer absolute paths or supply BLOB bytes.

## HTTP mode

Start the source launcher (or downloaded executable) on a local port:

```sh
bin/vgi-ical-worker --http --host 127.0.0.1 --port 8000
```

With the VGI extension loaded, connect and query a built-in sample:

```sql
INSTALL httpfs;
LOAD httpfs;
ATTACH 'ical' AS ical (TYPE vgi, LOCATION 'http://127.0.0.1:8000');
SELECT name, ical.main.ical_event_count(feed::BLOB) AS events
FROM ical.main.example_calendars ORDER BY name;
```

Container releases are available at `ghcr.io/query-farm/vgi-ical-typescript:0.1.0`:

```sh
docker run --rm -p 127.0.0.1:8000:8000 ghcr.io/query-farm/vgi-ical-typescript:0.1.0
```

See [Continuation storage](#continuation-storage) for shared spool and signing-key
requirements when using multiple processes or restarting an HTTP worker.

## SQL interface

Calendar readers accept either `path VARCHAR` or `content BLOB`. A reader's
VARCHAR feed argument denotes a worker-local file path; cast raw ICS text to BLOB.
The export aggregate accepts event JSON text and a calendar name. Unsupported types
fail at SQL bind time. Scalars accept columns. The `*_rows` transforms accept
columns in lateral joins. Other table functions require constant arguments;
`ical_occurrences` also requires two timestamp bounds.

| Function | Result | NULL input | Invalid/unreadable input |
|---|---|---|---|
| `ical_events` | One row per VEVENT | No rows | No rows |
| `ical_todos` | One row per VTODO | No rows | No rows |
| `ical_calendar_name` | VARCHAR; X-WR-CALNAME, then PRODID | NULL | NULL |
| `ical_event_count` | INTEGER; VEVENT count | NULL | 0 |
| `is_valid_ical` | BOOLEAN; parses as a calendar | NULL | false |
| `ical_inspect` | STRUCT; validity, name, counts, error, diagnostics | NULL | Invalid result with error |
| `ical_diagnostics` | Structured diagnostic rows | No rows | Error diagnostic |
| `ical_event_rows` | VEVENT rows associated with each source row | No rows | No rows |
| `ical_todo_rows` | VTODO rows associated with each source row | No rows | No rows |
| `ical_occurrences` | Expanded VEVENT starts in a bounded window | No rows | No rows for unparseable documents; invalid recurrence data raises an error |
| `ical_occurrence_rows` | Occurrences associated with each source feed and window | No rows | Same recurrence behavior; invalid bounds raise an error |
| `ical_attendees` | Participant details and delegation | No rows | No rows for unreadable documents |
| `ical_properties` | Decoded properties and parameters from all components | No rows | No rows |
| `ical_alarms` | Alarm definitions and repeat settings | No rows | No rows for unreadable documents |
| `ical_freebusy` | Published free/busy periods | No rows | No rows for unreadable documents; invalid periods raise an error |
| `ical_busy_periods` | Blocking intervals clipped to a window | No rows | Error |
| `ical_available_slots` | Maximal available intervals in a window | No rows | Error |
| `ical_diff` | Added, removed and changed components/properties | No rows if either input is NULL | Error |
| `ical_calendar` | Aggregate producing calendar bytes | Skips NULL rows; empty groups produce an empty calendar | Invalid event objects raise an error |

`ical_events` columns, in order:

| Column | SQL type |
|---|---|
| uid, summary, description | VARCHAR |
| dtstart, dtend | TIMESTAMP WITH TIME ZONE |
| all_day | BOOLEAN |
| location, status, organizer | VARCHAR |
| attendees | VARCHAR[] |
| rrule | VARCHAR |
| sequence | INTEGER |
| categories | VARCHAR[] |
| url | VARCHAR |
| created, last_modified | TIMESTAMP WITH TIME ZONE |

`ical_todos` columns: `uid VARCHAR`, `summary VARCHAR`,
`due TIMESTAMP WITH TIME ZONE`, `status VARCHAR`, `priority INTEGER`,
`percent_complete INTEGER`.

The `ical.main.example_calendars` view preserves the original team and ops
samples and its six columns: `name`, `calendar_name`, `event_count`,
`todo_count`, `description`, and raw ICS `feed` text.

### Inspect and diagnose

The three original scalars parse structure and count components without building
event rows or converting timestamps. `ical_inspect` parses once and additionally
checks properties, returning `valid BOOLEAN`, `calendar_name VARCHAR`,
`event_count INTEGER`, `todo_count INTEGER`, `error VARCHAR`, and `diagnostics`
as a list of structs. Counts include parsed components even when a field is
unusable. Validity is structural parseability, so a valid feed can have warnings.

Each diagnostic has `component`, `uid`, `property`, `severity`, `code`, and
`reason`, all VARCHAR. Codes include `read_error`, `parse_error`,
`unknown_timezone`, `invalid_datetime`, `invalid_integer`, and `invalid_property`.
Diagnostics identify properties where available; they do not include line numbers.

```sql
SELECT name, info.calendar_name, info.event_count, info.todo_count, info.diagnostics
FROM (SELECT name, ical.main.ical_inspect(feed::BLOB) AS info
      FROM ical.main.example_calendars)
ORDER BY name;

SELECT severity, code, reason
FROM ical.main.ical_diagnostics('garbage'::BLOB)
ORDER BY severity, code;
```

### Parse columns of feeds

The transforms emit the same columns as the original readers and retain the
input row's identity through VGI parent-row metadata. Project any source columns
through a lateral join; use a left join to retain sources producing no rows.

```sql
SELECT f.filename, e.uid, e.summary, e.dtstart
FROM read_blob('test/sql/data/*.ics') f
LEFT JOIN LATERAL ical.main.ical_event_rows(f.content) e ON true
ORDER BY f.filename, e.dtstart, e.uid;

SELECT f.name, t.summary, t.percent_complete
FROM ical.main.example_calendars f,
LATERAL ical.main.ical_todo_rows(f.feed::BLOB) t
ORDER BY f.name, t.summary;
```

### Expand recurrences

```sql
SELECT uid, summary, dtstart, dtend, recurrence_id, is_override
FROM ical.main.ical_occurrences(
  'test/sql/data/recurrence.ics',
  TIMESTAMPTZ '2024-01-01 00:00:00+00',
  TIMESTAMPTZ '2024-02-01 00:00:00+00',
  max_occurrences := 10000, max_steps := 100000)
ORDER BY dtstart, uid;
```

The window includes occurrence **starts** at the lower bound and excludes starts
at the upper bound; it is not an interval-overlap query. Output contains the event
columns plus `recurrence_id TIMESTAMPTZ` (original slot) and `is_override BOOLEAN`.
Unlike raw readers, expansion computes DTEND from explicit end, DURATION, or RFC
defaults: one day for a DATE start, zero duration for a date-time start.

- Applies RRULE, RDATE (including PERIOD), EXDATE, RECURRENCE-ID,
  RANGE=THISANDFUTURE, and STATUS:CANCELLED. Moved instances are selected by their
  new start, including moves into the window from outside it.
- Groups by UID and chooses the highest SEQUENCE for duplicate revisions;
  the last source component wins a tie. Override properties inherit missing
  fields and duration from the master. Local recurring times follow DST rules.
- Windows may span at most 3,660 days. `max_occurrences` defaults to 10,000 and
  accepts 1–100,000; `max_steps` defaults to 100,000 and accepts 1–1,000,000.
  The work budget applies to the whole feed, including candidates before the
  window. Very old, frequent series can require a larger budget.
- Exhausting either budget raises an error before any result page is emitted.
  A ten-second deadline is checked between library iterator steps; it is not
  a preemptive timeout inside ICAL.js. Internal searches also have a finite
  recurrence horizon. Unknown zones and invalid recurrence dates fail explicitly.

To expand many feeds, use `ical_occurrence_rows`. The feed and both timestamp
bounds can be columns. Named `max_occurrences` and `max_steps` options remain
constants, with independent budgets for each source row.

```sql
SELECT f.name, o.uid, o.summary, o.dtstart
FROM ical.main.example_calendars f,
LATERAL ical.main.ical_occurrence_rows(
  f.feed::BLOB,
  TIMESTAMPTZ '2024-01-01 00:00:00+00',
  TIMESTAMPTZ '2024-02-01 00:00:00+00') o
ORDER BY f.name, o.dtstart, o.uid;
```

## Attendees, properties and reminders

These readers accept the same path/BLOB inputs as the original readers. They
return `component_path`, `component`, owning `uid` and `recurrence_id` so nested
data and overrides can be distinguished. Component paths are document positions,
not stable identifiers across feed revisions.

- `ical_attendees` adds `attendee_index`, `uri`, `common_name`, `role`,
  `participation_status`, `rsvp`, `user_type`, `delegated_to`, `delegated_from`,
  `member_of`, `sent_by`, and `language`. Delegation and membership columns are
  VARCHAR lists. Omitted parameters use RFC defaults: required participant,
  needs action, individual, and RSVP false. Filter `component = 'VEVENT'` to
  distinguish meeting participants from alarm recipients.
- `ical_properties` adds `property_index`, uppercase `property`, `value_type`,
  `values_json`, and `parameters_json`. JSON columns are VARCHAR text containing
  decoded jCal data, including custom `X-*` fields. Repeated properties remain
  separate rows. Date/time values retain their local representation and TZID
  parameter; this is also useful for examining timezone definitions.
- `ical_alarms` adds `action`, `description`, `summary`, `trigger_type`,
  `trigger_at`, `trigger_duration`, `related`, `repeat_count`, `repeat_duration`,
  `attendees`, and `attachments`. Absolute triggers are TIMESTAMPTZ; relative
  triggers and repeat intervals remain RFC duration strings. RELATED defaults
  to START. REPEAT counts additional firings after the initial trigger. This
  function reads definitions; it does not calculate recurring reminder times.

```sql
SELECT uid, common_name, participation_status, user_type
FROM ical.main.ical_attendees('test/sql/data/extended/features.ics')
WHERE component = 'VEVENT' AND participation_status = 'NEEDS-ACTION'
ORDER BY uid, attendee_index;

SELECT component_path, property, values_json, parameters_json
FROM ical.main.ical_properties('test/sql/data/extended/features.ics')
WHERE property LIKE 'X-%'
ORDER BY component_path, property_index;

SELECT uid, action, trigger_duration, related, repeat_count
FROM ical.main.ical_alarms('test/sql/data/extended/features.ics')
ORDER BY component_path;
```

## Busy periods and available slots

`ical_freebusy(feed)` reads VFREEBUSY components as `uid`, `organizer`, `dtstart`,
`dtend`, and `busy_type`. Each FREEBUSY period becomes a row, including FREE
periods. Periods must use UTC date-times; duration-valued ends are resolved.

`ical_busy_periods(feed, window_start, window_end, calendar_timezone)` combines
published busy periods with expanded event intervals. Its columns are `uid`,
`summary`, `recurrence_id`, `dtstart`, `dtend`, `source`, and `busy_type`.
Intervals remain separate, making overlaps visible for conflict analysis.

Unlike occurrence-start queries, busy queries include events that began before
the lower bound and still overlap the window. Output intervals are clipped to
the window. Cancelled or TRANSPARENT events and FREE periods do not block time;
tentative events block as BUSY-TENTATIVE. Published FREE periods do not override
another event's busy interval. Zero-duration events do not block time.

The required `calendar_timezone` accepts IANA or Outlook names. It determines
local midnight for all-day dates and resolves floating events before matching
recurrence exclusions. A full all-day event can therefore block 23 or 25 hours
across a daylight-saving transition. Explicit event timezones retain their rules.

`ical_available_slots` takes the same arguments and the named option
`min_minutes := 30`. It merges overlapping and adjacent blocking intervals and
returns maximal gaps as `dtstart`, `dtend`, and `duration_minutes DOUBLE`. The
minimum filters whole gaps; it does not split them into fixed-size appointments.
Use the window to select business hours.

```sql
SELECT dtstart, dtend, duration_minutes
FROM ical.main.ical_available_slots(
  'test/sql/data/extended/features.ics',
  TIMESTAMPTZ '2024-01-01 08:00:00+00',
  TIMESTAMPTZ '2024-01-01 13:00:00+00',
  'America/New_York', min_minutes := 30)
ORDER BY dtstart;
```

Both functions accept the existing named recurrence budgets, with a maximum
window span of 3,660 days. Busy-period output also counts toward the occurrence
limit. An empty valid calendar makes the whole window available. Unreadable feeds
raise errors; they are not interpreted as empty calendars.

## Compare calendar snapshots

`ical_diff(before_feed, after_feed)` accepts two paths or two BLOBs. It returns
`component`, `uid`, `recurrence_key`, `change`, `property`, `before_json`, and
`after_json`. `change` is `added`, `removed`, or `changed`. Added/removed components
produce one row containing canonical component data; changed components produce
one row per changed property. Nested alarms and timezone observances are compared
as structured values.

Matching uses component type, UID (TZID for timezones), and typed RECURRENCE-ID.
`recurrence_key` preserves the identifier's type and timezone parameters as JSON.
Missing identifiers and duplicate identities raise errors rather than choosing
an arbitrary revision. Calendar-level properties are compared separately.
Folding, line endings, property order, and parameter order do not count as changes.
Timezone parameters, revision fields, and actual values remain significant.

```sql
SELECT uid, change, property, before_json, after_json
FROM ical.main.ical_diff('/calendars/previous.ics', '/calendars/current.ics')
ORDER BY component, uid, recurrence_key, property;
```

## Generate calendars from SQL

`ical_calendar(event_json VARCHAR, calendar_name VARCHAR) -> BLOB` is an
aggregate: each non-null input row describes one VEVENT, and each SQL group
produces one UTF-8 ICS document. `calendar_name` must be constant. Use DuckDB's
JSON extension to turn selected SQL columns into event objects:

```sql
LOAD json;
SELECT ical.main.ical_calendar(
  to_json(struct_pack(
    uid := 'event-' || i,
    summary := 'Planning',
    dtstart := TIMESTAMPTZ '2024-01-01 09:00:00+00',
    dtend := TIMESTAMPTZ '2024-01-01 10:00:00+00',
    dtstamp := TIMESTAMPTZ '2023-12-01 00:00:00+00'
  ))::VARCHAR,
  'Exported calendar'
) AS calendar_bytes
FROM range(2) t(i);
```

Save the returned bytes with your SQL client. The aggregate itself does not
write a server file. Supported event object fields:

| Fields | Values |
|---|---|
| `uid`, `dtstart`, `dtstamp` | Required; stable UID and date/time strings |
| `dtend` or `duration` | Exclusive end or positive RFC duration; mutually exclusive |
| `all_day` | Boolean; start/end/recurrence dates use YYYY-MM-DD when true |
| `summary`, `description`, `location`, `url`, `organizer` | Strings |
| `status` | CONFIRMED, TENTATIVE, or CANCELLED |
| `attendees`, `categories` | Arrays of address/category strings |
| `sequence` | Nonnegative signed 32-bit integer |
| `rrule`, `rdate`, `exdate`, `recurrence_id` | Rule string, date arrays, and override slot |
| `transparency` | OPAQUE or TRANSPARENT |
| `created`, `last_modified` | Date/time strings with offsets |
| `tzid`, `timezone_definition` | Local-time timezone ID and its complete matching VTIMEZONE component |

Timed values accept ISO strings or DuckDB JSON timestamp strings, with explicit
offsets, and are normalized to UTC. Subsecond values are rejected to prevent
silent precision loss. DTSTAMP is required so the caller controls revision time.
UIDs are preserved; duplicate UID/RECURRENCE-ID pairs are rejected.

For recurring wall times that follow timezone transitions, supply local ISO
start/end/recurrence strings, `tzid`, and a matching `timezone_definition` string.
The definition is embedded once per timezone, with conflicting definitions
rejected. This avoids converting a local daily rule into a fixed UTC schedule.
Automatic VTIMEZONE generation from IANA names is not included. All-day events
use DATE values without TZID; their DTSTAMP still requires an explicit offset.

Export uses ICAL.js escaping, CRLF endings, and folding at 75 UTF-8 octets without
splitting Unicode characters. Component order is deterministic across aggregate
combination order. NULL input rows are skipped; an empty group returns a valid
empty calendar. Each group is limited to 10,000 events and 16 MiB of serialized
fragments/output. Invalid dates, malformed rules, unknown event fields and
conflicting definitions raise errors.

## Calendar behavior

- Timestamps use Arrow microseconds at UTC. SQL display follows the session timezone.
- DATE values use midnight UTC. A DATE-valued DTSTART sets `all_day = true`.
- UTC values are preserved. Embedded VTIMEZONE definitions take precedence over
  IANA timezone data, and remain scoped to their calendar. Luxon resolves IANA
  names when no definition is embedded. Outlook names such as `Eastern Standard
  Time` use the CLDR world/default mapping from `windows-iana`.
- Floating values use the worker's local timezone. Set `TZ=America/New_York`
  when starting the worker to choose it. Ambiguous IANA fall-back hours use the
  earlier instant; nonexistent spring-forward times shift forward.
- Unknown timezone IDs and unreadable dates produce NULL timestamps.
- Missing properties produce NULL; missing attendee/category lists are empty.
  Repeated attendees and category properties preserve source order. Escaped
  commas inside category names remain part of a single category.
- In raw readers, RRULE is returned without expanding occurrences. Duplicate UIDs and recurrence
  overrides remain separate rows. DTEND is not inferred from DURATION.
- Folded lines, LF/CRLF, escaped text, Unicode and optional fields are supported.
  Validity means parseable calendar structure, not full RFC validation. ICAL.js
  and iCal4j differ in their tolerance of malformed exports; identical behavior
  for every malformed document is not promised.
- Parsing buffers one complete feed. Results are emitted in batches of up to
  1,024 rows. Use `ORDER BY` when result order matters.

## Continuation storage

Result pages live in an execution-scoped SQLite spool using Bun's built-in
SQLite driver. Continuation state contains only an opaque spool ID, page index
and page count. It no longer serializes all output rows on every exchange.
Row transforms accept up to sixteen source rows per input batch and spool their
output incrementally. The ICAL.js document tree still uses memory proportional
to the input; this is not a streaming ICS parser. BLOB arguments can also remain
in SDK continuation payloads, so use worker-local paths for large resident feeds.

`ICAL_SPOOL_DIR` selects the directory; the default is a per-user directory
under the OS temporary directory. Normal table completion deletes its pages.
Row transforms delete the preceding input batch's pages when the next batch
arrives. Abandoned scans and the final transform batch have a thirty-minute idle
lease, renewed on reads. Expired pages are swept lazily when another scan starts
(at most once per minute). Reads are non-destructive, allowing retries while a
scan remains active. Temporary disk capacity must accommodate parsed results.

HTTP processes on the same host can resume each other's scans when they share
`ICAL_SPOOL_DIR` and the same SDK `VGI_SIGNING_KEY`. A stable signing key is also
needed across restarts. These SQLite spools are **not** cross-host object storage;
do not place the database on a network filesystem. Independent hosts need sticky
routing and their own spool, or a different storage backend. Missing or expired
state returns a clear error requiring the query to be rerun.

## Tests and development

```sh
make check          # format/lint, strict TypeScript, unit tests, all transports, metadata
make test-unit
make test-sql TRANSPORT=stdio   # also launch or http
make lint-explain
make test-duckdb     # stock DuckDB 2.0.0, signed VGI from query_farm
make test-compat     # Java reference comparison; needs a built reference jar
make bench           # HTTP bytes, sampled worker RSS, metadata timings
```

`make check` uses **Haybarn 2.0.1rc3**, not stock DuckDB. The original Java
worker's five SQL test files and fixtures are retained, with transport setup
adapted to this starter. Additional tests cover empty input, multiple batches,
DST, embedded zone isolation, Outlook zones, recurrence exceptions and limits,
field diagnostics, source association, page replay and process replacement. The original
starter demonstration and its tests are retained under `examples/starter_demo`.

`make test-duckdb` runs the standalone verifier from the vgi-worker skill against
`vgi-worker.json` and writes `verification.json`, including the engine, extension
version, platform, exact ATTACH and assertion results. It checks both file and
BLOB inputs and timestamp units. The verifier uses Python as a test driver;
the worker itself is TypeScript.

CI runs both the Haybarn transport matrix and stock DuckDB verification. A separate
job builds Java `vgi-ical` at commit
`d9071f5c3306ee1efeddcb0eaa2049442553a9a5` and compares all original output fields,
metadata, and path/BLOB overloads against the shared corpus. The Java reference
uses **Haybarn 2.0.0rc11** because its SDK speaks protocol 3.3; TypeScript uses
**stock DuckDB 2.0.0** with protocol 3.4. Neither worker's SDK is upgraded for testing.

To run that comparison locally, build the reference with Java 21 and
`./gradlew --no-daemon shadowJar`, then run:

```sh
JAVA_JAR=/absolute/path/vgi-ical-0.4.1-all.jar make test-compat
```

The default jar is in the sibling `vgi-ical` checkout. Set `JAVA` to override the
Java executable. `compatibility-report.json` records actual results. Four intentional
differences have exact snapshots and explanations in
`test/compat/expected-differences.json`: escaped commas stay in one category,
overflowing integers produce a null field and warning, impossible dates remain
null, and unknown timezones remain null. Java splits escaped categories, rejects
overflowing documents, and normalizes or guesses the latter two values. Unexpected
differences and stale exceptions fail the comparison.

`make bench` writes `benchmark-report.json`. It compares a reconstruction of the
old all-pages-in-state pager with the current spool using the same parser, SDK,
schema, and ordered-UID assertions. It records actual HTTP application-body bytes
for the complete scan and continuation exchanges separately, elapsed scan time,
sampled peak worker RSS, and median metadata timings. RSS sampling may miss short
peaks; the results are local measurements, not throughput guarantees. Override
feed sizes with `bun bench/run.ts 1000 10000`.

Measured on 2026-11-30 with Bun 1.3.14 on macOS ARM64, for 10,000 events:

| Measurement | Original paging strategy | Disk spool |
|---|---:|---:|
| Largest continuation request, bytes | 47,040 | 6,552 |
| Complete scan request bodies, bytes | 482,656 | 77,776 |
| Complete scan response bodies, bytes | 2,083,568 | 1,678,752 |
| Sampled peak worker RSS, KiB | 357,232 | 319,120 |

The same run measured 425 ms for three legacy metadata calls, 123 ms for three
lightweight calls, and 125 ms for one detailed `ical_inspect` call (medians).
The full measurements and methodology are in [benchmark-report.json](benchmark-report.json).

Implementation: `src/engine.ts` parses calendars, `src/functions.ts` and
`src/feature-functions.ts` define SQL overloads, `src/sql.ts` shares batching and
metadata helpers, and `src/spool.ts` manages disk pages. `src/occurrences.ts`
expands recurrences, `src/details.ts` reads component details and compares feeds,
`src/availability.ts` computes intervals, and `src/export.ts` builds calendars.
Arrow types live in `src/schemas.ts` and `src/detail-schemas.ts`;
`src/catalog.ts` assembles discovery metadata and the examples view.

The worker also supports `bin/vgi-ical-worker --http --host 127.0.0.1 --port 8000`
and `--unix PATH`. Diagnostics go to stderr; stdio stdout is reserved for Arrow.

Starter: [Query-farm/vgi-starter-typescript](https://github.com/Query-farm/vgi-starter-typescript),
revision `892bb723f86f9b9c279bd7a97a66545b113f3ccc`, initialized with `NAME=ical`.
Its SDK constraint is preserved: `@query-farm/vgi ~0.52.0`, resolved to **0.52.1**.
The other added runtime dependencies resolve to **ical.js 2.2.1** and
**luxon 3.7.2**, plus **windows-iana 5.1.0** for CLDR timezone mappings.
Use `make template-diff` before changing SDK protocol versions.

## Support

Report issues on [GitHub](https://github.com/Query-farm/vgi-ical-typescript/issues).
Include the failing SQL, a minimal non-sensitive ICS fixture,
engine/extension versions, and `verification.json` where relevant.

## License

MIT, matching the original worker. ICAL.js is MPL-2.0, Luxon and windows-iana are MIT, and the
VGI SDK ships its own license. Starter recipes retain their original 0BSD origin.
