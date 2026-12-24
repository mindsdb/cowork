/*
 * Inlines an HTML file's relative assets so it renders from `srcdoc`, where the
 * page's own requests can't carry the Bearer token.
 *
 * Covers <link rel="stylesheet">, <script src> (a page's `data/*.js` loader
 * included), <img src>, `srcset` on <img> and a <picture>'s <source>, and
 * `url(...)` in the inlined CSS, in <style> blocks and in `style` attributes
 * (ENG-5509: a page whose images, styles, scripts and data are files beside
 * it). Known limitations, which only an authenticated iframe `src` would fix:
 *   - files the page loads at runtime (`fetch`, `import()`, CSS `@import`),
 *     and the `import`s of an inlined module script;
 *   - external scripts and images the app's CSP blocks, since `srcdoc`
 *     inherits it.
 *
 * Nothing is read above the file's own folder, and refs with a scheme, a
 * leading `/` or `//` stay as written: only the artifact's own files are
 * ever put into the frame. The frame itself stays sandboxed without
 * allow-same-origin (its callers), so nothing here is served from the app's
 * origin.
 *
 * `originals` (optional) is filled with each data: URL put into the page's
 * own markup, tagged with an inert fragment unique to its ref, and the text
 * that puts that ref back, so a canvas edit saves the ref rather than the
 * copy (restoreInlinedRefs).
 */

import {
  DRAFT_FRAGMENT_GUARD_SCRIPT,
  decodePathSegment,
  draftDirectoryUrl,
  injectDraftBaseHref,
} from '../components/artifact/artifactPreviewUtils';
import { fetchAuthenticatedResponse } from './authenticatedResource';

// Big enough for a report's images, small enough to keep `srcdoc` sane.
const ASSET_MAX_BYTES = 5 * 1024 * 1024;
// Everything inlined, counting each copy of a repeated asset; past it, the
// rest stays un-inlined rather than freezing the tab.
const INLINE_TOTAL_MAX_CHARS = 50 * 1024 * 1024;
// Fetches in flight at once, so the budget is seen before most downloads start.
const MAX_PARALLEL_READS = 6;
// A stalled asset is given up on, so it can't hold the whole preview back.
const READ_TIMEOUT_MS = 30 * 1000;

// Not `@import url(...)`: the inherited CSP blocks a `data:` stylesheet anyway.
// A ref is quoted ("…" or '…') or bare, and at most 2048 characters long. A
// bare ref can't hold `(`, a quote, whitespace or `\`, so a run of
// `url(url(url(…` with no `)` fails at once at each start instead of
// scanning to the end of the text: that was quadratic, and a page's own
// <style> blocks and style attributes now go through here.
const CSS_URL = /(?<!@import\s*)url\(\s*(?:"([^"\\\n]{0,2048})"|'([^'\\\n]{0,2048})'|([^'"()\s\\]{1,2048}))\s*\)/gi;
// The ref and the quote it was written with, from a CSS_URL match.
const cssUrlParts = (match) => {
  if (match[1] !== undefined) return { quote: '"', ref: match[1] };
  if (match[2] !== undefined) return { quote: "'", ref: match[2] };
  return { quote: '', ref: match[3] };
};
// CSS longer than this keeps its url()s as written.
const CSS_SCAN_MAX_CHARS = 2 * 1024 * 1024;

