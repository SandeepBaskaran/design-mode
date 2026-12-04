// ============================================================
// Pure helpers for the Design System panel:
// - CSS Color Level 4 parsing & Figma/Framer display formatting
//   (hex, rgb/rgba, hsl/hsla, oklch, oklab, CIE lab/lch, shadcn HSL triplets)
// - Scope selector humanization (:root, .dark, [data-theme], etc.)
// - Alias / formula detection (`var(--x)` vs `calc(...)`)
// - Filter-aware Design System JSON export
// ============================================================

import { parseOklab, parseOklch, parseRgba, type Rgba } from './contrast';

export type ColorFormat = 'hex' | 'rgba' | 'hsl';
export type TokenGroup = 'colour' | 'typography' | 'spacing' | 'radius' | 'shadow' | 'other';
export type TokenFilter = 'all' | TokenGroup;
export type TokensTab = 'declared' | 'detected' | 'defined';
export type TokenScopeKind = 'root' | 'theme' | 'component';

export interface TokenScopeLike {
  selector: string;
  kind: TokenScopeKind;
  active: boolean;
  matchCount: number;
}

export interface TokenVariantLike {
  scope: TokenScopeLike;
  value: string;
  resolvedValue: string;
  usageCount: number;
}

export interface DesignTokenLike {
  cssVar: string;
  value: string;
  resolvedValue: string;
  group: TokenGroup;
  usageCount: number;
  scope: TokenScopeLike;
  scopes: string[];
  variants: TokenVariantLike[];
  system?: string;
}

export interface ScaleEntryLike {
  value: string;
  count: number;
  driftOf?: string;
}

export interface DesignSystemLike {
  tokens: DesignTokenLike[];
  scales: {
    spacing: ScaleEntryLike[];
    radius: ScaleEntryLike[];
    fontSize: ScaleEntryLike[];
    shadow: ScaleEntryLike[];
  };
  systems: Array<{ id: string; label: string; tokenCount: number }>;
  scopes: TokenScopeLike[];
}

export interface PresetLike {
  id: string;
  name: string;
  kind: string;
  styles: Record<string, string>;
  createdAt: number;
  usageCount?: number;
}

export type TokenAliasInfo =
  | { kind: 'alias'; targetVar: string; fallback?: string }
  | { kind: 'formula'; vars: string[] };

const PRESET_KINDS_BY_GROUP: Record<TokenFilter, string[]> = {
  all: ['position', 'layout', 'appearance', 'typography', 'fill', 'stroke', 'effects', 'motion'],
  typography: ['typography'],
  spacing: ['layout'],
  radius: ['appearance'],
  shadow: ['effects'],
  colour: ['fill', 'stroke'],
  other: ['position', 'motion'],
};

export function presetKindsForFilter(filter: TokenFilter): string[] {
  return PRESET_KINDS_BY_GROUP[filter] || [];
}

/** True when `value` is a bare shadcn/Tailwind v3 HSL channel triplet like `222.2 84% 4.9%`. */
export function isBareHslTriplet(value: string): boolean {
  return /^-?[\d.]+\s+[\d.]+%\s+[\d.]+%(?:\s*\/\s*[\d.]+%?)?$/.test((value || '').trim());
}

/** Token edit map key matching sidepanel.ts / root-var-store.ts. */
export function makeTokenEditKey(scopeSelector: string, cssVar: string): string {
  return scopeSelector + '\u0000' + cssVar;
}

/** Inspect whether an authored CSS variable value is a pure `var(--x)` alias or derived expression. */
export function parseTokenReference(authoredValue: string): TokenAliasInfo | null {
  const v = (authoredValue || '').trim();
  if (!v || !v.includes('var(')) return null;
  const aliasMatch = v.match(/^var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)$/);
  if (aliasMatch) {
    return {
      kind: 'alias',
      targetVar: aliasMatch[1],
      ...(aliasMatch[2] ? { fallback: aliasMatch[2].trim() } : {}),
    };
  }
  const vars = Array.from(new Set([...v.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1])));
  if (!vars.length) return null;
  return { kind: 'formula', vars };
}

function parseAngleDeg(raw: string): number {
  const t = raw.trim().toLowerCase();
  if (t.endsWith('rad')) return (parseFloat(t) * 180) / Math.PI;
  if (t.endsWith('grad')) return parseFloat(t) * 0.9;
  if (t.endsWith('turn')) return parseFloat(t) * 360;
  return parseFloat(t);
}

