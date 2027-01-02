import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { LIBRARY_MAX_BODY_BYTES } from '../../../../shared/factory-contract';
import { joinFileText, splitFileText, utf8ByteLength, type LineSeparator } from '../../components/markdown/markdownEditorText';
import type { KnownVersions } from './mergeBase';
import {
  clearPageDraft, movePageDraft, onPageDraftWriteFailure, readPageDraft, writePageDraft,
  type ClashPart, type DraftClash, type PageDraft, type PageDraftWriteFailure, type StoredClash,
} from './pageDraft';
import { LibraryHttpError, savePageVersion, type PageSave, type PageWriteResult } from './pages';

/* Why a save didn't land. `unreachable` and `timeout` got no answer, so the
   save may have landed anyway. `too_large` is a body over
   LIBRARY_MAX_BODY_BYTES, refused before it was sent or by the sidecar.
   `store_busy` is any 503 from the sidecar: another process holds the
   Library's store, or the sidecar itself is busy. `user_story_signed` is a
   User story's save from a version older than the plan the user signed off
   last, which the text never held. The others are the sidecar's own
   refusals; `unknown` is any other failure. */
export type SaveFailure =
  | 'unreachable' | 'timeout' | 'too_large' | 'window_proof_required' | 'page_file_read_only' | 'disk_full'
  | 'store_busy' | 'page_file_not_text' | 'page_file_unreadable' | 'page_file_too_large' | 'page_file_link'
  | 'user_story_signed' | 'not_found' | 'invalid' | 'outdated' | 'unknown';

/* What the page bar says about the draft. `clean`: nothing changed since
   the editor opened. `saving`: a save of the text on screen is on its way.
   `unsaved` with `clash`: the draft waits on an open clash. That state wins
   over every other one while a clash is open, since no save goes out. */
export type SaveState =
  | { kind: 'clean' }
  | { kind: 'unsaved'; clash?: true }
  | { kind: 'saving' }
  | { kind: 'saved'; version: number }
  | { kind: 'failed'; reason: SaveFailure };

/* A save of this window's that raced another: `first` is the head it
   replaced, the sidecar's `concurrent_with`, which the draft doesn't hold, and
   `second` is the window's own version. */
export interface PageSaveRace {
  first: number;
  second: number;
}

/* What a save left behind: the draft's state and the race the window's last
   save ran, if any. */
export interface SaveOutcome {
  state: SaveState;
  race: PageSaveRace | null;
}

/* A version's stored body. */
export interface StoredBody {
  version: number;
  body: string;
}

/* What a draft's bytes hold beside the editor's text. */
export interface DraftFile {
  separator: LineSeparator;
  bom: boolean;
}

/* What a join left beside the text it wrote. */
export interface DraftJoin {
  /* The clashes threeWayMerge() answered, in its order. None closes the clash
     that was open. */
  clashes: readonly ClashPart[];
  /* Whether the text is a restored draft the user hasn't touched, which isn't
     the saver's to save. */
  restored: boolean;
  /* Whether the version took the place of a text with nothing to save that it
     wasn't built on. The draft then holds no other version's changes. */
  replaced: boolean;
}

/* What a save holds: its text, and the version it was saved from. */
type SavedText = Pick<PageSave, 'base_version' | 'body_markdown'>;

/* A post whose answer never came back: what it sent, and the change it
   carried. */
export interface LostSave {
  save: SavedText;
  revision: number;
}

/* A lost post that can go out again, with its id. */
interface UnconfirmedSave extends LostSave {
  save: PageSave;
}

export interface UsePageSaveOptions {
  pageId: string;
  /* The version the draft starts from, read when the hook mounts. */
  baseVersion: number;
  /* The stored body of `baseVersion`, when the window holds it, read when
     the hook mounts. A draft that holds its base's stored body holds no
     change, so it never saves. */
  baseBody?: string | null;
  /* Whether the text is a draft that an earlier edit of the page left, read
     when the hook mounts. That edit may have sent it as it closed, with no
     answer, so it is in `lost` from the start. One that waits on a clash or a
     race was never sent from its base. */
  isRestored?: boolean;
  /* The clash stored with the draft the page restores, read when the hook
     mounts. The saver holds every save from then on, until a join or
     closeClash() closes it. */
  clash?: StoredClash | null;
  /* The race stored with that draft, read when the hook mounts. It holds every
     save until rebase() names that version. */
  race?: number | null;
  /* The raced version that joined that draft, read when the hook mounts. */
  joinedRace?: number | null;
  /* The file's line break and byte order mark, read when the hook mounts.
     rebase() and discard() change them from then on. */
  separator: LineSeparator;
  bom: boolean;
  /* The editor's text, read at each change and each join. */
  getText: () => string;
  /* Runs `next` once the edits still on their way into the text, such as a
     pasted image's link, are in it: at once when none is. The closing save
     runs so, and carries them. */
  afterEdits?: (next: () => Promise<void>) => Promise<void>;
  /* How long after the last change an unsaved draft saves itself. */
  idleMs?: number;
  /* The page's newest version that the window knows of, read before each
     save. One that is newer than the draft's base and that this window didn't
     save has to join the draft before a save goes out. */
  getHeadVersion: () => number;
  /* The project whose Library list names the page, which each stored draft
     records for pruneDrafts(). Absent for a page that list never names, such
     as a work item's User story. */
  listedIn?: string;
}