// Anything with a scheme, protocol-relative, rooted (`/` or `\`), a fragment
// or only a query is left alone; empty and query-only refs would name the
// page itself.
const isRelative = (ref) => !!ref?.trim() && !/^([a-z][a-z0-9+.-]*:|\/|\\|#|\?)/i.test(ref.trim());

// What marks a data: URL the inliner put into a page's own markup, so a
// canvas edit can put back exactly the ref it replaced (restoreInlinedRefs).
// A fragment is inert on a data: URL: it is dropped before the bytes are
// read.
const INLINE_TAG = 'cowork-inline-';
const TAGGED_DATA_URL = /data:[^\s"'()<>#]*#cowork-inline-[a-z0-9]+-\d+/g;
const escapeAttribute = (text) => text
  .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// `ref` resolved against `fromPath`, as a project-relative path. The base is
// encoded so a `#`, `?` or `%` in a folder or file name stays part of the path.
// Refs resolve under a placeholder root, so one that climbs above the root
// (`../theme.css` from a file at the root) shows up instead of being clamped
// onto a different file at the root, and is refused.
const ROOT = '__inline_root__';
const resolvePath = (ref, fromPath) => {
  const base = `file:///${ROOT}/${fromPath.split('/').map(encodeURIComponent).join('/')}`;
  const { pathname } = new URL(ref.trim(), base);
  if (!pathname.startsWith(`/${ROOT}/`)) throw new Error(`${ref} climbs above the preview's root`);
  return pathname.slice(ROOT.length + 2).split('/').map(decodePathSegment).join('/');
};

const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

// The chat workspace a project path sits in, or null for a shared file; the
// same split cowork-server's preview mount makes.
const workspaceOf = (path) => (path.startsWith('conversations/') ? path.split('/')[1] : null);

/**
 * A `srcset` value's candidates, `{ url, descriptor }`, as the HTML parser
 * splits them: a URL runs to the next whitespace (so a data: URL's commas
 * stay inside it), a trailing comma ends it, and its descriptors run to the
 * next comma.
 * @param {string} value
 * @returns {{ url: string, descriptor: string }[]}
 */
export function parseSrcset(value) {
  const s = String(value || '');
  const out = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i])) i += 1;
    if (i >= s.length) break;
    const start = i;
    while (i < s.length && !/\s/.test(s[i])) i += 1;
    let url = s.slice(start, i);
    let descriptor = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      const from = i;
      while (i < s.length && s[i] !== ',') i += 1;
      descriptor = s.slice(from, i).trim();
      i += 1;
    }
    if (url) out.push({ url, descriptor });
  }
  return out;
}

const serializeSrcset = (candidates) => candidates
  .map(({ url, descriptor }) => (descriptor ? `${url} ${descriptor}` : url))
  .join(', ');

/**
 * Markup read back from a frame built by inlineHtmlAssets (the visual
 * editor's edited element), with each data: URL the inliner put in turned
 * back into the ref the page wrote, so a Live edit saves `assets/logo.png`,
 * never the copy. Like restoreOnlineImageUrls (onlineImageProxy.js), but
 * keyed by the one document's own map.
 *
 * Only a data: URL the inliner tagged is put back: each one carries a
 * fragment unique to its ref and to this run, so two files with the same
 * bytes go back to their own names, and a data: URL the author wrote stays
 * as written. The map's values are already escaped for where the ref was
 * (an attribute, or the raw text of a <style> block). One linear pass.
 * @param {string} html anything else comes back as it is
 * @param {Map<string, string> | null | undefined} originals tagged data: URL
 *   → the text to write back
 * @returns {string}
 */
export function restoreInlinedRefs(html, originals) {
  if (typeof html !== 'string' || !originals?.size || !html.includes(INLINE_TAG)) return html;
  return html.replace(TAGGED_DATA_URL, (url) => (originals.has(url) ? originals.get(url) : url));
}

/**
 * @param {string} html the file's markup
 * @param {string} filePath its project-relative path, to resolve refs against
 * @param {(path: string, signal: AbortSignal) => Promise<Response>} fetchFile
 *   reads a file, its body unread
 * @param {{
 *   baseUrl?: string,
 *   maxInlineChars?: number,
 *   signal?: AbortSignal,
 *   chatWorkspaces?: boolean,
 *   originals?: Map<string, string>,
 * }} [options]
 *   `baseUrl` is the file's absolute URL or its folder's (ending in `/`), to
 *   base anything left un-inlined on that folder; `signal` stops reads that
 *   haven't started;
 *   `chatWorkspaces: false` drops a project's `conversations/<id>/` rule,
 *   which means nothing in an artifact's folder; `originals` is filled with
 *   tagged data: URL → the text that puts back the ref it replaced
 * @returns {Promise<string>} the markup with what could be inlined, inlined
 */
