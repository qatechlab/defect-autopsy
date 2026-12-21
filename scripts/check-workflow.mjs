// Structural check for the n8n workflow: every connection points at a real node,
// every node except the trigger and notes is reachable, and no secrets are committed.
import { readFileSync } from "node:fs";

const wf = JSON.parse(readFileSync(new URL("../n8n/escaped-defect-autopsy.workflow.json", import.meta.url), "utf8"));
const names = new Set(wf.nodes.map((n) => n.name));
const errors = [];
if (names.size !== wf.nodes.length) errors.push("duplicate node names");

const targets = new Set();
for (const [from, outs] of Object.entries(wf.connections)) {
  if (!names.has(from)) errors.push(`connection from unknown node "${from}"`);
  for (const branch of outs.main ?? []) {
    for (const c of branch ?? []) {
      if (!names.has(c.node)) errors.push(`"${from}" connects to unknown node "${c.node}"`);
      targets.add(c.node);
    }
  }
}
for (const n of wf.nodes) {
  const isNote = n.type === "n8n-nodes-base.stickyNote";
  const isTrigger = n.type === "n8n-nodes-base.webhook";
  if (!isNote && !isTrigger && !targets.has(n.name)) errors.push(`node "${n.name}" is unreachable`);
  for (const ref of JSON.stringify(n.parameters).matchAll(/\$\('([^']+)'\)/g)) {
    if (!names.has(ref[1])) errors.push(`"${n.name}" references unknown node "${ref[1]}"`);
  }
}
if (/sk-ant-|ghp_|github_pat_|xox[bp]-/.test(JSON.stringify(wf))) errors.push("workflow appears to contain a secret");

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`workflow ok: ${wf.nodes.length} nodes, ${targets.size} connected`);
