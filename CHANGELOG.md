# Changelog

All notable changes to Design Mode are tracked here. The current focus
is on the browser extension and its companion MCP server.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions use [SemVer](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.4.0] — 2026-12-22

### Added

- Cloud MCP missing-capability reporting via `reportMissing` (`get_more_tools`) with privacy scrubbing across `mcp-cloud`.
- Proactive Software Factory automation setup (`factory/design-mode-worker/`, `.factory/` playbooks, human-gated `.github/workflows/agent-fix.yml`, weekly/manual `release-prep.yml`, and public-safe `AGENTS.md` guidance).

### Changed

- Improved Cloud MCP session continuity across tool calls, faster offline health probes, and resilient Local/Extension action error recovery.
- Normalized mixed camelCase/kebab-case CSS property names (`animationDuration` vs `animation-duration`) across extension tracking, `items[].property`, `cssBlock`, and `export_changes`.
- `export_changes({ format: "jsx" })` now emits valid camelCase JS object keys (quoting CSS custom properties), unique style object identifiers (`styles1`, `styles2`, `mobileStyles1`, `tabletStyles1`) across multi-element/multi-route exports, and keeps conditional pseudo-state rules out of resting inline style objects.

### Fixed

- **Interaction states & breakpoint scoping in MCP outputs (#111):** Preserved `state` (`:hover`, `:active`, `:focus-visible`, `@starting`) across `getChangeReport()`, `styleChanges`, `items[]`, `cssRule`, `cssBlock`, and all `export_changes` formats (`css`, `scss`, `tailwind`, `jsx`, `markdown`, `prompt`), plus scoped `mobile` (`<= 767px`) and `tablet` (`768px..1023px`) edits inside `@media` blocks and Tailwind responsive prefixes (`max-md:`, `md:max-lg:`).
- **Invalid JSX & duplicate CSS declarations in exports (#112):** Fixed duplicate `const styles` / hyphenated keys in JSX exports and eliminated duplicate declarations when presets and advanced controls edit the same CSS property with different casings.
- Fixed async `aria-pressed` inspect toggle verification in browser E2E tests.

## [3.3.2] — 2026-12-14

### Added

- Standalone esbuild bundle for `@designmode-app/mcp-local` (`dist/bin/cli.cjs`) with `npx -y @designmode-app/mcp-local` support (no repository clone required) and automated npm trusted-publishing release wiring.
- Guided `setup` and in-panel Send Setup support for **Codex** (`.codex/config.toml`) and **OpenCode** (`opencode.json`), plus `--npx` portable config generation alongside **Claude Code** and **Cursor**.
- `format: 'prompt'` and `'markdown'` support in `export_changes` across Local and Cloud MCP (`style`, `text`, `attr`, `dom`, `comment`, and `tokenChanges`), plus a `## Files touched` file/line index in `Copy as prompt`.

### Changed

- Updated Local MCP setup prompts, tooltips, `Copy as prompt` description, CLI help, and documentation to reference `npx -y @designmode-app/mcp-local`.

### Fixed

- Hiding **Start Inspecting** (`OFF`) now clears every page overlay (`#dm-select`, `#dm-hover`, `#dm-dim-label`, box-model bands, resize dots, axis/alignment/distance guides, multi-select outlines, computed layout overlay), cancels active move/resize drags, ignores scroll/resize repaints, and restores overlays when inspection is toggled back on while preserving the panel selection.

## [3.3.1] — 2026-12-05

### Added

- Background service worker Cloud SSE relay for Chrome and Firefox so a single multiplexed Cloud MCP connection survives tab reloads and route transitions without dropping the session.
- Redis extension-presence fast-fail (`ext_presence:<tenantId>`) and snapshot caching (`snapshot:<tenantId>`) in `mcp-cloud` so offline health checks return in ~1.5s and `get_changes` can serve the latest cached snapshot while a tab is reloading or closed.
- Automatic free Cloud device-token registration when opening the Send to Agent Setup Popup in Cloud mode without an existing token.

### Changed

- `get_session_summary` now returns `{ extensionConnected: false, browserOnline: false }` with `isError: false` when the browser is offline, so agent readiness probes no longer fail as tool errors.
- `initialize` and `tools/list` in `mcp-cloud` now always broadcast `AGENT_PRESENCE` to the extension SSE stream so the side panel transitions from `Waiting for agent` to `Connected` immediately.
- Send Setup Popup live probing now auto-reconnects offline Cloud and Self-hosted transports in addition to Local mode.

### Fixed

- Auto-reinjects the content script and retries when forwarding side-panel commands to a tab whose content script was unloaded or discarded.
- Allowed non-mutating inspector toggle/hover messages (`SET_INSPECT`, `TOGGLE_INSPECT`, `DESELECT`, `HOVER_ELEMENT`, `UNHOVER_ELEMENT`, `RECONFIGURE_TRANSPORT`) while route rendering is pending, and guarded comment-mode inspect reconciliation when the page is unavailable or navigating.
- Added unique-selector fallback resolution (`resolveTargetElement`) when a framework re-render strips `data-dm-id`, and recorded `MoveCommand` undo/redo entries for `move-up` / `move-down` actions.
- Added `<textarea>` + `document.execCommand('copy')` clipboard fallback across `Copy as prompt`, Setup Popup copy, and MCP token/config copy when `navigator.clipboard.writeText` rejects after async round-trips.

## [3.3.0] — 2026-12-03

### Added

- Searchable one-click inline design-token switcher (`◆` / `◇` badges) across Color, Fill, Stroke, Typography, Spacing, and Radius fields with direct `Edit` and `Detach` header actions.
- Conflict-free `Alt+Shift+*` shortcuts, `Alt+1/2/3` panel tabs, `Alt+↑/↓` parent/child navigation, `Alt+Shift+V` duplicate, `Alt+Shift+H` hide/show, `Alt+Shift+T` Design System, and `Alt+Shift+O` Preview Original.
- Instant icon hover tooltips showing action labels with platform-aware Lucide keycap icons (`delete`, `command`, `option`, `arrow-big-up`).
- Selective `clear_changes(ids?)` MCP tool support so connected agents can mark off and clear only addressed changes.
- Scrubbed PostHog MCP tool/session telemetry for `mcp-cloud` and opt-in `mcp-local` servers.

### Changed

- Simplified browser-level extension commands to a single `_execute_action` shortcut (`Alt+D` default on Chrome/Firefox; `Option+Command+I` on Safari Web Inspector) with accurate per-browser shortcut parity.
- Replaced multi-paragraph local-file access, sandboxed iframe, and touch hover guide notices with compact visual cards, and formatted the empty Changes notice into two balanced 2-line paragraphs.
- Updated Changes panel filter labels, section reset indicators, and sentence-cased `Copy as prompt` / `Send to agent` actions.
- Hovering `W`, `H`, `Min W`, `Min H`, `Max W`, `Max H`, `Col gap`, `Row gap`, `Corner radius`, `Margin`, `Padding`, `Line height`, `Letter spacing`, and Position offset fields now surfaces computed pixel values on hover instead of a permanent second line, and resolves `calc(...)` / `var(...)` formulas to their calculated values with 2-decimal precision.
- Compacted the `Icon` section into a single `library · name` row, placed `Copy` (copying the actual asset data to the clipboard) and `Download` side by side across all `Media` types, and added a sticky bulk-action bar with contextual `Show`/`Hide` and `Clear selection` in `Layers`.

### Fixed

- Pressing `Esc` during Region Annotate reliably cancels from both side-panel and page focus.
- Fixed `Delete` / Mac `Backspace`, `Cmd/Ctrl+Z`, and `Cmd/Ctrl+Shift+Z` / `Ctrl+Y` handling across the page and panel controls including sliders, checkboxes, and selects.
- Fixed Inspect lockups on `dm-` IDs, SVG/exotic DOM nodes, post-drag click suppression, and clean SPA routes.
- Fixed Solid Fill (`__fill_color__`) and Stroke (`__stroke_color__`) inline token dropdown binding and visibility.
- Fixed the `Motion` section count badge remaining visible after clearing all motion triggers/properties, and contained long token names and aliases with ellipsis truncation across the Design System panel.
- Fixed the website footer "Connect your agent" link to route to `/mcp`.

### Internal

- Merging to `main` runs Release. It publishes only when that push changes root `package.json` to a version newer than the latest `v*` tag and `v<version>` does not already exist. A merge that leaves the version unchanged, including Dependabot and documentation merges, ends without tagging or publishing. If that tag already exists and has no GitHub Release, the merge only says to run Release manually; the manual run publishes the tag's commit and does not move the tag. The GitHub Release is aimed at that commit's SHA, because the Releases API rejects an annotated tag name. `npm run release:postcheck` finds that run from the `design-mode-release v<version>` line, including a manual run and a version-bump push to `main`. A tag that already has a GitHub Release is left alone. Actions → Release → Run workflow on `main`, and a `v*` tag pushed by hand, remain fallbacks. npm trusted publishing stays on `release.yml`; delete a `release-tag.yml` publisher if one was added. Pull-request extension zips are built by CI as `extension-pr-<number>`.

## [3.2.2] — 2026-11-15

### Added

- Copy as Prompt includes the size and position of a drawn region note.
- Changes Export downloads a zip of the JSON plus one PNG per drawn region. An export with no drawn region stays a JSON file.
- The empty Layers list has a Reload button.
- `designmode-app version` prints the installed CLI version without a network call or a token.

### Changed

- The amber note that region annotations only reach an agent through MCP is gone.
- Send setup recommends restarting the connection, the agent, or the session when the agent is not connected yet.

### Fixed

- Screenshot is Alt+Shift+S. Option+S on a Mac is left for accented letters (ś, ß, š) and no longer starts a capture when the key is held.
- A newly drawn region note is no longer marked stale in Changes while its anchor element or the current page is still present. The stale badge remains when that element is gone or the note belongs to another route.
- Version scans escape every regular-expression metacharacter, including backslash, before matching leftover versions or a changelog heading.

### Internal

- `npm run release:postcheck` reads `dist-tags.latest` from the npm packument with a cache-busting request and retries for up to three minutes (`--npm-timeout-ms` or `DM_RELEASE_POSTCHECK_NPM_TIMEOUT_MS`), reporting the attempt count. It also confirms the tagged `release.yml` run submitted that version to the Chrome Web Store and Firefox AMO, using each job's result lines rather than a search of the log. A missing or unauthenticated `gh` warns. Public store listings are a separate warning when they still lag review.
- Pull requests build the Chrome and Firefox extension zips plus the unpacked `dist/` and attach them as a workflow artefact (`extension-pr-<number>`), with one PR comment linking to the run. See RELEASING.md.
- Actions → Release tag, run from `main`, creates the annotated tag when root `package.json` is a newer `v*` version and then runs the release jobs in that same run. A version that is not newer, a tag that already exists, or a GitHub Release that already exists for that tag ends the run without publishing. npm trusted publishing for that button needs a second publisher whose workflow filename is `release-tag.yml`.

## [3.2.1] — 2026-11-10

### Added

- `npm run release:preflight` and `npm run release:postcheck` check identity,
  version consistency, leftover previous-version strings, tag availability,
  and, after publish, the origin tag, GitHub Release and npm registry shasum.

### Changed

- Pushing a `v*.*.*` tag still creates the GitHub Release, and now also
  submits the Chrome Web Store and Firefox AMO packages and publishes
  `@designmode-app/cli` with npm trusted publishing. Store jobs skip when
  their secrets are unset; the npm job needs a trusted publisher on
  npmjs.com. Manual store uploads and a passkey `npm login --auth-type=web`
  / `npm publish` without `--otp` remain documented fallbacks. Safari and
  Apple distribution stay manual.

### Fixed

- The side-panel HTML escape test now treats script-tag checks as
  case-insensitive, closing code scanning alert #9.

### Internal

- Dependabot patch-and-minor group bump (#80): sass, ws, `@types/chrome`,
  `@next/mdx`, lucide-react, next, `@tailwindcss/postcss`,
  eslint-config-next, postcss and tailwindcss.

## [3.2.0] — 2026-11-07

### Added

- Standalone `@designmode-app/cli` 3.2.0 candidate bundles the Local engine and
  supports Cloud, Local and Self-hosted MCP without workspace imports at runtime.
- Guided Send to Agent setup explains the missing configuration, local server,
  relay or agent step without discarding edits. Acknowledgement means the handoff
  was staged, not that source changes were implemented.
- Analytics: `dm_setup_popup` records how the Send to Agent setup window is
  used (shown, step clicked, resolved, dismissed) with the reason it opened and
  how long it took. Send to Agent events carry `trigger` (toolbar or setup
  popup), so a send that worked after the popup can be counted.
- Analytics: `dm_panel_state` for blocked panel screens, `completed` and
  `cancelled` outcomes on annotations, an `action` on comment updates and a
  `dropped_count` on the next event after events were dropped.
- Analytics: copy, screenshot and media failures now say why.

### Changed

- Firefox now requires desktop version 140 or later for native data-collection
  consent. Firefox 139 and earlier cannot install or run this release. Optional
  technical analytics can be denied without disabling editing or clipboard export.
- Analytics retains schema-5 counting rules: a command sends one event with its outcome instead
  of an `attempt` event and an outcome; a screenshot's result is its clipboard
  or download event; style edits are sent once per property per gesture;
  `dm_mcp_state` is sent once a state has held for five seconds.
  `dm_theme`, `dm_changes_import` and `dm_feedback_stop` are no longer sent.
  Dashboards that compare across releases must filter on `schema_version`.
- Analytics: the error classifier recognises more failures, including a closed
  message port, an invalidated extension context and errors thrown in the page
  (new codes `page_disconnected` and `page_script_error`).
- Analytics schema v6: unknown-only diagnostics now select the fixed description
  `Unexpected operation failure`. Runtime text, including arbitrary private prose,
  is never copied into analytics; known-code failures carry no message. Schema-5
  outcome/counting semantics are retained. Privacy disclosures match this boundary.
- `ANALYTICS.md` now matches `PRIVACY.md`: analytics is on by default in
  release builds with no separate opt-in.

### Fixed

- Removed unused feature cards, disabled template testimonials and their seven
  images without changing active homepage sections.
- Cloud/Self-hosted readiness now requires the relay's existing SSE hello, rather
  than a saved token and a running worker. Failed/refused/auth-rejected streams
  remain disconnected; idle streams expire, and normal reconnects have only a
  bounded handshake grace. No mutation is automatically replayed.
- Firefox optional technical analytics is checked independently of the required
  location category. Missing or failed native permission reads fail closed;
  revoke/grant changes invalidate pending events and never replay them.
- Rich-text editing sanitises page-derived HTML, preserves page-owned embedded
  elements, and makes text-owning divs editable. Layers reveals the canvas selection.
- Resize previews show the same CSS size that is committed, including content-box
  padding and borders. Updated the homepage walkthrough and poster.
- Unknown failure diagnostics use a constant instead of attempted pattern redaction;
  adversarial tests cover prose, selectors, paths, endpoints, stacks and tokens.
  Existing local errors are preserved without adding error logging or storage.
- CLI MCP client metadata now advertises the current source version instead of 0.1.0.
- `dm_changes_export` had gone quiet after 16 October, when Copy as Prompt
  stopped reporting it, and the CSS export shortcut that remained reported
  before the copy happened, without its format. It now reports whether the copy
  reached the clipboard, with `format` and a change count, including when the
  shortcut is pressed on the page.

## [3.1.0] — 2026-10-16

### Added

- Extension analytics schema v4. Style edits include an allow-listed CSS
  property and a category. Text edits distinguish plain text from HTML. DOM
  edits name the action. Export events include the format and a bucketed
  change count. Failures include an allow-listed error code and a page
  scheme. Values, selectors, page URLs and raw errors stay out.
- Homepage product demo, with a still from the walkthrough as the poster.

### Changed

- The homepage secondary button says “Try it yourself”.
- Homepage sections use less padding below the large breakpoint.
- `PRIVACY.md` describes the schema v4 fields.

## [3.0.2] — 2026-10-15

### Added

- Four source-backed comparison pages: Design Mode vs EditUI, Airship,
  LayerDock and Vex (`/compare/design-mode-vs-editui`, `-airship`,
  `-layerdock`, `-vex`). Each records what was checked, when, and where.
- Extension analytics schema v3: bounded events for Copy as Prompt
  (`dm_copy_prompt`), element/region annotation entry (`dm_annotate`), design
  token edits (`dm_token_edit` with `scope`), Computed CSS open and copy
  (`dm_computed_css` with `action`), theme switches (`dm_theme`), Help view
  clicks (`dm_help` with `target`), matching-layers toggles
  (`dm_matching_layers`), and media download/copy (`dm_media` with `action`
  and `media`).

### Changed

- Extension analytics now persists a random installation UUID
  (`dm-analytics-distinct-id` in `storage.local`) and enables PostHog person
  profiles (`$process_person_profile: true`), GeoIP enrichment
  (`$geoip_disable: false`), and bounded `$raw_user_agent` capture to support
  DAU/WAU/MAU, retention cohorts, and feature funnels while keeping page URLs,
  DOM content, selectors, tokens, and MCP payloads excluded.
- Removed the disclosure-only Usage analytics section from the extension's
  Settings view; analytics disclosure remains in `PRIVACY.md` (linked from
  Help) and store listings.
- The website's "also available for" banner follows the visitor's browser,
  like the install button: it names the two browsers you are not using
  (Chrome and Firefox on Safari, Chrome and Safari on Firefox, Firefox and
  Safari on Chrome, Chromium and unknown browsers). Server rendering keeps
  the Chrome variant, so hydration stays consistent.
- The release workflow now runs the full `npm run verify` suite on the tagged
  commit and refuses to publish when the tag does not match the version in
  `package.json` and the extension manifest.
- `npm run package:extension:all` also builds `designmode-for-safari.zip`,
  matching the three artifacts the release workflow attaches.
- `npm run verify` checks that every released version in `CHANGELOG.md` is
  present in the website changelog with the same date, and that the newest
  entry matches the package version. The website changelog gained the
  missing 3.0.0 entry.
- The extension's "loaded" and "connected" console lines now use `debug`
  level, so a release build no longer writes to the console of every page.
- `SECURITY.md` documents the threat model for the `<all_urls>` host
  permission and for the cloud relay's wildcard CORS, anonymous tokens and
  rate limits; `RELEASING.md` describes the Safari zip and the release gate.
- `docs/e2e-testcases.md` gained a Safari parity phase (Phase S) for the
  native Web Inspector build.
- `packages/cli/README.md` states that 3.0.0 is the latest published npm
  version and that 3.0.2 is unpublished until the maintainer runs
  `npm publish`.

### Fixed

- Social-card previews (Open Graph and Twitter) on every page pointed at a
  missing image; they now use `/og-image.png`.
- Removed six unreferenced PNGs (~810 KB) from the website's public folder.

### Security

- `/api/auth/register` on the cloud relay is rate-limited per client address
  (`DM_REGISTER_LIMIT` mints per `DM_REGISTER_WINDOW_S` seconds, default 5
  per hour) and answers `429` with `Retry-After` when exceeded.
- Patched production dependencies `proxy-addr`, `sharp` (0.35.5) and
  `source-map-js`, and the dev dependency `shell-quote` via npm overrides.
  `npm audit --omit=dev` reports no vulnerabilities.

## [3.0.1] — 2026-10-06

### Changed

- The website's browser banner now names Firefox and Safari, each with its
  logo. Only the browser names are links: Firefox goes to Firefox Add-ons and
  Safari to the latest GitHub release.
- The main install button follows the visitor's browser: **Add to Chrome**
  (Chrome Web Store) on Chrome, Chromium browsers and unknown browsers,
  **Add to Firefox** (Firefox Add-ons) on Firefox, and **Download latest**
  (latest GitHub release) on Safari. Server rendering defaults to Chrome, so
  hydration stays consistent.
- The homepage browser card shows the Safari logo alongside Chrome and Firefox.
- Rewrote the browser-availability FAQ (Chrome, Firefox and Safari; Safari
  needs a quick manual setup) and rewrote the Cloud, Local and Self-hosted FAQ
  in plain language.
- Updated `next` to 16.3.8 for its security fixes, matching `@next/mdx` and
  `eslint-config-next` 16.3.8.

## [3.0.0] — 2026-10-03

### Added

- **Safari on Mac.** Design Mode can open as a Web Inspector tab. Install the Safari-specific ZIP from GitHub Releases as a temporary extension. It is not a sidebar, not an App Store install, and Safari removes temporary extensions after 24 hours or when Safari quits.
- **Cloud and self-hosted agent connections.** A coding agent can reach the browser through the hosted relay or your own Redis relay, without a local companion.
- **Usage analytics.** Release builds send bounded feature events to PostHog without an opt-in. The `browser` property is `chrome`, `firefox` or `safari`. No page content, selectors, comments or screenshots. Each event has a fresh random ID, so this cannot measure unique users or retention.
- **`@designmode-app/cli`.** Cloud-first command `designmode-app` for Cloud, Local and Self-hosted MCP. Published to npm as a public package.

### Changed

- **Firefox persistence.** Session reads go through the background, so saved edits survive reload when content scripts cannot use `storage.session`.
- **Site-wide hand-off.** Copy as Prompt, JSON export and Send to Agent can include saved routes for the current origin. Review every route before sharing.
- **Element comments.** Comments use a full selector, so a comment on an unidentified element does not reattach to the first matching tag (fixes #69).
- **Website guidance.** Setup, privacy, browser support and machine-readable summaries now describe the free product, optional analytics and the three connection modes.

### Security

- Import and clear operations reject a session that changed while the import was in flight.
- Cloud credential revocation and feedback lifecycle checks were hardened.

## [2.3.1] — 2026-09-20

### Changed

- Refreshed patch-and-minor dependencies for Chrome types, Node.js types, and
  the website icon library.

### Fixed

- The homepage coding-agent icons now crossfade continuously instead of
  stopping on Antigravity, while the hero title scales fluidly above the
  mobile breakpoint.
- The mobile demo now explains that its guided extension walkthrough should be
  opened in a desktop browser instead of presenting unusable desktop steps.

## [2.3.0] — 2026-09-20

### Added

- **Local live feedback rounds.** The Local MCP companion adds
  `wait_for_handoff`, immutable per-Send snapshots, bounded waits, and explicit
  Waiting / Implementing / Stopped states with a user-controlled Stop action.
  Cloud and Self-hosted retain their one-shot hand-off.
- **Guided Local setup.** New `setup` and `doctor` commands preview and verify
  project-local Claude Code or Cursor configuration before writing it, with
  backups and repeat-run safety.
- **Authored sizing inspection.** Width and height now distinguish the authored
  CSS value from the computed pixel measurement instead of silently presenting
  percentages, relative units, intrinsic sizes, expressions, or tokens as fixed
  pixels.
- **Component-grouped change review.** The Changes tab can group changed
  elements by locally detected React or Vue component/source context while
  retaining selectors, filters, sorting, and per-element actions.
- **Editable link destinations.** Typography exposes safe Markdown-style
  `[label](URL)` rows for selected or nested links. Direct anchor edits use
  tracked `href` changes; nested edits use the sanitised rich-text path, and
  both support preview, undo, redo, Remove change, and Clear changes.

### Changed

- Editor shortcuts work from the webpage or non-editable side-panel surfaces,
  recover safely from malformed saved bindings, and better preserve macOS
  Option, non-QWERTY, AltGr, and IME input behaviour.
- Rich-text editing uses inert structural placeholders for attributed spans,
  class-based icons, SVG, and CSS media so surrounding text can change without
  exposing page-owned markup in the privileged panel.
- The marketing and documentation site has refreshed product copy, navigation,
  comparison discovery, browser guidance, machine-readable summaries, and
  responsive presentation.

### Fixed

- Shift-selected Layers can be deleted together from either delete control;
  each element receives its own ordered DOM change and remains reversible when
  selected parents, children, or siblings overlap.
- Parent rich-text edits preserve attributed child text spans, hidden
  accessibility copy, icons, and media through save, preview, undo, and redo.
- The Local MCP companion exits cleanly on stdin EOF, protects owner/attacher
  lifecycle transitions, and lets a surviving client claim the loopback bridge.
- Next.js is pinned past the 16.3.4 Turbopack Sass-resolution regression.

### Security

- Link creation and destination editing reject active-content and
  protocol-relative URLs before privileged-panel insertion and again before
  page mutation.
- Component metadata inspection is bounded and read-only; guided setup writes
  only the explicitly confirmed project files and warns that adjacent backups
  may contain other tools' credentials.

### Internal

- Added regression coverage for authored sizing, shortcuts, guided setup,
  stdio lifecycle, live hand-offs, structural rich text, link editing, and
  ordered multi-delete behaviour.
- Added website route/discovery integrity checks and refreshed dependency pins.

## [2.2.1] — 2026-09-05

### Fixed

- Chrome restores the configured launch surface through the action or keyboard
  side panel without losing transient activation and Floating / Pin on top do
  not flash the docked panel first.

## [2.2.0] — 2026-09-05

### Added

- **Page CSS states.** The Design tab inspects existing `:hover` / `:focus` /
  `:focus-visible` / `:active` rules for the selected element (CSSOM only;
  never `:visited`; nested `@media` / `@supports` / `@layer` where readable;
  cross-origin sheets skipped) and offers force-state chips on the existing
  `.dm-force-*` preview path. Forced state clears on deselect and disable.
- **Computed flex/grid overlay.** Optional session-only overlay of the
  selected container's computed tracks and children. Separate from authored
  layout guides and the Changes tab; tears down on toggle-off, deselect, or
  disable.
- **Chrome launch preference.** Toolbar clicks and `Alt+D` can open the native
  side panel, a floating window, or a floating Pin-on-top launcher. Chrome
  still requires one user click before creating a real Document PiP window.

### Changed

- **Changes-tab text diffs** now compare whole words, so replacements render as
  complete removed and added words instead of character fragments.
- Pressing Enter after editing a single-line Design field commits the value and
  removes focus. Shift+Enter still inserts a newline where multiline input is
  supported.

### Fixed

- **Comment-only change groups** now show confirmation and delete the persisted
  comment and its pin when their group trash action is confirmed.
- **Screenshot shortcut** is a browser command with an `Alt+S` suggested key,
  so it appears alongside `Alt+D` in the browser's extension-shortcuts page.
- **Layers empty state** no longer tells you to click the inspector icon. The
  tree is independent of inspect mode.
- **Alt+S** uses the same capture target and destination as the camera button.
- **Token edits** join the undo/redo stack (consecutive edits of the same
  token coalesce).
- **Cloud MCP** `get_changes` now includes `items[]`; `get_session_summary`
  matches local fields (`extensionConnected`, `activeSessions`, `sessions`,
  `totalComments`).
- **Concurrent Local MCP clients** now share one loopback owner instead of
  crashing the second stdio process on port 9960. Foreign occupants still fail
  clearly and are never killed. If the owner client closes, a surviving
  attacher claims the same port on its next tool call.
- Rich-text edits preserve embedded images, SVGs, picture, video, audio, and
  canvas content; undo and redo restore the exact media snapshot without
  duplication.
- Native `<select>` menus use the active colour scheme and explicit option
  colours, keeping Design System filters readable in dark Chrome themes.

### Security

- Local MCP binds its owner bridge to `127.0.0.1` and requires an ephemeral
  owner token for WebSocket and HTTP proxy traffic. Foreign port occupants are
  never terminated.
- Extension builds invoke Node and Vite with argument arrays rather than a
  shell-composed command, closing CodeQL alert #2's injection path.
- Updated Next.js and `@next/mdx` to 16.3.3, including upstream security fixes.

### Internal

- Applied the remaining patch/minor dependency updates from Dependabot PR #58.
- Updated product and test documentation for cloud connectivity, launch
  surfaces, browser commands, Local MCP ownership, and the new inspection tools.

## [2.1.0] — 2026-08-18

### Added

- **Corner shape control (CSS `corner-shape`, Borders Level 4).** The Appearance
  Opacity/Corner-radius row gains a **Corner shape** icon dropdown, between the
  radius value and the per-corner expand icon. The trigger previews the current
  shape; the popover offers six swatches — `round` (default), `squircle`,
  `square`, `bevel`, `scoop`, `notch` — that reshape the corners `border-radius`
  rounds (the CSS equivalent of Figma's corner smoothing / squircle). It writes
  the standard `corner-shape` property, needs a non-zero radius to show, and is
  harmlessly ignored on browsers that don't support it yet. The picker is an
  inline row of shape icons (name on hover) in the panel's icon colour.
- **Breakpoint tags on changes.** Every recorded change now captures the
  page's viewport width at edit time and derives a responsive breakpoint
  (mobile < 768px, tablet 768–1023px, desktop ≥ 1024px, Tailwind-aligned).
  The Markdown / Copy-as-Prompt / Send-to-Agent output tags each
  mobile/tablet change inline — e.g. `color #000 → #fff _(mobile · 375px)_`
  — so coding agents know to scope the edit to a media query (desktop stays
  the untagged default). The width is the page's real render width, so it
  works with the side panel open. `viewportWidth` + `breakpoint` also ride
  along on each change in `get_changes`. Each mobile/tablet row in the
  Changes tab also shows a small breakpoint pill.
- **Hover-unavailable guide for responsive/touch mode.** When the browser's
  device toolbar (Chrome) or Responsive Design Mode (Firefox) emulates touch,
  the browser reports `(hover: none)` and stops firing the hover events the
  inspector relies on — so element preview goes dead while tap-to-select still
  works. The content script now detects this and the side panel shows a
  browser-aware full-panel guide with the one real fix (turn touch emulation
  off — the device *type*, not the width) and a **Continue anyway** button to
  keep working via tap-select. It re-appears if touch is switched back on and
  auto-dismisses the moment hover returns — no reload.

### Changed

- **Design-tab sections auto-collapse when empty.** A section with nothing to
  show for the selected element — no stroke, no effects, no fill, no layout
  guides — now opens collapsed instead of taking up space with an empty body.
  It re-evaluates per selection, and manually toggling a section pins it
  (your choice wins over the content default until the next selection).
- **Copy as Prompt exports text edits as a compact word-diff.** Text-content
  changes were clipped to 60 characters, so a rewritten heading or paragraph
  reached the agent half-finished. They now export as a word-level diff in git
  `--word-diff` notation — `[-removed-] {+added+}` with unchanged runs elided to
  `…` — instead of the whole before+after paragraph. The agent gets exactly the
  corrections (the element pointer already localises them), which conveys the
  full change *and* cuts the input tokens fed to the coding agent. A one-line
  legend in the `## Changes` header explains the markers (and that they must not
  be written into the text). A total rewrite or oversized edit falls back to the
  new text alone.

### Fixed

- **Corner-radius field no longer shows scientific notation.** A radius that
  resolved to float noise (e.g. `1.67772e-14px` from a percentage / transform)
  rendered as a broken `1.67772e-` in the field; values that round to zero now
  display as `0`, real values keep up to two decimals, and no value is ever
  shown in exponent form.
- **Copy / Download SVG buttons confirm the action.** Copying an SVG's markup or
  downloading media now briefly flips the button to a check with "Copied" /
  "Downloaded" for ~1.2s (matching the screenshot button), so there's clear
  feedback that the click landed.

### Internal

- **Dependency bumps.** `actions/setup-node` 6→7 and `actions/stale` 10→11 in
  the CI workflows, plus a 25-package npm patch/minor group across the root and
  every workspace. `npm run verify` is green after the bumps.

## [2.0.0] — 2026-07-30

### Added

- **Alignment guides while dragging (Slides / Keynote style).** Dragging the
  body of a selected element now snaps its edges and centres to its siblings
  and the parent box, drawing a solid magenta guide through each match.
  Snapping is per-axis and composes with the existing Shift axis-lock; hold
  **Alt** to drag freely without snapping. Candidates are the dragged
  element's siblings plus the parent container (multi-select drags snap as a
  group). Guides clear on drop.
- **Firefox support (Gecko MV3).** Design Mode now installs on Firefox
  121+ from Firefox Add-ons (AMO) alongside the Chrome Web Store build.
  It ships from a **single `dist/` and one merged `manifest.json`** — the
  same bundle serves both browsers, detecting the platform at runtime
  (`src/platform/target.ts` → `IS_FIREFOX`) rather than building two
  artifacts. The panel renders as Firefox's native sidebar; `Alt+D`
  toggles it on both browsers, and the toolbar button opens it on both
  (the side panel on Chrome, the sidebar on Firefox).

### Changed

- **Color picker opens as a compact solid picker.** Clicking a colour swatch
  now shows just the essentials — a live swatch, a Hex field, the eyedropper,
  and the HEX/RGB/HSL format cycle — with the Site Colors list below. The
  full HSV square + hue slider + numeric channels moved behind a **Custom
  colour** disclosure (collapsed by default), so the panel is far less
  overwhelming while every control is still one click away. Layout-guide
  swatches (compact mode) keep the HSV surface inline as before.
- Copy across the extension and website generalised from "Chrome
  extension" to "browser extension"; the website's install CTA, accent
  colour, and navbar now adapt to the visitor's browser.
- **Dark-theme palette refresh** for crisper contrast — panel background
  `#2E2E2E → #2C2C2C`, primary text `#DEDEDE → #FFFFFF`, secondary text
  `#989898 → #BFBFBF`.

### Fixed

- **Layers / Changes tabs could hang (duplicate content-script injection).**
  When the side panel opened before the page finished loading, the content
  script could be injected twice into one document, registering duplicate
  `runtime.onMessage` listeners that corrupted every panel round-trip —
  so the Layers and Changes tabs (which fetch live from the page) did nothing
  when clicked. Each injection now stamps a per-instance token and only the
  newest instance answers messages, so exactly one handler is ever active
  (and a fresh injection correctly supersedes a dead one after an extension
  reload). Also fixed the content-script load log reporting a stale version.
- **Undo/redo reliability.** Rich-text undo/redo no longer injects literal
  HTML tags into the text — it now restores with the matching DOM property
  (`innerHTML` for rich text, `textContent` for plain), tracked by an
  `isHtml` flag. Style undo/redo (including resize and move) now re-apply the
  recorded value **through the change-tracker** instead of deleting a change by
  id, so: undo no longer silently no-ops when an entry had no change id;
  editing one property twice now steps back one edit at a time instead of
  jumping straight to the original; and the page and the Changes tab stay in
  lockstep (text edits also dedup to one row per element). Motion state-variant
  (`:hover` etc.) edits undo against the correct rule.
- **Escape returns to hover mode.** Pressing Escape on a selected element now
  clears the selection (and resize handles) and drops back to hover mode with
  the page still inspectable — previously it turned inspection off entirely and
  left the selection box painted. Escape also works when the side panel has
  focus (the panel now tells the page to deselect).
- **Multi-select: plain click collapses the set (Figma parity).** With a
  multi-selection active, a plain (no-Shift) click now clears the whole set and
  selects only the clicked element; Shift-click still adds/toggles.
- **Resize past a min/max cap now moves the cap.** Dragging a resize handle
  (or typing a width/height) beyond a numeric `max-width`/`max-height` — or
  below a numeric `min-width`/`min-height` — was silently clamped, so the
  element wouldn't visibly change size. The opposing cap is now widened to the
  requested dimension (and recorded as a companion change), so the resize
  actually renders. `auto`/`none` caps impose no bound and are left alone.
- **Position alignment aligns a single flex child correctly.** The Position
  section's align buttons used `justify-self`, which flex items ignore, so
  aligning one child inside a flex container did nothing. Alignment now uses
  auto-margins on the flex main axis and `align-self` on the cross axis, with
  the axes flipping for `flex-direction: column`. Grid parents keep
  `justify-self`/`align-self` (grid items honour both).
- **Drop shadow on a text layer applies to the text, not a box.** Adding a
  drop shadow to a text element (`p`, `h1`–`h6`, `span`, `a`, `li`, `button`,
  `label`) now seeds a glyph-hugging `text-shadow` instead of a `box-shadow`
  rectangle around the text box. Non-text elements still get a `box-shadow`.
- **Texture / Noise eye toggle un-hides again.** Hiding then re-showing an
  overlay effect (Noise or Texture) via its row eye left it hidden — the
  restore path was gated on a stashed CSS string that overlay effects don't
  use. Overlay visibility now round-trips through the effect's own flag.
- **Texture effect is actually visible, with an Opacity control.** The Texture
  overlay defaulted to a heavy blur radius and a fixed low alpha, so the grain
  barely showed. The default radius is lower and the editor gains an
  **Opacity %** field (threaded into the grain's alpha) so the texture reads
  and is tunable.

### Internal

- New `src/platform` layer (webextension-polyfill so `browser.*` returns
  promises on both browsers, `IS_FIREFOX` flag, side-panel/sidebar open
  adapter). Pop-out, Picture-in-Picture, and the screen eyedropper are
  Chrome-only and hidden on Firefox (no equivalent APIs).
- Build, packaging, and CI are dual-browser: `package:extension:all`
  writes both `design-mode-extension.zip` (CWS) and `design-mode-addon.zip`
  (AMO) from identical content; `prepublish-check` asserts both browsers'
  manifest keys and runs `web-ext lint`.

### Notes

- Undo/redo history is per-session and in-memory: after a full page reload the
  recorded changes persist but step-by-step undo resets (see CHANGES.md).

## [1.9.0] — 2026-07-19

### Added

- **Design-system aware tokens.** Token discovery moved to a single
  engine (`content/token-engine.ts`) that finds every CSS variable the
  page declares — not just `:root`. Theme scopes (Carbon's
  `.cds--g100`, `[data-theme]`, `.dark`), component scopes
  (`.cds--btn { --cds-btn-height }`), matching `@media` blocks,
  `@supports`, and cascade layers are all picked up. On
  carbondesignsystem.com this is the difference between finding **no**
  tokens and finding ~660.
- **Design-system profiles.** Tokens are recognised and labelled by
  system — IBM Carbon, Material, MUI, Bootstrap, Polaris, Radix,
  shadcn/ui, and Tailwind v4 — with each system's own taxonomy driving
  grouping. A banner chip in the Declared tab filters to that system's
  tokens. Profiles need a minimum token count, so a handful of
  coincidental `--color-*` vars won't mislabel a page.
- **Token badges on Design-tab fields.** A field whose value is
  authored from a variable shows a ◆ badge naming the token, with
  **Swap token…** (pickers for spacing / radius / typography / shadow,
  not just colour), **Edit token globally**, and **Detach from token**.
  Badging follows the real cascade: a more specific literal rule that
  resolves to the same value as a `var()` rule earns no badge, so the
  badge never promises a swap that wouldn't repaint.
- **Scope-aware token editing.** A token is one value *per theme*, so
  edits are written as `scope { --token: value !important }` into a
  managed `dm-token-overrides` stylesheet, and "Edit token globally"
  from a field pre-selects the scope that element actually resolves the
  token through. The Declared tab gains a scope dropdown, per-row scope
  chips, and a separate Component-tokens section.
- **Token operations reach the agent.** `get_changes` (local + cloud
  MCP) now carries `tokenChanges` — `cssVar`, `scopeSelector`,
  `oldValue`, `newValue`, `system`, `cssRule` — plus a `tokenGuidance`
  string, and the `/design-mode` workflow instructs agents to change the
  token's *definition* in the codebase rather than restyling components.
  Copy as Prompt's `## Tokens changed` section gained the same scope and
  system context.
- **Motion interactions (trigger-first).** The Motion section now leads
  with interaction cards that make the _trigger_ explicit — the concept
  raw CSS transitions leave implicit. Six triggers: **Hover / Press /
  Focus** (animate to a target while in that state), **Appear** (animate
  from a start state on mount), **Loop** (infinite keyframe animation),
  and **Scroll** (scroll-driven timeline). Each card has change presets
  (Fade / Lift / Scale / Background), a shared easing **Curve**, a
  plain-English summary, and a **Preview** that plays the real
  interaction. The raw per-property editors move under a new
  Motion → **Advanced** disclosure.
- **Dedicated MCP page.** MCP configuration moved out of Settings into
  its own full-panel page, opened from the header MCP chip (its trailing
  icon is now a chevron). The page carries the Cloud / Local / Self-hosted
  mode picker, port, auto-connect, token / tenant, and Copy config /
  Copy token / Revoke.
- **Step-based Send to Agent.** The Send-to-Agent flow is now a guided
  modal, and `get_changes` / `get_session_summary` expose a real
  `handoff` field so the agent receives the edit set directly.
- **Website: download the `/design-mode` workflow file.** The `/mcp`
  page now offers `design-mode.md` — the command file that tells the
  agent what to do on Send to Agent — as a direct download, with the
  per-agent install paths. It stays byte-identical to what the extension
  installs (enforced by a `verify` check).
- **Website: warm-cream redesign.** New design language across the whole
  marketing site — warm cream backgrounds, fully-rounded pill nav/buttons,
  soft rounded cards, a floating dark-pill navbar, and an accessible blue
  primary CTA. Fully mobile-responsive.

### Changed

- **Select matching layers.** The similarity wand + threshold slider is
  replaced by a **Select matching layers** checkbox in the Selected row —
  it builds the multi-selection from every layer like the selected one.
- **Appearance section, icon-first.** Opacity and corner-radius are now
  icon-led fields (label in the tooltip); blend mode + isolation moved
  into Advanced. Layout guides gained visibility gating (the section eye
  only appears with 2+ guides; per-layer eyes dim while the section is
  hidden) and a compact guide colour panel (no contrast row / Site
  Colors list).
- **Figma-aligned light/dark palette** to reduce the panel's visual
  heaviness.
- **Window-docking controls** moved to sit after the Settings icon in
  the header.
- **Prompt export conveys layer reordering** (origin → destination) so
  the agent can reproduce Layers-tab reorders.
- **Override engine now emits state-variant rules.** `StyleChange` gained
  an optional `state` field; the content-side override sheet can emit
  `[data-dm-id]:hover { … }` and `@starting-style` blocks in addition to
  the base rule. Exports (CSS / SCSS / Tailwind / JSX) and the agent
  prompt are state-aware — CSS/SCSS emit real pseudo-class /
  `@starting-style` rules, Tailwind uses `hover:` variants, and the
  prompt tags each change with its trigger.

### Fixed

- Corner-radius: editing the uniform field over a "Mixed" value now
  forces all four corners to the typed value (previously it silently did
  nothing). The same shorthand-clears-longhands fix covers margin /
  padding.
- Layers tab no longer scrolls horizontally on long layer names.
- Theme-scoped tokens could not be edited at all: overrides were set
  inline on `documentElement`, which a theme scope's own declaration
  beats, so the edit silently did nothing on design-system sites.
- Typing `var(--token)` into a radius or stroke-weight field flattened
  it to `0`.
- Local MCP parity fixes for the Send-to-Agent handoff path.

### Removed

- **Section rearrange** (dragging Design-tab sections into a custom
  order) — retired in favour of the fixed, predictable section layout.
- The **similarity wand + threshold slider**, superseded by the Select
  matching layers checkbox.

### Internal

- Three near-duplicate `:root` token scanners (Tokens panel, colour
  picker, markdown export) collapsed into one engine with a 15s cache;
  the two conflicting `DesignToken` interfaces in the side panel are now
  one. `'consolidate'` added to the `groupKind` union it was already
  being passed as.

### Notes

- Motion covers the animation subset of Figma prototyping only; CSS has
  no equivalent for navigate / drag / after-delay chaining / overlays.
  `@starting-style` and scroll-driven timelines require Chrome 115+/117+;
  exported CSS inherits that browser floor.

## [1.8.0] — 2026-07-08

### Added

- **Pin on top (Document Picture-in-Picture).** The floating panel
  window gains a `picture-in-picture` header icon that moves the panel
  into a true always-on-top window (Chrome 116+) floating above the
  inspected page and every other app — no more window-switching while
  editing. The panel now has three one-click-apart modes: **docked**
  (side panel), **floating** (pop-out), and **pinned** (PiP). While
  pinned, the accent-styled PiP icon (or the PiP window's own ✕)
  returns to the floating window; the side-panel icon docks straight
  back. PiP size is remembered (`dm-pip-size`, floored at 320×400);
  the button hides permanently on Chrome builds without the API
  (`dm-pip-unsupported`).
- **Local `file://` page editing.** The side panel now works on HTML
  files opened from disk. Chrome gates this behind the per-extension
  "Allow access to file URLs" toggle — when it's off, the panel
  detects it and shows the exact steps to enable it.
- **Page cursor.** While the side panel is open, the page shows a
  Design-Mode app-icon cursor so it's obvious the page is an editable
  surface. Toggleable in Settings (`dm-custom-cursor`).
- **Website: demo-page steps** for the three panel modes and local
  `file://` editing.

### Fixed

- **Per-page edit sessions persist again.** Content scripts were
  denied `chrome.storage.session` access (it defaults to
  trusted-contexts-only), so saving/restoring a page's edit session
  silently failed. The background now grants untrusted-context access
  on boot.
- **Long media filenames** no longer overflow the Media section's
  Download button — the label truncates in the middle.

### Internal

- Website upgraded to **Next 16.2.10** (Turbopack builds,
  `eslint-config-next` flat config, ESLint CLI replaces the removed
  `next lint`).
- Dependency bumps: the Dependabot patch-and-minor group (16 updates,
  incl. vite 6.4.3 and react 19.2.7) and `actions/checkout` v7 across
  all workflows.
- `build.mjs` re-links the extension `dist/` to the primary worktree
  before building, so parallel-agent worktrees share one
  Chrome-loaded build.

## [1.7.1] — 2026-07-03

### Added

- **Website: "Visual editor that saves your tokens" pill** in the
  homepage hero and the global footer, between the Product Hunt badge
  and the heading.

### Fixed

- **Gap Auto mode no longer clobbers child alignment.** Switching a
  column/row gap to Auto stashes the container's current alignment and
  restores it on switching back to Fixed, instead of resetting the
  Children-align 9-pad to top-left. While Auto (space-between) is
  active the 9-pad no longer falsely highlights an alignment dot.

### Internal

- Dependency bumps: vite 6.4.3, tsx 4.22.4, next 15.5.19,
  react / react-dom 19.2.7.

## [1.7.0] — 2026-06-02

### Added

- **Region comments.** Drop a freeform rectangle anywhere on the page
  (drag or click) to attach a comment to an area rather than a single
  element; persists until you Add or Cancel. Shortcut **Alt+R**.
- **Pop-out window.** Detach Design Mode into its own window that
  coexists with the side panel; background message routing is rebound
  per-tab (`targetTabId`) and content broadcasts are tab-scoped.
- **Agent command.** A `/design-mode` agent workflow command plus a
  "Set up your agent" section in Settings with copy buttons.
- **Two new MCP tools** (local + cloud): `mark_comment_resolved` and
  `set_change_status` — the agent marks changes/comments
  to-do / in_progress / resolved as it implements them. `get_changes`
  now exposes per-item `id` + `status`, and the Changes tab gains a
  WIP/DONE badge per row and a Status sub-filter.
- **`get_screenshot` region/element capture.** The tool accepts a
  `commentId` and returns a clean, cropped image of the comment's
  region or element as an MCP image content block.
- **Layout: gap Fixed/Auto.** Column/row gap fields gain a Fixed/Auto
  mode mirroring Width/Height — Auto spreads children via space-between
  and shows the measured effective gap.
- **Margin & Padding rows.** Figma-style uniform value with a per-side
  (T/R/B/L) expander, mirroring corner radius.
- **Nudge-amount setting.** Configurable Shift+Arrow step (default 10,
  persisted); plain Arrow stays at 1.
- **Design tokens in Changes.** `:root` variable edits appear in the
  Changes tab under a Design-tokens group with original → current and a
  Revert, plus a Tokens filter chip.
- **Shortcuts popover** with a non-remappable Fixed group and
  platform-correct modifiers (Alt+C comment, Alt+R region, Alt+P pause,
  Alt+X export; Alt+D remains the lone `chrome.command`).
- **Comparison pages**: Design Mode vs Figma Make, and Design Mode vs
  Drawbridge.

### Changed

- **Clean screenshot capture.** Every Design Mode overlay (hover/select
  outlines, margin/padding bands, guides, comment pins/regions) is
  hidden for the capture frame, then restored; the no-selection shot
  captures the current viewport overlay-free.
- **"Copy Prompt" → "Copy as Prompt"** (label only).
- **Single IDE-agnostic MCP config snippet** (`mcpServers` +
  `type: "http"`) replaces the per-IDE Claude/Cursor variants that
  omitted the transport type. Local snippet now reflects clone +
  `npm start` (no published npm package).
- **Freeze/pause-motion toggle** moved from the action row to the Motion
  section header (now shown for the page context too).
- **Computed box** (Chrome-DevTools view) moved into Layout → Advanced.

### Fixed

- MCP version drift — relay `initialize`, SSE hello, and the local
  `McpServer` were stuck reporting 1.2.0.
- `get_session_summary.activeSessions` is now populated.
- `/demo` accent token and several undefined demo tokens that degraded
  blue accents and hid the active nav number.

### Security

- Cloud relay: per-tenant 15-calls/10s burst guard.
- Malformed inbound JSON is logged instead of silently dropped.
- Removed the unused `DM_TOKEN_SECRET` from `.env.example` (cloud auth
  is a hash-lookup of random `dm_` tokens; nothing signs).

### Internal

- Removed dead Annotation/ThreadMessage/Severity/Status types and their
  message-union members, fields, and relay allow-list entries (no
  runtime consumers; region comments supersede them).
- Dependabot consolidated to a single root/workspace entry.
- Dependency bumps: `ws` 8.21.0, `sass` 1.100.0, `lucide-react` 1.x
  (inline GitHub-mark SVG replaces the dropped brand icon),
  `eslint-plugin-prettier`, `prettier-plugin-tailwindcss`.

## [1.6.0] — 2026-05-29

### Added

- **Design-system / Tokens panel.** Three-tab panel surfacing the page's
  design system, opened from the swatch-book icon in the action row.
  - **Declared** — every `:root` CSS variable on the page, grouped by
    purpose (Colour / Typography / Spacing / Radius / Shadow / Other),
    with swatch/preview, an inline live editor that repaints the page via
    `documentElement.style.setProperty`, a reset-to-original button, and a
    "×N uses" badge that lights up the on-page consumers via the
    multi-select overlay.
  - **Detected** — histograms of values *actually used* by viewport-visible
    elements for spacing / radius / font-size / shadow, with drift warnings
    when a value is close to a declared token and a "Replace with…"
    dropdown that fans out a `CONSOLIDATE_DETECTED` scan to rewrite every
    matching computed value as `var(--name)` under a single grouped change
    in the Changes tab.
  - **Defined** — user-saved presets (the new home for the previous
    Presets feature). Save the selected element's styles as a named
    preset; the Add form's kind dropdown only lists kinds with at least
    one non-default value on the current selection. Applied presets gain
    an **↶ Applied** button that reverts every style change in that
    application's `groupId`. Persists to `chrome.storage.sync`.
- Cross-tab **filter chips** (`All` / `Colours` / `Type` / `Spacing` /
  `Radius` / `Shadow` / `Other`), free-text search, and a **"Show only
  tokens used on this page"** toggle — tab-aware.

### Changed

- **Presets panel replaced by the Design-system / Tokens panel.** Existing
  user-saved presets surface in the Defined tab and are read back without
  migration. The swatch-book header icon now opens the Tokens panel.
- **Markdown exporter** no longer dumps the whole token catalog on every
  Copy Prompt. It emits a focused **`## Tokens changed`** section listing
  only the `:root` CSS variables you edited in this session (original →
  current); with no root-var edits the section is omitted entirely.
- **Website overhaul.** New marketing / docs pages — `/about`, `/faq`,
  `/contact`, `/blog` (+ `[slug]`), `/compare` (+ `[slug]`), `/docs`
  (+ `[slug]`), `/use-cases` (+ `[slug]`) — driven by content files in
  `website/src/content/`. New SEO infra: `robots.ts`, `sitemap.ts`,
  `manifest.ts`, `public/llms.txt` + `public/llms-full.txt`, and per-page
  JSON-LD structured data via `components/site/json-ld.tsx`. Hero copy
  split, mobile fixes, footer spacing polish.

### Internal

- New `content/root-var-store.ts` — tiny session-only store for per-token
  original values, shared between the content message handlers and the
  Markdown exporter without a circular dependency on `content/index.ts`.
- Removed dead `__DEAD_PRESETS__` scaffolding in `sidepanel.ts`; removed
  background `SP_*` relays for the deleted preset-bundle messages (the
  generic `SP_` fallback handles every new message in the new panel).
- Persistent storage now includes `dm-tokens-tab` (the active Tokens-panel
  tab) alongside the existing `dm-*` UI preferences.

## [1.5.0] — 2026-05-23

### Added

- **Margin & padding overlay bands.** The on-page hover and selection overlay
  now draws DevTools-style box-model bands — light red outside the element box
  for margin, light green between the border and content for padding. Bands
  hide when the corresponding spacing is all-zero.
- **All four inspector overlay colours configurable.** Settings → Inspector
  overlay now exposes hover, selection, margin, and padding colours with hex
  codes next to each swatch and a Reset link that restores the defaults.
- **WCAG contrast checker in the colour picker.** Picking a foreground colour
  shows the contrast ratio against the effective background, an absolute rating
  (Excellent / Good / Poor / Very Poor), AA and AAA pass/fail tabs, and a
  Category override (Auto / Large / Normal / Graphics). Category and level
  persist across sessions.
- **File size in the Media section.** The Media meta line now shows the
  transferred size beside the resolution (e.g. `1200 × 630px · image · 124 KB`),
  read from the browser's resource timing — no extra network request.

### Changed

- The website Open Graph image is now a static `og-image.png` instead of the
  dynamic `opengraph-image` route, so link unfurls use the designed asset.

### Fixed

- The hover and selection overlay colour swatches now repaint the overlay live
  the moment you change them — previously they persisted to storage but had no
  visible effect.
- The colour picker focuses its hex input on swatch click (was throwing a
  TypeError trying to `.select()` the swatch button).
- The background script no longer logs expected "cannot be scripted" /
  "could not establish connection" errors on pages Chrome refuses to script
  (`chrome://`, the Web Store, devtools); it ships a disabled state instead.

## [1.4.0] — 2026-05-23

### Added

- **Measurement guides in inspect mode (VisBug-style).** Hovering an
  element now draws dashed axis guide lines through its four edges,
  spanning the page. With one element selected, hovering another shows
  edge-to-edge distance pills — the gap on the open axis plus the
  side-edge offsets; a contained element shows its four inset gaps
  instead. The pills are a session-only visual aid (never recorded).
- **Drag-to-resize handles.** The selected element shows 8 handles
  (four corners + four edge midpoints). Dragging resizes live — the
  orange outline + `W × H` label track instantly and the Design tab's
  width/height fields update during the drag. On release the new
  `width`/`height` land in the Changes tab as a grouped "Resize" entry
  and export as CSS. Edge handles change one dimension, corners change
  both; resizing from the Design tab keeps the handles in sync.
- **Drag-to-move the selected element.** Dragging the body of the
  selected element (anywhere outside the 8 resize handles) moves it
  live — the Design tab's X / Y fields tick along, the orange outline
  follows the cursor, and the change persists through the change-tracker
  as a grouped "Move" entry that exports as CSS. Holding Shift constrains
  motion to the dominant axis. Elements that were `position: static`
  auto-promote to `relative` on first drag so `left` / `top` become
  live (the promotion is captured into the same Changes entry, so undo
  reverts it together). In multi-select, dragging any selected member
  moves the whole set together as a single undo step.
- **Shift-click multi-select on the canvas.** Shift-clicking elements
  on the page adds them to the multi-select set (previously only the
  Layers-tab toggle did this) and draws the pixel spacing between the
  selected elements. Native text selection is suppressed while
  inspecting so shift-click never highlights page text.

### Internal

- Removed the dead session-only 8-handle resize block in
  `content/design-mode.ts` (and its unreachable
  `SHOW_RESIZE_HANDLES` / `HIDE_RESIZE_HANDLES` message handlers); the
  new inspect-mode resize supersedes it and routes through the
  change-tracker so edits ship.
- `dev:link` script (`npm run dev:link`) symlinks a worktree's
  `packages/extension/dist` to the main clone's, so parallel-agent
  worktrees (Conductor, etc.) share one build folder and Chrome reloads
  a single extension.
- Removed the `vercel` CLI devDependency from `mcp-cloud` (run
  `vercel dev` via `npx`); drops ~250 transitive packages and takes
  `npm audit` to zero.

## [1.3.0] — 2026-05-20

### Added

- **Real agent-presence everywhere.** The MCP status indicator now
  distinguishes three states — offline, running (transport up but
  no agent attached), and connected (transport up AND an agent has
  talked to the relay in the last 5 minutes). The Send-to-Agent
  button enables only in the connected state.
  - In **Local mode**, the local server's WebSocket connection is
    itself proof of an attached agent (the MCP client process
    spawned it), so `HELLO` carries `agentConnected: true`
    immediately.
  - In **Cloud / Self-hosted mode**, the relay tracks per-tenant
    presence in Redis with a 5-minute TTL; every authenticated
    `/api/mcp` POST refreshes it. A new `/api/extension/stream`
    SSE endpoint pushes initial state on connect and 1→0
    transitions when the TTL expires.
- **Cloud is now the default MCP mode for fresh installs.**
  Existing users keep whatever `dm-mcp-mode` was stored — no
  migration. The Settings mode picker order is now
  **Cloud · Local · Self-hosted**.
- **Product Hunt badge in the Contribute panel.** The "Spread the
  word" tier now embeds the live Product Hunt badge from
  `api.producthunt.com`. The same badge appears on the homepage
  hero and in the website footer.

### Changed

- **Mode picker order** flipped to Cloud · Local · Self-hosted in
  both the extension Settings view and the website's `/mcp` page,
  reflecting the new default.
- **Canonical relay URL** in the extension (`content/index.ts` +
  `sidepanel.ts`) is now the apex `mcp.designmode.app` instead of
  `www.mcp.designmode.app`. The `www` subdomain still serves the
  routes but is no longer the default; the 307 redirect was
  retired at the Vercel domain layer.
- **Homepage HeroShowcase** leads with the cover screenshot on the
  left and feature bullets on the right (was the reverse). The
  "Made for the vibe-coding loop" title/body stacks vertically at
  every breakpoint (was a side-by-side grid at lg+). The homepage
  top slab uses the same yellow gradient as every other page (the
  muted-grey override was removed). New `hero.png` shot sits below
  FAQ, just above the footer.
- **Full website rebuild on the Mainline template** — new homepage,
  About, Contact, Privacy, Demo, MCP, and Features pages. `/faq`
  and `/pricing` removed; `/features` added. Light-mode-only
  lock-in. Navbar widened and re-styled, primary CTA unified
  across the site.

### Fixed

- **Layer-move origin preservation** — moving a layer in the Layers
  tab no longer corrupts the change-tracker's stored origin (was
  causing the diff to lose track of the original position for
  moved layers).
- **Hydration warning on `<html>`** — `suppressHydrationWarning`
  added to the root tag in `layout.tsx` so night-mode browser
  extensions (Night Eye, Dark Reader variants) injecting attributes
  like `data-nm-theme="dark"` no longer trigger a React warning.
- **Wrong-product OG image** replaced with Design Mode artwork
  rendered via Next.js's `next/og` dynamic image route at
  `/opengraph-image`.

### Internal

- **Website dep cleanup.** Removed 7 unused shadcn primitives
  (`checkbox`, `form`, `input`, `label`, `select`, `switch`,
  `textarea`) and 10 dead npm dependencies
  (`@hookform/resolvers`, `@radix-ui/react-{checkbox,label,select,switch}`,
  `motion`, `next-safe-action`, `react-hook-form`, `react-icons`,
  `zod`). Pruned orphaned `--chart-*` and `--sidebar*` CSS tokens
  from `globals.css`. Removed duplicate `public/icon.png` (Next.js
  auto-discovers the file-convention `src/app/icon.png`). Net
  diff: −1,198 / +7.

### Security

- **postcss CVE override.** Pinned `postcss: ^8.5.10` via root
  `package.json` overrides to neutralise GHSA-qx2v-qp2m-jg93 (XSS
  via unescaped `</style>` in CSS stringify output) inside `next`'s
  transitive tree. Website `npm audit` is now clean.
  `packages/mcp-cloud` still surfaces 16 advisories — all in the
  `vercel` CLI's dev-only transitive tree; not shipped to
  production users; re-audit each quarter.

## [1.2.0] — 2026-05-19

### Added

- **Contribute panel.** New heart-handshake icon in the side panel
  header (between Theme and Help) opens a full-page Contribute
  overlay. Three tiered sections — Spread the word (Star the repo,
  Review on the Chrome Web Store, Share with your network), Help
  improve it (Report an issue, Start a discussion, Open a pull
  request), and Support the project (Sponsor on GitHub). The
  "Share with your network" action copies a short prefilled blurb
  to the clipboard. No new permissions; clipboard write only.

### Fixed

- **Canonical website URL.** Five docs/metadata references to
  `design-mode.dev` were rewritten to `designmode.app` — the bug
  template's scope dropdown, `FEATURES.md` website note,
  `PRIVACY.md` website section, `README.md` website paragraph, and
  the Next.js `metadataBase` in `website/src/app/layout.tsx` (which
  otherwise emitted the wrong canonical / OG / Twitter URLs).
- **Diagnostics label alignment.** "Design Mode:" was butting up
  against the version in `Copy diagnostics` output because the
  label-padding helper padded to 12 chars instead of 13. Now padded
  to 13.

### Internal

- **CodeQL `js/identity-replacement` cleanup.** Removed a dead
  `.replace(/[-]/g, '-')` no-op in the Changes-tab filter regex
  builder.
- **Dependabot config tightened.** Per-ecosystem
  `open-pull-requests-limit: 3` plus explicit `ignore` lists for
  the deferred majors (zod 4, TS 6, Vite majors, React 19, Next
  majors, Vercel majors, `@types/node` majors, redis 5, eslint 9)
  so the weekly scan can't flood the queue again.
- **FEATURES.md §5.1** rewritten to list all four header icons
  (Theme, Contribute, Help, Settings) in order; **`docs/e2e-testcases.md`**
  gained Phase 0.6 — Header overlay panels (Help, Contribute) — with
  8 manual test rows covering open/close, link targets, clipboard
  flows, mutual exclusivity, and theme parity.

## [1.1.0] — 2026-05-14

### Added

- **In-panel Help view.** New `?` icon in the side panel header
  opens a full-panel Help overlay with a "Report an issue" link
  straight to GitHub Issues, a "Copy diagnostics" button that
  captures Design Mode version + Chrome + OS + theme to the
  clipboard, plus quick links to README, PRIVACY.md, and the
  security disclosure email. No new permissions — clipboard write
  only, environment metadata only.
- **Alt+1 / Alt+2 / Alt+3 tab navigation** — keyboard shortcuts to
  jump straight to Layers / Design / Changes from anywhere in the
  side panel. Documented in `docs/e2e-testcases.md` Phase 0.10.

### Changed

- **Versioning policy: `mcp-cloud` synced to the extension's
  version line.** Was on an independent `0.x` track; from this
  release on, all four packages (extension, mcp-local, mcp-cloud,
  shared) plus the website ship at the same number. One-time jump
  from `0.1.0` → `1.1.0` for mcp-cloud. No protocol changes.
- **CLAUDE.md is now a public project guide.** Captures build
  commands, security baseline, monorepo patterns, documentation
  conventions, label taxonomy, CI / dependency hygiene, GitHub
  Discussions, and the full release-readiness checklist.
  Maintainer-specific workflow rules moved out of the repo entirely.
- **Website homepage and `/mcp` route refresh.** Homepage hero +
  overview row resized and aligned with the footer; `/mcp`
  rewritten as a three-mode tour (Local / Cloud / Self-hosted) with
  copy-ready config snippets for Claude Desktop, Cursor, and Claude
  Code.
- **README rework.** 60-second install path at the top, "What is
  it" intro, three-ways-to-connect summary, technical content gated
  behind "For contributors & developers".

### Fixed

- **`mcp-local` TypeScript build.** npm had hoisted `zod 4.3.6` to
  the project root while the MCP SDK's `server.tool()` overloads
  only compile cleanly against Zod 3.x. Pinned `zod` to `3.25.76`
  via a root direct dep + `"overrides": { "zod": "$zod" }` so every
  transitive consumer (the MCP SDK included) resolves the same 3.x.

### Internal

- **`.github/` directory added:**
  - Issue forms — `bug_report.yml`, `feature_request.yml`,
    `config.yml` (disables blank issues, routes security to
    SECURITY.md, routes Q&A to /discussions).
  - `pull_request_template.md` with scope / test-plan / security
    checklists.
  - `FUNDING.yml` for the repo Sponsor button.
  - `workflows/ci.yml` — runs `npm run verify` on every PR + push
    to main.
  - `workflows/codeql.yml` — JS/TS static security analysis on PRs +
    weekly cron.
  - `workflows/stale.yml` — labels inactive issues at 45 days / PRs
    at 14 days, converts stale PRs to draft, closes after the
    respective windows. Exempts `pinned` / `security` /
    `help wanted` / `good first issue` / `regression` / `wip`.
  - `workflows/release.yml` — fires on `v*.*.*` tag push, builds
    the extension, attaches `design-mode-extension.zip` to a new
    GitHub Release, uses the matching `CHANGELOG.md` section as the
    release body.
  - `dependabot.yml` — weekly grouped patch/minor PRs across all 6
    npm directories + `github-actions`.
- **Label taxonomy created** via `gh label create`: `triage`,
  `needs-info`, `needs-repro`, `stale`, `scope:{extension,
  mcp-local, mcp-cloud, shared, website, docs, build}`, `security`,
  `regression`, `breaking-change`, `pinned`, `wip`.
- **GitHub Discussions enabled** with the default category set;
  welcome post pinned.

## [1.0.2] — 2026-05-12

### Added

- **Layout guide section.** Figma-style overlay of Columns / Rows /
  Grid bars rendered as a `::before` pseudo-element on the selected
  element. Per-element session memory; survives page reload while the
  side panel is open. Each row is draggable / rearrangeable with a
  slim primary row (kind + count/size + settings + eye + trash) and a
  3×2 expanded body for Columns/Rows (Colour, Opacity, Align, Width /
  Height, Margin, Gutter) or 1×2 for Grid (Colour, Opacity).
- **Motion section** split out of Effects. Lives directly below
  Effects with its own `+` menu: Transition, Animation, Transform,
  Motion path, View transition, Scroll-driven animation. Starts
  collapsed by default to keep the design tab compact.
- **Noise effect** with Mono / Duo / Multi modes. Painted via an
  `::after` pseudo-element from a synthetic `__effect_overlay` prop;
  size X/Y, density, colour(s) + opacities. Round-trips through the
  change-tracker so it appears in Changes and persists across reloads.
- **Texture effect** with size X/Y, blur radius, and a "Clip to
  shape" checkbox (inherits `border-radius` / `clip-path` so the
  texture matches the element's mask).
- **Seeded presets — one of every kind.** A fresh install ships
  with Position, Layout, Appearance, Typography, Fill, Stroke,
  Effects (×7 recipes), Motion, and Layout guide examples. Migration-
  safe: existing users get the new kinds merged in without
  resurrecting deleted presets.
- Each Drop shadow row carries a **"Show behind transparent areas"
  checkbox** that swaps between three CSS chains: `box-shadow` (on,
  rectangle), `text-shadow` (off, text elements — alpha-bound to
  glyphs), `filter: drop-shadow` (off, other elements — alpha-bound
  to whole-element alpha). Spread is preserved in the typed model
  when toggling off and re-emitted when toggled back on.
- Layer blur / Background blur rows surface the **blur radius inline**
  in the primary row — no settings expand, no body, no Progressive
  tab (CSS doesn't support true gradient blur and a mask-image fake
  would mislead).

### Changed

- **Effects refactored to a Figma-aligned six-kind menu**: Inner
  shadow · Drop shadow · Layer blur · Background blur · Noise ·
  Texture. The previous menu's Drop / Text / Filter-drop siblings
  are collapsed into the single Drop shadow row above.
- **Stroke section**: weight inputs floor at 0; corner-radius inputs
  floor at 0; both block the minus keystroke and clamp paste /
  Arrow-step.
- **Presets**: built-in effect recipes (Soft / Hard / Layered drop,
  Glow, Embossed, Frosted glass, Neon text) moved from the Effects
  `+` menu into the seeded Presets list — they're rename / edit /
  delete-able like any user preset.

### Fixed

- **Scroll position preserved on every render**, not just on tab
  switches. The numeric Arrow keypress (font-size, padding, weight,
  any numeric input) no longer snaps the design panel to the top.
- **Inherited typography reset companion.** `text-align`, `color`,
  `font-*`, `line-height`, `letter-spacing`, `text-transform` no
  longer cascade visually to every descendant on the page when set
  on a container. The change-tracker now emits a `revert` companion
  rule on descendant `[data-dm-id]` elements so the edit feels
  local — matches the Figma model.
- **Sticky `multiSelectActive` flag** cleared on empty
  `MULTI_SELECT_UPDATE` messages instead of remaining true once set.
- **Batched stroke handlers.** `strokeAdd` / `strokeRemove` /
  `strokeToggle` / drag-reorder collect their dispatch fan-out into
  a single `applyStylesBatch` instead of firing 5 un-awaited sends
  per click → one re-render, no tearing.
- **Non-negative numeric clamp** extended to `border-*-width`,
  `padding-*`, `font-size`, `outline-width` in addition to the
  existing corner-radius and stroke-weight props.
- **Effects colour picker** works again. HSV drag on shadow swatches
  was silently dropped because `__effd_<chain>_<idx>_color` fell
  through `applyStyle` to the content script as a CSS property. New
  intercept splices the picker's value into the right chain entry.

### Security

- **Sanitised rich-text editor seed.** The Typography section's
  contenteditable was previously seeded with the inspected page's
  raw `innerHTML`. Any malicious page could plant a payload (e.g.
  `<img src=x onerror=…>`) that fires inside the privileged
  side-panel context the moment the user clicks the offending
  element. The new `sanitizeRichTextHtml` (in
  `packages/extension/src/sidepanel/sidepanel.ts`) uses DOMParser
  to parse the HTML in a sandbox, then walks the tree keeping only
  a strict allow-list of formatting tags and the `href / target /
  rel` attributes on `<a>` (only http(s) / fragments / relative
  paths). Anything else is replaced by its text content.
- **Explicit MV3 CSP added** to `manifest.json`:
  `script-src 'self'; object-src 'self'; base-uri 'self'`. Defense
  in depth against future regressions even though MV3's default
  already forbids `unsafe-eval` / remote scripts.
- **`safeCssColor` clamp** on every page-derived colour value that
  flows into an inline `style="background:<v>"` attribute. A value
  like `red; background-image: url(https://attacker/log)` is now
  rejected at interpolation time instead of triggering an outbound
  request from the panel context.
- SECURITY.md now lists the maintainer contact email and explicitly
  documents the cloud-mode transport as a non-default opt-in.
- PRIVACY.md documents the optional cloud transport (`*.vercel.app`,
  `mcp.designmode.app`) and the bearer-token storage location.

### Internal

- `EffectEntry` union collapsed: `text-shadow` and
  `filter-drop-shadow` are no longer distinct kinds — they're
  variants of `drop-shadow` with `chain ∈ { 'box', 'filter', 'text'
  }` discriminating which CSS slot the entry lives in. `parseEffects`
  emits the new shape; the panel never sees the chain split.
- New `content/effects-overlay.ts` (Noise / Texture SVG builders) +
  `content/layout-guides.ts` (Columns / Rows / Grid gradient
  builders) keep the page-side stylesheet logic out of the
  side-panel bundle.

## [1.0.1] — 2026-05-04

First public release.
