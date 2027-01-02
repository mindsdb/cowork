/*
 * The page's side of the tray, in the reader and in the editor: a selection
 * becomes an anchor on a stored version, each note's passage is marked
 * wherever the resolver finds it, with its row's number after it, each sent
 * passage is underlined with the number its note had in the tray, and the
 * page's threads sit in the margin. The surface (traySurface.ts) says where
 * the words show and what the user selected. The marks never change the
 * page's text (see trayMarks.ts). They draw again when the surface replaces
 * the nodes they covered, as a diagram does when it finishes drawing, and
 * the numbers, the selection toolbar and an open note box follow text that
 * moves. Cmd+Shift+H, N and C make a highlight, a note and a to-do from the
 * selection, and in the reader ] and Cmd+Enter act while it has focus. A
 * to-do opens Capture on the selection, with the page and its line as the
 * origin.
 * The marks carry nothing a screen reader reads: a CSS highlight has no
 * semantics, and the numbers' layer is aria-hidden. The tray panel is the
 * accessible route to each note's passage and words, since its rows list the
 * quote, the file:line and the note.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { TRAY_NOTE_MAX_CHARS, type TrayAnchor, type TrayNote, type TraySendRow } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { openCapture } from '../capture/captureStore';
import { acceptsFactoryShortcut } from '../keys/factoryKeys';
import { anchorFromRange, resolveAnchor, type TextRange } from './anchorResolver';
import { paintMarkNumbers, trayMarkLayer, type NumberedMark } from './trayMarks';
import { placeNote, placeSent, type TrayPlacement, type TrayPlacements } from './trayModel';
import { placeBox, SELECTION_ACTIONS, SELECTION_KEYS, SelectionToolbar, type SelectionAction, type SelectionBox } from './SelectionToolbar';
import { useNewSessionItem, type FindingsSession } from '../subSessions/newSession';
import { usePassageSession } from './usePassageSession';
import { rangeBox, type DraftSave, type HeldWords, type SelectedWords, type SurfaceFormats, type TraySurface } from './traySurface';
import { SendThreads, type PlacedThread } from './SendThreads';
import { ThreadDrafts } from './threadDrafts';
import { limitThreadText, type ReaderThreads, type LibraryThread, type ThreadWriteResult } from './threadModel';
import './tray.css';

/* What the page hands the reader to attach its tray. */
export interface ReaderTray {
  /* The page the notes belong to. The reader attaches the tray only while it
     shows this page. */
  pageId: string;
  /* False while Cowork reconnects: Highlight and Note do nothing, and the
     selection toolbar stays hidden. */
  connected: boolean;
  notes: readonly TrayNote[];
  sends?: readonly TraySendRow[];
  /* Until the thread list loads, the original send cards still work. */
  threads?: ReaderThreads;
  /* False for a stale, failed or hidden read. Never report an orphan from it. */
  canPlaceThreads?: boolean;
  /* True while the user types in an edit of the page, in any pane. Text
     half changed can lose a thread's words for a moment, so no thread is
     recorded as orphaned until they stop. */
  holdsOrphans?: boolean;
  onResolveSend?: (sendId: string) => Promise<boolean>;
  onOpenVersion?: (version: number) => void;
  threadTarget?: { sendId: string; seq: number } | null;
  /* The threads go one under another below the text, not beside it: a work
     item's column is too narrow for a margin. */
  stacksThreads?: boolean;
  /* Called once the margin brought `threadTarget` into view. */
  onThreadShown?: () => void;
  /* Resolves true once the highlight is saved. */
  onHighlight: (anchor: TrayAnchor) => Promise<boolean>;
  /* Resolves true once the note is saved. */
  onNote: (anchor: TrayAnchor, note: string) => Promise<boolean>;
  /* Starts a session from the selected words; null on a page that is no work
     item's findings. */
  newSession?: FindingsSession | null;
  onToggle: () => void;
  /* Cmd+Enter. The tray decides whether a send can start. */
  onSend: () => void;
  /* Every note's placement on the version the reader rendered, sent again
     whenever one changes. */
  onPlaced: (placements: TrayPlacements) => void;
}

/* An open note box. `id` names each box the user opened, so a box that
   moves keeps its typed words and a box opened again starts empty. */
