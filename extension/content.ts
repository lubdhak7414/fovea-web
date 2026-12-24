/**
 * content.ts — Content script for page DOM inspection & interaction
 * Injected into every page. Handles element bounds, typing, hovering,
 * viewport metrics, media queries, audit snapshot & console interception.
 */

export interface ElementBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  tag: string;
  selector: string;
}

// ---------------------------------------------------------------------------
// Console interception — buffer logs for get_console_logs tool
// ---------------------------------------------------------------------------
type LogEntry = { level: 'log' | 'info' | 'warn' | 'error' | 'debug'; text: string; timestamp: number };
const consoleBuffer: LogEntry[] = [];
const MAX_BUFFER = 500;
(function installConsoleHook() {
  const levels: Array<'log' | 'info' | 'warn' | 'error' | 'debug'> = ['log', 'info', 'warn', 'error', 'debug'];
  for (const lvl of levels) {
    const orig = console[lvl].bind(console) as (...args: unknown[]) => void;
    // @ts-ignore
    console[lvl] = (...args: unknown[]) => {
      try {
        const text = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
        consoleBuffer.push({ level: lvl, text: text.slice(0, 2000), timestamp: Date.now() });
        if (consoleBuffer.length > MAX_BUFFER) consoleBuffer.shift();
      } catch {}
      orig(...args);
    };
  }
  window.addEventListener('error', (e) => {
    consoleBuffer.push({ level: 'error', text: `${e.message} @ ${e.filename}:${e.lineno}`, timestamp: Date.now() });
    if (consoleBuffer.length > MAX_BUFFER) consoleBuffer.shift();
  });
  window.addEventListener('unhandledrejection', (e) => {
    const text = e.reason ? String(e.reason) : 'Unhandled rejection';
    consoleBuffer.push({ level: 'error', text, timestamp: Date.now() });
    if (consoleBuffer.length > MAX_BUFFER) consoleBuffer.shift();
  });
})();

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------
function queryElement(selector: string): Element | null {
  let el: Element | null = null;
  // querySelector throws on XPath syntax, so it must not abort the XPath fallback
  try { el = document.querySelector(selector); } catch {}
  if (!el) {
    try {
      const r = document.evaluate(selector, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
      el = r.singleNodeValue as Element | null;
    } catch {}
  }
  return el;
}

function getElementBounds(selector: string): ElementBounds | null {
  const el = queryElement(selector);
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const style = window.getComputedStyle(el as Element);
  const visible = style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, visible, tag: el.tagName.toLowerCase(), selector };
}

function sameValue(type: string, actual: string, expected: string): boolean {
  if (actual === expected) return true;
  if (actual === '') return false;
  if (type === 'color') return actual === expected.toLowerCase();
  if (type === 'range') return Number(actual) === Number(expected);
  // The browser normalises datetime-local, e.g. a space becomes "T"
  if (type === 'datetime-local') return Date.parse(actual) === Date.parse(expected.replace(' ', 'T'));
  return false;
}

function smoothScrollTo(options: { top?: number; left?: number; behavior?: ScrollBehavior }): void {
  window.scrollTo({ top: options.top, left: options.left, behavior: options.behavior ?? 'smooth' });
}

function extractVisibleText(): string {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  let len = 0;
  let node: Text | null;
  while ((node = walker.nextNode() as Text | null) !== null) {
    const text = node.textContent?.trim();
    if (!text) continue;
    const parent = node.parentElement;
    if (!parent) continue;
    const style = window.getComputedStyle(parent);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    parts.push(text);
    len += text.length;
    if (len > 5000) break;
  }
  return parts.join(' ').slice(0, 8000);
}

function getViewportMetrics() {
  const vv = window.visualViewport;
  const meta = document.querySelector('meta[name="viewport"]');
  const style = getComputedStyle(document.documentElement);
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    devicePixelRatio: window.devicePixelRatio,
    visualViewport: vv ? { width: vv.width, height: vv.height, offsetLeft: vv.offsetLeft, offsetTop: vv.offsetTop, scale: vv.scale } : undefined,
    screenWidth: window.screen.width,
    screenHeight: window.screen.height,
    hasMetaViewport: !!meta,
    metaViewportContent: meta?.getAttribute('content') ?? null,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    hasVerticalOverflow: document.documentElement.scrollHeight > window.innerHeight + 1,
    safeAreaInsets: {
      top: style.getPropertyValue('env(safe-area-inset-top)') || '0px',
      right: style.getPropertyValue('env(safe-area-inset-right)') || '0px',
      bottom: style.getPropertyValue('env(safe-area-inset-bottom)') || '0px',
      left: style.getPropertyValue('env(safe-area-inset-left)') || '0px',
    },
    url: location.href,
    title: document.title,
  };
}

