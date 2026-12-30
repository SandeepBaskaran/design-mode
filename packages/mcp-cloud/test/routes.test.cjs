const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const { resolve, dirname } = require('node:path');
const { gunzipSync } = require('node:zlib');
const Module = require('node:module');
const ts = require('typescript');

function decodeBody(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') return JSON.parse(raw);
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  return JSON.parse(text);
}

function loadMcpCloud(extraOverrides = {}) {
  const values = new Map();
  const inbound = [];
  const redis = {
    async get(key) { return values.get(key) ?? null; },
    async set(key, value, options) {
      if (options?.XX && !values.has(key)) return null;
      values.set(key, value);
      return 'OK';
    },
    async del(key) { return Number(values.delete(key)); },
    async exists(key) { return Number(values.has(key)); },
    async expire() { return true; },
    async incr(key) {
      const value = Number(values.get(key) ?? 0) + 1;
      values.set(key, String(value));
      return value;
    },
    async rPush(key, raw) { inbound.push({ key, message: JSON.parse(raw) }); return inbound.length; },
    multi() {
      const commands = [];
      return {
        rPush(...args) { commands.push(() => redis.rPush(...args)); return this; },
        expire(...args) { commands.push(() => redis.expire(...args)); return this; },
        async exec() { return Promise.all(commands.map(c => c())); },
      };
    },
  };
  const root = resolve(__dirname, '..');
  const modules = new Map([
    [resolve(root, 'lib/kv.ts'), extraOverrides.kv ?? { kv: async () => redis }],
    [resolve(root, 'lib/log.ts'), { logEvent() {} }],
  ]);
  for (const [rel, exp] of Object.entries(extraOverrides)) {
    if (rel === 'kv') continue;
    modules.set(resolve(root, rel), exp);
  }
  function load(file) {
    const filename = resolve(root, file);
    if (modules.has(filename)) return modules.get(filename);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: filename,
    }).outputText;
    const mod = new Module(filename, module);
    mod.filename = filename;
    mod.paths = Module._nodeModulePaths(dirname(filename));
    mod.require = (id) => id.startsWith('.')
      ? load(resolve(dirname(filename), id.replace(/\.js$/, '.ts')))
      : require(id);
    modules.set(filename, mod.exports);
    mod._compile(compiled, filename);
    return mod.exports;
  }
  return { load, values, inbound };
}

test('lib/cors sets wildcard CORS headers, preflight 204, and preserves response status/body', async () => {
  const f = loadMcpCloud();
  const cors = f.load('lib/cors.ts');
  const headers = cors.corsHeaders();
  assert.equal(headers['Access-Control-Allow-Origin'], '*');
  assert.match(headers['Access-Control-Allow-Headers'], /Authorization/);

  const pre = cors.preflight();
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), '*');

  const wrapped = cors.withCors(new Response('created', { status: 201, headers: { 'x-custom': '1' } }));
  assert.equal(wrapped.status, 201);
  assert.equal(wrapped.headers.get('x-custom'), '1');
  assert.equal(wrapped.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(await wrapped.text(), 'created');
});

test('lib/kv rejects clearly when REDIS_URL is unset', async () => {
  const prevUrl = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  try {
    const root = resolve(__dirname, '..');
    const filename = resolve(root, 'lib/kv.ts');
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: filename,
    }).outputText;
    const mod = new Module(filename, module);
    mod.filename = filename;
    mod.paths = Module._nodeModulePaths(dirname(filename));
    mod._compile(compiled, filename);
    await assert.rejects(mod.exports.kv(), /REDIS_URL must be set/);
  } finally {
    if (prevUrl === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = prevUrl;
  }
});