interface NoteBoxState {
  kind: 'note' | 'comment';
  id: number;
  pageId: string;
  /* Null while only the draft holds the words, which `held` then follows
     until Add note saves the page. */
  anchor: TrayAnchor | null;
  held: HeldWords | null;
  quote: string;
  /* The words' place, which the box stands at. */
  at: SelectionBox;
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

/* Between the words and their note box. */
const NOTE_BOX_GAP = 8;

interface UsePageTrayArgs {
  /* Null while the surface shows a page without a tray or another page. */
  tray: ReaderTray | null;
  pageId: string;
  /* The stored version the surface quotes, and its text. */
  version: number | undefined;
  text: string;
  ready: boolean;
  surface: TraySurface;
  /* The selection's actions, for the keys of an editor. */
  actions?: RefObject<TrayActions | null>;
}

/* Each answers whether it took the key. */
export interface TrayActions {
  run: (action: SelectionAction) => boolean;
  /* Ends a pick of new words for a thread or a comment. */
  cancelPick: () => boolean;
}

/* Why a selection got no anchor: it holds no words, or its page wasn't saved. */
type NoAnchor = 'empty' | Exclude<DraftSave, 'saved'>;

function placementKey(byNote: ReadonlyMap<string, TrayPlacement>, sent: ReadonlyMap<string, number>): string {
  return JSON.stringify([Array.from(byNote), Array.from(sent)]);
}

function quoteOf(anchor: TrayAnchor): string {
  return anchor.end_quote === null ? anchor.quote : `${anchor.quote}…${anchor.end_quote}`;
}

/* The toolbar's place and what its formats show. */
interface ToolbarState {
  box: SelectionBox;
  formats: SurfaceFormats | null;
}

function sameToolbar(a: ToolbarState | null, b: ToolbarState | null): boolean {
  if (!a || !b) return a === b;
  return a.box.top === b.box.top && a.box.bottom === b.box.bottom && a.box.left === b.box.left
    && a.formats?.style === b.formats?.style && [...a.formats?.pressed ?? []].join() === [...b.formats?.pressed ?? []].join();
}

export function usePageTray({ tray, pageId, version, text, ready, surface, actions }: UsePageTrayArgs) {
  const { t } = useTranslation('factory');
  const [threadDrafts] = useState(() => new ThreadDrafts());
  const latest = useRef(tray);
  useLayoutEffect(() => { latest.current = tray; });
  const [noteBox, setNoteBox] = useState<NoteBoxState | null>(null);
  const [toolbar, setToolbar] = useState<ToolbarState | null>(null);
  const [picking, setPicking] = useState<NewSelection | null>(null);
  /* Why the last action on the selection made nothing, under the toolbar. */
  const [refusal, setRefusal] = useState<Exclude<DraftSave, 'saved'> | null>(null);
  const rows = tray?.threads?.rows;
  const canPlace = tray?.canPlaceThreads !== false && ready && version !== undefined;
  const attached = tray !== null && version !== undefined;
  const connected = tray?.connected ?? false;
  /* A new choice in another view, or leaving this page, cancels this
     view's pending selection. */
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
  if (refusal && !toolbar) setRefusal(null);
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
  const held = noteBox?.held ?? null;
  const commentAnchor = noteBox?.kind === 'comment' ? pending : null;
  const boxId = noteBox?.id ?? null;
  useEffect(() => () => held?.release(), [held]);
  useLayoutEffect(() => {
    if (!ready || !notes || version === undefined) return;
    const layer = trayMarkLayer();
    let reported: string | null = null;
    /* What the last read of the text found, which draws at new places until
       the text reads anew. */
    let marks: { offsets: TextRange; number: number }[] = [];
    let sent: { offsets: TextRange; number: number }[] = [];
    let comments: TextRange[] = [];
    let quoted: TextRange | null = null;
    const threadPlaces = new Map<string, { offsets: TextRange | null; line: number | null; revision?: number }>();
    /* The numbers the layer draws: each tray note's, then each sent
       passage's. They sit in their own layer beside the page, so the text
       the surface reads never holds them. */
    let numbered: NumberedMark[] = [];
    const place = () => {
      const container = surface.scroller();
      if (numbersRef.current && container) paintMarkNumbers(numbersRef.current, container, numbered);
      const next = new Map<string, ThreadPosition>();
      for (const [id, { offsets, line, revision }] of threadPlaces) {
        next.set(id, { top: offsets && surface.place(offsets).top, line, version, revision });
      }
      setPositions(previous => previous.size === next.size && Array.from(next).every(([id, position]) => {
        const last = previous.get(id);
        return last?.top === position.top && last.line === position.line &&
          last.version === position.version && last.revision === position.revision;
      }) ? previous : next);
      /* An open note box follows its words. It keeps its id, so the words
         typed in it stay. */
      const range = quoted && surface.place(quoted).range;
      const at = held ? held.box() : range && rangeBox(container, range);
      if (!at) return;
      setNoteBox(open => open?.id === boxId && (open.at.top !== at.top || open.at.bottom !== at.bottom || open.at.left !== at.left)
        ? { ...open, at } : open);
    };
    const draw = () => {
      const drawn = (passages: readonly { offsets: TextRange; number: number }[], isSent?: true): NumberedMark[] =>
        passages.flatMap(({ offsets, number }) => {
          const { range } = surface.place(offsets);
          return range ? [{ range, number, ...isSent && { sent: true } }] : [];
        });
      const noteMarks = drawn(marks);
      const sentMarks = drawn(sent, true);
      const pendingRange = held ? held.range() : quoted && surface.place(quoted).range;
      layer.paint(noteMarks.map(mark => mark.range), pendingRange, sentMarks.map(mark => mark.range),
        comments.flatMap(offsets => surface.place(offsets).range ?? []));
      numbered = [...noteMarks, ...sentMarks];
      place();
    };
    const paint = () => {
      /* A text of another version than this render's has a render on its
         way, and a note placed on it would name the wrong version. */
      const now = surface.text();
      if (now?.version !== version) return;
      const { rendered } = now;
      const byNote = new Map<string, TrayPlacement>();
      marks = [];
      notes.forEach((note, index) => {
        const placement = placeNote(note.anchor, rendered);
        byNote.set(note.note_id, placement);
        if (placement.outcome === 'found' || placement.outcome === 'moved') marks.push({ offsets: placement, number: index + 1 });
      });
      const open = pending && resolveAnchor(pending, rendered);
      quoted = open && 'start' in open ? open : null;
      /* An open comment follows its words to the displayed head and keeps
         its field. When its words no longer match, it waits for the user to
         select new ones. */
      if (commentAnchor && canPlace && version > commentAnchor.version) {
        const anchor = quoted && anchorFromRange(rendered, quoted, { page_id: pageId, version });
        setNoteBox(box => box?.anchor !== commentAnchor ? box
          : anchor ? { ...box, anchor, quote: quoteOf(anchor), needsSelection: false }
            : box.needsSelection ? box : { ...box, needsSelection: true });
      }
      sent = [];
      const sentLines = new Map<string, number>();
      threadPlaces.clear();
      for (const send of sends ?? []) {
        if (send.state === 'returned' || send.page_id !== pageId) continue;
        const passages = send.passages?.filter(passage => passage.anchor.page_id === pageId) ?? [];
        passages.forEach((passage, index) => {
          const placed = placeSent(passage, rendered);
          const offsets = 'start' in placed ? placed : null;
          if ('start' in placed) sentLines.set(passage.note_id, placed.line);
          if (offsets) sent.push({ offsets, number: passage.number });
          if (index === 0) threadPlaces.set(send.send_id, { offsets, line: 'line' in placed ? placed.line : null });
        });
      }
      /* A thread's own selection can move independently of the passages
         its sends originally quoted. Only a missing text match, never a
         missing DOM rectangle, can orphan it. */
      comments = [];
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
        const offsets = 'start' in resolved ? resolved : null;
        if (line !== null && canPlace && connected && thread.state === 'open' && version > storedVersion) {
          localMatches.current.set(thread.thread_id, { version, line, anchorVersion: thread.anchor.version });
        }
        if (offsets && thread.state === 'open') comments.push(offsets);
        threadPlaces.set(thread.thread_id, { offsets, line, revision: thread.revision });
      }
      draw();
      const key = placementKey(byNote, sentLines);
      if (key !== reported) {
        reported = key;
        latest.current?.onPlaced({ pageId, version, byNote, sent: sentLines });
      }
    };
    paint();
    const numbers = numbersRef.current;
    const stop = surface.watch({ replaced: paint, redrawn: draw, moved: place });
    return () => {
      stop();
      layer.clear();
      numbers?.replaceChildren();
    };
  }, [notes, sends, rows, pending, held, commentAnchor, boxId, pageId, version, text, ready, canPlace, connected, surface]);

