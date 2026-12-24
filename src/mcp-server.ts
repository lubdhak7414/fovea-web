#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { randomUUID } from 'crypto';
import { WSBridge } from './ws-bridge.js';
import { DEVICE_PRESETS, WS_DEFAULT_PORT } from './protocol.js';
import type { WSRequestMessage } from './protocol.js';
import { analyzeLayout, formatLayoutAsText, formatAuditAsMarkdown } from './layout-analyzer.js';
import {
  CaptureMobileLayoutSchema,
  ClickElementSchema,
  GetA11yTreeSchema,
  ScrollSchema,
  NavigateSchema,
  TypeTextSchema,
  PressKeySchema,
  HoverElementSchema,
  EvaluateJsSchema,
  GetConsoleLogsSchema,
  GetViewportMetricsSchema,
  GetMediaQueriesSchema,
  AuditResponsiveSchema,
  ScreenshotMatrixSchema,
  SwipeSchema,
  TabsSchema,
} from './tools.js';
import { typingPlan, limitContent, pngSize } from './limits.js';
import type { ContentBlock } from './limits.js';

const rawPort = process.env.WS_PORT ?? String(WS_DEFAULT_PORT);
let WS_PORT = parseInt(rawPort, 10);
if (!Number.isFinite(WS_PORT) || WS_PORT <= 0 || WS_PORT >= 65536) {
  console.error(`[MCP Server] Invalid WS_PORT "${rawPort}", falling back to ${WS_DEFAULT_PORT}`);
  WS_PORT = WS_DEFAULT_PORT;
}
const bridge = new WSBridge(WS_PORT);

const server = new Server(
  { name: 'fovea-web', version: '1.1.0' },
  { capabilities: { tools: {} } },
);

// ---------------------------------------------------------------------------
// Tool definitions — 16 tools (4 original + 12 new = parity + differentiation)
// ---------------------------------------------------------------------------
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'capture_mobile_layout',
      description: 'Emulates a mobile viewport, captures a full-page screenshot via CDP. Returns base64 PNG or text summary if convertToText=true. Supports 8 device presets.',
      inputSchema: {
        type: 'object',
        properties: {
          device: { type: 'string', enum: ['iPhone_SE', 'iPhone_14', 'iPhone_14_Pro_Max', 'Pixel_7', 'iPad_Mini', 'iPad_Pro_12', 'Desktop', 'Desktop_HD', 'Custom'], default: 'iPhone_14' },
          customWidth: { type: 'number', description: 'Custom viewport width (required when device=Custom)' },
          customHeight: { type: 'number', description: 'Custom viewport height' },
          fullPage: { type: 'boolean', default: true },
          convertToText: { type: 'boolean', default: false, description: 'Return text summary for non-vision LLMs' },
        },
      },
    },
    {
      name: 'get_accessibility_tree',
      description: 'Retrieves the Chrome accessibility tree for the active tab.',
      inputSchema: { type: 'object', properties: { depth: { type: 'number', description: 'Max tree depth; full tree when omitted' } } },
    },
    {
      name: 'click_element',
      description: 'Clicks a DOM element identified by CSS selector or XPath.',
      inputSchema: { type: 'object', properties: { selector: { type: 'string' }, timeoutMs: { type: 'number', default: 5000 } }, required: ['selector'] },
    },
    {
      name: 'scroll_page',
      description: 'Scrolls the page in the active tab.',
      inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'], default: 'down' }, amount: { type: 'number' } } },
    },
    {
      name: 'navigate',
      description: 'Navigates the active tab to a URL and waits for load.',
      inputSchema: { type: 'object', properties: { url: { type: 'string' }, timeoutMs: { type: 'number', default: 15000 } }, required: ['url'] },
    },
    {
      name: 'type_text',
      description: 'Types text into an input/textarea/contenteditable. Simulates real keystrokes.',
      inputSchema: { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean', default: false }, clearFirst: { type: 'boolean', default: true }, delayMs: { type: 'number', default: 20 } }, required: ['selector', 'text'] },
    },
    {
      name: 'press_key',
      description: 'Presses a keyboard key (Enter, Escape, ArrowDown, etc.) with optional modifiers.',
      inputSchema: { type: 'object', properties: { key: { type: 'string' }, selector: { type: 'string' }, modifiers: { type: 'array', items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] } } }, required: ['key'] },
    },
    {
      name: 'hover_element',
      description: 'Hovers over an element to trigger hover states/menus.',
      inputSchema: { type: 'object', properties: { selector: { type: 'string' } }, required: ['selector'] },
    },
    {
      name: 'evaluate_js',
      description: 'Evaluates JavaScript in the page context and returns the result.',
      inputSchema: { type: 'object', properties: { expression: { type: 'string' }, returnByValue: { type: 'boolean', default: true } }, required: ['expression'] },
    },
    {
      name: 'get_console_logs',
      description: 'Retrieves buffered console logs from the page (intercepted via content script).',
      inputSchema: { type: 'object', properties: { level: { type: 'string', enum: ['all', 'log', 'info', 'warn', 'error', 'debug'], default: 'all' }, limit: { type: 'number', default: 100 }, clear: { type: 'boolean', default: false } } },
    },
    {
      name: 'get_viewport_metrics',
      description: 'Returns inner/outer, visualViewport, DPR, scrollWidth, safe-area insets, and meta viewport status.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'get_media_queries',
      description: 'Lists active CSS media queries and whether they match the current viewport.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'audit_responsive',
      description: 'Unique: audits responsiveness across multiple viewports — detects missing viewport meta, horizontal overflow, fixed-width overflows, and small tap targets. Returns markdown summary + JSON.',
      inputSchema: {
        type: 'object',
        properties: {
          devices: { type: 'array', items: { type: 'string', enum: ['iPhone_SE', 'iPhone_14', 'iPhone_14_Pro_Max', 'Pixel_7', 'iPad_Mini', 'iPad_Pro_12', 'Desktop', 'Desktop_HD'] }, default: ['iPhone_SE', 'iPhone_14', 'Pixel_7', 'iPad_Mini', 'Desktop'] },
          includeScreenshots: { type: 'boolean', default: false },
          checkTapTargets: { type: 'boolean', default: true },
        },
      },
    },
    {
      name: 'screenshot_matrix',
      description: 'Unique: captures screenshots across multiple device viewports in one call for side-by-side comparison.',
      inputSchema: {
        type: 'object',
        properties: {
          devices: { type: 'array', items: { type: 'string', enum: ['iPhone_SE', 'iPhone_14', 'iPhone_14_Pro_Max', 'Pixel_7', 'iPad_Mini', 'iPad_Pro_12', 'Desktop', 'Desktop_HD'] }, default: ['iPhone_SE', 'iPhone_14', 'Pixel_7', 'Desktop'] },
          fullPage: { type: 'boolean', default: true },
        },
      },
    },
    {
      name: 'swipe',
      description: 'Simulates a touch swipe gesture (mobile).',
      inputSchema: { type: 'object', properties: { direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, selector: { type: 'string' }, distance: { type: 'number', default: 300 }, durationMs: { type: 'number', default: 300 } }, required: ['direction'] },
    },
    {
      name: 'tabs',
      description: 'Manages browser tabs: list, create, close.',
      inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'create', 'close'], default: 'list' }, url: { type: 'string' }, tabId: { type: 'number' } } },
    },
  ],
}));

