/*
 * The text a person typed into a Library page and hasn't saved yet. Each
 * draft is kept in the window's local storage under its page and the version
 * it started from, so a crash or a reload loses nothing. On the web build the
 * key also carries the signed-in subject and organization
 * (organizationCacheIdentity); the desktop key carries neither. The purges in
 * accountLocalState remove every key with this prefix on an account or
 * organization switch, and they call forgetPageDrafts(), so the write that
 * runs as the page hides can't put a draft back.
 *
 * Memory holds every draft this window wrote, and storage only lets a draft
 * outlive the window. A failed storage write therefore keeps the draft here
 * and tells the listeners, so the page can say its draft isn't kept on disk.
 * Chromium writes local storage to disk some seconds after a change, so each
 * change to the stored drafts also asks the desktop app to write it now, at
 * most once a second and less often for a large draft: a force-quit right
 * after typing keeps the draft. The removal of a page's drafts asks at once,
 * so a force-quit right after a save doesn't bring the draft back.
 */
import { wellFormed, type LineSeparator } from '../../components/markdown/markdownEditorText';
import { storageKeyForOrganizationIdentity } from '../../lib/organizationCacheIdentity';
import { flushLibraryDrafts } from '../../../platform/host';
import type { LineRange, MergeClash } from './threeWayMerge';

/* One paragraph that the draft and a version still clash on: the version's
   lines, and the text both build on there. */
export type ClashPart = Pick<MergeClash, 'theirs' | 'base'>;

/* The paragraphs a draft still clashes on with `version`, whose other
   changes the draft already holds. sharedText() of that version's stored body
   and these parts is the base that merges the draft with it again and brings
   the same clashes back. */
export interface DraftClash {
  version: number;
  /* In the version's order, and never empty. */
  parts: readonly ClashPart[];
}

/* A draft's clash as storage gave it. `damaged`: the draft was stored with a
   clash that this window can't read, so what it clashes on isn't known. */
export type StoredClash = DraftClash | 'damaged';

export interface PageDraft {
  pageId: string;
  baseVersion: number;
  text: string;
  separator: LineSeparator;
  bom: boolean;
  /* When the draft was written, in milliseconds since the epoch. */
  savedAt: number;
  /* The project whose Library list names the page, so a full read of that
     list that lacks the page proves the page gone (pruneDrafts). Absent for a
     page that list never names, such as a work item's note. */
  listedIn?: string;
  /* What the draft still clashes on. No save of a draft with one goes out,
     and a damaged one holds the saves too: `baseVersion` is already the newer
     version, so a save would drop that version's paragraphs with no word. */
  clash?: StoredClash;
  /* The version that the user's save raced, where `baseVersion` is that save
     and the draft doesn't hold the version yet. No save goes out before it
     joins the draft. */
  race?: number;
  /* The same version once it joined the draft, until a save holds the text it
     joined. The page's versions don't hold its words before that. */
  joinedRace?: number;
}

/* `quota`: storage is full. `unavailable`: this window can't use storage, or
   the organization identity that keys the draft isn't known yet. */
export type PageDraftWriteFailure = 'quota' | 'unavailable';

type FailureListener = (pageId: string, failure: PageDraftWriteFailure) => void;

/* What a stored draft holds beside its key. */
interface StoredDraft {
  v: 1;
  text: string;
  separator: LineSeparator;
  bom: boolean;
  savedAt: number;
  /* Absent on a draft stored before drafts named their list. */
  listedIn?: string;
  /* A StoredClash, read by readClash(). */
  clash?: unknown;
  /* Versions, read by isRaced(). */
  race?: unknown;
  joinedRace?: unknown;
}

const PREFIX = 'cowork:library-page-draft:';
const FORMAT = 1;
const WRITE_DELAY_MS = 400;
/* The shortest time between two asks to write storage to disk. An ask that
   wrote a large draft waits longer before the next: one millisecond for each
   DISK_WRITE_CHARS_PER_MS characters of it, so steady typing in a 1.5 MB page
   asks about every 25 seconds rather than rewriting the whole draft on disk
   each second. */
const DISK_WRITE_GAP_MS = 1_000;
const DISK_WRITE_CHARS_PER_MS = 64;

/* Every draft this window wrote, and the drafts waiting for the coalesced
   storage write, both by draft name. */
const held = new Map<string, PageDraft>();
const pending = new Map<string, PageDraft>();
const listeners = new Set<FailureListener>();
let writeTimer: ReturnType<typeof setTimeout> | null = null;
/* The gap after the last ask to write storage to disk, whether a change
   since wants another at its end, and the longest draft text, in characters,
   that the changes for the next ask stored. */
