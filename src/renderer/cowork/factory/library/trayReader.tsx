/*
 * The reader's side of the tray: a selection becomes an anchor on the
 * version the reader shows, each note's passage is marked wherever the
 * resolver finds it, with its row's number after it, each sent passage is
 * underlined with the number its note had in the tray, and the keys h, n, ]
 * and Cmd+Enter act while the reader has focus. The marks never change the
 * page's DOM text (see trayMarks.ts). A MutationObserver draws them again
 * whenever MarkdownContent replaces the nodes they covered, as a diagram does
 * when it finishes drawing, and a ResizeObserver places the numbers again
 * when the page's lines wrap anew, or when the header above the page in the
 * reader's column grows or shrinks and moves the page. The selection toolbar
 * and an open note box follow such a move too. ⇧C and the toolbar's To-do
 * open Capture on the selection, with the page and its line as the origin.
 * The marks carry nothing a
 * screen reader reads: a CSS highlight has no semantics, and the numbers'
 * layer is aria-hidden. The tray panel is the accessible route to each
 * note's passage and words, since its rows list the quote, the file:line and
 * the note.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { TRAY_NOTE_MAX_CHARS, type TrayAnchor, type TrayNote, type TraySendRow } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Kbd from '../../components/ui/Kbd';
import { openCapture } from '../capture/captureStore';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';
import { anchorFromRange, readRenderedSegments, resolveAnchor } from './anchorResolver';
import { paintMarkNumbers, trayMarkLayer, type NumberedMark } from './trayMarks';
import { placeNote, type TrayPlacement, type TrayPlacements } from './trayModel';
import { offsetsToRange, rangeToOffsets } from './traySelection';
import { SendThreads, type PlacedThread } from './SendThreads';
import { ThreadDrafts } from './threadDrafts';
import { limitThreadText, type ReaderThreads, type LibraryThread, type ThreadWriteResult } from './threadModel';
import './tray.css';

/* What the page hands the reader to attach its tray. */
export interface ReaderTray {
  /* The page the notes belong to. The reader attaches the tray only while it
     shows this page. */
  pageId: string;
  /* False while Cowork reconnects: h and n do nothing, and the selection
     toolbar stays hidden. */
  connected: boolean;
  notes: readonly TrayNote[];
  sends?: readonly TraySendRow[];
  /* Until the thread list loads, the original send cards still work. */
  threads?: ReaderThreads;
  /* False for a stale, failed or hidden read. Never report an orphan from it. */
  canPlaceThreads?: boolean;
  onResolveSend?: (sendId: string) => Promise<boolean>;
  onOpenVersion?: (version: number) => void;
  threadTarget?: { sendId: string; seq: number } | null;
  /* Resolves true once the highlight is saved. */
  onHighlight: (anchor: TrayAnchor) => Promise<boolean>;
  /* Resolves true once the note is saved. */
  onNote: (anchor: TrayAnchor, note: string) => Promise<boolean>;
  onToggle: () => void;
  /* Cmd+Enter. The tray decides whether a send can start. */
  onSend: () => void;
  /* Every note's placement on the version the reader rendered, sent again
     whenever one changes. */
  onPlaced: (placements: TrayPlacements) => void;
}

interface Position {
  top: number;
  left: number;
}

/* An open note box. `id` names each box the user opened, so a box that
   moves keeps its typed words and a box opened again starts empty. */
interface NoteBoxState {
  kind: 'note' | 'comment';
  id: number;
  pageId: string;
  anchor: TrayAnchor;
  at: Position;
  needsSelection?: boolean;
}

interface ThreadPosition {
  top: number | null;
  line: number | null;
  version: number;
  revision?: number;
}

interface NewSelection {
  thread: LibraryThread;
  saving?: boolean;
  failed?: boolean;
}

const NOTE_BOX_WIDTH = 380;
const TOOLBAR_HEIGHT = 40;

interface UseReaderTrayArgs {
  /* Null while the reader shows a page without a tray or another page. */
  tray: ReaderTray | null;
  pageId: string;
  version: number | undefined;
  text: string;
  ready: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
}

