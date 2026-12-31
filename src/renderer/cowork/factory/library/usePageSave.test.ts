import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { LIBRARY_MAX_BODY_BYTES } from '../../../../shared/factory-contract';
import {
  __resetOrganizationCacheIdentityForTests, requireWebOrganizationCacheIdentity,
} from '../../lib/organizationCacheIdentity';
import { clearPageDraft, flushPageDrafts, forgetPageDrafts, readPageDraft } from './pageDraft';
import type { PageSave } from './pages';
import { threeWayMerge } from './threeWayMerge';
import {
  settledPageSaves, usePageSave, type SaveOutcome, type UsePageSave, type UsePageSaveOptions,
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
    pageId: PAGE, baseVersion: 5, separator: '\n', bom: false, getText: () => text, ...options,
  }));
}

function edit(result: Rendered, next: string) {
  text = next;
  act(() => result.current.noteChange());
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

it('resumes automatic saves after Merge and keeps an explicit Cmd-S available for a conflict', async () => {
  let head = 6;
  answers = [created(7), created(9, 8)];
  const { result } = render({ idleMs: 1500, getHeadVersion: () => head });
  edit(result, 'Mine');
  await wait(1500);
  expect(posts()).toEqual([]);
  text = 'Merged';
  act(() => {
    result.current.rebase(6, 'Build');
    result.current.noteChange();
  });
  await wait(1500);
  expect(posts()).toEqual([{ base_version: 6, body_markdown: 'Merged' }]);
  edit(result, 'More');
  head = 8;
  await act(() => result.current.save());
  expect(result.current.race).toEqual({ first: 8, second: 9 });
  expect(posts()[1]).toEqual({ base_version: 7, body_markdown: 'More' });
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

it('names the race a 201 reports in concurrent_with until the page clears it', async () => {
  answers = [created(7, 6)];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());
  expect(result.current.race).toEqual({ first: 6, second: 7 });
  expect(result.current.state).toEqual({ kind: 'saved', version: 7 });
  act(() => result.current.clearRace());
  expect(result.current.race).toBeNull();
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
  edit(result, 'Merged text');
  act(() => result.current.rebase(7));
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
  edit(result, 'Signed plan and draft');
  act(() => result.current.rebase(6));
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
  act(() => result.current.rebase(8, 'The plan'));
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
  text = merged;
  act(() => result.current.rebase(6, 'Build\'s version', { separator: '\n', bom: false }));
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
  text = 'Build\nBase\nMine';
  act(() => result.current.rebase(6, 'Build\nBase\n', { separator: '\n', bom: false }));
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
  act(() => result.current.rebase(6, 'Build\'s version'));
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

it('keeps the User story’s merge base when Retry finds that a lost save landed on an older version', async () => {
  /* The lost save made version 6, and Build saved version 7 on top of it. */
  answers = [new DOMException('The operation timed out.', 'TimeoutError'), created(6), created(8)];
  const { result } = render();
  edit(result, 'Mine');
  await act(() => result.current.save());

  edit(result, 'Mine, merged with Build');
  act(() => result.current.rebase(7));
  await act(() => result.current.retry());
  expect(posts()).toEqual([
    { base_version: 5, body_markdown: 'Mine' },
    { base_version: 5, body_markdown: 'Mine' },
    { base_version: 7, body_markdown: 'Mine, merged with Build' },
  ]);
  expect(result.current.baseVersion).toBe(8);
  expect([...result.current.ownVersions]).toEqual([6, 8]);
  expect(result.current.race).toBeNull();
  expect(result.current.state).toEqual({ kind: 'saved', version: 8 });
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
    result.current.rebase(head, landed ? text : 'Title\n\nBuild');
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
    result.current.rebase(head, 'Build');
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
    result.current.rebase(head, theirs);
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
  act(() => result.current.rebase(6, 'Build'));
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
  edit(result, 'Mine, merged with Build');
  act(() => result.current.rebase(7));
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

it('leaves the draft of an editor reopened while the last one\'s save was on its way, and counts that save as the window\'s own', async () => {
  answers = ['hold', created(7, 6)];
  const first = render();
  edit(first.result, 'Typed first');
  first.unmount();
  expect(posts()).toEqual([{ base_version: 5, body_markdown: 'Typed first' }]);

  /* The reopened editor restored the draft the closing save carried. */
  const second = render();
  edit(second.result, 'Typed first, then more');
  await act(async () => { held[0](created(6)); });
  await vi.waitFor(() => expect([...second.result.current.ownVersions]).toEqual([6]));
  expect(readPageDraft(PAGE)).toMatchObject({ baseVersion: 5, text: 'Typed first, then more' });
  expect(second.result.current.state).toEqual({ kind: 'unsaved' });

  await act(() => second.result.current.save());
  expect(posts()[1]).toEqual({ base_version: 5, body_markdown: 'Typed first, then more' });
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
  act(() => result.current.rebase(6, 'Before, and Build\'s line'));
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

it('brings back neither the race nor the last save of a landed save when its answer comes after the page moved on', async () => {
  answers = ['hold'];
  const { result } = render();
  edit(result, 'Draft');
  let saving!: Promise<SaveOutcome>;
  act(() => { saving = result.current.save(); });
  /* Build saved version 6 before the save landed as version 7. */
  act(() => result.current.takeLanded(7, 'Draft'));
  expect(result.current.race).toEqual({ first: 6, second: 7 });
  act(() => result.current.clearRace());
  /* The page then takes in version 8, which Build saved. */
  text = 'Build';
  act(() => result.current.rebase(8, 'Build'));
  await act(async () => {
    held[0](created(7, 6));
    await saving;
  });
  expect(result.current.race).toBeNull();
  expect(result.current.state).toEqual({ kind: 'clean' });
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
