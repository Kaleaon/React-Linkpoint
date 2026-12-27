import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { createApp } from '../../../server';

describe('retired server relay and cache endpoints', () => {
  let server: http.Server;
  let baseUrl: string;
  let wsBaseUrl: string;

  beforeAll(async () => {
    const app = await createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns 404 for all retired /api/sl/cache/* endpoints', async () => {
    const getInv = await fetch(`${baseUrl}/api/sl/cache/inventory?agentId=test`);
    expect(getInv.status).toBe(404);

    const postInv = await fetch(`${baseUrl}/api/sl/cache/inventory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'test', inventoryData: { folders: [] } }),
    });
    expect(postInv.status).toBe(404);

    const postTex = await fetch(`${baseUrl}/api/sl/cache/texture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uuid: '00000000-0000-0000-0000-000000000001', dataUrl: 'data:,' }),
    });
    expect(postTex.status).toBe(404);

    const clearCache = await fetch(`${baseUrl}/api/sl/cache/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ customPath: '/tmp' }),
    });
    expect(clearCache.status).toBe(404);
  });

  it('rejects WebSocket upgrades to /api/udp-proxy immediately', async () => {
    const outcome = await new Promise<'opened' | 'error'>((resolve) => {
      const ws = new WebSocket(`${wsBaseUrl}/api/udp-proxy`);
      ws.once('open', () => {
        ws.close();
        resolve('opened');
      });
      ws.once('error', () => resolve('error'));
    });

    expect(outcome).toBe('error');
  });
});
