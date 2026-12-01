import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const BATCH_ROWS = 1024;
export const SPOOL_TTL_MS = 30 * 60 * 1000;
export type SqlRow = Record<string, unknown>;
export interface StoredRow {
  row: SqlRow;
  parent?: number;
}
export interface Page {
  rows: SqlRow[];
  parents: number[];
}
export interface Cursor {
  id: string;
  next: number;
  total: number;
}
export function emptyCursor(): Cursor {
  return { id: "", next: 0, total: 0 };
}

/** Disk-backed, execution-scoped pages. Cursors contain no document or result data.
 * Separate processes on the same host can resume a scan using the same directory.
 * Leases reclaim interrupted scans; reads are non-destructive so retries are safe.
 */
export class PageStore {
  private db: Database;
  private lastSweep = 0;
  constructor(
    path: string,
    private ttl = SPOOL_TTL_MS,
  ) {
    this.db = new Database(path, { create: true });
    this.db.exec("PRAGMA busy_timeout=10000; PRAGMA foreign_keys=ON;");
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS spools (id TEXT PRIMARY KEY, execution TEXT NOT NULL, expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS expiry ON spools(expires); CREATE TABLE IF NOT EXISTS pages (id TEXT NOT NULL REFERENCES spools(id) ON DELETE CASCADE, page INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(id,page));",
    );
  }
  sweep(now = Date.now()): number {
    this.lastSweep = now;
    return this.db.query("DELETE FROM spools WHERE expires < ? RETURNING id").all(now).length;
  }
  write(execution: Uint8Array, items: Iterable<StoredRow>): Cursor {
    if (Date.now() - this.lastSweep > 60_000) this.sweep();
    const cursor = { id: crypto.randomUUID(), next: 0, total: 0 };
    this.db
      .query("INSERT INTO spools VALUES (?,?,?)")
      .run(cursor.id, Buffer.from(execution).toString("hex"), Date.now() + this.ttl);
    const put = this.db.query("INSERT INTO pages VALUES (?,?,?)");
    try {
      this.db.transaction(() => {
        let page: Page = { rows: [], parents: [] };
        for (const item of items) {
          page.rows.push(item.row);
          page.parents.push(item.parent ?? 0);
          if (page.rows.length === BATCH_ROWS) {
            put.run(cursor.id, cursor.total++, JSON.stringify(page));
            page = { rows: [], parents: [] };
          }
        }
        if (page.rows.length) put.run(cursor.id, cursor.total++, JSON.stringify(page));
      })();
      return cursor;
    } catch (error) {
      this.drop(cursor);
      throw error;
    }
  }
  read(cursor: Cursor): Page {
    return this.db.transaction(() => {
      const renewed = this.db
        .query("UPDATE spools SET expires=? WHERE id=? AND expires>=?")
        .run(Date.now() + this.ttl, cursor.id, Date.now());
      if (!renewed.changes) throw new Error("Calendar scan expired or its page store is unavailable; rerun the query");
      const page = this.db.query("SELECT payload FROM pages WHERE id=? AND page=?").get(cursor.id, cursor.next) as {
        payload: string;
      } | null;
      if (!page) throw new Error("Calendar scan page is missing; rerun the query");
      return JSON.parse(page.payload) as Page;
    })();
  }
  drop(cursor: Cursor): void {
    this.db.query("DELETE FROM spools WHERE id=?").run(cursor.id);
  }
  close(): void {
    this.db.close();
  }
}
let store: PageStore | undefined;
export function pageStore(): PageStore {
  if (!store) {
    const dir = process.env.ICAL_SPOOL_DIR ?? join(tmpdir(), `vgi-ical-${process.getuid?.() ?? "user"}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, "pages.sqlite");
    store = new PageStore(path);
    chmodSync(path, 0o600);
  }
  return store;
}
