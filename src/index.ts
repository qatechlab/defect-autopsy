/**
 * Public API of the defect-autopsy package.
 *
 *   import { autopsy } from "defect-autopsy";
 *   const { analysis, report } = await autopsy({ bug: { title: "..." }, changedFiles: [...], relatedTests: [...] });
 */
import { loadConfig } from "./config.js";
import { createAnalyzer } from "./analysis/index.js";
import { collectGitHubEvidence, GitHubClient } from "./evidence/github.js";
import { Evidence, type Analysis } from "./domain/types.js";
import { renderReport } from "./report/markdown.js";
import type { z } from "zod";

export interface AutopsyOptions {
  /** "auto" (default) uses Claude when an API key is available, otherwise the offline analyzer. */
  analyzer?: "auto" | "llm" | "heuristic";
  /** Defaults to the ANTHROPIC_API_KEY environment variable. */
  anthropicApiKey?: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

export interface AutopsyResult {
  evidence: Evidence;
  analysis: Analysis;
  /** Markdown report, ready for an issue comment or a chat message. */
  report: string;
  /** "heuristic" or the model id that produced the analysis. */
  analyzer: string;
  /** Set when Claude was wanted but the offline analyzer answered instead. */
  fallbackReason?: string;
}

/** Evidence as callers write it: only `bug.title` is required. */
export type EvidenceInput = Omit<z.input<typeof Evidence>, "source" | "externalId"> & { source?: string; externalId?: string };

function analyzerFor(opts: AutopsyOptions) {
  const env = loadConfig();
  return createAnalyzer({
    ANALYZER: opts.analyzer ?? env.ANALYZER,
    ANTHROPIC_API_KEY: opts.anthropicApiKey ?? env.ANTHROPIC_API_KEY,
    ANTHROPIC_MODEL: opts.model ?? env.ANTHROPIC_MODEL,
    ANTHROPIC_EFFORT: opts.effort ?? env.ANTHROPIC_EFFORT,
  });
}

/**
 * Runs one autopsy on evidence you supply: the bug report, the files the fix
 * changed and the tests that existed before the fix. Nothing is stored or posted.
 */
export async function autopsy(input: EvidenceInput, opts: AutopsyOptions = {}): Promise<AutopsyResult> {
  const evidence = Evidence.parse({ source: "inline", externalId: input.bug?.url ?? input.bug?.title ?? "inline", ...input });
  const { analysis, analyzer, fallbackReason } = await analyzerFor(opts)(evidence);
  return { evidence, analysis, analyzer, report: renderReport(evidence, analysis, analyzer), ...(fallbackReason ? { fallbackReason } : {}) };
}

export interface GitHubIssueRef {
  owner: string;
  repo: string;
  issue: number;
}

export interface GitHubAutopsyOptions extends AutopsyOptions {
  /** Defaults to the GITHUB_TOKEN environment variable. Needs read access to the repository. */
  githubToken?: string;
  githubApiUrl?: string;
  /** Upper bound on related test files read from the repository. Default 12. */
  maxRelatedTests?: number;
  /** Post the report as a comment on the issue. Default false. */
  comment?: boolean;
}

/** Collects the evidence for a GitHub issue (fix PR, diff, pre-fix tests) and runs the autopsy. */
export async function autopsyGitHubIssue(ref: GitHubIssueRef, opts: GitHubAutopsyOptions = {}): Promise<AutopsyResult> {
  const env = loadConfig();
  const github = new GitHubClient({ token: opts.githubToken ?? env.GITHUB_TOKEN, apiUrl: opts.githubApiUrl ?? env.GITHUB_API_URL });
  const evidence = await collectGitHubEvidence(github, ref.owner, ref.repo, ref.issue, {
    maxRelatedTests: opts.maxRelatedTests ?? env.MAX_RELATED_TESTS,
  });
  const result = await autopsy(evidence, opts);
  if (opts.comment) await github.createIssueComment(ref.owner, ref.repo, ref.issue, result.report);
  return result;
}

export { analyzeHeuristically, extractSignals, type Signals } from "./analysis/heuristic.js";
export { analyzeWithLlm, buildPrompt } from "./analysis/llm.js";
export { createAnalyzer, type Analyzer, type AnalyzerResult } from "./analysis/index.js";
export { collectGitHubEvidence, GitHubClient, GitHubError } from "./evidence/github.js";
export { renderReport } from "./report/markdown.js";
export { TAXONOMY, type GapInfo } from "./domain/taxonomy.js";
export { Analysis, AutopsyRequest, Evidence, GAP_CATEGORIES, GapCategory } from "./domain/types.js";
export type { Autopsy, BugReport, ChangedFile, SuggestedTest, TestFile } from "./domain/types.js";
export { loadConfig, type Config } from "./config.js";
export { verifyGitHubSignature } from "./server/security.js";
// Embedding the service: build the Fastify app, or start the whole server and worker.
export { buildApp } from "./server/app.js";
export { startServer } from "./server/start.js";
export { createRuntime } from "./runtime.js";
export { MemoryStore } from "./store/memory.js";
export { PostgresStore } from "./store/postgres.js";
export type { Store, Insights } from "./store/types.js";
