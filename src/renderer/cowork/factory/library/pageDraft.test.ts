import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { purgeOrganizationScopedState } from '../../lib/accountLocalState';
import type { DraftClash, PageDraft } from './pageDraft';

const flushLibraryDrafts = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', () => ({ flushLibraryDrafts }));

/* Each test loads the store fresh, so no draft held in one test's memory
   reaches the next. */
let drafts: typeof import('./pageDraft');

beforeEach(async () => {
  vi.resetModules();
  flushLibraryDrafts.mockReset();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  localStorage.clear();
  drafts = await import('./pageDraft');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  /* An earlier module's pagehide listener must find nothing left to write. */
  drafts.flushPageDrafts();
  localStorage.clear();
  vi.useRealTimers();
});

const draft = (changes: Partial<PageDraft> = {}): PageDraft => ({
  pageId: 'pg_1', baseVersion: 3, text: 'One line\r\nTwo lines', separator: '\r\n', bom: true, savedAt: 1_000,
  ...changes,
});

/* A draft as an earlier window stored it. */
function stored(key: string, value: unknown) {
  localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
}

function storageKeys(): string[] {
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).sort();
}

const KEY = 'cowork:library-page-draft:';

/* Puts a storage in the window's place that passes every call to the real
   one, and answers the keys it held after each setItem and removeItem. */
function recordStorageSteps(): string[][] {
  const real = localStorage;
  const steps: string[][] = [];
  const storage: Storage = {
    get length() { return real.length; },
    key: (index) => real.key(index),
    getItem: (key) => real.getItem(key),
    setItem: (key, value) => { real.setItem(key, value); steps.push(storageKeys()); },
    removeItem: (key) => { real.removeItem(key); steps.push(storageKeys()); },
    clear: () => real.clear(),
  };
  vi.stubGlobal('localStorage', storage);
  return steps;
}

/* Puts a storage in the window's place that passes every call to the real
   one except setItem, which runs `setItem` instead. happy-dom binds a Storage
   method onto the instance the first time it is read, so a spy on
   Storage.prototype misses the call, and a spy on the instance can't be
   restored. */
function stubSetItem(setItem: (key: string, value: string) => void) {
  const real = localStorage;
  const storage: Storage = {
    get length() { return real.length; },
    key: (index) => real.key(index),
    getItem: (key) => real.getItem(key),
    setItem,
    removeItem: (key) => real.removeItem(key),
    clear: () => real.clear(),
  };
  vi.stubGlobal('localStorage', storage);
}

it('stores each draft under its page and base version once the typing pauses', () => {
  drafts.writePageDraft(draft());
  drafts.writePageDraft(draft({ baseVersion: 4, text: 'Base four', savedAt: 2_000 }));
  drafts.writePageDraft(draft({ pageId: 'pg_2', text: 'Another page' }));
  expect(localStorage.length).toBe(0);

  vi.advanceTimersByTime(400);
  expect(JSON.parse(localStorage.getItem('cowork:library-page-draft:pg_1:3')!)).toEqual({
    v: 1, text: 'One line\r\nTwo lines', separator: '\r\n', bom: true, savedAt: 1_000,
  });
  expect(JSON.parse(localStorage.getItem('cowork:library-page-draft:pg_1:4')!)).toMatchObject({ text: 'Base four' });
  expect(JSON.parse(localStorage.getItem('cowork:library-page-draft:pg_2:3')!)).toMatchObject({ text: 'Another page' });
  expect(localStorage.length).toBe(3);
});

it('writes the last draft of a burst once', () => {
  const written: string[] = [];
  stubSetItem((_key, value) => { written.push(value); });
  for (const text of ['O', 'On', 'One']) drafts.writePageDraft(draft({ text }));
  vi.advanceTimersByTime(400);
  expect(written).toHaveLength(1);
  expect(JSON.parse(written[0])).toMatchObject({ text: 'One' });
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ text: 'One' });
});

