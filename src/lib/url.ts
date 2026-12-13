// Normalise a URL into { domain, path }, which is what gets stored.

export interface ParsedUrl {
  domain: string;
  path: string;
}

export type Level = 'domain' | 'path';

const SKIP_PROTOCOLS = new Set([
  'chrome:',
  'chrome-extension:',
  'edge:',
  'about:',
  'devtools:',
  'view-source:',
  'moz-extension:',
  'brave:',
  'opera:',
  'vivaldi:'
]);

/** Lowercase domain with "www." stripped. */
export function toDomain(hostname: string | null | undefined): string {
  return String(hostname || '')
    .toLowerCase()
    .replace(/^www\./, '');
}

/**
 * Split a URL into domain + leading path.
 * pathDepth 1 -> "/watch", pathDepth 2 -> "/user/repo".
 * Returns null for anything not worth tracking (browser-internal pages,
 * new tab, local files without a host).
 */
export function parseUrl(rawUrl: string | null | undefined, pathDepth = 1): ParsedUrl | null {
  if (!rawUrl) return null;
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (SKIP_PROTOCOLS.has(u.protocol)) return null;

  if (u.protocol === 'file:') {
    return { domain: 'file:// (local files)', path: '' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  const domain = toDomain(u.hostname);
  if (!domain || domain === 'newtab') return null;

  const segments = u.pathname.split('/').filter(Boolean).slice(0, Math.max(0, pathDepth));
  const path = segments.length ? '/' + segments.join('/') : '/';
  return { domain, path };
}

/** Row key. Level 'domain' ignores the path. */
export function makeKey(date: string, domain: string, path: string, level: Level): string {
  return level === 'domain' ? `${date}|${domain}` : `${date}|${domain}${path}`;
}

/** Match a domain against the ignore list, subdomains included. */
export function isExcluded(
  domain: string | null | undefined,
  excludes: readonly string[] | null | undefined
): boolean {
  if (!domain || !excludes || !excludes.length) return false;
  const d = toDomain(domain);
  return excludes.some((raw) => {
    const e = toDomain(raw).trim();
    if (!e) return false;
    return d === e || d.endsWith('.' + e);
  });
}
