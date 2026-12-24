/* A link or an image source in a page names a path relative to the page's own
   folder. The sidecar stores each page under an immutable path relative to its
   project's Library folder, so both resolve against that path here. */

import { foldCharacter } from '../caseFold';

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

/* The name of a file that is a page, in any case: a Markdown file, or an image
   of a type a listing of a project's own Library folder takes (cowork-server's
   folder_page_location, cowork/factory/library.py, and names_image_file,
   cowork/factory/library_contracts.py). */
const LISTED_FILE = /\.(?:md|png|jpe?g|gif|webp)$/i;
const MARKDOWN_FILE = /\.md$/i;

/* Whether the last segment of a relative link's path decodes to such a name. */
function endsIn(path: string, name: RegExp): boolean {
  try {
    return name.test(decodeURIComponent(path.split('/').at(-1) ?? ''));
  } catch {
    return false;
  }
}

/* True when the last segment of a relative link's path names a file that can
   be a page, the only file a relative link opens: a page's file Cowork wrote,
   or a file the listing found in a project's own Library folder. */
export function namesPageFile(path: string): boolean {
  return endsIn(path, LISTED_FILE);
}

/* True when that file is a Markdown file, and no image. */
export function namesMarkdownFile(path: string): boolean {
  return endsIn(path, MARKDOWN_FILE);
}

/* A stored page path's folded key, as the sidecar's path_key
   (cowork/factory/library_contracts.py) makes it: each part decomposed,
   case-folded, then composed. APFS by default opens a name in any case and
   any Unicode normalization, so a link typed `Reports/Résumé.md` in NFC names
   the file git wrote as `reports/Résumé.md` in NFD, and a listing stores that
   file's name as the disk spells it. The key folds more than any volume
   does: full case folding makes `Straße.md` and `Strasse.md` one key, and
   `ﬁle.md` and `file.md` another, though no volume opens one name for the
   other. So it is never a page's own key. The sidecar keys the pages of a
   project's own Library folder by how that folder's volume compares names,
   so on a volume that tells case apart, `Both.md` and `both.md` are two pages
   that share this key. The desktop therefore resolves a link by its exact
   path first, and by this key only to pick the one page that matches it
   (pageIdAt in pages.ts), so a link to `Strasse.md` in a folder that holds
   only `Straße.md` opens that page. */
export function pagePathKey(path: string): string {
  return path.split('/')
    .map(part => Array.from(part.normalize('NFD'), foldCharacter).join('').normalize('NFC'))
    .join('/');
}

/* Whether two stored page paths share one key under the sidecar's path_key
   (pagePathKey). */
export function samePagePath(first: string, second: string): boolean {
  return pagePathKey(first) === pagePathKey(second);
}

/* The page a relative link names: its stored path, and the id the file's name
   carries, as each name Cowork writes does. The id names the page when that
   page sits at exactly `path`, or when its path shares `path`'s folded key
   and the project's list picks no other page there. A file the listing found in a
   project's own Library folder keeps its own name, even a user's copy of
   Cowork's file, and is the page the project lists at `path`
   (readRelativeLinkPage in pages.ts). */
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
  if (!resolved || !LISTED_FILE.test(resolved.last)) return null;
  return { id: resolved.last.match(PAGE_FILE)?.[1] ?? null, path: resolved.parts.join('/') };
}
