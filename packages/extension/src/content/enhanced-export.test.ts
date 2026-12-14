import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import type { TextChange } from './change-tracker';

const code = transformSync(readFileSync(new URL('./enhanced-export.ts', import.meta.url), 'utf8'), {
  loader: 'ts', format: 'cjs',
}).code;

function prompt(changes: TextChange[], comments: { selector: string; text: string; region?: { x: number; y: number; w: number; h: number } }[] = []): string {
  const dependencies: Record<string, unknown> = {
    './helpers': { getElementById: () => null },
    './change-tracker': {
      getStyleChanges: () => [], getTextChanges: () => changes, getDomChanges: () => [],
    },
    './source-detection': {},
    './root-var-store': { getTokenEdits: () => [] },
    './token-engine': { getTokenIndex: () => ({ tokens: [] }) },
  };
  const module = { exports: {} as { exportMarkdown: () => string } };
  runInNewContext(code, {
    module,
    require: (name: string) => {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
    document: { title: 'Link fixture' },
    window: { location: { href: 'https://example.test/active' } },
  });
  return module.exports.exportMarkdown(comments);
}

function change(overrides: Partial<TextChange> = {}): TextChange {
  return {
    id: 'link-edit', elementId: 'link', selector: 'a.link', timestamp: 1,
    oldText: '/before', newText: '/after', attributeName: 'href', ...overrides,
  };
}

test('a drawn region is copied with its size and position', () => {
  const result = prompt([], [{ selector: 'region', text: 'make this tighter', region: { x: 40.2, y: 200.6, w: 120.4, h: 80.2 } }]);
  assert.ok(result.includes('- region note, 120×80 at x 40, y 201: make this tighter'));
  assert.ok(!result.includes('only reach the agent'));
});

test('active-route prompt labels href edits as attributes, retaining exact before and after values', () => {
  for (const [oldText, newText] of [
    ['/before', '/after'],
    ['', '/added'],
    ['/removed', ''],
    [' /before?q="quoted" ', ' /after?q="quoted" '],
  ]) {
    const result = prompt([change({ oldText, newText, breakpoint: 'mobile', viewportWidth: 390 })]);
    assert.ok(result.includes(`- a.link href: ${JSON.stringify(oldText)} → ${JSON.stringify(newText)} _(mobile · 390px)_`));
    assert.ok(!result.includes('a.link text'));
    assert.ok(!result.includes('Text edits use git word-diff'));
  }
});

test('mixed attribute and text edits preserve chronology, text word-diff and rewrite formatting', () => {
  const result = prompt([
    change({ timestamp: 3 }),
    change({ id: 'text-diff', attributeName: undefined, oldText: 'Read the old guide', newText: 'Read the new guide', timestamp: 1 }),
    change({ id: 'text-rewrite', attributeName: undefined, oldText: 'Before', newText: 'After', timestamp: 2 }),
  ]);
  assert.ok(result.includes('- a.link text: Read the [-old-]{+new+} guide'));
  assert.ok(result.includes('- a.link text → "After"'));
  assert.ok(result.includes('Text edits use git word-diff'));
  assert.ok(result.indexOf('a.link text:') < result.indexOf('a.link text →'));
  assert.ok(result.indexOf('a.link text →') < result.indexOf('a.link href:'));
});

test('consolidated Detected replacements emit a dedicated Design system consolidations section', () => {
  const deps: Record<string, unknown> = {
    './helpers': { getElementById: () => null },
    './change-tracker': {
      getStyleChanges: () => [
        {
          id: 's1', elementId: 'e1', selector: '.card', label: 'div.card',
          property: 'borderTopLeftRadius', oldValue: '8px', newValue: 'var(--radius)',
          timestamp: 1, groupKind: 'consolidate', groupId: 'con-1', groupLabel: 'Consolidate 8px → var(--radius)',
        },
        {
          id: 's2', elementId: 'e2', selector: '.btn', label: 'button.btn',
          property: 'borderTopRightRadius', oldValue: '8px', newValue: 'var(--radius)',
          timestamp: 1, groupKind: 'consolidate', groupId: 'con-1', groupLabel: 'Consolidate 8px → var(--radius)',
        },
      ],
      getTextChanges: () => [],
      getDomChanges: () => [],
    },
    './source-detection': {},
    './root-var-store': { getTokenEdits: () => [] },
    './token-engine': { getTokenIndex: () => ({ tokens: [] }) },
  };
  const mod = { exports: {} as { exportMarkdown: () => string } };
  runInNewContext(code, {
    module: mod,
    require: (name: string) => deps[name],
    document: { title: 'Consolidate fixture' },
    window: { location: { href: 'https://example.test/' } },
  });
  const md = mod.exports.exportMarkdown();
  assert.ok(md.includes('## Design system consolidations'));
  assert.ok(md.includes('Replace hardcoded `8px`'));
  assert.ok(md.includes('`var(--radius)`'));
  assert.ok(md.includes('2 occurrences'));
});

test('exportMarkdown includes Files touched summary when source locations exist', () => {
  const deps: Record<string, unknown> = {
    './helpers': {
      getElementById: () => ({ id: 'hero-cta', tagName: 'BUTTON', className: 'cta' }),
      generateSelector: (el: { id?: string }) => (el?.id ? `#${el.id}` : '.el'),
    },
    './change-tracker': {
      getStyleChanges: () => [
        { id: 's1', elementId: 'e1', selector: '#hero-cta', property: 'color', oldValue: '#000', newValue: '#fff', timestamp: 1 },
        { id: 's2', elementId: 'e2', selector: '.card', property: 'padding', oldValue: '8px', newValue: '16px', timestamp: 2 },
      ],
      getTextChanges: () => [
        { id: 't1', elementId: 'e1', selector: '#hero-cta', oldText: 'Buy', newText: 'Start free', timestamp: 3 },
      ],
      getDomChanges: () => [],
    },
    './source-detection': {
      getSourceLocation: (el: { id?: string }) =>
        el?.id === 'hero-cta'
          ? { file: 'src/components/Hero.tsx', line: 42 }
          : { file: 'src/components/Card.tsx', line: 18 },
    },
    './root-var-store': { getTokenEdits: () => [] },
    './token-engine': { getTokenIndex: () => ({ tokens: [] }) },
  };
  const mod = { exports: {} as { exportMarkdown: () => string } };
  runInNewContext(code, {
    module: mod,
    require: (name: string) => deps[name],
    document: { title: 'Source files fixture' },
    window: { location: { href: 'https://example.test/' } },
  });
  const md = mod.exports.exportMarkdown();
  assert.ok(md.includes('## Files touched'));
  assert.ok(md.includes('- `src/components/Hero.tsx` (line 42)'));
  assert.ok(md.indexOf('## Files touched') < md.indexOf('## Changes'));
});