it('reads the draft on the newest base version, from storage and from this window, whatever the clock said', () => {
  /* The clock stepped back between the two writes, as after a merge moved the draft onto version 7. */
  stored('cowork:library-page-draft:pg_1:7', { v: 1, text: 'Merged onto 7', separator: '\n', bom: false, savedAt: 500 });
  stored('cowork:library-page-draft:pg_1:3', { v: 1, text: 'Before the merge', separator: '\n', bom: false, savedAt: 1_500 });
  stored('cowork:library-page-draft:pg_10:9', { v: 1, text: 'Another page', separator: '\n', bom: false, savedAt: 9_000 });
  expect(drafts.readPageDraft('pg_1')).toEqual({
    pageId: 'pg_1', baseVersion: 7, text: 'Merged onto 7', separator: '\n', bom: false, savedAt: 500,
  });

  drafts.writePageDraft(draft({ baseVersion: 7, text: 'Typed now', savedAt: 2_000 }));
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ baseVersion: 7, text: 'Typed now' });
  drafts.writePageDraft(draft({ baseVersion: 4, text: 'On an older base, written last', savedAt: 3_000 }));
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ baseVersion: 7, text: 'Typed now' });
  expect(drafts.readPageDraft('pg_2')).toBeNull();
});

it('keeps an empty text as a draft, since the user may have deleted everything', async () => {
  drafts.writePageDraft(draft({ text: '' }));
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ text: '' });
  drafts.flushPageDrafts();
  vi.resetModules();
  const nextWindow = await import('./pageDraft');
  expect(nextWindow.readPageDraft('pg_1')).toMatchObject({ text: '', baseVersion: 3 });
});

it('clears every base version of the page, here and in storage, and leaves other pages', () => {
  stored('cowork:library-page-draft:pg_1:9', { v: 1, text: 'From the last window', separator: '\n', bom: false, savedAt: 1 });
  drafts.writePageDraft(draft());
  drafts.writePageDraft(draft({ baseVersion: 4 }));
  drafts.flushPageDrafts();
  drafts.writePageDraft(draft({ baseVersion: 5 }));
  drafts.writePageDraft(draft({ pageId: 'pg_2' }));

  drafts.clearPageDraft('pg_1');
  expect(drafts.readPageDraft('pg_1')).toBeNull();
  vi.advanceTimersByTime(400);
  expect(storageKeys()).toEqual(['cowork:library-page-draft:pg_2:3']);
  expect(drafts.readPageDraft('pg_2')).not.toBeNull();
});

it('reports a full storage to its listeners and keeps the draft in memory', () => {
  const failures = vi.fn();
  const stop = drafts.onPageDraftWriteFailure(failures);
  stubSetItem(() => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  });
  drafts.writePageDraft(draft({ text: 'Kept here' }));
  expect(drafts.flushPageDrafts()).toBe('quota');
  expect(failures).toHaveBeenCalledWith('pg_1', 'quota');
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ text: 'Kept here' });

  stop();
  drafts.writePageDraft(draft({ text: 'Kept here too' }));
  expect(drafts.flushPageDrafts()).toBe('quota');
  expect(failures).toHaveBeenCalledTimes(1);
});

it('keeps the draft in memory and reports each write when no organization identity keys it', async () => {
  const identity = await import('../../lib/organizationCacheIdentity');
  identity.requireWebOrganizationCacheIdentity();
  const failures = vi.fn();
  drafts.onPageDraftWriteFailure(failures);

  drafts.writePageDraft(draft({ text: 'First' }));
  expect(drafts.flushPageDrafts()).toBe('unavailable');
  drafts.writePageDraft(draft({ text: 'Second', savedAt: 2_000 }));
  expect(drafts.flushPageDrafts()).toBe('unavailable');
  expect(failures.mock.calls).toEqual([['pg_1', 'unavailable'], ['pg_1', 'unavailable']]);
  expect(localStorage.length).toBe(0);
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ text: 'Second' });
});

it('reports storage that can\'t be read to each listener that starts after an earlier report', () => {
  stubSetItem(() => { throw new Error('Storage is turned off'); });
  const earlier = vi.fn();
  const stopEarlier = drafts.onPageDraftWriteFailure(earlier);
  drafts.writePageDraft(draft({ text: 'First' }));
  expect(drafts.flushPageDrafts()).toBe('unavailable');
  stopEarlier();

  const later = vi.fn();
  drafts.onPageDraftWriteFailure(later);
  drafts.writePageDraft(draft({ text: 'Second', savedAt: 2_000 }));
  expect(drafts.flushPageDrafts()).toBe('unavailable');
  expect(earlier.mock.calls).toEqual([['pg_1', 'unavailable']]);
  expect(later.mock.calls).toEqual([['pg_1', 'unavailable']]);
});

