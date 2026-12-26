/**
 * The browser proxy is deliberately limited to known login hosts.  It is not a
 * general-purpose HTTP relay: accepting arbitrary URLs would turn a deployed
 * viewer proxy into an SSRF/open-proxy service.
 *
 * Cleartext/TLS strictness is enforced per-grid: grids whose configured login
 * URI is HTTPS (e.g. Agni, Aditi, Kitely) require HTTPS, whereas HTTP grids
 * (e.g. OSGrid or explicitly configured HTTP custom grids) are permitted to use
 * HTTP without a global ban.
 */
export const DEFAULT_PROXY_ALLOWED_HOSTS = [
  'login.agni.lindenlab.com',
  'login.aditi.lindenlab.com',
  'login.osgrid.org',
  'grid.kitely.com',
  'localhost',
  '127.0.0.1',
];

/**
 * Login hosts whose grid policy strictly requires HTTPS (no cleartext downgrade).
 */
export const HTTPS_REQUIRED_PROXY_HOSTS = new Set([
  'login.agni.lindenlab.com',
  'login.aditi.lindenlab.com',
  'grid.kitely.com',
]);

export function getAllowedProxyHosts(value = process.env.SL_PROXY_ALLOWED_HOSTS): Set<string> {
  const hosts = value
    ? value
        .split(',')
        .map((host) => host.trim().toLowerCase())
        .filter(Boolean)
    : DEFAULT_PROXY_ALLOWED_HOSTS;

  return new Set(hosts);
}

/**
 * Returns whether cleartext HTTP is permitted for the given login host under per-grid policy.
 * HTTPS-only grids (Agni, Aditi, Kitely) always require HTTPS; HTTP grids (OSGrid, localhost,
 * or explicitly allowlisted custom HTTP grids) permit HTTP.
 */
export function isCleartextAllowedForLoginHost(hostname: string): boolean {
  return !HTTPS_REQUIRED_PROXY_HOSTS.has(hostname.toLowerCase());
}

export function validateProxyTarget(rawUrl: unknown, allowedHosts = getAllowedProxyHosts()): URL {
  const target = parseSecureProxyTarget(rawUrl);
  const host = target.hostname.toLowerCase();

  if (!allowedHosts.has(host)) {
    throw new Error('Target host is not allowed');
  }
  if (target.protocol === 'http:' && !isCleartextAllowedForLoginHost(host)) {
    throw new Error('Only HTTPS targets are allowed for this grid');
  }

  return target;
}

/**
 * Parses and validates an opaque proxy target URL (login endpoint or capability URL).
 * Accepts both `http:` and `https:` schemes verbatim without rewriting or dropping `http://`
 * capability URLs, while rejecting non-HTTP(S) schemes and embedded credentials.
 */
export function parseSecureProxyTarget(rawUrl: unknown): URL {
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') throw new Error('Target URL is required');
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    throw new Error('Target URL must be an absolute URL');
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    throw new Error('Only HTTP(S) targets are allowed');
  }
  if (target.username || target.password) {
    throw new Error('Target URL must not include credentials');
  }
  return target;
}