test('auth/register and auth/revoke enforce HTTP methods, CORS, token minting, and revocation', async () => {
  const f = loadMcpCloud();
  const register = f.load('api/auth/register.ts');
  const revoke = f.load('api/auth/revoke.ts');
  const auth = f.load('lib/auth.ts');

  assert.equal((await register.GET()).status, 405);
  assert.equal((await register.OPTIONS()).status, 204);
  assert.equal((await revoke.GET()).status, 405);
  assert.equal((await revoke.OPTIONS()).status, 204);

  const badRevoke = await revoke.POST(new Request('https://mcp.test/api/auth/revoke', { method: 'POST' }));
  assert.equal(badRevoke.status, 401);

  const regRes = await register.POST(new Request('https://mcp.test/api/auth/register', {
    method: 'POST',
    headers: { host: 'mcp.designmode.app', 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.1' },
  }));
  assert.equal(regRes.status, 200);
  const reg = await regRes.json();
  assert.ok(reg.token.startsWith('dm_'));
  assert.ok(reg.tenantId.startsWith('t_'));
  assert.equal(reg.mcpUrl, 'https://mcp.designmode.app/mcp');
  assert.ok(await auth.verifyToken(reg.token));

  const revRes = await revoke.POST(new Request('https://mcp.test/api/auth/revoke', {
    method: 'POST',
    headers: { authorization: `Bearer ${reg.token}` },
  }));
  assert.equal(revRes.status, 200);
  assert.equal((await revRes.json()).ok, true);
  assert.equal(await auth.verifyToken(reg.token), null);
});

function isPosthogUrl(url) {
  try {
    return new URL(String(url)).origin === 'https://us.i.posthog.com';
  } catch {
    return false;
  }
}

function createPosthogFetchStub(capturedBatches) {
  return async (url, init) => {
    if (isPosthogUrl(url)) {
      const body = decodeBody(init?.body);
      capturedBatches.push(body);
      const results = {};
      for (const item of body.batch || []) if (item?.uuid) results[item.uuid] = { result: 'ok' };
      return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };
}

test('api/mcp handles GET 405, OPTIONS 204, parse errors (-32700), ping, unknown method (-32601), invalid_args, and unknown tools', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevFetch = globalThis.fetch;
  process.env.POSTHOG_PROJECT_TOKEN = 'phc_test_routes_token_123';
  const capturedBatches = [];
  globalThis.fetch = createPosthogFetchStub(capturedBatches);

  try {
    const f = loadMcpCloud();
    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_routes_tok', 't_routes');
    const mcp = f.load('api/mcp.ts');

    const getRes = await mcp.GET();
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get('Allow'), 'POST');
    assert.equal((await mcp.OPTIONS()).status, 204);

    const unauth = await mcp.POST(new Request('https://relay.test/api/mcp', { method: 'POST', body: '{}' }));
    assert.equal(unauth.status, 401);

    const badJson = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_routes_tok', 'content-type': 'application/json' },
      body: '{not-json',
    }));
    assert.equal(badJson.status, 400);
    assert.equal((await badJson.json()).error.code, -32700);

    const callRpc = async (body) => (await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_routes_tok', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))).json();

    assert.deepEqual((await callRpc({ jsonrpc: '2.0', id: 1, method: 'ping' })).result, {});
    assert.equal((await callRpc({ jsonrpc: '2.0', id: 2, method: 'nope/method' })).error.code, -32601);

    // Invalid apply_changes arguments rejected before queueing to Redis
    const badApply = await callRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'apply_changes', arguments: { routeKey: 'javascript:alert(1)', changes: [{ elementId: 'e1', styles: { color: 'red' } }] } },
    });
    assert.equal(badApply.result.isError, true);
    assert.match(badApply.result.content[0].text, /Invalid tool arguments/);
    assert.equal(f.inbound.some(m => m.message?.type === 'CLOUD_APPLY_CHANGES'), false);

    // Unknown tool routes to $mcp_unknown_tool
    const unknown = await callRpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'does_not_exist', arguments: {} },
    });
    assert.equal(unknown.result.isError, true);

    const events = capturedBatches.flatMap(b => Array.isArray(b.batch) ? b.batch : [b]);
    const badApplyEvent = events.find(e => e.event === '$mcp_tool_call' && e.properties?.$mcp_tool_name === 'apply_changes');
    assert.equal(badApplyEvent.properties.$mcp_is_error, true);
    assert.equal(badApplyEvent.properties.$mcp_error_type, 'invalid_args');
    assert.equal(badApplyEvent.properties.$mcp_intent_source, 'inferred');
    assert.ok(events.some(e => e.event === '$mcp_unknown_tool' && e.properties?.$mcp_tool_name === 'does_not_exist'));

    const protoErrors = events.filter(e => e.event === 'dm_mcp_protocol_error').map(e => e.properties.error_code);
    assert.ok(protoErrors.includes('http_method_not_allowed'));
    assert.ok(protoErrors.includes('auth_missing_token'));
    assert.ok(protoErrors.includes('json_parse_error'));
    assert.ok(protoErrors.includes('rpc_method_not_found'));
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
  }
});

test('api/mcp records rate_limited and quota_exceeded errors with inferred intent', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevFetch = globalThis.fetch;
  process.env.POSTHOG_PROJECT_TOKEN = 'phc_test_quota_token_123';
  const capturedBatches = [];
  globalThis.fetch = createPosthogFetchStub(capturedBatches);

  let burstAllow = false;
  let quotaAllow = true;
  try {
    const f = loadMcpCloud({
      'lib/quota.ts': {
        BURST_LIMIT: 10,
        BURST_WINDOW_S: 10,
        consumeBurst: async () => burstAllow,
        consumeQuota: async () => ({ allowed: quotaAllow, used: 101, limit: 100, resetAt: Date.now() + 60_000 }),
        clientAddress: () => '127.0.0.1',
        consumeRegister: async () => ({ allowed: true, retryAfterS: 0 }),
      },
    });
    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_limit_tok', 't_limit');
    const mcp = f.load('api/mcp.ts');

    const postCall = (id, name) => mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_limit_tok', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } }),
    })).then(r => r.json());

    const burstRes = await postCall(1, 'get_changes');
    assert.equal(burstRes.result.isError, true);
    assert.match(burstRes.result.content[0].text, /Slow down/);

    burstAllow = true;
    quotaAllow = false;
    const quotaRes = await postCall(2, 'get_session_summary');
    assert.equal(quotaRes.result.isError, true);
    assert.match(quotaRes.result.content[0].text, /Daily limit reached/);

    const events = capturedBatches.flatMap(b => Array.isArray(b.batch) ? b.batch : [b]);
    const burstEv = events.find(e => e.event === '$mcp_tool_call' && e.properties?.$mcp_error_type === 'rate_limited');
    const quotaEv = events.find(e => e.event === '$mcp_tool_call' && e.properties?.$mcp_error_type === 'quota_exceeded');
    assert.equal(burstEv.properties.$mcp_intent, 'Read pending design-token, style, DOM edits, and comments');
    assert.equal(burstEv.properties.$mcp_intent_source, 'inferred');
    assert.equal(quotaEv.properties.$mcp_intent, 'Check extension connection status and active edit counts');
    assert.equal(quotaEv.properties.$mcp_intent_source, 'inferred');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
  }
});

