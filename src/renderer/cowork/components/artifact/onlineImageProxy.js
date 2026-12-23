/*
 * Shows an HTML artifact's online images in the frames the app builds from
 * `srcdoc` (ENG-5493). Those frames inherit the shell's CSP, whose img-src
 * takes data: and blob: but no other site, so `<img src="https://…">` is
 * blocked there; the frame has no credential of its own either. So the shell
 * fetches each image through the server's image proxy
 * (GET /api/v1/assets/image?url=…, an ordinary authenticated route) and puts
 * it into the frame's copy of the page as a data: URL. The CSP is unchanged,
 * and what's saved is never touched.
 *
 * Why data: and not blob: (as draftImages.js / AttachmentThumbnail use for
 * the shell's own <img>): these frames are sandboxed without
 * allow-same-origin, so their origin is opaque, and an opaque origin can't be
 * relied on to read a blob: URL the shell's origin minted (Chromium
 * partitions blob URLs). data: needs no origin, no revoking, and is what
 * inlineHtmlAssets already does for a draft's own images in the same frames.
 *
 * Why wait before the first render instead of swapping in later: a frame's
 * document is its `srcdoc`, so handing it a rewritten page reloads it and
 * throws away the reader's scroll and slide. Every caller already waits for
 * an async step (the draft fetch, inlining) before it shows the frame, so the
 * images get a short, bounded wait on top (WAIT_MS) and whatever has not
 * arrived by then stays as written. The fetches keep going into a
 * session-wide cache, so the next open (or the next slide, or a rebuild of
 * the editor's canvas) has them at once.
 *
 * Desktop's own preview frame and org draft links navigate to the page
 * instead, and those pages' CSP has no img-src, so their images load as they
 * are and nothing here runs for them.
 */

import { host } from '../../../platform/host';
import { fetchAuthenticatedResponse } from '../../lib/authenticatedResource';
import { findOnlineImageUrls, rewriteOnlineImageUrls } from './onlineImages';

// The longest a preview's first render waits for its online images.
export const WAIT_MS = 1500;
// Past this one image is given up on, so a stalled host can't hold a slot.
const FETCH_TIMEOUT_MS = 15_000;
// Proxy requests in flight at once, across every preview.
const MAX_PARALLEL = 4;
// The proxy caps size too; this keeps an odd answer out of the srcdoc.
const MAX_BYTES = 8 * 1024 * 1024;
// Images kept for the session, oldest dropped first.
const MAX_CACHED = 200;
// The proxy's refusals (not https, private address, not an image, too
// big): asking again gives the same answer, so they're kept as failures.
const LASTING_REFUSALS = new Set([400, 403, 404, 413, 415]);

/** url → Promise<string | null> (a data: URL, or null when it can't load) */
const cache = new Map();
/** data: URL → the URL it stands for, so an edit made in a canvas can be put back. */
const originals = new Map();

let active = 0;
const waiting = [];
async function withSlot(task) {
  if (active < MAX_PARALLEL) active += 1;
  else await new Promise((resolve) => waiting.push(resolve));
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  }
}

const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** The proxy's URL for an online image. */
export function imageProxyUrl(url) {
  return `${host.getApiOrigin()}/api/v1/assets/image?url=${encodeURIComponent(url)}`;
}

async function fetchThroughProxy(url) {
  const response = await fetchAuthenticatedResponse(imageProxyUrl(url), {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const length = Number(response.headers?.get('Content-Length'));
  if (length > MAX_BYTES) {
    response.body?.cancel().catch(() => {});
    throw Object.assign(new Error('Image too large'), { status: 413 });
  }
  const blob = await response.blob();
  if (blob.size > MAX_BYTES) throw Object.assign(new Error('Image too large'), { status: 413 });
  if (!String(blob.type || '').toLowerCase().startsWith('image/')) {
    throw Object.assign(new Error('Not an image'), { status: 415 });
  }
  return toDataUrl(blob);
}

/**
 * An online image as a data: URL, through the proxy; null when it can't
 * load. Asked for once per session: a refusal is kept, while a failure that
 * may pass (a timeout, a 502, the server restarting) is forgotten so the
 * next preview asks again. Never rejects.
 * @param {string} url
 * @returns {Promise<string | null>}
 */
export function proxiedImageDataUrl(url) {
  if (cache.has(url)) return cache.get(url);
  const request = withSlot(() => fetchThroughProxy(url)).then(
    (dataUrl) => {
      originals.set(dataUrl, url);
      while (originals.size > MAX_CACHED) originals.delete(originals.keys().next().value);
      return dataUrl;
    },
    (error) => {
      if (!LASTING_REFUSALS.has(Number(error?.status))) cache.delete(url);
      return null;
    },
  );
  cache.set(url, request);
  while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value);
  return request;
}

/** Forgets every cached image (for tests). */
export function clearOnlineImageCache() {
  cache.clear();
  originals.clear();
}

/**
 * The page with each online image that loads within `waitMs` swapped for its
 * data: URL; the rest stay as written. Resolves to `html` itself when there
 * is nothing to change. Never rejects.
 * @param {string} html
 * @param {{ waitMs?: number, signal?: AbortSignal, load?: (url: string) => Promise<string | null> }} [options]
 *   `signal` stops the wait (not the fetches, which other previews share)
 * @returns {Promise<string>}
 */
export async function withOnlineImages(html, { waitMs = WAIT_MS, signal, load = proxiedImageDataUrl } = {}) {
  let urls;
  try {
    urls = findOnlineImageUrls(html);
  } catch {
    return html;
  }
  if (!urls.length || signal?.aborted) return html;
  const loaded = new Map();
  const all = Promise.all(urls.map((url) => Promise.resolve()
    .then(() => load(url))
    .then((dataUrl) => { if (dataUrl) loaded.set(url, dataUrl); }, () => {})));
  let timer;
  let onAbort;
  await Promise.race([
    all,
    new Promise((resolve) => { timer = setTimeout(resolve, waitMs); }),
    new Promise((resolve) => {
      onAbort = resolve;
      signal?.addEventListener('abort', resolve, { once: true });
    }),
  ]);
  clearTimeout(timer);
  signal?.removeEventListener('abort', onAbort);
  if (!loaded.size) return html;
  return rewriteOnlineImageUrls(html, new Map(loaded));
}

/**
 * Markup read back from a canvas (the visual editor's edited element) with
 * each image this module put in turned back into the URL the page wrote, so
 * an edit saves `https://…`, never the data: copy. `html` is markup, so the
 * URL goes back attribute-escaped.
 * @param {string} html anything else comes back as it is
 * @returns {string}
 */
export function restoreOnlineImageUrls(html) {
  if (typeof html !== 'string' || !originals.size || !html.includes('data:')) return html;
  let out = html;
  for (const [dataUrl, url] of originals) {
    if (out.includes(dataUrl)) out = out.split(dataUrl).join(url.replace(/&/g, '&amp;').replace(/"/g, '&quot;'));
  }
  return out;
}
