// ============================================================
// Design Mode — Inspector (hover, click to select elements)
// ============================================================

import { getOrAssignId, getElementById, getElementRect, generateSelector, getBreadcrumbs, getComputedStyleSubset } from './helpers';
import { getAuthoredVarsForElement, getAuthoredShadowVars, type PropToken, type ShadowVarInfo } from './token-engine';
import { inspectAuthoredSizing, unknownDimension, type AuthoredDimension } from './authored-sizing';
import { showHover, hideHover, showSelect, hideSelect, updateSelectPosition, isOverlayElement } from './overlays';
import { isMultiSelectActive, enableMultiSelect, disableMultiSelect, toggleSelection, getSelectedIds, setMultiSelectOverlaysVisible } from './multi-select';
import { showAxisGuides, hideAxisGuides, showDistance, hideDistance, showPairwiseDistances, showResizeDots, repositionResizeDots, armMoveDrag, isResizing, clearMeasureOverlays } from './measure-guides';
import { clearComputedLayoutOverlay } from './computed-layout-overlay';
import { baseCursor, restoreBaseCursor } from './custom-cursor';
import { measureChildGap } from './child-gap';
import { hasDirectText } from '../rich-text-preservation';
import type { ElementInfo as SharedElementInfo } from '@shared/types';

export type IconInfo = { library: string; name: string };

export type ElementInfo = Pick<SharedElementInfo, 'rect' | 'childGap'> & {
  id: string; tagName: string; className: string; elementId: string;
  breadcrumbs: string[]; computedStyles: Record<string, string>;
  // camelCase prop → the token it's authored from (var name + the scope
  // this element resolves it through). Drives the token badges.
  styleTokens: Record<string, PropToken>;
  // camelCase compound-shadow prop → the vars it's composed from. Drives the
  // multi-token shadow chip (a single `styleTokens` entry can't hold a stack).
  shadowVars: Record<string, ShadowVarInfo>;
  textContent: string | null; innerHTML: string;
  hasDirectText: boolean;
  attributes: Record<string, string>; selector: string;
  iconInfo?: IconInfo;
  parentDisplay?: string;
  parentFlexDirection?: string;
  parentJustifyContent?: string;
  parentAlignItems?: string;
  parentGap?: string;
  authoredWidth?: AuthoredDimension;
  authoredHeight?: AuthoredDimension;
};

export type SelectionCallback = (info: ElementInfo) => void;

let active = false;
let selectedId: string | null = null;
let onSelect: SelectionCallback | null = null;

// Debounced hover info
let hoverDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastHoveredId: string | null = null;

let selectionIsExplicit = false;
export function getSelectedElementId() { return selectedId; }
export function hasExplicitSelection() { return selectedId !== null && selectionIsExplicit; }
export function setSelectedElementId(id: string | null, explicit = true) {
  selectedId = id;
  selectionIsExplicit = id !== null && explicit;
}

function detectIconInfo(el: HTMLElement): IconInfo | undefined {
  const tag = el.tagName.toUpperCase();
  const classes = Array.from(el.classList);

  if (tag === 'SVG') {
    // Lucide: class="lucide lucide-chevron-right"
    const lucideClass = classes.find(c => c.startsWith('lucide-') && c !== 'lucide');
    if (lucideClass) {
      const name = lucideClass.replace('lucide-', '');
      return { library: 'lucide', name };
    }
    // FontAwesome SVG: data-icon attribute
    const faIcon = el.getAttribute('data-icon');
    if (faIcon) return { library: 'fontawesome', name: faIcon };
  }

  const remixClass = classes.find(c => /^ri-[a-z0-9]+(?:-[a-z0-9]+)*-(?:line|fill)$/.test(c));
  if (remixClass) return { library: 'remix', name: remixClass.slice(3) };

  // FontAwesome <i class="fa fa-heart">
  if (tag === 'I') {
    const faClass = classes.find(c => c.startsWith('fa-'));
    if (faClass) return { library: 'fontawesome', name: faClass.replace('fa-', '') };
  }

  return undefined;
}