let diskWriteGap: ReturnType<typeof setTimeout> | null = null;
let diskWriteWanted = false;
let diskWriteSize = 0;

/* Asks the desktop app to write storage to disk now, or at the end of the
   gap after the last ask. `size` is the length of the draft text the change
   stored, or 0 for a removal, and sets how long the gap after the ask lasts. */
function askForDiskWrite(size: number): void {
  diskWriteSize = Math.max(diskWriteSize, size);
  if (diskWriteGap !== null) {
    diskWriteWanted = true;
    return;
  }
  flushLibraryDrafts();
  const gap = Math.max(DISK_WRITE_GAP_MS, diskWriteSize / DISK_WRITE_CHARS_PER_MS);
  diskWriteSize = 0;
  diskWriteGap = setTimeout(() => {
    diskWriteGap = null;
    if (!diskWriteWanted) return;
    diskWriteWanted = false;
    askForDiskWrite(0);
  }, gap);
}

/* The start of every draft name for the page. The page id is encoded, so
   the colon before the base version always ends it. */
function pageName(pageId: string): string {
  return PREFIX + encodeURIComponent(pageId) + ':';
}

function draftName(pageId: string, baseVersion: number): string {
  return pageName(pageId) + baseVersion;
}

function storageKey(pageId: string, baseVersion: number): string | null {
  return storageKeyForOrganizationIdentity(draftName(pageId, baseVersion), null);
}

/* The window's local storage, or null where reading it throws. */
function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isLineSeparator(value: unknown): value is LineSeparator {
  return value === '\r\n' || value === '\n' || value === '\r';
}

function isStoredDraft(value: unknown): value is StoredDraft {
  return typeof value === 'object' && value !== null
    && 'v' in value && value.v === FORMAT
    && 'text' in value && typeof value.text === 'string'
    && 'separator' in value && isLineSeparator(value.separator)
    && 'bom' in value && typeof value.bom === 'boolean'
    && 'savedAt' in value && typeof value.savedAt === 'number' && Number.isFinite(value.savedAt)
    && (!('listedIn' in value) || typeof value.listedIn === 'string');
}

/* A run of whole lines, or an empty one just before line `from`. */
function isLineRange(value: unknown): value is LineRange {
  return typeof value === 'object' && value !== null
    && 'from' in value && typeof value.from === 'number' && Number.isSafeInteger(value.from) && value.from >= 1
    && 'to' in value && typeof value.to === 'number' && Number.isSafeInteger(value.to) && value.to >= value.from - 1;
}

function isClashPart(value: unknown): value is ClashPart {
  return typeof value === 'object' && value !== null
    && 'theirs' in value && isLineRange(value.theirs) && 'base' in value && typeof value.base === 'string';
}

/* At least one part, each below the one before it, as sharedText() reads them. */
function areClashParts(value: unknown): value is ClashPart[] {
  return Array.isArray(value) && value.length > 0 && value.every(isClashPart)
    && value.every((part, index) => index === 0 || part.theirs.from > value[index - 1].theirs.to);
}

function isDraftClash(value: unknown): value is DraftClash {
  return typeof value === 'object' && value !== null
    && 'version' in value && typeof value.version === 'number' && Number.isSafeInteger(value.version)
    && 'parts' in value && areClashParts(value.parts);
}

/* A stored draft's clash. Anything but a clash sharedText() can read is
   damaged, so the draft never opens as one that is free to save. */
function readClash(value: unknown): StoredClash {
  return isDraftClash(value) ? value : 'damaged';
}

/* Whether a stored race names a version that the save on `baseVersion` can
   have raced. Any other is dropped, and the draft keeps its text. */
function isRaced(race: unknown, baseVersion: number): race is number {
  return typeof race === 'number' && Number.isSafeInteger(race) && race >= 1 && race < baseVersion;
}

/* The stored draft under `key`, or null when its value isn't one. */
function readStored(storage: Storage, key: string): StoredDraft | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(key) ?? '');
    return isStoredDraft(value) ? value : null;
  } catch {
    return null;
  }
}

/* A stored draft's key, and the base version the key names. */
interface StoredKey {
  key: string;
  baseVersion: number;
}

/* The stored keys of the page's drafts under this window's identity. */
function storedKeys(storage: Storage, pageId: string): StoredKey[] {
  const name = pageName(pageId);
  const found: StoredKey[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    const digits = key?.startsWith(name) ? /^\d+/.exec(key.slice(name.length))?.[0] : undefined;
    if (!key || !digits) continue;
    const baseVersion = Number(digits);
    if (key === storageKey(pageId, baseVersion)) found.push({ key, baseVersion });
  }
  return found;
}

/* The page's drafts in storage. A value that isn't a draft is ignored. A
   lone surrogate in a draft's text, which no file holds, is repaired as the
   editor repairs it, rather than the user's text dropped. */
