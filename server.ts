import express from 'express';
import fs from 'fs';
import { createServer as createViteServer } from 'vite';
import axios, { type AxiosResponse } from 'axios';
import path from 'path';
import { fileURLToPath } from 'url';
import cors from 'cors';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import dgram from 'dgram';
import { createViewerViteConfig } from './vite.config.mts';
import { createRequire } from 'module';
const requireCjs = createRequire(import.meta.url);
const { fetchProfilePhoto } = requireCjs(
  path.resolve(process.cwd(), 'core/sl-profile-photo.cjs'),
) as {
  fetchProfilePhoto: (
    name: string,
    options?: { thumbnail?: boolean },
  ) => Promise<{ base64: string; contentType: string } | null>;
};
import {
  getAllowedProxyHosts,
  isCleartextAllowedForLoginHost,
  parseSecureProxyTarget,
} from './src/linkpoint/proxy-policy.ts';
import { CapabilityPermitService, extractCapabilityUrls } from './src/linkpoint/proxy-permit.ts';
import { processLLSDWithGemini } from './src/server/llsd-assistant.ts';
import {
  createSLSession,
  getSLSession,
  callSLSession,
  closeSLSession,
  closeAllSLSessions,
} from './src/server/sl-session.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface CanonicalUdpMessageEntry {
  name: string;
  wire_id: number;
  trust: 'NotTrusted' | 'Trusted';
  encoding: 'Zerocoded' | 'Unencoded';
  udp_blacklisted: boolean;
  viewer_outbound_eligible: boolean;
}

export interface UdpPacketValidationResult {
  valid: boolean;
  wireId?: number;
  name?: string;
  reason?: string;
}

let cachedCanonicalUdpMessages: Map<number, CanonicalUdpMessageEntry> | null = null;

function getCanonicalUdpMessages(): Map<number, CanonicalUdpMessageEntry> {
  if (cachedCanonicalUdpMessages) return cachedCanonicalUdpMessages;
  const candidatePaths = [
    path.resolve(__dirname, 'test-vectors/protocol/master_message_template_vectors.json'),
    path.resolve(process.cwd(), 'test-vectors/protocol/master_message_template_vectors.json'),
  ];
  const vectorsPath = candidatePaths.find((p) => fs.existsSync(p));
  if (!vectorsPath) {
    throw new Error('master_message_template_vectors.json not found for UDP proxy validation');
  }
  const doc = JSON.parse(fs.readFileSync(vectorsPath, 'utf8')) as {
    messages: CanonicalUdpMessageEntry[];
  };
  const map = new Map<number, CanonicalUdpMessageEntry>();
  for (const entry of doc.messages) {
    map.set(entry.wire_id >>> 0, entry);
  }
  cachedCanonicalUdpMessages = map;
  return map;
}

/**
 * Validates an outbound Second Life UDP packet before forwarding via /api/udp-proxy.
 * Enforces the 6-byte LLUDP header, valid packet flags, zero-coded prefix decoding,
 * encoding compatibility (no Zerocoded flag on Unencoded messages), and the canonical
 * viewer-outbound opcode allowlist from master_message_template_vectors.json.
 */
