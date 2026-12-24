import { z } from 'zod';

export const CaptureMobileLayoutSchema = z.object({
  device: z.enum(['iPhone_SE', 'iPhone_14', 'iPhone_14_Pro_Max', 'Pixel_7', 'iPad_Mini', 'iPad_Pro_12', 'Desktop', 'Desktop_HD', 'Custom']).default('iPhone_14'),
  customWidth: z.number().int().min(200).max(3000).optional(),
  customHeight: z.number().int().min(200).max(4000).optional(),
  fullPage: z.boolean().default(true),
  convertToText: z
    .boolean()
    .default(false)
    .describe('Set true for non-vision LLMs to receive layout text summary instead of raw image'),
}).superRefine((data, ctx) => {
  if (data.device === 'Custom' && data.customWidth === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'customWidth is required when device is Custom', path: ['customWidth'] });
  }
});

export const ClickElementSchema = z.object({
  selector: z.string().min(1).describe('CSS selector or XPath of the element to click'),
  timeoutMs: z.number().int().min(100).max(30_000).default(5000),
});

export const GetA11yTreeSchema = z.object({
  depth: z.number().int().min(1).max(20).optional().describe('Max depth of accessibility tree to capture; full tree when omitted'),
});

export const ScrollSchema = z.object({
  direction: z.enum(['up', 'down', 'top', 'bottom']).default('down'),
  amount: z.number().int().min(1).optional().describe('Pixels to scroll; defaults to viewport height'),
});

export const NavigateSchema = z.object({
  url: z.string().url().describe('URL to navigate to'),
  waitUntil: z.enum(['load', 'domcontentloaded', 'networkidle']).default('load').describe('Wait condition'),
  timeoutMs: z.number().int().min(1000).max(60_000).default(15_000),
});

export const TypeTextSchema = z.object({
  selector: z.string().min(1).describe('CSS selector or XPath of input element'),
  text: z.string().describe('Text to type'),
  submit: z.boolean().default(false).describe('Press Enter after typing'),
  clearFirst: z.boolean().default(true).describe('Clear existing value before typing'),
  delayMs: z.number().int().min(0).max(1000).default(20).describe('Delay between keystrokes in ms'),
});

export const PressKeySchema = z.object({
  key: z.string().min(1).describe('Key to press: Enter, Escape, ArrowDown, a, etc.'),
  selector: z.string().optional().describe('Optional selector to focus before pressing'),
  modifiers: z.array(z.enum(['Alt', 'Control', 'Meta', 'Shift'])).optional().describe('Modifier keys'),
});

export const HoverElementSchema = z.object({
  selector: z.string().min(1).describe('CSS selector or XPath to hover over'),
});

export const EvaluateJsSchema = z.object({
  expression: z.string().min(1).max(8000).describe('JavaScript expression to evaluate in page context (max 8000 chars, 3s timeout)'),
  returnByValue: z.boolean().default(true),
});

export const GetConsoleLogsSchema = z.object({
  level: z.enum(['all', 'log', 'info', 'warn', 'error', 'debug']).default('all'),
  limit: z.number().int().min(1).max(500).default(100),
  clear: z.boolean().default(false).describe('Clear logs after retrieval'),
});

export const GetViewportMetricsSchema = z.object({});

export const GetMediaQueriesSchema = z.object({});

export const AuditResponsiveSchema = z.object({
  devices: z.array(z.enum(['iPhone_SE', 'iPhone_14', 'iPhone_14_Pro_Max', 'Pixel_7', 'iPad_Mini', 'iPad_Pro_12', 'Desktop', 'Desktop_HD'])).default(['iPhone_SE', 'iPhone_14', 'Pixel_7', 'iPad_Mini', 'Desktop']),
  includeScreenshots: z.boolean().default(false).describe('Include base64 screenshots per breakpoint (heavy)'),
  checkTapTargets: z.boolean().default(true).describe('Check for small tap targets (<44px)'),
});

export const ScreenshotMatrixSchema = z.object({
  devices: z.array(z.enum(['iPhone_SE', 'iPhone_14', 'iPhone_14_Pro_Max', 'Pixel_7', 'iPad_Mini', 'iPad_Pro_12', 'Desktop', 'Desktop_HD'])).default(['iPhone_SE', 'iPhone_14', 'Pixel_7', 'Desktop']),
  fullPage: z.boolean().default(true),
});

export const SwipeSchema = z.object({
  direction: z.enum(['up', 'down', 'left', 'right']).describe('Swipe direction'),
  selector: z.string().optional().describe('Element to swipe on; defaults to viewport'),
  distance: z.number().int().min(10).max(2000).default(300).describe('Distance in pixels'),
  durationMs: z.number().int().min(50).max(5000).default(300),
});

export const TabsSchema = z.object({
  action: z.enum(['list', 'create', 'close']).default('list'),
  url: z.string().url().optional().describe('URL for create action'),
  tabId: z.number().int().optional().describe('Tab ID for close action'),
}).superRefine((data, ctx) => {
  if (data.action === 'close' && data.tabId === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'tabId is required when action is close', path: ['tabId'] });
  }
  if (data.action === 'create' && data.url !== undefined) {
    try { new URL(data.url); } catch { ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid URL', path: ['url'] }); }
  }
});

export type CaptureMobileInput = z.infer<typeof CaptureMobileLayoutSchema>;
export type ClickElementInput = z.infer<typeof ClickElementSchema>;
export type GetA11yTreeInput = z.infer<typeof GetA11yTreeSchema>;
export type ScrollInput = z.infer<typeof ScrollSchema>;
export type NavigateInput = z.infer<typeof NavigateSchema>;
export type TypeTextInput = z.infer<typeof TypeTextSchema>;
export type PressKeyInput = z.infer<typeof PressKeySchema>;
export type HoverElementInput = z.infer<typeof HoverElementSchema>;
export type EvaluateJsInput = z.infer<typeof EvaluateJsSchema>;
export type GetConsoleLogsInput = z.infer<typeof GetConsoleLogsSchema>;
export type AuditResponsiveInput = z.infer<typeof AuditResponsiveSchema>;
export type ScreenshotMatrixInput = z.infer<typeof ScreenshotMatrixSchema>;
export type SwipeInput = z.infer<typeof SwipeSchema>;
export type TabsInput = z.infer<typeof TabsSchema>;
