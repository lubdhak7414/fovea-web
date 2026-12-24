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
  const send = (level: string, text: string) => {
    if (sending) return; // a page listener that logs must not recurse
    sending = true;
    try {
      document.dispatchEvent(new CustomEvent('__fovea_console__', { detail: JSON.stringify({ level, text: text.slice(0, 2000), timestamp: Date.now() }) }));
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
      try { send(level, args.map(format).join(' ')); } catch {}
      orig(...args);
    };
  }
  window.addEventListener('error', (e) => send('error', `${e.message} @ ${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', (e) => send('error', e.reason ? format(e.reason) : 'Unhandled rejection'));
})();