it('writes a pending draft when the page hides', () => {
  drafts.writePageDraft(draft({ text: 'Typed just before the quit' }));
  window.dispatchEvent(new Event('pagehide'));
  expect(JSON.parse(localStorage.getItem('cowork:library-page-draft:pg_1:3')!)).toMatchObject({
    text: 'Typed just before the quit',
  });
});

it('asks the desktop app to write storage to disk after each stored draft, at most once a second, and once more after a burst', () => {
  drafts.writePageDraft(draft({ text: 'One' }));
  expect(flushLibraryDrafts).not.toHaveBeenCalled();
  vi.advanceTimersByTime(400);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(1);

  drafts.writePageDraft(draft({ text: 'One two' }));
  vi.advanceTimersByTime(400);
  drafts.writePageDraft(draft({ text: 'One two three' }));
  vi.advanceTimersByTime(400);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(200);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(5_000);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(2);
});

it('asks for the disk write a cleared draft needs, and none for a write storage refused', () => {
  stored('cowork:library-page-draft:pg_1:3', { v: 1, text: 'Saved since', separator: '\n', bom: false, savedAt: 1 });
  drafts.clearPageDraft('pg_1');
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1_000);

  stubSetItem(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  drafts.writePageDraft(draft());
  vi.advanceTimersByTime(400);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(1);
});

it('asks for the disk write at once when the page hides inside the gap', () => {
  drafts.writePageDraft(draft({ text: 'First' }));
  vi.advanceTimersByTime(400);
  drafts.writePageDraft(draft({ text: 'Typed just before the quit' }));
  window.dispatchEvent(new Event('pagehide'));
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(2);
});

it.each([
  ['a small draft', 'One line', 1_000],
  ['a draft of 640,000 characters', 'x'.repeat(640_000), 10_000],
])('waits the gap %s sets before the next disk write: a second, or a millisecond for each 64 characters', (_name, text, gap) => {
  drafts.writePageDraft(draft({ text }));
  vi.advanceTimersByTime(400);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(1);
  drafts.writePageDraft(draft({ text: text + '.' }));
  vi.advanceTimersByTime(400);
  vi.advanceTimersByTime(gap - 401);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(2);
});

it('asks at once for the disk write that removes a cleared draft, inside the gap a large draft opened', () => {
  /* What storage held each time the desktop app was asked to write it to disk. */
  const onDisk: string[][] = [];
  flushLibraryDrafts.mockImplementation(() => { onDisk.push(storageKeys()); });
  drafts.writePageDraft(draft({ text: 'x'.repeat(1_500_000) }));
  vi.advanceTimersByTime(400);
  expect(onDisk).toEqual([[KEY + 'pg_1:3']]);

  /* A save lands two seconds later, well inside the 23-second gap. */
  vi.advanceTimersByTime(1_600);
  drafts.clearPageDraft('pg_1');
  expect(onDisk).toEqual([[KEY + 'pg_1:3'], []]);
});

it('stores a moved draft before it removes the page\'s draft on the old base, and its one disk write sees it', () => {
  /* What storage held each time the desktop app was asked to write it to disk. */
  const onDisk: string[][] = [];
  flushLibraryDrafts.mockImplementation(() => { onDisk.push(storageKeys()); });
  drafts.writePageDraft(draft({ baseVersion: 5, text: 'Ten minutes of typing' }));
  drafts.writePageDraft(draft({ pageId: 'pg_2', text: 'Another page' }));
  vi.advanceTimersByTime(1_400);
  expect(onDisk).toEqual([[KEY + 'pg_1:5', KEY + 'pg_2:3']]);
  const steps = recordStorageSteps();

  expect(drafts.movePageDraft(draft({ baseVersion: 6, text: 'Ten minutes of typing, merged' }))).toBeNull();
  expect(steps).toEqual([[KEY + 'pg_1:5', KEY + 'pg_1:6', KEY + 'pg_2:3'], [KEY + 'pg_1:6', KEY + 'pg_2:3']]);
  expect(onDisk).toEqual([[KEY + 'pg_1:5', KEY + 'pg_2:3'], [KEY + 'pg_1:6', KEY + 'pg_2:3']]);
  expect(JSON.parse(localStorage.getItem(KEY + 'pg_1:6')!)).toMatchObject({ text: 'Ten minutes of typing, merged' });
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ baseVersion: 6, text: 'Ten minutes of typing, merged' });
  vi.advanceTimersByTime(5_000);
  expect(onDisk).toHaveLength(2);
});

