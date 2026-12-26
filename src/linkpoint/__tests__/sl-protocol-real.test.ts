import { afterEach, describe, expect, it, vi } from 'vitest';
import { SLProtocol } from '../sl-protocol-real';
import { SLConnectionFull } from '../sl-connection-full';
import { slBridge } from '../sl-bridge';

describe('SLProtocol custom grids and HTTPS enforcement', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('uses HTTPS for every built-in grid preset', () => {
    for (const [key, grid] of Object.entries(SLProtocol.GRIDS)) {
      expect(grid.loginUrl, key).toMatch(/^https:\/\//);
      expect(SLProtocol.getLoginUrl(key)).toMatch(/^https:\/\//);
    }
  });

  it('accepts an HTTPS custom grid endpoint without embedded credentials', () => {
    const protocol = new SLProtocol() as any;
    expect(protocol.createCustomGrid('https://login.example-grid.test/cgi-bin/login.cgi')).toEqual({
      name: 'login.example-grid.test',
      loginUrl: 'https://login.example-grid.test/cgi-bin/login.cgi',
    });
  });

  it.each([
    'http://login.osgrid.org/',
    'http://login.example-grid.test/',
    'ftp://login.example-grid.test/',
    'javascript:alert(1)',
    'https://user:password@login.example-grid.test/',
    'not a URL',
  ])('rejects unsafe custom endpoint %s', (endpoint) => {
    const protocol = new SLProtocol() as any;
    expect(protocol.createCustomGrid(endpoint)).toBeNull();
    expect(SLProtocol.getLoginUrl(endpoint)).toBeNull();
  });

  it('rejects http:// login URLs in SLConnectionFull.connect before sending credentials', async () => {
    const connectSpy = vi.spyOn(slBridge, 'connect');
    const conn = new SLConnectionFull();
    await expect(
      conn.connect('http://login.osgrid.org/', 'Test Resident', 'secret'),
    ).rejects.toThrow(/Invalid or insecure grid/i);
    expect(connectSpy).not.toHaveBeenCalled();
  });
});