/* What the page shows of its draft and the draft's saves. */
export interface PageSaveView {
  state: SaveState;
  /* The version the draft now builds on: the window's last saved version, or
     the newer version that joined it. */
  baseVersion: number;
  /* The stored body of `baseVersion`, when the window holds it: the text the
     tray quotes. */
  stored: StoredBody | null;
  /* The versions this window saved, which a newer-version check skips. */
  ownVersions: ReadonlySet<number>;
  /* The race whose other version hasn't joined the draft yet. It holds every
     save until rebase() names that version. */
  race: PageSaveRace | null;
  /* The clash that holds every save, whose version can be older than the
     base after a race. */
  clash: StoredClash | null;
  /* The last failure to keep the draft in local storage, until a save stores it. */
  draftFailure: PageDraftWriteFailure | null;
}

/* The same as of now, with what a join needs to know. mergeBase() takes it for
   the versions the window knows (KnownVersions). `ownParents` covers the saves
   of the page's earlier editors in this window too. `joined` starts over with
   a version that replaced the whole text (DraftJoin). */
export interface PageSaveNow extends PageSaveView, KnownVersions {
  /* The posts whose answer never came. A version the user saved from one's
     `base_version` may be that post, and takeLost() tells by its body. */
  lost: readonly LostSave[];
}

export interface UsePageSave extends PageSaveView {
  /* For a caller that just waited for something, such as a join. */
  now(): PageSaveNow;
  /* Marks the draft unsaved, keeps it in local storage and restarts the idle
     wait. `savedAt` is when the user wrote the text, when that was before
     now: a restored draft handed over untouched keeps its own time, so the
     next restore of it names that time. */
  noteChange(savedAt?: number): void;
  /* Saves the draft, and answers what the save left. It does nothing when the
     draft is saved, and a save asked for while one is on its way runs once,
     after it. Like every other save, it sends nothing while the page is
     read-only, a clash is open, a race isn't joined or a newer version waits. */
  save(): Promise<SaveOutcome>;
  /* The same for what quotes the saved page, such as the tray. Null while
     saves are held. */
  saveIfCurrent(): Promise<SaveOutcome | null>;
  /* A save once the pasted links on their way are in the text. */
  retry(): Promise<SaveOutcome>;
  /* Resolves once no save of this editor is on its way, so a join can count
     its answer in. */
  posted(): Promise<void>;
  /* Records that `version`, whose stored body is `body`, joined the draft,
     with the text getText() answers now, so the caller sets the joined text
     first. `file` is the byte order mark and the line break the draft has from
     here on. The draft moves onto that version, unless this window's own newer
     save is its base, as after a race. The text, the base and the clash go to
     storage in one write.
     It is no change of the user's: a pause that runs keeps its end, and text
     left to save with no pause running starts one. The text of an untouched
     restored draft waits for the user's first change, and its stored draft
     stays as it is, since a restart joins that one again. */
  rebase(version: number, body: string, file: DraftFile, join: DraftJoin): void;
  /* Closes the open clash's part at this place in `clash.parts`, or the whole
     clash when none is named or it is damaged. The user chose the text there,
     so it counts as their change and starts the pause. */
  closeClash(part?: number): void;
  /* Drops the draft and opens a stored version in its place, with nothing to
     save. The stored draft, the clash and what this window joined go with it.
     The caller shows that version's text. A version that a save of the user's
     raced isn't the user's to drop unseen. Until a save holds its words, it is
     a race again, and joins the text that opens. */
  discard(version: number, body: string): void;
  /* Takes the page's `version`, which holds the draft's text as `body`, as the
     save of the draft, as when a save landed and its answer was lost. */
  takeLanded(version: number, body: string): void;
  /* The same for a post that got no answer, when a version of the page holds
     the text it sent, whether that is the newest version or an older one. Text
     typed since stays the draft, and a pause starts for it. Answers whether it
     took the save. It can't tell while a post is on its way (posted()). */
  takeLost(version: number, body: string): boolean;
  /* Closes the saver now, as the editor's close does: an unsaved draft goes
     out as a closing save, which settledPageSaves() waits for. Answers what
     that save left. The editor's own close afterwards answers the same save. */
  close(): Promise<SaveOutcome>;
  /* A page that just became read-only keeps its draft through unmount. */
  suspendAutoSave(): void;
}

/* How long after the last change an unsaved draft saves itself. */
export const DRAFT_IDLE_MS = 120_000;

