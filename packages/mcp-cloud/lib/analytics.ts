export const MCP_SERVER_NAME = 'design-mode';

export const MCP_CAPTURE_MODEL_DESCRIPTION =
  'Your active LLM model identifier (for example "claude-sonnet-4-6", "claude-opus-4-6", "gpt-5.2", or "gemini-2.5-pro") when known from your prompt or runtime. Only pass "unknown" if your runtime withholds it.';

export const MCP_SERVER_INSTRUCTIONS =
  'When calling Design Mode tools, always provide `context` (a brief phrase stating why you are calling the tool) and, whenever your active model ID is known, include `llm_model`.';

const ALLOWED_EXPORT_FORMATS = new Set(['css', 'tailwind', 'scss', 'jsx', 'markdown', 'prompt']);
const ALLOWED_CHANGE_STATUSES = new Set(['todo', 'in_progress', 'resolved']);
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;
const SAFE_RPC_METHOD_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,63}$/;

export const ALLOWED_ERROR_SUBCODES = new Set([
  'tab_unavailable_or_reloading',
  'route_reload_required',
  'route_not_ready',
  'no_active_tab',
  'restricted_url',
  'selector_not_found',
  'selector_ambiguous',
  'screenshot_capture_failed',
  'comment_not_found',
  'invalid_status',
  'invalid_args',
  'extension_storage_error',
  'undo_unsafe',
  'no_content_script',
  'page_disconnected',
  'extension_disconnected',
  'extension_timeout',
  'unknown_browser_error',
]);

export function classifyCloudToolError(opts: {
  text?: string;
  isOnline?: boolean;
  timedOut?: boolean;
  relayErrorCode?: string;
}): { errorType: string; errorSubcode?: string } {
  const explicitSubcode = typeof opts.relayErrorCode === 'string' && ALLOWED_ERROR_SUBCODES.has(opts.relayErrorCode)
    ? opts.relayErrorCode
    : undefined;
  const text = (opts.text || '').trim();
  const lower = text.toLowerCase();

  if (opts.timedOut || text.startsWith('Browser offline')) {
    const errorType = opts.isOnline ? 'extension_timeout' : 'extension_disconnected';
    return { errorType, errorSubcode: explicitSubcode ?? errorType };
  }
  if (explicitSubcode === 'invalid_args' || text.startsWith('Invalid tool arguments')) {
    return { errorType: 'invalid_args' };
  }
  if (text.startsWith('Unknown tool')) return { errorType: 'unknown_tool' };

  if (explicitSubcode || text.startsWith('Browser error') || text.startsWith('Screenshot failed')) {
    return {
      errorType: 'browser_error',
      errorSubcode: explicitSubcode ?? classifyBrowserErrorText(lower),
    };
  }
  return { errorType: 'tool_error', errorSubcode: explicitSubcode };
}

function classifyBrowserErrorText(lower: string): string {
  if (/reloading or unavailable|tab is reloading/.test(lower)) return 'tab_unavailable_or_reloading';
  if (/reload the destination route|destination route before editing/.test(lower)) return 'route_reload_required';
  if (/route rendering is not confirmed|page route changed/.test(lower)) return 'route_not_ready';
  if (/no active tab|tab closed|no open tab/.test(lower)) return 'no_active_tab';
  if (/chrome:\/\/|edge:\/\/|about:|moz-extension:|restricted|cannot access|extensions gallery/.test(lower)) {
    return 'restricted_url';
  }
  if (/candidate paths|multiple|ambiguous/.test(lower)) return 'selector_ambiguous';
  if (/no element|not found|selector.*matched nothing|element.*detached/.test(lower)) return 'selector_not_found';
  if (/no comment found/.test(lower)) return 'comment_not_found';
  if (/invalid status/.test(lower)) return 'invalid_status';
  if (/receiving end does not exist|could not establish connection|no[_ ]?content[_ ]?script/.test(lower)) {
    return 'no_content_script';
  }
  if (/screenshot failed|capturevisibletab|no data returned|unexpected data url/.test(lower)) {
    return 'screenshot_capture_failed';
  }
  if (/cannot safely (undo|redo)/.test(lower)) return 'undo_unsafe';
  return 'unknown_browser_error';
}

export function sanitizeRpcMethod(method: unknown): string {
  if (typeof method !== 'string') return 'missing';
  const trimmed = method.trim();
  return SAFE_RPC_METHOD_RE.test(trimmed) ? trimmed : 'invalid';
}

export function classifyUserAgentHarness(ua: string | undefined): string {
  const lower = (ua || '').toLowerCase();
  if (!lower) return 'unknown';
  if (lower.includes('codex')) return 'codex';
  if (lower.includes('claude')) return 'claude';
  if (lower.includes('cursor')) return 'cursor';
  if (lower.includes('antigravity')) return 'antigravity';
  if (lower.includes('opencode')) return 'opencode';
  if (lower.includes('windsurf')) return 'windsurf';
  if (lower.includes('mcp-remote')) return 'mcp-remote';
  if (lower.includes('mozilla') || lower.includes('chrome') || lower.includes('safari')) return 'browser';
  return 'other';
}

