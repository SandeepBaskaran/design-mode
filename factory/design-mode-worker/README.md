# `design-mode` Notion Worker

Single unified Notion Worker (`Worker` instance) deploying all Software Factory databases, scheduled syncs, Custom Agent tools, and GitHub webhook on Notion's servers.

## What one `ntn workers deploy --name design-mode` creates

1. **Managed Databases:**
   - **Store Reviews** — Chrome Web Store (`fetchReviews` v2 / `Mock Seed` fallback) + Firefox AMO (`ratings/rating` v5) + drafted **Recommended Reply** + `Approved` checkbox.
   - **Ops & Telemetry** — PostHog MCP errors, Missing Capabilities (`get_more_tools`), GitHub CI / `prod-smoke` failures, and open issues.
   - **Release Train** — Current version, **`major | minor | patch`** target examples, and the agent's recommended bump + per-commit rationale.
2. **Scheduled Syncs:** `storeReviewsSync` (`1h`), `opsTelemetrySync` (`1h`), `releaseTrainSync` (`6h`).
3. **Custom Agent Tools:**
   - `runFactorySweep` — run all factory signals + SemVer recommendation in one call.
   - `analyzeReleaseCandidate` — compute `patch` / `minor` / `major` + optionally dispatch `.github/workflows/release-prep.yml`.
   - `getApprovedChromeReplies` — fetch approved Chrome Web Store replies (read-only) for manual paste or Aside browser paste.
   - `markReviewReplied` — mark a review row `Posted`.
   - `publishApprovedAmoReplies` — post approved Firefox AMO developer replies via AMO v5 API (`POST /api/v5/ratings/rating/{id}/reply/`).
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
ntn workers env set AMO_JWT_ISSUER=... AMO_JWT_SECRET=...
ntn workers env set POSTHOG_PROJECT_ID=... POSTHOG_PERSONAL_API_KEY=...
```

> **Note on Chrome Web Store replies:** Google's Chrome Web Store API v2 only supports reading reviews (`fetchReviews` / `getRatingSummary`) — there is no Reply API. Leave `CWS_*` unset at first to test with `Mock Seed` data, check `Approved` in Notion, and ask Antigravity + Aside to paste approved replies directly in your signed-in Chrome Web Store tab.
