// ============================================================
// Design Mode — Background (service worker on Chrome, event page on Firefox)
// Opens the side panel / sidebar on action click, relays messages.
// Pins to the tab that was active when the panel opened.
// Auto-activates design mode (with inspect) on open.
// ============================================================
import '../platform/polyfill';
import { IS_FIREFOX, IS_SAFARI } from '../platform/target';
import { installInspectorBridge } from '../inspector/bridge-background';
import { replaceUserStyles } from './user-styles';
import { createAnalytics, isAnalyticsSender, type DataPermissions } from '../platform/analytics';
import { analyticsConfig } from '../platform/analytics-config';
import { createCommentStore, COMMENT_STORE_ERROR, COMMENT_PAGE_ERROR } from './comment-store';
import { createSessionStore } from './session-store';
import type { OpenRouteResponse } from '@shared/messages';
import { readPageComponentContexts } from '../content/page-component-context';
import { parseSseFrame, planReconnect } from '../content/cloud-stream';
import { buildCloudSessionSummary } from '../content/mcp-items';
import { openPanel, setActionOpensPanel, createFirefoxDock } from '../platform/panel';
import {
  detectLaunchCapabilities, supportedLaunchSurface,
  DEFAULT_LAUNCH_SURFACE,
  LAUNCH_SURFACE_KEY,
  parseLaunchSurface,
  type LaunchSurface,
} from '../platform/launch-surface';

const analytics = createAnalytics(analyticsConfig, {
  readConsent: async () => undefined,
  permissions: () => IS_FIREFOX ? browser.permissions.getAll() as Promise<DataPermissions> : Promise.resolve({}),
  storage: browser.storage.local,
  firefox: IS_FIREFOX, safari: IS_SAFARI, manifest: browser.runtime.getManifest(), fetch: (...args) => fetch(...args),
});
browser.permissions.onRemoved.addListener(() => {
  if (IS_FIREFOX) analytics.stop();
});
browser.permissions.onAdded.addListener(() => {
  if (IS_FIREFOX) analytics.refresh();
});
const commentStore = createCommentStore(browser.storage.local, browser.storage.session || browser.storage.local);
const sessionStore = createSessionStore(browser.storage.session || browser.storage.local);
const tabStates = new Map<number, { enabled: boolean; connected: boolean }>();
const captureGenerations = new Map<number, number>();
browser.tabs.onUpdated.addListener((id, info) => {
  if (info.url || info.status === 'loading') captureGenerations.set(id, (captureGenerations.get(id) ?? 0) + 1);
});
browser.tabs.onRemoved.addListener(id => captureGenerations.delete(id));
let pinnedTabId: number | null = null;
let pinnedTabUrl: string | null = null;

// Every connected panel surface (the native Chrome side panel AND any popped-out
// floating window) opens a `sidepanel` port. We bind each port to the browser
// TAB it controls, so multiple surfaces across tabs/windows route correctly.
// "Is a panel open for tab X" = any port in this map bound to X.
const panelPorts = new Map<chrome.runtime.Port, number>();
type PanelSurface = 'panel' | 'popout' | 'pip';
const panelSurfaces = new Map<chrome.runtime.Port, PanelSurface>();
function panelsForTab(tabId: number): number {
  let n = 0;
  for (const t of panelPorts.values()) if (t === tabId) n++;
  return n;
}

// Background-owned Cloud MCP SSE stream (Fix 4).
// Keeping the `/api/extension/stream` connection in the extension service worker
// rather than inside individual tab content scripts ensures:
//   1. Page reloads (`Cmd+R`) and route navigations never drop the SSE stream.
//   2. Multiple open tabs never race to `LPOP` from the same `inbound:{tenantId}` queue.
//   3. Backgrounded tab renderer throttling does not stall incoming tool calls.
let bgCloudSseAbort: AbortController | null = null;
let bgCloudToken: string | null = null;
let bgCloudBaseUrl: string | null = null;
let bgCloudConnected = false;
let bgCloudAgentConnected = false;
let bgCloudLastActivityAt = 0;
let bgCloudStartedAt = Date.now();

function isBgCloudConnected(): boolean {
  return bgCloudConnected && !!bgCloudSseAbort && !bgCloudSseAbort.signal.aborted && Date.now() - bgCloudLastActivityAt < 60_000;
}

function broadcastBgCloudStatus() {
  const connected = isBgCloudConnected();
  const agent = connected && bgCloudAgentConnected;
  const tabIds = new Set<number>(panelPorts.values());
  if (pinnedTabId != null) tabIds.add(pinnedTabId);
  for (const tabId of tabIds) {
    try {
      browser.tabs.sendMessage(tabId, {
        type: 'CLOUD_STREAM_STATUS',
        connected,
        agentConnected: agent,
      }).catch(() => {});
    } catch {}
  }
  try {
    browser.runtime.sendMessage({ type: 'AGENT_PRESENCE_UPDATE', connected: agent }).catch(() => {});
  } catch {}
}

function setBgCloudConnected(next: boolean) {
  bgCloudLastActivityAt = next ? Date.now() : 0;
  if (bgCloudConnected === next) return;
  bgCloudConnected = next;
  if (!next) bgCloudAgentConnected = false;
  broadcastBgCloudStatus();
}

function setBgCloudAgentConnected(next: boolean) {
  const effective = isBgCloudConnected() && next;
  if (bgCloudAgentConnected === effective) return;
  bgCloudAgentConnected = effective;
  broadcastBgCloudStatus();
}

function stopBackgroundCloudStream() {
  if (bgCloudSseAbort) {
    try { bgCloudSseAbort.abort(); } catch {}
    bgCloudSseAbort = null;
  }
  bgCloudToken = null;
  bgCloudBaseUrl = null;
  setBgCloudConnected(false);
}

function postToCloudInbox(msg: object, overrideUrl?: string | null, overrideToken?: string | null) {
  const baseUrl = (overrideUrl || bgCloudBaseUrl || '').replace(/\/$/, '');
  const token = overrideToken || bgCloudToken;
  if (!baseUrl || !token) return;
  void fetch(`${baseUrl}/api/extension/inbox`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: JSON.stringify(msg),
    keepalive: true,
  }).catch(() => {});
}

async function resolveActiveCloudTargetTabId(): Promise<number | null> {
  if (pinnedTabId != null && panelsForTab(pinnedTabId) > 0) return pinnedTabId;
  for (const tabId of panelPorts.values()) return tabId;
  if (pinnedTabId != null) return pinnedTabId;
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    return tab?.id ?? null;
  } catch {
    return null;
  }
}

