<p align="center">
  <a href="https://query.farm">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://query.farm/media-kit/logo/wordmark-dark.svg">
      <img src="https://query.farm/media-kit/logo/wordmark-light.svg" alt="Query.Farm" width="300">
    </picture>
  </a>
</p>

<h1 align="center">Parse iCalendar Feeds into Events, To-dos & Free Slots in DuckDB</h1>

<p align="center">
  <a href="https://github.com/Query-farm/vgi-ical-typescript/actions/workflows/ci.yml"><img src="https://github.com/Query-farm/vgi-ical-typescript/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/Query-farm/vgi-ical-typescript/releases/latest"><img src="https://img.shields.io/github/v/release/Query-farm/vgi-ical-typescript?sort=semver&color=45632F" alt="Latest release"></a>
  <a href="https://query.farm/products/orchard/connectors/ical-typescript/"><img src="https://img.shields.io/badge/docs-Orchard-D9A441" alt="Documentation on Orchard"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <a href="https://query.farm/vgi/"><img src="https://query.farm/media-kit/shields/vgi-worker.svg" alt="vgi worker: query.farm" height="20"></a>
</p>

<p align="center"><b>vgi-ical-typescript</b> · a <a href="https://query.farm/vgi/">VGI</a> worker by <a href="https://query.farm">Query.Farm</a></p>

Parse iCalendar files into events, to-dos and metadata from SQL. A TypeScript
reimplementation of [vgi-ical](https://github.com/Query-farm/vgi-ical), built on
[ICAL.js](https://github.com/kewisch/ical.js) and [Luxon](https://moment.github.io/luxon/).

<p align="center">
  <a href="https://query.farm/products/orchard/connectors/ical-typescript/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://query.farm/media-kit/products/orchard/orchard-banner-dark.png">
      <img src="https://query.farm/media-kit/products/orchard/orchard-banner-light.png" alt="Documentation and hosting on Orchard: every function and table with runnable examples; run it yourself or let Query.Farm host it" width="640">
    </picture>
  </a>
</p>

## Quick start

```sql
SET allow_extension_repositories = 'allowed';

CREATE EXTENSION REPOSITORY IF NOT EXISTS query_farm
    WITH PREFIX 'https://duckdb-extensions.query.farm';

INSTALL vgi FROM query_farm;
LOAD vgi FROM query_farm;

ATTACH 'ical' AS ical (
  TYPE vgi,
  LOCATION 'github-auto://Query-farm/vgi-ical-typescript'
);

-- Inspect one feed in one parse, returning validity, name, event and to-do
-- counts, error and structured diagnostics.
SELECT info.calendar_name, info.event_count, info.todo_count,
  len(info.diagnostics)
FROM (
  SELECT ical.main.ical_inspect(
    array_to_string(
      ['BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Query Farm//vgi-ical//EN',
      'X-WR-CALNAME:Team Calendar',
      'BEGIN:VEVENT',
      'UID:event-1@query.farm',
      'SUMMARY:Sprint Planning',
      'DESCRIPTION:Plan the next two-week sprint.',
      'DTSTART:20240115T093000Z',
      'DTEND:20240115T103000Z',
      'LOCATION:Conference Room A',
      'STATUS:CONFIRMED',
      'ORGANIZER:mailto:alice@query.farm',
      'ATTENDEE:mailto:bob@query.farm',
      'ATTENDEE:mailto:carol@query.farm',
      'RRULE:FREQ=WEEKLY;BYDAY=MO',
      'SEQUENCE:3',
      'END:VEVENT',
      'BEGIN:VTODO',
      'UID:todo-1@query.farm',
      'SUMMARY:Write release notes',
      'DUE:20240120T170000Z',
      'STATUS:NEEDS-ACTION',
      'PRIORITY:2',
      'PERCENT-COMPLETE:40',
      'END:VTODO',
      'END:VCALENDAR'],
      chr(10)
    )::BLOB
  ) AS info
);
```

## Documentation

- **[Orchard: Parse iCalendar Feeds into Events, To-dos & Free Slots](https://query.farm/products/orchard/connectors/ical-typescript/)**: every function and table, with examples you can run, and setup for each way to run the worker (release binary, signed Docker image, or your own server).
- [Catalog reference](https://query.farm/products/orchard/connectors/ical-typescript/#catalog): the full list of functions and tables with their arguments and columns.
- [What is VGI?](https://query.farm/vgi/): the protocol that connects workers like this one to DuckDB.

<p align="center">
  <a href="https://query.farm/vgi/"><img src="https://query.farm/media-kit/products/vgi/vgi-logo.png" alt="VGI: Vector Gateway Interface" width="160"></a>
</p>

## Development

```sh
make check   # everything CI runs: lint, unit tests, SQL tests, metadata lint
```

## License

MIT, see [LICENSE](LICENSE). Written by [Query.Farm](https://query.farm).

Copyright 2026 Query Farm LLC - https://query.farm