  /* An anchor on words the surface's text holds. */
  function anchorOn(offsets: TextRange): TrayAnchor | null {
    const now = surface.text();
    return now && anchorFromRange(now.rendered, offsets, { page_id: pageId, version: now.version });
  }

  /* The anchor of words only the draft holds. Once a save stored them, that
     version has them, and otherwise the page saves first. */
  async function storeHeld(words: HeldWords): Promise<TrayAnchor | NoAnchor> {
    let offsets = words.stored();
    if (!offsets && surface.draft) {
      const saved = await surface.draft.save();
      if (saved !== 'saved') return saved;
      offsets = words.stored();
    }
    return (offsets && anchorOn(offsets)) ?? 'failed';
  }

  /* The anchor of the selection's words, which saves the page first when
     only the draft holds them. */
  async function anchorWords(words: SelectedWords | null): Promise<TrayAnchor | NoAnchor> {
    if (!words) return 'empty';
    if (words.kind === 'stored') return anchorOn(words.offsets) ?? 'empty';
    const kept = surface.draft?.hold();
    if (!kept) return 'empty';
    try {
      return await storeHeld(kept);
    } finally {
      kept.release();
    }
  }

  useEffect(() => {
    if (!attached || !connected) return;
    const follow = () => {
      const box = surface.toolbarBox();
      const next = box && { box, formats: surface.draft?.formats() ?? null };
      setToolbar(shown => sameToolbar(shown, next) ? shown : next);
    };
    /* Once Cowork reconnects, the toolbar shows over a selection that is
       still there, though no selection event came. */
    follow();
    return surface.watchSelection(follow);
  }, [attached, connected, surface]);

