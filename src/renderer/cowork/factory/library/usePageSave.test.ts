import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { LIBRARY_MAX_BODY_BYTES } from '../../../../shared/factory-contract';
import {
  __resetOrganizationCacheIdentityForTests, requireWebOrganizationCacheIdentity,
} from '../../lib/organizationCacheIdentity';
import { mergeBase } from './mergeBase';
import { clearPageDraft, flushPageDrafts, forgetPageDrafts, readPageDraft, type ClashPart } from './pageDraft';
import type { PageSave, PageVersion } from './pages';
import { threeWayMerge, type MergeClash } from './threeWayMerge';
import {
  recordLandedSave, settledPageSaves, usePageSave, type DraftFile, type DraftJoin, type PageSaveNow, type SaveOutcome,
  type UsePageSave, type UsePageSaveOptions,
} from './usePageSave';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const flushLibraryDrafts = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', () => ({ flushLibraryDrafts }));

const PAGE = 'pg_1';
const VERSIONS_URL = 'http://localhost/api/v1/factory/library/pages/pg_1/versions';
const IDLE_MS = 120_000;
/* The start of the page's draft keys in local storage. */
const KEY = 'cowork:library-page-draft:pg_1:';

/* What the sidecar answers each save, in order. `hold` keeps the save on its
   way until the test passes an answer to the next entry of `held`. */
type Answer = Response | Error | 'hold';
let answers: Answer[] = [];
let held: ((answer: Response | Error) => void)[] = [];
/* The editor's text. */
let text = '';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  answers = [];
  held = [];
  text = '';
  vi.mocked(authFetch).mockImplementation(async (_url, init) => {
    if (init?.method !== 'POST') throw new Error('The test expected no read');
    const answer = answers.shift();
    if (answer === undefined) throw new Error('The test expected no save');
    if (answer === 'hold') {
      return new Promise<Response>((resolve, reject) => {
        held.push(reply => (reply instanceof Error ? reject(reply) : resolve(reply)));
      });
    }
    if (answer instanceof Error) throw answer;
    return answer;
  });
});

afterEach(() => {
  /* Closing the editor can save, so it meets this test's sidecar and clock. */
  cleanup();
  clearPageDraft(PAGE);
  flushPageDrafts();
  /* The gap after the drafts' last ask for a disk write runs on this test's
     clock, so it ends here, and the next test's first ask goes out at once. */
  vi.runAllTimers();
  localStorage.clear();
  __resetOrganizationCacheIdentityForTests();
  vi.resetAllMocks();
  vi.useRealTimers();
});

interface Rendered {
  current: UsePageSave;
}

function render(options: Partial<UsePageSaveOptions> = {}) {
  return renderHook(() => usePageSave({
    pageId: PAGE, baseVersion: 5, separator: '\n', bom: false, getText: () => text, getHeadVersion: () => 0, ...options,
  }));
}

function edit(result: Rendered, next: string) {
  text = next;
  act(() => result.current.noteChange());
}

const FILE: DraftFile = { separator: '\n', bom: false };
/* A join that leaves no clash in a draft of the user's own. */
const CLEAN_JOIN: DraftJoin = { clashes: [], restored: false, replaced: false };

/* Joins `version` into the draft as the page does: the editor's text first,
   then the saver. */
function join(result: Rendered, version: number, body: string, joined: string, left: Partial<DraftJoin> = {}) {
  text = joined;
  act(() => result.current.rebase(version, body, FILE, { ...CLEAN_JOIN, ...left }));
}

/* Two paragraphs the user and the newer version both changed. */
const FIRST: ClashPart = { theirs: { from: 1, to: 1 }, base: 'One\n' };
const SECOND: ClashPart = { theirs: { from: 3, to: 3 }, base: 'Two\n' };

const CLASH_STATE = { kind: 'unsaved', clash: true };

/* A version as the sidecar lists it, saved from `base`. */
function listed(version: number, base: number | null): PageVersion {
  return {
    page_id: PAGE, version, sha256: 'sha-' + version, base_version: base,
    actor: { kind: 'session', id: 'build-12a' }, summary: null, restored_from: null, created_at: '2026-12-08T09:00:00Z',
  };
}

const created = (version: number, concurrentWith: number | null = null) =>
  Response.json({ page_id: PAGE, version, concurrent_with: concurrentWith }, { status: 201 });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/* The saves the window posted, as the sidecar reads them. */
function sent(): PageSave[] {
  return vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'POST').map(([url, init]) => {
    expect(url).toBe(VERSIONS_URL);
    const save: PageSave = JSON.parse(String(init?.body));
    expect(save.save_id).toMatch(UUID);
    return save;
  });
}

/* The saves the window posted, without the id each one carries. */
function posts(): Omit<PageSave, 'save_id'>[] {
  return sent().map(({ base_version, body_markdown, summary }) => ({ base_version, body_markdown, summary }));
}

/* The id of each save the window posted. */
function saveIds(): string[] {
  return sent().map(save => save.save_id);
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/* The page's draft keys in local storage, read from storage itself:
   readPageDraft() also reads the drafts this window holds in memory. */
function draftKeys(): string[] {
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
    .filter(key => key.startsWith(KEY)).sort();
}

/* The text of the draft stored under `key`, or null when none is. */
function storedText(key: string): string | null {
  const stored = localStorage.getItem(key);
  return stored === null ? null : (JSON.parse(stored) as { text: string }).text;
}

/* Records the page's stored draft keys each time the window asks the desktop
   app to write storage to disk. */
function recordDiskWrites(): string[][] {
  const onDisk: string[][] = [];
  flushLibraryDrafts.mockImplementation(() => { onDisk.push(draftKeys()); });
  return onDisk;
}


it('saves after two idle minutes only when the draft changed, and each change restarts the wait', async () => {
  const { result } = render();
  await act(() => result.current.save());
  await wait(IDLE_MS);
  expect(posts()).toEqual([]);
  expect(result.current.state).toEqual({ kind: 'clean' });

  answers = [created(6)];
  edit(result, 'One');
  await wait(IDLE_MS - 1);
  edit(result, 'One two');
  await wait(IDLE_MS - 1);
  expect(posts()).toEqual([]);
  expect(result.current.state).toEqual({ kind: 'unsaved' });

  await wait(1);
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'One two' }]);
  /* A save asked for now waits for the idle one, then finds nothing to save. */
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  await wait(IDLE_MS);
  expect(posts()).toHaveLength(1);
});

it('keeps a newer version and the local draft through repeated pauses and closing the page', async () => {
  let head = 5;
  const { result, unmount } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  await wait(1499);
  head = 6;
  await wait(1);
  expect(posts()).toEqual([]);
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  edit(result, 'Mine again');
  await wait(1500);
  unmount();
  await settledPageSaves(PAGE);
  expect(posts()).toEqual([]);
  expect(storedText(KEY + '5')).toBe('Mine again');
});

it('saves the joined text once the pause ends, and holds Cmd-S behind the next newer version until that one joins', async () => {
  let head = 6;
  answers = [created(7), created(9)];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  await wait(1500);
  expect(posts()).toEqual([]);
  join(result, 6, 'Build', 'Mine and Build');
  await wait(1500);
  expect(posts()).toEqual([{ base_version: 6, body_markdown: 'Mine and Build' }]);

  edit(result, 'Mine, Build and more');
  head = 8;
  let outcome!: SaveOutcome;
  await act(async () => { outcome = await result.current.save(); });
  expect(outcome).toEqual({ state: { kind: 'unsaved' }, race: null });
  expect(posts()).toHaveLength(1);
  join(result, 8, 'Build again', 'Mine, Build again and more');
  await act(() => result.current.save());
  expect(posts()[1]).toEqual({ base_version: 8, body_markdown: 'Mine, Build again and more' });
});

it('checks the version again when a previous save lands during a closing save', async () => {
  let head = 5;
  answers = ['hold'];
  const { result, unmount } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'First');
  await wait(1500);
  edit(result, 'Second');
  await wait(1500);
  head = 7;
  unmount();
  held[0](created(6));
  await settledPageSaves(PAGE);
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'First' }]);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'Second' });
});

it('checks the version after a timed-out save settles and before posting the newer typing', async () => {
  let head = 5;
  answers = [new TypeError('No answer'), 'hold'];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'First');
  await wait(1500);
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'unreachable' });
  edit(result, 'Second');
  await wait(1500);
  head = 7;
  await act(async () => { held[0](created(6)); });
  await wait(1);
  const attempts = sent();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'Second' });
});

it.each(['idle', 'close'])('respects the last keystroke during a lost save’s replay on %s', async trigger => {
  answers = [new TypeError('No answer'), 'hold', created(7)];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 5 });
  edit(result, 'A');
  await wait(1500);
  edit(result, 'AB');
  await wait(1500);
  expect(sent()[1]).toEqual(sent()[0]);
  edit(result, 'ABC');
  await act(async () => {
    const closing = trigger === 'close' ? result.current.close() : null;
    held[0](created(6));
    if (closing) await closing;
  });
  if (trigger === 'idle') {
    await wait(1499);
    expect(posts()).toHaveLength(2);
    await wait(1);
  }
  expect(posts()).toHaveLength(3);
  expect(posts()[2]).toEqual({ base_version: 6, body_markdown: 'ABC' });
});

it.each([5, 6])('checks head %i after the pending paste before retrying a full disk', async nextHead => {
  let head = 5;
  let release!: () => void;
  const paste = new Promise<void>(resolve => { release = resolve; });
  const { result } = render({ getHeadVersion: () => head, afterEdits: next => paste.then(next) });
  answers = [Response.json({ detail: { error: 'disk_full' } }, { status: 507 }), created(6)];
  edit(result, 'Draft');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'disk_full' });
  let retry!: Promise<SaveOutcome>;
  act(() => { retry = result.current.retry(); });
  expect(posts()).toHaveLength(1);
  /* The upload completes after the original draft's timestamp. */
  await wait(1);
  const withImage = 'Draft ![](images/plot.png)';
  edit(result, withImage);
  head = nextHead;
  await act(async () => {
    release();
    await retry;
  });
  if (head === 6) {
    expect(posts()).toHaveLength(1);
    expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 5, text: withImage });
  } else {
    expect(posts()[1]).toEqual({ base_version: 5, body_markdown: withImage });
    expect(new Set(saveIds()).size).toBe(2);
    expect(readPageDraft(PAGE)).toBeNull();
  }
});

it('resets the idle pause after an image link lands instead of saving a partial draft', async () => {
  let release!: () => void;
  const paste = new Promise<void>(resolve => { release = resolve; });
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 5, afterEdits: next => paste.then(next) });
  answers = [created(6)];
  edit(result, 'First');
  await wait(1500);
  expect(posts()).toEqual([]);
  edit(result, 'First ![](images/plot.png)');
  release();
  await wait(1499);
  expect(posts()).toEqual([]);
  await wait(1);
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'First ![](images/plot.png)' }]);
});

