import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyToken, systemFor } from './token-engine.js';

test('systemFor detects design systems with shadcn precedence before Tailwind', () => {
  assert.equal(systemFor('--primary'), 'shadcn');
  assert.equal(systemFor('--radius'), 'shadcn');
  assert.equal(systemFor('--color-blue-500'), 'tailwind');
  assert.equal(systemFor('--spacing-4'), 'tailwind');
  assert.equal(systemFor('--cds-spacing-05'), 'carbon');
  assert.equal(systemFor('--md-sys-color-surface'), 'material');
  assert.equal(systemFor('--mui-palette-primary-main'), 'mui');
  assert.equal(systemFor('--bs-primary'), 'bootstrap');
  assert.equal(systemFor('--p-color-bg'), 'polaris');
  assert.equal(systemFor('--radix-accordion-content-height'), 'radix');
  assert.equal(systemFor('--custom-brand-color'), null);
});

test('classifyToken uses system taxonomy, then prefix rules, then CSS value heuristics', () => {
  assert.equal(classifyToken('--primary', '222.2 84% 4.9%', 'shadcn'), 'colour');
  assert.equal(classifyToken('--radius', '0.5rem', 'shadcn'), 'radius');
  assert.equal(classifyToken('--color-ink', 'oklch(0.2 0.05 250)', 'tailwind'), 'colour');
  assert.equal(classifyToken('--cds-productive-heading-03', '20px', 'carbon'), 'typography');

  // Prefix heuristics (match leading segment after `--`, not inner substrings)
  assert.equal(classifyToken('--brand-surface', 'var(--x)', null), 'colour');
  assert.equal(classifyToken('--gap-section', '16px', null), 'spacing');
  assert.equal(classifyToken('--corner-card', '8px', null), 'radius');
  assert.equal(classifyToken('--card-corner', '8px', null), 'spacing');
  assert.equal(classifyToken('--elevation-2', 'none', null), 'shadow');
  assert.equal(classifyToken('--font-heading', 'Inter, sans-serif', null), 'typography');

  // Value fallbacks including Color Level 4 & bare HSL triplets
  assert.equal(classifyToken('--x-a', 'oklab(0.6 0.1 -0.1)', null), 'colour');
  assert.equal(classifyToken('--x-b', '220 14% 96%', null), 'colour');
  assert.equal(classifyToken('--x-c', '0px 4px 12px rgb(0 0 0 / 0.1)', null), 'shadow');
  assert.equal(classifyToken('--x-d', '1.25rem', null), 'spacing');
  assert.equal(classifyToken('--x-e', '"Inter", system-ui, sans-serif', null), 'typography');
  assert.equal(classifyToken('--x-f', 'pointer', null), 'other');
});
