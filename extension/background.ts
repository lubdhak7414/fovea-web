/**
 * Fovea Web — background.ts — Service worker handling CDP, tabs, & WebSocket
 * Hardened per cold review: alarm-based keep-alive, leak fixes, UA cleanup, token WS
 */

type WSRequestMessage = {
  id: string;
  action: 'CAPTURE_MOBILE' | 'GET_A11Y_TREE' | 'CLICK_ELEMENT' | 'SCROLL' | 'NAVIGATE' | 'GO_BACK' | 'GO_FORWARD' | 'TYPE_TEXT' | 'PRESS_KEY' | 'HOVER_ELEMENT' | 'EVALUATE_JS' | 'GET_CONSOLE_LOGS' | 'GET_VIEWPORT_METRICS' | 'GET_MEDIA_QUERIES' | 'AUDIT_RESPONSIVE' | 'SCREENSHOT_MATRIX' | 'SWIPE' | 'TABS_LIST' | 'TABS_CREATE' | 'TABS_CLOSE';
  params?: Record<string, unknown>;
};

type WSResponseMessage = {
  id: string;
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
};

const DEFAULT_WS_PORT = 8080;
const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 30000;
const OFFSCREEN_URL = 'offscreen.html';
// Chrome (MV3 service worker) owns the socket in an offscreen document, since the
// SW itself is suspended after ~30s idle and drops any WebSocket it holds directly.
// Firefox's MV3 background script isn't subject to that, and has no offscreen API,
// so it keeps the old direct-connection path below.
const HAS_OFFSCREEN = typeof chrome.offscreen !== 'undefined';

let ws: WebSocket | null = null; // only used on the Firefox direct-connection path
let reconnectDelay = RECONNECT_BASE_MS;
let reconnectAlarmSet = false;
let wsPort = DEFAULT_WS_PORT;
let wsToken: string | undefined;
let wsConnected = false; // mirrors the offscreen document's reported status on Chrome
let wsReplaced = false; // another browser took over the bridge

const consoleLogs: Array<{ level: string; text: string; timestamp: number }> = [];

function log(...args: unknown[]): void { console.log('[Fovea Web BG]', ...args); }

function buildWsUrl(): string {
  const base = `ws://127.0.0.1:${wsPort}`;
  return wsToken ? `${base}?token=${encodeURIComponent(wsToken)}` : base;
}

async function loadWsSettings(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get(['wsPort', 'wsToken']);
    if (typeof stored['wsPort'] === 'number' && stored['wsPort'] > 0 && stored['wsPort'] < 65536) wsPort = stored['wsPort'];
    wsToken = typeof stored['wsToken'] === 'string' && stored['wsToken'] ? stored['wsToken'] : undefined;
  } catch (e) { log('Failed to load WS settings, using defaults', e); }
}

function updateBadge(connected: boolean): void {
  try {
    chrome.action.setBadgeText({ text: connected ? '●' : '○' });
    chrome.action.setBadgeBackgroundColor({ color: connected ? '#10b981' : '#ef4444' });
    chrome.action.setTitle({ title: connected ? 'Fovea Web: Connected' : 'Fovea Web: Disconnected' });
  } catch {}
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: [chrome.offscreen.Reason.WORKERS],
    justification: 'Holds a persistent WebSocket connection to the local Fovea Web MCP bridge; the service worker is suspended when idle and would drop it.',
  });
}

// --- Firefox fallback: direct WS ownership in the background script ---
chrome.storage.onChanged?.addListener((changes, area) => {
  if (HAS_OFFSCREEN) return; // the offscreen document watches storage itself
  if (area !== 'local') return;
  if (changes['wsPort']) {
    const v = changes['wsPort'].newValue;
    wsPort = typeof v === 'number' && v > 0 && v < 65536 ? v : DEFAULT_WS_PORT;
  }
  if (changes['wsToken']) {
    const v = changes['wsToken'].newValue;
    wsToken = typeof v === 'string' && v ? v : undefined;
  }
});