export function validateOutboundUdpPacket(
  datagram: Buffer | Uint8Array,
): UdpPacketValidationResult {
  if (!datagram || datagram.length < 7) {
    return { valid: false, reason: 'UDP packet shorter than minimum 7 bytes (6-byte header + ID)' };
  }

  const flags = datagram[0];
  if ((flags & 0x0f) !== 0) {
    return {
      valid: false,
      reason: `Invalid UDP header flags 0x${flags.toString(16).padStart(2, '0')}`,
    };
  }

  const extraHeaderLen = datagram[5];
  const bodyOffset = 6 + extraHeaderLen;
  if (bodyOffset >= datagram.length) {
    return {
      valid: false,
      reason: `UDP extra header length (${extraHeaderLen}) exceeds packet length (${datagram.length})`,
    };
  }

  const zerocoded = (flags & 0x80) !== 0;
  const idBytes: number[] = [];
  if (zerocoded) {
    let i = bodyOffset;
    while (i < datagram.length && idBytes.length < 4) {
      const b = datagram[i++];
      if (b === 0x00) {
        if (i >= datagram.length) {
          return { valid: false, reason: 'Truncated zero-coded run in UDP packet header' };
        }
        const runLen = datagram[i++];
        if (runLen === 0) {
          return { valid: false, reason: 'Invalid zero-coded run length 0 in UDP packet' };
        }
        for (let k = 0; k < runLen && idBytes.length < 4; k++) {
          idBytes.push(0);
        }
      } else {
        idBytes.push(b);
      }
    }
  } else {
    for (let i = bodyOffset; i < datagram.length && idBytes.length < 4; i++) {
      idBytes.push(datagram[i]);
    }
  }

  if (idBytes.length === 0) {
    return { valid: false, reason: 'Missing UDP message ID bytes' };
  }

  let wireId: number;
  if (idBytes[0] !== 0xff) {
    wireId = idBytes[0] >>> 0;
  } else if (idBytes.length >= 2 && idBytes[1] !== 0xff) {
    wireId = (0xff00 | idBytes[1]) >>> 0;
  } else if (idBytes.length >= 4) {
    wireId = (0xffff0000 | (idBytes[2] << 8) | idBytes[3]) >>> 0;
  } else {
    return { valid: false, reason: 'Truncated multi-byte UDP message ID' };
  }

  const allowlist = getCanonicalUdpMessages();
  const entry = allowlist.get(wireId);
  if (!entry) {
    return {
      valid: false,
      wireId,
      reason: `Untracked or non-canonical UDP opcode 0x${wireId.toString(16).toUpperCase()}`,
    };
  }

  if (!entry.viewer_outbound_eligible || entry.trust !== 'NotTrusted' || entry.udp_blacklisted) {
    return {
      valid: false,
      wireId,
      name: entry.name,
      reason: `Disallowed outbound UDP opcode 0x${wireId.toString(16).toUpperCase()} (${entry.name})`,
    };
  }

  if (zerocoded && entry.encoding === 'Unencoded') {
    return {
      valid: false,
      wireId,
      name: entry.name,
      reason: `Zerocoded flag (0x80) is forbidden on Unencoded message ${entry.name}`,
    };
  }

  return { valid: true, wireId, name: entry.name };
}

// Filter out harmless SL packet padding and diagnostic warnings from node-metaverse
const _origConsoleError = console.error;
console.error = function (...args: any[]) {
  const msg = typeof args[0] === 'string' ? args[0] : args[0]?.message || '';
  if (
    typeof msg === 'string' &&
    (msg.startsWith('WARNING: Finished reading ') ||
      msg.includes('not at the end of the packet') ||
      msg.startsWith('WARNING: Bytes written does not match') ||
      msg.startsWith('WARNING: BUFFER UNDERFLOW') ||
      msg.includes('ChatSessionRequest') ||
      msg.includes('Response code 500 (Internal Server Error)') ||
      msg.includes('PayloadTooLargeError') ||
      msg.includes('request entity too large'))
  ) {
    return;
  }
  _origConsoleError.apply(console, args);
};

