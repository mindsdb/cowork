/** Source lines are one-based. A bare page, and the reader's existing L0 link, open at the top.
 * A tray send's thread address, `#snd_<32 lowercase hex>`, names the send whose thread the page shows. */
interface Passage {
  line: number | null;
  /** The reader's id of the heading to open. */
  heading?: string;
  /** The reader's id to open when the page has no `heading`. */
  fallbackHeading?: string;
  sendId?: string;
}

/* A tray send's id as the sidecar writes it (`tray.send_notes`). */
const SEND_ID = /^snd_[0-9a-f]{32}$/;

export interface LibraryHref extends Passage {
  pageId: string;
}

export interface RelativeLibraryHref extends Passage {
  /** URL path as written. The page resolver decodes each component once. */
  path: string;
}

export function isLibraryHref(href: unknown): href is string {
  return typeof href === 'string' && href.startsWith('library:');
}

/* Where a fragment comes from: a `library:` address, which the app writes,
   or a Markdown file's own heading link, in the page (`#install`) or to a
   relative file (`setup.md#install`). */
type FragmentSource = 'address' | 'markdown';

/* A fragment, decoded once, since Markdown encodes non-ASCII URL characters.
   `L<n>` is a line, and a tray send's id is the send whose thread the page
   shows. Any other fragment names a heading, whose id in the reader's DOM
   is "doc-" and the heading's slug. A fragment that doesn't start with
   "doc-" is a slug. A `library:` address's `doc-…` fragment is
   the reader's id as the app wrote it, including "doc-" for a heading that
   holds only punctuation. A Markdown link's `doc-…` fragment is a slug
   first, as GitHub reads it: `#doc-tools` opens "Doc tools", whose id is
   "doc-doc-tools". When the page has no such heading, the reader opens the
   heading whose id is the fragment itself, so a link written with the
   reader's id still opens. An empty fragment, a malformed escape, or one
   that holds whitespace or "#", which no heading id holds, names nothing.
   Every other character only fails to match: the reader opens the page and
   says the section isn't there. */
function passage(fragment: string | undefined, source: FragmentSource): Passage | null {
  if (fragment === undefined) return { line: null };
  let id: string;
  try {
    id = decodeURIComponent(fragment);
  } catch {
    return null;
  }
  if (!/^[^\s#]+$/u.test(id)) return null;
  if (/^L\d+$/.test(id)) {
    const line = Number(id.slice(1));
    return Number.isSafeInteger(line) ? { line: line || null } : null;
  }
  if (SEND_ID.test(id)) return { line: null, sendId: id };
  if (!id.startsWith('doc-')) return { line: null, heading: 'doc-' + id };
  if (source === 'address') return { line: null, heading: id };
  return { line: null, heading: 'doc-' + id, fallbackHeading: id };
}

export function parseLibraryHref(href: unknown, currentPageId?: string): LibraryHref | null {
  if (typeof href !== 'string') return null;
  if (href.startsWith('#') && currentPageId) {
    const target = passage(href.slice(1), 'markdown');
    return target && { pageId: currentPageId, ...target };
  }
  const match = /^library:([A-Za-z0-9_-]+)(?:#([^#]*))?$/.exec(href);
  if (!match) return null;
  const target = passage(match[2], 'address');
  return target && { pageId: match[1], ...target };
}

export function parseRelativeLibraryHref(href: unknown): RelativeLibraryHref | null {
  if (typeof href !== 'string' || !href || /^[/?#]|^[a-z][\w+.-]*:/i.test(href)) return null;
  const match = /^([^?#\\]+)(?:#([^#]*))?$/.exec(href);
  if (!match) return null;
  const target = passage(match[2], 'markdown');
  return target && { path: match[1], ...target };
}

/** A plain label stays plain when pasted into Markdown, even if it contains brackets or markup. */
export function libraryMarkdownAddress(pageId: string, label: string, fragment?: string): string {
  const text = label.replace(/\s+/g, ' ').trim().replace(/^\^|[\\[\]_*~`<>&|$]/g, char => {
    // The reader recognizes LaTeX delimiters before Markdown interprets
    // backslash escapes. Entities keep literal TeX in a copied code label.
    if (char === '\\') return '&#92;';
    if (char === '$') return '&#36;';
    return '\\' + char;
  });
  return '[' + text + '](library:' + pageId + (fragment ? '#' + fragment : '') + ')';
}
