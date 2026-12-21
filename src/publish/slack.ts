import type { Analysis, Evidence } from "../domain/types.js";
import { TAXONOMY } from "../domain/taxonomy.js";

export async function postToSlack(webhookUrl: string, ev: Evidence, a: Analysis, fetchImpl: typeof fetch = fetch): Promise<void> {
  const title = ev.bug.url ? `<${ev.bug.url}|${escape(ev.bug.title)}>` : escape(ev.bug.title);
  const res = await fetchImpl(webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: `Defect autopsy: ${title}\n*${TAXONOMY[a.primaryGap].label}* (${Math.round(a.confidence * 100)}% confidence). ${escape(a.summary)}\nNext step: ${escape(a.preventionActions[0] ?? "review the suggested regression test")}`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Slack webhook failed: ${res.status}`);
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