function placementKey(byNote: ReadonlyMap<string, TrayPlacement>, sent: ReadonlyMap<string, number>): string {
  return JSON.stringify([Array.from(byNote), Array.from(sent)]);
}

/* A range's place in the scroll container, for the toolbar above it and the
   note box under it. */
function positionOf(container: HTMLElement | null, range: Range): { top: number; bottom: number; left: number } {
  if (!container || typeof range.getBoundingClientRect !== 'function') return { top: 0, bottom: 0, left: 0 };
  const box = container.getBoundingClientRect();
  const rect = range.getBoundingClientRect();
  return {
    top: rect.top - box.top + container.scrollTop,
    bottom: rect.bottom - box.top + container.scrollTop,
    left: Math.max(0, Math.min(rect.left - box.left + container.scrollLeft, container.clientWidth - NOTE_BOX_WIDTH)),
  };
}

/* The note box's place: 8 px under the range, from its left edge. */
function belowRange(container: HTMLElement | null, range: Range): Position {
  const at = positionOf(container, range);
  return { top: at.bottom + 8, left: at.left };
}

/* Where a note box for `anchor` goes now, under the passage the reader
   finds for it, or null when the page no longer holds the passage. */
function placeUnder(body: HTMLElement, container: HTMLElement | null, anchor: TrayAnchor): Position | null {
  const { rendered, segments } = readRenderedSegments(body);
  const found = resolveAnchor(anchor, rendered);
  const range = found.outcome === 'found' || found.outcome === 'moved' ? offsetsToRange(segments, found) : null;
  return range && belowRange(container, range);
}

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