it('keeps the last draft when a page becomes read-only, including a paste that finishes after close', async () => {
  let release!: () => void;
  const paste = new Promise<void>(resolve => { release = resolve; });
  const { result, unmount } = render({ idleMs: 1500, getHeadVersion: () => 5, afterEdits: next => paste.then(next) });
  edit(result, 'Keep');
  result.current.suspendAutoSave();
  unmount();
  edit(result, 'Keep ![](images/plot.png)');
  release();
  await settledPageSaves(PAGE);
  await wait(1500);
  expect(posts()).toEqual([]);
  expect(storedText(KEY + '5')).toBe('Keep ![](images/plot.png)');
});

it('queues exactly one more save when Cmd-S comes while a save is on its way', async () => {
  answers = ['hold', created(7)];
  const { result } = render();
  edit(result, 'First');
  let first!: Promise<SaveOutcome>;
  act(() => { first = result.current.save(); });
  expect(result.current.state).toEqual({ kind: 'saving' });
  edit(result, 'First and second');
  expect(result.current.state).toEqual({ kind: 'unsaved' });

  let queued!: Promise<SaveOutcome>;
  act(() => {
    queued = result.current.save();
    void result.current.save();
    void result.current.save();
  });
  expect(posts()).toHaveLength(1);
  await act(async () => {
    held[0](created(6));
    await first;
    await queued;
  });
  expect(posts()).toEqual([
    { base_version: 5, body_markdown: 'First' },
    { base_version: 6, body_markdown: 'First and second' },
  ]);
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
});

it('builds each save on the version the last one made, and records the window\'s own versions', async () => {
  answers = [created(6), created(7)];
  const { result } = render();
  edit(result, 'One');
  await act(() => result.current.save());
  expect(result.current.baseVersion).toBe(6);
  edit(result, 'One two');
  await act(() => result.current.save());
  expect(posts().map(save => save.base_version)).toEqual([5, 6]);
  expect(result.current.baseVersion).toBe(7);
  expect([...result.current.ownVersions]).toEqual([6, 7]);
  expect(result.current.race).toBeNull();
});

it('names the race a 201 reports in concurrent_with until its other version joins', async () => {
  answers = [created(7, 6)];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  expect(result.current.race).toEqual({ first: 6, second: 7 });
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
  join(result, 6, 'Mine', 'Mine');
  expect(result.current.race).toBeNull();
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
});

it('keeps the draft when the sidecar is unreachable, and Retry sends the same save again with its id', async () => {
  answers = [new TypeError('Failed to fetch'), created(6)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'unreachable' });
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 5, text: 'Draft' });

  await act(() => result.current.retry());
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Draft' }, { base_version: 5, body_markdown: 'Draft' }]);
  const [first, second] = saveIds();
  expect(second).toBe(first);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('takes the version the sidecar answers a timed-out save sent again as that save\'s, and posts nothing more', async () => {
  /* The sidecar answers a repeated id with the version the first post made. */
  answers = [new DOMException('The operation timed out.', 'TimeoutError'), created(6)];
  const { result } = render({ separator: '\r\n', bom: true });
  edit(result, 'Line one\r\nLine two');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'timeout' });
  expect(posts()[0].body_markdown).toBe('﻿Line one\r\nLine two');

  await act(() => result.current.retry());
  expect(posts()).toEqual([
    { base_version: 5, body_markdown: '﻿Line one\r\nLine two' }, { base_version: 5, body_markdown: '﻿Line one\r\nLine two' },
  ]);
  expect(new Set(saveIds()).size).toBe(1);
  await act(() => result.current.save());
  expect(posts()).toHaveLength(2);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  expect(result.current.baseVersion).toBe(6);
  expect([...result.current.ownVersions]).toEqual([6]);
  expect(result.current.race).toBeNull();
  expect(readPageDraft(PAGE)).toBeNull();
});

it('posts the text typed since a lost save on top of the version that save made', async () => {
  answers = [new DOMException('The operation timed out.', 'TimeoutError'), created(6), created(7)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  edit(result, 'Draft, longer');
  await act(() => result.current.save());
  expect(posts()).toEqual([
    { base_version: 5, body_markdown: 'Draft' },
    { base_version: 5, body_markdown: 'Draft' },
    { base_version: 6, body_markdown: 'Draft, longer' },
  ]);
  const [lost, again, next] = saveIds();
  expect(again).toBe(lost);
  expect(next).not.toBe(lost);
  expect([...result.current.ownVersions]).toEqual([6, 7]);
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
});

it.each([
  ['a 413', () => Response.json({ detail: { error: 'too_large', size: 3_000_000, limit: LIBRARY_MAX_BODY_BYTES } }, { status: 413 }), 'too_large'],
  ['a 403 without the window proof', () => Response.json({ detail: 'window_proof_required' }, { status: 403 }), 'window_proof_required'],
  ['a 409 for a read-only file', () => Response.json({ detail: { error: 'page_file_read_only' } }, { status: 409 }), 'page_file_read_only'],
  ['a 409 for a file that isn\'t text', () => Response.json({ detail: { error: 'page_file_not_text' } }, { status: 409 }), 'page_file_not_text'],
  ['a 409 for a file that became a link', () => Response.json({ detail: { error: 'page_file_link' } }, { status: 409 }), 'page_file_link'],
  ['a 409 for a User story whose signed plan the draft lacks', () => Response.json({ detail: { error: 'user_story_signed', signed_version: 6 } }, { status: 409 }), 'user_story_signed'],
  ['a 507 for a full disk', () => Response.json({ detail: { error: 'disk_full' } }, { status: 507 }), 'disk_full'],
  ['a 503 while another process holds the store', () => Response.json({ detail: { error: 'store_busy' } }, { status: 503, headers: { 'Retry-After': '1' } }), 'store_busy'],
  ['a 404', () => Response.json({ detail: 'Not Found' }, { status: 404 }), 'not_found'],
  ['a 422', () => Response.json({ detail: 'invalid_argument' }, { status: 422 }), 'invalid'],
  ['a 405 from a sidecar older than the save route', () => Response.json({ detail: 'Method Not Allowed' }, { status: 405 }), 'outdated'],
] as const)('names %s as its reason and keeps the draft', async (_name, answer, reason) => {
  answers = [answer()];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason });
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 5, text: 'Draft' });
});

it.each([
  ['a 409 refusal', () => Response.json({ detail: { error: 'page_file_read_only' } }, { status: 409 })],
  ['a busy store', () => Response.json({ detail: { error: 'store_busy' } }, { status: 503 })],
])('posts again on Retry with a new id after %s, since that save never began', async (_name, refusal) => {
  answers = [refusal(), created(6)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  await act(() => result.current.retry());
  expect(posts()).toHaveLength(2);
  expect(new Set(saveIds()).size).toBe(2);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
});

it('sends a save again with its id after a 500, since it may have landed', async () => {
  answers = [new Response('Internal Server Error', { status: 500 }), created(6)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'unknown' });
  await act(() => result.current.retry());
  expect(posts()).toHaveLength(2);
  expect(new Set(saveIds()).size).toBe(1);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
});

it('keeps a lost save to send again when Retry gets no answer either, and drops it once the sidecar refuses it', async () => {
  answers = [new TypeError('Failed to fetch'), new TypeError('Failed to fetch'),
    Response.json({ detail: { error: 'page_file_read_only' } }, { status: 409 }), created(6)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  await act(() => result.current.retry());
  await act(() => result.current.retry());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'page_file_read_only' });
  expect(result.current.now().lost).toEqual([]);
  await act(() => result.current.retry());
  const ids = saveIds();
  expect(ids).toHaveLength(4);
  expect(new Set(ids.slice(0, 3)).size).toBe(1);
  expect(ids[3]).not.toBe(ids[0]);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
});

it.each([
  ['a busy store', () => Response.json({ detail: { error: 'store_busy' } }, { status: 503, headers: { 'Retry-After': '1' } }), 'store_busy'],
  ['a 403 without the window proof', () => Response.json({ detail: 'window_proof_required' }, { status: 403 }), 'window_proof_required'],
] as const)('keeps a lost save\'s id when its resend meets %s, which the sidecar answers before it looks the id up', async (_name, refusal, reason) => {
  /* The first post landed as version 6, but its answer was lost. */
  answers = [new TypeError('Failed to fetch'), refusal(), created(6)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  await act(() => result.current.retry());
  expect(result.current.state).toEqual({ kind: 'failed', reason });
  await act(() => result.current.retry());
  expect(posts()).toEqual(Array(3).fill({ base_version: 5, body_markdown: 'Draft' }));
  expect(new Set(saveIds()).size).toBe(1);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  expect([...result.current.ownVersions]).toEqual([6]);
  expect(result.current.race).toBeNull();
});

it('refuses a body over the limit before posting it, counting the byte order mark', async () => {
  answers = [created(6)];
  const { result } = render({ bom: true });
  edit(result, 'a'.repeat(LIBRARY_MAX_BODY_BYTES - 2));
  await act(() => result.current.save());
  expect(posts()).toEqual([]);
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'too_large' });
  expect(readPageDraft(PAGE)?.text).toHaveLength(LIBRARY_MAX_BODY_BYTES - 2);

  edit(result, 'a'.repeat(LIBRARY_MAX_BODY_BYTES - 3));
  await act(() => result.current.save());
  expect(posts()).toHaveLength(1);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
});

it('drops "over 2 MB" once a change brings the text back under the limit, and keeps it while the text stays over', async () => {
  const { result } = render();
  edit(result, 'a'.repeat(LIBRARY_MAX_BODY_BYTES + 1));
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'too_large' });
  edit(result, 'a'.repeat(LIBRARY_MAX_BODY_BYTES + 2));
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'too_large' });

  edit(result, 'a'.repeat(100));
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  expect(posts()).toEqual([]);
});

it('names the sidecar\'s own busy 503 as busy, and sends the save again with its id, since it may have landed', async () => {
  answers = [Response.json({ detail: 'Cowork is busy. Try again in 3 seconds.', code: 'server_busy' },
    { status: 503, headers: { 'Retry-After': '3' } }), created(6)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'store_busy' });
  await act(() => result.current.retry());
  expect(posts()).toHaveLength(2);
  expect(new Set(saveIds()).size).toBe(1);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
});

it('posts a changed draft once when the editor closes, and that save clears the draft', async () => {
  answers = ['hold'];
  const { result, unmount } = render();
  edit(result, 'Typed before leaving');
  unmount();
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Typed before leaving' }]);

  await act(async () => { held[0](created(6)); });
  await vi.waitFor(() => expect(readPageDraft(PAGE)).toBeNull());
  await wait(IDLE_MS);
  expect(posts()).toHaveLength(1);
});

it('posts nothing when the editor closes with nothing to save', async () => {
  const { unmount } = render();
  unmount();
  await wait(IDLE_MS);
  expect(posts()).toEqual([]);
});

it('waits for a paste started during a handoff and saves its link before releasing the page', async () => {
  let release!: () => void;
  const pending: { paste?: Promise<void> } = {};
  const { result } = render({ afterEdits: next => pending.paste ? pending.paste.then(next) : next() });
  answers = ['hold', created(7)];
  edit(result, 'Before');
  act(() => { void result.current.close(); });
  let settled = false;
  const ready = settledPageSaves(PAGE).then(() => { settled = true; });
  pending.paste = new Promise<void>(resolve => { release = resolve; });
  await act(async () => { held[0](created(6)); });
  await wait(0);
  expect(settled).toBe(false);
  edit(result, 'Before ![](images/plot.png)');
  await act(async () => {
    release();
    await ready;
  });
  expect(posts()).toEqual([
    { base_version: 5, body_markdown: 'Before' },
    { base_version: 6, body_markdown: 'Before ![](images/plot.png)' },
  ]);
  expect(readPageDraft(PAGE)).toBeNull();
});

