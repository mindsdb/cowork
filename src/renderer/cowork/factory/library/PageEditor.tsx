import {
  Suspense, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ReactNode, type Ref, type RefObject,
} from 'react';
import type { Extension } from '@codemirror/state';
import { Check } from 'lucide-react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { LIBRARY_MAX_BODY_BYTES } from '../../../../shared/factory-contract';
import Button from '../../components/ui/Button';
import LazyLivePreviewEditor from '../../components/markdown/LazyLivePreviewEditor';
import type { MarkdownEditorHandle, MarkdownEditorProps, ReadingBand } from '../../components/markdown/MarkdownEditor';
import type { SpecialCharacterName } from '../../components/markdown/markdownEditorSpecialChars';
import { joinFileText, splitFileText, type EditorText, type LineSeparator } from '../../components/markdown/markdownEditorText';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { ClashActionsContext, type ClashActions } from './clashView';
import { DraftDiff } from './DraftDiff';
import { opensWithFrontmatter } from './draftMerge';
import { EditNotice } from './EditNotice';
import { EditorSurface } from './editorSurface';
import { EditorTray } from './EditorTray';
import { reportClosingSaveFailure } from './closingSaveFailures';
import { ImageZoomProvider } from './ImageZoom';
import {
  currentHeading, headingLine, markdownHeadings, sameHeadings, type HeadingOptions, type MarkdownHeading,
} from './markdownHeadings';
import { clearPageDraft, readPageDraft, type PageDraft } from './pageDraft';
import { setViewEditMark, type PageEditMark } from './pageEditMarks';
import { setViewEditSave } from './pageEditSaves';
import { editorImagePhrases, uploadPastedImage, type ImageEditor } from './imageIntake';
import { pageImagePaste, PendingPastes } from './pageImagePaste';
import { PageJoins, usePageJoins, type ClashDiff } from './pageJoins';
import { LibraryImageContext } from './pageImages';
import { attachmentNameOf, pageGroup, readPage, readVersion, type PageDetail } from './pages';
import { formatMegabytes } from './sourcePages';
import type { StatusLine, TextPlace } from './StatusRegion';
import type { ReaderTray } from './trayReader';
import type { DraftSave } from './traySurface';
import { useNewerVersion } from './useNewerVersion';
import { usePageImages } from './usePageImages';
import {
  DRAFT_IDLE_MS, holdPageSaves, recordLandedSave, settledPageSaves, usePageSave, type SaveFailure, type SaveOutcome, type SaveState, type StoredBody,
} from './usePageSave';
import type { VersionList } from './useVersionList';
import { WorkspaceViewContext } from '../workspace/workspaceViewContext';

export interface PageEditView extends Pick<PageEditHandle, 'saveBeforeArchive'> {
  /* The draft's save state for the page's bar. Its live text is in the
     page from the start so a screen reader announces each change. */
  statusText: ReactNode;
  /* The lines for the status region over the body. */
  notices: StatusLine[];
  /* The place of the editor's text on screen, for what moves it: the lines
     over it, and a diff of the page's own in its place. */
  place: TextPlace;
  /* The editor, which fills the rest of the page's height, or a clash's diff
     in its place, which takes its own height. */
  body: ReactNode;
  /* The lines that only a screen reader gets, for a status region of their
     own, so a line that comes or goes moves nothing on the page. */
  spoken: StatusLine[];
  /* The version the draft builds on. */
  baseVersion: number;
  /* What the draft holds that isn't saved yet, as the workspace's mark reads
     it, or null when there is nothing to save. */
  mark: PageEditMark | null;
  /* Saves the draft, and answers what the save left. */
  save: () => Promise<SaveOutcome>;
  /* The outline of the editor's text, for the page's "On this page" beside
     the editor. Null while a draft the window holds is checked, and while a
     clash's diff shows in the editor's place. */
  outline: PageEditOutline | null;
}

/* The outline of the text in the editor. */
export interface PageEditOutline {
  /* The headings of the editor's text as it stands, top to bottom. */
  headings: readonly MarkdownHeading[];
  /* The line of the heading the editor's reading band is in, or null for a
     text with no heading. */
  current: number | null;
  /* Puts the editor's caret at the start of a heading's line, scrolls that
     line to the editor's top and focuses the editor. The heading stays
     current until the reading band moves. */
  reveal: (line: number) => void;
}

/* What the page asks of its edit session. */
export interface PageEditHandle {
  /* Focuses what shows in the editor's place: the editor, or the button
     that closes the diff there. */
  focus(): void;
  /* Saves the draft, as the bar's Cmd-S does, and answers what the save left. */
  save(): Promise<SaveOutcome>;
  /* Archive leaves an untouched recovery or a conflicting draft local. */
  saveBeforeArchive(): Promise<unknown>;
  /* Keep the local draft when its page becomes read-only mid-edit. */
  suspendAutoSave(): void;
}

export interface PageEditSessionProps extends Pick<MarkdownEditorProps,
  'sourceMode' | 'onLibraryLink' | 'readerPageId' | 'onScrollPosition'
> {
  navigationTarget?: MarkdownEditorProps['navigationTarget'] & { heading?: string; fallbackHeading?: string };
  /* The page as the session found it. The session reads it once, when
     it mounts, so a later read of the page never changes the editor's text. */
  page: PageDetail;
  /* The page's head now, as the Library list knows it. */
  headVersion: number;
  /* Share Activity's list when the page already has one. */
  history?: VersionList;
  /* The page's writer's name, and the writer's session. A `session` version
     another session saved names that session's agent. */
  agent: string | null;
  writerSessionId: string | null;
  connected: boolean;
  /* The page is on screen, so a newer version can join its text. A User
     story's restored draft starts its idle timer then too. A Library page
     keeps the draft until the user edits, saves or discards it. */
  visible?: boolean;
  /* A diff of the page's own hides the editor. A newer version waits until the
     editor shows again, since a join keeps the user's row where it is. */
  covered?: boolean;
  /* Whether the editor takes focus as it opens. A Library page and a User
     story open with false, so a click in the text places the caret. */
  focusOnOpen?: boolean;
  /* How long after the last change the draft saves itself, as usePageSave's
     `idleMs`. Without it, the draft waits DRAFT_IDLE_MS. */
  idleMs?: number;
  /* A restored draft the user hasn't touched saves by itself, after
     DRAFT_IDLE_MS on screen or as the page closes, as a work item's User
     story does. Without it, a Library page keeps that draft local. */
  savesRestoredDraft?: boolean;
  /* The line at the top of the view when the editor opens. */
  initialLine?: number;
  /* Whether an image pasted or dropped into the editor goes to the page's
     project Library folder, with its link in the text, and which words it
     shows (editorImagePhrases): `page` for a Library page's editor, whose
     paste keeps the page's words, and `note` for a work item's User story,
     which says the image "can be added". Without it, the editor takes no
     image. Read when the session mounts. */
  takesImages?: ImageEditor;
  /* The page's tray: the selection toolbar, the marks and the threads over
     the text. Whether there is one is read when the session mounts. */
  tray?: ReaderTray;
  /* The page as last read, whose version may be newer than the draft's own.
     The tray quotes the newest of the two. */
  latest?: PageDetail | null;
  handle?: Ref<PageEditHandle>;
  /* Called when Discard opens another text in the editor, so the page closes
     a diff of its own that covers it. */
  onBodyShown?: () => void;
  /* Another view took over the page. Called once this editor's closing
     save ends, or immediately if it kept its draft local. */
  onFinished: (outcome: SaveOutcome) => void;
  children: (edit: PageEditView) => ReactNode;
}