// `skipTokens` keeps the debounced hover path cheap — var attribution
// walks matched rules and is only needed once an element is selected.
export function buildElementInfo(el: HTMLElement, skipTokens = false): ElementInfo {
  const id = getOrAssignId(el);
  const attrs: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) {
    if (!a.name.startsWith('data-dm')) attrs[a.name] = a.value;
  }
  // innerHTML is the source of truth for the rich-text editor in the side
  // panel. The previous 2000-char cap was silently truncating long
  // paragraphs — saving would then write back the truncated HTML and
  // destroy the tail. Cap is now 100 KB, which covers the longest
  // realistic editable text without making browser.runtime messages
  // unreasonably big.
  const rawInner = el.innerHTML || '';
  const innerHTML = rawInner.length > 100_000 ? rawInner.slice(0, 100_000) : rawInner;
  const parent = el.parentElement;
  const pcs = parent ? window.getComputedStyle(parent) : null;
  const computedStyles = getComputedStyleSubset(el);
  let sizing: { width: AuthoredDimension; height: AuthoredDimension };
  try {
    sizing = skipTokens
      ? { width: unknownDimension(computedStyles.width), height: unknownDimension(computedStyles.height) }
      : inspectAuthoredSizing(el);
  } catch {
    sizing = { width: unknownDimension(computedStyles.width), height: unknownDimension(computedStyles.height) };
  }
  let styleTokens: Record<string, PropToken> = {};
  if (!skipTokens) {
    try { styleTokens = getAuthoredVarsForElement(el); } catch {}
  }
  let shadowVars: Record<string, ShadowVarInfo> = {};
  if (!skipTokens) {
    try { shadowVars = getAuthoredShadowVars(el); } catch {}
  }
  let childGap: { col: number | null; row: number | null } = { col: null, row: null };
  if (!skipTokens) {
    try { childGap = measureChildGap(el); } catch {}
  }
  let directText = false;
  try { directText = hasDirectText(el); } catch {}
  let selector = el.tagName.toLowerCase();
  try { selector = generateSelector(el); } catch {}
  return {
    id, tagName: el.tagName.toLowerCase(),
    className: typeof el.className === 'string' ? el.className : '',
    elementId: el.id || '', breadcrumbs: getBreadcrumbs(el),
    computedStyles,
    styleTokens,
    shadowVars,
    rect: getElementRect(el),
    textContent: el.textContent?.slice(0, 500) || null,
    innerHTML,
    hasDirectText: directText,
    attributes: attrs, selector,
    iconInfo: detectIconInfo(el),
    parentDisplay: pcs?.display || '',
    parentFlexDirection: pcs?.flexDirection || '',
    parentJustifyContent: pcs?.justifyContent || '',
    parentAlignItems: pcs?.alignItems || '',
    parentGap: pcs?.gap || '',
    childGap,
    authoredWidth: sizing.width,
    authoredHeight: sizing.height,
  };
}

const DM_UI_SELECTOR = [
  '#dm-hover', '#dm-select', '#dm-dim-label',
  '#dm-hover-margin', '#dm-hover-padding', '#dm-select-margin', '#dm-select-padding',
  '#dm-axis-guides', '#dm-distance', '#dm-resize-dots', '#dm-toolbar', '#dm-computed-layout',
  '.dm-multi-overlay', '.dm-comment-pin', '.dm-comment-region', '.dm-hover-pill', '[data-dm-ui="1"]',
].join(',');

function eventElement(target: EventTarget | null): HTMLElement | null {
  if (!target) return null;
  if (target instanceof Element) return target as HTMLElement;
  return (target as Node).parentElement as HTMLElement | null;
}

function isDMElement(el: HTMLElement): boolean {
  // Match only Design Mode's own injected overlays/UI — not arbitrary page
  // elements whose authored `id` happens to start with `dm-`.
  return isOverlayElement(el) || !!el.closest?.(DM_UI_SELECTOR);
}