  /* Saves the selection as a highlight, and clears the selection once the
     save succeeds, unless the user selected something else meanwhile. */
  function highlight(): boolean {
    const current = latest.current;
    const selection = surface.selection();
    const words = selection?.words();
    if (!current?.connected || !selection || !words) return false;
    setRefusal(null);
    void anchorWords(words).then(async anchor => {
      if (typeof anchor === 'string') {
        if (anchor !== 'empty') setRefusal(anchor);
        return;
      }
      if (await current.onHighlight(anchor) && selection.isCurrent()) surface.clearSelection();
    });
    return true;
  }

  /* Opens the box in the key's or the click's own task, with focus in its
     field, so the next letter the user types lands in the note and never
     over the words they selected. */
  function openNote(kind: NoteBoxState['kind'] = 'note'): boolean {
    if (!latest.current?.connected) return false;
    const selection = surface.selection();
    const words = selection?.words();
    if (!selection || !words) return false;
    const anchor = words.kind === 'stored' ? anchorOn(words.offsets) : null;
    const kept = words.kind === 'draft' ? surface.draft?.hold() ?? null : null;
    if (!anchor && !kept) return false;
    opened.current += 1;
    const box: NoteBoxState = {
      kind, id: opened.current, pageId, anchor, held: kept, at: selection.box,
      quote: anchor ? quoteOf(anchor) : words.kind === 'draft' ? words.quote : '',
    };
    flushSync(() => {
      setToolbar(null);
      setNoteBox(box);
    });
    return true;
  }

  function pickText(thread: LibraryThread | null) {
    setToolbar(null);
    surface.clearSelection();
    setPicking(thread && { thread });
    surface.focus();
  }

  async function attachHere() {
    const threads = latest.current?.threads;
    const selection = surface.selection();
    if (!canPlace || !connected || !selection) return;
    setRefusal(null);
    if (noteBox?.needsSelection) {
      const { id } = noteBox;
      const anchor = await anchorWords(selection.words());
      if (typeof anchor === 'string') {
        if (anchor !== 'empty') setRefusal(anchor);
        return;
      }
      setNoteBox(box => box?.id === id
        ? { ...box, anchor, quote: quoteOf(anchor), at: selection.box, needsSelection: false } : box);
      surface.clearSelection();
      return;
    }
    if (!picking || picking.saving || !threads) return;
    const { thread } = picking;
    setPicking({ thread, saving: true });
    const anchor = await anchorWords(selection.words());
    const refused = typeof anchor === 'string';
    if (refused && anchor !== 'empty') setRefusal(anchor);
    const ok = !refused && await threads.change(thread, 'reanchor', anchor.version, anchor);
    setPicking(current => current?.thread === thread ? (ok ? null : { thread, failed: !refused }) : current);
    if (ok && selection.isCurrent()) surface.clearSelection();
  }

