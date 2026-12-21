import type { Analysis, Evidence, GapCategory, SuggestedTest } from "../domain/types.js";
import { TAXONOMY } from "../domain/taxonomy.js";
import {
  candidateTestsFor,
  detectFramework,
  findSkippedTests,
  isConfigFile,
  isSourceFile,
  isTestFile,
  moduleStem,
  testReferences,
  type Framework,
} from "../evidence/testMapper.js";

/** Signals extracted from the evidence. The LLM analyzer receives these too. */
export interface Signals {
  sourceFiles: string[];
  configFiles: string[];
  testsChangedByFix: string[];
  coverage: Array<{ file: string; tests: string[] }>;
  untestedFiles: string[];
  skipped: Array<{ test: string; lines: string[] }>;
  boundaryChange: boolean;
  integrationHint: boolean;
  nonFunctionalHint: boolean;
  dataHint: boolean;
  requirementHint: boolean;
  framework: Framework;
}

const BOUNDARY_RE = /^[+-].*(<=|>=|[^=!<>]<[^=<]|[^=>-]>[^=>]|\bnull\b|\bundefined\b|\bNone\b|\bnil\b|\.length\b|\bisEmpty\b|\bNaN\b|\?\?|\?\.|\boverflow\b|Math\.(min|max|floor|ceil|round)|\b0\b)/m;
const INTEGRATION_RE = /\b(contract|schema|migration|serializ|deserializ|payload|webhook|upstream|downstream|grpc|graphql|openapi|api version|status code|\b50[0-4]\b|foreign key|third[- ]party)\b/i;
const NON_FUNCTIONAL_RE = /\b(timeout|timed out|latency|slow|memory leak|oom|out of memory|deadlock|race condition|concurren|thread|load|throttl|rate limit|xss|csrf|injection|unauthori[sz]ed access|accessib|a11y|screen reader)\b/i;
const DATA_RE = /\b(unicode|emoji|encoding|utf-?8|timezone|time zone|daylight|dst|locale|currency|leap year|legacy (data|record|account)|specific (customer|tenant|account)|large (file|dataset|payload)|special character)\b/i;
const REQUIREMENT_RE = /\b(never specified|not specified|unclear requirement|undocumented|ambiguous|no acceptance criteri|expected behaviou?r (was|is) (unclear|undefined)|product decision|spec (was|is) missing)\b/i;

export function extractSignals(ev: Evidence): Signals {
  // Files the fix created did not exist when the bug shipped, so they cannot have been "untested".
  const sourceFiles = ev.changedFiles.filter((f) => isSourceFile(f.path) && f.status !== "added").map((f) => f.path);
  const configFiles = ev.changedFiles.filter((f) => isConfigFile(f.path)).map((f) => f.path);
  const testsChangedByFix = ev.changedFiles.filter((f) => isTestFile(f.path)).map((f) => f.path);
  const inventory = ev.testInventory.length ? ev.testInventory : ev.relatedTests.map((t) => t.path);

  const coverage = sourceFiles.map((file) => {
    const byName = candidateTestsFor(file, inventory);
    const byContent = ev.relatedTests.filter((t) => t.content && testReferences(t.content, file)).map((t) => t.path);
    return { file, tests: [...new Set([...byName, ...byContent])] };
  });

  const skipped = ev.relatedTests
    .map((t) => ({ test: t.path, lines: findSkippedTests(t.content) }))
    .filter((s) => s.lines.length > 0);

  const text = `${ev.bug.title}\n${ev.bug.body}\n${ev.fix?.title ?? ""}\n${ev.fix?.body ?? ""}`;
  const sourcePatches = ev.changedFiles.filter((f) => isSourceFile(f.path)).map((f) => f.patch).join("\n");

  return {
    sourceFiles,
    configFiles,
    testsChangedByFix,
    coverage,
    untestedFiles: coverage.filter((c) => c.tests.length === 0).map((c) => c.file),
    skipped,
    boundaryChange: BOUNDARY_RE.test(sourcePatches),
    integrationHint: INTEGRATION_RE.test(text),
    nonFunctionalHint: NON_FUNCTIONAL_RE.test(text),
    dataHint: DATA_RE.test(text),
    requirementHint: REQUIREMENT_RE.test(text),
    framework: detectFramework(
      [...ev.relatedTests.map((t) => t.path), ...ev.changedFiles.map((f) => f.path)],
      ev.relatedTests.map((t) => t.content),
    ),
  };
}

