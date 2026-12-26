import { describe, expect, it } from 'vitest';
import { XMLRPCClient } from '../xmlrpc-client';
import { Utils } from '../utils';

describe('XMLRPCClient', () => {
  describe('persistent device identity (TPV_COMPLIANCE.md §2)', () => {
    it('should generate identical 32-char MD5 mac and id0 hashes across consecutive calls', () => {
      Utils.storage.remove('linkpoint_device_id');
      Utils.storage.remove('linkpoint_mac');

      const mac1 = XMLRPCClient.generateMAC();
      const mac2 = XMLRPCClient.generateMAC();
      const id0_1 = XMLRPCClient.generateID0();
      const id0_2 = XMLRPCClient.generateID0();
      const deviceId = Utils.storage.get('linkpoint_device_id', null);

      expect(deviceId).toBeTruthy();
      expect(mac1).toMatch(/^[0-9a-f]{32}$/);
      expect(id0_1).toMatch(/^[0-9a-f]{32}$/);
      expect(mac1).toBe(mac2);
      expect(id0_1).toBe(id0_2);
      expect(mac1).not.toBe(id0_1);

      const xml1 = XMLRPCClient.buildLoginRequest({
        firstName: 'Test',
        lastName: 'Resident',
        passwordHash: 'abcdef1234567890abcdef1234567890',
      });
      const xml2 = XMLRPCClient.buildLoginRequest({
        firstName: 'Test',
        lastName: 'Resident',
        passwordHash: 'abcdef1234567890abcdef1234567890',
      });

      expect(xml1).toContain(`<name>mac</name>\n<value><string>${mac1}</string></value>`);
      expect(xml1).toContain(`<name>id0</name>\n<value><string>${id0_1}</string></value>`);
      expect(xml2).toContain(`<name>mac</name>\n<value><string>${mac1}</string></value>`);
      expect(xml2).toContain(`<name>id0</name>\n<value><string>${id0_1}</string></value>`);
      expect(xml1).not.toContain(String(deviceId));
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
