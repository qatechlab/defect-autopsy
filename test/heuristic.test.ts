import { describe, expect, it } from "vitest";
import { analyzeHeuristically, extractSignals } from "../src/analysis/heuristic.js";
import { Analysis } from "../src/domain/types.js";
import { fixture } from "./helpers.js";

describe("heuristic analyzer", () => {
  const cases: Array<[string, string]> = [
    ["01-negative-total", "MISSING_EDGE_CASE"],
    ["02-skipped-rounding-test", "QUARANTINED_TEST"],
    ["03-flag-config", "ENV_CONFIG_GAP"],
    ["04-untested-refund-handler", "NO_TEST"],
    ["05-timezone-data", "TEST_DATA_GAP"],
  ];

  it.each(cases)("%s is classified as %s", (name, gap) => {
    const a = analyzeHeuristically(fixture(name));
    expect(a.primaryGap).toBe(gap);
    expect(Analysis.safeParse(a).success).toBe(true);
    expect(a.rationale.length).toBeGreaterThan(0);
    expect(a.suggestedTest.code).toContain("Regression test for");
  });

  it("does not report files created by the fix as untested", () => {
    const a = analyzeHeuristically(fixture("04-untested-refund-handler"));
    expect(a.untestedFiles).toEqual(["app/webhooks/refund_handler.py"]);
    expect(a.suggestedTest.framework).toBe("pytest");
  });

  it("points at the skipped test and reuses the existing test file", () => {
    const ev = fixture("02-skipped-rounding-test");
    const a = analyzeHeuristically(ev);
    expect(a.suspectTests).toContain("src/billing/__tests__/invoice.test.js");
    expect(a.suggestedTest.path).toBe("src/billing/__tests__/invoice.test.js");
    expect(extractSignals(ev).skipped[0]?.lines[0]).toMatch(/it\.skip/);
  });

  it("still answers, with low confidence, when there is no code evidence", () => {
    const a = analyzeHeuristically({
      source: "t", externalId: "1", bug: { title: "Something broke", body: "", labels: [] },
      changedFiles: [], testInventory: [], relatedTests: [],
    });
    expect(a.primaryGap).toBe("REQUIREMENT_GAP");
    expect(a.confidence).toBeLessThan(0.5);
  });
});
