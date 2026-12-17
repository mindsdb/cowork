import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH,
} from '../../../../shared/factory-contract';

vi.mock('../../../platform/host', async (original) => ({
  ...await original<typeof import('../../../platform/host')>(),
  host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false },
}));

import { MalformedBody } from '../health/parseHelpers';
import {
  LibraryFolderError, libraryFolderFailure, lookForNewFiles, parseLibraryFolder, parseLibraryFolderListing,
  parseLibraryFolderPlan, parseRefusal, parseRun, planLibraryFolder, readLibraryFolder, runGoes, saveLibraryFolder, shortPagePath,
} from './libraryFolder';

const SETTING = {
  project_id: 'alpha', folder: '/Users/me/notes', saved_at: '2026-12-09T20:00:00Z',
  listed_at: '2026-12-09T20:00:01Z', over_limit_at: null, over_limit: null, file_limit: 50_000, entry_limit: 1_000_000, project_page_files: [],
  run: null,
};
/* A Save's run as the sidecar answers it while it lists. */
const LISTING_RUN = {
  id: 7, kind: 'save', phase: 'listing', found: 3_200, total: 3_200, done: 1_200, listed: 1_100, unlisted_files: 0, unread_folders: 0,
  skipped_files: [], failed_in: null, reason: null,
};
const COUNTS = { unlisted_files: 0, unread_folders: 0, skipped_files: [] };
const OVER_LIMIT_AT = '2026-12-09T21:00:00Z';

/* The sidecar's answer to every call, and each call as it was sent. */
function sidecar(answer: () => Response | Promise<Response>) {
  const sent: { method: string; url: string; body: unknown; contentType: string | null }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    sent.push({
      method: init?.method ?? 'GET', url: String(input), body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      contentType: new Headers(init?.headers).get('Content-Type'),
    });
    return answer();
  });
  return sent;
}

/* The failure a call that met `answer` throws. */
async function failureOf(answer: () => Response | Promise<Response>) {
  sidecar(answer);
  const error = await lookForNewFiles({ projectId: 'alpha' }).then(() => null, (cause: unknown) => cause);
  expect(error).toBeInstanceOf(LibraryFolderError);
  return libraryFolderFailure(error);
}

afterEach(() => vi.restoreAllMocks());


