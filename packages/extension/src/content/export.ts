// ============================================================
// Design Mode — Export System
// CSS, Tailwind, SCSS, JSX export + GitHub issue generation
// ============================================================

import { classifyBreakpoint, type Breakpoint } from '../shared';
import type { StyleChange } from './change-tracker';

// --- Shared Grouping & Formatting Helpers ---

const BREAKPOINT_ORDER: Record<Breakpoint, number> = { desktop: 0, tablet: 1, mobile: 2 };

export function normalizeCssProperty(prop: string): string {
  if (prop.startsWith('--')) return prop;
  return prop.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
}

function effectiveBreakpoint(change: { breakpoint?: Breakpoint; viewportWidth?: number }): Breakpoint | undefined {
  if (change.breakpoint) return change.breakpoint;
  if (typeof change.viewportWidth === 'number' && Number.isFinite(change.viewportWidth)) {
    return classifyBreakpoint(change.viewportWidth);
  }
  return undefined;
}

function mediaQueryForBreakpoint(bp?: Breakpoint): string | null {
  if (bp === 'mobile') return '@media (max-width: 767px)';
  if (bp === 'tablet') return '@media (min-width: 768px) and (max-width: 1023px)';
  return null;
}

function breakpointCommentSuffix(bp?: Breakpoint, widths: number[] = []): string {
  if (!bp || bp === 'desktop') return '';
  const px = widths.length > 0 ? ` · ${widths.map(w => `${w}px`).join(', ')}` : '';
  return `${bp}${px}`;
}

function formatJsPropertyKey(prop: string): string {
  const kebab = normalizeCssProperty(prop);
  if (kebab.startsWith('--')) return `'${kebab.replace(/'/g, "\\'")}'`;
  const camel = kebab.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(camel) ? camel : `'${kebab.replace(/'/g, "\\'")}'`;
}

export function formatSingleCssRule(c: Pick<StyleChange, 'selector' | 'property' | 'newValue' | 'state' | 'breakpoint' | 'viewportWidth'>): string {
  const prop = normalizeCssProperty(c.property);
  const decl = `${prop}: ${c.newValue};`;
  const state = c.state || '';
  const inner = state === '@starting'
    ? `@starting-style { ${c.selector} { ${decl} } }`
    : `${c.selector}${state} { ${decl} }`;
  const media = mediaQueryForBreakpoint(effectiveBreakpoint(c));
  return media ? `${media} { ${inner} }` : inner;
}

export function renderGroupedCssRules(changes: StyleChange[]): string[] {
  const groups = groupByStateSelector(changes);
  const out: string[] = [];
  const mediaBuckets = new Map<string, string[]>();

  for (const g of groups) {
    const decls = Array.from(g.props).map(([k, v]) => `  ${k}: ${v};`).join('\n');
    const rule = g.state === '@starting'
      ? `@starting-style {\n  ${g.selector} {\n${decls.replace(/^/gm, '  ')}\n  }\n}`
      : `${g.selector}${g.state} {\n${decls}\n}`;
    const media = mediaQueryForBreakpoint(g.breakpoint);
    if (!media) {
      out.push(rule);
    } else {
      let bucket = mediaBuckets.get(media);
      if (!bucket) { bucket = []; mediaBuckets.set(media, bucket); }
      bucket.push(rule);
    }
  }

  for (const [media, rules] of mediaBuckets) {
    const indented = rules
      .join('\n\n')
      .split('\n')
      .map(line => (line ? `  ${line}` : line))
      .join('\n');
    out.push(`${media} {\n${indented}\n}`);
  }
  return out;
}

// --- CSS Export ---

export function exportCSS(changes: StyleChange[]): string {
  return renderGroupedCssRules(changes).join('\n\n');
}

export function exportElementCSS(elementId: string): string {
  const el = document.querySelector(`[data-dm-id="${elementId}"]`) as HTMLElement;
  if (!el) return '';
  const cs = window.getComputedStyle(el);
  const props = getVisualProps();
  const decls: string[] = [];
  for (const prop of props) {
    const val = cs.getPropertyValue(toKebab(prop));
    if (val && val !== 'none' && val !== 'normal' && val !== 'auto') {
      decls.push(`  ${toKebab(prop)}: ${val};`);
    }
  }
  const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '';
  return `/* Element: ${el.tagName.toLowerCase()}${cls} */\n{\n${decls.join('\n')}\n}`;
}

export function exportPageCSS(changes: StyleChange[]): string {
  if (changes.length === 0) return '/* No changes recorded */\n';
  return `/* Design Mode — Page Changes */\n/* Generated ${new Date().toISOString()} */\n/* URL: ${window.location.href} */\n\n${exportCSS(changes)}`;
}

// --- Tailwind Export ---

