# Design Mode Software Factory

This directory stores the **vendor-neutral specifications and playbooks** for Design Mode's proactive Software Factory. Keeping rules here in plain Markdown + pure TypeScript logic guarantees zero lock-in: the runtime today is Notion Workers (`factory/design-mode-worker/`), while all tests, builds, and publishing stay on standard GitHub Actions.

## Architecture

   - **Git Repo (`.factory/` + `.github/workflows/`):**
     - Authoritative rules, SemVer decision rubrics, review reply tone, release-prep workflow (`.github/workflows/release-prep.yml`), and human-gated `agent:fix` dispatch workflow (`.github/workflows/agent-fix.yml`).
2. **Single Unified Notion Worker (`factory/design-mode-worker/` → `ntn workers deploy --name design-mode`):**
   - Hosted on Notion servers (uses Notion credits) with **1 Worker**, **3 Managed Databases**, **3 Scheduled Syncs**, **5 Custom Agent Tools**, and **1 GitHub Webhook**:
     - **Databases:** `Store Reviews`, `Ops & Telemetry`, `Release Train`
     - **Syncs:** `storeReviewsSync` (`1d`), `opsTelemetrySync` (`1d`), `releaseTrainSync` (`1d`)
     - **Tools:** `runFactorySweep`, `analyzeReleaseCandidate`, `getApprovedStoreReplies`, `markReviewReplied`, `dispatchAgentFix`
     - **Webhook:** `githubEventsWebhook`
3. **Strictly Read + Draft Store Review Workflow (Chrome Web Store + Firefox AMO):**
   - Chrome Web Store API v2 (`https://chromewebstore.googleapis.com/v2/...`) only exposes **read-only** review endpoints (`fetchReviews` and `getRatingSummary`). To keep both stores symmetric and avoid holding store-write credentials inside Notion Worker, the worker treats **both Chrome Web Store and Firefox AMO as Read + Draft Only**.
   - The worker syncs reviews (with Chrome `Mock Seed` fallback until `CWS_CLIENT_*`/`CWS_REFRESH_TOKEN` are configured) into `Store Reviews` and drafts a `Recommended Reply`. You review and copy-paste from Notion—or check `Approved` (`Status = Approved (Ready to Post)`) and ask your local agent (with Aside browser access on your signed-in store sessions) to paste them and mark them `Posted`.
