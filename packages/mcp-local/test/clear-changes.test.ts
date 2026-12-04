import test from 'node:test';
import assert from 'node:assert/strict';
import { state } from '../src/state.js';
import { executeLocalTool } from '../src/tools.js';

test('state.removeChanges selectively removes style, text, dom, and comment IDs', () => {
  state.clear();
  state.replaceChanges({
    styleChanges: [
      { id: 's1', elementId: 'e1', selector: 'h1', property: 'color', oldValue: 'red', newValue: 'blue', timestamp: 1 },
      { id: 's2', elementId: 'e2', selector: 'h2', property: 'color', oldValue: 'black', newValue: 'green', timestamp: 2 },
    ],
    textChanges: [
      { id: 't1', elementId: 'e3', selector: 'p', oldText: 'a', newText: 'b', timestamp: 3 },
    ],
    domChanges: [
      { id: 'd1', elementId: 'e4', selector: 'div', action: 'move', tagName: 'div', timestamp: 4 },
    ],
    comments: [
      { id: 'c1', elementId: 'e5', selector: 'span', text: 'note', author: 'user', timestamp: 5, resolved: false },
      { id: 'c2', elementId: 'e6', selector: 'span', text: 'keep', author: 'user', timestamp: 6, resolved: false },
    ],
  });

  const removed = state.removeChanges(['s1', 't1', 'd1', 'c1', 'missing']);
  assert.equal(removed, 4);
  assert.deepEqual(state.getStyleChanges().map(c => c.id), ['s2']);
  assert.equal(state.getTextChanges().length, 0);
  assert.equal(state.getDomChanges().length, 0);
  assert.deepEqual(state.getComments().map(c => c.id), ['c2']);
  state.clear();
});

test('executeLocalTool clear_changes with ids keeps unrelated changes intact when offline', async () => {
  state.clear();
  state.replaceChanges({
    styleChanges: [
      { id: 's1', elementId: 'e1', selector: 'h1', property: 'color', oldValue: 'red', newValue: 'blue', timestamp: 1 },
      { id: 's2', elementId: 'e2', selector: 'h2', property: 'color', oldValue: 'black', newValue: 'green', timestamp: 2 },
    ],
  });

  const result = await executeLocalTool('clear_changes', { ids: ['s1'] });
  assert.equal(result.isError, undefined);
  assert.match(result.content[0]?.text || '', /Cleared 1 item from server state/);
  assert.deepEqual(state.getStyleChanges().map(c => c.id), ['s2']);

  const all = await executeLocalTool('clear_changes', {});
  assert.equal(all.isError, undefined);
  assert.equal(state.getStyleChanges().length, 0);
  state.clear();
});
