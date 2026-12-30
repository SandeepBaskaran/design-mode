// ============================================================
// Design Mode — Content Script (thin layer)
// Handles DOM inspection, overlays, editing. NO panel UI.
// Communicates with Side Panel via browser.runtime messages.
// Phases 1-9 integrated + new: parent/child, undo/redo, dom tree, comments
// ============================================================

import '../platform/polyfill';
import { IS_SAFARI } from '../platform/target';
import { rebaseHiddenEffectValue } from './hidden-effects';
import { whenUserStylesPainted, withTemporaryUserStyles } from './user-styles';
import { validateImportPayload } from './import-validation';
import { captureImportDomRollback } from './import-transaction';
import { captureTrackerRollback, persistImportedSession, requestStopFeedback, syncAllChanges } from './change-tracker';
import { captureTokenRollback } from './root-var-store';
import { captureCommentPinsRollback } from './comments';
import { DEFAULT_WS_PORT, DATA_ATTR } from '@shared/constants';
import { getElementById, getOrAssignId, generateSelector, commentSelector, reserveIdsAtLeast } from './helpers';
import { setLayoutGuides as setLayoutGuidesOverlay, clearAllLayoutGuides, getLayoutGuidesFor } from './layout-guides';
import {
  inspectElementStates, buildForceStateCss, setPageStateForceCss,
  clearPageStateForceCss, clearForceStateClasses, pageStatesSummary, emptyInspectedStates,
} from './inspect-states';
import { setComputedLayoutOverlay, clearComputedLayoutOverlay } from './computed-layout-overlay';
import { showHover, hideHover, showSelect, hideSelect, destroyOverlays, resetOverlayTeardown } from './overlays';
import { enableInspect, disableInspect, isInspectActive, getSelectedElementId, hasExplicitSelection, setSelectedElementId, buildElementInfo, getComputedStylesBlock } from './inspector';
import type { ElementInfo } from './inspector';
import { initCustomCursor, applyBaseCursor, clearBaseCursor } from './custom-cursor';
import { getStyleChanges, getTextChanges, getDomChanges, clearAllChanges, applyStyleChange, applyWithCompanions, computeCompanions, applyTextChange, applyHtmlChange, applyAttributeChange, removeStyleChange, removeDomChange, removeTextChange, recordDomChange, connectToServer, disconnectFromServer, isConnected, isAgentConnected, getChangeReport, reorderChange, getAllChanges, replaySession, setOverridesEnabled, applyChangesPayload, setUnhandledMessageHandler, sendRelayResponse, setChangesStatus, syncCommentChange, syncCommentDeleted, stageAgentHandoff, getFeedbackSessionView, isLiveFeedbackSupported, stopFeedbackSessionFromUi, receiveCloudRelayMessage, applyCloudStreamStatus } from './change-tracker';
import { isSafeRichTextHref } from '../rich-text-preservation';
import { copyElement, pasteElement, duplicateElement, moveElement } from './html-editor';
import { shouldSuppressShortcut } from './shortcut-binding';
import { deleteElements, type DeleteCommand } from './delete-command';
import { beginMove, type MoveCommand } from './move-command';
import { previewOriginal, restoreOriginalPreview } from './original-preview';
import { routeStore, loadSession, setRouteClearedHandler, discardActiveChanges, getSiteChangeReport, getSiteRouteGroups as getStoredSiteRouteGroups, getActiveRouteUrl, getRouteGeneration, switchActiveRoute, clearSavedRoute, clearSavedSite } from './change-tracker';
import { importSiteChanges } from './site-import';
import { routeIdentity } from './route-storage';
import { canEditRoute, setRouteEditGuard } from './route-edit-guard';
import { exportMarkdown, exportGitHubIssueBody as exportEnhancedGitHubIssue } from './enhanced-export';
import { replaceRouteComments, clearRouteComments, clearSiteComments } from './comments';
import { captureElementScreenshot, captureRegionScreenshots, captureViewportScreenshotClean } from './screenshots';
import {
  detectScales, annotateDrift, findTokenUsages,
  getCustomPresets, saveCustomPreset, deleteCustomPreset, withPresetUsageCounts,
  type PresetKind,
} from './presets';
import { getTokenIndex, invalidateTokenIndex, authoredTokenValueFor } from './token-engine';
import { isViewportPageElement } from './viewport-page';
import { setTokenEdit, resetTokenEdit, clearAllTokenEdits, getTokenEdits, peekTokenEdit } from './root-var-store';
import { exportCSS, exportTailwind, exportSCSS, exportJSX, copyToClipboard, groupByStateSelector } from './export';
import { buildDomTree, isPageContentSealed } from './dom-tree';
import { updateComment, addComment, addRegionComment, getPageComments, deleteComment, hideAllPins as hideCommentPins, showAllPins as showCommentPins, setCommentResolved, setCommentPinOffset, persistPageComments, renderPageComments, restoreCommentPins } from './comments';
import { buildCloudSessionSummary, buildMcpItems } from './mcp-items';
import { startRegionDraw, cancelRegionDraw, clearPendingRegionBox, isRegionDrawActive, type Region } from './region-annotate';
import { getChangeComponentContexts } from './change-context';
// Source detection — kept; surfaced in the prompt + Design tab
import { getSourceLocation, getComponentHierarchy, openInVSCode } from './source-detection';
// Animation controls — kept (freeze/preview helpers)
import { isFrozen, toggleFreeze, unfreezeAnimations, getAnimationState } from './animation-controls';
// Multi-select — toggle mode, fan-out style edits to N elements at once
import {
  isMultiSelectActive, enableMultiSelect, disableMultiSelect,
  getSelectedIds as getMultiSelectIds, clearSelection as clearMultiSelect,
  setSelectedIds as setMultiSelectIds,
  refreshOverlays as refreshMultiSelectOverlays,
  toggleSelection as toggleMultiSelectMember,
  findMatchingElements,
} from './multi-select';
// Design/Layout mode — component palette + wireframe placement
import { getComponentsByCategory, placeComponent } from './design-mode';
// Measurement guides — axis lines, distance pills, resize handles
import { setResizeCommitHandler, setResizePreviewHandler, setMoveCommitHandler, setMovePreviewHandler, teardownMeasureGuides, resetMeasureTeardown, showResizeDots, repositionResizeDots, hideResizeDots } from './measure-guides';
// Keyboard shortcuts
import { enableShortcuts, disableShortcuts, registerShortcut, loadShortcuts, getShortcuts, triggerShortcut } from './keyboard-shortcuts';

// The bundle guard skips live re-injections before module side effects; this
// token also silences callbacks left behind by an invalidated extension context.
const dmInstanceToken = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
(window as unknown as { __dmActiveInstance?: string }).__dmActiveInstance = dmInstanceToken;
function dmIsActiveInstance(): boolean {
  return (window as unknown as { __dmActiveInstance?: string }).__dmActiveInstance === dmInstanceToken;
}

let on = false;
let activationGeneration = 0;
// Lets the cursor module repaint correctly on a live settings toggle
// without importing the inspector (which imports the cursor module).
initCustomCursor(isInspectActive);
// Region pending a comment — set when the user finishes drawing a freeform
// rectangle, consumed by ADD_REGION_COMMENT once they type the note.
let pendingRegion: Region | null = null;
// True for Design Mode's own injected pins/boxes so a region's centre-point
// hit-test resolves the underlying page element, not our overlay.
function isOverlayLike(el: HTMLElement): boolean {
  return !!el.closest('.dm-comment-pin,.dm-comment-region');
}
// Enter region draw mode; on release stash the region and tell the panel to
// open its comment composer (shared by the SP message and the shortcut).
function beginRegionDraw(fromShortcut = false) {
  if (!canEditRoute()) return;
  if (fromShortcut) notifyPanel('SHORTCUT_ACTION', { shortcut: 'region-comment', ok: true });
  clearPendingRegionBox(); // drop any leftover box from a prior, uncommitted draw
  startRegionDraw((region) => {
    if (region) { pendingRegion = region; notifyPanel('REGION_DRAWN', {}); }
    else { pendingRegion = null; notifyPanel('REGION_CANCELLED', {}); }
  });
}
// Heartbeat to background — fires every 4s while design-mode is active to
// confirm the side panel is still around. If background reports the panel
// closed (or the SW is asleep / context invalidated), we self-disable so
// the page never shows orphan overlays/pins after the panel went away.
let panelHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
function startPanelHeartbeat() {
  if (panelHeartbeatTimer) return;
  panelHeartbeatTimer = setInterval(async () => {
    if (!on) return;
    const generation = activationGeneration;
    // Bail when the extension has been reloaded / disabled — browser.runtime
    // is null in orphaned content scripts.
    if (!browser.runtime?.id) { disable(); return; }
    try {
      const r: { open?: boolean } | undefined = await browser.runtime.sendMessage({ type: 'IS_PANEL_OPEN' });
      if (generation === activationGeneration && (!r || r.open === false)) disable();
    } catch {
      // Ignore replies from the surface that preceded the current activation.
      if (generation === activationGeneration) disable();
    }
  }, 4000);
}
function stopPanelHeartbeat() {
  if (panelHeartbeatTimer) { clearInterval(panelHeartbeatTimer); panelHeartbeatTimer = null; }
}

// Undo/Redo stacks
// `state` carries the Motion state-variant suffix (':hover' etc.) so undo/redo
// re-apply to the same variant, not the base rule. `changeId` is retained for
// back-compat but no longer drives revert — style undo/redo now re-apply the
// recorded value through the change-tracker so the page and the Changes tab
// stay in lockstep (and the old "no changeId → no-op" gap disappears).
interface StyleUndoEntry { kind: "style"; elementId: string; property: string; oldValue: string; newValue: string; changeId?: string; state?: string; }
interface DomUndoEntry { kind: "dom"; action: string; elementId: string; html: string; parentId: string; nextSiblingId: string | null; oldText?: string; newText?: string; }
// `isHtml` distinguishes a rich-text (innerHTML) edit from a plain-text
// (textContent) one, so undo/redo restore with the matching DOM property —
// without it, old innerHTML was written into textContent and the tags showed.
interface TextUndoEntry { kind: "text"; elementId: string; oldText: string; newText: string; isHtml?: boolean; attributeName?: string; }
interface VisibilityUndoEntry { kind: "visibility"; elementId: string; wasHidden: boolean; oldDisplay: string; }
interface TokenUndoEntry { kind: "token"; cssVar: string; scopeSelector: string; oldValue: string; newValue: string; original: string; }
interface GestureUndoEntry { kind: "gesture"; entries: StyleUndoEntry[]; meta: { groupId: string; groupLabel: string }; }
type UndoEntry = GestureUndoEntry | StyleUndoEntry | DomUndoEntry | TextUndoEntry | VisibilityUndoEntry | TokenUndoEntry | DeleteCommand | MoveCommand;
const pageSessionStartedAt = Date.now();
const undoStack: UndoEntry[] = [];
const redoStack: UndoEntry[] = [];
let importInProgress = false;

function applyTokenUndoValue(cssVar: string, scopeSelector: string, value: string, original: string) {
  if (value === original) resetTokenEdit(cssVar, scopeSelector);
  else setTokenEdit(cssVar, value, scopeSelector);
  syncAllChanges();
}

function pushTokenUndo(entry: TokenUndoEntry) {
  const last = undoStack[undoStack.length - 1];
  if (last && last.kind === 'token' && last.cssVar === entry.cssVar && last.scopeSelector === entry.scopeSelector) {
    last.newValue = entry.newValue;
    if (last.oldValue === last.newValue) undoStack.pop();
    return;
  }
  if (entry.oldValue === entry.newValue) return;
  undoStack.push(entry);
  redoStack.length = 0;
}


// A corner resize is one history action even when both dimensions change.
setResizeCommitHandler((id, width, height, before) => {
  if (!canEditRoute()) return;
  const el = getElementById(id);
  if (!el) return;
  const meta = { groupId: `resize-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, groupLabel: 'Resize' };
  const entries: StyleUndoEntry[] = [];
  const beforeW = before.width, beforeH = before.height;
  if (width) applyWithCompanions(id, 'width', width, undefined, meta);
  const change = height ? applyWithCompanions(id, 'height', height, undefined, meta) : null;
  if (width) entries.push({ kind: 'style', elementId: id, property: 'width', oldValue: beforeW, newValue: width });
  if (height) entries.push({ kind: 'style', elementId: id, property: 'height', oldValue: beforeH, newValue: height, changeId: change?.id });
  if (entries.length) undoStack.push({ kind: 'gesture', entries, meta });
  redoStack.length = 0;
  const updated = getElementById(id);
  if (updated) onElementSelected(buildElementInfo(updated));
  getChangesPayload().then(p => notifyPanel('CHANGES_UPDATE', p)).catch(error => notifyPanel('COMMENT_ERROR', { error: String(error) }));
});

// Live (uncommitted) dimensions while a resize handle is dragged — the panel
// patches just its W/H fields so they tick along without a full reselect.
setResizePreviewHandler((id, width, height) => {
  notifyPanel('LIVE_RESIZE', { elementId: id, width, height });
});

// Body-drag commit: final left/top per element (and `position: relative` on
// any element that was promoted from `static`) lands here on mouseup. All
// entries share one groupId so the multi-select drag is one undo step in
// the Changes tab.
setMoveCommitHandler((entries) => {
  if (!canEditRoute()) return;
  if (!entries.length) return;
  const meta = { groupId: `move-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, groupLabel: 'Move' };
  const history: StyleUndoEntry[] = [];
  for (const entry of entries) {
    const el = getElementById(entry.id);
    if (!el) continue;
    const cs = window.getComputedStyle(el);
    const beforePos = cs.position;
    if (entry.promotedPosition) {
      applyWithCompanions(entry.id, 'position', entry.promotedPosition, undefined, meta);
      history.push({ kind: 'style', elementId: entry.id, property: 'position', oldValue: beforePos, newValue: entry.promotedPosition });
    }
    const beforeLeft = cs.left, beforeTop = cs.top;
    if (entry.left) {
      applyWithCompanions(entry.id, 'left', entry.left, undefined, meta);
      history.push({ kind: 'style', elementId: entry.id, property: 'left', oldValue: beforeLeft, newValue: entry.left });
    }
    if (entry.top) {
      const change = applyWithCompanions(entry.id, 'top', entry.top, undefined, meta);
      history.push({ kind: 'style', elementId: entry.id, property: 'top', oldValue: beforeTop, newValue: entry.top, changeId: change?.id });
    }
  }
  if (history.length) undoStack.push({ kind: 'gesture', entries: history, meta });
  redoStack.length = 0;
  const focusId = getSelectedElementId();
  const focusEl = focusId ? getElementById(focusId) : null;
  if (focusEl) onElementSelected(buildElementInfo(focusEl));
  getChangesPayload().then(p => notifyPanel('CHANGES_UPDATE', p)).catch(error => notifyPanel('COMMENT_ERROR', { error: String(error) }));
});

// Live (uncommitted) position while a body drag is in flight — the panel
// patches its X/Y fields (and Position select if the static-promotion just
// landed) so they tick along without a full reselect.
setMovePreviewHandler((id, left, top, promotedPosition) => {
  notifyPanel('LIVE_MOVE', { elementId: id, left, top, position: promotedPosition });
});

/* —— Helpers —— */

// Hover-capability watcher. Chrome's device toolbar and Firefox's Responsive
// Design Mode emulate touch, so the browser reports `(hover: none)` and stops
// firing the mouseover events our hover overlay relies on (tap→click still
// fires, which is why select survives but hover dies). We surface the state to
// the panel so it can guide the user; the query flips back the instant touch
// emulation is turned off, so the panel auto-restores. Evaluated here in the
// page context — the emulation applies to the tab, not the side panel.
const hoverMql = window.matchMedia('(hover: none)');
function isHoverAvailable(): boolean { return !hoverMql.matches; }
hoverMql.addEventListener('change', () => {
  try { browser.runtime.sendMessage({ type: 'HOVER_CAPABILITY_UPDATE', hoverAvailable: isHoverAvailable() }); } catch {}
});

function getFullState() {
  return {
    enabled: on,
    connected: isConnected(),
    agentConnected: isAgentConnected(),
    inspecting: isInspectActive(),
    hoverAvailable: isHoverAvailable(),
    frozen: isFrozen(),
    multiSelect: isMultiSelectActive(),
    multiSelectIds: getMultiSelectIds(),
    undoCount: undoStack.length,
    redoCount: redoStack.length,
  };
}