function connectWebSocket(): void {
  if (wsReplaced) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const url = buildWsUrl();
  log(`Connecting to ws://127.0.0.1:${wsPort} ${wsToken ? '(token protected)' : ''} ...`);
  try {
    ws = new WebSocket(url);
  } catch (e) { log('WS construct failed', e); scheduleReconnectAlarm(); return; }
  // close() is asynchronous: a replaced socket's events must not clobber the new one
  const socket = ws;
  ws.onopen = () => { log('WebSocket connected'); reconnectDelay = RECONNECT_BASE_MS; wsConnected = true; updateBadge(true); };
  ws.onmessage = async (event: MessageEvent) => {
    let req: WSRequestMessage;
    try { req = JSON.parse(event.data as string) as WSRequestMessage; } catch { log('Invalid JSON', event.data); return; }
    log('Received', req.action, req.id);
    let response: WSResponseMessage;
    try { response = await handleAction(req); } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      response = { id: req.id, success: false, error: msg };
    }
    try { socket.send(JSON.stringify(response)); } catch (e) { log('Failed to send response', e); }
  };
  ws.onclose = (e: CloseEvent) => {
    if (ws !== socket) return;
    log('WebSocket closed', e.code);
    ws = null;
    wsConnected = false;
    updateBadge(false);
    if (e.code === 4001) wsReplaced = true;
    else scheduleReconnectAlarm();
  };
  ws.onerror = () => { log('WebSocket error'); };
}

function scheduleReconnectAlarm(): void {
  if (reconnectAlarmSet) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
  reconnectAlarmSet = true;
  try {
    chrome.alarms.create('fovea_reconnect', { when: Date.now() + delay });
  } catch {
    // Fallback if alarms not available (tests)
    setTimeout(() => { reconnectAlarmSet = false; connectWebSocket(); }, delay);
  }
}

if (!HAS_OFFSCREEN) {
  // MV3 keep-alive: alarms survive service worker suspension (setInterval does NOT)
  try {
    chrome.alarms.create('fovea_keepAlive', { periodInMinutes: 0.5 });
  } catch {}
  chrome.alarms?.onAlarm.addListener((a) => {
    if (a.name === 'fovea_keepAlive') {
      if (!ws || ws.readyState !== WebSocket.OPEN) connectWebSocket();
    }
    if (a.name === 'fovea_reconnect') {
      reconnectAlarmSet = false;
      connectWebSocket();
    }
  });
  chrome.runtime.onStartup?.addListener(() => { loadWsSettings().then(connectWebSocket); });
  chrome.runtime.onInstalled?.addListener(() => { loadWsSettings().then(connectWebSocket); });
} else {
  chrome.runtime.onStartup?.addListener(() => { ensureOffscreenDocument(); });
  chrome.runtime.onInstalled?.addListener(() => { ensureOffscreenDocument(); });
}

// --- Tab helpers ---
async function getActiveTab(): Promise<chrome.tabs.Tab> {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = tabs[0];
  if (!tab || tab.id === undefined) {
    const all = await chrome.tabs.query({});
    const fallback = all.find((t) => t.url?.startsWith('http') && t.id !== undefined);
    if (!fallback || fallback.id === undefined) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
    return fallback;
  }
  return tab;
}

function attachDebugger(tabId: number): Promise<void> {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      if (chrome.runtime.lastError) {
        const msg = chrome.runtime.lastError.message ?? '';
        // If already attached, treat as success (e.g. DevTools open)
        if (msg.includes('Another debugger') || msg.includes('already attached')) return resolve();
        reject(new Error(msg));
      } else resolve();
    });
  });
}
function detachDebugger(tabId: number): Promise<void> {
  return new Promise((resolve) => { chrome.debugger.detach({ tabId }, () => resolve()); });
}
function sendCDP(tabId: number, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params as Record<string, string>, (result) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve((result as Record<string, unknown>) ?? {});
    });
  });
}

async function ensureContentScript(tabId: number): Promise<void> {
  try { await chrome.tabs.sendMessage(tabId, { type: 'PING' }); } catch {
    try { await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }); } catch {}
    // Firefox has no MAIN world here; this then fails and only logging is unavailable
    try { await chrome.scripting.executeScript({ target: { tabId }, files: ['console-hook.js'], world: 'MAIN' }); } catch {}
  }
}

