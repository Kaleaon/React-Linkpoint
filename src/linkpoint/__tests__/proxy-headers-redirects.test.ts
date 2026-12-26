import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import axios from 'axios';
import { createApp } from '../../../server';

describe('Express /api/proxy header, redirect, and per-grid TLS guardrails', () => {
  let proxyServer: http.Server;
  let proxyBaseUrl: string;
  let upstreamServer: http.Server;
  let upstreamPort: number;
  let originalAllowedHosts: string | undefined;
  let originalAdapter: typeof axios.defaults.adapter;

  const receivedRequests: Array<{
    url: string;
    method: string;
    range?: string;
    accept?: string;
  }> = [];

  beforeAll(async () => {
    upstreamServer = http.createServer((req, res) => {
      receivedRequests.push({
        url: req.url || '/',
        method: req.method || 'GET',
        range: typeof req.headers.range === 'string' ? req.headers.range : undefined,
        accept: typeof req.headers.accept === 'string' ? req.headers.accept : undefined,
      });

      if (req.url === '/login') {
        const capUrl = `http://127.0.0.1:${upstreamPort}/caps/seed-123`;
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        res.end(
          `<?xml version="1.0"?><methodResponse><params><param><value><struct>` +
            `<member><name>seed_capability</name><value><string>${capUrl}</string></value></member>` +
            `</struct></value></param></params></methodResponse>`,
        );
        return;
      }

      if (req.url === '/caps/redirect-texture') {
        res.writeHead(302, {
          Location: `http://127.0.0.1:${upstreamPort}/caps/final-texture`,
        });
        res.end();
        return;
      }

      if (req.url === '/caps/final-texture') {
        const body = Buffer.from('0123456789ABCDEF');
        if (req.headers.range === 'bytes=0-9') {
          res.writeHead(206, {
            'Content-Type': 'image/x-j2c',
            'Content-Range': 'bytes 0-9/16',
            'Accept-Ranges': 'bytes',
          });
          res.end(body.subarray(0, 10));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'image/x-j2c' });
        res.end(body);
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => {
      upstreamServer.listen(0, '127.0.0.1', () => {
        upstreamPort = (upstreamServer.address() as AddressInfo).port;
        resolve();
      });
    });

    originalAdapter = axios.defaults.adapter;
    axios.defaults.adapter = 'http';
    originalAllowedHosts = process.env.LINKPOINT_ALLOWED_PROXY_HOSTS;
    process.env.LINKPOINT_ALLOWED_PROXY_HOSTS =
      '127.0.0.1,login.agni.lindenlab.com,login.osgrid.org';

    const app = await createApp();
    proxyServer = http.createServer(app);
    await new Promise<void>((resolve) => {
      proxyServer.listen(0, '127.0.0.1', () => {
        const addr = proxyServer.address() as AddressInfo;
        proxyBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    axios.defaults.adapter = originalAdapter;
    if (originalAllowedHosts === undefined) {
      delete process.env.LINKPOINT_ALLOWED_PROXY_HOSTS;
    } else {
      process.env.LINKPOINT_ALLOWED_PROXY_HOSTS = originalAllowedHosts;
    }
    await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
  });

  it('rejects HTTP cleartext requests to HTTPS-only grids (Agni) with 400', async () => {
    const res = await fetch(
      `${proxyBaseUrl}/api/proxy?url=${encodeURIComponent('http://login.agni.lindenlab.com/cgi-bin/login.cgi')}`,
      { method: 'POST', body: '<methodCall/>' },
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(/HTTPS/i);
  });

  it('issues an HTTP capability permit from login and preserves Range & Accept across 302 redirects returning 206', async () => {
    receivedRequests.length = 0;

    // 1. Login over HTTP to local OpenSim-style endpoint to obtain a capability permit
    const loginRes = await fetch(
      `${proxyBaseUrl}/api/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/login`)}`,
      { method: 'POST', headers: { 'Content-Type': 'text/xml' }, body: '<methodCall/>' },
    );
    expect(loginRes.status).toBe(200);
    const permit = loginRes.headers.get('x-linkpoint-capability-permit');
    expect(permit).toBeTruthy();

    // 2. Fetch redirected HTTP capability URL with Range and Accept headers
    const texRes = await fetch(
      `${proxyBaseUrl}/api/proxy?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/caps/redirect-texture`)}`,
      {
        method: 'GET',
        headers: {
          Range: 'bytes=0-9',
          Accept: 'image/x-j2c',
          'X-Linkpoint-Capability-Permit': permit!,
        },
      },
    );

    expect(texRes.status).toBe(206);
    expect(texRes.headers.get('content-range')).toBe('bytes 0-9/16');
    expect(texRes.headers.get('accept-ranges')).toBe('bytes');
    expect(await texRes.text()).toBe('0123456789');

    // Both redirect hop and final hop received Range and Accept headers verbatim
    const hop1 = receivedRequests.find((r) => r.url === '/caps/redirect-texture');
    const hop2 = receivedRequests.find((r) => r.url === '/caps/final-texture');
    expect(hop1?.range).toBe('bytes=0-9');
    expect(hop1?.accept).toBe('image/x-j2c');
    expect(hop2?.range).toBe('bytes=0-9');
    expect(hop2?.accept).toBe('image/x-j2c');
  });
});