it('clears the draft after a save of unchanged text, and moves it onto the new version when the text changed during the post', async () => {
  answers = ['hold', created(7)];
  const { result } = render();
  edit(result, 'First');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  edit(result, 'First, then more');
  await act(async () => {
    held[0](created(6));
    await saving;
  });
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'First, then more' });

  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('moves the draft and the next save onto the version a merge rebased it on', async () => {
  answers = [created(8)];
  const { result } = render();
  edit(result, 'Mine');
  join(result, 7, 'Build', 'Merged text');
  expect(result.current.baseVersion).toBe(7);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 7, text: 'Merged text' });
  await act(() => result.current.save());
  expect(posts()).toEqual([{ base_version: 7, body_markdown: 'Merged text' }]);
});

it('drops the refusal of a draft without the signed plan once a merge takes that version in, and saves on it', async () => {
  answers = [Response.json({ detail: { error: 'user_story_signed', signed_version: 6 } }, { status: 409 }), created(7)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'user_story_signed' });
  join(result, 6, 'Signed plan', 'Signed plan and draft');
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  await act(() => result.current.save());
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Draft' }, { base_version: 6, body_markdown: 'Signed plan and draft' }]);
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
});

it('stops naming its last save once the page moves on to a version another writer saved', async () => {
  answers = [created(6), created(9)];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  join(result, 8, 'The plan', 'The plan');
  expect(result.current.state).toEqual({ kind: 'clean' });
  edit(result, 'The plan, and mine');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'saved', version: 9 });
});

it('keeps a draft in storage at every step of a merge that moves it onto a new version, and each disk write sees one', async () => {
  const merged = 'Ten minutes of typing, merged with Build';
  /* The page's stored draft keys, and the text of the draft on the new
     version, each time the window asks for a disk write. */
  const onDisk: string[][] = [];
  const onDiskOn6: (string | null)[] = [];
  flushLibraryDrafts.mockImplementation(() => {
    onDisk.push(draftKeys());
    onDiskOn6.push(storedText(KEY + '6'));
  });
  const { result } = render();
  edit(result, 'Ten minutes of typing');
  await wait(1_400);
  expect(draftKeys()).toEqual([KEY + '5']);

  /* A merge sets the editor's text before it rebases, and notes the change after. */
  join(result, 6, 'Build\'s version', merged);
  expect(draftKeys()).toEqual([KEY + '6']);
  expect(storedText(KEY + '6')).toBe(merged);
  expect(onDiskOn6.at(-1)).toBe(merged);
  act(() => result.current.noteChange());
  await wait(1_400);
  expect(draftKeys()).toEqual([KEY + '6']);
  expect(storedText(KEY + '6')).toBe(merged);
  expect(onDisk.slice(-2)).toEqual([[KEY + '6'], [KEY + '6']]);
  expect(onDisk.filter(keys => keys.length === 0)).toEqual([]);
  expect(onDiskOn6.filter(stored => stored !== null && stored !== merged)).toEqual([]);
});

it('restores the merged text, not the text before the merge, after a crash right after a merge moves the draft', async () => {
  const { result } = render({ baseBody: 'Base\n' });
  edit(result, 'Base\nMine');
  await wait(2_000);

  /* The merge, in the order PageEditor runs it, then a crash before the pause's write. */
  join(result, 6, 'Build\nBase\n', 'Build\nBase\nMine');
  act(() => result.current.noteChange());
  forgetPageDrafts();
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'Build\nBase\nMine' });
});

it('keeps a draft in storage at every step of a save that lands while the user types, and each disk write sees one', async () => {
  const onDisk = recordDiskWrites();
  answers = ['hold'];
  const { result } = render();
  edit(result, 'First');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  edit(result, 'First, then more');
  await wait(1_400);
  expect(draftKeys()).toEqual([KEY + '5']);

  await act(async () => {
    held[0](created(6));
    await saving;
  });
  expect(draftKeys()).toEqual([KEY + '6']);
  expect(JSON.parse(localStorage.getItem(KEY + '6')!)).toMatchObject({ text: 'First, then more' });
  /* The move's disk write waits for the end of the gap the typing opened. */
  await wait(1_000);
  expect(onDisk.at(-1)).toEqual([KEY + '6']);
  expect(onDisk.filter(keys => keys.length === 0)).toEqual([]);
});

it('moves a restored draft the saver doesn\'t hold yet onto the version a merge moved it to, and the old base\'s draft goes', () => {
  /* The draft a crash left on version 5, open in the editor and not yet handed to the saver. */
  localStorage.setItem(KEY + '5', JSON.stringify({ v: 1, text: 'Restored', separator: '\n', bom: false, savedAt: 1 }));
  const { result } = render();
  act(() => result.current.rebase(6, 'Build\'s version', FILE, { ...CLEAN_JOIN, restored: true }));
  expect(draftKeys()).toEqual([KEY + '5']);
  edit(result, 'Restored, merged with Build');
  expect(draftKeys()).toEqual([KEY + '6']);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'Restored, merged with Build' });
});

it('stores the time a change hands over, such as an untouched restored draft\'s, and the time now for any other', () => {
  const { result } = render({ listedIn: 'auth' });
  const typedAt = Date.now() - 24 * 60 * 60_000;
  text = 'Restored';
  act(() => result.current.noteChange(typedAt));
  expect(JSON.parse(localStorage.getItem(KEY + '5')!)).toMatchObject({ text: 'Restored', savedAt: typedAt, listedIn: 'auth' });
  edit(result, 'Restored, then typed');
  expect(readPageDraft(PAGE)).toMatchObject({ text: 'Restored, then typed', savedAt: Date.now(), listedIn: 'auth' });
});

it.each([
  ['idle', false], ['idle', true], ['close', false], ['close', true],
] as const)('never replays the pre-merge draft on %s when the timed-out save landed = %s', async (trigger, landed) => {
  let head = 5;
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  answers = [new DOMException('No answer', 'TimeoutError'), created(7)];
  const mine = 'Mine\n\nBody';
  edit(result, mine);
  await wait(1500);
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'timeout' });
  /* Build changed the body on top of the last stored version. If the
     first save landed, Build's version already includes our title. */
  head = landed ? 7 : 6;
  text = 'Mine\n\nBuild';
  act(() => {
    result.current.rebase(head, landed ? text : 'Title\n\nBuild', FILE, CLEAN_JOIN);
    result.current.noteChange();
  });
  if (trigger === 'idle') await wait(1500);
  else await act(() => result.current.close());
  expect(posts()).toEqual([
    { base_version: 5, body_markdown: mine },
    ...landed ? [] : [{ base_version: 6, body_markdown: text }],
  ]);
  if (!landed) expect(saveIds()[1]).not.toBe(saveIds()[0]);
  expect(result.current.stored).toEqual({ version: 7, body: text });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('ignores a timeout that arrives after a Library merge moved the draft forward', async () => {
  let head = 5;
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  answers = ['hold', created(7)];
  edit(result, 'Mine');
  await wait(1500);
  head = 6;
  text = 'Mine and Build';
  act(() => {
    result.current.rebase(head, 'Build', FILE, CLEAN_JOIN);
    result.current.noteChange();
  });
  await act(async () => { held[0](new DOMException('No answer', 'TimeoutError')); });
  await wait(1500);
  expect(posts()).toEqual([
    { base_version: 5, body_markdown: 'Mine' },
    { base_version: 6, body_markdown: text },
  ]);
});

it('keeps Build’s version intact when a merge after a timeout exceeds the body limit', async () => {
  let head = 5;
  const base = 'A\n' + 'x'.repeat(LIBRARY_MAX_BODY_BYTES - 8) + '\nB\n';
  const draft = '123' + base;
  const theirs = base.replace('B\n', 'B456\n');
  const { result } = render({ baseBody: base, idleMs: 1500, getHeadVersion: () => head });
  answers = [new DOMException('No answer', 'TimeoutError')];
  edit(result, draft);
  await wait(1500);
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'timeout' });
  head = 6;
  const merged = threeWayMerge({ base, draft, theirs, separator: '\n' });
  if (merged.clashes.length > 0) throw new Error('Expected the two independent edits to merge.');
  text = merged.text;
  expect(text.length).toBeGreaterThan(LIBRARY_MAX_BODY_BYTES);
  act(() => {
    result.current.rebase(head, theirs, FILE, CLEAN_JOIN);
    result.current.noteChange();
  });
  await wait(1500);
  await act(() => result.current.close());
  expect(sent()).toHaveLength(1);
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'too_large' });
  expect(result.current.stored).toEqual({ version: 6, body: theirs });
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text });
});

it('keeps the version a save of its own moved the base to when a merge then rebases on an older version', async () => {
  answers = ['hold', created(8)];
  const { result } = render();
  edit(result, 'Mine');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  /* Build saved 6, and the save lands as 7 over it while a merge of 6 loads. */
  await act(async () => {
    held[0](created(7, 6));
    await saving;
  });
  expect(result.current.baseVersion).toBe(7);
  edit(result, 'Mine, merged with Build');
  join(result, 6, 'Build', 'Mine, merged with Build');
  expect(result.current.baseVersion).toBe(7);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 7, text: 'Mine, merged with Build' });
  await act(() => result.current.save());
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Mine, merged with Build' });
});

it('keeps the base a merge moved it to when a slow save lands on an older version', async () => {
  answers = ['hold', created(8)];
  const { result } = render();
  edit(result, 'Mine');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  join(result, 7, 'Build', 'Mine, merged with Build');
  await act(async () => {
    held[0](created(6));
    await saving;
  });
  expect(result.current.baseVersion).toBe(7);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 7, text: 'Mine, merged with Build' });

  await act(() => result.current.save());
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Mine, merged with Build' });
  expect([...result.current.ownVersions]).toEqual([6, 8]);
});

it('says the draft isn\'t kept each time storage refuses it, after a save and in a reopened editor', async () => {
  /* The web build keys no draft until it knows the signed-in organization. */
  requireWebOrganizationCacheIdentity();
  answers = [created(6), created(7)];
  const first = render();
  expect(first.result.current.draftFailure).toBeNull();
  edit(first.result, 'One');
  await wait(400);
  expect(first.result.current.draftFailure).toBe('unavailable');

  await act(() => first.result.current.save());
  expect(first.result.current.draftFailure).toBeNull();
  edit(first.result, 'One two');
  await wait(400);
  expect(first.result.current.draftFailure).toBe('unavailable');

  first.unmount();
  await vi.waitFor(() => expect(readPageDraft(PAGE)).toBeNull());
  const second = render({ baseVersion: 7 });
  expect(second.result.current.draftFailure).toBeNull();
  edit(second.result, 'One two three');
  await wait(400);
  expect(second.result.current.draftFailure).toBe('unavailable');
});

