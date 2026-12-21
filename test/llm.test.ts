import { describe, expect, it, vi } from "vitest";
import { createAnalyzer } from "../src/analysis/index.js";
import { buildPrompt } from "../src/analysis/llm.js";
import { analyzeHeuristically } from "../src/analysis/heuristic.js";
import { fixture } from "./helpers.js";

const cfg = { ANALYZER: "auto", ANTHROPIC_API_KEY: undefined, ANTHROPIC_MODEL: "claude-opus-5-5", ANTHROPIC_EFFORT: "high" } as const;
const ev = fixture("01-negative-total");
const fake = (impl: () => Promise<unknown>) => ({ messages: { parse: vi.fn(impl) } }) as never;

describe("LLM analyzer", () => {
  it("builds a prompt with the bug, the diff, the tests and the static signals", () => {
    const p = buildPrompt(ev);
    expect(p).toContain("Checkout total goes negative");
    expect(p).toContain("Math.max(0, subtotal - discount - credit)");
    expect(p).toContain("src/checkout/pricing.test.ts");
    expect(p).toContain('"boundaryChange": true');
    expect(p).not.toContain("<omissions>");
  });

  it("tells the model what was cut when a patch is too long", () => {
    const big = { ...ev, changedFiles: [{ path: "src/big.ts", status: "modified", patch: "+x\n".repeat(10_000) }] };
    expect(buildPrompt(big)).toContain("the patch for src/big.ts was cut");
  });

  it("returns the model's analysis and requests structured output", async () => {
    const expected = { ...analyzeHeuristically(ev), summary: "from the model", confidence: 1.4 };
    const client = fake(async () => ({ stop_reason: "end_turn", parsed_output: expected }));
    const res = await createAnalyzer(cfg, client)(ev);
    expect(res.analyzer).toBe("claude-opus-5-5");
    expect(res.analysis.summary).toBe("from the model");
    expect(res.analysis.confidence).toBe(1);
    const call = (client as { messages: { parse: ReturnType<typeof vi.fn> } }).messages.parse.mock.calls[0]![0];
    expect(call.model).toBe("claude-opus-5-5");
    expect(call.output_config.format).toBeDefined();
    expect(call.output_config.effort).toBe("high");
  });

  it("falls back to the heuristic in auto mode when the model fails or refuses", async () => {
    const down = await createAnalyzer(cfg, fake(async () => { throw new Error("529 overloaded"); }))(ev);
    expect(down.analyzer).toBe("heuristic");
    expect(down.fallbackReason).toContain("overloaded");
    const refused = await createAnalyzer(cfg, fake(async () => ({ stop_reason: "refusal", parsed_output: null })))(ev);
    expect(refused.analyzer).toBe("heuristic");
  });

  it("surfaces the failure in llm mode so the job is retried", async () => {
    const analyzer = createAnalyzer({ ...cfg, ANALYZER: "llm" }, fake(async () => { throw new Error("boom"); }));
    await expect(analyzer(ev)).rejects.toThrow("boom");
  });

  it("uses the heuristic when no key is configured", async () => {
    expect((await createAnalyzer(cfg)(ev)).analyzer).toBe("heuristic");
  });
});
