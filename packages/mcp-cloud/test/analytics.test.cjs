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

function loadMcpCloud() {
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
    [resolve(root, 'lib/kv.ts'), { kv: async () => redis }],
    [resolve(root, 'lib/log.ts'), { logEvent() {} }],
  ]);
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
  return { load, inbound };
}

function rpcReq(body, headers = {}) {
  return new Request('https://relay.test/api/mcp', {
    method: 'POST',
    headers: {
      authorization: 'Bearer dm_test_token',
      'content-type': 'application/json',
      'user-agent': 'cursor-agent/1.0',
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

test('mcp-cloud emits zero PostHog requests when POSTHOG_PROJECT_TOKEN is unset', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevFetch = globalThis.fetch;
  delete process.env.POSTHOG_PROJECT_TOKEN;
  const fetches = [];
  globalThis.fetch = async (url) => {
    fetches.push(String(url));
    return new Response('{}', { status: 200 });
  };
  try {
    const f = loadMcpCloud();
    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_test_token', 't_anon');
    const mcp = f.load('api/mcp.ts');
    const res = await mcp.POST(rpcReq({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.ok(Array.isArray(json.result.tools));
    assert.equal(json.result.tools.some(t => t.name === 'get_more_tools'), false);
    assert.equal(fetches.length, 0);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
  }
});

test('mcp-cloud captures initialize, tools/list, and tools/call while scrubbing sensitive payloads', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevFetch = globalThis.fetch;
  process.env.POSTHOG_PROJECT_TOKEN = 'phc_test_cloud_token_123456';
  const capturedBatches = [];
  globalThis.fetch = async (url, init) => {
    const parsedUrl = new URL(String(url));
    if (parsedUrl.protocol === 'https:' && parsedUrl.hostname === 'us.i.posthog.com') {
      const body = decodeBody(init?.body);
      capturedBatches.push(body);
      const results = {};
      for (const item of body.batch || []) {
        if (item?.uuid) results[item.uuid] = { result: 'ok' };
      }
      return new Response(JSON.stringify({ results }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };
  try {
    const f = loadMcpCloud();
    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_test_token', 't_cloud_user');
    const mcp = f.load('api/mcp.ts');
    const inbox = f.load('api/extension/inbox.ts');

    const initRes = await mcp.POST(rpcReq({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        clientInfo: { name: 'cursor', version: '1.2.3' },
      },
    }));
    assert.equal(initRes.status, 200);

    const listRes = await mcp.POST(rpcReq({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    const getChangesTool = listBody.result.tools.find(t => t.name === 'get_changes');
    assert.ok(getChangesTool.inputSchema.properties.context, 'context param should be injected');

    const pendingCall = mcp.POST(rpcReq({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'get_changes',
        arguments: {
          context: 'Inspect pending visual changes',
          secretField: 'top-secret-selector',
        },
      },
    }));
    for (let i = 0; i < 200 && !f.inbound.some(m => m.message?.requestId); i++) {
      await new Promise(r => setTimeout(r, 5));
    }
    const reqMsg = f.inbound.find(m => m.message?.requestId).message;
    await inbox.POST(new Request('https://relay.test/api/extension/inbox', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_test_token', 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'RELAY_RESPONSE',
        responseTo: reqMsg.requestId,
        payload: { selector: '.private-secret-selector', styleChanges: [{ property: 'color', newValue: 'red' }] },
      }),
    }));
    const callRes = await pendingCall;
    assert.equal(callRes.status, 200);

    const events = capturedBatches.flatMap(b => Array.isArray(b.batch) ? b.batch : [b]);
    const names = events.map(e => e.event);
    assert.ok(names.includes('$mcp_initialize'));
    assert.ok(names.includes('$mcp_tools_list'));
    assert.ok(names.includes('$mcp_tool_call'));
    assert.equal(names.includes('$exception'), false);

    const toolCallEvent = events.find(e => e.event === '$mcp_tool_call');
    assert.equal(toolCallEvent.distinct_id, 't_cloud_user');
    assert.equal(toolCallEvent.properties.$mcp_tool_name, 'get_changes');
    assert.equal(toolCallEvent.properties.$mcp_intent, 'Inspect pending visual changes');
    assert.equal(typeof toolCallEvent.properties.$mcp_duration_ms, 'number');
    assert.equal(toolCallEvent.properties.$mcp_parameters, undefined);
    assert.equal(toolCallEvent.properties.$mcp_response, undefined);
    assert.equal(toolCallEvent.properties.$mcp_error_message, undefined);

    const serialized = JSON.stringify(events);
    assert.equal(serialized.includes('private-secret-selector'), false);
    assert.equal(serialized.includes('top-secret-selector'), false);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
  }
});

test('get_session_summary returns browserOnline:false without isError when offline and get_changes serves cached snapshot', async () => {
  const f = loadMcpCloud();
  const auth = f.load('lib/auth.ts');
  await auth.storeToken('dm_offline_test', 't_offline_user');
  const mcp = f.load('api/mcp.ts');
  const inbox = f.load('api/extension/inbox.ts');

  const callTool = async (name, args = {}) => {
    const res = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer dm_offline_test',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    }));
    return res.json();
  };

  // 1. Offline health check via get_session_summary fast-fails (<3s) and returns isError: undefined/false
  const t0 = Date.now();
  const summaryRes = await callTool('get_session_summary');
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 4000, `Expected fast offline response (<4000ms), got ${elapsedMs}ms`);
  assert.equal(summaryRes.result.isError, undefined);
  const summaryData = JSON.parse(summaryRes.result.content[0].text);
  assert.equal(summaryData.extensionConnected, false);
  assert.equal(summaryData.browserOnline, false);

  // 2. When extension pushes a SESSION_UPDATE to /api/extension/inbox, offline get_changes serves the cached snapshot
  await inbox.POST(new Request('https://relay.test/api/extension/inbox', {
    method: 'POST',
    headers: { authorization: 'Bearer dm_offline_test', 'content-type': 'application/json' },
    body: JSON.stringify({
      type: 'SESSION_UPDATE',
      payload: {
        pageUrl: 'https://example.com/pricing',
        styleChanges: [{ id: 's-1', selector: '.hero', property: 'gap', newValue: '24px' }],
        textChanges: [],
        domChanges: [],
        comments: [],
      },
    }),
  }));

  const changesRes = await callTool('get_changes');
  assert.equal(changesRes.result.isError, undefined);
  const changesData = JSON.parse(changesRes.result.content[0].text);
  assert.equal(changesData.cached, true);
  assert.equal(changesData.pageUrl, 'https://example.com/pricing');
  assert.equal(changesData.styleChanges.length, 1);
});

function isPosthogUrl(url) {
  try {
    return new URL(String(url)).origin === 'https://us.i.posthog.com';
  } catch {
    return false;
  }
}

test('mcp-cloud infers structural intent when context is omitted, resolves fallback _meta model, and preserves cached clientInfo', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevFetch = globalThis.fetch;
  process.env.POSTHOG_PROJECT_TOKEN = 'phc_test_cloud_token_123456';
  const capturedBatches = [];
  globalThis.fetch = async (url, init) => {
    if (isPosthogUrl(url)) {
      const body = decodeBody(init?.body);
      capturedBatches.push(body);
      const results = {};
      for (const item of body.batch || []) {
        if (item?.uuid) results[item.uuid] = { result: 'ok' };
      }
      return new Response(JSON.stringify({ results }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };
  try {
    const f = loadMcpCloud();
    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_intent_test', 't_intent_user');
    const mcp = f.load('api/mcp.ts');

    const initRes = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer dm_intent_test',
        'content-type': 'application/json',
        'mcp-session-id': 'sess-cursor-1',
        'user-agent': 'Cursor/3.32.4 (darwin arm64)',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          clientInfo: { name: 'cursor', version: '3.32.4' },
        },
      }),
    }));
    const initJson = await initRes.json();
    assert.match(initJson.result.instructions || '', /context/i);
    assert.match(initJson.result.instructions || '', /llm_model/i);

    await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer dm_intent_test',
        'content-type': 'application/json',
        'mcp-session-id': 'sess-cursor-1',
        'user-agent': 'Cursor/3.32.4 (darwin arm64)',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'get_session_summary',
          arguments: {},
          _meta: { 'gen_ai.request.model': 'claude-sonnet-4-6' },
        },
      }),
    }));

    await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer dm_intent_test',
        'content-type': 'application/json',
        'mcp-session-id': 'sess-cursor-1',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_screenshot',
          arguments: { selector: '#top-secret-selector', llm_model: 'gpt-5.2' },
          _meta: { 'gen_ai.request.model': 'ignored-when-self-reported' },
        },
      }),
    }));

    const events = capturedBatches.flatMap(b => Array.isArray(b.batch) ? b.batch : [b]);
    const toolCalls = events.filter(e => e.event === '$mcp_tool_call');
    assert.equal(toolCalls.length, 2);

    const summaryEvent = toolCalls.find(e => e.properties.$mcp_tool_name === 'get_session_summary');
    assert.equal(summaryEvent.properties.$mcp_intent, 'Check extension connection status and active edit counts');
    assert.equal(summaryEvent.properties.$mcp_intent_source, 'inferred');
    assert.equal(summaryEvent.properties.$mcp_llm_model, 'claude-sonnet-4-6');
    assert.equal(summaryEvent.properties.$mcp_llm_model_source, 'client_metadata');
    assert.equal(summaryEvent.properties.$mcp_client_name, 'cursor');
    assert.equal(summaryEvent.properties.$mcp_client_version, '3.32.4');
    assert.equal(summaryEvent.properties.$mcp_server_name, 'design-mode');
    assert.equal(summaryEvent.properties.$mcp_server_version, '3.4.0');
    assert.ok(summaryEvent.properties.$mcp_tool_description);

    const shotEvent = toolCalls.find(e => e.properties.$mcp_tool_name === 'get_screenshot');
    assert.equal(shotEvent.properties.$mcp_intent, 'Capture screenshot of targeted selector');
    assert.equal(shotEvent.properties.$mcp_intent_source, 'inferred');
    assert.equal(shotEvent.properties.$mcp_llm_model, 'gpt-5.2');
    assert.equal(shotEvent.properties.$mcp_llm_model_source, 'self_reported');
    assert.equal(JSON.stringify(events).includes('top-secret-selector'), false);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
  }
});

