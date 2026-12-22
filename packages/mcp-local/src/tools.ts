import { state, type StyleChange } from './state.js';
import {
  breakpointCommentSuffix,
  formatJsPropertyKey,
  formatStateLabel,
  groupStyleChanges,
  mediaQueryForBreakpoint,
  normalizeCssProperty,
  renderGroupedCssRules,
} from './style-export.js';
import { requestFromExtension, isExtensionConnected, sendToExtension } from './websocket-server.js';
import { stopFeedbackSession, waitForHandoff, type ToolExtra } from './feedback-session.js';

function reportLocalToolError(errorCode: string, reason: 'rejected' | 'unavailable' = 'unavailable') {
  try {
    sendToExtension({ type: 'LOCAL_MCP_TOOL_ERROR', errorCode, reason });
  } catch { /* non-fatal */ }
}

function classifyLocalExtensionError(e: any): string {
  const msg = String(e?.message || e || '').toLowerCase();
  if (/not connected/.test(msg)) return 'extension_disconnected';
  if (/timed out/.test(msg)) return 'agent_timeout';
  if (/reload the destination route/.test(msg)) return 'route_reload_required';
  if (/navigate to the requested route/.test(msg)) return 'route_not_ready';
  return 'unknown';
}

type ExportFormat = 'css' | 'tailwind' | 'scss' | 'jsx' | 'markdown' | 'prompt';

export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export type ToolResult = {
  content: ToolContent[];
  isError?: boolean;
};

export type { ToolExtra } from './feedback-session.js';
export type ToolDispatch = (name: string, args?: Record<string, unknown>, extra?: ToolExtra) => Promise<ToolResult>;

function renderCss(changes: StyleChange[]): string {
  return renderGroupedCssRules(changes).join('\n\n');
}

function renderScss(changes: StyleChange[]): string {
  return `// Design Mode SCSS export\n\n${renderCss(changes)}`;
}

function renderTailwind(changes: StyleChange[]): string {
  const cssToTw: Record<string, (v: string) => string> = {
    'display': v => ({ block: 'block', flex: 'flex', grid: 'grid', 'inline-block': 'inline-block', none: 'hidden' })[v] || '',
    'font-weight': v => ({ '400': 'font-normal', '500': 'font-medium', '600': 'font-semibold', '700': 'font-bold' })[v] || '',
    'text-align': v => ({ left: 'text-left', center: 'text-center', right: 'text-right' })[v] || '',
    'position': v => v,
    'overflow': v => `overflow-${v}`,
    'cursor': v => `cursor-${v}`,
  };
  const lines: string[] = [];
  for (const g of groupStyleChanges(changes)) {
    const bpPrefix = g.breakpoint === 'mobile'
      ? 'max-md:'
      : g.breakpoint === 'tablet'
        ? 'md:max-lg:'
        : '';
    const statePrefix = !g.state || g.state === '@starting'
      ? ''
      : `${g.state.replace(/^:/, '')}:`;
    const prefix = `${bpPrefix}${statePrefix}`;
    const classes: string[] = [];
    for (const [kebab, val] of g.props) {
      const mapper = cssToTw[kebab];
      const cls = mapper ? mapper(val) : '';
      classes.push(prefix + (cls || `[${kebab}:${val.replace(/\s+/g, '_')}]`));
    }
    const stateComment = g.state === '@starting' ? ' @starting-style' : g.state;
    const bpSuffix = breakpointCommentSuffix(g.breakpoint, g.viewportWidths);
    const media = mediaQueryForBreakpoint(g.breakpoint);
    const bpComment = bpSuffix && media ? ` (${bpSuffix} — ${media})` : '';
    lines.push(`/* ${g.selector}${stateComment}${bpComment} */\nclass="${classes.join(' ')}"`);
  }
  return lines.join('\n\n');
}

