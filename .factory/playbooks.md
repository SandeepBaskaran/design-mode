# Factory Playbooks

## 1. Release Prep & SemVer Recommendation (`major | minor | patch`)

Aligned with `RELEASING.md`:

- **`patch` (`a.b.c -> a.b.(c+1)`)**: Bug fixes, reliability/telemetry fixes, dependency updates, docs/copy fixes. No new user-facing capability or breaking change.
- **`minor` (`a.b.c -> a.(b+1).0`)**: Backwards-compatible additions — new extension tab/shortcut/setting, new MCP tool/parameter, new browser target, new client integration snippet. **Default recommendation whenever user-facing capabilities landed since the last `v*.*.*` tag.**
- **`major` (`a.b.c -> (a+1).0.0`)**: Breaking MCP schema/tool removal, incompatible storage migration, or new manifest permissions requiring Chrome/Firefox user re-consent.

Never auto-tag or auto-merge. Open/update a release prep report or PR showing:
1. All 3 concrete target versions (`patch`, `minor`, `major`) computed from the current version.
2. The agent's **recommended bump** + one-line reasoning per merged PR/commit since the latest tag.
3. Gate reminder: `npm run release:preflight` and `npm run verify` must pass before human merge.

## 2. Store Reviews & Reply Drafting (`Store Reviews` DB — Read + Draft Only)

- **Chrome Web Store**: Ingest via CWS API v2 `:fetchReviews` when `CWS_PUBLISHER_ID` + OAuth creds are configured; otherwise emit deterministic `Mock Seed` examples marked `Source = Mock Seed`.
- **Firefox AMO**: Ingest via public `GET https://addons.mozilla.org/api/v5/ratings/rating/`.
- **Copy-Paste / Manual Paste Only**: Notion Worker never posts developer replies to either store. Draft concise replies in Notion, then copy-paste manually (or check `Approved` and have your signed-in browser assistant paste via Aside and mark `Posted`).
- **Reply Tone**: Under 350 characters, acknowledge the specific UX/bug point, never leak internal secrets or unreleased promises, include exact next step or doc URL when helpful.

## 3. Triage & Fix Dispatch (`Ops & Telemetry` DB)

- Sync failed GitHub Actions (`ci.yml`, `prod-smoke.yml`, `release.yml`), open GitHub issues, and PostHog error / `reportMissing` (`get_more_tools`) summaries.
- Only dispatch `.github/workflows/` fix automation after explicit human approval (`agent:fix` label on GitHub or `Approved (agent:fix)` in Notion). Draft PRs only — never auto-merge.
