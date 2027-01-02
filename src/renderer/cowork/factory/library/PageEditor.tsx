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
import MarkdownEditor from '../../components/markdown/LazyMarkdownEditor';
import type { MarkdownEditorHandle, MarkdownEditorProps, ReadingBand } from '../../components/markdown/MarkdownEditor';
import type { SpecialCharacterName } from '../../components/markdown/markdownEditorSpecialChars';
import {
  breaksLinesWith, joinFileText, normalizeLineBreaks, splitFileText, splitLines, withoutLastLineBreak, yamlFrontmatterEnd,
  type EditorText, type LineSeparator,
} from '../../components/markdown/markdownEditorText';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { useNow } from '../inbox/useNow';
import { DraftDiff } from './DraftDiff';
import { EditNotice } from './EditNotice';
import { EditorSurface } from './editorSurface';
import { EditorTray } from './EditorTray';
import { mergeBase, wholeTextClash } from './mergeBase';
import { NewerVersionBar } from './NewerVersionBar';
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
import { LibraryImageContext } from './pageImages';
import { attachmentNameOf, pageGroup, readPage, readVersion, type PageDetail, type PageVersion, type PageVersionDetail } from './pages';
import type { RenderedSourceOptions } from './renderedSource';
import { formatMegabytes } from './sourcePages';
import type { StatusLine } from './StatusRegion';
import type { ReaderTray } from './trayReader';
import type { DraftSave } from './traySurface';
import { threeWayMerge, type MergeClash } from './threeWayMerge';
import { useNewerVersion } from './useNewerVersion';
import { usePageImages } from './usePageImages';
import {
  DRAFT_IDLE_MS, holdPageSaves, recordLandedSave, settledPageSaves, usePageSave, type SaveFailure, type SaveOutcome, type SaveState, type StoredBody,
} from './usePageSave';
import type { VersionList } from './useVersionList';
import { VersionDiff } from './VersionDiff';
import { WorkspaceViewContext } from '../workspace/workspaceViewContext';


export interface PageEditView extends Pick<PageEditHandle, 'saveBeforeArchive'> {
  /* The draft's save state for the page's bar. Its live text is in the
     page from the start so a screen reader announces each change. */
  statusText: ReactNode;
  /* The lines for the status region over the body. */
  notices: StatusLine[];
  /* The editor, which fills the rest of the page's height, or a diff in its
     place, which takes its own height. */
  body: ReactNode;
  /* The lines about the last save, for the status region after the body. */
  afterBody: StatusLine[];
  /* The version the draft builds on. */
  baseVersion: number;
  /* What the draft holds that isn't saved yet, as the workspace's mark reads
     it, or null when there is nothing to save. */
  mark: PageEditMark | null;
  /* Saves the draft, and answers what the save left. */
  save: () => Promise<SaveOutcome>;
  /* The outline of the editor's text, for the page's "On this page" beside
     the editor. Null while a draft the window holds is checked, and while a
     diff or the clash view shows in the editor's place. */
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
     that closes the diff or the clash view there. */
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
  /* A User story's restored draft starts its idle timer when visible.
     A Library page keeps the draft until the user edits, saves or discards it. */
  visible?: boolean;
  /* Whether the editor takes focus as it opens. A Library page and a User
     story open with false, so a click in the text places the caret. */
  focusOnOpen?: boolean;
  /* How long after the last change the draft saves itself, as usePageSave's
     `idleMs`. Without it, the draft waits DRAFT_IDLE_MS. */
  idleMs?: number;
  /* A clean Library page or User story follows the newest stored text, even
     a version with no parent. A dirty draft keeps its text and gets the
     newer-version notice. */
  followsNewer?: boolean;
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
  /* Draws the page in the editor's live preview, as MarkdownEditor's
     `livePreview` does, with a front matter block that opens the page read
     as YAML, its `frontmatter`. The text stays the file's text either way.
     Without it, the editor shows the Markdown as written. Read when the
     session mounts. */
  livePreview?: boolean;
  /* The page's tray: the selection toolbar, the marks and the threads over
     the text. The live preview's editor takes it, as a session without one
     shows neither. Whether there is one is read when the session mounts. */
  tray?: ReaderTray;
  /* The page as last read, whose version may be newer than the draft's own.
     The tray quotes the newest of the two. */
  latest?: PageDetail | null;
  handle?: Ref<PageEditHandle>;
  /* Called when a line's button shows something in the editor's place or
     changes the editor's text, so the page closes a diff of its own that
     covers the editor. */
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
  /* Saves the draft once the images on their way into it have their links
     in its text, as the session's own Save does. */
  save: () => Promise<void>;
  /* Stores the draft for something about to quote the page, and answers the
     page's newest stored text. */
  store: () => Promise<StoredEdit>;
  /* Takes `page`, whose newest version holds the draft's text, as the draft's
     save. Answers false where the draft may still differ: its opening is
     still checking it, or an image is on its way into it. */
  takeLanded: (page: PageDetail) => boolean;
}

/* What an edit's store() left: the page's newest stored text, or why the
   draft isn't in it. */
export interface StoredEdit extends RenderedSourceOptions {
  save: DraftSave;
  stored: StoredBody | null;
}

/* How the reader draws the page's text, for the code that reads a stored
   body as its rendered words. */
