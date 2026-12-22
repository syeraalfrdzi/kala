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
