import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { createAnalyzer } from "../src/analysis/index.js";
import { GitHubClient, GitHubError } from "../src/evidence/github.js";
import { runAutopsy } from "../src/pipeline.js";
import { Worker } from "../src/queue/worker.js";
import { MemoryStore } from "../src/store/memory.js";
import { fixture } from "./helpers.js";

const log = pino({ level: "silent" });
const inline = (n: string) => ({ kind: "inline" as const, evidence: fixture(n) });
const drain = async (w: Worker) => { while (await w.tick()) { /* next */ } };

describe("worker and pipeline", () => {
  it("runs an inline autopsy end to end and stores the report", async () => {
    const store = new MemoryStore();
    const slack = vi.fn(async () => new Response("ok"));
    const worker = new Worker({
      store, log, concurrency: 1, pollMs: 10, maxAttempts: 3,
      handler: (job) => runAutopsy(job, {
        store, log, analyzer: createAnalyzer({ ANALYZER: "heuristic", ANTHROPIC_API_KEY: undefined, ANTHROPIC_MODEL: "m", ANTHROPIC_EFFORT: "high" }),
        github: new GitHubClient(), maxRelatedTests: 5, publishGitHubComment: true,
        slackWebhookUrl: "https://hooks.slack.test/x", fetchImpl: slack as never,
      }),
    });
    const { autopsy } = await store.enqueue(inline("03-flag-config"));
    await drain(worker);
    const done = await store.get(autopsy.id);
    expect(done?.status).toBe("done");
    expect(done?.analysis?.primaryGap).toBe("ENV_CONFIG_GAP");
    expect(done?.reportMarkdown).toContain("## Defect autopsy: Environment or config gap");
    expect(slack).toHaveBeenCalledOnce();
  });

  it("keeps the analysis when a notification fails", async () => {
    const store = new MemoryStore();
    const { autopsy } = await store.enqueue(inline("01-negative-total"));
    const job = (await store.claimNext())!;
    await runAutopsy(job, {
      store, log, analyzer: createAnalyzer({ ANALYZER: "heuristic", ANTHROPIC_API_KEY: undefined, ANTHROPIC_MODEL: "m", ANTHROPIC_EFFORT: "high" }),
      github: new GitHubClient(), maxRelatedTests: 5, publishGitHubComment: false,
      slackWebhookUrl: "https://hooks.slack.test/x", fetchImpl: (async () => new Response("no", { status: 500 })) as never,
    });
    const done = await store.get(autopsy.id);
    expect(done?.status).toBe("done");
    expect(done?.error).toContain("Slack message not sent");
  });

  it("retries with backoff, then fails permanently after maxAttempts", async () => {
    const store = new MemoryStore();
    const handler = vi.fn(async () => { throw new Error("upstream down"); });
    const worker = new Worker({ store, log, concurrency: 1, pollMs: 10, maxAttempts: 2, backoffMs: 60_000, handler });
    const { autopsy } = await store.enqueue(inline("01-negative-total"));

    await drain(worker);
    let row = (await store.get(autopsy.id))!;
    expect(row.status).toBe("queued");
    expect(row.error).toBe("upstream down");
    expect(new Date(row.nextRunAt).getTime()).toBeGreaterThan(Date.now() + 30_000);

    await store.update(autopsy.id, { nextRunAt: new Date().toISOString() });
    await drain(worker);
    row = (await store.get(autopsy.id))!;
    expect(row.status).toBe("failed");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("does not retry a permanent error such as a missing issue", async () => {
    const store = new MemoryStore();
    const handler = vi.fn(async () => { throw new GitHubError("not found", 404); });
    const worker = new Worker({ store, log, concurrency: 1, pollMs: 10, maxAttempts: 5, handler });
    const { autopsy } = await store.enqueue(inline("01-negative-total"));
    await drain(worker);
    expect((await store.get(autopsy.id))?.status).toBe("failed");
    expect(handler).toHaveBeenCalledOnce();
  });

  it("start and stop drain cleanly", async () => {
    const store = new MemoryStore();
    const seen: string[] = [];
    const worker = new Worker({ store, log, concurrency: 2, pollMs: 5, maxAttempts: 1, handler: async (j) => { seen.push(j.id); await store.update(j.id, { status: "done" }); } });
    await store.enqueue(inline("01-negative-total"));
    await store.enqueue(inline("02-skipped-rounding-test"));
    worker.start();
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    await worker.stop();
  });
});
