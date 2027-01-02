/* The reader as the tray's surface: the page's words are its DOM text, and
   the selection is the window's. */
import { readRenderedSegments, type RenderedSegment, type TextRange } from './anchorResolver';
import { rangeBox, type PassagePlace, type SurfaceListener, type SurfaceSelection, type SurfaceText, type TraySurface } from './traySurface';
import { offsetsToRange, rangeToOffsets } from './traySelection';

function sameRange(a: Range, b: Range): boolean {
  return a.startContainer === b.startContainer && a.startOffset === b.startOffset
    && a.endContainer === b.endContainer && a.endOffset === b.endOffset;
}

/* The window's selection when it covers some of the page, or null. */
function selectedRange(body: HTMLElement | null): Range | null {
  const selection = window.getSelection();
  if (!body || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return range.intersectsNode(body) ? range : null;
}

export class ReaderSurface implements TraySurface {
  private segments: readonly RenderedSegment[] = [];
  private body: HTMLElement | null = null;
  private container: HTMLElement | null = null;
  private version: number | undefined;

  /* What the reader shows, told after each of its commits. `version` is
     undefined while it shows none the tray can quote. */
  show(body: HTMLElement | null, container: HTMLElement | null, version: number | undefined): void {
    this.body = body;
    this.container = container;
    this.version = version;
  }

  scroller(): HTMLElement | null {
    return this.container;
  }

  text(): SurfaceText | null {
    if (!this.body || this.version === undefined) return null;
    const { rendered, segments } = readRenderedSegments(this.body);
    this.segments = segments;
    return { version: this.version, rendered };
  }

  place(offsets: TextRange): PassagePlace {
    const range = offsetsToRange(this.segments, offsets);
    return { range, top: range && rangeBox(this.scroller(), range).top };
  }

  selection(): SurfaceSelection | null {
    const range = selectedRange(this.body);
    if (!range) return null;
    const was = range.cloneRange();
    return {
      box: rangeBox(this.scroller(), range),
      range: was,
      words: () => {
        if (!this.body) return null;
        const offsets = rangeToOffsets(readRenderedSegments(this.body).segments, was);
        return offsets && { kind: 'stored', offsets };
      },
      isCurrent: () => {
        const now = selectedRange(this.body);
        return now !== null && sameRange(now, was);
      },
    };
  }

  toolbarBox() {
    return this.selection()?.box ?? null;
  }

  clearSelection(): void {
    window.getSelection()?.removeAllRanges();
  }

  focus(): void {
    this.container?.focus({ preventScroll: true });
  }

  /* The page's column when a header can sit above the page in it. A header
     that grows, as when an alert or a file's line shows in it, moves the
     page without a new size for the page itself. */
  private column(): HTMLElement | null {
    const column = this.body?.parentElement ?? null;
    return column === this.scroller() ? null : column;
  }

  watch({ replaced, moved }: SurfaceListener): () => void {
    if (!this.body) return () => undefined;
    const observer = new MutationObserver(replaced);
    observer.observe(this.body, { childList: true, subtree: true, characterData: true });
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(moved) : null;
    resized?.observe(this.body);
    const column = this.column();
    if (column) resized?.observe(column);
    return () => {
      observer.disconnect();
      resized?.disconnect();
    };
  }

  watchSelection(changed: () => void): () => void {
    document.addEventListener('selectionchange', changed);
    const column = this.column();
    const resized = column && typeof ResizeObserver === 'function' ? new ResizeObserver(changed) : null;
    if (column) resized?.observe(column);
    return () => {
      document.removeEventListener('selectionchange', changed);
      resized?.disconnect();
    };
  }
}