type ToolResult = { content: ContentBlock[]; isError?: boolean };

// Per-action timeout: heavy ops need longer than 15s
const ACTION_TIMEOUT_MS: Record<string, number> = {
  AUDIT_RESPONSIVE: 45_000,
  SCREENSHOT_MATRIX: 45_000,
  CAPTURE_MOBILE: 20_000,
  NAVIGATE: 20_000,
  GET_A11Y_TREE: 20_000,
};
// Calls share the active tab and its single debugger session, so running them side by
// side detaches the debugger under each other. Queue here so a waiting call's bridge
// timeout only starts once it is actually sent.
let queue: Promise<unknown> = Promise.resolve();
function bridgeCall(action: string, params?: Record<string, unknown>) {
  // Listing tabs touches no page, so it stays usable while another call is stuck
  if (action === 'TABS_LIST') return sendNow(action, params);
  const run = queue.then(() => sendNow(action, params));
  queue = run.catch(() => {});
  return run;
}

async function sendNow(action: string, params?: Record<string, unknown>) {
  const wsReq: WSRequestMessage = { id: randomUUID(), action: action as never, params };
  let timeout = ACTION_TIMEOUT_MS[action];
  // The bridge must outlast the caller's own navigation timeout
  if (action === 'NAVIGATE' && typeof params?.['timeoutMs'] === 'number') timeout = params['timeoutMs'] + 5_000;
  if (action === 'CLICK_ELEMENT' && typeof params?.['timeoutMs'] === 'number') timeout = params['timeoutMs'] + 5_000;
  if (action === 'TYPE_TEXT') {
    const plan = typingPlan(String(params?.['text'] ?? '').length, Number(params?.['delayMs'] ?? 20));
    wsReq.params = { ...params, delayMs: plan.delayMs };
    timeout = plan.timeoutMs;
  }
  return bridge.sendCommand(wsReq, timeout);
}

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const result = await callTool(request.params);
  return { ...result, content: limitContent(result.content) };
});