/* An edit session that holds its page's one editor in the window. */
interface OpenEdit {
  /* `handOverRestored` lets a User story include an untouched recovered
     draft in the closing save. Library pages keep these drafts local. */
  finish: (handOverRestored: boolean) => void;
  /* Saves the draft for something about to read the page, once the images on
     their way into it have their links in its text, and answers the page's
     newest stored text. */
  store: () => Promise<StoredEdit>;
  /* Takes `page`, whose newest version holds the draft's text, as the draft's
     save. Answers false where the draft may still differ: its opening is
     still checking it, or an image is on its way into it. So it does where
     that save lacks the words of a version the draft clashes with. */
  takeLanded: (page: PageDetail) => boolean;
  /* Whether its draft waits on an open clash. */
  hasClash: () => boolean;
}

/* What an edit's store() left: the page's newest stored text, or why the
   draft isn't in it. */
export interface StoredEdit {
  save: DraftSave;
  stored: StoredBody | null;
  /* The page's own file, whose card in the text reads as its name. */
  attachmentName?: string;
}

/* The open edit session of each page. The window can mount one page in more
   than one view, and each of them could open an editor, which would write
   the one draft the window keeps of the page. */
const openEdits = new Map<string, OpenEdit>();

/* The pages an edit is about to open on, each with the claim of the wait that
   will open it. Each wait claims with a claim of its own, and the newest
   claim wins: a wait opens its edit only while its claim still holds, and
   lets go of its own claim alone. A page that mounts in the same commit as
   another of the page sees the claim, so only one of them opens the
   restored draft. */
const claimedEdits = new Map<string, object>();

/* Claims the page for the edit the wait that holds `claim` is about to open. */
export function claimPageEdit(pageId: string, claim: object): void {
  claimedEdits.set(pageId, claim);
}

/* Whether `claim` is still the page's newest claim. */
export function holdsPageEditClaim(pageId: string, claim: object): boolean {
  return claimedEdits.get(pageId) === claim;
}

/* Whether an edit of the page is open in the window, or a wait holds a
   claim to open one. */
export function pageEditInUse(pageId: string): boolean {
  return openEdits.has(pageId) || claimedEdits.has(pageId);
}

/* Ends `claim` on the page, when it still holds it. */
export function releasePageEdit(pageId: string, claim: object): void {
  if (claimedEdits.get(pageId) === claim) claimedEdits.delete(pageId);
}

function finishOpenEdit(pageId: string, handOverRestored: boolean): void {
  const open = openEdits.get(pageId);
  if (!open) return;
  openEdits.delete(pageId);
  open.finish(handOverRestored);
}

/*
 * Let the next view take over the page's one editor. It waits for the
 * closing save before choosing its base, then restores any local draft
 * left behind by a conflict, an untouched recovery or a failed save.
 */
export function finishPageEdit(pageId: string): void {
  finishOpenEdit(pageId, true);
}

/*
 * Saves the page's open edit session, if there is one, once each image
 * pasted or dropped into it has its link in the draft and a newer version that
 * waits has joined it. It also waits for the save of an edit that just closed,
 * so a read of the page that follows holds what the user typed. A to-do's
 * Start reads its note after this, and Plan's Sign off and a ticket's Create
 * wait for their User story's. It answers false while the page's newest version
 * lacks words of the user's: a save failed, a clash is open, a newer version
 * can't join yet, or an edit that is opening still checks the draft it found.
 * hasOpenClash() then tells a clash from the rest.
 */
export async function saveOpenPageEdit(pageId: string): Promise<boolean> {
  const left = await openEdits.get(pageId)?.store();
  await settledPageSaves(pageId);
  if (readPageDraft(pageId) === null) return left?.save !== 'newer';
  /* An open edit's own save compared its draft with the page. */
  return !openEdits.has(pageId) && await endLandedDraft(pageId);
}

/*
 * Reads the page once, and ends the window's draft of it when the page's
 * newest version holds the draft's text, as when a save landed and its answer
 * was lost. Answers whether the window holds no draft of the page any more.
 */
async function endLandedDraft(pageId: string): Promise<boolean> {
  const page = await readPage(pageId, new AbortController().signal).catch(() => null);
  const draft = readPageDraft(pageId);
  if (draft === null) return true;
  if (page === null || !holdsPageText(draft, page)) return false;
  const edit = openEdits.get(pageId);
  if (edit) return edit.takeLanded(page);
  /* A version between the draft's base and its save is one that the save
     replaced. The draft stays for the page's next edit, which joins it. */
  if (page.version - 1 <= draft.baseVersion) clearPageDraft(pageId);
  recordLandedSave(pageId, page.version, draft.baseVersion);
  return true;
}

/* Whether the window's draft of the page waits on an open clash, in an edit
   that is open or one that closed with it. */
export function hasOpenClash(pageId: string): boolean {
  const edit = openEdits.get(pageId);
  return edit ? edit.hasClash() : readPageDraft(pageId)?.clash !== undefined;
}

/* Whether an edit of the page is open in the window. */
export function hasOpenPageEdit(pageId: string): boolean {
  return openEdits.has(pageId);
}

/*
 * Stores the page's open edit before its words go to an agent, and answers
 * the text that is stored then. Null when no edit of the page is open, so
 * the page as last read is the newest there is.
 */
export async function storeOpenPageEdit(pageId: string): Promise<StoredEdit | null> {
  return await openEdits.get(pageId)?.store() ?? null;
}

function newerBody(one: StoredBody | null, other: StoredBody | null): StoredBody | null {
  return one && other ? (other.version > one.version ? other : one) : one ?? other;
}

/* The version an open edit's draft builds on. */
interface EditBase {
  version: number;
}

/* The base of each page's open edit while its draft holds a change that isn't
   saved, for a place outside the edit that says the page moved on under it. */
const editBases = new Map<string, EditBase>();
const editBaseListeners = new Set<() => void>();

function subscribeToEditBases(listener: () => void): () => void {
  editBaseListeners.add(listener);
  return () => { editBaseListeners.delete(listener); };
}

/* Publishes the base until the returned function runs. An edit that ends
   after the page's next edit published its own base leaves that one. */