it('drops a write of the page that waits for its pause when it moves the draft, so the old draft can\'t come back', () => {
  drafts.writePageDraft(draft({ baseVersion: 5, text: 'Typed' }));
  drafts.movePageDraft(draft({ baseVersion: 6, text: 'Typed, merged' }));
  vi.advanceTimersByTime(400);
  expect(storageKeys()).toEqual([KEY + 'pg_1:6']);
  window.dispatchEvent(new Event('pagehide'));
  expect(storageKeys()).toEqual([KEY + 'pg_1:6']);
});

it('makes room for a moved draft in full storage by removing the page\'s old draft first', () => {
  stored(KEY + 'pg_1:5', { v: 1, text: 'Before the merge', separator: '\n', bom: false, savedAt: 1 });
  const real = localStorage;
  stubSetItem((key, value) => {
    if (real.getItem(KEY + 'pg_1:5') !== null) throw new DOMException('Full', 'QuotaExceededError');
    real.setItem(key, value);
  });
  expect(drafts.movePageDraft(draft({ baseVersion: 6, text: 'Merged' }))).toBeNull();
  expect(storageKeys()).toEqual([KEY + 'pg_1:6']);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(1);
});

it('keeps the page\'s old stored draft when storage refuses the moved one, and reports it', () => {
  stored(KEY + 'pg_1:5', { v: 1, text: 'Before the merge', separator: '\n', bom: false, savedAt: 1 });
  const failures = vi.fn();
  drafts.onPageDraftWriteFailure(failures);
  stubSetItem(() => { throw new Error('Storage is turned off'); });
  expect(drafts.movePageDraft(draft({ baseVersion: 6, text: 'Merged' }))).toBe('unavailable');
  expect(failures.mock.calls).toEqual([['pg_1', 'unavailable']]);
  expect(storageKeys()).toEqual([KEY + 'pg_1:5']);
  expect(flushLibraryDrafts).not.toHaveBeenCalled();
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ baseVersion: 6, text: 'Merged' });
});

it('drops the stored drafts of the project\'s pages its full list no longer holds, and keeps each one the list can\'t vouch for', () => {
  const stores = (pageId: string, baseVersion: number, listedIn?: string) => stored(KEY + pageId + ':' + baseVersion, {
    v: 1, text: 'Draft of ' + pageId, separator: '\n', bom: false, savedAt: 1, ...listedIn !== undefined && { listedIn },
  });
  stores('gone', 3, 'auth');
  stores('gone', 4, 'auth');
  stores('listed', 2, 'auth');
  stores('elsewhere', 5, 'billing');
  /* A work item's note, which the Library list never holds, and a draft
     stored before drafts named their list. */
  stores('note-1', 1);
  /* A page newer than the list read, whose draft this window just wrote. */
  drafts.writePageDraft(draft({ pageId: 'typed', listedIn: 'auth' }));
  drafts.flushPageDrafts();
  vi.advanceTimersByTime(1_000);
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(1);

  drafts.pruneDrafts('auth', new Set(['listed']));
  expect(storageKeys()).toEqual([KEY + 'elsewhere:5', KEY + 'listed:2', KEY + 'note-1:1', KEY + 'typed:3']);
  expect(drafts.readPageDraft('gone')).toBeNull();
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(2);

  vi.advanceTimersByTime(1_000);
  drafts.pruneDrafts('auth', new Set(['listed']));
  expect(flushLibraryDrafts).toHaveBeenCalledTimes(2);
});

it('stores the list a draft names and reads it back', async () => {
  drafts.writePageDraft(draft({ listedIn: 'auth' }));
  drafts.flushPageDrafts();
  expect(JSON.parse(localStorage.getItem(KEY + 'pg_1:3')!)).toMatchObject({ listedIn: 'auth' });
  vi.resetModules();
  const nextWindow = await import('./pageDraft');
  expect(nextWindow.readPageDraft('pg_1')).toMatchObject({ listedIn: 'auth' });
});