// Walks every tracked change and reverts it on the live DOM, returning
// the page to its pre-Design-Mode state — short of an actual reload.
// Both Clear All and Import call this before clearing arrays / applying
// a fresh payload, so a fresh import always starts from a clean slate.
//
// Importantly: this only mutates the page. It does NOT touch the
// in-memory change arrays or the override stylesheet — the caller is
// expected to follow up with `clearAllChanges()` (which empties both).
function revertAllPageMutations() {
  // 1. Text changes: restore each tracked element's earliest oldText so
  //    multiple overlapping edits collapse to the original.
  const firstTextOld = new Map<string, { elementId: string; oldText: string; isHtml?: boolean; attributeName?: string }>();
  for (const ch of getTextChanges()) {
    const key = `${ch.elementId}\0${ch.attributeName || 'content'}`;
    if (!firstTextOld.has(key)) firstTextOld.set(key, ch);
  }
  for (const [, ch] of firstTextOld) {
    const el = getElementById(ch.elementId);
    if (!el) continue;
    if (ch.attributeName) {
      if (ch.oldText) el.setAttribute(ch.attributeName, ch.oldText); else el.removeAttribute(ch.attributeName);
    } else if (ch.isHtml) el.innerHTML = ch.oldText;
    else el.textContent = ch.oldText;
  }

  // 2. DOM changes pass A: remove duplicates / inserts (we created
  //    them, we kill them).
  const moves = getDomChanges().filter(ch => ch.action === 'move' && ch.origin);
  for (const ch of getDomChanges()) {
    try {
      if (ch.action === 'duplicate' || ch.action === 'insert') {
        const el = getElementById(ch.elementId) || document.querySelector(ch.selector);
        if (el) el.remove();
      }
    } catch {}
  }

  // 3. DOM changes pass B: belt-and-braces. Force-remove any element
  //    bearing a data-dm-id that maps to a duplicate / insert change.
  //    Catches stragglers when getElementById returned a stale node from
  //    elementMap or the saved selector drifted (the duplicate moved
  //    after creation, so its position-based selector no longer matches
  //    the current location). Without this sweep, the bug surfaces as
  //    "Clear All didn't actually clear the duplicate."
  for (const ch of getDomChanges()) {
    if (ch.action !== 'duplicate' && ch.action !== 'insert') continue;
    document.querySelectorAll(`[data-dm-id="${ch.elementId}"]`).forEach(el => el.remove());
    // Class-based fallback — duplicates / pastes carry a `dm-clone-<id>`
    // marker class that survives even when the page (e.g. a React app)
    // strips the data-dm-id attribute on its next render.
    document.querySelectorAll(`.dm-clone-${ch.elementId}`).forEach(el => el.remove());
  }
  // Final cleanup: any orphan `.dm-clone` element on the page whose
  // owning change is gone too. Belt-and-braces × 2.
  document.querySelectorAll('.dm-clone').forEach(el => el.remove());

  // 4. DOM changes pass C: restore deletes in REVERSE chronological
  //    order. Reverse so that when the user deletes B then C from
  //    [A, B, C, D], the indices recorded at delete-time (B: 1, C: 1
  //    after B is gone) un-stack correctly: restoring C first puts
  //    [A, C, D], then restoring B puts [A, B, C, D].
  //
  //    Detection of "still in DOM" uses data-dm-id rather than the
  //    saved position-based selector. The old code checked the
  //    selector — but `body > div:nth-of-type(2)` matches WHATEVER
  //    sits at position 2, including a sibling that slid into the
  //    deleted element's place. The check then skipped the restore
  //    and the user saw "Clear All did nothing." data-dm-id is
  //    unique-per-element, so it actually answers the question.
  const deletes = getDomChanges().filter(ch => ch.action === 'delete' && ch.outerHTML);
  for (let i = deletes.length - 1; i >= 0; i--) {
    const ch = deletes[i];
    try {
      const stillThere = document.querySelector(`[data-dm-id="${ch.elementId}"]`);
      if (stillThere) continue;
      const temp = document.createElement('div');
      temp.innerHTML = ch.outerHTML!;
      const restored = temp.firstElementChild as HTMLElement | null;
      if (!restored) continue;
      // Restore at origin if we recorded it. Prefer parentId (data-dm-id
      // of the parent at record time) over parentSelector — selectors
      // with nth-of-type are fragile across reorders. Fall back to body
      // so the element doesn't vanish entirely on legacy entries.
      if (ch.origin) {
        let parent: HTMLElement | null = null;
        if ((ch.origin as any).parentId) {
          parent = document.querySelector(`[data-dm-id="${(ch.origin as any).parentId}"]`) as HTMLElement | null;
        }
        if (!parent) parent = document.querySelector(ch.origin.parentSelector) as HTMLElement | null;
        if (parent) {
          const idx = Math.min(ch.origin.index, parent.children.length);
          const before = parent.children[idx];
          if (before) parent.insertBefore(restored, before);
          else parent.appendChild(restored);
          continue;
        }
      }
      (document.body || document.documentElement).appendChild(restored);
    } catch {}
  }

  // 5. DOM changes pass D: relocate moved elements back to their origin.
  //    Skip when the source isn't currently attached — the duplicate-
  //    revert pass above might have just removed it, and getElementById
  //    would otherwise return the detached node from elementMap.
  for (const ch of moves) {
    try {
      const source = getElementById(ch.elementId) ||
        (ch.selector ? document.querySelector(ch.selector) : null) as HTMLElement | null;
      if (!source || !document.contains(source)) continue;
      // Prefer parentId for the same reason as the replay path —
      // selectors drift, data-dm-id is stable.
      let originParent: HTMLElement | null = null;
      if (ch.origin && (ch.origin as any).parentId) {
        originParent = document.querySelector(`[data-dm-id="${(ch.origin as any).parentId}"]`) as HTMLElement | null;
      }
      if (!originParent && ch.origin) {
        originParent = document.querySelector(ch.origin.parentSelector) as HTMLElement | null;
      }
      if (originParent && source !== originParent) {
        const idx = Math.min(ch.origin!.index, originParent.children.length);
        const before = originParent.children[idx];
        if (before && before !== source) originParent.insertBefore(source, before);
        else if (!before) originParent.appendChild(source);
      }
    } catch {}
  }

  // 6. Strip any stray inline styles older code paths might have written
  //    on tracked elements. Only touches elements that participated in
  //    some change — page-author inline styles are left alone.
  const touchedIds = new Set<string>();
  for (const c of getStyleChanges()) touchedIds.add(c.elementId);
  for (const c of getTextChanges()) touchedIds.add(c.elementId);
  for (const c of getDomChanges()) touchedIds.add(c.elementId);
  for (const id of touchedIds) {
    const el = getElementById(id);
    if (!el) continue;
    if (el.style.display === 'none' || el.style.display === '') el.style.removeProperty('display');
    el.style.removeProperty('animation');
    el.style.removeProperty('animation-name');
  }

  // 7. Clean leftover preview markers from any in-flight View Original.
  document.querySelectorAll('[data-dm-preview-restored="1"]').forEach(el => el.remove());
  document.querySelectorAll<HTMLElement>('[data-dm-preview-hidden="1"]').forEach(el => {
    el.style.display = el.dataset.dmPreviewPrevDisplay || '';
    delete el.dataset.dmPreviewPrevDisplay;
    el.removeAttribute('data-dm-preview-hidden');
  });
}

function buildChangesPayload(pageComments: Awaited<ReturnType<typeof getPageComments>>) {
  const matchCounts = new Map<string, number>();
  const decorated = getStyleChanges().map(c => {
    if (!matchCounts.has(c.elementId)) matchCounts.set(c.elementId, findMatchingElements(c.elementId).length);
    return { ...c, matchCount: matchCounts.get(c.elementId)! };
  });
  return { styleChanges: decorated, textChanges: getTextChanges(), domChanges: getDomChanges(), comments: pageComments, tokenChanges: getTokenEdits(), componentContexts: getChangeComponentContexts([...decorated, ...getTextChanges(), ...getDomChanges(), ...pageComments]) };
}

async function getChangesPayload(): Promise<any> {
  await ensureActiveRoute();
  const url = getActiveRouteUrl();
  const generation = getRouteGeneration();
  const routeGroups = await getSiteRouteGroups();
  const pageComments = routeGroups[0].comments;
  // Decorate style changes with the number of elements currently matching
  // their saved selector — drives the "applies to N elements" badge in the
  // panel's Changes tab so the user knows what a Zap-Apply will hit.
  const replayPending = pendingRouteReplay?.url === url;
  const decorated = replayPending ? routeGroups[0].styleChanges : buildChangesPayload(pageComments).styleChanges;
  const contextChanges = [...decorated, ...routeGroups[0].textChanges, ...routeGroups[0].domChanges, ...pageComments];
  const componentContexts = replayPending ? {} : getChangeComponentContexts(contextChanges);
  const elementIds = replayPending ? [] : [...new Set(contextChanges.map(c => c.elementId).filter(Boolean))];
  if (elementIds.length) {
    try {
      const pageContexts = await browser.runtime.sendMessage({ type: 'GET_CHANGE_COMPONENT_CONTEXTS', elementIds });
      for (const id of elementIds) {
        if (pageContexts?.[id]?.name || pageContexts?.[id]?.file) componentContexts[id] = pageContexts[id];
      }
    } catch { /* Source metadata is optional on restricted pages. */ }
  }
  if (url !== routeIdentity(location.href).url || generation !== getRouteGeneration()) return getChangesPayload();
  routeGroups[0].styleChanges = decorated;
  return {
    routeGroups,
    activeRouteKey: routeIdentity(url).routeKey,
    routeKey: routeIdentity(url).routeKey,
    url,
    pageUrl: url,
    styleChanges: decorated,
    routeEditingBlocked: !canEditRoute(),
    textChanges: routeGroups[0].textChanges,
    comments: pageComments,
    domChanges: routeGroups[0].domChanges,
    tokenChanges: getTokenEdits(),
    componentContexts,
  };
}

function resolveResourceBytes(src: string): number | undefined {
  try {
    const url = new URL(src, location.href);
    // Firefox's privileged timing can expose opaque cross-origin sizes; timing alone cannot prove CORS eligibility.
    if (url.origin !== location.origin) return undefined;
    const entries = performance.getEntriesByName(url.href) as PerformanceResourceTiming[];
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e.transferSize) return e.transferSize;
      if (e.encodedBodySize) return e.encodedBodySize;
      if (e.decodedBodySize) return e.decodedBodySize;
    }
  } catch {}
  return undefined;
}

// This content script's own tab id, fetched once from the background. Used to
// stamp panel broadcasts so each panel surface (side panel / floating window)
// only reacts to the tab it's bound to — otherwise a panel for tab B would
// pick up tab A's ELEMENT_SELECTED etc.
let selfTabId: number | null = null;
function refreshSelfTabId() {
  if (!browser.runtime?.id) return;
  browser.runtime.sendMessage({ type: 'GET_MY_TAB_ID' })
    .then((r) => { selfTabId = r?.tabId ?? null; })
    .catch(() => {});
}

function notifyPanel(type: string, payload?: any) {
  // browser.runtime.id goes undefined the moment the extension is reloaded
  // / disabled / removed while a content script is still alive on a page.
  // Calling sendMessage at that point throws "Extension context
  // invalidated". Guard so the orphan content script just no-ops.
  if (!browser.runtime?.id) return;
  try {
    browser.runtime.sendMessage({ type, ...payload, _dmTab: selfTabId });
  } catch {}
}

window.addEventListener('dm-styles-painted', () => {
  if (!on || !dmIsActiveInstance()) return;
  const id = getSelectedElementId();
  const el = id && getElementById(id);
  if (el) onElementSelected(buildElementInfo(el));
});

function selectAndNotify(el: HTMLElement) {
  const info = buildElementInfo(el);
  setSelectedElementId(info.id);
  if (isInspectActive()) {
    showSelect(el);
    showResizeDots(el);
  }
  onElementSelected(info);
  return info;
}

function onElementSelected(info: ElementInfo) {
  if (!canEditRoute()) return;
  const el = getElementById(info.id);
  const extra: any = {};
  if (el) {
    try {
      const source = getSourceLocation(el);
      if (source) {
        extra.sourceLocation = source;
        extra.componentHierarchy = getComponentHierarchy(el).map(c => c.name);
      }
    } catch {}
  }
  clearForceStateClasses();
  let pageStates = pageStatesSummary(emptyInspectedStates());
  if (el) {
    try {
      const inspected = inspectElementStates(el);
      pageStates = pageStatesSummary(inspected);
      setPageStateForceCss(buildForceStateCss(info.id, inspected));
    } catch {
      clearPageStateForceCss();
    }
  } else {
    clearPageStateForceCss();
  }
  notifyPanel('ELEMENT_SELECTED', {
    payload: {
      ...info,
      ...extra,
      element: undefined,
      imgSrc: el?.tagName === 'IMG' ? (el as HTMLImageElement).src : undefined,
      textContent: el?.textContent?.trim()?.slice(0, 500) || undefined,
      hasChildElements: el ? el.children.length > 0 : false,
      layoutGuides: getLayoutGuidesFor(info.id),
      pageStates,
    },
  });
}

/* —— Enable / Disable —— */

// Single clear path for the panel's Clear All and the agent's clear_changes
// (both transports). Reverts every page mutation, deletes comment pins,
// clears the trackers, and resets the undo stacks.
async function performFullClear(site = false) {
  const url = getActiveRouteUrl();
  await (site ? clearSiteComments(url) : clearRouteComments(url));
  if (url !== getActiveRouteUrl() || url !== routeIdentity(location.href).url) throw new Error('Page route changed during clear');
  await (site ? clearSavedSite() : clearSavedRoute(routeIdentity(url).routeKey));
  if (url !== getActiveRouteUrl() || url !== routeIdentity(location.href).url) throw new Error('Page route changed during clear');
  cancelRouteReplay?.();
  pendingRouteReplay = null;
  // Make sure the override stylesheet is enabled before we clear it,
  // otherwise the page would still be showing `disabled` overrides.
  setOverridesEnabled(true);
  restoreOriginalPreview();

  revertAllPageMutations();

  clearAllChanges();
  hideCommentPins();
  clearAllTokenEdits();
  clearAllLayoutGuides();
  undoStack.length = 0;
  redoStack.length = 0;
  syncAllChanges();
}

async function performSiteClear() {
  await performFullClear(true);
}

let routeTransition: Promise<void> = Promise.resolve();
let navigationEpoch = 0;
type SavedRouteChanges = NonNullable<Awaited<ReturnType<typeof loadSession>>>;
let pendingRouteReplay: { url: string; generation: number; saved: SavedRouteChanges | null } | null = null;
let cancelRouteReplay: (() => void) | null = null;
let routeDomReady = true;
setRouteEditGuard(() => routeDomReady && routeIdentity(location.href).url === getActiveRouteUrl());

function resumeRouteEditing() {
  routeDomReady = true;
  if (!on) return;
  resetMeasureTeardown();
  enableInspect((i: ElementInfo) => onElementSelected(i));
  enableShortcuts();
}

async function getSiteRouteGroups() {
  const groups = await getStoredSiteRouteGroups();
  if (pendingRouteReplay && pendingRouteReplay.generation !== getRouteGeneration()) {
    cancelRouteReplay?.();
    pendingRouteReplay = null;
  }
  if (pendingRouteReplay?.url === groups[0]?.url && pendingRouteReplay.saved) {
    Object.assign(groups[0], pendingRouteReplay.saved);
  }
  return groups;
}

function routeTargetsAreFresh(saved: SavedRouteChanges, outgoing: WeakSet<Element>): boolean {
  const changes = [...saved.styleChanges, ...saved.textChanges, ...saved.domChanges];
  const ids = new Set(changes.map(c => c.elementId));
  for (const c of saved.domChanges) if (c.destination?.parentId) ids.add(c.destination.parentId);
  for (const el of document.querySelectorAll('[data-dm-id]')) {
    if (ids.has(el.getAttribute('data-dm-id') || '') && outgoing.has(el)) return false;
  }
  const selectors = [...saved.styleChanges, ...saved.textChanges].map(c => c.selector);
  for (const c of saved.domChanges) {
    if (c.action !== 'insert' && c.action !== 'duplicate') selectors.push(c.selector);
    if (c.destination) selectors.push(c.destination.parentSelector);
    else if (c.action === 'insert' || c.action === 'duplicate') return false;
  }
  // A quiet page or unrelated mutation is not evidence of a router commit.
  return selectors.length > 0 && selectors.every(selector => {
    try {
      const targets = Array.from(document.querySelectorAll(selector));
      return targets.length > 0 && targets.every(el => !outgoing.has(el));
    } catch { return false; }
  });
}

function ensureActiveRoute(): Promise<void> {
  if (routeIdentity(location.href).url === getActiveRouteUrl()) return routeTransition;
  const outgoing = new WeakSet<Element>(document.querySelectorAll('*'));
  if (!switchActiveRoute()) return routeTransition;
  routeDomReady = false;
  disableInspect();
  disableMultiSelect();
  disableShortcuts();
  teardownMeasureGuides();
  cancelRegionDraw();
  for (const el of document.querySelectorAll('*')) outgoing.add(el);
  cancelRouteReplay?.();
  navigationEpoch += 1;
  hideCommentPins();
  clearSelectionToHover();
  clearAllTokenEdits();
  clearAllLayoutGuides();
  undoStack.length = 0;
  redoStack.length = 0;
  if ((window as any).__dmPreviewSaved) delete (window as any).__dmPreviewSaved;
  const url = getActiveRouteUrl();
  const generation = getRouteGeneration();
  const pending = { url, generation, saved: null as SavedRouteChanges | null };
  pendingRouteReplay = pending;
  let stopped = false;
  const stop = () => {
    stopped = true;
    observer.disconnect();
    clearTimeout(timeout);
    if (cancelRouteReplay === stop) cancelRouteReplay = null;
  };
  const attempt = () => {
    if (stopped) return;
    if (!dmIsActiveInstance() || url !== routeIdentity(location.href).url || generation !== getRouteGeneration()) {
      stop();
      if (pendingRouteReplay === pending) pendingRouteReplay = null;
      return;
    }
    if (!pending.saved) return;
    const hasEdits = pending.saved.styleChanges.length || pending.saved.textChanges.length || pending.saved.domChanges.length;
    const fresh = hasEdits ? routeTargetsAreFresh(pending.saved, outgoing)
      : Array.from(document.body?.querySelectorAll('*') || []).some(el => !outgoing.has(el) && !el.closest('[id^="dm-"]'));
    if (!fresh) return;
    stop();
    // No await between checking node identities and the destructive replay.
    resumeRouteEditing();
    applyChangesPayload(pending.saved);
    pendingRouteReplay = null;
    if (on) void restoreCommentPins();
    void getChangesPayload().then(payload => notifyPanel('CHANGES_UPDATE', payload)).catch(error => notifyPanel('COMMENT_ERROR', { error: String(error) }));
  };
  const observer = new MutationObserver(attempt);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  // Timeout abandons replay; if the destination route had no saved edits and
  // mutated DOM in place, restore live inspection so SPA navigations don't
  // stay locked until tab reload.
  const timeout = setTimeout(() => {
    stop();
    const hasEdits = !!(pending.saved && (pending.saved.styleChanges.length || pending.saved.textChanges.length || pending.saved.domChanges.length));
    if (!hasEdits && dmIsActiveInstance() && url === routeIdentity(location.href).url && generation === getRouteGeneration()) {
      if (pendingRouteReplay === pending) pendingRouteReplay = null;
      resumeRouteEditing();
      notifyPanel('STATE_UPDATE', getFullState());
    }
  }, 30_000);
  cancelRouteReplay = stop;
  routeTransition = (async () => {
    pending.saved = await loadSession() || { styleChanges: [], textChanges: [], domChanges: [] };
    attempt();
  })();
  return routeTransition;
}

