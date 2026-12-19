# Agent & Contributor Guide

Project-level instructions for contributors and AI coding agents working on Design Mode. Release procedures live in [RELEASING.md](RELEASING.md) (including the [Release evidence & reporting contract](RELEASING.md#release-evidence--reporting-contract)).

---

## Workspaces

- `packages/extension` — Chrome MV3, Firefox WebExtension, and Safari Web Inspector extension (TypeScript, Vite, no UI framework).
- `packages/mcp-local` — Local MCP companion + WebSocket bridge (Node.js, TypeScript).
- `packages/mcp-cloud` — Hosted and self-hostable MCP relay (`Node.js + Redis`, Vercel-compatible).
- `packages/cli` — Standalone agent CLI (`@designmode-app/cli`, executable `designmode-app`).
- `packages/shared` — Shared types, message schemas, and constants (re-exported via `@shared/...`).
- `website/` — Next.js 16 / React 19 / Tailwind 4 / shadcn-ui marketing, documentation, and interactive demo site (light mode only).
- `.factory/` & `factory/design-mode-worker/` — Vendor-neutral Software Factory playbooks plus the unified Notion Worker package (`1d` syncs, agent tools, GitHub webhook intake).

## Build & verification commands

- **Shared Chrome + Firefox build (`packages/extension/dist/`):** One build and one merged `public/manifest.json` serve both Chrome and Firefox. Build with `npm run build:extension` from the repo root (or `node build.mjs` inside `packages/extension/`). Safari builds separately into `packages/extension/dist-safari/` via `node build.mjs --safari`.
- **Merged manifest rules (`packages/extension/public/manifest.json`):** Chrome reads `side_panel`, `sidePanel`, and `background.service_worker`; Firefox reads `sidebar_action`, `background.scripts`, and `browser_specific_settings.gecko` (`strict_min_version: "140.0"` and `data_collection_permissions`). Never split `public/manifest.json` into separate Chrome/Firefox source manifests.
- **Browser target flags (`packages/extension/src/platform/target.ts`):** Always branch on `IS_FIREFOX` / `IS_SAFARI` from `platform/target.ts` rather than ad-hoc `navigator.userAgent` checks.
- **WebExtension API layer:** Import `src/platform/polyfill.ts` first in each entry point and use the promise-based `browser.*` namespace (`platform/panel.ts` adapts `chrome.sidePanel` vs Firefox `sidebarAction`).
- **Store archives:** `npm run package:extension` writes `packages/extension/design-mode-extension.zip` (Chrome Web Store), `npm run package:extension:firefox` writes `packages/extension/design-mode-addon.zip` (Firefox AMO), and `npm run package:extension:source` writes `packages/extension/design-mode-firefox-source.zip` (AMO reviewer source archive).
- **Typecheck & canonical verification:** Run `npm run typecheck:extension` to build `@design-mode/shared` declarations and typecheck the extension. Run `npm run verify` (`scripts/prepublish-check.mjs`) before opening a PR or cutting a release — CI runs the exact same 21-check gate. When modifying `factory/design-mode-worker/`, also run `npm --prefix factory/design-mode-worker run build && npm --prefix factory/design-mode-worker run typecheck && npm --prefix factory/design-mode-worker test`.

## Code conventions

- **Comments explain WHY, never WHAT:** Only add comments for non-obvious constraints, invariants, or browser workarounds. Keep docstrings to a single concise line and do not leave task/caller history notes in source comments.
- **No dead code or backwards-compat shims:** Delete unused symbols directly instead of leaving `_unused` variables or re-export shims.
- **Validate at system boundaries:** Validate user input, imported JSON, page-derived DOM values, and external API responses; trust internal typed calls.

## Security & privacy baseline

- **Untrusted page boundary:** The side panel / inspector context is privileged (`tabs`, `scripting`, `storage`, and MCP credentials). Treat every string or DOM value coming from the inspected page as untrusted:
  - Page-derived HTML → `sanitizeRichTextHtml` (`packages/extension/src/sidepanel/sidepanel.ts`). Never interpolate raw `el.innerHTML` into panel markup.
  - Page-derived HTML attributes → `escapeAttr` (`packages/extension/src/content/helpers.ts`).
  - Page-derived inline CSS values → `safeCssColor` (`packages/extension/src/sidepanel/sidepanel.ts`). `escapeAttr` alone is insufficient inside `style="..."`.
- **Strict CSP:** Never use `eval`, `new Function`, or inline event handlers.
- **Network & permissions:** Do not add new outbound network endpoints without user-controlled configuration and a corresponding update in [PRIVACY.md](PRIVACY.md). Do not add new manifest permissions without store-listing justification.
- **No secrets in repo:** `.env*` files are gitignored. Cloud bearer tokens (`dm_...`) are generated client-side and stored in extension storage — never hardcoded.

## Monorepo & MCP architecture

- **Shared constants:** Keep shared version and option constants in `packages/shared/src/constants.ts` (`@shared/constants`).
- **Synthetic CSS properties:** Non-CSS-native features use virtual properties intercepted in `applyStyle()` (`__layout_guides`, `__effect_overlay`, `__stroke_*`, `__fill_*`, `__guide_*`).
- **Message routing:** Side panel → background (`packages/extension/src/background/index.ts`) → content script (`packages/extension/src/content/index.ts`). Every `SP_*` message requires a matching forward/handler rule.
- **Canonical URLs:** Marketing site is `https://designmode.app` (never `.dev` or hyphenated variants). Cloud MCP endpoint is `https://mcp.designmode.app/mcp`.
- **MCP modes & `mcpState`:** Three modes in UI order: **Cloud (default)**, **Local**, **Self-hosted**. `mcpState` is `offline` (transport down), `running` (transport open, waiting for agent), or `connected` (transport open and `AGENT_PRESENCE` / `HELLO` active). On Chrome and Firefox, the background service worker maintains the Cloud SSE stream and relays commands to the active tab.

## Website & documentation conventions

- **Website layout (`website/`):** Wrap only the page hero in `<Background>` and the final section in `<Background variant="bottom">`. Keep a single root `package-lock.json` for the npm workspace. When adding content routes (`website/src/content/{blog,comparisons,use-cases,docs}.ts`), keep `website/src/app/sitemap.ts` and `public/llms*.txt` in sync.
- **Key documents:**
  - `CHANGELOG.md` & `website/src/content/changelog.ts` — reverse-chronological release notes (`## [x.y.z] — YYYY-MM-DD`).
  - `RELEASING.md` — release runbook, version-bump inventory, preflight/postcheck commands, and store recovery.
  - `PRIVACY.md` & `SECURITY.md` — data-handling disclosures and vulnerability reporting policy.
  - `FEATURES.md`, `DESIGN-PANEL.md`, `LAYERS.md`, `CHANGES.md`, `REMIX.md`, `PARITY.md` — product and UI reference docs.
  - `SOURCE-BUILD-README.md` — root README packaged into `design-mode-firefox-source.zip` for Mozilla AMO reviewers.
  - `docs/e2e-testcases.md` — manual and browser-automated regression catalogue.

## Software factory & triage workflows

- **Vendor-neutral specs (`.factory/`):** Read [.factory/README.md](.factory/README.md) and [.factory/playbooks.md](.factory/playbooks.md) before changing release automation, store-review logic, or agent triage behavior. Store review integrations across Chrome Web Store and Firefox AMO are strictly **Read + Draft Only** (never commit store-write tokens or add reply-posting endpoints).
- **Release prep (`.github/workflows/release-prep.yml` & `scripts/release-prep.mjs`):** Evaluates commits since the latest `v*` tag to recommend `patch`, `minor`, or `major` bumps without auto-tagging or auto-merging.
- **Human-gated issue dispatch (`.github/workflows/agent-fix.yml`):** Applying `agent:fix` (restricted to `admin`/`maintain`/`write` collaborators) verifies baseline extension typecheck and posts a `fix/issue-<number>` implementation starter comment.
- **Public vs. maintainer compartmentalization:** Keep personal Notion workspace/database IDs, emails, and deployment secrets strictly out of git, commit messages, and PRs. `factory/design-mode-worker/workers.json` and `.env*` are gitignored; maintainer runtime state stays in private Notion / environment configs while public PRs only require standard `npm run verify` CI checks.

## Release

Merging to `main` is the release when that push changes root `package.json` to a version newer than the latest `v*` tag. `.github/workflows/release.yml` runs `npm run release:preflight` and `npm run verify`, creates and pushes the annotated `v<version>` tag, creates the GitHub Release with the store packages attached, and fans out to the **Chrome Web Store**, **Firefox Add-ons**, and **npm** (`@designmode-app/cli`) jobs.

Before merging a release PR:

1. Bump the version across all required locations listed in [RELEASING.md](RELEASING.md) and update `CHANGELOG.md` and `website/src/content/changelog.ts`.
2. Run `npm run release:preflight` and `npm run verify`.
3. Do not push a `v*` tag by hand for a normal release — let `.github/workflows/release.yml` tag `main` after verification passes.
4. After the `Release` workflow completes on `main`, run `npm run release:postcheck` to confirm the origin tag, GitHub Release assets, npm `latest` dist-tag, and Chrome/Firefox store submissions.