function parseAlphaToken(raw: string | undefined): number {
  if (raw === undefined) return 1;
  const t = raw.trim();
  if (!t) return 1;
  const v = t.endsWith('%') ? parseFloat(t) / 100 : parseFloat(t);
  return isFinite(v) ? Math.max(0, Math.min(1, v)) : NaN;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function hslToRgb(hDeg: number, sPct: number, lPct: number): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360;
  const s = Math.max(0, Math.min(100, sPct)) / 100;
  const l = Math.max(0, Math.min(100, lPct)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) { r1 = c; g1 = x; }
  else if (h < 120) { r1 = x; g1 = c; }
  else if (h < 180) { g1 = c; b1 = x; }
  else if (h < 240) { g1 = x; b1 = c; }
  else if (h < 300) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return [clampByte((r1 + m) * 255), clampByte((g1 + m) * 255), clampByte((b1 + m) * 255)];
}

/** Parse `hsl(...)`, `hsla(...)`, or bare shadcn `H S% L%[ / A]`. */
export function parseHslColor(value: string): Rgba | null {
  const v = (value || '').trim();
  if (!v) return null;
  let inside = v;
  const fn = v.match(/^hsla?\(\s*(.+?)\s*\)$/i);
  if (fn) {
    inside = fn[1];
  } else if (!isBareHslTriplet(v)) {
    return null;
  }
  let parts: string[];
  if (inside.includes(',')) {
    parts = inside.split(',').map((p) => p.trim());
  } else {
    const slashSplit = inside.split('/');
    const baseParts = slashSplit[0].trim().split(/\s+/);
    parts = slashSplit.length > 1 ? [...baseParts, slashSplit[1].trim()] : baseParts;
  }
  if (parts.length < 3 || parts.length > 4) return null;
  const h = parseAngleDeg(parts[0]);
  const s = parseFloat(parts[1]);
  const l = parseFloat(parts[2]);
  const a = parseAlphaToken(parts[3]);
  if (!isFinite(h) || !isFinite(s) || !isFinite(l) || !isFinite(a)) return null;
  const [r, g, b] = hslToRgb(h, s, l);
  return [r, g, b, a];
}

// CIE Lab (D50) -> D65 linear sRGB -> gamma sRGB (CSS Color Level 4 spec math).
function labD50ToSrgb(L: number, a: number, b: number): [number, number, number] {
  const kappa = 24389 / 27;
  const epsilon = 216 / 24389;
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;

  const xr = fx ** 3 > epsilon ? fx ** 3 : (116 * fx - 16) / kappa;
  const yr = L > kappa * epsilon ? ((L + 16) / 116) ** 3 : L / kappa;
  const zr = fz ** 3 > epsilon ? fz ** 3 : (116 * fz - 16) / kappa;

  // D50 white point
  const X50 = xr * 0.3457 / 0.3585;
  const Y50 = yr * 1.0;
  const Z50 = zr * (1.0 - 0.3457 - 0.3585) / 0.3585;

  // Bradford D50 -> D65 matrix
  const X65 = 0.9554734527042182 * X50 - 0.023098536874261423 * Y50 + 0.0632593086610217 * Z50;
  const Y65 = -0.028369706963208136 * X50 + 1.0099954580058226 * Y50 + 0.021041398966943008 * Z50;
  const Z65 = 0.012314001688319899 * X50 - 0.020507696433477912 * Y50 + 1.3303659366080753 * Z50;

  // XYZ D65 -> linear sRGB
  const lr = 3.2409699419045226 * X65 - 1.537383177570094 * Y65 - 0.4986107602930034 * Z65;
  const lg = -0.9692436362808796 * X65 + 1.8759675015077202 * Y65 + 0.04155505740717559 * Z65;
  const lb = 0.05563007969699366 * X65 - 0.20397695888897652 * Y65 + 1.0569715142428786 * Z65;

  const toGamma = (c: number) => {
    const clamped = Math.max(0, Math.min(1, c));
    return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  };
  return [clampByte(toGamma(lr) * 255), clampByte(toGamma(lg) * 255), clampByte(toGamma(lb) * 255)];
}

/** Parse CSS CIE `lab(L a b[ / A])`. */
export function parseLabColor(value: string): Rgba | null {
  const m = (value || '').trim().match(/^lab\(\s*(.+?)\s*\)$/i);
  if (!m) return null;
  const parts = m[1].split('/');
  const triplet = parts[0].trim().split(/\s+/);
  if (triplet.length !== 3) return null;
  const L = triplet[0].endsWith('%') ? parseFloat(triplet[0]) : parseFloat(triplet[0]);
  const ab = (s: string) => (s.trim().endsWith('%') ? (parseFloat(s) / 100) * 125 : parseFloat(s));
  const a = ab(triplet[1]);
  const b = ab(triplet[2]);
  const alpha = parseAlphaToken(parts[1]);
  if (!isFinite(L) || !isFinite(a) || !isFinite(b) || !isFinite(alpha)) return null;
  const [r, g, bl] = labD50ToSrgb(L, a, b);
  return [r, g, bl, alpha];
}