function handleMouseOver(e: MouseEvent) {
  if (isResizing()) return;
  const t = eventElement(e.target);
  if (!t || isDMElement(t)) return;
  showHover(t);

  const hovId = getOrAssignId(t);
  // Cursor swap: `move` over the current selection (or any member of the
  // multi-select set) to telegraph that the body of that element is draggable.
  // Falls back to the default inspect crosshair anywhere else.
  const isDragTarget = hovId === selectedId || (isMultiSelectActive() && getSelectedIds().includes(hovId));
  document.documentElement.style.cursor = isDragTarget ? 'move' : baseCursor();
  const hovRect = getElementRect(t);
  showAxisGuides(hovRect, 'hover');
  // With a single element selected, hovering another shows the edge-to-edge
  // distances between them. In multi-select the pairwise distances own the
  // distance layer, so don't overwrite them with a hover measurement.
  if (!isMultiSelectActive() && selectedId && selectedId !== hovId) {
    const sel = getElementById(selectedId);
    if (sel) showDistance(getElementRect(sel), hovRect);
  }

  // Debounced hover info for side panel design tab
  if (hovId === lastHoveredId) return;
  lastHoveredId = hovId;
  if (hoverDebounceTimer) clearTimeout(hoverDebounceTimer);
  hoverDebounceTimer = setTimeout(() => {
    if (!active) return;
    const info = buildElementInfo(t, true);
    try {
      browser.runtime.sendMessage({
        type: 'ELEMENT_HOVERED_INFO',
        payload: {
          ...info,
          element: undefined,
          imgSrc: t.tagName === 'IMG' ? (t as HTMLImageElement).src : undefined,
          textContent: t.textContent?.trim()?.slice(0, 500) || undefined,
          hasChildElements: t.children.length > 0,
        },
      });
    } catch {}
  }, 100);
}

function handleMouseOut() {
  if (isResizing()) return;
  hideHover();
  hideAxisGuides();
  // Single-select hover measurement clears; multi-select pairwise distances
  // are restored so they survive the mouse leaving an element.
  if (isMultiSelectActive()) showPairwiseDistances(getSelectedIds());
  else hideDistance();
  lastHoveredId = null;
  if (hoverDebounceTimer) { clearTimeout(hoverDebounceTimer); hoverDebounceTimer = null; }
  try { browser.runtime.sendMessage({ type: 'ELEMENT_HOVERED_INFO', payload: null }); } catch {}
}

// Stop the browser starting a text selection on mousedown (especially
// Shift+click, which extends a selection). Inspect mode hijacks clicks for
// element selection, so a page text selection is never wanted here — matches
// VisBug, which keeps the viewport selection-free while its tool is active.
//
// Also the entry point for body-drag: when the mousedown lands on the
// current selection (or any member of the multi-select), arm a potential
// drag — armMoveDrag waits for a 3 px movement before committing, so a
// plain click on the same element still falls through to handleClick.
function handleMouseDown(e: MouseEvent) {
  const t = eventElement(e.target);
  if (!t || isDMElement(t)) return;
  e.preventDefault();
  if (e.shiftKey) {
    window.getSelection()?.removeAllRanges();
    // Selected members may still cross the drag threshold for axis locking.
  }
  const tId = t.getAttribute?.('data-dm-id') || '';
  if (!tId) return;
  if (isMultiSelectActive() && getSelectedIds().includes(tId)) {
    const members = getSelectedIds()
      .map(id => getElementById(id))
      .filter((el): el is HTMLElement => !!el);
    armMoveDrag(t, members, selectedId, e);
  } else if (tId === selectedId) {
    armMoveDrag(t, [t], selectedId, e);
  }
}

function handleClick(e: MouseEvent) {
  const t = eventElement(e.target);
  if (!t || isDMElement(t)) return;
  e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
  // Cancel any pending hover info — selection takes precedence
  if (hoverDebounceTimer) { clearTimeout(hoverDebounceTimer); hoverDebounceTimer = null; }
  lastHoveredId = null;
  try { browser.runtime.sendMessage({ type: 'ELEMENT_HOVERED_INFO', payload: null }); } catch {}
  const id = getOrAssignId(t);
  // Figma parity: a plain (no-shift) click while a multi-selection exists
  // collapses the whole set and selects only the clicked element. Clear the
  // set first, then fall through to the single-select path below. Shift-click
  // still routes into the toggle/add path.
  if (isMultiSelectActive() && !e.shiftKey) {
    disableMultiSelect();
    try { browser.runtime.sendMessage({ type: 'MULTI_SELECT_UPDATE', payload: { ids: [] } }); } catch {}
  }
  // Shift-click (or any click while multi-select is already on) builds the
  // measurement selection set. Shift bootstraps the mode and folds in the
  // current single selection as an anchor so the first shift-click yields a
  // measurable pair.
  if (e.shiftKey || isMultiSelectActive()) {
    if (!isMultiSelectActive()) enableMultiSelect();
    if (getSelectedIds().length === 0 && selectedId && selectedId !== id) toggleSelection(selectedId);
    toggleSelection(id);
    setSelectedElementId(id);
    showSelect(t);
    showResizeDots(t);
    try {
      browser.runtime.sendMessage({
        type: 'MULTI_SELECT_UPDATE',
        payload: { ids: getSelectedIds() },
      });
    } catch {}
    if (onSelect) onSelect(buildElementInfo(t));
    // The mouse is still over the toggled element and no mouseover will
    // re-fire until it crosses a boundary — paint the drag affordance now.
    document.documentElement.style.cursor = getSelectedIds().includes(id) ? 'move' : baseCursor();
    return;
  }
  setSelectedElementId(id);
  showSelect(t);
  showResizeDots(t);
  hideDistance();
  if (onSelect) onSelect(buildElementInfo(t));
  document.documentElement.style.cursor = 'move';
}

