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

test('executeLocalTool formats ordered prompt and markdown exports across all change kinds', async () => {
  state.clear();
  state.updateSession({
    pageUrl: 'https://example.test',
    pageTitle: 'Hero fixture',
    styleChanges: [],
    textChanges: [],
    cssBlock: '',
    tokenChanges: [
      {
        cssVar: '--accent',
        oldValue: '#2563eb',
        newValue: '#7c3aed',
        scopeSelector: ':root',
        cssRule: ':root { --accent: #7c3aed; }',
      },
    ],
  });
  state.replaceChanges({
    styleChanges: [
      {
        id: 's1',
        elementId: 'e1',
        selector: '.hero-cta',
        property: 'color',
        oldValue: '#111111',
        newValue: 'var(--accent)',
        timestamp: 20,
      },
    ],
    textChanges: [
      {
        id: 't1',
        elementId: 'e1',
        selector: '.hero-cta',
        oldText: 'Get started',
        newText: 'Start free trial',
        timestamp: 10,
      },
    ],
    domChanges: [
      {
        id: 'd1',
        elementId: 'e2',
        selector: '.badge',
        action: 'delete',
        tagName: 'span',
        timestamp: 30,
      },
    ],
    comments: [
      {
        id: 'c1',
        elementId: 'e1',
        selector: '.hero-cta',
        text: 'Match primary pill radius',
        timestamp: 40,
        updatedAt: 40,
        pageUrl: 'https://example.test',
      },
    ],
  });

  const promptRes = await executeLocalTool('export_changes', { format: 'prompt' });
  assert.equal(promptRes.isError, undefined);
  const promptText = promptRes.content[0]?.text || '';
  assert.match(promptText, /## Tokens changed/);
  assert.match(promptText, /`--accent` \(:root\): #2563eb → #7c3aed/);
  assert.match(promptText, /## Ordered changes/);
  assert.match(promptText, /\[text\] `\.hero-cta`: "Get started" → "Start free trial" \(id: t1\)/);
  assert.match(promptText, /\[style\] `\.hero-cta`: color #111111 → var\(--accent\) \(id: s1\)/);
  assert.match(promptText, /\[dom\] `\.badge`: delete \(id: d1\)/);
  assert.match(promptText, /\[comment\] `\.hero-cta`: Match primary pill radius \(id: c1\)/);
  assert.ok(promptText.indexOf('[text]') < promptText.indexOf('[style]'));
  assert.ok(promptText.indexOf('[style]') < promptText.indexOf('[dom]'));
  assert.ok(promptText.indexOf('[dom]') < promptText.indexOf('[comment]'));

  const mdRes = await executeLocalTool('export_changes', { format: 'markdown' });
  assert.equal(mdRes.isError, undefined);
  assert.equal(mdRes.content[0]?.text, promptText);
  state.clear();
});
