#!/usr/bin/env python3
"""Compare actual Java/TypeScript SQL workers using their pinned, compatible engines.

The original Java reference is vgi-ical commit d9071f5c3306ee1efeddcb0eaa2049442553a9a5.
Known parser differences require exact results for BOTH implementations plus a reason.
"""
import argparse
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
REFERENCE = 'd9071f5c3306ee1efeddcb0eaa2049442553a9a5'
EXPECTED = ROOT / 'test/compat/expected-differences.json'

def collect(side, jar, java):
    if side == 'java':
        import haybarn as engine
    else:
        import duckdb as engine
    os.environ['TZ'] = 'UTC'
    c = engine.connect()
    if side == 'java':
        c.execute('INSTALL vgi FROM community'); c.execute('LOAD vgi')
        argv = [java, '-Duser.timezone=UTC', '-jar', str(jar)]
    else:
        c.execute("SET allow_extension_repositories = 'allowed'")
        c.execute("CREATE EXTENSION REPOSITORY IF NOT EXISTS query_farm WITH PREFIX 'https://duckdb-extensions.query.farm'")
        c.execute('INSTALL vgi FROM query_farm'); c.execute('LOAD vgi FROM query_farm')
        argv = [str(ROOT/'bin/vgi-ical-worker')]
    command = shlex.join(argv).replace("'", "''")
    c.execute(f"ATTACH 'ical' AS ical (TYPE vgi, LOCATION '{command}')")
    result = {}
    fixtures = sorted((ROOT/'test/compat/data').glob('*.ics')) + sorted((ROOT/'test/sql/data').glob('*.ics'))
    for file in fixtures:
        data = {}
        queries = {
          'metadata': 'SELECT ical.main.is_valid_ical(?), ical.main.ical_calendar_name(?), ical.main.ical_event_count(?)',
          'events': 'SELECT uid, summary, description, epoch_us(dtstart), epoch_us(dtend), all_day, location, status, organizer, attendees, rrule, sequence, categories, url, epoch_us(created), epoch_us(last_modified) FROM ical.main.ical_events(?) ORDER BY ALL',
          'todos': 'SELECT uid, summary, epoch_us(due), status, priority, percent_complete FROM ical.main.ical_todos(?) ORDER BY ALL',
        }
        for name, sql in queries.items():
            results = []
            for value in [str(file), file.read_bytes()]:
                rows = c.execute(sql, [value] * sql.count('?')).fetchall()
                results.append(json.loads(json.dumps(rows)))
            if results[0] != results[1]:
                raise AssertionError(f'{side}: path/BLOB disagreement in {file.name} {name}')
            data[name] = results[0]
        result[str(file.relative_to(ROOT))] = data
    c.close()
    return {'engine': side, 'engine_version': engine.__version__, 'cases': result}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--java-jar', type=Path, default=Path(os.environ.get('JAVA_JAR', ROOT.parent/'vgi-ical/build/libs/vgi-ical-0.4.1-all.jar')))
    parser.add_argument('--java', default=os.environ.get('JAVA', 'java'))
    parser.add_argument('--collect', choices=['java','typescript'])
    parser.add_argument('--output', type=Path, default=ROOT/'compatibility-report.json')
    args = parser.parse_args()
    if not args.java_jar.is_file(): parser.error('Build the pinned Java reference and set JAVA_JAR or --java-jar')
    if args.collect:
        print(json.dumps(collect(args.collect, args.java_jar.resolve(), args.java)))
        return
    reports = {}
    for side, package in [('java','haybarn==2.0.0rc11'),('typescript','duckdb==2.0.0')]:
        child = subprocess.run(['uv','run','--no-project','--with',package,'python',__file__,'--collect',side,'--java-jar',str(args.java_jar.resolve()),'--java',args.java],cwd=ROOT,text=True,capture_output=True,timeout=180,env={**os.environ,'TZ':'UTC'})
        if child.returncode:
            raise RuntimeError(f'{side} reference failed:\n{child.stderr}\n{child.stdout}')
        reports[side] = json.loads(child.stdout)
    known = json.loads(EXPECTED.read_text()) if EXPECTED.exists() else {}
    differences = {}; failures = []; matches = 0; used = set()
    for case, actual in reports['typescript']['cases'].items():
        reference = reports['java']['cases'][case]
        if actual == reference:
            matches += 1
            if case in known: failures.append(f'Stale expected difference: {case}')
        else:
            differences[case] = {'java': reference, 'typescript': actual}
            expected = known.get(case)
            if expected and expected.get('reason') and expected['java'] == reference and expected['typescript'] == actual:
                used.add(case)
            else: failures.append(f'Unexpected difference: {case}')
    for case in known.keys() - reports['typescript']['cases'].keys(): failures.append(f'Missing fixture: {case}')
    report = {'status':'failed' if failures else 'passed','reference_commit':REFERENCE,'engines':{s:r['engine_version'] for s,r in reports.items()},'fixtures':len(reports['typescript']['cases']),'identical':matches,'documented_differences':len(used),'differences':differences,'failures':failures}
    args.output.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps({k:v for k,v in report.items() if k!='differences'},indent=2))
    sys.exit(bool(failures))
if __name__ == '__main__': main()
