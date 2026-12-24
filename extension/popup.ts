document.addEventListener('DOMContentLoaded', async () => {
  const statusText = document.getElementById('status-text')!;
  const statusDot = document.getElementById('status-dot')!;
  const reconnectBtn = document.getElementById('reconnect-btn')!;
  const auditBtn = document.getElementById('audit-btn') as HTMLButtonElement;
  const tabsList = document.getElementById('tabs-list')!;
  const metaText = document.getElementById('meta-text')!;
  const portInput = document.getElementById('port-input') as HTMLInputElement;
  const tokenInput = document.getElementById('token-input') as HTMLInputElement;

  try {
    const stored = await chrome.storage.local.get(['wsPort', 'wsToken']);
    if (typeof stored['wsPort'] === 'number') portInput.value = String(stored['wsPort']);
    if (typeof stored['wsToken'] === 'string') tokenInput.value = stored['wsToken'];
  } catch {}

  async function checkStatus(): Promise<void> {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_WS_STATUS' }) as { connected?: boolean; replaced?: boolean } | undefined;
      if (response?.connected) {
        statusText.textContent = 'Connected';
        statusDot.className = 'dot connected';
        metaText.textContent = 'Ready — MCP server connected';
      } else {
        statusText.textContent = 'Disconnected';
        statusDot.className = 'dot disconnected';
        metaText.textContent = response?.replaced
          ? 'Another browser took over. Press Reconnect to take it back.'
          : 'Start MCP server: node dist/server/index.js';
      }
    } catch {
      statusText.textContent = 'Disconnected';
      statusDot.className = 'dot disconnected';
    }
    // Load tabs — XSS-safe: use textContent, never innerHTML
    try {
      const tabsRes = await chrome.runtime.sendMessage({ type: 'GET_TABS' }) as { tabs?: Array<{ id: number; url: string; title: string }> } | undefined;
      if (tabsRes?.tabs?.length) {
        tabsList.style.display = 'block';
        tabsList.replaceChildren();
        for (const t of tabsRes.tabs.slice(0, 5)) {
          const div = document.createElement('div');
          div.textContent = t.title || t.url || 'Untitled';
          div.title = t.url || '';
          div.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:2px 0;border-bottom:1px solid #f3f4f6';
          tabsList.appendChild(div);
        }
      } else {
        tabsList.style.display = 'none';
      }
    } catch {}
  }

  reconnectBtn.addEventListener('click', async () => {
    statusText.textContent = 'Connecting...';
    statusDot.className = 'dot disconnected';
    const port = Number(portInput.value);
    const validPort = Number.isInteger(port) && port > 0 && port < 65536 ? port : 8080;
    portInput.value = String(validPort);
    const token = tokenInput.value.trim();
    try {
      await chrome.storage.local.set({ wsPort: validPort });
      if (token) await chrome.storage.local.set({ wsToken: token });
      else await chrome.storage.local.remove('wsToken');
    } catch {}
    try { await chrome.runtime.sendMessage({ type: 'RECONNECT_WS' }); } catch {}
    setTimeout(checkStatus, 1200);
  });

  auditBtn.addEventListener('click', async () => {
    auditBtn.textContent = 'Auditing…';
    auditBtn.disabled = true;
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabId = tabs[0]?.id;
      if (tabId) {
        // Quick viewport check without waiting for WS
        const res = await chrome.tabs.sendMessage(tabId, { type: 'GET_VIEWPORT_METRICS' }).catch(() => null) as Record<string, unknown> | null;
        if (res) {
          const hasOverflow = (res as Record<string, unknown>)['hasHorizontalOverflow'];
          const hasMeta = (res as Record<string, unknown>)['hasMetaViewport'];
          if (hasOverflow) auditBtn.textContent = '⚠️ Overflow detected!';
          else if (!hasMeta) auditBtn.textContent = '⚠️ No viewport meta';
          else auditBtn.textContent = '✅ Looks responsive';
          setTimeout(() => { auditBtn.textContent = '🔍 Audit This Page'; auditBtn.disabled = false; }, 2500);
          return;
        }
      }
      auditBtn.textContent = 'Check MCP logs';
    } catch {
      auditBtn.textContent = 'Error';
    }
    setTimeout(() => { auditBtn.textContent = '🔍 Audit This Page'; auditBtn.disabled = false; }, 2000);
  });

  checkStatus();
  // Poll every 3s
  setInterval(checkStatus, 3000);
});
