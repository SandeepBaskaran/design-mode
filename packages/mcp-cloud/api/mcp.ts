// ============================================================
// POST /api/mcp
// Streamable HTTP MCP transport. Mirrors the tools from
// packages/mcp-local/src/mcp-server.ts but routes every call through
// the per-tenant Redis bus to the extension and awaits its reply.
//
// We implement a minimal JSON-RPC 2.0 handler covering the methods
// hosted MCP clients (Claude Desktop, Cursor) actually use against
// us — `initialize`, `tools/list`, `tools/call`. More methods can
// be wired through the official SDK later; this is intentionally
// small to keep the relay surface auditable.
// ============================================================

import {
  decodeSessionId,
  encodeSessionId,
  getMoreToolsResult,
  newSessionId,
  PostHogMCP,
} from '@posthog/mcp';
import { authenticate, bearerFromHeaders } from '../lib/auth.js';
import {
  classifyCloudToolError,
  classifyUserAgentHarness,
  extractFallbackModelFromMeta,
  inferMcpToolIntent,
  MCP_CAPTURE_MODEL_DESCRIPTION,
  MCP_SERVER_INSTRUCTIONS,
  MCP_SERVER_NAME,
  sanitizeRpcMethod,
  scrubMcpEvent,
} from '../lib/analytics.js';
import {
  awaitResponse,
  clearTenantSnapshot,
  getSessionClientInfo,
  getTenantSnapshot,
  publishInbound,
  RelayAckTimeoutError,
  saveSessionClientInfo,
  saveTenantSnapshot,
  type SessionClientInfo,
} from '../lib/store.js';
import { logEvent } from '../lib/log.js';
import { bumpPresence, clearExtensionPresence, getExtensionPresenceState } from '../lib/presence.js';
import { consumeQuota, consumeBurst, BURST_LIMIT, BURST_WINDOW_S } from '../lib/quota.js';
import { corsHeaders, preflight, withCors } from '../lib/cors.js';
import { randomBytes } from 'node:crypto';

export const config = { runtime: 'nodejs' };

const POSTHOG_HOST = 'https://us.i.posthog.com';
const posthogToken = process.env.POSTHOG_PROJECT_TOKEN?.trim();

const posthog = posthogToken
  ? new PostHogMCP(posthogToken, {
      host: POSTHOG_HOST,
      captureModel: { description: MCP_CAPTURE_MODEL_DESCRIPTION },
      beforeSend: (event) => scrubMcpEvent(event),
    })
  : null;

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === 'authorization' || lower === 'cookie') return;
    out[lower] = value;
  });
  return out;
}

function extractFirstText(result: { content?: unknown[] } | null | undefined): string {
  return Array.isArray(result?.content) && result.content[0] && typeof (result.content[0] as any).text === 'string'
    ? (result.content[0] as any).text
    : '';
}

const TOOL_TIMEOUT_MS = 12_000;
const ACK_TIMEOUT_MS = 2_500;
const OFFLINE_GRACE_MS = 400;
const PROTOCOL_VERSION = '2024-11-05';
// Client probes that intentionally test unimplemented optional capabilities
// should return JSON-RPC -32601 without inflating protocol error dashboards.
const SILENT_UNSUPPORTED_METHODS = new Set(['server/discover']);
// Keep in sync with APP_VERSION in packages/shared/src/constants.ts.
const SERVER_VERSION = '3.4.0';
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9._:-]{4,512}$/;

function resolveClientInfoFallback(sessionId: string | undefined): SessionClientInfo | null {
  if (!sessionId) return null;
  try {
    const decoded = decodeSessionId(sessionId);
    if (decoded?.clientName) {
      return decoded.clientVersion
        ? { name: decoded.clientName, version: decoded.clientVersion }
        : { name: decoded.clientName };
    }
  } catch { /* plain non-PostHog session IDs are valid */ }
  return null;
}

function captureProtocolError(opts: {
  errorCode: 'auth_missing_token' | 'auth_invalid_token' | 'json_parse_error' | 'http_method_not_allowed' | 'rpc_method_not_found';
  httpStatus: number;
  distinctId?: string;
  rpcMethod?: string;
  clientUserAgent?: string;
  sessionId?: string;
  durationMs: number;
}) {
  if (!posthog) return;
  posthog.capture({
    distinctId: opts.distinctId || 'anonymous',
    event: 'dm_mcp_protocol_error',
    properties: {
      error_code: opts.errorCode,
      http_status: opts.httpStatus,
      ...(opts.rpcMethod ? { rpc_method: opts.rpcMethod } : {}),
      client_harness: classifyUserAgentHarness(opts.clientUserAgent),
      ...(opts.sessionId ? { $session_id: opts.sessionId } : {}),
      duration_ms: opts.durationMs,
      $mcp_server_name: MCP_SERVER_NAME,
      $mcp_server_version: SERVER_VERSION,
    },
  });
}

