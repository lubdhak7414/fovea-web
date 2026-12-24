import { describe, it, expect } from 'vitest';
import { typingPlan, limitContent, pngSize } from '../src/limits.js';

describe('typingPlan', () => {
  it('keeps the requested delay for short text and extends the timeout', () => {
    expect(typingPlan(5, 20)).toEqual({ delayMs: 20, timeoutMs: 15_000 });
    expect(typingPlan(900, 20)).toEqual({ delayMs: 20, timeoutMs: 31_600 });
    expect(typingPlan(10, 1000).delayMs).toBe(1000);
  });

  it('lowers the delay so long text finishes before the client gives up', () => {
    const plan = typingPlan(5000, 100);
    expect(plan.delayMs * 5000).toBeLessThanOrEqual(45_000);
    expect(plan.timeoutMs).toBeLessThan(60_000);
  });
});

describe('limitContent', () => {
  it('leaves small results untouched', () => {
    const content = [{ type: 'text' as const, text: 'hi' }, { type: 'image' as const, data: 'abc', mimeType: 'image/png' }];
    expect(limitContent(content)).toEqual(content);
  });

  it('keeps a huge result under the client message limit', () => {
    const image = { type: 'image' as const, data: 'a'.repeat(5_000_000), mimeType: 'image/png' };
    const out = limitContent([{ type: 'text', text: '"'.repeat(11_000_000) }, image, image]);
    expect(JSON.stringify(out).length).toBeLessThan(10_000_000);
    expect(out[0]).toMatchObject({ text: expect.stringContaining('[Truncated') });
    expect(out[1]).toBe(image);
    expect(out[2]).toMatchObject({ type: 'text', text: expect.stringContaining('omitted') });
  });
});

describe('pngSize', () => {
  it('reads the size from a PNG header and ignores other data', () => {
    const png = Buffer.alloc(24);
    png.write('IHDR', 12);
    png.writeUInt32BE(750, 16);
    png.writeUInt32BE(8132, 20);
    expect(pngSize(png.toString('base64'))).toEqual({ width: 750, height: 8132 });
    expect(pngSize('bm90IGEgcG5n')).toBeUndefined();
  });
});
