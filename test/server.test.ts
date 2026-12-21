import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadConfig } from "../src/config.js";
import { createMetrics } from "../src/metrics.js";
import { buildApp } from "../src/server/app.js";
import { signGitHubPayload } from "../src/server/security.js";
import { MemoryStore } from "../src/store/memory.js";
import { fixture } from "./helpers.js";

const SECRET = "whsec";
const TOKEN = "s3cret-token";
const auth = { authorization: `Bearer ${TOKEN}` };

describe("HTTP API", () => {
  let app: FastifyInstance;
  let store: MemoryStore;

  beforeAll(async () => {
    store = new MemoryStore();
    const config = loadConfig({ API_TOKEN: TOKEN, GITHUB_WEBHOOK_SECRET: SECRET });
    app = await buildApp({ config, store, metrics: createMetrics() });
  });
  afterAll(() => app.close());

  const hook = (payload: object, opts: { event?: string; secret?: string } = {}) => {
    const body = JSON.stringify(payload);
    return app.inject({
      method: "POST", url: "/webhooks/github", payload: body,
      headers: { "content-type": "application/json", "x-github-event": opts.event ?? "issues", "x-hub-signature-256": signGitHubPayload(body, opts.secret ?? SECRET) },
    });
  };
  const issuesEvent = (action: string, n: number, labels: string[], label?: string) => ({
    action, issue: { number: n, labels: labels.map((name) => ({ name })) }, ...(label ? { label: { name: label } } : {}),
    repository: { name: "web", owner: { login: "acme" } },
  });

  it("serves health, readiness, metrics and the dashboard without a token", async () => {
    expect((await app.inject("/healthz")).json()).toEqual({ ok: true });
    expect((await app.inject("/readyz")).statusCode).toBe(200);
    expect((await app.inject("/metrics")).body).toContain("defect_autopsy_webhooks_total");
    const page = await app.inject("/");
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.headers["content-security-policy"]).toContain("default-src 'self'");
  });

  it("rejects API calls without the bearer token", async () => {
    expect((await app.inject("/api/autopsies")).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/autopsies", headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/autopsies", headers: auth })).statusCode).toBe(200);
  });

  it("validates and queues an inline autopsy, idempotently", async () => {
    const bad = await app.inject({ method: "POST", url: "/api/autopsies", headers: auth, payload: { kind: "github", owner: "o" } });
    expect(bad.statusCode).toBe(400);
    const payload = { kind: "inline", evidence: fixture("01-negative-total") };
    const first = await app.inject({ method: "POST", url: "/api/autopsies", headers: auth, payload });
    expect(first.statusCode).toBe(202);
    const again = await app.inject({ method: "POST", url: "/api/autopsies", headers: auth, payload });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(first.json().id);
    const got = await app.inject({ url: `/api/autopsies/${first.json().id}`, headers: auth });
    expect(got.json().status).toBe("queued");
    expect((await app.inject({ url: "/api/autopsies/nope", headers: auth })).statusCode).toBe(404);
  });

  it("returns 400 for malformed JSON", async () => {
    const res = await app.inject({ method: "POST", url: "/api/autopsies", headers: { ...auth, "content-type": "application/json" }, payload: "{nope" });
    expect(res.statusCode).toBe(400);
  });

  it("rejects webhooks with a bad or missing signature", async () => {
    expect((await hook(issuesEvent("labeled", 1, ["escaped-defect"], "escaped-defect"), { secret: "wrong" })).statusCode).toBe(401);
    const unsigned = await app.inject({ method: "POST", url: "/webhooks/github", payload: {}, headers: { "x-github-event": "issues" } });
    expect(unsigned.statusCode).toBe(401);
  });

  it("queues an autopsy when the trigger label is added, once per issue", async () => {
    expect((await hook({ zen: "hi" }, { event: "ping" })).statusCode).toBe(200);
    expect((await hook(issuesEvent("labeled", 41, ["bug"], "bug"))).json()).toHaveProperty("ignored");
    expect((await hook(issuesEvent("opened", 41, ["escaped-defect"]))).json()).toHaveProperty("ignored");

    const res = await hook(issuesEvent("labeled", 42, ["bug", "Escaped-Defect"], "Escaped-Defect"));
    expect(res.statusCode).toBe(202);
    expect(res.json().created).toBe(true);
    const redelivery = await hook(issuesEvent("labeled", 42, ["escaped-defect"], "escaped-defect"));
    expect(redelivery.json()).toEqual({ id: res.json().id, created: false });

    const row = await store.get(res.json().id);
    expect(row?.request).toEqual({ kind: "github", owner: "acme", repo: "web", issue: 42, publish: true });
  });

  it("re-runs the autopsy when a labelled issue is closed", async () => {
    const first = await hook(issuesEvent("labeled", 50, ["escaped-defect"], "escaped-defect"));
    await store.update(first.json().id, { status: "done" });
    const closed = await hook(issuesEvent("closed", 50, ["escaped-defect"]));
    expect(closed.json().created).toBe(false);
    expect((await store.get(first.json().id))?.status).toBe("queued");
  });

  it("refuses webhooks when no secret is configured", async () => {
    const open = await buildApp({ config: loadConfig({}), store: new MemoryStore(), metrics: createMetrics() });
    const res = await open.inject({ method: "POST", url: "/webhooks/github", payload: {} });
    expect(res.statusCode).toBe(503);
    expect((await open.inject("/api/insights")).statusCode).toBe(200);
    await open.close();
  });
});
