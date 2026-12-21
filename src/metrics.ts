import { Counter, Histogram, Registry, collectDefaultMetrics } from "prom-client";

export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  return {
    registry,
    autopsies: new Counter({
      name: "defect_autopsy_completed_total",
      help: "Autopsies completed, by primary gap and analyzer",
      labelNames: ["gap", "analyzer"] as const,
      registers: [registry],
    }),
    failures: new Counter({
      name: "defect_autopsy_failures_total",
      help: "Autopsy attempts that failed",
      labelNames: ["final"] as const,
      registers: [registry],
    }),
    llmFallbacks: new Counter({
      name: "defect_autopsy_llm_fallbacks_total",
      help: "Autopsies answered by the heuristic analyzer because the LLM call failed",
      registers: [registry],
    }),
    duration: new Histogram({
      name: "defect_autopsy_duration_seconds",
      help: "Time to run one autopsy",
      buckets: [0.1, 0.5, 1, 5, 15, 30, 60, 120],
      registers: [registry],
    }),
    webhooks: new Counter({
      name: "defect_autopsy_webhooks_total",
      help: "GitHub webhook deliveries, by outcome",
      labelNames: ["outcome"] as const,
      registers: [registry],
    }),
  };
}

export type Metrics = ReturnType<typeof createMetrics>;
