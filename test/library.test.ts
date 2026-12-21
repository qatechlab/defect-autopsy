import { describe, expect, it } from "vitest";
import * as lib from "../src/index.js";
import { fixture } from "./helpers.js";

describe("library API", () => {
  it("runs an autopsy from minimal input, offline", async () => {
    const r = await lib.autopsy(
      {
        bug: { title: "Total goes negative with store credit" },
        changedFiles: [{ path: "src/pricing.ts", patch: "-  return a - b;\n+  return Math.max(0, a - b);" }],
        relatedTests: [{ path: "src/pricing.test.ts", content: "import { total } from './pricing';\nit('adds', () => {});" }],
      },
      { analyzer: "heuristic" },
    );
    expect(r.analyzer).toBe("heuristic");
    expect(r.analysis.primaryGap).toBe("MISSING_EDGE_CASE");
    expect(r.report).toContain("## Defect autopsy: Missing edge case");
    expect(r.evidence.source).toBe("inline");
  });

  it("accepts full evidence and rejects input without a bug title", async () => {
    expect((await lib.autopsy(fixture("03-flag-config"), { analyzer: "heuristic" })).analysis.primaryGap).toBe("ENV_CONFIG_GAP");
    await expect(lib.autopsy({ bug: { title: "" } }, { analyzer: "heuristic" })).rejects.toThrow();
  });

  it("exports the building blocks", () => {
    for (const name of ["autopsyGitHubIssue", "analyzeHeuristically", "collectGitHubEvidence", "renderReport", "buildApp", "startServer", "verifyGitHubSignature", "TAXONOMY", "MemoryStore", "PostgresStore"]) {
      expect(lib).toHaveProperty(name);
    }
    expect(lib.GAP_CATEGORIES).toHaveLength(9);
  });
});
