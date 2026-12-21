import { describe, expect, it } from "vitest";
import { collectGitHubEvidence, GitHubClient, GitHubError } from "../src/evidence/github.js";

type Route = [RegExp, unknown | ((url: string) => unknown), number?];

function fakeGitHub(routes: Route[]) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
    const route = routes.find(([re]) => re.test(url));
    if (!route) return new Response("not found", { status: 404 });
    const body = typeof route[1] === "function" ? (route[1] as (u: string) => unknown)(url) : route[1];
    return new Response(JSON.stringify(body), { status: route[2] ?? 200 });
  }) as typeof fetch;
  return { gh: new GitHubClient({ token: "t", fetchImpl }), calls };
}

const b64 = (s: string) => ({ content: Buffer.from(s).toString("base64"), encoding: "base64" });

describe("GitHub evidence collector", () => {
  it("collects the bug, the merged fix, its files and the pre-fix tests", async () => {
    const { gh, calls } = fakeGitHub([
      [/\/issues\/7\/timeline/, [
        { event: "labeled" },
        { event: "cross-referenced", source: { issue: { number: 9, pull_request: {} } } },
        { event: "cross-referenced", source: { issue: { number: 8 } } },
      ]],
      [/\/issues\/7$/, { title: "Total is negative", body: "boom", html_url: "https://github.com/o/r/issues/7", labels: [{ name: "escaped-defect" }] }],
      [/\/pulls\/9\/files/, [
        { filename: "src/pricing.ts", status: "modified", patch: "-a\n+b" },
        { filename: "src/pricing.test.ts", status: "modified", patch: "+test" },
      ]],
      [/\/pulls\/9$/, { number: 9, title: "Fix total", body: "Fixes #7", html_url: "https://github.com/o/r/pull/9", merged_at: "2026-01-01", merge_commit_sha: "m", base: { ref: "main", sha: "basesha" } }],
      [/\/git\/trees\/basesha/, { truncated: false, tree: [
        { path: "src/pricing.ts", type: "blob" }, { path: "src/pricing.test.ts", type: "blob" }, { path: "src/cart.test.ts", type: "blob" }, { path: "src", type: "tree" },
      ] }],
      [/\/contents\/src\/pricing\.test\.ts\?ref=basesha/, b64("it('adds', () => {})")],
    ]);

    const ev = await collectGitHubEvidence(gh, "o", "r", 7, { maxRelatedTests: 5 });

    expect(ev.externalId).toBe("o/r#7");
    expect(ev.bug.labels).toEqual(["escaped-defect"]);
    expect(ev.fix?.title).toBe("Fix total");
    expect(ev.changedFiles.map((f) => f.path)).toEqual(["src/pricing.ts", "src/pricing.test.ts"]);
    expect(ev.testInventory).toEqual(["src/pricing.test.ts", "src/cart.test.ts"]);
    expect(ev.relatedTests).toEqual([{ path: "src/pricing.test.ts", content: "it('adds', () => {})" }]);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("falls back to stack-trace paths when there is no fix yet", async () => {
    const { gh } = fakeGitHub([
      [/\/timeline/, []],
      [/\/issues\/3$/, { title: "Crash", body: "at f (src/a/b.ts:1:1)", html_url: "u", labels: [] }],
      [/\/repos\/o\/r$/, { default_branch: "main" }],
      [/\/git\/trees\/main/, { truncated: false, tree: [] }],
    ]);
    const ev = await collectGitHubEvidence(gh, "o", "r", 3, { maxRelatedTests: 5 });
    expect(ev.fix).toBeUndefined();
    expect(ev.changedFiles).toEqual([{ path: "src/a/b.ts", status: "suspect", patch: "" }]);
  });

  it("marks 404 as permanent and 5xx as retryable", async () => {
    const { gh } = fakeGitHub([[/\/issues\/1$/, { message: "down" }, 502]]);
    const e1 = await gh.getIssue("o", "r", 1).catch((e: unknown) => e);
    const e2 = await gh.getIssue("o", "r", 2).catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(GitHubError);
    expect((e1 as GitHubError).retryable).toBe(true);
    expect((e2 as GitHubError).retryable).toBe(false);
  });
});
