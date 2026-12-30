// ============================================================
// Design Mode Cloud — relay store.
//
// One Redis instance holds everything: tokens, per-tenant inbound
// queue, per-tenant/requestId outbound responses, and the daily quota counter.
// Provisioned via the Vercel Marketplace Redis integration, which
// auto-injects REDIS_URL.
//
// Inbound (cloud → extension):
//   RPUSH inbound:{tenantId}  the JSON message
//   EXPIRE the list to 60 s so abandoned tenants don't leak entries
//   LPOP up to N at a time on the SSE handler's poll cycle
//
// Outbound (extension → cloud, request/response):
//   SET resp:{tenantId}:{requestId}  the JSON reply, EX 60 s
//   The MCP route GETs that key in a poll loop, deletes on hit
// ============================================================

import { kv } from './kv.js';
import { logEvent } from './log.js';

export const STREAM_TTL_S = 60;
export const SNAPSHOT_TTL_S = 1800; // 30 minutes
export const CLIENT_INFO_TTL_S = 86_400; // 24 hours
export const POLL_INTERVAL_MS = 250;
export const ACTIVE_POLL_MS = 50;
export const RESPONSE_POLL_MS = 50;

export function inboundKey(tenantId: string): string { return `inbound:${tenantId}`; }
export function ackKey(tenantId: string, requestId: string): string { return `ack:${tenantId}:${requestId}`; }
export function responseKey(tenantId: string, requestId: string): string { return `resp:${tenantId}:${requestId}`; }
export function snapshotKey(tenantId: string): string { return `snapshot:${tenantId}`; }
export function clientInfoKey(tenantId: string, sessionId: string): string {
  return `client_info:${tenantId}:${sessionId}`;
}

export interface SessionClientInfo {
  name: string;
  version?: string;
}

export interface TenantSnapshot {
  cachedAt: string;
  changes?: any;
  handoff?: any;
  summary?: any;
}

export interface RelayMessage {
  type: string;
  requestId?: string;
  responseTo?: string;
  payload?: any;
}

export async function publishInbound(tenantId: string, msg: RelayMessage): Promise<void> {
  const c = await kv();
  const key = inboundKey(tenantId);
  await c.multi()
    .rPush(key, JSON.stringify(msg))
    .expire(key, STREAM_TTL_S)
    .exec();
}

export async function publishAck(tenantId: string, requestId: string): Promise<void> {
  const c = await kv();
  await c.set(ackKey(tenantId, requestId), '1', { EX: STREAM_TTL_S });
}

export async function publishResponse(tenantId: string, requestId: string, msg: RelayMessage): Promise<void> {
  const c = await kv();
  await c.set(responseKey(tenantId, requestId), JSON.stringify(msg), { EX: STREAM_TTL_S });
}

export async function* readInbound(opts: {
  tenantId: string;
  signal?: AbortSignal;
  pollMs?: number;
  isAuthorized?: () => Promise<boolean>;
}): AsyncGenerator<RelayMessage, void, void> {
  const c = await kv();
  const key = inboundKey(opts.tenantId);
  const idlePollMs = opts.pollMs ?? POLL_INTERVAL_MS;
  const activePollMs = Math.min(idlePollMs, ACTIVE_POLL_MS);
  let activeTicks = 0;
  while (!opts.signal?.aborted) {
    if (opts.isAuthorized && !(await opts.isAuthorized())) return;
    if (opts.signal?.aborted) return;
    let drained = false;
    try {
      // node-redis v4: typed lPop only takes a key. The Redis ≥6.2 LPOP
      // count form is reachable via sendCommand and is much cheaper than
      // looping single-pops at every poll tick.
      const raw = (await c.sendCommand(['LPOP', key, '16'])) as string[] | string | null;
      const items: string[] = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
      for (const item of items) {
        if (typeof item !== 'string') continue;
        try { yield JSON.parse(item) as RelayMessage; }
        catch { logEvent('relay.inbound.malformed', { tenantId: opts.tenantId, byteCount: Buffer.byteLength(item, 'utf8') }); }
      }
      if (items.length > 0) activeTicks = 10;
      drained = items.length === 0;
    } catch {
      drained = true;
    }
    if (drained) {
      const waitMs = activeTicks > 0 ? activePollMs : idlePollMs;
      if (activeTicks > 0) activeTicks--;
      await new Promise(r => setTimeout(r, waitMs));
    }
  }
}

