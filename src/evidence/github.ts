import type { Evidence, ChangedFile, TestFile } from "../domain/types.js";
import { candidateTestsFor, isSourceFile, isTestFile, pathsFromText } from "./testMapper.js";

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
  /** 4xx (except rate limits) will not get better on retry. */
  get retryable(): boolean {
    return this.status >= 500 || this.status === 429 || this.status === 403;
  }
}

export interface GitHubOptions {
  token?: string | undefined;
  apiUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}

interface Issue {
  title: string;
  body: string | null;
  html_url: string;
  labels: Array<{ name: string } | string>;
  pull_request?: unknown;
}

interface Pull {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  merged_at: string | null;
  merge_commit_sha: string | null;
  base: { ref: string; sha: string };
}

export class GitHubClient {
  private readonly token: string | undefined;
  private readonly apiUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: GitHubOptions = {}) {
    this.token = opts.token;
    this.apiUrl = (opts.apiUrl ?? "https://api.github.com").replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async request<T>(path: string, init: { method?: string; body?: unknown; accept?: string } = {}): Promise<T> {
    const res = await this.fetchImpl(`${this.apiUrl}${path}`, {
      method: init.method ?? "GET",
      headers: {
        accept: init.accept ?? "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "defect-autopsy",
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new GitHubError(`GitHub ${init.method ?? "GET"} ${path} failed: ${res.status} ${text.slice(0, 200)}`, res.status);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  getIssue(owner: string, repo: string, issue: number): Promise<Issue> {
    return this.request(`/repos/${owner}/${repo}/issues/${issue}`);
  }

  /** The merged pull request that references the issue, if any (newest first). */
  async findFixPull(owner: string, repo: string, issue: number): Promise<Pull | undefined> {
    type TimelineEvent = { event: string; source?: { issue?: { number: number; pull_request?: unknown; repository?: { full_name: string } } } };
    const events = await this.request<TimelineEvent[]>(`/repos/${owner}/${repo}/issues/${issue}/timeline?per_page=100`);
    const prNumbers = events
      .filter((e) => e.event === "cross-referenced" && e.source?.issue?.pull_request)
      .filter((e) => !e.source?.issue?.repository || e.source.issue.repository.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase())
      .map((e) => e.source!.issue!.number)
      .reverse();
    let fallback: Pull | undefined;
    for (const n of [...new Set(prNumbers)].slice(0, 5)) {
      const pr = await this.request<Pull>(`/repos/${owner}/${repo}/pulls/${n}`);
      if (pr.merged_at) return pr;
      fallback ??= pr;
    }
    return fallback;
  }

  async getPullFiles(owner: string, repo: string, pull: number): Promise<ChangedFile[]> {
    const out: ChangedFile[] = [];
    for (let page = 1; page <= 3; page++) {
      const batch = await this.request<Array<{ filename: string; status: string; patch?: string }>>(
        `/repos/${owner}/${repo}/pulls/${pull}/files?per_page=100&page=${page}`,
      );
      out.push(...batch.map((f) => ({ path: f.filename, status: f.status, patch: f.patch ?? "" })));
      if (batch.length < 100) break;
    }
    return out;
  }

  async listTestFiles(owner: string, repo: string, ref: string): Promise<string[]> {
    const tree = await this.request<{ tree: Array<{ path: string; type: string }>; truncated: boolean }>(
      `/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    );
    return tree.tree.filter((n) => n.type === "blob" && isTestFile(n.path)).map((n) => n.path);
  }

  async getFile(owner: string, repo: string, path: string, ref: string): Promise<string> {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const res = await this.request<{ content?: string; encoding?: string }>(
      `/repos/${owner}/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`,
    );
    if (!res.content) return "";
    return Buffer.from(res.content, (res.encoding as BufferEncoding) ?? "base64").toString("utf8");
  }

  async getDefaultBranch(owner: string, repo: string): Promise<string> {
    const r = await this.request<{ default_branch: string }>(`/repos/${owner}/${repo}`);
    return r.default_branch;
  }

  createIssueComment(owner: string, repo: string, issue: number, body: string): Promise<{ html_url: string }> {
    return this.request(`/repos/${owner}/${repo}/issues/${issue}/comments`, { method: "POST", body: { body } });
  }
}

export interface CollectOptions {
  maxRelatedTests: number;
}

/**
 * Gathers the evidence for one escaped bug: the report, the fix, the files the
 * fix touched, and the tests that should have been guarding those files.
 */
export async function collectGitHubEvidence(
  gh: GitHubClient,
  owner: string,
  repo: string,
  issueNumber: number,
  opts: CollectOptions,
): Promise<Evidence> {
  const issue = await gh.getIssue(owner, repo, issueNumber);
  const pull = await gh.findFixPull(owner, repo, issueNumber);
  // base.sha is the repo as it was before the fix, so tests the fix added are not counted as coverage.
  const ref = pull?.base.sha ?? (await gh.getDefaultBranch(owner, repo));

  let changedFiles: ChangedFile[] = [];
  if (pull) {
    changedFiles = await gh.getPullFiles(owner, repo, pull.number);
  } else {
    // No fix yet: fall back to the files named in the stack trace.
    changedFiles = pathsFromText(issue.body ?? "").map((path) => ({ path, status: "suspect", patch: "" }));
  }

  const testInventory = await gh.listTestFiles(owner, repo, ref);

  const wanted = new Set<string>();
  for (const f of changedFiles) {
    if (isTestFile(f.path)) wanted.add(f.path);
    else if (isSourceFile(f.path)) candidateTestsFor(f.path, testInventory).slice(0, 3).forEach((t) => wanted.add(t));
  }

  const relatedTests: TestFile[] = [];
  for (const path of [...wanted].slice(0, opts.maxRelatedTests)) {
    try {
      relatedTests.push({ path, content: await gh.getFile(owner, repo, path, ref) });
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) continue;
      throw err;
    }
  }

  return {
    source: "github",
    externalId: `${owner}/${repo}#${issueNumber}`,
    bug: {
      title: issue.title,
      body: issue.body ?? "",
      url: issue.html_url,
      labels: issue.labels.map((l) => (typeof l === "string" ? l : l.name)),
    },
    fix: pull ? { title: pull.title, url: pull.html_url, body: pull.body ?? "" } : undefined,
    changedFiles,
    testInventory,
    relatedTests,
  };
}
