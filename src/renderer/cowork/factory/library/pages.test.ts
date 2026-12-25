import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import {
  deleteArchivedPage, firstReadRefusal, folderOfPath, isFolderTreePage, LibraryHttpError, listPagesWithTrash, listWorkItemPages,
  moveToTrash, readFolderLevel, readPage, readRelativeLinkPage, refusedFileState, restoreFile, restoreFromTrash, restoreVersion,
  uploadPageImage, uploadProjectImage, type FolderLevel, type PageSummary,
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
] as const)('%s sends %s %s with no body', async (_name, request, method, url) => {
  vi.mocked(authFetch).mockResolvedValue(new Response(null, { status: 204 }));
  await request('page/1');
  expect(sent()).toEqual([{ method, url, body: null }]);
});

it('sends Delete for good with what its dialog said about the page\'s file', async () => {
  vi.mocked(authFetch).mockImplementation(async () => new Response(null, { status: 204 }));
  await deleteArchivedPage('page/1', { keep_file: true });
  await deleteArchivedPage('page/1', { keep_file: false });
  expect(sent()).toEqual([
    { method: 'POST', url: page + '/delete', body: '{"keep_file":true}' },
    { method: 'POST', url: page + '/delete', body: '{"keep_file":false}' },
  ]);
  for (const [, init] of vi.mocked(authFetch).mock.calls) {
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
  }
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
  ['deleteArchivedPage', (pageId: string) => deleteArchivedPage(pageId, { keep_file: false }), 404],
] as const)('%s throws LibraryHttpError with no code for a %s', async (_name, request, status) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'window_proof_required' }, { status }));
  const error = await request('page/1').catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(LibraryHttpError);
  expect(error).toMatchObject({ status, code: null });
});

it.each([
  ['a listed page', 'not_archived'],
  ['a delete told to remove a file the sidecar keeps', 'page_file_kept'],
])('reads Delete for good\'s refusal of %s as a 409 that names %s', async (_case, code) => {
  vi.mocked(authFetch).mockResolvedValue(conflict(code));
  const error = await deleteArchivedPage('page/1', { keep_file: false }).catch((thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(LibraryHttpError);
  expect(error).toMatchObject({ status: 409, code });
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

it.each([
  ['page_file_missing', 409, 'missing'],
  ['page_file_not_text', 409, 'not_text'],
  ['page_file_link', 409, 'link'],
  ['store_busy', 503, null],
  ['disk_full', 507, null],
  ['page_file_missing', 403, null],
  ['page_file_read_only', 409, null],
] as const)('names why the sidecar refused a first read with %s (%i)', async (code, status, refusal) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: { error: code } }, { status }));
  expect(firstReadRefusal(await readPage('page/1', new AbortController().signal).catch((thrown: unknown) => thrown))).toBe(refusal);
});

it('reads reminders, archived pages and watcher status together for the Library list, without the folder group\'s pages', async () => {
  const waiting = { page_id: 'waiting', project_id: 'project-1', kind: 'findings', remind_later: { until: '2030-04-07T09:00:00Z' } };
  const stopped = { entries: 10_001, largest_folder: 'findings' };
  vi.mocked(authFetch).mockImplementation(async url => {
    const includeReminded = new URL(String(url), 'http://x').searchParams.has('include_reminded');
    return Response.json({ pages: includeReminded ? [waiting] : [], watcher_stopped: stopped });
  });
  await expect(listPagesWithTrash('project-1', signal)).resolves.toEqual({ pages: [waiting], watcher_stopped: stopped });
  const [withTrash] = sent().map(({ method, url }) => ({ method, params: new URL(url, 'http://x').searchParams }));
  expect(withTrash.method).toBe('GET');
  expect(Object.fromEntries(withTrash.params)).toEqual({
    project_id: 'project-1', include_trashed: 'true', include_reminded: 'true', folder_tree: 'true',
  });
});