function buildServerProperties(
  cachedClientInfo?: SessionClientInfo | null,
  extra?: Record<string, string | number | boolean | undefined>,
): Record<string, string | number | boolean> {
  const props: Record<string, string | number | boolean> = {
    $mcp_server_name: MCP_SERVER_NAME,
    $mcp_server_version: SERVER_VERSION,
    ...(cachedClientInfo?.name ? { $mcp_client_name: cachedClientInfo.name } : {}),
    ...(cachedClientInfo?.version ? { $mcp_client_version: cachedClientInfo.version } : {}),
  };
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined) props[k] = v;
    }
  }
  return props;
}

function recordCloudToolCall(opts: {
  toolName: string;
  toolDescription?: string;
  rawArgs: unknown;
  prepared: ReturnType<PostHogMCP['prepareToolCall']>;
  finalized: ReturnType<PostHogMCP['prepareToolResult']>;
  requestMeta: any;
  started: number;
  isError: boolean;
  errorType?: string;
  errorSubcode?: string;
  wasExtensionOnline?: boolean;
  usedCachedSnapshot?: boolean;
  relayWaitMs?: number;
  distinctId: string;
  protocolVersion?: string;
  clientUserAgent?: string;
  vendorClient?: string;
  cachedClientInfo?: SessionClientInfo | null;
}) {
  if (!posthog || !opts.toolName) return;
  const inferredIntent = opts.prepared.intent
    ? undefined
    : inferMcpToolIntent(opts.toolName, opts.prepared.args ?? opts.rawArgs);
  const metaModel = opts.prepared.llmModel ? undefined : extractFallbackModelFromMeta(opts.requestMeta);
  posthog.captureToolCall({
    toolName: opts.toolName,
    toolDescription: opts.toolDescription,
    intent: opts.prepared.intent ?? inferredIntent,
    intentSource: opts.prepared.intent ? opts.prepared.intentSource : (inferredIntent ? 'inferred' : undefined),
    llmModel: opts.prepared.llmModel ?? metaModel,
    llmModelSource: opts.prepared.llmModel ? opts.prepared.llmModelSource : (metaModel ? 'client_metadata' : undefined),
    requestMeta: opts.requestMeta,
    durationMs: Date.now() - opts.started,
    isError: opts.isError,
    errorType: opts.errorType,
    distinctId: opts.distinctId,
    sessionId: opts.finalized.sessionId,
    sessionSource: opts.finalized.sessionSource,
    conversationId: opts.finalized.conversationId,
    protocolVersion: opts.protocolVersion,
    clientUserAgent: opts.clientUserAgent,
    vendorClient: opts.vendorClient,
    properties: buildServerProperties(opts.cachedClientInfo, {
      $mcp_error_subcode: opts.isError ? opts.errorSubcode : undefined,
      was_extension_online: opts.wasExtensionOnline,
      used_cached_snapshot: opts.usedCachedSnapshot,
      relay_wait_ms: opts.relayWaitMs,
    }),
  });
}

interface ToolDef {
  name: string;
  description: string;
  inputSchema: object;
  // Maps the agent's tools/call into a relay message + an extractor that
  // turns the extension's reply into MCP `content` blocks.
  buildRequest: (args: any) => { type: string; payload: any };
  toContent: (reply: any, args: any) => Array<{ type: 'text' | 'image'; text?: string; data?: string; mimeType?: string }>;
}

