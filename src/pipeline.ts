import type { Logger } from "pino";
import type { Autopsy, Evidence } from "./domain/types.js";
import type { Analyzer } from "./analysis/index.js";
import { collectGitHubEvidence, GitHubClient } from "./evidence/github.js";
import { renderReport } from "./report/markdown.js";
import { postToSlack } from "./publish/slack.js";
import type { Store } from "./store/types.js";
import type { Metrics } from "./metrics.js";

export interface PipelineDeps {
  store: Store;
  analyzer: Analyzer;
  github: GitHubClient;
  log: Logger;
  metrics?: Metrics | undefined;
  maxRelatedTests: number;
  publishGitHubComment: boolean;
  slackWebhookUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}

/**
 * One autopsy, start to finish. Each step is one node of the n8n workflow:
 * collect evidence -> analyse -> render -> store -> publish.
 */
export async function runAutopsy(job: Autopsy, deps: PipelineDeps): Promise<void> {
  const { store, log } = deps;
  const req = job.request;

  const evidence: Evidence =
    req.kind === "github"
      ? await collectGitHubEvidence(deps.github, req.owner, req.repo, req.issue, { maxRelatedTests: deps.maxRelatedTests })
      : req.evidence;

  const { analysis, analyzer, fallbackReason } = await deps.analyzer(evidence);
  if (fallbackReason) {
    deps.metrics?.llmFallbacks.inc();
    log.warn({ id: job.id, fallbackReason }, "LLM analyzer failed; used the heuristic analyzer");
  }

  const reportMarkdown = renderReport(evidence, analysis, analyzer);

  // Stored before publishing, so a failed notification never loses or repeats the analysis.
  await store.update(job.id, {
    status: "done",
    title: evidence.bug.title,
    bugUrl: evidence.bug.url,
    evidence,
    analysis,
    analyzer,
    reportMarkdown,
    error: undefined,
  });
  deps.metrics?.autopsies.inc({ gap: analysis.primaryGap, analyzer });

  const warnings: string[] = [];
  if (req.kind === "github" && req.publish && deps.publishGitHubComment) {
    try {
      await deps.github.createIssueComment(req.owner, req.repo, req.issue, reportMarkdown);
    } catch (err) {
      warnings.push(`GitHub comment not posted: ${message(err)}`);
    }
  }
  if (deps.slackWebhookUrl) {
    try {
      await postToSlack(deps.slackWebhookUrl, evidence, analysis, deps.fetchImpl);
    } catch (err) {
      warnings.push(`Slack message not sent: ${message(err)}`);
    }
  }
  if (warnings.length) {
    log.warn({ id: job.id, warnings }, "autopsy stored but not fully published");
    await store.update(job.id, { error: warnings.join("; ") });
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
