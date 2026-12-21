import { z } from "zod";

/**
 * Why a defect escaped. Each category maps to a different fix for the test
 * process, which is what makes the trend over time actionable.
 */
export const GAP_CATEGORIES = [
  "NO_TEST",
  "WEAK_ASSERTION",
  "MISSING_EDGE_CASE",
  "QUARANTINED_TEST",
  "ENV_CONFIG_GAP",
  "INTEGRATION_GAP",
  "TEST_DATA_GAP",
  "NON_FUNCTIONAL_GAP",
  "REQUIREMENT_GAP",
] as const;

export const GapCategory = z.enum(GAP_CATEGORIES);
export type GapCategory = z.infer<typeof GapCategory>;

export const ChangedFile = z.object({
  path: z.string().min(1),
  status: z.string().default("modified"),
  patch: z.string().default(""),
});
export type ChangedFile = z.infer<typeof ChangedFile>;

export const TestFile = z.object({
  path: z.string().min(1),
  content: z.string().default(""),
});
export type TestFile = z.infer<typeof TestFile>;

export const BugReport = z.object({
  title: z.string().min(1),
  body: z.string().default(""),
  url: z.string().optional(),
  labels: z.array(z.string()).default([]),
  severity: z.string().optional(),
});
export type BugReport = z.infer<typeof BugReport>;

/** Everything the analyzers look at. Built from GitHub or passed in directly. */
export const Evidence = z.object({
  source: z.string().min(1),
  externalId: z.string().min(1),
  bug: BugReport,
  fix: z
    .object({
      title: z.string().default(""),
      url: z.string().optional(),
      body: z.string().default(""),
    })
    .optional(),
  changedFiles: z.array(ChangedFile).default([]),
  /** Every test file path in the repo (may be large). */
  testInventory: z.array(z.string()).default([]),
  /** Test files whose content was fetched because they look related. */
  relatedTests: z.array(TestFile).default([]),
});
export type Evidence = z.infer<typeof Evidence>;

export const SuggestedTest = z.object({
  framework: z.string(),
  path: z.string(),
  code: z.string(),
});
export type SuggestedTest = z.infer<typeof SuggestedTest>;

/** The analyzer output. Also the JSON schema the LLM must fill. */
export const Analysis = z.object({
  primaryGap: GapCategory,
  secondaryGaps: z.array(GapCategory),
  confidence: z.number().min(0).max(1),
  summary: z.string(),
  rationale: z.array(z.string()),
  untestedFiles: z.array(z.string()),
  suspectTests: z.array(z.string()),
  suggestedTest: SuggestedTest,
  preventionActions: z.array(z.string()),
});
export type Analysis = z.infer<typeof Analysis>;

export type AutopsyStatus = "queued" | "running" | "done" | "failed";

export interface Autopsy {
  id: string;
  source: string;
  externalId: string;
  status: AutopsyStatus;
  attempts: number;
  title: string;
  bugUrl?: string | undefined;
  request: AutopsyRequest;
  evidence?: Evidence | undefined;
  analysis?: Analysis | undefined;
  analyzer?: string | undefined;
  reportMarkdown?: string | undefined;
  error?: string | undefined;
  createdAt: string;
  updatedAt: string;
  nextRunAt: string;
}

/** What a caller asks for: either a GitHub issue to investigate or inline evidence. */
export const AutopsyRequest = z.union([
  z.object({
    kind: z.literal("github"),
    owner: z.string().min(1),
    repo: z.string().min(1),
    issue: z.number().int().positive(),
    publish: z.boolean().default(true),
  }),
  z.object({
    kind: z.literal("inline"),
    evidence: Evidence,
  }),
]);
export type AutopsyRequest = z.infer<typeof AutopsyRequest>;

export function requestKey(req: AutopsyRequest): { source: string; externalId: string; title: string } {
  if (req.kind === "github") {
    return {
      source: "github",
      externalId: `${req.owner}/${req.repo}#${req.issue}`,
      title: `${req.owner}/${req.repo}#${req.issue}`,
    };
  }
  return { source: req.evidence.source, externalId: req.evidence.externalId, title: req.evidence.bug.title };
}