it('puts the draft of an editor reopened while the last one\'s save was on its way on that save, and counts it as the window\'s own', async () => {
  answers = ['hold', created(7)];
  const first = render();
  edit(first.result, 'Typed first');
  first.unmount();
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Typed first' }]);

  /* The reopened editor restored the draft the closing save carried. */
  const second = render();
  edit(second.result, 'Typed first, then more');
  await act(async () => { held[0](created(6)); });
  await vi.waitFor(() => expect([...second.result.current.ownVersions]).toEqual([6]));
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'Typed first, then more' });
  expect(second.result.current.state).toEqual({ kind: 'unsaved' });

  await act(() => second.result.current.save());
  expect(posts()[1]).toEqual({ base_version: 6, body_markdown: 'Typed first, then more' });
  expect(second.result.current.race).toBeNull();
  expect([...second.result.current.ownVersions]).toEqual([6, 7]);
  expect(readPageDraft(PAGE)).toBeNull();
});

it('answers what each save left: its state, and the race its version ran', async () => {
  answers = [Response.json({ detail: { error: 'disk_full' } }, { status: 507 }), created(7, 6)];
  const { result } = render();
  edit(result, 'Mine');
  let outcome!: SaveOutcome;
  await act(async () => { outcome = await result.current.save(); });
  expect(outcome).toEqual({ state: { kind: 'failed', reason: 'disk_full' }, race: null });
  await act(async () => { outcome = await result.current.retry(); });
  expect(outcome).toEqual({ state: { kind: 'saved', version: 7 }, race: { first: 6, second: 7 } });
});

it('leaves nothing to save when a change brings the text back to its base\'s stored body', async () => {
  const { result } = render({ baseBody: 'Before' });
  edit(result, 'Before, and more');
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  edit(result, 'Before');
  expect(result.current.state).toEqual({ kind: 'clean' });
  expect(readPageDraft(PAGE)).toBeNull();
  await wait(IDLE_MS);
  await act(() => result.current.save());
  expect(posts()).toEqual([]);
});

it('leaves nothing to save when the text goes back to what the last save stored', async () => {
  answers = [created(6)];
  const { result } = render();
  edit(result, 'Saved');
  await act(() => result.current.save());
  edit(result, 'Saved, then typed');
  edit(result, 'Saved');
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  await wait(IDLE_MS);
  expect(posts()).toHaveLength(1);
});

it('posts nothing when the draft holds the stored body of the version a merge moved it to', async () => {
  const { result } = render({ baseBody: 'Before' });
  edit(result, 'Before, and Build\'s line');
  join(result, 6, 'Before, and Build\'s line', 'Before, and Build\'s line');
  await act(() => result.current.save());
  expect(posts()).toEqual([]);
  expect(result.current.state).toEqual({ kind: 'clean' });
  expect(result.current.baseVersion).toBe(6);
  expect(readPageDraft(PAGE)).toBeNull();
});

it('posts a closing editor\'s text once while a save of it is on its way, even when the sidecar refuses it', async () => {
  answers = ['hold'];
  const { result, unmount } = render();
  edit(result, 'Draft');
  act(() => { void result.current.save(); });
  unmount();
  await act(async () => { held[0](Response.json({ detail: { error: 'page_file_read_only' } }, { status: 409 })); });
  await wait(IDLE_MS);
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Draft' }]);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 5, text: 'Draft' });
});

it('posts nothing as the editor closes on text the sidecar just refused, and posts text typed since', async () => {
  answers = [Response.json({ detail: { error: 'page_file_read_only' } }, { status: 409 })];
  const first = render();
  edit(first.result, 'Draft');
  await act(() => first.result.current.save());
  first.unmount();
  await wait(IDLE_MS);
  expect(posts()).toHaveLength(1);

  answers = [Response.json({ detail: { error: 'page_file_read_only' } }, { status: 409 }), created(6)];
  const second = render();
  edit(second.result, 'Draft');
  await act(() => second.result.current.save());
  edit(second.result, 'Draft, then more');
  second.unmount();
  await wait(0);
  expect(posts().slice(1)).toEqual([
    { base_version: 5, body_markdown: 'Draft' }, { base_version: 5, body_markdown: 'Draft, then more' },
  ]);
});

it('counts a save the page showed as landed as saved, whatever its answer says later, and builds the next one on it', async () => {
  answers = ['hold', created(7)];
  const { result } = render();
  edit(result, 'Draft');
  act(() => { void result.current.save(); });
  act(() => result.current.takeLanded(6, 'Draft'));
  expect(readPageDraft(PAGE)).toBeNull();
  await act(async () => { held[0](new TypeError('Failed to fetch')); });
  await wait(IDLE_MS);
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  edit(result, 'Draft, longer');
  await act(() => result.current.save());
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Draft' }, { base_version: 6, body_markdown: 'Draft, longer' }]);
});

it('keeps the draft saved when the answer of a save the page showed as landed comes late, and builds the next one on it', async () => {
  answers = ['hold', created(7)];
  const { result } = render();
  edit(result, 'Draft');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  /* The text comes back to what the save carries, as a later change. */
  edit(result, 'Draft!');
  edit(result, 'Draft');
  act(() => result.current.takeLanded(6, 'Draft'));
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  await act(async () => {
    held[0](created(6));
    await saving;
  });
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  expect(readPageDraft(PAGE)).toBeNull();
  await wait(IDLE_MS);
  edit(result, 'Draft, longer');
  await act(() => result.current.save());
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Draft' }, { base_version: 6, body_markdown: 'Draft, longer' }]);
});

it('saves the text again when an older change of it lands late, over the version that held it', async () => {
  answers = ['hold', created(8)];
  const { result } = render();
  edit(result, 'Draft');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  /* The user takes the change back, and the page shows the same text from another writer. */
  edit(result, 'Saved');
  act(() => result.current.takeLanded(6, 'Saved'));
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  await act(async () => {
    held[0](created(7, 6));
    await saving;
  });
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 7, text: 'Saved' });
  await act(() => result.current.save());
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Saved' });
  expect(result.current.state).toEqual({ kind: 'saved', version: 8 });
});

it('takes neither the race nor the base from a landed save when its answer comes after the page moved on', async () => {
  answers = ['hold'];
  const { result } = render();
  edit(result, 'Draft');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  /* Build saved version 6 before the save landed as version 7. */
  act(() => result.current.takeLanded(7, 'Draft'));
  expect(result.current.race).toEqual({ first: 6, second: 7 });
  /* The user discards the draft for version 8, which Build saved. */
  text = 'Build';
  act(() => result.current.discard(8, 'Build'));
  await act(async () => {
    held[0](created(7, 6));
    await saving;
  });
  /* The race waits to join the version that opened, and names no older save. */
  expect(result.current.race).toEqual({ first: 6, second: 8 });
  expect(result.current.baseVersion).toBe(8);
});

it('sends a lost save no second time once the page shows that it landed', async () => {
  answers = [new DOMException('The operation timed out.', 'TimeoutError'), created(7)];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  act(() => result.current.takeLanded(6, 'Draft'));
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  expect(result.current.race).toBeNull();
  edit(result, 'Draft, longer');
  await act(() => result.current.save());
  expect(posts().slice(1)).toEqual([{ base_version: 6, body_markdown: 'Draft, longer' }]);
});

it('names the version a lost save replaced once the page shows that it landed', async () => {
  answers = [new DOMException('The operation timed out.', 'TimeoutError')];
  const { result } = render();
  edit(result, 'Draft');
  await act(() => result.current.save());
  /* Build saved version 6 before the save landed as version 7. */
  act(() => result.current.takeLanded(7, 'Draft'));
  expect(result.current.race).toEqual({ first: 6, second: 7 });
  expect(result.current.baseVersion).toBe(7);
});

it('takes a lost save as landed by the text it sent, and keeps what the user typed since as the draft', async () => {
  answers = [new DOMException('The operation timed out.', 'TimeoutError'), created(7)];
  const { result } = render();
  expect(result.current.takeLost(6, 'Draft')).toBe(false);
  edit(result, 'Draft');
  await act(() => result.current.save());
  edit(result, 'Draft, longer');
  act(() => { expect(result.current.takeLost(6, 'Someone else’s text')).toBe(false); });
  expect(result.current.state.kind).toBe('failed');
  act(() => { expect(result.current.takeLost(6, 'Draft')).toBe(true); });
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  expect(result.current.baseVersion).toBe(6);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'Draft, longer' });
  await act(() => result.current.save());
  expect(posts().slice(1)).toEqual([{ base_version: 6, body_markdown: 'Draft, longer' }]);
});

it('says nothing of a lost answer once a later change of the same text counts as saved', async () => {
  answers = ['hold'];
  const { result } = render();
  edit(result, 'Draft');
  act(() => { void result.current.save(); });
  edit(result, 'Draft!');
  edit(result, 'Draft');
  act(() => result.current.takeLanded(6, 'Draft'));
  await act(async () => { held[0](new TypeError('Failed to fetch')); });
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
});

it('settles a page once the save its closed editor sent ends, with the newest version the window saved', async () => {
  answers = ['hold'];
  const pageId = 'pg_settled';
  const { result, unmount } = render({ pageId });
  edit(result, 'Typed before leaving');
  unmount();
  let landed: number | null | undefined;
  void settledPageSaves(pageId).then(version => { landed = version; });
  await wait(0);
  expect(landed).toBeUndefined();
  await act(async () => { held[0](Response.json({ page_id: pageId, version: 6, concurrent_with: null }, { status: 201 })); });
  await vi.waitFor(() => expect(landed).toBe(6));
  expect(readPageDraft(pageId)).toBeNull();
  expect(await settledPageSaves('pg_never_saved')).toBeNull();
});

/* The page's stored draft on `base`, as storage holds it, or null. */
function storedDraft(base: number): unknown {
  const stored = localStorage.getItem(KEY + base);
  return stored === null ? null : JSON.parse(stored);
}

/* The ways a save starts. The tray asks saveIfCurrent(), which says whether
   saves are held. */
const TRIGGERS: [string, (result: Rendered) => Promise<unknown>][] = [
  ['the pause', () => wait(1500)],
  ['Cmd-S', result => act(() => result.current.save())],
  ['Retry', result => act(() => result.current.retry())],
  ['closing', result => act(() => result.current.close())],
  ['the tray\'s store', result => act(async () => { expect(await result.current.saveIfCurrent()).toBeNull(); })],
];

/* What holds a draft of 'Mine, and more' that is left unsaved. */
const HOLDS: [string, () => Promise<Rendered>][] = [
  ['an open clash', async () => {
    const { result } = render({ idleMs: 1500, getHeadVersion: () => 6 });
    join(result, 6, 'Build', 'Mine', { clashes: [FIRST] });
    edit(result, 'Mine, and more');
    return result;
  }],
  ['a race that isn\'t joined yet', async () => {
    const { result } = render({ idleMs: 1500, getHeadVersion: () => 5 });
    answers = [created(7, 6)];
    edit(result, 'Mine');
    await act(() => result.current.save());
    edit(result, 'Mine, and more');
    return result;
  }],
  ['a newer version that waits', async () => {
    const { result } = render({ idleMs: 1500, getHeadVersion: () => 6 });
    edit(result, 'Mine, and more');
    return result;
  }],
  ['a page that became read-only', async () => {
    const { result } = render({ idleMs: 1500, getHeadVersion: () => 5 });
    result.current.suspendAutoSave();
    edit(result, 'Mine, and more');
    return result;
  }],
];

