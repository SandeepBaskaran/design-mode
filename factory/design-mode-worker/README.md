# `design-mode` Notion Worker

Single unified Notion Worker (`Worker` instance) deploying all Software Factory databases, scheduled syncs, Custom Agent tools, and GitHub webhook on Notion's servers.

## What one `ntn workers deploy --name design-mode` creates

1. **Managed Databases:**
   - **Store Reviews** — Chrome Web Store (`fetchReviews` v2 / `Mock Seed` fallback) + Firefox AMO (`ratings/rating` v5) + drafted **Recommended Reply** + `Approved` checkbox.
   - **Ops & Telemetry** — PostHog MCP errors, Missing Capabilities (`get_more_tools`), GitHub CI / `prod-smoke` failures, and open issues.
   - **Release Train** — Current version, **`major | minor | patch`** target examples, and the agent's recommended bump + per-commit rationale.
2. **Scheduled Syncs:** `storeReviewsSync` (`1d` / 24h), `opsTelemetrySync` (`1d` / 24h), `releaseTrainSync` (`1d` / 24h).
3. **Custom Agent Tools:**
   - `runFactorySweep` — run all factory signals + SemVer recommendation in one call.
   - `analyzeReleaseCandidate` — compute `patch` / `minor` / `major` + optionally dispatch `.github/workflows/release-prep.yml`.
   - `getApprovedStoreReplies` — fetch approved Chrome Web Store & Firefox AMO replies (read-only) ready to copy-paste or paste via Aside.
   - `markReviewReplied` — mark a review row `Posted`.
   - `dispatchAgentFix` — label a GitHub issue `agent:fix` after human approval.
4. **Webhook:** `githubEventsWebhook` — HMAC-SHA256 verified GitHub Actions / issues webhook.

## Setup & Deploy

```bash
cd factory/design-mode-worker
npm install
npm run typecheck
npm test

# Log in cleanly (clear stale cached token if needed), deploy, and auto-move DBs under a Notion page:
ntn logout && ntn login
ntn doctor
NOTION_PARENT_PAGE_ID=<your-notion-page-id> npm run deploy
```

`npm run deploy` runs `scripts/deploy-and-organize.mjs`, which verifies `ntn doctor`, runs `ntn workers deploy --name design-mode`, moves the 3 managed databases (`Store Reviews`, `Ops & Telemetry`, `Release Train`) directly under `NOTION_PARENT_PAGE_ID` when set, and triggers the initial syncs.

Then push optional secrets cleanly (never commit `.env`):

```bash
ntn workers env set GITHUB_TOKEN=... GITHUB_WEBHOOK_SECRET=...
ntn workers env set CWS_PUBLISHER_ID=... CWS_CLIENT_ID=... CWS_CLIENT_SECRET=... CWS_REFRESH_TOKEN=...
ntn workers env set POSTHOG_PROJECT_ID=... POSTHOG_PERSONAL_API_KEY=...
```

> **Note on store replies:** This worker is strictly **Read + Draft Only (Copy-Paste Ready)** across both Chrome Web Store and Firefox AMO (Chrome Web Store API v2 offers no Reply API anyway, and reading Firefox AMO reviews requires no token). Copy drafted replies straight from Notion or check `Approved` and ask your local agent + Aside to paste them in your signed-in browser tabs.
