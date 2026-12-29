/* The web search a turn's answer rests on (ENG-6076).

   cowork-server sends one `response.web_sources` event once it has routed the
   turn and the search has returned, and replays it with the turn's other saved
   events:

     query      what was searched
     search_ms  how long the search took
     route      'direct' (a grounded direct answer) or 'agent' (the agent took
                the turn, and the results are what it has found so far)
     sources    [{ n, url, site, title, quote, published_date, icon? }],
                where `n` is the number the answer cites as [n], and `icon`
                is the site's icon as a data:image URI (the app's CSP loads
                no remote image, so the server sends the bytes)

   A server that predates the event, or a turn without a search, sends none,
   and nothing about the turn changes. */

export type WebSource = {
  n: number;
  url: string;
  site: string;
  title: string;
  quote: string;
  publishedDate: string | null;
  /** The site's icon as a data:image URI, or null: the card shows a globe. */
  icon: string | null;
};

export type WebSources = {
  query: string;
  searchMs: number | null;
  route: 'direct' | 'agent';
  sources: WebSource[];
};

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/* An icon the server read off the site: a base64 data:image URI, nothing else. */
const ICON_PATTERN = /^data:image\/(?:png|gif|jpeg|webp|avif|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
const iconOf = (value: unknown) => {
  const icon = text(value);
  return ICON_PATTERN.test(icon) ? icon : null;
};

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
      icon: iconOf(s.icon),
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

/** Whether the answer cites these sources as [n]. Only the grounded direct
 *  answer is told to; on an agent turn a [3] is whatever the agent wrote. */
export function citesInline(webSources: WebSources | null | undefined): webSources is WebSources {
  return webSources?.route === 'direct';
}

/** A citation as the answer writes it: `[3]`. */
export const CITATION_PATTERN = /\[(\d{1,3})\]/g;

/** The source numbers the answer has cited so far, in order of n. A number
 *  with no source is not a citation, and an agent turn cites none. */
export function citedSourceNumbers(answer: string | null | undefined, webSources: WebSources | null | undefined): number[] {
  if (!answer || !citesInline(webSources)) return [];
  const known = new Set(webSources.sources.map((s) => s.n));
  const cited = new Set<number>();
  for (const m of answer.matchAll(CITATION_PATTERN)) {
    const n = Number(m[1]);
    if (known.has(n)) cited.add(n);
  }
  return [...cited].sort((a, b) => a - b);
}
