import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WSBridge } from '../src/ws-bridge.js';
import { WebSocket } from 'ws';

describe('MCP WebSocket Bridge Tests', () => {
  let bridge: WSBridge;

  beforeEach(() => {
    // Use random high port to avoid collisions
    const port = 19080 + Math.floor(Math.random() * 1000);
    bridge = new WSBridge(port);
  });

  afterEach(() => {
    bridge.close();
  });

  it('should timeout when extension does not respond within limit', async () => {
    // Connect a mock extension that stays silent to trigger the timeout path
    // (if no extension is connected, bridge rejects immediately with NO_EXTENSION_CONNECTED)
    const port = bridge.getPort();
    const mockExtension = new WebSocket(`ws://localhost:${port}`);
    await new Promise<void>((resolve, reject) => {
      mockExtension.on('open', () => resolve());
      mockExtension.on('error', reject);
    });
    // Wait a tick for bridge to register the socket
    await new Promise((r) => setTimeout(r, 50));
    expect(bridge.isConnected()).toBe(true);

    const requestPromise = bridge.sendCommand(
      {
        id: 'test_123',
        action: 'CAPTURE_MOBILE',
      },
      100, // 100ms short timeout for test
    );

    await expect(requestPromise).rejects.toThrow('Bridge request timed out');
    mockExtension.close();
  });

  it('should reject immediately when no extension is connected', async () => {
    await expect(
      bridge.sendCommand({ id: 'test_no_conn', action: 'GET_A11Y_TREE' }, 200),
    ).rejects.toThrow();
  });

  const connect = (origin?: string) =>
    new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${bridge.getPort()}`, origin ? { origin } : {});
      ws.on('open', () => resolve(ws));
      ws.on('error', reject);
    });

  it('rejects web page origins and accepts extension origins', async () => {
    for (const origin of ['https://evil.example', 'http://localhost:3000', 'null']) {
      await expect(connect(origin)).rejects.toThrow('403');
    }
    expect(bridge.isConnected()).toBe(false);
    for (const origin of ['chrome-extension://abcdefgh', 'moz-extension://1234-5678']) {
      (await connect(origin)).close();
    }
  });

  it('does not fail requests on the new socket when a replaced socket closes', async () => {
    const first = await connect();
    const firstClosed = new Promise((r) => first.on('close', r));
    // Keep the old socket from completing its close handshake until the request is in flight
    first.pause();
    const second = await connect();
    const received = new Promise<string>((r) => second.on('message', (raw) => r(JSON.parse(raw.toString()).id)));
    const request = bridge.sendCommand({ id: 'after_replace', action: 'TABS_LIST' }, 1000);
    const outcome = request.catch((e: Error) => e);
    const id = await received;
    first.resume();
    await firstClosed;
    // Reply only after the bridge has had time to process the old socket's close
    await new Promise((r) => setTimeout(r, 100));
    second.send(JSON.stringify({ id, success: true }));
    await expect(outcome).resolves.toMatchObject({ success: true });
    second.close();
  });

  it('closes a replaced socket with 4001 so it does not reconnect', async () => {
    const first = await connect();
    const code = new Promise((r) => first.on('close', r));
    const second = await connect();
    await expect(code).resolves.toBe(4001);
    second.close();
  });

  it('reports disconnected status initially', () => {
    expect(bridge.isConnected()).toBe(false);
  });
});
