import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('./inspector.ts', import.meta.url), 'utf8');

test('disableInspect clears all inspection overlays and preserves selection for enableInspect', () => {
  const start = source.indexOf('let active = false;');
  const end = source.indexOf('export function getComputedStylesBlock');
  const slice = source.slice(start, end);
  const compiled = ts.transpileModule(slice, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;

  const events: string[] = [];
  const docListeners = new Map<string, Set<Function>>();
  const winListeners = new Map<string, Set<Function>>();
  const fakeEl = { id: 'dm-node', tagName: 'DIV' };
  const exportsObj: Record<string, any> = {};

  const ctx: any = {
    exports: exportsObj,
    document: {
      documentElement: { style: { cursor: '' } },
      addEventListener(type: string, fn: Function) {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: Function) {
        docListeners.get(type)?.delete(fn);
      },
    },
    window: {
      addEventListener(type: string, fn: Function) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: Function) {
        winListeners.get(type)?.delete(fn);
      },
      getSelection: () => ({ removeAllRanges() {} }),
    },
    browser: { runtime: { sendMessage: (m: any) => events.push(`msg:${m.type}:${String(m.payload)}`) } },
    setTimeout,
    clearTimeout,
    baseCursor: () => 'crosshair',
    restoreBaseCursor: () => events.push('restoreBaseCursor'),
    hideHover: () => events.push('hideHover'),
    hideSelect: () => events.push('hideSelect'),
    clearMeasureOverlays: () => events.push('clearMeasureOverlays'),
    setMultiSelectOverlaysVisible: (v: boolean) => events.push(`multiVisible:${v}`),
    clearComputedLayoutOverlay: () => events.push('clearComputedLayoutOverlay'),
    showSelect: () => events.push('showSelect'),
    showResizeDots: () => events.push('showResizeDots'),
    repositionResizeDots: () => events.push('repositionResizeDots'),
    updateSelectPosition: () => events.push('updateSelectPosition'),
    getElementById: (id: string) => (id === 'dm-1' ? fakeEl : null),
    isResizing: () => false,
    isMultiSelectActive: () => false,
    getSelectedIds: () => [],
  };

  runInNewContext(compiled, ctx);

  exportsObj.setSelectedElementId('dm-1');
  exportsObj.enableInspect(() => {});
  assert.equal(exportsObj.isInspectActive(), true);
  assert.equal(events.includes('multiVisible:true'), true);
  assert.equal(events.includes('showSelect'), true);
  assert.equal(events.includes('showResizeDots'), true);

  events.length = 0;
  exportsObj.disableInspect();
  assert.equal(exportsObj.isInspectActive(), false);
  assert.equal(exportsObj.getSelectedElementId(), 'dm-1');
  assert.deepEqual(events, [
    'restoreBaseCursor',
    'hideHover',
    'hideSelect',
    'clearMeasureOverlays',
    'multiVisible:false',
    'clearComputedLayoutOverlay',
    'msg:ELEMENT_HOVERED_INFO:null',
  ]);

  // Scroll/resize must not repaint overlays while inspect is off
  events.length = 0;
  for (const fn of winListeners.get('scroll') || []) fn();
  for (const fn of winListeners.get('resize') || []) fn();
  assert.deepEqual(events, []);

  // Re-enabling inspect restores overlays for the preserved selection
  exportsObj.enableInspect(() => {});
  assert.equal(events.includes('multiVisible:true'), true);
  assert.equal(events.includes('showSelect'), true);
  assert.equal(events.includes('showResizeDots'), true);
});
