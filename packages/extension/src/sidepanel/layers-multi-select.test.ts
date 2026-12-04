import { createInspectorOperation, runInspectorAction } from './inspector-operation';
const beginInspectorOperation = () => createInspectorOperation(() => 0, false);
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(new URL('./sidepanel.ts', import.meta.url), 'utf8');
function harness(mode = false) {
  const start = source.indexOf('async function handleLayerClick(');
  const end = source.indexOf('async function selectParent(', start);
  const state = { beginInspectorOperation, runInspectorAction, layerMultiSelectMode: mode, multiSelectIds: [] as string[], multiSelectAnchor: null as string | null, focused: '',
    getVisibleLayers: () => ['a', 'b', 'c'].map(id => ({ id })),
    pushMultiSelectIds: async (ids: string[]) => { state.multiSelectIds = ids; },
    selectElement: async (id: string) => { state.focused = id; },
  };
  const context = vm.createContext(state);
  vm.runInContext(ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return { state, click: (id: string, modifiers = {}) => vm.runInContext(`handleLayerClick(${JSON.stringify(id)}, ${JSON.stringify(modifiers)})`, context) };
}

test('standalone mode adds/removes without modifiers and stays on after removing every layer', async () => {
  const { state, click } = harness(true);
  await click('a'); await click('c');
  assert.deepEqual(Array.from(state.multiSelectIds), ['a', 'c']);
  await click('a'); await click('c');
  assert.equal(state.multiSelectIds.length, 0);
  assert.equal(state.layerMultiSelectMode, true);
  await click('b');
  assert.deepEqual(Array.from(state.multiSelectIds), ['b']);
});

test('plain click, Shift range and Cmd/Ctrl toggle remain available with mode off', async () => {
  for (const modifier of ['metaKey', 'ctrlKey']) {
    const { state, click } = harness();
    await click('a'); await click('c', { [modifier]: true });
    assert.deepEqual(Array.from(state.multiSelectIds), ['a', 'c']);
    await click('b', { shiftKey: true });
    assert.deepEqual(Array.from(state.multiSelectIds), ['a', 'c', 'b']);
    await click('c');
    assert.equal(state.multiSelectIds.length, 0);
    assert.equal(state.multiSelectAnchor, 'c');
  }
});

test('Shift range takes priority over standalone toggle', async () => {
  const { state, click } = harness(true);
  await click('a');
  assert.equal(state.multiSelectAnchor, 'a');
  await click('c', { shiftKey: true });
  assert.deepEqual(Array.from(state.multiSelectIds), ['a', 'b', 'c']);
});

test('multi-select bar renders sticky top positioning, Clear selection, contextual Show/Hide, and routes clear through page synchronization', () => {
  assert.doesNotMatch(source, /data-dm-action="toggle-layer-multi-select"/);
  assert.match(source, /position:sticky;top:0;left:0;z-index:5;display:flex;flex-wrap:wrap;align-items:center;/);
  assert.match(source, /data-dm-bulk-action="clear-selection"[^>]*>[^<]*Clear selection<\/button>/);
  assert.match(source, /case 'clear-multi-select': \{\s+layerMultiSelectMode = false;\s+runInspectorAction\(pushMultiSelectIds\(\[\], operation\)/);
  assert.match(source, /action === 'clear-selection'\) \{ layerMultiSelectMode = false;[^\n]+pushMultiSelectIds\(\[\], operation\)/);
});

test('Changes empty state renders two distinct 2-line paragraphs and Media copy writes actual asset blobs rather than URL strings', () => {
  assert.match(source, /<p style="font-size:11px;margin:8px auto 0;padding:0 8px;color:var\(--dm-text-dim\);max-width:296px;line-height:1\.5;">Edits you make on the page show up here, ready to copy as a prompt or send straight to your agent\.<\/p>/);
  assert.match(source, /<p style="font-size:11px;margin:8px auto 0;padding:0 16px;color:var\(--dm-text-dim\);max-width:236px;line-height:1\.5;">Picking up where you left off\? Import a previously exported JSON\.<\/p>/);
  assert.doesNotMatch(source, /navigator\.clipboard\.writeText\(m\.src\)/);
  assert.match(source, /async function mediaAssetToPngBlob\(/);
});