async function sendToContent<T>(tabId: number, msg: Record<string, unknown>): Promise<T> {
  await ensureContentScript(tabId);
  return await chrome.tabs.sendMessage(tabId, msg) as T;
}

// ---------------------------------------------------------------------------
// Device presets (mirrors src/protocol.ts)
// ---------------------------------------------------------------------------
const DEVICE_PRESETS: Record<string, { width: number; height: number; deviceScaleFactor: number; mobile: boolean; touch?: boolean; userAgent?: string }> = {
  iPhone_SE: { width: 375, height: 667, deviceScaleFactor: 2, mobile: true, touch: true },
  iPhone_14: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, touch: true },
  iPhone_14_Pro_Max: { width: 430, height: 932, deviceScaleFactor: 3, mobile: true, touch: true },
  Pixel_7: { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true, touch: true },
  iPad_Mini: { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true, touch: true },
  iPad_Pro_12: { width: 1024, height: 1366, deviceScaleFactor: 2, mobile: true, touch: true },
  Desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false },
  Desktop_HD: { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false },
};

async function handleCaptureMobile(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); const tabId = tab.id!;
  const p = req.params ?? {};
  const width = (p['width'] as number) ?? 390;
  const height = (p['height'] as number) ?? 844;
  const deviceScaleFactor = (p['deviceScaleFactor'] as number) ?? 2;
  const mobile = (p['mobile'] as boolean) ?? true;
  const touch = p['touch'] as boolean | undefined;
  const userAgent = p['userAgent'] as string | undefined;

  await attachDebugger(tabId);
  try {
    const metrics: Record<string, unknown> = { width, height, deviceScaleFactor, mobile };
    if (touch !== undefined) metrics['touch'] = touch;
    await sendCDP(tabId, 'Emulation.setDeviceMetricsOverride', metrics);
    if (userAgent) await sendCDP(tabId, 'Emulation.setUserAgentOverride', { userAgent });
    if (touch ?? mobile) await sendCDP(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: true });
    await new Promise((r) => setTimeout(r, 400));
    const screenshotResult = await sendCDP(tabId, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: (p['fullPage'] as boolean) ?? true });
    const data = screenshotResult['data'] as string | undefined;
    if (!data) throw new Error(JSON.stringify({ error: 'SCREENSHOT_FAILED' }));
    return { id: req.id, success: true, data: { screenshotBase64: data, dimensions: { width, height } } };
  } finally {
    try { await sendCDP(tabId, 'Emulation.clearDeviceMetricsOverride'); } catch {}
    try { await sendCDP(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }); } catch {}
    try { await sendCDP(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: false }); } catch {}
    await detachDebugger(tabId);
  }
}

async function handleGetA11yTree(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); const tabId = tab.id!;
  await attachDebugger(tabId);
  try {
    await sendCDP(tabId, 'Accessibility.enable');
    const depth = req.params?.['depth'] as number | undefined;
    const result = await sendCDP(tabId, 'Accessibility.getFullAXTree', depth ? { depth } : {});
    return { id: req.id, success: true, data: { accessibilityTree: result } };
  } finally {
    try { await sendCDP(tabId, 'Accessibility.disable'); } catch {}
    await detachDebugger(tabId);
  }
}

async function handleClickElement(req: WSRequestMessage): Promise<WSResponseMessage> {
  const selector = req.params?.['selector'] as string | undefined;
  if (!selector) throw new Error(JSON.stringify({ error: 'MISSING_SELECTOR' }));
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const deadline = Date.now() + ((req.params?.['timeoutMs'] as number | undefined) ?? 5000);
  const attempt = () => chrome.scripting.executeScript({
    target: { tabId: tab.id! },
    func: (sel: string) => {
      const el = ((): Element | null => { try { return document.querySelector(sel); } catch { return null; } })() ?? ((): Element | null => { try { const r = document.evaluate(sel, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null); return r.singleNodeValue as Element | null; } catch { return null; } })();
      if (!el) return { clicked: false, error: 'ELEMENT_NOT_FOUND' };
      const rect = el.getBoundingClientRect();
      // SVG elements have no click()
      if (el instanceof HTMLElement) el.click();
      else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true }));
      return { clicked: true, bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
    },
    args: [selector],
  });
  let r: Record<string, unknown> | undefined;
  for (;;) {
    r = (await attempt())?.[0]?.result as Record<string, unknown> | undefined;
    if (r?.['clicked'] === true || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!r || r['clicked'] !== true) return { id: req.id, success: false, error: JSON.stringify({ error: 'ELEMENT_NOT_FOUND', selector }) };
  return { id: req.id, success: true, data: r as Record<string, unknown> };
}