it('reads one level of the Library folder with its part\'s size and cursor, and keeps only the project\'s Library pages', async () => {
  const level: FolderLevel = {
    dir: 'reports', folder_name: 'notes', total: 3, unread: 1, images: 2, away: false,
    folders: [{ name: '2026', path: 'reports/2026', total: 1, unread: 0, images: 1 }],
    pages: [
      { page_id: 'mine', project_id: 'project-1', kind: 'source', path: 'reports/one.md' },
      { page_id: 'other', project_id: 'project-2', kind: 'source', path: 'reports/two.md' },
      { page_id: 'odd', project_id: 'project-1', kind: 'not-a-kind', path: 'reports/three.md' },
    ] as PageSummary[],
    next: 'cursor-2',
  };
  vi.mocked(authFetch).mockImplementation(async () => Response.json(level));
  const read = await readFolderLevel('project-1', 'reports', 'source', { limit: 400, after: 'cursor-1' }, signal);
  expect(read).toEqual({ ...level, pages: [level.pages[0]] });
  const [{ method, url }] = sent();
  expect(method).toBe('GET');
  expect(new URL(url, 'http://x').pathname).toBe('/api/v1/factory/library/folder-tree');
  expect(Object.fromEntries(new URL(url, 'http://x').searchParams)).toEqual({
    project_id: 'project-1', dir: 'reports', kind: 'source', limit: '400', after: 'cursor-1',
  });
});

it('reads a level\'s images, and drops a page of the other kind', async () => {
  const image = { page_id: 'shot', project_id: 'project-1', kind: 'image', path: 'shots/a.png' };
  const note = { page_id: 'note', project_id: 'project-1', kind: 'source', path: 'shots/a.md' };
  vi.mocked(authFetch).mockImplementation(async () => Response.json({ pages: [image, note] }));
  const read = await readFolderLevel('project-1', 'shots', 'image', {}, signal);
  expect(read.pages).toEqual([image]);
  expect(new URL(sent()[0].url, 'http://x').searchParams.get('kind')).toBe('image');
});

it('reads a level\'s refusal as a LibraryHttpError', async () => {
  vi.mocked(authFetch).mockImplementation(async () => Response.json({ detail: { error: 'invalid_dir' } }, { status: 422 }));
  await expect(readFolderLevel('project-1', '../up', 'source', {}, signal)).rejects.toBeInstanceOf(LibraryHttpError);
});

it.each([
  ['a listed Source from the folder', {}, true],
  ['a listed image from the folder', { kind: 'image' }, true],
  ['one a work item holds', { work_item_id: 'wi-1' }, false],
  ['one that waits for a reminder', { remind_later: { until: '2030-01-01T00:00:00Z' } }, false],
  ['an archived image', { kind: 'image', trashed_at: '2026-01-01T00:00:00Z' }, false],
  ['an archived one', { trashed_at: '2026-01-01T00:00:00Z' }, false],
  ['a Source Cowork made', { file_origin: 'cowork' }, false],
  ['a project note from the folder', { kind: 'readme' }, false],
] as const)('shows %s in the folder group: %s', (_case, changes, shown) => {
  const page = { kind: 'source', file_origin: 'folder', work_item_id: null, remind_later: null, trashed_at: null, ...changes };
  expect(isFolderTreePage(page as Parameters<typeof isFolderTreePage>[0])).toBe(shown);
});