test('api/mcp sets default daily quota to 100, quiets MCP spec probes, and maps mark_comment_resolved errors cleanly', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevQuota = process.env.DM_DAILY_QUOTA;
  const prevFetch = globalThis.fetch;
  delete process.env.DM_DAILY_QUOTA;
  process.env.POSTHOG_PROJECT_TOKEN = 'phc_test_probes_token_123';
  const capturedBatches = [];
  globalThis.fetch = createPosthogFetchStub(capturedBatches);

  try {
    const f = loadMcpCloud();
    const quota = f.load('lib/quota.ts');
    assert.equal(quota.DAILY_TOOL_CALL_LIMIT, 100);

    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_probe_tok', 't_probe');
    const mcp = f.load('api/mcp.ts');
    const presence = f.load('lib/presence.ts');
    const store = f.load('lib/store.ts');

    // Streamable HTTP SSE probe (GET with Accept: text/event-stream) returns 405 without protocol error noise
    const sseProbe = await mcp.GET(new Request('https://relay.test/api/mcp', {
      method: 'GET',
      headers: { accept: 'text/event-stream', 'user-agent': 'codex/1.0' },
    }));
    assert.equal(sseProbe.status, 405);

    const postRpc = (body) => mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_probe_tok', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));

    // Notifications and standard optional list methods stay quiet and spec-compliant
    assert.equal((await postRpc({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' })).status, 204);
    assert.equal((await postRpc({ jsonrpc: '2.0', method: 'notifications/trae/session_stop' })).status, 204);
    assert.deepEqual((await (await postRpc({ jsonrpc: '2.0', id: 10, method: 'resources/list' })).json()).result, { resources: [] });
    assert.deepEqual((await (await postRpc({ jsonrpc: '2.0', id: 11, method: 'resources/templates/list' })).json()).result, { resourceTemplates: [] });
    assert.deepEqual((await (await postRpc({ jsonrpc: '2.0', id: 12, method: 'prompts/list' })).json()).result, { prompts: [] });
    assert.equal((await (await postRpc({ jsonrpc: '2.0', id: 13, method: 'server/discover' })).json()).error.code, -32601);

    // Empty commentId rejected locally as invalid_args
    const emptyComment = await (await postRpc({
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'mark_comment_resolved', arguments: { commentId: '   ' } },
    })).json();
    assert.equal(emptyComment.result.isError, true);

    // Missing comment reply (`{ ok: false }` from older/newer extension) maps to comment_not_found
    await presence.touchExtensionPresence('t_probe', 40);
    const pendingResolve = postRpc({
      jsonrpc: '2.0',
      id: 15,
      method: 'tools/call',
      params: { name: 'mark_comment_resolved', arguments: { commentId: 'c_missing' } },
    });
    for (let i = 0; i < 200 && !f.inbound.some(m => m.message?.requestId); i++) {
      await new Promise(r => setTimeout(r, 5));
    }
    const reqMsg = f.inbound.find(m => m.message?.requestId).message;
    await store.publishResponse('t_probe', reqMsg.requestId, {
      type: 'RELAY_RESPONSE',
      responseTo: reqMsg.requestId,
      payload: { ok: false, errorCode: 'comment_not_found', error: 'No comment found with id c_missing' },
    });
    const resolvedRes = await (await pendingResolve).json();
    assert.equal(resolvedRes.result.isError, true);
    assert.match(resolvedRes.result.content[0].text, /No comment found/);

    const events = capturedBatches.flatMap(b => Array.isArray(b.batch) ? b.batch : [b]);
    assert.equal(events.some(e => e.event === 'dm_mcp_protocol_error'), false);
    const notFoundEv = events.find(e => e.event === '$mcp_tool_call' && e.properties?.$mcp_error_subcode === 'comment_not_found');
    assert.ok(notFoundEv);
    assert.equal(notFoundEv.properties.$mcp_error_type, 'browser_error');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
    if (prevQuota === undefined) delete process.env.DM_DAILY_QUOTA;
    else process.env.DM_DAILY_QUOTA = prevQuota;
  }
});