async function callTool({ name, arguments: args }: { name: string; arguments?: Record<string, unknown> }): Promise<ToolResult> {

  try {
    switch (name) {
      case 'capture_mobile_layout': {
        const input = CaptureMobileLayoutSchema.parse(args ?? {});
        let emulation: { width: number; height: number; deviceScaleFactor: number; mobile: boolean; touch?: boolean; userAgent?: string };
        if (input.device === 'Custom') {
          emulation = { width: input.customWidth ?? 390, height: input.customHeight ?? 844, deviceScaleFactor: 2, mobile: true, touch: true };
        } else {
          emulation = DEVICE_PRESETS[input.device] ?? DEVICE_PRESETS['iPhone_14'];
        }
        const res = await bridgeCall('CAPTURE_MOBILE', { ...emulation, fullPage: input.fullPage });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'CAPTURE_FAILED' }) }], isError: true };
        if (input.convertToText) {
          const summary = analyzeLayout(res.data?.screenshotBase64 ?? '', res.data?.accessibilityTree, res.data?.dimensions as { width: number; height: number } | undefined);
          return { content: [{ type: 'text', text: formatLayoutAsText(summary) }] };
        }
        const base64 = (res.data?.screenshotBase64 as string) ?? '';
        const cleanBase64 = base64.replace(/^data:image\/png;base64,/, '');
        const viewport = (res.data?.dimensions as { width: number; height: number } | undefined) ?? emulation;
        const image = pngSize(cleanBase64);
        const caption = image
          ? `Screenshot captured: ${image.width}x${image.height} px (viewport ${viewport.width}x${viewport.height})`
          : `Screenshot captured: viewport ${viewport.width}x${viewport.height}`;
        return { content: [{ type: 'text', text: caption }, ...(cleanBase64 ? [{ type: 'image' as const, data: cleanBase64, mimeType: 'image/png' }] : [])] };
      }

      case 'get_accessibility_tree': {
        const input = GetA11yTreeSchema.parse(args ?? {});
        const res = await bridgeCall('GET_A11Y_TREE', { depth: input.depth });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'A11Y_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(res.data?.accessibilityTree ?? res.data) }] };
      }

      case 'click_element': {
        const input = ClickElementSchema.parse(args);
        const res = await bridgeCall('CLICK_ELEMENT', { selector: input.selector, timeoutMs: input.timeoutMs });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'CLICK_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, ...res.data }) }] };
      }

      case 'scroll_page': {
        const input = ScrollSchema.parse(args ?? {});
        const res = await bridgeCall('SCROLL', { direction: input.direction, amount: input.amount });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'SCROLL_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, ...res.data }) }] };
      }

      case 'navigate': {
        const input = NavigateSchema.parse(args);
        const res = await bridgeCall('NAVIGATE', { url: input.url, timeoutMs: input.timeoutMs });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'NAVIGATE_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, ...res.data }) }] };
      }

      case 'type_text': {
        const input = TypeTextSchema.parse(args);
        const res = await bridgeCall('TYPE_TEXT', { selector: input.selector, text: input.text, submit: input.submit, clearFirst: input.clearFirst, delayMs: input.delayMs });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'TYPE_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, ...res.data }) }] };
      }

      case 'press_key': {
        const input = PressKeySchema.parse(args);
        const res = await bridgeCall('PRESS_KEY', { key: input.key, selector: input.selector, modifiers: input.modifiers });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'PRESS_KEY_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, ...res.data }) }] };
      }

      case 'hover_element': {
        const input = HoverElementSchema.parse(args);
        const res = await bridgeCall('HOVER_ELEMENT', { selector: input.selector });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'HOVER_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, ...res.data }) }] };
      }

      case 'evaluate_js': {
        const input = EvaluateJsSchema.parse(args);
        const res = await bridgeCall('EVALUATE_JS', { expression: input.expression, returnByValue: input.returnByValue });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'EVALUATE_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }] };
      }

      case 'get_console_logs': {
        const input = GetConsoleLogsSchema.parse(args ?? {});
        const res = await bridgeCall('GET_CONSOLE_LOGS', { level: input.level, limit: input.limit, clear: input.clear });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'CONSOLE_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }] };
      }

      case 'get_viewport_metrics': {
        GetViewportMetricsSchema.parse(args ?? {});
        const res = await bridgeCall('GET_VIEWPORT_METRICS', {});
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'VIEWPORT_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }] };
      }

      case 'get_media_queries': {
        GetMediaQueriesSchema.parse(args ?? {});
        const res = await bridgeCall('GET_MEDIA_QUERIES', {});
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'MEDIA_QUERY_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }] };
      }

      case 'audit_responsive': {
        const input = AuditResponsiveSchema.parse(args ?? {});
        const res = await bridgeCall('AUDIT_RESPONSIVE', { devices: input.devices, includeScreenshots: input.includeScreenshots, checkTapTargets: input.checkTapTargets });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'AUDIT_FAILED' }) }], isError: true };
        const audit = res.data?.['auditResult'] as unknown as { url: string; timestamp: string; breakpoints: Array<{ device: string; width: number; height: number; hasOverflow: boolean; issues: Array<Record<string, unknown>> }>; summary: { totalIssues: number; errors: number; warnings: number; passed: boolean } };
        // Also produce markdown for LLM readability
        let md = '';
        if (audit) {
          try {
            md = formatAuditAsMarkdown(audit as unknown as never);
          } catch {}
          const partial = (audit.breakpoints as Array<{ device: string; elementsTruncated?: boolean }>).filter((b) => b.elementsTruncated).map((b) => b.device);
          if (partial.length) md += `\n\nPartial check: only the first 301 visible elements were inspected on ${partial.join(', ')}.`;
        }
        // Screenshots go out as image blocks; inline base64 text would flood the model's context
        const images: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [];
        const json = JSON.stringify(res.data, (key, value) => (key === 'screenshotBase64' ? undefined : value), 2);
        for (const bp of (audit?.breakpoints ?? []) as Array<{ device: string; screenshotBase64?: string }>) {
          if (!bp.screenshotBase64) continue;
          images.push({ type: 'text', text: `— ${bp.device}` }, { type: 'image', data: bp.screenshotBase64, mimeType: 'image/png' });
        }
        const text = md ? `${md}\n\n---\nRaw JSON:\n${json}` : json;
        return { content: [{ type: 'text', text }, ...images] };
      }

      case 'screenshot_matrix': {
        const input = ScreenshotMatrixSchema.parse(args ?? {});
        const res = await bridgeCall('SCREENSHOT_MATRIX', { devices: input.devices, fullPage: input.fullPage });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'MATRIX_FAILED' }) }], isError: true };
        const screenshots = (res.data?.['screenshots'] as Array<{ device: string; width: number; height: number; base64: string }>) ?? [];
        const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [
          { type: 'text', text: `Screenshot matrix: ${screenshots.map((s) => `${s.device}(${s.width}x${s.height})`).join(', ')}` },
        ];
        for (const s of screenshots) {
          const clean = s.base64.replace(/^data:image\/png;base64,/, '');
          if (clean) {
            const size = pngSize(clean);
            content.push({ type: 'text', text: `— ${s.device} viewport ${s.width}x${s.height}${size ? `, image ${size.width}x${size.height} px` : ''}` });
            content.push({ type: 'image', data: clean, mimeType: 'image/png' });
          }
        }
        return { content };
      }

      case 'swipe': {
        const input = SwipeSchema.parse(args);
        const res = await bridgeCall('SWIPE', { direction: input.direction, selector: input.selector, distance: input.distance, durationMs: input.durationMs });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'SWIPE_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, ...res.data }) }] };
      }

      case 'tabs': {
        const input = TabsSchema.parse(args ?? {});
        let action: string;
        if (input.action === 'list') action = 'TABS_LIST';
        else if (input.action === 'create') action = 'TABS_CREATE';
        else action = 'TABS_CLOSE';
        const res = await bridgeCall(action, { action: input.action, url: input.url, tabId: input.tabId });
        if (!res.success) return { content: [{ type: 'text', text: JSON.stringify({ error: res.error ?? 'TABS_FAILED' }) }], isError: true };
        return { content: [{ type: 'text', text: JSON.stringify(res.data, null, 2) }] };
      }

      default:
        return { content: [{ type: 'text', text: JSON.stringify({ error: 'UNKNOWN_TOOL', tool: name }) }], isError: true };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      const parsed = JSON.parse(message);
      if (parsed.error) return { content: [{ type: 'text', text: JSON.stringify(parsed) }], isError: true };
    } catch {}
    return { content: [{ type: 'text', text: JSON.stringify({ error: 'TOOL_ERROR', message }) }], isError: true };
  }
}

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[MCP Server] Running on stdio, WS bridge on port', WS_PORT, '— 16 tools');

  const shutdown = () => { console.error('[MCP Server] Shutting down'); bridge.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // A client that crashes sends no signal; without this the server keeps the port
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
}

main().catch((err) => { console.error('[MCP Server] Fatal:', err); process.exit(1); });
