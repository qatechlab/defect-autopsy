# Defect Autopsy

**When a bug escapes to production, Defect Autopsy tells you why your tests missed it, drafts the regression test that would have caught it, and tracks which kind of gap keeps letting bugs through.**

Most QA tooling looks at tests that fail. The expensive problem is the opposite one: every test passed and the bug shipped anyway. Teams measure this as *defect leakage*, but the number alone does not say what to change. Finding out means a person reading the bug, the fix and the test suite side by side, so it rarely happens, and the same kind of gap leaks again next quarter.

Defect Autopsy does that reading automatically. Label a GitHub issue `escaped-defect` and it:

1. finds the pull request that fixed the bug and reads its diff,
2. looks at the test suite **as it was before the fix** and works out which tests should have guarded the changed code,
3. classifies the gap into one of nine categories (no test, weak assertion, missing edge case, quarantined test, config gap, integration gap, test data gap, non-functional gap, requirement gap),
4. writes the missing regression test in your framework,
5. comments the autopsy on the issue, and
6. keeps a running profile of *why* your defects escape, so you can fix the process and not only the bug.

This repository contains the idea in two forms:

- [`n8n/`](n8n/) holds the original **n8n workflow** (28 nodes), importable as is.
- [`src/`](src/) is the **production app** that workflow was ported to: a typed service with a durable queue, retries, auth, tests and a dashboard.

[`docs/from-n8n-to-app.md`](docs/from-n8n-to-app.md) maps every n8n node to the code that replaced it and explains what the port added.

## Install

```bash
npm install defect-autopsy
```

Node 22 or newer. No API key, database or GitHub access is needed to start: without a key the offline analyzer runs.

## Try it in one minute

```bash
npx defect-autopsy demo
```

This runs five sample bugs and prints a report for each, then the escape profile:

```
## Defect autopsy: Quarantined test

**Why the tests missed it:** A test that would have caught it exists but is skipped or disabled.

### Evidence
- Related tests are skipped or disabled: src/billing/__tests__/invoice.test.js (L9: it.skip('rounds zero-decimal currencies', () => {).
...
```

## Use it in your application

```ts
import { autopsy } from "defect-autopsy";

const { analysis, report, analyzer } = await autopsy({
  bug: { title: "Checkout total goes negative with a 100% coupon and store credit" },
  changedFiles: [{ path: "src/checkout/pricing.ts", patch: "-  return subtotal - discount - credit;\n+  return Math.max(0, subtotal - discount - credit);" }],
  relatedTests: [{ path: "src/checkout/pricing.test.ts", content: "..." }],
});

analysis.primaryGap;          // "MISSING_EDGE_CASE"
analysis.suggestedTest.code;  // the regression test to add
report;                       // markdown, ready for an issue comment or Slack
```

Or point it at a GitHub issue and let it collect the evidence. It reads the fix PR, the diff and the pre-fix tests:

```ts
import { autopsyGitHubIssue } from "defect-autopsy";

const result = await autopsyGitHubIssue(
  { owner: "your-org", repo: "your-repo", issue: 123 },
  { githubToken: process.env.GITHUB_TOKEN, comment: false },
);
```

Set `ANTHROPIC_API_KEY` (or pass `anthropicApiKey`) to analyse with Claude and get a complete, runnable regression test in place of the offline skeleton.

The same thing from a terminal, which never posts anything:

```bash
GITHUB_TOKEN=... npx defect-autopsy analyze your-org/your-repo#123
npx defect-autopsy analyze --file evidence.json
```

Other exports: `analyzeHeuristically`, `collectGitHubEvidence`, `renderReport`, `TAXONOMY`, `verifyGitHubSignature`, and `buildApp` / `startServer` to embed the whole service. Types ship with the package.

## Run it as a service

The package also contains the full service: API, durable queue, dashboard and GitHub webhook.

```bash
npx defect-autopsy serve          # http://localhost:8080, in-memory store
```

Open the dashboard, press **Load sample**, then **Run autopsy**. For Postgres, clone the repository and use the compose file:

```bash
git clone https://github.com/qatechlab/defect-autopsy.git
cd defect-autopsy
docker compose up --build         # http://localhost:8080
```

## Connect it to a repository

1. Deploy the app somewhere GitHub can reach, with `DATABASE_URL`, `API_TOKEN`, `GITHUB_TOKEN` and `GITHUB_WEBHOOK_SECRET` set. See [`.env.example`](.env.example).
2. In the repository, go to **Settings → Webhooks → Add webhook**. Payload URL `https://your-host/webhooks/github`, content type `application/json`, the same secret, and the **Issues** event only.
3. Create the label `escaped-defect`.
4. Set `PUBLISH_GITHUB_COMMENT=true` when you want autopsies posted on the issue. It is off by default so a first install only writes to its own database.

