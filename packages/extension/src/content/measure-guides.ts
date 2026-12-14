// ============================================================
// Design Mode — Measurement guides (VisBug-style)
// Axis lines on hover, edge-to-edge distance pills between two
// elements, and corner resize dots on the selected element.
// All overlays are session-only visual aids; only the resize
// *commit* persists (routed through the change-tracker by index.ts).
// ============================================================

import { Z_INDEX } from '../shared';
import { cssSizeFromBorderBox, inspectAuthoredSizing } from './authored-sizing';
import { setUserStylePreview, whenUserStylesPainted, userOverrideScope } from './user-styles';
import { canEditRoute } from './route-edit-guard';
import { getElementRect, getElementById, type Rect } from './helpers';
import { showSelect, setOverlayTransitions } from './overlays';

const HOVER_COLOR = '#4F9EFF';
const SELECT_COLOR = '#FF6B35';
const ALIGN_COLOR = '#FF3D9A';
const MIN_GAP = 0.5;
const MIN_SIZE = 8;
// How close (CSS px) a dragged edge/centre must be to a sibling's edge/centre
// before it snaps and a guide is drawn.
const SNAP_THRESHOLD = 6;

// Resize commit is owned by index.ts (it holds the change-tracker import,
// the undo stack, and the panel-notify path). We just hand it the final
// border-box dimensions on mouseup.
type ResizeCommit = (elementId: string, width: string, height: string, before: { width: string; height: string }) => void;
let resizeCommit: ResizeCommit | null = null;
let resizing = false;
let cancelResize: (() => void) | null = null;
let cancelMove: (() => void) | null = null;
export function isResizing() { return resizing; }
export function setResizeCommitHandler(fn: ResizeCommit) { resizeCommit = fn; }

// Live (uncommitted) dimensions during a drag — drives the side panel's W/H
// fields so they tick along with the resize. Throttled to one rAF per frame.
type ResizePreview = (elementId: string, width: string, height: string) => void;
let resizePreview: ResizePreview | null = null;
export function setResizePreviewHandler(fn: ResizePreview) { resizePreview = fn; }
let previewRaf = 0;
let pendingPreview: { id: string; w: string; h: string } | null = null;
function schedulePreview(id: string, w: string, h: string) {
  pendingPreview = { id, w, h };
  if (previewRaf) return;
  previewRaf = requestAnimationFrame(() => {
    previewRaf = 0;
    if (pendingPreview && resizePreview) resizePreview(pendingPreview.id, pendingPreview.w, pendingPreview.h);
    pendingPreview = null;
  });
}

// Move commit — final left/top (and `position: relative` for elements that
// were promoted from `static`) per element after a body drag. One handler
// receives the whole multi-select set so index.ts can group them under a
// single undo / "Move" change entry.
export interface MoveCommitEntry {
  id: string;
  left: string;
  top: string;
  promotedPosition?: 'relative';
}
type MoveCommit = (entries: MoveCommitEntry[]) => void;
let moveCommit: MoveCommit | null = null;
export function setMoveCommitHandler(fn: MoveCommit) { moveCommit = fn; }

// Live left/top while a body drag is in flight — drives the side panel's
// X/Y fields. Only the element the panel is currently showing gets a
// preview; the rest move in lockstep on screen and settle on mouseup.
type MovePreview = (elementId: string, left: string, top: string, promotedPosition?: 'relative') => void;
let movePreview: MovePreview | null = null;
export function setMovePreviewHandler(fn: MovePreview) { movePreview = fn; }
let movePreviewRaf = 0;
let pendingMovePreview: { id: string; left: string; top: string; promotedPosition?: 'relative' } | null = null;
function scheduleMovePreview(id: string, left: string, top: string, promotedPosition?: 'relative') {
  pendingMovePreview = { id, left, top, promotedPosition };
  if (movePreviewRaf) return;
  movePreviewRaf = requestAnimationFrame(() => {
    movePreviewRaf = 0;
    if (pendingMovePreview && movePreview) {
      movePreview(pendingMovePreview.id, pendingMovePreview.left, pendingMovePreview.top, pendingMovePreview.promotedPosition);
    }
    pendingMovePreview = null;
  });
}

