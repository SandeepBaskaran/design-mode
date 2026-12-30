import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpServer } from '../src/mcp-server.ts';
import {
  claimOrAttach,
  createResilientToolDispatch,
  probeOwnerHealth,
  requestOwnerShutdown,
} from '../src/owner-bridge.ts';
import {
  parseLifecycleArgs,
  runStartCommand,
  runStatusCommand,
  runStopCommand,
} from '../src/server-cli.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const cliEntry = path.join(here, '..', 'src', 'bin', 'cli.ts');

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('no address'));
        return;
      }
      const port = addr.port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
    server.on('error', reject);
  });
}

function listen(server: http.Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

describe('mcp-local Streamable HTTP & lifecycle', { concurrency: false, timeout: 25_000 }, () => {
  const portsToClean = new Set<number>();

  after(async () => {
    for (const port of portsToClean) {
      await requestOwnerShutdown(port).catch(() => {});
    }
  });

  test('serves multiple concurrent Streamable HTTP sessions and isolates client disconnects', async () => {
    const port = await getFreePort();
    let bridgeRef: Awaited<ReturnType<typeof claimOrAttach>> | null = null;
    const dispatch = (name: string, args?: Record<string, unknown>, extra?: any) =>
      createResilientToolDispatch(port, bridgeRef!)(name, args, extra);

    const bridge = await claimOrAttach(port, {
      createMcpServer: () => createMcpServer(dispatch),
    });
    bridgeRef = bridge;

    const url = new URL(`http://127.0.0.1:${port}/mcp`);
    const transportA = new StreamableHTTPClientTransport(url);
    const transportB = new StreamableHTTPClientTransport(url);
    const clientA = new Client({ name: 'test-client-a', version: '1.0.0' });
    const clientB = new Client({ name: 'test-client-b', version: '1.0.0' });

    try {
      await clientA.connect(transportA);
      await clientB.connect(transportB);

      assert.ok(transportA.sessionId);
      assert.ok(transportB.sessionId);
      assert.notEqual(transportA.sessionId, transportB.sessionId);

      const health = await probeOwnerHealth(port);
      assert.equal(health?.mcpPath, '/mcp');
      assert.equal(health?.httpSessions, 2);

      const toolsB = await clientB.listTools();
      assert.ok(toolsB.tools.some((t) => t.name === 'get_changes'));
      assert.ok(toolsB.tools.some((t) => t.name === 'wait_for_handoff'));

      // Disconnecting client A cleanly must not affect client B.
      await transportA.terminateSession();
      await clientA.close();

      const resB = await clientB.callTool({ name: 'get_session_summary', arguments: {} });
      const textB = (resB.content[0] as { type: string; text: string }).text;
      assert.equal(JSON.parse(textB).extensionConnected, false);

      const afterCloseHealth = await probeOwnerHealth(port);
      assert.equal(afterCloseHealth?.httpSessions, 1);

      await transportB.terminateSession();
      await clientB.close();
    } finally {
      await clientA.close().catch(() => {});
      await clientB.close().catch(() => {});
      await bridge.close();
    }
  });

  test('enforces loopback Origin/Host checks and session ID validation on /mcp', async () => {
    const port = await getFreePort();
    const bridge = await claimOrAttach(port, {
      createMcpServer: () => createMcpServer(),
    });

    try {
      const badOrigin = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://evil.example',
        },
        body: '{}',
      });
      assert.equal(badOrigin.status, 403);

      const missingSession = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(missingSession.status, 400);

      const unknownSession = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': 'nonexistent-session',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(unknownSession.status, 404);

      const badHost = await new Promise<number>((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1',
          port,
          path: '/mcp',
          method: 'POST',
          headers: { host: 'evil.example:9960' },
        }, (res) => {
          res.resume();
          resolve(res.statusCode || 0);
        });
        req.on('error', reject);
        req.end('{}');
      });
      assert.equal(badHost, 403);
    } finally {
      await bridge.close();
    }
  });

  test('start, status, and stop manage a detached Streamable HTTP server cleanly', async () => {
    const port = await getFreePort();
    portsToClean.add(port);

    const statusOut: string[] = [];
    const stoppedCode = await runStatusCommand(parseLifecycleArgs(['--port', String(port), '--json']), {
      stdout: (s) => statusOut.push(s),
    });
    assert.equal(stoppedCode, 1);
    assert.equal(JSON.parse(statusOut[0]).status, 'stopped');

    const startOut: string[] = [];
    const startCode = await runStartCommand(parseLifecycleArgs(['--port', String(port), '--json']), {
      scriptPath: cliEntry,
      stdout: (s) => startOut.push(s),
      stderr: () => {},
    });
    assert.equal(startCode, 0);
    const started = JSON.parse(startOut[0]);
    assert.equal(started.ok, true);
    assert.equal(started.mcpUrl, `http://127.0.0.1:${port}/mcp`);
    assert.equal(started.alreadyRunning, false);

    // Second start is idempotent.
    const startOut2: string[] = [];
    const startCode2 = await runStartCommand(parseLifecycleArgs(['--port', String(port), '--json']), {
      scriptPath: cliEntry,
      stdout: (s) => startOut2.push(s),
      stderr: () => {},
    });
    assert.equal(startCode2, 0);
    assert.equal(JSON.parse(startOut2[0]).alreadyRunning, true);

    // Status while running reports healthy owner and MCP HTTP URL.
    const runningStatusOut: string[] = [];
    const runningStatusCode = await runStatusCommand(parseLifecycleArgs(['--port', String(port), '--json']), {
      stdout: (s) => runningStatusOut.push(s),
    });
    assert.equal(runningStatusCode, 0);
    const runningStatus = JSON.parse(runningStatusOut[0]);
    assert.equal(runningStatus.status, 'running');
    assert.equal(runningStatus.mcpUrl, `http://127.0.0.1:${port}/mcp`);

    // Live Streamable HTTP client connects to the detached server.
    const transport = new StreamableHTTPClientTransport(new URL(started.mcpUrl));
    const client = new Client({ name: 'daemon-test', version: '1.0.0' });
    await client.connect(transport);
    const summary = await client.callTool({ name: 'get_session_summary', arguments: {} });
    assert.equal(JSON.parse((summary.content[0] as { text: string }).text).extensionConnected, false);
    await transport.terminateSession();
    await client.close();

    const stopOut: string[] = [];
    const stopCode = await runStopCommand(parseLifecycleArgs(['--port', String(port), '--json']), {
      stdout: (s) => stopOut.push(s),
    });
    assert.equal(stopCode, 0);
    assert.equal(JSON.parse(stopOut[0]).stopped, undefined);
    assert.equal(JSON.parse(stopOut[0]).status, 'stopped');
    assert.equal(await probeOwnerHealth(port), null);
  });

  test('stop refuses to terminate a foreign process on the port', async () => {
    const port = await getFreePort();
    const foreign = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('not-design-mode');
    });
    await listen(foreign, port);

    const out: string[] = [];
    try {
      const code = await runStopCommand(parseLifecycleArgs(['--port', String(port), '--json']), {
        stdout: (s) => out.push(s),
      });
      assert.equal(code, 1);
      assert.equal(JSON.parse(out[0]).status, 'foreign');
      assert.equal(foreign.listening, true);
    } finally {
      await closeServer(foreign);
    }
  });
});