function checkRouteNavigation() {
  if (!dmIsActiveInstance() || routeIdentity(location.href).url === getActiveRouteUrl()) return;
  void ensureActiveRoute().then(async () => {
    notifyPanel('CHANGES_UPDATE', await getChangesPayload());
    notifyPanel('STATE_UPDATE', getFullState());
  }).catch(() => {});
}
setRouteClearedHandler(() => {
  if (!dmIsActiveInstance()) return;
  cancelRouteReplay?.();
  pendingRouteReplay = null;
  if (routeIdentity(location.href).url === getActiveRouteUrl()) revertAllPageMutations();
  discardActiveChanges();
  hideCommentPins();
  undoStack.length = 0;
  redoStack.length = 0;
  void getChangesPayload().then(payload => notifyPanel('CHANGES_UPDATE', payload)).catch(() => {});
});
window.addEventListener('popstate', checkRouteNavigation);
window.addEventListener('hashchange', checkRouteNavigation);
(window as any).navigation?.addEventListener('currententrychange', checkRouteNavigation);
// pushState in a page's main world cannot be monkey-patched from an isolated content script.
setInterval(checkRouteNavigation, 100);

// Cloud-tools dispatcher. Mirrors the local server's MCP handlers but runs
// here in the content script because cloud has no server-side state — we
// answer queries straight from the live page.
function dispatchCloudMessage(msg: any) {
  if (!canEditRoute() && !/^(CLOUD_)?(GET_|EXPORT_|CLEAR_)/.test(msg?.type || '')) {
    if (msg?.requestId) sendRelayResponse(msg.requestId, { ok: false, errorCode: 'route_reload_required', error: 'Reload the destination route before editing' });
    return;
  }
  // Status round-trip. Arrives with a requestId from the cloud relay
  // (CLOUD_SET_CHANGE_STATUS) or fire-and-forget from the local server
  // (SET_CHANGE_STATUS) — handle both before the requestId guard.
  if (msg?.type === 'SET_CHANGE_STATUS' || msg?.type === 'CLOUD_SET_CHANGE_STATUS') {
    (async () => {
      const status = msg.payload?.status;
      if (status !== 'todo' && status !== 'in_progress' && status !== 'resolved') {
        if (msg.requestId) sendRelayResponse(msg.requestId, { errorCode: 'invalid_status', error: 'invalid status' });
        return;
      }
      const ids: string[] | undefined = Array.isArray(msg.payload?.ids) ? msg.payload.ids : undefined;
      const pageComments = await getPageComments();
      let count = 0;
      for (const c of pageComments) {
        if (!ids || ids.includes(c.id)) { await setCommentResolved(c.id, status === 'resolved'); count++; }
      }
      count += setChangesStatus(status, ids);
      notifyPanel('CHANGES_UPDATE', await getChangesPayload());
      if (msg.requestId) sendRelayResponse(msg.requestId, { ok: true, count });
    })().catch(error => {
      const msgText = String(error);
      const errorCode = /receiving end does not exist|could not establish connection/i.test(msgText)
        ? 'no_content_script'
        : 'extension_storage_error';
      const response = { ok: false, errorCode, error: msgText };
      if (msg.requestId) sendRelayResponse(msg.requestId, response);
      else notifyPanel('COMMENT_ERROR', response);
    });
    return;
  }
  if (!msg?.requestId) return;
  switch (msg.type) {
    case 'CLOUD_GET_CHANGES':
      void ensureActiveRoute().then(() => getSiteChangeReport()).then(report => {
        sendRelayResponse(msg.requestId, { ...report, items: buildMcpItems(report) });
      }).catch(error => sendRelayResponse(msg.requestId, { ok: false, error: String(error) }));
      return;
    case 'CLOUD_APPLY_CHANGES': {
      // Same shape as the local APPLY_CHANGES but the cloud expects an
      // ack for the agent's tool call. Apply via the managed-stylesheet
      // path so changes show up in the Changes tab and survive reloads.
      const items: Array<{ elementId: string; styles: Record<string, string> }> =
        Array.isArray(msg.payload?.changes) ? msg.payload.changes : [];
      let totalProps = 0, totalEls = 0;
      for (const ch of items) {
        if (!ch?.elementId || !ch.styles) continue;
        for (const [prop, val] of Object.entries(ch.styles)) {
          applyStyleChange(ch.elementId, prop, val as string);
          totalProps++;
        }
        totalEls++;
      }
      sendRelayResponse(msg.requestId, { ok: true, totalProps, totalEls });
      return;
    }
    // Agent-initiated clear — local (CLEAR_CHANGES) and cloud
    // (CLOUD_CLEAR_CHANGES) either clear everything (`performSiteClear`) or,
    // when `payload.ids` is provided, revert and remove only those change/comment IDs.
    case 'CLEAR_CHANGES':
    case 'CLOUD_CLEAR_CHANGES':
      (async () => {
        const ids = Array.isArray(msg.payload?.ids)
          ? msg.payload.ids.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
          : [];
        if (ids.length > 0) {
          let count = 0;
          for (const id of ids) {
            if (await removeSingleChangeById(id)) count++;
          }
          try { notifyPanel('CHANGES_UPDATE', await getChangesPayload()); } catch { /* panel closed */ }
          sendRelayResponse(msg.requestId, { ok: true, count });
          return;
        }
        await performSiteClear();
        try { notifyPanel('CHANGES_UPDATE', await getChangesPayload()); } catch { /* panel closed */ }
        sendRelayResponse(msg.requestId, { ok: true });
      })().catch(error => {
        const response = { ok: false, error: String(error) };
        if (msg.requestId) sendRelayResponse(msg.requestId, response);
        else notifyPanel('COMMENT_ERROR', response);
      });
      return;
    case 'CLOUD_GET_SESSION_SUMMARY':
      (async () => {
        const totalComments = (await getPageComments()).length;
        sendRelayResponse(msg.requestId, buildCloudSessionSummary({
          pageUrl: location.href,
          pageTitle: document.title,
          startedAt: pageSessionStartedAt,
          lastActivity: Date.now(),
          totalStyleChanges: getStyleChanges().length,
          totalTextChanges: getTextChanges().length,
          totalDomChanges: getDomChanges().length,
          totalComments,
          pendingHandoff: (getChangeReport() as { handoff?: object }).handoff ?? null,
        }));
      })().catch(error => {
        const response = { ok: false, error: String(error) };
        if (msg.requestId) sendRelayResponse(msg.requestId, response);
        else notifyPanel('COMMENT_ERROR', response);
      });
      return;
    case 'CLOUD_EXPORT_CHANGES':
      void renderSiteExportText(msg.payload?.format || 'css').then(text => sendRelayResponse(msg.requestId, { text }), error => sendRelayResponse(msg.requestId, { error: String(error) }));
      return;
    // Agent marks a comment resolved/open. Local (MARK_COMMENT_RESOLVED) and
    // cloud (CLOUD_MARK_COMMENT_RESOLVED) converge on the same UI-driven path,
    // so the pin recolours and the Changes tab updates exactly as if the user
    // had clicked Resolve. Sync the new state back so the server's view agrees.
    case 'MARK_COMMENT_RESOLVED':
    case 'CLOUD_MARK_COMMENT_RESOLVED': {
      const commentId = msg.payload?.commentId;
      const resolved = msg.payload?.resolved !== false;
      if (typeof commentId !== 'string' || !commentId.trim()) {
        sendRelayResponse(msg.requestId, { ok: false, errorCode: 'invalid_args', error: 'commentId is required' });
        return;
      }
      setCommentResolved(commentId, resolved).then(async c => {
        if (!c) {
          sendRelayResponse(msg.requestId, { ok: false, errorCode: 'comment_not_found', error: `No comment found with id ${commentId}` });
          return;
        }
        try {
          void showCommentPins();
          syncCommentChange(c);
          notifyPanel('CHANGES_UPDATE', await getChangesPayload());
        } catch { /* comment resolve state is already persisted */ }
        sendRelayResponse(msg.requestId, { ok: true });
      }).catch(error => {
        const msgText = String(error);
        const errorCode = /receiving end does not exist|could not establish connection/i.test(msgText)
          ? 'no_content_script'
          : 'extension_storage_error';
        sendRelayResponse(msg.requestId, { ok: false, errorCode, error: msgText });
      });
      return;
    }
  }
}