function getMediaQueries(): Array<{ media: string; matches: boolean; type: string }> {
  const result: Array<{ media: string; matches: boolean; type: string }> = [];
  // Stylesheets media
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = (sheet as CSSStyleSheet).cssRules;
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSMediaRule) {
          const media = (rule as CSSMediaRule).media.mediaText;
          try { result.push({ media, matches: window.matchMedia(media).matches, type: 'media' }); } catch {}
        }
      }
    } catch {
      // CORS sheet
    }
  }
  // Common breakpoints probe
  const probes = ['(max-width: 768px)', '(max-width: 1024px)', '(min-width: 768px)', '(orientation: portrait)', '(pointer: coarse)', '(hover: none)'];
  for (const p of probes) {
    if (!result.some((r) => r.media === p)) {
      try { result.push({ media: p, matches: window.matchMedia(p).matches, type: 'media' }); } catch {}
    }
  }
  return result.slice(0, 50);
}

function collectAuditSnapshot(checkTapTargets: boolean) {
  const elements: Array<{ selector: string; tag: string; box: { x: number; y: number; width: number; height: number }; computedWidth: string; computedPosition: string; isFixedWidth: boolean; isInteractive: boolean }> = [];
  const all = document.querySelectorAll('*');
  let count = 0;
  let truncated = false;
  for (const el of Array.from(all)) {
    if (count > 300) { truncated = true; break; }
    const rect = (el as HTMLElement).getBoundingClientRect();
    // Skip invisible / tiny
    if (rect.width === 0 && rect.height === 0) continue;
    const style = window.getComputedStyle(el as Element);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const computedWidth = style.width;
    const isFixedWidth = /^\d+px$/.test(computedWidth.trim());
    const tag = el.tagName.toLowerCase();
    const isInteractive = ['a', 'button', 'input', 'select', 'textarea'].includes(tag) || (el as HTMLElement).onclick !== null || el.getAttribute('role') === 'button' || style.cursor === 'pointer';
    // Build selector
    let selector = tag;
    if ((el as HTMLElement).id) selector += `#${(el as HTMLElement).id}`;
    else if (el.className && typeof el.className === 'string') {
      const cls = el.className.trim().split(/\s+/).slice(0, 2).join('.');
      if (cls) selector += `.${cls}`;
    }
    elements.push({
      selector: selector.slice(0, 120),
      tag,
      box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      computedWidth,
      computedPosition: style.position,
      isFixedWidth,
      isInteractive: checkTapTargets ? isInteractive : false,
    });
    count++;
  }
  const meta = document.querySelector('meta[name="viewport"]');
  return {
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
    hasMetaViewport: !!meta,
    metaViewportContent: meta?.getAttribute('content') ?? null,
    elements,
    truncated,
  };
}

function doSwipe(direction: 'up' | 'down' | 'left' | 'right', distance: number, durationMs: number, selector?: string) {
  const target = selector ? queryElement(selector) : document.documentElement;
  if (!target) throw new Error('ELEMENT_NOT_FOUND');
  const rect = (target as HTMLElement).getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  let dx = 0, dy = 0;
  switch (direction) {
    case 'up': dy = -distance; break;
    case 'down': dy = distance; break;
    case 'left': dx = -distance; break;
    case 'right': dx = distance; break;
  }
  const startX = cx, startY = cy, endX = cx + dx, endY = cy + dy;
  // One identifier for the whole gesture, so libraries can follow the finger
  const identifier = Date.now();
  function dispatchTouch(type: string, x: number, y: number) {
    const touch = new Touch({ identifier, target: target as EventTarget, clientX: x, clientY: y, radiusX: 1, radiusY: 1, force: 1 } as TouchInit);
    const ev = new TouchEvent(type, { touches: type === 'touchend' ? [] : [touch], targetTouches: type === 'touchend' ? [] : [touch], changedTouches: [touch], bubbles: true, cancelable: true });
    (target as HTMLElement).dispatchEvent(ev);
  }
  // Fallback to mouse if Touch not available
  try {
    dispatchTouch('touchstart', startX, startY);
    setTimeout(() => dispatchTouch('touchmove', endX, endY), durationMs / 2);
    setTimeout(() => dispatchTouch('touchend', endX, endY), durationMs);
  } catch {
    // pointer events fallback
    (target as HTMLElement).dispatchEvent(new PointerEvent('pointerdown', { clientX: startX, clientY: startY, bubbles: true }));
    (target as HTMLElement).dispatchEvent(new PointerEvent('pointermove', { clientX: endX, clientY: endY, bubbles: true }));
    (target as HTMLElement).dispatchEvent(new PointerEvent('pointerup', { clientX: endX, clientY: endY, bubbles: true }));
  }
  // Also scroll as visual effect
  // Content follows the finger, so the page scrolls the opposite way
  window.scrollBy({ left: -dx * 0.5, top: -dy * 0.5, behavior: 'smooth' });
  return { direction, distance, durationMs };
}

