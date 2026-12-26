import { describe, expect, it, vi } from 'vitest';
import {
  CapabilityPermitService,
  extractCapabilityUrls,
  extractSeedCapability,
} from '../proxy-permit';

const secret = 'a-production-secret-that-is-longer-than-thirty-two-characters';

describe('capability permits', () => {
  it('permits HTTPS capability hosts returned by login and blocks HTTPS-to-HTTP downgrade', () => {
    const permits = new CapabilityPermitService(secret);
    const token = permits.issue(['https://caps.example-grid.test/seed']);

    expect(permits.permits(new URL('https://caps.example-grid.test/event-queue'), token)).toBe(
      true,
    );
    expect(permits.permits(new URL('http://caps.example-grid.test/event-queue'), token)).toBe(
      false,
    );
    expect(permits.permits(new URL('https://other.example-grid.test/'), token)).toBe(false);
  });

  it('permits opaque HTTP capability URLs verbatim when issued by an HTTP grid (e.g. OpenSim)', () => {
    const permits = new CapabilityPermitService(secret);
    const token = permits.issue(['http://sim1.osgrid.org:9000/CAPS/seed-1234']);

    expect(
      permits.permits(
        new URL('http://sim1.osgrid.org:9000/CAPS/GetTexture/?texture_id=abc'),
        token,
      ),
    ).toBe(true);
    expect(permits.permits(new URL('http://other.osgrid.org:9000/CAPS/GetTexture/'), token)).toBe(
      false,
    );
  });

  it('rejects a tampered or expired permit', () => {
    const permits = new CapabilityPermitService(secret, 1);
    const token = permits.issue(['https://caps.example-grid.test/'])!;
    expect(permits.permits(new URL('https://caps.example-grid.test/'), `${token}x`)).toBe(false);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2);
    expect(permits.permits(new URL('https://caps.example-grid.test/'), token)).toBe(false);
    vi.restoreAllMocks();
  });

  it('extracts a seed capability from a login response (HTTP or HTTPS)', () => {
    expect(
      extractSeedCapability(
        '<name>seed_capability</name><value><string>https://caps.example.test/seed</string></value>',
      ),
    ).toEqual(['https://caps.example.test/seed']);
    expect(
      extractSeedCapability(
        '<name>seed_capability</name><value><string>http://sim1.osgrid.org:9000/CAPS/seed</string></value>',
      ),
    ).toEqual(['http://sim1.osgrid.org:9000/CAPS/seed']);
  });

  it('extracts all capability URLs from LLSD seed capability responses', () => {
    const llsd = `<llsd><map>
      <key>GetTexture</key><string>http://sim1.osgrid.org:9000/CAPS/tex</string>
      <key>EventQueueGet</key><string>https://sim1.example.test/cap/eqg</string>
      <key>NotAUrl</key><string>hello</string>
    </map></llsd>`;
    expect(extractCapabilityUrls(llsd)).toEqual([
      'http://sim1.osgrid.org:9000/CAPS/tex',
      'https://sim1.example.test/cap/eqg',
    ]);
  });
});