const TOOLS: ToolDef[] = [
  {
    name: 'get_changes',
    description: 'Read everything the user has edited in this session: design-token changes, style changes, text changes, DOM changes, and pinned comments, plus a ready-to-paste CSS block. `tokenChanges` lists CSS custom properties the user redefined, each with the `scopeSelector` it is declared on and its design system — change those at their source definition in the codebase (see `tokenGuidance`), not on individual components.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    buildRequest: () => ({ type: 'CLOUD_GET_CHANGES', payload: {} }),
    toContent: (reply) => [{ type: 'text', text: JSON.stringify(reply ?? {}, null, 2) }],
  },
  {
    name: 'apply_changes',
    description: 'Push CSS changes back to the browser for live preview on one route. Pass its exact routeKey from get_changes and an array of element changes. Navigate to that route first; inactive routes are not mutated.',
    inputSchema: {
      type: 'object',
      properties: {
        routeKey: { type: 'string', description: 'Exact routeKey from get_changes for the route being edited' },
        changes: {
          type: 'array',
          description: 'Array of element changes (single edit = single-element array)',
          items: {
            type: 'object',
            properties: {
              elementId: { type: 'string' },
              styles: { type: 'object', additionalProperties: { type: 'string' } },
            },
            required: ['elementId', 'styles'],
          },
        },
      },
      required: ['routeKey', 'changes'],
    },
    buildRequest: (args) => {
      if (typeof args.routeKey !== 'string' || !args.routeKey.trim()) throw new Error('routeKey from get_changes is required');
      const url = new URL(args.routeKey);
      if (!['http:', 'https:', 'file:'].includes(url.protocol)) throw new Error('Unsupported routeKey protocol');
      return { type: 'CLOUD_APPLY_CHANGES', payload: { routeKey: args.routeKey, changes: args.changes } };
    },
    toContent: (reply, args) => {
      const totalProps = (args.changes || []).reduce((n: number, c: any) => n + Object.keys(c.styles || {}).length, 0);
      const count = (args.changes || []).length;
      const text = reply?.error
        ? `Error: ${reply.error}`
        : `Applied ${totalProps} style change${totalProps === 1 ? '' : 's'} to ${count} element${count === 1 ? '' : 's'}.`;
      return [{ type: 'text', text }];
    },
  },
  {
    name: 'clear_changes',
    description: 'Clear tracked changes and comments for the current session (reverts edits and removes comment pins). Pass `ids` from get_changes to clear specific addressed items, or omit `ids` to clear everything.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Optional change or comment ids from get_changes. Omit to clear all items.' },
      },
      additionalProperties: false,
    },
    buildRequest: (args) => {
      const ids = Array.isArray(args?.ids)
        ? args.ids.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
        : [];
      return { type: 'CLOUD_CLEAR_CHANGES', payload: ids.length > 0 ? { ids } : {} };
    },
    toContent: (reply, args) => {
      if (Array.isArray(args?.ids) && args.ids.length > 0) {
        const n = typeof reply?.count === 'number' ? reply.count : args.ids.length;
        return [{ type: 'text', text: `Cleared ${n} item${n === 1 ? '' : 's'}.` }];
      }
      return [{ type: 'text', text: 'All changes cleared.' }];
    },
  },
  {
    name: 'mark_comment_resolved',
    description: 'Mark a pinned comment resolved (done) or reopen it. Pass the comment `id` from get_changes output. Call this after implementing what the comment asked for so the user sees the loop close in the Changes tab.',
    inputSchema: {
      type: 'object',
      properties: {
        commentId: { type: 'string', description: 'Comment id from get_changes (the `id` field)' },
        resolved: { type: 'boolean', description: 'true = resolve/done, false = reopen' },
      },
      required: ['commentId'],
    },
    buildRequest: (args) => {
      if (typeof args.commentId !== 'string' || !args.commentId.trim()) {
        throw new Error('commentId from get_changes is required');
      }
      return { type: 'CLOUD_MARK_COMMENT_RESOLVED', payload: { commentId: args.commentId, resolved: args.resolved !== false } };
    },
    toContent: (reply, args) => {
      const text = reply?.ok
        ? `Comment ${args.commentId} marked ${args.resolved === false ? 'open' : 'resolved'}.`
        : (typeof reply?.error === 'string' && reply.error ? reply.error : `No comment found with id ${args.commentId}.`);
      return [{ type: 'text', text }];
    },
  },
  {
    name: 'get_session_summary',
    description: 'Connection status, active sessions, and counts. Quick health check.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    buildRequest: () => ({ type: 'CLOUD_GET_SESSION_SUMMARY', payload: {} }),
    toContent: (reply) => [{ type: 'text', text: JSON.stringify(reply ?? {}, null, 2) }],
  },
  {
    name: 'export_changes',
    description: "Emit the user's tracked edits in your preferred format: plain CSS, Tailwind utility classes, nested SCSS, camelCase JSX inline-style objects, or an ordered Markdown/prompt summary (`markdown` / `prompt`).",
    inputSchema: {
      type: 'object',
      properties: { format: { type: 'string', enum: ['css', 'tailwind', 'scss', 'jsx', 'markdown', 'prompt'] } },
      required: ['format'],
    },
    buildRequest: (args) => ({ type: 'CLOUD_EXPORT_CHANGES', payload: { format: args.format } }),
    toContent: (reply) => [{ type: 'text', text: typeof reply?.text === 'string' ? reply.text : 'No changes to export.' }],
  },
  {
    name: 'set_change_status',
    description: "Update the status of tracked changes/comments as you work: 'in_progress' when you start implementing them in code, 'resolved' once shipped, or 'todo' to reset. Pass the `id`s from get_changes; omit `ids` to apply to everything. Resolved items dim in the user's Changes tab so they can see what you've handled.",
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['todo', 'in_progress', 'resolved'] },
        ids: { type: 'array', items: { type: 'string' }, description: 'Change or comment ids from get_changes. Omit to apply to all tracked items.' },
      },
      required: ['status'],
    },
    buildRequest: (args) => ({ type: 'CLOUD_SET_CHANGE_STATUS', payload: { status: args.status, ids: args.ids } }),
    toContent: (reply, args) => {
      if (reply?.error) return [{ type: 'text', text: `Error: ${reply.error}` }];
      const n = typeof reply?.count === 'number' ? reply.count : (args.ids?.length ?? 0);
      return [{ type: 'text', text: `Marked ${n} item${n === 1 ? '' : 's'} as ${args.status}.` }];
    },
  },
  {
    name: 'get_screenshot',
    description: 'Capture a PNG screenshot of the inspected browser tab (the inspected tab must be active in its browser window). Pass a unique selector or an elementId to crop, a commentId from get_changes to crop to that comment\'s region/element, or omit all for the viewport.',
    inputSchema: {
      type: 'object',
      properties: {
        selector: { type: 'string' },
        elementId: { type: 'string' },
        commentId: { type: 'string' },
      },
      additionalProperties: false,
    },
    buildRequest: (args) => ({ type: 'CAPTURE_SCREENSHOT', payload: { selector: args.selector, elementId: args.elementId, commentId: args.commentId } }),
    toContent: (reply, args) => {
      if (reply?.error || !reply?.dataUrl) {
        let text = `Screenshot failed: ${reply?.error || 'no data returned'}`;
        if (Array.isArray(reply?.candidates) && reply.candidates.length) {
          text += '\n\nCandidate paths (pick one and call get_screenshot again):';
          for (const c of reply.candidates) text += `\n  - ${c.path}    (${c.label})`;
        }
        return [{ type: 'text', text }];
      }
      const m = reply.dataUrl.match(/^data:(image\/[a-z+]+);base64,(.+)$/);
      if (!m) return [{ type: 'text', text: 'Screenshot returned an unexpected data URL format.' }];
      const target = args.commentId ? `comment ${args.commentId}` : args.elementId ? `element ${args.elementId}` : args.selector ? `selector ${args.selector}` : 'viewport';
      return [
        { type: 'text', text: `Captured screenshot of ${target}.` },
        { type: 'image', data: m[2], mimeType: m[1] },
      ];
    },
  },
];

