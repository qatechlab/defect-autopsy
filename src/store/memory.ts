import { randomUUID } from "node:crypto";
import { requestKey, type Autopsy, type AutopsyRequest, type GapCategory } from "../domain/types.js";
import type { AutopsyPatch, Insights, ListOptions, Store } from "./types.js";

/** In-process store for the demo, the CLI and tests. Not durable. */
export class MemoryStore implements Store {
  private rows = new Map<string, Autopsy>();

  async init(): Promise<void> {}
  async close(): Promise<void> {}
  async ping(): Promise<void> {}

  async enqueue(req: AutopsyRequest) {
    const key = requestKey(req);
    const existing = [...this.rows.values()].find((r) => r.source === key.source && r.externalId === key.externalId);
    if (existing) return { autopsy: existing, created: false };
    const now = new Date().toISOString();
    const autopsy: Autopsy = {
      id: randomUUID(),
      source: key.source,
      externalId: key.externalId,
      status: "queued",
      attempts: 0,
      title: key.title,
      request: req,
      createdAt: now,
      updatedAt: now,
      nextRunAt: now,
    };
    this.rows.set(autopsy.id, autopsy);
    return { autopsy, created: true };
  }

  async requeue(id: string) {
    const row = this.rows.get(id);
    if (!row) return undefined;
    const now = new Date().toISOString();
    Object.assign(row, { status: "queued", attempts: 0, error: undefined, nextRunAt: now, updatedAt: now });
    return row;
  }

  async claimNext(now = new Date()) {
    const due = [...this.rows.values()]
      .filter((r) => r.status === "queued" && new Date(r.nextRunAt) <= now)
      .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))[0];
    if (!due) return undefined;
    due.status = "running";
    due.attempts += 1;
    due.updatedAt = new Date().toISOString();
    return structuredClone(due);
  }

  async update(id: string, patch: AutopsyPatch) {
    const row = this.rows.get(id);
    if (!row) return;
    Object.assign(row, patch, { updatedAt: new Date().toISOString() });
  }

  async get(id: string) {
    const row = this.rows.get(id);
    return row ? structuredClone(row) : undefined;
  }

  async list(opts: ListOptions) {
    return [...this.rows.values()]
      .filter((r) => !opts.status || r.status === opts.status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(opts.offset, opts.offset + opts.limit)
      .map((r) => structuredClone(r));
  }

  async insights(): Promise<Insights> {
    const done = [...this.rows.values()].filter((r) => r.status === "done" && r.analysis);
    const byGap = new Map<GapCategory, number>();
    const byWeek = new Map<string, number>();
    const files = new Map<string, number>();
    for (const r of done) {
      const gap = r.analysis!.primaryGap;
      byGap.set(gap, (byGap.get(gap) ?? 0) + 1);
      const wk = `${weekStart(new Date(r.createdAt))}|${gap}`;
      byWeek.set(wk, (byWeek.get(wk) ?? 0) + 1);
      for (const f of r.analysis!.untestedFiles) files.set(f, (files.get(f) ?? 0) + 1);
    }
    return {
      total: done.length,
      byGap: [...byGap].map(([gap, count]) => ({ gap, count })).sort((a, b) => b.count - a.count),
      byWeek: [...byWeek]
        .map(([k, count]) => ({ week: k.split("|")[0]!, gap: k.split("|")[1] as GapCategory, count }))
        .sort((a, b) => a.week.localeCompare(b.week)),
      topUntestedFiles: [...files].map(([file, count]) => ({ file, count })).sort((a, b) => b.count - a.count).slice(0, 10),
    };
  }

  async releaseStale(olderThanMs: number) {
    const cutoff = Date.now() - olderThanMs;
    let n = 0;
    for (const r of this.rows.values()) {
      if (r.status === "running" && new Date(r.updatedAt).getTime() < cutoff) {
        r.status = "queued";
        n++;
      }
    }
    return n;
  }
}

/** ISO date of the Monday that starts the week (UTC), matching Postgres date_trunc('week'). */
export function weekStart(d: Date): string {
  const day = (d.getUTCDay() + 6) % 7;
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
  return monday.toISOString().slice(0, 10);
}
