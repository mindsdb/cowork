import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { LIBRARY_MAX_BODY_BYTES } from '../../../../shared/factory-contract';
import { joinFileText, utf8ByteLength, type LineSeparator } from '../../components/markdown/markdownEditorText';
import {
  clearPageDraft, movePageDraft, onPageDraftWriteFailure, writePageDraft, type PageDraft, type PageDraftWriteFailure,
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
   the editor opened. `saving`: a save of the text on screen is on its way. */
export type SaveState =
  | { kind: 'clean' }
  | { kind: 'unsaved' }
  | { kind: 'saving' }
  | { kind: 'saved'; version: number }
  | { kind: 'failed'; reason: SaveFailure };

/* A save of this window's that raced another: `first` is the head it
   replaced, the sidecar's `concurrent_with`, and `second` is the window's
   own version. */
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

export interface UsePageSaveOptions {
  pageId: string;
  /* The version the draft starts from, read when the hook mounts. */
  baseVersion: number;
  /* The stored body of `baseVersion`, when the window holds it, read when
     the hook mounts. A draft that holds its base's stored body holds no
     change, so it never saves. */
  baseBody?: string | null;
  separator: LineSeparator;
  bom: boolean;
  /* The editor's text, read at each noteChange(). */
  getText: () => string;
  /* Runs `next` once the edits still on their way into the text, such as a
     pasted image's link, are in it: at once when none is. The closing save
     runs so, and carries them. */
  afterEdits?: (next: () => Promise<void>) => Promise<void>;
  /* How long after the last change an unsaved draft saves itself. */
  idleMs?: number;
  /* When supplied, idle saves, closing saves and Retry wait for a merge if the page
     has moved ahead of the draft. Read at the time of the write. */
  getHeadVersion?: () => number;
  /* The project whose Library list names the page, which each stored draft
     records for pruneDrafts(). Absent for a page that list never names, such
     as a work item's User story. */
  listedIn?: string;
}

export interface UsePageSave {
  state: SaveState;
  /* The version the draft now builds on: the window's last saved version,
     or the version rebase() named. */
  baseVersion: number;
  /* The versions this window saved, which a newer-version check skips. */
  ownVersions: ReadonlySet<number>;
  race: PageSaveRace | null;
  /* Marks the draft unsaved, keeps it in local storage and restarts the idle
     wait. `savedAt` is when the user wrote the text, when that was before
     now: a restored draft handed over untouched keeps its own time, so the
     next restore of it names that time. */
  noteChange(savedAt?: number): void;
  /* Saves the draft, and answers what the save left. It does nothing when the
     draft is saved, and a save asked for while one is on its way runs once,
     after it. An explicit save can still overwrite a newer version. */
  save(): Promise<SaveOutcome>;
  /* A save for an action such as Archive. Null when an automatic write
     would be unsafe, including after waiting for a previous save. */
  saveIfCurrent(): Promise<SaveOutcome | null>;
  /* Library Retry also waits for pasted links and checks the current head. */
  retry(): Promise<SaveOutcome>;
  /* Moves the draft onto another version, as after a merge, with the text
     getText() answers now, so the caller sets the merged text first. `body`
     is that version's stored body, when the caller holds it. `file` is the
     byte order mark and line break the draft takes with it, when they change,
     so a noteChange() right after already writes them. */
  rebase(baseVersion: number, body?: string, file?: DraftFile): void;
  clearRace(): void;
  /* Takes the page's `version`, which holds the draft's text as `body`, as the
     save of the draft, as when a save landed and its answer was lost. */
  takeLanded(version: number, body: string): void;
  /* The same for a save that got no answer, when the page's `version` holds
     the text it sent. Text typed since stays the draft, on that version.
     Answers whether it took the save. */
  takeLost(version: number, body: string): boolean;
  /* The stored body of `baseVersion`, when the window holds it: the text the
     tray quotes. The snapshot's own, so a render that reads both agrees. */
  stored: StoredBody | null;
  /* The same, as of now, for a caller that just awaited a save. */
  storedNow(): StoredBody | null;
  /* Closes the saver now, as the editor's close does: an unsaved draft goes
     out as a closing save, which settledPageSaves() waits for. Answers what
     that save left. The editor's own close afterwards answers the same save. */
  close(): Promise<SaveOutcome>;
  /* A page that just became read-only keeps its draft through unmount. */
  suspendAutoSave(): void;
  /* The last failure to keep the draft in local storage, until a save stores it. */
  draftFailure: PageDraftWriteFailure | null;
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

/* What a draft's bytes hold beside the editor's text. */
export interface DraftFile {
  separator: LineSeparator;
  bom: boolean;
}

interface SaverSettings extends DraftFile {
  getText: () => string;
  afterEdits: (next: () => Promise<void>) => Promise<void>;
  idleMs: number;
  getHeadVersion?: () => number;
  listedIn?: string;
}

/* The afterEdits of an editor that has no edit on its way into the text,
   which runs `next` at once. */
const runNow = (next: () => Promise<void>): Promise<void> => next();

interface SaveSnapshot {
  state: SaveState;
  baseVersion: number;
  ownVersions: ReadonlySet<number>;
  race: PageSaveRace | null;
  draftFailure: PageDraftWriteFailure | null;
  stored: StoredBody | null;
}

/* A post whose answer never came back: what it sent, its id among them, and
   the change it carried. */
interface UnconfirmedSave {
  save: PageSave;
  revision: number;
}

/* The saver of each page's open editor. */
const openSavers = new Map<string, PageSaver>();

/* A save an editor sent as it closed, until it ends. */
interface ClosingSave {
  pageId: string;
  done: Promise<void>;
}

const closingSaves = new Set<ClosingSave>();

/* The newest version this window saved of each page. */
const landedVersions = new Map<string, number>();

/* Records a version that holds a save of this window's. */
export function recordLandedSave(pageId: string, version: number): void {
  landedVersions.set(pageId, Math.max(landedVersions.get(pageId) ?? version, version));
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
  return landedVersions.get(pageId) ?? null;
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
 * `revision` counts the changes noted so far, and `savedRevision` is the
 * newest change a landed save carried. The draft is unsaved while they
 * differ, so a save that lands after the text moved leaves it unsaved.
 */
class PageSaver {
  private settings: SaverSettings;
  private base: number;
  /* The stored body of `base`, when the window holds it. */
  private baseBody: StoredBody | null;
  private own: ReadonlySet<number> = new Set();
  private race: PageSaveRace | null = null;
  private draftFailure: PageDraftWriteFailure | null = null;
  private text = '';
  /* When the user wrote `text`, which its stored draft records. */
  private typedAt = 0;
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
  private unconfirmed: UnconfirmedSave | null = null;
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stopDraftFailures: (() => void) | null = null;
  /* True from close() until the editor opens again. */
  private closed = false;
  private autoSaveSuspended = false;
  /* The closing save close() sent, until the editor opens again. */
  private closingRun: Promise<SaveOutcome> | null = null;
  private readonly listeners = new Set<() => void>();
  private snapshot: SaveSnapshot;

  constructor(readonly pageId: string, baseVersion: number, baseBody: string | null, settings: SaverSettings) {
    this.base = baseVersion;
    this.baseBody = baseBody === null ? null : { version: baseVersion, body: baseBody };
    this.settings = settings;
    this.snapshot = {
      state: { kind: 'clean' }, baseVersion, ownVersions: this.own, race: null, draftFailure: null, stored: this.baseBody,
    };
  }

  configure(settings: SaverSettings): void {
    this.settings = settings;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = (): SaveSnapshot => this.snapshot;

  storedNow = (): StoredBody | null => this.baseBody;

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
    if (this.running !== null && this.queued === null && this.posting === revision) await this.running;
    else if (this.refused === revision) return;
    else if (this.settings.getHeadVersion || this.autoSaveSuspended) await this.automaticSave();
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

  private holdsAutomaticSave(): boolean {
    const head = this.settings.getHeadVersion?.();
    return this.autoSaveSuspended || (head !== undefined && head > this.base && !this.own.has(head));
  }

  /* Recheck the head after any paste and previous save. An idle request
     belongs to one revision: more typing restarts its pause. A closing
     request has no revision and always takes the last change. */
  private async automaticSave(idleRevision?: number): Promise<void> {
    while (this.running) await (this.queued ?? this.running);
    if (idleRevision !== undefined && (this.closed || this.revision !== idleRevision)) return;
    if (this.holdsAutomaticSave()) return;
    return this.start(true, idleRevision);
  }

  /* A change that brings the text back to its base's stored body leaves
     nothing to save, unless a save is on its way or unconfirmed, since that
     save may still move the base. A change that brings the body back within
     LIBRARY_MAX_BODY_BYTES ends a too_large failure at once, rather than at
     the next save. */
  noteChange = (savedAt?: number): void => {
    this.revision += 1;
    this.text = this.settings.getText();
    this.typedAt = savedAt ?? Date.now();
    this.stopIdle();
    if (this.failure === 'too_large' && utf8ByteLength(this.body()) <= LIBRARY_MAX_BODY_BYTES) this.failure = null;
    if (this.running === null && this.unconfirmed === null && this.holdsStored(this.base, this.body())) {
      this.failure = null;
      this.keep(this.revision);
    } else {
      this.writeDraft();
      if (!this.closed && !this.autoSaveSuspended) {
        const revision = this.revision;
        this.idleTimer = setTimeout(() => {
          if (this.settings.getHeadVersion) void this.settings.afterEdits(() => this.automaticSave(revision));
          else void this.save();
        }, this.settings.idleMs);
      }
    }
    this.emit();
  };

  /* A save the closed editor still asks for, such as a restored draft's on
     leaving, is a closing save too. */
  save = (): Promise<SaveOutcome> => (this.closed ? this.closing(this.saveRun()) : this.saveRun())
    .then(() => this.outcome());

  saveIfCurrent = async (): Promise<SaveOutcome | null> => {
    await this.automaticSave();
    return this.holdsAutomaticSave() ? null : this.outcome();
  };

  retry = (): Promise<SaveOutcome> => {
    if (!this.settings.getHeadVersion) return this.save();
    return this.settings.afterEdits(() => this.automaticSave()).then(() => this.outcome());
  };

  /* A save of this window's that already moved the base past `baseVersion`
     keeps its version as the base: the draft holds that save's text, so a
     merge that loaded an older version while it landed builds on it too.
     A draft on the signed plan's version, or a later one, holds what
     `user_story_signed` asked for, so that failure ends here.
     The draft that moves holds the editor's text now, which the caller sets
     to the merged text before it rebases. The text of the last noteChange()
     lacks the new version's lines, and a crash before the next write would
     restore it as a draft on that version.
     The page then shows a version this window didn't save, so the line that
     names its last save goes. */
  rebase = (baseVersion: number, body?: string, file?: DraftFile): void => {
    if (file) this.settings = { ...this.settings, separator: file.separator, bom: file.bom };
    if (baseVersion < this.base && this.own.has(this.base)) return;
    /* Replaying a lost post can create a version when the original never
       landed. A Library merge supersedes that body and needs its own id. */
    if (this.settings.getHeadVersion && this.unconfirmed && this.unconfirmed.save.base_version < baseVersion) {
      this.unconfirmed = null;
    }
    this.base = baseVersion;
    if (this.savedVersion !== null && this.savedVersion < baseVersion) this.savedVersion = null;
    if (this.failure === 'user_story_signed') this.failure = null;
    this.baseBody = body === undefined ? null : { version: baseVersion, body };
    this.text = this.settings.getText();
    if (this.revision !== this.savedRevision) this.moveDraft();
    this.emit();
  };

  clearRace = (): void => {
    this.race = null;
    this.emit();
  };

  /* Nothing is left to send or to confirm. A post still on its way ends as
     its answer comes, and a failure of it says nothing about the draft. The
     version it replaced is the one before it, as the lost answer's
     `concurrent_with` said when that one is newer than the draft's base. */
  takeLanded = (version: number, body: string): void => {
    this.stopIdle();
    this.landed(version, body, this.revision);
  };

  takeLost = (version: number, body: string): boolean => {
    const lost = this.unconfirmed;
    if (!lost || this.posting !== null || lost.save.body_markdown !== body) return false;
    this.landed(version, body, lost.revision);
    return true;
  };

  private landed(version: number, body: string, revision: number): void {
    this.unconfirmed = null;
    this.failure = null;
    const replaced = version - 1;
    this.saved({ version, concurrent_with: replaced > this.base ? replaced : null }, revision, body);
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

  private start(automatic = false, idleRevision?: number): Promise<void> {
    if (this.autoSaveSuspended || this.revision === this.savedRevision) return Promise.resolve();
    const running = this.run(automatic, idleRevision).finally(() => { this.running = null; });
    this.running = running;
    return running;
  }

  private async run(automatic: boolean, idleRevision?: number): Promise<void> {
    this.stopIdle();
    this.failure = null;
    this.posting = this.revision;
    this.emit();
    try {
      if (this.unconfirmed) {
        if (!(await this.settle(this.unconfirmed))) return;
        /* A newer version or another keystroke may have arrived while the
           lost post settled. New typing has its own idle timer. */
        if (automatic && this.holdsAutomaticSave()) return;
        if (idleRevision !== undefined && this.revision !== idleRevision) return;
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
      this.saved(await savePageVersion(this.pageId, save), revision, body);
    } catch (error) {
      /* The page may have shown that this save landed (takeLanded), or a
         Library merge may have superseded it, before it failed. */
      if (this.savedRevision >= revision || (this.settings.getHeadVersion && base < this.base)) return;
      this.failure = saveFailure(error);
      if (mayHaveSaved(error)) this.unconfirmed = { save, revision };
      else this.refused = revision;
    }
  }

  /* The draft as the file's bytes. */
  private body(): string {
    const { separator, bom } = this.settings;
    return joinFileText({ text: this.text, separator, bom });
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
      this.saved(result, revision, save.body_markdown);
      return true;
    } catch (error) {
      /* A merge can retire the request while Retry waits for its answer. */
      if (!this.unconfirmed) return true;
      this.failure = saveFailure(error);
      if (refusesTheSaveForGood(error)) {
        this.unconfirmed = null;
        this.refused = revision;
      }
      return false;
    }
  }

  /* A save of `revision` landed as `version`, holding `body`. The base only
     moves forward: a save that lands after rebase() named a newer version
     keeps that one, and the page doesn't name the save as its last. A head
     the save replaced that this window saved itself is no race. When the page
     showed that the save landed before its answer came (takeLanded), the
     answer doesn't name the race again. */
  private saved(
    { version, concurrent_with }: Pick<PageWriteResult, 'version' | 'concurrent_with'>, revision: number, body: string,
  ): void {
    const counted = this.own.has(version);
    /* An older change that lands late as the newest version replaced the text
       that counted as saved, so that text needs a save again. */
    if (version > this.base && body !== this.body()) this.savedRevision = Math.min(this.savedRevision, revision);
    this.base = Math.max(this.base, version);
    if (this.base === version) {
      this.baseBody = { version, body };
      this.savedVersion = version;
    }
    this.own = new Set([...this.own, version]);
    if (!counted && concurrent_with !== null && !this.own.has(concurrent_with)) this.race = { first: concurrent_with, second: version };
    recordLandedSave(this.pageId, version);
    this.successor()?.adopt(version);
    this.keep(revision);
  }

  /* The saver of an editor of the page that opened after this one closed. */
  private successor(): PageSaver | null {
    const open = openSavers.get(this.pageId);
    return open !== undefined && open !== this ? open : null;
  }

  /* The text of `revision` needs no more saving. The draft goes, or keeps
     only the text typed since, stored at once on the base the save moved it
     to; when another editor of the page opened since, the draft is that
     editor's. A late answer for an older change leaves a newer one that
     already counts as saved. */
  private keep(revision: number): void {
    this.savedRevision = Math.max(this.savedRevision, revision);
    if (this.successor()) return;
    if (this.revision !== this.savedRevision) {
      this.moveDraft();
      return;
    }
    clearPageDraft(this.pageId);
    this.draftBase = null;
    this.draftFailure = null;
  }

  /* Records a version an earlier editor of the page saved after it closed,
     so a newer-version check skips it and a save that replaces it is no race. */
  private adopt(version: number): void {
    this.own = new Set([...this.own, version]);
    this.emit();
  }

  private draft(): PageDraft {
    const { separator, bom, listedIn } = this.settings;
    return {
      pageId: this.pageId, baseVersion: this.base, text: this.text, separator, bom, savedAt: this.typedAt,
      ...listedIn !== undefined && { listedIn },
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

  private stopIdle(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private outcome(): SaveOutcome {
    return { state: this.stateNow(), race: this.race };
  }

  private stateNow(): SaveState {
    if (this.posting !== null && this.posting === this.revision) return { kind: 'saving' };
    if (this.failure) return { kind: 'failed', reason: this.failure };
    if (this.revision !== this.savedRevision) return { kind: 'unsaved' };
    if (this.savedVersion !== null) return { kind: 'saved', version: this.savedVersion };
    return { kind: 'clean' };
  }

  /* Publishes a new snapshot when anything the page shows changed. */
  private emit(): void {
    const state = this.stateNow();
    const shown = this.snapshot;
    if (sameState(shown.state, state) && shown.baseVersion === this.base && shown.ownVersions === this.own
      && shown.race === this.race && shown.draftFailure === this.draftFailure && shown.stored === this.baseBody) return;
    this.snapshot = {
      state, baseVersion: this.base, ownVersions: this.own, race: this.race, draftFailure: this.draftFailure, stored: this.baseBody,
    };
    for (const listener of this.listeners) listener();
  }
}

/*
 * Saves a Library page's draft as the user's version: on demand, after
 * `idleMs` without a change, and when the editor closes. The idle save runs
 * while the page's tab is hidden too, since a hidden tab keeps its editor
 * mounted. A Library page and a User story hold automatic writes behind a
 * newer version. One save runs at a time. A failed save keeps the draft.
 * Unless a Library merge replaced the draft, a post that got no answer is
 * sent again with its id, which the sidecar answers with the version that
 * post made if it landed after all.
 */
export function usePageSave({
  pageId, baseVersion, baseBody = null, separator, bom, getText, afterEdits = runNow, idleMs = DRAFT_IDLE_MS, getHeadVersion, listedIn,
}: UsePageSaveOptions): UsePageSave {
  const [saver, setSaver] = useState(() => new PageSaver(
    pageId, baseVersion, baseBody, { separator, bom, getText, afterEdits, idleMs, getHeadVersion, listedIn }));
  if (saver.pageId !== pageId) {
    setSaver(new PageSaver(pageId, baseVersion, baseBody, { separator, bom, getText, afterEdits, idleMs, getHeadVersion, listedIn }));
  }
  useLayoutEffect(() => {
    saver.configure({ separator, bom, getText, afterEdits, idleMs, getHeadVersion, listedIn });
  }, [saver, separator, bom, getText, afterEdits, idleMs, getHeadVersion, listedIn]);
  useEffect(() => {
    saver.open();
    return () => { void saver.close(); };
  }, [saver]);
  const snapshot = useSyncExternalStore(saver.subscribe, saver.getSnapshot);
  return {
    ...snapshot,
    noteChange: saver.noteChange,
    save: saver.save,
    saveIfCurrent: saver.saveIfCurrent,
    retry: saver.retry,
    rebase: saver.rebase,
    clearRace: saver.clearRace,
    takeLanded: saver.takeLanded,
    takeLost: saver.takeLost,
    storedNow: saver.storedNow,
    close: saver.close,
    suspendAutoSave: saver.suspendAutoSave,
  };
}
