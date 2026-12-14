// ============================================================
// Design Mode — agent workflow command
// ============================================================
//
// Single source of truth for the `/design-mode` slash-command / workflow
// file we hand to coding agents. The body is tool-agnostic (it drives the
// live MCP tools, not files), so the same text works for Claude Code,
// Cursor, Codex, and Windsurf — only the install path differs.

export const AGENT_COMMAND_MARKDOWN = `---
description: Apply the user's Design Mode edits and resolve their comments
---

# Design Mode

Turn the visual edits and comments the user made in the Design Mode browser
extension into real code changes. Design Mode exposes these over its MCP
server — drive them live; do not look for task files on disk.

## Tools (Design Mode MCP server)
Eight common tools run across Cloud, Local and Self-hosted:
- \`get_session_summary\` — health check; confirm the extension is connected.
- \`get_changes\` — design-token / style / text / DOM changes plus pinned
  comments. The \`items\` array gives every entry a stable \`id\` for status
  updates. Each comment has an \`id\`, a \`selector\`, and — for region
  comments — a \`region\` box (\`{x, y, w, h}\` in document pixels) instead of an
  element. \`tokenChanges\` lists CSS custom properties the user redefined,
  each with the \`scopeSelector\` it's declared on. A \`handoff\` field means
  the user explicitly pressed "Send to Agent".
- \`get_screenshot\` — capture the viewport, or pass a unique returned
  \`selector\`, \`elementId\`, or \`commentId\` (\`commentId\` crops the comment's
  element or region; there is no raw region box argument).
- \`export_changes\` — emit tracked edits as \`css\`, \`tailwind\`, \`scss\`, \`jsx\`,
  \`markdown\`, or \`prompt\` (ordered session handoff).
- \`apply_changes\` — push a CSS tweak back to the live page for preview.
- \`set_change_status\` — flip explicit change \`ids\` to \`todo\`, \`in_progress\`,
  or \`resolved\`; the user's Changes tab updates live.
- \`mark_comment_resolved\` — mark a comment done or reopen it (\`commentId\` and
  \`resolved: true | false\`).
- \`clear_changes\` — clear and revert specific tracked change/comment \`ids\`, or
  omit \`ids\` to clear the entire current session (ask before clearing all).
- \`wait_for_handoff\` — Local MCP only. Opt-in bounded wait (max 20s) for the
  next user "Send to Agent" round. First call passes \`pageUrl\` and omits
  \`sessionId\` to opt in; resume only with the returned \`sessionId\` and
  \`after\` cursor. JSON \`status\` is \`waiting\` | \`feedback\` | \`stopped\` |
  \`busy\`. On \`feedback\`, \`report\` is an immutable snapshot — implement those
  ids only. Cloud and Self-hosted keep one-shot Send.

## Workflow
1. Call \`get_session_summary({})\`. If the extension isn't connected, ask the
   user to open the Design Mode side panel, then stop.
2. Confirm whether the user wants one pass or live feedback rounds (Local
   \`wait_for_handoff\` only). For one pass, call \`get_changes({})\` once. Build
   a task list from unresolved token/style/text/DOM changes and comments;
   skip already-resolved items.
3. For each approved item:
   - Call \`set_change_status\` with \`{ status: 'in_progress', ids: [id] }\`
     so the user sees a WIP badge on the row you're working.
   - Map the \`selector\` (and any detected component/source hint) to its
     source in the codebase. Reference files as \`path:line\`.
   - For a comment, read its \`text\`; for a region comment, call
     \`get_screenshot\` with \`{ commentId: id }\` first so you can see the area.
   - For a \`tokenChanges\` entry, find where that token is defined in the
     codebase (SCSS variable, theme file, Tailwind \`@theme\` block, or the
     CSS rule matching its \`scopeSelector\`) and change the definition —
     never inline the new value on components.
   - Implement the change. Prefer existing design tokens / CSS variables and
     \`rem\` over hardcoded \`px\`. A style change whose \`newValue\` is
     \`var(--x)\` (such as from Design Mode's inline \`◆\`/\`◇\` token picker)
     means the element should reference that token, not the literal it
     resolves to. Match the surrounding code's conventions.
   - Once verified, call \`set_change_status\` with \`{ status: 'resolved',
     ids: [id] }\` — the row gets struck through in the user's Changes tab.
     For a comment, call \`mark_comment_resolved\` with
     \`{ commentId: id, resolved: true }\` instead. Never auto-resolve edits
     that were not in the approved snapshot; pass explicit \`ids\` only, and do
     not call \`clear_changes\` as automatic cleanup.
4. Only if the user chose live rounds, call \`wait_for_handoff\` with the
   same \`sessionId\` and \`after\` set to the last consumed cursor (timeout
   <= 20s). Repeat:
   - \`waiting\` — poll again; do not invent work.
   - \`feedback\` — implement that snapshot's ids, then wait again.
   - \`stopped\` — the user ended the live session; summarise and stop.
   - \`busy\` — another session owns the page; stop.
   If the tool errors, is missing, or the client is Cloud / Self-hosted, skip
   this loop.
5. Summarise what you changed, verification checks run, and which items were
   resolved.

## Processing modes (ask the user if unspecified)
- **step** — one item at a time; confirm with the user between each.
- **batch** — group related items; one confirmation per group.
- **yolo** — apply everything approved autonomously (use with care).`;

export interface AgentTool {
  key: 'claude' | 'cursor' | 'codex' | 'opencode' | 'windsurf';
  label: string;
  path: string;
}

// Where each tool expects the command file. Copy the body, save it here.
export const AGENT_TOOLS: AgentTool[] = [
  { key: 'claude', label: 'Claude Code', path: '.claude/commands/design-mode.md' },
  { key: 'cursor', label: 'Cursor', path: '.cursor/commands/design-mode.md' },
  { key: 'codex', label: 'Codex', path: '.codex/prompts/design-mode.md' },
  { key: 'opencode', label: 'OpenCode', path: '.opencode/commands/design-mode.md' },
  { key: 'windsurf', label: 'Windsurf', path: '.windsurf/workflows/design-mode.md' },
];