export function useReaderTray({ tray, pageId, version, text, ready, scrollRef, bodyRef }: UseReaderTrayArgs) {
  const [threadDrafts] = useState(() => new ThreadDrafts());
  const latest = useRef(tray);
  useLayoutEffect(() => { latest.current = tray; });
  const [noteBox, setNoteBox] = useState<NoteBoxState | null>(null);
  const [toolbar, setToolbar] = useState<Position | null>(null);
  const [picking, setPicking] = useState<NewSelection | null>(null);
  const rows = tray?.threads?.rows;
  const canPlace = tray?.canPlaceThreads !== false && ready && version !== undefined;
  const attached = tray !== null && version !== undefined;
  const connected = tray?.connected ?? false;
  /* A new choice in another view, or leaving this page, cancels this
     reader's pending selection. */
  if (picking && (picking.thread.page_id !== pageId || !rows?.some(thread =>
    thread.thread_id === picking.thread.thread_id && thread.state === 'orphaned' && thread.revision === picking.thread.revision))) {
    setPicking(null);
  }
  // A note box belongs to the page it opened on.
  if (noteBox && (!attached || noteBox.pageId !== pageId)) setNoteBox(null);
  /* While Cowork reconnects nothing follows the selection, so a toolbar kept
     from before would come back over a selection that may be gone. The
     selection is read again on reconnect. */
  if (toolbar && (!attached || !connected)) setToolbar(null);
  /* The note box on screen, for a save that answers after the box closed. */
  const openBox = useRef<NoteBoxState | null>(null);
  useLayoutEffect(() => { openBox.current = noteBox; });
  const opened = useRef(0);
  const numbersRef = useRef<HTMLDivElement>(null);

  const notes = tray?.notes ?? null;
  const sends = tray?.sends;
  const [positions, setPositions] = useState<ReadonlyMap<string, ThreadPosition>>(new Map());
  /* Keep a just-observed move available even if the next version arrives
     before the sidecar acknowledges its placement. A re-anchor starts
     fresh at its own version. */
  const localMatches = useRef(new Map<string, { version: number; line: number; anchorVersion: number }>());
  const pending = noteBox?.anchor ?? null;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !ready || !notes || version === undefined) return;
    const layer = trayMarkLayer();
    let reported: string | null = null;
    /* The numbers the layer draws: each tray note's, then each sent
       passage's. */
    let numbered: NumberedMark[] = [];
    const firstRanges = new Map<string, { range: Range | null; line: number | null; revision?: number }>();
    /* The numbers sit in their own layer beside the page, so the text
       readRenderedText reads never holds them. */
    const numbers = numbersRef.current;
    const container = scrollRef.current;
    const placeNumbers = () => {
      if (numbers && container) paintMarkNumbers(numbers, container, numbered);
      const next = new Map<string, ThreadPosition>();
      for (const [id, { range, line, revision }] of firstRanges) {
        next.set(id, { top: range === null ? null : positionOf(container, range).top, line, version, revision });
      }
      setPositions(previous => previous.size === next.size && Array.from(next).every(([id, position]) => {
        const last = previous.get(id);
        return last?.top === position.top && last.line === position.line &&
          last.version === position.version && last.revision === position.revision;
      }) ? previous : next);
    };
    const paint = () => {
      const { rendered, segments } = readRenderedSegments(body);
      const byNote = new Map<string, TrayPlacement>();
      const marks: NumberedMark[] = [];
      notes.forEach((note, index) => {
        const placement = placeNote(note.anchor, rendered);
        byNote.set(note.note_id, placement);
        if (placement.outcome !== 'found' && placement.outcome !== 'moved') return;
        const range = offsetsToRange(segments, placement);
        if (range) marks.push({ range, number: index + 1 });
      });
      const open = pending && resolveAnchor(pending, rendered);
      const pendingRange = open && (open.outcome === 'found' || open.outcome === 'moved')
        ? offsetsToRange(segments, open) : null;
      const sent: NumberedMark[] = [];
      const sentLines = new Map<string, number>();
      firstRanges.clear();
      for (const send of sends ?? []) {
        if (send.state === 'returned' || send.page_id !== pageId) continue;
        const passages = send.passages?.filter(passage => passage.anchor.page_id === pageId) ?? [];
        passages.forEach((passage, index) => {
          // A note may move before it is sent. When identical quotes remain,
          // choose the one nearest the line the writer actually received.
          const sentAnchor = { ...passage.anchor, block_line: passage.line, version: passage.resolved_version };
          const placed = resolveAnchor(sentAnchor, rendered);
          const range = 'start' in placed ? offsetsToRange(segments, placed) : null;
          if ('start' in placed) sentLines.set(passage.note_id, placed.line);
          if (range) sent.push({ range, number: passage.number, sent: true });
          if (index === 0) firstRanges.set(send.send_id, { range, line: 'line' in placed ? placed.line : null });
        });
      }
      /* A thread's own selection can move independently of the passages
         its sends originally quoted. Only a missing text match, never a
         missing DOM rectangle, can orphan it. */
      const comments: Range[] = [];
      for (const thread of rows ?? []) {
        if (thread.page_id !== pageId || thread.anchor.page_id !== pageId) continue;
        const storedVersion = thread.matched_version ?? thread.anchor.version;
        const local = localMatches.current.get(thread.thread_id);
        const useLocal = local && local.anchorVersion === thread.anchor.version
          && local.version > storedVersion && local.version <= version;
        const storedLine = storedVersion <= version ? thread.matched_line : undefined;
        const blockLine = useLocal ? local.line : storedLine ?? thread.anchor.block_line;
        const resolved = resolveAnchor({ ...thread.anchor, block_line: blockLine }, rendered);
        const line = 'line' in resolved ? resolved.line : null;
        const range = 'start' in resolved ? offsetsToRange(segments, resolved) : null;
        if (line !== null && canPlace && connected && thread.state === 'open' && version > storedVersion) {
          localMatches.current.set(thread.thread_id, { version, line, anchorVersion: thread.anchor.version });
        }
        if (range && thread.state === 'open') comments.push(range);
        firstRanges.set(thread.thread_id, { range, line, revision: thread.revision });
      }
      layer.paint(marks.map(mark => mark.range), pendingRange, sent.map(mark => mark.range), comments);
      numbered = [...marks, ...sent];
      placeNumbers();
      const key = placementKey(byNote, sentLines);
      if (key !== reported) {
        reported = key;
        latest.current?.onPlaced({ pageId, version, byNote, sent: sentLines });
      }
    };
    paint();
    const observer = new MutationObserver(paint);
    observer.observe(body, { childList: true, subtree: true, characterData: true });
    /* The numbers sit at places in the scroll container, so a header above
       the page that grows, as when an alert or a file's line shows in it,
       moves the page under them without a new size for the page itself. */
    const resized = typeof ResizeObserver === 'function' ? new ResizeObserver(placeNumbers) : null;
    resized?.observe(body);
    if (body.parentElement && body.parentElement !== container) resized?.observe(body.parentElement);
    return () => {
      observer.disconnect();
      resized?.disconnect();
      layer.clear();
      numbers?.replaceChildren();
    };
  }, [notes, sends, rows, pending, pageId, version, text, ready, canPlace, connected, bodyRef, scrollRef]);

  function selectedAnchor(range: Range): TrayAnchor | null {
    const body = bodyRef.current;
    if (!body || version === undefined) return null;
    const { rendered, segments } = readRenderedSegments(body);
    const offsets = rangeToOffsets(segments, range);
    return offsets ? anchorFromRange(rendered, offsets, { page_id: pageId, version }) : null;
  }

  useEffect(() => {
    if (!attached || !connected) return;
    const follow = () => {
      const range = selectedRange(bodyRef.current);
      if (!range) {
        setToolbar(null);
        return;
      }
      const at = positionOf(scrollRef.current, range);
      setToolbar({ top: Math.max(0, at.top - TOOLBAR_HEIGHT), left: at.left });
    };
    /* Once Cowork reconnects, the toolbar shows over a selection that is
       still there, though no selectionchange came. */
    follow();
    document.addEventListener('selectionchange', follow);
    /* A header above the page that grows moves the selection without a
       selectionchange, so the toolbar follows the page's column too. */
    const column = bodyRef.current?.parentElement;
    const resized = column && column !== scrollRef.current && typeof ResizeObserver === 'function'
      ? new ResizeObserver(follow) : null;
    if (column) resized?.observe(column);
    return () => {
      document.removeEventListener('selectionchange', follow);
      resized?.disconnect();
    };
  }, [attached, connected, bodyRef, scrollRef]);

  /* Follow a pending comment to the displayed head while preserving its
     field. When its words no longer match, keep the draft for reselection. */
  const commentAnchor = noteBox?.kind === 'comment' ? noteBox.anchor : null;
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !canPlace || !commentAnchor || version === undefined || version <= commentAnchor.version) return;
    const { rendered, segments } = readRenderedSegments(body);
    const found = resolveAnchor(commentAnchor, rendered);
    if (!('start' in found)) {
      setNoteBox(box => box?.anchor === commentAnchor && !box.needsSelection ? { ...box, needsSelection: true } : box);
      return;
    }
    const range = offsetsToRange(segments, found);
    const anchor = anchorFromRange(rendered, found, { page_id: pageId, version });
    const at = range && belowRange(scrollRef.current, range);
    setNoteBox(box => box?.anchor === commentAnchor ? { ...box, anchor, at: at ?? box.at, needsSelection: false } : box);
  }, [commentAnchor, canPlace, version, text, pageId, bodyRef, scrollRef]);

  /* A header above the page that grows or shrinks moves the passage under
     an open note box, so the box follows it, as the toolbar follows the
     selection. It keeps its id, so the words typed in it stay. */
  const boxId = noteBox?.id ?? null;
  const boxAnchor = noteBox?.anchor ?? null;
  useEffect(() => {
    const body = bodyRef.current;
    const column = body?.parentElement;
    if (boxId === null || !boxAnchor || !body || !column || column === scrollRef.current
      || typeof ResizeObserver !== 'function') return;
    const follow = () => {
      const at = placeUnder(body, scrollRef.current, boxAnchor);
      if (!at) return;
      setNoteBox(box => box?.id === boxId && (box.at.top !== at.top || box.at.left !== at.left) ? { ...box, at } : box);
    };
    const resized = new ResizeObserver(follow);
    resized.observe(column);
    return () => resized.disconnect();
  }, [boxId, boxAnchor, bodyRef, scrollRef]);

  /* Saves the selection as a highlight, and clears the selection once the
     save succeeds, unless the user selected something else meanwhile. */
  function highlight(): boolean {
    const current = latest.current;
    if (!current?.connected) return false;
    const range = selectedRange(bodyRef.current);
    const anchor = range && selectedAnchor(range);
    if (!range || !anchor) return false;
    const was = range.cloneRange();
    void current.onHighlight(anchor).then(saved => {
      const now = selectedRange(bodyRef.current);
      if (saved && now && sameRange(now, was)) window.getSelection()?.removeAllRanges();
    });
    return true;
  }

  function openNote(kind: NoteBoxState['kind'] = 'note'): boolean {
    if (!latest.current?.connected) return false;
    const range = selectedRange(bodyRef.current);
    const anchor = range && selectedAnchor(range);
    if (!range || !anchor) return false;
    setToolbar(null);
    opened.current += 1;
    setNoteBox({ kind, id: opened.current, pageId, anchor, at: belowRange(scrollRef.current, range) });
    return true;
  }

  function pickText(thread: LibraryThread | null) {
    setToolbar(null);
    window.getSelection()?.removeAllRanges();
    setPicking(thread && { thread });
    scrollRef.current?.focus({ preventScroll: true });
  }

  async function attachHere() {
    const actions = latest.current?.threads;
    const range = selectedRange(bodyRef.current);
    const anchor = range && selectedAnchor(range);
    if (!canPlace || !connected || !range || !anchor) return;
    if (noteBox?.needsSelection) {
      setNoteBox({ ...noteBox, anchor, at: belowRange(scrollRef.current, range), needsSelection: false });
      window.getSelection()?.removeAllRanges();
      return;
    }
    if (!picking || picking.saving || !actions) return;
    const { thread } = picking;
    const was = range.cloneRange();
    setPicking({ thread, saving: true });
    const ok = await actions.change(thread, 'reanchor', anchor.version, anchor);
    setPicking(current => current?.thread === thread ? (ok ? null : { thread, failed: true }) : current);
    const now = selectedRange(bodyRef.current);
    if (ok && now && sameRange(now, was)) window.getSelection()?.removeAllRanges();
  }

  /* Opens Capture on the selected words, all of them, with the page and the
     line the selection starts on. Capture names the page under the quote. */
  function openTodo(): boolean {
    const body = bodyRef.current;
    const range = selectedRange(body);
    if (!body || !range || version === undefined) return false;
    const { rendered, segments } = readRenderedSegments(body);
    const offsets = rangeToOffsets(segments, range);
    const quote = offsets ? rendered.text.slice(offsets.start, offsets.end).trim() : '';
    if (!offsets || !quote) return false;
    const line = anchorFromRange(rendered, offsets, { page_id: pageId, version }).block_line;
    setToolbar(null);
    openCapture({ quote, origin: { page_id: pageId, session_id: null, url: null, line: line >= 1 ? line : null } });
    return true;
  }

  function closeNote() {
    setNoteBox(null);
    scrollRef.current?.focus({ preventScroll: true });
  }

  /* ] takes Option, since German, Italian, Spanish and French Mac layouts
     type it with Option, and Chromium reports it as ']' with altKey set.
     h and n read their letter as Factory's other letter keys do
     (FactoryKeysHost): Caps Lock still counts, and Shift or Option leaves
     the key alone. */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = latest.current;
    if (!current || !acceptsFactoryShortcut(event.nativeEvent)) return;
    if ((picking || noteBox?.needsSelection) && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      pickText(null);
      return;
    }
    if (picking || noteBox?.needsSelection) return;
    const command = event.metaKey || event.ctrlKey;
    if (event.key === 'Enter' && command && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      current.onSend();
      return;
    }
    if (command) return;
    if (event.key === ']') {
      event.preventDefault();
      current.onToggle();
      return;
    }
    /* ⇧C with words selected here quotes them with their page and line, so
       Factory's own ⇧C (FactoryKeysHost) must not open a second box. With
       nothing selected, the key goes on to it. */
    if (event.shiftKey && !event.altKey && event.key.toLowerCase() === 'c' && openTodo()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.altKey || event.shiftKey) return;
    const letter = event.key.toLowerCase();
    if ((letter === 'h' && highlight()) || (letter === 'n' && openNote())) event.preventDefault();
  }

  const containerProps = attached ? { tabIndex: 0, 'data-reader-tray': '', onKeyDown } : {};
  const overlay = attached && <>
    <div ref={numbersRef} aria-hidden="true" className="library-tray-mark-numbers" />
    {toolbar && connected && (!noteBox || noteBox.needsSelection) && <SelectionToolbar at={toolbar} onHighlight={highlight} onNote={() => openNote()}
      onComment={rows && canPlace ? () => openNote('comment') : undefined} onTodo={openTodo}
      picking={Boolean(picking || noteBox?.needsSelection)} saving={picking?.saving} failed={picking?.failed}
      onAttach={attachHere} onCancel={() => pickText(null)} />}
    {noteBox && <NoteBox key={noteBox.id} state={noteBox}
      connected={connected && (noteBox.kind === 'note' || Boolean(rows && canPlace))} onClose={closeNote}
      onAdd={async (anchor, note, requestId) => {
        const result = noteBox.kind === 'comment'
          ? await latest.current?.threads?.create(anchor, note, requestId) ?? 'rejected'
          : await latest.current?.onNote(anchor, note) ? 'accepted' : 'unknown';
        /* A save that answers after its box closed, as when the page changed,
           leaves the user's selection and focus where they are now. A box
           that moved meanwhile keeps its id, so it still closes. */
        if (result === 'accepted' && openBox.current?.id === noteBox.id) {
          window.getSelection()?.removeAllRanges();
          closeNote();
        }
        return result;
      }} />}
  </>;
  const placed: PlacedThread[] = [];
  const linked = new Set<string>();
  for (const thread of rows ?? []) {
    if (thread.page_id !== pageId || thread.anchor.page_id !== pageId) continue;
    for (const id of thread.send_ids) linked.add(id);
    const position = positions.get(thread.thread_id);
    if (!position || position.revision === undefined) continue;
    placed.push({
      thread, ...position, top: thread.state === 'orphaned' ? null : position.top,
      current: canPlace && version === position.version && thread.revision === position.revision
        && version >= (thread.matched_version ?? thread.anchor.version),
    });
  }
  for (const send of sends ?? []) {
    if (linked.has(send.send_id) || send.page_id !== pageId || send.state === 'returned') continue;
    const first = send.passages?.find(passage => passage.anchor.page_id === pageId);
    const top = positions.get(send.send_id)?.top;
    if (first && top !== undefined) placed.push({ send, first, top });
  }
  const threads = tray && placed.length > 0 ? <SendThreads threads={placed} drafts={threadDrafts} tray={tray}
    picking={picking} onPick={noteBox ? undefined : pickText} /> : null;
  return { containerProps, overlay, threads };
}

