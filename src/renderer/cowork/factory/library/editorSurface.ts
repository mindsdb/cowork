/*
 * The editor as the tray's surface. A note quotes the page's newest stored
 * version, while the editor shows a draft of it, so a passage goes from that
 * version's rendered text to its source, to the draft (savedText.ts), and to
 * the nodes CodeMirror drew for it. Nothing here changes the text or the
 * editor's own nodes: the overlay sits beside the content in the scroller.
 */
import type { RefObject } from 'react';
import { Prec, type ChangeDesc, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from '@codemirror/view';

import {
  FORMAT_COMMANDS, holdsFormat, setTextStyle, textStyle, type MarkdownFormat, type TextStyle,
} from '../../components/markdown/markdownCommands';
import { drawnBlocks } from '../../components/markdown/livePreview/sourceRanges';
import { readRenderedSegments, type TextRange } from './anchorResolver';
import { holdPageEditFocus } from './pageEditFocus';
import { documentText, readRenderedSource, renderedToSource, sourceToRendered, type RenderedSource, type SourceRange } from './renderedSource';
import { mapSavedText, type SavedTextMap } from './savedText';
import { SELECTION_ACTIONS, SELECTION_KEYS, type SelectionBox, type ToolbarFormat } from './SelectionToolbar';
import type { TrayActions } from './trayReader';
import { offsetsToRange } from './traySelection';
import {
  boxIn, type DraftSave, type HeldWords, type PassagePlace, type SelectedWords, type SurfaceFormats, type SurfaceListener,
  type SurfaceSelection, type SurfaceText, type TraySurface,
} from './traySurface';
import type { StoredBody } from './usePageSave';

/* How long after the last change the marks read the draft against the stored
   text again. Until then they move with the text around them. */
const REMAP_MS = 300;

/* A range of the text that moves with the changes around it, or null once
   they took all of it. */
interface TrackedRange {
  range: SourceRange | null;
}

interface StoredSource extends StoredBody {
  text: string;
  source: RenderedSource;
}

function mapRange(range: SourceRange, changes: ChangeDesc): SourceRange | null {
  const from = changes.mapPos(range.from, 1);
  const to = changes.mapPos(range.to, -1);
  return from < to ? { from, to } : null;
}

/* Whether one change replaces the whole text. */
function replacesAll(update: ViewUpdate): boolean {
  let all = false;
  update.changes.iterChangedRanges((from, to) => { if (from === 0 && to === update.startState.doc.length) all = true; });
  return all;
}

/* The block live preview draws in place of its source, or null. Another
   extension's widget, such as a pasted image's or a clash's, stands beside
   the text and draws none of it. */
export function drawnBlock(view: EditorView, at: number): SourceRange | null {
  let found: SourceRange | null = null;
  view.state.facet(drawnBlocks)?.between(at, at, (from, to) => { found = { from, to }; });
  return found;
}

const FORMAT_STATES = ['bold', 'italic', 'code', 'bulletedList'] as const satisfies readonly MarkdownFormat[];

export class EditorSurface implements TraySurface {
  /* Holds the toolbar, the note box, the numbers and the margin's threads. */
  readonly overlay: HTMLElement;
  /* The keys' actions, which the tray's controller sets. */
  readonly actions: RefObject<TrayActions | null> = { current: null };
  readonly extension: Extension;
  private view: EditorView | null = null;
  private stored: StoredSource | null = null;
  /* The version `stored` took the place of. */
  private earlier: StoredSource | null = null;
  private map: { stored: StoredSource; map: SavedTextMap; since: ChangeDesc | null } | null = null;
  /* Where each passage of the stored text sits in its source. */
  private sources = new Map<string, SourceRange | null>();
  private readonly tracked = new Set<TrackedRange>();
  private readonly listeners = new Set<SurfaceListener>();
  private readonly selectionListeners = new Set<() => void>();
  private pressed = false;
  private margin = false;
  private remap: ReturnType<typeof setTimeout> | undefined;
  private frame = 0;

  private storedBody: () => StoredBody | null = () => null;
  private save: () => Promise<DraftSave> = () => Promise.resolve('failed');

  /* `attachmentName` is the page's own file, whose card reads as its name. */
  constructor(private readonly pageId: string, private readonly attachmentName?: string) {
    this.overlay = document.createElement('div');
    this.overlay.className = 'library-editor-tray';
    this.extension = this.extend();
  }

  /* `storedBody` answers the newest stored version the page knows, and
     `save` stores the draft. */
  connect(storedBody: () => StoredBody | null, save: () => Promise<DraftSave>): void {
    this.storedBody = storedBody;
    this.save = save;
  }

  private extend(): Extension {
    return [
      ViewPlugin.define(view => this.attach(view)),
      Prec.high(keymap.of([
        /* The chord stays the editor's with nothing selected, so the
           browser never runs one of its own. */
        ...SELECTION_ACTIONS.map(name => ({
          key: `Mod-Shift-${SELECTION_KEYS[name].toLowerCase()}`, run: () => this.actions.current?.run(name) ?? false, preventDefault: true,
        })),
        { key: 'Escape', run: () => this.actions.current?.cancelPick() ?? false },
      ])),
    ];
  }

  private attach(view: EditorView) {
    this.view = view;
    view.scrollDOM.append(this.overlay);
    view.scrollDOM.classList.toggle('library-editor-threads', this.margin);
    const { ownerDocument } = view.dom;
    let release: (() => void) | null = null;
    /* A focus event comes before the next element has focus, so the reads
       wait for the end of the task. */
    const focusMoved = () => setTimeout(() => {
      if (this.view !== view) return;
      if (view.hasFocus) release ??= holdPageEditFocus(this.pageId);
      else {
        release?.();
        release = null;
      }
      this.redraw();
    });
    const press = (event: MouseEvent) => {
      if (event.button !== 0) return;
      this.pressed = true;
      this.redraw();
    };
    const lift = () => {
      if (!this.pressed) return;
      this.pressed = false;
      setTimeout(() => this.redraw());
    };
    /* CodeMirror consumes Tab for indentation. After Escape it lets the
       browser move focus. When words are selected, the toolbar should be
       next even if links or copy buttons sit inside the text. */
    const tabToToolbar = (event: KeyboardEvent) => {
      if (event.target !== view.contentDOM || event.key !== 'Tab' || event.defaultPrevented || event.isComposing
        || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || view.state.selection.main.empty) return;
      const button = this.overlay.querySelector<HTMLButtonElement>('.library-tray-toolbar button[tabindex="0"]:not(:disabled)');
      if (!button) return;
      event.preventDefault();
      button.focus();
    };
    /* A widget's content renders after CodeMirror places it. */
    const widgets = new MutationObserver(records => {
      if (records.some(({ target }) => target instanceof Element && target.closest('.cm-lp-block'))) this.redraw();
    });
    widgets.observe(view.contentDOM, { childList: true, subtree: true });
    view.contentDOM.addEventListener('mousedown', press);
    view.scrollDOM.addEventListener('keydown', tabToToolbar);
    ownerDocument.addEventListener('mouseup', lift, true);
    ownerDocument.addEventListener('dragend', lift, true);
    ownerDocument.addEventListener('focusin', focusMoved);
    ownerDocument.addEventListener('focusout', focusMoved);
    this.redraw();
    return {
      update: (update: ViewUpdate) => this.update(update),
      destroy: () => {
        view.contentDOM.removeEventListener('mousedown', press);
        view.scrollDOM.removeEventListener('keydown', tabToToolbar);
        ownerDocument.removeEventListener('mouseup', lift, true);
        ownerDocument.removeEventListener('dragend', lift, true);
        ownerDocument.removeEventListener('focusin', focusMoved);
        ownerDocument.removeEventListener('focusout', focusMoved);
        widgets.disconnect();
        release?.();
        clearTimeout(this.remap);
        cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.pressed = false;
        if (this.view !== view) return;
        this.view = null;
        this.map = null;
        for (const held of this.tracked) held.range = null;
        this.overlay.remove();
      },
    };
  }

  private update(update: ViewUpdate): void {
    if (update.docChanged) {
      if (replacesAll(update)) {
        const kept = mapSavedText(update.startState.doc.toString(), update.state.doc.toString());
        for (const held of this.tracked) held.range = held.range && kept.toDraft(held.range);
        this.map = null;
      } else {
        for (const held of this.tracked) held.range = held.range && mapRange(held.range, update.changes);
        if (this.map) this.map.since = this.map.since?.composeDesc(update.changes) ?? update.changes.desc;
      }
      clearTimeout(this.remap);
      this.remap = setTimeout(() => {
        this.map = null;
        this.redraw();
      }, REMAP_MS);
    }
    if (update.docChanged || update.geometryChanged || update.viewportChanged || update.selectionSet || update.focusChanged) this.redraw();
  }

  /* Draws, and places the toolbar, in the next frame, once CodeMirror has
     laid out what changed: it allows no read of its layout in an update. */
  private redraw(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      for (const listener of [...this.listeners]) listener.redrawn();
      for (const listener of [...this.selectionListeners]) listener();
    });
  }

  private read(text: string): RenderedSource {
    return readRenderedSource(text, { attachmentName: this.attachmentName });
  }

  private storedSource(): StoredSource | null {
    const body = this.storedBody();
    if (!body) return null;
    if (this.stored?.version !== body.version || this.stored.body !== body.body) {
      if (this.stored && this.stored.version !== body.version) this.earlier = this.stored;
      this.stored = { ...body, text: documentText(body.body), source: this.read(body.body) };
      this.sources = new Map();
    }
    return this.stored;
  }

  /* Narrows the text for the margin's threads. The scroller keeps its size,
     so CodeMirror is told to measure its lines again. */
  showMargin(shown: boolean): void {
    this.margin = shown;
    if (!this.view) return;
    this.view.scrollDOM.classList.toggle('library-editor-threads', shown);
    this.view.requestMeasure();
  }

  scroller(): HTMLElement | null {
    return this.view?.scrollDOM ?? null;
  }

  text(): SurfaceText | null {
    const stored = this.storedSource();
    return stored && { version: stored.version, rendered: stored.source.rendered };
  }

  private toDraft(range: SourceRange, stored: StoredSource, view: EditorView): { range: SourceRange | null; at: number } {
    if (this.map?.stored !== stored) {
      this.map = { stored, map: mapSavedText(stored.text, view.state.doc.toString()), since: null };
    }
    const { map, since } = this.map;
    const mapped = map.toDraft(range);
    const at = map.placeInDraft(range.from);
    return since ? { range: mapped && mapRange(mapped, since), at: since.mapPos(at) } : { range: mapped, at };
  }

  place(offsets: TextRange): PassagePlace {
    const stored = this.storedSource();
    const { view } = this;
    if (!stored || !view) return { range: null, top: null };
    const key = `${offsets.start}:${offsets.end}`;
    let source = this.sources.get(key);
    if (source === undefined) this.sources.set(key, source = renderedToSource(stored.source, offsets));
    if (!source) return { range: null, top: null };
    const { range, at } = this.toDraft(source, stored, view);
    const words = stored.source.rendered.text.slice(offsets.start, offsets.end);
    return { range: range && this.domRange(range, words), top: this.topOf(range?.from ?? at) };
  }

  private topOf(pos: number): number {
    const view = this.view!;
    const at = Math.min(pos, view.state.doc.length);
    const box = this.boxAt(at, 1);
    return box ? box.top : this.lineBox(at).top;
  }

  /* The box of a character the view draws, or null for one it doesn't. */
  private boxAt(pos: number, side: 1 | -1): SelectionBox | null {
    const view = this.view!;
    const rect = pos >= view.viewport.from && pos <= view.viewport.to ? view.coordsAtPos(pos, side) : null;
    return rect && boxIn(view.scrollDOM, rect);
  }

  /* The box of a character's line, by the view's own heights. */
  private lineBox(pos: number): SelectionBox {
    const view = this.view!;
    const line = view.lineBlockAt(pos);
    const origin = view.documentTop;
    return boxIn(view.scrollDOM, {
      top: origin + line.top, bottom: origin + line.bottom, left: view.contentDOM.getBoundingClientRect().left,
    });
  }

  /* The nodes the view draws for `range`, or null while it draws none.
     `words` are the passage's own, which a closed block's widget shows. */
  private domRange({ from, to }: SourceRange, words: string): Range | null {
    const view = this.view!;
    const start = Math.max(from, view.viewport.from);
    const end = Math.min(to, view.viewport.to);
    if (start >= end) return null;
    const range = view.contentDOM.ownerDocument.createRange();
    const first = drawnBlock(view, start);
    const last = drawnBlock(view, end);
    const shown = first && this.widgetWords(first, words);
    if (first && last?.from === first.from && shown) return shown;
    if (first) range.setStartBefore(this.widgetAt(first) ?? view.contentDOM);
    else {
      const { node, offset } = view.domAtPos(start, 1);
      range.setStart(node, offset);
    }
    if (last) range.setEndAfter(this.widgetAt(last) ?? view.contentDOM);
    else {
      const { node, offset } = view.domAtPos(end, -1);
      range.setEnd(node, offset);
    }
    return range.collapsed ? null : range;
  }

  private widgetAt(block: SourceRange): HTMLElement | null {
    const view = this.view!;
    return Array.from(view.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-block'))
      .find(element => view.posAtDOM(element) === block.from) ?? null;
  }

  /* The passage's words inside a widget that shows them once. A widget that
     shows them twice, or not at all, as the folded Properties do, answers
     null, and the mark then covers the whole widget. */
  private widgetWords(block: SourceRange, words: string): Range | null {
    const widget = this.widgetAt(block);
    if (!widget) return null;
    const { rendered, segments } = readRenderedSegments(widget);
    const start = rendered.text.indexOf(words);
    if (start < 0 || rendered.text.includes(words, start + 1)) return null;
    return offsetsToRange(segments, { start, end: start + words.length });
  }

  private sourceBox({ from, to }: SourceRange): SelectionBox {
    const top = this.boxAt(from, 1) ?? this.lineBox(from);
    /* A triple-click ends at the start of the next line, which it selects
       nothing of. */
    const end = this.view!.state.doc.lineAt(to).from === to ? Math.max(from, to - 1) : to;
    const bottom = this.boxAt(end, -1) ?? this.lineBox(end);
    /* Words on several lines start at the text's edge, as a range's box does. */
    const left = bottom.top > top.top ? this.lineBox(from).left : top.left;
    return { top: top.top, bottom: bottom.bottom, left };
  }

  private selected(): SourceRange | null {
    const range = this.view?.state.selection.main;
    return range && !range.empty ? { from: range.from, to: range.to } : null;
  }

  /* Where a stored version, the newest by default, holds the draft's `range`.
     It compares the two texts as they are now, since a note on the wrong words
     is worse than a moment's work. */
  private storedOffsets(range: SourceRange, stored = this.storedSource()): TextRange | null {
    if (!stored || !this.view) return null;
    const source = mapSavedText(stored.text, this.view.state.doc.toString()).toSaved(range);
    return source && sourceToRendered(stored.source, source);
  }

  private wordsIn(range: SourceRange, state: EditorState): SelectedWords | null {
    const offsets = this.storedOffsets(range);
    if (offsets) return { kind: 'stored', offsets };
    const draft = this.read(state.doc.toString());
    const shown = sourceToRendered(draft, range);
    const quote = shown && draft.rendered.text.slice(shown.start, shown.end);
    if (!quote) return null;
    const { earlier } = this;
    const before = earlier && this.storedOffsets(range, earlier);
    return { kind: 'draft', quote, ...(before && { earlier: { version: earlier.version, rendered: earlier.source.rendered, offsets: before } }) };
  }

  selection(): SurfaceSelection | null {
    const { view } = this;
    const selected = this.selected();
    if (!view || !selected) return null;
    const { state } = view;
    return {
      box: this.sourceBox(selected),
      range: null,
      words: () => this.wordsIn(selected, state),
      isCurrent: () => {
        const now = this.selected();
        return now !== null && this.view?.state.doc.eq(state.doc) === true && now.from === selected.from && now.to === selected.to;
      },
    };
  }

  /* The toolbar shows while focus is in the text or in the toolbar, whose
     open menu holds focus outside it, and once a drag has ended. */
  toolbarBox(): SelectionBox | null {
    const { view } = this;
    const selected = this.selected();
    if (!view || !selected || this.pressed) return null;
    const toolbar = this.overlay.querySelector('.library-tray-toolbar');
    const inToolbar = toolbar?.contains(document.activeElement) || toolbar?.querySelector('[aria-expanded="true"]');
    /* CodeMirror's own hasFocus is false while another app is in front, and
       the reader keeps its toolbar then. */
    const inText = view.hasFocus || (!document.hasFocus() && view.root.activeElement === view.contentDOM);
    return inText || inToolbar ? this.sourceBox(selected) : null;
  }

  clearSelection(): void {
    const { view } = this;
    if (view) view.dispatch({ selection: { anchor: view.state.selection.main.to } });
  }

  focus(): void {
    this.view?.focus();
  }

  watch(listener: SurfaceListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  watchSelection(changed: () => void): () => void {
    this.selectionListeners.add(changed);
    return () => { this.selectionListeners.delete(changed); };
  }

  private run(command: typeof FORMAT_COMMANDS[MarkdownFormat]): void {
    if (!this.view) return;
    command(this.view);
    this.view.focus();
  }

  readonly draft: NonNullable<TraySurface['draft']> = {
    hold: (): HeldWords | null => {
      const range = this.selected();
      if (!range) return null;
      const held: TrackedRange = { range };
      this.tracked.add(held);
      return {
        range: () => held.range && this.view ? this.domRange(held.range, '') : null,
        box: () => held.range && this.view ? this.sourceBox(held.range) : null,
        stored: () => held.range && this.storedOffsets(held.range),
        release: () => { this.tracked.delete(held); },
      };
    },
    save: () => this.save(),
    formats: (): SurfaceFormats | null => {
      const state = this.view?.state;
      if (!state || state.readOnly) return null;
      return { pressed: new Set(FORMAT_STATES.filter(format => holdsFormat(state, format))), style: textStyle(state) };
    },
    format: (format: ToolbarFormat) => this.run(FORMAT_COMMANDS[format]),
    style: (style: TextStyle) => this.run(setTextStyle(style)),
  };
}