function renderJsx(changes: StyleChange[], counter = { index: 0, totalObjects: 0 }): string {
  const groups = groupStyleChanges(changes);
  const blocks: string[] = [];
  for (const g of groups) {
    const bpSuffix = breakpointCommentSuffix(g.breakpoint, g.viewportWidths);
    const media = mediaQueryForBreakpoint(g.breakpoint);
    if (g.state) {
      const decls = Array.from(g.props, ([k, v]) => `${formatJsPropertyKey(k)}: ${/^\d+(\.\d+)?$/.test(v) ? v : `'${v}'`}`).join(', ');
      const scope = [g.state === '@starting' ? '@starting-style' : g.state, bpSuffix && media ? `${bpSuffix} (${media})` : '']
        .filter(Boolean)
        .join(' · ');
      blocks.push(`// ${g.selector}${scope ? ` (${scope})` : ''} — needs a CSS rule / styled-component, not inline style:\n//   ${decls}`);
      continue;
    }
    counter.index += 1;
    const baseName = g.breakpoint === 'mobile'
      ? 'mobileStyles'
      : g.breakpoint === 'tablet'
        ? 'tabletStyles'
        : 'styles';
    const varName = counter.totalObjects <= 1 ? baseName : `${baseName}${counter.index}`;
    const entries = Array.from(g.props).map(([k, v]) => {
      const isNum = /^\d+(\.\d+)?$/.test(v);
      return `  ${formatJsPropertyKey(k)}: ${isNum ? v : `'${v}'`}`;
    }).join(',\n');
    const bpComment = bpSuffix && media ? ` — ${bpSuffix} (${media})` : '';
    blocks.push(`// ${g.selector}${bpComment}\nconst ${varName} = {\n${entries}\n};`);
  }
  return blocks.join('\n\n');
}

function renderPromptExport(): string {
  const styles = state.getStyleChanges();
  const texts = state.getTextChanges();
  const doms = state.getDomChanges();
  const comments = state.getComments();
  const report = state.getFullChangeReport() as {
    pageUrl?: string;
    pageTitle?: string;
    tokenChanges?: Array<{ cssVar: string; scopeSelector: string; oldValue: string; newValue: string }>;
  };

  const lines: string[] = [];
  const title = report.pageTitle && report.pageTitle !== 'unknown' ? report.pageTitle : 'Visual changes';
  lines.push(`# Visual changes — ${title}`);
  if (report.pageUrl && report.pageUrl !== 'unknown') lines.push(`<${report.pageUrl}>`);

  if (report.tokenChanges && report.tokenChanges.length > 0) {
    lines.push('', '## Tokens changed');
    for (const t of report.tokenChanges) {
      lines.push(`- \`${t.cssVar}\` (${t.scopeSelector || ':root'}): ${t.oldValue} → ${t.newValue}`);
    }
  }

  type Entry = { t: number; line: string };
  const entries: Entry[] = [];
  const bpTag = (item: { breakpoint?: string; viewportWidth?: number }) =>
    item.breakpoint && item.breakpoint !== 'desktop'
      ? ` _(${item.breakpoint}${typeof item.viewportWidth === 'number' ? ` · ${item.viewportWidth}px` : ''})_`
      : '';

  for (const c of styles) {
    const stateTag = c.state ? ` (${formatStateLabel(c.state)})` : '';
    entries.push({
      t: c.timestamp,
      line: `- [style] \`${c.selector}\`: ${normalizeCssProperty(c.property)} ${c.oldValue} → ${c.newValue}${stateTag}${bpTag(c)} (id: ${c.id})`,
    });
  }
  for (const c of texts) {
    const kind = c.attributeName ? `attr:${c.attributeName}` : 'text';
    entries.push({
      t: c.timestamp,
      line: `- [${kind}] \`${c.selector}\`: ${JSON.stringify(c.oldText)} → ${JSON.stringify(c.newText)}${bpTag(c)} (id: ${c.id})`,
    });
  }
  for (const c of doms) {
    entries.push({
      t: c.timestamp,
      line: `- [dom] \`${c.selector}\`: ${c.action}${bpTag(c)} (id: ${c.id})`,
    });
  }
  for (const c of comments) {
    const loc = c.region
      ? `region ${Math.round(c.region.w)}×${Math.round(c.region.h)} at (${Math.round(c.region.x)}, ${Math.round(c.region.y)})`
      : `\`${c.selector}\``;
    entries.push({
      t: c.timestamp,
      line: `- [comment${c.resolved ? ' · resolved' : ''}] ${loc}: ${c.text.trim()} (id: ${c.id})`,
    });
  }

  entries.sort((a, b) => a.t - b.t);
  if (entries.length > 0) {
    lines.push('', '## Ordered changes');
    for (const e of entries) lines.push(e.line);
  }
  return lines.join('\n');
}

