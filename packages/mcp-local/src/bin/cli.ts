#!/usr/bin/env node
/**
 * ===========================================================================
 * DESIGN MODE MCP SERVER — MASTER ORCHESTRATOR
 * ===========================================================================
 * Pure Node.js bootstrapper that:
 * 1. Claims the localhost WebSocket/owner bridge, or attaches to one
 * 2. Starts the MCP Server on stdio for coding agent communication
 * 3. Prints beautiful terminal output with connection instructions
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { PostHog } from '@posthog/mcp';
import { createLocalPostHog } from '../analytics.js';
import { createMcpServer } from '../mcp-server.js';
import { isExtensionConnected } from '../websocket-server.js';
import { claimOrAttach, createResilientToolDispatch, probeOwnerHealth, type LocalBridge } from '../owner-bridge.js';
import { runCliCommand } from '../setup.js';
import { createProcessShutdown, watchStdinEof } from '../stdio-lifecycle.js';

const DEFAULT_WS_PORT = 9960;
const VERSION = '3.4.0';

const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`;
const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;

const log = (...args: any[]) => console.error(...args);

let activeBridge: LocalBridge | null = null;
let activePosthog: PostHog | null = null;
const { shutdown, isShuttingDown } = createProcessShutdown({
  getBridge: () => activeBridge,
  onShutdown: () => activePosthog?.shutdown(),
  exit: (code) => process.exit(code),
});

function installServerLifecycle() {
  process.on('SIGINT', () => {
    log('\n\ud83d\uded1 Shutting down Design Mode MCP...');
    void shutdown(0);
  });
  process.on('SIGTERM', () => {
    void shutdown(0);
  });
  watchStdinEof(process.stdin, () => void shutdown(0));
}

async function boot() {
  const port = parseInt(process.env.DM_PORT || String(DEFAULT_WS_PORT), 10);

  log('');
  log(`\ud83d\ude80 Starting ${bold('Design Mode MCP')} v${VERSION}...`);
  log('');

  let claim: LocalBridge;
  try {
    claim = await claimOrAttach(port);
    activeBridge = claim;
    if (isShuttingDown()) {
      await shutdown(0);
      return;
    }
    if (claim.role === 'owner') {
      log(`  ${green('\u2713')} WebSocket server listening on ${cyan(`ws://localhost:${port}`)}`);
    } else {
      log(`  ${green('\u2713')} Attached to existing Design Mode owner on ${cyan(`localhost:${port}`)} (pid ${claim.pid})`);
      log(`  ${dim('MCP tools proxy to the owner. The owner keeps the extension WebSocket.')}`);
    }
  } catch (error: any) {
    log(`  ${red('\u2717')} WebSocket server failed: ${error.message}`);
    if (error.message?.includes('not Design Mode')) {
      log(`  ${yellow('\u21b3')} Design Mode will not kill the process on that port`);
      log(`  ${yellow('\u21b3')} Stop that process yourself, or use a different port: ${cyan(`DM_PORT=9961 npx -y @designmode-app/mcp-local`)}`);
    }
    process.exit(1);
  }

  try {
    const dispatch = createResilientToolDispatch(port, claim, (nextClaim) => {
      claim = nextClaim;
      activeBridge = nextClaim;
      if (claim.role === 'owner') {
        log(`  ${green('✓')} Previous owner closed; this client now owns ${cyan(`localhost:${port}`)}`);
      }
    });
    activePosthog = createLocalPostHog();
    const mcpServer = createMcpServer(dispatch, {
      posthog: activePosthog,
      logger: (message) => log('[PostHog]', message),
    });
    const transport = new StdioServerTransport();

    log(`  ${green('\u2713')} MCP server initializing on ${cyan('stdio')} transport`);
    log('');

    log(`==================================================`);
    log(`${green('\u2705')} ${bold('DESIGN MODE MCP READY')}${claim.role === 'attacher' ? dim(' (attached)') : ''}`);
    log(`==================================================`);
    log('');
    log(`${bold('\ud83d\udd0c MCP CLIENT CONFIG')} ${dim('(for Cursor, Claude Desktop, etc.)')}`);
    log('');
    log(cyan(JSON.stringify({
      "design-mode": {
        command: "npx",
        args: ["-y", "@designmode-app/mcp-local"],
      }
    }, null, 2)));
    log('');
    log(`${bold('\ud83d\udce1 EXTENSION BRIDGE')}`);
    log(`  WebSocket: ${cyan(`ws://localhost:${port}`)}`);
    if (claim.role === 'owner') {
      log(`  Status:    ${yellow('Waiting for browser extension...')}`);
    } else {
      log(`  Role:      ${cyan('attacher')} ${dim('(shared owner state)')}`);
    }
    log('');
    log(`${bold('\ud83d\udee0  AVAILABLE MCP TOOLS')}`);
    log(`  ${dim('\u2022')} get_changes         ${dim('\u2014 All edits + comments + ready-to-paste CSS block')}`);
    log(`  ${dim('\u2022')} apply_changes       ${dim('\u2014 Push CSS to the browser (single change or batch)')}`);
    log(`  ${dim('\u2022')} set_change_status   ${dim('\u2014 Mark changes/comments todo | in_progress | resolved')}`);
    log(`  ${dim('\u2022')} clear_changes       ${dim('\u2014 Reset the session')}`);
    log(`  ${dim('•')} mark_comment_resolved ${dim('— Resolve or reopen a pinned comment')}`);
    log(`  ${dim('•')} wait_for_handoff    ${dim('— Wait for the next Local feedback round')}`);
    log(`  ${dim('\u2022')} get_session_summary ${dim('\u2014 Status, sessions, counts')}`);
    log(`  ${dim('\u2022')} export_changes      ${dim('\u2014 Emit as css | tailwind | scss | jsx | markdown | prompt')}`);
    log(`  ${dim('\u2022')} get_screenshot      ${dim('\u2014 PNG of the page or a specific element (unique path)')}`);
    log('');
    log(`==================================================`);
    log(`Watching for incoming agent requests...`);
    log(`Press ${bold('CTRL+C')} to stop.`);
    log(`==================================================`);
    log('');

    let notified = false;
    const connectionCheck = setInterval(() => {
      void (async () => {
        if (notified) return;
        const connected = claim.role === 'owner'
          ? isExtensionConnected()
          : Boolean((await probeOwnerHealth(port))?.extensionConnected);
        if (connected) {
          log(`  ${green('\u2713')} Browser extension connected!`);
          notified = true;
          clearInterval(connectionCheck);
        }
      })().catch(() => {});
    }, 2000);
    connectionCheck.unref();

    if (isShuttingDown()) {
      await shutdown(0);
      return;
    }

    await mcpServer.connect(transport);
  } catch (error) {
    log(`  ${red('\u2717')} Failed to start MCP server:`, error);
    await shutdown(1);
  }
}

const command = process.argv[2];
if (command === 'setup' || command === 'doctor') {
  runCliCommand(process.argv.slice(2)).then(
    (code: number) => process.exit(code),
    (err: unknown) => {
      log(`  ${red('\u2717')} ${err instanceof Error ? err.message : err}`);
      process.exit(1);
    },
  );
} else {
  installServerLifecycle();
  boot();
}