function renderedOptions(page: PageDetail): RenderedSourceOptions {
  return { attachmentName: attachmentNameOf(page), sharedFindings: page.is_findings_document };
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

export interface SaveOpenPageEditOptions {
  /* Whether the save may replace a newer version that the draft waits
     beside, unmerged. Without it, such a draft stays unsaved. */
  overNewer?: boolean;
}

/*
 * Saves the page's open edit session, if there is one, once each image
 * pasted or dropped into it has its link in the draft, and waits for the save
 * of an edit that just closed, so a read of the page that follows holds what
 * the user typed. A to-do's Start reads its note after this, and Plan's Sign
 * off and a ticket's Create wait for their User story's. It answers false
 * while the window still holds a draft that the page's newest version lacks: a
 * save failed, a newer version waits for its merge, or an edit that is opening
 * still checks the draft it found. The read that follows then gets the page as
 * it was stored.
 */
export async function saveOpenPageEdit(pageId: string, { overNewer = true }: SaveOpenPageEditOptions = {}): Promise<boolean> {
  const open = openEdits.get(pageId);
  if (open) await (overNewer ? open.save() : open.store());
  await settledPageSaves(pageId);
  if (readPageDraft(pageId) === null) return true;
  /* An open edit's own save or store compared its draft with the page. */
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
  clearPageDraft(pageId);
  recordLandedSave(pageId, page.version);
  return true;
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
  | { kind: 'open'; docKey: number; file: EditorText; restoredAt: number | null;
      place?: MarkdownEditorProps['initialPlace']; visit?: object };

/* What shows in the editor's place. The editor stays mounted, hidden, so
   its text and its undo history stay. `focus` says when the editor takes
   focus as it shows again: `always` after a button in the page closed what
   showed, and `ifLost` when what showed went away with focus inside it. The
   clash view's Back to the draft takes focus as the view opens, unless the
   user moved focus while Merge loaded its versions. */
type EditBody =
  | { kind: 'editor'; focus?: 'always' | 'ifLost' }
  | { kind: 'diff'; before: number; after: number }
  | { kind: 'clash'; draft: string; theirs: PageVersionDetail; clashes: MergeClash[] };

/* A merge of one newer version: on its way, or its versions failed to load. */
interface MergeRun {
  version: number;
  state: 'loading' | 'failed';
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
   the signed plan (`user_story_signed`), which Merge on the newer version's
   line brings in. Retry shows for every other failure, which a later attempt
   can get past: the sidecar answers again, the disk frees up, the window gets
   its proof back, the Library updates, or the user trims the text. */
const RETRY_CANNOT_LAND: ReadonlySet<SaveFailure> = new Set<SaveFailure>(['not_found', 'invalid', 'user_story_signed']);

function draftFile(draft: PageDraft): EditorText {
  return { text: draft.text, separator: draft.separator, bom: draft.bom };
}

function restoredOpening(draft: PageDraft, docKey: number): Opening {
  return { kind: 'open', docKey, file: draftFile(draft), restoredAt: draft.savedAt };
}

/* The version of a User story that holds the plan the user signed off last,
   as the Inbox's snapshot names it. Undefined for any other page, before a
   sign-off, and while the Inbox hasn't loaded. */
function useSignedVersion(pageId: string): number | undefined {
  return useInboxSnapshot()?.work_items.find(item => item.notes_page_id === pageId)?.signed_story_version ?? undefined;
}

/* A draft that holds the stored body of the version it started from holds no
   change. */
function holdsNoChange(draft: PageDraft, stored: StoredBody): boolean {
  return stored.version === draft.baseVersion && joinFileText(draftFile(draft)) === stored.body;
}

/* A draft that holds the page's text holds no change either, whatever
   version it started from, as when a save of it landed but its answer was
   lost before the window closed. */
function holdsPageText(draft: PageDraft, page: PageDetail): boolean {
  return joinFileText(draftFile(draft)) === page.body_markdown;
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
   one, or no longer does. */
function useUntouchedDraft(initial: boolean, onKeep: () => void) {
  const untouched = useRef(initial);
  const keep = useCallback((): boolean => {
    if (!untouched.current) return false;
    untouched.current = false;
    onKeep();
    return true;
  }, [onKeep]);
  const hold = useCallback((value: boolean) => {
    untouched.current = value;
  }, []);
  return { keep, hold };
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
 * else the page's text, saves the draft as usePageSave does, and offers the
 * newer versions others save meanwhile, with Show diff and Merge. It hands
 * the page the parts of its layout: the save text, the lines over the body,
 * the body and the lines after it.
 *
 * A restored draft the user hasn't touched isn't in the saver yet, so
 * Discard can drop it with no save: the saver has no way to drop a change it
 * was given, and React's development remount closes the saver once at mount,
 * which would save it. On a Library page, only a change or an explicit save
 * hands it over, and reading and leaving the page keep it local. A User
 * story also hands it over after DRAFT_IDLE_MS on screen and as it closes
 * (`savesRestoredDraft`).
 */
export function PageEditSession({
  page, headVersion, history, agent, writerSessionId, connected, visible = true, focusOnOpen = true, idleMs, followsNewer = false,
  initialLine, takesImages, livePreview: livePreviewAsked = false, tray, latest = null, handle, onBodyShown, onFinished, children,
  sourceMode, onLibraryLink, readerPageId, navigationTarget, onScrollPosition, savesRestoredDraft = false,
}: PageEditSessionProps): ReactNode {
  const { t } = useTranslation('factoryLibrary');
  const { t: tArtifacts } = useTranslation('artifacts');
  const { t: tReader } = useTranslation('factory');
  const [opened] = useState(page);
  /* The editor reads livePreview when it opens, so the session reads it once too. */
  const [livePreview] = useState(livePreviewAsked);
  /* True for a Library page and for a User story in its work item, whose
     editor works as a Library page's does. */
  const libraryPage = livePreview && followsNewer;
  /* Reading and leaving a Library page keep an untouched restored draft local. */
  const keepsRestoredLocal = libraryPage && !savesRestoredDraft;
  const [{ draft, unchanged }] = useState((): FoundDraft => {
    const found = readPageDraft(page.page_id);
    return { draft: found, unchanged: found !== null && holdsPageText(found, page) };
  });
  const [opening, setOpening] = useState((): Opening => {
    if (draft === null || unchanged) return { kind: 'open', docKey: 0, file: splitFileText(opened.body_markdown), restoredAt: null };
    return draft.baseVersion === opened.version ? restoredOpening(draft, 0) : { kind: 'checking', docKey: 0, draft };
  });
  const startVersion = draft !== null && !unchanged ? draft.baseVersion : opened.version;
  const file = opening.kind === 'open' ? opening.file : draftFile(opening.draft);
  /* The live preview reads front matter only when the text it opens with
     holds a closed block at its top whose lines read as YAML: a block that
     never closes would run to the text's end and take every line under it,
     and `---`, `Intro`, `---` is a rule and a heading in the reader. The
     outline reads the text as the editor draws it, so a front matter block
     lists no heading. */
  const frontmatter = useMemo(
    () => livePreview && yamlFrontmatterEnd(splitLines(file.text).map(withoutLastLineBreak)) > 0,
    [livePreview, file.text],
  );
  const headingOptions = useMemo((): HeadingOptions => ({ frontmatter }), [frontmatter]);
  /* The editor's text, which the saver and a merge read. It keeps the last
     text after the editor closes. */
  const textRef = useRef(file.text);
  /* The last stored body the window read: the base version's, or the one a
     merge read as its base. */
  const baseBody = useRef<StoredBody | null>({ version: opened.version, body: opened.body_markdown });
  const editor = useRef<MarkdownEditorHandle>(null);
  const documentOutline = useDocumentOutline(opening.docKey, file, initialLine, editor, headingOptions);
  const target = useHeadingTarget(opening.kind === 'open' ? navigationTarget : undefined, textRef);
  const editorBox = useRef<HTMLDivElement>(null);
  const showDiffButton = useRef<HTMLButtonElement>(null);
  const raceDiffButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const mergeLoad = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const [body, setBody] = useState<EditBody>({ kind: 'editor' });
  const [merge, setMerge] = useState<MergeRun | null>(null);
  /* The newer version a follow left to the newer line. */
  const [unfollowed, setUnfollowed] = useState<number | null>(null);
  /* The newer version a follow last started on, which it starts on once. */
  const followedVersion = useRef<number | null>(null);
  // A follow started before Activity opened can finish while the editor has no layout.
  const pageVisible = useRef(visible);
  useLayoutEffect(() => { pageVisible.current = visible; }, [visible]);
  const now = useNow();
  /* The pasted images on their way into the text, and whether something the
     user asked for waits for them. */
  const [pastes] = useState(() => new PendingPastes());
  const [waitingForPaste, setWaitingForPaste] = useState(false);
  /* Either the page read or the version list can learn about a newer save
     first. The idle and closing saves check both, even after a paste. */
  const knownHead = useRef(headVersion);
  const {
    state, baseVersion, ownVersions, race, noteChange, save: saveDraft, retry, rebase, clearRace, takeLanded, takeLost, close,
    saveIfCurrent, suspendAutoSave, draftFailure, stored, storedNow,
  } = usePageSave({
    pageId: opened.page_id,
    baseVersion: startVersion,
    baseBody: startVersion === opened.version ? opened.body_markdown : null,
    separator: file.separator,
    bom: file.bom,
    getText: () => textRef.current,
    getHeadVersion: libraryPage ? () => knownHead.current : undefined,
    afterEdits: next => pastes.after(next),
    idleMs,
    listedIn: pageGroup(opened.kind) ? opened.project_id : undefined,
  });
  /* The live preview draws the page's images, as the reader does. They are
     asked for by the text each document opens with, never by the text as
     the user types: each new text asks again for every image, and an image
     typed in asks for itself as it shows. Without the preview, the editor
     shows no image and asks for none. A new document's widgets render a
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
  const pageImages = usePageImages(opened.page_id, livePreview ? opened.path : undefined, images.text, images.version);
  /* Hands a restored draft the user hasn't touched to the saver, which keeps
     it from here on. The restored notice and its Discard go with it. A draft
     that still holds the restored text keeps the time it was written, so a
     later restore of it names that time. */
  const handOver = useCallback(() => {
    setOpening(withoutNotice);
    noteChange(draft !== null && textRef.current === draft.text ? draft.savedAt : undefined);
  }, [noteChange, draft]);
  const { keep: keepRestored, hold: holdRestored } = useUntouchedDraft(
    opening.kind === 'open' && opening.restoredAt !== null, handOver);
  const planRefused = state.kind === 'failed' && state.reason === 'user_story_signed';
  const { newer: listed, versions, reload } = useNewerVersion({
    pageId: opened.page_id, baseVersion, ownVersions, headVersion, connected, history, refused: planRefused,
  });
  /* The sidecar takes no save of a draft from before the signed plan. The
     User story's editor, in its work item and in the Library, holds its
     automatic saves behind the plan's version, so the draft's base says it
     with no save refused. */
  const signedVersion = useSignedVersion(opened.page_id);
  const lacksSignedPlan = planRefused || (signedVersion !== undefined && baseVersion < signedVersion);
  const currentHead = Math.max(opened.version, headVersion, listed?.version ?? 0,
    libraryPage && latest?.page_id === opened.page_id ? latest.version : 0);
  useLayoutEffect(() => { knownHead.current = Math.max(knownHead.current, currentHead); }, [currentHead]);
  const needsMerge = currentHead > baseVersion && !ownVersions.has(currentHead);
  // Never offer to merge an intermediate version while its successor is missing from the list.
  const newer = libraryPage && listed && listed.version < currentHead ? null : listed;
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
  /* The tray's surface, whose keys and overlay the editor takes as it opens. */
  const [surface] = useState(() => tray && livePreview ? new EditorSurface(opened.page_id, renderedOptions(opened)) : null);
  const extensions = useMemo(() => surface ? [...pasteExtensions, surface.extension] : pasteExtensions, [surface, pasteExtensions]);
  const phrases = useMemo(() => ({
    'Control character': t('edit.phrases.controlCharacter'),
    'Selection deleted': t('edit.phrases.selectionDeleted'),
    ...Object.fromEntries(Object.entries(CONTROL_CHARACTER_NAMES).map(([name, key]) => [name, t('edit.phrases.names.' + key)])),
  }), [t]);

  /* The session holds the page's one editor in the window. The closing
     save waits for pasted links. A Library page leaves an untouched draft
     for its next editor to restore, even on a hand-off to another pane. */
  const finished = useRef(onFinished);
  useLayoutEffect(() => { finished.current = onFinished; }, [onFinished]);
  /* The session's save, which saveOpenPageEdit() runs. */
  const latestSave = useRef<(() => Promise<SaveOutcome>) | null>(null);
  const latestStore = useRef<() => Promise<StoredEdit>>(null);
  const latestTakeLanded = useRef<(page: PageDetail) => boolean>(null);
  useEffect(() => {
    const edit: OpenEdit = {
      finish: handOverRestored => {
        if (handOverRestored && !keepsRestoredLocal) keepRestored();
        else holdRestored(false);
        void close().then(outcome => finished.current(outcome));
      },
      save: async () => {
        const left = await latestSave.current?.();
        if (left?.state.kind === 'failed') await endLandedDraft(opened.page_id);
      },
      store: async () => ({
        ...await latestStore.current?.() ?? { save: 'failed', stored: null }, ...renderedOptions(opened),
      }),
      takeLanded: landed => latestTakeLanded.current?.(landed) ?? false,
    };
    finishOpenEdit(opened.page_id, false);
    openEdits.set(opened.page_id, edit);
    return () => {
      if (openEdits.get(opened.page_id) === edit) openEdits.delete(opened.page_id);
    };
  }, [opened, keepRestored, holdRestored, close, keepsRestoredLocal]);

  /* A draft that holds the page's text holds no change, and goes. */
  useEffect(() => {
    if (unchanged) clearPageDraft(opened.page_id);
  }, [unchanged, opened]);

  /* Opens a version's stored body in a new document, on that version, with
     its byte order mark and line breaks, so nothing is left to save. */
  const openVersion = useCallback((version: number, stored: string) => {
    const next = splitFileText(stored);
    holdRestored(false);
    textRef.current = next.text;
    baseBody.current = { version, body: stored };
    rebase(version, stored, { separator: next.separator, bom: next.bom });
    noteChange();
    setOpening(current => ({ kind: 'open', docKey: current.docKey + 1, file: next, restoredAt: null }));
  }, [rebase, noteChange, holdRestored]);

  /* Drops the page's draft and opens a stored version of the page. */
  const openStored = useCallback((stored: Pick<PageDetail, 'version' | 'body_markdown'>) => {
    clearPageDraft(opened.page_id);
    openVersion(stored.version, stored.body_markdown);
  }, [opened, openVersion]);

  /* A draft on another version opens once that version's body says whether
     it holds a change. When the body can't load, the draft opens anyway: it
     may hold the user's text, and a merge reads the body again. */
  const checking = opening.kind === 'checking' ? opening.draft : null;
  useEffect(() => {
    if (!checking) return;
    const controller = new AbortController();
    const restore = () => {
      textRef.current = checking.text;
      holdRestored(true);
      setOpening(current => restoredOpening(checking, current.docKey));
    };
    readVersion(opened.page_id, checking.baseVersion, controller.signal).then(version => {
      if (controller.signal.aborted) return;
      const stored = { version: version.version, body: version.body_markdown };
      baseBody.current = stored;
      if (holdsNoChange(checking, stored)) openStored(opened);
      else {
        /* The saver learns its base's stored body, so a draft typed back to
           it saves nothing. */
        rebase(stored.version, stored.body);
        restore();
      }
    }, () => {
      if (!controller.signal.aborted) restore();
    });
    return () => controller.abort();
  }, [checking, opened, openStored, holdRestored, rebase]);

  /* A save reports its own failure in the save state, so the calls below
     that a timer makes don't wait for it. A restored draft's two minutes run
     while the page shows, so a page restored in a hidden view keeps its line
     and Discard until the user sees them. */
  const restoredShown = opening.kind === 'open' && opening.restoredAt !== null;
  useEffect(() => {
    if (keepsRestoredLocal || !restoredShown || !visible) return;
    const timer = setTimeout(() => {
      keepRestored();
      void (libraryPage ? saveIfCurrent() : saveDraft());
    }, DRAFT_IDLE_MS);
    return () => clearTimeout(timer);
  }, [libraryPage, keepsRestoredLocal, restoredShown, visible, keepRestored, saveDraft, saveIfCurrent]);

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
      mergeLoad.current?.abort();
      const { page_id: pageId, title } = opened;
      const left = new Promise<SaveOutcome | null>(resolve => {
        setTimeout(() => {
          if (mounted.current) return resolve(null);
          resolve(pastes.after(() => (keepsRestoredLocal || !keepRestored() ? close()
            : libraryPage ? saveIfCurrent() : saveDraft())));
        }, 0);
      });
      /* The next edit of the page, as another tab of its work item opens in
         this same commit, waits for a restored draft's save. A draft held
         beside a newer version (null) stays in the window, for that edit to
         restore. */
      if (!keepsRestoredLocal) holdPageSaves(pageId, left);
      void left.then(outcome => {
        if (outcome?.state.kind !== 'failed' || openEdits.has(pageId) || claimedEdits.has(pageId)) return;
        reportClosingSaveFailure({ id: crypto.randomUUID(), pageId, title });
      });
    };
  }, [keepRestored, saveDraft, saveIfCurrent, close, opened, pastes, libraryPage, keepsRestoredLocal]);

  /* A diff shows in the editor's place while the line that opened it, the
     newer line or the raced line, names its two versions. A save that moves
     the base takes that line away, and with it the only button that closes
     the diff, so the editor takes its place back. */
  const isOpen = opening.kind === 'open';
  const namedByALine = (shown: { before: number; after: number }) =>
    (isOpen && newer !== null && shown.before === baseVersion && shown.after === newer.version)
    || (race !== null && shown.before === race.first && shown.after === race.second);
  if (body.kind === 'diff' && !namedByALine(body)) setBody({ kind: 'editor', focus: 'ifLost' });
  /* The clash view shows the draft as Merge read it beside the version it
     clashed with. A save, a merge or a rebase that moves the base to that
     version or past it leaves nothing to merge there, so the editor takes
     its place back in the same way. */
  if (body.kind === 'clash' && baseVersion >= body.theirs.version) setBody({ kind: 'editor', focus: 'ifLost' });

  /* The editor takes focus back once it shows again, after a button that
     took focus goes away, so the keyboard stays in the page. */
  useEffect(() => {
    if (body.kind !== 'editor' || !body.focus) return;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (body.focus === 'always' || lost) editor.current?.focus();
  }, [body]);

  /* Back to the draft takes focus as Merge stops on a clash. It is the clash
     view's one action, it sits in the editor's place, and Cmd-S reaches the
     page from it. Merge, which had focus, stays on the line above. It takes
     focus only from where focus was as Merge started, or from nowhere: a
     user who moved focus while the versions loaded, to another tab or to
     Versions, keeps it there, and the next key presses nothing in the clash
     view. The stopped line still announces itself as an alert, and it names
     the region focus enters. */
  const focusAtMerge = useRef<Element | null>(null);
  useEffect(() => {
    if (body.kind !== 'clash') return;
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused === focusAtMerge.current) backButton.current?.focus();
  }, [body]);

  function showEditor() {
    setBody({ kind: 'editor', focus: 'always' });
  }

  /* Focuses what shows in the editor's place: the editor, the pressed
     button of the line whose diff shows, or Back to the draft. */
  function focusShown() {
    if (body.kind === 'editor') editor.current?.focus();
    else if (body.kind === 'clash') backButton.current?.focus();
    else if (race && body.before === race.first && body.after === race.second) raceDiffButton.current?.focus();
    else showDiffButton.current?.focus();
  }

  /* Saves the draft, with a restored draft the user hasn't touched in it,
     once any pending images have their links in it. */
  const save = useCallback((): Promise<SaveOutcome> => afterPastes(() => {
    keepRestored();
    return saveDraft();
  }), [afterPastes, keepRestored, saveDraft]);
  useLayoutEffect(() => { latestSave.current = save; }, [save]);

  /* The newest stored text the window holds: the draft's own version, or the
     page as last read when someone else saved it since. */
  const read = useMemo(() => latest && latest.page_id === opened.page_id && latest.version > 0
    ? { version: latest.version, body: latest.body_markdown } : null, [latest, opened]);
  const newest = newerBody(stored, read);
  /* A newer version that holds the text of a save with no answer is that
     save, and leaves nothing to merge. A Library page held the text typed
     since behind that version, so it saves now. */
  useEffect(() => {
    if (state.kind === 'failed' && read && read.version > baseVersion && takeLost(read.version, read.body)) void retry();
  }, [state.kind, read, baseVersion, takeLost, retry]);
  const restored = opening.kind === 'open' && opening.restoredAt !== null;
  /* EditorTray places selections in its own layout effect, before the
     parent publishes this read to actions waiting for an upload. */
  const newestNow = useCallback(() => newerBody(storedNow(), read), [storedNow, read]);
  const latestBody = useRef(newestNow);
  useLayoutEffect(() => { latestBody.current = newestNow; }, [newestNow]);
  useLayoutEffect(() => {
    latestTakeLanded.current = landed => {
      if (opening.kind === 'checking' || pastes.pending()) return false;
      holdRestored(false);
      setOpening(withoutNotice);
      baseBody.current = { version: landed.version, body: landed.body_markdown };
      takeLanded(landed.version, landed.body_markdown);
      return true;
    };
  }, [opening.kind, pastes, holdRestored, takeLanded]);
  /* A draft someone else's version waits beside stays as it is: a save from
     the older version would leave that version's lines out of the page. A
     version that holds the draft's own text is its save, though. */
  const store = useCallback(async (): Promise<StoredEdit> => {
    const dirty = opening.kind === 'checking' || restored || pastes.pending() || (state.kind !== 'clean' && state.kind !== 'saved');
    if (!dirty) return { save: 'saved', stored: newestNow() };
    const waits = newer !== null || headVersion > baseVersion && !ownVersions.has(headVersion);
    const result = waits ? null : await afterPastes(() => {
      /* The upload may have outlasted a new page read or version list.
         Check again before handing any recovered text to the saver. */
      if (knownHead.current > (storedNow()?.version ?? baseVersion)) return null;
      keepRestored();
      return libraryPage ? saveIfCurrent() : saveDraft();
    });
    const left: DraftSave = !result ? 'newer' : result.state.kind === 'failed' ? 'failed' : 'saved';
    const save = left !== 'saved' && await endLandedDraft(opened.page_id) ? 'saved' : left;
    return { save, stored: latestBody.current() };
  }, [opening.kind, restored, pastes, state.kind, newestNow, newer, headVersion, baseVersion, ownVersions,
    afterPastes, storedNow, keepRestored, libraryPage, saveIfCurrent, saveDraft, opened]);
  useLayoutEffect(() => { latestStore.current = store; }, [store]);

  const saveBeforeArchive = () => afterPastes(saveIfCurrent);
  useImperativeHandle(handle, () => ({ focus: focusShown, save, suspendAutoSave, saveBeforeArchive }));

  /* Shows a diff in the editor's place, over any diff of the page's own. */
  function showInPlace(next: EditBody) {
    onBodyShown?.();
    setBody(next);
  }

  function changed(text: string) {
    textRef.current = text;
    documentOutline.readText(text, file.separator);
    /* The raced line names the last save, so the next change ends it. */
    if (race) clearRace();
    if (!keepRestored()) noteChange();
  }

  /* Discard opens a new document, so a paste on its way lands first, and
     goes with the draft. A restored draft goes for the page as the session
     found it. A draft from before the signed plan, which can't save and which
     Merge couldn't join to the newer version, goes for that version, so the
     next edit builds on it and saves. */
  function discard(stored: Pick<PageDetail, 'version' | 'body_markdown'>) {
    void afterPastes(() => {
      if (!mounted.current) return;
      onBodyShown?.();
      openStored(stored);
      showEditor();
    });
  }

  /* A version's stored body, read again only when the window last read another. */
  async function storedBody(version: number, signal: AbortSignal): Promise<string> {
    const known = baseBody.current;
    if (known?.version === version) return known.body;
    const stored = await readVersion(opened.page_id, version, signal);
    baseBody.current = { version, body: stored.body_markdown };
    return stored.body_markdown;
  }

  /* Keep the caret, focus and scroll in the open editor. Starting a fresh
     undo history prevents an undo from dropping the new version's lines. */
  function applyVersion(version: number, storedText: string, merged: EditorText) {
    const handle = editor.current;
    const place = libraryPage ? handle?.readingPlace(merged) : undefined;
    if (handle && merged.separator === file.separator) {
      handle.replaceText(merged.text, { resetHistory: true, place });
      setOpening(current => (current.kind === 'open' ? { ...current, file: merged } : current));
    } else {
      /* The editor is still loading, or the line break changed, so the
         merged text opens in a new document. */
      setOpening(current => (current.kind === 'open' ? { ...current, docKey: current.docKey + 1, file: merged, place, visit: target?.visit } : current));
    }
    textRef.current = merged.text;
    baseBody.current = { version, body: storedText };
    /* The saver now holds the newer version's body as its base, so a merge
       that only takes that version in leaves nothing to save. */
    rebase(version, storedText, { separator: merged.separator, bom: merged.bom });
    if (!keepRestored()) noteChange();
  }

  /* Merges the draft and the newer version from the version both build on,
     which mergeBase() finds in the version list: the draft's base, or an
     older version when the newer one was saved from before it. Lines only
     one side changed join the draft, and the draft moves onto the newer
     version. Where both changed the same lines, the clash view opens in the
     editor's place instead, and the draft stays as it is. It opens with every
     line marked when the list links the two to no common version, since any
     line the newer version lacks may be one the user saved. A draft with no
     change from its base, when the newer version builds on that base, takes
     the newer version whole. The byte order mark and the line break merge
     too: the draft takes the newer version's where it kept the common
     base's. A draft's lines keep their own breaks unless the newer version
     rewrote every break in the file. A new line break opens the merged text
     in a new document, since the editor splits its lines on the file's own.
     A clean merge starts the editor's undo history over: an undo past the
     merge would bring back text without the newer version's lines while the
     draft says it builds on that version, and the next save would drop them.
     A `follow` (followsNewer) runs the same merge with no line of its own and
     leaves focus where it is. It goes on only while the draft still holds its
     base's text, so the merge takes the newer version's text whole, and
     otherwise leaves the newer line to show. */
  async function mergeNewer(target: PageVersion, follow = false) {
    if (!follow) {
      focusAtMerge.current = document.activeElement;
      onBodyShown?.();
    }
    mergeLoad.current?.abort();
    const controller = new AbortController();
    mergeLoad.current = controller;
    const unfollow = () => {
      if (!controller.signal.aborted) setUnfollowed(target.version);
    };
    if (!follow) setMerge({ version: target.version, state: 'loading' });
    /* The clean Library editor already holds the entire base, including
       when this Build or Inbox version names no parent. */
    const takingLatest = follow && libraryPage;
    const from = takingLatest ? baseVersion : mergeBase(versions, baseVersion, target);
    let base: string | null;
    let theirs: PageVersionDetail;
    try {
      [base, theirs] = await Promise.all([
        takingLatest ? storedNow()?.body ?? null : from === null ? null : storedBody(from, controller.signal),
        readVersion(opened.page_id, target.version, controller.signal),
      ]);
    } catch {
      if (follow) unfollow();
      else if (!controller.signal.aborted) setMerge({ version: target.version, state: 'failed' });
      return;
    }
    if (controller.signal.aborted) return;
    if (takingLatest && !pageVisible.current) {
      followedVersion.current = null;
      return;
    }
    if (follow && (from !== baseVersion || base === null || pastes.pending()
      || (libraryPage && (knownHead.current > target.version || storedNow()?.version !== baseVersion))
      || textRef.current !== splitFileText(base).text)) {
      unfollow();
      return;
    }
    /* A merge replaces the whole text, or opens a new document, so a paste on
       its way writes its link into the draft first, and the merge keeps it
       where it was pasted. */
    if (pastes.pending()) {
      await afterPastes(() => undefined);
      if (controller.signal.aborted) return;
    }
    setMerge(null);
    if (libraryPage && (storedNow()?.version ?? 0) > target.version) return;
    if (takingLatest) {
      applyVersion(target.version, theirs.body_markdown, splitFileText(theirs.body_markdown));
      return;
    }
    const draftText = textRef.current;
    if (base === null) {
      const clash = wholeTextClash(draftText, splitFileText(theirs.body_markdown).text);
      showInPlace({ kind: 'clash', draft: draftText, theirs, clashes: [clash] });
      return;
    }
    const baseFile = splitFileText(base);
    /* A follow replaces the text in the open document below, which keeps the
       caret, the scroll place and focus, where a new document drops them. */
    if (!follow && from === baseVersion && draftText === baseFile.text && file.separator === baseFile.separator
      && file.bom === baseFile.bom) {
      openVersion(target.version, theirs.body_markdown);
      showEditor();
      return;
    }
    const theirFile = splitFileText(theirs.body_markdown);
    const separator = file.separator === baseFile.separator ? theirFile.separator : file.separator;
    const bom = file.bom === baseFile.bom ? theirFile.bom : file.bom;
    const sameBreak = separator === file.separator;
    /* A newer version that breaks no line the way the file did rewrote the
       file's line breaks, and the draft takes the new break on every line.
       Otherwise each line keeps its own break, as threeWayMerge writes the
       draft's lines, and only the break the editor splits on moves to the
       newer version's most common one. */
    const rewritten = !sameBreak && !breaksLinesWith(theirFile.text, file.separator);
    const result = threeWayMerge({
      base, draft: rewritten ? normalizeLineBreaks(draftText, separator) : draftText, theirs: theirs.body_markdown, separator,
    });
    if (!result.ok) {
      if (follow) unfollow();
      else showInPlace({ kind: 'clash', draft: draftText, theirs, clashes: result.clashes });
      return;
    }
    const merged: EditorText = { text: result.text, separator, bom };
    applyVersion(target.version, theirs.body_markdown, merged);
    if (!follow) showEditor();
  }

  /* The diff of these two versions shows in the editor's place. */
  function diffShows(before: number, after: number): boolean {
    return body.kind === 'diff' && body.before === before && body.after === after;
  }

  /* The newer line's Show diff and the raced line's Show the diff open their
     diff in the editor's place, and close it again while it shows. */
  function toggleDiff(before: number, after: number) {
    if (diffShows(before, after)) showEditor();
    else showInPlace({ kind: 'diff', before, after });
  }

  /* A clean Library page can take the current text directly, including
     versions from Build without a parent. A page read may arrive before
     the version list or while an older follow is still loading. */
  const canFollow = followsNewer && (!libraryPage || visible) && isOpen && !restoredShown && body.kind === 'editor' && merge === null
    && !waitingForPaste && (state.kind === 'clean' || state.kind === 'saved');
  const follows = canFollow && newer !== null && (libraryPage || mergeBase(versions, baseVersion, newer) === baseVersion);
  useEffect(() => {
    if (libraryPage && canFollow && read && read.version > baseVersion && read.version >= knownHead.current
      && !ownVersions.has(read.version) && !pastes.pending()) {
      const base = storedNow();
      if (base?.version !== baseVersion || textRef.current !== splitFileText(base.body).text) return;
      mergeLoad.current?.abort();
      applyVersion(read.version, read.body, splitFileText(read.body));
      return;
    }
    if (!follows || newer === null || followedVersion.current === newer.version) return;
    followedVersion.current = newer.version;
    void mergeNewer(newer, true);
  });

  function reason(failure: SaveFailure): string {
    if (failure === 'too_large') {
      return t('edit.reasons.too_large', { limit: formatMegabytes(LIBRARY_MAX_BODY_BYTES, 1024 * 1024, currentLocale()) });
    }
    return t('edit.reasons.' + failure);
  }

  function statusWords(shown: SaveState): string | null {
    if (libraryPage) {
      if (!isOpen) return null;
      if (shown.kind === 'clean' || shown.kind === 'saved') return t('edit.quietSaved');
      if (shown.kind === 'unsaved' && needsMerge) return t('edit.waitForMerge');
      if (shown.kind === 'saving' || (shown.kind === 'unsaved' && !restoredShown)) return t('edit.quietSaving');
    }
    switch (shown.kind) {
      case 'clean': return null;
      case 'unsaved': return tArtifacts('revisionBar.unsaved');
      case 'saving': return tArtifacts('revisionBar.saving');
      case 'saved': return t('edit.saved', { version: shown.version });
      case 'failed': return t('edit.notSaved', { reason: reason(shown.reason) });
    }
  }

  const shown: SaveState = restoredShown ? { kind: 'unsaved' } : state;
  const words = waitingForPaste ? t('edit.image.saving') : statusWords(shown);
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
  const showCheck = libraryPage && isOpen && !waitingForPaste && (shown.kind === 'clean' || shown.kind === 'saved');
  const statusText = <span className={'block font-body text-[12.5px] text-ink-3' + (!libraryPage && words !== null ? ' pt-2 pb-1' : '')}>
    <span aria-live="polite">
      {showCheck && <Check aria-hidden="true" size={13} className="mr-1 inline-block text-success-text" />}
      {words}
    </span>
    {shown.kind === 'failed' && !waitingForPaste && !(libraryPage && needsMerge) && !RETRY_CANNOT_LAND.has(shown.reason)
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
      actions={<Button size="sm" onClick={() => discard(opened)}>{t('edit.discard')}</Button>}>
      <span title={dateTitle(restoredAt, currentLocale())}>
        {t('edit.restored', { time: dayLabel(restoredAt, now, currentLocale()) })}
      </span>
    </EditNotice> });
  }
  if (libraryPage && isOpen && needsMerge && !newer && !canFollow) {
    notices.push({ key: `missing:${currentHead}`, line: <EditNotice tone="warning"
      actions={<Button size="sm" onClick={reload}>{t('retry')}</Button>}>
      {t('edit.newer.mergeFailed')}
    </EditNotice> });
  }
  if (isOpen && newer && !(follows && unfollowed !== newer.version)) {
    notices.push({ key: `newer:${newer.version}`, line: <NewerVersionBar newer={newer} agent={agent}
      writerSessionId={writerSessionId} onShowDiff={() => toggleDiff(baseVersion, newer.version)}
      diffShown={diffShows(baseVersion, newer.version)} showDiffRef={showDiffButton}
      onMerge={() => mergeNewer(newer)}
      merging={merge?.version === newer.version && merge.state === 'loading'}
      mergeFailed={merge?.version === newer.version && merge.state === 'failed'} /> });
  }
  if (draftFailure) {
    notices.push({ key: `storage:${draftFailure}`, line: <EditNotice tone="warning">
      {t(draftFailure === 'quota' ? 'edit.draftFull' : 'edit.draftUnavailable')}
    </EditNotice> });
  }
  const afterBody: StatusLine[] = race ? [{ key: `race:${race.first}:${race.second}`, line: <EditNotice tone="neutral"
    actions={<Button ref={raceDiffButton} size="sm" aria-pressed={diffShows(race.first, race.second)}
      onClick={() => toggleDiff(race.first, race.second)}>
      {t('versions.showDiff')}</Button>}>
    {t('versions.raced', { first: race.first, second: race.second })}
  </EditNotice> }] : [];

  const loading = <p className="m-0 font-body text-sm text-ink-3">{t('edit.loadingEditor')}</p>;
  /* A Library update keeps the visible passage, even when a new line
     separator calls for a fresh document. Only load preview code for
     editors that use it. */
  const Editor = livePreview ? LazyLivePreviewEditor : MarkdownEditor;
  const markdownEditor = opening.kind === 'checking' ? null : <Editor ref={editor}
    docKey={opened.page_id + ':' + opening.docKey} initialText={opening.file.text}
    initialPlace={opening.visit === target?.visit ? opening.place : undefined}
    initialLine={opening.docKey === 0 ? initialLine : undefined} onReadingBand={documentOutline.readBand}
    separator={opening.file.separator} onChange={changed} onSave={() => save()}
    sourceMode={sourceMode} onLibraryLink={onLibraryLink} readerPageId={readerPageId}
    sharedFindings={opened.is_findings_document}
    navigationTarget={target} onScrollPosition={onScrollPosition}
    ariaLabel={t('edit.editorLabel')} hint={t('edit.hint', { title: opened.title })} phrases={phrases}
    focusOnOpen={focusOnOpen} frontmatter={frontmatter} extensions={extensions} className="min-h-0 flex-1" />;
  const editorBody = opening.kind === 'checking' ? loading : <>
    <div ref={editorBox} className={body.kind === 'editor' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
      {visible && target?.heading && target.line === undefined && <div role="alert" className="library-reader-notice">
        <span>{tReader('reader.sectionNotFound')}</span>{' '}
        <code>{`library:${opened.page_id}#${target.heading}`}</code>
      </div>}
      <Suspense fallback={loading}>
        {/* The preview's images read the page's images and open in the
            page's zoom view, as the reader's do. */}
        {livePreview ? <LibraryImageContext.Provider value={pageImages}>
          <ImageZoomProvider pageId={opened.page_id} container={editorBox}>{markdownEditor}</ImageZoomProvider>
        </LibraryImageContext.Provider> : markdownEditor}
        {surface && tray && isOpen && body.kind === 'editor' && <EditorTray surface={surface} tray={tray} stored={newest} storedNow={newestNow} onStore={store} />}
      </Suspense>
    </div>
    {/* A diff takes its own height and no more, so the lines after the body
        follow it. */}
    {body.kind !== 'editor' && <div className="flex min-h-0 flex-col">
      {body.kind === 'diff' && <VersionDiff pageId={opened.page_id} before={body.before} after={body.after}
        agent={agent} writerSessionId={writerSessionId} editBase={baseVersion} />}
      {body.kind === 'clash' && <DraftDiff draft={body.draft} theirs={body.theirs} agent={agent} writerSessionId={writerSessionId}
        clashes={body.clashes} onClose={showEditor} onDiscard={lacksSignedPlan ? () => discard(body.theirs) : undefined}
        backRef={backButton} />}
    </div>}
  </>;

  /* The outline reads the document's own text, so it shows while the
     editor's code still loads, and the editor's box keeps its width from the
     first paint. A heading pressed before the editor shows reveals nothing. */
  const outline: PageEditOutline | null = isOpen && body.kind === 'editor'
    ? { headings: documentOutline.headings, current: documentOutline.current, reveal: documentOutline.reveal } : null;

  return children({ statusText, notices, body: editorBody, afterBody, baseVersion, mark, save, saveBeforeArchive, outline });
}
