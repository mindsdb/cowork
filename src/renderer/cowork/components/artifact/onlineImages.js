/*
 * Online images in an HTML artifact (ENG-5493): finding the https images a
 * page names, and rewriting those references in the page's text.
 *
 * A page the app shows from `srcdoc` inherits the shell's CSP, whose img-src
 * allows data: and blob: but not other sites, so `<img src="https://…">`
 * shows broken there. onlineImageProxy.js fetches each image through the
 * server's image proxy and these functions put the result into the frame's
 * copy of the page. Nothing here touches what is saved.
 *
 * Works on the text, not on a parsed DOM: a page that comes back unchanged
 * keeps every byte (the preview's error reports carry line numbers), and the
 * frame copy changes only inside the attributes and `url()`s it rewrites.
 * Read, in any tag:
 *   - <img src>, <img srcset>, <source srcset> (a <picture>'s), <video poster>
 *   - <image href> / <image xlink:href> (inline SVG)
 *   - `url(https://…)` inside <style> blocks and style="" attributes
 * Only absolute https:// URLs: data:, blob:, http: and relative refs stay.
 */

// Enough for a long deck of logos and photos; past it the rest stay blocked
// rather than holding the preview back.
export const MAX_ONLINE_IMAGES = 40;

// Any start tag; its attributes may hold a quoted `>`.
const TAG = /<([a-z][a-z0-9-]*)(\s(?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /(\s)([a-z][a-z0-9:_-]*)(\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
const STYLE_BLOCK = /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi;
const CSS_URL = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;

// Which attribute of which tag names an image, and how it's written. A
// style="" attribute, on any tag, is read in a pass of its own.
const IMAGE_ATTRIBUTES = {
  img: { src: 'url', srcset: 'srcset' },
  source: { srcset: 'srcset' },
  image: { href: 'url', 'xlink:href': 'url' },
  video: { poster: 'url' },
};

const ENTITY = /&(#x[0-9a-f]+|#[0-9]+|amp|quot|apos|lt|gt);?/gi;
const NAMED = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };

function decodeEntities(value) {
  return value.replace(ENTITY, (whole, name) => {
    const lower = name.toLowerCase();
    if (lower.startsWith('#x')) return String.fromCodePoint(parseInt(lower.slice(2), 16) || 0xfffd);
    if (lower.startsWith('#')) return String.fromCodePoint(parseInt(lower.slice(1), 10) || 0xfffd);
    return NAMED[lower] ?? whole;
  });
}

function encodeAttribute(value, quote) {
  const out = value.replace(/&/g, '&amp;');
  if (quote === '"') return out.replace(/"/g, '&quot;');
  if (quote === "'") return out.replace(/'/g, '&#39;');
  return out.replace(/[\s"'=<>`]/g, (c) => `&#${c.codePointAt(0)};`);
}

/** The URL as written, when it is an absolute https URL worth fetching; else ''. */
export function onlineImageUrl(raw) {
  const value = String(raw ?? '').trim();
  if (!/^https:\/\//i.test(value)) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname ? value : '';
  } catch {
    return '';
  }
}

/** A srcset's candidates, `{ url, descriptor }`, as the HTML spec splits them. */
export function parseSrcset(value) {
  const candidates = [];
  const text = String(value ?? '');
  let pos = 0;
  while (pos < text.length) {
    while (pos < text.length && /[\s,]/.test(text[pos])) pos += 1;
    if (pos >= text.length) break;
    let end = pos;
    while (end < text.length && !/\s/.test(text[end])) end += 1;
    let url = text.slice(pos, end);
    pos = end;
    let descriptor = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      const comma = text.indexOf(',', pos);
      const stop = comma === -1 ? text.length : comma;
      descriptor = text.slice(pos, stop).trim();
      pos = stop + 1;
    }
    if (url) candidates.push({ url, descriptor });
  }
  return candidates;
}

// Calls `visit(url)` for each reference, and puts back what it returns: a
// string replaces the reference, anything else leaves it. One walk serves
// both finding and rewriting, so the two can't disagree on what a reference is.
function mapCssUrls(css, visit) {
  return css.replace(CSS_URL, (whole, quote, ref) => {
    const url = onlineImageUrl(ref);
    const next = url ? visit(url) : undefined;
    return typeof next === 'string' ? `url(${quote}${next}${quote})` : whole;
  });
}

function mapAttribute(kind, value, visit) {
  if (kind === 'css') return mapCssUrls(value, visit);
  if (kind === 'url') {
    const url = onlineImageUrl(value);
    const next = url ? visit(url) : undefined;
    return typeof next === 'string' ? next : value;
  }
  // kind === 'srcset'
  let changed = false;
  const candidates = parseSrcset(value).map(({ url, descriptor }) => {
    const online = onlineImageUrl(url);
    const next = online ? visit(online) : undefined;
    if (typeof next !== 'string') return { url, descriptor };
    changed = true;
    return { url: next, descriptor };
  });
  if (!changed) return value;
  return candidates.map(({ url, descriptor }) => (descriptor ? `${url} ${descriptor}` : url)).join(', ');
}

function walk(html, visit) {
  const text = String(html ?? '');
  const withTags = text.replace(TAG, (whole, name, rest) => {
    const known = IMAGE_ATTRIBUTES[name.toLowerCase()];
    if (!known && !/\sstyle\s*=/i.test(rest)) return whole;
    const attrs = rest.replace(ATTRIBUTE, (attr, space, rawName, equals, quoted, dq, sq, bare) => {
      const attrName = rawName.toLowerCase();
      const kind = attrName === 'style' ? 'css' : known?.[attrName];
      if (!kind) return attr;
      const decoded = decodeEntities(dq ?? sq ?? bare ?? '');
      const next = mapAttribute(kind, decoded, visit);
      if (next === decoded) return attr;
      const quote = dq != null ? '"' : sq != null ? "'" : '';
      return `${space}${rawName}${equals}${quote}${encodeAttribute(next, quote)}${quote}`;
    });
    return attrs === rest ? whole : `<${name}${attrs}>`;
  });
  return withTags.replace(STYLE_BLOCK, (whole, open, css, close) => {
    const next = mapCssUrls(css, visit);
    return next === css ? whole : `${open}${next}${close}`;
  });
}

/**
 * The https image URLs a page names, as written, in order, each once, at
 * most `max` of them.
 * @param {string} html
 * @param {{ max?: number }} [options]
 * @returns {string[]}
 */
export function findOnlineImageUrls(html, { max = MAX_ONLINE_IMAGES } = {}) {
  if (!/https:/i.test(String(html ?? ''))) return [];
  const found = new Set();
  walk(html, (url) => {
    if (found.size < max) found.add(url);
    return undefined;
  });
  return [...found];
}

/**
 * The page with each reference whose URL `replacements` maps rewritten to
 * the mapped value. Anything not in the map is left exactly as written.
 * @param {string} html
 * @param {Map<string, string>} replacements URL as written → new URL
 * @returns {string}
 */
export function rewriteOnlineImageUrls(html, replacements) {
  if (!replacements?.size) return html;
  return walk(html, (url) => replacements.get(url));
}
