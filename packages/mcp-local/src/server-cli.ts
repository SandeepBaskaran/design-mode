import { spawn } from 'node:child_process';
import {
  LOOPBACK_HOST,
  probeOwnerHealth,
  probePortOccupant,
  requestOwnerShutdown,
  type OwnerHealth,
} from './owner-bridge.js';
import { MCP_HTTP_PATH } from './streamable-http.js';

export const DEFAULT_SERVER_PORT = 9960;

export interface LifecycleCommandOptions {
  port: number;
  json: boolean;
  help: boolean;
}

export function parseLifecycleArgs(
  argv: string[],
  defaultPort: number = parseInt(process.env.DM_PORT || String(DEFAULT_SERVER_PORT), 10),
): LifecycleCommandOptions {
  let port = defaultPort;
  let json = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--json') json = true;
    else if (arg === '--port') {
      const value = argv[++i];
      if (!value || value.startsWith('-')) throw new Error('Missing value for --port');
      if (!/^\d+$/.test(value)) throw new Error(`Invalid port: ${value}`);
      port = Number(value);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port: ${port}`);
  }
  return { port, json, help };
}

export function buildServeSpawnArgs(scriptPath: string, port: number): string[] {
  const baseArgs = [scriptPath, 'serve', '--port', String(port)];
  return /\.ts$/i.test(scriptPath) ? ['--import', 'tsx', ...baseArgs] : baseArgs;
}

export function serverEndpointUrls(port: number) {
  return {
    mcpUrl: `http://${LOOPBACK_HOST}:${port}${MCP_HTTP_PATH}`,
    wsUrl: `ws://${LOOPBACK_HOST}:${port}`,
  };
}

export function lifecycleHelp(command: 'serve' | 'start' | 'status' | 'stop'): string {
  const descriptions: Record<typeof command, string> = {
    serve: 'Run the shared Streamable HTTP + WebSocket Local MCP server in the foreground.',
    start: 'Start the shared Streamable HTTP + WebSocket Local MCP server in the background.',
    status: 'Check whether the shared Local MCP server and browser extension are connected.',
    stop: 'Gracefully stop a running Local MCP server on the target port.',
  };
  const lines = [
    `Usage: design-mode-mcp ${command} [options]`,
    '',
    descriptions[command],
    '',
    '  --port <n>  Local server port (default: DM_PORT or 9960)',
  ];
  if (command !== 'serve') {
    lines.push('  --json      Emit machine-readable JSON on stdout');
  }
  lines.push('  --help      Show this help');
  return lines.join('\n');
}

export function mainHelp(): string {
  return [
    'Usage: design-mode-mcp [command] [options]',
    '',
    'Commands:',
    '  (default)     Run Local MCP over stdio (auto-claims or attaches to localhost owner)',
    '  serve         Run shared Streamable HTTP (/mcp) + WebSocket server in foreground',
    '  start         Start shared Streamable HTTP (/mcp) + WebSocket server in background',
    '  status        Show running server, extension connectivity, and MCP endpoint URL',
    '  stop          Stop a running Design Mode Local MCP server',
    '  setup         Preview or write project-local agent config (--http for Streamable HTTP)',
    '  doctor        Verify CLI path and localhost owner/extension health',
    '',
    'Options:',
    '  --http        Alias for `serve` (foreground Streamable HTTP + WebSocket server)',
    '  --port <n>    Override DM_PORT (default: 9960)',
    '  --help        Show this help',
  ].join('\n');
}

function ownerPayload(port: number, health: OwnerHealth, extra: Record<string, unknown> = {}) {
  const { mcpUrl, wsUrl } = serverEndpointUrls(port);
  return {
    ok: true,
    status: 'running',
    port,
    pid: health.pid,
    version: health.version,
    mcpUrl: health.mcpPath ? mcpUrl : null,
    wsUrl,
    extensionConnected: health.extensionConnected,
    httpSessions: health.httpSessions ?? 0,
    ...extra,
  };
}

