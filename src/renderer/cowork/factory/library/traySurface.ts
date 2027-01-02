/*
 * Where a page's text shows while its tray is attached: the reader, which
 * draws a version, or the editor, which draws a draft of one. The tray
 * resolves every note on a stored version's text, and only the surface knows
 * where those words show and what the user selected in them.
 */
import type { MarkdownFormat, TextStyle } from '../../components/markdown/markdownCommands';
import type { RenderedText, TextRange } from './anchorResolver';
import type { SelectionBox, ToolbarFormat } from './SelectionToolbar';

/* The newest stored version the surface can quote, and its rendered text. */
export interface SurfaceText {
  version: number;
  rendered: RenderedText;
}

/* Where a passage shows now, in the scroll container. */
export interface PassagePlace {
  /* Null while the surface doesn't draw the passage: the draft no longer
     holds it, or the editor's view is scrolled away from it. */
  range: Range | null;
  /* Null when the page holds no place for the passage. */
  top: number | null;
}

/* The words a selection covers. `stored` words are in the surface's text,
   and `draft` words only in the open text. `earlier` is where the version
   before the surface's text holds them, as in a paragraph that the newest
   version changed and that still clashes. */
export type SelectedWords =
  | { kind: 'stored'; offsets: TextRange }
  | { kind: 'draft'; quote: string; earlier?: SurfaceText & { offsets: TextRange } };

export interface SurfaceSelection {
  box: SelectionBox;
  range: Range | null;
  /* Null when the selection covers no word of the page. */
  words(): SelectedWords | null;
  /* Whether the user still selects the same place. */
  isCurrent(): boolean;
}

/* Words only the draft holds, followed as the text changes around them. */
export interface HeldWords {
  range(): Range | null;
  box(): SelectionBox | null;
  /* Where the surface's text holds them, once a save has stored them. */
  stored(): TextRange | null;
  release(): void;
}

/* What the page's own save of a draft left. Nothing was saved where the draft
   waits on an open clash with someone else's version (`clash`), or where such
   a version can't join it yet (`newer`). */
export type DraftSave = 'saved' | 'clash' | 'newer' | 'failed';

export interface SurfaceFormats {
  pressed: ReadonlySet<MarkdownFormat>;
  style: TextStyle | 'bulletedList' | null;
}

export interface SurfaceListener {
  /* The page's text nodes were replaced, so its text reads anew. */
  replaced(): void;
  /* The same text draws in other nodes, as after a scroll in the editor. */
  redrawn(): void;
  /* The text moved, and nothing else changed. */
  moved(): void;
}

export interface TraySurface {
  scroller(): HTMLElement | null;
  text(): SurfaceText | null;
  /* Where `offsets` of the text last read show. */
  place(offsets: TextRange): PassagePlace;
  selection(): SurfaceSelection | null;
  /* The selection the toolbar sits at, or null while none shows. */
  toolbarBox(): SelectionBox | null;
  clearSelection(): void;
  focus(): void;
  watch(listener: SurfaceListener): () => void;
  /* Calls `changed` when toolbarBox() may answer another place. */
  watchSelection(changed: () => void): () => void;
  /* The editor's own. The reader's text is stored, so it holds and saves nothing. */
  draft?: {
    hold(): HeldWords | null;
    save(): Promise<DraftSave>;
    /* Null while the page takes no edits. */
    formats(): SurfaceFormats | null;
    format(format: ToolbarFormat): void;
    style(style: TextStyle): void;
  };
}

/* `rect` in the coordinates of the container that scrolls. */
export function boxIn(container: HTMLElement, rect: { top: number; bottom: number; left: number }): SelectionBox {
  const box = container.getBoundingClientRect();
  return {
    top: rect.top - box.top + container.scrollTop,
    bottom: rect.bottom - box.top + container.scrollTop,
    left: Math.max(0, rect.left - box.left + container.scrollLeft),
  };
}

export function rangeBox(container: HTMLElement | null, range: Range): SelectionBox {
  if (!container || typeof range.getBoundingClientRect !== 'function') return { top: 0, bottom: 0, left: 0 };
  return boxIn(container, range.getBoundingClientRect());
}
