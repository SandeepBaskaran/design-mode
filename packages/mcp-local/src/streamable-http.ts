import http from 'node:http';
import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

export const MCP_HTTP_PATH = '/mcp';
const BODY_LIMIT = 1_000_000;
const DEFAULT_MAX_HTTP_SESSIONS = 64;
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export interface StreamableHttpHandler {
  handleRequest: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;
  closeAll: () => Promise<void>;
  sessionCount: () => number;
}

export interface StreamableHttpOptions {
  createServer: () => McpServer;
  maxSessions?: number;
}

export function isAllowedLoopbackOrigin(originHeader?: string): boolean {
  if (!originHeader) return true;
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return ALLOWED_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function sendJsonRpcError(
  res: http.ServerResponse,
  status: number,
  code: number,
  message: string,
  extraHeaders?: Record<string, string>,
) {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify({
    jsonrpc: '2.0',
    error: { code, message },
    id: null,
  });
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > BODY_LIMIT) {
      const err = new Error('Payload too large');
      (err as Error & { status?: number }).status = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return null;
  return JSON.parse(raw);
}

export function createStreamableHttpHandler(options: StreamableHttpOptions): StreamableHttpHandler {
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_HTTP_SESSIONS;
  const sessions = new Map<string, { transport: StreamableHTTPServerTransport; server: McpServer }>();

  const removeSession = (sessionId: string | undefined, server: McpServer) => {
    if (sessionId) sessions.delete(sessionId);
    void server.close().catch(() => {});
  };

  return {
    sessionCount: () => sessions.size,

    closeAll: async () => {
      const active = Array.from(sessions.values());
      sessions.clear();
      await Promise.allSettled(
        active.flatMap(({ transport, server }) => [
          transport.close().catch(() => {}),
          server.close().catch(() => {}),
        ]),
      );
    },

    handleRequest: async (req, res) => {
      if (!isAllowedLoopbackOrigin(req.headers.origin)) {
        sendJsonRpcError(res, 403, -32000, 'Forbidden: non-loopback Origin is not allowed');
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') {
        sendJsonRpcError(res, 405, -32000, 'Method Not Allowed', { Allow: 'GET, POST, DELETE' });
        return;
      }

      const rawSessionId = req.headers['mcp-session-id'];
      if (Array.isArray(rawSessionId)) {
        sendJsonRpcError(res, 400, -32000, 'Bad Request: Multiple Mcp-Session-Id headers');
        return;
      }

      if (rawSessionId) {
        const entry = sessions.get(rawSessionId);
        if (!entry) {
          sendJsonRpcError(res, 404, -32001, 'Session not found');
          return;
        }
        await entry.transport.handleRequest(req, res);
        return;
      }

      if (method !== 'POST') {
        sendJsonRpcError(res, 400, -32000, 'Bad Request: Mcp-Session-Id header is required');
        return;
      }

      let parsedBody: unknown;
      try {
        parsedBody = await readJsonBody(req);
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 413) {
          sendJsonRpcError(res, 413, -32000, 'Payload too large');
        } else {
          sendJsonRpcError(res, 400, -32700, 'Parse error: Invalid JSON');
        }
        return;
      }

      if (!isInitializeRequest(parsedBody)) {
        sendJsonRpcError(res, 400, -32000, 'Bad Request: No valid session ID provided');
        return;
      }

      if (sessions.size >= maxSessions) {
        sendJsonRpcError(res, 503, -32000, 'Service Unavailable: Too many active MCP sessions');
        return;
      }

      const server = options.createServer();
      let transport!: StreamableHTTPServerTransport;
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          sessions.set(sid, { transport, server });
        },
        onsessionclosed: (sid) => {
          removeSession(sid, server);
        },
      });
      transport.onclose = () => {
        removeSession(transport.sessionId, server);
      };

      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, parsedBody);
      } catch {
        removeSession(transport.sessionId, server);
        sendJsonRpcError(res, 500, -32603, 'Internal server error');
      }
    },
  };
}