it.each(HOLDS.flatMap(([hold, open]) => TRIGGERS.map(([trigger, run]) => [trigger, hold, open, run] as const)))(
  'sends nothing on %s while %s holds the draft', async (_trigger, _hold, open, run) => {
    const result = await open();
    const before = posts().length;
    await run(result);
    await wait(1500);
    expect(posts()).toHaveLength(before);
    expect(readPageDraft(PAGE)).toMatchObject({ text: 'Mine, and more' });
  });

it('sends nothing after a lost post settles when a clash opened meanwhile', async () => {
  answers = [new TypeError('No answer'), 'hold'];
  let head = 5;
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  await wait(1500);
  edit(result, 'Mine, and more');
  await wait(1500);
  expect(posts()).toHaveLength(2);
  /* Build saved version 7 on the lost save's version 6. */
  head = 7;
  join(result, 7, 'Build', 'Mine, and more', { clashes: [FIRST] });
  await act(async () => { held[0](created(6)); });
  await wait(1500);
  expect(posts()).toHaveLength(2);
  expect(result.current.state).toEqual(CLASH_STATE);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 7, text: 'Mine, and more', clash: { version: 7, parts: [FIRST] } });
});

it('sends the text typed since a lost post in the pause it started, not in the one that ends with the lost post', async () => {
  answers = [new TypeError('No answer'), 'hold', created(7)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'A');
  await act(() => result.current.save());
  edit(result, 'A, then');
  await wait(1500);
  expect(posts()).toHaveLength(2);
  /* The user types on while the lost post is sent again. */
  edit(result, 'AB');
  await act(async () => { held[0](created(6)); });
  await wait(1499);
  expect(posts().map(post => post.body_markdown)).toEqual(['A', 'A']);
  await wait(1);
  expect(posts()).toEqual([
    { base_version: 5, body_markdown: 'A' }, { base_version: 5, body_markdown: 'A' }, { base_version: 6, body_markdown: 'AB' },
  ]);
  const [firstId, secondId] = saveIds();
  expect(secondId).toBe(firstId);
});

it('sends nothing after a lost post settles as a save that raced another version', async () => {
  answers = [new TypeError('No answer'), created(7, 6)];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 5 });
  edit(result, 'Mine');
  await wait(1500);
  edit(result, 'Mine, and more');
  await act(() => result.current.save());
  await wait(1500);
  expect(posts()).toEqual(Array(2).fill({ base_version: 5, body_markdown: 'Mine' }));
  expect(result.current.race).toEqual({ first: 6, second: 7 });
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 7, text: 'Mine, and more' });
});

it('keeps the clash through a post that lands as it opens, sends no queued save, and saves on that post\'s version once it closes', async () => {
  answers = ['hold', created(8)];
  let head = 5;
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  let saving!: Promise<SaveOutcome>;
  let queued!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  edit(result, 'Mine, and more');
  act(() => { queued = result.current.save(); });
  head = 6;
  join(result, 6, 'Build', 'Mine, and more', { clashes: [FIRST] });
  await act(async () => {
    held[0](created(7, 6));
    await saving;
    await queued;
  });
  await wait(1500);
  expect(posts()).toHaveLength(1);
  expect(result.current.race).toBeNull();
  expect(result.current.state).toEqual(CLASH_STATE);
  expect(storedDraft(7)).toMatchObject({ text: 'Mine, and more', clash: { version: 6, parts: [FIRST] } });

  act(() => result.current.closeClash(0));
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Mine, and more' });
});

it('says the draft waits on the clash, over a save on its way, a failure and the last save', async () => {
  answers = [created(6), 'hold', Response.json({ detail: { error: 'disk_full' } }, { status: 507 })];
  const { result } = render();
  edit(result, 'One');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  join(result, 7, 'Build', 'One', { clashes: [FIRST], restored: true });
  expect(result.current.state).toEqual(CLASH_STATE);
  act(() => result.current.closeClash());

  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  expect(result.current.state).toEqual({ kind: 'saving' });
  join(result, 8, 'Build', 'One', { clashes: [FIRST], restored: true });
  expect(result.current.state).toEqual(CLASH_STATE);
  await act(async () => {
    held[0](created(9, 8));
    await saving;
  });
  act(() => result.current.closeClash());
  edit(result, 'One, two');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'disk_full' });
  join(result, 10, 'Build', 'One, two', { clashes: [FIRST] });
  expect(result.current.state).toEqual(CLASH_STATE);
});

it.each([
  ['a stored clash', { version: 6, parts: [FIRST] }],
  ['a damaged one', 'damaged'],
] as const)('holds a restored draft with %s from the start, and keeps the clash beside the text typed since', async (_name, clash) => {
  const { result } = render({ baseVersion: 6, clash, idleMs: 1500, getHeadVersion: () => 6 });
  expect(result.current.state).toEqual(CLASH_STATE);
  expect(result.current.clash).toEqual(clash);
  edit(result, 'Restored, then typed');
  await wait(1500);
  await act(() => result.current.close());
  expect(posts()).toEqual([]);
  forgetPageDrafts();
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'Restored, then typed', clash });
});

it('leaves a clash to the next view of the page as the editor closes, and answers the state that holds it', async () => {
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 6 });
  join(result, 6, 'Build', 'Mine', { clashes: [FIRST] });
  let outcome!: SaveOutcome;
  await act(async () => { outcome = await result.current.close(); });
  expect(outcome).toEqual({ state: CLASH_STATE, race: null });
  expect(posts()).toEqual([]);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 6, text: 'Mine', clash: { version: 6, parts: [FIRST] } });
});

it('stores the joined text, its base and its clash in one write', () => {
  const { result } = render();
  edit(result, 'Mine');
  const written: unknown[] = [];
  const real = localStorage;
  vi.stubGlobal('localStorage', {
    get length() { return real.length; },
    key: (index: number) => real.key(index),
    getItem: (key: string) => real.getItem(key),
    setItem: (key: string, value: string) => {
      written.push([key, JSON.parse(value)]);
      real.setItem(key, value);
    },
    removeItem: (key: string) => real.removeItem(key),
    clear: () => real.clear(),
  });
  /* A clash as threeWayMerge() answers it, with the draft's lines too. */
  const merged: MergeClash = { ...FIRST, draft: { from: 1, to: 1 } };
  join(result, 6, 'Build', 'Mine and Build', { clashes: [merged, SECOND] });
  vi.unstubAllGlobals();
  expect(written).toEqual([[KEY + '6', {
    v: 1, text: 'Mine and Build', separator: '\n', bom: false, savedAt: expect.any(Number), clash: { version: 6, parts: [FIRST, SECOND] },
  }]]);
});

it('takes the joined file\'s byte order mark and line break with the text', async () => {
  answers = [created(7)];
  const { result } = render();
  text = 'Mine\r\nBuild';
  act(() => result.current.rebase(6, 'Build', { separator: '\r\n', bom: true }, CLEAN_JOIN));
  expect(storedDraft(6)).toMatchObject({ separator: '\r\n', bom: true });
  await act(() => result.current.save());
  expect(posts()).toEqual([{ base_version: 6, body_markdown: '\uFEFFMine\r\nBuild' }]);
});

it('keeps the end of the user\'s pause when a version joins inside it, and sends the joined text', async () => {
  answers = [created(7)];
  let head = 5;
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  await wait(1000);
  head = 6;
  join(result, 6, 'Build', 'Mine and Build');
  await wait(499);
  expect(posts()).toEqual([]);
  await wait(1);
  expect(posts()).toEqual([{ base_version: 6, body_markdown: 'Mine and Build' }]);
});

it('waits a full pause after the user types on, also when a version joined inside the pause before it', async () => {
  answers = [created(7)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Mine');
  await wait(1000);
  join(result, 6, 'Build', 'Mine and Build');
  await wait(400);
  edit(result, 'Mine, Build and more');
  await wait(1499);
  expect(posts()).toEqual([]);
  await wait(1);
  expect(posts()).toEqual([{ base_version: 6, body_markdown: 'Mine, Build and more' }]);
});

it('starts a pause for text a join leaves to save when the user\'s own ended while the version waited', async () => {
  answers = [created(7)];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 6 });
  edit(result, 'Mine');
  await wait(1500);
  join(result, 6, 'Build', 'Mine and Build');
  await wait(1499);
  expect(posts()).toEqual([]);
  await wait(1);
  expect(posts()).toEqual([{ base_version: 6, body_markdown: 'Mine and Build' }]);
});

it('saves the user\'s earlier words again when a clean page joins a version that lacks them, with the time of the join', async () => {
  answers = [created(6), created(8)];
  const { result } = render({ baseBody: 'Page', idleMs: 1500 });
  edit(result, 'Page and mine');
  await act(() => result.current.save());
  await wait(60_000);
  join(result, 7, 'Page and Build', 'Page, mine and Build');
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  expect(storedDraft(7)).toMatchObject({ text: 'Page, mine and Build', savedAt: Date.now() });
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Page, mine and Build' });
});

it('has nothing to save when a clean page takes a newer version whole, and then holds no other version\'s changes', async () => {
  const { result } = render({ baseBody: 'Page', idleMs: 1500 });
  join(result, 6, 'Build', 'Build and page');
  expect([...result.current.now().joined]).toEqual([5, 6]);
  join(result, 7, 'Another agent', 'Another agent', { replaced: true });
  expect(result.current.state).toEqual({ kind: 'clean' });
  expect(result.current.stored).toEqual({ version: 7, body: 'Another agent' });
  expect([...result.current.now().joined]).toEqual([]);
  expect(readPageDraft(PAGE)).toBeNull();
  await wait(1500);
  expect(posts()).toEqual([]);
});

it('joins a version into an untouched restored draft without saving it, and stores the join with the user\'s first change', async () => {
  const restored = { v: 1, text: 'Restored', separator: '\n', bom: false, savedAt: 1 };
  localStorage.setItem(KEY + '5', JSON.stringify(restored));
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 6 });
  join(result, 6, 'Build', 'Restored and Build', { restored: true });
  expect(result.current.baseVersion).toBe(6);
  expect(result.current.state).toEqual({ kind: 'clean' });
  await wait(1500);
  await act(() => result.current.close());
  expect(posts()).toEqual([]);
  expect(storedDraft(5)).toEqual(restored);

  join(result, 7, 'Build again', 'Restored and Build', { clashes: [FIRST], restored: true });
  expect(result.current.state).toEqual(CLASH_STATE);
  edit(result, 'Restored, Build and mine');
  expect(draftKeys()).toEqual([KEY + '7']);
  expect(storedDraft(7)).toMatchObject({ text: 'Restored, Build and mine', clash: { version: 7, parts: [FIRST] } });
});

it('drops an untouched restored draft when the version that joins it holds its text', () => {
  localStorage.setItem(KEY + '5', JSON.stringify({ v: 1, text: 'Restored', separator: '\n', bom: false, savedAt: 1 }));
  const { result } = render();
  join(result, 6, 'Restored', 'Restored', { restored: true });
  expect(draftKeys()).toEqual([]);
  expect(result.current.state).toEqual({ kind: 'clean' });
});

