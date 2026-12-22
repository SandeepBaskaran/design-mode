import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { PostHog } from '@posthog/mcp';
import { z } from 'zod';
import { instrumentLocalServer, MCP_SERVER_INSTRUCTIONS } from './analytics.js';
import { executeLocalTool, type ToolDispatch } from './tools.js';

export interface CreateMcpServerOptions {
  posthog?: PostHog | null;
  logger?: (message: string) => void;
}

export function createMcpServer(
  dispatch: ToolDispatch = executeLocalTool,
  options?: CreateMcpServerOptions,
): McpServer {
  const server = new McpServer(
    { name: 'design-mode', version: '3.4.0' },
    { instructions: MCP_SERVER_INSTRUCTIONS },
  );
  instrumentLocalServer(server, options?.posthog, options?.logger);

  server.tool(
    'get_changes',
    'Read everything the user has edited in this session: design-token changes, style changes, text changes, DOM changes, and pinned comments, plus a ready-to-paste CSS block. `tokenChanges` lists CSS custom properties the user redefined, each with the `scopeSelector` it is declared on and its design system — change those at their source definition in the codebase (see `tokenGuidance`), not on individual components. Spring/easing curves come through inside the style values (e.g. `transition: all 0.3s cubic-bezier(...)`).',
    async () => dispatch('get_changes')
  );

  server.tool(
    'apply_changes',
    'Push CSS changes back to the browser for live preview. Pass an array of element changes — single edits use a one-element array. Style values are CSS strings (cubic-bezier, var(--token), keyframe names — anything you would write in a stylesheet).',
    {
      changes: z.array(z.object({
        elementId: z.string().describe('Design Mode element ID (dm-*)'),
        styles: z.record(z.string()).describe('CSS property-value pairs'),
      })).describe('Array of element changes (single edit = single-element array)'),
    },
    async ({ changes }) => dispatch('apply_changes', { changes })
  );

  server.tool(
    'set_change_status',
    "Update the status of tracked changes/comments as you work: 'in_progress' when you start implementing them in code, 'resolved' once shipped, or 'todo' to reset. Pass the `id`s from get_changes (see the `items` array); omit `ids` to apply to everything. Resolved items dim in the user's Changes tab so they can see what you've handled.",
    {
      status: z.enum(['todo', 'in_progress', 'resolved']).describe('New status'),
      ids: z.array(z.string()).optional().describe('Change or comment ids from get_changes. Omit to apply to all tracked items.'),
    },
    async ({ status, ids }) => dispatch('set_change_status', { status, ids })
  );

  server.tool(
    'clear_changes',
    'Clear tracked changes and comments for the current session — server state AND the live page (edits revert, comment pins disappear). Pass `ids` from get_changes (`items[].id`) to clear only those addressed items, or omit `ids` to clear everything.',
    {
      ids: z.array(z.string()).optional().describe('Optional change or comment ids from get_changes. Omit to clear all changes and comments.'),
    },
    async ({ ids }) => dispatch('clear_changes', ids && ids.length > 0 ? { ids } : {})
  );

  server.tool(
    'mark_comment_resolved',
    'Mark a pinned comment resolved (done) or reopen it. Pass the comment `id` from get_changes output. Call this after you have implemented the change the comment asked for so the user sees the loop close in the Changes tab.',
    {
      commentId: z.string().describe('Comment id from get_changes (the `id` field)'),
      resolved: z.boolean().default(true).describe('true = resolve/done, false = reopen'),
    },
    async ({ commentId, resolved }) => dispatch('mark_comment_resolved', { commentId, resolved })
  );

  server.tool(
    'get_session_summary',
    'Connection status, active sessions, and counts. Use this for a quick health check before calling apply_changes.',
    async () => dispatch('get_session_summary')
  );

  server.tool(
    'export_changes',
    'Emit the user\'s tracked edits in your preferred format: plain CSS, Tailwind utility classes, nested SCSS, camelCase JSX inline-style objects, or a complete ordered Markdown/prompt summary (`markdown` / `prompt`). Spring/easing values pass through verbatim.',
    {
      format: z.enum(['css', 'tailwind', 'scss', 'jsx', 'markdown', 'prompt']).describe('Output format'),
    },
    async ({ format }) => dispatch('export_changes', { format })
  );

  server.tool(
    'get_screenshot',
    'Capture a PNG screenshot of the page. Pass the unique `selector` string from `get_changes` output (e.g. "main > section.hero > button:nth-of-type(2)") or a Design Mode element id (dm-*) to crop to one element; pass a `commentId` from get_changes to crop to that comment\'s flagged region (or its element); otherwise the visible viewport is returned. A generic selector like "button" or "h1" matches multiple elements and will fail with a list of candidate unique paths to pick from.',
    {
      selector: z.string().optional().describe('Unique CSS path for the element. Use the `selector` value from get_changes. Mutually exclusive with elementId.'),
      elementId: z.string().optional().describe('Design Mode element id (dm-*). Mutually exclusive with selector.'),
      commentId: z.string().optional().describe('A comment id from get_changes — crops to that comment\'s region rectangle (or its element). Takes precedence over selector/elementId.'),
    },
    async ({ selector, elementId, commentId }) => dispatch('get_screenshot', { selector, elementId, commentId })
  );

  server.tool(
    'wait_for_handoff',
    'Local MCP only. Wait up to 20 seconds for the next user "Send to Agent" round on this page. First call (pageUrl, no sessionId) creates a live session; resume only with the returned sessionId. JSON status is waiting | feedback | stopped | busy. On feedback, the report field is an immutable snapshot — implement those ids only and do not assume later edits. Cloud and Self-hosted do not expose this tool.',
    {
      pageUrl: z.string().describe('Exact page URL the live session is bound to'),
      sessionId: z.string().optional().describe('Unpredictable id from a previous wait_for_handoff. Omit to start a new session.'),
      after: z.number().int().nonnegative().optional().describe('Last consumed cursor. The next unconsumed send after this value is returned.'),
      timeoutMs: z.number().int().positive().max(20_000).optional().describe('Cap in milliseconds, maximum 20000'),
    },
    async (args, extra) => dispatch('wait_for_handoff', args, extra)
  );

  return server;
}