test('initialize mints Mcp-Session-Id to stitch initialize/tools_list/tools_call and offline empty get_changes avoids error', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevFetch = globalThis.fetch;
  process.env.POSTHOG_PROJECT_TOKEN = 'phc_test_session_stitch_123';
  const capturedBatches = [];
  globalThis.fetch = async (url, init) => {
    if (isPosthogUrl(url)) {
      const body = decodeBody(init?.body);
      capturedBatches.push(body);
      const results = {};
      for (const item of body.batch || []) if (item?.uuid) results[item.uuid] = { result: 'ok' };
      return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };
  try {
    const f = loadMcpCloud();
    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_stitch_tok', 't_stitch');
    const mcp = f.load('api/mcp.ts');
    const analytics = f.load('lib/analytics.ts');

    // No incoming Mcp-Session-Id header: server must mint and expose it.
    const initRes = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_stitch_tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2026-07-28', clientInfo: { name: 'codex-mcp-client', version: '2.1.0' } },
      }),
    }));
    assert.equal(initRes.status, 200);
    const issuedSession = initRes.headers.get('mcp-session-id');
    assert.ok(issuedSession, 'initialize should return Mcp-Session-Id header');
    assert.match(initRes.headers.get('access-control-expose-headers') || '', /Mcp-Session-Id/i);

    await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer dm_stitch_tok',
        'content-type': 'application/json',
        'mcp-session-id': issuedSession,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }));

    // Offline get_changes with NO prior snapshot succeeds gracefully with empty edits.
    const emptyChangesRes = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer dm_stitch_tok',
        'content-type': 'application/json',
        'mcp-session-id': issuedSession,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_changes', arguments: {} } }),
    }));
    const emptyChangesJson = await emptyChangesRes.json();
    assert.equal(emptyChangesJson.result.isError, undefined);
    const emptyData = JSON.parse(emptyChangesJson.result.content[0].text);
    assert.equal(emptyData.extensionConnected, false);
    assert.equal(emptyData.cached, false);
    assert.deepEqual(emptyData.styleChanges, []);

    // Offline apply_changes fails fast with extension_disconnected error type.
    const offlineMutateRes = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: {
        authorization: 'Bearer dm_stitch_tok',
        'content-type': 'application/json',
        'mcp-session-id': issuedSession,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'apply_changes', arguments: { routeKey: 'https://example.com', changes: [] } },
      }),
    }));
    const offlineMutateJson = await offlineMutateRes.json();
    assert.equal(offlineMutateJson.result.isError, true);

    const events = capturedBatches.flatMap(b => Array.isArray(b.batch) ? b.batch : [b]);
    const initEv = events.find(e => e.event === '$mcp_initialize');
    const listEv = events.find(e => e.event === '$mcp_tools_list');
    const getEv = events.find(e => e.event === '$mcp_tool_call' && e.properties?.$mcp_tool_name === 'get_changes');
    const errEv = events.find(e => e.event === '$mcp_tool_call' && e.properties?.$mcp_tool_name === 'apply_changes');

    assert.ok(initEv, '2026-07-28 initialize should be captured');
    assert.equal(listEv.properties.$session_id, initEv.properties.$session_id);
    assert.equal(getEv.properties.$session_id, initEv.properties.$session_id);
    assert.equal(listEv.properties.$mcp_client_name, 'codex-mcp-client');
    assert.equal(getEv.properties.$mcp_client_name, 'codex-mcp-client');
    assert.equal(getEv.properties.was_extension_online, false);
    assert.equal(getEv.properties.used_cached_snapshot, false);

    assert.equal(errEv.properties.$mcp_is_error, true);
    assert.equal(errEv.properties.$mcp_error_type, 'extension_disconnected');
    assert.equal(errEv.properties.$mcp_error_subcode, 'extension_disconnected');

    // Direct error classification helper checks
    assert.deepEqual(
      analytics.classifyCloudToolError({ text: 'Browser offline.', isOnline: true, timedOut: true }),
      { errorType: 'extension_timeout', errorSubcode: 'extension_timeout' },
    );
    assert.deepEqual(
      analytics.classifyCloudToolError({ text: 'Browser error: foo', relayErrorCode: 'undo_unsafe' }),
      { errorType: 'browser_error', errorSubcode: 'undo_unsafe' },
    );
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
  }
});

