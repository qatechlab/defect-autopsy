import type { Logger } from "pino";
import type { Store } from "../store/types.js";
import type { Autopsy } from "../domain/types.js";
import type { Metrics } from "../metrics.js";

export interface WorkerOptions {
  store: Store;
  handler: (job: Autopsy) => Promise<void>;
  log: Logger;
  metrics?: Metrics | undefined;
  concurrency: number;
  pollMs: number;
  maxAttempts: number;
  /** Base delay for exponential backoff between attempts. */
  backoffMs?: number;
  /** A running job older than this is assumed orphaned and re-queued. */
  staleMs?: number;
}

const isRetryable = (err: unknown) => (err as { retryable?: boolean } | null)?.retryable !== false;

/**
 * Polls the store for due jobs. State lives in the database, so the worker can
 * crash or be scaled out without losing or duplicating work.
 */
export class Worker {
  private running = false;
  private loops: Promise<void>[] = [];
  private wake: (() => void) | undefined;

  constructor(private readonly opts: WorkerOptions) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loops = Array.from({ length: this.opts.concurrency }, () => this.loop());
  }

  /** Stops taking new jobs and waits for in-flight ones. */
  async stop(): Promise<void> {
    this.running = false;
    this.wake?.();
    await Promise.all(this.loops);
  }

  /** Runs one job if one is due. Returns false when the queue is empty. */
  async tick(): Promise<boolean> {
    const { store, log, metrics } = this.opts;
    const job = await store.claimNext();
    if (!job) return false;
    const end = metrics?.duration.startTimer();
    try {
      await this.opts.handler(job);
      log.info({ id: job.id, externalId: job.externalId, attempts: job.attempts }, "autopsy done");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const final = job.attempts >= this.opts.maxAttempts || !isRetryable(err);
      metrics?.failures.inc({ final: String(final) });
      if (final) {
        log.error({ id: job.id, err: msg }, "autopsy failed permanently");
        await store.update(job.id, { status: "failed", error: msg });
      } else {
        const delay = (this.opts.backoffMs ?? 5_000) * 2 ** (job.attempts - 1);
        log.warn({ id: job.id, err: msg, retryInMs: delay }, "autopsy attempt failed; will retry");
        await store.update(job.id, { status: "queued", error: msg, nextRunAt: new Date(Date.now() + delay).toISOString() });
      }
    } finally {
      end?.();
    }
    return true;
  }

  private async loop(): Promise<void> {
    let lastSweep = 0;
    while (this.running) {
      try {
        if (Date.now() - lastSweep > 60_000) {
          lastSweep = Date.now();
          await this.opts.store.releaseStale(this.opts.staleMs ?? 15 * 60_000);
        }
        if (await this.tick()) continue;
      } catch (err) {
        this.opts.log.error({ err: err instanceof Error ? err.message : String(err) }, "worker loop error");
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.opts.pollMs);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }
}
