import { createRequire } from 'node:module';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { CORSHandler } from '../cors-handler';
import { SLConnectionFull } from '../sl-connection-full';
import { slBridge } from '../sl-bridge';

const require = createRequire(import.meta.url);
const { appendCapabilityQuery } = require('../../../core/viewer-session.cjs');
const { addObject } = require('../../../core/sl-actions.cjs');

describe('Second Life Protocol & Capability Audit Regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('appendCapabilityQuery (opaque capability URL handling)', () => {
    it('preserves opaque capability URL verbatim without injecting trailing slash before ?', () => {
      expect(
        appendCapabilityQuery(
          'https://sim1.agni.lindenlab.com:12043/cap/abc-123',
          'texture_id',
          '11111111-2222-3333-4444-555555555555',
        ),
      ).toBe(
        'https://sim1.agni.lindenlab.com:12043/cap/abc-123?texture_id=11111111-2222-3333-4444-555555555555',
      );
    });

    it('appends with & when the opaque capability URL already contains query parameters', () => {
      expect(
        appendCapabilityQuery(
          'http://sim1.osgrid.org:9000/CAPS/GetTexture?auth=token123',
          'texture_id',
          'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        ),
      ).toBe(
        'http://sim1.osgrid.org:9000/CAPS/GetTexture?auth=token123&texture_id=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      );
    });
  });

  describe('CORSHandler opaque URL preservation & proxy timeout', () => {
    it('does not rewrite http:// capability URLs to https:// on HTTPS pages', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers(),
        text: async () => '<llsd><map/></llsd>',
      });
      vi.stubGlobal('fetch', fetchSpy);

      const handler = new CORSHandler();
      const targetUrl = 'http://sim1.osgrid.org:9000/CAPS/seed-abc';
      await handler.makeRequest(targetUrl, { method: 'POST', body: '<llsd/>' });

      expect(fetchSpy).toHaveBeenCalled();
      const calledUrl = String(fetchSpy.mock.calls[0][0]);
      // Must either hit the verbatim http:// URL or pass it verbatim via ?target= to the proxy
      expect(calledUrl).toContain(
        calledUrl.startsWith('http://sim1.osgrid.org:9000')
          ? targetUrl
          : encodeURIComponent(targetUrl),
      );
      expect(calledUrl).not.toContain('https%3A%2F%2Fsim1.osgrid.org');
    });
  });

  describe('SLConnectionFull capability bridging & region-change cache invalidation', () => {
    it('propagates seed_capability & capabilities and clears region cache on region-changed', async () => {
      const conn = new SLConnectionFull();
      conn.seedCapability = 'https://sim1.example.test/cap/seed-1';
      conn.capabilities['ViewerAsset'] = 'https://sim1.example.test/cap/viewer-asset';
      conn.capabilities['ExtEnvironment'] = 'https://sim1.example.test/cap/ext-env';
      conn.capabilities['EventQueueGet'] = 'https://sim1.example.test/cap/eqg';

      expect(conn.getCapability('ExtEnvironment')).toBe('https://sim1.example.test/cap/ext-env');

      // Simulate teleport / region change via slBridge
      slBridge.emit('region-changed', {
        regionName: 'New Region',
        seed_capability: 'https://sim2.example.test/cap/seed-2',
        capabilities: {
          ExtEnvironment: 'https://sim2.example.test/cap/ext-env-2',
        },
      });

      expect(conn.seedCapability).toBe('https://sim2.example.test/cap/seed-2');
      expect(conn.getCapability('ViewerAsset')).toBeUndefined();
      expect(conn.getCapability('ExtEnvironment')).toBe('https://sim2.example.test/cap/ext-env-2');
    });

    it('falls back to slBridge.fetchCapabilities() when direct seed POST is unavailable', async () => {
      const conn = new SLConnectionFull();
      conn.seedCapability = null;
      vi.spyOn(slBridge, 'connected', 'get').mockReturnValue(true);
      vi.spyOn(slBridge, 'fetchCapabilities').mockResolvedValue({
        seedCapability: 'https://sim3.example.test/cap/seed-3',
        capabilities: {
          ExtEnvironment: 'https://sim3.example.test/cap/ext-env-3',
          ViewerAsset: 'https://sim3.example.test/cap/viewer-asset-3',
        },
      });

      await conn.fetchCapabilities();
      expect(conn.getCapability('ExtEnvironment')).toBe('https://sim3.example.test/cap/ext-env-3');
      expect(conn.getCapability('ViewerAsset')).toBe(
        'https://sim3.example.test/cap/viewer-asset-3',
      );
    });
  });

  describe('core/sl-actions.cjs PacketFlags.Reliable = 0x40 (64)', () => {
    it('dispatches ObjectAdd with PacketFlags.Reliable (64), never 1', async () => {
      const sendMessage = vi.fn();
      const bot = {
        agent: {
          agentID: { toString: () => '11111111-1111-1111-1111-111111111111' },
          activeGroupID: { toString: () => '00000000-0000-0000-0000-000000000000' },
          localPosition: { x: 128, y: 128, z: 25 },
        },
        currentRegion: {
          circuit: {
            sessionID: { toString: () => '22222222-2222-2222-2222-222222222222' },
            sendMessage,
          },
        },
      };

      await addObject(bot, { shape: 'box', position: [128, 128, 26] });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [, flags] = sendMessage.mock.calls[0];
      expect(flags).toBe(0x40);
    });
  });
});
