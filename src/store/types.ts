import type { Autopsy, AutopsyRequest, GapCategory } from "../domain/types.js";

export interface Insights {
  total: number;
  byGap: Array<{ gap: GapCategory; count: number }>;
  byWeek: Array<{ week: string; gap: GapCategory; count: number }>;
  topUntestedFiles: Array<{ file: string; count: number }>;
}

export interface ListOptions {
  limit: number;
  offset: number;
  status?: Autopsy["status"] | undefined;
}

export type AutopsyPatch = Partial<
  Pick<Autopsy, "status" | "title" | "bugUrl" | "evidence" | "analysis" | "analyzer" | "reportMarkdown" | "error" | "nextRunAt">
>;

export interface Store {
  init(): Promise<void>;
  close(): Promise<void>;
  ping(): Promise<void>;
  /** Creates a queued autopsy, or returns the existing one for the same source and external id. */
  enqueue(req: AutopsyRequest): Promise<{ autopsy: Autopsy; created: boolean }>;
  /** Puts an existing autopsy back in the queue (manual re-run). */
  requeue(id: string): Promise<Autopsy | undefined>;
  /** Atomically takes the next due job and marks it running. Safe with many workers. */
  claimNext(now?: Date): Promise<Autopsy | undefined>;
  update(id: string, patch: AutopsyPatch): Promise<void>;
  get(id: string): Promise<Autopsy | undefined>;
  list(opts: ListOptions): Promise<Autopsy[]>;
  insights(): Promise<Insights>;
  /** Jobs stuck in "running" (worker died) go back to the queue. */
  releaseStale(olderThanMs: number): Promise<number>;
}
