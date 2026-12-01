import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Arguments, VgiClient } from "@query-farm/vgi";
import { httpConnect } from "@query-farm/vgi-rpc";

test("HTTP pages resume across workers, replay safely, and survive the first worker exiting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ical-http-"));
  const path = join(dir, "feed.ics");
  const count = 2067;
  writeFileSync(
    path,
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:test",
      ...Array.from({ length: count }, (_, i) => `BEGIN:VEVENT\nUID:${i}\nEND:VEVENT`),
      "END:VCALENDAR",
    ].join("\n"),
  );
  const env = {
    ...process.env,
    ICAL_SPOOL_DIR: dir,
    VGI_SIGNING_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
  };
  const workers = Array.from({ length: 2 }, () =>
    Bun.spawn([process.execPath, "run", join(import.meta.dir, "../src/worker.ts"), "--http", "--port", "0"], {
      env,
      stdout: "pipe",
      stderr: "ignore",
    }),
  );
  let client: VgiClient | undefined;
  try {
    const ports = await Promise.all(
      workers.map(async (child) => {
        const reader = child.stdout.getReader();
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            (async () => {
              let output = "";
              while (true) {
                const chunk = await reader.read();
                if (chunk.done) throw new Error("HTTP worker exited before listening");
                output += new TextDecoder().decode(chunk.value);
                const port = /PORT:(\d+)/.exec(output)?.[1];
                if (port) return port;
              }
            })(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error("HTTP startup timed out")), 10000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
          reader.releaseLock();
        }
      }),
    );
    let stoppedFirst = false;
    let exchanges = 0;
    const requestBytes: number[] = [];
    const routingFetch = Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const original = input instanceof Request ? new Request(input, init) : new Request(String(input), init);
        const url = new URL(original.url);
        const exchange = url.pathname.includes("exchange");
        // Start on the first process; every continuation goes to the second one.
        url.port = ports[exchange || stoppedFirst ? 1 : 0] ?? "";
        const body = original.body ? await original.arrayBuffer() : undefined;
        const request = new Request(url.toString(), { method: original.method, headers: original.headers, body });
        if (exchange) {
          exchanges++;
          requestBytes.push(body?.byteLength ?? 0);
          // Simulate a lost response. The identical request must be replayable.
          const lost = await fetch(request.url, { method: original.method, headers: original.headers, body });
          expect(lost.ok).toBe(true);
          await lost.arrayBuffer();
        }
        return fetch(request);
      },
      { preconnect: fetch.preconnect },
    );
    client = new VgiClient(httpConnect(`http://127.0.0.1:${ports[0]}`, { fetch: routingFetch }));
    const ids: string[] = [];
    for await (const page of client.tableFunctionRows({
      functionName: "ical_events",
      arguments: new Arguments([path]),
    })) {
      ids.push(...page.map((row) => String(row.uid)));
      if (!stoppedFirst) {
        stoppedFirst = true;
        workers[0]?.kill();
        await workers[0]?.exited;
      }
    }
    expect(ids).toEqual(Array.from({ length: count }, (_, i) => String(i)));
    expect(exchanges).toBeGreaterThanOrEqual(2);
    expect(Math.max(...requestBytes)).toBeLessThan(16000);
    const db = new Database(join(dir, "pages.sqlite"));
    try {
      expect(db.query("SELECT count(*) AS n FROM spools").get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  } finally {
    client?.close();
    for (const worker of workers) {
      worker.kill();
      await worker.exited;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
