import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((v) => v === "1" || v?.toLowerCase() === "true");

const Env = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default("0.0.0.0"),
  LOG_LEVEL: z.string().default("info"),

  /** Postgres connection. When empty the app uses an in-memory store (demo / tests). */
  DATABASE_URL: z.string().optional(),

  /** Bearer token for /api/*. When empty the API is open (local demo only). */
  API_TOKEN: z.string().optional(),

  GITHUB_TOKEN: z.string().optional(),
  GITHUB_API_URL: z.string().default("https://api.github.com"),
  GITHUB_WEBHOOK_SECRET: z.string().optional(),
  /** Issue label that marks a bug as escaped to production. */
  TRIGGER_LABEL: z.string().default("escaped-defect"),
  /** Post the autopsy back to the issue as a comment. */
  PUBLISH_GITHUB_COMMENT: bool,

  SLACK_WEBHOOK_URL: z.string().optional(),

  /** Analyzer: "auto" uses Claude when ANTHROPIC_API_KEY is set, otherwise heuristic. */
  ANALYZER: z.enum(["auto", "llm", "heuristic"]).default("auto"),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-5"),
  ANTHROPIC_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("high"),

  WORKER_CONCURRENCY: z.coerce.number().int().min(1).default(2),
  WORKER_POLL_MS: z.coerce.number().int().min(50).default(1000),
  MAX_ATTEMPTS: z.coerce.number().int().min(1).default(4),
  /** Upper bound on test files whose content is fetched per autopsy. */
  MAX_RELATED_TESTS: z.coerce.number().int().min(0).default(12),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}
