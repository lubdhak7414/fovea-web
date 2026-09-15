/**
 * Fovea Web — WebSocket Message Wire Protocol
 * Enforces type safety between the MCP Server (ws-bridge.ts) and Extension (background.ts)
 */

export type WSAction =
  | 'CAPTURE_MOBILE'
  | 'GET_A11Y_TREE'
  | 'CLICK_ELEMENT'
  | 'SCROLL'
  | 'NAVIGATE'
  | 'GO_BACK'
  | 'GO_FORWARD'
  | 'TYPE_TEXT'
  | 'PRESS_KEY'
  | 'HOVER_ELEMENT'
  | 'EVALUATE_JS'
  | 'GET_CONSOLE_LOGS'
  | 'GET_VIEWPORT_METRICS'
  | 'GET_MEDIA_QUERIES'
  | 'AUDIT_RESPONSIVE'
  | 'SCREENSHOT_MATRIX'
  | 'SWIPE'
  | 'TABS_LIST'
  | 'TABS_CREATE'
  | 'TABS_CLOSE';

export interface WSRequestMessage {
  id: string;
  action: WSAction;
  params?: Record<string, unknown>;
}

export interface WSResponseMessage {
  id: string;
  success: boolean;
  data?: {
    screenshotBase64?: string;
    screenshots?: Array<{ device: string; width: number; height: number; base64: string }>;
    accessibilityTree?: unknown;
    dimensions?: { width: number; height: number };
    viewportMetrics?: ViewportMetrics;
    mediaQueries?: MediaQueryInfo[];
    auditResult?: AuditResult;
    logs?: string[];
    consoleLogs?: ConsoleLogEntry[];
    textSummary?: string;
    evaluationResult?: unknown;
    tabs?: TabInfo[];
    tabId?: number;
    url?: string;
    title?: string;
    bounds?: { x: number; y: number; width: number; height: number };
  };
  error?: string;
}

export interface DeviceEmulationParams {
  width: number;
  height: number;
  deviceScaleFactor: number;
  mobile: boolean;
  touch?: boolean;
  userAgent?: string;
}

export interface ViewportMetrics {
  innerWidth: number;
  innerHeight: number;
  outerWidth: number;
  outerHeight: number;
  devicePixelRatio: number;
  visualViewport?: { width: number; height: number; offsetLeft: number; offsetTop: number; scale: number };
  screenWidth: number;
  screenHeight: number;
  hasMetaViewport: boolean;
  metaViewportContent: string | null;
  scrollWidth: number;
  scrollHeight: number;
  hasHorizontalOverflow: boolean;
  hasVerticalOverflow: boolean;
  safeAreaInsets?: { top: string; right: string; bottom: string; left: string };
}

export interface MediaQueryInfo {
  media: string;
  matches: boolean;
  type: 'media' | 'container';
}

export interface AuditIssue {
  type: 'HORIZONTAL_OVERFLOW' | 'FIXED_WIDTH_OVERFLOW' | 'MISSING_VIEWPORT' | 'OVERLAP' | 'SMALL_TAP_TARGET' | 'VIEWPORT_UNSCALABLE';
  severity: 'error' | 'warning' | 'info';
  selector: string;
  description: string;
  box?: { x: number; y: number; width: number; height: number };
  viewport: string;
}

export interface AuditBreakpointResult {
  device: string;
  width: number;
  height: number;
  hasOverflow: boolean;
  issues: AuditIssue[];
  screenshotBase64?: string;
}

export interface AuditResult {
  url: string;
  timestamp: string;
  breakpoints: AuditBreakpointResult[];
  summary: { totalIssues: number; errors: number; warnings: number; passed: boolean };
}

export interface ConsoleLogEntry {
  level: 'log' | 'info' | 'warn' | 'error' | 'debug';
  text: string;
  timestamp: number;
  url?: string;
}

export interface TabInfo {
  id: number;
  url: string;
  title: string;
  active: boolean;
}

export const DEVICE_PRESETS: Record<string, DeviceEmulationParams> = {
  iPhone_SE: { width: 375, height: 667, deviceScaleFactor: 2, mobile: true, touch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  iPhone_14: { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, touch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  iPhone_14_Pro_Max: { width: 430, height: 932, deviceScaleFactor: 3, mobile: true, touch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  Pixel_7: { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true, touch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36' },
  iPad_Mini: { width: 768, height: 1024, deviceScaleFactor: 2, mobile: true, touch: true, userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  iPad_Pro_12: { width: 1024, height: 1366, deviceScaleFactor: 2, mobile: true, touch: true, userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  Desktop: { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false, touch: false },
  Desktop_HD: { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false, touch: false },
};

export const WS_DEFAULT_TIMEOUT_MS = 15_000;
export const WS_DEFAULT_PORT = 8080;
