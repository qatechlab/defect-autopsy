import pino, { type Logger } from "pino";
import type { Config } from "./config.js";
import { createAnalyzer } from "./analysis/index.js";
import { GitHubClient } from "./evidence/github.js";
import { createMetrics, type Metrics } from "./metrics.js";
import { runAutopsy } from "./pipeline.js";
import { Worker } from "./queue/worker.js";
import { MemoryStore } from "./store/memory.js";
import { PostgresStore } from "./store/postgres.js";
import type { Store } from "./store/types.js";

export interface Runtime {
  config: Config;
  log: Logger;
  store: Store;
  metrics: Metrics;
  worker: Worker;
}

/** Wires the store, analyzer and worker from configuration. Shared by the server and the CLI. */
export function createRuntime(config: Config, overrides: { log?: Logger; store?: Store } = {}): Runtime {
  const log = overrides.log ?? pino({ level: config.LOG_LEVEL });
  const store = overrides.store ?? (config.DATABASE_URL ? new PostgresStore(config.DATABASE_URL) : new MemoryStore());
  const metrics = createMetrics();
  const analyzer = createAnalyzer(config);
  const github = new GitHubClient({ token: config.GITHUB_TOKEN, apiUrl: config.GITHUB_API_URL });

  const worker = new Worker({
    store,
    log,
    metrics,
    concurrency: config.WORKER_CONCURRENCY,
    pollMs: config.WORKER_POLL_MS,
    maxAttempts: config.MAX_ATTEMPTS,
    handler: (job) =>
      runAutopsy(job, {
        store,
        analyzer,
        github,
        log,
        metrics,
        maxRelatedTests: config.MAX_RELATED_TESTS,
        publishGitHubComment: config.PUBLISH_GITHUB_COMMENT,
        slackWebhookUrl: config.SLACK_WEBHOOK_URL,
      }),
  });

  return { config, log, store, metrics, worker };
}