function storedDrafts(pageId: string): PageDraft[] {
  const storage = localStore();
  if (!storage) return [];
  const drafts: PageDraft[] = [];
  try {
    for (const { key, baseVersion } of storedKeys(storage, pageId)) {
      const stored = readStored(storage, key);
      if (!stored) continue;
      const { text, separator, bom, savedAt, listedIn, clash, race, joinedRace } = stored;
      drafts.push({
        pageId, baseVersion, text: wellFormed(text), separator, bom, savedAt, ...listedIn !== undefined && { listedIn },
        ...clash !== undefined && { clash: readClash(clash) }, ...isRaced(race, baseVersion) && { race },
        ...isRaced(joinedRace, baseVersion) && { joinedRace },
      });
    }
  } catch {
    /* Storage that can't be listed holds no draft this window can restore. */
  }
  return drafts;
}

/* The page's draft on its newest base version, from this window or from
   storage, and the newest written of those. A page's versions only grow, so
   the base orders drafts where two wall clocks could not. A merge changes a
   draft and leaves its time, so of two with one time this window's own is the
   newer. An empty text is a draft too. */
export function readPageDraft(pageId: string): PageDraft | null {
  const name = pageName(pageId);
  const mine = [...held].filter(([key]) => key.startsWith(name)).map(([, draft]) => draft);
  let newest: PageDraft | null = null;
  for (const draft of [...storedDrafts(pageId), ...mine]) {
    if (newest === null || draft.baseVersion > newest.baseVersion
      || (draft.baseVersion === newest.baseVersion && draft.savedAt >= newest.savedAt)) newest = draft;
  }
  return newest;
}

/* Keeps the draft now and writes it to storage after a short pause, so a
   burst of typing costs one write. */
export function writePageDraft(draft: PageDraft): void {
  const name = draftName(draft.pageId, draft.baseVersion);
  held.set(name, draft);
  pending.set(name, draft);
  writeTimer ??= setTimeout(flushPageDrafts, WRITE_DELAY_MS);
}

function storeDraft(storage: Storage | null, draft: PageDraft): PageDraftWriteFailure | null {
  const key = storageKey(draft.pageId, draft.baseVersion);
  if (storage === null || key === null) return 'unavailable';
  const stored: StoredDraft = {
    v: FORMAT, text: draft.text, separator: draft.separator, bom: draft.bom, savedAt: draft.savedAt,
    ...draft.listedIn !== undefined && { listedIn: draft.listedIn },
    ...draft.clash !== undefined && { clash: draft.clash }, ...draft.race !== undefined && { race: draft.race },
    ...draft.joinedRace !== undefined && { joinedRace: draft.joinedRace },
  };
  try {
    storage.setItem(key, JSON.stringify(stored));
    return null;
  } catch (error) {
    return error instanceof DOMException && error.name === 'QuotaExceededError' ? 'quota' : 'unavailable';
  }
}

/* Writes every pending draft to storage now. Returns the last failure, or
   null when every write landed. A failed draft stays in memory. */
export function flushPageDrafts(): PageDraftWriteFailure | null {
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = null;
  const storage = localStore();
  let failure: PageDraftWriteFailure | null = null;
  let stored = false;
  let size = 0;
  for (const draft of pending.values()) {
    const failed = storeDraft(storage, draft);
    if (failed === null) {
      stored = true;
      size = Math.max(size, draft.text.length);
      continue;
    }
    failure = failed;
    for (const listener of listeners) listener(draft.pageId, failed);
  }
  pending.clear();
  if (stored) askForDiskWrite(size);
  return failure;
}

/* Forgets the page's drafts in memory, those waiting for the pause too. */
function forgetPage(pageId: string): void {
  const name = pageName(pageId);
  for (const key of [...held.keys()]) if (key.startsWith(name)) held.delete(key);
  for (const key of [...pending.keys()]) if (key.startsWith(name)) pending.delete(key);
}

/* Removes the page's stored drafts, all but the one on `except` when it is
   given, and answers whether any went. */
function removeStoredDrafts(storage: Storage | null, pageId: string, except?: number): boolean {
  if (!storage) return false;
  let removed = false;
  try {
    for (const { key, baseVersion } of storedKeys(storage, pageId)) {
      if (baseVersion === except) continue;
      storage.removeItem(key);
      removed = true;
    }
  } catch {
    /* The clear in memory still keeps this window from restoring the draft. */
  }
  return removed;
}