async function forwardCloudRelayToTab(msg: any): Promise<boolean> {
  const deadline = Date.now() + 3_500;
  while (Date.now() < deadline) {
    const tabId = await resolveActiveCloudTargetTabId();
    if (tabId == null) break;
    try {
      const tab = await browser.tabs.get(tabId);
      if (tab.status === 'loading') {
        await new Promise(r => setTimeout(r, 150));
        continue;
      }
      const res = await browser.tabs.sendMessage(tabId, { type: 'CLOUD_RELAY_DISPATCH', msg }, { frameId: 0 });
      if (res && res.ok) return true;
      if (res && res.stale) {
        await new Promise(r => setTimeout(r, 150));
        continue;
      }
    } catch {
      try {
        await injectContentScript(tabId);
        await browser.tabs.sendMessage(tabId, { type: 'ACTIVATE_DESIGN_MODE' }, { frameId: 0 });
        const res = await browser.tabs.sendMessage(tabId, { type: 'CLOUD_RELAY_DISPATCH', msg }, { frameId: 0 });
        if (res && res.ok) return true;
      } catch {}
    }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

async function dispatchBackgroundRelayMessage(msg: any) {
  if (!msg || typeof msg.type !== 'string') return;
  if (msg.type === 'AGENT_PRESENCE') {
    setBgCloudAgentConnected(!!msg.payload?.connected);
    return;
  }
  if (msg.type === 'HELLO') {
    if (msg.payload?.agentConnected) setBgCloudAgentConnected(true);
    return;
  }
  if (msg.requestId) {
    postToCloudInbox({ type: 'RELAY_ACK', responseTo: msg.requestId });
  }
  const delivered = await forwardCloudRelayToTab(msg);
  if (delivered || !msg.requestId) return;

  // Fallback when the pinned tab is mid-navigation or on an unscriptable URL:
  // answer CLOUD_GET_SESSION_SUMMARY directly from background state so health
  // checks never time out while a page reloads.
  if (msg.type === 'CLOUD_GET_SESSION_SUMMARY') {
    const tabId = await resolveActiveCloudTargetTabId();
    let pageUrl = pinnedTabUrl || 'about:blank';
    let pageTitle = '';
    if (tabId != null) {
      try {
        const tab = await browser.tabs.get(tabId);
        pageUrl = tab.url || pageUrl;
        pageTitle = tab.title || '';
      } catch {}
    }
    postToCloudInbox({
      type: 'RELAY_RESPONSE',
      responseTo: msg.requestId,
      payload: buildCloudSessionSummary({
        pageUrl,
        pageTitle,
        startedAt: bgCloudStartedAt,
        lastActivity: Date.now(),
        totalStyleChanges: 0,
        totalTextChanges: 0,
        totalDomChanges: 0,
        totalComments: 0,
        pendingHandoff: null,
      }),
    });
    return;
  }
  postToCloudInbox({
    type: 'RELAY_RESPONSE',
    responseTo: msg.requestId,
    payload: {
      errorCode: 'tab_unavailable_or_reloading',
      error: 'Active browser tab is reloading or unavailable. Try again in a moment.',
    },
  });
}

async function runBackgroundCloudStream(token: string, baseUrl: string, controller: AbortController) {
  let backoff = 1000;
  let streamErrReported = false;
  const streamMode = baseUrl.includes('designmode.app') ? 'cloud' : 'self-hosted';
  const current = () => bgCloudSseAbort === controller && !controller.signal.aborted && panelPorts.size > 0;
  while (current()) {
    let reconnectRequested = false;
    let openedAt = Date.now();
    let helloReceived = false;
    const attempt = new AbortController();
    const abort = () => attempt.abort();
    controller.signal.addEventListener('abort', abort, { once: true });
    let idleTimer: ReturnType<typeof setTimeout>;
    const armIdleTimer = (ms = 60_000) => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (current()) setBgCloudConnected(false);
        attempt.abort();
      }, ms);
    };
    armIdleTimer(bgCloudConnected ? 5_000 : 60_000);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const resp = await fetch(`${baseUrl}/api/extension/stream?ack=1`, {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'text/event-stream' },
        signal: attempt.signal,
      });
      if (!current()) { void resp.body?.cancel().catch(() => {}); return; }
      if (!resp.ok || !resp.body || resp.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
        if (resp.status === 401) {
          setBgCloudConnected(false);
          if (!streamErrReported) {
            streamErrReported = true;
            void analytics.capture({ feature: 'mcp_state', outcome: 'failure', mode: streamMode, reason: 'rejected', error_code: 'auth_token_invalid' });
          }
          return;
        }
        if (!streamErrReported) {
          streamErrReported = true;
          void analytics.capture({
            feature: 'mcp_state',
            outcome: 'failure',
            mode: streamMode,
            reason: 'unavailable',
            error_code: resp.status >= 500 ? 'http_5xx' : 'http_4xx',
          });
        }
        throw new Error(`stream status ${resp.status}`);
      }
      openedAt = Date.now();
      reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (current() && !attempt.signal.aborted) {
        const { value, done } = await reader.read();
        if (!current() || attempt.signal.aborted || done) break;
        if (helloReceived) {
          bgCloudLastActivityAt = Date.now();
          armIdleTimer();
        }
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = parseSseFrame(buf.slice(0, idx));
          buf = buf.slice(idx + 2);
          if (frame.event === 'hello') {
            let hello;
            try { hello = JSON.parse(frame.data); } catch { continue; }
            if (typeof hello?.version !== 'string' || !hello.version || hello.version.length > 64) continue;
            helloReceived = true;
            streamErrReported = false;
            backoff = 1000;
            setBgCloudConnected(true);
            armIdleTimer();
          } else if (helloReceived) {
            if (frame.event === 'reconnect') reconnectRequested = true;
            else if (frame.event === 'relay' && frame.data) {
              try { void dispatchBackgroundRelayMessage(JSON.parse(frame.data)); } catch {}
            }
          }
        }
      }
    } catch {
      if (!current()) return;
    } finally {
      clearTimeout(idleTimer!);
      controller.signal.removeEventListener('abort', abort);
      attempt.abort();
      void reader?.cancel().catch(() => {});
      if (current() && (!reconnectRequested || Date.now() - openedAt < 5_000)) setBgCloudConnected(false);
    }
    if (!current()) return;
    const plan = planReconnect({ reconnectRequested, streamOpenMs: Date.now() - openedAt, backoffMs: backoff });
    backoff = plan.backoffMs;
    if (plan.delayMs > 0) await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); controller.signal.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, plan.delayMs);
      controller.signal.addEventListener('abort', finish, { once: true });
    });
  }
}

async function syncBackgroundCloudStreamFromStorage(forceRestart = false) {
  if (IS_SAFARI) return;
  if (panelPorts.size === 0) {
    stopBackgroundCloudStream();
    return;
  }
  try {
    const conf = await browser.storage.local.get(['dm-mcp-mode', 'dm-mcp-cloud-token', 'dm-mcp-cloud-url', 'dm-mcp-auto-connect']);
    if (panelPorts.size === 0) { stopBackgroundCloudStream(); return; }
    const mode = (conf['dm-mcp-mode'] as 'local' | 'cloud' | 'self-hosted' | undefined) || 'cloud';
    if (mode === 'local' || (!forceRestart && conf['dm-mcp-auto-connect'] === false && !bgCloudSseAbort)) {
      stopBackgroundCloudStream();
      return;
    }
    const token = typeof conf['dm-mcp-cloud-token'] === 'string' ? conf['dm-mcp-cloud-token'] : '';
    const rawUrl = typeof conf['dm-mcp-cloud-url'] === 'string' && conf['dm-mcp-cloud-url']
      ? conf['dm-mcp-cloud-url']
      : (mode === 'cloud' ? 'https://mcp.designmode.app' : '');
    const baseUrl = rawUrl.replace(/\/$/, '');
    if (!token || !baseUrl) {
      stopBackgroundCloudStream();
      return;
    }
    if (!forceRestart && bgCloudSseAbort && !bgCloudSseAbort.signal.aborted && bgCloudToken === token && bgCloudBaseUrl === baseUrl) {
      broadcastBgCloudStatus();
      return;
    }
    stopBackgroundCloudStream();
    bgCloudToken = token;
    bgCloudBaseUrl = baseUrl;
    bgCloudStartedAt = Date.now();
    const controller = new AbortController();
    bgCloudSseAbort = controller;
    void runBackgroundCloudStream(token, baseUrl, controller);
  } catch {
    stopBackgroundCloudStream();
  }
}

// Tabs mid-swap between surfaces (side panel ⇄ floating window). While a tab
// is here, the disconnect of the OLD surface must NOT deactivate it — the new
// surface is about to (or just did) connect. Cleared when any port re-binds
// the tab, or after a safety timeout.
const transitioningTabs = new Set<number>();
// windowId → bound tabId, for floating pop-out windows we created.
const popoutWindows = new Map<number, number>();
const firefoxDock = IS_FIREFOX ? createFirefoxDock(browser) : null;

// The target tab for the message currently being handled. Set synchronously
// at the top of the onMessage listener from `msg.targetTabId` (the panel
// stamps every SP_* with the tab it's bound to), and read synchronously at
// the top of `forwardToPinnedTab` before any await — so concurrent messages
// can't corrupt each other's routing.
let currentTargetTab: number | null = null;