const DRAG_THRESHOLD_PX = 3;

let teardown = false;

let axisLayer: HTMLDivElement | null = null;
let alignLayer: HTMLDivElement | null = null;
let distanceLayer: HTMLDivElement | null = null;
let dotsLayer: HTMLDivElement | null = null;
let resizeDotsForId: string | null = null;

function ensureLayer(current: HTMLDivElement | null, id: string): HTMLDivElement {
  if (current && current.isConnected) return current;
  const layer = document.createElement('div');
  layer.id = id;
  Object.assign(layer.style, { position: 'absolute', top: '0', left: '0', pointerEvents: 'none' });
  document.documentElement.appendChild(layer);
  return layer;
}

function docWidth(): number {
  return Math.max(document.documentElement.scrollWidth, window.innerWidth);
}
function docHeight(): number {
  return Math.max(document.documentElement.scrollHeight, window.innerHeight);
}

// ── Axis guide lines (full-document dashed lines at an element's edges) ──

export function showAxisGuides(rect: Rect, variant: 'hover' | 'select') {
  if (teardown) return;
  axisLayer = ensureLayer(axisLayer, 'dm-axis-guides');
  axisLayer.replaceChildren();
  const color = variant === 'select' ? SELECT_COLOR : HOVER_COLOR;
  const w = docWidth();
  const h = docHeight();
  for (const y of [rect.top, rect.bottom]) addLine(axisLayer, 0, y, w, y, color, true);
  for (const x of [rect.left, rect.right]) addLine(axisLayer, x, 0, x, h, color, true);
}

export function hideAxisGuides() {
  axisLayer?.replaceChildren();
}

// ── Alignment guides (Slides / Keynote style) ───────────────────────────
// While the body of a selected element is dragged, its edges and centres
// snap to the same lines on its siblings (and the parent box), drawing a
// solid magenta guide through each match. Candidates are captured once at
// drag start (siblings share a parent → O(siblings), no per-frame DOM walk).

interface AlignCandidate { rect: Rect; xs: [number, number, number]; ys: [number, number, number]; }
interface AlignGuide { axis: 'x' | 'y'; pos: number; min: number; max: number; }

function candidateFrom(rect: Rect): AlignCandidate {
  return {
    rect,
    xs: [rect.left, (rect.left + rect.right) / 2, rect.right],
    ys: [rect.top, (rect.top + rect.bottom) / 2, rect.bottom],
  };
}

function collectAlignCandidates(anchor: HTMLElement, members: HTMLElement[]): AlignCandidate[] {
  const parent = anchor.parentElement;
  if (!parent) return [];
  const out: AlignCandidate[] = [];
  const pr = getElementRect(parent);
  if (pr.width > 0 || pr.height > 0) out.push(candidateFrom(pr));
  for (const child of Array.from(parent.children) as HTMLElement[]) {
    if (members.includes(child)) continue;
    if (child.id && child.id.startsWith('dm-')) continue;
    const cr = getElementRect(child);
    if (cr.width <= 0 && cr.height <= 0) continue;
    out.push(candidateFrom(cr));
  }
  return out;
}

// Smallest signed delta (candidateLine − anchorEdge) within threshold that
// lands any anchor edge on any candidate line on this axis; null = no snap.
function bestAxisSnap(anchorLines: number[], candidates: AlignCandidate[], axis: 'xs' | 'ys'): number | null {
  let best: number | null = null;
  let bestAbs = SNAP_THRESHOLD + 1;
  for (const c of candidates) {
    for (const cl of c[axis]) {
      for (const a of anchorLines) {
        const d = cl - a;
        const ad = Math.abs(d);
        if (ad <= SNAP_THRESHOLD && ad < bestAbs) { bestAbs = ad; best = d; }
      }
    }
  }
  return best;
}

