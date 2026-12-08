import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bounded,
  CONTENT_EVENTS,
  eventChannel,
  INSPECTOR_PORT,
  LOCAL_KEYS,
  MAX_PAYLOAD,
  MESSAGE_TYPES,
} from './bridge-protocol.js';
import { createInspectorBrowser } from './bridge-client.js';

test('bridge-protocol validates payload bounds, channels, and key sets', () => {
  assert.equal(bounded({ ok: true }), true);
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(bounded(circular), false);
  assert.equal(bounded('x'.repeat(MAX_PAYLOAD + 1)), false);

  assert.equal(MESSAGE_TYPES.has('SP_APPLY_TOKEN'), true);
  assert.equal(MESSAGE_TYPES.has('SP_CONSOLIDATE_DETECTED'), true);
  assert.equal(MESSAGE_TYPES.has('SP_SCREENSHOT'), true);
  assert.equal(CONTENT_EVENTS.has('AGENT_PRESENCE_UPDATE'), true);
  assert.equal(LOCAL_KEYS.has('dm-mcp-mode'), true);

  const ch = eventChannel<(v: number) => void>();
  const seen: number[] = [];
  const fn1 = (v: number) => {
    seen.push(v);
    ch.removeListener(fn1);
  };
  const fn2 = (v: number) => seen.push(v * 10);
  ch.addListener(fn1);
  ch.addListener(fn2);
  assert.equal(ch.hasListener(fn1), true);
  ch.emit(2);
  ch.emit(3);
  assert.deepEqual(seen, [2, 20, 30]);
  ch.clear();
  assert.equal(ch.hasListener(fn2), false);
});

test('createInspectorBrowser handles RPC replies, storage ops, generation gating, and disconnects', async () => {
  const portListeners = new Set<(msg: any) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: any[] = [];
  let disconnected = false;

  const fakeNativePort = {
    postMessage(msg: any) { posted.push(msg); },
    disconnect() { disconnected = true; },
    onMessage: {
      addListener(fn: (msg: any) => void) { portListeners.add(fn); },
      removeListener(fn: (msg: any) => void) { portListeners.delete(fn); },
    },
    onDisconnect: {
      addListener(fn: () => void) { disconnectListeners.add(fn); },
      removeListener(fn: () => void) { disconnectListeners.delete(fn); },
    },
  };

  const nativeBrowser = {
    runtime: {
      id: 'design-mode-safari',
      getURL: (p: string) => `safari-extension://test/${p}`,
      connect(opts: { name: string }) {
        assert.equal(opts.name, INSPECTOR_PORT);
        return fakeNativePort;
      },
    },
  } as unknown as Pick<typeof chrome, 'runtime'>;

  const browser = createInspectorBrowser(nativeBrowser);
  assert.equal(browser.runtime.getURL('sidepanel.html'), 'safari-extension://test/sidepanel.html');
  assert.throws(() => browser.runtime.connect({ name: 'other' }), /Unsupported Inspector port/);

  const panelPort = browser.runtime.connect({ name: 'sidepanel' });
  const receivedPanel: any[] = [];
  panelPort.onMessage.addListener((m: any) => receivedPanel.push(m));
  assert.throws(() => panelPort.postMessage({}), /receive-only/);

  // INIT_STATE bumps generation to 2
  for (const fn of portListeners) fn({ kind: 'panel', generation: 2, message: { type: 'INIT_STATE', tabId: 7 } });
  assert.equal(receivedPanel[0].tabId, 7);

  // Stale generation INSPECTOR_ERROR and runtime message are ignored
  const runtimeSeen: any[] = [];
  browser.runtime.onMessage.addListener((m: any) => runtimeSeen.push(m));
  for (const fn of portListeners) {
    fn({ kind: 'panel', generation: 1, message: { type: 'INSPECTOR_ERROR', error: 'stale' } });
    fn({ kind: 'runtime', generation: 1, message: { type: 'STALE' } });
    fn({ kind: 'runtime', generation: 2, message: { type: 'FRESH' } });
  }
  assert.equal(receivedPanel.length, 1);
  assert.deepEqual(runtimeSeen, [{ type: 'FRESH' }]);

  // RPC round-trip
  const callPromise = browser.runtime.sendMessage({ type: 'SP_GET_STATE' });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].op, 'message');
  for (const fn of portListeners) fn({ kind: 'reply', id: posted[0].id, value: { ok: true } });
  assert.deepEqual(await callPromise, { ok: true });

  // Storage local get & oversized rejection
  const storePromise = browser.storage.local.get(['dm-theme']);
  assert.equal(posted[1].op, 'storage');
  assert.equal(posted[1].args.area, 'local');
  for (const fn of portListeners) fn({ kind: 'reply', id: posted[1].id, value: { 'dm-theme': 'dark' } });
  assert.deepEqual(await storePromise, { 'dm-theme': 'dark' });

  await assert.rejects(
    browser.runtime.sendMessage({ big: 'a'.repeat(MAX_PAYLOAD + 1) }),
    /too large/,
  );

  // Disconnect cleans up native port
  panelPort.disconnect();
  assert.equal(disconnected, true);
});