function rpcResult(id: any, result: any) {
  return { jsonrpc: '2.0', id, result };
}
function rpcError(id: any, code: number, message: string, data?: any) {
  return { jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } };
}

function buildOfflineSessionSummary(snapshot: { cachedAt: string; changes?: any; handoff?: any; summary?: any } | null) {
  const cachedChanges = snapshot?.changes;
  const cachedSummary = snapshot?.summary;
  const styleChanges = Array.isArray(cachedChanges?.styleChanges)
    ? cachedChanges.styleChanges.length
    : (typeof cachedSummary?.totalStyleChanges === 'number' ? cachedSummary.totalStyleChanges : 0);
  const textChanges = Array.isArray(cachedChanges?.textChanges)
    ? cachedChanges.textChanges.length
    : (typeof cachedSummary?.totalTextChanges === 'number' ? cachedSummary.totalTextChanges : 0);
  const domChanges = Array.isArray(cachedChanges?.domChanges)
    ? cachedChanges.domChanges.length
    : (typeof cachedSummary?.totalDomChanges === 'number' ? cachedSummary.totalDomChanges : 0);
  const comments = Array.isArray(cachedChanges?.comments)
    ? cachedChanges.comments.length
    : (typeof cachedSummary?.totalComments === 'number' ? cachedSummary.totalComments : 0);
  const pageUrl = cachedChanges?.pageUrl || cachedSummary?.sessions?.[0]?.pageUrl;
  const pageTitle = cachedChanges?.pageTitle || cachedSummary?.sessions?.[0]?.pageTitle || '';
  return {
    extensionConnected: false,
    browserOnline: false,
    activeSessions: 0,
    sessions: pageUrl
      ? [{
          id: 'cached',
          pageUrl,
          pageTitle,
          lastActivity: snapshot?.cachedAt || new Date().toISOString(),
        }]
      : [],
    totalStyleChanges: styleChanges,
    totalTextChanges: textChanges,
    totalDomChanges: domChanges,
    totalComments: comments,
    pendingHandoff: snapshot?.handoff ?? cachedChanges?.handoff ?? cachedSummary?.pendingHandoff ?? null,
    ...(snapshot ? { cached: true, cachedAt: snapshot.cachedAt } : {}),
    message: 'Browser side panel is currently offline. Open the Design Mode side panel for live inspection.',
  };
}