// ---------------------------------------------------------------------------
// Message listener
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg: Record<string, unknown>, _sender, sendResponse) => {
  (async () => {
    try {
      switch (msg['type']) {
        case 'GET_BOUNDS': {
          const selector = msg['selector'] as string;
          const bounds = getElementBounds(selector);
          if (!bounds) sendResponse({ error: 'ELEMENT_NOT_FOUND', selector });
          else sendResponse({ bounds });
          break;
        }
        case 'TYPE_TEXT': {
          const selector = msg['selector'] as string;
          const text = msg['text'] as string;
          const clearFirst = msg['clearFirst'] as boolean;
          const submit = msg['submit'] as boolean;
          const delayMs = (msg['delayMs'] as number) ?? 20;
          const el = queryElement(selector) as HTMLElement | null;
          if (!el) { sendResponse({ error: 'ELEMENT_NOT_FOUND', selector }); break; }
          (el as HTMLElement).focus();
          const isContentEditable = (el as HTMLElement).isContentEditable;
          if (clearFirst) {
            if ('value' in el) (el as HTMLInputElement).value = '';
            else if (isContentEditable) el.textContent = '';
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
          const input = el as HTMLInputElement;
          const type = el instanceof HTMLInputElement ? el.type : '';
          // These reject partial values, so they can only be set in one step
          const atOnce = ['date', 'datetime-local', 'month', 'week', 'time', 'color', 'range'].includes(type);
          const base = 'value' in el ? input.value : '';
          if (atOnce) {
            input.value = text;
            el.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            // Simulate typing with delay
            let typed = '';
            for (const ch of text) {
              typed += ch;
              // A number field blanks values such as "1." or "-", so rewrite the whole prefix
              if (type === 'number') input.value = base + typed;
              else if ('value' in el) input.value += ch;
              else if (isContentEditable) el.textContent = (el.textContent ?? '') + ch;
              el.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
              el.dispatchEvent(new KeyboardEvent('keypress', { key: ch, bubbles: true }));
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new KeyboardEvent('keyup', { key: ch, bubbles: true }));
              if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
            }
          }
          el.dispatchEvent(new Event('change', { bubbles: true }));
          if (atOnce || type === 'number') {
            const expected = atOnce ? text : base + text;
            if (!sameValue(type, input.value, expected)) {
              sendResponse({ error: 'VALUE_REJECTED', selector, expected, value: input.value });
              break;
            }
          }
          let submitted: boolean | undefined;
          if (submit) {
            submitted = false;
            const proceed = el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
            const form = input.form ?? el.closest('form');
            if (proceed && form) {
              const button = form.querySelector<HTMLButtonElement | HTMLInputElement>('button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]');
              if (!button?.disabled) {
                submitted = form.noValidate || !form.matches(':invalid');
                form.requestSubmit(button ?? undefined);
              }
            }
          }
          // Report what the field holds when the page or browser changed it (never for passwords)
          const changed = !atOnce && type !== 'password' && 'value' in el && input.value !== base + text;
          sendResponse({ success: true, selector, typed: text.length, delayMs, ...(submitted === undefined ? {} : { submitted }), ...(changed ? { value: input.value } : {}) });
          break;
        }
        case 'PRESS_KEY': {
          const key = msg['key'] as string;
          const selector = msg['selector'] as string | undefined;
          const found = selector ? queryElement(selector) : null;
          if (selector && !found) { sendResponse({ error: 'ELEMENT_NOT_FOUND', selector }); break; }
          (found as HTMLElement | null)?.focus();
          const target = found ?? document.activeElement ?? document.body;
          const evInit: KeyboardEventInit = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true };
          const mods = msg['modifiers'] as string[] | undefined;
          if (mods?.includes('Alt')) evInit.altKey = true;
          if (mods?.includes('Control')) evInit.ctrlKey = true;
          if (mods?.includes('Meta')) evInit.metaKey = true;
          if (mods?.includes('Shift')) evInit.shiftKey = true;
          (target as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', evInit));
          (target as HTMLElement).dispatchEvent(new KeyboardEvent('keyup', evInit));
          if (key === 'Enter' && target instanceof HTMLInputElement) target.dispatchEvent(new Event('change', { bubbles: true }));
          sendResponse({ success: true, key });
          break;
        }
        case 'HOVER': {
          const selector = msg['selector'] as string;
          const el = queryElement(selector);
          if (!el) { sendResponse({ error: 'ELEMENT_NOT_FOUND', selector }); break; }
          const rect = el.getBoundingClientRect();
          el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }));
          el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
          sendResponse({ success: true, selector, bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } });
          break;
        }
        case 'EVALUATE': {
          const expression = String(msg['expression'] ?? '');
          if (expression.length > 8000) { sendResponse({ error: JSON.stringify({ error: 'EXPRESSION_TOO_LONG', max: 8000 }) }); break; }
          let result: unknown;
          try {
            // Timeout via Promise.race 3s
            const evalPromise = (async () => {
              let v: unknown = Function(`"use strict"; return (${expression})`)();
              if (v instanceof Promise) v = await v;
              return v;
            })();
            const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('EVAL_TIMEOUT 3000ms')), 3000));
            result = await Promise.race([evalPromise, timeout]);
          } catch (e) { sendResponse({ error: e instanceof Error ? e.message : String(e) }); break; }
          let serialized: unknown = (() => { try { return JSON.parse(JSON.stringify(result)); } catch { return String(result); } })();
          try {
            const s = JSON.stringify(serialized);
            if (s.length > 200_000) serialized = s.slice(0, 200_000) + '... (truncated)';
          } catch {}
          sendResponse({ result: serialized, type: typeof result });
          break;
        }
        case 'GET_CONSOLE_LOGS': {
          const level = msg['level'] as string;
          const limit = msg['limit'] as number;
          let logs = [...consoleBuffer];
          if (level !== 'all') logs = logs.filter((l) => l.level === level);
          logs = logs.slice(-limit);
          if (msg['clear']) consoleBuffer.length = 0;
          sendResponse({ logs });
          break;
        }
        case 'GET_VIEWPORT_METRICS': {
          sendResponse(getViewportMetrics());
          break;
        }
        case 'GET_MEDIA_QUERIES': {
          sendResponse({ queries: getMediaQueries() });
          break;
        }
        case 'GET_AUDIT_SNAPSHOT': {
          const checkTapTargets = msg['checkTapTargets'] as boolean ?? true;
          sendResponse(collectAuditSnapshot(checkTapTargets));
          break;
        }
        case 'SWIPE': {
          const direction = msg['direction'] as 'up' | 'down' | 'left' | 'right';
          const distance = msg['distance'] as number ?? 300;
          const durationMs = msg['durationMs'] as number ?? 300;
          const selector = msg['selector'] as string | undefined;
          const r = doSwipe(direction, distance, durationMs, selector);
          sendResponse({ success: true, ...r });
          break;
        }
        case 'SCROLL': {
          const direction = (msg['direction'] as string) ?? 'down';
          const amount = msg['amount'] as number | undefined;
          const h = amount ?? window.innerHeight;
          switch (direction) {
            case 'up': window.scrollBy({ top: -h, behavior: 'smooth' }); break;
            case 'down': window.scrollBy({ top: h, behavior: 'smooth' }); break;
            case 'top': window.scrollTo({ top: 0, behavior: 'smooth' }); break;
            case 'bottom': window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); break;
            default: window.scrollBy({ top: h, behavior: 'smooth' });
          }
          sendResponse({ success: true, direction });
          break;
        }
        case 'SMOOTH_SCROLL_TO': {
          smoothScrollTo({ top: msg['top'] as number | undefined, left: msg['left'] as number | undefined });
          sendResponse({ success: true });
          break;
        }
        case 'GET_VISIBLE_TEXT': {
          sendResponse({ text: extractVisibleText() });
          break;
        }
        case 'PING': {
          sendResponse({ pong: true, url: location.href, title: document.title });
          break;
        }
        default:
          return false;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendResponse({ error: message });
    }
  })();
  return true;
});

console.log('[Fovea Web Content] Initialized on', location.href);