/** Parse CSS CIE `lch(L C h[ / A])`. */
export function parseLchColor(value: string): Rgba | null {
  const m = (value || '').trim().match(/^lch\(\s*(.+?)\s*\)$/i);
  if (!m) return null;
  const parts = m[1].split('/');
  const triplet = parts[0].trim().split(/\s+/);
  if (triplet.length !== 3) return null;
  const L = parseFloat(triplet[0]);
  const C = triplet[1].trim().endsWith('%') ? (parseFloat(triplet[1]) / 100) * 150 : parseFloat(triplet[1]);
  const hDeg = parseAngleDeg(triplet[2]);
  const alpha = parseAlphaToken(parts[1]);
  if (!isFinite(L) || !isFinite(C) || !isFinite(hDeg) || !isFinite(alpha)) return null;
  const hRad = (hDeg * Math.PI) / 180;
  const [r, g, bl] = labD50ToSrgb(L, C * Math.cos(hRad), C * Math.sin(hRad));
  return [r, g, bl, alpha];
}

/** Parse any standard CSS colour string (`#hex`, `rgb`, `hsl`, shadcn HSL triplet, `oklab`, `oklch`, `lab`, `lch`). */
export function parseCssColorAny(value: string): Rgba | null {
  const v = (value || '').trim();
  if (!v) return null;
  return (
    parseRgba(v) ||
    parseHslColor(v) ||
    parseOklch(v) ||
    parseOklab(v) ||
    parseLabColor(v) ||
    parseLchColor(v)
  );
}