// Lightweight format renderers — kept here so the content script doesn't
// have to ship the local server's full export module. Only the four
// formats the agent can request via export_changes.
function renderStoredRouteMarkdown(group: Awaited<ReturnType<typeof getStoredSiteRouteGroups>>[number]): string {
  const lines = [`## Route: ${group.url}`, ''];
  const responsive = (c: { breakpoint?: string; viewportWidth?: number }) =>
    c.breakpoint || c.viewportWidth !== undefined
      ? ` _(${c.breakpoint || 'unspecified breakpoint'}${c.viewportWidth !== undefined ? ` · ${c.viewportWidth}px` : ''})_` : '';
  const position = (loc: { parentSelector: string; index: number }) => `${loc.parentSelector}[${loc.index}]`;
  const entries = [
    ...group.styleChanges.map(c => ({ c, line: `- ${c.selector}: ${c.property} ${c.oldValue} → ${c.newValue}${c.state ? ` (${c.state})` : ''}` })),
    ...group.textChanges.map(c => ({ c, line: `- ${c.selector} ${c.attributeName || (c.isHtml ? 'HTML' : 'text')}: ${JSON.stringify(c.oldText)} → ${JSON.stringify(c.newText)}` })),
    ...group.domChanges.map(c => ({ c, line: `- ${c.selector} ${c.action}${c.origin ? ` from ${position(c.origin)}` : ''}${c.destination ? ` → ${position(c.destination)}` : ''}${c.origin || c.destination ? ' (parent[child-index])' : ''}` })),
  ].sort((a, b) => a.c.timestamp - b.c.timestamp);
  if (entries.length) {
    lines.push('### Changes');
    for (const { c, line } of entries) lines.push(line + responsive(c));
  }
  if (group.comments.length) {
    lines.push('', '### Comments');
    for (const c of group.comments) {
      const region = c.region;
      lines.push(region
        ? `- region note, ${Math.round(region.w)}×${Math.round(region.h)} at x ${Math.round(region.x)}, y ${Math.round(region.y)}: ${c.text.trim()}`
        : `- note on ${c.selector}: ${c.text.trim()}`);
    }
  }
  // Retain all persisted context without resolving another route's selectors.
  const stored = JSON.stringify({ styleChanges: group.styleChanges, textChanges: group.textChanges, domChanges: group.domChanges, comments: group.comments }, null, 2);
  const fence = '`'.repeat(Math.max(3, ...Array.from(stored.matchAll(/`+/g), match => match[0].length + 1)));
  lines.push('', '### Saved change details', `${fence}json`, stored, fence);
  return lines.join('\n');
}

async function renderSiteExportText(format: string): Promise<string> {
  const groups = await getSiteRouteGroups();
  const jsxCounter = format === 'jsx'
    ? { index: 0, totalObjects: groups.reduce((n, g) => n + groupByStateSelector(g.styleChanges).filter(s => !s.state).length, 0) }
    : undefined;
  return groups.map((group, index) => {
    if (['css', 'tailwind', 'scss', 'jsx'].includes(format)) {
      if (format === 'jsx') {
        return `/* Route: ${group.url.replace(/\*\//g, '* /')} */\n${exportJSX(group.styleChanges, jsxCounter)}`;
      }
      const render = format === 'tailwind' ? exportTailwind : format === 'scss' ? exportSCSS : exportCSS;
      return `/* Route: ${group.url.replace(/\*\//g, '* /')} */\n${render(group.styleChanges)}`;
    }
    if (index === 0 && !pendingRouteReplay) return `## Route: ${group.url}\n\n` + (format === 'enhanced-github' ? exportEnhancedGitHubIssue() : exportMarkdown(group.comments));
    return renderStoredRouteMarkdown(group);
  }).join('\n\n');
}

setUnhandledMessageHandler(msg => {
  const ready = ensureActiveRoute();
  const url = getActiveRouteUrl();
  const epoch = navigationEpoch;
  void ready.then(() => {
    if (msg.type === 'CLOUD_APPLY_CHANGES' && (typeof msg.payload?.routeKey !== 'string' || !msg.payload.routeKey.trim())) {
      if (msg.requestId) sendRelayResponse(msg.requestId, { error: 'routeKey from get_changes is required' });
      return;
    }
    const requestedUrl = msg.payload?.routeKey || msg.payload?.pageUrl;
    if (epoch !== navigationEpoch || url !== routeIdentity(location.href).url || (requestedUrl && routeIdentity(requestedUrl).url !== url)) {
      if (msg.requestId) sendRelayResponse(msg.requestId, { errorCode: 'route_not_ready', error: 'Navigate to the requested route first' });
      return;
    }
    dispatchCloudMessage(msg);
  }).catch(error => { if (msg.requestId) sendRelayResponse(msg.requestId, { error: String(error) }); });
});

async function openConfiguredTransport(isCurrent = () => on && dmIsActiveInstance(), automatic = false) {
  try {
    const conf = await browser.storage.local.get(['dm-mcp-mode', 'dm-mcp-port', 'dm-mcp-cloud-token', 'dm-mcp-cloud-url', 'dm-mcp-auto-connect']);
    if (!isCurrent()) return;
    if (automatic && conf['dm-mcp-auto-connect'] === false) return;
    const mode = (conf['dm-mcp-mode'] as 'local' | 'cloud' | 'self-hosted' | undefined) || 'cloud';
    if (mode === 'local') {
      const port = typeof conf['dm-mcp-port'] === 'number' ? conf['dm-mcp-port'] : DEFAULT_WS_PORT;
      connectToServer({ mode: 'local', port });
      return;
    }
    const cloudToken = conf['dm-mcp-cloud-token'];
    const cloudUrl = conf['dm-mcp-cloud-url'] || (mode === 'cloud' ? 'https://mcp.designmode.app' : '');
    // No token yet (user picked Cloud mode but hasn't registered) — leave
    // every transport closed instead of dialing localhost. The MCP status
    // dot stays "offline" and the panel's tooltip points the user to
    // the MCP page → Connect to Cloud.
    if (typeof cloudToken !== 'string' || !cloudToken || typeof cloudUrl !== 'string' || !cloudUrl) { disconnectFromServer(); return; }
    connectToServer({ mode, cloudToken, cloudUrl, useBackgroundRelay: !IS_SAFARI });
  } catch {
    // An unreadable preference is not consent to dial a different transport.
    if (isCurrent()) disconnectFromServer();
  }
}

function enable() {
  if (on) return;
  on = true;
  const generation = ++activationGeneration;
  const isCurrent = () => on && generation === activationGeneration && dmIsActiveInstance();
  document.addEventListener('keydown', onHistoryKeyDown, true);
  refreshSelfTabId();
  resetOverlayTeardown();
  resetMeasureTeardown();
  applyBaseCursor();
  void restoreCommentPins(isCurrent).then(() => {
    if (isCurrent()) notifyPanel('STATE_UPDATE', getFullState());
  }).catch(() => {});
  startPanelHeartbeat();     // detect a panel-close that the message chain missed
  void openConfiguredTransport(isCurrent, true);
  enableInspect((i: ElementInfo) => onElementSelected(i));
  loadShortcuts().then(() => {
    if (!isCurrent()) return;
    enableShortcuts();
    registerAllShortcuts();
  }).catch(() => {});
  // Replay any changes saved in this session for this URL — survives reloads
  // and back/forward navigation. Always notify so the side panel resets
  // its state to match the new page (even if it's empty).
  (pendingRouteReplay ? routeTransition : replaySession(isCurrent)).then(() => getChangesPayload()).then(payload => {
    if (isCurrent()) notifyPanel('CHANGES_UPDATE', payload);
  }).catch(error => {
    if (isCurrent()) notifyPanel('COMMENT_ERROR', { error: String(error) });
  });
  setTimeout(() => { if (isCurrent()) notifyPanel('STATE_UPDATE', getFullState()); }, 1000);
}

function disable() {
  if (!on) return;
  on = false;
  activationGeneration++;
  document.removeEventListener('keydown', onHistoryKeyDown, true);
  restoreOriginalPreview();
  stopPanelHeartbeat();
  // Order matters: kill the input handlers BEFORE removing the overlays so
  // an in-flight mouseover can't repaint the hover layer after we tear it
  // down. disableInspect already removes the listeners and resets the
  // crosshair cursor; disableMultiSelect tears down its own outline overlays.
  disableInspect();
  disableMultiSelect();
  destroyOverlays();
  teardownMeasureGuides();
  hideCommentPins();
  // Region annotation cleanup — hideCommentPins only clears COMMITTED region
  // boxes; a box drawn but not yet committed lives in region-annotate's own
  // state, and an in-flight drag has its overlay. Tear both down so no dashed
  // box lingers on the page after the panel closes.
  clearPendingRegionBox();
  cancelRegionDraw();
  if (isFrozen()) unfreezeAnimations();
  disconnectFromServer();
  disableShortcuts();
  setSelectedElementId(null);
  // Final sweep — if any other module attached an overlay-like element, this
  // catches the strays so the page goes back to a pristine state the moment
  // the panel closes.
  document.querySelectorAll('#dm-hover, #dm-select, #dm-dim-label, #dm-axis-guides, #dm-distance, #dm-resize-dots, #dm-toolbar, #dm-computed-layout, .dm-multi-overlay, .dm-comment-pin, .dm-comment-region').forEach(el => el.remove());
  clearForceStateClasses();
  clearPageStateForceCss();
  clearComputedLayoutOverlay();
  clearBaseCursor();
  notifyPanel('STATE_UPDATE', getFullState());
}

// Clear the current single selection and return to hover mode — inspect stays
// ON so the page keeps highlighting on hover (this is the Figma-like "Esc =
// deselect back to hover", NOT "Esc = turn inspection off"). Used by the
// Escape shortcut (page focus) and the DESELECT message (panel focus). Notifies
// the panel so its Design tab drops back to the hovering/page state too.
function clearSelectionToHover() {
  if (!getSelectedElementId()) return;
  hideSelect();
  hideResizeDots();
  clearForceStateClasses();
  clearPageStateForceCss();
  clearComputedLayoutOverlay();
  setSelectedElementId(null);
  notifyPanel('ELEMENT_DESELECTED', {});
}

function runHistoryAction(type: 'UNDO' | 'REDO', fromShortcut = false): boolean {
  if (!(type === 'REDO' ? redoStack : undoStack).length) return false;
  handleContentMessage({ type }, {}, response => {
    notifyPanel('CHANGES_UPDATE', response);
    notifyPanel('STATE_UPDATE', getFullState());
    if (fromShortcut) {
      notifyPanel('SHORTCUT_ACTION', {
        shortcut: type === 'UNDO' ? 'undo' : 'redo',
        ok: response?.ok !== false && !response?.error,
        ...(response?.error ? { error: response.error } : {}),
      });
    }
  });
  return true;
}

function onHistoryKeyDown(event: KeyboardEvent) {
  if (!on || !dmIsActiveInstance() || shouldSuppressShortcut(event) || event.isComposing || event.altKey) return;
  if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.key.toLowerCase() !== 'y') return;
  if (!redoStack.length) return;
  event.preventDefault();
  event.stopPropagation();
  runHistoryAction('REDO', true);
}

function selectParentElement(): ElementInfo | null {
  const sid = getSelectedElementId();
  const current = sid ? getElementById(sid) : null;
  if (!current?.parentElement || current.parentElement === document.documentElement || current.parentElement === document.body.parentElement) return null;
  return selectAndNotify(current.parentElement);
}

function selectChildElement(): ElementInfo | null {
  const sid = getSelectedElementId();
  const current = sid ? getElementById(sid) : null;
  const firstChild = current?.children?.[0] as HTMLElement | undefined;
  return firstChild ? selectAndNotify(firstChild) : null;
}

function duplicateSelectedElement(sid: string): any {
  const nid = duplicateElement(sid);
  if (!nid) return null;
  const dupEl = getElementById(nid);
  if (!dupEl) return null;
  if (isInspectActive()) {
    showSelect(dupEl);
    showResizeDots(dupEl);
  }
  const newInfo = buildElementInfo(dupEl);
  setSelectedElementId(nid);
  const dupParentId = dupEl.parentElement ? getOrAssignId(dupEl.parentElement as HTMLElement) : '';
  const dupNextId = dupEl.nextElementSibling ? getOrAssignId(dupEl.nextElementSibling as HTMLElement) : null;
  undoStack.push({ kind: 'dom', action: 'duplicate', elementId: nid, html: dupEl.outerHTML, parentId: dupParentId, nextSiblingId: dupNextId });
  redoStack.length = 0;
  return newInfo;
}

function toggleElementVisibility(elementId: string) {
  const el = getElementById(elementId);
  if (!el) return false;
  const ours = getStyleChanges().find(c => c.elementId === elementId && c.property === 'display');
  const computedHidden = window.getComputedStyle(el).display === 'none';
  undoStack.push({ kind: 'visibility', elementId, wasHidden: computedHidden, oldDisplay: '' });
  redoStack.length = 0;
  if (ours && ours.newValue === 'none') {
    applyStyleChange(elementId, 'display', '');
  } else if (computedHidden) {
    applyStyleChange(elementId, 'display', 'revert', undefined, {
      groupKind: 'visibility', groupLabel: 'Shown',
    });
  } else {
    applyStyleChange(elementId, 'display', 'none', undefined, {
      groupKind: 'visibility', groupLabel: 'Hidden',
    });
  }
  return true;
}

function deleteSelectedElements(ids: string[], fromShortcut = false) {
  restoreOriginalPreview();
  const command = deleteElements(ids);
  if (!command) return;
  undoStack.push(command);
  redoStack.length = 0;
  clearSelectionToHover();
  if (isMultiSelectActive()) disableMultiSelect();
  notifyPanel('STATE_UPDATE', getFullState());
  getChangesPayload().then(p => notifyPanel('CHANGES_UPDATE', {
    ...p, undoCount: undoStack.length, redoCount: redoStack.length,
  })).catch(() => {});
  if (fromShortcut) notifyPanel('SHORTCUT_ACTION', { shortcut: 'delete-element', ok: true });
}

function registerAllShortcuts() {
  registerShortcut('toggle-inspect', () => {
    if (isInspectActive()) disableInspect();
    else enableInspect((i: ElementInfo) => onElementSelected(i));
    notifyPanel('STATE_UPDATE', getFullState());
    notifyPanel('SHORTCUT_ACTION', { shortcut: 'toggle-inspect', ok: true });
  });
  registerShortcut('freeze-animations', () => {
    toggleFreeze();
    notifyPanel('STATE_UPDATE', getFullState());
    notifyPanel('ANIMATION_STATE', { payload: getAnimationState() });
    notifyPanel('SHORTCUT_ACTION', { shortcut: 'freeze-animations', ok: true });
  });
  registerShortcut('deselect', () => {
    if (isRegionDrawActive() || pendingRegion) {
      cancelRegionDraw();
      clearPendingRegionBox();
      pendingRegion = null;
      notifyPanel('REGION_CANCELLED', {});
      return;
    }
    const hadSelection = isMultiSelectActive() || hasExplicitSelection();
    if (isMultiSelectActive()) disableMultiSelect();
    else clearSelectionToHover();
    notifyPanel('STATE_UPDATE', getFullState());
    if (hadSelection) notifyPanel('SHORTCUT_ACTION', { shortcut: 'deselect', ok: true });
  });
  registerShortcut('screenshot', () => {
    notifyPanel('REQUEST_SCREENSHOT', {});
  });
  if (!IS_SAFARI) {
    registerShortcut('toggle-design-mode', () => {
      notifyPanel('CLOSE_PANEL', { fromShortcut: true });
    });
  }
  registerShortcut('undo', () => {
    runHistoryAction('UNDO', true);
  });
  registerShortcut('redo', () => {
    runHistoryAction('REDO', true);
  });
  registerShortcut('delete-element', () => {
    if (isRegionDrawActive()) return;
    const ids = isMultiSelectActive()
      ? getMultiSelectIds()
      : (hasExplicitSelection() && getSelectedElementId() ? [getSelectedElementId()!] : []);
    if (ids.length > 0) deleteSelectedElements(ids, true);
  });
  registerShortcut('duplicate-element', () => {
    const sid = getSelectedElementId();
    if (!sid || !hasExplicitSelection()) return;
    const info = duplicateSelectedElement(sid);
    if (!info) return;
    notifyPanel('ELEMENT_SELECTED', { payload: { ...info, element: undefined, layoutGuides: getLayoutGuidesFor(info.id) } });
    notifyPanel('STATE_UPDATE', getFullState());
    getChangesPayload().then(p => notifyPanel('CHANGES_UPDATE', {
      ...p, undoCount: undoStack.length, redoCount: redoStack.length,
    })).catch(() => {});
    notifyPanel('SHORTCUT_ACTION', { shortcut: 'duplicate-element', ok: true });
  });
  registerShortcut('toggle-visibility', () => {
    const sid = getSelectedElementId();
    if (!sid || !hasExplicitSelection() || !toggleElementVisibility(sid)) return;
    notifyPanel('STATE_UPDATE', getFullState());
    getChangesPayload().then(p => notifyPanel('CHANGES_UPDATE', {
      ...p, undoCount: undoStack.length, redoCount: redoStack.length,
    })).catch(() => {});
    notifyPanel('SHORTCUT_ACTION', { shortcut: 'toggle-visibility', ok: true });
  });
  registerShortcut('select-parent', () => {
    if (!hasExplicitSelection()) return;
    if (selectParentElement()) notifyPanel('SHORTCUT_ACTION', { shortcut: 'select-parent', ok: true });
  });
  registerShortcut('select-child', () => {
    if (!hasExplicitSelection()) return;
    if (selectChildElement()) notifyPanel('SHORTCUT_ACTION', { shortcut: 'select-child', ok: true });
  });
  registerShortcut('open-tokens', () => {
    notifyPanel('TOGGLE_TOKENS', { fromShortcut: true });
  });
  registerShortcut('toggle-original', () => {
    notifyPanel('TOGGLE_ORIGINAL_PREVIEW', { fromShortcut: true });
  });
  registerShortcut('export-css', () => {
    void ensureActiveRoute().then(() => renderSiteExportText('css')).then(css => copyToClipboard(css))
      .then(ok => notifyPanel('CSS_EXPORT_RESULT', { ok }), () => notifyPanel('CSS_EXPORT_RESULT', { ok: false }));
  });
  // Alt+Shift+C — fast path to add a comment on the focused element. Reuses the
  // existing comment infrastructure (pin + side-panel add field); no-op if
  // nothing is selected.
  registerShortcut('add-annotation', () => {
    const sid = getSelectedElementId();
    if (!sid || !hasExplicitSelection()) return;
    notifyPanel('OPEN_COMMENT_FOR_SELECTED', { elementId: sid, fromShortcut: true });
  });
  // Alt+Shift+R — drag a freeform rectangle to comment on a region of the page
  // that isn't tied to a single element.
  registerShortcut('region-comment', () => { beginRegionDraw(true); });
  // Alt+1 / Alt+2 / Alt+3 — jump to a side-panel tab without reaching
  // for the mouse. The panel owns its own `tab` state; we just emit
  // an inbound SWITCH_TAB message and the panel handler updates +
  // re-renders. The shortcut layer already suppresses while a page
  // input / textarea / contenteditable is focused (see
  // keyboard-shortcuts.ts), so users typing in a form field don't
  // accidentally tab-jump.
  registerShortcut('tab-layers', () => {
    notifyPanel('SWITCH_TAB', { tab: 'layers', fromShortcut: true });
  });
  registerShortcut('tab-design', () => {
    notifyPanel('SWITCH_TAB', { tab: 'design', fromShortcut: true });
  });
  registerShortcut('tab-changes', () => {
    notifyPanel('SWITCH_TAB', { tab: 'changes', fromShortcut: true });
  });
}

/* —— Message handler —— */

browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!dmIsActiveInstance()) return;
  const ready = ensureActiveRoute();
  const epoch = navigationEpoch;
  const url = getActiveRouteUrl();
  const respond = (payload: any) => {
    if (epoch !== navigationEpoch || url !== routeIdentity(location.href).url) sendResponse({ ok: false, stale: true, error: 'Page route changed' });
    else sendResponse(payload);
  };
  ready.then(() => {
    if (epoch !== navigationEpoch || url !== routeIdentity(location.href).url) return respond({ stale: true });
    handleContentMessage(msg, sender, respond);
  }, error => respond({ ok: false, error: String(error) }));
  return true;
});

// Revert and remove one change or comment by its tracked ID (supports raw
// comment IDs returned by MCP `get_changes` as well as `comment-<id>` UI IDs).
async function removeSingleChangeById(id: string): Promise<boolean> {
  if (!id) return false;
  if (id.startsWith('comment-')) {
    const commentId = id.slice('comment-'.length);
    await deleteComment(commentId);
    syncCommentDeleted(commentId);
    return true;
  }
  const styleChange = getStyleChanges().find(c => c.id === id);
  if (styleChange) {
    const el = getElementById(styleChange.elementId);
    if (el) (el.style as any)[styleChange.property] = styleChange.oldValue;
    removeStyleChange(id);
    return true;
  }
  const textChange = getTextChanges().find(c => c.id === id);
  if (textChange) {
    const el = getElementById(textChange.elementId);
    if (el) {
      if (textChange.attributeName) {
        if (textChange.oldText) el.setAttribute(textChange.attributeName, textChange.oldText);
        else el.removeAttribute(textChange.attributeName);
      } else if (textChange.isHtml) el.innerHTML = textChange.oldText;
      else el.textContent = textChange.oldText;
    }
    removeTextChange(id);
    return true;
  }
  const domChange = getDomChanges().find(c => c.id === id);
  if (domChange) {
    try {
      if (domChange.action === 'duplicate' || domChange.action === 'insert') {
        const el = getElementById(domChange.elementId) ||
          (domChange.selector ? document.querySelector(domChange.selector) as HTMLElement | null : null);
        if (el) el.remove();
        document.querySelectorAll(`[data-dm-id="${domChange.elementId}"]`).forEach(n => n.remove());
        document.querySelectorAll(`.dm-clone-${domChange.elementId}`).forEach(n => n.remove());
        for (const c of getStyleChanges()) {
          if (c.elementId === domChange.elementId) removeStyleChange(c.id);
        }
        for (const c of getTextChanges()) {
          if (c.elementId === domChange.elementId) removeTextChange(c.id);
        }
        for (const c of getDomChanges()) {
          if (c.id !== domChange.id && c.elementId === domChange.elementId) removeDomChange(c.id);
        }
      } else if (domChange.action === 'delete' && domChange.outerHTML) {
        const stillThere = document.querySelector(`[data-dm-id="${domChange.elementId}"]`);
        if (!stillThere) {
          const temp = document.createElement('div');
          temp.innerHTML = domChange.outerHTML;
          const restored = temp.firstElementChild as HTMLElement | null;
          if (restored) {
            let placed = false;
            if (domChange.origin) {
              let parent: HTMLElement | null = null;
              const originParentId = (domChange.origin as any).parentId;
              if (originParentId) {
                parent = document.querySelector(`[data-dm-id="${originParentId}"]`) as HTMLElement | null;
              }
              if (!parent && domChange.origin.parentSelector) {
                try { parent = document.querySelector(domChange.origin.parentSelector) as HTMLElement | null; } catch {}
              }
              if (parent) {
                const idx = Math.min(domChange.origin.index, parent.children.length);
                const before = parent.children[idx];
                if (before) parent.insertBefore(restored, before);
                else parent.appendChild(restored);
                placed = true;
              }
            }
            if (!placed) (document.body || document.documentElement).appendChild(restored);
          }
        }
      }
    } catch {}
    removeDomChange(id);
    return true;
  }
  const comments = await getPageComments();
  if (comments.some(c => c.id === id)) {
    await deleteComment(id);
    syncCommentDeleted(id);
    return true;
  }
  return false;
}

function resolveTargetElement(elementId?: string | null, selector?: string | null): { id: string; el: HTMLElement } | null {
  const candidateId = (typeof elementId === 'string' && elementId) ? elementId : getSelectedElementId();
  if (candidateId) {
    const byId = getElementById(candidateId);
    if (byId) return { id: candidateId, el: byId };
  }
  if (typeof selector === 'string' && selector.trim()) {
    try {
      const matches = document.querySelectorAll(selector);
      if (matches.length === 1 && matches[0] instanceof HTMLElement && !matches[0].hasAttribute('data-design-mode-overlay')) {
        const el = matches[0];
        const stampedId = candidateId || getOrAssignId(el);
        el.setAttribute(DATA_ATTR, stampedId);
        return { id: stampedId, el };
      }
    } catch {}
  }
  return null;
}

