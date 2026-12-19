# Design Mode Software Factory

This directory stores the **vendor-neutral specifications and playbooks** for Design Mode's proactive Software Factory. Keeping rules here in plain Markdown + pure TypeScript logic guarantees zero lock-in: the runtime today is Notion Workers (`factory/design-mode-worker/`), while all tests, builds, and publishing stay on standard GitHub Actions.

## Architecture

   - **Git Repo (`.factory/` + `.github/workflows/`):**
     - Authoritative rules, SemVer decision rubrics, review reply tone, release-prep workflow (`.github/workflows/release-prep.yml`), and human-gated `agent:fix` dispatch workflow (`.github/workflows/agent-fix.yml`).
2. **Single Unified Notion Worker (`factory/design-mode-worker/` → `ntn workers deploy --name design-mode`):**
   - Hosted on Notion servers (uses Notion credits) with **1 Worker**, **3 Managed Databases**, **3 Scheduled Syncs**, **5 Custom Agent Tools**, and **1 GitHub Webhook**:
     - **Databases:** `Store Reviews`, `Ops & Telemetry`, `Release Train`
     - **Syncs:** `storeReviewsSync`, `opsTelemetrySync`, `releaseTrainSync`
     - **Tools:** `runFactorySweep`, `analyzeReleaseCandidate`, `publishApprovedAmoReplies`, `getApprovedChromeReplies`, `dispatchAgentFix`
     - **Webhook:** `githubEventsWebhook`
3. **Interactive Reply Paste for Chrome Web Store (CWS API Limitation):**
   - Chrome Web Store API v2 (`https://chromewebstore.googleapis.com/v2/...`) only exposes **read-only** review endpoints (`fetchReviews` and `getRatingSummary`). Google provides **no official API** to post developer replies.
   - Firefox Add-ons (AMO v5) **does** support authenticated developer replies (`/api/v5/ratings/rating/`).
   - Workflow for **Chrome Web Store**: the worker syncs CWS reviews (or Mock Seed rows until `CWS_PUBLISHER_ID` + OAuth are configured) into `Store Reviews` and drafts a `Recommended Reply`. Once you set `Approved = true` / `Status = Approved (Ready to Post)`, either paste from Notion or ask your local agent (with Aside browser access on your signed-in Dev Console session) to paste approved Chrome replies and mark them `Posted`.