test('mcp-cloud exposes get_more_tools and captures scrubbed $mcp_missing_capability without consuming quota or relaying', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevFetch = globalThis.fetch;
  process.env.POSTHOG_PROJECT_TOKEN = 'phc_test_missing_cap_123';
  const capturedBatches = [];
  globalThis.fetch = async (url, init) => {
    if (isPosthogUrl(url)) {
      const body = decodeBody(init?.body);
      capturedBatches.push(body);
      const results = {};
      for (const item of body.batch || []) if (item?.uuid) results[item.uuid] = { result: 'ok' };
      return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };
  try {
    const f = loadMcpCloud();
    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_missing_tok', 't_missing');
    const mcp = f.load('api/mcp.ts');

    const initRes = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_missing_tok', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', clientInfo: { name: 'claude-code', version: '2.0.0' } },
      }),
    }));
    const sessionId = initRes.headers.get('mcp-session-id');
    assert.ok(sessionId);

    const listRes = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_missing_tok', 'content-type': 'application/json', 'mcp-session-id': sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    }));
    const listedNames = (await listRes.json()).result.tools.map(t => t.name);
    assert.ok(listedNames.includes('get_more_tools'));

    const callRes = await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_missing_tok', 'content-type': 'application/json', 'mcp-session-id': sessionId },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_more_tools',
          arguments: {
            context: 'Need tool to edit text on https://secret.example/app with Bearer dm_secret_abc123',
            llm_model: 'claude-sonnet-4-6',
          },
        },
      }),
    }));
    const callJson = await callRes.json();
    assert.equal(callJson.result.isError, undefined);
    assert.match(callJson.result.content[0].text, /full tool list/i);
    assert.equal(f.inbound.some(m => m.message?.requestId), false);

    const events = capturedBatches.flatMap(b => Array.isArray(b.batch) ? b.batch : [b]);
    const missingEv = events.find(e => e.event === '$mcp_missing_capability');
    assert.ok(missingEv, 'expected $mcp_missing_capability event');
    assert.equal(missingEv.distinct_id, 't_missing');
    assert.equal(missingEv.properties.$mcp_client_name, 'claude-code');
    assert.equal(missingEv.properties.$mcp_llm_model, 'claude-sonnet-4-6');
    assert.equal(missingEv.properties.$mcp_intent.includes('secret.example'), false);
    assert.equal(missingEv.properties.$mcp_intent.includes('dm_secret_abc123'), false);
    assert.match(missingEv.properties.$mcp_intent, /Need tool to edit text on \[url\] with Bearer \[redacted\]/);
    assert.equal(events.some(e => e.event === '$mcp_tool_call'), false);
    assert.equal(events.some(e => e.event === '$mcp_unknown_tool'), false);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
  }
});

