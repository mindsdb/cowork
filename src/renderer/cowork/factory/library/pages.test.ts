import { beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import {
  deleteArchivedPage, LibraryHttpError, listPages, listPagesWithTrash, listWorkItemPages, moveToTrash, refusedFileState, restoreFile, restoreFromTrash,
  restoreVersion,
} from './pages';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: '/api/v1' }));

const page = '/api/v1/factory/library/pages/page%2F1';
const signal = new AbortController().signal;
/* A restore's id, as the window sends it. */
const RESTORE_ID = '6f1c2a4e-3b5d-4c7e-8f90-1a2b3c4d5e6f';

beforeEach(() => vi.mocked(authFetch).mockReset());

/* The method and path of each request, and the body it carried. */
function sent() {
  return vi.mocked(authFetch).mock.calls.map(([url, init]) => ({
    method: init?.method ?? 'GET', url: String(url), body: init?.body ?? null,
  }));
}

/* A 409 as Delete, Restore file and the version restore send it. */
const conflict = (error: string) => Response.json({ detail: { error } }, { status: 409 });

it.each([
  ['moveToTrash', moveToTrash, 'DELETE', page],
  ['restoreFromTrash', restoreFromTrash, 'POST', page + '/restore'],
  ['deleteArchivedPage', deleteArchivedPage, 'POST', page + '/delete'],
] as const)('%s sends %s %s with no body', async (_name, request, method, url) => {
  vi.mocked(authFetch).mockResolvedValue(new Response(null, { status: 204 }));
  await request('page/1');
  expect(sent()).toEqual([{ method, url, body: null }]);
});

it('sends Restore file unconfirmed unless the caller says the user confirmed', async () => {
  vi.mocked(authFetch).mockImplementation(async () => new Response(null, { status: 204 }));
  await restoreFile('page/1');
  await restoreFile('page/1', { confirmed: true });
  expect(sent()).toEqual([
    { method: 'POST', url: page + '/file', body: '{"confirmed":false}' },
    { method: 'POST', url: page + '/file', body: '{"confirmed":true}' },
  ]);
  for (const [, init] of vi.mocked(authFetch).mock.calls) {
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
  }
});

it.each([
  ['file_changed'],
  ['file_state_changed'],
] as const)('reads a 409 %s from Restore file as its own result', async code => {
  vi.mocked(authFetch).mockResolvedValue(conflict(code));
  await expect(restoreFile('page/1')).resolves.toBe(code);
  vi.mocked(authFetch).mockResolvedValue(new Response(null, { status: 204 }));
  await expect(restoreFile('page/1')).resolves.toBe('written');
});

it.each([
  ['a 409 with another error', () => conflict('page_file_unwritable'), 409, 'page_file_unwritable'],
  ['a 409 with no JSON body', () => new Response('conflict', { status: 409 }), 409, null],
  ['a 409 whose detail is a string', () => Response.json({ detail: 'file_changed' }, { status: 409 }), 409, null],
  ['a 404', () => new Response(null, { status: 404 }), 404, null],
  ['a 500', () => new Response(null, { status: 500 }), 500, null],
])('throws LibraryHttpError for %s from Restore file', async (_name, answer, status, code) => {
  vi.mocked(authFetch).mockResolvedValue(answer());
  const error = await restoreFile('page/1').catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(LibraryHttpError);
  expect(error).toMatchObject({ status, code });
});

it('reads the code of Delete’s 409 from its detail, as the sidecar sends it', async () => {
  vi.mocked(authFetch).mockResolvedValue(conflict('kind_not_deletable'));
  const error = await moveToTrash('page/1').catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(LibraryHttpError);
  expect(error).toMatchObject({ status: 409, code: 'kind_not_deletable' });
});