it('joins a raced version, keeps the window\'s own newer version as the base, and the next save holds both', async () => {
  answers = [created(7, 6), created(8)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Mine');
  await act(() => result.current.save());
  /* The list the race was found with doesn't hold version 7 yet. */
  const versions = [listed(6, 5), listed(5, null)];
  expect(mergeBase(versions, result.current.baseVersion, versions[0], result.current.now())).toBe(5);

  join(result, 6, 'Build', 'Mine and Build');
  expect(result.current.race).toBeNull();
  expect(result.current.stored).toEqual({ version: 7, body: 'Mine' });
  /* Build saves version 8 from its own version 6. */
  expect(mergeBase(versions, 7, listed(8, 6), result.current.now())).toBe(6);
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Mine and Build' });
});

it('keeps a raced version that clashes as the clash\'s version, on the window\'s own newer base', async () => {
  answers = [created(7, 6)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Mine');
  await act(() => result.current.save());
  edit(result, 'Mine, and more');
  const typedAt = Date.now();
  await wait(1000);
  join(result, 6, 'Build', 'Mine, more and Build', { clashes: [FIRST] });
  expect(result.current.now()).toMatchObject({ baseVersion: 7, clash: { version: 6, parts: [FIRST] } });
  expect(storedDraft(7)).toMatchObject({ text: 'Mine, more and Build', savedAt: typedAt, clash: { version: 6, parts: [FIRST] } });
  await wait(1500);
  expect(posts()).toHaveLength(1);
});

it('remembers a raced version that changed nothing the draft lacks, and has nothing to save', async () => {
  answers = [created(7, 6)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Mine');
  await act(() => result.current.save());
  join(result, 6, 'Build', 'Mine');
  expect([...result.current.now().joined]).toEqual([7, 6]);
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('remembers the versions a draft holds when the joined one leaves nothing to save', () => {
  /* The user saved version 6 from 5, and Build saved 7 and 8 from 5 and 6. */
  const versions = [listed(8, 6), listed(7, 5), listed(6, 5), listed(5, null)];
  const { result } = render({ baseVersion: 6, baseBody: 'Page and mine' });
  join(result, 7, 'Page and Build', 'Page and Build');
  expect(result.current.state).toEqual({ kind: 'clean' });
  expect(mergeBase(versions, 7, versions[0], result.current.now())).toBe(6);
});

it('holds every save of a draft stored with a race until that version joins', async () => {
  answers = [created(8)];
  const { result } = render({ baseVersion: 7, race: 6, idleMs: 1500, getHeadVersion: () => 7 });
  expect(result.current.race).toEqual({ first: 6, second: 7 });
  edit(result, 'Mine, and more');
  await wait(1500);
  expect(posts()).toEqual([]);
  expect(storedDraft(7)).toMatchObject({ race: 6 });
  join(result, 6, 'Build', 'Mine, more and Build');
  expect(storedDraft(7)).not.toHaveProperty('race');
  await wait(1500);
  expect(posts()).toEqual([{ base_version: 7, body_markdown: 'Mine, more and Build' }]);
});

it('keeps the text of a closing save that raced another version, with the race, for the page\'s next editor', async () => {
  answers = [created(7, 6)];
  const { result, unmount } = render();
  edit(result, 'Mine');
  unmount();
  await settledPageSaves(PAGE);
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Mine' }]);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 7, text: 'Mine', race: 6 });
  expect(draftKeys()).toEqual([KEY + '7']);
});

it('drops the text kept for a raced version once that one joins and leaves nothing to save', async () => {
  answers = [created(7, 6)];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  expect(storedDraft(7)).toMatchObject({ text: 'Mine', race: 6 });
  join(result, 6, 'Build', 'Mine');
  expect(draftKeys()).toEqual([]);
});

it('gives the race of a closing save to the editor that opened before its answer came', async () => {
  answers = ['hold', created(8)];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Mine, and more');
  await act(async () => { held[0](created(7, 6)); });
  expect(result.current.now()).toMatchObject({ race: { first: 6, second: 7 }, baseVersion: 7, stored: { version: 7, body: 'Mine' } });
  await wait(1500);
  expect(posts()).toHaveLength(1);
  join(result, 6, 'Build', 'Mine, more and Build');
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Mine, more and Build' });
});

it('gives no race to the next editor where that one holds the other version already', async () => {
  answers = ['hold'];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const { result } = render();
  join(result, 6, 'Build', 'Mine and Build');
  await act(async () => { held[0](created(7, 6)); });
  expect(result.current.now()).toMatchObject({ race: null, baseVersion: 7 });
});

it('gives no race to the next editor where the other version is an earlier closing save of the window', async () => {
  answers = ['hold', 'hold'];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const second = render();
  edit(second.result, 'Mine, and more');
  second.unmount();
  const { result } = render();
  await act(async () => { held[0](created(6)); });
  await act(async () => { held[1](created(7, 6)); });
  expect(result.current.now()).toMatchObject({ race: null, baseVersion: 7 });
  expect([...result.current.ownVersions]).toEqual([6, 7]);
});

it('saves the open editor\'s saved text again once a closing save lands over it', async () => {
  answers = ['hold', created(6), created(8)];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Mine, and more');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
  await act(async () => { held[0](created(7, 6)); });
  expect(result.current.now()).toMatchObject({ state: { kind: 'unsaved' }, baseVersion: 7, stored: { version: 7, body: 'Mine' }, race: null });
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 7, text: 'Mine, and more' });
  await wait(1500);
  expect(posts()[2]).toEqual({ base_version: 7, body_markdown: 'Mine, and more' });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('waits for no save of the window\'s own after Discard opened an older version, and counts it as no race', async () => {
  answers = ['hold', created(7, 6)];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const { result } = render({ isRestored: true, idleMs: 1500, getHeadVersion: () => 6 });
  await act(async () => { held[0](created(6)); });
  text = 'Page';
  act(() => result.current.discard(5, 'Page'));
  edit(result, 'Page, and more');
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 5, body_markdown: 'Page, and more' });
  expect(result.current.now()).toMatchObject({ state: { kind: 'saved', version: 7 }, race: null });
});

it('has nothing to save once a closing save lands with the text the open editor saved', async () => {
  answers = ['hold', created(6)];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  await act(async () => { held[0](created(7, 6)); });
  expect(result.current.now()).toMatchObject({ state: { kind: 'clean' }, baseVersion: 7 });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('keeps the open editor\'s own base where a closing save turns out to be older than it', async () => {
  answers = ['hold', created(7)];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const { result } = render();
  edit(result, 'Mine, and more');
  await act(() => result.current.save());
  await act(async () => { held[0](created(6)); });
  expect(result.current.now()).toMatchObject({ state: { kind: 'saved', version: 7 }, baseVersion: 7, stored: { version: 7, body: 'Mine, and more' } });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('still holds the version it stood on once a closing save lands, so a later version merges over that one', async () => {
  answers = ['hold'];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const { result } = render({ isRestored: true });
  text = 'Build';
  act(() => result.current.discard(6, 'Build'));
  await act(async () => { held[0](created(7, 6)); });
  const versions = [listed(8, 6), listed(7, 5), listed(6, 5), listed(5, null)];
  expect(mergeBase(versions, 7, versions[0], result.current.now())).toBe(6);
});

it('leaves an untouched restored draft to the user when a closing save lands as another text', async () => {
  answers = ['hold', 'hold'];
  const first = render({ baseBody: 'Page' });
  edit(first.result, 'Mine');
  act(() => { void first.result.current.save(); });
  edit(first.result, 'Mine, and more');
  first.unmount();
  const { result } = render({ baseBody: 'Page', isRestored: true, idleMs: 1500 });
  await act(async () => { held[0](created(6)); });
  await vi.waitFor(() => expect(posts()).toHaveLength(2));
  expect(result.current.now()).toMatchObject({ state: { kind: 'clean' }, baseVersion: 6 });
  await wait(1500);
  /* The second post is the closed editor's own. */
  expect(posts()).toHaveLength(2);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 5, text: 'Mine, and more' });
  await act(async () => { held[1](created(7)); });
});

it('leaves the draft of an editor that opened and closed before a closing save lands', async () => {
  answers = ['hold'];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const second = render({ isRestored: true });
  edit(second.result, 'Mine, and more');
  join(second.result, 6, 'Build', 'Mine, and more', { clashes: [FIRST] });
  second.unmount();
  const kept = readPageDraft(PAGE);
  expect(kept).toMatchObject({ baseVersion: 6, text: 'Mine, and more', clash: { version: 6 } });
  await act(async () => { held[0](created(7, 6)); });
  await settledPageSaves(PAGE);
  expect(readPageDraft(PAGE)).toEqual(kept);
});

it('keeps the race of a closing save that lands after the page\'s next editor saved the same text and closed', async () => {
  answers = ['hold', created(6)];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const second = render({ isRestored: true });
  edit(second.result, 'Mine');
  second.unmount();
  await vi.waitFor(() => expect(readPageDraft(PAGE)).toBeNull());
  await act(async () => { held[0](created(8, 7)); });
  await settledPageSaves(PAGE);
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 8, text: 'Mine', race: 7 });
});

it('takes a restored draft for a save only where it can have been one and the page holds its text', () => {
  text = 'Mine';
  expect(render({ isRestored: true, race: 4 }).result.current.takeLost(6, 'Mine')).toBe(false);
  expect(render({ isRestored: true, clash: { version: 5, parts: [FIRST] } }).result.current.takeLost(6, 'Mine')).toBe(false);
  const { result } = render({ isRestored: true });
  expect(result.current.takeLost(6, 'Another text')).toBe(false);
  expect(result.current.takeLost(5, 'Mine')).toBe(false);
  act(() => { expect(result.current.takeLost(6, 'Mine')).toBe(true); });
  expect(result.current.now()).toMatchObject({ state: { kind: 'saved', version: 6 }, baseVersion: 6, race: null });
});

it('takes no text for a save of its own when the page opened with no draft', () => {
  text = 'Page';
  const { result } = render({ baseBody: 'Page' });
  expect(result.current.takeLost(6, 'Page')).toBe(false);
});

it('still waits for a raced version after another one joined', async () => {
  answers = [created(7, 6)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Mine');
  await act(() => result.current.save());
  join(result, 8, 'Another agent', 'Mine and another agent');
  expect(result.current.race).toEqual({ first: 6, second: 7 });
  await wait(1500);
  expect(posts()).toHaveLength(1);
});

it('learns the stored body of a restored draft\'s base as its clash joins again', () => {
  const { result } = render({ baseVersion: 6, clash: { version: 6, parts: [FIRST] } });
  expect(result.current.stored).toBeNull();
  join(result, 6, 'Build', 'Mine', { clashes: [FIRST], restored: true });
  expect(result.current.stored).toEqual({ version: 6, body: 'Build' });
});

it('gives the next editor of the page the parents of the versions the last one saved', async () => {
  answers = [created(6)];
  const first = render();
  edit(first.result, 'Mine');
  await act(() => first.result.current.save());
  first.unmount();
  const second = render({ baseVersion: 6 });
  /* Build read version 5 and saved version 7 from it. The list still ends there. */
  expect(mergeBase([listed(7, 5), listed(5, null)], 6, listed(7, 5), second.result.current.now())).toBe(5);
});

it('records a landed save with its parent, or without one where the caller can\'t tell', async () => {
  recordLandedSave('pg_recorded', 6, 5);
  recordLandedSave('pg_recorded', 9);
  const { result } = render({ pageId: 'pg_recorded' });
  expect([...result.current.now().ownParents]).toEqual([[6, 5], [9, null]]);
  expect(await settledPageSaves('pg_recorded')).toBe(9);
});

it('closes one part of a clash and holds the save until the last one closes, a full pause after it', async () => {
  answers = [created(7)];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 6 });
  join(result, 6, 'Build', 'Mine', { clashes: [FIRST, SECOND] });
  act(() => result.current.closeClash(0));
  expect(result.current.clash).toEqual({ version: 6, parts: [SECOND] });
  await wait(1500);
  expect(posts()).toEqual([]);
  expect(storedDraft(6)).toMatchObject({ clash: { version: 6, parts: [SECOND] } });

  edit(result, 'Mine still');
  await wait(1000);
  act(() => result.current.closeClash(0));
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  await wait(1499);
  expect(posts()).toEqual([]);
  expect(storedDraft(6)).not.toHaveProperty('clash');
  await wait(1);
  expect(posts()).toEqual([{ base_version: 6, body_markdown: 'Mine still' }]);
});

it.each([
  ['a whole clash when no part is named', { version: 6, parts: [FIRST, SECOND] }, undefined],
  ['a damaged clash by its one button', 'damaged', 0],
] as const)('closes %s', async (_name, clash, part) => {
  answers = [created(7)];
  const { result } = render({ baseVersion: 6, clash, idleMs: 1500 });
  text = 'Mine';
  act(() => result.current.closeClash(part));
  expect(result.current.clash).toBeNull();
  await wait(1500);
  expect(posts()).toEqual([{ base_version: 6, body_markdown: 'Mine' }]);
});

it('leaves nothing to save when the last clash closes on the newer version\'s own text', () => {
  const { result } = render();
  join(result, 6, 'Build', 'Mine', { clashes: [FIRST] });
  text = 'Build';
  act(() => result.current.closeClash(0));
  expect(result.current.state).toEqual({ kind: 'clean' });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('keeps the draft and its clash when the user types back to the newer version\'s text while the clash is open', async () => {
  const { result } = render();
  join(result, 6, 'Build', 'Mine', { clashes: [FIRST] });
  edit(result, 'Build');
  expect(result.current.state).toEqual(CLASH_STATE);
  await wait(400);
  expect(storedDraft(6)).toMatchObject({ text: 'Build', clash: { version: 6, parts: [FIRST] } });
});

it('opens a stored version on Discard with no draft, no hold and nothing joined, and saves the next change on it', async () => {
  answers = [created(6), created(9)];
  let head = 5;
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  await act(() => result.current.save());
  join(result, 7, 'Build', 'Mine and Build', { clashes: [FIRST] });
  head = 8;
  text = 'One\r\nTwo';
  act(() => result.current.discard(8, '\uFEFFOne\r\nTwo'));
  expect(result.current.now()).toMatchObject({
    state: { kind: 'clean' }, baseVersion: 8, stored: { version: 8, body: '\uFEFFOne\r\nTwo' }, race: null, clash: null,
  });
  /* Version 9 is built on version 7, whose changes the discarded draft held. */
  expect(mergeBase([listed(9, 7), listed(8, 5), listed(7, 5), listed(5, null)], 8, listed(9, 7), result.current.now())).toBe(5);
  expect(draftKeys()).toEqual([]);
  await wait(1500);
  expect(posts()).toHaveLength(1);

  edit(result, 'One\r\nTwo\r\nThree');
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 8, body_markdown: '\uFEFFOne\r\nTwo\r\nThree' });
});

it('drops the stored draft of a restored one that clashes on Discard, though the user never touched it', () => {
  localStorage.setItem(KEY + '5', JSON.stringify({ v: 1, text: 'Restored', separator: '\n', bom: false, savedAt: 1 }));
  const { result } = render();
  join(result, 6, 'Build', 'Restored', { clashes: [FIRST], restored: true });
  act(() => result.current.discard(6, 'Build'));
  expect(draftKeys()).toEqual([]);
  expect(result.current.now()).toMatchObject({ state: { kind: 'clean' }, clash: null, baseVersion: 6 });
});

it('holds every save after Discard until the version that the user\'s save raced joins again', async () => {
  answers = [created(8)];
  text = 'Mine, and more';
  const { result } = render({ baseVersion: 7, race: 6, idleMs: 1500, getHeadVersion: () => 7 });
  text = 'Mine';
  act(() => result.current.discard(7, 'Mine'));
  expect(result.current.now()).toMatchObject({ race: { first: 6, second: 7 }, baseVersion: 7, stored: { version: 7, body: 'Mine' } });
  expect(storedDraft(7)).toMatchObject({ text: 'Mine', race: 6 });
  await act(() => result.current.save());
  expect(posts()).toEqual([]);
  join(result, 6, 'Build', 'Mine and Build');
  await wait(1500);
  expect(posts()).toEqual([{ base_version: 7, body_markdown: 'Mine and Build' }]);
});

/* The user's save made version 7 over Build's version 6. */
async function raced(): Promise<Rendered> {
  answers = [created(7, 6), created(8)];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  return result;
}

it.each<[string, () => Rendered | Promise<Rendered>]>([
  ['in this edit', async () => {
    const result = await raced();
    join(result, 6, 'Build', 'Mine and Build');
    expect(storedDraft(7)).toMatchObject({ joinedRace: 6 });
    return result;
  }],
  ['with a clash', () => {
    const { result } = render({ baseVersion: 7, race: 6 });
    join(result, 6, 'Build', 'Mine', { clashes: [FIRST] });
    expect(storedDraft(7)).toMatchObject({ joinedRace: 6, clash: { version: 6 } });
    return result;
  }],
  ['in the edit that left the draft', () => render({ baseVersion: 7, joinedRace: 6, isRestored: true }).result],
  ['after the closing save of the edit before, which the page lists later', async () => {
    answers = ['hold'];
    const first = render();
    edit(first.result, 'Mine');
    first.unmount();
    const { result } = render({ isRestored: true });
    await act(async () => { held[0](created(7, 6)); });
    join(result, 6, 'Build', 'Mine and Build', { restored: true });
    act(() => { expect(result.current.takeLost(7, 'Mine')).toBe(true); });
    return result;
  }],
])('joins a raced version again after Discard when it joined %s and no save holds it', async (_name, open) => {
  const result = await open();
  text = 'Mine';
  act(() => result.current.discard(7, 'Mine'));
  expect(result.current.now()).toMatchObject({ race: { first: 6, second: 7 }, clash: null, baseVersion: 7 });
  expect(storedDraft(7)).toMatchObject({ text: 'Mine', race: 6 });
  expect(storedDraft(7)).not.toHaveProperty('joinedRace');
});

it.each<[string, () => Promise<Rendered>]>([
  ['a save holds it', async () => {
    const result = await raced();
    join(result, 6, 'Build', 'Mine and Build');
    await act(() => result.current.save());
    return result;
  }],
  ['a save of the restored draft holds it', async () => {
    answers = [created(8)];
    const { result } = render({ baseVersion: 7, race: 6, isRestored: true });
    join(result, 6, 'Build', 'Mine and Build', { restored: true });
    edit(result, 'Mine and Build');
    await act(() => result.current.save());
    return result;
  }],
  ['it left nothing to save', async () => {
    const result = await raced();
    join(result, 6, 'Build', 'Mine');
    return result;
  }],
  ['the user took its words out again', async () => {
    const result = await raced();
    join(result, 6, 'Build', 'Mine and Build');
    edit(result, 'Mine');
    return result;
  }],
  ['the closing save of the edit before holds it', async () => {
    answers = ['hold'];
    const first = render({ baseVersion: 7, race: 6 });
    join(first.result, 6, 'Build', 'Mine and Build');
    first.unmount();
    const { result } = render({ baseVersion: 7, joinedRace: 6, isRestored: true });
    await act(async () => { held[0](created(8)); });
    return result;
  }],
])('leaves a raced version alone on Discard once %s', async (_name, open) => {
  const result = await open();
  edit(result, 'Something else');
  const { baseVersion } = result.current;
  await wait(400);
  expect(storedDraft(baseVersion)).toMatchObject({ text: 'Something else' });
  expect(storedDraft(baseVersion)).not.toHaveProperty('joinedRace');
  text = 'Page';
  act(() => result.current.discard(baseVersion, 'Page'));
  expect(result.current.race).toBeNull();
});

it('joins a version from the lost save it was built on', async () => {
  answers = [created(8, 7)];
  text = 'Mine';
  const { result } = render({ isRestored: true });
  edit(result, 'Mine, and more');
  await act(() => result.current.save());
  act(() => { expect(result.current.takeLost(6, 'Mine')).toBe(true); });
  const versions = [listed(8, 5), listed(7, 6), listed(6, 5), listed(5, null)];
  expect(result.current.race).toEqual({ first: 7, second: 8 });
  expect(mergeBase(versions, 8, listed(7, 6), result.current.now())).toBe(6);
});

it('never sends a discarded lost post again, and saves the opened text over it when it landed after all', async () => {
  answers = [new TypeError('No answer'), created(7)];
  const { result } = render({ baseBody: 'Page', idleMs: 1500 });
  edit(result, 'Mine');
  await act(() => result.current.save());
  text = 'Page';
  act(() => result.current.discard(5, 'Page'));
  expect(result.current.state).toEqual({ kind: 'clean' });
  await wait(1500);
  expect(posts()).toHaveLength(1);

  act(() => { expect(result.current.takeLost(6, 'Mine')).toBe(true); });
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 6, body_markdown: 'Page' });
});

