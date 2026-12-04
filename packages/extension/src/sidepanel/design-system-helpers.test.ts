import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildFilteredDesignSystemExport,
  findConsolidatedTokenForScaleEntry,
  formatEditedColorForToken,
  formatRgbaDisplay,
  formatScopeMeta,
  isBareHslTriplet,
  makeTokenEditKey,
  parseCssColorAny,
  parseTokenReference,
  type DesignSystemLike,
} from './design-system-helpers';

const sampleDs: DesignSystemLike = {
  tokens: [
    {
      cssVar: '--radius',
      value: '8px',
      resolvedValue: '8px',
      group: 'radius',
      usageCount: 13,
      scope: { selector: ':root', kind: 'root', active: true, matchCount: 1 },
      scopes: [':root'],
      variants: [{ scope: { selector: ':root', kind: 'root', active: true, matchCount: 1 }, value: '8px', resolvedValue: '8px', usageCount: 13 }],
      system: 'shadcn',
    },
    {
      cssVar: '--primary',
      value: '222.2 84% 4.9%',
      resolvedValue: '222.2 84% 4.9%',
      group: 'colour',
      usageCount: 5,
      scope: { selector: ':root', kind: 'root', active: true, matchCount: 1 },
      scopes: [':root', '.dark'],
      variants: [
        { scope: { selector: ':root', kind: 'root', active: true, matchCount: 1 }, value: '222.2 84% 4.9%', resolvedValue: '222.2 84% 4.9%', usageCount: 5 },
        { scope: { selector: '.dark', kind: 'theme', active: false, matchCount: 0 }, value: '210 40% 98%', resolvedValue: '210 40% 98%', usageCount: 0 },
      ],
      system: 'shadcn',
    },
    {
      cssVar: '--unused-color',
      value: 'oklch(0.708 0 0)',
      resolvedValue: 'oklch(0.708 0 0)',
      group: 'colour',
      usageCount: 0,
      scope: { selector: ':root', kind: 'root', active: true, matchCount: 1 },
      scopes: [':root'],
      variants: [{ scope: { selector: ':root', kind: 'root', active: true, matchCount: 1 }, value: 'oklch(0.708 0 0)', resolvedValue: 'oklch(0.708 0 0)', usageCount: 0 }],
      system: 'tailwind',
    },
  ],
  scales: {
    spacing: [{ value: '16px', count: 4 }],
    radius: [{ value: '8px', count: 13 }],
    fontSize: [{ value: '14px', count: 10 }],
    shadow: [],
  },
  systems: [
    { id: 'shadcn', label: 'shadcn/ui', tokenCount: 2 },
    { id: 'tailwind', label: 'Tailwind', tokenCount: 1 },
  ],
  scopes: [
    { selector: ':root', kind: 'root', active: true, matchCount: 1 },
    { selector: '.dark', kind: 'theme', active: false, matchCount: 0 },
  ],
};

test('filtered export obeys group, system, scope, used-only, and edited values', () => {
  const radiusOnly = buildFilteredDesignSystemExport({
    ds: sampleDs,
    presets: [],
    activeTab: 'declared',
    tokenFilter: 'radius',
    tokenSystemFilter: 'shadcn',
    tokenScopeFilter: 'all',
    tokenUsedOnlyFilter: true,
    editedTokens: new Map([[makeTokenEditKey(':root', '--radius'), '12px']]),
    url: 'designmode.app',
    exportedAt: 100,
  });
  const tokens = radiusOnly.payload.tokens as Array<{ cssVar: string; value: string }>;
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].cssVar, '--radius');
  assert.equal(tokens[0].value, '12px');
  assert.deepEqual(radiusOnly.payload.scales, { spacing: [], radius: [], fontSize: [], shadow: [] });

  const darkOnly = buildFilteredDesignSystemExport({
    ds: sampleDs,
    presets: [],
    activeTab: 'declared',
    tokenFilter: 'all',
    tokenSystemFilter: null,
    tokenScopeFilter: '.dark',
    tokenUsedOnlyFilter: false,
    editedTokens: new Map(),
    url: 'designmode.app',
  });
  const darkTokens = darkOnly.payload.tokens as Array<{ cssVar: string; value: string; scope: { selector: string } }>;
  assert.equal(darkTokens.length, 1);
  assert.equal(darkTokens[0].value, '210 40% 98%');
  assert.equal(darkTokens[0].scope.selector, '.dark');
});

