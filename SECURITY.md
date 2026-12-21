# Security

Please report vulnerabilities privately through GitHub's "Report a vulnerability" button on the Security tab of this repository, not in a public issue.

Operating notes:

- Set `API_TOKEN` and `GITHUB_WEBHOOK_SECRET` on any deployment that is reachable from a network. Demo mode (nothing set) has an open API.
- Give `GITHUB_TOKEN` the least access that works: read access to code, issues and pull requests, plus issue write only when `PUBLISH_GITHUB_COMMENT=true`.
- Bug reports, diffs and test files are sent to the model provider when an Anthropic key is configured. Use `ANALYZER=heuristic` to keep everything local.
