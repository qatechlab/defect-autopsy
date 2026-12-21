# Contributing

1. `npm install`, then `npm test` and `npm run typecheck` before you open a pull request.
2. New behaviour needs a test. Analyzer changes should add or update a fixture in `fixtures/demo` and its expected gap in `test/heuristic.test.ts`.
3. A new bug source (Jira, Linear, GitLab) only has to produce the `Evidence` shape in `src/domain/types.ts`.
4. If you change the pipeline, keep `n8n/escaped-defect-autopsy.workflow.json` and `docs/from-n8n-to-app.md` in step, and run `node scripts/check-workflow.mjs`.
