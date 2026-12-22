import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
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

test('preserves :active/:hover/@starting states and breakpoint scoping across get_changes and export_changes (#111, #112)', async () => {
  state.clear();
  const route = 'http://localhost:3000/demo';
  const styleChanges = [
    {
      id: 's-tab1-tr', elementId: 'dm-1', selector: '.tabs > button.tab:nth-of-type(1)',
      property: 'transitionDuration', oldValue: '0s', newValue: '200ms',
      viewportWidth: 402, breakpoint: 'mobile' as const, timestamp: 1, pageUrl: route, routeKey: route,
    },
    {
      id: 's-tab1-act', elementId: 'dm-1', selector: '.tabs > button.tab:nth-of-type(1)',
      property: 'scale', oldValue: 'none', newValue: '0.96', state: ':active',
      viewportWidth: 402, breakpoint: 'mobile' as const, timestamp: 2, pageUrl: route, routeKey: route,
    },
    {
      id: 's-tab2-tr', elementId: 'dm-2', selector: '.tabs > button.tab:nth-of-type(2)',
      property: 'transition-duration', oldValue: '0s', newValue: '200ms',
      viewportWidth: 402, breakpoint: 'mobile' as const, timestamp: 3, pageUrl: route, routeKey: route,
    },
    {
      id: 's-tab2-act', elementId: 'dm-2', selector: '.tabs > button.tab:nth-of-type(2)',
      property: 'scale', oldValue: 'none', newValue: '0.96', state: ':active',
      viewportWidth: 402, breakpoint: 'mobile' as const, timestamp: 4, pageUrl: route, routeKey: route,
    },
    {
      id: 's-tab2-hov', elementId: 'dm-2', selector: '.tabs > button.tab:nth-of-type(2)',
      property: 'backgroundColor', oldValue: 'transparent', newValue: '#f2f2f7', state: ':hover',
      viewportWidth: 402, breakpoint: 'mobile' as const, timestamp: 5, pageUrl: route, routeKey: route,
    },
  ];
  state.updateSession({
    pageUrl: route,
    pageTitle: 'Demo',
    styleChanges: [],
    textChanges: [],
    cssBlock: '',
    routeGroups: [{ url: route, routeKey: route, styleChanges, textChanges: [], domChanges: [], comments: [] }],
  });
  state.replaceChanges({ styleChanges });

  const reportRes = await executeLocalTool('get_changes', {});
  const report = JSON.parse(reportRes.content[0]?.text || '{}');

  // Every :active / :hover entry stays distinct on top-level styleChanges, routeGroups, and items
  const activeEntries = report.styleChanges.filter((c: any) => c.property === 'scale');
  assert.equal(activeEntries.length, 2);
  for (const e of activeEntries) {
    assert.equal(e.state, ':active');
    assert.equal(e.breakpoint, 'mobile');
    assert.equal(e.viewportWidth, 402);
    assert.match(e.cssRule, /@media \(max-width: 767px\) \{ \.tabs > button\.tab:nth-of-type\(\d\):active \{ scale: 0\.96; \} \}/);
  }
  const hoverItem = report.items.find((i: any) => i.id === 's-tab2-hov');
  assert.equal(hoverItem.state, ':hover');
  assert.equal(hoverItem.property, 'background-color');
  assert.equal(hoverItem.breakpoint, 'mobile');
  assert.equal(hoverItem.viewportWidth, 402);

  // cssBlock keeps :active/:hover out of base resting selectors and inside mobile @media
  assert.match(report.cssBlock, /@media \(max-width: 767px\)/);
  assert.match(report.cssBlock, /\.tabs > button\.tab:nth-of-type\(1\):active \{\s+scale: 0\.96;\s+\}/);
  assert.match(report.cssBlock, /\.tabs > button\.tab:nth-of-type\(2\):hover \{\s+background-color: #f2f2f7;\s+\}/);
  assert.doesNotMatch(report.cssBlock, /\.tabs > button\.tab:nth-of-type\(1\) \{\s+[^}]*scale: 0\.96/);

  // JSX must parse as valid JS with unique identifiers, camelCase keys, and no :active in base objects
  const jsxText = (await executeLocalTool('export_changes', { format: 'jsx' })).content[0]?.text || '';
  new vm.Script(jsxText);
  assert.match(jsxText, /transitionDuration:\s*'200ms'/);
  assert.match(jsxText, /const mobileStyles1 =/);
  assert.match(jsxText, /const mobileStyles2 =/);
  assert.match(jsxText, /\/\/ \.tabs > button\.tab:nth-of-type\(1\) \(:active · mobile · 402px/);

  // Tailwind includes responsive + state prefixes
  const twText = (await executeLocalTool('export_changes', { format: 'tailwind' })).content[0]?.text || '';
  assert.match(twText, /max-md:active:\[scale:0\.96\]/);
  assert.match(twText, /max-md:hover:\[background-color:#f2f2f7\]/);

  // Prompt & Markdown preserve (on press) / (on hover)
  const promptText = (await executeLocalTool('export_changes', { format: 'prompt' })).content[0]?.text || '';
  assert.match(promptText, /scale none → 0\.96 \(on press\) _\(mobile · 402px\)_/);
  assert.match(promptText, /background-color transparent → #f2f2f7 \(on hover\) _\(mobile · 402px\)_/);
  state.clear();
});

test('scopes multi-breakpoint edits by media tier and deduplicates mixed-case CSS properties (#111, #112)', async () => {
  state.clear();
  state.replaceChanges({
    styleChanges: [
      {
        id: 'bp-mob', elementId: 'e1', selector: '#demo > button.play',
        property: 'fontSize', oldValue: '14px', newValue: '15px',
        viewportWidth: 375, breakpoint: 'mobile', timestamp: 1,
      },
      {
        id: 'bp-tab', elementId: 'e1', selector: '#demo > button.play',
        property: 'borderTopLeftRadius', oldValue: '54px', newValue: '10px',
        viewportWidth: 800, breakpoint: 'tablet', timestamp: 2,
      },
      {
        id: 'bp-desk', elementId: 'e1', selector: '#demo > button.play',
        property: 'color', oldValue: 'rgb(51, 51, 51)', newValue: '#1a5fb4',
        viewportWidth: 1280, breakpoint: 'desktop', timestamp: 3,
      },
      {
        id: 'anim-1', elementId: 'e2', selector: '#demo span.label',
        property: 'animation-duration', oldValue: '0s', newValue: '1s',
        timestamp: 4,
      },
      {
        id: 'anim-2', elementId: 'e2', selector: '#demo span.label',
        property: 'animationDuration', oldValue: '1s', newValue: '2s',
        timestamp: 5,
      },
    ],
  });

  const report = JSON.parse((await executeLocalTool('get_changes', {})).content[0]?.text || '{}');
  assert.match(report.cssBlock, /@media \(min-width: 768px\) and \(max-width: 1023px\) \{[\s\S]*border-top-left-radius: 10px;/);
  assert.match(report.cssBlock, /@media \(max-width: 767px\) \{[\s\S]*font-size: 15px;/);
  assert.match(report.cssBlock, /^#demo > button\.play \{\s+color: #1a5fb4;\s+\}/);

  // Mixed kebab-case + camelCase deduplicates to latest value across CSS and items[]
  const cssText = (await executeLocalTool('export_changes', { format: 'css' })).content[0]?.text || '';
  assert.equal((cssText.match(/animation-duration:/g) || []).length, 1);
  assert.match(cssText, /animation-duration: 2s;/);
  assert.equal(report.items.find((i: any) => i.id === 'anim-1').property, 'animation-duration');
  assert.equal(report.items.find((i: any) => i.id === 'anim-2').property, 'animation-duration');

  // Top-level desktop + tablet + mobile JS export remains valid JS
  const jsxText = (await executeLocalTool('export_changes', { format: 'jsx' })).content[0]?.text || '';
  new vm.Script(jsxText);
  assert.match(jsxText, /const styles1 =/);
  assert.match(jsxText, /const tabletStyles3 =/);
  assert.match(jsxText, /const mobileStyles4 =/);
  state.clear();
});