// After snapping, every candidate line coinciding with a dragged edge becomes
// a guide spanning both rects' extent on the cross axis.
function collectAlignGuides(snapped: Rect, candidates: AlignCandidate[]): AlignGuide[] {
  const ax = [snapped.left, (snapped.left + snapped.right) / 2, snapped.right];
  const ay = [snapped.top, (snapped.top + snapped.bottom) / 2, snapped.bottom];
  const guides: AlignGuide[] = [];
  for (const c of candidates) {
    for (const cl of c.xs) {
      if (ax.some(a => Math.abs(a - cl) < 0.5)) {
        guides.push({ axis: 'x', pos: cl, min: Math.min(snapped.top, c.rect.top), max: Math.max(snapped.bottom, c.rect.bottom) });
      }
    }
    for (const cl of c.ys) {
      if (ay.some(a => Math.abs(a - cl) < 0.5)) {
        guides.push({ axis: 'y', pos: cl, min: Math.min(snapped.left, c.rect.left), max: Math.max(snapped.right, c.rect.right) });
      }
    }
  }
  return guides;
}

function showAlignGuides(guides: AlignGuide[]) {
  if (teardown) return;
  alignLayer = ensureLayer(alignLayer, 'dm-align-guides');
  alignLayer.replaceChildren();
  for (const g of guides) {
    if (g.axis === 'x') addLine(alignLayer, g.pos, g.min, g.pos, g.max, ALIGN_COLOR, false);
    else addLine(alignLayer, g.min, g.pos, g.max, g.pos, ALIGN_COLOR, false);
  }
}

function hideAlignGuides() {
  alignLayer?.replaceChildren();
}

// Hide the axis / distance / resize-dot layers for a screenshot capture, then
// restore. `visibility` preserves their contents so they resume unchanged.
export function setGuidesHiddenForCapture(hidden: boolean) {
  const v = hidden ? 'hidden' : '';
  for (const layer of [axisLayer, alignLayer, distanceLayer, dotsLayer]) {
    if (layer) layer.style.visibility = v;
  }
}

// ── Distance measurement between two rects ──

export interface DistanceLine { x1: number; y1: number; x2: number; y2: number; }
export interface DistancePill { x: number; y: number; label: string; }
export interface DistanceSegments { lines: DistanceLine[]; pills: DistancePill[]; }

// Edge-offset measurement: an axis-aligned connector (x1,y1)→(x2,y2) with a
// centered pill, plus a dashed extension projecting the target edge to the
// connector at (extX,extY).
function offset(lines: DistanceLine[], pills: DistancePill[], x1: number, y1: number, x2: number, y2: number, extX: number, extY: number) {
  const dist = Math.abs(x2 - x1) + Math.abs(y2 - y1);
  if (dist < MIN_GAP) return;
  lines.push({ x1, y1, x2, y2 });
  pills.push({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, label: String(Math.round(dist)) });
  if (Math.abs(extX - x2) + Math.abs(extY - y2) >= MIN_GAP) lines.push({ x1: x2, y1: y2, x2: extX, y2: extY });
}

