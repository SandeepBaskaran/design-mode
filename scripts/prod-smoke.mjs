#!/usr/bin/env node
/**
 * Synthetic production smoke check for https://designmode.app and https://mcp.designmode.app.
 * Safe, read-only, zero credentials: verifies live HTTP status codes and protocol contracts.
 *
 *   npm run prod:smoke
 */

import assert from 'node:assert/strict';

const SITE_ORIGIN = process.env.DM_SITE_ORIGIN || 'https://designmode.app';
const MCP_ORIGIN = process.env.DM_MCP_ORIGIN || 'https://mcp.designmode.app';
const TIMEOUT_MS = Number(process.env.DM_SMOKE_TIMEOUT_MS || 10_000);

async function timedFetch(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return res;
}

const siteRoutes = ['/', '/mcp', '/demo', '/changelog', '/privacy', '/sitemap.xml'];
for (const path of siteRoutes) {
  const url = `${SITE_ORIGIN}${path}`;
  const res = await timedFetch(url);
  assert.equal(res.status, 200, `Expected 200 for ${url}, got ${res.status}`);
  console.log(`✓ ${url} -> ${res.status}`);
}

const getMcp = await timedFetch(`${MCP_ORIGIN}/api/mcp`);
assert.equal(getMcp.status, 405, `Expected GET /api/mcp -> 405, got ${getMcp.status}`);
assert.equal(getMcp.headers.get('allow'), 'POST');
console.log(`✓ GET ${MCP_ORIGIN}/api/mcp -> 405 (Allow: POST)`);

const unauthMcp = await timedFetch(`${MCP_ORIGIN}/api/mcp`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
});
assert.equal(unauthMcp.status, 401, `Expected unauthenticated POST /api/mcp -> 401, got ${unauthMcp.status}`);
console.log(`✓ POST ${MCP_ORIGIN}/api/mcp (unauthenticated) -> 401`);

const getReg = await timedFetch(`${MCP_ORIGIN}/api/auth/register`);
assert.equal(getReg.status, 405, `Expected GET /api/auth/register -> 405, got ${getReg.status}`);
console.log(`✓ GET ${MCP_ORIGIN}/api/auth/register -> 405`);