async function handleScroll(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const direction = (req.params?.['direction'] as string) ?? 'down';
  const amount = req.params?.['amount'] as number | undefined;
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (dir: string, amt: number | null) => {
      const h = amt ?? window.innerHeight;
      switch (dir) {
        case 'up': window.scrollBy({ top: -h, behavior: 'smooth' }); break;
        case 'down': window.scrollBy({ top: h, behavior: 'smooth' }); break;
        case 'top': window.scrollTo({ top: 0, behavior: 'smooth' }); break;
        case 'bottom': window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); break;
      }
    },
    // Chrome refuses undefined in args; null falls through to the `??` default
    args: [direction, amount ?? null],
  });
  return { id: req.id, success: true, data: { direction, amount } };
}

async function handleNavigate(req: WSRequestMessage): Promise<WSResponseMessage> {
  const url = req.params?.['url'] as string;
  if (!url) throw new Error(JSON.stringify({ error: 'MISSING_URL' }));
  const tab = await getActiveTab();
  if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const timeoutMs = (req.params?.['timeoutMs'] as number) ?? 15000;
  let timer: number | undefined;
  let listener: ((tid: number, info: chrome.tabs.TabChangeInfo) => void) | undefined;
  let timedOut = false;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = self.setTimeout(() => reject(new Error(JSON.stringify({ error: 'NAVIGATION_TIMEOUT', url }))), timeoutMs) as unknown as number;
      listener = (tid: number, info: chrome.tabs.TabChangeInfo) => {
        if (tid === tab.id && info.status === 'complete') resolve();
      };
      chrome.tabs.onUpdated.addListener(listener);
      // Start navigating only once listening, so a fast load cannot be missed
      chrome.tabs.update(tab.id!, { url }).catch(reject);
    });
  } catch (e) {
    // Timeout is not fatal — return current tab state with warning
    if (!(e instanceof Error && e.message.includes('NAVIGATION_TIMEOUT'))) throw e;
    timedOut = true;
    log('Navigate timeout', e);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (listener) chrome.tabs.onUpdated.removeListener(listener);
  }
  const updated = await chrome.tabs.get(tab.id);
  if (!timedOut) {
    // A refused connection or bad host still "completes", on the browser's error page
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => true }); } catch (e) {
      if (e instanceof Error && e.message.includes('error page')) return { id: req.id, success: false, error: JSON.stringify({ error: 'NAVIGATION_FAILED', url }) };
    }
  }
  return { id: req.id, success: true, data: { url: updated.url, title: updated.title, ...(timedOut ? { timedOut: true, requestedUrl: url } : {}) } };
}

async function handleGoBack(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  await chrome.tabs.goBack(tab.id);
  return { id: req.id, success: true, data: {} };
}
async function handleGoForward(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  await chrome.tabs.goForward(tab.id);
  return { id: req.id, success: true, data: {} };
}