const cssToTailwind: Record<string, (v: string) => string> = {
  'display': (v) => ({ block: 'block', flex: 'flex', grid: 'grid', 'inline-block': 'inline-block', 'inline-flex': 'inline-flex', 'inline-grid': 'inline-grid', none: 'hidden', inline: 'inline' })[v] || '',
  'flex-direction': (v) => ({ row: 'flex-row', 'row-reverse': 'flex-row-reverse', column: 'flex-col', 'column-reverse': 'flex-col-reverse' })[v] || '',
  'justify-content': (v) => ({ 'flex-start': 'justify-start', center: 'justify-center', 'flex-end': 'justify-end', 'space-between': 'justify-between', 'space-around': 'justify-around', 'space-evenly': 'justify-evenly' })[v] || '',
  'align-items': (v) => ({ 'flex-start': 'items-start', center: 'items-center', 'flex-end': 'items-end', stretch: 'items-stretch', baseline: 'items-baseline' })[v] || '',
  'text-align': (v) => ({ left: 'text-left', center: 'text-center', right: 'text-right', justify: 'text-justify' })[v] || '',
  'font-weight': (v) => {
    const map: Record<string, string> = { '100': 'font-thin', '200': 'font-extralight', '300': 'font-light', '400': 'font-normal', '500': 'font-medium', '600': 'font-semibold', '700': 'font-bold', '800': 'font-extrabold', '900': 'font-black' };
    return map[v] || '';
  },
  'text-transform': (v) => ({ uppercase: 'uppercase', lowercase: 'lowercase', capitalize: 'capitalize', none: 'normal-case' })[v] || '',
  'overflow': (v) => ({ hidden: 'overflow-hidden', scroll: 'overflow-scroll', auto: 'overflow-auto', visible: 'overflow-visible' })[v] || '',
  'cursor': (v) => `cursor-${v}`,
  'position': (v) => v,
  'border-radius': (v) => {
    const px = parseInt(v);
    if (px === 0) return 'rounded-none';
    if (px <= 2) return 'rounded-sm';
    if (px <= 4) return 'rounded';
    if (px <= 6) return 'rounded-md';
    if (px <= 8) return 'rounded-lg';
    if (px <= 12) return 'rounded-xl';
    if (px <= 16) return 'rounded-2xl';
    if (px >= 9999) return 'rounded-full';
    return `rounded-[${v}]`;
  },
  'opacity': (v) => `opacity-${Math.round(parseFloat(v) * 100)}`,
};

export function exportTailwind(changes: StyleChange[]): string {
  const groups = groupByStateSelector(changes);
  const lines: string[] = [];
  for (const g of groups) {
    // Pseudo-state + breakpoint modifiers stack as Tailwind prefixes (`max-md:hover:opacity-60`).
    // @starting-style has no single class equivalent — note it rather than flattening.
    const bpPrefix = g.breakpoint === 'mobile'
      ? 'max-md:'
      : g.breakpoint === 'tablet'
        ? 'md:max-lg:'
        : '';
    const statePrefix = !g.state || g.state === '@starting'
      ? ''
      : `${g.state.replace(/^:/, '')}:`;
    const variant = `${bpPrefix}${statePrefix}`;
    const classes: string[] = [];
    const custom: string[] = [];
    for (const [kebab, val] of g.props) {
      const mapper = cssToTailwind[kebab];
      let cls = '';
      if (mapper) cls = mapper(val);
      if (cls) classes.push(variant + cls);
      else custom.push(variant + `[${kebab}:${val.replace(/\s+/g, '_')}]`);
    }
    const stateComment = g.state === '@starting' ? ' @starting-style' : g.state;
    const bpSuffix = breakpointCommentSuffix(g.breakpoint, g.viewportWidths);
    const media = mediaQueryForBreakpoint(g.breakpoint);
    const bpComment = bpSuffix && media ? ` (${bpSuffix} — ${media})` : '';
    lines.push(`/* ${g.selector}${stateComment}${bpComment} */`);
    lines.push(`class="${[...classes, ...custom].join(' ')}"`);
    lines.push('');
  }
  return lines.join('\n');
}

// --- SCSS Export ---

export function exportSCSS(changes: StyleChange[]): string {
  const body = renderGroupedCssRules(changes).join('\n\n');
  return `// Design Mode — SCSS Export\n// Generated ${new Date().toISOString()}\n\n${body}`;
}

// --- JSX Export ---

