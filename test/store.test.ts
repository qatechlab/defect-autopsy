import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeHeuristically } from "../src/analysis/heuristic.js";
import type { Autopsy, AutopsyRequest } from "../src/domain/types.js";
import { MemoryStore, weekStart } from "../src/store/memory.js";
import { PostgresStore } from "../src/store/postgres.js";
import type { Store } from "../src/store/types.js";
import { fixture } from "./helpers.js";

const req = (n: number): AutopsyRequest => ({ kind: "github", owner: "o", repo: `r${Date.now()}${Math.random().toString(36).slice(2, 8)}`, issue: n, publish: true });

/** The same contract runs against both stores. Postgres runs when TEST_DATABASE_URL is set (CI sets it). */
function contract(name: string, make: () => Store) {
  describe(`${name} store`, () => {
    let store: Store;
    beforeAll(async () => {
      store = make();
      await store.init();
      await store.init(); // migrations are idempotent
    });
    afterAll(() => store.close());

    it("deduplicates on source and external id", async () => {
      const r = req(1);
      const a = await store.enqueue(r);
      const b = await store.enqueue(r);
      expect(a.created).toBe(true);
      expect(b.created).toBe(false);
      expect(b.autopsy.id).toBe(a.autopsy.id);
    });

    it("claims each due job exactly once, even with concurrent workers", async () => {
      const ids = new Set<string>();
      for (let i = 0; i < 6; i++) ids.add((await store.enqueue(req(100 + i))).autopsy.id);
      // A racing claim may come back empty while jobs remain (Postgres re-checks the row after
      // taking the lock), so the worker simply polls again. What must never happen is a double claim.
      const claimed: Autopsy[] = [];
      for (let round = 0; round < 10 && claimed.length < ids.size; round++) {
        const batch = await Promise.all(Array.from({ length: 20 }, () => store.claimNext()));
        claimed.push(...batch.filter((j): j is Autopsy => Boolean(j && ids.has(j.id))));
      }
      expect(claimed).toHaveLength(6);
      expect(new Set(claimed.map((j) => j.id)).size).toBe(6);
      expect(claimed.every((j) => j.status === "running" && j.attempts === 1)).toBe(true);
      for (const j of claimed) await store.update(j.id, { status: "failed", error: "test" });
    });

    it("does not claim a job scheduled for later", async () => {
      const { autopsy } = await store.enqueue(req(2));
      await store.update(autopsy.id, { nextRunAt: new Date(Date.now() + 3_600_000).toISOString() });
      let next;
      while ((next = await store.claimNext())) {
        expect(next.id).not.toBe(autopsy.id);
        await store.update(next.id, { status: "failed" });
      }
      expect((await store.get(autopsy.id))?.status).toBe("queued");
    });

    it("stores results, lists them and aggregates insights", async () => {
      const ev = fixture("04-untested-refund-handler");
      const { autopsy } = await store.enqueue({ kind: "inline", evidence: { ...ev, externalId: `x-${Date.now()}-${Math.random()}` } });
      const analysis = analyzeHeuristically(ev);
      await store.update(autopsy.id, { status: "done", evidence: ev, analysis, analyzer: "heuristic", reportMarkdown: "# r", bugUrl: ev.bug.url });
      const got = await store.get(autopsy.id);
      expect(got?.analysis?.primaryGap).toBe("NO_TEST");
      expect(got?.evidence?.changedFiles).toHaveLength(2);
      expect((await store.list({ limit: 100, offset: 0, status: "done" })).some((a) => a.id === autopsy.id)).toBe(true);
      const ins = await store.insights();
      expect(ins.total).toBeGreaterThanOrEqual(1);
      expect(ins.byGap.find((g) => g.gap === "NO_TEST")?.count).toBeGreaterThanOrEqual(1);
      expect(ins.byWeek.some((w) => w.week === weekStart(new Date()) && w.gap === "NO_TEST")).toBe(true);
      expect(ins.topUntestedFiles.some((f) => f.file === "app/webhooks/refund_handler.py")).toBe(true);
    });

    it("requeues a finished job and returns nothing for unknown ids", async () => {
      const { autopsy } = await store.enqueue(req(3));
      await store.update(autopsy.id, { status: "failed", error: "x" });
      expect((await store.requeue(autopsy.id))?.status).toBe("queued");
      expect(await store.get("00000000-0000-4000-8000-000000000000")).toBeUndefined();
      expect(await store.requeue("not-a-uuid")).toBeUndefined();
      await store.update(autopsy.id, { status: "failed" });
    });
  });
}

contract("memory", () => new MemoryStore());
if (process.env.TEST_DATABASE_URL) contract("postgres", () => new PostgresStore(process.env.TEST_DATABASE_URL!));
else describe.skip("postgres store (set TEST_DATABASE_URL to run)", () => it("skipped", () => {}));
