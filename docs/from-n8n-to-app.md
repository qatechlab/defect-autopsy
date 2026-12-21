# From the n8n workflow to the app

The n8n workflow in [`n8n/`](../n8n/) came first. It proves the idea end to end in a tool where every step is visible. The app in [`src/`](../src/) is the same pipeline rewritten as code, with the guarantees a workflow canvas does not give you.

## Node by node

| n8n node | What it does | In the app |
| --- | --- | --- |
| GitHub Issue Webhook | Receives the `issues` event | `POST /webhooks/github` in `src/server/app.ts` |
| Config | Secret, label, model, Slack URL | Environment variables, validated in `src/config.ts` |
| HMAC of raw body + Verify and filter | Checks the signature, keeps only labelled or closed escaped defects | `src/server/security.ts` and the webhook route |
| Respond to GitHub | Answers within GitHub's 10 second limit | The route returns `202` after enqueueing |
| Get issue, Get issue timeline, Pick fix PR | Finds the pull request that fixed the bug | `GitHubClient.getIssue` and `findFixPull` in `src/evidence/github.ts` |
| Get fix PR, Get PR files, Get repo tree before fix | Diff and the pre-fix test inventory | `collectGitHubEvidence` |
| Map tests to changed files | Relates source files to test files | `src/evidence/testMapper.ts` |
| Read test file before fix | Fetches related tests | `GitHubClient.getFile` |
| Assemble evidence | Builds the prompt and static signals | `extractSignals` in `src/analysis/heuristic.ts`, `buildPrompt` in `src/analysis/llm.ts` |
| Claude: classify the gap | Structured analysis | `analyzeWithLlm` (official SDK, Zod schema) |
| Parse and render report | Validates and renders markdown | `src/report/markdown.ts` |
| Comment autopsy on issue, Notify Slack | Publishes | `src/pipeline.ts`, `src/publish/slack.ts` |
| Store autopsy | One row per bug | `src/store/postgres.ts`, `migrations/` |

## What the port added

| Concern | n8n workflow | App |
| --- | --- | --- |
| No fix PR linked | Comments and stops | Falls back to stack-trace paths and still produces an autopsy |
| Model unavailable | Execution fails after 3 tries | Falls back to the offline heuristic analyzer |
| Retries | Per-node retry | Per-job retry with backoff, permanent errors fail fast, orphaned jobs recovered |
| Duplicate deliveries | Each delivery runs again | One autopsy per bug (unique key) |
| Concurrency | n8n queue mode needed | `SKIP LOCKED` claim, run any number of replicas |
| Secrets | Stored in the Config node or n8n credentials | Environment variables only |
| Install | Import the JSON into n8n | `npm install defect-autopsy`, as a library, a CLI or a service |
| Tests | Manual runs | Unit, API and store contract tests in CI |
| Offline use | Needs GitHub, Claude and Postgres | `npm run demo` needs nothing |
| Trends | Raw table | `/api/insights` and the dashboard |
| Observability | Execution log | Structured logs, Prometheus metrics, health and readiness probes |

## Running the workflow

1. Start n8n. `docker compose --profile n8n up` starts one on http://localhost:5678 with the workflow imported and the `n8n_autopsies` table created.
2. Create three credentials in n8n and select them on the nodes that ask for them:
   - **Header Auth** named for GitHub: header `Authorization`, value `Bearer <token>`.
   - **Header Auth** named for Anthropic: header `x-api-key`, value your API key.
   - **Postgres**: host `postgres`, database, user and password `autopsy` when using the compose file.
3. Open the **Config** node and set `webhookSecret`. Optionally set `slackWebhookUrl`.
4. Activate the workflow and point a GitHub webhook (Issues event, JSON, same secret) at `https://<your-n8n>/webhook/defect-autopsy`.

The workflow and the app are independent. Run either one; pointing the same repository at both would post two comments.