it('names the folder that holds a path, the Library folder\'s root for a file at its top', () => {
  expect(folderOfPath('reports/2026/three.md')).toBe('reports/2026');
  expect(folderOfPath('top.md')).toBe('');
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

/* Answers the project's list with `pages` and a page's read with its row, as
   the sidecar does; any other read is a 404. */
function library(pages: { page_id: string; project_id: string; kind: string; path: string }[]) {
  vi.mocked(authFetch).mockImplementation(async url => {
    const { pathname } = new URL(String(url), 'http://x');
    if (pathname.endsWith('/pages')) return Response.json({ pages, watcher_stopped: null });
    const page = pages.find(row => pathname.endsWith('/pages/' + row.page_id));
    return page ? Response.json({ ...page, version: 1, body_markdown: '' }) : new Response(null, { status: 404 });
  });
}

/* The requests' paths, without the API's base. */
const paths = () => sent().map(({ url }) => new URL(url, 'http://x').pathname.replace('/api/v1/factory/library', ''));

/* A file the listing found in the project's own Library folder names no page
   id, so a link finds its page by path in the project's list: the page at
   exactly that path first, then the one page whose path matches it under the
   sidecar's path_key. Two pages that match only that way leave the link
   without a page. */
it.each([
  ['the page at exactly the link\'s path over one in another case', ['notes/Plan.md', 'notes/plan.md'], 'notes/plan.md', 'pg_1'],
  ['the one page whose path differs from the link\'s only in case', ['notes/Plan.md', 'notes/other.md'], 'notes/plan.md', 'pg_0'],
  ['no page when two pages differ from the link\'s path only in case', ['notes/Plan.md', 'notes/PLAN.md'], 'notes/plan.md', null],
  ['no page when no path matches', ['notes/plan.md'], 'notes/plans.md', null],
] as const)('finds %s', async (_case, listed, path, id) => {
  library(listed.map((pagePath, index) => ({ page_id: `pg_${index}`, project_id: 'project-1', kind: 'source', path: pagePath })));
  const page = await readRelativeLinkPage('project-1', { id: null, path }, signal);
  expect(page?.page_id ?? null).toBe(id);
  expect(paths()).toEqual(['/pages', ...id ? ['/pages/' + id] : []]);
  // The list read asks for the page at the link's path, which the folder group's pages leave the list without.
  expect(new URL(String(vi.mocked(authFetch).mock.calls[0][0]), 'http://x').searchParams.get('path')).toBe(path);
});

const NAMED = 'pg_0123456789abcdef0123456789abcdef';

it('reads the page whose id a link\'s file name carries when it sits at exactly the link\'s path, without the list', async () => {
  library([{ page_id: NAMED, project_id: 'project-1', kind: 'findings', path: `findings/2026-01-01-trace-${NAMED}.md` }]);
  const page = await readRelativeLinkPage('project-1', { id: NAMED, path: `findings/2026-01-01-trace-${NAMED}.md` }, signal);
  expect(page?.page_id).toBe(NAMED);
  expect(paths()).toEqual(['/pages/' + NAMED]);
});

/* On a volume that tells case apart, a user's copy of Cowork's file in
   another case is a page of its own, and the exact path wins. */
it('reads the page listed at exactly a link\'s path over the page its file name names in another case', async () => {
  library([
    { page_id: NAMED, project_id: 'project-1', kind: 'findings', path: `findings/2026-01-01-trace-${NAMED}.md` },
    { page_id: 'pg_copy', project_id: 'project-1', kind: 'source', path: `Findings/2026-01-01-trace-${NAMED}.md` },
  ]);
  const page = await readRelativeLinkPage('project-1', { id: NAMED, path: `Findings/2026-01-01-trace-${NAMED}.md` }, signal);
  expect(page?.page_id).toBe('pg_copy');
  expect(paths()).toEqual(['/pages/' + NAMED, '/pages', '/pages/pg_copy']);
});

it('reads the page a link\'s file name names in another case when the list holds no other page there', async () => {
  for (const others of [[], [`findings/2026-01-01-trace-${NAMED}.MD`]]) {
    vi.mocked(authFetch).mockClear();
    library([{ page_id: NAMED, project_id: 'project-1', kind: 'findings', path: `findings/2026-01-01-trace-${NAMED}.md` },
      ...others.map((path, index) => ({ page_id: 'pg_other' + index, project_id: 'project-1', kind: 'source', path }))]);
    const page = await readRelativeLinkPage('project-1', { id: NAMED, path: `Findings/2026-01-01-trace-${NAMED}.md` }, signal);
    expect(page?.page_id).toBe(NAMED);
    // Read once: the list's one match is that page, or two matches leave the id to pick it.
    expect(paths()).toEqual(['/pages/' + NAMED, '/pages']);
  }
});

/* The Library list's own pages answer a link before a read of the whole list. */
describe('readRelativeLinkPage with the pages the Library list holds', () => {
  const row = (page_id: string, path: string) => ({ page_id, project_id: 'project-1', kind: 'source', path });

  it('finds an exact path in them and reads only that page', async () => {
    const listed = [row('pg_plan', 'notes/Plan.md'), row('pg_other', 'notes/other.md')];
    library(listed);
    const page = await readRelativeLinkPage('project-1', { id: null, path: 'notes/Plan.md' }, signal, listed as PageSummary[]);
    expect(page?.page_id).toBe('pg_plan');
    expect(paths()).toEqual(['/pages/pg_plan']);
  });

  it.each([true, false])('asks the volume about an image whose reminded sibling differs in case (case-sensitive: %s)', async sensitive => {
    const path = 'shots/Screenshot.png';
    const reminded = { ...row('pg_reminded', 'shots/screenshot.png'), kind: 'image', remind_later: { until: '2030-01-01T09:00:00Z' } };
    const target = sensitive ? { ...row('pg_exact', path), kind: 'image' } : reminded;
    library([target]);
    const page = await readRelativeLinkPage('project-1', { id: null, path }, signal, [reminded] as PageSummary[]);
    expect(page?.page_id).toBe(target.page_id);
    expect(paths()).toEqual(['/pages', '/pages/' + target.page_id]);
    expect(new URL(sent()[0].url, 'http://x').searchParams.get('path')).toBe(path);
  });

  it('reads the list when they hold no page at the link\'s path, or name one gone since', async () => {
    library([row('pg_new', 'notes/new.md')]);
    for (const listed of [[], [row('pg_gone', 'notes/new.md')]]) {
      vi.mocked(authFetch).mockClear();
      const page = await readRelativeLinkPage('project-1', { id: null, path: 'notes/new.md' }, signal, listed as PageSummary[]);
      expect(page?.page_id).toBe('pg_new');
      expect(paths()).toEqual([...listed.length ? ['/pages/pg_gone'] : [], '/pages', '/pages/pg_new']);
    }
  });
});

/* The sidecar takes an id from a file's name only at a path Cowork wrote that
   no other project's page holds (created_page_id), and lists a move or a copy
   of Cowork's file as a page of its own under a new id. */
it.each([
  ['sits at another path', 'project-1', `findings/2026-01-01-trace-${NAMED}.md`, `archive/2026-01-01-trace-${NAMED}.md`],
  ['is another project\'s', 'project-2', `findings/2026-01-01-trace-${NAMED}.md`, `findings/2026-01-01-trace-${NAMED}.md`],
])('reads the page listed at a link\'s path when the page its file name names %s', async (_case, projectId, namedPath, path) => {
  library([
    { page_id: NAMED, project_id: projectId, kind: 'findings', path: namedPath },
    { page_id: 'pg_listed', project_id: 'project-1', kind: 'source', path },
  ]);
  const page = await readRelativeLinkPage('project-1', { id: NAMED, path }, signal);
  expect(page?.page_id).toBe('pg_listed');
  expect(paths()).toEqual(['/pages/' + NAMED, '/pages', '/pages/pg_listed']);
});

it('reads no page when neither the page a link\'s file name names nor a listed page sits at its path', async () => {
  library([{ page_id: NAMED, project_id: 'project-1', kind: 'findings', path: `findings/2026-01-01-trace-${NAMED}.md` }]);
  await expect(readRelativeLinkPage('project-1', { id: NAMED, path: `archive/2026-01-01-trace-${NAMED}.md` }, signal))
    .resolves.toBeNull();
  await expect(readRelativeLinkPage('project-1', { id: 'pg_' + 'f'.repeat(32), path: 'archive/gone.md' }, signal))
    .resolves.toBeNull();
});

describe('uploadPageImage', () => {
  const image = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'ci-failure.png', { type: 'image/png' });
  const stored = {
    path: 'images/0123456789abcdef0123456789abcdef.png', link: '../images/0123456789abcdef0123456789abcdef.png',
    size: 4, media_type: 'image/png',
  };

  it('posts the image as the form field `file` to the page\'s images route, and answers what the sidecar stored', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(stored, { status: 201 }));
    await expect(uploadPageImage('page/1', image)).resolves.toEqual({ ok: true, image: stored });
    const [{ method, url, body }] = sent();
    expect([method, url]).toEqual(['POST', page + '/images']);
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect([...form.keys()]).toEqual(['file']);
    expect(form.get('file')).toBeInstanceOf(File);
    expect((form.get('file') as File).size).toBe(image.size);
    /* fetch sets the multipart boundary itself. */
    expect(vi.mocked(authFetch).mock.calls[0][1]?.headers).toBeUndefined();
  });

  it.each([
    [413, { detail: { error: 'too_large', max_bytes: 10_485_760 } }, 'too_large'],
    [415, { detail: { error: 'unsupported_image' } }, 'unsupported'],
  ] as const)('answers a %d as the refusal it names', async (status, body, refusal) => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
    await expect(uploadPageImage('page/1', image)).resolves.toEqual({ ok: false, refusal });
  });

  it.each([
    [404, { detail: 'not_found' }, null, 'not_found'],
    /* The router's own 404, from a sidecar older than the route. */
    [404, { detail: 'Not Found' }, null, 'Not Found'],
    [403, { detail: 'window_proof_required' }, null, 'window_proof_required'],
    [409, { detail: { error: 'images_folder_link' } }, 'images_folder_link', 'images_folder_link'],
    [409, { detail: { error: 'images_folder_read_only' } }, 'images_folder_read_only', 'images_folder_read_only'],
    [409, { detail: { error: 'images_folder_not_a_folder' } }, 'images_folder_not_a_folder', 'images_folder_not_a_folder'],
    [507, { detail: { error: 'disk_full' } }, null, 'disk_full'],
  ] as const)('throws the refusal of a %d, as the page\'s other writes do', async (status, body, code, reason) => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
    const error = await uploadPageImage('page/1', image).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(LibraryHttpError);
    expect(error).toMatchObject({ status, code, reason });
  });

  it('refuses a stored answer with no link', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...stored, link: '' }, { status: 201 }));
    await expect(uploadPageImage('page/1', image)).rejects.toThrow('Library returned no image link');
  });
});