function renderExport(format: ExportFormat): string {
  if (format === 'markdown' || format === 'prompt') {
    return renderPromptExport();
  }
  const routes = new Map<string, StyleChange[]>();
  for (const change of state.getStyleChanges()) {
    const route = change.routeKey ?? change.pageUrl ?? '';
    if (!routes.has(route)) routes.set(route, []);
    routes.get(route)!.push(change);
  }
  if (format === 'jsx') {
    let totalObjects = 0;
    for (const changes of routes.values()) {
      totalObjects += groupStyleChanges(changes).filter(g => !g.state).length;
    }
    const counter = { index: 0, totalObjects };
    return Array.from(routes, ([route, changes]) => {
      const label = route.replace(/\*\//g, '* /').replace(/[\r\n\u2028\u2029]/g, ' ');
      return `${route ? `/* Route: ${label} */\n` : ''}${renderJsx(changes, counter)}`;
    }).join('\n\n');
  }
  const render = { css: renderCss, tailwind: renderTailwind, scss: renderScss }[format];
  return Array.from(routes, ([route, changes]) => {
    const label = route.replace(/\*\//g, '* /').replace(/[\r\n\u2028\u2029]/g, ' ');
    return `${route ? `/* Route: ${label} */\n` : ''}${render(changes)}`;
  }).join('\n\n');
}

async function getChanges(): Promise<ToolResult> {
  return { content: [{ type: 'text', text: JSON.stringify(state.getFullChangeReport(), null, 2) }] };
}

async function applyChanges(args: Record<string, unknown>): Promise<ToolResult> {
  const changes = args.changes;
  if (!isExtensionConnected()) {
    return { content: [{ type: 'text', text: 'Error: Extension not connected.' }], isError: true };
  }
  try {
    const res = await requestFromExtension<{ ok?: boolean; totalProps?: number; totalEls?: number }>(
      'APPLY_CHANGES', { changes }
    );
    const totalProps = res?.totalProps ?? 0;
    const totalEls = res?.totalEls ?? 0;
    return { content: [{ type: 'text', text: `Applied ${totalProps} style change${totalProps === 1 ? '' : 's'} to ${totalEls} element${totalEls === 1 ? '' : 's'}.` }] };
  } catch (e: any) {
    reportLocalToolError(classifyLocalExtensionError(e), 'unavailable');
    return { content: [{ type: 'text', text: `Failed to apply changes: ${e?.message || e}` }], isError: true };
  }
}

async function setChangeStatus(args: Record<string, unknown>): Promise<ToolResult> {
  const status = args.status as 'todo' | 'in_progress' | 'resolved';
  const ids = args.ids as string[] | undefined;
  const count = state.setChangeStatus(status, ids);
  if (isExtensionConnected()) {
    try {
      const res = await requestFromExtension<{ ok?: boolean; count?: number }>(
        'SET_CHANGE_STATUS', { status, ids }
      );
      const applied = typeof res?.count === 'number' ? res.count : count;
      return { content: [{ type: 'text', text: `Marked ${applied} item${applied === 1 ? '' : 's'} as ${status}.` }] };
    } catch (e: any) {
      return { content: [{ type: 'text', text: `Status stored server-side, but the browser did not confirm: ${e?.message || e}` }], isError: true };
    }
  }
  return { content: [{ type: 'text', text: `Marked ${count} item${count === 1 ? '' : 's'} as ${status} (extension offline — panel will not reflect it until reconnect).` }] };
}

async function waitForHandoffTool(args: Record<string, unknown>, extra?: ToolExtra): Promise<ToolResult> {
  try {
    const result = await waitForHandoff(args, extra);
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  } catch (e: any) {
    return { content: [{ type: 'text', text: `Invalid wait_for_handoff arguments: ${e?.message || e}` }], isError: true };
  }
}

async function clearChanges(args: Record<string, unknown> = {}): Promise<ToolResult> {
  const ids = Array.isArray(args.ids)
    ? args.ids.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  if (ids.length > 0) {
    const serverCount = state.removeChanges(ids);
    if (!isExtensionConnected()) {
      return { content: [{ type: 'text', text: `Cleared ${serverCount} item${serverCount === 1 ? '' : 's'} from server state (extension offline — the page keeps its edits until it reconnects).` }] };
    }
    try {
      const res = await requestFromExtension<{ ok?: boolean; count?: number }>('CLEAR_CHANGES', { ids });
      const count = typeof res?.count === 'number' ? res.count : serverCount;
      return { content: [{ type: 'text', text: `Cleared ${count} item${count === 1 ? '' : 's'}.` }] };
    } catch (e: any) {
      return { content: [{ type: 'text', text: `Removed ${serverCount} item${serverCount === 1 ? '' : 's'} from server state, but the browser did not confirm the page clear: ${e?.message || e}` }], isError: true };
    }
  }
  stopFeedbackSession();
  state.clear();
  if (!isExtensionConnected()) {
    return { content: [{ type: 'text', text: 'Server state cleared. Extension offline — the page keeps its edits until it reconnects.' }] };
  }
  try {
    await requestFromExtension('CLEAR_CHANGES', {});
    return { content: [{ type: 'text', text: 'All changes cleared.' }] };
  } catch (e: any) {
    return { content: [{ type: 'text', text: `Server state cleared, but the browser did not confirm the page clear: ${e?.message || e}` }], isError: true };
  }
}

async function markCommentResolved(args: Record<string, unknown>): Promise<ToolResult> {
  const commentId = String(args.commentId ?? '');
  const resolved = args.resolved !== false;
  if (!isExtensionConnected()) {
    return { content: [{ type: 'text', text: 'Error: Extension not connected.' }], isError: true };
  }
  try {
    const res = await requestFromExtension<{ ok?: boolean }>('MARK_COMMENT_RESOLVED', { commentId, resolved });
    if (!res?.ok) {
      reportLocalToolError('comment_not_found', 'rejected');
      return { content: [{ type: 'text', text: `No comment found with id ${commentId}.` }], isError: true };
    }
    return { content: [{ type: 'text', text: `Comment ${commentId} marked ${resolved ? 'resolved' : 'open'}.` }] };
  } catch (e: any) {
    reportLocalToolError(classifyLocalExtensionError(e), 'unavailable');
    return { content: [{ type: 'text', text: `Failed to update comment: ${e?.message || e}` }], isError: true };
  }
}

async function getSessionSummary(): Promise<ToolResult> {
  const sessions = state.listSessions();
  const handoff = state.getHandoff();
  const summary = {
    extensionConnected: isExtensionConnected(),
    activeSessions: sessions.length,
    sessions: sessions.map(s => ({
      id: s.id,
      pageUrl: s.pageUrl,
      pageTitle: s.pageTitle,
      startedAt: new Date(s.startedAt).toISOString(),
      lastActivity: new Date(s.lastActivity).toISOString(),
    })),
    totalStyleChanges: state.getStyleChanges().length,
    totalTextChanges: state.getTextChanges().length,
    totalDomChanges: state.getDomChanges().length,
    totalComments: state.getComments().length,
    pendingHandoff: handoff ? { ...handoff, requestedAt: new Date(handoff.requestedAt).toISOString() } : null,
  };
  return { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }] };
}

