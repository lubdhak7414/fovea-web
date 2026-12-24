import { describe, it, expect } from 'vitest';
import { typingPlan } from '../src/limits.js';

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