/**
 * Deterministic analyzer. Needs no API key, so the app is fully usable offline,
 * and it is the fallback when the LLM analyzer is unavailable.
 */
export function analyzeHeuristically(ev: Evidence): Analysis {
  const s = extractSignals(ev);
  const scores = new Map<GapCategory, number>();
  const why = new Map<GapCategory, string>();
  const vote = (gap: GapCategory, weight: number, reason: string) => {
    scores.set(gap, (scores.get(gap) ?? 0) + weight);
    if (!why.has(gap)) why.set(gap, reason);
  };

  if (s.skipped.length > 0) {
    vote("QUARANTINED_TEST", 5, `Related tests are skipped or disabled: ${s.skipped.map((k) => `${k.test} (${k.lines[0]})`).join("; ")}.`);
  }
  if (s.sourceFiles.length === 0 && s.configFiles.length > 0) {
    vote("ENV_CONFIG_GAP", 5, `The fix only changed configuration (${s.configFiles.join(", ")}), which test environments did not exercise.`);
  } else if (s.configFiles.length > 0) {
    vote("ENV_CONFIG_GAP", 1.5, `The fix also changed configuration: ${s.configFiles.join(", ")}.`);
  }
  if (s.sourceFiles.length > 0) {
    const ratio = s.untestedFiles.length / s.sourceFiles.length;
    if (ratio > 0) {
      vote("NO_TEST", 2 + 2 * ratio, `No test file maps to ${s.untestedFiles.length} of ${s.sourceFiles.length} changed source files: ${s.untestedFiles.join(", ")}.`);
    }
    if (ratio < 1) {
      const covered = s.coverage.filter((c) => c.tests.length > 0);
      if (s.boundaryChange) {
        vote("MISSING_EDGE_CASE", 3.5, `Tests exist for ${covered.map((c) => c.file).join(", ")}, but the fix changed a boundary or null check that they did not cover.`);
      }
      vote("WEAK_ASSERTION", 2, `Tests exist for ${covered.map((c) => c.file).join(", ")} and passed while the bug was present, so they did not assert this behaviour.`);
    }
  }
  if (s.integrationHint) vote("INTEGRATION_GAP", 2.5, "The report or fix describes a contract between components (API, schema, payload or migration).");
  if (s.nonFunctionalHint) vote("NON_FUNCTIONAL_GAP", 3, "The report describes performance, concurrency, security or accessibility behaviour.");
  if (s.dataHint) vote("TEST_DATA_GAP", 2.5, "The bug was triggered by real-world data that fixtures rarely include (encoding, time zone, locale or legacy records).");
  if (s.requirementHint) vote("REQUIREMENT_GAP", 3, "The report says the expected behaviour was never specified.");
  if (scores.size === 0) {
    vote("REQUIREMENT_GAP", 1, "No changed code or related tests were found, so the gap cannot be traced to a test; check whether the behaviour was ever specified.");
  }

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  const [primaryGap, top] = ranked[0]!;
  const second = ranked[1]?.[1] ?? 0;
  const secondaryGaps = ranked.slice(1, 3).filter(([, v]) => v >= 2).map(([g]) => g);
  // Confidence grows with the winning margin and with how much evidence we had.
  const evidenceWeight = ev.changedFiles.length > 0 ? 1 : 0.6;
  const confidence = Math.round(Math.min(0.9, (0.45 + 0.1 * (top - second)) * evidenceWeight) * 100) / 100;

  const suspectTests = [...new Set([...s.skipped.map((k) => k.test), ...s.coverage.flatMap((c) => c.tests)])].slice(0, 10);

  return {
    primaryGap,
    secondaryGaps,
    confidence,
    summary: TAXONOMY[primaryGap].meaning,
    rationale: ranked.slice(0, 4).map(([g]) => why.get(g)!),
    untestedFiles: s.untestedFiles,
    suspectTests,
    suggestedTest: draftTest(ev, s),
    preventionActions: [primaryGap, ...secondaryGaps].map((g) => TAXONOMY[g].processFix),
  };
}

