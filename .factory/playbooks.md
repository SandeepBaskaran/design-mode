# Factory Playbooks

## 1. Intentional Releases (`RELEASING.md`)

Versions are bumped intentionally by the maintainer rather than automated on commit prefixes. Whenever preparing a release PR:

- Follow `RELEASING.md` (`patch` for fixes, `minor` for backwards-compatible user-facing additions, `major` for breaking changes or new manifest permissions requiring re-consent).
- Gate reminder: `npm run release:preflight` and `npm run verify` must pass before human merge; never auto-tag or auto-merge.

## 2. Store Reviews & Reply Drafting (`Store Reviews` DB — Read + Draft Only)

- **Chrome Web Store**: Ingest via CWS API v2 `:fetchReviews` when `CWS_PUBLISHER_ID` + OAuth creds are configured; otherwise emit deterministic `Mock Seed` examples marked `Source = Mock Seed`.
- **Firefox AMO**: Ingest via public `GET https://addons.mozilla.org/api/v5/ratings/rating/`.
- **Copy-Paste / Manual Paste Only**: Notion Worker never posts developer replies to either store. Draft concise replies in Notion, then copy-paste manually (or check `Approved` and have your signed-in browser assistant paste via Aside and mark `Posted`).
- **Reply Tone**: Under 350 characters, always write in first-person singular (`I`/`my`, never `we`/`our` — solo-maintained repo), acknowledge the specific UX/bug point, never leak internal secrets or unreleased promises, and include the exact next step or doc URL when helpful. (Apply the same `I`/`my` voice to all GitHub issue, discussion, and PR replies.)

## 3. Triage & Fix Dispatch (`Ops & Telemetry` DB)

- Sync failed GitHub Actions (`ci.yml`, `prod-smoke.yml`, `release.yml`), open GitHub issues, and PostHog error / `reportMissing` (`get_more_tools`) summaries.
- Only dispatch `.github/workflows/` fix automation after explicit human approval (`agent:fix` label on GitHub or `Approved (agent:fix)` in Notion). Draft PRs only — never auto-merge.
