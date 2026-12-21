#!/usr/bin/env node
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pino from "pino";
import { loadConfig } from "./config.js";
import { AutopsyRequest, Evidence } from "./domain/types.js";
import { TAXONOMY } from "./domain/taxonomy.js";
import { createRuntime } from "./runtime.js";
import { MemoryStore } from "./store/memory.js";

const USAGE = `defect-autopsy <command>

  serve                      Start the API, dashboard and worker (configure with environment variables)
  demo                       Run the bundled sample bugs offline and print each autopsy
  analyze <owner/repo#123>   Autopsy a GitHub issue (uses GITHUB_TOKEN, never posts a comment)
  analyze --file <path>      Autopsy an evidence JSON file (see fixtures/demo)

Set ANTHROPIC_API_KEY to analyse with Claude; without it the offline heuristic analyzer runs.`;

async function run(requests: AutopsyRequest[]): Promise<number> {
  const config = loadConfig({ ...process.env, DATABASE_URL: "", WORKER_POLL_MS: "50" });
  const store = new MemoryStore();
  const rt = createRuntime(config, { store, log: pino({ level: process.env.LOG_LEVEL ?? "warn" }) });
  const ids: string[] = [];
  for (const req of requests) ids.push((await store.enqueue(req)).autopsy.id);
  while (await rt.worker.tick()) {
    /* drain the queue */
  }
  let failed = 0;
  for (const id of ids) {
    const a = (await store.get(id))!;
    console.log(`\n${"=".repeat(78)}\n${a.title}\n${"=".repeat(78)}`);
    if (a.status === "done") console.log(a.reportMarkdown);
    else {
      failed++;
      console.log(`Status: ${a.status}. ${a.error ?? ""}`);
    }
  }
  const ins = await store.insights();
  if (ins.total > 1) {
    console.log(`\n${"-".repeat(78)}\nEscape profile across ${ins.total} bugs`);
    for (const g of ins.byGap) console.log(`  ${String(g.count).padStart(3)}  ${TAXONOMY[g.gap].label}`);
  }
  return failed ? 1 : 0;
}

async function loadEvidenceFile(path: string): Promise<AutopsyRequest> {
  const evidence = Evidence.parse(JSON.parse(await readFile(path, "utf8")));
  return { kind: "inline", evidence };
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "serve") {
    const { startServer } = await import("./server/start.js");
    const server = await startServer();
    await new Promise<void>((resolve) => {
      const stop = () => void server.stop().then(resolve);
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
    });
    return 0;
  }
  if (command === "demo") {
    const here = dirname(fileURLToPath(import.meta.url));
    const dir = join(here, "..", "fixtures", "demo");
    const files = (await readdir(dir)).filter((f) => f.endsWith(".json")).sort();
    return run(await Promise.all(files.map((f) => loadEvidenceFile(join(dir, f)))));
  }
  if (command === "analyze") {
    if (rest[0] === "--file" && rest[1]) return run([await loadEvidenceFile(rest[1])]);
    const m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(rest[0] ?? "");
    if (m) return run([{ kind: "github", owner: m[1]!, repo: m[2]!, issue: Number(m[3]), publish: false }]);
  }
  console.log(USAGE);
  return command && command !== "help" && command !== "--help" ? 2 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