test('filtered export respects detected and defined tabs', () => {
  const detected = buildFilteredDesignSystemExport({
    ds: sampleDs,
    presets: [],
    activeTab: 'detected',
    tokenFilter: 'radius',
    tokenSystemFilter: null,
    tokenScopeFilter: 'all',
    tokenUsedOnlyFilter: false,
    editedTokens: new Map(),
    url: 'designmode.app',
  });
  assert.equal(detected.count, 1);
  assert.deepEqual((detected.payload.scales as any).radius, [{ value: '8px', count: 13 }]);
  assert.deepEqual((detected.payload.scales as any).spacing, []);

  const defined = buildFilteredDesignSystemExport({
    ds: sampleDs,
    presets: [
      { id: '1', name: 'Card', kind: 'appearance', styles: { borderRadius: '8px' }, createdAt: 1 },
      { id: '2', name: 'Heading', kind: 'typography', styles: { fontSize: '24px' }, createdAt: 2 },
    ],
    activeTab: 'defined',
    tokenFilter: 'radius',
    tokenSystemFilter: null,
    tokenScopeFilter: 'all',
    tokenUsedOnlyFilter: false,
    editedTokens: new Map(),
    url: 'designmode.app',
  });
  assert.equal(defined.count, 1);
  assert.equal((defined.payload.presets as any)[0].name, 'Card');
});

test('CSS colors parse lab, lch, oklch, bare shadcn HSL, and percentages cleanly', () => {
  assert.ok(isBareHslTriplet('222.2 84% 4.9%'));
  assert.ok(!isBareHslTriplet('8px'));

  const shadcn = parseCssColorAny('0 0% 100%');
  assert.deepEqual(shadcn, [255, 255, 255, 1]);

  const translucent = parseCssColorAny('oklch(1 0 0 / 10%)');
  assert.ok(translucent);
  const formatted = formatRgbaDisplay(translucent, 'hex');
  assert.equal(formatted.text, '#ffffff');
  assert.equal(formatted.alphaPct, 10);

  const lab = parseCssColorAny('lab(100 0 0)');
  assert.ok(lab);
  assert.equal(lab[0], 255);
  assert.equal(lab[1], 255);
  assert.equal(lab[2], 255);

  const lch = parseCssColorAny('lch(0 0 0)');
  assert.deepEqual(lch, [0, 0, 0, 1]);
});

test('formatEditedColorForToken preserves shadcn bare HSL syntax and var() links', () => {
  assert.equal(formatEditedColorForToken('#ff0000', '222.2 84% 4.9%'), '0 100% 50%');
  assert.equal(formatEditedColorForToken('var(--accent)', '222.2 84% 4.9%'), 'var(--accent)');
  assert.equal(formatEditedColorForToken('#ff0000', 'oklch(0.708 0 0)'), '#ff0000');
});

test('parseTokenReference distinguishes pure var() aliases from calc formulas', () => {
  assert.deepEqual(parseTokenReference('var(--background)'), { kind: 'alias', targetVar: '--background' });
  assert.deepEqual(parseTokenReference('var(--accent, #000)'), { kind: 'alias', targetVar: '--accent', fallback: '#000' });
  assert.deepEqual(parseTokenReference('calc(var(--radius) - 2px)'), { kind: 'formula', vars: ['--radius'] });
  assert.equal(parseTokenReference('#ffffff'), null);
});

test('formatScopeMeta produces human-readable theme labels', () => {
  const rootMeta = formatScopeMeta(':root', true, 42);
  assert.equal(rootMeta.title, 'Base theme');
  assert.equal(rootMeta.optionLabel, 'Base theme (:root) · 42 · active');

  const darkMeta = formatScopeMeta('.dark', false, 18);
  assert.equal(darkMeta.title, 'Dark theme');
  assert.equal(darkMeta.optionLabel, 'Dark theme (.dark) · 18 · inactive on page');
});

test('findConsolidatedTokenForScaleEntry tracks active consolidation per scale and rawValue', () => {
  const match = findConsolidatedTokenForScaleEntry('radius', '8px', [
    { property: 'borderTopLeftRadius', oldValue: '8px', newValue: 'var(--radius)', groupKind: 'consolidate', groupId: 'c1' },
    { property: 'borderTopRightRadius', oldValue: '8px', newValue: 'var(--radius)', groupKind: 'consolidate', groupId: 'c1' },
    { property: 'paddingTop', oldValue: '8px', newValue: 'var(--spacing-2)', groupKind: 'consolidate', groupId: 'c2' },
    { property: 'borderBottomLeftRadius', oldValue: '12px', newValue: 'var(--radius-lg)' },
  ]);
  assert.deepEqual(match, { cssVar: '--radius', count: 2, groupId: 'c1' });
  assert.equal(findConsolidatedTokenForScaleEntry('radius', '12px', []), null);
});
