/**
 * Fovea Web — offscreen.ts — owns the persistent WebSocket connection to the
 * local MCP bridge. Runs in a Chrome offscreen document, which (unlike the
 * background service worker) is not suspended after ~30s idle, so the socket
 * survives. Action requests are relayed to/from the service worker over
 * chrome.runtime messaging, since only the SW has chrome.debugger/tabs access.
 */

const DEFAULT_WS_PORT = 8080;
const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 30000;

let ws: WebSocket | null = null;
let reconnectDelay = RECONNECT_BASE_MS;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let wsPort = DEFAULT_WS_PORT;
let wsToken: string | undefined;
// Another browser took over the bridge; wait for the user before connecting again
let replaced = false;

function log(...args: unknown[]): void { console.log('[Fovea Web Offscreen]', ...args); }

function buildWsUrl(): string {
  const base = `ws://127.0.0.1:${wsPort}`;
  return wsToken ? `${base}?token=${encodeURIComponent(wsToken)}` : base;
}

async function loadWsSettings(): Promise<void> {
  // Offscreen documents can't use chrome.storage directly — only chrome.runtime
  // messaging is available here — so ask the service worker for the settings.
  try {
    const settings = await chrome.runtime.sendMessage({ type: 'FOVEA_GET_WS_SETTINGS' }) as { wsPort?: number; wsToken?: string } | undefined;
    if (settings && typeof settings.wsPort === 'number' && settings.wsPort > 0 && settings.wsPort < 65536) wsPort = settings.wsPort;
    wsToken = settings && typeof settings.wsToken === 'string' && settings.wsToken ? settings.wsToken : undefined;
  } catch (e) { log('Failed to load WS settings, using defaults', e); }
}

function reportStatus(connected: boolean): void {
  chrome.runtime.sendMessage({ type: 'FOVEA_WS_STATUS', connected }).catch(() => {});
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
  reconnectTimer = setTimeout(() => { reconnectTimer = undefined; connectWebSocket(); }, delay);
}

function connectWebSocket(): void {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const url = buildWsUrl();
  log(`Connecting to ws://127.0.0.1:${wsPort} ${wsToken ? '(token protected)' : ''} ...`);
  try {
    ws = new WebSocket(url);
  } catch (e) { log('WS construct failed', e); scheduleReconnect(); return; }
  // close() is asynchronous: a replaced socket's events must not clobber the new one
  const socket = ws;
  ws.onopen = () => { log('WebSocket connected'); reconnectDelay = RECONNECT_BASE_MS; reportStatus(true); };
  ws.onmessage = async (event: MessageEvent) => {
    let req: { id: string; action: string; params?: Record<string, unknown> };
    try { req = JSON.parse(event.data as string); } catch { log('Invalid JSON', event.data); return; }
    let response: unknown;
    try {
      response = await chrome.runtime.sendMessage({ type: 'FOVEA_WS_ACTION', payload: req });
    } catch (err) {
      response = { id: req.id, success: false, error: err instanceof Error ? err.message : String(err) };
    }
    try { socket.send(JSON.stringify(response)); } catch (e) { log('Failed to send response', e); }
  };
  ws.onclose = (e: CloseEvent) => {
    if (ws !== socket) return;
    log('WebSocket closed', e.code);
    ws = null;
    reportStatus(false);
    if (e.code === 4001) replaced = true;
    else scheduleReconnect();
  };
  ws.onerror = () => { log('WebSocket error'); };
}

chrome.runtime.onMessage.addListener((msg: Record<string, unknown>, _sender, sendResponse) => {
  if (msg['type'] === 'FOVEA_QUERY_STATUS') {
    sendResponse({ connected: ws !== null && ws.readyState === WebSocket.OPEN, replaced });
    return false;
  }
  if (msg['type'] === 'FOVEA_RECONNECT') {
    loadWsSettings().then(() => {
      if (ws) { try { ws.close(); } catch {} ws = null; }
      reconnectDelay = RECONNECT_BASE_MS;
      replaced = false;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = undefined; }
      connectWebSocket();
    });
  }
  return false;
});

loadWsSettings().then(connectWebSocket);
