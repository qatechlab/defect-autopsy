/**
 * Pure helpers that relate source files to test files. These replace the
 * "Map tests to changed files" Code node of the n8n workflow.
 */

const TEST_PATTERNS: RegExp[] = [
  /(^|\/)__tests__\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)tests?\/.*\.(py|rb|php|[cm]?[jt]sx?)$/,
  /(^|\/)test_[^/]+\.py$/,
  /_test\.(py|go|rb)$/,
  /_spec\.rb$/,
  /(Test|Tests|IT|Spec)\.(java|kt|cs|scala)$/,
  /(^|\/)(e2e|cypress|playwright)\//,
];

const NON_SOURCE = /\.(md|txt|lock|png|jpe?g|gif|svg|ico|snap)$|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;

const CONFIG_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\.|$)/,
  /\.(ya?ml|toml|ini|properties|conf|cfg|tf|tfvars)$/,
  /(^|\/)(Dockerfile|docker-compose[^/]*|helm|k8s|charts|infra|config|settings)(\/|$|\.)/i,
  /(^|\/)(feature[-_]?flags?|flags)\b/i,
];

export function isTestFile(path: string): boolean {
  return TEST_PATTERNS.some((re) => re.test(path));
}

export function isConfigFile(path: string): boolean {
  return CONFIG_PATTERNS.some((re) => re.test(path));
}

export function isSourceFile(path: string): boolean {
  return !isTestFile(path) && !NON_SOURCE.test(path) && !isConfigFile(path);
}

/** "src/billing/invoice.service.ts" -> "invoice" ; "app/models/user_account.py" -> "user_account" */
export function moduleStem(path: string): string {
  const base = path.split("/").pop() ?? path;
  const noExt = base.replace(/\.[^.]+$/, "");
  return noExt
    .replace(/\.(service|controller|component|module|model|util|utils|helper|handler)$/i, "")
    .replace(/^(test_)/, "")
    .replace(/(_test|\.test|\.spec|_spec|Tests?|IT|Spec)$/, "")
    .toLowerCase();
}

/** Test files whose name or folder suggests they cover the given source file. */
export function candidateTestsFor(sourcePath: string, inventory: string[]): string[] {
  const stem = moduleStem(sourcePath);
  if (stem.length < 3) return [];
  const dir = sourcePath.split("/").slice(0, -1).join("/");
  const scored: Array<[string, number]> = [];
  for (const t of inventory) {
    const tStem = moduleStem(t);
    let score = 0;
    if (tStem === stem) score += 3;
    else if (tStem.includes(stem)) score += 2;
    if (dir && t.startsWith(dir)) score += 1;
    if (score >= 2) scored.push([t, score]);
  }
  return scored.sort((a, b) => b[1] - a[1]).map(([t]) => t);
}

/** Does a test file's content reference the module (import/require or the stem as identifier)? */
export function testReferences(testContent: string, sourcePath: string): boolean {
  const stem = moduleStem(sourcePath);
  if (!stem) return false;
  const escaped = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const importRe = new RegExp(`(import|require|from)[^\\n]*${escaped}`, "i");
  return importRe.test(testContent);
}

const SKIP_PATTERNS: RegExp[] = [
  /\b(it|test|describe)\.skip\s*\(/,
  /\bx(it|describe|test)\s*\(/,
  /\b(it|test|describe)\.todo\s*\(/,
  /@pytest\.mark\.(skip|xfail)/,
  /@unittest\.skip/,
  /@(Disabled|Ignore)\b/,
  /\bt\.Skip\(/,
  /\bpending\s*\(/,
  /\btest\.fixme\s*\(/,
];

export function findSkippedTests(content: string): string[] {
  const hits: string[] = [];
  const lines = content.split("\n");
  lines.forEach((line, i) => {
    if (SKIP_PATTERNS.some((re) => re.test(line))) hits.push(`L${i + 1}: ${line.trim().slice(0, 140)}`);
  });
  return hits;
}

export type Framework = "vitest" | "jest" | "pytest" | "junit" | "go" | "rspec" | "playwright";

export function detectFramework(paths: string[], contents: string[] = []): Framework {
  const all = contents.join("\n");
  if (/from ['"]@playwright\/test['"]/.test(all)) return "playwright";
  if (/from ['"]vitest['"]/.test(all)) return "vitest";
  if (paths.some((p) => p.endsWith(".py"))) return "pytest";
  if (paths.some((p) => /\.(java|kt)$/.test(p))) return "junit";
  if (paths.some((p) => p.endsWith(".go"))) return "go";
  if (paths.some((p) => p.endsWith(".rb"))) return "rspec";
  return "jest";
}

/** File paths mentioned in a stack trace or bug body, e.g. "at foo (src/a/b.ts:12:5)". */
export function pathsFromText(text: string): string[] {
  const re = /([A-Za-z0-9_\-./]+\/[A-Za-z0-9_\-.]+\.(?:[cm]?[jt]sx?|py|go|rb|java|kt|cs|php))(?::\d+)?/g;
  const out = new Set<string>();
  for (const m of text.matchAll(re)) {
    const p = m[1]!.replace(/^\.?\//, "");
    if (!p.includes("node_modules") && !p.startsWith("http")) out.add(p);
  }
  return [...out];
}