async function handleTypeText(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const res = await sendToContent<Record<string, unknown>>(tab.id, { type: 'TYPE_TEXT', selector: req.params?.['selector'], text: req.params?.['text'], clearFirst: req.params?.['clearFirst'] ?? true, submit: req.params?.['submit'] ?? false, delayMs: req.params?.['delayMs'] ?? 20 });
  if ((res as Record<string, unknown>)['error']) return { id: req.id, success: false, error: JSON.stringify(res) };
  return { id: req.id, success: true, data: res as Record<string, unknown> };
}
async function handlePressKey(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const res = await sendToContent<Record<string, unknown>>(tab.id, { type: 'PRESS_KEY', key: req.params?.['key'], selector: req.params?.['selector'], modifiers: req.params?.['modifiers'] });
  if ((res as Record<string, unknown>)['error']) return { id: req.id, success: false, error: JSON.stringify(res) };
  return { id: req.id, success: true, data: res as Record<string, unknown> };
}
async function handleHover(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const res = await sendToContent<Record<string, unknown>>(tab.id, { type: 'HOVER', selector: req.params?.['selector'] });
  if ((res as Record<string, unknown>)['error']) return { id: req.id, success: false, error: JSON.stringify(res) };
  return { id: req.id, success: true, data: res as Record<string, unknown> };
}
async function handleEvaluate(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const expression = req.params?.['expression'] as string;
  if (!expression) throw new Error(JSON.stringify({ error: 'MISSING_EXPRESSION' }));
  if (expression.length > 8000) throw new Error(JSON.stringify({ error: 'EXPRESSION_TOO_LONG', max: 8000 }));
  const res = await sendToContent<Record<string, unknown>>(tab.id, { type: 'EVALUATE', expression });
  if ((res as Record<string, unknown>)['error']) return { id: req.id, success: false, error: JSON.stringify(res) };
  // Cap response size
  let result = (res as Record<string, unknown>)['result'];
  try {
    const s = JSON.stringify(result);
    if (s.length > 200_000) result = s.slice(0, 200_000) + '... (truncated)';
  } catch {}
  return { id: req.id, success: true, data: { evaluationResult: result } };
}
async function handleGetConsoleLogs(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const level = (req.params?.['level'] as string) ?? 'all';
  const limit = (req.params?.['limit'] as number) ?? 100;
  const clear = (req.params?.['clear'] as boolean) ?? false;
  try {
    const res = await sendToContent<{ logs: unknown[] }>(tab.id, { type: 'GET_CONSOLE_LOGS', level, limit, clear });
    const logs = (res as Record<string, unknown>)['logs'] ?? [];
    let merged = [...consoleLogs, ...(logs as unknown[])];
    if (level !== 'all') merged = merged.filter((l) => (l as Record<string, unknown>)['level'] === level);
    merged = merged.slice(-limit);
    if (clear) consoleLogs.length = 0;
    return { id: req.id, success: true, data: { consoleLogs: merged } };
  } catch {
    let logs = [...consoleLogs];
    if (level !== 'all') logs = logs.filter((l) => l['level'] === level);
    return { id: req.id, success: true, data: { consoleLogs: logs.slice(-limit) } };
  }
}
async function handleGetViewportMetrics(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const metrics = await sendToContent<Record<string, unknown>>(tab.id, { type: 'GET_VIEWPORT_METRICS' });
  return { id: req.id, success: true, data: { viewportMetrics: metrics as unknown as Record<string, unknown> } as unknown as Record<string, unknown> };
}
async function handleGetMediaQueries(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const res = await sendToContent<{ queries: unknown[] }>(tab.id, { type: 'GET_MEDIA_QUERIES' });
  return { id: req.id, success: true, data: { mediaQueries: (res as Record<string, unknown>)['queries'] } as unknown as Record<string, unknown> };
}
async function handleSwipe(req: WSRequestMessage): Promise<WSResponseMessage> {
  const tab = await getActiveTab(); if (!tab.id) throw new Error(JSON.stringify({ error: 'NO_ACTIVE_TAB' }));
  const res = await sendToContent<Record<string, unknown>>(tab.id, { type: 'SWIPE', direction: req.params?.['direction'], distance: req.params?.['distance'], durationMs: req.params?.['durationMs'], selector: req.params?.['selector'] });
  if ((res as Record<string, unknown>)['error']) return { id: req.id, success: false, error: JSON.stringify(res) };
  return { id: req.id, success: true, data: res as Record<string, unknown> };
}
async function handleTabs(req: WSRequestMessage): Promise<WSResponseMessage> {
  const action = (req.params?.['action'] as string) ?? 'list';
  if (action === 'list') {
    const tabs = await chrome.tabs.query({});
    return { id: req.id, success: true, data: { tabs: tabs.map((t) => ({ id: t.id, url: t.url, title: t.title, active: t.active })) } };
  }
  if (action === 'create') {
    const url = req.params?.['url'] as string | undefined;
    const tab = await chrome.tabs.create({ url: url ?? 'about:blank' });
    return { id: req.id, success: true, data: { tabId: tab.id, url: tab.url } };
  }
  if (action === 'close') {
    const tabId = req.params?.['tabId'] as number | undefined;
    if (!tabId) throw new Error(JSON.stringify({ error: 'MISSING_TABID' }));
    await chrome.tabs.remove(tabId);
    return { id: req.id, success: true, data: { tabId } };
  }
  return { id: req.id, success: false, error: JSON.stringify({ error: 'UNKNOWN_TABS_ACTION', action }) };
}

