// Site categories. A domain's category is, in order: what the user picked,
// a small built-in guess for well-known sites, or "Uncategorized". Subdomains
// inherit from their parent domain unless they have their own entry.

/** { domain: categoryName } */
export type CategoryOverrides = Record<string, string>;

export interface CategorySettings {
  customCategories?: string[];
  categories?: CategoryOverrides;
}

export interface SearchTarget {
  domain: string;
  category: string;
  paths?: string[];
}

export const UNCATEGORIZED = 'Uncategorized';

export const DEFAULT_CATEGORIES = [
  'Work',
  'Learning',
  'Social',
  'Entertainment',
  'News',
  'Shopping',
  'Other'
];

const BUILTIN: Record<string, string[]> = {
  Work: [
    'github.com',
    'gitlab.com',
    'stackoverflow.com',
    'docs.google.com',
    'drive.google.com',
    'mail.google.com',
    'calendar.google.com',
    'notion.so',
    'figma.com',
    'slack.com',
    'linear.app',
    'atlassian.net',
    'trello.com',
    'zoom.us',
    'meet.google.com',
    'claude.ai',
    'claude.com',
    'chatgpt.com',
    'vercel.com',
    'cloudflare.com'
  ],
  Learning: [
    'wikipedia.org',
    'coursera.org',
    'udemy.com',
    'khanacademy.org',
    'duolingo.com',
    'developer.mozilla.org',
    'medium.com',
    'monkeytype.com',
    'ruangguru.com'
  ],
  Social: [
    'instagram.com',
    'facebook.com',
    'x.com',
    'twitter.com',
    'tiktok.com',
    'reddit.com',
    'threads.net',
    'linkedin.com',
    'discord.com',
    'web.whatsapp.com',
    'telegram.org',
    'pinterest.com'
  ],
  Entertainment: [
    'youtube.com',
    'netflix.com',
    'twitch.tv',
    'spotify.com',
    'disneyplus.com',
    'primevideo.com',
    'vidio.com',
    'bilibili.tv',
    'crunchyroll.com',
    'store.steampowered.com'
  ],
  News: [
    'detik.com',
    'kompas.com',
    'tempo.co',
    'cnnindonesia.com',
    'bbc.com',
    'cnn.com',
    'nytimes.com',
    'theguardian.com',
    'news.ycombinator.com',
    'theverge.com'
  ],
  Shopping: [
    'tokopedia.com',
    'shopee.co.id',
    'lazada.co.id',
    'bukalapak.com',
    'blibli.com',
    'amazon.com',
    'ebay.com',
    'aliexpress.com'
  ]
};

const BUILTIN_BY_DOMAIN = new Map<string, string>(
  Object.entries(BUILTIN).flatMap(([name, list]) => list.map((d): [string, string] => [d, name]))
);

/** "a.b.example.com" -> ["a.b.example.com", "b.example.com", "example.com"]. */
function candidates(domain: string | null | undefined): string[] {
  const parts = String(domain || '')
    .toLowerCase()
    .split('.');
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join('.'));
  return out.length ? out : [String(domain || '').toLowerCase()];
}

/** The category of a domain. */
export function categoryOf(
  domain: string | null | undefined,
  overrides: CategoryOverrides = {}
): string {
  const tries = candidates(domain);
  for (const d of tries) if (overrides[d]) return overrides[d];
  for (const d of tries) if (BUILTIN_BY_DOMAIN.has(d)) return BUILTIN_BY_DOMAIN.get(d)!;
  return UNCATEGORIZED;
}

/** Every category that can be picked: defaults, custom ones, and any in use. */
export function categoryList(settings: CategorySettings = {}): string[] {
  const names = [...DEFAULT_CATEGORIES];
  const add = (name: string) => {
    if (name && name !== UNCATEGORIZED && !names.includes(name)) names.push(name);
  };
  (settings.customCategories || []).forEach(add);
  Object.values(settings.categories || {}).forEach(add);
  return names;
}

/** Tidy a name typed by the user; '' when it is not usable. */
export function cleanCategoryName(raw: string | null | undefined): string {
  const name = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  if (!name || name.toLowerCase() === UNCATEGORIZED.toLowerCase()) return '';
  return name;
}

/**
 * Does a row match the search box? Matches the domain, its category, or any
 * of its page paths, case-insensitively. Every word must match something.
 */
export function matchesSearch(
  query: string | null | undefined,
  { domain, category, paths = [] }: SearchTarget
): boolean {
  const words = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return true;
  const haystack = [domain, category, ...paths].join(' ').toLowerCase();
  return words.every((w) => haystack.includes(w));
}

/** Total seconds per category, biggest first. */
export function totalsByCategory(
  rows: readonly { category: string; seconds: number }[]
): { name: string; seconds: number }[] {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.category, (totals.get(r.category) || 0) + r.seconds);
  return [...totals.entries()]
    .map(([name, seconds]) => ({ name, seconds }))
    .sort((a, b) => b.seconds - a.seconds);
}