function publishEditBase(pageId: string, version: number): () => void {
  const base: EditBase = { version };
  editBases.set(pageId, base);
  for (const listener of editBaseListeners) listener();
  return () => {
    if (editBases.get(pageId) !== base) return;
    editBases.delete(pageId);
    for (const listener of editBaseListeners) listener();
  };
}

/* The version the page's open edit builds on while its draft holds a change
   that isn't saved, or undefined when no edit holds one. */
export function usePageEditBase(pageId: string): number | undefined {
  return useSyncExternalStore(subscribeToEditBases, () => editBases.get(pageId)?.version);
}

/* What the editor shows. `checking`: a draft on another version than the
   page's waits for that version's stored body, which says whether it holds
   a change. `open`: the editor's document. `docKey` names it, and a new key
   opens `file` in a new document. `restoredAt` is when the restored draft
   was written, while its notice shows. */
type Opening =
  | { kind: 'checking'; docKey: number; draft: PageDraft }
  | { kind: 'open'; docKey: number; file: EditorText; restoredAt: number | null };

/* What shows in the editor's place. The editor stays mounted under the diff of
   a clash, hidden, so its text, its undo history, its caret and its scroll
   place stay. `focus` says when the editor takes focus as it shows again:
   `always` after a button in the page closed the diff, and `ifLost` when the
   diff went away with focus inside it. */
type EditBody =
  | { kind: 'editor'; focus?: 'always' | 'ifLost' }
  | ({ kind: 'diff' } & ClashDiff);

/* What changed last about the open clashes: the first one opened, more of them
   opened beside it, or some closed and `open` are left. */
interface ClashNews {
  open: number;
  turn: number;
  words: 'opened' | 'openedMore' | 'left';
}

/* The page's draft as the edit found it. `unchanged`: it holds the page's
   text, so it holds no change. */
interface FoundDraft {
  draft: PageDraft | null;
  unchanged: boolean;
}

/* Each English name of a character the editor's placeholders stand for
   (markdownEditorSpecialChars' SPECIAL_CHARACTER_NAMES), with its key under
   edit.phrases.names. The editor's phrases carry each translated name under
   its English one, as they carry CodeMirror's other words, and the editor
   names a placeholder's character with it in its title and aria-label. The
   type keeps this table to exactly the editor's names. */
const CONTROL_CHARACTER_NAMES: Readonly<Record<SpecialCharacterName, string>> = {
  'null': 'null',
  'bell': 'bell',
  'backspace': 'backspace',
  'newline': 'newline',
  'vertical tab': 'verticalTab',
  'carriage return': 'carriageReturn',
  'escape': 'escape',
  'zero width space': 'zeroWidthSpace',
  'left-to-right mark': 'leftToRightMark',
  'right-to-left mark': 'rightToLeftMark',
  'line separator': 'lineSeparator',
  'paragraph separator': 'paragraphSeparator',
  'left-to-right override': 'leftToRightOverride',
  'right-to-left override': 'rightToLeftOverride',
  'left-to-right isolate': 'leftToRightIsolate',
  'right-to-left isolate': 'rightToLeftIsolate',
  'pop directional isolate': 'popDirectionalIsolate',
  'zero width no-break space': 'zeroWidthNoBreakSpace',
  'object replacement': 'objectReplacement',
};

/* The failed saves no later attempt of the same text can land: the page is
   gone or archived, the Library refused the text itself, or the text lacks
   the signed plan (`user_story_signed`), which the newer version brings in
   as it joins. Retry shows for every other failure, which a later attempt
   can get past: the sidecar answers again, the disk frees up, the window gets
   its proof back, the Library updates, or the user trims the text. */
const RETRY_CANNOT_LAND: ReadonlySet<SaveFailure> = new Set<SaveFailure>(['not_found', 'invalid', 'user_story_signed']);

function draftFile(draft: PageDraft): EditorText {
  return { text: draft.text, separator: draft.separator, bom: draft.bom };
}

function restoredOpening(draft: PageDraft, docKey: number): Opening {
  return { kind: 'open', docKey, file: draftFile(draft), restoredAt: draft.savedAt };
}

/* A draft that holds the stored body of the version it started from holds no
   change. */
function holdsNoChange(draft: PageDraft, stored: StoredBody): boolean {
  return stored.version === draft.baseVersion && joinFileText(draftFile(draft)) === stored.body;
}

/* A draft that holds the page's text holds no change either, whatever
   version it started from, as when a save of it landed but its answer was
   lost before the window closed. After a race, the page's newest version is
   the user's own save, so it holds the draft's text and says nothing of the
   other version, which the draft still clashes with or has yet to join. */
function holdsPageText(draft: PageDraft, page: PageDetail): boolean {
  if (waitsOnVersion(draft) && page.version <= draft.baseVersion) return false;
  return joinFileText(draftFile(draft)) === page.body_markdown;
}

/* Whether the draft still has another writer's version to settle with, by a
   clash or a race. */
function waitsOnVersion({ clash, race }: PageDraft): boolean {
  return clash !== undefined || race !== undefined;
}

/* Whether the window holds a draft of the page that may hold a change, which
   an edit of the page restores. The draft of an edit open on the page, or
   about to open for another claim, is that edit's own: with no `claim`, any
   claim on the page holds the draft back, and with one, only that claim
   lets it through. */
export function holdsRestorableDraft(page: PageDetail, claim?: object): boolean {
  if (openEdits.has(page.page_id)) return false;
  if (claimedEdits.get(page.page_id) !== claim) return false;
  const draft = readPageDraft(page.page_id);
  return draft !== null && !holdsPageText(draft, page);
}

function withoutNotice(opening: Opening): Opening {
  return opening.kind === 'open' && opening.restoredAt !== null ? { ...opening, restoredAt: null } : opening;
}

/* Whether the editor holds a restored draft the user hasn't touched, which
   isn't in the saver yet. `keep` hands it over through `onKeep` and answers
   whether there was one to hand; `hold` records that the editor now holds
   one, or no longer does; `holds` tells which. `writtenAt` is when the user
   wrote the text, when that was before now. */
function useUntouchedDraft(initial: boolean, onKeep: (writtenAt?: number) => void) {
  const untouched = useRef(initial);
  const keep = useCallback((writtenAt?: number): boolean => {
    if (!untouched.current) return false;
    untouched.current = false;
    onKeep(writtenAt);
    return true;
  }, [onKeep]);
  const hold = useCallback((value: boolean) => {
    untouched.current = value;
  }, []);
  const holds = useCallback(() => untouched.current, []);
  return { keep, hold, holds };
}

/* The image extension of an editor that takes images, or none. It is made
   once, from the session's first render, since the editor reads its
   extensions when its view opens. `closedText` gets the text with a link
   that lands after the editor's view closed. */