interface SelectionToolbarProps {
  at: Position;
  onHighlight: () => void;
  onNote: () => void;
  onComment?: () => void;
  onTodo: () => void;
  picking: boolean;
  saving?: boolean;
  failed?: boolean;
  onAttach: () => Promise<void>;
  onCancel: () => void;
}

export function SelectionToolbar({ at, onHighlight, onNote, onComment, onTodo, picking, saving, failed, onAttach, onCancel }: SelectionToolbarProps) {
  const { t: library } = useTranslation('factoryLibrary');
  const { t } = useTranslation('factory');
  /* A press on the toolbar keeps the page's selection, which the buttons act on. */
  const keepSelection = (event: { preventDefault: () => void }) => event.preventDefault();
  return <div role="toolbar" aria-label={t('tray.toolbar.label')} className="library-tray-toolbar" tabIndex={-1}
    style={{ top: at.top, left: at.left }} onMouseDown={keepSelection}>
    {picking ? <>
      <Button variant="subtle" size="sm" disabled={saving} onClick={onAttach}>{library('margin.attach')}</Button>
      <Button variant="subtle" size="sm" disabled={saving} onClick={onCancel}>{library('history.cancel')}</Button>
      {failed && <span role="alert">{library('margin.failed')}</span>}
    </> : <>
      <Button variant="subtle" size="sm" onClick={onHighlight}>{t('tray.toolbar.highlight')}<Kbd>h</Kbd></Button>
      <Button variant="subtle" size="sm" onClick={onNote}>{t('tray.toolbar.note')}<Kbd>n</Kbd></Button>
      {onComment && <Button variant="subtle" size="sm" onClick={onComment}>{library('margin.comment')}</Button>}
      <Button variant="subtle" size="sm" onClick={onTodo}>{t('tray.toolbar.todo')}<Kbd>⇧C</Kbd></Button>
    </>}
  </div>;
}

