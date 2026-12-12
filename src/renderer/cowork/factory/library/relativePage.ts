/* A link or an image source in a page names a path relative to the page's own
   folder. The sidecar stores each page under an immutable path relative to its
   project's Library folder, so both resolve against that path here. */

export interface LibraryPath {
  /** The resolved path's parts, relative to the project's Library folder. */
  parts: string[];
  /** The source's last segment as written, decoded: '', '.' or '..' names no file. */
  last: string;
}

/* True when `href` names a path relative to the page's folder: it has no
   scheme and doesn't start at a root, as `/x`, `//host/x` and `\x` do. */
export function isRelativeSource(href: string): boolean {
  return Boolean(href) && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^[/\\]/.test(href);
}

/* Resolves `href` against the folder of the page stored at `source`. Null
   when a segment doesn't decode, decodes into a separator or a control
   character (which the sidecar could split or read differently), or when
   `..` climbs past the project's Library folder. */
export function resolveLibraryPath(source: string, href: string): LibraryPath | null {
  let segments: string[];
  try {
    segments = href.split('/').map(decodeURIComponent);
  } catch {
    return null;
  }
  const parts = source.split('/').slice(0, -1);
  for (const segment of segments) {
    if (/[\\/\p{Cc}]/u.test(segment)) return null;
    if (segment === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (segment && segment !== '.') parts.push(segment);
  }
  return { parts, last: segments.at(-1) ?? '' };
}

/* A page's file name ends in the page's id. */
const PAGE_FILE = /-(pg_[0-9a-f]{32})\.md$/;

/* True when the last segment of a relative link's path names a page's file,
   the only file a relative link opens. */
export function namesPageFile(path: string): boolean {
  try {
    return PAGE_FILE.test(decodeURIComponent(path.split('/').at(-1) ?? ''));
  } catch {
    return false;
  }
}

/* A link to another page becomes the page's id and stored path, never a
   request for a filesystem path: only the sidecar's page route reads it. */
export function relativePageTarget(source: string, href: string) {
  if (!isRelativeSource(href)) return null;
  const resolved = resolveLibraryPath(source, href);
  const id = resolved?.last.match(PAGE_FILE)?.[1];
  if (!resolved || !id) return null;
  return { id, path: resolved.parts.join('/') };
}
