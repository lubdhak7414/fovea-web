import { describe, it, expect } from 'vitest';
import { isValidBase64Png, analyzeLayout, formatLayoutAsText, auditBreakpoint, aggregateAudits, formatAuditAsMarkdown } from '../src/layout-analyzer.js';

describe('layout-analyzer', () => {
  it('validates base64 PNG correctly', () => {
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    expect(isValidBase64Png(png1x1)).toBe(true);
    expect(isValidBase64Png('data:image/png;base64,' + png1x1)).toBe(true);
    expect(isValidBase64Png('not-base64!!!')).toBe(false);
    expect(isValidBase64Png('')).toBe(false);
  });

  it('analyzeLayout produces summary', () => {
    const summary = analyzeLayout('iVBORw0KGgoAAA==', { nodes: [] }, { width: 390, height: 844 });
    expect(summary.viewport.width).toBe(390);
    expect(summary.timestamp).toBeDefined();
    const text = formatLayoutAsText(summary);
    expect(text).toContain('Layout Analysis');
  });

  it('auditBreakpoint detects missing viewport and overflow', () => {
    const snap = {
      viewportWidth: 375,
      scrollWidth: 412,
      hasMetaViewport: false,
      metaViewportContent: null,
      elements: [
        { selector: 'div.hero', tag: 'div', box: { x: 0, y: 0, width: 400, height: 200 }, computedWidth: '400px', computedPosition: 'static', isFixedWidth: true, isInteractive: false },
        { selector: 'button.cta', tag: 'button', box: { x: 10, y: 10, width: 30, height: 20 }, computedWidth: '30px', computedPosition: 'static', isFixedWidth: false, isInteractive: true },
      ],
    };
    const audit = auditBreakpoint(snap, 'iPhone_SE', { checkTapTargets: true });
    expect(audit.hasOverflow).toBe(true);
    expect(audit.issues.some((i) => i.type === 'MISSING_VIEWPORT')).toBe(true);
    expect(audit.issues.some((i) => i.type === 'HORIZONTAL_OVERFLOW')).toBe(true);
    expect(audit.issues.some((i) => i.type === 'FIXED_WIDTH_OVERFLOW')).toBe(true);
    expect(audit.issues.some((i) => i.type === 'SMALL_TAP_TARGET')).toBe(true);
  });

  it('aggregateAudits and formatAuditAsMarkdown', () => {
    const bp = auditBreakpoint({ viewportWidth: 390, scrollWidth: 390, hasMetaViewport: true, metaViewportContent: 'width=device-width, initial-scale=1', elements: [] }, 'iPhone_14');
    const agg = aggregateAudits('https://example.com', [bp]);
    expect(agg.summary.passed).toBe(true);
    const md = formatAuditAsMarkdown(agg);
    expect(md).toContain('Responsive Audit');
    expect(md).toContain('PASS');
  });

  it('audit detects user-scalable=no', () => {
    const snap = { viewportWidth: 390, scrollWidth: 390, hasMetaViewport: true, metaViewportContent: 'width=device-width, initial-scale=1, user-scalable=no', elements: [] };
    const audit = auditBreakpoint(snap as never, 'iPhone_14');
    expect(audit.issues.some((i) => i.type === 'VIEWPORT_UNSCALABLE')).toBe(true);
  });
});
