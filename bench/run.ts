/** Measured HTTP application-body bytes and sampled worker RSS, without compression.
 * Run on macOS/Linux: bun bench/run.ts [1000 10000]. Writes benchmark-report.json.
 */
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Arguments, VgiClient } from "@query-farm/vgi";
import { httpConnect } from "@query-farm/vgi-rpc";
import { inspectCalendar, parseCalendar, readCalendar } from "../src/engine.ts";

const root = join(import.meta.dir, "..");
const dir = mkdtempSync(join(tmpdir(), "ical-bench-"));
const sizes = process.argv.slice(2).map(Number);
if (!sizes.length) sizes.push(1000, 10000);
assert(sizes.every((n) => Number.isInteger(n) && n > 0 && n <= 100000));

async function measure(strategy: "legacy" | "spooled", path: string, count: number) {
  const child = Bun.spawn(
    [
      process.execPath,
      "run",
      strategy === "legacy" ? "bench/legacy_worker.ts" : "src/worker.ts",
      "--http",
      "--port",
      "0",
    ],
    { cwd: root, env: { ...process.env, ICAL_SPOOL_DIR: dir }, stdout: "pipe", stderr: "inherit" },
  );
  let client: VgiClient | undefined;
  let peakRssKiB = 0;
  const sample = () => {
    const p = Bun.spawnSync(["ps", "-o", "rss=", "-p", String(child.pid)]);
    if (p.exitCode === 0) peakRssKiB = Math.max(peakRssKiB, Number(p.stdout.toString().trim()));
  };
  const timer = setInterval(sample, 25);
  try {
    const reader = child.stdout.getReader();
    let output = "";
    let port: string | undefined;
    const ready = async () => {
      while (!port) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Worker exited before listening");
        output += new TextDecoder().decode(chunk.value);
        port = /PORT:(\d+)/.exec(output)?.[1];
      }
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ready(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error("Worker startup timed out")), 15000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      reader.releaseLock();
    }
    const exchanges: { path: string; request: number; response: number }[] = [];
    const measuredFetch = Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const request = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
        const requestBytes = (await request.clone().arrayBuffer()).byteLength;
        const response = await fetch(request);
        const responseBytes = (await response.clone().arrayBuffer()).byteLength;
        exchanges.push({ path: new URL(request.url).pathname, request: requestBytes, response: responseBytes });
        return response;
      },
      { preconnect: fetch.preconnect },
    );
    client = new VgiClient(httpConnect(`http://127.0.0.1:${port}`, { fetch: measuredFetch }));
    const begin = performance.now();
    let rows = 0;
    let sum = 0;
    for await (const page of client.tableFunctionRows({
      functionName: "ical_events",
      arguments: new Arguments([path]),
    })) {
      for (const row of page) {
        assert.equal(row.uid, `event-${rows}`);
        sum += Number(row.sequence);
        rows++;
      }
      sample();
    }
    assert.equal(rows, count);
    assert.equal(sum, (count * (count - 1)) / 2);
    const milliseconds = performance.now() - begin;
    const continuation = exchanges.filter((r) => r.path.includes("exchange"));
    const scan = exchanges.filter((r) => r.path.startsWith("/vgi.v3/init/"));
    assert(continuation.length > 0, "No HTTP exchange requests measured");
    return {
      strategy,
      rows,
      milliseconds,
      peak_rss_kib: peakRssKiB,
      exchange_requests: continuation.length,
      request_body_bytes: continuation.reduce((n, r) => n + r.request, 0),
      response_body_bytes: continuation.reduce((n, r) => n + r.response, 0),
      max_request_body_bytes: Math.max(...continuation.map((r) => r.request)),
      scan_request_body_bytes: scan.reduce((n, r) => n + r.request, 0),
      scan_response_body_bytes: scan.reduce((n, r) => n + r.response, 0),
    };
  } finally {
    clearInterval(timer);
    client?.close();
    child.kill();
    await child.exited;
  }
}

try {
  const measurements = [];
  const metadata = [];
  for (const count of sizes) {
    const source = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:benchmark",
      ...Array.from(
        { length: count },
        (_, i) =>
          `BEGIN:VEVENT\r\nUID:event-${i}\r\nSUMMARY:Benchmark event ${i}\r\nDTSTART:20240101T090000Z\r\nDTEND:20240101T100000Z\r\nATTENDEE:mailto:one@example.com\r\nCATEGORIES:Benchmark,Calendar\r\nSEQUENCE:${i}\r\nEND:VEVENT`,
      ),
      "END:VCALENDAR",
    ].join("\r\n");
    const path = join(dir, `feed-${count}.ics`);
    writeFileSync(path, source);
    for (const strategy of ["legacy", "spooled"] as const) measurements.push(await measure(strategy, path, count));
    const input = new TextEncoder().encode(source);
    for (const strategy of ["legacy_three_scalars", "lightweight_three_scalars", "combined_inspect"] as const) {
      const run = () => {
        if (strategy === "legacy_three_scalars") {
          parseCalendar(input);
          parseCalendar(input);
          assert.equal(parseCalendar(input).events.length, count);
        } else if (strategy === "lightweight_three_scalars") {
          readCalendar(input);
          readCalendar(input);
          assert.equal(readCalendar(input).info.event_count, count);
        } else assert.equal(inspectCalendar(input).event_count, count);
      };
      run(); // warm the parser before measuring
      const samples = [];
      for (let i = 0; i < 5; i++) {
        const start = performance.now();
        run();
        samples.push(performance.now() - start);
      }
      metadata.push({ rows: count, strategy, median_ms: samples.sort((a, b) => a - b)[2] });
    }
  }
  const report = {
    measured_at: new Date().toISOString(),
    bun: Bun.version,
    platform: `${process.platform}-${process.arch}`,
    method:
      "Reconstructed legacy JSON-page state versus current disk pages, same parser/SDK/schema. Fresh HTTP worker per scan; path inputs; HTTP compression not requested (SDK state-token compression remains enabled). Counts and ordered UIDs checked. Bytes are application bodies, excluding HTTP headers and reflection/bind calls. scan_* includes the initial response and every continuation; other byte fields measure continuation exchanges only. RSS sampled every 25 ms and after each page via ps; short peaks may be missed. Metadata timings are medians of five runs after one warmup.",
    measurements,
    metadata,
  };
  writeFileSync(join(root, "benchmark-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
