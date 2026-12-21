import { describe, expect, it } from "vitest";
import { candidateTestsFor, detectFramework, findSkippedTests, isConfigFile, isSourceFile, isTestFile, moduleStem, pathsFromText, testReferences } from "../src/evidence/testMapper.js";

describe("testMapper", () => {
  it("recognises test files across ecosystems", () => {
    for (const p of ["src/a.test.ts", "src/__tests__/a.js", "tests/test_pay.py", "pkg/pay_test.go", "src/test/java/PayTest.java", "spec/pay_spec.rb", "e2e/login.ts"]) {
      expect(isTestFile(p), p).toBe(true);
    }
    for (const p of ["src/a.ts", "app/latest.py", "pkg/contest.go"]) expect(isTestFile(p), p).toBe(false);
  });

  it("separates config from source", () => {
    expect(isConfigFile("deploy/helm/values-production.yaml")).toBe(true);
    expect(isSourceFile("deploy/helm/values-production.yaml")).toBe(false);
    expect(isSourceFile("src/pricing.ts")).toBe(true);
    expect(isSourceFile("README.md")).toBe(false);
  });

  it("derives a module stem from source and test names", () => {
    expect(moduleStem("src/billing/invoice.service.ts")).toBe("invoice");
    expect(moduleStem("tests/test_refund_handler.py")).toBe("refund_handler");
    expect(moduleStem("src/a/pricing.test.ts")).toBe("pricing");
  });

  it("maps a source file to its tests, best match first", () => {
    const inv = ["src/cart/cart.test.ts", "src/checkout/pricing.test.ts", "e2e/pricing-page.spec.ts"];
    expect(candidateTestsFor("src/checkout/pricing.ts", inv)).toEqual(["src/checkout/pricing.test.ts", "e2e/pricing-page.spec.ts"]);
    expect(candidateTestsFor("src/checkout/refunds.ts", inv)).toEqual([]);
  });

  it("detects content references and skipped tests", () => {
    expect(testReferences("import { total } from './pricing';", "src/checkout/pricing.ts")).toBe(true);
    expect(testReferences("import { x } from './tax';", "src/checkout/pricing.ts")).toBe(false);
    expect(findSkippedTests("it('a', () => {});\n  it.skip('b', () => {});\n@pytest.mark.skip\n")).toHaveLength(2);
  });

  it("detects the framework and stack-trace paths", () => {
    expect(detectFramework(["a.test.ts"], ["import { it } from 'vitest'"])).toBe("vitest");
    expect(detectFramework(["tests/test_a.py"])).toBe("pytest");
    expect(pathsFromText("at f (src/a/b.ts:12:5)\n  File \"app/x.py\", line 3\n node_modules/x/y.js:1")).toEqual(["src/a/b.ts", "app/x.py"]);
  });
});