export async function inlineHtmlAssets(
  html,
  filePath,
  fetchFile,
  { baseUrl, maxInlineChars = INLINE_TOTAL_MAX_CHARS, signal, chatWorkspaces = true, originals } = {},
) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // The iframe runs scripts, so <noscript> content never shows; don't fetch it.
  for (const el of doc.querySelectorAll('noscript')) el.remove();
  // The page's own <style> blocks, before linked stylesheets become <style>
  // too: those are inlined relative to their own file, these to the page.
  const pageStyles = [...doc.querySelectorAll('style')];
  // With `originals`, each data: URL put into the page's own markup carries
  // a fragment unique to its ref and where it was written ('attribute', or
  // 'text' for a <style> block's raw text), and the map gets the text that
  // puts the ref back there. Without it, the page gets the plain copy.
  const runId = originals ? Math.random().toString(36).slice(2, 10) || 'x' : '';
  const tags = new Map();
  const tagged = (dataUrl, ref, context) => {
    if (!originals) return dataUrl;
    const key = `${context}\n${ref}`;
    if (!tags.has(key)) tags.set(key, `#${INLINE_TAG}${runId}-${tags.size}`);
    const url = dataUrl + tags.get(key);
    originals.set(url, context === 'attribute' ? escapeAttribute(ref) : ref);
    return url;
  };

  // The page's author may not be the viewer, and whatever is inlined, its
  // scripts can read. So, like the desktop preview mount, read only under the
  // file's own folder, and no chat workspace but the one the file sits in.
  // A `.` or `..` left after decoding (from `%2F..`) would only resolve once
  // the URL is fetched, after this check, so it is refused outright.
  const dir = filePath.slice(0, filePath.lastIndexOf('/') + 1);
  const mayRead = (path) => path.startsWith(dir)
    && !path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')
    && (!chatWorkspaces || workspaceOf(path) === null || workspaceOf(path) === workspaceOf(filePath));

  let budget = maxInlineChars;
  const spend = (text) => {
    if (text.length > budget) throw new Error('Inline budget spent');
    budget -= text.length;
    return text;
  };

  // The budget is charged once an asset is inlined, so the reads in flight can
  // overshoot it by up to MAX_PARALLEL_READS assets.
  let active = 0;
  const waiting = [];
  // A finished read hands its slot straight to the next waiting one, so a new
  // caller can't take it in between.
  const withSlot = async (task) => {
    if (active < MAX_PARALLEL_READS) active += 1;
    else await new Promise((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };

  // An asset that fails or is too big is left as it was; the page loses only it.
  // Each path is read once, however many tags use it.
  const reads = new Map();
  const read = (path) => {
    if (!reads.has(path)) {
      reads.set(path, withSlot(async () => {
        if (!mayRead(path)) throw new Error(`${path} is outside the preview's folder`);
        if (signal?.aborted) throw new Error('Preview closed');
        if (budget <= 0) throw new Error('Inline budget spent');
        const tooLarge = new Error(`${path} is too large to inline`);
        const timeout = AbortSignal.timeout(READ_TIMEOUT_MS);
        // AbortSignal.any is Safari 17.4+ and Firefox 124+. Older ones keep the
        // timeout; the caller's abort then stops only reads not yet started.
        const readSignal = signal && typeof AbortSignal.any === 'function'
          ? AbortSignal.any([timeout, signal])
          : timeout;
        const response = await fetchFile(path, readSignal);
        // Refuse on the header, before the body downloads, as readInlineText does.
        const length = Number(response.headers?.get('Content-Length'));
        if (length > ASSET_MAX_BYTES || length > budget) {
          response.body?.cancel().catch(() => {});
          throw tooLarge;
        }
        const blob = await response.blob();
        if (blob.size > ASSET_MAX_BYTES) throw tooLarge;
        return blob;
      }));
    }
    return reads.get(path);
  };
  const dataUrls = new Map();
  const readDataUrl = (path) => {
    if (!dataUrls.has(path)) dataUrls.set(path, read(path).then(toDataUrl));
    return dataUrls.get(path);
  };

  // `context`: the CSS is the page's own, in a `style` attribute
  // ('attribute') or a <style> block ('text'), so each data: URL is tagged
  // for a canvas edit to put back. A linked stylesheet's CSS has none.
  const inlineCssUrls = async (css, cssPath, { context = '' } = {}) => {
    if (css.length > CSS_SCAN_MAX_CHARS) return css;
    const matches = [...css.matchAll(CSS_URL)];
    const refs = [...new Set(matches.map((m) => cssUrlParts(m).ref).filter(isRelative))];
    if (!refs.length) return css;
    const found = await Promise.allSettled(
      refs.map(async (ref) => [ref, await readDataUrl(resolvePath(ref, cssPath))]),
    );
    const inlined = new Map();
    for (const result of found) {
      if (result.status === 'fulfilled') {
        const [ref, dataUrl] = result.value;
        inlined.set(ref, context ? tagged(dataUrl, ref, context) : dataUrl);
      }
    }
    // Every copy counts: refuse before building a text the budget can't
    // hold (a <style> naming one large image a thousand times).
    let growth = 0;
    for (const match of matches) {
      growth += inlined.get(cssUrlParts(match).ref)?.length ?? 0;
      if (growth > budget) throw new Error('Inline budget spent');
    }
    // Replace inside each `url()` only, so `bg.png` can't rewrite `img/bg.png`.
    return css.replace(CSS_URL, (whole, ...groups) => {
      const { quote, ref } = cssUrlParts([whole, ...groups]);
      return inlined.has(ref) ? `url(${quote}${inlined.get(ref)}${quote})` : whole;
    });
  };

  // A `srcset` with every relative candidate inlined, or null when one of
  // them can't be (a browser could pick that one, and it would go un-authed).
  // Charged to the budget only once all of them are in.
  const inlineSrcset = async (value) => {
    const candidates = parseSrcset(value);
    const relative = candidates.filter((c) => isRelative(c.url));
    if (!relative.length) return null;
    const dataUrls = (await Promise.all(relative.map((c) => readDataUrl(resolvePath(c.url, filePath)))))
      .map((dataUrl, index) => tagged(dataUrl, relative[index].url, 'attribute'));
    spend(dataUrls.join(''));
    relative.forEach((c, index) => {
      c.url = dataUrls[index];
    });
    return serializeSrcset(candidates);
  };

  // An inline script ignores `defer`: run deferred classic scripts after the
  // body, in order, as defer would.
  for (const script of doc.querySelectorAll('script[src][defer]:not([type="module"])')) {
    script.removeAttribute('defer');
    doc.body.append(script);
  }

  let inlinedAny = false;
  // Stylesheets and scripts first, so images can't spend the budget the page's
  // styling and code need.
  const jobs = [];
  // Alternate stylesheets are off until the user picks one, so they stay links.
  for (const link of doc.querySelectorAll('link[rel~="stylesheet"][href]:not([rel~="alternate"])')) {
    const href = link.getAttribute('href');
    if (!isRelative(href)) continue;
    jobs.push((async () => {
      const path = resolvePath(href, filePath);
      const raw = await (await read(path)).text();
      // If its images don't fit the budget, the CSS still beats no styling.
      let css;
      try {
        css = spend(await inlineCssUrls(raw, path));
      } catch {
        css = spend(raw);
      }
      const style = doc.createElement('style');
      if (link.media) style.media = link.media;
      // A literal `</style` would end the element early.
      style.textContent = css.replace(/<\/(style)/gi, '<\\/$1');
      link.replaceWith(style);
      inlinedAny = true;
    })());
  }
  for (const script of doc.querySelectorAll('script[src]')) {
    const src = script.getAttribute('src');
    if (!isRelative(src)) continue;
    jobs.push((async () => {
      const js = spend(await (await read(resolvePath(src, filePath))).text());
      script.removeAttribute('src');
      // `</script` would end the element early, and `<!--` then `<script` would
      // stop the real end tag ending it. `\x21` is `!` in both strings and regexes.
      script.textContent = js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\x21--');
      inlinedAny = true;
    })());
  }
  await Promise.allSettled(jobs);

  const imageJobs = [];
  const inlinedSrc = new Set();
  const inlinedSrcset = new Set();
  for (const img of doc.querySelectorAll('img[src]')) {
    const src = img.getAttribute('src');
    if (!isRelative(src)) continue;
    imageJobs.push((async () => {
      const dataUrl = spend(tagged(await readDataUrl(resolvePath(src, filePath)), src, 'attribute'));
      img.setAttribute('src', dataUrl);
      inlinedSrc.add(img);
      inlinedAny = true;
    })());
  }
  for (const el of doc.querySelectorAll('img[srcset], picture > source[srcset]')) {
    imageJobs.push((async () => {
      const srcset = await inlineSrcset(el.getAttribute('srcset'));
      if (srcset === null) return;
      el.setAttribute('srcset', srcset);
      inlinedSrcset.add(el);
      inlinedAny = true;
    })());
  }
  // A <style> block's and a `style` attribute's url()s resolve against the page.
  for (const style of pageStyles) {
    imageJobs.push((async () => {
      const raw = style.textContent || '';
      const css = await inlineCssUrls(raw, filePath, { context: 'text' });
      if (css === raw) return;
      spend(css);
      style.textContent = css;
      inlinedAny = true;
    })());
  }
  for (const el of doc.querySelectorAll('[style]')) {
    const raw = el.getAttribute('style') || '';
    if (!/url\(/i.test(raw)) continue;
    imageJobs.push((async () => {
      const css = await inlineCssUrls(raw, filePath, { context: 'attribute' });
      if (css === raw) return;
      spend(css);
      el.setAttribute('style', css);
      inlinedAny = true;
    })());
  }
  await Promise.allSettled(imageJobs);
  // A browser prefers `srcset` and a <picture>'s sources over `src`, so one
  // still holding a relative entry (it would go un-authed) gives way to an
  // inlined `src`. Without one, it stays as written.
  for (const img of inlinedSrc) {
    if (img.hasAttribute('srcset') && !inlinedSrcset.has(img)) img.removeAttribute('srcset');
    for (const source of img.closest('picture')?.querySelectorAll('source') ?? []) {
      if (!inlinedSrcset.has(source)) source.remove();
    }
  }

  // Nothing inlined: hand back the page as it came, base and guard spliced in
  // as text, so the line numbers the preview's error reports carry still hold.
  // Re-serializing below drops whitespace and comments ahead of <head>.
  if (!inlinedAny) {
    return baseUrl
      ? injectDraftBaseHref(html, baseUrl, { hasBase: !!doc.querySelector('base[href]') })
      : html;
  }

  // Something inlined: line numbers shift past it whatever we do, so the base
  // and guard go in through the DOM, where text inside an inlined file can't
  // pass for a page's own <base>.
  const baseDir = baseUrl ? draftDirectoryUrl(baseUrl) : '';
  // Only a base with an href decides resolution; `<base target>` alone doesn't.
  if (baseDir && !doc.querySelector('base[href]')) {
    const base = doc.createElement('base');
    base.setAttribute('href', baseDir);
    const guard = doc.createElement('script');
    guard.textContent = DRAFT_FRAGMENT_GUARD_SCRIPT;
    doc.head.prepend(base, guard);
  }

  // Keep the original doctype: a legacy one keeps the page in quirks mode.
  const doctype = doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '';
  return `${doctype}${doc.documentElement.outerHTML}`;
}

// API origins known to serve a revision's files, for the page's lifetime.
const revisionRouteOrigins = new Set();

/** Forgets which servers serve revision files (for tests). */
export function clearRevisionRouteCache() {
  revisionRouteOrigins.clear();
}

const encodedPath = (path) => path.split('/').map(encodeURIComponent).join('/');

/*
 * Whether the server serves files at `rootUrl` (a revision's files route),
 * asked once per API origin with the page itself, which every revision
 * holds. Only a missing route (404/405) says no: then the draft's files are
 * what the server has, as before ENG-5509. Any other answer keeps the
 * revision's route, so a file absent from that revision stays absent rather
 * than showing today's copy.
 */
async function servesRevisionFiles(rootUrl, filePath, signal) {
  let origin = '';
  try {
    origin = new URL(rootUrl).origin;
  } catch { /* an odd URL: ask every time */ }
  if (origin && revisionRouteOrigins.has(origin)) return true;
  try {
    const response = await fetchAuthenticatedResponse(rootUrl + encodedPath(filePath), { signal });
    response.body?.cancel?.().catch(() => {});
  } catch (error) {
    if ([404, 405].includes(Number(error?.status))) return false;
    return true;
  }
  if (origin) revisionRouteOrigins.add(origin);
  return true;
}

/**
 * `inlineHtmlAssets` for a file whose folder is served by an API route at
 * `rootUrl` + its relative path (a project's `files-raw`, an artifact's
 * drafts, a saved revision's files), read with the viewer's token.
 *
 * `fallbackRootUrl`: `rootUrl` is a saved revision's files
 * (`.../revisions/{id}/files/`), and this is the current draft's folder. The
 * draft's files are read instead only when the server has no revision files
 * route at all (servesRevisionFiles), which is what an older server can
 * show (ENG-5509). A file missing from the revision is never filled in from
 * today's draft. Every path is checked by inlineHtmlAssets before it is
 * asked for.
 *
 * `baseUrl`: what to base the page on instead of its place under `rootUrl`.
 * It is already a folder URL; '' puts no `<base>` in at all.
 * @param {string} html the file's markup
 * @param {{
 *   rootUrl: string,
 *   fallbackRootUrl?: string,
 *   filePath: string,
 *   signal?: AbortSignal,
 *   chatWorkspaces?: boolean,
 *   originals?: Map<string, string>,
 *   baseUrl?: string,
 * }} options
 */
export async function inlineHtmlFromApi(html, {
  rootUrl, fallbackRootUrl, filePath, signal, chatWorkspaces, originals, baseUrl,
}) {
  const root = fallbackRootUrl && !(await servesRevisionFiles(rootUrl, filePath, signal))
    ? fallbackRootUrl
    : rootUrl;
  const urlFor = (path) => root + encodedPath(path);
  const fetchFile = (path, readSignal) => fetchAuthenticatedResponse(urlFor(path), { signal: readSignal });
  return inlineHtmlAssets(html, filePath, fetchFile, {
    baseUrl: typeof baseUrl === 'string' ? baseUrl : urlFor(filePath),
    signal,
    chatWorkspaces,
    originals,
  });
}