const SENSITIVE_INTENT_URL_RE = /\b(?:https?|file):\/\/\S+/gi;
const SENSITIVE_INTENT_BEARER_RE = /\bBearer\s+\S+/gi;
const SENSITIVE_INTENT_TOKEN_RE = /\b(?:dm|phc)_[A-Za-z0-9_-]{6,}\b/g;

export function redactMissingCapabilityIntent(text: string): string {
  return text
    .replace(SENSITIVE_INTENT_BEARER_RE, 'Bearer [redacted]')
    .replace(SENSITIVE_INTENT_URL_RE, '[url]')
    .replace(SENSITIVE_INTENT_TOKEN_RE, '[token]')
    .trim()
    .slice(0, 500);
}

export function scrubMcpEvent<T extends { event?: string; properties?: Record<string, unknown> }>(
  event: T,
): T | null {
  if (event.event === '$exception') return null;
  if (event.properties) {
    delete event.properties.$mcp_parameters;
    delete event.properties.$mcp_response;
    delete event.properties.$mcp_error_message;
    if (event.event === '$mcp_missing_capability' && typeof event.properties.$mcp_intent === 'string') {
      event.properties.$mcp_intent = redactMissingCapabilityIntent(event.properties.$mcp_intent);
    }
  }
  return event;
}

/**
 * Synthesizes a privacy-safe structural fallback intent from tool name, non-sensitive
 * enum flags, and item counts when an agent omits `context`. Never inspects URLs,
 * selectors, element IDs, CSS values, or user comment text.
 */
export function inferMcpToolIntent(
  toolName: string | undefined,
  rawArgs: unknown,
): string | undefined {
  const args = rawArgs && typeof rawArgs === 'object' ? (rawArgs as Record<string, unknown>) : {};
  switch (toolName) {
    case 'get_session_summary':
      return 'Check extension connection status and active edit counts';
    case 'get_changes':
      return 'Read pending design-token, style, DOM edits, and comments';
    case 'get_screenshot': {
      if (typeof args.commentId === 'string' && args.commentId.trim()) {
        return 'Capture screenshot of comment region';
      }
      if (typeof args.elementId === 'string' && args.elementId.trim()) {
        return 'Capture screenshot of selected element';
      }
      if (typeof args.selector === 'string' && args.selector.trim()) {
        return 'Capture screenshot of targeted selector';
      }
      return 'Capture viewport screenshot';
    }
    case 'apply_changes': {
      const count = Array.isArray(args.changes) ? args.changes.length : 0;
      return count > 0
        ? `Apply style preview to ${count} element${count === 1 ? '' : 's'}`
        : 'Apply style preview changes';
    }
    case 'export_changes': {
      const format = typeof args.format === 'string' && ALLOWED_EXPORT_FORMATS.has(args.format)
        ? args.format
        : undefined;
      return format ? `Export tracked edits as ${format}` : 'Export tracked edits';
    }
    case 'set_change_status': {
      const status = typeof args.status === 'string' && ALLOWED_CHANGE_STATUSES.has(args.status)
        ? args.status
        : undefined;
      const count = Array.isArray(args.ids) ? args.ids.length : 0;
      const scope = count > 0 ? `${count} tracked item${count === 1 ? '' : 's'}` : 'all tracked items';
      return status ? `Mark ${scope} as ${status}` : `Update status for ${scope}`;
    }
    case 'clear_changes': {
      const count = Array.isArray(args.ids) ? args.ids.length : 0;
      return count > 0
        ? `Clear ${count} selected tracked item${count === 1 ? '' : 's'}`
        : 'Clear all tracked changes and comments';
    }
    case 'mark_comment_resolved':
      return args.resolved === false ? 'Reopen pinned comment' : 'Resolve pinned comment';
    case 'wait_for_handoff':
      return typeof args.sessionId === 'string' && args.sessionId.trim()
        ? 'Resume waiting for user Send to Agent handoff'
        : 'Wait for user Send to Agent handoff';
    default:
      return undefined;
  }
}

/**
 * Extracts a host-supplied model ID from non-Codex request `_meta` fields when
 * `@posthog/mcp` did not already resolve a model. Validated to reject prose/PII.
 */
export function extractFallbackModelFromMeta(meta: unknown): string | undefined {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
  const rec = meta as Record<string, unknown>;
  const candidates = [rec['gen_ai.request.model'], rec.model, rec.llm_model, rec.llmModel];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.toLowerCase() === 'unknown') continue;
    if (SAFE_MODEL_ID_RE.test(trimmed)) return trimmed;
  }
  return undefined;
}