export async function runStartCommand(
  opts: LifecycleCommandOptions,
  deps: {
    scriptPath: string;
    execPath?: string;
    stdout?: (s: string) => void;
    stderr?: (s: string) => void;
    timeoutMs?: number;
  },
): Promise<number> {
  const out = deps.stdout ?? ((s: string) => process.stdout.write(`${s}\n`));
  const errOut = deps.stderr ?? ((s: string) => console.error(s));
  if (opts.help) {
    errOut(lifecycleHelp('start'));
    return 0;
  }

  const probe = await probePortOccupant(opts.port);
  if (probe.kind === 'foreign') {
    const msg = `Port ${opts.port} is occupied by another process that is not Design Mode.`;
    if (opts.json) out(JSON.stringify({ ok: false, status: 'conflict', port: opts.port, error: msg }));
    else errOut(`  ✗ ${msg} Stop it or pass --port <free-port>.`);
    return 1;
  }

  if (probe.kind === 'owner') {
    if (!probe.health.mcpPath) {
      const msg = `An existing owner (pid ${probe.health.pid}) on port ${opts.port} does not expose ${MCP_HTTP_PATH}. Stop it or pass --port <free-port>.`;
      if (opts.json) out(JSON.stringify({ ok: false, status: 'upgrade_required', port: opts.port, pid: probe.health.pid, error: msg }));
      else errOut(`  ✗ ${msg}`);
      return 1;
    }
    const payload = ownerPayload(opts.port, probe.health, { alreadyRunning: true });
    if (opts.json) out(JSON.stringify(payload));
    else errOut(`  ✓ Design Mode MCP server already running (pid ${probe.health.pid}) at ${payload.mcpUrl}`);
    return 0;
  }

  const execPath = deps.execPath ?? process.execPath;
  const spawnArgs = buildServeSpawnArgs(deps.scriptPath, opts.port);
  let childExited = false;
  let childExitCode: number | null = null;
  const child = spawn(execPath, spawnArgs, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, DM_PORT: String(opts.port) },
  });
  child.once('exit', (code) => {
    childExited = true;
    childExitCode = code;
  });
  child.unref();

  const deadline = Date.now() + (deps.timeoutMs ?? 5_000);
  while (Date.now() < deadline) {
    const health = await probeOwnerHealth(opts.port, 300);
    if (health) {
      const payload = ownerPayload(opts.port, health, { alreadyRunning: false });
      if (opts.json) out(JSON.stringify(payload));
      else {
        errOut(`  ✓ Design Mode MCP server started (pid ${health.pid})`);
        errOut(`    Streamable HTTP: ${payload.mcpUrl}`);
        errOut(`    Extension WS:    ${payload.wsUrl}`);
      }
      return 0;
    }
    if (childExited) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  const reason = childExited
    ? `Server process exited before becoming ready (code ${childExitCode ?? 'unknown'}).`
    : `Timed out waiting for Design Mode MCP server on port ${opts.port}.`;
  if (opts.json) out(JSON.stringify({ ok: false, status: 'failed', port: opts.port, error: reason }));
  else errOut(`  ✗ ${reason}`);
  return 1;
}

export async function runStatusCommand(
  opts: LifecycleCommandOptions,
  deps: { stdout?: (s: string) => void; stderr?: (s: string) => void } = {},
): Promise<number> {
  const out = deps.stdout ?? ((s: string) => process.stdout.write(`${s}\n`));
  const errOut = deps.stderr ?? ((s: string) => console.error(s));
  if (opts.help) {
    errOut(lifecycleHelp('status'));
    return 0;
  }

  const probe = await probePortOccupant(opts.port);
  if (probe.kind === 'owner') {
    const payload = ownerPayload(opts.port, probe.health);
    if (opts.json) out(JSON.stringify(payload));
    else {
      errOut('Design Mode MCP status');
      errOut(`  Status:     running (pid ${probe.health.pid})`);
      errOut(`  MCP HTTP:   ${payload.mcpUrl ?? 'disabled (stdio-only owner)'}`);
      errOut(`  WebSocket:  ${payload.wsUrl}`);
      errOut(`  Extension:  ${probe.health.extensionConnected ? 'connected' : 'disconnected'}`);
      errOut(`  Sessions:   ${payload.httpSessions} HTTP`);
    }
    return 0;
  }

  if (probe.kind === 'foreign') {
    const msg = `Port ${opts.port} is occupied by a non-Design-Mode process.`;
    if (opts.json) out(JSON.stringify({ ok: false, status: 'foreign', port: opts.port, error: msg }));
    else errOut(`  ✗ ${msg}`);
    return 1;
  }

  const msg = `Design Mode MCP server is not running on port ${opts.port}.`;
  if (opts.json) out(JSON.stringify({ ok: false, status: 'stopped', port: opts.port, error: msg }));
  else errOut(`Design Mode MCP status\n  Status:     stopped (port ${opts.port})`);
  return 1;
}

export async function runStopCommand(
  opts: LifecycleCommandOptions,
  deps: { stdout?: (s: string) => void; stderr?: (s: string) => void } = {},
): Promise<number> {
  const out = deps.stdout ?? ((s: string) => process.stdout.write(`${s}\n`));
  const errOut = deps.stderr ?? ((s: string) => console.error(s));
  if (opts.help) {
    errOut(lifecycleHelp('stop'));
    return 0;
  }

  const result = await requestOwnerShutdown(opts.port);
  if (result.stopped) {
    if (opts.json) out(JSON.stringify({ ok: true, status: 'stopped', port: opts.port, pid: result.pid }));
    else errOut(`  ✓ Stopped Design Mode MCP server on port ${opts.port} (pid ${result.pid})`);
    return 0;
  }
  if (result.reason === 'not_running') {
    if (opts.json) out(JSON.stringify({ ok: true, status: 'not_running', port: opts.port }));
    else errOut(`  • No Design Mode MCP server running on port ${opts.port}`);
    return 0;
  }
  const msg = result.reason === 'foreign'
    ? `Port ${opts.port} is occupied by another process that is not Design Mode; refusing to stop it.`
    : `Timed out waiting for Design Mode MCP server (pid ${result.pid}) on port ${opts.port} to exit.`;
  if (opts.json) out(JSON.stringify({ ok: false, status: result.reason, port: opts.port, error: msg }));
  else errOut(`  ✗ ${msg}`);
  return 1;
}