An autopsy runs when the label is added, and again when a labelled issue is closed, because by then the fix is merged and the diff is known.

## Analyzers

| Mode | When | What you get |
| --- | --- | --- |
| Claude (`ANTHROPIC_API_KEY` set) | default when a key is present | Reasoned classification from the diff and tests, with a complete regression test. Output is schema-checked. |
| Heuristic (no key, or `ANALYZER=heuristic`) | offline, CI, demos | Deterministic classification from static signals: file-to-test mapping, skipped tests, boundary changes, config-only fixes. The suggested test is a skeleton to fill in. |

In `auto` mode a failed or refused model call falls back to the heuristic, so an autopsy is always produced. The fallback is logged and counted in `defect_autopsy_llm_fallbacks_total`.

The heuristic analyzer is a starting point, not a verdict. It maps tests to code by file name and import, so it can miss tests that reach the code indirectly. Treat both analyzers' output as a draft for a person to review.

## API

All `/api` routes need `Authorization: Bearer $API_TOKEN` when `API_TOKEN` is set.

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/autopsies` | Queue an autopsy. Body is `{"kind":"github","owner","repo","issue"}` or `{"kind":"inline","evidence":{...}}` (see [`fixtures/demo`](fixtures/demo)). Idempotent per bug. |
| `GET` | `/api/autopsies` | List, with `limit`, `offset`, `status`. |
| `GET` | `/api/autopsies/:id` | Full autopsy: evidence, analysis, markdown report. |
| `POST` | `/api/autopsies/:id/rerun` | Run it again. |
| `GET` | `/api/insights` | Escape profile: counts by gap, by week, and the files that most often escape untested. |
| `POST` | `/webhooks/github` | GitHub webhook, verified with HMAC SHA-256. |
| `GET` | `/healthz`, `/readyz`, `/metrics` | Liveness, readiness (checks the database), Prometheus metrics. |

## How it is built

```mermaid
flowchart LR
  GH[GitHub issue webhook] -->|HMAC verified| API[Fastify API]
  UI[Dashboard / CLI / API] --> API
  API -->|enqueue, idempotent| DB[(Postgres)]
  DB -->|claim with SKIP LOCKED| W[Worker]
  W --> E[Collect evidence from GitHub]
  E --> A{Analyzer}
  A -->|key set| C[Claude, structured output]
  A -->|offline or fallback| H[Heuristic]
  C --> R[Report]
  H --> R
  R --> DB
  R --> O[Issue comment / Slack]
```

- **Durable queue in Postgres.** Jobs are rows. Workers claim them with `FOR UPDATE SKIP LOCKED`, so you can run several replicas without double processing. Failures retry with exponential backoff; permanent errors such as a missing issue fail at once; jobs orphaned by a crash are re-queued.
- **Idempotent.** One autopsy per bug, enforced by a unique key, so webhook redeliveries are harmless.
- **Results before notifications.** The analysis is stored before anything is posted, so a Slack or GitHub outage never loses or repeats it.
- **Safe by default.** Webhooks are refused until a secret is configured. Signatures are checked over the raw bytes in constant time. Posting to GitHub is opt-in. Repository content is passed to the model as data, with an instruction to ignore instructions inside it.

## Develop

```bash
npm install
npm run dev          # service with reload
npm test             # unit and API tests, in-memory store
TEST_DATABASE_URL=postgres://... npm test   # also runs the store contract against Postgres
npm run typecheck
npm run build
```

## Releasing

Pushing a tag such as `v0.1.0` runs [`.github/workflows/release.yml`](.github/workflows/release.yml), which tests, builds and publishes to npm. It needs an `NPM_TOKEN` repository secret. To publish by hand: `npm login && npm publish`.

## Configuration

See [`.env.example`](.env.example) for every setting. With nothing set, the app runs in demo mode: in-memory store, offline analyzer, open API. Do not expose that mode to the internet.

## Limits worth knowing

- GitHub issues and pull requests only. Jira, Linear and GitLab are natural next sources; `Evidence` in [`src/domain/types.ts`](src/domain/types.ts) is the only contract a new source has to produce.
- The fix is found through pull requests that reference the issue. If nothing references it, the app falls back to file paths in the stack trace, which is weaker evidence and lowers confidence.
- Very large patches and test files are cut before they are sent to the model, and the model is told what was cut.

## License

MIT. See [LICENSE](LICENSE).