let launchSurfaceReady = false;
void readLaunchSurface().then((surface) => {
  applyLaunchSurface(surface);
  launchSurfaceReady = true;
});
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[LAUNCH_SURFACE_KEY]) return;
  applyLaunchSurface(parseLaunchSurface(changes[LAUNCH_SURFACE_KEY].newValue));
  launchSurfaceReady = true;
});

browser.runtime.onInstalled.addListener((details) => {
  if (!IS_FIREFOX && !IS_SAFARI && details.reason === 'install') setActionOpensPanel(true);
});

function restoreLaunchSurfaceFromGesture(tab?: chrome.tabs.Tab): void {
  // A Chrome API callback preserves the command/action gesture; awaiting
  // storage and then querying the active tab can make sidePanel.open reject.
  chrome.storage.local.get(LAUNCH_SURFACE_KEY, (stored) => {
    applyLaunchSurface(parseLaunchSurface(stored[LAUNCH_SURFACE_KEY]));
    launchSurfaceReady = true;
    handleActionOrCommand(tab);
  });
}

browser.action.onClicked.addListener((tab) => {
  if (IS_SAFARI) return;
  if (IS_FIREFOX) {
    handleActionOrCommand(tab);
    return;
  }
  if (!launchSurfaceReady) {
    restoreLaunchSurfaceFromGesture(tab);
    return;
  }
  handleActionOrCommand(tab);
});

// storage.session defaults to trusted (extension-page) contexts only; the
// change-tracker's session persistence runs in content scripts, which count
// as untrusted. Without this, every persist/load rejects with "Access to
// storage is not allowed from this context".
// setAccessLevel is Chrome-only (not in the polyfill / Firefox). On Firefox
// content-script session writes fall back to storage.local (change-tracker).
if (chrome.storage?.session?.setAccessLevel) {
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }).catch(() => {});
}

// Returns false for URLs Chrome blocks extensions from scripting —
// chrome:// internal pages, the Web Store, devtools, etc. Used to skip
// inject + activate cleanly so the console stays quiet on those tabs.
function isScriptableUrl(url: string | undefined | null): boolean {
  if (!url) return false;
  if (url.startsWith('chrome://')) return false;
  if (url.startsWith('chrome-extension://')) return false;
  if (url.startsWith('moz-extension://')) return false;
  if (url.startsWith('chrome-search://')) return false;
  if (url.startsWith('chrome-untrusted://')) return false;
  if (url.startsWith('devtools://')) return false;
  if (url.startsWith('edge://')) return false;
  if (url.startsWith('about:')) return false;
  try {
    const u = new URL(url);
    if (u.hostname === 'chromewebstore.google.com') return false;
    if (u.hostname === 'chrome.google.com' && u.pathname.startsWith('/webstore')) return false;
  } catch {}
  return true;
}

// file:// pages are scriptable only when the user enables the per-extension
// "Allow access to file URLs" toggle — no manifest key can grant it.
async function isFileAccessBlocked(url: string | undefined | null): Promise<boolean> {
  if (!url?.startsWith('file:')) return false;
  try {
    return !(await chrome.extension.isAllowedFileSchemeAccess());
  } catch {
    // Deprecated namespace — if it ever disappears from the SW, fall
    // through to injection; the unreachable-content-script path below
    // still flags file: tabs as blocked.
    return false;
  }
}

// A panel surface connected. Bind it to a tab and auto-activate that tab.
// The native side panel connects as `sidepanel` (binds to the active tab in
// the current window). A popped-out floating window connects as
// `sidepanel:<tabId>` (binds to the tab it was popped out from).
browser.runtime.onConnect.addListener((port) => {
  if (IS_SAFARI) return;
  if (!port.sender || !isAnalyticsSender(port.sender, browser.runtime)
    || !/^sidepanel(?::\d+(?::(?:pip|popout|panel))?)?$/.test(port.name)) return;

  let disconnected = false;
  let activationTimer: ReturnType<typeof setTimeout> | undefined;
  const [, explicitTabValue, explicitSurface] = port.name.split(':');
  const explicitTab = explicitTabValue ? Number(explicitTabValue) : NaN;
  if (explicitTabValue && !Number.isSafeInteger(explicitTab)) return;
  const panelSurface: PanelSurface = explicitSurface === 'panel' ? 'panel' : explicitSurface === 'pip'
    ? 'pip'
    : Number.isInteger(explicitTab) ? 'popout' : 'panel';

  (async () => {
    let tabId: number | null = Number.isInteger(explicitTab) ? explicitTab : null;
    let tabUrl: string | null = null;
    if (tabId != null) {
      try { tabUrl = (await browser.tabs.get(tabId)).url || null; } catch { return; }
    }
    if (disconnected) return;
    if (tabId == null) {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id ?? null;
      tabUrl = tab?.url ?? null;
    }
    if (disconnected) return;
    if (tabId == null) {
      try { port.postMessage({ type: 'INIT_STATE', enabled: false, connected: false }); } catch {}
      return;
    }

    panelPorts.set(port, tabId);
    panelSurfaces.set(port, panelSurface);
    transitioningTabs.delete(tabId); // a surface re-bound — swap complete
    pinnedTabId = tabId; pinnedTabUrl = tabUrl; // legacy fallback for forward routing
    void syncBackgroundCloudStreamFromStorage();

    if (!isScriptableUrl(tabUrl)) {
      try { port.postMessage({ type: 'INIT_STATE', enabled: false, connected: false, pinnedUrl: tabUrl, tabId, pageUnavailable: true }); } catch {}
      return;
    }
    if (await isFileAccessBlocked(tabUrl)) {
      try { port.postMessage({ type: 'INIT_STATE', enabled: false, connected: false, fileAccessBlocked: true, pinnedUrl: tabUrl, tabId }); } catch {}
      return;
    }
    if (disconnected) return;
    try { await injectContentScript(tabId); } catch {}
    if (disconnected) return;
    activationTimer = setTimeout(async () => {
      if (disconnected) return;
      try {
        await browser.tabs.sendMessage(tabId!, { type: 'ACTIVATE_DESIGN_MODE' });
        if (disconnected) return;
        const state = await browser.tabs.sendMessage(tabId!, { type: 'GET_STATE' });
        if (disconnected) return;
        try { port.postMessage({ type: 'INIT_STATE', ...state, pinnedUrl: tabUrl, tabId }); } catch {}
        if (explicitSurface === 'panel') void firefoxDock?.ready(tabId!, () => !disconnected && panelPorts.get(port) === tabId).catch(() => {});
      } catch (err) {
        const m = String((err as any)?.message || err);
        if (!/Could not establish connection|Receiving end does not exist/i.test(m)) {
          console.error('[DM] Auto-activate failed:', err);
        }
        // Unreachable content script on a file: tab means Chrome denied
        // injection — the file-access toggle is off, whatever the
        // isAllowedFileSchemeAccess pre-check said.
        const blocked = !!tabUrl?.startsWith('file:');
        try { port.postMessage({ type: 'INIT_STATE', enabled: false, connected: false, fileAccessBlocked: blocked, pageUnavailable: !blocked, pinnedUrl: tabUrl, tabId }); } catch {}
      }
    }, 300);
  })().catch(() => { /* tab query racing SW teardown — no point logging */ });

  port.onDisconnect.addListener(() => {
    disconnected = true;
    clearTimeout(activationTimer);
    const tabId = panelPorts.get(port);
    if (explicitSurface === 'panel' && tabId != null) void firefoxDock?.destinationClosed(tabId);
    panelPorts.delete(port);
    panelSurfaces.delete(port);
    // Only deactivate the tab when its LAST surface closes AND it isn't
    // mid-swap (pop-out / dock-back), so the transition never tears it down.
    if (tabId != null && panelsForTab(tabId) === 0 && !transitioningTabs.has(tabId)) {
      try { browser.tabs.sendMessage(tabId, { type: 'DEACTIVATE_DESIGN_MODE' }).catch(() => {}); } catch {}
    }
    if (pinnedTabId === tabId) {
      const remaining = [...panelPorts.values()];
      pinnedTabId = remaining.length ? remaining[remaining.length - 1] : null;
      if (pinnedTabId == null) pinnedTabUrl = null;
    }
    if (panelPorts.size === 0 && transitioningTabs.size === 0) {
      stopBackgroundCloudStream();
    }
  });
});

