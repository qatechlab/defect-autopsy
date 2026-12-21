import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { z } from "zod";
import type { Config } from "../config.js";
import { AutopsyRequest, type Autopsy } from "../domain/types.js";
import { TAXONOMY } from "../domain/taxonomy.js";
import type { Store } from "../store/types.js";
import type { Metrics } from "../metrics.js";
import { safeEqual, verifyGitHubSignature } from "./security.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export interface AppDeps {
  config: Config;
  store: Store;
  metrics: Metrics;
  logger?: boolean | object;
}

const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
  status: z.enum(["queued", "running", "done", "failed"]).optional(),
});

const IssuesEvent = z.object({
  action: z.string(),
  issue: z.object({
    number: z.number().int(),
    pull_request: z.unknown().optional(),
    labels: z.array(z.object({ name: z.string() })).default([]),
  }),
  label: z.object({ name: z.string() }).optional(),
  repository: z.object({ name: z.string(), owner: z.object({ login: z.string() }) }),
});

/** The list view leaves out the bulky evidence and report. */
const summary = (a: Autopsy) => ({
  id: a.id,
  source: a.source,
  externalId: a.externalId,
  status: a.status,
  attempts: a.attempts,
  title: a.title,
  bugUrl: a.bugUrl,
  primaryGap: a.analysis?.primaryGap,
  confidence: a.analysis?.confidence,
  analyzer: a.analyzer,
  error: a.error,
  createdAt: a.createdAt,
  updatedAt: a.updatedAt,
});

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { config, store, metrics } = deps;
  const app = Fastify({ logger: deps.logger ?? false, bodyLimit: 5 * 1024 * 1024, trustProxy: true });

  // Keep the raw bytes: webhook signatures are computed over them, not over re-serialised JSON.
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (req, body, done) => {
    req.rawBody = body as Buffer;
    try {
      done(null, body.length ? JSON.parse(body.toString("utf8")) : {});
    } catch {
      const err = new Error("Request body is not valid JSON") as Error & { statusCode: number };
      err.statusCode = 400;
      done(err);
    }
  });

  const requireToken = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!config.API_TOKEN) return;
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!safeEqual(token, config.API_TOKEN)) {
      await reply.code(401).send({ error: "unauthorized" });
    }
  };

  app.get("/healthz", async () => ({ ok: true }));

  app.get("/readyz", async (_req, reply) => {
    try {
      await store.ping();
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  app.get("/metrics", async (_req, reply) => {
    return reply.header("content-type", metrics.registry.contentType).send(await metrics.registry.metrics());
  });

  const here = dirname(fileURLToPath(import.meta.url));
  app.get("/", async (_req, reply) => {
    const html = await readFile(join(here, "public", "index.html"), "utf8");
    return reply
      .header("content-type", "text/html; charset=utf-8")
      .header("content-security-policy", "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'")
      .header("x-content-type-options", "nosniff")
      .send(html);
  });

  app.post("/webhooks/github", async (req, reply) => {
    if (!config.GITHUB_WEBHOOK_SECRET) {
      metrics.webhooks.inc({ outcome: "not_configured" });
      return reply.code(503).send({ error: "GITHUB_WEBHOOK_SECRET is not configured" });
    }
    const signature = req.headers["x-hub-signature-256"];
    if (!req.rawBody || !verifyGitHubSignature(req.rawBody, Array.isArray(signature) ? signature[0] : signature, config.GITHUB_WEBHOOK_SECRET)) {
      metrics.webhooks.inc({ outcome: "bad_signature" });
      return reply.code(401).send({ error: "invalid signature" });
    }
    const event = req.headers["x-github-event"];
    if (event === "ping") return { ok: true };
    if (event !== "issues") {
      metrics.webhooks.inc({ outcome: "ignored" });
      return reply.code(202).send({ ignored: `event ${String(event)}` });
    }
    const parsed = IssuesEvent.safeParse(req.body);
    if (!parsed.success) {
      metrics.webhooks.inc({ outcome: "invalid" });
      return reply.code(400).send({ error: "unexpected issues payload" });
    }
    const { action, issue, label, repository } = parsed.data;
    const wanted = config.TRIGGER_LABEL.toLowerCase();
    const hasLabel = issue.labels.some((l) => l.name.toLowerCase() === wanted);
    // Labelled as escaped, or an already-labelled issue was closed (the fix is known by then).
    const triggered =
      !issue.pull_request && ((action === "labeled" && label?.name.toLowerCase() === wanted) || (action === "closed" && hasLabel));
    if (!triggered) {
      metrics.webhooks.inc({ outcome: "ignored" });
      return reply.code(202).send({ ignored: `action ${action}` });
    }
    const request = AutopsyRequest.parse({
      kind: "github",
      owner: repository.owner.login,
      repo: repository.name,
      issue: issue.number,
    });
    const { autopsy, created } = await store.enqueue(request);
    // Closing after the label means the fix now exists: analyse again with the real diff.
    if (!created && action === "closed" && autopsy.status !== "running") await store.requeue(autopsy.id);
    metrics.webhooks.inc({ outcome: created ? "queued" : "duplicate" });
    return reply.code(202).send({ id: autopsy.id, created });
  });

  app.register(async (api) => {
    api.addHook("preHandler", requireToken);

    api.post("/autopsies", async (req, reply) => {
      const parsed = AutopsyRequest.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid request", issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
      }
      const { autopsy, created } = await store.enqueue(parsed.data);
      return reply.code(created ? 202 : 200).send({ id: autopsy.id, status: autopsy.status, created });
    });

    api.get("/autopsies", async (req, reply) => {
      const q = ListQuery.safeParse(req.query);
      if (!q.success) return reply.code(400).send({ error: "invalid query" });
      const rows = await store.list(q.data);
      return { items: rows.map(summary), limit: q.data.limit, offset: q.data.offset };
    });

    api.get<{ Params: { id: string } }>("/autopsies/:id", async (req, reply) => {
      const row = await store.get(req.params.id);
      if (!row) return reply.code(404).send({ error: "not found" });
      return row;
    });

    api.post<{ Params: { id: string } }>("/autopsies/:id/rerun", async (req, reply) => {
      const row = await store.requeue(req.params.id);
      if (!row) return reply.code(404).send({ error: "not found or currently running" });
      return reply.code(202).send({ id: row.id, status: row.status });
    });

    api.get("/insights", async () => store.insights());
    api.get("/taxonomy", async () => TAXONOMY);
  }, { prefix: "/api" });

  return app;
}