export function exportJSX(
  changes: StyleChange[],
  counter = { index: 0, totalObjects: groupByStateSelector(changes).filter(g => !g.state).length },
): string {
  const groups = groupByStateSelector(changes);
  const lines: string[] = [];
  for (const g of groups) {
    const bpSuffix = breakpointCommentSuffix(g.breakpoint, g.viewportWidths);
    const media = mediaQueryForBreakpoint(g.breakpoint);
    // Inline style objects can't express pseudo-states / @starting-style —
    // emit those as a note so the values aren't silently dropped or, worse,
    // merged into the base style object as if they were unconditional.
    if (g.state) {
      const decls = Array.from(g.props, ([k, v]) => `${formatJsPropertyKey(k)}: ${/^\d+(\.\d+)?$/.test(v) ? v : `'${v}'`}`).join(', ');
      const scope = [g.state === '@starting' ? '@starting-style' : g.state, bpSuffix && media ? `${bpSuffix} (${media})` : '']
        .filter(Boolean)
        .join(' · ');
      lines.push(`// ${g.selector}${scope ? ` (${scope})` : ''} — needs a CSS rule / styled-component, not inline style:`);
      lines.push(`//   ${decls}`);
      lines.push('');
      continue;
    }
    counter.index += 1;
    const baseName = g.breakpoint === 'mobile'
      ? 'mobileStyles'
      : g.breakpoint === 'tablet'
        ? 'tabletStyles'
        : 'styles';
    const varName = counter.totalObjects <= 1 ? baseName : `${baseName}${counter.index}`;
    const entries = Array.from(g.props).map(([k, v]) => {
      const isNumeric = /^\d+(\.\d+)?$/.test(v);
      return `  ${formatJsPropertyKey(k)}: ${isNumeric ? v : `'${v}'`}`;
    }).join(',\n');
    const bpComment = bpSuffix && media ? ` — ${bpSuffix} (${media})` : '';
    lines.push(`// ${g.selector}${bpComment}\nconst ${varName} = {\n${entries}\n};`);
    lines.push('');
  }
  return lines.join('\n');
}

// --- GitHub Export ---

export function generateGitHubIssueBody(changes: StyleChange[], pageUrl: string, pageTitle: string): string {
  const css = exportCSS(changes);
  const affectedSelectors = [...new Set(changes.map(c => c.selector))];
  return `## Design Changes from Design Mode

**Page:** [${pageTitle}](${pageUrl})
**Date:** ${new Date().toISOString()}
**Changes:** ${changes.length} style modifications across ${affectedSelectors.length} elements

### Affected Elements
${affectedSelectors.map(s => `- \`${s}\``).join('\n')}

### CSS Changes
\`\`\`css
${css}
\`\`\`

### Change Details
| Selector | Property | Old Value | New Value |
|----------|----------|-----------|-----------|\n${changes.map(c => `| \`${c.selector}\` | \`${toKebab(c.property)}\` | \`${c.oldValue}\` | \`${c.newValue}\` |`).join('\n')}

---
*Generated by [Design Mode](https://github.com/SandeepBaskaran/design-mode)*`;
}

export function openGitHubIssue(repoUrl: string, title: string, body: string) {
  const url = `${repoUrl}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  window.open(url, '_blank');
}

// --- Copy to Clipboard ---

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  }
}

// --- Helpers ---

// Groups changes by (selector, state, breakpoint) so Motion state-variants
// (`:hover`, `:active`, `@starting`) and responsive edits stay isolated instead
// of collapsing into unconditional base rules, and mixed property spellings
// (`animationDuration` vs `animation-duration`) deduplicate cleanly.
export interface StateGroup {
  selector: string;
  state: string;
  breakpoint?: Breakpoint;
  viewportWidths: number[];
  props: Map<string, string>;
}
export function groupByStateSelector(changes: StyleChange[]): StateGroup[] {
  const map = new Map<string, StateGroup>();
  for (const c of changes) {
    const state = c.state || '';
    const bp = effectiveBreakpoint(c);
    const key = `${c.selector}\0${state}\0${bp ?? ''}`;
    let group = map.get(key);
    if (!group) {
      group = {
        selector: c.selector,
        state,
        ...(bp ? { breakpoint: bp } : {}),
        viewportWidths: [],
        props: new Map(),
      };
      map.set(key, group);
    }
    if (
      typeof c.viewportWidth === 'number' &&
      Number.isFinite(c.viewportWidth) &&
      !group.viewportWidths.includes(c.viewportWidth)
    ) {
      group.viewportWidths.push(c.viewportWidth);
      group.viewportWidths.sort((a, b) => a - b);
    }
    group.props.set(normalizeCssProperty(c.property), c.newValue);
  }
  // Base desktop rules first, then tablet/mobile media rules; base before state variants.
  return Array.from(map.values()).sort((a, b) => {
    const bpA = BREAKPOINT_ORDER[a.breakpoint ?? 'desktop'];
    const bpB = BREAKPOINT_ORDER[b.breakpoint ?? 'desktop'];
    if (bpA !== bpB) return bpA - bpB;
    return (a.state ? 1 : 0) - (b.state ? 1 : 0);
  });
}

function toKebab(s: string): string {
  return normalizeCssProperty(s);
}

function getVisualProps(): string[] {
  return ['backgroundColor', 'color', 'fontSize', 'fontWeight', 'fontFamily',
    'lineHeight', 'letterSpacing', 'textAlign', 'textTransform', 'padding',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
    'borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius',
    'borderBottomLeftRadius', 'borderBottomRightRadius',
    'border', 'borderTop', 'borderRight', 'borderBottom', 'borderLeft',
    'boxShadow', 'textShadow', 'opacity', 'filter', 'backdropFilter',
    'transform', 'display', 'flexDirection', 'justifyContent', 'alignItems',
    'gap', 'width', 'height', 'maxWidth', 'minHeight', 'overflow', 'cursor',
    'backgroundImage', 'mixBlendMode', 'position', 'top', 'right', 'bottom', 'left', 'zIndex'];
}