  function selectedText(words: SelectedWords | null): string | null {
    const now = words && surface.text();
    if (!words || !now) return null;
    return (words.kind === 'draft' ? words.quote : now.rendered.text.slice(words.offsets.start, words.offsets.end)).trim() || null;
  }

  /* Opens Capture on the selected words, all of them, with the page and the
     line the selection starts on. Capture names the page under the quote.
     Words only the draft holds have no line yet, and a to-do saves nothing. */
  function openTodo(): boolean {
    const words = surface.selection()?.words();
    const now = words && surface.text();
    const quote = selectedText(words ?? null);
    if (!words || !now || !quote) return false;
    const stored = words.kind === 'stored' ? words.offsets : null;
    const line = stored ? anchorFromRange(now.rendered, stored, { page_id: pageId, version: now.version }).block_line : 0;
    setToolbar(null);
    openCapture({ quote, origin: { page_id: pageId, session_id: null, url: null, line: line >= 1 ? line : null } });
    return true;
  }

  const passage = usePassageSession(tray?.newSession ?? null, toolbar ? version : undefined, () => {
    const words = surface.selection()?.words();
    if (words?.kind === 'stored') return anchorOn(words.offsets);
    const earlier = words?.earlier;
    return earlier ? anchorFromRange(earlier.rendered, earlier.offsets, { page_id: pageId, version: earlier.version }) : null;
  });
  /* The words, trimmed, and where they show in the window. */
  const newSession = useNewSessionItem(passage.session, () => {
    const selection = surface.selection();
    const text = selection && selectedText(selection.words());
    if (!text) return;
    const scroller = surface.scroller();
    const view = scroller?.getBoundingClientRect();
    const { box, range } = selection;
    setToolbar(null);
    passage.session?.open(range?.getBoundingClientRect() ?? new DOMRect((view?.left ?? 0) + box.left, (view?.top ?? 0) + box.top - (scroller?.scrollTop ?? 0),
      0, box.bottom - box.top), { text, source: 'findings' }, { ...(range && { range: range.cloneRange() }) });
  });

  function closeNote() {
    setNoteBox(null);
    surface.focus();
  }

  const pickingText = Boolean(picking || noteBox?.needsSelection);
  function cancelPick(): boolean {
    if (!pickingText) return false;
    pickText(null);
    return true;
  }
  function run(action: SelectionAction): boolean {
    if (pickingText || !attached) return false;
    switch (action) {
      case 'highlight': return highlight();
      case 'note': return openNote();
      case 'todo': return openTodo();
    }
  }
  useImperativeHandle(actions, () => ({ run, cancelPick }));