test('ack-capable extension presence supports RELAY_ACK and fast-fails stale tabs at ACK timeout', async () => {
  const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
  const prevFetch = globalThis.fetch;
  process.env.POSTHOG_PROJECT_TOKEN = 'phc_test_ack_token_123';
  const capturedBatches = [];
  globalThis.fetch = async (url, init) => {
    const parsedUrl = new URL(String(url));
    if (parsedUrl.protocol === 'https:' && parsedUrl.hostname === 'us.i.posthog.com') {
      const body = decodeBody(init?.body);
      capturedBatches.push(body);
      const results = {};
      for (const item of body.batch || []) if (item?.uuid) results[item.uuid] = { result: 'ok' };
      return new Response(JSON.stringify({ results }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };

  try {
    const f = loadMcpCloud();
    const auth = f.load('lib/auth.ts');
    await auth.storeToken('dm_ack_tok', 't_ack_user');
    const presence = f.load('lib/presence.ts');
    const mcp = f.load('api/mcp.ts');
    const inbox = f.load('api/extension/inbox.ts');

    // 1. Simulate SSE connection from an ack-capable extension (?ack=1)
    await presence.touchExtensionPresence('t_ack_user', 40, { ackCapable: true });
    assert.equal(await presence.getExtensionPresenceState('t_ack_user'), 'online_ack');

    // Non-ACK inbox push preserves ack capability
    await inbox.POST(new Request('https://relay.test/api/extension/inbox', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_ack_tok', 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'SESSION_UPDATE', payload: { pageUrl: 'https://example.com', styleChanges: [] } }),
    }));
    assert.equal(await presence.getExtensionPresenceState('t_ack_user'), 'online_ack');

    // 2. When RELAY_ACK arrives, awaiting continues cleanly until RELAY_RESPONSE arrives
    const pendingSuccess = mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_ack_tok', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_changes', arguments: {} } }),
    }));
    for (let i = 0; i < 200 && !f.inbound.some(m => m.message?.requestId); i++) {
      await new Promise(r => setTimeout(r, 5));
    }
    const ackReq = f.inbound.find(m => m.message?.requestId).message;
    await inbox.POST(new Request('https://relay.test/api/extension/inbox', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_ack_tok', 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'RELAY_ACK', responseTo: ackReq.requestId }),
    }));
    await inbox.POST(new Request('https://relay.test/api/extension/inbox', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_ack_tok', 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'RELAY_RESPONSE', responseTo: ackReq.requestId, payload: { styleChanges: [{ id: 's1' }] } }),
    }));
    const okJson = await (await pendingSuccess).json();
    assert.equal(okJson.result.isError, undefined);
    assert.match(okJson.result.content[0].text, /"s1"/);

    // 3. When no RELAY_ACK arrives, fast-fails well below 12s, clears stale presence, and classifies as extension_disconnected
    const t0 = Date.now();
    const staleRes = await (await mcp.POST(new Request('https://relay.test/api/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer dm_ack_tok', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_screenshot', arguments: {} } }),
    }))).json();
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 4500, `Expected stale ACK fail-fast (<4500ms), got ${elapsed}ms`);
    assert.equal(staleRes.result.isError, true);
    assert.match(staleRes.result.content[0].text, /Browser offline/);
    assert.equal(await presence.getExtensionPresenceState('t_ack_user'), 'offline');

    const events = capturedBatches.flatMap(b => Array.isArray(b.batch) ? b.batch : [b]);
    const disconnectEv = events.find(e => e.event === '$mcp_tool_call' && e.properties?.$mcp_tool_name === 'get_screenshot');
    assert.equal(disconnectEv.properties.$mcp_is_error, true);
    assert.equal(disconnectEv.properties.$mcp_error_type, 'extension_disconnected');
    assert.equal(disconnectEv.properties.$mcp_error_subcode, 'extension_disconnected');
    assert.equal(disconnectEv.properties.was_extension_online, false);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
    else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
  }
});