browser.storage.onChanged.addListener((changes, area) => {
  if (IS_SAFARI || area !== 'local') return;
  if (changes['dm-mcp-mode'] || changes['dm-mcp-cloud-token'] || changes['dm-mcp-cloud-url'] || changes['dm-mcp-auto-connect']) {
    void syncBackgroundCloudStreamFromStorage(true);
  }
});

// `_execute_action` in manifest `commands` invokes `browser.action.onClicked` natively.

const RESTRICTED_URL_RE = /^(chrome|edge|about|moz-extension|chrome-extension|view-source|devtools):|^https:\/\/chromewebstore\.google\.com|^https:\/\/addons\.mozilla\.org/i;
const DISCONNECTED_TAB_ERR_RE = /receiving end does not exist|could not establish connection|message port closed/i;

async function sendTabMessageWithReinject(tabId: number, message: any): Promise<any> {
  try {
    return await browser.tabs.sendMessage(tabId, message);
  } catch (err) {
    const raw = String((err as any)?.message || err);
    if (!DISCONNECTED_TAB_ERR_RE.test(raw)) {
      return { ok: false, error: raw };
    }
    try {
      const tab = await browser.tabs.get(tabId);
      if (tab?.url && RESTRICTED_URL_RE.test(tab.url)) {
        return { ok: false, errorCode: 'restricted_url', error: 'Restricted browser page — open a normal website tab.' };
      }
      if (!IS_SAFARI && typeof browser.scripting?.executeScript === 'function') {
        if (tab?.status === 'loading') {
          for (let i = 0; i < 4; i++) {
            await new Promise(r => setTimeout(r, 150));
            const refreshed = await browser.tabs.get(tabId).catch(() => null);
            if (!refreshed || refreshed.status !== 'loading') break;
          }
        }
        await injectContentScript(tabId);
        await browser.tabs.sendMessage(tabId, { type: 'ACTIVATE_DESIGN_MODE' }).catch(() => {});
        return await browser.tabs.sendMessage(tabId, message);
      }
    } catch (retryErr) {
      return { ok: false, errorCode: 'no_content_script', error: String(retryErr) };
    }
    return { ok: false, errorCode: 'no_content_script', error: raw };
  }
}

// Helper: forward message to the tab the sending panel is bound to. Captures
// `currentTargetTab` synchronously (before any await) so concurrent messages
// don't cross-route; falls back to the last pinned tab, then the active tab.
async function forwardToPinnedTab(message: any, sendResponse: (response?: any) => void) {
  let tabId = currentTargetTab ?? pinnedTabId;
  if (!tabId) {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      tabId = tab?.id ?? null;
    } catch {}
  }
  if (!tabId) {
    sendResponse({ ok: false, errorCode: 'no_active_tab', error: 'No pinned tab' });
    return;
  }
  sendResponse(await sendTabMessageWithReinject(tabId, message));
}