// Pure geometry — no DOM. Returns axis-aligned connector lines + centered
// pills describing the gaps between rects `a` and `b` (document coords).
export function computeDistanceSegments(a: Rect, b: Rect): DistanceSegments {
  const lines: DistanceLine[] = [];
  const pills: DistancePill[] = [];
  const push = (x1: number, y1: number, x2: number, y2: number, val: number) => {
    if (Math.abs(val) < MIN_GAP) return;
    lines.push({ x1, y1, x2, y2 });
    pills.push({ x: (x1 + x2) / 2, y: (y1 + y2) / 2, label: String(Math.round(Math.abs(val))) });
  };

  const aInB = b.left <= a.left && b.right >= a.right && b.top <= a.top && b.bottom >= a.bottom;
  const bInA = a.left <= b.left && a.right >= b.right && a.top <= b.top && a.bottom >= b.bottom;

  if (aInB || bInA) {
    const outer = bInA ? a : b;
    const inner = bInA ? b : a;
    const cx = (inner.left + inner.right) / 2;
    const cy = (inner.top + inner.bottom) / 2;
    push(outer.left, cy, inner.left, cy, inner.left - outer.left);
    push(inner.right, cy, outer.right, cy, outer.right - inner.right);
    push(cx, outer.top, cx, inner.top, inner.top - outer.top);
    push(cx, inner.bottom, cx, outer.bottom, outer.bottom - inner.bottom);
    return { lines, pills };
  }

  const overlapX = a.left < b.right && b.left < a.right;
  const overlapY = a.top < b.bottom && b.top < a.bottom;

  if (overlapX && !overlapY) {
    const [upper, lower] = a.bottom <= b.top ? [a, b] : [b, a];
    const x = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;
    push(x, upper.bottom, x, lower.top, lower.top - upper.bottom);
    // Side offsets: how far a's vertical edges sit from b's, measured at a's
    // mid-height, with a dashed extension projecting b's edge to that line.
    const cy = (a.top + a.bottom) / 2;
    const bNearY = a.bottom <= b.top ? b.top : b.bottom;
    offset(lines, pills, a.left, cy, b.left, cy, b.left, bNearY);
    offset(lines, pills, a.right, cy, b.right, cy, b.right, bNearY);
    return { lines, pills };
  }

  if (overlapY && !overlapX) {
    const [leftR, rightR] = a.right <= b.left ? [a, b] : [b, a];
    const y = (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2;
    push(leftR.right, y, rightR.left, y, rightR.left - leftR.right);
    const cx = (a.left + a.right) / 2;
    const bNearX = a.right <= b.left ? b.left : b.right;
    offset(lines, pills, cx, a.top, cx, b.top, bNearX, b.top);
    offset(lines, pills, cx, a.bottom, cx, b.bottom, bNearX, b.bottom);
    return { lines, pills };
  }

  if (!overlapX && !overlapY) {
    // Diagonal — draw an L through the elbow facing the other box.
    const ax = a.right <= b.left ? a.right : a.left;
    const bx = a.right <= b.left ? b.left : b.right;
    const ay = a.bottom <= b.top ? a.bottom : a.top;
    const by = a.bottom <= b.top ? b.top : b.bottom;
    push(ax, ay, bx, ay, bx - ax);
    push(bx, ay, bx, by, by - ay);
    return { lines, pills };
  }

  // Partial overlap on both axes — show the four edge alignment offsets.
  const cx = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;
  const cy = (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2;
  push(a.left, cy, b.left, cy, b.left - a.left);
  push(a.right, cy, b.right, cy, b.right - a.right);
  push(cx, a.top, cx, b.top, b.top - a.top);
  push(cx, a.bottom, cx, b.bottom, b.bottom - a.bottom);
  return { lines, pills };
}

export function showDistance(base: Rect, target: Rect) {
  if (teardown) return;
  distanceLayer = ensureLayer(distanceLayer, 'dm-distance');
  distanceLayer.replaceChildren();
  paintSegments(distanceLayer, computeDistanceSegments(base, target));
}

export function hideDistance() {
  distanceLayer?.replaceChildren();
}

// Distances between consecutive elements (sorted top-then-left) in a
// multi-selection — mirrors VisBug's pairwise spacing readout.
export function showPairwiseDistances(ids: string[]) {
  if (teardown) return;
  distanceLayer = ensureLayer(distanceLayer, 'dm-distance');
  distanceLayer.replaceChildren();
  const rects = ids
    .map(getElementById)
    .filter((el): el is HTMLElement => !!el)
    .map(getElementRect)
    .sort((p, q) => (p.top - q.top) || (p.left - q.left));
  for (let i = 0; i < rects.length - 1; i++) {
    paintSegments(distanceLayer, computeDistanceSegments(rects[i], rects[i + 1]));
  }
}

// ── Resize dots (eight handles: four corners + four edge midpoints) ──

const midX = (r: Rect) => (r.left + r.right) / 2;
const midY = (r: Rect) => (r.top + r.bottom) / 2;
const HANDLES: Array<{ dir: string; cursor: string; hx: (r: Rect) => number; hy: (r: Rect) => number }> = [
  { dir: 'nw', cursor: 'nwse-resize', hx: r => r.left,  hy: r => r.top },
  { dir: 'n',  cursor: 'ns-resize',   hx: midX,         hy: r => r.top },
  { dir: 'ne', cursor: 'nesw-resize', hx: r => r.right, hy: r => r.top },
  { dir: 'e',  cursor: 'ew-resize',   hx: r => r.right, hy: midY },
  { dir: 'se', cursor: 'nwse-resize', hx: r => r.right, hy: r => r.bottom },
  { dir: 's',  cursor: 'ns-resize',   hx: midX,         hy: r => r.bottom },
  { dir: 'sw', cursor: 'nesw-resize', hx: r => r.left,  hy: r => r.bottom },
  { dir: 'w',  cursor: 'ew-resize',   hx: r => r.left,  hy: midY },
];

export function showResizeDots(el: HTMLElement) {
  if (teardown) return;
  resizeDotsForId = el.dataset.dmId || null;
  dotsLayer = ensureLayer(dotsLayer, 'dm-resize-dots');
  dotsLayer.replaceChildren();
  const rect = getElementRect(el);
  for (const h of HANDLES) {
    const dot = document.createElement('div');
    Object.assign(dot.style, {
      position: 'absolute',
      width: '9px', height: '9px',
      background: SELECT_COLOR, border: '1.5px solid #fff',
      borderRadius: '50%', boxSizing: 'border-box',
      cursor: h.cursor, pointerEvents: 'auto',
      zIndex: String(Z_INDEX.RESIZE_HANDLE),
      transform: 'translate(-50%, -50%)',
      top: h.hy(rect) + 'px', left: h.hx(rect) + 'px',
    });
    dot.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); startResize(el, h.dir, e); });
    dotsLayer.appendChild(dot);
  }
}

