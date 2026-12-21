import type { Analysis, Evidence } from "../domain/types.js";
import type { Config } from "../config.js";
import { analyzeHeuristically } from "./heuristic.js";
import { analyzeWithLlm, type LlmOptions } from "./llm.js";

export interface AnalyzerResult {
  analysis: Analysis;
  analyzer: string;
  /** Set when the LLM was wanted but the heuristic answered instead. */
  fallbackReason?: string;
}

export type Analyzer = (ev: Evidence) => Promise<AnalyzerResult>;

type AnalyzerConfig = Pick<Config, "ANALYZER" | "ANTHROPIC_API_KEY" | "ANTHROPIC_MODEL" | "ANTHROPIC_EFFORT">;

export function createAnalyzer(cfg: AnalyzerConfig, client?: LlmOptions["client"]): Analyzer {
  const useLlm = cfg.ANALYZER === "llm" || (cfg.ANALYZER === "auto" && Boolean(cfg.ANTHROPIC_API_KEY || client));

  return async (ev) => {
    if (!useLlm) return { analysis: analyzeHeuristically(ev), analyzer: "heuristic" };
    try {
      const analysis = await analyzeWithLlm(ev, {
        apiKey: cfg.ANTHROPIC_API_KEY,
        model: cfg.ANTHROPIC_MODEL,
        effort: cfg.ANTHROPIC_EFFORT,
        client,
      });
      return { analysis, analyzer: cfg.ANTHROPIC_MODEL };
    } catch (err) {
      // In "llm" mode a failure is a real failure and the job is retried.
      if (cfg.ANALYZER === "llm") throw err;
      // In "auto" mode an autopsy from static signals beats no autopsy.
      const fallbackReason = err instanceof Error ? err.message : String(err);
      return { analysis: analyzeHeuristically(ev), analyzer: "heuristic", fallbackReason };
    }
  };
}