const PARTS: DraftClash['parts'] = [
  { theirs: { from: 1, to: 2 }, base: 'One line\n' },
  /* A paragraph the version deleted, just before its line 3. */
  { theirs: { from: 3, to: 2 }, base: 'Two lines\n' },
];

it('stores a clash in one write with the text and the base, reads it back, and drops it with the next draft that has none', async () => {
  const written: string[] = [];
  const real = localStorage;
  stubSetItem((key, value) => {
    written.push(value);
    real.setItem(key, value);
  });
  drafts.movePageDraft(draft({ baseVersion: 6, clash: { version: 6, parts: PARTS } }));
  expect(written).toHaveLength(1);
  expect(JSON.parse(written[0])).toMatchObject({ text: 'One line\r\nTwo lines', clash: { version: 6, parts: PARTS } });
  vi.resetModules();
  const nextWindow = await import('./pageDraft');
  expect(nextWindow.readPageDraft('pg_1')).toMatchObject({ baseVersion: 6, clash: { version: 6, parts: PARTS } });

  drafts.movePageDraft(draft({ baseVersion: 6 }));
  expect(JSON.parse(written[1])).not.toHaveProperty('clash');
  expect(drafts.readPageDraft('pg_1')).not.toHaveProperty('clash');
});

it.each([
  ['no clash at all', null],
  ['the mark an earlier read left', 'damaged'],
  ['no version', { parts: PARTS }],
  ['a version that is no whole number', { version: 6.5, parts: PARTS }],
  ['no parts', { version: 6 }],
  ['parts that are no list', { version: 6, parts: 'One' }],
  ['an empty list of parts', { version: 6, parts: [] }],
  ['a part that is no object', { version: 6, parts: [null] }],
  ['a part with no base', { version: 6, parts: [{ theirs: { from: 1, to: 2 } }] }],
  ['a part with no lines', { version: 6, parts: [{ base: 'One' }] }],
  ['a part whose lines are no range', { version: 6, parts: [{ theirs: null, base: 'One' }] }],
  ['lines from before the first', { version: 6, parts: [{ theirs: { from: 0, to: 2 }, base: 'One' }] }],
  ['half a line at the start', { version: 6, parts: [{ theirs: { from: 1.5, to: 2 }, base: 'One' }] }],
  ['half a line at the end', { version: 6, parts: [{ theirs: { from: 1, to: 2.5 }, base: 'One' }] }],
  ['lines that end before they start', { version: 6, parts: [{ theirs: { from: 3, to: 1 }, base: 'One' }] }],
  ['parts out of order', { version: 6, parts: [...PARTS].reverse() }],
])('keeps the text of a stored draft whose clash has %s, and says the clash is damaged', (_name, clash) => {
  stored('cowork:library-page-draft:pg_1:6', { v: 1, text: 'Text', separator: '\n', bom: false, savedAt: 1, clash });
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ text: 'Text', clash: 'damaged' });
});

it.each(['race', 'joinedRace'] as const)('stores a %s in one write with the text and the base, reads it back, and drops it with the next draft that has none', async (field) => {
  drafts.movePageDraft(draft({ baseVersion: 7, [field]: 6 }));
  vi.resetModules();
  const nextWindow = await import('./pageDraft');
  expect(nextWindow.readPageDraft('pg_1')).toMatchObject({ baseVersion: 7, [field]: 6 });

  drafts.movePageDraft(draft({ baseVersion: 7 }));
  expect(JSON.parse(localStorage.getItem('cowork:library-page-draft:pg_1:7')!)).not.toHaveProperty(field);
});

it.each([
  ['no number', '6'],
  ['no whole number', 6.5],
  ['no version at all', 0],
  ['the version the draft is on', 7],
  ['a version after the draft\'s', 8],
])('keeps the text of a stored draft whose race names %s, and drops the race', (_name, race) => {
  stored('cowork:library-page-draft:pg_1:7', { v: 1, text: 'Text', separator: '\n', bom: false, savedAt: 1, race, joinedRace: race });
  const read = drafts.readPageDraft('pg_1');
  expect(read).toMatchObject({ text: 'Text' });
  expect(read).not.toHaveProperty('race');
  expect(read).not.toHaveProperty('joinedRace');
});