describe('uploadProjectImage', () => {
  const image = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'ci-failure.png', { type: 'image/png' });
  const stored = {
    path: 'images/0123456789abcdef0123456789abcdef.png', link: '../images/0123456789abcdef0123456789abcdef.png',
    size: 4, media_type: 'image/png', absolute_path: '/Users/me/Factory Library/web/images/0123456789abcdef0123456789abcdef.png',
  };

  it('posts the image as the form field `file` to the project\'s images route, and answers what the sidecar stored', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(stored, { status: 201 }));
    await expect(uploadProjectImage('project/1', image)).resolves.toEqual({ ok: true, image: stored });
    const [{ method, url, body }] = sent();
    expect([method, url]).toEqual(['POST', '/api/v1/factory/library/projects/project%2F1/images']);
    expect(body).toBeInstanceOf(FormData);
    expect([...(body as FormData).keys()]).toEqual(['file']);
    expect(vi.mocked(authFetch).mock.calls[0][1]?.headers).toBeUndefined();
  });

  it.each([
    [413, { detail: { error: 'too_large', max_bytes: 10_485_760 } }, 'too_large'],
    [415, { detail: { error: 'unsupported_image' } }, 'unsupported'],
  ] as const)('answers a %d as the refusal it names', async (status, body, refusal) => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
    await expect(uploadProjectImage('project-1', image)).resolves.toEqual({ ok: false, refusal });
  });

  it.each([
    /* A project the sidecar doesn't hold. */
    [404, { detail: 'not_found' }, null, 'not_found'],
    [403, { detail: 'window_proof_required' }, null, 'window_proof_required'],
    [409, { detail: { error: 'images_folder_missing' } }, 'images_folder_missing', 'images_folder_missing'],
    [507, { detail: { error: 'disk_full' } }, null, 'disk_full'],
  ] as const)('throws the refusal of a %d, as the page image upload does', async (status, body, code, reason) => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
    const error = await uploadProjectImage('project-1', image).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(LibraryHttpError);
    expect(error).toMatchObject({ status, code, reason });
  });

  it.each(['link', 'absolute_path'])('refuses a stored answer with no %s', async field => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...stored, [field]: '' }, { status: 201 }));
    await expect(uploadProjectImage('project-1', image)).rejects.toThrow(`Library returned no image ${field}`);
  });
});
