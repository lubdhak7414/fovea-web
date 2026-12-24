import { WebSocketServer, WebSocket } from 'ws';
import type { WSRequestMessage, WSResponseMessage } from './protocol.js';
import { WS_DEFAULT_TIMEOUT_MS } from './protocol.js';

/**
 * Fovea Web — WSBridge — local WebSocket server on 127.0.0.1:WS_PORT that relays
 * request/response JSON payloads between the MCP server and the browser extension.
 *
 * Security: binds to 127.0.0.1 only, optional FOVEA_TOKEN handshake (?token=), validates message shape.
 * Async handling uses req_id with a strict timeout to prevent hanging tool calls.
 */
export class WSBridge {
  private wss: WebSocketServer | null = null;
  private extensionSocket: WebSocket | null = null;
  private pendingRequests = new Map<
    string,
    { resolve: (v: WSResponseMessage) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; socket: WebSocket }
  >();
  private port: number;
  private token: string | undefined;

  constructor(port: number = 8080) {
    const parsed = Number(port);
    this.port = Number.isFinite(parsed) && parsed > 0 && parsed < 65536 ? parsed : 8080;
    this.token = process.env.FOVEA_TOKEN || process.env.WS_TOKEN || undefined;
    if (Number.isNaN(Number(port))) console.error(`[WSBridge] Invalid WS_PORT "${port}", using ${this.port}`);
    this.startServer();
  }

  private startServer(): void {
    try {
      this.wss = new WebSocketServer({
        port: this.port,
        host: '127.0.0.1',
        verifyClient: (info, cb) => {
          // Browsers always send Origin on WebSocket handshakes. Without this check any web
          // page could connect to localhost, pose as the extension and receive every command.
          // Non-browser local clients send no Origin.
          const origin = info.req.headers.origin;
          if (origin !== undefined && !/^(chrome|moz)-extension:\/\//.test(origin)) {
            console.error('[WSBridge] Rejected client: origin not allowed', origin);
            return cb(false, 403, 'Forbidden');
          }
          if (!this.token) return cb(true);
          try {
            const url = new URL(info.req.url ?? '/', `http://${info.req.headers.host}`);
            const t = url.searchParams.get('token');
            if (t === this.token) return cb(true);
            console.error('[WSBridge] Rejected client: bad token');
            return cb(false, 401, 'Unauthorized');
          } catch {
            return cb(false, 400, 'Bad Request');
          }
        },
      });
    } catch (err) {
      console.error('[WSBridge] Failed to start:', err);
      throw err;
    }
    console.error(`[WSBridge] Listening on ws://127.0.0.1:${this.port}${this.token ? ' (token protected)' : ''}`);

    this.wss.on('connection', (ws: WebSocket, req) => {
      // Only one extension at a time; queue behavior: reject new if one active
      if (this.extensionSocket && this.extensionSocket.readyState === WebSocket.OPEN) {
        console.error('[WSBridge] Second extension attempted to connect — closing old socket');
        // 4001 tells the replaced extension not to reconnect and take the slot back
        try { this.extensionSocket.close(4001, 'replaced'); } catch {}
      }
      console.error('[WSBridge] Extension connected', req.socket.remoteAddress);
      this.extensionSocket = ws;

      ws.on('message', (raw: Buffer) => {
        try {
          const parsed = JSON.parse(raw.toString());
          // Validate shape: must have id string and success boolean
          if (typeof parsed.id !== 'string' || typeof parsed.success !== 'boolean') {
            console.error('[WSBridge] Invalid response shape, missing id/success:', parsed);
            return;
          }
          const msg: WSResponseMessage = parsed;
          const pending = this.pendingRequests.get(msg.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingRequests.delete(msg.id);
            pending.resolve(msg);
          } else {
            console.error(`[WSBridge] No pending request for id=${msg.id}`);
          }
        } catch (err) {
          console.error('[WSBridge] Failed to parse extension message:', err);
        }
      });

      ws.on('close', () => {
        console.error('[WSBridge] Extension disconnected');
        if (this.extensionSocket === ws) this.extensionSocket = null;
        // A replaced socket closes late; only fail the requests that were sent over it.
        for (const [id, pending] of this.pendingRequests) {
          if (pending.socket !== ws) continue;
          clearTimeout(pending.timer);
          pending.reject(new Error(JSON.stringify({ error: 'EXTENSION_DISCONNECTED', id })));
          this.pendingRequests.delete(id);
        }
      });

      ws.on('error', (err: Error) => {
        console.error('[WSBridge] Extension socket error:', err.message);
        try { ws.close(); } catch {}
      });
    });

    this.wss.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[WSBridge] Port ${this.port} in use. Set WS_PORT env to use another port or kill the other server.`);
        // Do not crash silently — exit so harness surfaces the error
        process.exit(1);
      }
      console.error('[WSBridge] Server error:', err.message);
    });
  }

  /**
   * Send a command to the extension and await its response.
   * Rejects with timeout error if no response within timeoutMs.
   * Validates extension is connected first.
   */
  sendCommand(message: WSRequestMessage, timeoutMs: number = WS_DEFAULT_TIMEOUT_MS): Promise<WSResponseMessage> {
    if (!this.extensionSocket || this.extensionSocket.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new Error(JSON.stringify({ error: 'NO_EXTENSION_CONNECTED', hint: 'Ensure the Fovea Web extension is installed, reloaded, and the browser window is focused' })),
      );
    }
    if (typeof message.id !== 'string' || !message.action) {
      return Promise.reject(new Error(JSON.stringify({ error: 'INVALID_REQUEST', hint: 'Missing id/action' })));
    }

    return new Promise<WSResponseMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(message.id);
        reject(new Error(JSON.stringify({ error: 'TIMEOUT', message: 'Bridge request timed out', id: message.id })));
      }, timeoutMs);

      const socket = this.extensionSocket!;
      this.pendingRequests.set(message.id, { resolve, reject, timer, socket });

      const payload = JSON.stringify(message);
      socket.send(payload, (err?: Error) => {
        if (err) {
          clearTimeout(timer);
          this.pendingRequests.delete(message.id);
          reject(err);
        }
      });
    });
  }

  isConnected(): boolean {
    return this.extensionSocket !== null && this.extensionSocket.readyState === WebSocket.OPEN;
  }

  getPort(): number {
    return this.port;
  }

  close(): void {
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timer);
      pending.reject(new Error(JSON.stringify({ error: 'BRIDGE_CLOSED' })));
    }
    this.pendingRequests.clear();
    if (this.extensionSocket) {
      try { this.extensionSocket.close(); } catch {}
      this.extensionSocket = null;
    }
    if (this.wss) {
      try { this.wss.close(); } catch {}
      this.wss = null;
    }
  }
}
