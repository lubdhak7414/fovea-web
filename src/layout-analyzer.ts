/**
 * layout-analyzer.ts — Converts screenshots/DOM trees to text for non-vision LLMs
 * + responsive audit engine (unique differentiator vs generic MCPs)
 */

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayoutElement {
  tag: string;
  text?: string;
  role?: string;
  bounds: BoundingBox;
  visible: boolean;
}

export interface LayoutSummary {
  viewport: { width: number; height: number };
  elementCount: number;
  elements: LayoutElement[];
  textContent: string;
  timestamp: string;
}

export interface ViewportMetrics {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  scrollWidth: number;
  scrollHeight: number;
  hasHorizontalOverflow: boolean;
  hasMetaViewport: boolean;
  metaViewportContent: string | null;
}

export interface ResponsiveIssue {
  type: 'HORIZONTAL_OVERFLOW' | 'FIXED_WIDTH_OVERFLOW' | 'MISSING_VIEWPORT' | 'OVERLAP' | 'SMALL_TAP_TARGET' | 'VIEWPORT_UNSCALABLE';
  severity: 'error' | 'warning' | 'info';
  selector: string;
  description: string;
  box?: BoundingBox;
  viewport: string;
}

export interface BreakpointAudit {
  device: string;
  width: number;
  height: number;
  hasOverflow: boolean;
  issues: ResponsiveIssue[];
}

/**
 * Validate that a string looks like base64-encoded PNG data.
 */
export function isValidBase64Png(data: string): boolean {
  if (!data || typeof data !== 'string') return false;
  const stripped = data.replace(/^data:image\/png;base64,/, '');
  if (stripped.length === 0) return false;
  const base64Regex = /^[A-Za-z0-9+/]+=*$/;
  if (!base64Regex.test(stripped)) return false;
  return stripped.startsWith('iVBOR');
}

/**
 * Build a text summary from an accessibility tree / DOM snapshot.
 */
export function summarizeAccessibilityTree(
  tree: unknown,
  dimensions?: { width: number; height: number },
): string {
  const lines: string[] = [];
  if (dimensions) {
    lines.push(`Viewport: ${dimensions.width}x${dimensions.height}`);
  }
  lines.push('Accessibility Tree Summary:');
  lines.push(JSON.stringify(tree, null, 2).slice(0, 8000));
  if (JSON.stringify(tree).length > 8000) {
    lines.push('... (truncated)');
  }
  return lines.join('\n');
}

/**
 * Convert a base64 screenshot + optional accessibility tree into a structured
 * LayoutSummary that a text-only LLM can reason about.
 */
