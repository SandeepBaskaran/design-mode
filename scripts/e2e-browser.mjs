#!/usr/bin/env node
/**
 * Real-browser Playwright E2E suite for Design Mode:
 *   1. Unpacked extension (dist/) + side panel UI interactions (Design edit,
 *      Undo, Detected token consolidation, Comment add/resolve) + Local MCP WS
 *   2. Cloud MCP SSE relay + /api/extension/inbox + offline snapshot cache
 *   3. Built Next.js marketing/docs site (website/.next/) routes & responsive check
 *
 * Requires `npm run build:extension`, `npm --workspace @designmode-app/mcp-local run build`,
 * and `npm run build:website` (or run after `npm run verify`).
 *
 *   npm run test:e2e:browser
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import Module from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { chromium } from 'playwright';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extDist = resolve(root, 'packages/extension/dist');
const nextBuildId = resolve(root, 'website/.next/BUILD_ID');

assert.ok(existsSync(resolve(extDist, 'manifest.json')), 'Extension dist missing; run npm run build:extension first');
assert.ok(existsSync(nextBuildId), 'Website build missing; run npm run build:website first');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, deadlineMs = 12_000) {
  const start = Date.now();
  while (Date.now() - start < deadlineMs) {
    if (await fn()) return;
    await wait(100);
  }
  throw new Error('Timed out waiting for condition');
}

async function freePort() {
  const s = createServer();
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

const FIXTURE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Design Mode E2E Fixture</title>
  <style>
    :root {
      --color-accent: #2563eb;
      --radius: 8px;
      --spacing-4: 16px;
    }
    body { font-family: system-ui, sans-serif; margin: 0; padding: 32px; background: #ffffff; color: #111827; }
    .card { padding: var(--spacing-4); border-radius: var(--radius); border: 1px solid #e5e7eb; max-width: 480px; }
    .pill { display: inline-block; padding: 12px; border-radius: 10px; background: #f3f4f6; margin-top: 8px; }
    h1 { color: var(--color-accent); font-size: 28px; margin: 0 0 12px; }
    button { background: var(--color-accent); color: #ffffff; border: 0; border-radius: var(--radius); padding: 10px 16px; }
  </style>
</head>
<body>
  <main class="card">
    <h1 id="hero-title">Design Mode Fixture</h1>
    <p id="hero-copy">Editable copy block for Playwright verification.</p>
    <button id="cta" type="button">Primary CTA</button>
    <div id="pill-badge" class="pill">Hardcoded pill</div>
  </main>
</body>
</html>`;

function loadCloudServerModules() {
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
    async sendCommand(cmd) {
      if (cmd[0] === 'LPOP') {
        const key = cmd[1];
        const count = Number(cmd[2] || 1);
        const out = [];
        for (let i = 0; i < inbound.length && out.length < count;) {
          if (inbound[i].key === key) {
            out.push(JSON.stringify(inbound[i].message));
            inbound.splice(i, 1);
          } else {
            i++;
          }
        }
        return out;
      }
      return null;
    },
    multi() {
      const commands = [];
      return {
        rPush(...args) { commands.push(() => redis.rPush(...args)); return this; },
        expire(...args) { commands.push(() => redis.expire(...args)); return this; },
        async exec() { return Promise.all(commands.map((c) => c())); },
      };
    },
  };

  const cloudRoot = resolve(root, 'packages/mcp-cloud');
  const modules = new Map([
    [resolve(cloudRoot, 'lib/kv.ts'), { kv: async () => redis }],
    [resolve(cloudRoot, 'lib/log.ts'), { logEvent() {} }],
  ]);

  function load(file) {
    const filename = resolve(cloudRoot, file);
    if (modules.has(filename)) return modules.get(filename);
    const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: filename,
    }).outputText;
    const mod = new Module(filename, null);
    mod.filename = filename;
    mod.paths = Module._nodeModulePaths(dirname(filename));
    mod.require = (id) => (id.startsWith('.')
      ? load(resolve(dirname(filename), id.replace(/\.js$/, '.ts')))
      : require(id));
    modules.set(filename, mod.exports);
    mod._compile(compiled, filename);
    return mod.exports;
  }

  return { load, values };
}

async function runExtensionE2E(scratchDir) {
  console.log('\n◆ E2E Phase A — Chromium Extension, Sidepanel UI, Local & Cloud MCP');
  const { claimOrAttach, createResilientToolDispatch } = await import(
    resolve(root, 'packages/mcp-local/dist/owner-bridge.js')
  );
  const { createMcpServer } = await import(resolve(root, 'packages/mcp-local/dist/mcp-server.js'));

  const localPort = await freePort();
  let bridge = await claimOrAttach(localPort);
  const dispatch = createResilientToolDispatch(localPort, bridge, (next) => {
    bridge = next;
  });
  const mcpServer = createMcpServer(dispatch);
  const mcpClient = new Client({ name: 'e2e-playwright', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)]);

  const cloudMods = loadCloudServerModules();
  const cloudAuth = cloudMods.load('lib/auth.ts');
  const cloudToken = 'dm_e2e_cloud_fixture_token';
  await cloudAuth.storeToken(cloudToken, 't_e2e_cloud');
  const cloudMcp = cloudMods.load('api/mcp.ts');
  const cloudStream = cloudMods.load('api/extension/stream.ts');
  const cloudInbox = cloudMods.load('api/extension/inbox.ts');
  const activeStreams = new Set();

  const cloudServer = createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];
    if (pathname === '/fixture' || pathname === '/pricing') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(FIXTURE_HTML);
      return;
    }
    const ctrl = new AbortController();
    res.on('close', () => ctrl.abort());
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks).toString();
      const request = new Request(`http://127.0.0.1:${cloudServer.address().port}${req.url}`, {
        method: req.method,
        headers: req.headers,
        ...(body ? { body } : {}),
        signal: ctrl.signal,
      });
      const route = pathname === '/api/mcp' || pathname === '/mcp'
        ? cloudMcp
        : pathname === '/api/extension/stream'
          ? cloudStream
          : pathname === '/api/extension/inbox'
            ? cloudInbox
            : null;
      if (!route || !route[req.method]) {
        res.writeHead(404);
        res.end();
        return;
      }
      const response = await route[req.method](request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.flushHeaders();
      if (pathname === '/api/extension/stream') {
        activeStreams.add(res);
        res.on('close', () => activeStreams.delete(res));
      }
      if (response.body) {
        for await (const chunk of response.body) {
          if (res.destroyed) break;
          res.write(chunk);
        }
      }
      res.end();
    } catch {
      if (!res.destroyed) {
        if (res.headersSent) res.destroy();
        else { res.writeHead(500); res.end('Internal server error'); }
      }
    }
  });
  cloudServer.listen(0, '127.0.0.1');
  await once(cloudServer, 'listening');
  const baseUrl = `http://127.0.0.1:${cloudServer.address().port}`;

  let context;
  const pageErrors = [];
  const panelErrors = [];
  try {
    context = await chromium.launchPersistentContext(resolve(scratchDir, 'chrome-profile'), {
      headless: true,
      channel: 'chromium',
      args: [
        `--disable-extensions-except=${extDist}`,
        `--load-extension=${extDist}`,
      ],
    });

    const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15_000 });
    await sw.evaluate(async (port) => {
      await chrome.storage.local.set({
        'dm-mcp-mode': 'local',
        'dm-mcp-port': port,
        'dm-mcp-auto-connect': true,
      });
    }, localPort);

    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.goto(`${baseUrl}/fixture`, { waitUntil: 'domcontentloaded' });

    const tabId = await sw.evaluate(async (origin) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((t) => t.url?.startsWith(origin))?.id;
    }, baseUrl);
    assert.ok(typeof tabId === 'number', 'Could not resolve fixture tabId');

    const panel = await context.newPage();
    panel.on('pageerror', (err) => panelErrors.push(err.message));
    const panelUrl = sw.url().replace('/background.js', `/sidepanel/index.html?tab=${tabId}`);
    await panel.goto(panelUrl, { waitUntil: 'domcontentloaded' });

    await until(async () => {
      const res = await mcpClient.callTool({
        name: 'get_session_summary',
        arguments: { context: 'E2E readiness check' },
      });
      return JSON.parse(res.content[0].text).extensionConnected === true;
    }, 15_000);
    console.log('  ✓ Extension paired with Local MCP bridge');

    // 1. Inspect #hero-title & test direct sidepanel Design tab edit + Undo
    const inspectBtn = panel.locator('[data-dm-action="toggle-inspect"]');
    if ((await inspectBtn.getAttribute('aria-pressed')) !== 'true') {
      await inspectBtn.click();
    }
    await page.bringToFront();
    await page.locator('#hero-title').click();
    await until(async () => Boolean(await page.locator('#hero-title').getAttribute('data-dm-id')), 8_000);
    const elementId = await page.locator('#hero-title').getAttribute('data-dm-id');
    assert.ok(elementId && elementId.startsWith('dm-'), `Expected data-dm-id on hero-title, got ${elementId}`);
    await until(async () => (await panel.locator('#dm-root').textContent())?.includes('hero-title'), 8_000);

    await panel.bringToFront();
    const radiusInput = panel.locator('input[data-dm-prop="borderRadius"]');
    await radiusInput.waitFor({ state: 'visible', timeout: 8_000 });
    await radiusInput.click();
    await radiusInput.fill('14');
    await radiusInput.blur();
    await until(
      async () => (await page.locator('#hero-title').evaluate((el) => getComputedStyle(el).borderTopLeftRadius)) === '14px',
      8_000,
    );
    // Wait for style change record to commit to content-script history before clicking undo
    await until(async () => {
      const res = await mcpClient.callTool({ name: 'get_changes', arguments: {} });
      return res.content[0].text.includes('14px');
    }, 8_000);
    await panel.locator('[data-dm-action="undo"]').click();
    await until(
      async () => (await page.locator('#hero-title').evaluate((el) => getComputedStyle(el).borderTopLeftRadius)) !== '14px',
      8_000,
    );
    await until(async () => {
      const res = await mcpClient.callTool({ name: 'get_changes', arguments: {} });
      return !res.content[0].text.includes('14px');
    }, 8_000);
    console.log(`  ✓ Sidepanel borderRadius edit & undo verified (#hero-title ${elementId})`);

    // 1b. Toggling Start Inspecting OFF hides all page overlays while keeping selection in the panel
    await until(
      async () => (await page.locator('#dm-select').evaluate((el) => getComputedStyle(el).display)) !== 'none',
      8_000,
    );
    await inspectBtn.click();
    await until(async () => (await inspectBtn.getAttribute('aria-pressed')) === 'false', 8_000);
    await until(
      async () => await page.evaluate(() => {
        const displayHidden = ['dm-select', 'dm-hover', 'dm-dim-label'].every((id) => {
          const el = document.getElementById(id);
          return !el || getComputedStyle(el).display === 'none';
        });
        const layersEmpty = ['dm-resize-dots', 'dm-axis-guides', 'dm-distance'].every((id) => {
          const el = document.getElementById(id);
          return !el || getComputedStyle(el).display === 'none' || el.childElementCount === 0;
        });
        return displayHidden && layersEmpty;
      }),
      8_000,
    );
    assert.ok((await panel.locator('#dm-root').textContent())?.includes('hero-title'), 'Panel selection should stay active when inspect is toggled off');
    await inspectBtn.click();
    await until(async () => (await inspectBtn.getAttribute('aria-pressed')) === 'true', 8_000);
    await until(
      async () => (await page.locator('#dm-select').evaluate((el) => getComputedStyle(el).display)) !== 'none',
      8_000,
    );
    console.log('  ✓ Start Inspecting toggle off/on overlay cleanup verified');

    // 2. Sidepanel comment add & MCP resolve
    await panel.locator('[data-dm-action="comment"]').click();
    await panel.locator('[data-dm-comment-input]').fill('Tighten hero spacing');
    await panel.locator('[data-dm-action="submit-comment"]').click();
    await until(async () => {
      const res = await mcpClient.callTool({ name: 'get_changes', arguments: {} });
      return res.content[0].text.includes('Tighten hero spacing');
    }, 8_000);
    const commentReport = JSON.parse((await mcpClient.callTool({ name: 'get_changes', arguments: {} })).content[0].text);
    const commentId = commentReport.comments?.[0]?.id;
    assert.ok(commentId, 'Expected comment ID in get_changes report');
    await mcpClient.callTool({ name: 'mark_comment_resolved', arguments: { commentId, resolved: true } });
    console.log('  ✓ Sidepanel comment add + MCP mark_comment_resolved passed');

    // 3. MCP apply_changes / export_changes / set_change_status / get_screenshot
    await mcpClient.callTool({
      name: 'apply_changes',
      arguments: {
        context: 'Update hero title color in E2E',
        changes: [{ elementId, styles: { color: 'rgb(220, 38, 38)' } }],
      },
    });
    await until(
      async () => (await page.locator('#hero-title').evaluate((el) => getComputedStyle(el).color)) === 'rgb(220, 38, 38)',
      8_000,
    );

    const exportRes = await mcpClient.callTool({ name: 'export_changes', arguments: { format: 'css' } });
    assert.match(exportRes.content[0].text, /color:\s*rgb\(220,\s*38,\s*38\)/);

    const statusRes = await mcpClient.callTool({ name: 'set_change_status', arguments: { status: 'in_progress' } });
    assert.match(statusRes.content[0].text, /in_progress/);

    await page.bringToFront();
    const shotRes = await mcpClient.callTool({ name: 'get_screenshot', arguments: {} });
    assert.equal(shotRes.isError, undefined, shotRes.content?.[0]?.text || 'get_screenshot failed');
    assert.ok(shotRes.content.some((c) => c.type === 'image' && c.mimeType === 'image/png' && c.data.length > 100));
    console.log('  ✓ MCP apply_changes / export_changes / set_change_status / get_screenshot passed');

    // 4. Design System drawer: Declared tokens + Detected token consolidation into Changes & DOM
    await panel.bringToFront();
    await panel.locator('[data-dm-action="open-tokens"]').click();
    await panel.waitForSelector('text=--color-accent', { timeout: 8_000 });
    await panel.waitForSelector('text=--radius', { timeout: 8_000 });
    await panel.locator('[data-dm-action="switch-tokens-tab"][data-tokens-tab="detected"]').click();
    const replaceSelect = panel.locator('select[data-dm-detected-replace]:has(option[value*="10px"][value*="--radius"])').first();
    await replaceSelect.waitFor({ state: 'attached', timeout: 8_000 });
    const radiusOptionValue = await replaceSelect.locator('option[value*="--radius"]').first().getAttribute('value');
    assert.ok(radiusOptionValue, 'Expected --radius option payload for 10px in Detected Replace select');
    await replaceSelect.selectOption(radiusOptionValue);
    await until(
      async () => (await page.locator('#pill-badge').evaluate((el) => getComputedStyle(el).borderTopLeftRadius)) === '8px',
      8_000,
    );
    await until(async () => {
      const res = await mcpClient.callTool({ name: 'get_changes', arguments: {} });
      return res.content[0].text.includes('var(--radius)');
    }, 8_000);
    await panel.locator('[data-dm-action="close-tokens"]').click();
    console.log('  ✓ Design System Declared & Detected consolidation verified');

    // 5. SPA route transition while connected
    await page.evaluate(() => window.history.pushState({}, '', '/pricing'));
    await wait(200);
    const postNav = await mcpClient.callTool({ name: 'get_session_summary', arguments: {} });
    assert.equal(JSON.parse(postNav.content[0].text).extensionConnected, true);
    console.log('  ✓ SPA route navigation preserved Local MCP session');

    // 6. Cloud MCP SSE + background relay + Redis snapshot offline cache
    const cloudRpc = async (method, rpcParams = {}) => {
      const r = await fetch(`${baseUrl}/api/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${cloudToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: rpcParams }),
      });
      return r.json();
    };

    await sw.evaluate(async ({ url, tok, tid }) => {
      await chrome.storage.local.set({
        'dm-mcp-mode': 'self-hosted',
        'dm-mcp-cloud-url': url,
        'dm-mcp-cloud-token': tok,
      });
      await chrome.tabs.sendMessage(tid, { type: 'RECONFIGURE_TRANSPORT' }).catch(() => {});
    }, { url: baseUrl, tok: cloudToken, tid: tabId });

    await until(() => activeStreams.size > 0, 10_000);
    await until(async () => {
      const res = await cloudRpc('tools/call', { name: 'get_session_summary', arguments: {} });
      const txt = res?.result?.content?.[0]?.text || '';
      return txt && JSON.parse(txt).extensionConnected === true;
    }, 10_000);

    const liveCloudChanges = await cloudRpc('tools/call', { name: 'get_changes', arguments: {} });
    assert.equal(liveCloudChanges.result.isError, undefined);
    assert.match(liveCloudChanges.result.content[0].text, /220, 38, 38/);

    await sw.evaluate(async (tid) => {
      await chrome.storage.local.set({ 'dm-mcp-mode': 'local' });
      await chrome.tabs.sendMessage(tid, { type: 'RECONFIGURE_TRANSPORT' }).catch(() => {});
    }, tabId);
    for (const s of activeStreams) s.destroy();
    cloudMods.values.delete('ext_presence:t_e2e_cloud');

    const offlineSummary = await cloudRpc('tools/call', { name: 'get_session_summary', arguments: {} });
    assert.equal(offlineSummary.result.isError, undefined);
    const offlineSummaryJson = JSON.parse(offlineSummary.result.content[0].text);
    assert.equal(offlineSummaryJson.browserOnline, false);
    assert.equal(offlineSummaryJson.extensionConnected, false);

    const cachedChanges = await cloudRpc('tools/call', { name: 'get_changes', arguments: {} });
    assert.equal(cachedChanges.result.isError, undefined);
    const cachedChangesJson = JSON.parse(cachedChanges.result.content[0].text);
    assert.equal(cachedChangesJson.cached, true);
    assert.equal(cachedChangesJson.extensionConnected, false);
    console.log('  ✓ Cloud MCP SSE relay + offline summary/snapshot fallback passed');

    await mcpClient.callTool({ name: 'clear_changes', arguments: {} });
    await until(
      async () => (await page.locator('#hero-title').evaluate((el) => getComputedStyle(el).color)) !== 'rgb(220, 38, 38)',
      8_000,
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(panelErrors, [], `Unexpected sidepanel errors: ${panelErrors.join('; ')}`);
  } finally {
    for (const s of activeStreams) s.destroy();
    await context?.close().catch(() => {});
    await Promise.allSettled([mcpClient.close(), mcpServer.close()]);
    await bridge.close().catch(() => {});
    await new Promise((r) => cloudServer.close(() => r()));
  }
}

async function runWebsiteE2E() {
  console.log('\n◆ E2E Phase B — Next.js Website Routes, Interactions & Responsive Overflow');
  const port = await freePort();
  const nextBin = require.resolve('next/dist/bin/next', { paths: [resolve(root, 'website'), root] });
  const serverProc = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: resolve(root, 'website'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  let stderr = '';
  serverProc.stderr.on('data', (d) => { stderr += d.toString(); });

  let browser;
  try {
    await until(async () => {
      try {
        const res = await fetch(baseUrl);
        return res.ok;
      } catch {
        return false;
      }
    }, 15_000);

    browser = await chromium.launch({ headless: true, channel: 'chromium' });
    const consoleErrors = [];
    const pageErrors = [];

    const checkViewport = async (viewport) => {
      const ctx = await browser.newContext({ viewport });
      const p = await ctx.newPage();
      p.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`${viewport.width}px ${p.url()}: ${msg.text()}`);
      });
      p.on('pageerror', (err) => pageErrors.push(`${viewport.width}px ${p.url()}: ${err.message}`));

      for (const route of ['/', '/mcp', '/demo', '/changelog', '/compare']) {
        const res = await p.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
        assert.equal(res?.status(), 200, `Expected 200 on ${route} (${viewport.width}px)`);
        await wait(150);
        const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 2, `Horizontal overflow on ${route} (${viewport.width}px): ${overflow}px`);
      }

      if (viewport.width >= 1280) {
        await p.goto(`${baseUrl}/mcp`, { waitUntil: 'networkidle' });
        const localBtn = p.getByRole('button', { name: /Local/i }).first();
        if (await localBtn.isVisible().catch(() => false)) {
          await localBtn.click();
          await wait(100);
        }
        await p.goto(`${baseUrl}/demo`, { waitUntil: 'networkidle' });
        assert.ok((await p.locator('h1').textContent())?.length);
      }

      await ctx.close();
    };

    await checkViewport({ width: 1280, height: 800 });
    await checkViewport({ width: 390, height: 844 });

    assert.deepEqual(pageErrors, [], `Website page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Website console errors: ${consoleErrors.join('; ')}`);
    console.log('  ✓ Website /, /mcp, /demo, /changelog, /compare passed desktop & mobile checks with 0 errors');
  } catch (err) {
    if (stderr) console.error('next start stderr:\n', stderr);
    throw err;
  } finally {
    await browser?.close().catch(() => {});
    serverProc.kill('SIGTERM');
  }
}

const scratchDir = mkdtempSync('/tmp/dm-e2e-browser-');
try {
  await runExtensionE2E(scratchDir);
  await runWebsiteE2E();
  console.log('\n✓ All real-browser Playwright E2E checks passed.');
} finally {
  rmSync(scratchDir, { recursive: true, force: true });
}
