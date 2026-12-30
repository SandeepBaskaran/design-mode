import http from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { attachWebSocketServer, isExtensionConnected, stopWebSocketServer } from './websocket-server.js';
import { executeLocalTool, type ToolDispatch, type ToolExtra, type ToolResult } from './tools.js';
import { createStreamableHttpHandler, MCP_HTTP_PATH, type StreamableHttpHandler } from './streamable-http.js';

export const OWNER_IDENTITY = 'design-mode-mcp';
export const OWNER_HEALTH_PATH = '/.design-mode/health';
export const OWNER_TOOLS_PATH = '/.design-mode/tools';
export const OWNER_SHUTDOWN_PATH = '/.design-mode/shutdown';
export const OWNER_HEADER = 'x-design-mode-owner';
export const LOOPBACK_HOST = '127.0.0.1';
const VERSION = '3.4.0';
const BODY_LIMIT = 1_000_000;

export type BridgeRole = 'owner' | 'attacher';

export interface OwnerHealth {
  identity: typeof OWNER_IDENTITY;
  version: string;
  pid: number;
  role: 'owner';
  extensionConnected: boolean;
  webSocketToken: string;
  mcpPath?: string;
  httpSessions?: number;
}

export interface BridgeServerOptions {
  createMcpServer?: () => McpServer;
  onShutdownRequested?: () => void;
}

export interface LocalBridge {
  role: BridgeRole;
  port: number;
  pid?: number;
  close: () => Promise<void>;
}