export function repositionResizeDots() {
  if (!resizeDotsForId || !dotsLayer) return;
  const el = getElementById(resizeDotsForId);
  if (!el) { hideResizeDots(); return; }
  const rect = getElementRect(el);
  const dots = dotsLayer.children;
  for (let i = 0; i < HANDLES.length && i < dots.length; i++) {
    const dot = dots[i] as HTMLElement;
    dot.style.top = HANDLES[i].hy(rect) + 'px';
    dot.style.left = HANDLES[i].hx(rect) + 'px';
  }
}

export function hideResizeDots() {
  resizeDotsForId = null;
  dotsLayer?.replaceChildren();
}

function startResize(el: HTMLElement, dir: string, e: MouseEvent) {
  cancelResize?.();
  resizing = true;
  const startRect = el.getBoundingClientRect();
  const sizing = inspectAuthoredSizing(el);
  const before = { width: sizing.width.authored || sizing.width.computed, height: sizing.height.authored || sizing.height.computed };
  let width = '', height = '';
  let finished = false;
  const cs = window.getComputedStyle(el);
  const borderBox = cs.boxSizing === 'border-box';
  // When box-sizing is content-box, style width/height exclude padding+border,
  // so subtract them to keep the rendered border-box matching the drag.
  const extraX = borderBox ? 0 : px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth);
  const extraY = borderBox ? 0 : px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
  const startX = e.clientX, startY = e.clientY;
  const id = el.dataset.dmId || null;
  setOverlayTransitions(false); // track the cursor without the 80ms ease lag

  const onMove = (ev: MouseEvent) => {
    if (!canEditRoute()) return;
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    let w = startRect.width;
    let h = startRect.height;
    if (dir.includes('e')) w = startRect.width + dx;
    if (dir.includes('w')) w = startRect.width - dx;
    if (dir.includes('s')) h = startRect.height + dy;
    if (dir.includes('n')) h = startRect.height - dy;
    if (dir.includes('e') || dir.includes('w')) width = Math.max(MIN_SIZE, w - extraX) + 'px';
    if (dir.includes('n') || dir.includes('s')) height = Math.max(MIN_SIZE, h - extraY) + 'px';
    // USER-important rules outrank even inline-important author declarations.
    if (id) setUserStylePreview(`${userOverrideScope()}[data-dm-id="${CSS.escape(id)}"][data-dm-id][data-dm-id] { ${width ? `width:${width}!important;` : ''}${height ? `height:${height}!important;` : ''} }`);
    void whenUserStylesPainted().then(() => {
      if (finished) return;
      const rect = getElementRect(el);
      showSelect(el);
      showAxisGuides(rect, 'select');
      repositionResizeDots();
      if (id) {
        const live = cssSizeFromBorderBox(rect, { x: extraX, y: extraY });
        schedulePreview(id, live.width, live.height);
      }
    });
  };

  const finish = () => {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseup', onUp, true);
    cancelResize = null;
    resizing = false;
    finished = true;
    if (previewRaf) cancelAnimationFrame(previewRaf);
    previewRaf = 0;
    pendingPreview = null;
    setOverlayTransitions(true);
    hideAxisGuides();
    setUserStylePreview('');
  };
  const onUp = () => {
    finish();
    // The tracker must read the pre-gesture cascade, not a still-painted preview.
    void whenUserStylesPainted().then(() => {
      if (id && resizeCommit && (width || height)) resizeCommit(id, width, height, before);
    });
    const suppress = (click: MouseEvent) => {
      click.preventDefault();
      click.stopImmediatePropagation();
      window.removeEventListener('click', suppress, true);
    };
    window.addEventListener('click', suppress, true);
    setTimeout(() => window.removeEventListener('click', suppress, true), 0);
    repositionResizeDots();
  };

  cancelResize = finish;
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('mouseup', onUp, true);
}