export function enableInspect(cb: SelectionCallback) {
  if (active) return;
  active = true; onSelect = cb;
  document.documentElement.style.cursor = baseCursor();
  document.addEventListener('mouseover', handleMouseOver, true);
  document.addEventListener('mouseout', handleMouseOut, true);
  document.addEventListener('mousedown', handleMouseDown, true);
  document.addEventListener('click', handleClick, true);
  setMultiSelectOverlaysVisible(true);
  if (selectedId) {
    const el = getElementById(selectedId);
    if (el) {
      showSelect(el);
      showResizeDots(el);
    }
  }
}

export function disableInspect() {
  if (!active) return;
  active = false;
  restoreBaseCursor();
  document.removeEventListener('mouseover', handleMouseOver, true);
  document.removeEventListener('mouseout', handleMouseOut, true);
  document.removeEventListener('mousedown', handleMouseDown, true);
  document.removeEventListener('click', handleClick, true);
  hideHover();
  hideSelect();
  clearMeasureOverlays();
  setMultiSelectOverlaysVisible(false);
  clearComputedLayoutOverlay();
  lastHoveredId = null;
  if (hoverDebounceTimer) { clearTimeout(hoverDebounceTimer); hoverDebounceTimer = null; }
  try { browser.runtime.sendMessage({ type: 'ELEMENT_HOVERED_INFO', payload: null }); } catch {}
}

export function isInspectActive() { return active; }

// Keep selection overlay in sync on scroll/resize
function refreshSelection() {
  if (!active) return;
  repositionResizeDots();
  if (!selectedId) return;
  const el = getElementById(selectedId);
  if (el) updateSelectPosition(el);
}
window.addEventListener('scroll', refreshSelection, true);
window.addEventListener('resize', refreshSelection);

export function getComputedStylesBlock(el: Element): string {
  const cs = window.getComputedStyle(el);
  const base = window.getComputedStyle(document.createElement('div'));
  const props = [
    'color','background-color','background-image','font-family','font-size',
    'font-weight','line-height','letter-spacing','text-align','text-transform',
    'display','flex-direction','justify-content','align-items','gap',
    'width','height','min-width','max-width','min-height','max-height',
    'padding','padding-top','padding-right','padding-bottom','padding-left',
    'margin','margin-top','margin-right','margin-bottom','margin-left',
    'border','border-radius','border-color','border-width','border-style',
    'position','top','right','bottom','left','z-index',
    'opacity','transform','transition','animation','box-shadow','filter',
    'backdrop-filter','overflow','cursor','pointer-events','visibility',
  ];
  const selector = el.id
    ? '#' + el.id
    : el.tagName.toLowerCase() + ([...el.classList].slice(0, 2).map(c => '.' + c).join(''));
  const lines: string[] = [];
  for (const prop of props) {
    const val = cs.getPropertyValue(prop);
    const bval = base.getPropertyValue(prop);
    if (val && val !== bval && val !== 'none' && val !== 'normal' && val !== '0px' && val !== 'auto' && val !== 'rgba(0, 0, 0, 0)') {
      lines.push('  ' + prop + ': ' + val + ';');
    }
  }
  return selector + ' {\n' + lines.join('\n') + '\n}';
}
