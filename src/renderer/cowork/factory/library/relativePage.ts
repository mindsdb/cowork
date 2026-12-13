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

/* The name of a file Cowork writes ends in the page's id. */
const PAGE_FILE = /-(pg_[0-9a-f]{32})\.md$/;

/* A Markdown file's name, in any case, as a listing of a project's own
   Library folder takes one (cowork-server's folder_page_location,
   cowork/factory/library.py). */
const MARKDOWN_FILE = /\.md$/i;

/* True when the last segment of a relative link's path names a Markdown file,
   the only file a relative link opens: a page's file Cowork wrote, or a file
   the listing found in a project's own Library folder. */
export function namesPageFile(path: string): boolean {
  try {
    return MARKDOWN_FILE.test(decodeURIComponent(path.split('/').at(-1) ?? ''));
  } catch {
    return false;
  }
}

/* Whether two stored page paths name the same file. APFS opens a name in any
   Unicode normalization, so a link typed in NFC names a file git wrote in NFD,
   and a listing stores that file's name as the disk spells it. Case still
   counts: a case-sensitive volume keeps two names that differ only in case. */
export function samePagePath(first: string, second: string): boolean {
  return first.normalize('NFC') === second.normalize('NFC');
}

/* The page a relative link names: its stored path, and its id when the file's
   name carries one, as each name Cowork writes does. A file the listing found
   in a project's own Library folder keeps its own name, so `id` is null and
   the page is the one the project lists at `path` (relativeLinkPageId in
   pages.ts). */
export interface RelativePageTarget {
  id: string | null;
  path: string;
}

/* A link to another page becomes the page's stored path and the id its name
   carries, never a request for a filesystem path: only the sidecar's page
   routes read it. */
export function relativePageTarget(source: string, href: string): RelativePageTarget | null {
  if (!isRelativeSource(href)) return null;
  const resolved = resolveLibraryPath(source, href);
  if (!resolved || !MARKDOWN_FILE.test(resolved.last)) return null;
  return { id: resolved.last.match(PAGE_FILE)?.[1] ?? null, path: resolved.parts.join('/') };
}