function handleContentMessage(msg: any, _: any, sendResponse: (payload: any) => void) {
  // Decline if a newer injection has superseded this instance (see the
  // re-injection guard at the top). Exactly one instance answers each
  // message, so the panel's round-trips can't be corrupted by duplicates.
  if (!dmIsActiveInstance()) return;
  if (!canEditRoute() && !/^(GET_|EXPORT_)/.test(msg.type) && !['PING', 'INSPECT_PAGE', 'REFRESH_PAGE_CONTEXT', 'CLEAR_SITE_CHANGES', 'CLEAR_ROUTE_CHANGES', 'CLEAR_CHANGES', 'SEND_TO_AGENT', 'STOP_FEEDBACK_SESSION', 'DEACTIVATE_DESIGN_MODE', 'SET_INSPECT', 'TOGGLE_INSPECT', 'DESELECT', 'HOVER_ELEMENT', 'UNHOVER_ELEMENT', 'RECONFIGURE_TRANSPORT', 'CLOUD_RELAY_DISPATCH', 'CLOUD_STREAM_STATUS'].includes(msg.type)) {
    sendResponse({ ok: false, errorCode: 'route_not_ready', error: 'Route rendering is not confirmed. Wait for the page or reload it before editing.' });
    return;
  }
  switch (msg.type) {
    // Ping for checking if content script is injected
    case 'PING': sendResponse({ ok: true }); break;

    case 'CLOUD_RELAY_DISPATCH': {
      receiveCloudRelayMessage(msg.msg);
      sendResponse({ ok: true });
      break;
    }
    case 'CLOUD_STREAM_STATUS': {
      applyCloudStreamStatus({ connected: !!msg.connected, agentConnected: !!msg.agentConnected });
      sendResponse({ ok: true });
      break;
    }

    case 'ACTIVATE_DESIGN_MODE': enable(); sendResponse(getFullState()); break;
    case 'DEACTIVATE_DESIGN_MODE': disable(); sendResponse(getFullState()); break;
    case 'TOGGLE_DESIGN_MODE': if (on) disable(); else enable(); sendResponse(getFullState()); break;

    case 'TOGGLE_INSPECT':
      if (isInspectActive()) disableInspect();
      else enableInspect((i: ElementInfo) => onElementSelected(i));
      sendResponse({ inspecting: isInspectActive() });
      notifyPanel('STATE_UPDATE', getFullState());
      break;

    case 'TRIGGER_SHORTCUT': {
      sendResponse({ ok: triggerShortcut(msg.action) });
      break;
    }
    // Explicit state keeps the panel and comment suspension in sync.
    case 'SET_INSPECT': {
      const want = !!(msg as any).on;
      if (want && !isInspectActive()) enableInspect((i: ElementInfo) => onElementSelected(i));
      else if (!want && isInspectActive()) disableInspect();
      sendResponse({ inspecting: isInspectActive() });
      notifyPanel('STATE_UPDATE', getFullState());
      break;
    }

    case 'REFRESH_PAGE_CONTEXT': {
      const url = location.href;
      hideCommentPins();
      restoreCommentPins(() => on && location.href === url)
        .then(() => sendResponse({ ok: true }))
        .catch(error => sendResponse({ error: String(error) }));
      return true;
    }
    case 'GET_STATE': sendResponse(getFullState()); break;
    // Side panel asked us to drop the active transport and open a fresh
    // one — used when the user flips Mode in Settings or finishes the
    // Connect-to-Cloud flow.
    case 'RECONFIGURE_TRANSPORT': {
      void openConfiguredTransport();
      sendResponse({ ok: true });
      break;
    }
    case 'GET_SITE_CHANGES':
    case 'GET_CHANGES': { getChangesPayload().then(p => sendResponse(p)).catch(error => sendResponse({ ok: false, error: String(error) })); return true; }

    // New: DOM tree for Layers panel
    case 'GET_DOM_TREE': {
      const tree = buildDomTree();
      sendResponse({ tree, sealed: isPageContentSealed() });
      break;
    }

    // Scroll the page so the named element comes into view (without selecting it).
    case 'SCROLL_TO_ELEMENT': {
      const eid = (msg as any).elementId;
      if (eid) {
        // The tracker stamps each element with `data-dm-{id}`; we look it up
        // by attribute selector. Pseudo-element / shadow-root virtual nodes
        // (e.g. `<id>::before`, `<id>::shadow`) don't have real DOM nodes,
        // so we strip any `::*` suffix and target the host instead.
        const realId = String(eid).replace(/::.*$/, '');
        const el = document.querySelector('[data-dm-' + realId + ']') as HTMLElement | null;
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        }
      }
      sendResponse({ ok: true });
      break;
    }

    // New: Page URL for header
    case 'GET_PAGE_URL': {
      sendResponse({ url: window.location.href, hostname: window.location.hostname });
      break;
    }

    // New: MCP status (3 states)
    case 'GET_MCP_STATUS': {
      // Three-state derivation:
      //   - offline: transport (WS/SSE) is down
      //   - running: transport up, no agent attached recently
      //   - connected: transport up AND an agent has signalled presence
      //     (HELLO from mcp-local, or AGENT_PRESENCE from the cloud relay)
      const respond = (serverRunning = isConnected()) => {
        const connected = serverRunning && isConnected();
        const agent = connected && isAgentConnected();
        sendResponse({
          connected,
          serverRunning,
          agentConnected: agent,
          mcpState: !connected ? 'offline' : agent ? 'connected' : 'running',
        });
      };
      if (msg.reping === true) {
        browser.storage.local.get(['dm-mcp-mode', 'dm-mcp-port']).then(async (saved) => {
          if (saved['dm-mcp-mode'] !== 'local') { respond(); return; }
          const result = await browser.runtime.sendMessage({
            type: 'GET_LOCAL_MCP_TOKEN', port: saved['dm-mcp-port'] ?? DEFAULT_WS_PORT,
          });
          respond(typeof result?.token === 'string');
        }).catch(() => respond(false));
        return true;
      }
      respond();
      break;
    }

    // Implicit page-context selection. Side panel calls this when no element
    // is selected so the design tab can show body's properties as defaults.
    // Empty-panel queries can arrive after a page click; preserve that selection.
    case 'INSPECT_PAGE': {
      const selected = getSelectedElementId();
      const selectedElement = selected && getElementById(selected);
      const context = selectedElement || document.body;
      if (context) {
        const info = buildElementInfo(context);
        if (!selectedElement) setSelectedElementId(info.id, false);
        // Deliberately DO NOT call showSelect here.
        const guides = getLayoutGuidesFor(info.id);
        sendResponse({ payload: { ...info, element: undefined, layoutGuides: guides } });
      } else sendResponse({ error: 'No body element' });
      break;
    }

    // New: Select specific element by ID (from Layers panel) — falls back to
    // the saved selector for changes from a previous session whose dm-id no
    // longer exists in the current DOM (the selector-based stylesheet still
    // applies, but the element-id lookup misses). When multi-select is on,
    // clicking a layer toggles its membership in the multi-select set
    // (matches the inspector's click-to-add behavior on the page).
    case 'SELECT_ELEMENT': {
      let el = getElementById(msg.elementId) as HTMLElement | null;
      if (!el) {
        const fallbackSel =
          getStyleChanges().find(c => c.elementId === msg.elementId)?.selector ||
          getTextChanges().find(c => c.elementId === msg.elementId)?.selector ||
          getDomChanges().find(c => c.elementId === msg.elementId)?.selector;
        if (fallbackSel) {
          try { el = document.querySelector(fallbackSel) as HTMLElement | null; } catch {}
        }
      }
      if (el) {
        // Note: SELECT_ELEMENT used to also toggle multi-select when
        // multi-select mode was active. That was the page's behaviour
        // when the side panel had a "Multi-select" toggle button — now
        // that the panel drives multi-select via Cmd/Shift+click on its
        // layer rows and pushes the resulting set through
        // SET_MULTI_SELECT_IDS, SELECT_ELEMENT is focus-only. Toggling
        // here would undo the panel's explicit set on every click.
        const info = selectAndNotify(el);
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.bottom > window.innerHeight) {
          el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        const guides = getLayoutGuidesFor(info.id);
        sendResponse({ payload: { ...info, element: undefined, layoutGuides: guides } });
      } else sendResponse({ error: 'Element not found' });
      break;
    }

    // New: Select parent of current element
    case 'SELECT_PARENT': {
      const info = selectParentElement();
      if (info) {
        const guides = getLayoutGuidesFor(info.id);
        sendResponse({ payload: { ...info, element: undefined, layoutGuides: guides } });
      } else {
        sendResponse({ error: getSelectedElementId() ? 'No parent available' : 'No element selected' });
      }
      break;
    }

    // New: Select first child of current element
    case 'SELECT_CHILD': {
      const info = selectChildElement();
      if (info) {
        const guides = getLayoutGuidesFor(info.id);
        sendResponse({ payload: { ...info, element: undefined, layoutGuides: guides } });
      } else {
        sendResponse({ error: getSelectedElementId() ? 'No child elements' : 'No element selected' });
      }
      break;
    }

    // New: Hover element from Layers panel
    case 'HOVER_ELEMENT': {
      const el = getElementById(msg.elementId);
      if (el) showHover(el);
      sendResponse({ ok: true });
      break;
    }

    case 'UNHOVER_ELEMENT': {
      hideHover();
      sendResponse({ ok: true });
      break;
    }

    // Panel-focus Escape: the page never received the keydown, so the panel
    // asks the page to clear its selection and drop back to hover mode.
    case 'DESELECT': {
      if (isMultiSelectActive()) disableMultiSelect();
      else clearSelectionToHover();
      notifyPanel('STATE_UPDATE', getFullState());
      sendResponse({ ok: true });
      break;
    }

    // Undo (supports style, dom, text, visibility).
    // Stale delete-group/move entries whose target nodes vanished after an SPA
    // re-render are discarded so Undo cannot get stuck in an infinite retry loop.
    case 'UNDO': {
      restoreOriginalPreview();
      let skippedStale = 0;
      let applied = false;
      while (undoStack.length > 0) {
        const entry = undoStack.pop()!;
        if ((entry.kind === 'delete-group' || entry.kind === 'move') && !entry.undo()) {
          skippedStale++;
          continue;
        }
        if (entry.kind === 'gesture') {
          for (const item of [...entry.entries].reverse()) {
            applyStyleChange(item.elementId, item.property, item.oldValue);
          }
        } else if (entry.kind === 'style') {
          // Re-apply the recorded oldValue through the change-tracker rather
          // than deleting by id. The tracker drops the record when the value
          // returns to its original oldValue (and otherwise steps newValue
          // back one edit) — so undo works even without a changeId, steps a
          // multi-edit history back one at a time, and keeps the Changes tab
          // in sync. `state` targets the right rule (base vs :hover variant).
          applyStyleChange(entry.elementId, entry.property, entry.oldValue, undefined, undefined, entry.state || '');
        } else if (entry.kind === 'dom') {
          if (entry.action === 'duplicate') {
            const dup = getElementById(entry.elementId);
            if (dup) dup.remove();
          }
        } else if (entry.kind === 'text') {
          // Restore through the tracker so the correct DOM property is used
          // (innerHTML for rich text, textContent for plain) and the row is
          // dropped when text returns to its original.
          if (entry.attributeName) applyAttributeChange(entry.elementId, entry.attributeName, entry.oldText);
          else if (entry.isHtml) applyHtmlChange(entry.elementId, entry.oldText);
          else applyTextChange(entry.elementId, entry.oldText);
        } else if (entry.kind === 'visibility') {
          const el = getElementById(entry.elementId);
          if (el) {
            if (entry.wasHidden) { el.style.display = 'none'; }
            else { el.style.display = entry.oldDisplay; }
          }
        } else if (entry.kind === 'token') {
          applyTokenUndoValue(entry.cssVar, entry.scopeSelector, entry.oldValue, entry.original);
        }
        redoStack.push(entry);
        applied = true;
        break;
      }
      if (!applied && skippedStale > 0) {
        sendResponse({
          ok: false,
          errorCode: 'undo_unsafe',
          error: 'Page or tracked changes changed; cannot safely undo DOM change.',
          skippedStale,
          undoCount: undoStack.length,
          redoCount: redoStack.length,
        });
        return false;
      }
      const sid = getSelectedElementId();
      const el = sid ? getElementById(sid) : null;
      getChangesPayload().then(p => sendResponse({
        ...p,
        info: el ? { ...buildElementInfo(el), element: undefined } : null,
        undoCount: undoStack.length,
        redoCount: redoStack.length,
        ...(skippedStale > 0 ? { skippedStale } : {}),
      })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
      break;
    }

    // Redo (supports style, dom, text, visibility)
    case 'REDO': {
      restoreOriginalPreview();
      let skippedStale = 0;
      let applied = false;
      while (redoStack.length > 0) {
        const entry = redoStack.pop()!;
        if ((entry.kind === 'delete-group' || entry.kind === 'move') && !entry.redo()) {
          skippedStale++;
          continue;
        }
        if (entry.kind === 'gesture') {
          for (const item of entry.entries) {
            applyStyleChange(item.elementId, item.property, item.newValue, undefined, entry.meta);
          }
        } else if (entry.kind === 'style') {
          applyStyleChange(entry.elementId, entry.property, entry.newValue, undefined, undefined, entry.state || '');
        } else if (entry.kind === 'dom') {
          if (entry.action === 'duplicate') {
            const parent = getElementById(entry.parentId);
            if (parent) {
              const temp = document.createElement('div');
              temp.innerHTML = entry.html;
              const restored = temp.firstElementChild as HTMLElement;
              if (restored) {
                const next = entry.nextSiblingId ? getElementById(entry.nextSiblingId) : null;
                parent.insertBefore(restored, next);
              }
            }
          }
        } else if (entry.kind === 'text') {
          if (entry.attributeName) applyAttributeChange(entry.elementId, entry.attributeName, entry.newText);
          else if (entry.isHtml) applyHtmlChange(entry.elementId, entry.newText);
          else applyTextChange(entry.elementId, entry.newText);
        } else if (entry.kind === 'visibility') {
          const el = getElementById(entry.elementId);
          if (el) {
            if (!entry.wasHidden) { el.style.display = 'none'; }
            else { el.style.display = entry.oldDisplay; }
          }
        } else if (entry.kind === 'token') {
          applyTokenUndoValue(entry.cssVar, entry.scopeSelector, entry.newValue, entry.original);
        }
        undoStack.push(entry);
        applied = true;
        break;
      }
      if (!applied && skippedStale > 0) {
        sendResponse({
          ok: false,
          errorCode: 'undo_unsafe',
          error: 'Page or tracked changes changed; cannot safely redo DOM change.',
          skippedStale,
          undoCount: undoStack.length,
          redoCount: redoStack.length,
        });
        return false;
      }
      const sid = getSelectedElementId();
      const el = sid ? getElementById(sid) : null;
      getChangesPayload().then(p => sendResponse({
        ...p,
        info: el ? { ...buildElementInfo(el), element: undefined } : null,
        undoCount: undoStack.length,
        redoCount: redoStack.length,
        ...(skippedStale > 0 ? { skippedStale } : {}),
      })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
      break;
    }

    // New: Add comment on selected element
    case 'UPDATE_COMMENT': {
      updateComment(msg.commentId, msg.text).then(comment => {
        if (comment) syncCommentChange(comment);
        sendResponse({ comment });
      }).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }

    case 'ADD_COMMENT': {
      const sid = getSelectedElementId();
      if (sid && msg.text) {
        const el = getElementById(sid);
        const selector = commentSelector(el, sid);
        addComment(sid, selector, msg.text).then(comment => {
          syncCommentChange(comment);
          sendResponse({ comment });
        }).catch(error => sendResponse({ ok: false, error: String(error) }));
        return true;
      }
      sendResponse({ error: 'No element selected or no text' });
      break;
    }

    // Enter region (freeform rectangle) draw mode. The user drags a box;
    // on release we stash the region and tell the panel to open its comment
    // composer. The geometry stays in the content script — the panel just
    // sends back the typed text via ADD_REGION_COMMENT.
    case 'START_REGION_COMMENT': {
      beginRegionDraw();
      sendResponse({ ok: true });
      break;
    }

    case 'CANCEL_REGION_COMMENT': {
      cancelRegionDraw();
      clearPendingRegionBox();
      pendingRegion = null;
      sendResponse({ ok: true });
      break;
    }

    case 'ADD_REGION_COMMENT': {
      if (pendingRegion && msg.text) {
        const region = pendingRegion;
        const cx = region.x - window.scrollX + region.w / 2;
        const cy = region.y - window.scrollY + region.h / 2;
        const hit = document.elementFromPoint(cx, cy) as HTMLElement | null;
        const hitEl = hit && !isOverlayLike(hit) ? hit : null;
        const selector = hitEl ? generateSelector(hitEl) : 'region';
        const elementId = hitEl ? getOrAssignId(hitEl) : '';
        addRegionComment(region, selector, msg.text, elementId).then(comment => {
          pendingRegion = null;
          syncCommentChange(comment);
          clearPendingRegionBox(); // committed box (showCommentPins) replaces the pending one
          void showCommentPins();
          sendResponse({ comment });
        }).catch(error => sendResponse({ ok: false, error: String(error) }));
        return true;
      }
      sendResponse({ error: 'No region drawn or no text' });
      break;
    }

    // Toggle / set the resolved flag on a comment.
    case 'SET_COMMENT_RESOLVED': {
      const cid = (msg as any).commentId;
      const resolved = !!(msg as any).resolved;
      if (cid) {
        setCommentResolved(cid, resolved).then((c) => {
          // After mutation, ensure pins re-render with the new ordinal /
          // colour. showCommentPins is idempotent.
          void showCommentPins();
          if (c) syncCommentChange(c);
          sendResponse({ ok: true });
        }).catch(error => sendResponse({ ok: false, error: String(error) }));
        return true;
      }
      sendResponse({ ok: false });
      break;
    }

    // Persist a manually-dragged pin offset.
    case 'SET_COMMENT_PIN_OFFSET': {
      const cid = (msg as any).commentId;
      const offset = (msg as any).offset;
      if (cid) {
        setCommentPinOffset(cid, offset || null).then(() => {
          void showCommentPins();
          sendResponse({ ok: true });
        }).catch(error => sendResponse({ ok: false, error: String(error) }));
        return true;
      }
      sendResponse({ ok: false });
      break;
    }

    // New: Remove/revert a specific change
    case 'REMOVE_CHANGE': {
      removeSingleChangeById(String(msg.changeId || ''))
        .then(() => getChangesPayload())
        .then(p => sendResponse({ ok: true, ...p }))
        .catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }

    case 'SET_TEXT': {
      const resolved = resolveTargetElement(msg.elementId, msg.selector);
      const sid = resolved?.id || getSelectedElementId();
      if (sid && msg.text !== undefined) {
        const el = resolved?.el || getElementById(sid);
        if (el) {
          const oldText = el.textContent || '';
          if (oldText !== msg.text) {
            applyTextChange(sid, msg.text);
            undoStack.push({ kind: 'text', elementId: sid, oldText, newText: msg.text });
            redoStack.length = 0;
          }
          const info = buildElementInfo(el);
          onElementSelected(info);
        }
      }
      getChangesPayload().then(p => sendResponse({ ok: true, ...p, undoCount: undoStack.length, redoCount: redoStack.length })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }

    // Rich text save — sets innerHTML so bold/italic/lists/links survive.
    // The undoStack entry records the OLD innerHTML; revert via el.innerHTML.
    case 'SET_HTML': {
      const resolved = resolveTargetElement(msg.elementId, msg.selector);
      const sid = resolved?.id || (typeof msg.elementId === 'string' ? msg.elementId : '');
      if (sid && typeof msg.html === 'string') {
        const el = resolved?.el || getElementById(sid);
        if (el) {
          const oldHtml = el.innerHTML || '';
          applyHtmlChange(sid, msg.html, undefined, true);
          const newHtml = el.innerHTML || '';
          if (oldHtml !== newHtml) {
            undoStack.push({ kind: 'text', elementId: sid, oldText: oldHtml, newText: newHtml, isHtml: true });
            redoStack.length = 0;
          }
          const info = buildElementInfo(el);
          onElementSelected(info);
        }
      }
      getChangesPayload().then(p => sendResponse({ ok: true, ...p, undoCount: undoStack.length, redoCount: redoStack.length })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }

    case 'SET_ATTRIBUTE': {
      const resolved = resolveTargetElement(msg.elementId, msg.selector);
      const sid = resolved?.id || (typeof msg.elementId === 'string' ? msg.elementId : '');
      const value = typeof msg.value === 'string' ? msg.value.trim() : '';
      if (sid && msg.attributeName === 'href' && (!value || isSafeRichTextHref(value))) {
        const el = resolved?.el || getElementById(sid);
        if (el?.tagName === 'A') {
          const oldValue = el.getAttribute('href') || '';
          applyAttributeChange(sid, 'href', value);
          if (oldValue !== value) {
            undoStack.push({ kind: 'text', elementId: sid, oldText: oldValue, newText: value, attributeName: 'href' });
            redoStack.length = 0;
          }
          const info = buildElementInfo(el);
          onElementSelected(info);
        }
      }
      getChangesPayload().then(p => sendResponse({ ok: true, ...p, undoCount: undoStack.length, redoCount: redoStack.length })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }

    case 'APPLY_STYLE': {
      const resolved = resolveTargetElement(getSelectedElementId() || msg.elementId, msg.selector);
      const sid = resolved?.id || getSelectedElementId() || (typeof msg.elementId === 'string' && getElementById(msg.elementId) ? msg.elementId : null);
      if (sid && !getSelectedElementId()) setSelectedElementId(sid);
      if (sid && msg.property) {
        // Targets: in multi-select mode, apply to every selected element
        // (one change record each so the Changes tab shows the full impact
        // and the agent gets a per-element diff in Copy Prompt). Otherwise
        // just the focused element. Make sure the focused element is in
        // the target list so the side-panel preview updates correctly.
        // A serialized hidden stash is target-local, never a selection-wide value.
        const multiIds = isMultiSelectActive() && msg.property !== '__effect_hidden' ? getMultiSelectIds() : [];
        const targetIds = multiIds.length > 0
          ? multiIds
          : [sid];
        const kebab = msg.property.replace(/[A-Z]/g, (m: string) => '-' + m.toLowerCase());
        // Multi-select fan-out → one Changes-tab row that collapses every
        // per-element entry. groupId scopes a single (call, property)
        // tuple so two consecutive multi-select edits to different
        // properties land as two separate grouped rows.
        const isFanOut = targetIds.length > 1;
        const groupMeta = isFanOut
          ? {
              groupId: `ms-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
              groupKind: 'multi-select' as const,
              groupLabel: `${targetIds.length} elements`,
            }
          : undefined;
        const undoCountBefore = undoStack.length;
        const entries: StyleUndoEntry[] = [];
        for (const id of targetIds) {
          const el = getElementById(id);
          if (!el) continue;
          const prior = getStyleChanges().find(c => c.elementId === id && c.property === msg.property && (c.state || '') === (msg.state || ''));
          const beforeValue = prior?.newValue ?? authoredTokenValueFor(el, kebab) ?? window.getComputedStyle(el).getPropertyValue(kebab);
          // Route through applyWithCompanions so well-known traps
          // (border-width without border-style, transition-property
          // with 0s duration, etc.) auto-emit the missing companion
          // alongside the user's edit. Companions share a groupId so
          // the Changes tab collapses them into one revertable row.
          const change = applyWithCompanions(id, msg.property, msg.value, () => {
            const el2 = getElementById(id);
            if (el2 && id === sid) onElementSelected(buildElementInfo(el2));
          }, groupMeta, msg.state || '');
          // User-origin painting is asynchronous; history follows recorded intent.
          if ((change || prior) && (msg.value !== beforeValue || (!!msg.state && !prior))) {
            entries.push({ kind: 'style', elementId: id, property: msg.property, oldValue: beforeValue, newValue: msg.value, changeId: change?.id, state: msg.state || '' });
          }
          // Use THIS target's history, including when the focused target has
          // never hidden an effect. Never copy the focused element's stash.
          const hidden = getStyleChanges().find(c => c.elementId === id && c.property === '__effect_hidden' && !c.state);
          if (hidden && !msg.state) {
            const value = rebaseHiddenEffectValue(hidden.newValue, msg.property, beforeValue, msg.value);
            if (value !== hidden.newValue) {
              const oldValue = hidden.newValue;
              const metadata = applyWithCompanions(id, '__effect_hidden', value, undefined, groupMeta);
              entries.push({ kind: 'style', elementId: id, property: '__effect_hidden', oldValue, newValue: value, changeId: metadata?.id });
            }
          }
        }
        // State-specific edits retain their existing history path: gesture
        // replay is base-style-only. Effect metadata exists only in base state.
        if (msg.state) undoStack.push(...entries);
        else if (entries.length > 1) undoStack.push({ kind: 'gesture', entries, meta: groupMeta ?? { groupId: `effect-${Date.now()}`, groupLabel: 'Effect' } });
        else if (entries.length) undoStack.push(entries[0]);
        if (undoStack.length > undoCountBefore) redoStack.length = 0;
        // Re-position overlays after the browser repaints — the style we just
        // wrote can change the element's bounding rect (width/height/left/top)
        // and the select+hover overlays plus the W×H dimension label all need
        // to track the new geometry. Without this, the boxes and the size
        // label visually lag behind until the next mouse event triggers
        // refreshSelection().
        requestAnimationFrame(() => {
          if (!isInspectActive()) return;
          if (multiIds.length > 0) refreshMultiSelectOverlays();
          const focusedEl = getElementById(sid);
          if (focusedEl) showSelect(focusedEl);
          repositionResizeDots();
        });
        Promise.all([getChangesPayload(), whenUserStylesPainted()]).then(([p]) => {
          const updatedEl = getElementById(sid);
          const updatedInfo = updatedEl ? buildElementInfo(updatedEl) : null;
          sendResponse({
            info: updatedInfo ? { ...updatedInfo, element: undefined, imgSrc: updatedEl?.tagName === 'IMG' ? (updatedEl as HTMLImageElement).src : undefined } : null,
            ...p,
            undoCount: undoStack.length,
            redoCount: redoStack.length,
            appliedTo: targetIds.length,
          });
        }).catch(error => sendResponse({ ok: false, error: String(error) }));
        return true;
      } else sendResponse({ error: 'No element selected' });
      break;
    }

    // Layout Guide overlay write. Deliberately separate from the
    // change-tracker / Changes-tab pipeline: layout guides are a
    // session-only visual aid, not a CSS edit the user wants to ship.
    // The side panel sends the full layer array for one element on
    // every mutation; we rebuild that element's `::before` rule in a
    // dedicated stylesheet. Sending `layers: 'none'` or an empty array
    // removes the overlay.
    case 'SET_LAYOUT_GUIDES': {
      const elementId = msg.elementId as string;
      if (elementId) {
        // After a page reload, the element with the original
        // data-dm-id may not exist yet (the inspector hasn't stamped
        // anything). If the panel sent a selector, resolve it and
        // re-stamp the matched element with the original dm-id so the
        // overlay's `[data-dm-id="X"]::before` selector hits.
        if (msg.selector && !getElementById(elementId)) {
          try {
            const target = document.querySelector(msg.selector) as HTMLElement | null;
            if (target) {
              target.setAttribute('data-dm-id', elementId);
              reserveIdsAtLeast([elementId]);
            }
          } catch {}
        }
        setLayoutGuidesOverlay(elementId, msg.layers, msg.sectionVisible);
      }
      sendResponse({ ok: true });
      return true;
    }

    case 'SET_COMPUTED_LAYOUT_OVERLAY': {
      if (msg.on) {
        const id = (msg.elementId as string) || getSelectedElementId() || '';
        const el = id ? getElementById(id) : null;
        setComputedLayoutOverlay(el);
      } else {
        clearComputedLayoutOverlay();
      }
      sendResponse({ ok: true });
      return true;
    }

    // Batched style writes. Used by the side panel when a single user
    // gesture has to fan out to many CSS properties at once — stroke
    // position switching writes ~12 border / outline / box-shadow
    // longhands, and doing it as 12 separate APPLY_STYLE round-trips
    // produced visible flicker (intermediate renders showing partial
    // state) and a "moving through one tab at a time" feeling. One
    // message, one re-paint, one info refresh, one Changes-tab group.
    case 'APPLY_STYLES': {
      const resolved = typeof resolveTargetElement === 'function'
        ? resolveTargetElement(getSelectedElementId() || msg.elementId, msg.selector)
        : null;
      const sid = resolved?.id || getSelectedElementId() || (typeof msg.elementId === 'string' && getElementById(msg.elementId) ? msg.elementId : null);
      if (sid && !getSelectedElementId() && typeof setSelectedElementId === 'function') setSelectedElementId(sid);
      if (!sid || !Array.isArray(msg.changes)) {
        sendResponse({ error: 'No element selected' });
        break;
      }
      const groupId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const groupMeta = {
        groupId,
        groupKind: 'multi-select' as const,
        groupLabel: msg.groupLabel || 'Batch',
      };
      const multiIds = isMultiSelectActive() ? getMultiSelectIds() : [];
      const targetIds = Array.from(new Set([sid, ...multiIds]));
      if (targetIds.length > 1) groupMeta.groupLabel = `${targetIds.length} elements — ${msg.groupLabel || 'Batch'}`;
      const entries: StyleUndoEntry[] = [];
      // Batch is a property transaction, not a single-element edit. Uniform
      // padding/margin and linked borders use this same selection-aware path.
      const hasFocusedHiddenValue = msg.changes.some((c: { property?: string }) => c?.property === '__effect_hidden');
      for (const id of targetIds) {
        const el = getElementById(id);
        if (!el) continue;
        for (const c of msg.changes) {
          if (typeof c?.property !== 'string' || !c.property || typeof c.value !== 'string' || (c.property === '__effect_hidden' && id !== sid)) continue;
          const kebab = c.property.replace(/[A-Z]/g, (m: string) => '-' + m.toLowerCase());
          const prior = getStyleChanges().find(change => change.elementId === id && change.property === c.property && !change.state);
          const beforeValue = prior?.newValue ?? authoredTokenValueFor(el, kebab) ?? window.getComputedStyle(el).getPropertyValue(kebab);
          const companions = computeCompanions(c.property, c.value, window.getComputedStyle(el)).map(companion => ({
            ...companion,
            oldValue: getStyleChanges().find(change => change.elementId === id && change.property === companion.property && !change.state)?.newValue
              ?? window.getComputedStyle(el).getPropertyValue(companion.property),
          }));
          const change = applyWithCompanions(id, c.property, c.value, undefined, groupMeta);
          // Undo the full batch, including automatic border/position/size fixes.
          for (const companion of companions) {
            if (companion.oldValue === companion.value) continue;
            const recorded = getStyleChanges().find(change => change.elementId === id && change.property === companion.property && !change.state);
            entries.push({ kind: 'style', elementId: id, property: companion.property, oldValue: companion.oldValue, newValue: companion.value, changeId: recorded?.id });
          }
          if ((change || prior) && c.value !== beforeValue) {
            entries.push({ kind: 'style', elementId: id, property: c.property, oldValue: beforeValue, newValue: c.value, changeId: change?.id });
          }
          // The panel's explicit stash belongs only to its focused element.
          // Other targets rebase their OWN stash, just like APPLY_STYLE; never
          // copy hidden effects between elements. Preserve explicit slot edits.
          const hidden = getStyleChanges().find(change => change.elementId === id && change.property === '__effect_hidden' && !change.state);
          if (hidden && c.property !== '__effect_hidden' && !(id === sid && hasFocusedHiddenValue)) {
            const value = rebaseHiddenEffectValue(hidden.newValue, c.property, beforeValue, c.value);
            if (value !== hidden.newValue) {
              const oldValue = hidden.newValue;
              const metadata = applyWithCompanions(id, '__effect_hidden', value, undefined, groupMeta);
              entries.push({ kind: 'style', elementId: id, property: '__effect_hidden', oldValue, newValue: value, changeId: metadata?.id });
            }
          }
        }
      }
      if (entries.length) {
        undoStack.push({ kind: 'gesture', entries, meta: groupMeta });
        redoStack.length = 0;
      }
      requestAnimationFrame(() => {
        if (!isInspectActive()) return;
        if (multiIds.length > 0) refreshMultiSelectOverlays();
        const focusedEl = getElementById(sid);
        if (focusedEl) showSelect(focusedEl);
        repositionResizeDots();
      });
      Promise.all([getChangesPayload(), whenUserStylesPainted()]).then(([p]) => {
        const updatedEl = getElementById(sid);
        const updatedInfo = updatedEl ? buildElementInfo(updatedEl) : null;
        sendResponse({
          info: updatedInfo ? { ...updatedInfo, element: undefined } : null,
          ...p,
          undoCount: undoStack.length,
          redoCount: redoStack.length,
        });
      }).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }

    case 'APPLY_PARENT_STYLE': {
      const sid = getSelectedElementId();
      const el = sid ? getElementById(sid) : null;
      const parent = el?.parentElement as HTMLElement | null;
      if (parent && msg.property) {
        const parentId = getOrAssignId(parent);
        applyStyleChange(parentId, msg.property, msg.value, () => {});
        requestAnimationFrame(() => {
          if (!isInspectActive()) return;
          const focusedEl = sid ? getElementById(sid) : null;
          if (focusedEl) showSelect(focusedEl);
          repositionResizeDots();
        });
        const updatedEl = el;
        const updatedInfo = updatedEl ? buildElementInfo(updatedEl) : null;
        getChangesPayload().then(p => sendResponse({
          info: updatedInfo ? { ...updatedInfo, element: undefined } : null,
          ...p,
          undoCount: undoStack.length,
          redoCount: redoStack.length,
        })).catch(error => sendResponse({ ok: false, error: String(error) }));
        return true;
      }
      sendResponse({ error: 'No parent' });
      break;
    }

    case 'DOM_ACTION': {
      const resolved = resolveTargetElement(msg.elementId || getSelectedElementId(), msg.selector);
      const sid = resolved?.id || (typeof msg.elementId === 'string' && getElementById(msg.elementId) ? msg.elementId : null) || getSelectedElementId();
      const requestedIds = Array.isArray(msg.elementIds)
        ? msg.elementIds.filter((id: unknown): id is string => typeof id === 'string')
        : [];
      if (!sid && requestedIds.length === 0 && msg.action !== 'paste') { sendResponse({ error: 'No element selected' }); break; }
      let newInfo: any = null;
      switch (msg.action) {
        case 'cut': if (sid && copyElement(sid)) deleteSelectedElements([sid]); break;
        case 'copy': if (sid) copyElement(sid); break;
        case 'paste': if (sid) { const nid = pasteElement(sid); if (nid) { setSelectedElementId(nid); const el = getElementById(nid); if (el) { if (isInspectActive()) { showSelect(el); showResizeDots(el); } newInfo = buildElementInfo(el); } } } break;
        case 'duplicate': if (sid) {
          newInfo = duplicateSelectedElement(sid);
        } break;
        case 'delete': {
          const ids = (requestedIds.length > 0 ? requestedIds : [msg.elementId || sid])
            .filter((id: unknown): id is string => typeof id === 'string' && Boolean(id));
          deleteSelectedElements(ids);
        } break;
        case 'move-up':
        case 'move-down': {
          if (sid) {
            const el = getElementById(sid);
            const finishMove = el ? beginMove(el, sid) : null;
            if (moveElement(sid, msg.action === 'move-up' ? 'up' : 'down') && finishMove) {
              const command = finishMove();
              if (command) { undoStack.push(command); redoStack.length = 0; }
            }
          }
          break;
        }
      }
      getChangesPayload().then(p => sendResponse({ info: newInfo ? { ...newInfo, element: undefined } : null, ...p, undoCount: undoStack.length, redoCount: redoStack.length })).catch(error => sendResponse({ ok: false, error: String(error) }));
      break;
    }

    case 'CLEAR_ROUTE_CHANGES': {
      const current = routeIdentity(getActiveRouteUrl());
      let target;
      try { target = routeIdentity(new URL(msg.routeKey, current.url).href); } catch { sendResponse({ ok: false, error: 'Invalid route key' }); break; }
      if (typeof msg.routeKey !== 'string' || target.origin !== current.origin || target.routeKey !== msg.routeKey) {
        sendResponse({ ok: false, error: 'Invalid route key' }); break;
      }
      const cleared = target.routeKey === current.routeKey
        ? performFullClear()
        : Promise.all([clearSavedRoute(target.routeKey), clearRouteComments(target.url)]);
      cleared.then(() => getChangesPayload()).then(p => sendResponse({ ok: true, ...p }), error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }
    case 'CLEAR_SITE_CHANGES':
    case 'CLEAR_CHANGES': {
      const rawIds = msg.type === 'CLEAR_CHANGES' ? (msg.ids ?? msg.payload?.ids) : undefined;
      const ids = Array.isArray(rawIds)
        ? rawIds.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
        : [];
      if (ids.length > 0) {
        (async () => {
          let count = 0;
          for (const id of ids) {
            if (await removeSingleChangeById(id)) count++;
          }
          const payload = await getChangesPayload();
          return { count, ...payload };
        })().then(p => sendResponse({ ok: true, ...p }), error => sendResponse({ ok: false, error: String(error) }));
        return true;
      }
      performSiteClear().then(() => {
        const url = getActiveRouteUrl();
        const routeKey = routeIdentity(url).routeKey;
        const payload = buildChangesPayload([]);
        return { ...payload, url, pageUrl: url, routeKey, activeRouteKey: routeKey, routeEditingBlocked: !canEditRoute(), routeGroups: [{ ...payload, url, routeKey }] };
      }).then(p => sendResponse({ ok: true, ...p }), error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }
    case 'REORDER_CHANGE': if (typeof msg.from === 'number' && typeof msg.to === 'number') reorderChange(msg.from, msg.to); getChangesPayload().then(p => sendResponse(p)).catch(error => sendResponse({ ok: false, error: String(error) })); return true; break;

    case 'GET_DESIGN_SYSTEM': {
      // Single round-trip the panel uses to populate the Tokens view:
      // declared tokens (all scopes) + the implicit scales (spacing /
      // radius / font-size / shadow) detected from viewport-visible
      // elements. Drift is computed here so the panel doesn't have to.
      if (msg.force) invalidateTokenIndex();
      const index = getTokenIndex();
      const scales = detectScales();
      annotateDrift(scales, index.tokens);
      sendResponse({ tokens: index.tokens, scales, systems: index.systems, scopes: index.scopes });
      break;
    }
    case 'SET_ROOT_VAR': {
      if (msg.cssVar && msg.value != null) {
        const scope = msg.scopeSelector || ':root';
        const existing = peekTokenEdit(msg.cssVar, scope);
        const priorCurrent = existing?.current;
        setTokenEdit(msg.cssVar, msg.value, scope);
        syncAllChanges();
        const after = peekTokenEdit(msg.cssVar, scope);
        const original = after?.original ?? existing?.original ?? '';
        pushTokenUndo({
          kind: 'token',
          cssVar: msg.cssVar,
          scopeSelector: scope,
          oldValue: priorCurrent ?? original,
          newValue: msg.value,
          original,
        });
        getChangesPayload().then(p => sendResponse({ ok: true, ...p, undoCount: undoStack.length, redoCount: redoStack.length })).catch(error => sendResponse({ ok: false, error: String(error) }));
        return true;
      }
      sendResponse({ ok: false }); break;
    }
    case 'RESET_ROOT_VAR': {
      if (msg.cssVar) {
        const scope = msg.scopeSelector || ':root';
        const existing = peekTokenEdit(msg.cssVar, scope);
        if (existing) {
          pushTokenUndo({
            kind: 'token',
            cssVar: msg.cssVar,
            scopeSelector: scope,
            oldValue: existing.current,
            newValue: existing.original,
            original: existing.original,
          });
        }
        resetTokenEdit(msg.cssVar, scope);
        syncAllChanges();
        getChangesPayload().then(p => sendResponse({ ok: true, ...p, undoCount: undoStack.length, redoCount: redoStack.length })).catch(error => sendResponse({ ok: false, error: String(error) }));
        return true;
      }
      sendResponse({ ok: false }); break;
    }
    case 'GET_TOKEN_USAGES': {
      if (msg.cssVar) {
        sendResponse({ ids: findTokenUsages(msg.cssVar, msg.scopeSelector) });
      } else {
        sendResponse({ ids: [] });
      }
      break;
    }

    case 'CONSOLIDATE_DETECTED': {
      // Replace every on-page viewport occurrence of msg.rawValue (plus any
      // elements previously consolidated from that same rawValue) with var(--name).
      // All entries share one groupId + groupKind: 'consolidate' so the Changes
      // tab and MCP payload surface it as a design system-level adoption change.
      const PROPS_BY_SCALE: Record<string, string[]> = {
        spacing: ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
                  'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
                  'gap', 'rowGap', 'columnGap'],
        radius: ['borderTopLeftRadius', 'borderTopRightRadius',
                 'borderBottomRightRadius', 'borderBottomLeftRadius'],
        fontSize: ['fontSize'],
        shadow: ['boxShadow', 'textShadow'],
      };
      const scale: string = msg.scale || '';
      const props: string[] = PROPS_BY_SCALE[scale] || [];
      const propSet = new Set(props);
      const rawValue: string = msg.rawValue || '';
      const cssVar: string = msg.cssVar || '';
      if (!props.length || !rawValue || !cssVar) {
        sendResponse({ ok: false, touched: 0 });
        break;
      }
      const groupId = `consolidate-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const groupLabel = `Consolidate ${rawValue} → var(${cssVar})`;
      const replacement = `var(${cssVar})`;
      const targetN = parseFloat(rawValue);
      const matchesScaleVal = (v: string | undefined): boolean => {
        if (!v) return false;
        if (v === rawValue) return true;
        if (scale === 'shadow' || !isFinite(targetN)) return false;
        const n = parseFloat(v);
        return isFinite(n) && Math.abs(n - targetN) < 0.5;
      };

      const seenPair = new Set<string>();
      const targets: Array<{ el: HTMLElement; prop: string; oldVal: string }> = [];

      // 1. Re-target any elements already consolidated from `rawValue` so
      //    picking a different token from the Detected dropdown updates them.
      for (const sc of getStyleChanges()) {
        if (sc.groupKind !== 'consolidate' || !propSet.has(sc.property)) continue;
        if (!matchesScaleVal(sc.oldValue)) continue;
        const el = getElementById(sc.elementId);
        if (!el) continue;
        const pairKey = sc.elementId + '\0' + sc.property;
        if (seenPair.has(pairKey)) continue;
        seenPair.add(pairKey);
        targets.push({ el, prop: sc.property, oldVal: sc.newValue || sc.oldValue });
      }

      // 2. Walk viewport-visible elements matching detectScales() so untagged
      //    DOM nodes are included too (calling getOrAssignId only on matches).
      const all = document.querySelectorAll<HTMLElement>('*');
      let walked = 0;
      for (let i = 0; i < all.length && walked < 4000; i++) {
        const el = all[i];
        if (!isViewportPageElement(el)) continue;
        walked++;
        const cs = getComputedStyle(el);
        for (const p of props) {
          const v = (cs as any)[p] as string | undefined;
          if (!matchesScaleVal(v)) continue;
          const kebab = p.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
          const authored = authoredTokenValueFor(el, kebab);
          if (authored === replacement) continue;
          if (authored && authored.startsWith('var(')) continue;
          const id = getOrAssignId(el);
          const pairKey = id + '\0' + p;
          if (seenPair.has(pairKey)) continue;
          seenPair.add(pairKey);
          targets.push({ el, prop: p, oldVal: v! });
        }
      }

      let touched = 0;
      for (const t of targets) {
        const id = getOrAssignId(t.el);
        if (t.oldVal === replacement) continue;
        const change = applyStyleChange(id, t.prop, replacement, undefined,
          { groupId, groupKind: 'consolidate', groupLabel });
        if (change) {
          undoStack.push({ kind: 'style', elementId: id, property: t.prop, oldValue: t.oldVal, newValue: replacement, changeId: change.id });
          touched++;
        }
      }
      if (touched === 0) {
        sendResponse({ ok: false, touched: 0 });
        break;
      }
      redoStack.length = 0;
      syncAllChanges();
      getChangesPayload().then(p => sendResponse({
        ok: true, touched, groupId, ...p,
        undoCount: undoStack.length, redoCount: redoStack.length,
      })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }
    case 'GET_PRESETS': {
      getCustomPresets().then(presets => sendResponse({ presets: withPresetUsageCounts(presets) }));
      return true;
    }
    case 'SAVE_PRESET': {
      const sid = getSelectedElementId();
      if (!sid || !msg.name || !msg.kind) {
        sendResponse({ ok: false, error: 'Select an element first' });
        break;
      }
      const props: string[] = Array.isArray(msg.props) ? msg.props : [];
      saveCustomPreset(msg.name, sid, msg.kind as PresetKind, props).then(res => {
        sendResponse(res?.error
          ? { ok: false, error: res.error }
          : { ok: true, preset: res?.preset });
      });
      return true;
    }
    case 'DELETE_PRESET': {
      if (msg.presetId) {
        deleteCustomPreset(msg.presetId).then(() => sendResponse({ ok: true }));
        return true;
      }
      sendResponse({ ok: false });
      break;
    }
    case 'APPLY_PRESET': {
      const sid = getSelectedElementId();
      if (!sid || !msg.preset) {
        sendResponse({ error: 'No element selected' });
        break;
      }
      const el = getElementById(sid);
      if (!el) {
        sendResponse({ error: 'No element selected' });
        break;
      }
      // One groupId per preset application — every prop tagged with the
      // same id collapses into a single Changes-tab row.
      const groupId = `pre-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const groupLabel = msg.preset.name || 'Preset';
      for (const [prop, val] of Object.entries(msg.preset.styles as Record<string, string>)) {
        const kebab = prop.replace(/[A-Z]/g, (m: string) => '-' + m.toLowerCase());
        const beforeValue = window.getComputedStyle(el).getPropertyValue(kebab);
        const change = applyWithCompanions(sid, prop, val, undefined, {
          groupId, groupKind: 'preset', groupLabel,
        });
        const afterValue = window.getComputedStyle(el).getPropertyValue(kebab);
        if (afterValue !== beforeValue) {
          undoStack.push({ kind: 'style', elementId: sid, property: prop, oldValue: beforeValue, newValue: val, changeId: change?.id });
        }
      }
      redoStack.length = 0;
      const updatedInfo = buildElementInfo(el);
      getChangesPayload().then(p => sendResponse({
        info: { ...updatedInfo, element: undefined },
        ...p,
        groupId,
        undoCount: undoStack.length,
        redoCount: redoStack.length,
      })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }
    case 'IMPORT_CHANGES': {
      if (importInProgress) { sendResponse({ ok: false, error: 'An import is already in progress.' }); return false; }
      importInProgress = true;
      (async () => {
        try {
          const url = getActiveRouteUrl();
          const generation = getRouteGeneration();
          const assertCurrent = () => {
            if (url !== getActiveRouteUrl() || url !== routeIdentity(location.href).url || generation !== getRouteGeneration()) {
              throw new Error('Page route changed during import');
            }
          };
          let payload = msg.payload || {};
          if (pendingRouteReplay) throw new Error('Route rendering is not confirmed; reload the page before importing active-route changes');
          if (payload.routeGroups !== undefined || payload.version === 2) {
            const result = await importSiteChanges(payload, url, { routeStore, assertCurrent, replaceRouteComments });
            assertCurrent();
            if (!result.activePayload) {
              sendResponse({ ok: true, ...await getChangesPayload() });
              return;
            }
            payload = result.activePayload;
          }
          const incoming = validateImportPayload(payload);
          const fingerprint = () => JSON.stringify([getStyleChanges(), getTextChanges(), getDomChanges(), getTokenEdits(), undoStack, redoStack, (window as any).__dmPreviewSaved]);
          const initial = fingerprint();
          const previousSession = structuredClone({ styleChanges: getStyleChanges(), textChanges: getTextChanges(), domChanges: getDomChanges() });
          const ownership = await routeStore.captureOwnership(url);
          const commentOwnership = { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            siteGeneration: ownership.siteGeneration, routeGeneration: ownership.routeGeneration };
          const previousComments = await getPageComments(url, commentOwnership);
          assertCurrent();
          if (fingerprint() !== initial) throw Error('Session changed while importing; retry the import.');
          let restore: Array<() => void> = [];
          let preview: unknown;
          let commentsWritten = false, sessionWritten = false, mutated = false;
          try {
            commentsWritten = true;
            const savedComments = await persistPageComments(incoming.comments, url, commentOwnership);
            assertCurrent();
            sessionWritten = true;
            await persistImportedSession(incoming, url, ownership);
            await getPageComments(url, commentOwnership, true);
            await routeStore.assertOwnership(ownership);
            assertCurrent();
            if (fingerprint() !== initial) throw Error('Session changed while importing; retry the import.');
            // No await may separate this journal from the DOM commit or rollback.
            const restoreDom = captureImportDomRollback();
            const undo = [...undoStack], redo = [...redoStack];
            restore = [captureCommentPinsRollback(), captureTrackerRollback(), captureTokenRollback(), restoreDom, () => {
              undoStack.splice(0, undoStack.length, ...undo);
              redoStack.splice(0, redoStack.length, ...redo);
            }];
            preview = (window as any).__dmPreviewSaved;
            mutated = true;
            routeStore.withoutScheduling(url, () => {
              setOverridesEnabled(true);
              restoreOriginalPreview();
              revertAllPageMutations();
              clearAllChanges(false);
              applyChangesPayload(incoming);
              clearAllTokenEdits();
              renderPageComments(savedComments);
              const p = buildChangesPayload(savedComments);
              clearAllLayoutGuides();
              undoStack.length = 0;
              redoStack.length = 0;
              requestStopFeedback();
              sendResponse({ ok: true, ...p, undoCount: 0, redoCount: 0 });
            });
          } catch (error) {
            const rollbackErrors: string[] = [];
            if (mutated) {
              for (const rollback of restore) {
                try { rollback(); } catch (e) { rollbackErrors.push(String(e)); }
              }
              (window as any).__dmPreviewSaved = preview;
            }
            if (sessionWritten || mutated) {
              try { await persistImportedSession(previousSession, url, ownership, true); } catch (e) { rollbackErrors.push(String(e)); }
            }
            if (commentsWritten) {
              try { await persistPageComments(previousComments, url, commentOwnership, true); } catch (e) { rollbackErrors.push(String(e)); }
            }
            if (rollbackErrors.length) throw Error(`${String(error)}; rollback failed: ${rollbackErrors.join('; ')}`);
            throw error;
          }
        } catch (err) {
          sendResponse({ ok: false, error: String(err) });
        } finally { importInProgress = false; }
      })();
      return true;
    }
    case 'GET_MEDIA': {
      const sid = getSelectedElementId();
      if (!sid) { sendResponse({ media: null }); break; }
      const el = getElementById(sid);
      if (!el) { sendResponse({ media: null }); break; }
      const tag = el.tagName.toLowerCase();
      const rasterToPngDataUrl = (source: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement, w: number, h: number): string | undefined => {
        if (!w || !h) return undefined;
        try {
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          const ctx = c.getContext('2d');
          if (!ctx) return undefined;
          ctx.drawImage(source, 0, 0, w, h);
          return c.toDataURL('image/png');
        } catch {
          return undefined;
        }
      };
      let media: any = null;
      if (tag === 'img') {
        const img = el as HTMLImageElement;
        const w = img.naturalWidth || Math.round(img.width) || 0;
        const h = img.naturalHeight || Math.round(img.height) || 0;
        const clipboardDataUrl = rasterToPngDataUrl(img, w, h);
        media = { kind: 'image', src: img.src, alt: img.alt, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, filename: (img.src.split('/').pop() || 'image').split('?')[0], ...(clipboardDataUrl ? { clipboardDataUrl } : {}) };
      } else if (tag === 'video') {
        const v = el as HTMLVideoElement;
        const w = v.videoWidth || Math.round(v.clientWidth) || 0;
        const h = v.videoHeight || Math.round(v.clientHeight) || 0;
        const clipboardDataUrl = rasterToPngDataUrl(v, w, h);
        media = { kind: 'video', src: v.currentSrc || v.src, poster: v.poster, ...(w && h ? { naturalWidth: w, naturalHeight: h } : {}), filename: ((v.currentSrc || v.src).split('/').pop() || 'video').split('?')[0], ...(clipboardDataUrl ? { clipboardDataUrl } : {}) };
      } else if (tag === 'audio') {
        const a = el as HTMLAudioElement;
        media = { kind: 'audio', src: a.currentSrc || a.src, filename: ((a.currentSrc || a.src).split('/').pop() || 'audio').split('?')[0] };
      } else if (tag === 'svg') {
        const svgMarkup = el.outerHTML;
        const blob = new Blob([svgMarkup], { type: 'image/svg+xml' });
        const url = URL.createObjectURL(blob);
        media = { kind: 'svg', src: url, markup: svgMarkup, filename: 'icon.svg', isObjectUrl: true, bytes: blob.size };
      } else if (tag === 'canvas') {
        // Canvas has no source file, so snapshot the rendered frame as a PNG
        // data URL (this covers gifs/animations painted to a canvas). A
        // cross-origin-tainted canvas throws on read — leave media null so
        // the panel honestly shows no download rather than a broken one.
        const c = el as HTMLCanvasElement;
        try {
          const dataUrl = c.toDataURL('image/png');
          media = { kind: 'image', src: dataUrl, clipboardDataUrl: dataUrl, naturalWidth: c.width, naturalHeight: c.height, filename: 'canvas.png' };
        } catch { media = null; }
      } else if (tag === 'source' || tag === 'picture') {
        const inner = el.querySelector('img, video, source');
        if (inner) {
          const src = (inner as any).src || (inner as any).srcset?.split(',')[0]?.trim().split(' ')[0] || '';
          const innerImg = inner.tagName.toLowerCase() === 'img' ? (inner as HTMLImageElement) : null;
          const clipboardDataUrl = innerImg ? rasterToPngDataUrl(innerImg, innerImg.naturalWidth || innerImg.width || 0, innerImg.naturalHeight || innerImg.height || 0) : undefined;
          if (src) media = { kind: 'image', src, filename: (src.split('/').pop() || 'image').split('?')[0], ...(clipboardDataUrl ? { clipboardDataUrl } : {}) };
        }
      } else {
        // Check for background-image
        const bg = window.getComputedStyle(el).backgroundImage;
        const m = bg.match(/url\(["']?([^"')]+)["']?\)/);
        if (m && m[1]) media = { kind: 'background', src: m[1], filename: (m[1].split('/').pop() || 'background').split('?')[0] };
        // Check for nested SVG / IMG
        const innerSvg = el.querySelector('svg');
        const innerImg = el.querySelector('img');
        if (innerSvg && !media) {
          const svgMarkup = innerSvg.outerHTML;
          const blob = new Blob([svgMarkup], { type: 'image/svg+xml' });
          const url = URL.createObjectURL(blob);
          media = { kind: 'svg', src: url, markup: svgMarkup, filename: 'icon.svg', isObjectUrl: true, bytes: blob.size };
        } else if (innerImg && !media) {
          const clipboardDataUrl = rasterToPngDataUrl(innerImg, innerImg.naturalWidth || innerImg.width || 0, innerImg.naturalHeight || innerImg.height || 0);
          media = { kind: 'image', src: innerImg.src, alt: innerImg.alt, filename: (innerImg.src.split('/').pop() || 'image').split('?')[0], ...(clipboardDataUrl ? { clipboardDataUrl } : {}) };
        }
      }
      // Resolve transferred bytes if we don't already have it. Prefer
      // PerformanceResourceTiming (no network — the browser already fetched
      // the resource). data: URLs are computed from the payload length.
      // Cross-origin / opaque responses leave bytes undefined and the panel
      // falls back to showing resolution + kind only.
      if (media && media.src && media.bytes === undefined) {
        media.bytes = resolveResourceBytes(media.src);
        if (media.bytes === undefined && /^data:/.test(media.src)) {
          const comma = media.src.indexOf(',');
          if (comma > -1) {
            const payload = media.src.slice(comma + 1);
            const isB64 = /;base64/i.test(media.src.slice(0, comma));
            media.bytes = isB64
              ? Math.floor(payload.length * 3 / 4) - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0)
              : decodeURIComponent(payload).length;
          }
        }
      }
      sendResponse({ media });
      break;
    }

    case 'EXPORT': {
      renderSiteExportText(msg.format).then(output => {
        sendResponse(msg.format === 'github' || msg.format === 'enhanced-github' ? { body: output } : { output });
      }, error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }

    // "Send to Agent" — stage the handoff marker and push it to the MCP
    // server so the agent's next get_changes sees it.
    case 'SEND_TO_AGENT': {
      if (!isConnected() || !isAgentConnected()) { sendResponse({ ok: false, error: 'No agent connected' }); break; }
      if (getFeedbackSessionView()?.state === 'implementing') { sendResponse({ ok: false, error: 'Agent is implementing the current round' }); break; }
      stageAgentHandoff().then(
        result => sendResponse({ ...result, supported: isLiveFeedbackSupported() }),
        () => sendResponse({ ok: false, error: 'Could not send feedback' }),
      );
      return true;
    }
    case 'GET_FEEDBACK_SESSION': {
      sendResponse({
        ok: true,
        supported: isLiveFeedbackSupported(),
        session: getFeedbackSessionView(),
      });
      break;
    }
    case 'STOP_FEEDBACK_SESSION': {
      stopFeedbackSessionFromUi().then(
        result => sendResponse({ ...result, supported: isLiveFeedbackSupported() }),
        () => sendResponse({ ok: false, error: 'Could not stop feedback' }),
      );
      return true;
    }

    case 'SCREENSHOT_ELEMENT': { const sid = getSelectedElementId(); if (sid) { captureElementScreenshot(sid).then(dataUrl => sendResponse({ dataUrl })); return true; } sendResponse({ dataUrl: null }); break; }
    case 'SCREENSHOT_VIEWPORT': { captureViewportScreenshotClean().then(dataUrl => sendResponse({ dataUrl })); return true; }
    case 'CAPTURE_REGION_IMAGES': {
      const regions = Array.isArray(msg.regions) ? msg.regions.filter((item: { id?: unknown; region?: { w?: number; h?: number } }) =>
        item && typeof item.id === 'string' && item.region && typeof item.region.w === 'number' && typeof item.region.h === 'number') : [];
      captureRegionScreenshots(regions).then(images => sendResponse({ images }), () => sendResponse({ images: [] }));
      return true;
    }
    case 'UPLOAD_IMAGE': { const sid = getSelectedElementId(); if (sid && msg.dataUrl) { const el = getElementById(sid); if (el?.tagName === 'IMG') (el as HTMLImageElement).src = msg.dataUrl; else if (el) { el.style.backgroundImage = `url(${msg.dataUrl})`; el.style.backgroundSize = 'cover'; } if (el) sendResponse({ info: { ...buildElementInfo(el), element: undefined } }); } sendResponse({ ok: true }); break; }

    // ── Source detection ──
    case 'GET_SOURCE_LOCATION': {
      const el = getElementById(msg.elementId || getSelectedElementId() || '');
      if (el) { const s = getSourceLocation(el); const h = getComponentHierarchy(el); sendResponse({ source: s, hierarchy: h }); }
      else sendResponse({ error: 'No element' });
      break;
    }
    case 'OPEN_IN_VSCODE': {
      if (msg.source) openInVSCode(msg.source);
      sendResponse({ ok: true }); break;
    }

    // ── Animation freeze (Alt+F) ──
    case 'TOGGLE_FREEZE': { toggleFreeze(); sendResponse({ frozen: isFrozen(), state: getAnimationState() }); break; }
    case 'GET_ANIMATION_STATE': { sendResponse({ state: getAnimationState() }); break; }

    // ── Multi-select ──
    case 'TOGGLE_MULTI_SELECT': {
      if (isMultiSelectActive()) disableMultiSelect();
      else enableMultiSelect();
      sendResponse({ active: isMultiSelectActive(), ids: getMultiSelectIds() });
      break;
    }
    case 'CLEAR_MULTI_SELECT': {
      clearMultiSelect();
      sendResponse({ active: isMultiSelectActive(), ids: [] });
      break;
    }
    case 'GET_MULTI_SELECT': {
      sendResponse({ active: isMultiSelectActive(), ids: getMultiSelectIds() });
      break;
    }
    case 'FIND_MATCHING': {
      const ids = msg.elementId ? findMatchingElements(msg.elementId) : [];
      sendResponse({ ids, count: ids.length });
      break;
    }
    // Panel-driven multi-select. The side panel computes the next set
    // from modifier-keyed layer clicks and pushes it here verbatim;
    // we enable multi-select mode if the set is non-empty, disable it
    // (which also clears overlays) otherwise. The result mirrors back
    // to the panel via MULTI_SELECT_UPDATE so any stragglers — e.g. an
    // ID we couldn't bind to a live element — get filtered in one round.
    case 'SET_MULTI_SELECT_IDS': {
      const ids: string[] = Array.isArray(msg.ids) ? msg.ids.filter((x: unknown) => typeof x === 'string') : [];
      if (ids.length === 0) {
        if (isMultiSelectActive()) disableMultiSelect();
      } else {
        if (!isMultiSelectActive()) enableMultiSelect();
        setMultiSelectIds(ids);
      }
      notifyPanel('MULTI_SELECT_UPDATE', { payload: { ids: getMultiSelectIds() } });
      sendResponse({ active: isMultiSelectActive(), ids: getMultiSelectIds() });
      break;
    }

    // Briefly flash a transitioned property to a contrast value so the user
    // can see the transition they just configured. Reads transition-property
    // and transition-duration from the live computed style (which includes
    // our managed-stylesheet rule).
    // Force a Motion interaction's state on the selected element so the
    // panel's Preview button plays the real transition without the user
    // hovering/focusing. Mirrors the `.dm-force-*` class baked into every
    // variant selector by the override engine.
    case 'FORCE_STATE': {
      const el = getElementById(msg.elementId || getSelectedElementId() || '');
      if (el && msg.state) {
        const cls = 'dm-force-' + String(msg.state).replace(/[^a-z-]/gi, '');
        if (msg.on) el.classList.add(cls); else el.classList.remove(cls);
      } else if (el && !msg.on) {
        // Clear any lingering force classes when state is unspecified.
        for (const c of Array.from(el.classList)) if (c.startsWith('dm-force-')) el.classList.remove(c);
      }
      sendResponse({ ok: true });
      break;
    }

    // A discrete display transition can defer display:none, so remount the same
    // node to reset its before-change style without losing listeners or identity.
    case 'REPLAY_APPEAR': {
      const el = getElementById(msg.elementId || getSelectedElementId() || '');
      if (el?.parentNode) {
        const parent = el.parentNode;
        const next = el.nextSibling;
        el.remove();
        void el.offsetHeight;
        parent.insertBefore(el, next);
      }
      sendResponse({ ok: true });
      break;
    }

    case 'PREVIEW_TRANSITION_RULE': {
      const sid = getSelectedElementId();
      if (sid) {
        const el = getElementById(sid);
        if (el) {
          const cs = window.getComputedStyle(el);
          const propRaw = (cs.transitionProperty || 'all').split(',')[0].trim();
          const property = propRaw === 'all' || propRaw === '' ? 'opacity' : propRaw;
          const flash: Record<string, string> = {
            opacity: '0.25',
            transform: 'translateY(-12px)',
            'background-color': 'rgba(255, 200, 0, 0.65)',
            color: 'rgba(255, 100, 100, 1)',
            'border-color': 'rgba(255, 100, 100, 1)',
            'box-shadow': '0 0 0 4px rgba(59, 130, 246, 0.6)',
            width: 'calc(100% - 24px)',
            height: 'calc(100% - 24px)',
          };
          const flashVal = flash[property];
          if (flashVal !== undefined) {
            const durStr = (cs.transitionDuration || '0.3s').split(',')[0].trim();
            const durMs = durStr.endsWith('ms')
              ? parseFloat(durStr)
              : parseFloat(durStr) * 1000;
            const wait = Math.max(250, isNaN(durMs) ? 300 : durMs) + 80;
            (el.style as any)[property] = flashVal;
            setTimeout(() => { (el.style as any)[property] = ''; }, wait);
          }
        }
      }
      sendResponse({ ok: true });
      break;
    }

    // User-origin important rules outrank inline styles, so restart the timeline.
    case 'PREVIEW_ANIMATION': {
      const sid = getSelectedElementId();
      if (sid) {
        const el = getElementById(sid);
        if (el) {
          // Firefox's injected USER sheets do not give layered replay priority over editor rules.
          // Unlayered specificity must exceed base and state variants; fill exposes completed animations.
          const css = `[data-dm-id="${CSS.escape(sid)}"][data-dm-id][data-dm-id][data-dm-id] { animation-fill-mode: both !important; }`;
          void withTemporaryUserStyles(css, () => {
            for (const animation of el.getAnimations()) {
              if (!(animation instanceof CSSAnimation)) continue;
              const paused = animation.playState === 'paused' || isFrozen();
              animation.currentTime = 0;
              if (!paused) animation.play();
            }
          }).then(() => sendResponse({ ok: true }))
            .catch(error => sendResponse({ ok: false, error: String(error) }));
          return true;
        }
      }
      sendResponse({ ok: true });
      break;
    }

    // ── Phase 5: Design/Layout ──
    case 'GET_COMPONENTS': { sendResponse({ components: getComponentsByCategory(msg.category) }); break; }
    case 'PLACE_COMPONENT': {
      if (msg.html && msg.parentId) { const id = placeComponent(msg.html, msg.parentId); sendResponse({ elementId: id }); }
      else sendResponse({ error: 'Missing html or parentId' }); break;
    }

    case 'GET_DESIGN_TOKENS': {
      sendResponse({ tokens: getTokenIndex().tokens });
      break;
    }

    case 'GET_PAGE_FONTS': {
      sendResponse({ fonts: detectPageFonts() });
      break;
    }

    // ── Keyboard shortcuts ──
    case 'GET_SHORTCUTS': { sendResponse({ shortcuts: getShortcuts() }); break; }

    case 'GET_COMPUTED_CSS': {
      const el = getElementById(msg.elementId || getSelectedElementId() || '');
      sendResponse({ css: el ? getComputedStylesBlock(el) : '' }); break;
    }

    case 'GET_EFFECTIVE_BG': {
      // Walks the ancestor chain for the first opaque backgroundColor.
      // Side panel calls this when computing contrast — the element's
      // own background is transparent and we need the actual painted
      // colour behind it. Falls back to #FFFFFF at the viewport.
      const el = getElementById(msg.elementId || getSelectedElementId() || '');
      if (!el) { sendResponse({ ok: false, color: null }); break; }
      let cur: Element | null = el;
      let result: string | null = null;
      while (cur && cur !== document.documentElement) {
        const bg = getComputedStyle(cur).backgroundColor;
        if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
          result = bg;
          break;
        }
        cur = cur.parentElement;
      }
      if (!result && document.documentElement) {
        const htmlBg = getComputedStyle(document.documentElement).backgroundColor;
        if (htmlBg && htmlBg !== 'transparent' && htmlBg !== 'rgba(0, 0, 0, 0)') {
          result = htmlBg;
        }
      }
      sendResponse({ ok: true, color: result || '#FFFFFF' });
      break;
    }

    case 'PREVIEW_ORIGINAL': {
      if ((window as any).__dmPreviewSaved) { sendResponse({ ok: true }); break; }
      try {
        const retained = new Map<string, HTMLElement>();
        for (const entry of undoStack) {
          if (entry.kind === 'delete-group') for (const [id, el] of entry.elements) retained.set(id, el);
        }
        (window as any).__dmPreviewSaved = previewOriginal(retained);
        hideCommentPins();
        sendResponse({ ok: true });
      } catch (error) { sendResponse({ ok: false, error: String(error) }); }
      break;
    }

    case 'RESTORE_CHANGES': {
      restoreOriginalPreview();
      void showCommentPins();
      sendResponse({ ok: true }); break;
    }

    case 'BATCH_APPLY_CHANGE': {
      const change = getStyleChanges().find(c => c.id === msg.changeId);
      if (change) {
        for (const elId of findMatchingElements(change.elementId)) {
          if (elId !== change.elementId) {
            applyStyleChange(elId, change.property, change.newValue);
          }
        }
      }
      getChangesPayload().then(p => sendResponse({ ok: true, ...p })).catch(error => sendResponse({ ok: false, error: String(error) })); return true;
      break;
    }

    case 'TOGGLE_VISIBILITY': {
      if (typeof msg.elementId === 'string') toggleElementVisibility(msg.elementId);
      getChangesPayload().then(p => sendResponse({ ok: true, ...p, undoCount: undoStack.length, redoCount: redoStack.length })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
    }

    case 'REORDER_LAYER': {
      const source = getElementById(msg.sourceId);
      const target = getElementById(msg.targetId);
      // Three positions: 'before' / 'after' insert as siblings of target;
      // 'inside' makes source the last child of target (indent). Outdent
      // is handled naturally by dropping into an ancestor row's middle
      // band — same code path, just a higher target.
      const rawPos = msg.position;
      const position: 'before' | 'after' | 'inside' =
        rawPos === 'inside' || rawPos === 'after' ? rawPos : 'before';
      // Reject drops where target is inside the dragged subtree (would
      // detach source from the document). Walk target's ancestors up
      // looking for source. Equality is also rejected.
      const isDescendant = (() => {
        if (!source || !target) return false;
        if (source === target) return true;
        for (let p: Element | null = target; p; p = p.parentElement) {
          if (p === source) return true;
        }
        return false;
      })();
      const canDropInside = position === 'inside' ? !!source && !!target : true;
      const canDropSibling = position !== 'inside' ? !!source && !!target && !!target.parentElement : true;
      if (source && target && !isDescendant && canDropInside && canDropSibling) {
        const dmAttrParent = (p: HTMLElement | null) =>
          p && p !== document.body && p !== document.documentElement ? getOrAssignId(p) : undefined;
        let origin: { parentSelector: string; index: number; parentId?: string } | undefined;
        if (source.parentElement) {
          origin = {
            parentSelector: generateSelector(source.parentElement),
            index: Array.from(source.parentElement.children).indexOf(source),
            parentId: dmAttrParent(source.parentElement),
          };
        }
        // Compute the destination parent + the node we insert before.
        // For 'inside' the target itself is the parent and we append.
        const parent: HTMLElement = position === 'inside' ? target : target.parentElement!;
        const beforeNode: Node | null =
          position === 'inside' ? null
          : position === 'after' ? target.nextSibling
          : target;
        if (parent === source.parentNode && (beforeNode === source || beforeNode === source.nextSibling)) {
          getChangesPayload().then(p => sendResponse({ ok: true, ...p })).catch(error => sendResponse({ ok: false, error: String(error) }));
          return true;
        }
        const finishMove = beginMove(source, msg.sourceId);
        parent.insertBefore(source, beforeNode);
        // Bring the moved row into view so the user sees where it landed.
        try { source.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch {}
        const sourceSelector = generateSelector(source);
        const parentSelector = generateSelector(parent);
        const index = Array.from(parent.children).indexOf(source);
        recordDomChange(
          msg.sourceId, sourceSelector, 'move', source.tagName.toLowerCase(),
          undefined,
          { parentSelector, index, parentId: dmAttrParent(parent) },
          origin,
        );
        const command = finishMove();
        if (command) { undoStack.push(command); redoStack.length = 0; }
        // Keep the moved element selected so the Design tab + breadcrumb
        // follow the move; without this the panel still points at the
        // pre-move ancestor selection.
        setSelectedElementId(msg.sourceId);
        const info = buildElementInfo(source);
        onElementSelected(info);
      }
      getChangesPayload().then(p => sendResponse({ ok: true, ...p })).catch(error => sendResponse({ ok: false, error: String(error) }));
      return true;
      break;
    }

    default: return false;
  }
  return true;
}

// Build the list of fonts to surface in the Typography → Font dropdown.
// Two sources, deduped + sorted: every `font-family` declared in the page's
// own stylesheets, plus a curated set of web-safe / system fallbacks. The
// first family in each comma-separated stack is what the user picks; the
// `value` field keeps the full stack so applying it preserves fallbacks.
function detectPageFonts(): Array<{ value: string; label: string }> {
  const seen = new Map<string, string>(); // primary-family-lowercase → full stack
  const isSystemKeyword = (s: string) =>
    /^(inherit|initial|unset|revert|revert-layer)$/i.test(s.trim());
  const addStack = (raw: string) => {
    const stack = (raw || '').trim();
    if (!stack || isSystemKeyword(stack)) return;
    // Skip stacks that contain unresolved CSS variables — `var(--font-primary)`
    // shouldn't appear as a font choice in the dropdown.
    if (/var\(/i.test(stack)) return;
    const first = stack.split(',')[0].trim().replace(/^["']|["']$/g, '');
    if (!first) return;
    // Skip primary-family values that look like CSS keywords or expressions.
    if (/^(var|calc|attr|env|--|inherit|initial|unset|revert)\b/i.test(first)) return;
    const key = first.toLowerCase();
    if (!seen.has(key)) seen.set(key, stack);
  };
  // Walk every accessible stylesheet rule for font-family declarations.
  try {
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        const rules = Array.from(sheet.cssRules || []);
        for (const rule of rules) {
          if (rule instanceof CSSStyleRule) {
            const ff = rule.style.getPropertyValue('font-family');
            if (ff) addStack(ff);
          }
        }
      } catch {} // cross-origin sheet — skip
    }
  } catch {}
  // Curated fallbacks so the dropdown is always useful, even on a vanilla page.
  const fallbacks = [
    'system-ui, sans-serif',
    'Arial, Helvetica, sans-serif',
    'Helvetica, Arial, sans-serif',
    'Georgia, serif',
    'Times New Roman, Times, serif',
    'Courier New, Courier, monospace',
    'Verdana, Geneva, sans-serif',
    'Trebuchet MS, sans-serif',
    'Tahoma, Geneva, sans-serif',
    'Impact, Charcoal, sans-serif',
    'Comic Sans MS, cursive',
    'monospace',
    'serif',
    'sans-serif',
  ];
  for (const f of fallbacks) addStack(f);
  // Stable order: page-detected first (insertion order from the rules walk)
  // then fallbacks. `seen` already preserves insertion order.
  return Array.from(seen.entries()).map(([key, stack]) => {
    const primary = stack.split(',')[0].trim().replace(/^["']|["']$/g, '');
    return { value: stack, label: primary };
  });
}

// Forward comment bubble clicks to sidepanel
window.addEventListener('dm-comment-clicked', (e: any) => {
  const detail = e.detail;
  if (detail && (detail.id || detail.commentId)) {
    notifyPanel('COMMENT_BUBBLE_CLICKED', { commentId: detail.id || detail.commentId });
  }
});

// Pin drag → persist offset, then notify the side panel so the Changes
// tab updates without a full re-fetch.
window.addEventListener('dm-comment-pin-dragged', (e: any) => {
  const detail = e.detail;
  if (!detail?.commentId || !detail?.offset) return;
  setCommentPinOffset(detail.commentId, detail.offset).then(() => {
    notifyPanel('CHANGES_UPDATE', {});
  }).catch(error => {
    notifyPanel('COMMENT_ERROR', { error: String(error) });
    void showCommentPins().catch(() => {});
  });
});

// Debug surface for the test fixture and ad-hoc inspection from DevTools.
// Inspect what the extension thinks is applied without guessing.
(window as any).__dm = {
  dump: () => ({
    styleChanges: getStyleChanges(),
    textChanges: getTextChanges(),
    domChanges: getDomChanges(),
  }),
  applied: () => {
    const el = document.getElementById('dm-applied-styles');
    return el?.textContent ?? '';
  },
};

console.debug(`[Design Mode] Content script loaded (v${browser.runtime.getManifest().version}). All phases active.`);
