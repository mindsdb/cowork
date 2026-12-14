/** Source lines are one-based. A bare page, and the reader's existing L0 link, open at the top.
 * A tray send's thread address, `#snd_<32 lowercase hex>`, names the send whose thread the page shows. */
interface Passage {
  line: number | null;
  heading?: string;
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

function passage(fragment: string | undefined): Passage | null {
  if (fragment === undefined) return { line: null };
  // Markdown encodes non-ASCII URL characters. Match the actual heading id in
  // the DOM, including "doc-" when the heading contains only punctuation.
  let id: string;
  try {
    id = decodeURIComponent(fragment);
  } catch {
    return null;
  }
  if (/^doc-[^\s#]*$/u.test(id)) return { line: null, heading: id };
  if (SEND_ID.test(id)) return { line: null, sendId: id };
  if (!/^L\d+$/.test(id)) return null;
  const line = Number(id.slice(1));
  return Number.isSafeInteger(line) ? { line: line || null } : null;
}

export function parseLibraryHref(href: unknown, currentPageId?: string): LibraryHref | null {
  if (typeof href !== 'string') return null;
  if (href.startsWith('#') && currentPageId) {
    const target = passage(href.slice(1));
    return target && { pageId: currentPageId, ...target };
  }
  const match = /^library:([A-Za-z0-9_-]+)(?:#([^#]*))?$/.exec(href);
  if (!match) return null;
  const target = passage(match[2]);
  return target && { pageId: match[1], ...target };
}

export function parseRelativeLibraryHref(href: unknown): RelativeLibraryHref | null {
  if (typeof href !== 'string' || !href || /^[/?#]|^[a-z][\w+.-]*:/i.test(href)) return null;
  const match = /^([^?#\\]+)(?:#([^#]*))?$/.exec(href);
  if (!match) return null;
  const target = passage(match[2]);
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