interface ToolCallMeta {
  wasExtensionOnline: boolean;
  timedOut: boolean;
  usedCachedSnapshot: boolean;
  relayWaitMs: number;
  relayErrorCode?: string;
}

async function handleToolCall(tenantId: string, name: string, args: any, metaOut?: ToolCallMeta): Promise<any> {
  const tool = TOOLS.find(t => t.name === name);
  if (!tool) {
    return { content: [{ type: 'text', text: `Unknown tool '${name}'.` }], isError: true };
  }
  const requestId = `req-${Date.now()}-${randomBytes(3).toString('hex')}`;
  let built;
  try { built = tool.buildRequest(args || {}); }
  catch (error) {
    return { content: [{ type: 'text', text: `Invalid tool arguments: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
  }
  const presence = await getExtensionPresenceState(tenantId).catch(() => 'offline' as const);
  const isOnline = presence !== 'offline';
  const timeoutMs = isOnline ? TOOL_TIMEOUT_MS : OFFLINE_GRACE_MS;
  const relayStarted = Date.now();
  if (metaOut) metaOut.wasExtensionOnline = isOnline;
  await publishInbound(tenantId, { type: built.type, requestId, payload: built.payload });
  try {
    const reply = await awaitResponse(
      tenantId,
      requestId,
      timeoutMs,
      presence === 'online_ack' ? { ackTimeoutMs: ACK_TIMEOUT_MS } : undefined,
    );
    if (metaOut) metaOut.relayWaitMs = Date.now() - relayStarted;
    const error = reply.payload?.error;
    if (error) {
      if (metaOut && typeof reply.payload?.errorCode === 'string') {
        metaOut.relayErrorCode = reply.payload.errorCode;
      }
      return {
        content: name === 'get_screenshot'
          ? tool.toContent(reply.payload, args || {})
          : [{ type: 'text', text: `Browser error: ${String(error)}` }],
        isError: true,
      };
    }
    if (name === 'mark_comment_resolved' && reply.payload?.ok === false) {
      if (metaOut) {
        metaOut.relayErrorCode = typeof reply.payload?.errorCode === 'string'
          ? reply.payload.errorCode
          : 'comment_not_found';
      }
      return { content: tool.toContent(reply.payload, args || {}), isError: true };
    }
    if (name === 'get_changes' && reply.payload && typeof reply.payload === 'object') {
      await saveTenantSnapshot(tenantId, { changes: reply.payload });
    } else if (name === 'get_session_summary' && reply.payload && typeof reply.payload === 'object') {
      await saveTenantSnapshot(tenantId, { summary: reply.payload });
    } else if (name === 'clear_changes' && (!Array.isArray(args?.ids) || args.ids.length === 0)) {
      await clearTenantSnapshot(tenantId);
    }
    return { content: tool.toContent(reply.payload, args || {}) };
  } catch (err) {
    const ackTimedOut = err instanceof RelayAckTimeoutError;
    if (ackTimedOut) {
      await clearExtensionPresence(tenantId).catch(() => {});
    }
    const effectiveOnline = ackTimedOut ? false : isOnline;
    if (metaOut) {
      metaOut.wasExtensionOnline = effectiveOnline;
      metaOut.relayWaitMs = Date.now() - relayStarted;
      metaOut.timedOut = true;
      if (ackTimedOut) metaOut.relayErrorCode = 'extension_disconnected';
    }
    if (name === 'get_session_summary') {
      const snapshot = await getTenantSnapshot(tenantId);
      if (metaOut) metaOut.usedCachedSnapshot = Boolean(snapshot);
      return {
        content: tool.toContent(buildOfflineSessionSummary(snapshot), args || {}),
      };
    }
    if (name === 'get_changes') {
      const snapshot = await getTenantSnapshot(tenantId);
      if (snapshot?.changes && typeof snapshot.changes === 'object') {
        if (metaOut) metaOut.usedCachedSnapshot = true;
        const cachedPayload = {
          ...snapshot.changes,
          ...(snapshot.handoff && !snapshot.changes.handoff ? { handoff: snapshot.handoff } : {}),
          extensionConnected: false,
          cached: true,
          cachedAt: snapshot.cachedAt,
        };
        return { content: tool.toContent(cachedPayload, args || {}) };
      }
      if (!effectiveOnline) {
        const pageUrl = snapshot?.summary?.sessions?.[0]?.pageUrl ?? null;
        return {
          content: tool.toContent({
            pageUrl,
            styleChanges: [],
            textChanges: [],
            domChanges: [],
            comments: [],
            items: [],
            extensionConnected: false,
            browserOnline: false,
            cached: false,
            message: 'Browser side panel is currently offline and has no cached edits yet. Open the Design Mode side panel to inspect and stage changes.',
          }, args || {}),
        };
      }
    }
    return {
      content: [{
        type: 'text',
        text: effectiveOnline
          ? 'Extension timed out before replying. Keep the inspected browser tab active with the Design Mode side panel open and retry.'
          : 'Browser offline. Open the Design Mode side panel and try again.',
      }],
      isError: true,
    };
  }
}

async function handle(req: Request): Promise<Response> {
  const started = Date.now();
  const clientUserAgent = req.headers.get('user-agent') || undefined;
  let row;
  try { row = await authenticate(req); }
  catch (resp) {
    if (posthog) {
      captureProtocolError({
        errorCode: bearerFromHeaders(req.headers) ? 'auth_invalid_token' : 'auth_missing_token',
        httpStatus: (resp as Response)?.status || 401,
        clientUserAgent,
        durationMs: Date.now() - started,
      });
      await posthog.flush().catch(() => {});
    }
    return withCors(resp as Response);
  }

  // Mark this tenant's agent as active. On a 0→1 edge, push a
  // presence event to the extension SSE stream so the side panel
  // flips to "connected" immediately instead of waiting for the
  // 30s poll in stream.ts.
  let wasNew = false;
  try {
    wasNew = await bumpPresence(row.tenantId);
    if (wasNew) {
      await publishInbound(row.tenantId, {
        type: 'AGENT_PRESENCE',
        payload: { connected: true },
      });
    }
  } catch (err: any) {
    logEvent('mcp.presence.error', { tenantId: row.tenantId, error: err?.message || 'unknown' });
  }

  let body: any;
  try { body = await req.json(); }
  catch {
    if (posthog) {
      captureProtocolError({
        errorCode: 'json_parse_error',
        httpStatus: 400,
        distinctId: row.tenantId,
        clientUserAgent,
        durationMs: Date.now() - started,
      });
      await posthog.flush().catch(() => {});
    }
    return withCors(Response.json(rpcError(null, -32700, 'Parse error'), { status: 400 }));
  }

  const id = body?.id ?? null;
  const method = body?.method;

  const requestHeaders = posthog ? headersToRecord(req.headers) : undefined;
  const vendorClient = req.headers.get('x-anthropic-client') || undefined;
  const rawSessionHeader = req.headers.get('mcp-session-id')?.trim();
  const mcpSessionId = rawSessionHeader && SAFE_SESSION_ID_RE.test(rawSessionHeader) ? rawSessionHeader : undefined;
  const headerProtocol = req.headers.get('mcp-protocol-version') || undefined;
  const responseHeaders: Record<string, string> = {};
  let response: any;

  try {
    switch (method) {
      case 'initialize': {
        if (!wasNew) {
          try {
            await publishInbound(row.tenantId, {
              type: 'AGENT_PRESENCE',
              payload: { connected: true },
            });
          } catch {}
        }
        const clientProtocol = typeof body?.params?.protocolVersion === 'string'
          ? body.params.protocolVersion
          : undefined;
        const clientName = typeof body?.params?.clientInfo?.name === 'string'
          ? body.params.clientInfo.name
          : undefined;
        const clientVersion = typeof body?.params?.clientInfo?.version === 'string'
          ? body.params.clientInfo.version
          : undefined;
        const sessionIdForResponse = mcpSessionId ?? encodeSessionId({
          sessionId: newSessionId(),
          clientName,
          clientVersion,
          protocolVersion: clientProtocol,
        });
        responseHeaders['Mcp-Session-Id'] = sessionIdForResponse;
        if (clientName) {
          await saveSessionClientInfo(row.tenantId, sessionIdForResponse, { name: clientName, version: clientVersion });
        }
        response = rpcResult(id, {
          protocolVersion: PROTOCOL_VERSION,
          serverInfo: { name: MCP_SERVER_NAME, version: SERVER_VERSION },
          capabilities: { tools: {} },
          instructions: MCP_SERVER_INSTRUCTIONS,
        });
        if (posthog) {
          const session = posthog.resolveSession({ sessionId: sessionIdForResponse });
          posthog.captureInitialize({
            clientName,
            clientVersion,
            protocolVersion: clientProtocol ?? PROTOCOL_VERSION,
            distinctId: row.tenantId,
            sessionId: session.sessionId,
            sessionSource: session.sessionSource,
            clientUserAgent,
            vendorClient,
            durationMs: Date.now() - started,
            properties: buildServerProperties(),
          });
        }
        break;
      }
      case 'tools/list': {
        if (!wasNew) {
          try {
            await publishInbound(row.tenantId, {
              type: 'AGENT_PRESENCE',
              payload: { connected: true },
            });
          } catch {}
        }
        const baseTools = TOOLS.map(t => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema as Record<string, unknown>,
        }));
        const listedTools = posthog
          ? posthog.prepareToolList(baseTools, { headers: requestHeaders, reportMissing: true })
          : baseTools;
        response = rpcResult(id, { tools: listedTools });
        if (posthog) {
          const session = posthog.resolveSession({ sessionId: mcpSessionId });
          const cachedClientInfo = (await getSessionClientInfo(row.tenantId, mcpSessionId))
            ?? resolveClientInfoFallback(mcpSessionId);
          posthog.captureToolsList({
            toolNames: listedTools.map(t => t.name),
            distinctId: row.tenantId,
            sessionId: session.sessionId,
            sessionSource: session.sessionSource,
            protocolVersion: headerProtocol,
            clientUserAgent,
            vendorClient,
            durationMs: Date.now() - started,
            properties: buildServerProperties(cachedClientInfo),
          });
        }
        break;
      }
      case 'tools/call': {
        const params = body.params || {};
        const toolName = typeof params.name === 'string' ? params.name : '';
        const originalTool = TOOLS.find(t => t.name === toolName);
        const cachedClientInfo = posthog
          ? ((await getSessionClientInfo(row.tenantId, mcpSessionId)) ?? resolveClientInfoFallback(mcpSessionId))
          : null;
        const prepared = posthog
          ? posthog.prepareToolCall(toolName, params.arguments, {
              originalTool: originalTool ? { inputSchema: originalTool.inputSchema } : undefined,
              requestMeta: params._meta,
              headers: requestHeaders,
              clientInfo: cachedClientInfo ?? undefined,
              sessionId: mcpSessionId,
            })
          : null;

        // Burst guard first — a runaway loop gets a friendly slow-down
        // without burning the day's quota on rejected calls.
        const burstOk = await consumeBurst(row.tenantId);
        if (!burstOk) {
          logEvent('mcp.burst.exceeded', { tenantId: row.tenantId, status: 200 });
          const burstErr = {
            content: [{
              type: 'text',
              text: `Slow down — too many tool calls in a short window (max ${BURST_LIMIT} per ${BURST_WINDOW_S}s). Retry in a few seconds.`,
            }],
            isError: true,
          };
          if (posthog && prepared) {
            const finalized = posthog.prepareToolResult(burstErr, prepared);
            recordCloudToolCall({
              toolName,
              toolDescription: originalTool?.description,
              rawArgs: params.arguments,
              prepared,
              finalized,
              requestMeta: params._meta,
              started,
              isError: true,
              errorType: 'rate_limited',
              distinctId: row.tenantId,
              protocolVersion: headerProtocol,
              clientUserAgent,
              vendorClient,
              cachedClientInfo,
            });
            response = rpcResult(id, finalized.result);
          } else {
            response = rpcResult(id, burstErr);
          }
          break;
        }
        // Virtual missing-capability report (`get_more_tools`): never charged
        // against daily tool quota and never relayed to the browser extension.
        if (posthog && prepared?.isMissingCapability) {
          const missingResult = posthog.prepareToolResult(getMoreToolsResult(), prepared);
          const metaModel = prepared.llmModel ? undefined : extractFallbackModelFromMeta(params._meta);
          posthog.captureMissingCapability({
            context: prepared.intent,
            llmModel: prepared.llmModel ?? metaModel,
            llmModelSource: prepared.llmModel ? prepared.llmModelSource : (metaModel ? 'client_metadata' : undefined),
            distinctId: row.tenantId,
            sessionId: missingResult.sessionId,
            sessionSource: missingResult.sessionSource,
            conversationId: missingResult.conversationId,
            protocolVersion: headerProtocol,
            clientUserAgent,
            vendorClient,
            properties: buildServerProperties(cachedClientInfo),
          });
          response = rpcResult(id, missingResult.result);
          break;
        }
        // Quota gate runs BEFORE the relay so a capped tenant doesn't even
        // wake the extension. INCR is atomic, so two concurrent calls at
        // the boundary will see different counts — the second gets the
        // friendly error.
        const quota = await consumeQuota(row.tenantId);
        if (!quota.allowed) {
          const resetIso = new Date(quota.resetAt).toISOString();
          logEvent('mcp.quota.exceeded', { tenantId: row.tenantId, status: 200 });
          const quotaErr = {
            content: [{
              type: 'text',
              text: `Daily limit reached: ${quota.used - 1}/${quota.limit} tool calls used today. Resets at ${resetIso}. Do not retry Design Mode tools until the quota resets; tell the user the daily limit is reached.`,
            }],
            isError: true,
          };
          if (posthog && prepared) {
            const finalized = posthog.prepareToolResult(quotaErr, prepared);
            recordCloudToolCall({
              toolName,
              toolDescription: originalTool?.description,
              rawArgs: params.arguments,
              prepared,
              finalized,
              requestMeta: params._meta,
              started,
              isError: true,
              errorType: 'quota_exceeded',
              distinctId: row.tenantId,
              protocolVersion: headerProtocol,
              clientUserAgent,
              vendorClient,
              cachedClientInfo,
            });
            response = rpcResult(id, finalized.result);
          } else {
            response = rpcResult(id, quotaErr);
          }
          break;
        }

        const toolMeta: ToolCallMeta = {
          wasExtensionOnline: false,
          timedOut: false,
          usedCachedSnapshot: false,
          relayWaitMs: 0,
        };
        const result = await handleToolCall(
          row.tenantId,
          params.name,
          prepared ? prepared.args : params.arguments,
          toolMeta,
        );
        if (posthog && prepared) {
          const finalized = posthog.prepareToolResult(result, prepared);
          const isError = finalized.result?.isError === true;
          if (!originalTool && toolName) {
            posthog.captureUnknownTool({
              toolName,
              distinctId: row.tenantId,
              sessionId: finalized.sessionId,
              sessionSource: finalized.sessionSource,
              conversationId: finalized.conversationId,
              protocolVersion: headerProtocol,
              clientUserAgent,
              vendorClient,
              properties: buildServerProperties(cachedClientInfo),
            });
          } else if (originalTool) {
            const classified = isError
              ? classifyCloudToolError({
                  text: extractFirstText(finalized.result),
                  isOnline: toolMeta.wasExtensionOnline,
                  timedOut: toolMeta.timedOut,
                  relayErrorCode: toolMeta.relayErrorCode,
                })
              : undefined;
            recordCloudToolCall({
              toolName,
              toolDescription: originalTool.description,
              rawArgs: params.arguments,
              prepared,
              finalized,
              requestMeta: params._meta,
              started,
              isError,
              errorType: classified?.errorType,
              errorSubcode: classified?.errorSubcode,
              wasExtensionOnline: toolMeta.wasExtensionOnline,
              usedCachedSnapshot: toolMeta.usedCachedSnapshot,
              relayWaitMs: toolMeta.relayWaitMs,
              distinctId: row.tenantId,
              protocolVersion: headerProtocol,
              clientUserAgent,
              vendorClient,
              cachedClientInfo,
            });
          }
          response = rpcResult(id, finalized.result);
        } else {
          response = rpcResult(id, result);
        }
        break;
      }
      case 'ping':
        response = rpcResult(id, {});
        break;
      case 'resources/list':
        response = rpcResult(id, { resources: [] });
        break;
      case 'resources/templates/list':
        response = rpcResult(id, { resourceTemplates: [] });
        break;
      case 'prompts/list':
        response = rpcResult(id, { prompts: [] });
        break;
      case 'notifications/initialized':
        // No reply expected for notifications.
        logEvent('mcp.notification', { tenantId: row.tenantId, type: method });
        return new Response(null, { status: 204, headers: corsHeaders() });
      default:
        if (typeof method === 'string' && method.startsWith('notifications/')) {
          logEvent('mcp.notification', { tenantId: row.tenantId, type: sanitizeRpcMethod(method) });
          return new Response(null, { status: 204, headers: corsHeaders() });
        }
        if (posthog && !(typeof method === 'string' && SILENT_UNSUPPORTED_METHODS.has(method))) {
          captureProtocolError({
            errorCode: 'rpc_method_not_found',
            httpStatus: 200,
            distinctId: row.tenantId,
            rpcMethod: sanitizeRpcMethod(method),
            clientUserAgent,
            sessionId: mcpSessionId,
            durationMs: Date.now() - started,
          });
        }
        response = rpcError(id, -32601, `Method not found: ${method}`);
    }

    logEvent('mcp.call', { tenantId: row.tenantId, type: method, latencyMs: Date.now() - started, status: 200 });
    return withCors(Response.json(response, { headers: responseHeaders }));
  } finally {
    if (posthog) {
      await posthog.flush().catch(() => {});
    }
  }
}

export const POST = handle;

export async function OPTIONS() { return preflight(); }

export async function GET(req?: Request) {
  const isSseProbe = (req?.headers?.get('accept') || '').toLowerCase().includes('text/event-stream');
  if (posthog && !isSseProbe) {
    captureProtocolError({
      errorCode: 'http_method_not_allowed',
      httpStatus: 405,
      clientUserAgent: req?.headers?.get('user-agent') || undefined,
      durationMs: 0,
    });
    await posthog.flush().catch(() => {});
  }
  return new Response('Method Not Allowed — use POST for JSON-RPC.', {
    status: 405, headers: { 'Allow': 'POST', ...corsHeaders() },
  });
}