async function openRoute(tabId: number | null, url: unknown): Promise<OpenRouteResponse> {
  try {
    if (tabId == null || !Number.isInteger(tabId) || tabId < 0) throw new Error('No target tab');
    if (typeof url !== 'string') throw new Error('Invalid route URL');
    const destination = new URL(url);
    const tab = await browser.tabs.get(tabId);
    const current = new URL(tab.url || '');
    if (!['http:', 'https:'].includes(current.protocol) ||
        destination.origin !== current.origin ||
        !['http:', 'https:'].includes(destination.protocol) ||
        destination.username || destination.password) {
      throw new Error('Routes must use the current tab’s exact HTTP(S) origin');
    }
    if (tab.pendingUrl && new URL(tab.pendingUrl).origin !== current.origin) {
      throw new Error('The tab is navigating to another origin');
    }
    await browser.tabs.update(tabId, { url: destination.href });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// Message handling — relay between content script and side panel
function dispatchPanelMessage(msg: any, sender: chrome.runtime.MessageSender, sendResponse: (value?: any) => void): boolean {
  if (!msg || typeof msg.type !== 'string' || sender.id !== browser.runtime.id) {
    sendResponse({ ok: false }); return false;
  }
  if (msg.type.startsWith('SP_') && (!isAnalyticsSender(sender, browser.runtime)
    || (msg.targetTabId !== undefined && (!Number.isSafeInteger(msg.targetTabId) || msg.targetTabId < 0)))) {
    sendResponse({ ok: false }); return false;
  }
  if (msg.type === 'GET_STATE' || msg.type === 'TOGGLE_DESIGN_MODE') {
    const panel = isAnalyticsSender(sender, browser.runtime);
    if ((!panel && (!sender.tab || (msg.tabId !== undefined && msg.tabId !== sender.tab.id)))
      || (msg.tabId !== undefined && (!Number.isSafeInteger(msg.tabId) || msg.tabId < 0))) {
      sendResponse({ ok: false }); return false;
    }
  }
  if (msg?.type === 'DM_REPLACE_USER_STYLES') {
    void replaceUserStyles(msg, sender).then(sendResponse);
    return true;
  }
  if (msg?.type === 'STYLE_OVERRIDE_ERROR') return false;
  if (msg?.type === 'DM_ANALYTICS_EVENT' || msg?.type === 'DM_ANALYTICS_STOP') {
    if (!isAnalyticsSender(sender, browser.runtime)) {
      sendResponse({ ok: false }); return false;
    }
    if (msg.type === 'DM_ANALYTICS_STOP') analytics.stop();
    else void analytics.capture(msg.event);
    sendResponse({ ok: true }); return false;
  }
  if (msg?.type === 'DM_LOCAL_MCP_ERROR') {
    if (sender.id !== browser.runtime.id || sender.tab?.id == null) {
      sendResponse({ ok: false }); return false;
    }
    void analytics.capture({
      feature: 'mcp_state',
      outcome: 'failure',
      mode: 'local',
      reason: msg.reason === 'rejected' ? 'rejected' : 'unavailable',
      error_code: typeof msg.errorCode === 'string' ? msg.errorCode : 'unknown',
    });
    sendResponse({ ok: true }); return false;
  }
  if (msg?.type === 'DM_SESSION_STORE') {
    if (sender.id !== browser.runtime.id || sender.tab?.id == null) {
      sendResponse({ ok: false, error: 'Sessions require a content-script sender' });
      return true;
    }
    sessionStore(msg.operation, sender.url).then(
      applied => sendResponse({ ok: true, applied }),
      error => sendResponse({ ok: false, error: String(error) }),
    );
    return true;
  }
  if (msg?.type === 'DM_COMMENT_STORE') {
    if (sender.id !== browser.runtime.id || sender.tab?.id == null) {
      sendResponse({ ok: false, error: 'Comments require a content-script sender' });
      return true;
    }
    commentStore(msg.operation, sender.url).then(
      comments => sendResponse({ ok: true, comments }),
      error => sendResponse({ ok: false, error: error instanceof Error && error.message === COMMENT_PAGE_ERROR ? COMMENT_PAGE_ERROR : COMMENT_STORE_ERROR }),
    );
    return true; // Keep the message alive until the persistent write completes.
  }

  // Resolve which tab this panel message targets (panel stamps every SP_*).
  // Read synchronously here and again at the top of forwardToPinnedTab.
  currentTargetTab = (typeof msg?.targetTabId === 'number') ? msg.targetTabId : null;

  // Messages FROM content script — just let them propagate to side panel
  if (msg.type === 'ELEMENT_SELECTED' || msg.type === 'STATE_UPDATE' ||
      msg.type === 'CHANGES_UPDATE' || msg.type === 'STYLE_APPLIED' ||
      msg.type === 'ANIMATION_STATE' ||
      msg.type === 'PROMPT_ANNOTATION' || msg.type === 'ELEMENT_HOVERED_INFO' ||
      msg.type === 'COMMENT_BUBBLE_CLICKED' || msg.type === 'OPEN_COMMENT_FOR_SELECTED' || msg.type === 'COMMENT_ERROR' ||
      msg.type === 'AGENT_PRESENCE_UPDATE' || msg.type === 'CSS_EXPORT_RESULT') {
    return false;
  }

  // Panel surface unloading. The authoritative cleanup is the port's
  // onDisconnect (it knows which tab the port was bound to and only
  // deactivates on the LAST surface for that tab). This is just a hint —
  // we let onDisconnect do the work to avoid tearing down a tab that still
  // has another surface open.
  if (msg.type === 'SP_PANEL_CLOSING') {
    return false;
  }

  // Heartbeat from content scripts — answers "is a panel open for THIS tab?"
  // (per-tab now). `sender.tab.id` is the content script's own tab. Lets the
  // content side self-disable if the close → DEACTIVATE chain drops a message.
  if (msg.type === 'IS_PANEL_OPEN') {
    const tabId = sender.tab?.id;
    sendResponse({ open: tabId != null && panelsForTab(tabId) > 0 });
    return true;
  }

  // A content script asking which tab it lives in, so it can stamp its
  // broadcasts and let each panel surface filter to its own bound tab.
  if (msg.type === 'GET_MY_TAB_ID') {
    sendResponse({ tabId: sender.tab?.id ?? null });
    return true;
  }

  if (msg.type === 'GET_LOCAL_MCP_TOKEN') {
    const port = Number(msg.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      sendResponse({ token: null });
      return true;
    }
    fetch(`http://127.0.0.1:${port}/.design-mode/health`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(2000),
    }).then(async (response) => {
      if (!response.ok) return null;
      const health = await response.json();
      return health?.identity === 'design-mode-mcp' && typeof health.webSocketToken === 'string'
        ? health.webSocketToken
        : null;
    }).then((token) => sendResponse({ token }))
      .catch(() => sendResponse({ token: null }));
    return true;
  }

  // Pop the panel out into a floating window bound to the sender's tab.
  // windows.create needs no user gesture (unlike sidePanel.open), so it runs
  // here in the background. The side panel closes itself after we ack.
  if (msg.type === 'SP_POP_OUT') {
    const tabId = currentTargetTab;
    if (tabId == null) { sendResponse({ ok: false }); return true; }
    openFloatingForTab(tabId).then(sendResponse);
    return true;
  }

  // The dock-back flow (sidePanel.open) must run in the popup to keep the user
  // gesture; it pings this first so the popup's imminent close doesn't
  // deactivate the tab before the side panel re-binds it.
  if (msg.type === 'SP_FIREFOX_DOCK_BEGIN' && IS_FIREFOX) {
    const tabId = currentTargetTab;
    const source = [...popoutWindows].find(([, bound]) => bound === tabId);
    if (tabId == null || !source) { sendResponse({ ok: false }); return true; }
    firefoxDock!.begin(tabId, source[0]).then(() => sendResponse({ ok: true }),
      error => sendResponse({ ok: false, error: String(error) }));
    return true;
  }
  if (msg.type === 'SP_FIREFOX_DOCK_CANCEL' && IS_FIREFOX) {
    if (currentTargetTab != null) void firefoxDock!.cancel(currentTargetTab);
    sendResponse({ ok: true });
    return true;
  }
  if (msg.type === 'SP_TRANSITION_BEGIN') {
    const tabId = currentTargetTab;
    if (tabId != null) {
      transitioningTabs.add(tabId);
      setTimeout(() => transitioningTabs.delete(tabId), 6000);
    }
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === 'SP_OPEN_ROUTE') {
    if (sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL(''))) {
      sendResponse({ ok: false, error: 'Only extension pages can open routes' });
      return true;
    }
    openRoute(currentTargetTab ?? pinnedTabId, msg.url).then(sendResponse);
    return true;
  }

  if (msg.type === 'SP_CLEAR_ROUTE_CHANGES') {
    if (typeof msg.routeKey !== 'string' || !msg.routeKey) {
      sendResponse({ ok: false, error: 'Invalid route key' });
      return true;
    }
    forwardToPinnedTab({ type: 'CLEAR_ROUTE_CHANGES', routeKey: msg.routeKey }, sendResponse);
    return true;
  }

  // Side panel → content script forwards
  const forwardTypes: Record<string, any> = {
    'SP_ACTIVATE': { type: 'ACTIVATE_DESIGN_MODE' },
    'SP_DEACTIVATE': { type: 'DEACTIVATE_DESIGN_MODE' },
    'SP_TOGGLE_INSPECT': { type: 'TOGGLE_INSPECT' },
    'SP_GET_STATE': { type: 'GET_STATE' },
    'SP_GET_CHANGES': { type: 'GET_CHANGES' },
    'SP_GET_SITE_CHANGES': { type: 'GET_SITE_CHANGES' },
    'SP_CLEAR_SITE_CHANGES': { type: 'CLEAR_SITE_CHANGES' },
    'SP_CLEAR_CHANGES': { type: 'CLEAR_CHANGES' },
    'SP_GET_DOM_TREE': { type: 'GET_DOM_TREE' },
    'SP_GET_PAGE_URL': { type: 'GET_PAGE_URL' },
  };

  if (forwardTypes[msg.type]) {
    forwardToPinnedTab(forwardTypes[msg.type], sendResponse);
    return true;
  }

  if (msg.type === 'SP_APPLY_STYLE') {
    forwardToPinnedTab({ type: 'APPLY_STYLE', property: msg.property, value: msg.value, state: msg.state, elementId: msg.elementId, selector: msg.selector }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_FORCE_STATE') {
    forwardToPinnedTab({ type: 'FORCE_STATE', elementId: msg.elementId, state: msg.state, on: msg.on }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_REPLAY_APPEAR') {
    forwardToPinnedTab({ type: 'REPLAY_APPEAR', elementId: msg.elementId }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SET_LAYOUT_GUIDES') {
    forwardToPinnedTab({
      type: 'SET_LAYOUT_GUIDES',
      elementId: msg.elementId,
      selector: msg.selector,
      layers: msg.layers,
      sectionVisible: msg.sectionVisible,
    }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SET_COMPUTED_LAYOUT_OVERLAY') {
    forwardToPinnedTab({ type: 'SET_COMPUTED_LAYOUT_OVERLAY', elementId: msg.elementId, on: msg.on }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SCROLL_TO_ELEMENT') {
    forwardToPinnedTab({ type: 'SCROLL_TO_ELEMENT', elementId: msg.elementId }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_APPLY_PARENT_STYLE') {
    forwardToPinnedTab({ type: 'APPLY_PARENT_STYLE', property: msg.property, value: msg.value }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_DOM_ACTION') {
    forwardToPinnedTab({ type: 'DOM_ACTION', action: msg.action, elementId: msg.elementId, elementIds: msg.elementIds, selector: msg.selector }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SELECT_ELEMENT') {
    forwardToPinnedTab({ type: 'SELECT_ELEMENT', elementId: msg.elementId }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SELECT_PARENT') {
    forwardToPinnedTab({ type: 'SELECT_PARENT' }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SELECT_CHILD') {
    forwardToPinnedTab({ type: 'SELECT_CHILD' }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_UNDO') {
    forwardToPinnedTab({ type: 'UNDO' }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_REDO') {
    forwardToPinnedTab({ type: 'REDO' }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_DESELECT') {
    forwardToPinnedTab({ type: 'DESELECT' }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SET_TEXT') { forwardToPinnedTab({ type: 'SET_TEXT', text: msg.text, elementId: msg.elementId, selector: msg.selector }, sendResponse); return true; }
  if (msg.type === 'SP_SET_HTML') {
    forwardToPinnedTab({ type: 'SET_HTML', elementId: msg.elementId, html: msg.html }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SET_ATTRIBUTE') {
    forwardToPinnedTab({ type: 'SET_ATTRIBUTE', elementId: msg.elementId, attributeName: msg.attributeName, value: msg.value }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_UPDATE_COMMENT') {
    forwardToPinnedTab({ type: 'UPDATE_COMMENT', commentId: msg.commentId, text: msg.text }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_ADD_COMMENT') {
    forwardToPinnedTab({ type: 'ADD_COMMENT', text: msg.text }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_TRIGGER_SHORTCUT') {
    forwardToPinnedTab({ type: 'TRIGGER_SHORTCUT', action: msg.action }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_GET_BROWSER_COMMANDS') {
    if (IS_SAFARI || !browser.commands?.getAll) {
      sendResponse({ commands: [] });
      return false;
    }
    browser.commands.getAll().then(
      (commands) => sendResponse({ commands: commands.map(c => ({ name: c.name, shortcut: c.shortcut || '' })) }),
      () => sendResponse({ commands: [] }),
    );
    return true;
  }
  if (msg.type === 'SP_SET_INSPECT') {
    forwardToPinnedTab({ type: 'SET_INSPECT', on: msg.on }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_START_REGION_COMMENT') {
    forwardToPinnedTab({ type: 'START_REGION_COMMENT' }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_CANCEL_REGION_COMMENT') {
    forwardToPinnedTab({ type: 'CANCEL_REGION_COMMENT' }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_ADD_REGION_COMMENT') {
    forwardToPinnedTab({ type: 'ADD_REGION_COMMENT', text: msg.text }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SET_COMMENT_RESOLVED') {
    forwardToPinnedTab({ type: 'SET_COMMENT_RESOLVED', commentId: msg.commentId, resolved: msg.resolved }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SET_COMMENT_PIN_OFFSET') {
    forwardToPinnedTab({ type: 'SET_COMMENT_PIN_OFFSET', commentId: msg.commentId, offset: msg.offset }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_REMOVE_CHANGE') {
    forwardToPinnedTab({ type: 'REMOVE_CHANGE', changeId: msg.changeId }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_HOVER_ELEMENT') {
    forwardToPinnedTab({ type: 'HOVER_ELEMENT', elementId: msg.elementId }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_UNHOVER_ELEMENT') {
    forwardToPinnedTab({ type: 'UNHOVER_ELEMENT' }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_REORDER_CHANGE') {
    forwardToPinnedTab({ type: 'REORDER_CHANGE', from: msg.from, to: msg.to }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_GET_MEDIA') { forwardToPinnedTab({ type: 'GET_MEDIA' }, sendResponse); return true; }
  if (msg.type === 'SP_IMPORT_CHANGES') { forwardToPinnedTab({ type: 'IMPORT_CHANGES', payload: msg.payload }, sendResponse); return true; }
  // Cloud-mode auth + transport reload. Register/revoke fire from the
  // background service worker (no content-script round-trip needed) so a
  // page navigation won't kill an in-flight auth request. Reconfigure
  // tells the content script to drop the old transport and open a new one
  // based on the just-changed mode/token.
  if (msg.type === 'SP_MCP_REGISTER_TOKEN') {
    const url = (msg.cloudUrl || '').replace(/\/$/, '');
    if (!url) { sendResponse({ ok: false, error: 'No cloud URL configured.' }); return true; }
    fetch(url + '/api/auth/register', { method: 'POST' })
      .then(async r => {
        if (!r.ok) { sendResponse({ ok: false, error: `Register failed (${r.status})` }); return; }
        const json = await r.json();
        sendResponse({ ok: true, token: json.token, tenantId: json.tenantId });
      })
      .catch((err: any) => sendResponse({ ok: false, error: err?.message || 'Network error' }));
    return true;
  }
  if (msg.type === 'SP_MCP_REVOKE_TOKEN') {
    const url = (msg.cloudUrl || '').replace(/\/$/, '');
    const token = msg.token;
    if (!url || !token) { sendResponse({ ok: false, error: 'Missing url or token.' }); return true; }
    fetch(url + '/api/auth/revoke', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token },
    })
      .then(r => sendResponse({ ok: r.ok }))
      .catch((err: any) => sendResponse({ ok: false, error: err?.message || 'Network error' }));
    return true;
  }
  if (msg.type === 'DM_CLOUD_STREAM_ENSURE') {
    if (sender.id !== browser.runtime.id || sender.tab?.id == null) {
      sendResponse({ ok: false });
      return true;
    }
    syncBackgroundCloudStreamFromStorage().then(() => {
      sendResponse({
        ok: true,
        connected: isBgCloudConnected(),
        agentConnected: isBgCloudConnected() && bgCloudAgentConnected,
      });
    }).catch(() => sendResponse({ ok: false, connected: false, agentConnected: false }));
    return true;
  }
  if (msg.type === 'DM_CLOUD_INBOX_POST') {
    if (sender.id !== browser.runtime.id || sender.tab?.id == null || !msg.msg || typeof msg.msg !== 'object') {
      sendResponse({ ok: false });
      return true;
    }
    postToCloudInbox(msg.msg, msg.cloudUrl, msg.cloudToken);
    sendResponse({ ok: true });
    return true;
  }
  if (msg.type === 'SP_RECONFIGURE_TRANSPORT') {
    void syncBackgroundCloudStreamFromStorage(true);
    forwardToPinnedTab({ type: 'RECONFIGURE_TRANSPORT' }, sendResponse);
    return true;
  }
  if (msg.type === 'GET_CHANGE_COMPONENT_CONTEXTS') {
    const tabId = sender.tab?.id;
    const ids = Array.isArray(msg.elementIds)
      ? msg.elementIds.filter((id: unknown): id is string => typeof id === 'string' && /^dm-[\w-]{1,100}$/.test(id)).slice(0, 500)
      : [];
    if (tabId == null || !ids.length) { sendResponse({}); return true; }
    browser.scripting.executeScript({
      target: { tabId, frameIds: [sender.frameId ?? 0] },
      world: 'MAIN',
      func: readPageComponentContexts,
      args: [ids],
    }).then(results => {
      const raw = results[0]?.result;
      const contexts: Record<string, { name?: string; file?: string }> = Object.create(null);
      for (const id of ids) {
        const entry = raw?.[id];
        if (!entry || typeof entry !== 'object') continue;
        contexts[id] = {
          name: typeof entry.name === 'string' ? entry.name.slice(0, 500) : undefined,
          file: typeof entry.file === 'string' ? entry.file.slice(0, 500) : undefined,
        };
      }
      sendResponse(contexts);
    }).catch(() => sendResponse({}));
    return true;
  }
  if (msg.type === 'SP_EXPORT') {
    forwardToPinnedTab({ type: 'EXPORT', format: msg.format }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_SCREENSHOT') {
    if (msg.target === 'viewport') {
      // Route through the content script so it can hide Design Mode overlays
      // (selection outline, margin/padding bands, guides, pins) before the
      // capture, then restore them — same clean shot as the element path.
      forwardToPinnedTab({ type: 'SCREENSHOT_VIEWPORT' }, sendResponse);
      return true;
    } else {
      forwardToPinnedTab({ type: 'SCREENSHOT_ELEMENT' }, sendResponse);
      return true;
    }
  }
  if (msg.type === 'SP_UPLOAD_IMAGE') {
    forwardToPinnedTab({ type: 'UPLOAD_IMAGE', dataUrl: msg.dataUrl }, sendResponse);
    return true;
  }

  // Surviving feature relays
  if (msg.type === 'SP_TOGGLE_FREEZE') { forwardToPinnedTab({ type: 'TOGGLE_FREEZE' }, sendResponse); return true; }
  if (msg.type === 'SP_DETECT_FRAMEWORK') { forwardToPinnedTab({ type: 'GET_SOURCE_LOCATION' }, sendResponse); return true; }
  // SP_OPEN_VSCODE falls through the dynamic SP_-prefix fallback so the
  // `source` field on the message is forwarded with the rest.
  if (msg.type === 'SP_TOGGLE_VISIBILITY') { forwardToPinnedTab({ type: 'TOGGLE_VISIBILITY', elementId: msg.elementId }, sendResponse); return true; }
  // SP_REORDER_LAYER falls through to the SP_ fallback below so all fields
  // (sourceId, targetId, position) forward without hand-maintained mapping.
  // SP_SEND_TO_AGENT falls through the SP_ fallback → content's SEND_TO_AGENT
  // handler, which stages the handoff and pushes it over the MCP transport.
  // SP_GET_FEEDBACK_SESSION / SP_STOP_FEEDBACK_SESSION likewise fall through
  // to GET_FEEDBACK_SESSION / STOP_FEEDBACK_SESSION. Do not add rows here.
  if (msg.type === 'SP_ENSURE_PAGE_SCRIPT') {
    const tabId = currentTargetTab ?? pinnedTabId;
    const ready = tabId ? injectContentScript(tabId).catch(() => undefined) : Promise.resolve();
    ready.then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'SP_GET_MCP_STATUS') {
    if (!IS_SAFARI) {
      browser.storage.local.get(['dm-mcp-mode']).then((saved) => {
        const mode = (saved['dm-mcp-mode'] as string | undefined) || 'cloud';
        if (mode !== 'local') {
          if (!bgCloudSseAbort && panelPorts.size > 0) void syncBackgroundCloudStreamFromStorage();
          const connected = isBgCloudConnected();
          const agent = connected && bgCloudAgentConnected;
          sendResponse({
            connected,
            serverRunning: connected,
            agentConnected: agent,
            mcpState: !connected ? 'offline' : agent ? 'connected' : 'running',
          });
          return;
        }
        forwardToPinnedTab({ type: 'GET_MCP_STATUS', reping: msg.reping === true }, sendResponse);
      }).catch(() => forwardToPinnedTab({ type: 'GET_MCP_STATUS', reping: msg.reping === true }, sendResponse));
      return true;
    }
    forwardToPinnedTab({ type: 'GET_MCP_STATUS', reping: msg.reping === true }, sendResponse);
    return true;
  }
  if (msg.type === 'SP_GET_DESIGN_TOKENS') { forwardToPinnedTab({ type: 'GET_DESIGN_TOKENS' }, sendResponse); return true; }
  if (msg.type === 'SP_GET_COMPUTED_CSS') { forwardToPinnedTab({ type: 'GET_COMPUTED_CSS', elementId: msg.elementId }, sendResponse); return true; }
  if (msg.type === 'SP_PREVIEW_ORIGINAL') { forwardToPinnedTab({ type: 'PREVIEW_ORIGINAL' }, sendResponse); return true; }
  if (msg.type === 'SP_RESTORE_CHANGES') { forwardToPinnedTab({ type: 'RESTORE_CHANGES' }, sendResponse); return true; }
  if (msg.type === 'SP_BATCH_APPLY_CHANGE') { forwardToPinnedTab({ type: 'BATCH_APPLY_CHANGE', changeId: msg.changeId }, sendResponse); return true; }

  // Generic SP_ fallback: any message with a SP_ prefix not handled above gets
  // its prefix stripped and the rest of its fields forwarded as-is to the
  // pinned tab. New panel→content messages don't need a relay registration.
  if (typeof msg.type === 'string' && msg.type.startsWith('SP_')) {
    const { type, ...rest } = msg;
    forwardToPinnedTab({ type: type.slice(3), ...rest }, sendResponse);
    return true;
  }

  // Legacy
  if (msg.type === 'TOGGLE_DESIGN_MODE') {
    const targetTabId = msg.tabId || sender.tab?.id;
    if (targetTabId) {
      browser.tabs.sendMessage(targetTabId, { type: 'TOGGLE_DESIGN_MODE' }).then(sendResponse).catch(() => sendResponse({ enabled: false }));
    }
    return true;
  }
  if (msg.type === 'GET_STATE') {
    const tabId = msg.tabId || sender.tab?.id;
    if (tabId) {
      browser.tabs.sendMessage(tabId, { type: 'GET_STATE' }).then(sendResponse).catch(() => sendResponse({ enabled: false, connected: false }));
    } else {
      sendResponse({ enabled: false, connected: false });
    }
    return true;
  }
  if (msg.type === 'CAPTURE_VIEWPORT') {
    const tab = sender.tab;
    const generation = tab?.id == null ? -1 : captureGenerations.get(tab.id) ?? 0;
    const validateTarget = async (): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }> => {
      if (tab?.id == null || tab.windowId == null) {
        return { ok: false, errorCode: 'no_active_tab', error: 'No active browser tab available to capture.' };
      }
      const [active] = await browser.tabs.query({ active: true, windowId: tab.windowId });
      if (!active || active.id !== tab.id) {
        return {
          ok: false,
          errorCode: 'no_active_tab',
          error: 'Inspected browser tab is not active — switch back to the inspected tab and retry.',
        };
      }
      if (active.url !== tab.url || (captureGenerations.get(tab.id) ?? 0) !== generation) {
        return {
          ok: false,
          errorCode: 'tab_unavailable_or_reloading',
          error: 'Inspected browser tab navigated or reloaded during capture — retry.',
        };
      }
      return { ok: true };
    };
    void (async () => {
      const check = await validateTarget();
      if (!check.ok) return sendResponse({ dataUrl: null, errorCode: check.errorCode, error: check.error });
      const dataUrl = await browser.tabs.captureVisibleTab(tab!.windowId, { format: 'png' });
      const recheck = await validateTarget();
      if (!recheck.ok) return sendResponse({ dataUrl: null, errorCode: recheck.errorCode, error: recheck.error });
      sendResponse({ dataUrl });
    })().catch((err) => {
      const message = err instanceof Error ? err.message : String(err || 'Capture failed');
      const errorCode = /chrome:\/\/|edge:\/\/|about:|moz-extension:|restricted|cannot access|extensions gallery/i.test(message)
        ? 'restricted_url'
        : 'screenshot_capture_failed';
      sendResponse({ dataUrl: null, errorCode, error: message });
    });
    return true;
  }

  return false;
}
browser.runtime.onMessage.addListener((msg, sender, respond) => {
  if (IS_SAFARI && !sender.tab) return false;
  return dispatchPanelMessage(msg, sender, respond);
});
if (IS_SAFARI) installInspectorBridge(browser, {
  dispatch: dispatchPanelMessage,
  inject: injectContentScript,
  bind(port, tabId) {
    const old = panelPorts.get(port);
    panelPorts.delete(port);
    panelSurfaces.delete(port);
    if (tabId != null) { panelPorts.set(port, tabId); panelSurfaces.set(port, 'panel'); }
    if (old != null && old !== tabId && panelsForTab(old) === 0) {
      void browser.tabs.sendMessage(old, { type: 'DEACTIVATE_DESIGN_MODE' }).catch(() => {});
    }
  },
});

// Remember a floating window's size/position so the next pop-out restores it.
// Bounds events are optional; older Firefox retains the default geometry.
if (!IS_SAFARI) {
  browser.windows.onBoundsChanged?.addListener((win) => {
    // Skip non-normal states so a minimize (e.g. while pinned to PiP) doesn't
    // clobber the remembered floating-window bounds.
    if (win.id != null && win.state === 'normal' && popoutWindows.has(win.id)) {
      const { left, top, width, height } = win;
      browser.storage.local.set({ 'dm-popout-bounds': { left, top, width, height } }).catch(() => {});
    }
  });
}
browser.windows.onRemoved.addListener((windowId) => {
  popoutWindows.delete(windowId);
  void firefoxDock?.sourceClosed(windowId);
});
browser.tabs.onAttached?.addListener(tabId => { void firefoxDock?.moved(tabId); });
// If a tab that a floating window is bound to closes, the window can no longer
// control anything — close it.
browser.tabs.onRemoved.addListener((tabId) => {
  void firefoxDock?.clear(tabId);
  for (const [winId, boundTab] of popoutWindows) {
    if (boundTab === tabId) { try { void browser.windows.remove(winId).catch(() => {}); } catch {} }
  }
});

let cachedLaunchSurface: LaunchSurface = DEFAULT_LAUNCH_SURFACE;

async function readLaunchSurface(): Promise<LaunchSurface> {
  if (IS_SAFARI) return DEFAULT_LAUNCH_SURFACE;
  try {
    const raw = (await browser.storage.local.get(LAUNCH_SURFACE_KEY))[LAUNCH_SURFACE_KEY];
    return parseLaunchSurface(raw);
  } catch {
    return DEFAULT_LAUNCH_SURFACE;
  }
}

function applyLaunchSurface(surface: LaunchSurface): void {
  cachedLaunchSurface = surface;
  if (!IS_SAFARI) setActionOpensPanel(surface === 'side-panel');
}

function handleActionOrCommand(tab?: chrome.tabs.Tab): void {
  if (firefoxDock?.wantsSidebar(tab)) {
    openPanel({}).catch((err) => console.error('[DM] Failed to finish docking:', err));
    return;
  }
  const surface = IS_FIREFOX
    ? supportedLaunchSurface(launchSurfaceReady ? cachedLaunchSurface : DEFAULT_LAUNCH_SURFACE, detectLaunchCapabilities(IS_SAFARI, browser, globalThis))
    : cachedLaunchSurface;
  if (IS_FIREFOX && surface === 'side-panel') {
    openPanel({}).catch((err) => console.error('[DM] Failed to open sidebar:', err));
    return;
  }
  if (surface === 'side-panel') {
    if (tab?.windowId != null) openPanel({ windowId: tab.windowId }).catch((err) => console.error('[DM] Failed to open side panel:', err));
    else if (tab?.id != null) openPanel({ tabId: tab.id }).catch((err) => console.error('[DM] Failed to open side panel:', err));
    return;
  }
  if (!IS_FIREFOX && !IS_SAFARI && tab?.id != null && panelsForTab(tab.id) > 0) {
    for (const [port, boundTabId] of panelPorts) {
      if (boundTabId === tab.id) { try { port.postMessage({ type: 'CLOSE_PANEL' }); } catch {} }
    }
    return;
  }
  const openFloating = (tabId: number) => {
    void openFloatingForTab(tabId, { pipLaunch: surface === 'picture-in-picture' });
  };
  if (tab?.id != null) {
    openFloating(tab.id);
    return;
  }
  browser.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
    if (t?.id != null) openFloating(t.id);
  });
}

type FloatingResult = { ok: boolean; windowId?: number; error?: string };
const openingFloating = new Map<number, Promise<FloatingResult>>();

function openFloatingForTab(tabId: number, opts?: { pipLaunch?: boolean }): Promise<FloatingResult> {
  const pending = openingFloating.get(tabId);
  if (pending) return pending;
  const opening = createFloatingForTab(tabId, opts).finally(() => openingFloating.delete(tabId));
  openingFloating.set(tabId, opening);
  return opening;
}

async function createFloatingForTab(
  tabId: number,
  opts?: { pipLaunch?: boolean },
): Promise<FloatingResult> {
  if (IS_SAFARI || !detectLaunchCapabilities(false, browser, globalThis).floating) {
    return { ok: false, error: 'Floating windows are unavailable' };
  }
  for (const [winId, bound] of popoutWindows) {
    if (bound === tabId) {
      try {
        await firefoxDock?.clear(tabId);
        await browser.windows.update(winId, { focused: true });
        for (const [port, boundTab] of panelPorts) {
          if (boundTab === tabId && panelSurfaces.get(port) === 'popout') {
            try { port.postMessage({ type: 'FOCUS_FLOATING_SURFACE' }); } catch {}
          }
        }
        return { ok: true, windowId: winId };
      } catch {}
    }
  }
  transitioningTabs.add(tabId);
  setTimeout(() => transitioningTabs.delete(tabId), 6000);
  let b: { width?: number; height?: number; left?: number; top?: number } = {};
  try {
    const saved = (await browser.storage.local.get('dm-popout-bounds'))['dm-popout-bounds'] as typeof b | undefined;
    if (saved && typeof saved.width === 'number') b = saved;
  } catch {}
  const url = browser.runtime.getURL('sidepanel/index.html')
    + '?tab=' + tabId
    + (opts?.pipLaunch ? '&launch=pip' : '');
  try {
    const win = await browser.windows.create({
      url,
      type: 'popup',
      focused: true,
      width: b.width || 420,
      height: b.height || 760,
      ...(typeof b.left === 'number' ? { left: b.left } : {}),
      ...(typeof b.top === 'number' ? { top: b.top } : {}),
    });
    if (win?.id != null) popoutWindows.set(win.id, tabId);
    return { ok: true, windowId: win?.id };
  } catch (e) {
    transitioningTabs.delete(tabId);
    return { ok: false, error: String(e) };
  }
}

function updateBadge(tabId: number, enabled: boolean) {
  browser.action.setBadgeText({ text: enabled ? 'ON' : '', tabId });
  browser.action.setBadgeBackgroundColor({ color: enabled ? '#4F9EFF' : '#52525b', tabId });
}

async function injectContentScript(tabId: number) {
  try {
    await browser.tabs.sendMessage(tabId, { type: 'PING' });
  } catch {
    try {
      await browser.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    } catch (err) {
      // Quiet the expected failures: chrome://, chrome-extension://,
      // chromewebstore.google.com, etc. Chrome blocks scripting these by
      // design — logging looks like a real error to users.
      const msg = String((err as any)?.message || err);
      if (/cannot be scripted|Cannot access|chrome:\/\/|chrome-extension:\/\/|chrome-untrusted:\/\/|chromewebstore|extensions gallery/i.test(msg)) {
        return;
      }
      console.error('[DM] Failed to inject content script:', err);
    }
  }
}

browser.tabs.onRemoved.addListener((tabId) => {
  navigationGenerations.delete(tabId);
  tabStates.delete(tabId);
  if (tabId === pinnedTabId) {
    pinnedTabId = null;
    pinnedTabUrl = null;
  }
});

// Re-activate design mode when the pinned tab navigates / reloads —
// the content script is reinjected on each navigation, so we need to
// turn inspect back on (replay of session changes happens inside the content script).
const navigationGenerations = new Map<number, number>();
browser.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (panelsForTab(tabId) === 0) return;
  if (!changeInfo.url && !changeInfo.status) return;
  const generation = (navigationGenerations.get(tabId) || 0) + 1;
  navigationGenerations.set(tabId, generation);
  const current = () => navigationGenerations.get(tabId) === generation && panelsForTab(tabId) > 0;
  const post = (message: object) => {
    if (!current()) return;
    for (const [port, boundTab] of panelPorts) {
      if (boundTab === tabId) { try { port.postMessage({ ...message, pinnedUrl: tab.url, tabId }); } catch {} }
    }
  };
  if (tabId === pinnedTabId) pinnedTabUrl = tab.url || pinnedTabUrl;
  if (changeInfo.status === 'loading' || changeInfo.url) post({ type: 'PAGE_NAVIGATING' });
  if (!isScriptableUrl(tab.url)) {
    post({ type: 'INIT_STATE', enabled: false, connected: false, pageUnavailable: true });
    return;
  }
  if (await isFileAccessBlocked(tab.url)) {
    post({ type: 'INIT_STATE', enabled: false, connected: false, fileAccessBlocked: true });
    return;
  }
  if (!current() || changeInfo.status === 'loading') return;
  try {
    await injectContentScript(tabId);
    if (!current()) return;
    await browser.tabs.sendMessage(tabId, { type: 'ACTIVATE_DESIGN_MODE' }, { frameId: 0 });
    await browser.tabs.sendMessage(tabId, { type: 'REFRESH_PAGE_CONTEXT' }, { frameId: 0 });
    const state = await browser.tabs.sendMessage(tabId, { type: 'GET_STATE' }, { frameId: 0 });
    post({ type: 'INIT_STATE', ...state });
  } catch {
    post({ type: 'INIT_STATE', enabled: false, connected: false, pageUnavailable: true });
  }
});

// debug level: hidden at the default DevTools verbosity so a release build
// does not write to every service-worker console on load.
console.debug('[Design Mode] Background service worker loaded.');
