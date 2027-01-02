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
  /** The same object across a turn's sources events (the server sends the
   *  event again once the icons arrive): what the panel keeps the person's
   *  choices under, so a resend changes nothing they did. Set by the reducer. */
  turnKey?: object;
};

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Text without its HTML tags. Removing one tag can join the text around it
 *  into another (`<<b>script>`), so it repeats until no tag is left. */
function stripTags(value: string): string {
  let out = value;
  let previous: string;
  do {
    previous = out;
    out = out.replace(/<\/?[a-z][^>]*>/gi, '');
  } while (out !== previous);
  return out;
}

/**
 * A quote or title as plain text: a page's snippet can carry its markdown
 * (`## Heading`, `**bold**`, `[link](url)`, list markers, code ticks). The
 * server strips it too; this keeps the cards plain whatever it sends. Never
 * rendered as markdown.
 */
export function plainText(value: unknown): string {
  let out = text(value);
  if (!out) return '';
  out = out
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images → alt text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'); // links → their text
  out = stripTags(out)
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '') // headings
    .replace(/^[ \t]*>[ \t]?/gm, '') // block quotes
    .replace(/^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+/gm, '') // list markers
    .replace(/`{1,3}([^`]*)`{1,3}/g, '$1') // code ticks
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2') // bold
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\w)/g, '$1$2') // *em*
    .replace(/(^|[^\w_])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1$2') // _em_
    .replace(/~~([^~]+)~~/g, '$1'); // strikethrough
  return out.replace(/\s+/g, ' ').trim();
}

/* An icon the server read off the site: a base64 data:image URI, nothing else. */
const ICON_PATTERN = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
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

/** An event's sources that can be shown, in order of n. */
function readSources(sources: unknown): WebSource[] {
  if (!Array.isArray(sources)) return [];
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
      title: plainText(s.title),
      quote: plainText(s.quote),
      publishedDate: text(s.published_date) || null,
      icon: iconOf(s.icon),
    });
  }
  return parsed.sort((a, b) => a.n - b.n);
}

/** The pre-search event's sources, or null when it carries none that can be
 *  shown. An agent step's update (`origin: "agent_step"`) is not one. */
export function parseWebSources(event: unknown): WebSources | null {
  const { query, search_ms: searchMs, route, sources } = (event || {}) as Record<string, unknown>;
  const parsed = readSources(sources);
  if (parsed.length === 0) return null;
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

// ── Sources an agent's steps found (CONTRACT 5b) ─────────────────────────
// While the agent works, cowork-server sends more `response.web_sources`
// events with `origin: "agent_step"`: the sources one step found (numbered
// turn-wide, a URL seen before keeps its n), the step's `tool_use_id` (null:
// the latest running step), and the URLs the model's text cited.

export type StepSourcesUpdate = {
  toolUseId: string | null;
  query: string;
  sources: WebSource[];
  citedUrls: string[];
};

/** All the sources the turn's steps found, which step found which, and the
 *  URLs the agent cited. `byKey` maps `tool:<tool_use_id>`, or `step:<id>`
 *  for an update that named no tool, to source numbers. */
export type StepSources = {
  sources: WebSource[];
  citedUrls: string[];
  byKey: Record<string, number[]>;
};

export function isStepSourcesEvent(event: unknown): boolean {
  return (event as Record<string, unknown> | null)?.origin === 'agent_step';
}

/** One agent step's update, or null when it carries nothing to show or count. */
export function parseStepSources(event: unknown): StepSourcesUpdate | null {
  const e = (event || {}) as Record<string, unknown>;
  const sources = readSources(e.sources);
  const citedUrls = Array.isArray(e.cited_urls) ? e.cited_urls.map(text).filter(isWebUrl) : [];
  if (sources.length === 0 && citedUrls.length === 0) return null;
  return { toolUseId: text(e.tool_use_id) || null, query: text(e.query), sources, citedUrls };
}

/** The turn's step sources with an update added under `key`. A number the
 *  turn already has keeps its first source; the step still lists it. */
export function addStepSources(current: StepSources | null, update: StepSourcesUpdate, key: string): StepSources {
  const base = current || { sources: [], citedUrls: [], byKey: {} };
  const known = new Set(base.sources.map((src) => src.n));
  const added = update.sources.filter((src) => !known.has(src.n));
  const ns = update.sources.map((src) => src.n);
  const prior = base.byKey[key] || [];
  return {
    sources: added.length ? [...base.sources, ...added].sort((a, b) => a.n - b.n) : base.sources,
    citedUrls: [...new Set([...base.citedUrls, ...update.citedUrls])],
    byKey: ns.length ? { ...base.byKey, [key]: [...new Set([...prior, ...ns])] } : base.byKey,
  };
}

/** The sources a step found: by its tool call id, or by its own id. */
export function sourcesForStep(stepSources: StepSources | null | undefined, step: { id?: string; _toolUseId?: string | null; _scratchpadTabId?: string | null } | null | undefined): WebSource[] {
  if (!stepSources || !step) return [];
  const ns = new Set([
    ...(step._toolUseId ? stepSources.byKey[`tool:${step._toolUseId}`] || [] : []),
    ...(step.id ? stepSources.byKey[`step:${step.id}`] || [] : []),
  ]);
  return ns.size ? stepSources.sources.filter((src) => ns.has(src.n)) : [];
}

/** Every source of the turn: the pre-search's and its steps', once each, by n. */
export function allTurnSources(webSources: WebSources | null | undefined, stepSources: StepSources | null | undefined): WebSource[] {
  const byN = new Map<number, WebSource>();
  for (const src of webSources?.sources || []) byN.set(src.n, src);
  for (const src of stepSources?.sources || []) if (!byN.has(src.n)) byN.set(src.n, src);
  return [...byN.values()].sort((a, b) => a.n - b.n);
}

/** A URL reduced for comparison: no hash, no trailing slash, host lower-case
 *  without www. */
function urlKey(url: string): { full: string; host: string } | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    return { full: `${host}${path}${u.search}`, host };
  } catch {
    return null;
  }
}

/* A markdown link's target, or a bare http(s) URL, in the answer. */
const LINK_PATTERN = /\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s<>()\]"']+)/g;

/** The URLs the answer links to. */
function linkedUrls(answer: string): string[] {
  const out: string[] = [];
  for (const m of answer.matchAll(LINK_PATTERN)) out.push((m[1] || m[2]).replace(/[.,;:!?]+$/, ''));
  return out;
}

/** Whether the turn cites with [n] chips (a grounded direct answer), so a
 *  source is known by its n. An agent turn has no chips. */
export function citesWithChips(webSources: WebSources | null | undefined, stepSources: StepSources | null | undefined): boolean {
  return !stepSources && citesInline(webSources);
}

/**
 * The source numbers the answer cited. A grounded direct answer cites with
 * [n] chips (in order of n). An agent turn cites a source when a step's
 * update said its text cited the URL, or the final answer links to the page
 * or its site; the set is in order of first citation (the updates' citations
 * as they came, then the answer's links as it reads).
 */
export function citedTurnSources(
  answer: string | null | undefined,
  webSources: WebSources | null | undefined,
  stepSources: StepSources | null | undefined,
): Set<number> {
  if (citesWithChips(webSources, stepSources)) return new Set(citedSourceNumbers(answer, webSources));
  const sources = allTurnSources(webSources, stepSources);
  const keys = (list: string[]) => list.map(urlKey).filter((k): k is { full: string; host: string } => k !== null);
  // The model's own citations name pages; a link in the answer may name the site.
  const named = keys(stepSources?.citedUrls || []);
  const linked = keys(linkedUrls(answer || ''));
  const keyed = sources.map((src) => ({ n: src.n, key: urlKey(src.url) }));
  const cited = new Set<number>();
  for (const { full } of named) {
    for (const src of keyed) if (src.key?.full === full) cited.add(src.n);
  }
  for (const { full, host } of linked) {
    for (const src of keyed) if (src.key?.full === full) cited.add(src.n);
    for (const src of keyed) if (src.key?.host === host) cited.add(src.n);
  }
  return cited;
}