function isLoopbackAddress(addr?: string | null): boolean {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isLoopbackHost(hostHeader?: string): boolean {
  if (!hostHeader) return false;
  const raw = hostHeader.toLowerCase();
  if (raw.startsWith('[::1]')) return true;
  const host = raw.split(':')[0];
  return host === '127.0.0.1' || host === 'localhost';
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendText(res: http.ServerResponse, status: number, text: string) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > BODY_LIMIT) {
      throw new Error('payload too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

async function handleOwnerHttp(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  webSocketToken: string,
  httpMcp: StreamableHttpHandler | null,
  triggerShutdown: () => void,
) {
  if (!isLoopbackAddress(req.socket.remoteAddress) || !isLoopbackHost(req.headers.host)) {
    sendText(res, 403, 'localhost only');
    return;
  }

  const url = new URL(req.url || '/', `http://${LOOPBACK_HOST}`);

  if (url.pathname === OWNER_HEALTH_PATH && req.method === 'GET') {
    const health: OwnerHealth = {
      identity: OWNER_IDENTITY,
      version: VERSION,
      pid: process.pid,
      role: 'owner',
      extensionConnected: isExtensionConnected(),
      webSocketToken,
      ...(httpMcp ? { mcpPath: MCP_HTTP_PATH, httpSessions: httpMcp.sessionCount() } : {}),
    };
    sendJson(res, 200, health);
    return;
  }

  if (url.pathname === MCP_HTTP_PATH && httpMcp) {
    await httpMcp.handleRequest(req, res);
    return;
  }

  if (url.pathname === OWNER_SHUTDOWN_PATH && req.method === 'POST') {
    if (req.headers[OWNER_HEADER] !== OWNER_IDENTITY) {
      sendText(res, 403, 'owner client required');
      return;
    }
    sendJson(res, 200, { ok: true, pid: process.pid });
    setImmediate(triggerShutdown);
    return;
  }

  if (url.pathname === OWNER_TOOLS_PATH && req.method === 'POST') {
    if (req.headers[OWNER_HEADER] !== OWNER_IDENTITY) {
      sendText(res, 403, 'owner client required');
      return;
    }
    let body: any;
    try {
      body = await readJson(req);
    } catch {
      sendJson(res, 400, { error: 'invalid json' });
      return;
    }
    const name = body?.name;
    const args = body?.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
      ? body.arguments as Record<string, unknown>
      : {};
    if (typeof name !== 'string' || !name) {
      sendJson(res, 400, { error: 'name required' });
      return;
    }
    const ac = new AbortController();
    const abort = () => { if (!ac.signal.aborted) ac.abort(); };
    res.once('close', abort);
    try {
      const result = await executeLocalTool(name, args, { signal: ac.signal });
      if (!res.writableEnded && !res.destroyed) sendJson(res, 200, result);
    } finally {
      res.off('close', abort);
    }
    return;
  }

  sendText(res, 404, 'not found');
}

function listenLoopback(server: http.Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, LOOPBACK_HOST);
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      server.removeAllListeners();
      resolve();
      return;
    }
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

export function foreignOccupantError(port: number): Error {
  return new Error(
    `Port ${port} is occupied by another process that is not Design Mode. ` +
    `Stop that process or set DM_PORT to a free port. Design Mode will not kill it.`
  );
}

function isTcpPortReachable(port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: LOOPBACK_HOST, port });
    const done = (reachable: boolean) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export type PortProbe =
  | { kind: 'empty' }
  | { kind: 'owner'; health: OwnerHealth }
  | { kind: 'foreign' };

export async function probePortOccupant(port: number, timeoutMs = 800): Promise<PortProbe> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`http://${LOOPBACK_HOST}:${port}${OWNER_HEALTH_PATH}`, {
      signal: ac.signal,
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return { kind: 'foreign' };
    const body = await res.json().catch(() => null) as Partial<OwnerHealth> | null;
    if (body?.identity === OWNER_IDENTITY && body.role === 'owner' &&
        typeof body.pid === 'number' && typeof body.webSocketToken === 'string' && body.webSocketToken) {
      return { kind: 'owner', health: body as OwnerHealth };
    }
    return { kind: 'foreign' };
  } catch {
    return (await isTcpPortReachable(port, Math.min(timeoutMs, 400))) ? { kind: 'foreign' } : { kind: 'empty' };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeOwnerHealth(port: number, timeoutMs = 800): Promise<OwnerHealth | null> {
  const probe = await probePortOccupant(port, timeoutMs);
  return probe.kind === 'owner' ? probe.health : null;
}

export async function requestOwnerShutdown(
  port: number,
  timeoutMs = 3_000,
): Promise<{ stopped: boolean; pid?: number; reason?: 'not_running' | 'foreign' | 'timeout' }> {
  const probe = await probePortOccupant(port, Math.min(timeoutMs, 800));
  if (probe.kind === 'empty') return { stopped: false, reason: 'not_running' };
  if (probe.kind === 'foreign') return { stopped: false, reason: 'foreign' };

  const pid = probe.health.pid;
  try {
    const res = await fetch(`http://${LOOPBACK_HOST}:${port}${OWNER_SHUTDOWN_PATH}`, {
      method: 'POST',
      headers: { [OWNER_HEADER]: OWNER_IDENTITY },
    });
    if (!res.ok) return { stopped: false, pid, reason: 'foreign' };
  } catch {
    // Connection closed mid-shutdown or already gone; verify below.
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const next = await probePortOccupant(port, 300);
    if (next.kind === 'empty') return { stopped: true, pid };
    await new Promise((r) => setTimeout(r, 40));
  }
  return { stopped: false, pid, reason: 'timeout' };
}

export async function proxyToolCall(
  port: number,
  name: string,
  args: Record<string, unknown> = {},
  extra?: ToolExtra,
): Promise<ToolResult> {
  try {
    const res = await fetch(`http://${LOOPBACK_HOST}:${port}${OWNER_TOOLS_PATH}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [OWNER_HEADER]: OWNER_IDENTITY,
      },
      body: JSON.stringify({ name, arguments: args }),
      signal: extra?.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      return {
        content: [{ type: 'text', text: `Owner tool call failed (${res.status}): ${text}` }],
        isError: true,
      };
    }
    return await res.json() as ToolResult;
  } catch (e: any) {
    return {
      content: [{
        type: 'text',
        text: `Design Mode owner is unreachable on localhost:${port}: ${e?.message || e}`,
      }],
      isError: true,
    };
  }
}

async function startOwner(port: number, options?: BridgeServerOptions): Promise<LocalBridge> {
  const webSocketToken = randomBytes(32).toString('base64url');
  const httpMcp = options?.createMcpServer
    ? createStreamableHttpHandler({ createServer: options.createMcpServer })
    : null;
  let httpServer!: http.Server;
  const closeOwner = async () => {
    if (httpMcp) await httpMcp.closeAll();
    stopWebSocketServer();
    await closeServer(httpServer);
  };
  const triggerShutdown = () => {
    if (options?.onShutdownRequested) options.onShutdownRequested();
    else void closeOwner();
  };
  httpServer = http.createServer((req, res) => {
    void handleOwnerHttp(req, res, webSocketToken, httpMcp, triggerShutdown).catch(() => {
      if (!res.headersSent) sendText(res, 500, 'internal error');
    });
  });
  try {
    await listenLoopback(httpServer, port);
  } catch (err) {
    if (httpMcp) await httpMcp.closeAll();
    await closeServer(httpServer);
    throw err;
  }
  attachWebSocketServer(httpServer, webSocketToken);
  return {
    role: 'owner',
    port,
    pid: process.pid,
    close: closeOwner,
  };
}

export async function claimOrAttach(port: number, options?: BridgeServerOptions): Promise<LocalBridge> {
  try {
    return await startOwner(port, options);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EADDRINUSE') throw err;
    const health = await probeOwnerHealth(port);
    if (health) {
      return {
        role: 'attacher',
        port,
        pid: health.pid,
        close: async () => {},
      };
    }
    throw foreignOccupantError(port);
  }
}

export function createResilientToolDispatch(
  port: number,
  initialBridge: LocalBridge,
  onBridgeChange?: (bridge: LocalBridge) => void,
  options?: BridgeServerOptions,
): ToolDispatch {
  let bridge = initialBridge;
  return async (name, args = {}, extra) => {
    if (bridge.role === 'attacher' && !(await probeOwnerHealth(port))) {
      try {
        bridge = await claimOrAttach(port, options);
      } catch (err) {
        return {
          content: [{ type: 'text', text: String((err as Error).message || err) }],
          isError: true,
        };
      }
      onBridgeChange?.(bridge);
    }
    return bridge.role === 'owner'
      ? executeLocalTool(name, args, extra)
      : proxyToolCall(port, name, args, extra);
  };
}