/* An overlap refusal of each shape the sidecar sends. */
const OWN_LISTED = {
  error: 'library_folder_project_folder', project_name: 'auth', folder: '/Users/me/auth', folder_kind: 'listed', this_project: true,
} as const;
const OTHER_EXTRA = {
  error: 'library_folder_project_folder', project_name: 'billing', folder: '/Users/me/shared', folder_kind: 'extra', this_project: false,
} as const;
const IN_USE = {
  error: 'library_folder_in_use', project_name: 'billing', folder: '/Users/me/notes', folder_kind: 'library', this_project: false,
} as const;
describe("the Library folder's answers", () => {
  it('reads a setting and a listing the contract names', () => {
    expect(parseLibraryFolder(SETTING)).toEqual(SETTING);
    expect(parseLibraryFolder({ ...SETTING, folder: null, saved_at: null, listed_at: null }))
      .toMatchObject({ folder: null, saved_at: null, listed_at: null });
    expect(parseLibraryFolderListing({ ...SETTING, listed: 4, ...COUNTS })).toEqual({ ...SETTING, listed: 4, ...COUNTS });
  });

  it('reads the files and folders a listing skipped, and 0 for each count an older sidecar leaves out', () => {
    expect(parseLibraryFolderListing({ ...SETTING, listed: 4, unlisted_files: 3, unread_folders: 1 }))
      .toEqual({ ...SETTING, listed: 4, unlisted_files: 3, unread_folders: 1, skipped_files: [] });
    expect(parseLibraryFolderListing({ ...SETTING, listed: 4 })).toEqual({ ...SETTING, listed: 4, ...COUNTS });
    expect(parseLibraryFolderListing({ ...SETTING, listed: 4, unread_folders: 2 }))
      .toEqual({ ...SETTING, listed: 4, ...COUNTS, unread_folders: 2 });
  });

  it('reads each skipped file with its reason, in the order the sidecar sorted them', () => {
    const skipped = [
      { path: 'a/huge.md', reason: 'too_large' }, { path: 'b.md', reason: 'not_utf8' },
      { path: 'locked.md', reason: 'unreadable' }, { path: 'what?.md', reason: 'name' },
    ];
    expect(parseLibraryFolderListing({ ...SETTING, listed: 0, unlisted_files: 4_200, unread_folders: 0, skipped_files: skipped }))
      .toEqual({ ...SETTING, listed: 0, unlisted_files: 4_200, unread_folders: 0, skipped_files: skipped });
  });

  it('drops a skipped file whose reason a newer sidecar added, and keeps the rest and the exact count', () => {
    const answer = { ...SETTING, listed: 1, unlisted_files: 2, unread_folders: 0, skipped_files: [
      { path: 'a.md', reason: 'quarantined' }, { path: 'b.md', reason: 'not_utf8' },
    ] };
    expect(parseLibraryFolderListing(answer))
      .toEqual({ ...answer, skipped_files: [{ path: 'b.md', reason: 'not_utf8' }] });
  });

  it.each([
    ['a negative unlisted count', { unlisted_files: -1 }],
    ['a fractional unlisted count', { unlisted_files: 1.5 }],
    ['an unlisted count as text', { unlisted_files: '2' }],
    ['a null unread folder count', { unread_folders: null }],
    ['skipped files that are not a list', { skipped_files: { path: 'a.md', reason: 'name' } }],
    ['null skipped files', { skipped_files: null }],
    ['a skipped file that is not an object', { skipped_files: ['a.md'] }],
    ['a skipped file without its path', { skipped_files: [{ reason: 'name' }] }],
    ['a skipped file with an empty path', { skipped_files: [{ path: '', reason: 'name' }] }],
    ['a skipped file whose path is not text', { skipped_files: [{ path: 7, reason: 'name' }] }],
    ['a skipped file without its reason', { skipped_files: [{ path: 'a.md' }] }],
  ])('refuses a listing with %s', (_label, counts) => {
    expect(() => parseLibraryFolderListing({ ...SETTING, listed: 0, ...counts })).toThrow(MalformedBody);
  });

  it.each(['markdown_files', 'entries'])('reads a setting found over the %s limit', (limit) => {
    const over = { ...SETTING, over_limit_at: OVER_LIMIT_AT, over_limit: limit };
    expect(parseLibraryFolder(over)).toEqual(over);
    expect(parseLibraryFolderListing({ ...over, listed: 0 })).toEqual({ ...over, listed: 0, ...COUNTS });
  });

  it.each([
    ['a missing project id', { ...SETTING, project_id: undefined }],
    ['an empty folder', { ...SETTING, folder: '' }],
    ['a missing folder', { ...SETTING, folder: undefined }],
    ['a fractional limit', { ...SETTING, file_limit: 1.5 }],
    ['a negative limit', { ...SETTING, file_limit: -1 }],
    ['a missing entry limit', { ...SETTING, entry_limit: undefined }],
    ['a fractional entry limit', { ...SETTING, entry_limit: 1.5 }],
    ['a missing over-limit kind', { ...SETTING, over_limit: undefined }],
    ['an unknown over-limit kind', { ...SETTING, over_limit_at: OVER_LIMIT_AT, over_limit: 'files' }],
    ['an over-limit time without its kind', { ...SETTING, over_limit_at: OVER_LIMIT_AT }],
    ['an over-limit kind without its time', { ...SETTING, over_limit: 'entries' }],
    ['no project page files', { ...SETTING, project_page_files: undefined }],
    ['a project page file of an unknown kind', { ...SETTING, project_page_files: [{ path: 'notes.md', kind: 'source' }] }],
    ['two project page files of one kind',
      { ...SETTING, project_page_files: [{ path: 'log.md', kind: 'log' }, { path: 'LOG.md', kind: 'log' }] }],
    ['project page files out of kind order',
      { ...SETTING, project_page_files: [{ path: 'log.md', kind: 'log' }, { path: 'README.md', kind: 'readme' }] }],
    ['a list', [SETTING]],
  ])('refuses a setting with %s', (_label, body) => {
    expect(() => parseLibraryFolder(body)).toThrow(MalformedBody);
  });

  it('reads a run of each phase, and a setting that carries one', () => {
    const finding = { ...LISTING_RUN, phase: 'finding', total: null, done: 0, listed: 0 };
    const watches = { ...LISTING_RUN, phase: 'watches', done: 3_200, listed: 3_200 };
    const listed = {
      ...LISTING_RUN, kind: 'look', phase: 'listed', done: 3_200, listed: 3_195, unlisted_files: 5, unread_folders: 1,
      skipped_files: [{ path: 'a.md', reason: 'not_utf8' }, { path: 'b.md', reason: 'too_large' }],
    };
    const listedNoTotal = { ...listed, kind: 'start', total: null };
    const failed = { ...LISTING_RUN, phase: 'failed', failed_in: 'listing', reason: 'library_folder_unreadable' };
    const failedUnnamed = { ...LISTING_RUN, phase: 'failed', total: null, failed_in: 'finding', reason: null };
    for (const run of [finding, LISTING_RUN, watches, listed, listedNoTotal, failed, failedUnnamed]) {
      expect(parseRun(run)).toEqual(run);
      expect(parseLibraryFolder({ ...SETTING, run })).toEqual({ ...SETTING, run });
    }
    expect([finding, LISTING_RUN, watches, listed, failed].map((run) => runGoes(parseRun(run))))
      .toEqual([true, true, true, false, false]);
  });

  it("drops a run's skipped file whose reason this build doesn't name, as a Look's answer does", () => {
    const run = { ...LISTING_RUN, phase: 'listed', skipped_files: [{ path: 'a.md', reason: 'binary' }, { path: 'b.md', reason: 'name' }] };
    expect(parseRun(run)).toEqual({ ...run, skipped_files: [{ path: 'b.md', reason: 'name' }] });
  });

  it.each([
    ['a missing id', { ...LISTING_RUN, id: undefined }],
    ['a kind the contract does not name', { ...LISTING_RUN, kind: 'sync' }],
    ['a phase the contract does not name', { ...LISTING_RUN, phase: 'walking' }],
    ['a negative count', { ...LISTING_RUN, done: -1 }],
    ['a missing skipped count', { ...LISTING_RUN, unread_folders: undefined }],
    ['no skipped files', { ...LISTING_RUN, skipped_files: undefined }],
    ['a skipped file without its path', { ...LISTING_RUN, skipped_files: [{ reason: 'name' }] }],
    ['a total while it finds files', { ...LISTING_RUN, phase: 'finding' }],
    ['no total while it lists', { ...LISTING_RUN, total: null }],
    ['no total while it waits for the watches', { ...LISTING_RUN, phase: 'watches', total: null }],
    ['a failed run with no phase it stopped in', { ...LISTING_RUN, phase: 'failed' }],
    ['a failed run with a reason the contract does not name', { ...LISTING_RUN, phase: 'failed', failed_in: 'listing', reason: 'disk_full' }],
    ['a run that goes with a phase it stopped in', { ...LISTING_RUN, failed_in: 'listing' }],
    ['an ended run with a reason', { ...LISTING_RUN, phase: 'listed', reason: 'library_folder_unreadable' }],
  ])('refuses a run with %s', (_label, run) => {
    expect(() => parseRun(run)).toThrow(MalformedBody);
    expect(() => parseLibraryFolder({ ...SETTING, run })).toThrow(MalformedBody);
  });

  it('refuses a setting without its run', () => {
    expect(() => parseLibraryFolder({ ...SETTING, run: undefined })).toThrow(MalformedBody);
  });

  it('reads the project page files a Save handed over, in kind order', () => {
    const handed = { ...SETTING, project_page_files: [{ path: 'README.md', kind: 'readme' }, { path: 'log.md', kind: 'log' }] };
    expect(parseLibraryFolder(handed)).toEqual(handed);
  });

  it('reads a plan: each offer with its text, its digest and whether the Save may take it', () => {
    const plan = { project_page_files: [
      { path: 'README.md', kind: 'readme', holds_text: true, sha256: 'a'.repeat(64), may_take: true, project_page_path: null },
      { path: 'log.md', kind: 'log', holds_text: false, sha256: 'b'.repeat(64), may_take: false,
        project_page_path: 'projects/alpha/log.md' },
    ] };
    expect(parseLibraryFolderPlan(plan)).toEqual(plan);
    expect(parseLibraryFolderPlan({ project_page_files: [] })).toEqual({ project_page_files: [] });
  });

  it.each([
    ['no offers', {}],
    ['an offer without its text flag', { project_page_files: [
      { path: 'log.md', kind: 'log', sha256: 'b'.repeat(64), may_take: true, project_page_path: null }] }],
    ['an offer the Save may take that names the page that stays', { project_page_files: [
      { path: 'log.md', kind: 'log', holds_text: true, sha256: 'b'.repeat(64), may_take: true, project_page_path: 'log.md' }] }],
    ['an offer the Save may not take that names no page', { project_page_files: [
      { path: 'log.md', kind: 'log', holds_text: true, sha256: 'b'.repeat(64), may_take: false, project_page_path: null }] }],
    ['two offers of one kind', { project_page_files: [
      { path: 'log.md', kind: 'log', holds_text: true, sha256: 'b'.repeat(64), may_take: true, project_page_path: null },
      { path: 'LOG.md', kind: 'log', holds_text: true, sha256: 'c'.repeat(64), may_take: true, project_page_path: null }] }],
  ])('refuses a plan with %s', (_label, body) => {
    expect(() => parseLibraryFolderPlan(body)).toThrow(MalformedBody);
  });

  it('refuses a listing without its count', () => {
    expect(() => parseLibraryFolderListing(SETTING)).toThrow(MalformedBody);
  });

  it('reads each refusal with the extra its code carries', () => {
    expect(parseRefusal({ error: 'library_folder_link' })).toEqual({ error: 'library_folder_link' });
    expect(parseRefusal({ error: 'library_folder_worktrees_folder' })).toEqual({ error: 'library_folder_worktrees_folder' });
    expect(parseRefusal({ error: 'library_folder_memory_folder', project_name: 'auth' }))
      .toEqual({ error: 'library_folder_memory_folder' });
    expect(parseRefusal({ error: 'library_folder_agent_config' })).toEqual({ error: 'library_folder_agent_config' });
    expect(parseRefusal({ ...IN_USE, other: 1 })).toEqual(IN_USE);
    expect(parseRefusal(OWN_LISTED)).toEqual(OWN_LISTED);
    expect(parseRefusal(OTHER_EXTRA)).toEqual(OTHER_EXTRA);
    expect(parseRefusal({ error: 'library_folder_too_large', limit: 50_000 }))
      .toEqual({ error: 'library_folder_too_large', limit: 50_000 });
    expect(parseRefusal({ error: 'library_folder_file_exists', path: 'a.md' }))
      .toEqual({ error: 'library_folder_file_exists', path: 'a.md' });
    expect(parseRefusal({ error: 'library_folder_unreadable', path: 'a.md' })).toEqual({ error: 'library_folder_unreadable' });
    expect(parseRefusal({ error: 'library_folder_unwritable' })).toEqual({ error: 'library_folder_unwritable' });
    expect(parseRefusal({ error: 'library_folder_too_many_entries', limit: 1_000_000 }))
      .toEqual({ error: 'library_folder_too_many_entries', limit: 1_000_000 });
    expect(parseRefusal({ error: 'library_folder_page_file_unkept', path: 'findings/b.md' }))
      .toEqual({ error: 'library_folder_page_file_unkept', path: 'findings/b.md' });
    expect(parseRefusal({ error: 'library_folder_images_read_only' })).toEqual({ error: 'library_folder_images_read_only' });
    expect(parseRefusal({ error: 'library_folder_images_link' })).toEqual({ error: 'library_folder_images_link' });
    expect(parseRefusal({ error: 'library_folder_images_not_a_folder' })).toEqual({ error: 'library_folder_images_not_a_folder' });
    expect(parseRefusal({ error: 'library_folder_image_exists', path: 'images/0f8e2a4c9b1d4e6f8a2c4e6b8d0f1a3c.png' }))
      .toEqual({ error: 'library_folder_image_exists', path: 'images/0f8e2a4c9b1d4e6f8a2c4e6b8d0f1a3c.png' });
    expect(parseRefusal({ error: 'library_folder_images_unreadable' })).toEqual({ error: 'library_folder_images_unreadable' });
    expect(parseRefusal({ error: 'library_folder_project_pages_changed', path: 'log.md' }))
      .toEqual({ error: 'library_folder_project_pages_changed', path: 'log.md' });
  });

  it.each([
    ['an unknown code', { error: 'library_folder_unknown' }],
    ['a project refusal without its project', { ...OWN_LISTED, project_name: undefined }],
    ['a project refusal without its folder', { ...OWN_LISTED, folder: undefined }],
    ['a project refusal with an empty folder', { ...OWN_LISTED, folder: '' }],
    ['a project refusal without its folder kind', { ...OWN_LISTED, folder_kind: undefined }],
    ['a project refusal with a folder kind the contract does not name', { ...OWN_LISTED, folder_kind: 'worktree' }],
    ['a project refusal without whether it is this project', { ...OWN_LISTED, this_project: undefined }],
    ['a project refusal whose this_project is not a boolean', { ...OWN_LISTED, this_project: 'true' }],
    ["a project refusal for this project's own extra folder, which the sidecar saves", { ...OTHER_EXTRA, this_project: true }],
    ["a project refusal for this project's own working folder, which the sidecar saves", { ...OWN_LISTED, folder_kind: 'location' }],
    ['a project refusal for a Library folder', { ...OWN_LISTED, folder_kind: 'library', this_project: false }],
    ['an in-use refusal without its project', { ...IN_USE, project_name: undefined }],
    ['an in-use refusal without its folder', { ...IN_USE, folder: undefined }],
    ['an in-use refusal for a folder other than a Library folder', { ...IN_USE, folder_kind: 'location' }],
    ['an in-use refusal for this project', { ...IN_USE, this_project: true }],
    ['a size refusal without its limit', { error: 'library_folder_too_large' }],
    ['a file refusal without its path', { error: 'library_folder_file_exists' }],
    ['an entry refusal without its limit', { error: 'library_folder_too_many_entries' }],
    ['an entry refusal with a fractional limit', { error: 'library_folder_too_many_entries', limit: 1.5 }],
    ['an unkept page refusal without its path', { error: 'library_folder_page_file_unkept' }],
    ['an unkept page refusal with an empty path', { error: 'library_folder_page_file_unkept', path: '' }],
    ['an image refusal without its path', { error: 'library_folder_image_exists' }],
    ['a changed-page refusal without its path', { error: 'library_folder_project_pages_changed' }],
    ['a string', 'library_folder_link'],
  ])('refuses %s', (_label, detail) => {
    expect(() => parseRefusal(detail)).toThrow(MalformedBody);
  });

  it.each([
    ['a named 409', () => Response.json({ detail: { error: 'library_folder_already_set' } }, { status: 409 }),
      { kind: 'refused', refusal: { error: 'library_folder_already_set' } }],
    ['an unnamed 409', () => Response.json({ detail: { error: 'conflict' } }, { status: 409 }), { kind: 'failed' }],
    ['a 409 without a body', () => new Response(null, { status: 409 }), { kind: 'failed' }],
    ['the routes\' 404 for a project that no longer exists', () => Response.json({ detail: 'not_found' }, { status: 404 }), { kind: 'gone' }],
    ['a 404 from a sidecar without the routes', () => Response.json({ detail: 'Not Found' }, { status: 404 }), { kind: 'failed' }],
    ['a 404 without a body', () => new Response(null, { status: 404 }), { kind: 'failed' }],
    ['a 401', () => new Response(null, { status: 401 }), { kind: 'access' }],
    ['a 403', () => new Response(null, { status: 403 }), { kind: 'access' }],
    ['a 500', () => new Response(null, { status: 500 }), { kind: 'failed' }],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch')), { kind: 'failed' }],
    ['an answer the contract does not name', () => Response.json({ folder: '/Users/me/notes' }), { kind: 'failed' }],
    ['an answer that is not JSON', () => new Response('<html>', { status: 200 }), { kind: 'failed' }],
  ])('names %s', async (_label, answer, failure) => {
    expect(await failureOf(answer)).toEqual(failure);
  });

  it('reads any other error as failed', () => {
    expect(libraryFolderFailure(new TypeError('Failed to fetch'))).toEqual({ kind: 'failed' });
    expect(libraryFolderFailure(null)).toEqual({ kind: 'failed' });
  });

  it('throws the abort, not a failure, for a read its own signal stopped', async () => {
    const stopped = new DOMException('The operation was aborted.', 'AbortError');
    sidecar(() => Promise.reject(stopped));
    const controller = new AbortController();
    controller.abort();
    await expect(readLibraryFolder({ projectId: 'alpha', signal: controller.signal })).rejects.toBe(stopped);
  });

  it("sends each call to the contract's route, with the project's id in it", async () => {
    const id = 'team notes/2026';
    const folderUrl = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', 'team%20notes%2F2026');
    const listingUrl = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH.replace('{project_id}', 'team%20notes%2F2026');
    const planUrl = 'http://sidecar.test' + FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH.replace('{project_id}', 'team%20notes%2F2026');
    const handOver = [{ path: 'log.md', sha256: 'b'.repeat(64) }];
    let answer = () => Response.json(SETTING);
    const sent = sidecar(() => answer());
    expect(await readLibraryFolder({ projectId: id, signal: new AbortController().signal })).toEqual(SETTING);
    answer = () => Response.json({ project_page_files: [] });
    expect(await planLibraryFolder({ projectId: id, folder: '/Users/me/notes' })).toEqual({ project_page_files: [] });
    answer = () => Response.json({ ...SETTING, run: LISTING_RUN });
    expect(await saveLibraryFolder({ projectId: id, folder: '/Users/me/notes', handOver }), 'the Save answers the setting with its run')
      .toEqual({ ...SETTING, run: LISTING_RUN });
    answer = () => Response.json({ ...SETTING, listed: 2, unlisted_files: 1 });
    expect(await lookForNewFiles({ projectId: id })).toEqual({ ...SETTING, listed: 2, ...COUNTS, unlisted_files: 1 });
    expect(sent).toEqual([
      { method: 'GET', url: folderUrl, body: undefined, contentType: null },
      { method: 'POST', url: planUrl, body: { folder: '/Users/me/notes' }, contentType: 'application/json' },
      { method: 'PATCH', url: folderUrl, body: { folder: '/Users/me/notes', hand_over: handOver }, contentType: 'application/json' },
      { method: 'POST', url: listingUrl, body: undefined, contentType: null },
    ]);
  });

  it('cuts each page id in a path to pg_… and leaves other names alone', () => {
    const id = 'pg_0123456789abcdef0123456789abcdef';
    expect(shortPagePath(`findings/2026-12-04-clock-${id}.md`)).toBe('findings/2026-12-04-clock-pg_….md');
    expect(shortPagePath(`${id}/${id}.md`)).toBe('pg_…/pg_….md');
    expect(shortPagePath('notes/pg_short.md')).toBe('notes/pg_short.md');
  });
});