async function exportChanges(args: Record<string, unknown>): Promise<ToolResult> {
  const format = args.format as ExportFormat;
  if (format === 'markdown' || format === 'prompt') {
    const report = state.getFullChangeReport() as { tokenChanges?: unknown[] };
    const total = state.getStyleChanges().length + state.getTextChanges().length + state.getDomChanges().length + state.getComments().length + (report.tokenChanges?.length || 0);
    if (total === 0) return { content: [{ type: 'text', text: 'No changes to export.' }] };
    return { content: [{ type: 'text', text: renderExport(format) }] };
  }
  const changes = state.getStyleChanges();
  if (changes.length === 0) {
    return { content: [{ type: 'text', text: 'No changes to export.' }] };
  }
  return { content: [{ type: 'text', text: renderExport(format) }] };
}

async function getScreenshot(args: Record<string, unknown>): Promise<ToolResult> {
  const selector = args.selector as string | undefined;
  const elementId = args.elementId as string | undefined;
  const commentId = args.commentId as string | undefined;
  if (!isExtensionConnected()) {
    return { content: [{ type: 'text', text: 'Error: Extension not connected.' }], isError: true };
  }
  try {
    const payload = await requestFromExtension<{
      dataUrl?: string;
      error?: string;
      errorCode?: string;
      candidates?: Array<{ path: string; label: string }>;
    }>('CAPTURE_SCREENSHOT', { selector, elementId, commentId });
    if (payload?.error || !payload?.dataUrl) {
      const code = payload?.errorCode || (payload?.candidates?.length ? 'selector_ambiguous' : 'screenshot_capture_failed');
      reportLocalToolError(code, 'rejected');
      let text = `Screenshot failed: ${payload?.error || 'no data returned'}`;
      if (payload?.candidates && payload.candidates.length > 0) {
        text += '\n\nCandidate paths (pick one and call get_screenshot again):';
        for (const c of payload.candidates) {
          text += `\n  - ${c.path}    (${c.label})`;
        }
      }
      return { content: [{ type: 'text', text }], isError: true };
    }
    const m = payload.dataUrl.match(/^data:(image\/[a-z+]+);base64,(.+)$/);
    if (!m) {
      return {
        content: [{ type: 'text', text: 'Screenshot returned an unexpected data URL format.' }],
        isError: true,
      };
    }
    const [, mimeType, base64] = m;
    const target = commentId ? `comment ${commentId}` : elementId ? `element ${elementId}` : selector ? `selector ${selector}` : 'viewport';
    return {
      content: [
        { type: 'text', text: `Captured screenshot of ${target}.` },
        { type: 'image', data: base64, mimeType },
      ],
    };
  } catch (e: any) {
    reportLocalToolError(classifyLocalExtensionError(e), 'unavailable');
    return {
      content: [{ type: 'text', text: `Screenshot failed: ${e?.message || String(e)}` }],
      isError: true,
    };
  }
}

export async function executeLocalTool(
  name: string,
  args: Record<string, unknown> = {},
  extra?: ToolExtra,
): Promise<ToolResult> {
  switch (name) {
    case 'get_changes': return getChanges();
    case 'apply_changes': return applyChanges(args);
    case 'set_change_status': return setChangeStatus(args);
    case 'clear_changes': return clearChanges(args);
    case 'mark_comment_resolved': return markCommentResolved(args);
    case 'get_session_summary': return getSessionSummary();
    case 'export_changes': return exportChanges(args);
    case 'get_screenshot': return getScreenshot(args);
    case 'wait_for_handoff': return waitForHandoffTool(args, extra);
    default:
      return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
  }
}
