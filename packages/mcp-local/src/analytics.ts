import { instrument, PostHog, type McpAnalytics } from '@posthog/mcp';

export const POSTHOG_INGESTION_HOST = 'https://us.i.posthog.com';

export const MCP_CAPTURE_MODEL_DESCRIPTION =
  'Your active LLM model identifier (for example "claude-sonnet-4-6", "claude-opus-4-6", "gpt-5.2", or "gemini-2.5-pro") when known from your prompt or runtime. Only pass "unknown" if your runtime withholds it.';

export const MCP_SERVER_INSTRUCTIONS =
  'When calling Design Mode tools, always provide `context` (a brief phrase stating why you are calling the tool) and, whenever your active model ID is known, include `llm_model`.';

const ALLOWED_EXPORT_FORMATS = new Set(['css', 'tailwind', 'scss', 'jsx', 'markdown', 'prompt']);
const ALLOWED_CHANGE_STATUSES = new Set(['todo', 'in_progress', 'resolved']);
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/;

/**
 * Synthesizes a privacy-safe structural fallback intent from tool name, non-sensitive
 * enum flags, and item counts when an agent omits `context`. Never inspects URLs,
 * selectors, element IDs, CSS values, or user comment text.
 */
export function inferLocalToolIntent(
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

export function scrubLocalMcpEvent<T extends { event?: string; properties?: Record<string, unknown> }>(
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

export function createLocalPostHog(
  token: string | undefined = process.env.POSTHOG_PROJECT_TOKEN,
): PostHog | null {
  const trimmed = token?.trim();
  if (!trimmed) return null;
  return new PostHog(trimmed, { host: POSTHOG_INGESTION_HOST });
}

export function instrumentLocalServer(
  server: unknown,
  posthog: PostHog | null | undefined,
  logger: (message: string) => void = (message) => console.error('[PostHog]', message),
): McpAnalytics | null {
  if (!posthog) return null;
  return instrument(server, posthog, {
    enableExceptionAutocapture: false,
    captureModel: { description: MCP_CAPTURE_MODEL_DESCRIPTION },
    intentFallback: (request) => inferLocalToolIntent(request.params?.name, request.params?.arguments),
    eventProperties: (request) => {
      const meta = request.params?._meta as Record<string, unknown> | undefined;
      const codexMeta = meta?.['x-codex-turn-metadata'];
      const hasCodexModel = Boolean(
        codexMeta &&
        typeof codexMeta === 'object' &&
        !Array.isArray(codexMeta) &&
        typeof (codexMeta as Record<string, unknown>).model === 'string' &&
        (codexMeta as Record<string, unknown>).model?.toString().trim() &&
        (codexMeta as Record<string, unknown>).model?.toString().trim().toLowerCase() !== 'unknown',
      );
      const rawSelfModel = typeof request.params?.arguments?.llm_model === 'string'
        ? request.params.arguments.llm_model.trim()
        : '';
      if (hasCodexModel || (rawSelfModel && rawSelfModel.toLowerCase() !== 'unknown')) {
        return null;
      }
      const metaModel = extractFallbackModelFromMeta(meta);
      return metaModel
        ? { $mcp_llm_model: metaModel, $mcp_llm_model_source: 'client_metadata' }
        : null;
    },
    logger,
    beforeSend: (event) => scrubLocalMcpEvent(event),
  });
}