interface NoteBoxProps {
  state: NoteBoxState;
  /* False while Cowork reconnects, which holds Add note back. */
  connected: boolean;
  onClose: () => void;
  onAdd: (anchor: TrayAnchor, note: string, requestId: string) => Promise<ThreadWriteResult>;
}

/* The note box under a selection: the quote, the note and Add note. */
function NoteBox({ state, connected, onClose, onAdd }: NoteBoxProps) {
  const { t } = useTranslation('factory');
  const { t: library } = useTranslation('factoryLibrary');
  const comment = state.kind === 'comment';
  const request = useRef<{ text: string; id: string; anchor: TrayAnchor } | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { field.current?.focus({ preventScroll: true }); }, []);
  const quote = state.anchor.end_quote === null ? state.anchor.quote : `${state.anchor.quote}…${state.anchor.end_quote}`;
  async function add() {
    setSaving(true);
    setFailed(false);
    const text = note.trim();
    if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID(), anchor: state.anchor };
    const result = await onAdd(request.current.anchor, text, request.current.id);
    if (result === 'rejected') request.current = null;
    setSaving(false);
    if (result !== 'accepted') setFailed(true);
  }
  /* Esc from the box bubbles to the wrapper, which only catches it. */
  return <div role="presentation" className="contents" onKeyDown={event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (!comment || !saving) onClose();
  }}>
    <div role="dialog" aria-label={comment ? library('margin.newComment') : t('tray.noteBox.label')} className="library-tray-note"
      style={{ top: state.at.top, left: state.at.left }}>
      <p className="library-tray-note__quote">{quote}</p>
      <textarea ref={field} aria-label={comment ? library('margin.comment') : t('tray.noteBox.note')} readOnly={saving} value={note} maxLength={comment ? undefined : TRAY_NOTE_MAX_CHARS}
        onChange={event => setNote(comment ? limitThreadText(event.target.value) : event.target.value)} />
      {comment && <p className="m-0 text-xs text-ink-2">{library('margin.private')}</p>}
      {state.needsSelection && <p role="status">{library('margin.pickComment')}</p>}
      {failed && <p role="alert" className="library-tray-note__error">{comment ? library('margin.failed') : t('tray.noteBox.failed')}</p>}
      <div className="library-tray-note__actions">
        {comment && <Button size="sm" variant="subtle" disabled={saving} onClick={onClose}>{library('history.cancel')}</Button>}
        <Button size="sm" variant="primary" disabled={saving || !connected || state.needsSelection || !note.trim()} onClick={add}>
          {comment ? library('margin.addComment') : t(saving ? 'tray.noteBox.adding' : 'tray.noteBox.add')}</Button>
      </div>
    </div>
  </div>;
}
