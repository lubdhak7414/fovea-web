/**
 * Fovea Web — console-hook.ts — runs in the page's own JavaScript world (MAIN) at
 * document_start. The content script's isolated world has a separate `console`, so
 * page logs can only be seen from here. Entries are handed over as DOM events.
 */
(() => {
  const w = window as Window & { __foveaConsoleHook?: boolean };
  if (w.__foveaConsoleHook) return;
  w.__foveaConsoleHook = true;

  let sending = false;
  // Formatting runs page getters and toJSON, and the event runs page listeners; either
  // may log again, so the guard covers both or the two recurse until the stack overflows.
  const send = (level: string, text: () => string) => {
    if (sending) return;
    sending = true;
    try {
      document.dispatchEvent(new CustomEvent('__fovea_console__', { detail: JSON.stringify({ level, text: text().slice(0, 2000), timestamp: Date.now() }) }));
    } catch {
    } finally {
      sending = false;
    }
  };
  const format = (a: unknown): string => {
    try {
      if (typeof a === 'string') return a;
      if (a instanceof Error) return a.stack ?? String(a);
      return JSON.stringify(a) ?? String(a);
    } catch {
      return '[unserializable]';
    }
  };

  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      send(level, () => args.map(format).join(' '));
      orig(...args);
    };
  }
  window.addEventListener('error', (e) => send('error', () => `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => send('error', () => (e.reason ? format(e.reason) : 'Unhandled rejection')));
})();