function usePageImagePaste(
  pageId: string, takesImages: ImageEditor | undefined, pastes: PendingPastes, closedText: (text: string) => void,
): readonly Extension[] {
  const [extensions] = useState(() => (takesImages ? [pageImagePaste({
    upload: file => uploadPastedImage(pageId, file), phrases: action => editorImagePhrases(takesImages, action), pastes,
    closedText,
  })] : []));
  return extensions;
}

/* The outline of one of the editor's documents, which its Opening's docKey names. */
interface DocumentOutline {
  docKey: number;
  frontmatter?: boolean;
  headings: readonly MarkdownHeading[];
  /* The current heading's line, or null for a text with no heading. */
  current: number | null;
}

/* A heading the outline revealed. It stays current while the editor's
   reading band stays where the reveal left it, `band`, which is null until
   the editor reports it. */
interface RevealedHeading {
  line: number;
  band: ReadingBand | null;
}

/* A band of one line: a document's band at its opening line, until its editor reports one. */
function lineBand(line: number): ReadingBand {
  return { top: line, end: line };
}

function sameBand(one: ReadingBand, other: ReadingBand): boolean {
  return one.top === other.top && one.end === other.end;
}

function outlineOf(docKey: number, file: EditorText, band: ReadingBand, options: HeadingOptions): DocumentOutline {
  const headings = markdownHeadings(file.text, file.separator, options);
  return { docKey, frontmatter: options.frontmatter, headings, current: currentHeading(headings, band)?.line ?? null };
}

function withCurrent(outline: DocumentOutline, current: number | null): DocumentOutline {
  return current === outline.current ? outline : { ...outline, current };
}

/*
 * The outline of the editor's document. A new document starts over from its
 * own text, at the line it opens at. Each change of the text reads the
 * headings again, and the reading band the editor reports picks the current
 * heading by the reader's rule (currentHeading). A heading the outline
 * revealed stays current until the band moves from where the reveal left it,
 * as the reader keeps a heading it jumped to current: a page's last sections
 * can't scroll up to the editor's top, so the band alone would name an
 * earlier heading.
 * A change that moves no heading, and a band that keeps the current heading,
 * leave the state as it was, so typing in a paragraph or scrolling inside a
 * section draws nothing new. `options` say how the editor draws the text,
 * and can change when another writer adds or removes front matter.
 */
function useDocumentOutline(
  docKey: number, file: EditorText, initialLine: number | undefined, editor: RefObject<MarkdownEditorHandle | null>,
  options: HeadingOptions,
) {
  const band = useRef(lineBand(initialLine ?? 1));
  const revealed = useRef<RevealedHeading | null>(null);
  const [outline, setOutline] = useState(() => outlineOf(docKey, file, lineBand(initialLine ?? 1), options));
  if (outline.docKey !== docKey || outline.frontmatter !== options.frontmatter) setOutline(outlineOf(docKey, file, lineBand(1), options));

  /* Reads the headings of the editor's text after a change. A revealed
     heading that the change moved off its line is no longer kept current. */
  const readText = useCallback((text: string, separator: LineSeparator) => {
    const headings = markdownHeadings(text, separator, options);
    const kept = revealed.current;
    if (kept && !headings.some(heading => heading.line === kept.line)) revealed.current = null;
    const current = revealed.current?.line ?? currentHeading(headings, band.current)?.line ?? null;
    setOutline(shown => (sameHeadings(shown.headings, headings) ? shown : { ...shown, headings, current }));
  }, [options]);

  const readBand = useCallback((next: ReadingBand) => {
    band.current = next;
    const kept = revealed.current;
    if (kept) {
      if (kept.band === null || sameBand(kept.band, next)) {
        revealed.current = { line: kept.line, band: next };
        return;
      }
      revealed.current = null;
    }
    setOutline(shown => withCurrent(shown, currentHeading(shown.headings, next)?.line ?? null));
  }, []);

  const reveal = useCallback((line: number) => {
    revealed.current = { line, band: null };
    setOutline(shown => withCurrent(shown, line));
    editor.current?.revealLine(line);
  }, [editor]);

  return { headings: outline.headings, current: outline.current, readText, readBand, reveal };
}

/* The place on screen of the editor's text, noted before a diff hides the
   editor or the lines over it change. The text goes back there before the
   page paints with the editor in it: an element around the editor, such as the
   side a User story scrolls in, loses its place while a shorter diff shows. */
function useTextPlace(editor: RefObject<MarkdownEditorHandle | null>, isShown: boolean): TextPlace {
  const back = useRef<(() => void) | null>(null);
  const place = useMemo((): TextPlace => ({
    note: () => { if (isShown) back.current = editor.current?.keepPlace() ?? null; },
    putBack: () => {
      if (!isShown) return;
      back.current?.();
      back.current = null;
    },
  }), [editor, isShown]);
  useLayoutEffect(() => place.putBack(), [place]);
  return place;
}

/* Resolve the address once per visit. Editing above a heading moves its
   line, but only a fresh visit should move the reader to that line again. */
function useHeadingTarget(target: PageEditSessionProps['navigationTarget'], text: RefObject<string>) {
  const [addressed, setAddressed] = useState<PageEditSessionProps['navigationTarget']>();
  const { visit, heading, fallbackHeading } = target ?? {};
  useLayoutEffect(() => {
    if (!heading) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const line = headingLine(text.current, heading, fallbackHeading);
      setAddressed({ visit, heading, fallbackHeading, line, top: line === undefined ? 0 : undefined });
    });
    return () => { cancelled = true; };
  }, [text, visit, heading, fallbackHeading]);
  if (!heading) return target;
  return addressed?.heading === heading && addressed.visit === visit && addressed.fallbackHeading === fallbackHeading
    ? addressed : undefined;
}

/*
 * One edit of one page. It opens the page's draft when the window holds one,
 * else the page's text, saves the draft as usePageSave does, and joins the
 * versions that others save meanwhile into the text (PageJoins). It hands the
 * page the parts of its layout: the save text, the lines over the body and the
 * body.
 *
 * A restored draft the user hasn't touched isn't in the saver yet: the saver
 * sends what it holds as it closes, and React's development remount closes it
 * once at mount, which would save the draft before the user has seen it. On a
 * Library page, only a change or an explicit save hands it over, and reading
 * and leaving the page keep it local. A User story also hands it over after
 * DRAFT_IDLE_MS on screen and as it closes (`savesRestoredDraft`).
 */
