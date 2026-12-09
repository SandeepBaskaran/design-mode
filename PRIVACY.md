# Privacy

Design Mode's editor runs in your browser. Configured Cloud or Self-hosted MCP
connections can transmit page data, edits and tool results through the selected
relay; Local MCP uses your machine. Release builds send usage analytics to
PostHog as described below. Firefox requires native optional technical consent;
Chrome and Safari have no separate in-extension opt-in. The unknown-error
message exception and its handling are described below.
An unconfigured source build sends nothing. The flows and exceptions are
described below.

Design Mode is free and MIT-licensed, with no paid version of the extension.
It is a self-sustained project focused on features people regularly use.
Coding-agent subscriptions, API usage and self-hosting costs are separate.
This is not a promise of permanent free hosting.

Safari on Mac installs from the latest GitHub release as a temporary Web
Inspector extension, not from an extension store. See the
[browser-support guide](https://designmode.app/blog/browser-support).

## What the extension stores, and where

Editor data and preferences live on **your machine**, in the browser's extension storage. Release-build usage analytics is described below.

| Storage area              | What's there                                                                        | Lifetime                       |
| ------------------------- | ----------------------------------------------------------------------------------- | ------------------------------ |
| `chrome.storage.local`    | UI preferences, comments & MCP config: `dm-analytics-distinct-id` (persistent random UUID for usage analytics), `dm-comments`, `dm-comment-owners`, `dm-mcp-mode`, `dm-cloud-url`, `dm-mcp-token` (when paired in Cloud/Self-hosted mode), `dm-theme`, `dm-color-format`, `dm-capture-mode`, active Tokens-panel tab (`dm-tokens-tab`), inspector overlay colours (`dm-inspector-hover-color`, `dm-inspector-select-color`, `dm-overlay-margin-color`, `dm-overlay-padding-color`), contrast-checker settings (`dm-a11y-category`, `dm-a11y-level`), nudge-amount (`dm-nudge-amount`), page-cursor toggle (`dm-custom-cursor`), Chrome launch surface (`dm-launch-surface`: `side-panel` / `floating` / `picture-in-picture`), pop-out window bounds (`dm-popout-bounds`), pinned PiP window size + support flag (`dm-pip-size`, `dm-pip-unsupported`); also stores per-URL change sessions as a capability-based fallback when `storage.session` is unavailable | Until you clear or uninstall |
| `chrome.storage.sync`     | User-saved presets you opt to sync across devices                                   | Synced via your browser's sync account (Chrome Sync / Firefox Sync) |
| `chrome.storage.session`  | Per-page edit sessions (style/text/DOM changes), keyed by `origin + path + search`, when supported by the browser | Until tab/browser closes       |

Site-wide change review reads saved routes only for the current exact origin
(scheme, host and port). Edits remain route-specific, and route grouping uses
existing session storage without extending its lifetime. Session reads and writes
are brokered by the extension background in both browsers; read responses contain
only the requesting page’s site-scoped sessions and clear-generation markers.
Firefox content scripts do not keep a second copy. The background uses
`storage.session` when that area is available and `storage.local` otherwise.
That choice is capability-based, not a blanket Firefox fallback.
Delete route removes
that route's saved records; Clear all removes the current origin's saved
records. Copy as Prompt and Send to Agent include all saved routes for that
origin, including route URLs and their recorded changes, not just the visible
route or filter. Send uses the already-configured MCP transport; route review
adds no service, permission or automatic upload. Open route is restricted to
the bound tab's current exact HTTP(S) origin.

Session storage also holds `dm_site_clear:`, `dm_site_generation:` and
`dm_route_generation:` markers to invalidate saves already in flight when a
route or site is cleared. These contain route/origin identifiers and random
generation values, not copies of cleared edits; they share session lifetime.

Comment reads and mutations use the extension background's serial queue to
prevent concurrent tabs from overwriting or resurrecting each other's records.
They remain in the existing local `dm-comments` storage. Local
`dm-comment-owners` records hold route URLs and random import ownership markers
so failed imports cannot restore comments over a newer clear or edit. A later
comment mutation removes that route's marker; site clear removes the site's
markers. Neither record is uploaded.

The extension never reads password values or framework props/state. It reads
CSS, geometry and DOM structure for elements you inspect. For component-grouped
change review, a bounded read-only probe also reads React/Vue component names
and source-file hints for changed elements. These hints stay in the local
review UI; production builds may omit them. The grouping choice is in memory,
not a new stored preference.

## What leaves your machine

Guided Local setup only reads/writes the project configuration files selected
in its preview after explicit apply confirmation. Backups stay beside the
changed files; they may contain other tools' credentials, so do not commit
them. Doctor probes only the configured localhost bridge. Live feedback
rounds reuse that Local connection and retain snapshots/session state only
in process memory. No new external service or stored browser preference is
introduced by these features.

Apart from the release-build usage analytics described below, the extension sends data through the MCP mode you configure. Fresh
installs select Cloud; existing installs retain their saved mode. Cloud and
Self-hosted need a configured relay and bearer token. Local mode talks only to
your machine.

Local browser operations:

- A token-authenticated WebSocket connection to `ws://127.0.0.1:9960` (or the
  Local port you configure) if you've opted in by starting the companion MCP
  server (`npm start --prefix packages/mcp-local`). The server runs on your
  machine; unless you explicitly opt in to MCP analytics by setting
  `POSTHOG_PROJECT_TOKEN` in its environment, nothing is uploaded.
- `chrome.tabs.captureVisibleTab` for screenshots — captured locally, never
  uploaded. The capture-mode setting (clipboard / download / both) controls
  what happens to the PNG.
- `fetch(media.src)` when you click "Download" on an inspected `<img>` /
  `<video>` / `<audio>` / SVG — this is a normal browser request to whatever
  URL the page already references; nothing is added by the extension.

Configured Cloud or Self-hosted mode:

- An HTTPS connection to `https://mcp.designmode.app` (or any
  self-hosted deployment URL you configure) authenticated with a bearer
  token stored in `chrome.storage.local`. The cloud server (open
  source at `packages/mcp-cloud`) acts as a relay between the
  extension and a remote MCP agent. Requests and responses are temporarily
  queued in Redis with a requested 60-second expiry; responses are normally
  deleted when consumed. Queue insertion and expiry are separate operations,
  so the 60-second lifetime is best-effort rather than a guaranteed maximum.
  The service retains the credential's SHA-256 hash, anonymous tenant ID, and
  created/last-seen timestamps until revocation. Operational logs contain
  bounded metadata, not selectors, screenshots, or payload bodies.
  Switch to Local mode on the MCP page to keep MCP traffic on your machine.

When you're connected to a coding agent (via any of the modes above), the edit
set it reads (`get_changes`) carries, per change, the page's **viewport width**
at edit time and the derived breakpoint (mobile / tablet / desktop) so the agent
can scope edits to a media query. This is window-size metadata, not personal
data, and it only travels over the connection you've already opted into.

### Extension usage analytics (on when the build is configured)

A configured release build sends usage events to PostHog. Firefox requires its optional technical-and-interaction permission; Chrome and Safari have no separate in-extension opt-in. It is not a paid feature and it does not change what the editor can do. The event names the browser package as `chrome`, `firefox` or `safari`.

Release builds include the PostHog project and send these events without a settings opt-in. An ordinary source build with no project configuration still sends nothing. Project 629592 is the extension-only destination. The public project token is embedded in the release packages, not printed in documentation. See [ANALYTICS.md](packages/extension/ANALYTICS.md). This source does not verify the receiver's billing or retention settings.

The extension sends a bounded event schema: feature names,
command_acknowledged/failure, clipboard and download or state outcomes, bounded
friction reasons, MCP mode and state when applicable, the browser package (`chrome`, `firefox` or `safari`; Edge, Brave and Arc use the Chrome package), validated
browser language, Intl timezone, and `navigator.userAgent` (`$raw_user_agent`, bounded to 512 printable ASCII characters) when available,
extension version, schema version 6, `extension` surface, and a best-effort distribution label.
Event names describe the action (for example `dm_style_edit`, `dm_send_to_agent`, `dm_setting_change`, `dm_tab_switch`)
rather than the generic `dm_feature`; outcomes remain separate. Shortcut-eligible
actions (both in the panel and on the page, including `delete`, `duplicate`,
`undo`, `redo`, `inspect`, `annotate`, `screenshot`, `export`, `toggle-original`,
`motion_preview`, `tab_switch`, `tokens_open`, `layer_step`, `nudge`, and
`Alt+D` panel close) may include `used_shortcut` (`true` or `false`) and a
bounded action/target enum (for example `step_1` vs `shift_nudge`, `parent` vs
`child`, or the active tab name). High-frequency navigation/nudge events are
deduplicated once per action and input method per session. Style edits may
include an allow-listed CSS property name and a category such as typography,
spacing, layout, colour, border, effects, position or sizing. They never include
the CSS value. Settings updates (`dm_setting_change`) record only allow-listed
setting keys and discrete option enums (or a coarse `nudge_amount` bucket),
never custom overlay hex colours, free-text URLs or raw numbers. Text edits may say whether the edit was plain text or HTML. DOM
edits may name the action, such as delete, duplicate or reorder. Export events
may name the format and a bucketed change count (`0`, `1`, `2-5`, `6-20`,
`20+`). Failures may include an allow-listed error code and a page scheme such
as `https`, `localhost`, `file` or `chrome_internal`, never the page URL.
**When Design Mode cannot classify a failure (error code `unknown`), the event
may carry only the fixed diagnostic description `Unexpected operation failure`.**
A failure with a known error code carries no message. Runtime error text is never
copied into this field: not even a redacted fragment, first line or quoted text.
The existing bounded feature, outcome and error code provide diagnostic context.
Original error details remain local; analytics adds no error log or error-text storage.
When Send to Agent cannot run because setup is incomplete, the panel records the
reason as an allow-listed code (for example `cloud_token_missing` or
`local_server_offline`) and how the setup window was used: that it was shown,
which of a fixed list of steps was clicked, whether it was resolved or dismissed,
and how long that took, rounded to the second. These events never include the
token, whether you have one, a URL, a port, a command or a file path. Screens
where the panel cannot run, such as a page it cannot access or file access not
being enabled, are recorded as a reason code and the page scheme. Annotations
record only whether one was started, saved or cancelled and its kind. If events
were dropped by the rate limit, the next event carries a count of how many. Language is
bounded to 35 characters with no private-use subtags; timezone to 64 and validated
by Intl. Invalid/unavailable metadata is omitted.
`command_acknowledged` means only a command returned without a reported error,
including empty/no-op responses; it is not feature or agent completion. Screenshot
clipboard outcomes follow the actual clipboard promise. Download outcomes mean
only initiation or failure to initiate, never verified save-to-disk completion.
Distribution labels (`published_hint`, `unpublished_hint`, `fork`, `unknown`)
are unverified signals or distributor declarations, **not proof of an official
installation**. No extra browser permission is requested to classify installs.

There is **no autocapture, session replay, pageview tracking, remote SDK code,
feature-flag fetching, or exception reporting**. Events cannot include page URLs,
selectors, comments, text, edits, design/authentication tokens, screenshots,
runtime error text, stack traces, file paths,
MCP payloads, account IDs or extension IDs. To measure active users (DAU/WAU/MAU),
retention cohorts and feature funnels, the extension generates a random UUID on first use
and persists it in `chrome.storage.local` under `dm-analytics-distinct-id` as the PostHog
`distinct_id`. PostHog person profile processing (`$process_person_profile: true`) and
IP-based GeoIP enrichment (`$geoip_disable: false`) are enabled, associating the installation ID
with environment metadata (`browser`, `browser_vendor`, `version`, `distribution`, `language`,
`timezone`, `$raw_user_agent`) and IP-derived location. Cookies and referrers are omitted; redirects are rejected.

The sole sender is the background context. Events are best-effort, capped at 60
per minute per live background context and four in flight; there is no disk event queue,
retry, or beacon. Closing or restarting that context
can lose in-flight events and resets its in-memory rate limit. The release build has no
Settings off-switch. On Firefox 140 or later, sending requires the granted optional
`technicalAndInteraction` data-collection permission. An absent permission list,
denial or permission API failure sends nothing. Revocation stops the sender and
invalidates pending work; granting permission allows only new events, not replay.
Editing and clipboard export do not require analytics consent. Already received
requests cannot be recalled.

Firefox declares `locationInfo` as required data collection and
`technicalAndInteraction` as optional. That declaration covers analytics
metadata, not a new authorization to transmit page or MCP content. The minimum
supported Firefox desktop version is 140. Versions 139 and earlier cannot install
or run this release; existing settings are not reset.

No account, project, retention settings or billing plan is provisioned by this
code. This source does not verify the receiver's retention, deletion, region or
billing settings. See [analytics activation and verification](packages/extension/ANALYTICS.md).
The Agent CLI (`@designmode-app/cli`) emits no analytics.

### MCP server telemetry

When configured with `POSTHOG_PROJECT_TOKEN`, the Cloud MCP relay (`packages/mcp-cloud`)
and, by explicit opt-in only, the Local MCP server (`packages/mcp-local`) send
bounded MCP protocol telemetry (`$mcp_initialize`, `$mcp_tools_list`, and
`$mcp_tool_call`, including tool name, latency in milliseconds, success/error
status, client/model identifier when supplied by the MCP client or agent,
structural tool-intent summary — either the agent's brief `context` string or an
inferred description derived only from tool name, non-sensitive enum flags, and
item counts — and anonymous `distinct_id`: `tenantId` on Cloud or a random process
UUID on Local) to PostHog (`https://us.i.posthog.com`, project `629592`).
Tool parameters, tool response payloads, raw exception/error messages, page
URLs, selectors, CSS/DOM/text edits, comments, screenshots, and bearer tokens
are scrubbed before sending and are never transmitted. `@designmode-app/cli` does
not emit telemetry, and `mcp-local` makes zero analytics requests unless
`POSTHOG_PROJECT_TOKEN` is explicitly set in its environment. There is no remote
extension update channel beyond the standard Chrome Web Store / addons.mozilla.org
mechanisms.

## Agent CLI

The optional `@designmode-app/cli` executable (`designmode-app`) defaults to
Cloud. After you configure that mode's credential, `tools`, `schema`, `status`
and `call` contact `https://mcp.designmode.app/api/mcp`. Self-hosted sends those
requests to your explicitly configured `/api/mcp` endpoint. HTTPS is required
except for a relay on literal localhost / 127.0.0.1 / [::1]; redirects are not
followed. Requests carry the selected mode's bearer token, and tool calls/results
may include page edits, comments, screenshots and session metadata. Relay
retention and logging are as described above. Discovery/status also update
relay presence and credential last-seen metadata without verifying the browser.

CLI credentials come from mode-specific environment variables or an explicitly
selected user-owned 0600 JSON file (`DM_CONFIG`), never argv. The CLI does not
persist credentials or read a default credential file. Help/no-argument usage
reads no config and makes no network requests. Local mode reuses the existing
loopback bridge; its tool/schema discovery is offline. CLI stdout can contain
sensitive tool results; take care where you store it. No CLI telemetry is added.

## What the website (designmode.app) does

The marketing/docs site is a separate concern from the extension. The site:

- Uses Inter fetched at build time and self-hosted by Next.js; a
  visit to the deployed site does not request the font from Google Fonts.
- Loads **Google Analytics (gtag.js)** if the deployment sets the
  `NEXT_PUBLIC_GA_ID` environment variable. The upstream production deploy
  does so; forks and self-hosts opt in by setting their own ID. If unset, no
  analytics script is rendered.

When enabled, GA receives page views plus `cta_click`, `contact_click`, and
`outbound_click` events. CTA events include the store/browser label; contact
events include the clicked `mailto:` or `tel:` target; outbound events include
the destination URL and link text. We do not configure a custom user ID or
send extension edits or MCP payloads. A tracker blocker can stop the script;
the site degrades gracefully without it.

## Permissions explained

The extension requests:

- `activeTab`, `tabs` — open the side panel against your current tab and
  re-attach after navigations/reloads.
- `scripting` — inject the inspector script when you open the panel.
- `storage` — see the storage table above.
- `sidePanel` (Chrome) / `sidebar_action` (Firefox) — render the editor in the browser's side panel / sidebar.
- `<all_urls>` — so the editor works on any site you choose to inspect.
  The extension does nothing until you open the panel on a tab.

## Reporting concerns

If you find behavior that contradicts the above, please open an issue or
follow the disclosure process in [SECURITY.md](./SECURITY.md).