/* The sidecar's refusals that the page bar names as they are. */
const SIDECAR_REASONS = [
  'too_large', 'window_proof_required', 'page_file_read_only', 'disk_full', 'store_busy', 'page_file_not_text',
  'page_file_unreadable', 'page_file_too_large', 'page_file_link', 'user_story_signed',
] as const satisfies readonly SaveFailure[];

/* The SaveFailure a failed save names: a sidecar refusal by its reason, then
   by its status, and a request with no answer by how it ended. */
export function saveFailure(error: unknown): SaveFailure {
  if (error instanceof LibraryHttpError) {
    const named = SIDECAR_REASONS.find(reason => reason === error.reason);
    if (named) return named;
    if (error.status === 404) return 'not_found';
    /* A sidecar older than the save route has the versions path for reads
       only, and answers its POST 405. */
    if (error.status === 405) return 'outdated';
    if (error.status === 413) return 'too_large';
    if (error.status === 422) return 'invalid';
    /* The sidecar's own busy answer, such as a pool timeout's, names its
       reason in a sentence, and reads as busy too. */
    if (error.status === 503) return 'store_busy';
    if (error.status === 507) return 'disk_full';
    return 'unknown';
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'timeout';
  if (error instanceof TypeError) return 'unreachable';
  return 'unknown';
}

/* Whether a failed first post may have saved all the same: no answer came
   back, or the sidecar failed after it may have committed the version. A
   full disk and the store's own `store_busy` refuse the save before it
   begins; the sidecar's other busy answers may come after the commit. */
function mayHaveSaved(error: unknown): boolean {
  return !(error instanceof LibraryHttpError)
    || (error.status >= 500 && error.status !== 507 && error.reason !== 'store_busy');
}

/* Whether the sidecar's refusal of a post sent again with its id ends that
   id. A refusal it makes after it looks the id up, for the page's file (409)
   or a full disk (507), or one the same first post got too, for its size
   (413) or its text (422), proves that the first post never landed. A 404
   says the page is gone or archived, which the sidecar answers
   before it looks the id up, so the first post may have landed all the same.
   Nothing is lost either way: the draft stays, and an editor that opens on
   the page later drops a draft that holds the page's text. A busy store (503)
   and a missing window proof (403) come before the lookup too, and any other
   answer says nothing of it, so the save keeps its id. */
function refusesTheSaveForGood(error: unknown): boolean {
  return error instanceof LibraryHttpError && [404, 409, 413, 422, 507].includes(error.status);
}

function sameState(left: SaveState, right: SaveState): boolean {
  if (left.kind === 'saved' && right.kind === 'saved') return left.version === right.version;
  if (left.kind === 'failed' && right.kind === 'failed') return left.reason === right.reason;
  return left.kind === right.kind;
}

interface SaverSettings {
  getText: () => string;
  afterEdits: (next: () => Promise<void>) => Promise<void>;
  idleMs: number;
  getHeadVersion: () => number;
  listedIn?: string;
}

/* The afterEdits of an editor that has no edit on its way into the text,
   which runs `next` at once. */
const runNow = (next: () => Promise<void>): Promise<void> => next();

/* The clash a join of `version` left, or null when it left none. */
function openClash(version: number, parts: readonly ClashPart[]): DraftClash | null {
  return parts.length > 0 ? { version, parts: parts.map(({ theirs, base }) => ({ theirs, base })) } : null;
}

/* The saver of each page's open editor. */
const openSavers = new Map<string, PageSaver>();

/* A save an editor sent as it closed, until it ends. */
interface ClosingSave {
  pageId: string;
  done: Promise<void>;
}

const closingSaves = new Set<ClosingSave>();

/* The versions this window saved of each page, each with the version it was
   saved from, or null where the window can't tell. */
const landedSaves = new Map<string, ReadonlyMap<number, number | null>>();

const NO_SAVES: ReadonlyMap<number, number | null> = new Map();

/* Records a version that holds a save of this window's, and the version that
   save started from, when the caller knows it. */
export function recordLandedSave(pageId: string, version: number, savedFrom: number | null = null): void {
  landedSaves.set(pageId, new Map([...landedSaves.get(pageId) ?? NO_SAVES, [version, savedFrom]]));
}

/*
 * Waits for the saves the page's closed editors sent, and answers the newest
 * version this window saved of the page, or null when it saved none. An
 * editor that opens on the page waits for these first: until they end, the
 * draft they carry is still in the window and would open as a restored draft,
 * and the page the window last read may not hold the version they made.
 */
export async function settledPageSaves(pageId: string): Promise<number | null> {
  await Promise.all([...closingSaves].filter(closing => closing.pageId === pageId).map(closing => closing.done));
  const landed = landedSaves.get(pageId);
  return landed ? Math.max(...landed.keys()) : null;
}

/* Makes settledPageSaves() wait for `done` too: what an editor that just
   closed still has to save. */
export function holdPageSaves(pageId: string, done: Promise<unknown>): void {
  const closing: ClosingSave = { pageId, done: done.then(() => undefined, () => undefined) };
  closingSaves.add(closing);
  void closing.done.then(() => { closingSaves.delete(closing); });
}

/*
 * One page's saves. It lives outside React so that a save sent as the editor
 * closes still finishes, and still clears or moves the draft. When another
 * editor of the page opened since, that save leaves the draft to it and tells
 * it the version the save made.
 *
 * `revision` counts the changes of the text so far, the user's and the joins',
 * and `savedRevision` is the newest one a landed save carried. The draft is
 * unsaved while they differ, so a save that lands after the text moved leaves
 * it unsaved.
 */
class PageSaver {
  private settings: SaverSettings;
  private file: DraftFile;
  private base: number;
  /* The stored body of `base`, when the window holds it. */
  private baseBody: StoredBody | null;
  private own: ReadonlySet<number> = new Set();
  private joined: ReadonlySet<number> = new Set();
  private race: PageSaveRace | null;
  /* The raced version that joined the text, until a save lands that holds the
     text of `revision` or a later one, or the text needs no save. */
  private joinedRace: { version: number; revision: number } | null;
  private clash: StoredClash | null;
  private draftFailure: PageDraftWriteFailure | null = null;
  private text: string;
  /* When the user wrote `text`, which its stored draft records. For words the
     user had saved and a join leaves unsaved again, the time of that join. */
  private typedAt = Date.now();
  /* The base of the last draft this saver kept in storage, or null when it
     keeps none. */
  private draftBase: number | null = null;
  private revision = 0;
  private savedRevision = 0;
  private savedVersion: number | null = null;
  private failure: SaveFailure | null = null;
  /* The revision of the save on its way, or null when none is. */
  private posting: number | null = null;
  /* The revision whose text the last refusal turned down, the sidecar's or
     the window's own size check. */
  private refused: number | null = null;
  private lost: readonly LostSave[] = [];
  /* The lost post the next save sends again first. A join or Discard ends
     that, and the post stays in `lost`, since it may have landed. */
  private unconfirmed: UnconfirmedSave | null = null;
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  /* The pause that runs before the unsaved text saves itself. */
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stopDraftFailures: (() => void) | null = null;
  /* True from close() until the editor opens again. */
  private closed = false;
  private autoSaveSuspended = false;
  /* The closing save close() sent, until the editor opens again. */
  private closingRun: Promise<SaveOutcome> | null = null;
  /* The revision whose text the last closing save took. */
  private closingRevision: number | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: PageSaveView;

  constructor(
    readonly pageId: string, baseVersion: number, baseBody: string | null, isRestored: boolean, clash: StoredClash | null,
    race: number | null, joinedRace: number | null, file: DraftFile, settings: SaverSettings,
  ) {
    this.base = baseVersion;
    this.baseBody = baseBody === null ? null : { version: baseVersion, body: baseBody };
    this.clash = clash;
    this.race = race === null ? null : { first: race, second: baseVersion };
    this.joinedRace = joinedRace === null ? null : { version: joinedRace, revision: 0 };
    this.file = file;
    this.settings = settings;
    this.text = settings.getText();
    if (isRestored && clash === null && race === null) {
      this.lost = [{ save: { base_version: baseVersion, body_markdown: this.body() }, revision: 0 }];
    }
    this.snapshot = this.view();
  }

  configure(settings: SaverSettings): void {
    this.settings = settings;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = (): PageSaveView => this.snapshot;

  private view(): PageSaveView {
    return {
      state: this.stateNow(), baseVersion: this.base, stored: this.baseBody, ownVersions: this.own, race: this.race,
      clash: this.clash, draftFailure: this.draftFailure,
    };
  }

  now = (): PageSaveNow => ({
    ...this.view(), joined: this.joined, ownParents: landedSaves.get(this.pageId) ?? NO_SAVES, lost: this.lost,
  });

  open(): void {
    this.closed = false;
    this.closingRun = null;
    openSavers.set(this.pageId, this);
    this.stopDraftFailures ??= onPageDraftWriteFailure((pageId, failure) => {
      if (pageId !== this.pageId) return;
      this.draftFailure = failure;
      this.emit();
    });
  }

  /* The editor closed. A draft not yet saved is sent now, once the edits on
     their way into it are in it, and that save outlives the editor.
     settledPageSaves() waits for it from the start. A second close before
     the editor opens again sends nothing more: a closing save with no
     answer would otherwise post again, after the editor that opened next
     restored the draft it kept. */
  close = (): Promise<SaveOutcome> => {
    if (openSavers.get(this.pageId) === this) openSavers.delete(this.pageId);
    this.closed = true;
    this.stopIdle();
    this.stopDraftFailures?.();
    this.stopDraftFailures = null;
    this.closingRun ??= this.closing(this.settings.afterEdits(() => this.closingSave())).then(() => this.outcome());
    return this.closingRun;
  };

  /* Keeps a save sent after the editor closed in closingSaves until it ends,
     so settledPageSaves() waits for it. */
  private closing(done: Promise<void>): Promise<void> {
    const closing: ClosingSave = { pageId: this.pageId, done };
    closingSaves.add(closing);
    return done.finally(() => { closingSaves.delete(closing); });
  }

  /* The save a closing editor sends. A save of the same text already on its
     way carries it, and text the sidecar just refused would be refused
     again, so neither is posted a second time. */
  private async closingSave(): Promise<void> {
    const revision = this.revision;
    this.closingRevision = revision;
    if (this.running !== null && this.queued === null && this.posting === revision) await this.running;
    else if (this.refused === revision) return;
    else await this.saveRun();

    /* A handoff keeps the old editor mounted while the write runs. Include
       changes made during that wait, even a paste that has only just begun.
       A failed write leaves the latest draft for recovery. */
    await this.settings.afterEdits(() => {
      if (this.revision === revision || this.failure || !this.closed || this.successor()) return Promise.resolve();
      return this.closingSave();
    });
  }

  suspendAutoSave = (): void => {
    this.autoSaveSuspended = true;
    this.stopIdle();
  };

  /* Whether no save may go out: the page is read-only, a clash is open, a
     race isn't joined, or a newer version waits to join. A save from here
     would write over the other version's words, which the draft lacks. Every
     save asks, whatever started it. */
  private holds(): boolean {
    const head = this.settings.getHeadVersion();
    return this.autoSaveSuspended || this.clash !== null || this.race !== null || (head > this.base && !this.own.has(head));
  }

  /* The save a pause asks for, once a save on its way ends. A change noted in
     the meantime runs a pause of its own, which carries this one's text too,
     and a closed editor sends its own last save. */
  private async idleSave(): Promise<void> {
    if (this.running) return this.posted().then(() => this.idleSave());
    if (this.closed || this.idleTimer !== null) return;
    return this.start(true);
  }

  /* A queued save starts a moment after the one before it ends, so while one
     is queued it is the one to wait for. */
  posted = async (): Promise<void> => {
    while (this.queued ?? this.running) await (this.queued ?? this.running);
  };

  noteChange = (savedAt?: number): void => {
    this.revision += 1;
    this.text = this.settings.getText();
    this.typedAt = savedAt ?? Date.now();
    this.stopIdle();
    /* A change that brings the body back within LIBRARY_MAX_BODY_BYTES ends a
       too_large failure at once, rather than at the next save. */
    if (this.failure === 'too_large' && utf8ByteLength(this.body()) <= LIBRARY_MAX_BODY_BYTES) this.failure = null;
    if (this.nothingToSave()) this.keepNothing();
    else {
      this.writeDraft();
      this.startIdle();
    }
    this.emit();
  };

  /* Text that is its base's stored body leaves nothing to save, unless a save
     is on its way or unconfirmed, since that save may still move the base. A
     draft with an open clash keeps its text and its clash: the base is already
     the other version, so taking the user's edit back gives that same text. */
  private nothingToSave(): boolean {
    return this.clash === null && this.running === null && this.unconfirmed === null && this.holdsStored(this.base, this.body());
  }

  private keepNothing(): void {
    this.failure = null;
    this.joinedRace = null;
    this.keep(this.revision);
  }

  /* A save the closed editor still asks for, such as a restored draft's on
     leaving, is a closing save too. One that waited as the editor closed has
     the text close() sent, so it takes that save's answer: sent again, it
     could land after the page said that the save failed. */
  save = (): Promise<SaveOutcome> => {
    if (this.closingRun && this.closingRevision === this.revision) return this.closingRun;
    return (this.closed ? this.closing(this.saveRun()) : this.saveRun()).then(() => this.outcome());
  };

  saveIfCurrent = (): Promise<SaveOutcome | null> => this.save().then(outcome => (this.holds() ? null : outcome));

  retry = (): Promise<SaveOutcome> => this.settings.afterEdits(() => this.saveRun()).then(() => this.outcome());

  /* The base only moves forward: a join of a version from before this window's
     last save keeps that save as the base, and the draft holds both. The base
     the draft leaves counts as joined too, since the joined version may be
     built on an older one, and then no link leads back to that base. A draft
     on the signed plan's version, or a later one, holds what
     `user_story_signed` asked for, so that failure ends here.
     A lost post isn't sent again after a join, and its failure ends with it:
     when the first one never landed, sending it would save the text from
     before the join over the joined version. */
  rebase = (version: number, body: string, file: DraftFile, { clashes, restored, replaced }: DraftJoin): void => {
    this.file = file;
    if (this.unconfirmed) {
      this.unconfirmed = null;
      this.failure = null;
    }
    if (this.failure === 'user_story_signed') this.failure = null;
    if (this.race?.first === version) {
      this.race = null;
      /* The change below holds it, or the user's first one in a restored draft. */
      this.joinedRace = { version, revision: this.revision + 1 };
    }
    this.clash = openClash(version, clashes);
    this.text = this.settings.getText();
    this.joined = replaced ? new Set() : new Set([...this.joined, this.base, version]);
    if (version >= this.base) this.moveBase(version, body);
    if (this.nothingToSave()) this.keepNothing();
    else if (!restored) {
      if (this.revision === this.savedRevision) this.typedAt = Date.now();
      this.revision += 1;
      this.moveDraft();
      this.startIdle();
    }
    this.emit();
  };

  closeClash = (part?: number): void => {
    const { clash } = this;
    this.clash = clash === null || clash === 'damaged' || part === undefined ? null
      : openClash(clash.version, clash.parts.filter((_, index) => index !== part));
    this.noteChange();
  };

  /* A post on its way, or one whose answer was lost, may still land with the
     dropped text. It then replaces the version opened here, and saved() saves
     this one's text again. */
  discard = (version: number, body: string): void => {
    const raced = this.race?.first ?? this.joinedRace?.version;
    const { text, separator, bom } = splitFileText(body);
    this.file = { separator, bom };
    this.text = text;
    this.clash = null;
    this.race = raced === undefined ? null : { first: raced, second: version };
    this.unconfirmed = null;
    this.joined = new Set();
    this.moveBase(version, body);
    this.revision += 1;
    this.keepNothing();
    this.emit();
  };

  /* The line that names this window's last save goes once the page shows
     another version. */
  private moveBase(version: number, body: string): void {
    this.base = version;
    this.baseBody = { version, body };
    if (this.savedVersion !== version) this.savedVersion = null;
  }

  /* Nothing is left to send, to confirm or to choose. A post still on its way
     ends as its answer comes, and a failure of it says nothing about the
     draft. */
  takeLanded = (version: number, body: string): void => {
    this.clash = null;
    this.unconfirmed = null;
    this.failure = null;
    this.landed(version, { base_version: this.base, body_markdown: body }, this.revision);
  };

  takeLost = (version: number, body: string): boolean => {
    const lost = this.lost.find(({ save }) => save.body_markdown === body && save.base_version < version);
    if (!lost || this.posting !== null) return false;
    if (this.unconfirmed === lost) {
      this.unconfirmed = null;
      this.failure = null;
    }
    /* A later save of the draft's raced this one, so what is left to join is
       the version that this one replaced. */
    if (this.race?.first === version) {
      const replaced = version - 1;
      this.race = replaced > lost.save.base_version && !this.own.has(replaced) ? { ...this.race, first: replaced } : null;
    }
    /* The draft came from that save, so a version built on it joins from there. */
    this.joined = new Set([...this.joined, version]);
    /* An untouched restored draft that a version joined holds more than that save. */
    if (this.revision === lost.revision && this.body() !== body) this.revision += 1;
    this.landed(version, lost.save, lost.revision);
    this.startIdle();
    return true;
  };

  /* A save the page shows as landed. The version before it is the one it
     replaced, which the lost answer's `concurrent_with` named. */
  private landed(version: number, save: SavedText, revision: number): void {
    this.saved({ version, concurrent_with: version - 1 }, save, revision);
    this.emit();
  }

  private saveRun(): Promise<void> {
    if (this.queued) return this.queued;
    if (this.running) {
      const queued = this.running.then(() => {
        this.queued = null;
        return this.start();
      });
      this.queued = queued;
      return queued;
    }
    return this.start();
  }

  private start(idle = false): Promise<void> {
    if (this.revision === this.savedRevision || this.holds()) return Promise.resolve();
    const running = this.run(idle).finally(() => { this.running = null; });
    this.running = running;
    return running;
  }

  private async run(idle: boolean): Promise<void> {
    this.stopIdle();
    this.failure = null;
    this.posting = this.revision;
    this.emit();
    try {
      if (this.unconfirmed) {
        if (!(await this.settle(this.unconfirmed))) return;
        /* While the lost post settled, a clash may have opened, a newer
           version may have arrived, or the answer may have named a race.
           New typing has its own pause. */
        if (this.holds() || (idle && this.idleTimer !== null)) return;
      }
      if (this.revision !== this.savedRevision) await this.post();
    } finally {
      this.posting = null;
      this.emit();
    }
  }

  /* Posts the draft, unless it holds its base's stored body, which a post
     would only copy into a new version. */
  private async post(): Promise<void> {
    const revision = this.revision;
    const base = this.base;
    const body = this.body();
    if (this.holdsStored(base, body)) {
      this.keep(revision);
      return;
    }
    if (utf8ByteLength(body) > LIBRARY_MAX_BODY_BYTES) {
      this.failure = 'too_large';
      this.refused = revision;
      return;
    }
    this.posting = revision;
    this.emit();
    const save: PageSave = { base_version: base, body_markdown: body, save_id: crypto.randomUUID() };
    try {
      this.saved(await savePageVersion(this.pageId, save), save, revision);
    } catch (error) {
      const lost: UnconfirmedSave | null = mayHaveSaved(error) ? { save, revision } : null;
      if (lost) this.lost = [...this.lost, lost];
      /* The page may have shown that this save landed (takeLanded), or the
         draft may have moved past it by a join or Discard, before it failed. */
      if (this.savedRevision >= revision || base < this.base) return;
      this.failure = saveFailure(error);
      if (lost) this.unconfirmed = lost;
      else this.refused = revision;
    }
  }

  /* The draft as the file's bytes. */
  private body(): string {
    return joinFileText({ text: this.text, ...this.file });
  }

  private holdsStored(version: number, body: string): boolean {
    return this.baseBody !== null && this.baseBody.version === version && this.baseBody.body === body;
  }

  /* Sends a post with no answer again, with its id. The sidecar answers the
     version the first post made when it landed, and makes it now when it
     didn't, so the save lands once either way. Returns false when this post
     failed too. The save keeps its id for the next run unless the refusal
     proves the first post never landed. */
  private async settle({ save, revision }: UnconfirmedSave): Promise<boolean> {
    try {
      const result = await savePageVersion(this.pageId, save);
      this.unconfirmed = null;
      this.saved(result, save, revision);
      return true;
    } catch (error) {
      /* A join or Discard can end the post while its answer is on the way. */
      if (!this.unconfirmed) return true;
      this.failure = saveFailure(error);
      if (refusesTheSaveForGood(error)) {
        this.lost = this.lost.filter(other => other.save !== save);
        this.unconfirmed = null;
        this.refused = revision;
      }
      return false;
    }
  }

  /* `save`, the text of `revision`, landed as `version`. The base only moves
     forward: a save that lands after rebase() named a newer version keeps that
     one, and the page doesn't name the save as its last. The head the save
     replaced is a race when it is newer than the draft's base and this window
     didn't save it. An older one is in the draft already, and so is the one an
     answer names after the page showed that the save landed (takeLanded). */
  private saved(
    { version, concurrent_with }: Pick<PageWriteResult, 'version' | 'concurrent_with'>, save: SavedText, revision: number,
  ): void {
    const body = save.body_markdown;
    if (concurrent_with !== null && concurrent_with > this.base && !this.own.has(concurrent_with)) {
      this.race = { first: concurrent_with, second: version };
    }
    /* An older change that lands late as the newest version replaced the text
       that counted as saved, so that text needs a save again. */
    const replacesSaved = version > this.base && revision < this.savedRevision && body !== this.body();
    if (replacesSaved) this.savedRevision = revision;
    this.base = Math.max(this.base, version);
    if (this.base === version) {
      this.baseBody = { version, body };
      this.savedVersion = version;
    }
    this.own = new Set([...this.own, version]);
    this.lost = this.lost.filter(other => other.save.body_markdown !== body);
    recordLandedSave(this.pageId, version, save.base_version);
    this.successor()?.adopt({ version, body }, this.race);
    this.keep(revision);
    if (replacesSaved) this.startIdle();
  }

  /* The saver of an editor of the page that opened after this one closed. */
  private successor(): PageSaver | null {
    const open = openSavers.get(this.pageId);
    return open !== undefined && open !== this ? open : null;
  }

  /* The text of `revision` needs no more saving. The draft goes, or keeps
     only the text typed since, stored at once on the base the save moved it
     to; when another editor of the page opened since, the draft is that
     editor's, also once it closed with other text. A save that raced keeps
     the draft too, with the race, so the page's next editor joins the other
     version if this one closes first. A late answer for an older change leaves
     a newer one that already counts as saved. */
  private keep(revision: number): void {
    this.savedRevision = Math.max(this.savedRevision, revision);
    if (this.joinedRace !== null && revision >= this.joinedRace.revision) this.joinedRace = null;
    const left = this.closed ? readPageDraft(this.pageId) : null;
    if (this.successor() || (left && left.text !== this.text)) return;
    if (this.revision !== this.savedRevision || this.race !== null) {
      this.moveDraft();
      return;
    }
    clearPageDraft(this.pageId);
    this.draftBase = null;
    this.draftFailure = null;
  }

  /* Records a version an earlier editor of the page saved after it closed,
     so a newer-version check skips it and a save that replaces it is no race.
     A save that waited for that version gets a pause again. Where that save
     raced another version that this draft lacks, the race is this draft's to
     join.
     A save that lands as the page's newest version is this draft's base from
     here on, and holds a raced version that joined before it. The text on screen is the user's newer one, so where it counted as
     saved and that save wrote over it, it needs a save again. An untouched
     restored draft isn't its base's stored body, and stays unsaved as it is. */
  private adopt({ version, body }: StoredBody, race: PageSaveRace | null): void {
    if (race !== null && race.first > this.base) this.race = race;
    this.own = new Set([...this.own, version]);
    if (version > this.base) {
      const replacesSaved = this.holdsStored(this.base, this.body()) && this.body() !== body;
      this.joined = new Set([...this.joined, this.base]);
      this.joinedRace = null;
      this.moveBase(version, body);
      if (replacesSaved) this.revision += 1;
      if (this.revision !== this.savedRevision) this.moveDraft();
    }
    this.startIdle();
    this.emit();
  }

  private draft(): PageDraft {
    const { separator, bom } = this.file;
    const { listedIn } = this.settings;
    return {
      pageId: this.pageId, baseVersion: this.base, text: this.text, separator, bom, savedAt: this.typedAt,
      ...listedIn !== undefined && { listedIn }, ...this.clash !== null && { clash: this.clash },
      ...this.race !== null && { race: this.race.first }, ...this.joinedRace !== null && { joinedRace: this.joinedRace.version },
    };
  }

  /* Stores the draft now as the page's one draft, and only then removes its
     drafts on other bases, so storage never goes without one. */
  private moveDraft(): void {
    this.draftBase = this.base;
    movePageDraft(this.draft());
  }

  /* Keeps the draft in local storage after the pause that coalesces typing.
     The first draft on a base moves at once instead, so a draft on an old
     base, such as a restored draft that a merge moved, goes only after it. */
  private writeDraft(): void {
    if (this.draftBase === this.base) writePageDraft(this.draft());
    else this.moveDraft();
  }

  /* Starts the pause before the text saves itself, unless one runs: only the
     user's own change restarts it, so another writer who saves often never
     puts the user's save off. */
  private startIdle(): void {
    if (this.idleTimer !== null) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.settings.afterEdits(() => this.idleSave());
    }, this.settings.idleMs);
  }

  private stopIdle(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private outcome(): SaveOutcome {
    return { state: this.stateNow(), race: this.race };
  }

  private stateNow(): SaveState {
    if (this.clash !== null) return { kind: 'unsaved', clash: true };
    if (this.posting !== null && this.posting === this.revision) return { kind: 'saving' };
    if (this.failure) return { kind: 'failed', reason: this.failure };
    if (this.revision !== this.savedRevision) return { kind: 'unsaved' };
    if (this.savedVersion !== null) return { kind: 'saved', version: this.savedVersion };
    return { kind: 'clean' };
  }

  /* Publishes a new snapshot when anything the page shows changed. */
  private emit(): void {
    const next = this.view();
    const shown = this.snapshot;
    if (sameState(shown.state, next.state) && shown.baseVersion === next.baseVersion && shown.stored === next.stored
      && shown.ownVersions === next.ownVersions && shown.race === next.race && shown.clash === next.clash
      && shown.draftFailure === next.draftFailure) return;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}

/*
 * Saves a Library page's draft as the user's version: on demand, after
 * `idleMs` without a change, and when the editor closes. The idle save runs
 * while the page's tab is hidden too, since a hidden tab keeps its editor
 * mounted. No save goes out while the page is read-only, a clash is open, a
 * race isn't joined or a newer version waits to join (PageSaver.holds()). One
 * save runs at a time. A failed save keeps the draft. Unless a join or Discard
 * replaced it, a post that got no answer is sent again with its id, which the
 * sidecar answers with the version that post made if it landed after all.
 */
export function usePageSave({
  pageId, baseVersion, baseBody = null, isRestored = false, clash = null, race = null, joinedRace = null, separator, bom, getText,
  afterEdits = runNow, idleMs = DRAFT_IDLE_MS, getHeadVersion, listedIn,
}: UsePageSaveOptions): UsePageSave {
  const open = () => new PageSaver(
    pageId, baseVersion, baseBody, isRestored, clash, race, joinedRace, { separator, bom },
    { getText, afterEdits, idleMs, getHeadVersion, listedIn });
  const [saver, setSaver] = useState(open);
  if (saver.pageId !== pageId) setSaver(open());
  useLayoutEffect(() => {
    saver.configure({ getText, afterEdits, idleMs, getHeadVersion, listedIn });
  }, [saver, getText, afterEdits, idleMs, getHeadVersion, listedIn]);
  useEffect(() => {
    saver.open();
    return () => { void saver.close(); };
  }, [saver]);
  const snapshot = useSyncExternalStore(saver.subscribe, saver.getSnapshot);
  return {
    ...snapshot,
    now: saver.now,
    noteChange: saver.noteChange,
    save: saver.save,
    saveIfCurrent: saver.saveIfCurrent,
    retry: saver.retry,
    posted: saver.posted,
    rebase: saver.rebase,
    closeClash: saver.closeClash,
    discard: saver.discard,
    takeLanded: saver.takeLanded,
    takeLost: saver.takeLost,
    close: saver.close,
    suspendAutoSave: saver.suspendAutoSave,
  };
}
