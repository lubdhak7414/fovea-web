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

export type ContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

// The MCP SDK client drops the connection on a message over 10 MB
const MAX_RESULT_CHARS = 8_000_000;
const MAX_TEXT_CHARS = 1_000_000;

/** Truncate oversized text and leave out images that no longer fit (a cut PNG is corrupt). */
export function limitContent(content: ContentBlock[]): ContentBlock[] {
  let left = MAX_RESULT_CHARS;
  return content.map((block): ContentBlock => {
    if (block.type === 'image') {
      if (block.data.length > left) return { type: 'text', text: '[Image omitted: too large to include. Use fewer devices, fullPage: false, or a shorter page.]' };
      left -= block.data.length;
      return block;
    }
    const max = Math.max(0, Math.min(MAX_TEXT_CHARS, left));
    const text = block.text.length > max ? `${block.text.slice(0, max)}\n[Truncated: ${block.text.length - max} more characters]` : block.text;
    left -= JSON.stringify(text).length;
    return { type: 'text', text };
  });
}

/** Pixel size from a PNG's header, so captions match the image rather than the viewport. */
export function pngSize(base64: string): { width: number; height: number } | undefined {
  const head = Buffer.from(base64.slice(0, 32), 'base64');
  if (head.length < 24 || head.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  return { width: head.readUInt32BE(16), height: head.readUInt32BE(20) };
}