export async function createApp(httpServer?: http.Server) {
  const app = express();
  const permitSecret =
    process.env.PROXY_PERMIT_SECRET ||
    (process.env.NODE_ENV !== 'production' ? 'development-only-secret-must-never-be-deployed' : '');
  const permits = new CapabilityPermitService(permitSecret);

  // The API is only intended for the viewer origin.  Development uses the
  // Vite middleware on this same origin; deployments must set APP_URL.
  const allowedOrigin = process.env.APP_URL;
  app.use(cors({ origin: allowedOrigin ? [allowedOrigin] : true, credentials: true }));
  app.use(express.json({ limit: '50mb' }));
  app.use(
    express.text({ type: ['text/xml', 'application/xml', 'application/llsd+xml'], limit: '50mb' }),
  );
  app.use(express.raw({ type: '*/*', limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // Health check
  app.get('/api/health', (req, res) => {
    console.log('[Server] Health check hit');
    res.json({ status: 'ok', env: process.env.NODE_ENV || 'development' });
  });

  // Real Second Life / OpenSim Session Management
  app.get('/api/sl/auto-login-status', (_req, res) => {
    const hasSecrets = Boolean(process.env.USERNAME && process.env.PASSWORD);
    let displayName = '';
    if (hasSecrets && process.env.USERNAME) {
      displayName = process.env.USERNAME.includes(' ')
        ? process.env.USERNAME
        : `${process.env.USERNAME} Resident`;
    }
    res.json({
      available: hasSecrets,
      username: displayName,
      grid: 'agni',
    });
  });

  app.post('/api/sl/auto-login', async (req, res) => {
    try {
      const username = process.env.USERNAME;
      const password = process.env.PASSWORD;
      if (!username || !password) {
        return res
          .status(400)
          .json({ error: 'USERNAME and PASSWORD secrets are not configured on server' });
      }
      const { start } = req.body || {};
      console.log(`[SL Session] Auto-logging in resident "${username}" to Second Life (agni)...`);
      const session = await createSLSession({
        loginUrl: 'https://login.agni.lindenlab.com/cgi-bin/login.cgi',
        username,
        password,
        start: start || 'last',
      });
      res.json(session);
    } catch (err: any) {
      console.error('[SL Auto-Login Error]', err.message);
      res.status(401).json({ error: err.message || 'Auto-login failed' });
    }
  });

  app.post('/api/sl/connect', async (req, res) => {
    try {
      const { loginUrl, username, password, start, mfaToken, mfaHash } = req.body || {};
      if (!username || !password) {
        return res.status(400).json({ error: 'Username and password are required' });
      }
      console.log(
        `[SL Session] Connecting resident "${username}" to ${loginUrl || 'Second Life'}...`,
      );
      const session = await createSLSession({
        loginUrl: loginUrl || 'https://login.agni.lindenlab.com/cgi-bin/login.cgi',
        username,
        password,
        start,
        mfaToken,
        mfaHash,
      });
      res.json(session);
    } catch (err: any) {
      // A login the grid refused carries structured details (reason, whether a
      // multi-factor code is needed); anything else is a plain failure.
      const details = err?.details;
      console.error('[SL Connect Error]', details?.reason || err.message);
      res
        .status(401)
        .json(
          details
            ? { error: details.message, ...details }
            : { error: err.message || 'Failed to log in to Second Life' },
        );
    }
  });

  // Every viewer operation (chat, teleport, friends, inventory...) is one allow-listed call on the
  // shared session in core/, the same table the desktop app reaches over IPC.
  app.post('/api/sl/call', async (req, res) => {
    try {
      const { sessionId, method, params } = req.body || {};
      if (!sessionId) return res.status(400).json({ error: 'Missing sessionId' });
      res.json(
        (await callSLSession(String(sessionId), String(method || ''), params)) ?? { ok: true },
      );
    } catch (err: any) {
      res
        .status(err?.message === 'Not connected to Second Life' ? 401 : 400)
        .json({ error: err.message });
    }
  });

  // A resident's public web profile picture, for contact photos. Needs a live session so it is not an open proxy.
  app.get('/api/sl/avatar/photo', async (req, res) => {
    try {
      if (!getSLSession(String(req.query.sessionId || '')))
        return res.status(401).json({ error: 'Not connected to Second Life' });
      const photo = await fetchProfilePhoto(String(req.query.name || ''), {
        thumbnail: req.query.size !== 'full',
      });
      res.json(
        photo ? { photoBytes: photo.base64, contentType: photo.contentType } : { photoBytes: null },
      );
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/sl/events', (req, res) => {
    const sessionId = req.query.sessionId as string;
    const session = getSLSession(sessionId);
    if (!session) {
      return res.status(404).json({ error: 'Session not found' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    session.eventClients.push(res);
    res.write(`data: ${JSON.stringify({ type: 'connected', data: { sim: session.simName } })}\n\n`);

    // Catch a late-joining client up with everything announced before it connected.
    try {
      const { objects, assets } = session.viewer.getSceneSnapshot();
      for (const object of objects)
        res.write(`data: ${JSON.stringify({ type: 'object-add', data: object })}\n\n`);
      for (const asset of assets) res.write(`data: ${JSON.stringify(asset)}\n\n`);
    } catch (error) {
      console.warn('[SL Events] Error streaming initial scene:', error);
    }

    req.on('close', () => {
      const index = session.eventClients.indexOf(res);
      if (index !== -1) session.eventClients.splice(index, 1);
    });
  });

  app.post('/api/sl/disconnect', (req, res) => {
    const { sessionId } = req.body || {};
    if (sessionId) closeSLSession(sessionId);
    res.json({ ok: true });
  });

  // --- Local / Removable Flashdrive Cache System ---
  const getCacheDir = (customPath?: string) => {
    if (customPath && typeof customPath === 'string' && customPath.trim().length > 0) {
      if (customPath.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(customPath)) {
        return customPath;
      }
      return path.resolve(process.cwd(), customPath);
    }
    return path.resolve(process.cwd(), '.sl-cache');
  };

  app.post('/api/sl/cache/inventory', async (req, res) => {
    try {
      const { agentId, customPath, inventoryData } = req.body || {};
      if (!agentId || !inventoryData) {
        return res.status(400).json({ error: 'Missing agentId or inventoryData' });
      }
      const cacheDir = getCacheDir(customPath);
      await fs.promises.mkdir(cacheDir, { recursive: true });
      const filePath = path.join(cacheDir, `inventory_${agentId}.json`);
      await fs.promises.writeFile(filePath, JSON.stringify(inventoryData), 'utf8');
      res.json({ ok: true, path: filePath, foldersCount: inventoryData.foldersCount || 0 });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/sl/cache/inventory', async (req, res) => {
    try {
      const agentId = req.query.agentId as string;
      const customPath = req.query.path as string;
      if (!agentId) return res.status(400).json({ error: 'Missing agentId' });
      const cacheDir = getCacheDir(customPath);
      const filePath = path.join(cacheDir, `inventory_${agentId}.json`);
      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Cache not found' });
      }
      const data = await fs.promises.readFile(filePath, 'utf8');
      res.json(JSON.parse(data));
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/sl/cache/texture', async (req, res) => {
    try {
      const { uuid, dataUrl, customPath } = req.body || {};
      if (!uuid || !dataUrl) return res.status(400).json({ error: 'Missing uuid or dataUrl' });
      const texDir = path.join(getCacheDir(customPath), 'textures');
      await fs.promises.mkdir(texDir, { recursive: true });
      await fs.promises.writeFile(path.join(texDir, `${uuid}.txt`), dataUrl, 'utf8');
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/sl/cache/clear', async (req, res) => {
    try {
      const { customPath } = req.body || {};
      const cacheDir = getCacheDir(customPath);
      if (fs.existsSync(cacheDir)) {
        await fs.promises.rm(cacheDir, { recursive: true, force: true });
      }
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // LLSD assistant status. This only explains pasted LLSD; it cannot stand in for a grid.
  app.get('/api/gemini/status', (req, res) => {
    res.json({
      status: 'ok',
      purpose: 'LLSD explanation assistant',
      model: 'gemini-3.8-flash',
      apiKeyConfigured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  // LLSD explanation assistant
  app.post('/api/gemini/llsd', async (req, res) => {
    try {
      const { data, task = 'Parse and explain this LLSD structure' } = req.body || {};
      const result = await processLLSDWithGemini(data || '', task);
      res.json({ result });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // CORS Proxy Endpoint. Failures are reported as failures; nothing is synthesized.
  app.all('/api/proxy', async (req, res) => {
    const targetUrl = (req.query.url || req.body?.url) as string;
    let target: URL | null = null;
    const host = req.headers.host || 'localhost:3000';
    const currentHost = host.split(':')[0].toLowerCase();
    const allowedHosts = getAllowedProxyHosts();
    if (currentHost) allowedHosts.add(currentHost);
    const permitToken = req.header('x-linkpoint-capability-permit');

    const authorizeProxyTarget = (candidate: URL, previousTarget?: URL) => {
      if (
        previousTarget &&
        previousTarget.protocol === 'https:' &&
        candidate.protocol !== 'https:'
      ) {
        throw new Error('Redirect attempted to downgrade HTTPS to HTTP');
      }
      const candidateHost = candidate.hostname.toLowerCase();
      const isLoginHost = allowedHosts.has(candidateHost);
      const isPermittedCap = permits.permits(candidate, permitToken);
      const isSameOriginRedirect =
        previousTarget &&
        candidateHost === previousTarget.hostname.toLowerCase() &&
        (candidate.protocol === previousTarget.protocol ||
          (previousTarget.protocol === 'http:' && candidate.protocol === 'https:'));

      if (isPermittedCap || isSameOriginRedirect) {
        return;
      }
      if (isLoginHost) {
        if (candidate.protocol === 'http:' && !isCleartextAllowedForLoginHost(candidateHost)) {
          throw new Error('Only HTTPS targets are allowed for this grid');
        }
        return;
      }
      throw new Error('Target host is not allowed by this session permit');
    };

    try {
      if (targetUrl) {
        target = parseSecureProxyTarget(targetUrl);
        authorizeProxyTarget(target);
      }
    } catch (error: any) {
      return res.status(400).json({ error: error.message });
    }

    // Determine the body to forward
    let forwardData = req.body;

    // Handle Buffer from express.raw()
    if (Buffer.isBuffer(req.body)) {
      forwardData = req.body;
    }

    // If req.body is an empty object (from express.json() default),
    // but the request actually had no body, we should send undefined
    if (
      req.method === 'GET' ||
      (!Buffer.isBuffer(req.body) &&
        typeof req.body === 'object' &&
        Object.keys(req.body).length === 0)
    ) {
      forwardData = undefined;
    }

    if (!target) {
      return res.status(400).json({ error: 'Missing proxy target URL' });
    }

    const MAX_REDIRECTS = 5;
    const PROXY_TIMEOUT_MS = 90_000; // >30s so Second Life EventQueueGet long-polls are not aborted
    const forwardHeaders: Record<string, string> = {
      Accept: String(req.headers.accept || 'text/xml, application/xml'),
    };
    if (req.headers['content-type']) {
      forwardHeaders['Content-Type'] = String(req.headers['content-type']);
    } else if (forwardData !== undefined) {
      forwardHeaders['Content-Type'] = 'text/xml';
    }
    if (typeof req.headers.range === 'string' && req.headers.range.trim()) {
      forwardHeaders['Range'] = req.headers.range;
    }

    try {
      let currentTarget = target;
      let currentMethod = req.method;
      let currentData = forwardData;
      let response: AxiosResponse<ArrayBuffer> | null = null;

      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const headersForHop: Record<string, string> = { ...forwardHeaders };
        if (currentData === undefined) {
          delete headersForHop['Content-Type'];
        }
        const hopResponse = await axios<ArrayBuffer>({
          method: currentMethod,
          url: currentTarget.toString(),
          data: currentData,
          responseType: 'arraybuffer',
          headers: headersForHop,
          timeout: PROXY_TIMEOUT_MS,
          maxContentLength: 50 * 1024 * 1024,
          maxBodyLength: 50 * 1024 * 1024,
          maxRedirects: 0,
          validateStatus: (status) => status >= 200 && status < 400,
        });
        response = hopResponse;

        const isRedirect =
          hopResponse.status >= 300 &&
          hopResponse.status < 400 &&
          typeof hopResponse.headers.location === 'string' &&
          hopResponse.headers.location.trim() !== '';
        if (!isRedirect) {
          break;
        }
        if (hop === MAX_REDIRECTS) {
          throw new Error('Too many redirects');
        }
        const resolved = new URL(hopResponse.headers.location, currentTarget);
        const nextTarget = parseSecureProxyTarget(resolved.toString());
        authorizeProxyTarget(nextTarget, currentTarget);
        currentTarget = nextTarget;
        if (
          hopResponse.status === 303 ||
          ((hopResponse.status === 301 || hopResponse.status === 302) &&
            currentMethod.toUpperCase() === 'POST')
        ) {
          currentMethod = 'GET';
          currentData = undefined;
        }
      }

      if (!response) {
        throw new Error('No response received from upstream target');
      }

      const contentType = response.headers['content-type'];
      if (contentType) {
        res.setHeader('Content-Type', contentType as string);
      }
      const contentRange = response.headers['content-range'];
      if (contentRange) {
        res.setHeader('Content-Range', contentRange as string);
      }
      const acceptRanges = response.headers['accept-ranges'];
      if (acceptRanges) {
        res.setHeader('Accept-Ranges', acceptRanges as string);
      }
      const capUrls = extractCapabilityUrls(Buffer.from(response.data).toString('utf8'));
      const token = permits.issue(capUrls);
      if (token) {
        res.setHeader('X-Linkpoint-Capability-Permit', token);
        res.setHeader('Access-Control-Expose-Headers', 'X-Linkpoint-Capability-Permit');
      }

      res.status(response.status).send(response.data);
    } catch (error: any) {
      // An unreachable grid is reported as exactly that. The proxy never invents
      // a login reply, so a failed connection can never look like a successful one.
      console.warn(`[Proxy] Target ${target.hostname} unreachable (${error.message}).`);
      res.status(error.response?.status || 502).json({
        error: 'Failed to fetch target URL',
        message: error.message,
      });
    }
  });

  // Handle payload too large or body-parser errors gracefully
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (
      err?.type === 'entity.too.large' ||
      err?.status === 413 ||
      err?.name === 'PayloadTooLargeError'
    ) {
      console.warn(`[Server] Request entity too large (${req.method} ${req.url})`);
      res.status(413).json({
        error: 'Payload too large',
        message: 'The submitted request body exceeds the size limit.',
      });
      return;
    }
    next(err);
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production' && !process.env.VITEST) {
    console.log('[Server] Mounting Vite middleware...');
    const config = createViewerViteConfig('development', httpServer);
    const vite = await createViteServer({
      ...config,
      configFile: false,
      server: { ...config.server, middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    console.log('[Server] Serving static files from dist...');
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app;
}

async function startServer() {
  const PORT = Number(process.env.PORT || 3000);
  console.log(`[Server] Starting in ${process.env.NODE_ENV || 'development'} mode...`);
  const server = http.createServer();
  const app = await createApp(server);
  server.on('request', app);

  // WebSocket to UDP bridging
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    // Leave Vite's socket upgrades for Vite; ws's automatic path rejection
    // would otherwise close them before its listener can complete the handshake.
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (pathname !== '/api/udp-proxy') return;
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    let udpSocket: dgram.Socket | null = null;
    let targetIp: string | null = null;
    let targetPort: number | null = null;

    ws.on('message', (message) => {
      // First message must be a JSON config containing ip and port
      if (!udpSocket) {
        try {
          const config = JSON.parse(message.toString()) as { ip?: unknown; port?: unknown };
          if (!config.ip || !config.port) {
            throw new Error('Missing ip or port');
          }
          if (
            typeof config.ip !== 'string' ||
            typeof config.port !== 'number' ||
            !Number.isInteger(config.port) ||
            config.port < 1 ||
            config.port > 65_535
          ) {
            throw new Error('Invalid ip or port');
          }
          targetIp = config.ip;
          targetPort = config.port;

          udpSocket = dgram.createSocket('udp4');

          udpSocket.on('message', (msg, rinfo) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(msg);
            }
          });

          udpSocket.on('error', (err) => {
            console.error(`[UDP Error] ${err.message}`);
            ws.close();
          });

          ws.send(JSON.stringify({ status: 'connected' }));
          console.log(`[UDP Proxy] Bridged to ${targetIp}:${targetPort}`);
        } catch (e) {
          console.error('[UDP Proxy] Invalid initialization message:', e);
          ws.close();
        }
      } else {
        // Forward validated binary WebSocket messages to UDP
        if (targetIp && targetPort) {
          let datagram: Buffer;
          if (Buffer.isBuffer(message)) {
            datagram = message;
          } else if (typeof message === 'string') {
            datagram = Buffer.from(message);
          } else if (message instanceof ArrayBuffer) {
            datagram = Buffer.from(new Uint8Array(message));
          } else {
            datagram = Buffer.concat(message);
          }
          const validation = validateOutboundUdpPacket(datagram);
          if (!validation.valid) {
            console.warn(`[UDP Proxy] Dropped outbound packet: ${validation.reason}`);
            return;
          }
          udpSocket.send(datagram, targetPort, targetIp, (err) => {
            if (err) console.error('[UDP Proxy] Send error:', err);
          });
        }
      }
    });

    ws.on('close', () => {
      if (udpSocket) {
        udpSocket.close();
      }
      console.log(`[UDP Proxy] Disconnected from ${targetIp}:${targetPort}`);
    });
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] Running on http://localhost:${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] ${signal} received, logging avatars out...`);
    const force = setTimeout(() => process.exit(0), 8000);
    force.unref();
    void closeAllSLSessions().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  startServer().catch((err) => {
    console.error('[Server] Failed to start:', err);
  });
}
