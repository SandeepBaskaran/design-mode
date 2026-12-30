// ============================================================
// Per-tenant agent presence. Driven by Redis TTL keys so the
// extension's side panel can tell whether an MCP agent has hit
// /api/mcp recently for this tenant. HTTP MCP has no formal
// session close, so we treat "any request within TTL_S" as
// "agent active".
// ============================================================

import { kv } from './kv.js';

const TTL_S = 300; // 5 minutes
const EXT_TTL_S = 40; // Refreshed by the 25s SSE heartbeat
const key = (tenantId: string) => `presence:${tenantId}`;
const extKey = (tenantId: string) => `ext_presence:${tenantId}`;

// Mark this tenant as having an active agent. Returns whether this
// was a 0→1 edge (key didn't exist before this call), so the caller
// can decide whether to push an AGENT_PRESENCE event to the
// extension's SSE stream.
export async function bumpPresence(tenantId: string): Promise<boolean> {
  const client = await kv();
  const k = key(tenantId);
  const existed = (await client.exists(k)) === 1;
  await client.set(k, '1', { EX: TTL_S });
  return !existed;
}

// Probe current presence — used by the SSE stream to send the
// initial state and to poll for transitions.
export async function getPresence(tenantId: string): Promise<boolean> {
  const client = await kv();
  return (await client.exists(key(tenantId))) === 1;
}

export type ExtensionPresenceState = 'offline' | 'online' | 'online_ack';

// Track whether an extension SSE stream is currently open for this tenant
// so /api/mcp can fast-fail (or serve cached snapshots) when offline instead
// of polling Redis for the full 12-second tool timeout.
// Value `'ack'` indicates an extension that sends RELAY_ACK on receipt.
export async function touchExtensionPresence(
  tenantId: string,
  ttlSeconds = EXT_TTL_S,
  opts?: { ackCapable?: boolean },
): Promise<void> {
  const client = await kv();
  const k = extKey(tenantId);
  let value = '1';
  if (opts?.ackCapable === true) {
    value = 'ack';
  } else if (opts?.ackCapable === undefined) {
    try {
      if ((await client.get(k)) === 'ack') value = 'ack';
    } catch { /* default to '1' */ }
  }
  await client.set(k, value, { EX: ttlSeconds });
}

export async function getExtensionPresenceState(tenantId: string): Promise<ExtensionPresenceState> {
  const client = await kv();
  const raw = await client.get(extKey(tenantId));
  if (raw === 'ack') return 'online_ack';
  if (raw) return 'online';
  return 'offline';
}

export async function getExtensionPresence(tenantId: string): Promise<boolean> {
  const client = await kv();
  return (await client.exists(extKey(tenantId))) === 1;
}

export async function clearExtensionPresence(tenantId: string): Promise<void> {
  const client = await kv();
  await client.del(extKey(tenantId));
}