function px(v: string): number {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

// ── Drag-to-move (body of the selected element) ─────────────────────────
// Mirrors the resize affordance: the eight dots resize, the body drags.
// Writes inline left/top during the drag (auto-promoting `position: static`
// to `relative` so left/top become live) and hands the final values to
// index.ts on mouseup, where they commit through the change-tracker.

// `members` is the full set of elements that should move together — single
// element for single-select, all selected ids for multi-select. `previewId`
// is whichever element the side panel is currently rendering (only that
// one needs LIVE_MOVE updates).
export function armMoveDrag(anchor: HTMLElement, members: HTMLElement[], previewId: string | null, e: MouseEvent) {
  if (teardown) return;
  const startX = e.clientX, startY = e.clientY;
  let started = false;
  let driver: ReturnType<typeof startMove> | null = null;

  const onMove = (ev: MouseEvent) => {
    if (!canEditRoute()) return;
    if (!started) {
      if (Math.abs(ev.clientX - startX) < DRAG_THRESHOLD_PX && Math.abs(ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
      started = true;
      driver = startMove(anchor, members, previewId, startX, startY);
    }
    driver?.onMove(ev);
  };
  const cleanup = () => {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseup', onUp, true);
    cancelMove = null;
  };
  const onUp = () => {
    cleanup();
    if (!started) return;
    driver?.onUp();
    // Suppress the trailing click — otherwise the inspector's click handler
    // would re-fire selection (and worse, toggle the element off in
    // multi-select). One-shot, capture-phase, removes itself.
    const suppress = (clickEv: MouseEvent) => {
      clickEv.preventDefault();
      clickEv.stopPropagation();
      clickEv.stopImmediatePropagation();
      window.removeEventListener('click', suppress, true);
    };
    window.addEventListener('click', suppress, true);
    setTimeout(() => window.removeEventListener('click', suppress, true), 0);
  };
  cancelMove?.();
  cancelMove = () => {
    cleanup();
    if (started) driver?.onCancel();
  };
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('mouseup', onUp, true);
}

function startMove(anchor: HTMLElement, members: HTMLElement[], previewId: string | null, startX: number, startY: number) {
  // Snapshot each member's pre-drag position so the delta lands on the
  // original offset (not a stale rect that has already drifted).
  const states = members.map(el => {
    const cs = window.getComputedStyle(el);
    const wasStatic = cs.position === 'static';
    return {
      el,
      id: el.dataset.dmId || null,
      // `static` elements have no resolved left/top, so the drag baseline
      // is 0 — left/top will be set fresh once we promote to `relative`.
      baseLeft: wasStatic ? 0 : px(cs.left),
      baseTop:  wasStatic ? 0 : px(cs.top),
      promoted: wasStatic,
    };
  });
  for (const s of states) {
    if (s.promoted) s.el.style.setProperty('position', 'relative', 'important');
  }
  setOverlayTransitions(false);
  const previewState = previewId ? states.find(s => s.id === previewId) : null;
  // Snap the selection's outer bounds, not whichever member was grabbed.
  // One correction is applied to every member, preserving their offsets.
  const memberRects = (members.length ? members : [anchor]).map(getElementRect);
  const left = Math.min(...memberRects.map(r => r.left));
  const right = Math.max(...memberRects.map(r => r.right));
  const top = Math.min(...memberRects.map(r => r.top));
  const bottom = Math.max(...memberRects.map(r => r.bottom));
  const selectionStartRect: Rect = { left, right, top, bottom, width: right - left, height: bottom - top };
  const alignCandidates = collectAlignCandidates(anchor, members);

  return {
    onMove(ev: MouseEvent) {
      let dx = ev.clientX - startX;
      let dy = ev.clientY - startY;
      // Shift constrains motion to the dominant axis — Figma/Sketch convention.
      if (ev.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0;
      }
      // Alignment snapping — snap the selection's edges/centres to the
      // anchor's siblings and parent box. Alt frees the drag (no snap); a Shift
      // axis-lock already zeroed one axis, so only the free axis snaps.
      let guides: AlignGuide[] = [];
      if (!ev.altKey && alignCandidates.length) {
        const freeX = !(ev.shiftKey && dx === 0);
        const freeY = !(ev.shiftKey && dy === 0);
        const cx = (selectionStartRect.left + selectionStartRect.right) / 2;
        const cy = (selectionStartRect.top + selectionStartRect.bottom) / 2;
        if (freeX) {
          const s = bestAxisSnap([selectionStartRect.left + dx, cx + dx, selectionStartRect.right + dx], alignCandidates, 'xs');
          if (s != null) dx += s;
        }
        if (freeY) {
          const s = bestAxisSnap([selectionStartRect.top + dy, cy + dy, selectionStartRect.bottom + dy], alignCandidates, 'ys');
          if (s != null) dy += s;
        }
        guides = collectAlignGuides({
          left: selectionStartRect.left + dx, right: selectionStartRect.right + dx,
          top: selectionStartRect.top + dy, bottom: selectionStartRect.bottom + dy,
          width: selectionStartRect.width, height: selectionStartRect.height,
        }, alignCandidates);
      }
      for (const s of states) {
        // !important so the live drag overrides any existing tracked left/top
        // rule (the change-tracker writes !important too).
        s.el.style.setProperty('left', (s.baseLeft + dx) + 'px', 'important');
        s.el.style.setProperty('top',  (s.baseTop  + dy) + 'px', 'important');
      }
      showSelect(anchor);
      showAlignGuides(guides);
      repositionResizeDots();
      if (previewState && previewState.id) {
        scheduleMovePreview(
          previewState.id,
          Math.round(previewState.baseLeft + dx) + 'px',
          Math.round(previewState.baseTop  + dy) + 'px',
          previewState.promoted ? 'relative' : undefined,
        );
      }
    },
    onUp() {
      setOverlayTransitions(true);
      hideAxisGuides();
      hideAlignGuides();
      const entries: MoveCommitEntry[] = [];
      for (const s of states) {
        const left = s.el.style.getPropertyValue('left');
        const top  = s.el.style.getPropertyValue('top');
        // Drop the inline values + the inline position promotion — the
        // change-tracker rule that index.ts writes next owns them.
        s.el.style.removeProperty('left');
        s.el.style.removeProperty('top');
        if (s.promoted) s.el.style.removeProperty('position');
        if (s.id) entries.push({ id: s.id, left, top, promotedPosition: s.promoted ? 'relative' : undefined });
      }
      if (entries.length && moveCommit) moveCommit(entries);
      repositionResizeDots();
    },
    onCancel() {
      if (movePreviewRaf) cancelAnimationFrame(movePreviewRaf);
      movePreviewRaf = 0;
      pendingMovePreview = null;
      setOverlayTransitions(true);
      hideAxisGuides();
      hideAlignGuides();
      for (const s of states) {
        s.el.style.removeProperty('left');
        s.el.style.removeProperty('top');
        if (s.promoted) s.el.style.removeProperty('position');
      }
    },
  };
}

// ── Rendering helpers ──

function addLine(layer: HTMLDivElement, x1: number, y1: number, x2: number, y2: number, color: string, dashed: boolean) {
  const line = document.createElement('div');
  const style = dashed ? 'dashed' : 'solid';
  if (y1 === y2) {
    Object.assign(line.style, {
      position: 'absolute', top: y1 + 'px', left: Math.min(x1, x2) + 'px',
      width: Math.abs(x2 - x1) + 'px', height: '0',
      borderTop: `1px ${style} ${color}`, pointerEvents: 'none',
    });
  } else {
    Object.assign(line.style, {
      position: 'absolute', left: x1 + 'px', top: Math.min(y1, y2) + 'px',
      height: Math.abs(y2 - y1) + 'px', width: '0',
      borderLeft: `1px ${style} ${color}`, pointerEvents: 'none',
    });
  }
  layer.appendChild(line);
}

function addPill(layer: HTMLDivElement, x: number, y: number, label: string) {
  const pill = document.createElement('div');
  Object.assign(pill.style, {
    position: 'absolute', top: y + 'px', left: x + 'px',
    transform: 'translate(-50%, -50%)',
    background: SELECT_COLOR, color: '#fff',
    fontSize: '10px', fontFamily: 'monospace', fontWeight: '600',
    padding: '1px 6px', borderRadius: '9999px',
    pointerEvents: 'none', whiteSpace: 'nowrap', lineHeight: '1.4',
    zIndex: String(Z_INDEX.SELECT_OVERLAY + 1),
  });
  pill.textContent = label;
  layer.appendChild(pill);
}

function paintSegments(layer: HTMLDivElement, seg: DistanceSegments) {
  for (const l of seg.lines) addLine(layer, l.x1, l.y1, l.x2, l.y2, SELECT_COLOR, true);
  for (const p of seg.pills) addPill(layer, p.x, p.y, p.label);
}

// ── Teardown ──

export function clearMeasureOverlays() {
  cancelResize?.();
  cancelMove?.();
  hideAxisGuides();
  hideAlignGuides();
  hideDistance();
  hideResizeDots();
}

export function teardownMeasureGuides() {
  teardown = true;
  cancelResize?.();
  cancelMove?.();
  resizeDotsForId = null;
  [axisLayer, alignLayer, distanceLayer, dotsLayer].forEach(l => l?.remove());
  axisLayer = alignLayer = distanceLayer = dotsLayer = null;
}

export function resetMeasureTeardown() {
  teardown = false;
}
