import { describe, expect, it } from 'vitest';
import { getAllowedProxyHosts, validateProxyTarget } from '../proxy-policy';

describe('proxy target policy', () => {
  it('allows configured HTTPS login endpoints', () => {
    const target = validateProxyTarget(
      'https://login.agni.lindenlab.com/cgi-bin/login.cgi',
      getAllowedProxyHosts(),
    );

    expect(target.hostname).toBe('login.agni.lindenlab.com');
  });

  it.each([
    'http://login.agni.lindenlab.com/cgi-bin/login.cgi',
    'https://example.com/',
    'https://169.254.169.254/latest/meta-data/',
    'https://user:password@login.agni.lindenlab.com/',
    'not a URL',
  ])('rejects unsafe target %s', (target) => {
    expect(() => validateProxyTarget(target)).toThrow();
  });

  it('uses an explicit deployment allowlist when one is supplied', () => {
    const hosts = getAllowedProxyHosts('login.example-grid.test');
    expect(() => validateProxyTarget('https://login.example-grid.test/', hosts)).not.toThrow();
    expect(() => validateProxyTarget('http://login.example-grid.test/', hosts)).not.toThrow();
    expect(() => validateProxyTarget('https://login.agni.lindenlab.com/', hosts)).toThrow(
      'not allowed',
    );
  });

  it('enforces per-grid TLS: allows HTTP for OpenSim grids (OSGrid) while rejecting HTTP for HTTPS-only grids (Agni, Aditi, Kitely)', () => {
    const hosts = getAllowedProxyHosts();
    const osgrid = validateProxyTarget('http://login.osgrid.org/', hosts);
    expect(osgrid.protocol).toBe('http:');
    expect(osgrid.hostname).toBe('login.osgrid.org');

    expect(() =>
      validateProxyTarget('http://login.agni.lindenlab.com/cgi-bin/login.cgi', hosts),
    ).toThrow(/HTTPS/);
    expect(() =>
      validateProxyTarget('http://login.aditi.lindenlab.com/cgi-bin/login.cgi', hosts),
    ).toThrow(/HTTPS/);
    expect(() => validateProxyTarget('http://grid.kitely.com:8002/', hosts)).toThrow(/HTTPS/);
  });
});
