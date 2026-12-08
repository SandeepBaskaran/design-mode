import test from 'node:test';
import assert from 'node:assert/strict';
import { state } from '../src/state.js';
import { executeLocalTool } from '../src/tools.js';

test('executeLocalTool returns explicit errors for offline browser mutations and unknown tools', async () => {
  state.clear();

  const applyRes = await executeLocalTool('apply_changes', {
    changes: [{ elementId: 'dm-1', styles: { color: 'red' } }],
  });
  assert.equal(applyRes.isError, true);
  assert.match(applyRes.content[0]?.text || '', /Extension not connected/);

  const shotRes = await executeLocalTool('get_screenshot', {});
  assert.equal(shotRes.isError, true);
  assert.match(shotRes.content[0]?.text || '', /Extension not connected/);

  const resolveRes = await executeLocalTool('mark_comment_resolved', { commentId: 'c-1', resolved: true });
  assert.equal(resolveRes.isError, true);
  assert.match(resolveRes.content[0]?.text || '', /Extension not connected/);

  const unknownRes = await executeLocalTool('nonexistent_tool', {});
  assert.equal(unknownRes.isError, true);
  assert.match(unknownRes.content[0]?.text || '', /Unknown tool/);

  const emptyExport = await executeLocalTool('export_changes', { format: 'css' });
  assert.equal(emptyExport.isError, undefined);
  assert.match(emptyExport.content[0]?.text || '', /No changes to export/);
});

test('executeLocalTool formats css, scss, tailwind, jsx exports and stores offline status updates', async () => {
  state.clear();
  state.replaceChanges({
    styleChanges: [
      {
        id: 's1',
        elementId: 'e1',
        selector: '.hero',
        property: 'display',
        oldValue: 'block',
        newValue: 'flex',
        timestamp: 1,
      },
      {
        id: 's2',
        elementId: 'e1',
        selector: '.hero',
        property: 'fontWeight',
        oldValue: '400',
        newValue: '600',
        timestamp: 2,
      },
    ],
  });

  const css = await executeLocalTool('export_changes', { format: 'css' });
  assert.match(css.content[0]?.text || '', /font-weight:\s*600/);

  const scss = await executeLocalTool('export_changes', { format: 'scss' });
  assert.match(scss.content[0]?.text || '', /Design Mode SCSS export/);

  const tailwind = await executeLocalTool('export_changes', { format: 'tailwind' });
  assert.match(tailwind.content[0]?.text || '', /class="flex font-semibold"/);

  const jsx = await executeLocalTool('export_changes', { format: 'jsx' });
  assert.match(jsx.content[0]?.text || '', /fontWeight:\s*600/);

  const statusRes = await executeLocalTool('set_change_status', { status: 'resolved', ids: ['s1'] });
  assert.equal(statusRes.isError, undefined);
  assert.match(statusRes.content[0]?.text || '', /Marked 1 item as resolved/);
  state.clear();
});