export function PageEditSession({
  page, headVersion, history, agent, writerSessionId, connected, visible = true, covered = false, focusOnOpen = true, idleMs = DRAFT_IDLE_MS,
  initialLine, takesImages, tray, latest = null, handle, onBodyShown, onFinished, children,
  sourceMode, onLibraryLink, readerPageId, navigationTarget, onScrollPosition, savesRestoredDraft = false,
}: PageEditSessionProps): ReactNode {
  const { t } = useTranslation('factoryLibrary');
  const { t: tArtifacts } = useTranslation('artifacts');
  const { t: tReader } = useTranslation('factory');
  const [opened] = useState(page);
  const [{ draft, unchanged }] = useState((): FoundDraft => {
    const found = readPageDraft(page.page_id);
    return { draft: found, unchanged: found !== null && holdsPageText(found, page) };
  });
  const [opening, setOpening] = useState((): Opening => {
    /* Text that the user's own save holds is no unsaved draft, also when it
       was kept for the version that save raced. */
    if (draft === null || unchanged || holdsNoChange(draft, { version: opened.version, body: opened.body_markdown })) {
      return { kind: 'open', docKey: 0, file: splitFileText(opened.body_markdown), restoredAt: null };
    }
    /* A draft with a clash is one to keep, whatever its base holds. */
    return draft.clash !== undefined || draft.baseVersion === opened.version
      ? restoredOpening(draft, 0) : { kind: 'checking', docKey: 0, draft };
  });
  const startVersion = draft?.baseVersion ?? opened.version;
  const isOpen = opening.kind === 'open';
  const restoredShown = isOpen && opening.restoredAt !== null;
  const file = isOpen ? opening.file : draftFile(opening.draft);
  /* The outline reads the text as the editor draws it, so a front matter
     block lists no heading. */
  const frontmatter = useMemo(() => opensWithFrontmatter(file.text), [file.text]);
  const headingOptions = useMemo((): HeadingOptions => ({ frontmatter }), [frontmatter]);
  /* The editor's text, which the saver reads. It keeps the last text after
     the editor closes. */
  const textRef = useRef(file.text);
  const editor = useRef<MarkdownEditorHandle>(null);
  const documentOutline = useDocumentOutline(opening.docKey, file, initialLine, editor, headingOptions);
  const target = useHeadingTarget(isOpen ? navigationTarget : undefined, textRef);
  const editorBox = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const mounted = useRef(false);
  const [body, setBody] = useState<EditBody>({ kind: 'editor' });
  const isShown = visible && !covered && body.kind === 'editor';
  const place = useTextPlace(editor, isShown);
  /* A newer version waits, because the versions it needs couldn't be read. */
  const [joinFailed, setJoinFailed] = useState(false);
  const now = useNow();
  /* The pasted images on their way into the text, and whether something the
     user asked for waits for them. */
  const [pastes] = useState(() => new PendingPastes());
  const [waitingForPaste, setWaitingForPaste] = useState(false);
  /* Either the page read or the version list can learn about a newer save
     first. A save and a join check both, even after a paste. */
  const knownHead = useRef(headVersion);
  const newestKnown = useCallback(() => knownHead.current, []);
  const saver = usePageSave({
    pageId: opened.page_id,
    baseVersion: startVersion,
    baseBody: startVersion === opened.version ? opened.body_markdown : null,
    isRestored: draft !== null,
    clash: unchanged ? null : draft?.clash,
    race: unchanged ? null : draft?.race,
    joinedRace: unchanged ? null : draft?.joinedRace,
    separator: file.separator,
    bom: file.bom,
    getText: () => textRef.current,
    getHeadVersion: newestKnown,
    afterEdits: next => pastes.after(next),
    idleMs,
    listedIn: pageGroup(opened.kind) ? opened.project_id : undefined,
  });
  const {
    state, baseVersion, ownVersions, clash, stored, draftFailure,
    now: saverNow, noteChange, save: saveDraft, saveIfCurrent, retry, rebase, discard: discardDraft, takeLanded, takeLost, close, suspendAutoSave,
  } = saver;
  /* The live preview draws the page's images, as the reader does. They are
     asked for by the text each document opens with, never by the text as
     the user types: each new text asks again for every image, and an image
     typed in asks for itself as it shows. A new document's widgets render a
     commit after the document opens, once the editor's widget host reports
     them, so the images move to the new text a task later: the widgets
     first show the images the store holds, at their sizes, and then ask
     again, before the new text's prune drops the images it doesn't name.
     Moved in the commit that opens the document, the prune would run first
     and drop every image, and each would load again with no size kept. */
  const [images, setImages] = useState({ text: file.text, version: startVersion });
  useEffect(() => {
    // Another writer can replace the file at the same path without changing
    // the Markdown. Our own autosaves write only the text.
    if (ownVersions.has(baseVersion) || (images.version === baseVersion && images.text === file.text)) return;
    const move = setTimeout(() => setImages({ text: file.text, version: baseVersion }), 0);
    return () => clearTimeout(move);
  }, [file.text, baseVersion, ownVersions, images]);
  const pageImages = usePageImages(opened.page_id, opened.path, images.text, images.version);
  /* Hands a restored draft the user hasn't touched to the saver, which keeps
     it from here on. The restored notice and its Discard go with it. */
  const handOver = useCallback((writtenAt?: number) => {
    setOpening(withoutNotice);
    noteChange(writtenAt);
  }, [noteChange]);
  const { keep: keepRestored, hold: holdRestored, holds: holdsRestored } = useUntouchedDraft(restoredShown, handOver);
  /* The same for a save of the draft as the window found it. It keeps the time
     the draft was written, so a later restore of it names that time. */
  const keepUntouched = useCallback(() => keepRestored(draft?.savedAt), [keepRestored, draft]);
  /* The sidecar takes no save of a User story's draft from before the plan
     the user signed off. The list then names the plan's version, which joins. */
  const planRefused = state.kind === 'failed' && state.reason === 'user_story_signed';
  const { newer, versions } = useNewerVersion({
    pageId: opened.page_id, baseVersion, ownVersions, headVersion, connected, history, refused: planRefused,
  });
  const read = useMemo(() => latest && latest.page_id === opened.page_id && latest.version > 0
    ? { version: latest.version, body: latest.body_markdown } : null, [latest, opened]);
  const currentHead = Math.max(opened.version, headVersion, newer?.version ?? 0, read?.version ?? 0);
  useLayoutEffect(() => { knownHead.current = currentHead; }, [currentHead]);
  /* When a file becomes read-only, the editor closes before the session
     finishes waiting for uploads. Preserve the link in the local draft
     even then. Never replace the text of a newer editor. */
  const pasteExtensions = usePageImagePaste(opened.page_id, takesImages, pastes, text => {
    if (editor.current) return;
    textRef.current = text;
    if (!keepRestored()) noteChange();
  });
  /* Runs `next` once the edit's pastes have their links in the text, at
     once when none is on its way. Meanwhile the bar says "Saving image…". */
  const afterPastes = useCallback(<T,>(next: () => T | PromiseLike<T>): Promise<T> => {
    if (!pastes.pending()) return Promise.resolve(next());
    setWaitingForPaste(true);
    return pastes.after(() => {
      setWaitingForPaste(false);
      return next();
    });
  }, [pastes]);
  /* What joins newer versions to the text, whose extension the editor takes
     as it opens. */
  const [joins] = useState(() => new PageJoins(opened.page_id, saver, editor, { separator: file.separator, bom: file.bom }));
  usePageJoins(joins, {
    getHead: newestKnown, versions, read, isShown, idleMs,
    isRestored: holdsRestored, onJoined: joined, onChosen: endRestored, onFailed: setJoinFailed,
  });
  /* The tray's surface, whose keys and overlay the editor takes as it opens. */
  const [surface] = useState(() => tray ? new EditorSurface(opened.page_id, attachmentNameOf(opened)) : null);
  const extensions = useMemo(
    () => [...pasteExtensions, ...surface ? [surface.extension] : [], joins.extension], [surface, pasteExtensions, joins]);
  const phrases = useMemo(() => ({
    'Control character': t('edit.phrases.controlCharacter'),
    'Selection deleted': t('edit.phrases.selectionDeleted'),
    ...Object.fromEntries(Object.entries(CONTROL_CHARACTER_NAMES).map(([name, key]) => [name, t('edit.phrases.names.' + key)])),
  }), [t]);

  /* The restored line and its Discard go, and the draft is the user's own. */
  function endRestored() {
    holdRestored(false);
    setOpening(withoutNotice);
  }

  /* The editor holds a joined version. The page's images and its front matter
     follow the new text. Nothing is left of a restored draft whose text the
     newer version holds. */
  function joined(joinedFile: EditorText) {
    if (saverNow().stored?.body === joinFileText(joinedFile)) endRestored();
    setOpening(current => (current.kind === 'open' ? { ...current, file: joinedFile } : current));
  }

  /* The session holds the page's one editor in the window. The closing
     save waits for pasted links. A Library page leaves an untouched draft
     for its next editor to restore, even on a hand-off to another pane. */
  const finished = useRef(onFinished);
  useLayoutEffect(() => { finished.current = onFinished; }, [onFinished]);
  const latestStore = useRef<() => Promise<StoredEdit>>(null);
  const latestTakeLanded = useRef<(page: PageDetail) => boolean>(null);
  useEffect(() => {
    const edit: OpenEdit = {
      finish: handOverRestored => {
        joins.close();
        if (handOverRestored && savesRestoredDraft) keepUntouched();
        else holdRestored(false);
        void close().then(outcome => finished.current(outcome));
      },
      store: async () => ({
        ...await latestStore.current?.() ?? { save: 'failed', stored: null }, attachmentName: attachmentNameOf(opened),
      }),
      takeLanded: landed => latestTakeLanded.current?.(landed) ?? false,
      hasClash: () => saverNow().clash !== null,
    };
    finishOpenEdit(opened.page_id, false);
    openEdits.set(opened.page_id, edit);
    return () => {
      if (openEdits.get(opened.page_id) === edit) openEdits.delete(opened.page_id);
    };
  }, [opened, joins, keepUntouched, holdRestored, close, saverNow, savesRestoredDraft]);

  /* A draft that holds the page's text holds no change, and goes. On an older
     base it is a save whose answer never came, and the version before the
     page's newest one is what that save raced. */
  useEffect(() => {
    if (!unchanged) return;
    if (saverNow().baseVersion < opened.version) takeLanded(opened.version, opened.body_markdown);
    else clearPageDraft(opened.page_id);
  }, [unchanged, opened, saverNow, takeLanded]);

  /* Drops the page's draft and opens a stored version in a new document, with
     its byte order mark and line breaks, so nothing is left to save but what
     the join of a raced version brings. */
  const openVersion = useCallback((version: StoredBody) => {
    const next = splitFileText(version.body);
    holdRestored(false);
    textRef.current = next.text;
    discardDraft(version.version, version.body);
    joins.reset(next);
    setOpening(current => ({ kind: 'open', docKey: current.docKey + 1, file: next, restoredAt: null }));
  }, [discardDraft, joins, holdRestored]);

  /* A draft on another version opens once that version's body says whether
     it holds a change. When the body can't load, the draft opens anyway: it
     may hold the user's text, and a join reads the body again. */
  const checking = opening.kind === 'checking' ? opening.draft : null;
  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    const restore = (isSaved: boolean) => {
      textRef.current = checking.text;
      holdRestored(!isSaved);
      setOpening((current) => {
        const restored = restoredOpening(checking, current.docKey);
        return isSaved ? withoutNotice(restored) : restored;
      });
    };
    readVersion(opened.page_id, checking.baseVersion, controller.signal).then(({ version, body_markdown: base }) => {
      if (controller.signal.aborted) return;
      const isSaved = holdsNoChange(checking, { version, body: base });
      if (isSaved && checking.race === undefined) openVersion({ version: opened.version, body: opened.body_markdown });
      else {
        /* The saver learns its base's stored body, so a draft typed back to
           it saves nothing. */
        rebase(version, base, { separator: checking.separator, bom: checking.bom }, { clashes: [], restored: true, replaced: false });
        restore(isSaved);
      }
    }, () => {
      if (!controller.signal.aborted) restore(false);
    });
    return () => controller.abort();
  }, [checking, opened, openVersion, holdRestored, rebase]);

  /* A save reports its own failure in the save state, so the call below that
     a timer makes doesn't wait for it. A restored draft's two minutes run
     while the page shows, so a page restored in a hidden view keeps its line
     and Discard until the user sees them. So does one that waits on a clash,
     since it can't save. */
  const waitsOnClash = clash !== null;
  /* What a screen reader hears of the open clashes. Each change of their
     number is one more turn, so its line is a new one to the status region. */
  const openClashes = clash === null ? 0 : clash === 'damaged' ? 1 : clash.parts.length;
  const [clashNews, setClashNews] = useState<ClashNews>({ open: 0, turn: 0, words: 'opened' });
  if (clashNews.open !== openClashes) {
    const words = clashNews.open === 0 ? 'opened' : openClashes > clashNews.open ? 'openedMore' : 'left';
    setClashNews({ open: openClashes, turn: clashNews.turn + 1, words });
  }
  useEffect(() => {
    if (!savesRestoredDraft || !restoredShown || !visible || waitsOnClash) return;
    const timer = setTimeout(() => {
      keepUntouched();
      void saveDraft();
    }, DRAFT_IDLE_MS);
    return () => clearTimeout(timer);
  }, [savesRestoredDraft, restoredShown, visible, waitsOnClash, keepUntouched, saveDraft]);

  /* Leaving a User story saves its untouched restored draft too. The
     saver's own close covers every changed draft. The check waits one
     task: React's development remount unmounts and mounts again at once, and
     that must save nothing. Once the editor is gone, nothing on the page can
     say that its closing save failed, so the failure goes to the workspace,
     which shows it as a toast. Another edit of the page that holds the draft,
     open or about to open, says so itself with its restored line, so a
     failure while one does goes nowhere. A paste still on its way puts its
     link in the text first, and so in the closing save. */
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const { page_id: pageId, title } = opened;
      const left = new Promise<SaveOutcome | null>(resolve => {
        setTimeout(() => {
          if (mounted.current) return resolve(null);
          resolve(pastes.after(() => (savesRestoredDraft && keepUntouched() ? saveDraft() : close())));
        }, 0);
      });
      /* The next edit of the page, as another tab of its work item opens in
         this same commit, waits for a restored draft's save. A draft that
         waits on a clash or a newer version stays in the window, for that
         edit to restore. */
      if (savesRestoredDraft) holdPageSaves(pageId, left);
      void left.then(outcome => {
        if (outcome?.state.kind !== 'failed' || openEdits.has(pageId) || claimedEdits.has(pageId)) return;
        reportClosingSaveFailure({ id: crypto.randomUUID(), pageId, title });
      });
    };
  }, [keepUntouched, saveDraft, close, opened, pastes, savesRestoredDraft]);

  /* The diff shows a clash, so it goes when the clash does, and the editor
     takes its place back. */
  if (body.kind === 'diff' && !waitsOnClash) setBody({ kind: 'editor', focus: 'ifLost' });

  /* The button that opened or closed the diff goes with what it showed in, so
     focus goes to the diff's own button, and to the editor as it shows again. */
  useEffect(() => {
    if (body.kind === 'diff') {
      backButton.current?.focus();
      return;
    }
    const lost = !document.activeElement || document.activeElement === document.body;
    if (body.focus === 'always' || (body.focus === 'ifLost' && lost)) editor.current?.focus();
  }, [body]);

  function showEditor() {
    setBody({ kind: 'editor', focus: 'always' });
  }

  /* Focuses what shows in the editor's place: the editor, or Back to the draft. */
  function focusShown() {
    if (body.kind === 'editor') editor.current?.focus();
    else backButton.current?.focus();
  }

  const clashActions = useMemo((): ClashActions => ({
    agent, writerSessionId,
    showDiff: () => {
      void joins.diff().then((diff) => {
        if (!diff) return;
        place.note();
        setBody({ kind: 'diff', ...diff });
      });
    },
    keepYours: id => { void joins.keepYours(id); },
    takeTheirs: id => { void joins.useTheirs(id); },
  }), [agent, writerSessionId, joins, place]);

  /* Runs a save the user asked for, once any pending images have their links
     in the draft and the newer versions that wait have joined it. A restored
     draft the user hasn't touched goes with it, unless a clash holds it. */
  const saveJoined = useCallback(<T,>(send: () => Promise<T>): Promise<T> => afterPastes(async () => {
    await joins.joinNewer();
    if (saverNow().clash === null) keepUntouched();
    return send();
  }), [afterPastes, joins, saverNow, keepUntouched]);
  const save = useCallback((): Promise<SaveOutcome> => saveJoined(saveDraft), [saveJoined, saveDraft]);

  /* The newest stored text the window holds: the draft's own version, or the
     page as last read when someone else saved it since. */
  const newest = newerBody(stored, read);
  /* EditorTray places selections in its own layout effect, before the
     parent publishes this read to actions waiting for an upload. */
  const newestNow = useCallback(() => newerBody(saverNow().stored, read), [saverNow, read]);
  const latestBody = useRef(newestNow);
  useLayoutEffect(() => { latestBody.current = newestNow; }, [newestNow]);
  useLayoutEffect(() => {
    latestTakeLanded.current = landed => {
      if (!isOpen || pastes.pending()) return false;
      /* No save goes out while a clash is open, so a save that got no answer
         is from before it and lacks the other version's words. */
      if (saverNow().clash && takeLost(landed.version, landed.body_markdown)) return false;
      endRestored();
      takeLanded(landed.version, landed.body_markdown);
      joins.closeAll();
      return true;
    };
  });
  /* A draft that waits on a clash, or on a version that can't join yet, stays
     as it is: a save would leave that version's lines out of the page. A
     version that holds the draft's own text is its save, though. A version
     that arrives during the save may lack the words that save stored, so it
     joins, and a second save holds both. */
  const store = useCallback(async (): Promise<StoredEdit> => {
    const result = isOpen ? await saveJoined(saveIfCurrent) ?? await saveJoined(saveIfCurrent) : null;
    const held: DraftSave = saverNow().clash ? 'clash' : 'newer';
    const left: DraftSave = !result ? held : result.state.kind === 'failed' ? 'failed' : 'saved';
    const landed = left === 'saved' || (await endLandedDraft(opened.page_id) && !joins.missesSaves());
    return { save: landed ? 'saved' : left, stored: latestBody.current() };
  }, [isOpen, saveJoined, saveIfCurrent, saverNow, joins, opened]);
  useLayoutEffect(() => { latestStore.current = store; }, [store]);

  /* An untouched restored draft stays in the window, for Unarchive to find. */
  const saveBeforeArchive = () => afterPastes(async () => {
    await joins.joinNewer();
    return saveDraft();
  });
  useImperativeHandle(handle, () => ({ focus: focusShown, save, suspendAutoSave, saveBeforeArchive }));

  /* A join tells the saver itself, and it is no edit of the user's. */
  function changed(text: string, cause: 'edit' | 'join') {
    textRef.current = text;
    documentOutline.readText(text, joins.separator);
    if (cause === 'edit' && !keepRestored()) noteChange();
  }

  /* The newest version the window can read: the page's newest, or else the
     newest text it holds. */
  async function readNewest(): Promise<StoredBody> {
    const held = latestBody.current() ?? { version: opened.version, body: opened.body_markdown };
    if (held.version >= newestKnown()) return held;
    return readVersion(opened.page_id, newestKnown(), new AbortController().signal)
      .then(({ version, body_markdown: newestBody }) => ({ version, body: newestBody }), () => held);
  }

  /* Discard opens a new document, so a paste on its way lands first, and
     goes with the draft. */
  function discard() {
    void afterPastes(async () => {
      const version = await readNewest();
      if (!mounted.current) return;
      onBodyShown?.();
      openVersion(version);
      showEditor();
    });
  }

  function reason(failure: SaveFailure): string {
    if (failure === 'too_large') {
      return t('edit.reasons.too_large', { limit: formatMegabytes(LIBRARY_MAX_BODY_BYTES, 1024 * 1024, currentLocale()) });
    }
    return t('edit.reasons.' + failure);
  }

  function statusWords(shown: SaveState): string | null {
    if (!isOpen) return null;
    switch (shown.kind) {
      case 'clean':
      case 'saved': return t('edit.quietSaved');
      case 'saving': return t('edit.quietSaving');
      case 'unsaved':
        if (shown.clash) return t('edit.waitsOnClash');
        if (joinFailed) return t('edit.waitForMerge');
        return restoredShown ? tArtifacts('revisionBar.unsaved') : t('edit.quietSaving');
      case 'failed': return t('edit.notSaved', { reason: reason(shown.reason) });
    }
  }

  const shown: SaveState = restoredShown && !waitsOnClash ? { kind: 'unsaved' } : state;
  const words = waitingForPaste && !waitsOnClash ? t('edit.image.saving') : statusWords(shown);
  /* The workspace view that holds the edit marks a draft that isn't saved. */
  const viewKey = useContext(WorkspaceViewContext);
  const [markOwner] = useState(() => ({}));
  const mark: PageEditMark | null = shown.kind === 'saving' ? 'saving'
    : shown.kind === 'unsaved' || shown.kind === 'failed' ? 'unsaved' : null;
  useEffect(() => {
    if (viewKey !== null) setViewEditMark(viewKey, markOwner, mark);
  }, [viewKey, markOwner, mark]);
  useEffect(() => () => {
    if (viewKey !== null) setViewEditMark(viewKey, markOwner, null);
  }, [viewKey, markOwner]);
  /* The work item's Findings card reads the base. Typing changes neither the
     mark nor the base, so it publishes nothing. */
  const changedBase = mark === null ? null : baseVersion;
  useEffect(() => (changedBase === null ? undefined : publishEditBase(opened.page_id, changedBase)), [opened, changedBase]);
  /* The view offers the edit's save to the workspace's Cmd-S, which runs it
     while focus sits outside every view. */
  useEffect(() => {
    if (viewKey === null) return;
    setViewEditSave(viewKey, markOwner, () => { void save(); });
    return () => setViewEditSave(viewKey, markOwner, null);
  }, [viewKey, markOwner, save]);
  /* Keep the polite text mounted and Retry outside it, so an update
     reads the status alone. The page's title has no extra vertical padding. */
  const showCheck = isOpen && !waitingForPaste && (shown.kind === 'clean' || shown.kind === 'saved');
  const statusText = <span className={'block font-body text-[12.5px] ' + (waitsOnClash ? 'text-warning-text' : 'text-ink-3')}>
    <span aria-live="polite">
      {waitsOnClash && <span aria-hidden="true" className="mr-[5px] inline-block size-[7px] rounded-full bg-warning align-middle" />}
      {showCheck && <Check aria-hidden="true" size={13} className="mr-1 inline-block text-success-text" />}
      {words}
    </span>
    {shown.kind === 'failed' && !waitingForPaste && !newer && !joinFailed && !RETRY_CANNOT_LAND.has(shown.reason)
      && <Button size="sm" variant="subtle" className="-my-1 ml-2" onClick={() => {
        /* The save Retry starts takes Retry away, so focus goes back first. */
        focusShown();
        void retry();
      }}>{t('retry')}</Button>}
  </span>;

  /* Each line's key names what it says, so the status region announces a
     line once, when it first shows. */
  const notices: StatusLine[] = [];
  if (isOpen && opening.restoredAt !== null) {
    const restoredAt = new Date(opening.restoredAt).toISOString();
    notices.push({ key: 'restored', line: <EditNotice tone="neutral"
      actions={<Button size="sm" onClick={discard}>{t('edit.discard')}</Button>}>
      <span title={dateTitle(restoredAt, currentLocale())}>
        {t('edit.restored', { time: dayLabel(restoredAt, now, currentLocale()) })}
      </span>
    </EditNotice> });
  }
  if (joinFailed) {
    notices.push({ key: 'joinFailed', line: <EditNotice tone="warning"
      actions={<Button size="sm" onClick={() => {
        /* The read Retry starts takes this line away, so focus goes back first. */
        focusShown();
        joins.retry();
      }}>{t('retry')}</Button>}>
      {t('edit.newer.mergeFailed')}
    </EditNotice> });
  }
  if (draftFailure) {
    notices.push({ key: `storage:${draftFailure}`, line: <EditNotice tone="warning">
      {t(draftFailure === 'quota' ? 'edit.draftFull' : 'edit.draftUnavailable')}
    </EditNotice> });
  }
  /* The clash's own line has no role, since it stands in the editor. */
  const spoken: StatusLine[] = clashNews.open === 0 ? []
    : [{ key: `clash:${clashNews.turn}`, line: <span className="sr-only">{t('edit.clash.' + clashNews.words, { count: clashNews.open })}</span> }];

  const loading = <p className="m-0 font-body text-sm text-ink-3">{t('edit.loadingEditor')}</p>;
  const editorBody = opening.kind === 'checking' ? loading : <>
    <div ref={editorBox} className={body.kind === 'editor' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      {visible && target?.heading && target.line === undefined && <div role="alert" className="library-reader-notice">
        <span>{tReader('reader.sectionNotFound')}</span>{' '}
        <code>{`library:${opened.page_id}#${target.heading}`}</code>
      </div>}
      <Suspense fallback={loading}>
        {/* The preview's images read the page's images and open in the
            page's zoom view, as the reader's do. */}
        <LibraryImageContext.Provider value={pageImages}>
          <ImageZoomProvider pageId={opened.page_id} container={editorBox}>
            <ClashActionsContext.Provider value={clashActions}>
              <LazyLivePreviewEditor ref={editor}
                docKey={opened.page_id + ':' + opening.docKey} initialText={opening.file.text}
                initialLine={opening.docKey === 0 ? initialLine : undefined} onReadingBand={documentOutline.readBand}
                separator={opening.file.separator} onChange={changed} onSave={() => save()}
                sourceMode={sourceMode} onLibraryLink={onLibraryLink} readerPageId={readerPageId}
                navigationTarget={target} onScrollPosition={onScrollPosition}
                ariaLabel={t('edit.editorLabel')} hint={t('edit.hint', { title: opened.title })} phrases={phrases}
                focusOnOpen={focusOnOpen} frontmatter={frontmatter} extensions={extensions} className="min-h-0 flex-1" />
            </ClashActionsContext.Provider>
          </ImageZoomProvider>
        </LibraryImageContext.Provider>
        {surface && tray && body.kind === 'editor' && <EditorTray surface={surface} tray={tray} stored={newest} storedNow={newestNow} onStore={store} />}
      </Suspense>
    </div>
    {/* The diff takes its own height and no more. */}
    {body.kind === 'diff' && <div className="flex min-h-0 flex-col">
      <DraftDiff draft={body.draft} theirs={body.theirs} agent={agent} writerSessionId={writerSessionId}
        clashes={body.clashes} onClose={showEditor} backRef={backButton} />
    </div>}
  </>;

  /* The outline reads the document's own text, so it shows while the
     editor's code still loads, and the editor's box keeps its width from the
     first paint. A heading pressed before the editor shows reveals nothing. */
  const outline: PageEditOutline | null = isOpen && body.kind === 'editor'
    ? { headings: documentOutline.headings, current: documentOutline.current, reveal: documentOutline.reveal } : null;

  return children({ statusText, notices, spoken, body: editorBody, baseVersion, mark, save, saveBeforeArchive, outline, place });
}
