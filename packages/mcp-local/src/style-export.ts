// Shared CSS, state-variant, breakpoint, and JS/JSX formatting helpers for
// local MCP reports and export_changes output.

export type BreakpointTier = 'mobile' | 'tablet' | 'desktop';

export interface StyleChangeLike {
  selector: string;
  property: string;
  newValue: string;
  state?: string;
  viewportWidth?: number;
  breakpoint?: BreakpointTier;
}

export interface StyleRuleGroup {
  selector: string;
  state: string;
  breakpoint?: BreakpointTier;
  viewportWidths: number[];
  props: Map<string, string>;
}

const BREAKPOINT_MAX = { mobile: 767, tablet: 1023 } as const;
const BREAKPOINT_ORDER: Record<BreakpointTier, number> = {
  desktop: 0,
  tablet: 1,
  mobile: 2,
};

export const MOTION_STATE_LABELS: Record<string, string> = {
  ':hover': 'on hover',
  ':active': 'on press',
  ':focus-visible': 'on focus',
  ':focus': 'on focus',
  '@starting': 'on appear',
};

export function normalizeCssProperty(prop: string): string {
  if (prop.startsWith('--')) return prop;
  return prop.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
}

export function classifyBreakpointWidth(width: number): BreakpointTier {
  if (width <= BREAKPOINT_MAX.mobile) return 'mobile';
  if (width <= BREAKPOINT_MAX.tablet) return 'tablet';
  return 'desktop';
}

export function effectiveBreakpoint(item: {
  breakpoint?: BreakpointTier;
  viewportWidth?: number;
}): BreakpointTier | undefined {
  if (item.breakpoint) return item.breakpoint;
  if (typeof item.viewportWidth === 'number' && Number.isFinite(item.viewportWidth)) {
    return classifyBreakpointWidth(item.viewportWidth);
  }
  return undefined;
}

export function mediaQueryForBreakpoint(bp?: BreakpointTier): string | null {
  if (bp === 'mobile') return `@media (max-width: ${BREAKPOINT_MAX.mobile}px)`;
  if (bp === 'tablet') {
    return `@media (min-width: ${BREAKPOINT_MAX.mobile + 1}px) and (max-width: ${BREAKPOINT_MAX.tablet}px)`;
  }
  return null;
}

export function formatJsPropertyKey(prop: string): string {
  const kebab = normalizeCssProperty(prop);
  if (kebab.startsWith('--')) return `'${kebab.replace(/'/g, "\\'")}'`;
  const camel = kebab.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(camel)
    ? camel
    : `'${kebab.replace(/'/g, "\\'")}'`;
}

export function formatStateLabel(state?: string): string {
  if (!state) return '';
  return MOTION_STATE_LABELS[state] || state;
}

export function breakpointCommentSuffix(
  bp?: BreakpointTier,
  viewportWidths: number[] = [],
): string {
  if (!bp || bp === 'desktop') return '';
  const px = viewportWidths.length > 0 ? ` · ${viewportWidths.map(w => `${w}px`).join(', ')}` : '';
  return `${bp}${px}`;
}

export function groupStyleChanges(changes: StyleChangeLike[]): StyleRuleGroup[] {
  const groups = new Map<string, StyleRuleGroup>();
  for (const c of changes) {
    const state = c.state || '';
    const bp = effectiveBreakpoint(c);
    const key = `${c.selector}\0${state}\0${bp ?? ''}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        selector: c.selector,
        state,
        ...(bp ? { breakpoint: bp } : {}),
        viewportWidths: [],
        props: new Map(),
      };
      groups.set(key, group);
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

  return Array.from(groups.values()).sort((a, b) => {
    const bpA = BREAKPOINT_ORDER[a.breakpoint ?? 'desktop'];
    const bpB = BREAKPOINT_ORDER[b.breakpoint ?? 'desktop'];
    if (bpA !== bpB) return bpA - bpB;
    return (a.state ? 1 : 0) - (b.state ? 1 : 0);
  });
}

function renderInnerCssBlock(selector: string, state: string, decls: string[]): string {
  const body = decls.map(d => `  ${d}`).join('\n');
  if (state === '@starting') {
    return `@starting-style {\n  ${selector} {\n${decls.map(d => `    ${d}`).join('\n')}\n  }\n}`;
  }
  return `${selector}${state} {\n${body}\n}`;
}

export function formatSingleCssRule(c: StyleChangeLike): string {
  const prop = normalizeCssProperty(c.property);
  const decl = `${prop}: ${c.newValue};`;
  const state = c.state || '';
  const inner = state === '@starting'
    ? `@starting-style { ${c.selector} { ${decl} } }`
    : `${c.selector}${state} { ${decl} }`;
  const media = mediaQueryForBreakpoint(effectiveBreakpoint(c));
  return media ? `${media} { ${inner} }` : inner;
}

export function renderGroupedCssRules(changes: StyleChangeLike[]): string[] {
  const groups = groupStyleChanges(changes);
  const out: string[] = [];
  const mediaBuckets = new Map<string, string[]>();

  for (const g of groups) {
    const decls = Array.from(g.props, ([k, v]) => `${k}: ${v};`);
    const rule = renderInnerCssBlock(g.selector, g.state, decls);
    const media = mediaQueryForBreakpoint(g.breakpoint);
    if (!media) {
      out.push(rule);
    } else {
      let bucket = mediaBuckets.get(media);
      if (!bucket) {
        bucket = [];
        mediaBuckets.set(media, bucket);
      }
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