it.each([
  ['moveToTrash', moveToTrash, 403],
  ['restoreFromTrash', restoreFromTrash, 404],
  ['deleteArchivedPage', deleteArchivedPage, 404],
] as const)('%s throws LibraryHttpError with no code for a %s', async (_name, request, status) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'window_proof_required' }, { status }));
  const error = await request('page/1').catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(LibraryHttpError);
  expect(error).toMatchObject({ status, code: null });
});

it('reads Delete for good\'s refusal of a listed page as a 409 that names not_archived', async () => {
  vi.mocked(authFetch).mockResolvedValue(conflict('not_archived'));
  const error = await deleteArchivedPage('page/1').catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(LibraryHttpError);
  expect(error).toMatchObject({ status: 409, code: 'not_archived' });
});

it.each([
  ['page_file_unreadable', 'unreadable'],
  ['page_file_not_text', 'not_text'],
  ['page_file_too_large', 'too_large'],
  ['page_file_link', 'link'],
] as const)('names the file state of a version restore refused with %s', async (code, state) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: { error: code, limit: 2 } }, { status: 409 }));
  const error = await restoreVersion('page/1', 2, 4, RESTORE_ID).catch((thrown: unknown) => thrown);
  expect(refusedFileState(error)).toBe(state);
});

it('names no file state for any other failed version restore', async () => {
  for (const answer of [
    conflict('constructor'), Response.json({}, { status: 422 }),
    Response.json({ detail: { error: 'page_file_not_text' } }, { status: 403 }),
  ]) {
    vi.mocked(authFetch).mockResolvedValueOnce(answer);
    expect(refusedFileState(await restoreVersion('page/1', 2, 4, RESTORE_ID).catch((thrown: unknown) => thrown))).toBeNull();
  }
  expect(refusedFileState(new Error('offline'))).toBeNull();
});

it('reads reminders, Trash and watcher status together for the Library list', async () => {
  const waiting = { page_id: 'waiting', project_id: 'project-1', kind: 'findings', remind_later: { until: '2030-04-07T09:00:00Z' } };
  const stopped = { entries: 10_001, largest_folder: 'findings' };
  vi.mocked(authFetch).mockImplementation(async url => {
    const includeReminded = new URL(String(url), 'http://x').searchParams.has('include_reminded');
    return Response.json({ pages: includeReminded ? [waiting] : [], watcher_stopped: stopped });
  });
  await expect(listPagesWithTrash('project-1', signal)).resolves.toEqual({ pages: [waiting], watcher_stopped: stopped });
  await listPages('project-1', signal);
  await listPages('project-1', signal, 'plan', { kind_tab: 'all', unread_only: true, work_item_id: null });
  const [withTrash, ...listed] = sent().map(({ method, url }) => ({ method, params: new URL(url, 'http://x').searchParams }));
  expect(withTrash.method).toBe('GET');
  expect(Object.fromEntries(withTrash.params)).toEqual({ project_id: 'project-1', include_trashed: 'true', include_reminded: 'true' });
  expect(listed).toHaveLength(2);
  for (const { method, params } of listed) {
    expect(method).toBe('GET');
    expect(params.get('project_id')).toBe('project-1');
    expect(params.has('include_trashed')).toBe(false);
    expect(params.has('include_reminded')).toBe(false);
  }
});

it("lists a work item's pages by its id, with no search words, and keeps only that work item's pages", async () => {
  const mine = { page_id: 'mine', project_id: 'project-1', kind: 'findings', work_item_id: 'item-1' };
  const other = { page_id: 'other', project_id: 'project-1', kind: 'findings', work_item_id: 'item-2' };
  vi.mocked(authFetch).mockResolvedValue(Response.json({ pages: [mine, other] }));
  await expect(listWorkItemPages('project-1', 'item-1', signal)).resolves.toEqual([mine]);
  const [{ method, url }] = sent();
  expect(method).toBe('GET');
  expect(Object.fromEntries(new URL(url, 'http://x').searchParams)).toEqual({ project_id: 'project-1', work_item_id: 'item-1' });
});
