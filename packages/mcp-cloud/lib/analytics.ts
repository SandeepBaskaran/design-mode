export const MCP_SERVER_NAME = 'design-mode';

export const MCP_CAPTURE_MODEL_DESCRIPTION =
  'Your active LLM model identifier (for example "claude-sonnet-4-6", "claude-opus-4-6", "gpt-5.2", or "gemini-2.5-pro") when known from your prompt or runtime. Only pass "unknown" if your runtime withholds it.';

export const MCP_SERVER_INSTRUCTIONS =
  'When calling Design Mode tools, always provide `context` (a brief phrase stating why you are calling the tool) and, whenever your active model ID is known, include `llm_model`.';

const ALLOWED_EXPORT_FORMATS = new Set(['css', 'tailwind', 'scss', 'jsx', 'markdown', 'prompt']);
const ALLOWED_CHANGE_STATUSES = new Set(['todo', 'in_progress', 'resolved']);
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;

export function scrubMcpEvent<T extends { event?: string; properties?: Record<string, unknown> }>(
  event: T,
): T | null {
  if (event.event === '$exception') return null;
  if (event.properties) {
    delete event.properties.$mcp_parameters;
    delete event.properties.$mcp_response;
    delete event.properties.$mcp_error_message;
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