async function handleAuditResponsive(req: WSRequestMessage): Promise<WSResponseMessage> {
  const devices = (req.params?.['devices'] as string[]) ?? ['iPhone_SE', 'iPhone_14', 'Pixel_7', 'iPad_Mini', 'Desktop'];
  if (devices.length > 8) throw new Error(JSON.stringify({ error: 'TOO_MANY_DEVICES', max: 8 }));
  const includeScreenshots = (req.params?.['includeScreenshots'] as boolean) ?? false;
  const checkTapTargets = (req.params?.['checkTapTargets'] as boolean) ?? true;
  const tab = await getActiveTab(); const tabId = tab.id!;
  const url = tab.url ?? 'unknown';
  const breakpoints: Array<Record<string, unknown>> = [];
  // MCP SDK clients drop the connection on a message over 10 MB, so cap the total
  let screenshotBudget = 8_000_000;

  await attachDebugger(tabId);
  try {
    for (const device of devices) {
      const preset = DEVICE_PRESETS[device];
      if (!preset) continue;
      try {
        await sendCDP(tabId, 'Emulation.setDeviceMetricsOverride', { width: preset.width, height: preset.height, deviceScaleFactor: preset.deviceScaleFactor, mobile: preset.mobile });
      } catch (e) {
        log('Emulation failed for', device, e);
        breakpoints.push({ device, width: preset.width, height: preset.height, hasOverflow: false, issues: [{ type: 'EMULATION_FAILED', severity: 'warning', selector: 'device', description: String(e), viewport: device }] });
        continue;
      }
      await new Promise((r) => setTimeout(r, 350));
      let snapshot: Record<string, unknown>;
      try {
        snapshot = await sendToContent<Record<string, unknown>>(tabId, { type: 'GET_AUDIT_SNAPSHOT', checkTapTargets });
      } catch {
        snapshot = { viewportWidth: preset.width, viewportHeight: preset.height, scrollWidth: preset.width, hasMetaViewport: true, metaViewportContent: '', elements: [] };
      }
      const elements = (snapshot['elements'] as Array<Record<string, unknown>>) ?? [];
      const issues: Array<Record<string, unknown>> = [];
      const vw = preset.width;
      const vh = preset.height;
      const scrollWidth = (snapshot['scrollWidth'] as number) ?? vw;
      const hasMetaViewport = snapshot['hasMetaViewport'] as boolean;
      const metaContent = snapshot['metaViewportContent'] as string | null;
      if (!hasMetaViewport) issues.push({ type: 'MISSING_VIEWPORT', severity: 'error', selector: '<head>', description: 'Missing <meta name="viewport">', viewport: device });
      else if (metaContent?.includes('user-scalable=no')) issues.push({ type: 'VIEWPORT_UNSCALABLE', severity: 'warning', selector: 'meta[name="viewport"]', description: 'Viewport disables user scaling', viewport: device });
      if (scrollWidth > vw + 1) issues.push({ type: 'HORIZONTAL_OVERFLOW', severity: 'error', selector: 'document', description: `scrollWidth ${scrollWidth}px > viewport ${vw}px`, viewport: device });
      for (const el of elements) {
        const box = el['box'] as { x: number; y: number; width: number; height: number };
        const isFixedWidth = !!el['isFixedWidth'];
        if (isFixedWidth && box.width > vw) issues.push({ type: 'FIXED_WIDTH_OVERFLOW', severity: 'error', selector: el['selector'], description: `${el['tag']} width ${Math.round(box.width)}px > viewport ${vw}px`, box, viewport: device });
        if (checkTapTargets && el['isInteractive']) {
          if (box.width < 44 || box.height < 44) {
            if (box.width > 0 && box.height > 0) issues.push({ type: 'SMALL_TAP_TARGET', severity: 'warning', selector: el['selector'], description: `Tap target ${Math.round(box.width)}x${Math.round(box.height)}px <44px`, box, viewport: device });
          }
        }
      }
      let screenshotBase64: string | undefined;
      let screenshotOmitted: string | undefined;
      if (includeScreenshots) {
        try {
          const scr = await sendCDP(tabId, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
          const data = scr['data'] as string | undefined;
          // Drop huge screenshots: a truncated PNG is corrupt
          if (data && data.length <= Math.min(4_000_000, screenshotBudget)) {
            screenshotBase64 = data;
            screenshotBudget -= data.length;
          } else if (data) screenshotOmitted = 'too large to include; audit fewer devices or a shorter page';
        } catch {}
      }
      breakpoints.push({ device, width: vw, height: vh, hasOverflow: scrollWidth > vw + 1, issues, ...(screenshotBase64 ? { screenshotBase64 } : {}), ...(screenshotOmitted ? { screenshotOmitted } : {}), ...(snapshot['truncated'] ? { elementsTruncated: true } : {}) });
    }
  } finally {
    try { await sendCDP(tabId, 'Emulation.clearDeviceMetricsOverride'); } catch {}
    try { await sendCDP(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }); } catch {}
    await detachDebugger(tabId);
  }
  const totalIssues = breakpoints.reduce((n, b) => n + ((b['issues'] as unknown[])?.length ?? 0), 0);
  const errors = breakpoints.reduce((n, b) => n + ((b['issues'] as Array<Record<string, unknown>>)?.filter((i) => i['severity'] === 'error').length ?? 0), 0);
  const warnings = totalIssues - errors;
  const auditResult = { url, timestamp: new Date().toISOString(), breakpoints, summary: { totalIssues, errors, warnings, passed: errors === 0 } };
  return { id: req.id, success: true, data: { auditResult } as unknown as Record<string, unknown> };
}

