import { describe, expect, it } from 'vitest';
import { XMLRPCClient } from '../xmlrpc-client';
import { Utils } from '../utils';

describe('XMLRPCClient', () => {
  describe('generateMAC()', () => {
    it('should generate the same MAC address on subsequent calls because of persistence', () => {
      // Clear persistence just in case
      Utils.storage.remove('linkpoint_mac');

      const mac1 = XMLRPCClient.generateMAC();
      const mac2 = XMLRPCClient.generateMAC();

      expect(mac1).toBe(mac2);
    });
  });

  describe('generateID0()', () => {
    it('persists across logins and returns a 32-character lowercase MD5 hash', () => {
      Utils.storage.remove('linkpoint_id0');

      const id1 = XMLRPCClient.generateID0();
      const id2 = XMLRPCClient.generateID0();

      expect(id1).toMatch(/^[0-9a-f]{32}$/);
      expect(id1).toBe(id2);
    });
  });
});
