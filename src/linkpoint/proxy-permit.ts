import { createHmac, timingSafeEqual } from 'node:crypto';

type CapabilityPermitPayload = {
  exp: number;
  hosts: string[];
  /** Permitted `protocol//hostname` pairs (e.g. `https://sim.agni.lindenlab.com`, `http://sim.osgrid.org`) */
  schemes?: string[];
};

const encode = (value: string) => Buffer.from(value).toString('base64url');
const decode = (value: string) => Buffer.from(value, 'base64url').toString('utf8');

/** Issues short-lived permits for capability hosts returned by a trusted login service. */
export class CapabilityPermitService {
  constructor(
    private readonly secret: string,
    private readonly ttlMs = 5 * 60_000,
  ) {
    if (secret.length < 32)
      throw new Error('PROXY_PERMIT_SECRET must contain at least 32 characters');
  }

  issue(capabilityUrls: string[]): string | null {
    const schemePairs = new Set<string>();
    const hostSet = new Set<string>();

    for (const raw of capabilityUrls) {
      try {
        const url = new URL(raw);
        if (
          (url.protocol === 'https:' || url.protocol === 'http:') &&
          !url.username &&
          !url.password
        ) {
          const hostname = url.hostname.toLowerCase();
          hostSet.add(hostname);
          schemePairs.add(`${url.protocol}//${hostname}`);
        }
      } catch {
        // Ignore malformed capability entries
      }
    }

    const hosts = [...hostSet];
    if (hosts.length === 0) return null;
    const payload = encode(
      JSON.stringify({
        exp: Date.now() + this.ttlMs,
        hosts,
        schemes: [...schemePairs],
      } satisfies CapabilityPermitPayload),
    );
    return `${payload}.${this.sign(payload)}`;
  }

  permits(target: URL, token: unknown): boolean {
    if (typeof token !== 'string') return false;
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return false;
    const [payload, signature, ...extra] = token.split('.');
    if (!payload || !signature || extra.length) return false;
    const expected = this.sign(payload);
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    )
      return false;
    try {
      const parsed = JSON.parse(decode(payload)) as CapabilityPermitPayload;
      if (parsed.exp <= Date.now()) return false;
      const hostname = target.hostname.toLowerCase();
      if (Array.isArray(parsed.schemes) && parsed.schemes.length > 0) {
        return parsed.schemes.includes(`${target.protocol}//${hostname}`);
      }
      return parsed.hosts.includes(hostname);
    } catch {
      return false;
    }
  }

  private sign(payload: string) {
    return createHmac('sha256', this.secret).update(payload).digest('base64url');
  }
}

export function extractSeedCapability(xml: string): string[] {
  const match = xml.match(
    /<name>\s*seed_capability\s*<\/name>\s*<value>\s*<string>([^<]+)<\/string>/i,
  );
  return match ? [match[1].trim()] : [];
}

/**
 * Extracts opaque capability URLs (both `http://` and `https://`) from either an
 * XML-RPC login response (`seed_capability`) or an LLSD XML capability map response.
 */
export function extractCapabilityUrls(xml: string): string[] {
  const urls = new Set<string>(extractSeedCapability(xml));
  if (/<llsd[\s>]/i.test(xml)) {
    const matches = xml.matchAll(/<string>\s*(https?:\/\/[^<\s]+)\s*<\/string>/gi);
    for (const m of matches) {
      if (m[1]) urls.add(m[1].trim());
    }
  }
  return [...urls];
}
