/** Fovea Web — limits.ts — keep tool calls inside what MCP clients accept */

// MCP SDK clients give up on a request after 60 s by default
const TYPING_BUDGET_MS = 45_000;
const TYPING_OVERHEAD_MS = 4;

/** Keystroke delay and bridge timeout for typing `length` characters. */
export function typingPlan(length: number, delayMs: number): { delayMs: number; timeoutMs: number } {
  let delay = delayMs;
  if (length * (delay + TYPING_OVERHEAD_MS) > TYPING_BUDGET_MS) {
    delay = Math.max(0, Math.floor(TYPING_BUDGET_MS / length) - TYPING_OVERHEAD_MS);
  }
  const timeoutMs = Math.max(15_000, Math.min(58_000, length * (delay + TYPING_OVERHEAD_MS) + 10_000));
  return { delayMs: delay, timeoutMs };
}