it('sends only the next change after Discard, never the discarded text of a lost post', async () => {
  answers = [new TypeError('No answer'), created(6)];
  const { result } = render({ baseBody: 'Page', idleMs: 1500 });
  edit(result, 'Mine');
  await act(() => result.current.save());
  act(() => result.current.discard(5, 'Page'));
  edit(result, 'Page and more');
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 5, body_markdown: 'Page and more' });
});

it('says nothing of a discarded post that gets no answer', async () => {
  answers = ['hold'];
  const { result } = render({ baseBody: 'Page' });
  edit(result, 'Mine');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  act(() => result.current.discard(5, 'Page'));
  await act(async () => {
    held[0](new TypeError('No answer'));
    await saving;
  });
  expect(result.current.state).toEqual({ kind: 'clean' });
  expect(result.current.now().lost).toMatchObject([{ save: { base_version: 5, body_markdown: 'Mine' } }]);
});

it('saves the text again by itself when a discarded post lands late', async () => {
  answers = ['hold', created(7)];
  const { result } = render({ baseBody: 'Page', idleMs: 1500 });
  edit(result, 'Mine');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  text = 'Page';
  act(() => result.current.discard(5, 'Page'));
  await act(async () => {
    held[0](created(6));
    await saving;
  });
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 6, body_markdown: 'Page' });
});

