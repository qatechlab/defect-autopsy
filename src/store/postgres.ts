import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";
import { requestKey, type Autopsy, type AutopsyRequest, type GapCategory } from "../domain/types.js";
import type { AutopsyPatch, Insights, ListOptions, Store } from "./types.js";

const COLUMNS: Record<keyof AutopsyPatch, string> = {
  status: "status",
  title: "title",
  bugUrl: "bug_url",
  evidence: "evidence",
  analysis: "analysis",
  analyzer: "analyzer",
  reportMarkdown: "report_md",
  error: "error",
  nextRunAt: "next_run_at",
};
const JSON_COLUMNS = new Set(["evidence", "analysis"]);

interface Row {
  id: string;
  source: string;
  external_id: string;
  status: Autopsy["status"];
  attempts: number;
  title: string;
  bug_url: string | null;
  request: AutopsyRequest;
  evidence: Autopsy["evidence"] | null;
  analysis: Autopsy["analysis"] | null;
  analyzer: string | null;
  report_md: string | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
  next_run_at: Date;
}

const toAutopsy = (r: Row): Autopsy => ({
  id: r.id,
  source: r.source,
  externalId: r.external_id,
  status: r.status,
  attempts: r.attempts,
  title: r.title,
  bugUrl: r.bug_url ?? undefined,
  request: r.request,
  evidence: r.evidence ?? undefined,
  analysis: r.analysis ?? undefined,
  analyzer: r.analyzer ?? undefined,
  reportMarkdown: r.report_md ?? undefined,
  error: r.error ?? undefined,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  nextRunAt: r.next_run_at.toISOString(),
});

export class PostgresStore implements Store {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString, max: 10 });
  }

  /** Runs every migrations/*.sql file once, in name order, under an advisory lock. */
  async init(): Promise<void> {
    const dir = await findMigrationsDir();
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock(727001)");
      await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
      const applied = new Set((await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
      for (const name of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
        if (applied.has(name)) continue;
        await client.query("BEGIN");
        try {
          await client.query(await readFile(join(dir, name), "utf8"));
          await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK");
          throw err;
        }
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock(727001)").catch(() => undefined);
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async enqueue(req: AutopsyRequest) {
    const key = requestKey(req);
    const inserted = await this.pool.query<Row>(
      `INSERT INTO autopsies (id, source, external_id, title, request)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (source, external_id) DO NOTHING
       RETURNING *`,
      [randomUUID(), key.source, key.externalId, key.title, JSON.stringify(req)],
    );
    if (inserted.rows[0]) return { autopsy: toAutopsy(inserted.rows[0]), created: true };
    const existing = await this.pool.query<Row>("SELECT * FROM autopsies WHERE source = $1 AND external_id = $2", [key.source, key.externalId]);
    return { autopsy: toAutopsy(existing.rows[0]!), created: false };
  }

  async requeue(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
    const res = await this.pool.query<Row>(
      `UPDATE autopsies SET status = 'queued', attempts = 0, error = NULL, next_run_at = now(), updated_at = now()
       WHERE id = $1 AND status <> 'running' RETURNING *`,
      [id],
    );
    return res.rows[0] ? toAutopsy(res.rows[0]) : undefined;
  }

  async claimNext(now = new Date()) {
    // SKIP LOCKED lets several workers poll the same table without blocking or double-claiming.
    const res = await this.pool.query<Row>(
      `UPDATE autopsies SET status = 'running', attempts = attempts + 1, updated_at = now()
       WHERE id = (
         SELECT id FROM autopsies
         WHERE status = 'queued' AND next_run_at <= $1
         ORDER BY next_run_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       RETURNING *`,
      [now],
    );
    return res.rows[0] ? toAutopsy(res.rows[0]) : undefined;
  }

  async update(id: string, patch: AutopsyPatch) {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(patch) as Array<[keyof AutopsyPatch, unknown]>) {
      const column = COLUMNS[key];
      if (!column) continue;
      values.push(value === undefined ? null : JSON_COLUMNS.has(column) ? JSON.stringify(value) : value);
      sets.push(`${column} = $${values.length}`);
    }
    if (sets.length === 0) return;
    values.push(id);
    await this.pool.query(`UPDATE autopsies SET ${sets.join(", ")}, updated_at = now() WHERE id = $${values.length}`, values);
  }

  async get(id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
    const res = await this.pool.query<Row>("SELECT * FROM autopsies WHERE id = $1", [id]);
    return res.rows[0] ? toAutopsy(res.rows[0]) : undefined;
  }

  async list(opts: ListOptions) {
    const res = await this.pool.query<Row>(
      `SELECT * FROM autopsies WHERE ($1::text IS NULL OR status = $1)
       ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [opts.status ?? null, opts.limit, opts.offset],
    );
    return res.rows.map(toAutopsy);
  }

  async insights(): Promise<Insights> {
    const done = "status = 'done' AND analysis IS NOT NULL";
    const [byGap, byWeek, files] = await Promise.all([
      this.pool.query<{ gap: GapCategory; count: number }>(
        `SELECT analysis ->> 'primaryGap' AS gap, count(*)::int AS count FROM autopsies WHERE ${done} GROUP BY 1 ORDER BY 2 DESC`,
      ),
      this.pool.query<{ week: string; gap: GapCategory; count: number }>(
        `SELECT to_char(date_trunc('week', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS week,
                analysis ->> 'primaryGap' AS gap, count(*)::int AS count
         FROM autopsies WHERE ${done} GROUP BY 1, 2 ORDER BY 1`,
      ),
      this.pool.query<{ file: string; count: number }>(
        `SELECT f AS file, count(*)::int AS count
         FROM autopsies, jsonb_array_elements_text(analysis -> 'untestedFiles') AS f
         WHERE ${done} GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10`,
      ),
    ]);
    return {
      total: byGap.rows.reduce((n, r) => n + r.count, 0),
      byGap: byGap.rows,
      byWeek: byWeek.rows,
      topUntestedFiles: files.rows,
    };
  }

  async releaseStale(olderThanMs: number) {
    const res = await this.pool.query(
      `UPDATE autopsies SET status = 'queued', updated_at = now()
       WHERE status = 'running' AND updated_at < now() - ($1::bigint * interval '1 millisecond')`,
      [olderThanMs],
    );
    return res.rowCount ?? 0;
  }
}

async function findMigrationsDir(): Promise<string> {
  const here = dirname(fileURLToPath(import.meta.url));
  // dist/store -> dist/migrations (built) or src/store -> ../../migrations (dev).
  for (const candidate of [join(here, "..", "migrations"), join(here, "..", "..", "migrations")]) {
    try {
      await readdir(candidate);
      return candidate;
    } catch {
      /* try the next one */
    }
  }
  throw new Error("migrations directory not found");
}