it('reads this window\'s own draft over a stored one of the same time, as after a clash closed in full storage', () => {
  drafts.movePageDraft(draft({ clash: { version: 3, parts: PARTS } }));
  stubSetItem(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  drafts.movePageDraft(draft());
  expect(drafts.readPageDraft('pg_1')).not.toHaveProperty('clash');
});

it('ignores a stored value that isn\'t JSON', () => {
  stored('cowork:library-page-draft:pg_1:3', '{"v":1,"text":');
  stored('cowork:library-page-draft:pg_1:4', 'null');
  stored('cowork:library-page-draft:pg_1:5', '[1]');
  expect(drafts.readPageDraft('pg_1')).toBeNull();
  stored('cowork:library-page-draft:pg_1:6', { v: 1, text: 'Readable', separator: '\n', bom: false, savedAt: 1 });
  expect(drafts.readPageDraft('pg_1')).toMatchObject({ baseVersion: 6, text: 'Readable' });
});

it.each([
  ['a separator that is no line break', { separator: '\n\n' }],
  ['a missing separator', { separator: undefined }],
  ['a byte order mark that is no boolean', { bom: 'true' }],
  ['another format', { v: 2 }],
  ['a text that is no string', { text: 42 }],
  ['a time that is no number', { savedAt: '2026-12-06' }],
  ['a list that is no project', { listedIn: 7 }],
])('ignores a stored draft with %s', (_name, change) => {
  stored('cowork:library-page-draft:pg_1:3', { v: 1, text: 'Text', separator: '\n', bom: false, savedAt: 1, ...change });
  expect(drafts.readPageDraft('pg_1')).toBeNull();
});

it('repairs half of a surrogate pair in a stored draft rather than drop the user\'s text', async () => {
  drafts.writePageDraft(draft({ text: 'Ten minutes of typing \ud83d here, and \ude00 there, around a whole 😀.' }));
  drafts.flushPageDrafts();
  /* A window that opens next holds none of this one's drafts in memory. */
  vi.resetModules();
  const nextWindow = await import('./pageDraft');
  expect(nextWindow.readPageDraft('pg_1')).toMatchObject({
    baseVersion: 3, text: 'Ten minutes of typing � here, and � there, around a whole 😀.',
  });
});

it('ignores a key that names its base version another way', () => {
  stored('cowork:library-page-draft:pg_1:03', { v: 1, text: 'Padded', separator: '\n', bom: false, savedAt: 1 });
  stored('cowork:library-page-draft:pg_1:3:extra', { v: 1, text: 'Suffixed', separator: '\n', bom: false, savedAt: 1 });
  expect(drafts.readPageDraft('pg_1')).toBeNull();
});

it('leaves its drafts to the purge an organization switch runs', () => {
  drafts.writePageDraft(draft());
  drafts.writePageDraft(draft({ pageId: 'pg_2', baseVersion: 8 }));
  drafts.flushPageDrafts();
  localStorage.setItem('anton.theme', 'dark');

  expect(purgeOrganizationScopedState('org-b', 'purge')).toBe(true);
  expect(storageKeys()).toEqual(['anton.lastOrganization', 'anton.theme']);
});

it.each([
  ['an organization switch', 'anton.lastOrganization', (state: typeof import('../../lib/accountLocalState')) => {
    state.purgeOrganizationScopedState('org-b', 'purge');
  }],
  ['an account switch', 'anton.lastAccount', (state: typeof import('../../lib/accountLocalState')) => {
    state.purgeStaleAccountState('account-b', 'purge');
  }],
])('writes nothing back after %s purges the drafts, though a write was pending', async (_name, marker, purge) => {
  /* The purge this module's store answers to, loaded beside it. */
  const state = await import('../../lib/accountLocalState');
  localStorage.setItem(marker, 'before');
  drafts.writePageDraft(draft({ baseVersion: 4, text: 'Stored before the switch' }));
  drafts.flushPageDrafts();
  drafts.writePageDraft(draft({ text: 'Typed just before the switch' }));

  purge(state);
  window.dispatchEvent(new Event('pagehide'));
  vi.advanceTimersByTime(400);
  expect(storageKeys()).toEqual([marker]);
  expect(drafts.readPageDraft('pg_1')).toBeNull();
});
