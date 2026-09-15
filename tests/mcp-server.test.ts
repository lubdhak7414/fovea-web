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

  it('reports disconnected status initially', () => {
    expect(bridge.isConnected()).toBe(false);
  });
});