async function handleScreenshotMatrix(req: WSRequestMessage): Promise<WSResponseMessage> {
  const devices = (req.params?.['devices'] as string[]) ?? ['iPhone_SE', 'iPhone_14', 'Pixel_7', 'Desktop'];
  if (devices.length > 6) throw new Error(JSON.stringify({ error: 'TOO_MANY_DEVICES', max: 6, hint: 'Max 6 devices per matrix to avoid OOM' }));
  const tab = await getActiveTab(); const tabId = tab.id!;
  const screenshots: Array<{ device: string; width: number; height: number; base64: string }> = [];
  await attachDebugger(tabId);
  try {
    for (const device of devices) {
      const preset = DEVICE_PRESETS[device];
      if (!preset) continue;
      await sendCDP(tabId, 'Emulation.setDeviceMetricsOverride', { width: preset.width, height: preset.height, deviceScaleFactor: preset.deviceScaleFactor, mobile: preset.mobile });
      await new Promise((r) => setTimeout(r, 350));
      const scr = await sendCDP(tabId, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: (req.params?.['fullPage'] as boolean) ?? true });
      const data = scr['data'] as string;
      if (data) screenshots.push({ device, width: preset.width, height: preset.height, base64: data });
    }
  } finally {
    try { await sendCDP(tabId, 'Emulation.clearDeviceMetricsOverride'); } catch {}
    try { await sendCDP(tabId, 'Emulation.setUserAgentOverride', { userAgent: '' }); } catch {}
    await detachDebugger(tabId);
  }
  return { id: req.id, success: true, data: { screenshots } as unknown as Record<string, unknown> };
}