it('takes a lost post that a newer version was built on, so that version joins from the window\'s own save', async () => {
  /* The lost post made version 6, and Build saved version 7 on top of it. */
  answers = [new DOMException('The operation timed out.', 'TimeoutError'), created(8)];
  let head = 5;
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  await wait(1500);
  edit(result, 'Mine, longer');
  head = 7;
  const versions = [listed(7, 6), listed(6, 5), listed(5, null)];
  expect(result.current.now().lost.map(({ save }) => save.base_version)).toEqual([5]);
  act(() => { expect(result.current.takeLost(6, 'Mine')).toBe(true); });
  expect(result.current.now().lost).toEqual([]);
  expect(mergeBase(versions, result.current.baseVersion, versions[0], result.current.now())).toBe(6);
  join(result, 7, 'Mine and Build', 'Mine, longer and Build');
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Mine, longer and Build' });
  expect([...result.current.ownVersions]).toEqual([6, 8]);
});

it('still takes a lost post that landed after another version joined, and starts the pause for the text typed since', async () => {
  answers = [new TypeError('No answer'), created(8)];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 5 });
  edit(result, 'Mine');
  await act(() => result.current.save());
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'unreachable' });
  join(result, 6, 'Build', 'Mine and Build', { clashes: [FIRST] });
  /* The join ended the lost post's failure too, so the draft is only unsaved. */
  act(() => result.current.closeClash());
  expect(result.current.state).toEqual({ kind: 'unsaved' });
  act(() => { expect(result.current.takeLost(7, 'Mine')).toBe(true); });
  expect(result.current.now()).toMatchObject({ baseVersion: 7, race: null, state: { kind: 'unsaved' } });
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'Mine and Build' });
});

it('keeps a later lost post to send again when a version shows that an earlier one landed', async () => {
  answers = [new TypeError('No answer'), new TypeError('No answer'), created(8)];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  join(result, 6, 'Build', 'Mine and Build');
  await act(() => result.current.save());
  act(() => { expect(result.current.takeLost(7, 'Mine')).toBe(true); });
  expect(result.current.state).toEqual({ kind: 'failed', reason: 'unreachable' });
  await act(() => result.current.retry());
  expect(sent()[2]).toEqual(sent()[1]);
  expect(result.current.state).toEqual({ kind: 'saved', version: 8 });
});

it.each<[string, number, PageSaveNow['race']]>([
  ['nothing when that one replaced its own base', 6, null],
  ['the version that one replaced', 7, { first: 6, second: 8 }],
])('races, once the version a save replaced turns out to be a lost post, %s', async (_name, lost, race) => {
  answers = [created(lost + 1, lost)];
  text = 'Mine';
  const { result } = render({ isRestored: true });
  edit(result, 'Mine, longer');
  await act(() => result.current.save());
  expect(result.current.race).toEqual({ first: lost, second: lost + 1 });
  act(() => { expect(result.current.takeLost(lost, 'Mine')).toBe(true); });
  expect(result.current.now()).toMatchObject({ state: { kind: 'saved', version: lost + 1 }, baseVersion: lost + 1, race });
});

it('races nothing once the version a save replaced turns out to be a lost post over another save of its own', async () => {
  answers = [created(6), created(8, 7)];
  text = 'Mine';
  const { result } = render({ isRestored: true });
  edit(result, 'Mine, longer');
  await act(() => result.current.save());
  edit(result, 'Mine, longer still');
  await act(() => result.current.save());
  expect(result.current.race).toEqual({ first: 7, second: 8 });
  act(() => { expect(result.current.takeLost(7, 'Mine')).toBe(true); });
  expect(result.current.now()).toMatchObject({ state: { kind: 'saved', version: 8 }, baseVersion: 8, race: null });
});

it('keeps the newest save as the last one when a lost post turns out to be an older version', async () => {
  answers = [new TypeError('No answer'), created(8)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Mine');
  await act(() => result.current.save());
  join(result, 6, 'Build', 'Mine and Build');
  await act(() => result.current.save());
  act(() => { expect(result.current.takeLost(7, 'Mine')).toBe(true); });
  expect(result.current.now()).toMatchObject({ state: { kind: 'saved', version: 8 }, baseVersion: 8, race: null });
  await wait(1500);
  expect(posts()).toHaveLength(2);
});

it('sends the joined text next when a version joins while a lost post is sent again without an answer', async () => {
  answers = [new TypeError('No answer'), 'hold', created(7)];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  let retried!: Promise<SaveOutcome>;
  act(() => { retried = result.current.retry(); });
  join(result, 6, 'Build', 'Mine and Build');
  await act(async () => {
    held[0](new TypeError('No answer'));
    await retried;
  });
  expect(posts()[2]).toEqual({ base_version: 6, body_markdown: 'Mine and Build' });
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
});

it('starts a pause for the text typed since a lost post, once a version shows that it landed', async () => {
  answers = [new TypeError('No answer'), created(7)];
  let head = 5;
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  await wait(1500);
  edit(result, 'Mine, longer');
  /* The page shows the lost save as a version the window doesn't know as its own. */
  head = 6;
  await wait(1500);
  expect(posts()).toHaveLength(1);
  act(() => { expect(result.current.takeLost(6, 'Mine')).toBe(true); });
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 6, body_markdown: 'Mine, longer' });
});

it('takes no version from before a lost post for it, nor any while a post is on its way', async () => {
  answers = [new TypeError('No answer'), 'hold'];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  /* The user had restored the same text as version 4. */
  act(() => { expect(result.current.takeLost(4, 'Mine')).toBe(false); });
  act(() => { void result.current.retry(); });
  act(() => { expect(result.current.takeLost(6, 'Mine')).toBe(false); });
  await act(async () => { held[0](created(6)); });
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
});

it('closes the clash when the page\'s newest version turns out to hold the draft\'s text', () => {
  const { result } = render();
  join(result, 6, 'Build', 'Mine', { clashes: [FIRST] });
  act(() => result.current.takeLanded(7, 'Mine'));
  expect(result.current.now()).toMatchObject({ clash: null, state: { kind: 'saved', version: 7 } });
  expect(readPageDraft(PAGE)).toBeNull();
});

it('posts the text typed while Cmd-S sent a lost save again, without another pause', async () => {
  answers = [new TypeError('No answer'), 'hold', created(7)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'A');
  await act(() => result.current.save());
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  edit(result, 'AB');
  await act(async () => {
    held[0](created(6));
    await saving;
  });
  expect(posts()[2]).toEqual({ base_version: 6, body_markdown: 'AB' });
});

it('sends a lost save again one post at a time when the pause and Cmd-S both waited for it', async () => {
  answers = ['hold', 'hold', 'hold'];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => 5 });
  edit(result, 'Draft');
  act(() => { void result.current.save(); });
  edit(result, 'Draft!');
  edit(result, 'Draft');
  await wait(1500);
  act(() => { void result.current.save(); });
  await act(async () => { held[0](new TypeError('Failed to fetch')); });
  expect(posts()).toHaveLength(2);
  await act(async () => { held[1](Response.json({ detail: { error: 'store_busy' } }, { status: 503 })); });
  await act(async () => { held[2](created(6)); });
  expect(new Set(saveIds()).size).toBe(1);
  expect(readPageDraft(PAGE)).toBeNull();
  expect(result.current.state).toEqual({ kind: 'saved', version: 6 });
});

it('sends text whose pause ended behind a slow post as soon as that post lands', async () => {
  answers = ['hold', created(7)];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'A');
  await wait(1500);
  edit(result, 'AB');
  await wait(1500);
  expect(posts()).toHaveLength(1);
  await act(async () => { held[0](created(6)); });
  expect(posts()[1]).toEqual({ base_version: 6, body_markdown: 'AB' });
});

it('posts once when Cmd-S comes while a pause already waits behind a post', async () => {
  answers = ['hold', 'hold'];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'A');
  await wait(1500);
  edit(result, 'AB');
  await wait(1500);
  act(() => { void result.current.save(); });
  await act(async () => { held[0](created(6)); });
  expect(posts()).toHaveLength(2);
  await act(async () => { held[1](created(7)); });
  expect(posts()).toHaveLength(2);
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
});

it('posts text the sidecar refuses only once when the editor closes while its pause waits behind a post', async () => {
  answers = ['hold', Response.json({ detail: { error: 'page_file_read_only' } }, { status: 409 })];
  const { result, unmount } = render({ idleMs: 1500 });
  edit(result, 'A');
  await wait(1500);
  edit(result, 'AB');
  await wait(1500);
  unmount();
  await act(async () => { held[0](created(6)); });
  await wait(1500);
  expect(posts()).toHaveLength(2);
});

it.each<[string, Answer]>([
  ['a post is on its way', 'hold'],
  ['a post got no answer', new TypeError('No answer')],
])('keeps the draft of text typed back to its base while %s, since that post may still move the base', async (_name, answer) => {
  answers = [answer];
  const { result } = render({ baseBody: 'Page' });
  edit(result, 'Mine');
  act(() => { void result.current.save(); });
  await wait(0);
  edit(result, 'Page');
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 5, text: 'Page' });
  if (answer === 'hold') await act(async () => { held[0](created(6)); });
  answers = answer === 'hold' ? [created(7)] : [created(6), created(7)];
  await act(() => result.current.close());
  expect(posts().at(-1)).toEqual({ base_version: 6, body_markdown: 'Page' });
});

it('counts the text as saved when an older post of the same text lands late as the newest version', async () => {
  answers = ['hold'];
  const { result } = render({ idleMs: 1500 });
  edit(result, 'Draft');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  edit(result, 'Draft!');
  edit(result, 'Draft');
  act(() => result.current.takeLanded(6, 'Draft'));
  await act(async () => {
    held[0](created(7, 6));
    await saving;
  });
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
  expect(readPageDraft(PAGE)).toBeNull();
  await wait(1500);
  expect(posts()).toHaveLength(1);
});

it('waits for the save on its way and the one queued behind it', async () => {
  answers = ['hold', 'hold'];
  const { result } = render();
  await result.current.posted();
  edit(result, 'One');
  act(() => { void result.current.save(); });
  const posted = vi.fn();
  void result.current.posted().then(posted);
  edit(result, 'One two');
  act(() => { void result.current.save(); });
  await act(async () => { held[0](created(6)); });
  expect(posted).not.toHaveBeenCalled();
  await act(async () => { held[1](created(7)); });
  expect(posted).toHaveBeenCalled();
  expect(result.current.now().baseVersion).toBe(7);
});

it('saves a draft that waited behind the save of the page\'s last editor once that save lands', async () => {
  answers = ['hold', created(7, 6)];
  const first = render();
  edit(first.result, 'Mine');
  first.unmount();
  const second = render({ idleMs: 1500, getHeadVersion: () => 6 });
  edit(second.result, 'Mine, and more');
  await wait(1500);
  expect(posts()).toHaveLength(1);
  await act(async () => { held[0](created(6)); });
  await wait(1500);
  expect(posts()[1]).toEqual({ base_version: 6, body_markdown: 'Mine, and more' });
});