export function rgbaToHexString([r, g, b, a]: Rgba): string {
  const hex =
    '#' +
    [clampByte(r), clampByte(g), clampByte(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('');
  if (a >= 0.999) return hex;
  return hex + clampByte(a * 255).toString(16).padStart(2, '0');
}

export function rgbToHslChannels([r, g, b]: [number, number, number]): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const round1 = (n: number) => Math.round(n * 10) / 10;
  return [round1(h), round1(s * 100), round1(l * 100)];
}

/** Format an RGBA tuple into Figma/Framer-readable text (`#RRGGBB`, `rgb(...)`, or `hsl(...)`). */
export function formatRgbaDisplay(rgba: Rgba, format: ColorFormat): {
  text: string;
  hexOpaque: string;
  alphaPct: number | null;
} {
  const [r, g, b, a] = rgba;
  const cr = clampByte(r);
  const cg = clampByte(g);
  const cb = clampByte(b);
  const hexOpaque =
    '#' + [cr, cg, cb].map((n) => n.toString(16).padStart(2, '0')).join('');
  const alphaRounded = Math.round(a * 100) / 100;
  const alphaPct = a < 0.995 ? Math.round(a * 100) : null;
  if (format === 'rgba') {
    return {
      text: alphaPct != null ? `rgba(${cr}, ${cg}, ${cb}, ${alphaRounded})` : `rgb(${cr}, ${cg}, ${cb})`,
      hexOpaque,
      alphaPct,
    };
  }
  if (format === 'hsl') {
    const [h, s, l] = rgbToHslChannels([cr, cg, cb]);
    const hr = Math.round(h);
    const sr = Math.round(s);
    const lr = Math.round(l);
    return {
      text: alphaPct != null ? `hsla(${hr}, ${sr}%, ${lr}%, ${alphaRounded})` : `hsl(${hr}, ${sr}%, ${lr}%)`,
      hexOpaque,
      alphaPct,
    };
  }
  return {
    text: hexOpaque,
    hexOpaque,
    alphaPct,
  };
}

/**
 * Convert an edited colour back into the original declaration syntax when required
 * (e.g. shadcn/Tailwind v3 bare HSL triplets like `222.2 84% 4.9%`).
 * Variable aliases (`var(--x)`) always pass through verbatim.
 */
export function formatEditedColorForToken(newValue: string, originalDeclaredValue: string): string {
  const trimmed = (newValue || '').trim();
  if (!trimmed || trimmed.startsWith('var(')) return trimmed;
  if (!isBareHslTriplet(originalDeclaredValue)) return trimmed;
  if (isBareHslTriplet(trimmed)) return trimmed;
  const parsed = parseCssColorAny(trimmed);
  if (!parsed) return trimmed;
  const [h, s, l] = rgbToHslChannels([parsed[0], parsed[1], parsed[2]]);
  const base = `${h} ${s}% ${l}%`;
  if (parsed[3] < 0.995) {
    return `${base} / ${Math.round(parsed[3] * 100)}%`;
  }
  return base;
}

/** Convert a CSS selector into a human-friendly theme/scope label while keeping the raw selector. */
export function formatScopeMeta(selector: string, active: boolean, count?: number): {
  title: string;
  selector: string;
  optionLabel: string;
  chipLabel: string;
  statusText: string;
} {
  const sel = (selector || '').trim() || ':root';
  const lower = sel.toLowerCase();
  let title = sel;
  let chipLabel = sel;
  if (lower === ':root' || lower === 'html' || lower === 'html:root') {
    title = 'Base theme';
    chipLabel = 'Base';
  } else if (/^(html|body)?(\.dark|\[data-theme=["']?dark["']?\]|\[data-color-mode=["']?dark["']?\]|\.theme-dark)$/i.test(sel)) {
    title = 'Dark theme';
    chipLabel = 'Dark';
  } else if (/^(html|body)?(\.light|\[data-theme=["']?light["']?\]|\[data-color-mode=["']?light["']?\]|\.theme-light)$/i.test(sel)) {
    title = 'Light theme';
    chipLabel = 'Light';
  } else {
    const themeAttr = sel.match(/\[data-(?:theme|color-scheme|mode)=["']?([^"'\]]+)["']?\]/i);
    if (themeAttr) {
      const name = themeAttr[1];
      const cap = name.charAt(0).toUpperCase() + name.slice(1);
      title = `Theme: ${cap}`;
      chipLabel = cap;
    } else if (/^\.cds--([a-z0-9-]+)$/i.test(sel)) {
      const name = sel.replace(/^\.cds--/i, '');
      title = `Carbon ${name}`;
      chipLabel = name;
    } else if (/^\.([a-z0-9_-]+)$/i.test(sel)) {
      const name = sel.slice(1);
      title = name.charAt(0).toUpperCase() + name.slice(1);
      chipLabel = name;
    }
  }
  const statusText = active ? 'active' : 'inactive on page';
  const countPart = count !== undefined ? ` · ${count}` : '';
  const selectorPart = title === sel ? '' : ` (${sel})`;
  const optionLabel = `${title}${selectorPart}${countPart} · ${statusText}`;
  return { title, selector: sel, optionLabel, chipLabel, statusText };
}

/** Build a filtered Design System export payload matching active structural filters (never Search text). */
export function buildFilteredDesignSystemExport(opts: {
  ds: DesignSystemLike;
  presets: PresetLike[];
  activeTab: TokensTab;
  tokenFilter: TokenFilter;
  tokenSystemFilter: string | null;
  tokenScopeFilter: string;
  tokenUsedOnlyFilter: boolean;
  editedTokens: Map<string, string>;
  url: string;
  exportedAt?: number;
}): {
  payload: Record<string, unknown>;
  count: number;
  summary: string;
} {
  const {
    ds,
    presets,
    activeTab,
    tokenFilter,
    tokenSystemFilter,
    tokenScopeFilter,
    tokenUsedOnlyFilter,
    editedTokens,
    url,
    exportedAt = Date.now(),
  } = opts;

  const emptyScales = { spacing: [], radius: [], fontSize: [], shadow: [] };
  const filteredScales = {
    spacing: tokenFilter === 'all' || tokenFilter === 'spacing' ? ds.scales.spacing : [],
    radius: tokenFilter === 'all' || tokenFilter === 'radius' ? ds.scales.radius : [],
    fontSize: tokenFilter === 'all' || tokenFilter === 'typography' ? ds.scales.fontSize : [],
    shadow: tokenFilter === 'all' || tokenFilter === 'shadow' ? ds.scales.shadow : [],
  };

  const filterMeta = {
    tab: activeTab,
    group: tokenFilter,
    ...(tokenSystemFilter ? { system: tokenSystemFilter } : {}),
    scope: tokenScopeFilter,
    usedOnly: tokenUsedOnlyFilter,
  };

  if (activeTab === 'detected') {
    const scaleCount =
      filteredScales.spacing.length +
      filteredScales.radius.length +
      filteredScales.fontSize.length +
      filteredScales.shadow.length;
    return {
      payload: {
        version: 1,
        kind: 'design-mode-design-system',
        url,
        exportedAt,
        filters: filterMeta,
        tokens: [],
        scales: filteredScales,
      },
      count: scaleCount,
      summary: `${scaleCount} detected scale value${scaleCount === 1 ? '' : 's'}`,
    };
  }

  if (activeTab === 'defined') {
    const allowedKinds = new Set(presetKindsForFilter(tokenFilter));
    const filteredPresets = presets.filter((p) => allowedKinds.has(p.kind));
    return {
      payload: {
        version: 1,
        kind: 'design-mode-design-system',
        url,
        exportedAt,
        filters: filterMeta,
        tokens: [],
        scales: emptyScales,
        presets: filteredPresets,
      },
      count: filteredPresets.length,
      summary: `${filteredPresets.length} saved style${filteredPresets.length === 1 ? '' : 's'}`,
    };
  }

  // activeTab === 'declared'
  const filteredTokens = ds.tokens
    .filter((t) => {
      if (tokenFilter !== 'all' && t.group !== tokenFilter) return false;
      if (tokenSystemFilter && t.system !== tokenSystemFilter) return false;
      if (tokenScopeFilter !== 'all' && !t.scopes.includes(tokenScopeFilter)) return false;
      const usageCount = tokenScopeFilter === 'all'
        ? t.usageCount
        : t.variants.find((v) => v.scope.selector === tokenScopeFilter)?.usageCount || 0;
      if (tokenUsedOnlyFilter && usageCount <= 0) return false;
      return true;
    })
    .map((t) => {
      const variant = tokenScopeFilter !== 'all'
        ? t.variants.find((v) => v.scope.selector === tokenScopeFilter)
        : undefined;
      const scope = variant ? variant.scope : t.scope;
      const editedVal = editedTokens.get(makeTokenEditKey(scope.selector, t.cssVar));
      const baseValue = editedVal ?? (variant ? variant.value : t.value);
      const baseResolved = editedVal ?? (variant ? variant.resolvedValue : t.resolvedValue);
      return {
        ...t,
        value: baseValue,
        resolvedValue: baseResolved,
        scope,
        usageCount: tokenScopeFilter === 'all' ? t.usageCount : (variant?.usageCount || 0),
      };
    });

  // Only include unscoped detected scales when exporting All scopes without system or used-only constraints.
  const includeScales = tokenScopeFilter === 'all' && !tokenSystemFilter && !tokenUsedOnlyFilter;
  return {
    payload: {
      version: 1,
      kind: 'design-mode-design-system',
      url,
      exportedAt,
      filters: filterMeta,
      tokens: filteredTokens,
      scales: includeScales ? filteredScales : emptyScales,
    },
    count: filteredTokens.length,
    summary: `${filteredTokens.length} token${filteredTokens.length === 1 ? '' : 's'}`,
  };
}

const SCALE_PROPS: Record<'spacing' | 'radius' | 'fontSize' | 'shadow', Set<string>> = {
  spacing: new Set([
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
    'gap', 'rowGap', 'columnGap',
  ]),
  radius: new Set([
    'borderTopLeftRadius', 'borderTopRightRadius',
    'borderBottomRightRadius', 'borderBottomLeftRadius',
  ]),
  fontSize: new Set(['fontSize']),
  shadow: new Set(['boxShadow', 'textShadow']),
};

export interface ConsolidatedScaleMatch {
  cssVar: string;
  count: number;
  groupId?: string;
}

/**
 * Look up the active design-system consolidation mapping (if any) for a Detected scale entry.
 * Derived directly from `styleChanges` so undoing or reverting in Changes updates Detected automatically.
 */
export function findConsolidatedTokenForScaleEntry(
  scale: 'spacing' | 'radius' | 'fontSize' | 'shadow',
  rawValue: string,
  styleChanges: ReadonlyArray<{
    property: string;
    oldValue?: string;
    newValue?: string;
    groupKind?: string;
    groupId?: string;
  }>,
): ConsolidatedScaleMatch | null {
  const propSet = SCALE_PROPS[scale];
  if (!propSet || !rawValue) return null;
  const targetN = parseFloat(rawValue);
  let latestCssVar = '';
  let latestGroupId: string | undefined;
  let count = 0;

  for (const c of styleChanges) {
    if (c.groupKind !== 'consolidate' || !propSet.has(c.property)) continue;
    const oldV = c.oldValue || '';
    const matchesOld = oldV === rawValue || (
      scale !== 'shadow' &&
      isFinite(targetN) &&
      isFinite(parseFloat(oldV)) &&
      Math.abs(parseFloat(oldV) - targetN) < 0.5
    );
    if (!matchesOld) continue;
    const m = (c.newValue || '').match(/^var\(\s*(--[\w-]+)/);
    if (!m) continue;
    latestCssVar = m[1];
    latestGroupId = c.groupId;
    count++;
  }
  return latestCssVar ? { cssVar: latestCssVar, count, groupId: latestGroupId } : null;
}
