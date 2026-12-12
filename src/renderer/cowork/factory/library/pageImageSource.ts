import { isRelativeSource, resolveLibraryPath } from './relativePage';

/*
 * Which images a Library page may load. Desktop main adds the local server's
 * token to every request the window sends to the server's address
 * (`isSidecarCall` in src/main/server-token-listener.ts), so a page that could
 * name any URL as an image could read any route with the user's access. Only a
 * path relative to the page's own folder loads, through the sidecar's page-file
 * route, and only while it stays inside the project's Library folder.
 *
 * An `https:` image on another site sends nothing and shows its alt text.
 * Every other source is refused before any URL is built: `http:` in any
 * spelling (a loopback address included, whatever form its host takes), any
 * other scheme, a root or protocol-relative path, and an empty source, which
 * is what sanitize leaves for `file:`, `data:` and `blob:`.
 */

export type PageImageSource =
  | { kind: 'file'; path: string }
  | { kind: 'remote' }
  | { kind: 'refused' };

const REMOTE: PageImageSource = { kind: 'remote' };
const REFUSED: PageImageSource = { kind: 'refused' };

/** Classifies an image `src` written in the page stored at `pagePath`. */
export function pageImageSource(src: string | undefined, pagePath: string): PageImageSource {
  const href = (src ?? '').split(/[?#]/, 1)[0];
  if (!href.trim()) return REFUSED;
  if (/^https:/i.test(href)) return REMOTE;
  if (!isRelativeSource(href)) return REFUSED;
  const resolved = resolveLibraryPath(pagePath, href);
  if (!resolved || resolved.last === '' || resolved.last === '.' || resolved.last === '..') return REFUSED;
  const path = resolved.parts.join('/');
  return path === pagePath ? REFUSED : { kind: 'file', path };
}

/*
 * The page-file route's URL for a path `pageImageSource` kept. Each segment is
 * encoded, so the server decodes it back to the same name and nothing in it
 * acts as a separator or a dot segment. Null when the URL would not stay as
 * built, for example a page id of '..', which the URL parser would collapse,
 * or when a name can't be encoded, such as one holding a lone surrogate.
 */
export function pageImageUrl(base: string, pageId: string, path: string): string | null {
  if (!pageId || !path) return null;
  try {
    const url = `${base}/factory/library/pages/${encodeURIComponent(pageId)}/files/${path.split('/').map(encodeURIComponent).join('/')}`;
    return new URL(url).href === url ? url : null;
  } catch {
    return null;
  }
}