/*
 * Keeps `draft` as the page's one draft, as after a merge or a save that
 * lands while the user types: it stores the draft now, then removes the
 * page's drafts on its other base versions, here and in storage, then asks
 * once for the disk write. Storage holds a draft of the page at every step,
 * so a crash in between restores the new draft or the old one, never none.
 * Full storage may have room once the old drafts go, so it tries once more
 * after them. A draft storage refuses stays in memory, its failure goes to
 * the listeners and back to the caller, and the old drafts stay unless they
 * went to make room.
 */
export function movePageDraft(draft: PageDraft): PageDraftWriteFailure | null {
  forgetPage(draft.pageId);
  held.set(draftName(draft.pageId, draft.baseVersion), draft);
  const storage = localStore();
  let failure = storeDraft(storage, draft);
  const removed = failure !== 'unavailable' && removeStoredDrafts(storage, draft.pageId, draft.baseVersion);
  if (failure === 'quota' && removed) failure = storeDraft(storage, draft);
  if (failure !== null) for (const listener of listeners) listener(draft.pageId, failure);
  if (failure === null || removed) askForDiskWrite(failure === null ? draft.text.length : 0);
  return failure;
}

/* Forgets every draft this window holds and the write waiting for its pause,
   and leaves storage alone. The account and organization purges call it after
   they remove the stored drafts: the write as the page hides would otherwise
   put back a draft that belongs to the account or organization being left. */
export function forgetPageDrafts(): void {
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = null;
  held.clear();
  pending.clear();
}

/* Removes every base version's draft for the page, here and in storage, and
   asks for the disk write at once, without waiting for the gap. The gap a
   large draft opened can last half a minute, and a force-quit inside it would
   bring back a draft that a save or Discard already ended. A removal costs
   the disk little, and it comes once per save or Discard. */
export function clearPageDraft(pageId: string): void {
  forgetPage(pageId);
  if (removeStoredDrafts(localStore(), pageId)) flushLibraryDrafts();
}

/* The pages with a draft stored under any identity. A key that names its
   page another way is no draft's. */
function storedPages(storage: Storage): Set<string> {
  const pages = new Set<string>();
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key?.startsWith(PREFIX)) continue;
    try {
      pages.add(decodeURIComponent(key.slice(PREFIX.length).split(':', 1)[0]));
    } catch {
      /* A key no window wrote. */
    }
  }
  return pages;
}

/*
 * Removes the stored drafts of the pages a full read of the project's
 * Library list proves gone. `knownPageIds` holds every page that read
 * returned, the archived and the reminded pages included. A draft goes only when
 * it names this project as the list that shows its page and the read lacks
 * that page. A draft that names no list, such as a work item's note's or one
 * stored before drafts named it, stays, and so does a draft this window wrote:
 * its page may be newer than the read.
 */
export function pruneDrafts(projectId: string, knownPageIds: ReadonlySet<string>): void {
  dropDrafts(projectId, draftsMissingFrom(projectId, knownPageIds));
}

/* The pages whose stored drafts name this project's list and that a read of
   it lacks, except a draft this window is writing: its page may be newer
   than the read. */
export function draftsMissingFrom(projectId: string, knownPageIds: ReadonlySet<string>): string[] {
  const storage = localStore();
  if (!storage) return [];
  const writing = new Set([...held.values()].map(draft => draft.pageId));
  const missing: string[] = [];
  try {
    for (const pageId of storedPages(storage)) {
      if (knownPageIds.has(pageId) || writing.has(pageId)) continue;
      if (storedKeys(storage, pageId).some(({ key }) => readStored(storage, key)?.listedIn === projectId)) missing.push(pageId);
    }
  } catch {
    /* Storage that can't be listed keeps its drafts. */
  }
  return missing;
}

/* Removes the stored drafts of these pages that name this project's list,
   except a draft this window is writing. */
export function dropDrafts(projectId: string, pageIds: readonly string[]): void {
  const storage = localStore();
  if (!storage || !pageIds.length) return;
  const writing = new Set([...held.values()].map(draft => draft.pageId));
  let removed = false;
  try {
    for (const pageId of pageIds) {
      if (writing.has(pageId)) continue;
      for (const { key } of storedKeys(storage, pageId)) {
        if (readStored(storage, key)?.listedIn !== projectId) continue;
        storage.removeItem(key);
        removed = true;
      }
    }
  } catch {
    /* Storage that can't be changed keeps its drafts. */
  }
  if (removed) askForDiskWrite(0);
}

/* Calls `listener` with the page and the failure each time a draft write
   fails. Returns the call that stops it. */
export function onPageDraftWriteFailure(listener: FailureListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* A reload or a quit inside the pause would lose the last burst, and one
   inside the gap the disk write that would keep it. */
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (pending.size > 0) flushPageDrafts();
    if (!diskWriteWanted) return;
    diskWriteWanted = false;
    flushLibraryDrafts();
  });
}