async function handleAction(req: WSRequestMessage): Promise<WSResponseMessage> {
  switch (req.action) {
    case 'CAPTURE_MOBILE': return handleCaptureMobile(req);
    case 'GET_A11Y_TREE': return handleGetA11yTree(req);
    case 'CLICK_ELEMENT': return handleClickElement(req);
    case 'SCROLL': return handleScroll(req);
    case 'NAVIGATE': return handleNavigate(req);
    case 'GO_BACK': return handleGoBack(req);
    case 'GO_FORWARD': return handleGoForward(req);
    case 'TYPE_TEXT': return handleTypeText(req);
    case 'PRESS_KEY': return handlePressKey(req);
    case 'HOVER_ELEMENT': return handleHover(req);
    case 'EVALUATE_JS': return handleEvaluate(req);
    case 'GET_CONSOLE_LOGS': return handleGetConsoleLogs(req);
    case 'GET_VIEWPORT_METRICS': return handleGetViewportMetrics(req);
    case 'GET_MEDIA_QUERIES': return handleGetMediaQueries(req);
    case 'AUDIT_RESPONSIVE': return handleAuditResponsive(req);
    case 'SCREENSHOT_MATRIX': return handleScreenshotMatrix(req);
    case 'SWIPE': return handleSwipe(req);
    case 'TABS_LIST':
    case 'TABS_CREATE':
    case 'TABS_CLOSE': return handleTabs(req);
    default: return { id: req.id, success: false, error: JSON.stringify({ error: 'UNKNOWN_ACTION', action: req.action }) };
  }
}

// --- Popup + offscreen-document messaging ---
chrome.runtime.onMessage.addListener((msg: Record<string, unknown>, _sender, sendResponse) => {
  if (msg['type'] === 'FOVEA_GET_WS_SETTINGS') {
    // The offscreen document can't read chrome.storage itself — only the
    // service worker has full extension API access there.
    loadWsSettings().then(() => sendResponse({ wsPort, wsToken }));
    return true;
  }
  if (msg['type'] === 'FOVEA_WS_STATUS') {
    // Reported by the offscreen document (Chrome path only)
    wsConnected = !!msg['connected'];
    updateBadge(wsConnected);
    return false;
  }
  if (msg['type'] === 'FOVEA_WS_ACTION') {
    // Action request relayed in from the offscreen document's WebSocket — only the
    // service worker has chrome.debugger/tabs access, so it does the actual work.
    const payload = msg['payload'] as WSRequestMessage;
    handleAction(payload)
      .then(sendResponse)
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        sendResponse({ id: payload?.id, success: false, error: message });
      });
    return true;
  }
  if (msg['type'] === 'GET_WS_STATUS') {
    if (HAS_OFFSCREEN) {
      // wsConnected is lost when the service worker restarts, so ask the socket's owner
      chrome.runtime.sendMessage({ type: 'FOVEA_QUERY_STATUS' })
        .then((r?: { connected?: boolean; replaced?: boolean }) => { wsConnected = !!r?.connected; wsReplaced = !!r?.replaced; })
        .catch(() => { wsConnected = false; })
        .finally(() => { updateBadge(wsConnected); sendResponse({ connected: wsConnected, replaced: wsReplaced }); });
      return true;
    }
    sendResponse({ connected: ws !== null && ws.readyState === WebSocket.OPEN, replaced: wsReplaced });
    return true;
  }
  if (msg['type'] === 'RECONNECT_WS') {
    (async () => {
      if (HAS_OFFSCREEN) {
        await ensureOffscreenDocument();
        try { await chrome.runtime.sendMessage({ type: 'FOVEA_RECONNECT' }); } catch {}
        sendResponse({ reconnecting: true });
        return;
      }
      await loadWsSettings();
      wsReplaced = false;
      if (ws) { try { ws.close(); } catch {} ws = null; }
      reconnectDelay = RECONNECT_BASE_MS;
      reconnectAlarmSet = false;
      try { chrome.alarms.clear('fovea_reconnect'); } catch {}
      connectWebSocket();
      sendResponse({ reconnecting: true, port: wsPort });
    })();
    return true;
  }
  if (msg['type'] === 'GET_TABS') {
    chrome.tabs.query({}).then((tabs) => sendResponse({ tabs: tabs.map((t) => ({ id: t.id, url: t.url, title: t.title })) }));
    return true;
  }
  return false;
});

if (HAS_OFFSCREEN) ensureOffscreenDocument();
else loadWsSettings().then(connectWebSocket);