  /* ] takes Option, since German, Italian, Spanish and French Mac layouts
     type it with Option, and Chromium reports it as ']' with altKey set.
     The selection's keys read their letter as Factory's other letter keys
     do (FactoryKeysHost), so Caps Lock still counts. */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = latest.current;
    if (!current || !acceptsFactoryShortcut(event.nativeEvent)) return;
    if (event.key === 'Escape' && cancelPick()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (pickingText) return;
    const command = event.metaKey || event.ctrlKey;
    if (event.key === 'Enter' && command && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      current.onSend();
      return;
    }
    if (event.key === ']' && !command) {
      event.preventDefault();
      current.onToggle();
      return;
    }
    if (event.altKey || !event.shiftKey) return;
    const letter = event.key.toUpperCase();
    /* ⇧C with words selected here quotes them with their page and line, so
       Factory's own ⇧C (FactoryKeysHost) must not open a second box. With
       nothing selected, the key goes on to it. */
    const action = SELECTION_ACTIONS.find(name => SELECTION_KEYS[name] === letter);
    if (action && (command || action === 'todo') && run(action)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  const containerProps = attached ? { tabIndex: 0, 'data-reader-tray': '', onKeyDown } : {};
  const overlay = attached && <>
    <div ref={numbersRef} aria-hidden="true" className="library-tray-mark-numbers" />
    {toolbar && connected && (!noteBox || noteBox.needsSelection) && <SelectionToolbar at={toolbar.box} container={surface.scroller()}
      formats={toolbar.formats && surface.draft ? {
        ...toolbar.formats, onFormat: format => surface.draft?.format(format), onStyle: style => surface.draft?.style(style),
      } : undefined}
      onHighlight={highlight} onNote={() => openNote()}
      onComment={rows && canPlace ? () => openNote('comment') : undefined} onTodo={openTodo} newSession={newSession} onMore={passage.readWriter}
      onLeave={() => surface.focus()} alert={refusal && t('tray.draft.' + refusal)}
      picking={pickingText} saving={picking?.saving} failed={picking?.failed}
      onAttach={attachHere} onCancel={() => pickText(null)} />}
    {noteBox && <NoteBox key={noteBox.id} state={noteBox} container={surface.scroller()}
      connected={connected && (noteBox.kind === 'note' || Boolean(rows && canPlace))} onClose={closeNote}
      onStore={async () => {
        const anchor = noteBox.held ? await storeHeld(noteBox.held) : 'failed';
        return anchor === 'empty' ? 'failed' : anchor;
      }}
      onAdd={async (anchor, note, requestId) => {
        const result = noteBox.kind === 'comment'
          ? await latest.current?.threads?.create(anchor, note, requestId) ?? 'rejected'
          : await latest.current?.onNote(anchor, note) ? 'accepted' : 'unknown';
        /* A save that answers after its box closed, as when the page changed,
           leaves the user's selection and focus where they are now. A box
           that moved meanwhile keeps its id, so it still closes. */
        if (result === 'accepted' && openBox.current?.id === noteBox.id) {
          surface.clearSelection();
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

interface NoteBoxProps {
  state: NoteBoxState;
  /* The box the page's text scrolls in, or null before it shows. */
  container: HTMLElement | null;
  /* False while Cowork reconnects, which holds Add note back. */
  connected: boolean;
  onClose: () => void;
  /* Saves the page for words only its draft holds, and answers their anchor
     on the version that save made. */
  onStore: () => Promise<TrayAnchor | Exclude<DraftSave, 'saved'>>;
  onAdd: (anchor: TrayAnchor, note: string, requestId: string) => Promise<ThreadWriteResult>;
}

/* The note box under a selection: the quote, the note and Add note. */
function NoteBox({ state, container, connected, onClose, onStore, onAdd }: NoteBoxProps) {
  const { t } = useTranslation('factory');
  const { t: library } = useTranslation('factoryLibrary');
  const comment = state.kind === 'comment';
  const request = useRef<{ text: string; id: string; anchor: TrayAnchor } | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<Exclude<DraftSave, 'saved'> | 'add' | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (dialog.current) placeBox(dialog.current, state.at, container, NOTE_BOX_GAP);
  }, [state.at, container]);
  useLayoutEffect(() => { field.current?.focus({ preventScroll: true }); }, []);
  async function add() {
    setSaving(true);
    setFailed(null);
    const text = note.trim();
    if (request.current?.text !== text) {
      const anchor = state.anchor ?? await onStore();
      if (typeof anchor === 'string') {
        setSaving(false);
        setFailed(anchor);
        return;
      }
      request.current = { text, id: crypto.randomUUID(), anchor };
    }
    const result = await onAdd(request.current.anchor, text, request.current.id);
    if (result === 'rejected') request.current = null;
    setSaving(false);
    if (result !== 'accepted') setFailed('add');
  }
  /* Esc from the box bubbles to the wrapper, which only catches it. */
  return <div role="presentation" className="contents" onKeyDown={event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (!comment || !saving) onClose();
  }}>
    <div ref={dialog} role="dialog" aria-label={comment ? library('margin.newComment') : t('tray.noteBox.label')} className="library-tray-note">
      <p className="library-tray-note__quote">{state.quote}</p>
      <textarea ref={field} aria-label={comment ? library('margin.comment') : t('tray.noteBox.note')} readOnly={saving} value={note} maxLength={comment ? undefined : TRAY_NOTE_MAX_CHARS}
        onChange={event => setNote(comment ? limitThreadText(event.target.value) : event.target.value)} />
      {comment && <p className="m-0 text-xs text-ink-2">{library('margin.private')}</p>}
      {state.needsSelection && <p role="status">{library('margin.pickComment')}</p>}
      {failed && <p role="alert" className="library-tray-note__error">
        {failed !== 'add' ? t('tray.draft.' + failed) : comment ? library('margin.failed') : t('tray.noteBox.failed')}</p>}
      <div className="library-tray-note__actions">
        {comment && <Button size="sm" variant="subtle" disabled={saving} onClick={onClose}>{library('history.cancel')}</Button>}
        <Button size="sm" variant="primary" disabled={saving || !connected || state.needsSelection || !note.trim()} onClick={add}>
          {comment ? library('margin.addComment') : t(saving ? 'tray.noteBox.adding' : 'tray.noteBox.add')}</Button>
      </div>
    </div>
  </div>;
}
