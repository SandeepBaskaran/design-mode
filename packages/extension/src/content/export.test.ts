import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import type { StyleChange } from './change-tracker.ts';
import {
  exportCSS,
  exportJSX,
  exportSCSS,
  exportTailwind,
  formatSingleCssRule,
} from './export.ts';

function change(overrides: Partial<StyleChange> & Pick<StyleChange, 'id' | 'selector' | 'property' | 'newValue'>): StyleChange {
  return {
    elementId: overrides.id,
    oldValue: '0s',
    timestamp: 1,
    ...overrides,
  };
}

describe('Extension export formatting (#111, #112)', () => {
  it('separates :hover/:active/@starting and viewport tiers cleanly across CSS, SCSS, Tailwind, and JSX', () => {
    const changes: StyleChange[] = [
      change({ id: '1', selector: '.tab-a', property: 'transitionDuration', newValue: '200ms', viewportWidth: 402, breakpoint: 'mobile' }),
      change({ id: '2', selector: '.tab-a', property: 'scale', newValue: '0.96', state: ':active', viewportWidth: 402, breakpoint: 'mobile' }),
      change({ id: '3', selector: '.tab-b', property: 'transition-duration', newValue: '200ms', viewportWidth: 402, breakpoint: 'mobile' }),
      change({ id: '4', selector: '.tab-b', property: 'backgroundColor', newValue: '#f2f2f7', state: ':hover', viewportWidth: 402, breakpoint: 'mobile' }),
      change({ id: '5', selector: '.card', property: 'opacity', newValue: '0', state: '@starting' }),
    ];

    const css = exportCSS(changes);
    assert.match(css, /@starting-style \{\s+\.card \{\s+opacity: 0;\s+\}\s+\}/);
    assert.match(css, /@media \(max-width: 767px\) \{[\s\S]*\.tab-a:active \{\s+scale: 0\.96;/);
    assert.match(css, /\.tab-b:hover \{\s+background-color: #f2f2f7;/);

    const scss = exportSCSS(changes);
    assert.match(scss, /@media \(max-width: 767px\)/);

    const tw = exportTailwind(changes);
    assert.match(tw, /max-md:active:\[scale:0\.96\]/);
    assert.match(tw, /max-md:hover:\[background-color:#f2f2f7\]/);

    const jsx = exportJSX(changes);
    new vm.Script(jsx);
    assert.match(jsx, /const mobileStyles1 =/);
    assert.match(jsx, /const mobileStyles2 =/);
    assert.match(jsx, /transitionDuration: '200ms'/);

    assert.equal(
      formatSingleCssRule(changes[1]),
      '@media (max-width: 767px) { .tab-a:active { scale: 0.96; } }',
    );
  });

  it('deduplicates mixed camelCase and kebab-case property edits to latest write', () => {
    const changes: StyleChange[] = [
      change({ id: '1', selector: '#hero span', property: 'animation-duration', newValue: '1s', timestamp: 1 }),
      change({ id: '2', selector: '#hero span', property: 'animationDuration', newValue: '2s', timestamp: 2 }),
    ];
    const css = exportCSS(changes);
    assert.equal((css.match(/animation-duration:/g) || []).length, 1);
    assert.match(css, /animation-duration: 2s;/);
  });
});
