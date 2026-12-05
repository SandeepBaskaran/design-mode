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
