import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const content = readFileSync(new URL('./index.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('index.ts', content, ts.ScriptTarget.Latest, true);
const handleNode = ast.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'handleContentMessage');
assert.ok(handleNode);
const handleCode = handleNode.getText(ast);

function setupUndoHarness() {
  const calls: string[] = [];
  const context: any = {
    dmIsActiveInstance: () => true,
    canEditRoute: () => true,
    restoreOriginalPreview() {},
    undoStack: [
      { kind: 'style', elementId: 'el-1', property: 'color', oldValue: 'black', newValue: 'red', state: '' },
      { kind: 'delete-group', undo: () => { calls.push('stale-undo'); return false; }, redo: () => false },
    ],
    redoStack: [
      { kind: 'delete-group', undo: () => false, redo: () => { calls.push('stale-redo'); return false; } },
    ],
    applyStyleChange(id: string, prop: string, val: string) { calls.push(`style:${id}:${prop}:${val}`); },
    getSelectedElementId: () => null,
    getElementById: () => null,
    getChangesPayload: async () => ({ styleChanges: [], textChanges: [], domChanges: [], comments: [] }),
    buildElementInfo: () => ({}),
  };
  vm.createContext(context);
  vm.runInContext(ts.transpileModule(handleCode, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  return { context, calls };
}

test('UNDO discards stale unrecoverable DOM entries and advances to recoverable edits', async () => {
  const { context, calls } = setupUndoHarness();
  const res: any = await new Promise(resolve => context.handleContentMessage({ type: 'UNDO' }, null, resolve));
  assert.deepEqual(calls, ['stale-undo', 'style:el-1:color:black']);
  assert.equal(res.skippedStale, 1);
  assert.equal(res.undoCount, 0);
  assert.equal(res.redoCount, 2);
});

test('REDO discards stale unrecoverable DOM entries instead of looping forever', async () => {
  const { context, calls } = setupUndoHarness();
  const res: any = await new Promise(resolve => context.handleContentMessage({ type: 'REDO' }, null, resolve));
  assert.deepEqual(calls, ['stale-redo']);
  assert.equal(res.ok, false);
  assert.equal(res.errorCode, 'undo_unsafe');
  assert.equal(res.skippedStale, 1);
  assert.equal(res.redoCount, 0);
  // Pressing REDO again now has an empty stack instead of retrying the same failing entry 34 times.
  const second: any = await new Promise(resolve => context.handleContentMessage({ type: 'REDO' }, null, resolve));
  assert.equal(calls.length, 1);
  assert.equal(second.redoCount, 0);
});