export function analyzeLayout(
  screenshotBase64: string,
  accessibilityTree?: unknown,
  dimensions?: { width: number; height: number },
): LayoutSummary {
  const viewport = dimensions ?? { width: 390, height: 844 };
  let elements: LayoutElement[] = [];
  let textContent = '';

  if (accessibilityTree && typeof accessibilityTree === 'object') {
    textContent = summarizeAccessibilityTree(accessibilityTree, dimensions);
    const tree = accessibilityTree as Record<string, unknown>;
    if (Array.isArray(tree['nodes'])) {
      elements = (tree['nodes'] as Array<Record<string, unknown>>).slice(0, 100).map((n) => ({
        tag: String(n['role'] ?? n['tag'] ?? 'unknown'),
        text: typeof n['name'] === 'string' ? (n['name'] as string).slice(0, 200) : undefined,
        role: typeof n['role'] === 'string' ? (n['role'] as string) : undefined,
        bounds: (n['bounds'] as BoundingBox) ?? { x: 0, y: 0, width: 0, height: 0 },
        visible: n['visible'] !== false,
      }));
    }
  } else {
    textContent = `Screenshot captured (${viewport.width}x${viewport.height}). No accessibility tree available. Base64 length: ${screenshotBase64.length} chars. Valid PNG: ${isValidBase64Png(screenshotBase64)}`;
  }

  return {
    viewport,
    elementCount: elements.length,
    elements,
    textContent,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Format a LayoutSummary as human-readable text.
 */
export function formatLayoutAsText(summary: LayoutSummary): string {
  const header = [
    `Layout Analysis — ${summary.viewport.width}x${summary.viewport.height} @ ${summary.timestamp}`,
    `Elements: ${summary.elementCount}`,
    '---',
  ].join('\n');
  const body = summary.textContent;
  const elementLines = summary.elements
    .slice(0, 50)
    .map((el, i) => `${i + 1}. [${el.tag}${el.role ? `/${el.role}` : ''}] "${el.text ?? ''}" @ (${el.bounds.x},${el.bounds.y} ${el.bounds.width}x${el.bounds.height})`)
    .join('\n');
  return [header, body, elementLines].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------------------
// Responsive audit — the unique differentiator
// ---------------------------------------------------------------------------

export interface DomSnapshotForAudit {
  viewportWidth: number;
  scrollWidth: number;
  hasMetaViewport: boolean;
  metaViewportContent: string | null;
  elements: Array<{
    selector: string;
    tag: string;
    box: BoundingBox;
    computedWidth: string;
    computedPosition: string;
    isFixedWidth: boolean;
    isInteractive: boolean;
  }>;
}

/**
 * Pure function: analyze a DOM snapshot for responsive issues at one viewport.
 * Called by background.ts after collecting snapshot via content.ts / CDP.
 */
export function auditBreakpoint(
  snapshot: DomSnapshotForAudit,
  deviceName: string,
  options: { checkTapTargets: boolean } = { checkTapTargets: true },
): BreakpointAudit {
  const issues: ResponsiveIssue[] = [];
  const vw = snapshot.viewportWidth;

  // 1. Missing viewport meta
  if (!snapshot.hasMetaViewport) {
    issues.push({
      type: 'MISSING_VIEWPORT',
      severity: 'error',
      selector: '<head>',
      description: 'Missing <meta name="viewport"> — page will not scale correctly on mobile',
      viewport: deviceName,
    });
  } else if (snapshot.metaViewportContent && snapshot.metaViewportContent.includes('user-scalable=no')) {
    issues.push({
      type: 'VIEWPORT_UNSCALABLE',
      severity: 'warning',
      selector: 'meta[name="viewport"]',
      description: 'Viewport disables user scaling (user-scalable=no) — accessibility failure',
      viewport: deviceName,
    });
  }

  // 2. Horizontal overflow at viewport level
  const hasOverflow = snapshot.scrollWidth > vw + 1; // 1px tolerance
  if (hasOverflow) {
    issues.push({
      type: 'HORIZONTAL_OVERFLOW',
      severity: 'error',
      selector: 'document',
      description: `Document scrollWidth ${snapshot.scrollWidth}px exceeds viewport ${vw}px — horizontal scrollbar`,
      viewport: deviceName,
    });
  }

  // 3. Per-element: fixed-width overflow + small tap targets + overlaps (naive)
  const seenBoxes: Array<{ selector: string; box: BoundingBox }> = [];
  for (const el of snapshot.elements) {
    // Fixed pixel width wider than viewport
    if (el.isFixedWidth && el.box.width > vw) {
      issues.push({
        type: 'FIXED_WIDTH_OVERFLOW',
        severity: 'error',
        selector: el.selector,
        description: `<${el.tag}> width ${Math.round(el.box.width)}px > viewport ${vw}px (computed: ${el.computedWidth})`,
        box: el.box,
        viewport: deviceName,
      });
    }

    // Small tap target (WCAG 2.5.5: 44x44)
    if (options.checkTapTargets && el.isInteractive) {
      if (el.box.width < 44 || el.box.height < 44) {
        // Only flag if visible
        if (el.box.width > 0 && el.box.height > 0) {
          issues.push({
            type: 'SMALL_TAP_TARGET',
            severity: 'warning',
            selector: el.selector,
            description: `Tap target ${Math.round(el.box.width)}x${Math.round(el.box.height)}px below 44x44px minimum`,
            box: el.box,
            viewport: deviceName,
          });
        }
      }
    }

    // Simple overlap detection: check against previous 20 boxes
    for (const prev of seenBoxes.slice(-20)) {
      if (boxesOverlap(el.box, prev.box) && el.box.width > 10 && el.box.height > 10) {
        // Only flag text-ish elements overlapping with significant area
        const overlap = intersectionArea(el.box, prev.box);
        const smaller = Math.min(el.box.width * el.box.height, prev.box.width * prev.box.height);
        if (overlap > smaller * 0.5) {
          issues.push({
            type: 'OVERLAP',
            severity: 'warning',
            selector: el.selector,
            description: `Element overlaps with ${prev.selector} — possible layout break at ${vw}px`,
            box: el.box,
            viewport: deviceName,
          });
          break;
        }
      }
    }
    seenBoxes.push({ selector: el.selector, box: el.box });
  }

  // Height is viewport height; snapshot doesn't carry it, use vw as fallback width already, height approximated via viewport
  // Caller should pass viewportHeight if needed; keep backward compat but fix always-zero bug
  const vh = (snapshot as unknown as { viewportHeight?: number }).viewportHeight ?? 0;
  return { device: deviceName, width: vw, height: vh, hasOverflow, issues };
}

function boxesOverlap(a: BoundingBox, b: BoundingBox): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function intersectionArea(a: BoundingBox, b: BoundingBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

/**
 * Aggregate per-breakpoint audits into a final result.
 */
export function aggregateAudits(
  url: string,
  breakpoints: BreakpointAudit[],
): { url: string; timestamp: string; breakpoints: BreakpointAudit[]; summary: { totalIssues: number; errors: number; warnings: number; passed: boolean } } {
  const totalIssues = breakpoints.reduce((n, b) => n + b.issues.length, 0);
  const errors = breakpoints.reduce((n, b) => n + b.issues.filter((i) => i.severity === 'error').length, 0);
  const warnings = breakpoints.reduce((n, b) => n + b.issues.filter((i) => i.severity === 'warning').length, 0);
  return {
    url,
    timestamp: new Date().toISOString(),
    breakpoints,
    summary: { totalIssues, errors, warnings, passed: errors === 0 },
  };
}

/**
 * Format audit result as LLM-friendly markdown.
 */
export function formatAuditAsMarkdown(audit: ReturnType<typeof aggregateAudits>): string {
  const lines: string[] = [];
  lines.push(`# Responsive Audit — ${audit.url}`);
  lines.push(`_${audit.timestamp}_ — ${audit.summary.passed ? '✅ PASS' : '❌ FAIL'} — ${audit.summary.errors} errors, ${audit.summary.warnings} warnings`);
  lines.push('');
  lines.push('| Viewport | Overflow | Issues |');
  lines.push('|---|---|---|');
  for (const bp of audit.breakpoints) {
    lines.push(`| ${bp.device} (${bp.width}px) | ${bp.hasOverflow ? '⚠️ YES' : '—'} | ${bp.issues.length} |`);
  }
  lines.push('');
  for (const bp of audit.breakpoints) {
    if (bp.issues.length === 0) continue;
    lines.push(`## ${bp.device} — ${bp.issues.length} issue(s)`);
    for (const iss of bp.issues) {
      const icon = iss.severity === 'error' ? '🔴' : iss.severity === 'warning' ? '🟡' : '🔵';
      lines.push(`- ${icon} **${iss.type}** \`${iss.selector}\` — ${iss.description}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
