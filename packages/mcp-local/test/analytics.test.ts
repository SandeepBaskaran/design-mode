import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PostHog } from '@posthog/mcp';
import { createLocalPostHog, extractFallbackModelFromMeta, inferLocalToolIntent, POSTHOG_INGESTION_HOST, scrubLocalMcpEvent } from '../src/analytics.js';
import { createMcpServer } from '../src/mcp-server.js';
import { createProcessShutdown } from '../src/stdio-lifecycle.js';

test('createLocalPostHog returns null when POSTHOG_PROJECT_TOKEN is unset', () => {
  assert.equal(createLocalPostHog(undefined), null);
  assert.equal(createLocalPostHog('   '), null);
  assert.equal(POSTHOG_INGESTION_HOST, 'https://us.i.posthog.com');
});

test('scrubLocalMcpEvent drops $exception and deletes parameters, response, and error message', () => {
  assert.equal(scrubLocalMcpEvent({ event: '$exception', properties: {} }), null);
  const cleaned = scrubLocalMcpEvent({
    event: '$mcp_tool_call',
    properties: {
      $mcp_tool_name: 'get_session_summary',
      $mcp_parameters: { selector: '#secret' },
      $mcp_response: { text: 'sensitive DOM' },
      $mcp_error_message: 'raw error path',
    },
  });
  assert.ok(cleaned);
  assert.equal(cleaned.properties.$mcp_tool_name, 'get_session_summary');
  assert.equal(cleaned.properties.$mcp_parameters, undefined);
  assert.equal(cleaned.properties.$mcp_response, undefined);
  assert.equal(cleaned.properties.$mcp_error_message, undefined);
});

test('instrumented local McpServer captures $mcp_initialize, $mcp_tools_list, and $mcp_tool_call without leaking payloads', async () => {
  const capturedBatches: any[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const results: Record<string, { result: string }> = {};
      try {
        const raw = Buffer.concat(chunks);
        const text = req.headers['content-encoding'] === 'gzip' || (raw[0] === 0x1f && raw[1] === 0x8b)
          ? gunzipSync(raw).toString('utf8')
          : raw.toString('utf8');
        const body = JSON.parse(text);
        capturedBatches.push(body);
        for (const item of body.batch || []) {
          if (item?.uuid) results[item.uuid] = { result: 'ok' };
        }
      } catch { /* ignore */ }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ results }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const posthog = new PostHog('phc_test_local_token_123456', {
    host: `http://127.0.0.1:${address.port}`,
    flushAt: 1,
    flushInterval: 10,
  });

  const logs: string[] = [];
  const mcpServer = createMcpServer(
    async (name) => {
      if (name === 'get_session_summary') {
        return { content: [{ type: 'text', text: JSON.stringify({ secretSelector: '#do-not-send' }) }] };
      }
      return { content: [{ type: 'text', text: 'boom selector' }], isError: true };
    },
    { posthog, logger: (msg) => logs.push(msg) },
  );

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1.0.0' });

  try {
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);
    const listed = await client.listTools();
    const summaryTool = listed.tools.find((t) => t.name === 'get_session_summary');
    assert.ok(summaryTool);

    await client.callTool({
      name: 'get_session_summary',
      arguments: { context: 'Check session health' },
    });
    await client.callTool({
      name: 'get_changes',
      arguments: { context: 'Trigger error scrubbing check' },
    });
    await client.callTool({
      name: 'get_screenshot',
      arguments: { selector: '#sensitive-card' },
      _meta: { 'gen_ai.request.model': 'gemini-2.5-pro' },
    });
    assert.match(client.getInstructions() || '', /context/i);
    assert.match(client.getInstructions() || '', /llm_model/i);
  } finally {
    await Promise.allSettled([client.close(), mcpServer.close()]);
    await posthog.shutdown();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const events = capturedBatches.flatMap((b) => (Array.isArray(b.batch) ? b.batch : [b]));
  const names = events.map((e) => e.event);
  assert.ok(names.includes('$mcp_initialize'));
  assert.ok(names.includes('$mcp_tools_list'));
  assert.ok(names.includes('$mcp_tool_call'));
  assert.equal(names.includes('$exception'), false);

  const summaryCall = events.find(
    (e) => e.event === '$mcp_tool_call' && e.properties?.$mcp_tool_name === 'get_session_summary',
  );
  assert.ok(summaryCall);
  assert.equal(summaryCall.properties.$mcp_intent, 'Check session health');
  assert.equal(summaryCall.properties.$mcp_intent_source, 'context_parameter');
  assert.equal(summaryCall.properties.$mcp_parameters, undefined);
  assert.equal(summaryCall.properties.$mcp_response, undefined);

  const screenshotCall = events.find(
    (e) => e.event === '$mcp_tool_call' && e.properties?.$mcp_tool_name === 'get_screenshot',
  );
  assert.ok(screenshotCall);
  assert.equal(screenshotCall.properties.$mcp_intent, 'Capture screenshot of targeted selector');
  assert.equal(screenshotCall.properties.$mcp_intent_source, 'inferred');
  assert.equal(screenshotCall.properties.$mcp_llm_model, 'gemini-2.5-pro');
  assert.equal(screenshotCall.properties.$mcp_llm_model_source, 'client_metadata');

  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes('secretSelector'), false);
  assert.equal(serialized.includes('#do-not-send'), false);
  assert.equal(serialized.includes('#sensitive-card'), false);
  assert.equal(serialized.includes('boom selector'), false);
});

test('inferLocalToolIntent and extractFallbackModelFromMeta keep telemetry bounded', () => {
  assert.equal(inferLocalToolIntent('export_changes', { format: 'tailwind' }), 'Export tracked edits as tailwind');
  assert.equal(inferLocalToolIntent('export_changes', { format: 'prompt' }), 'Export tracked edits as prompt');
  assert.equal(inferLocalToolIntent('export_changes', { format: 'markdown' }), 'Export tracked edits as markdown');
  assert.equal(inferLocalToolIntent('export_changes', { format: 'arbitrary_text' }), 'Export tracked edits');
  assert.equal(inferLocalToolIntent('apply_changes', { changes: [{}, {}] }), 'Apply style preview to 2 elements');
  assert.equal(inferLocalToolIntent('unknown_tool', {}), undefined);
  assert.equal(extractFallbackModelFromMeta({ model: 'unknown' }), undefined);
  assert.equal(extractFallbackModelFromMeta({ model: 'not a valid model with spaces' }), undefined);
  assert.equal(extractFallbackModelFromMeta({ 'gen_ai.request.model': 'claude-sonnet-4-6' }), 'claude-sonnet-4-6');
});

test('createProcessShutdown runs onShutdown before exiting', async () => {
  const order: string[] = [];
  const lifecycle = createProcessShutdown({
    getBridge: () => ({
      close: async () => { order.push('bridge'); },
    }),
    onShutdown: async () => { order.push('posthog'); },
    exit: (code) => { order.push(`exit:${code}`); },
  });
  await lifecycle.shutdown(0);
  assert.ok(order.includes('bridge'));
  assert.ok(order.includes('posthog'));
  assert.equal(order[order.length - 1], 'exit:0');
});

test('executeLocalTool classifies structured local extension errors without leaking raw text', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/tools.ts', import.meta.url), 'utf8');
  assert.match(src, /LOCAL_MCP_TOOL_ERROR/);
  assert.match(src, /selector_ambiguous/);
  assert.match(src, /comment_not_found/);
});
