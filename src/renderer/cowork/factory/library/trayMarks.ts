/*
 * Draws the tray's marks on the reader's page without touching the page's
 * DOM text. React owns every text node MarkdownContent renders, so a <mark>
 * wrapped around one moves a node React expects to find, and React's next
 * commit can throw. Where the CSS Custom Highlight API exists, as in
 * Electron's Chromium, a mark is a Range in a named highlight that tray.css
 * paints. Elsewhere, as in happy-dom, the block that holds the mark's start
 * takes a class instead. Each mark's note number sits in a layer of its own
 * beside the page, placed at the mark's end, and so does each sent
 * passage's tray number, after its dashed underline. None of these adds
 * text to the page or moves its lines, so readRenderedText reads it the
 * same with marks or without them.
 */

/* The highlight names and fallback classes tray.css styles. */
export const TRAY_MARK = 'library-tray';
export const TRAY_SENT = 'library-tray-sent-passage';
const THREAD_MARK = 'library-thread-mark';
export const TRAY_PENDING = 'library-tray-pending';

export interface TrayMarkLayer {
  /* Replaces this layer's marks: one per note the reader found, and the
     passage a note box is open on. */
  paint(marks: readonly Range[], pending: Range | null, sent?: readonly Range[], comments?: readonly Range[]): void;
  clear(): void;
}

function supportsHighlights(): boolean {
  return typeof Highlight === 'function' && typeof CSS !== 'undefined' && CSS.highlights !== undefined;
}

/* Several readers can show a page at once, as two panes do, and the
   registry holds one highlight per name, so each layer adds and removes only
   its own ranges. */
function highlightLayer(): TrayMarkLayer {
  let own: { name: string; range: Range }[] = [];
  const shared = (name: string): Highlight => {
    let highlight = CSS.highlights.get(name);
    if (!highlight) {
      highlight = new Highlight();
      CSS.highlights.set(name, highlight);
    }
    return highlight;
  };
  function clear() {
    for (const { name, range } of own) CSS.highlights.get(name)?.delete(range);
    for (const name of new Set(own.map(entry => entry.name))) {
      if (CSS.highlights.get(name)?.size === 0) CSS.highlights.delete(name);
    }
    own = [];
  }
  return {
    clear,
    paint(marks, pending, sent = [], comments = []) {
      clear();
      own = [...marks.map(range => ({ name: TRAY_MARK, range })),
        ...comments.map(range => ({ name: THREAD_MARK, range })),
        ...sent.map(range => ({ name: TRAY_SENT, range })),
        ...(pending ? [{ name: TRAY_PENDING, range: pending }] : [])];
      for (const { name, range } of own) shared(name).add(range);
    },
  };
}

/* The innermost `[data-line]` block that holds the range's start. */
function blockOf(range: Range): Element | null {
  const start = range.startContainer;
  const element = start instanceof Element ? start : start.parentElement;
  return element?.closest('[data-line]') ?? null;
}

function classLayer(): TrayMarkLayer {
  let marked: { element: Element; name: string }[] = [];
  function clear() {
    for (const { element, name } of marked) element.classList.remove(name);
    marked = [];
  }
  return {
    clear,
    paint(marks, pending, sent = [], comments = []) {
      clear();
      const add = (range: Range, name: string) => {
        const block = blockOf(range);
        if (!block) return;
        block.classList.add(name);
        marked.push({ element: block, name });
      };
      marks.forEach(range => add(range, TRAY_MARK));
      comments.forEach(range => add(range, THREAD_MARK));
      sent.forEach(range => add(range, TRAY_SENT));
      if (pending) add(pending, TRAY_PENDING);
    },
  };
}

export function trayMarkLayer(): TrayMarkLayer {
  return supportsHighlights() ? highlightLayer() : classLayer();
}

/* A mark and the number of its note's row in the tray. A sent passage
   (`sent`) keeps the number its note had in the tray when the user sent it
   (TraySentPassage.number), which tray.css draws in the underline's accent. */
export interface NumberedMark {
  range: Range;
  number: number;
  sent?: boolean;
}

export const TRAY_MARK_NUMBER = 'library-tray-mark-number';

/* The custom property tray.css raises a number by: how far it lifts the
   digits above the top of the mark's last line box, in px. */
export const TRAY_MARK_LIFT = '--library-tray-lift';

/* How far below the line above a number's digits stop, in px. */
const LINE_ABOVE_GAP = 0.75;

interface MarkEnd {
  top: number;
  left: number;
  /* How far tray.css lifts the number into the line's leading. */
  lift: number;
}

/* How far to lift the number of the mark that ends in `range` into the
   leading above `lineBox`, the glyph box of the mark's last line. The
   leading is the text's computed line height less the glyph box's height,
   the space between the line's glyph box and the line above's. The lift
   takes all of it but LINE_ABOVE_GAP, so the digits stop just below the
   line above. A leading smaller than the gap, as on a title's tight lines,
   and a line height of `normal`, lift nothing. */
function liftOf(range: Range, lineBox: DOMRect): number {
  const end = range.endContainer;
  const element = end instanceof Element ? end : end.parentElement;
  const lineHeight = element ? parseFloat(getComputedStyle(element).lineHeight) : NaN;
  return Number.isFinite(lineHeight) && lineBox.height > 0 ? Math.max(0, lineHeight - lineBox.height - LINE_ABOVE_GAP) : 0;
}

/* Where a range ends, in `container`'s scrolled coordinates: the right edge
   and top of its last line's glyph box, and the lift into that line's leading. */
function endOf(range: Range, container: HTMLElement): MarkEnd | null {
  const lines = typeof range.getClientRects === 'function'
    ? Array.from(range.getClientRects()).filter(rect => rect.width > 0 || rect.height > 0) : [];
  const last = lines.at(-1) ?? (typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null);
  if (!last) return null;
  const box = container.getBoundingClientRect();
  return {
    top: last.top - box.top + container.scrollTop, left: last.right - box.left + container.scrollLeft,
    lift: liftOf(range, last),
  };
}

/* Replaces `layer`'s children with one superscript number per mark, placed
   at the top right corner of the mark's last line box, from which tray.css
   raises it into that line's leading. React renders `layer` with no
   children, so these nodes are the layer's own. */
export function paintMarkNumbers(layer: HTMLElement, container: HTMLElement, marks: readonly NumberedMark[]) {
  const numbers = marks.flatMap(({ range, number, sent }) => {
    const at = endOf(range, container);
    if (!at) return [];
    const element = document.createElement('span');
    element.className = TRAY_MARK_NUMBER;
    element.textContent = String(number);
    if (sent) element.dataset.sent = '';
    element.style.top = `${at.top}px`;
    element.style.left = `${at.left}px`;
    element.style.setProperty(TRAY_MARK_LIFT, `${at.lift}px`);
    return [element];
  });
  layer.replaceChildren(...numbers);
}
