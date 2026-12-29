/* The web search a turn's answer rests on (ENG-6076).

   cowork-server sends one `response.web_sources` event once it has routed the
   turn and the search has returned, and replays it with the turn's other saved
   events:

     query      what was searched
     search_ms  how long the search took
     route      'direct' (a grounded direct answer) or 'agent' (the agent took
                the turn, and the results are what it has found so far)
     sources    [{ n, url, site, title, quote, published_date }], where `n` is
                the number the answer cites as [n]

   A server that predates the event, or a turn without a search, sends none,
   and nothing about the turn changes. */

export type WebSource = {
  n: number;
  url: string;
  site: string;
  title: string;
  quote: string;
  publishedDate: string | null;
};

export type WebSources = {
  query: string;
  searchMs: number | null;
  route: 'direct' | 'agent';
  sources: WebSource[];
};

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The page's host without `www.`, or '' when the URL doesn't parse. */
function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/** Only an http(s) page can be opened from a card. */
function isWebUrl(url: string) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** The event's sources, or null when it carries none that can be shown. */
export function parseWebSources(event: unknown): WebSources | null {
  const { query, search_ms: searchMs, route, sources } = (event || {}) as Record<string, unknown>;
  if (!Array.isArray(sources)) return null;
  const seen = new Set<number>();
  const parsed: WebSource[] = [];
  for (const raw of sources) {
    const s = (raw || {}) as Record<string, unknown>;
    const n = typeof s.n === 'number' && Number.isInteger(s.n) && s.n > 0 ? s.n : null;
    const url = text(s.url);
    if (n == null || seen.has(n) || !isWebUrl(url)) continue;
    seen.add(n);
    parsed.push({
      n,
      url,
      site: text(s.site) || hostOf(url),
      title: text(s.title),
      quote: text(s.quote),
      publishedDate: text(s.published_date) || null,
    });
  }
  if (parsed.length === 0) return null;
  parsed.sort((a, b) => a.n - b.n);
  return {
    query: text(query),
    searchMs: typeof searchMs === 'number' && Number.isFinite(searchMs) && searchMs >= 0 ? searchMs : null,
    route: route === 'agent' ? 'agent' : 'direct',
    sources: parsed,
  };
}

/** A citation as the answer writes it: `[3]`. */
export const CITATION_PATTERN = /\[(\d{1,3})\]/g;

/** The source numbers the answer has cited so far, in order of n. A number
 *  with no source is not a citation. */
export function citedSourceNumbers(answer: string | null | undefined, webSources: WebSources | null | undefined): number[] {
  if (!answer || !webSources) return [];
  const known = new Set(webSources.sources.map((s) => s.n));
  const cited = new Set<number>();
  for (const m of answer.matchAll(CITATION_PATTERN)) {
    const n = Number(m[1]);
    if (known.has(n)) cited.add(n);
  }
  return [...cited].sort((a, b) => a - b);
}

/** The site's own icon at /favicon.ico, or null for a URL that isn't a web page. */
export function faviconUrl(url: string): string | null {
  if (!isWebUrl(url)) return null;
  return `${new URL(url).origin}/favicon.ico`;
}
