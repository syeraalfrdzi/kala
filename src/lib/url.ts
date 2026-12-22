// Normalise a URL into { domain, path }, which is what gets stored.

export interface ParsedUrl {
  domain: string;
  path: string;
}

/** Lowercase domain with "www." stripped. */
export function toDomain(hostname: string | null | undefined): string {
  return String(hostname || '')
    .toLowerCase()
    .replace(/^www\./, '');
}

/**
 * The domain a site typed by hand stands for, spelled the way URLs report it:
 * "localhost:3000" is "localhost" and "münchen.de" is "xn--mnchen-3ya.de".
 * Text that is not a host is only lowercased.
 */
export function toHost(site: string): string {
  try {
    return toDomain(new URL(`http://${site}`).hostname);
  } catch {
    return toDomain(site);
  }
}

/**
 * Split a URL into domain + leading path.
 * pathDepth 1 -> "/watch", pathDepth 2 -> "/user/repo", 0 -> no path.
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
  if (u.protocol === 'file:') return { domain: 'file:// (local files)', path: '' };
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  const domain = toDomain(u.hostname);
  if (!domain || domain === 'newtab') return null;

  if (!(pathDepth > 0)) return { domain, path: '' };
  const segments = u.pathname.split('/').filter(Boolean).slice(0, pathDepth);
  return { domain, path: '/' + segments.join('/') };
}