function draftTest(ev: Evidence, s: Signals): SuggestedTest {
  const target = s.untestedFiles[0] ?? s.sourceFiles[0] ?? s.configFiles[0] ?? "the affected module";
  const stem = moduleStem(target) || "regression";
  const title = ev.bug.title.replace(/[`'"\\]/g, "").slice(0, 90);
  const ref = ev.bug.url ?? ev.externalId;
  const existing = s.coverage.find((c) => c.file === target)?.tests[0];
  const dir = target.includes("/") ? target.split("/").slice(0, -1).join("/") : ".";

  switch (s.framework) {
    case "pytest":
      return {
        framework: "pytest",
        path: existing ?? `tests/test_${stem}_regression.py`,
        code: `# Regression test for ${ref}\ndef test_${stem}_${slug(title)}():\n    # Arrange: reproduce the input from the bug report\n    # Act: call the code path in ${target}\n    # Assert: the behaviour the bug report expected\n    raise NotImplementedError("Fill in from the bug report: ${title}")\n`,
      };
    case "junit":
      return {
        framework: "junit",
        path: existing ?? `src/test/java/${pascal(stem)}RegressionTest.java`,
        code: `// Regression test for ${ref}\nimport org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\n\nclass ${pascal(stem)}RegressionTest {\n    @Test\n    void ${camel(slug(title))}() {\n        // Arrange: reproduce the input from the bug report\n        // Act: call the code path in ${target}\n        // Assert: the behaviour the bug report expected\n        fail("Fill in from the bug report: ${title}");\n    }\n}\n`,
      };
    case "go":
      return {
        framework: "go",
        path: existing ?? `${dir}/${stem}_regression_test.go`,
        code: `// Regression test for ${ref}\nfunc Test${pascal(stem)}Regression(t *testing.T) {\n\t// Arrange: reproduce the input from the bug report\n\t// Act: call the code path in ${target}\n\t// Assert: the behaviour the bug report expected\n\tt.Fatal("Fill in from the bug report: ${title}")\n}\n`,
      };
    case "rspec":
      return {
        framework: "rspec",
        path: existing ?? `spec/${stem}_regression_spec.rb`,
        code: `# Regression test for ${ref}\nRSpec.describe "${stem}" do\n  it "${title}" do\n    # Arrange / Act on ${target}, then assert the expected behaviour\n    raise NotImplementedError, "Fill in from the bug report"\n  end\nend\n`,
      };
    case "playwright":
      return {
        framework: "playwright",
        path: existing ?? `e2e/${stem}.regression.spec.ts`,
        code: `// Regression test for ${ref}\nimport { test, expect } from "@playwright/test";\n\ntest("${title}", async ({ page }) => {\n  // Arrange: navigate to the screen from the bug report\n  // Act: repeat the reported steps\n  // Assert: the behaviour the bug report expected\n  test.fail(true, "Fill in from the bug report");\n});\n`,
      };
    default: {
      const fw = s.framework;
      const imp = fw === "vitest" ? `import { describe, it, expect } from "vitest";\n\n` : "";
      const ext = /\.[cm]?tsx?$/.test(target) ? "ts" : "js";
      return {
        framework: fw,
        path: existing ?? `${dir}/${stem}.regression.test.${ext}`,
        code: `// Regression test for ${ref}\n${imp}describe("${stem}", () => {\n  it("${title}", () => {\n    // Arrange: reproduce the input from the bug report\n    // Act: call the code path in ${target}\n    // Assert: the behaviour the bug report expected\n    throw new Error("Fill in from the bug report");\n  });\n});\n`,
      };
    }
  }
}

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "regression";
const pascal = (t: string) => t.replace(/(^|[_\-.\s])+(\w)/g, (_m, _s, c: string) => c.toUpperCase());
const camel = (t: string) => {
  const p = pascal(t);
  return p.charAt(0).toLowerCase() + p.slice(1);
};