export class RelayAckTimeoutError extends Error {
  constructor(message = 'Extension did not acknowledge relay request in time.') {
    super(message);
    this.name = 'RelayAckTimeoutError';
  }
}

export async function awaitResponse(
  tenantId: string,
  requestId: string,
  timeoutMs: number,
  opts?: { ackTimeoutMs?: number },
): Promise<RelayMessage> {
  const c = await kv();
  const key = responseKey(tenantId, requestId);
  const aKey = ackKey(tenantId, requestId);
  const started = Date.now();
  const deadline = started + timeoutMs;
  const ackDeadline = opts?.ackTimeoutMs && opts.ackTimeoutMs > 0
    ? Math.min(deadline, started + opts.ackTimeoutMs)
    : null;
  let acked = false;
  while (Date.now() < deadline) {
    const raw = await c.get(key);
    if (typeof raw === 'string') {
      try { await c.del(key); } catch { /* non-fatal */ }
      if (acked) {
        try { await c.del(aKey); } catch { /* non-fatal */ }
      }
      try { return JSON.parse(raw) as RelayMessage; } catch { return { type: 'invalid' }; }
    }
    if (ackDeadline !== null && !acked) {
      const ackRaw = await c.get(aKey);
      if (typeof ackRaw === 'string') {
        acked = true;
        try { await c.del(aKey); } catch { /* non-fatal */ }
      } else if (Date.now() >= ackDeadline) {
        throw new RelayAckTimeoutError();
      }
    }
    const nextCap = !acked && ackDeadline !== null ? Math.min(deadline, ackDeadline) : deadline;
    await new Promise(r => setTimeout(r, Math.min(RESPONSE_POLL_MS, Math.max(10, nextCap - Date.now()))));
  }
  throw new Error('Timed out waiting for extension response.');
}

export async function getTenantSnapshot(tenantId: string): Promise<TenantSnapshot | null> {
  try {
    const c = await kv();
    const raw = await c.get(snapshotKey(tenantId));
    if (typeof raw !== 'string') return null;
    return JSON.parse(raw) as TenantSnapshot;
  } catch {
    return null;
  }
}

export async function saveTenantSnapshot(
  tenantId: string,
  patch: Partial<Omit<TenantSnapshot, 'cachedAt'>>,
): Promise<void> {
  try {
    const c = await kv();
    const existing = (await getTenantSnapshot(tenantId)) || { cachedAt: new Date().toISOString() };
    const next: TenantSnapshot = {
      ...existing,
      ...patch,
      cachedAt: new Date().toISOString(),
    };
    await c.set(snapshotKey(tenantId), JSON.stringify(next), { EX: SNAPSHOT_TTL_S });
  } catch {
    /* non-fatal */
  }
}

export async function clearTenantSnapshot(tenantId: string): Promise<void> {
  try {
    const c = await kv();
    await c.del(snapshotKey(tenantId));
  } catch {
    /* non-fatal */
  }
}

export async function saveSessionClientInfo(
  tenantId: string,
  sessionId: string | undefined,
  info: { name?: string; version?: string },
): Promise<void> {
  if (!sessionId || !info.name) return;
  try {
    const c = await kv();
    const payload: SessionClientInfo = info.version ? { name: info.name, version: info.version } : { name: info.name };
    await c.set(clientInfoKey(tenantId, sessionId), JSON.stringify(payload), { EX: CLIENT_INFO_TTL_S });
  } catch {
    /* non-fatal */
  }
}

export async function getSessionClientInfo(
  tenantId: string,
  sessionId: string | undefined,
): Promise<SessionClientInfo | null> {
  if (!sessionId) return null;
  try {
    const c = await kv();
    const raw = await c.get(clientInfoKey(tenantId, sessionId));
    if (typeof raw !== 'string') return null;
    const parsed = JSON.parse(raw) as Partial<SessionClientInfo>;
    return typeof parsed?.name === 'string' && parsed.name ? { name: parsed.name, version: parsed.version } : null;
  } catch {
    return null;
  }
}
