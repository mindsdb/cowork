import { afterEach, describe, expect, it, vi } from 'vitest';
import { MalformedBody } from '../health/parseHelpers';
import {
  StandardsRequestRefused, clearMemoryFolder, clearStandard, holdsText, listStandards, memoryFolderRefusal, readMemoryFolders, saveStandard,
  setMemoryFolder, standardsFolderUnusable, type Standard,
} from './standardsApi';

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ BASE: 'http://127.0.0.1:26866/api/v1', authFetch }));
afterEach(() => vi.resetAllMocks());

const ROOT = 'http://127.0.0.1:26866/api/v1/factory';
const coding: Standard = {
  kind: 'coding', text: '# Coding\n', bytes: 9, source: 'imported', source_name: 'coding.md', version: 3, updated_at: '2026-12-09T12:00:00Z',
  over_cap_on_disk: false, unreadable_on_disk: false,
};
const empty = (kind: Standard['kind']): Standard => ({
  kind, text: '', bytes: 0, source: null, source_name: null, version: null, updated_at: null, over_cap_on_disk: false, unreadable_on_disk: false,
});
const folders = { default: '/Users/me/memory', project: null, effective: '/Users/me/memory' };
const signal = () => new AbortController().signal;
const lastCall = () => authFetch.mock.lastCall as [string, RequestInit];

describe('the standards client', () => {
  it('reads the three standards in order, and refuses a list in any other order or shape', async () => {
    const rows = [coding, empty('writing'), empty('review')];
    authFetch.mockResolvedValueOnce(Response.json(rows));
    expect(await listStandards(signal())).toEqual(rows);
    expect(lastCall()[0]).toBe(`${ROOT}/standards`);
    for (const body of [[rows[1], rows[0], rows[2]], rows.slice(0, 2), [{ ...coding, kind: 'style' }, ...rows.slice(1)],
      [{ ...coding, version: 0 }, ...rows.slice(1)], [{ ...coding, bytes: '9' }, ...rows.slice(1)]]) {
      authFetch.mockResolvedValueOnce(Response.json(body));
      await expect(listStandards(signal())).rejects.toBeInstanceOf(MalformedBody);
    }
  });

  it('reads where each version came from, and whether the file on disk is unreadable', async () => {
    const rows = [
      { ...coding, unreadable_on_disk: true },
      { ...coding, kind: 'writing', source: 'edited', source_name: null },
      { ...coding, kind: 'review', source: 'outside', source_name: null },
    ];
    authFetch.mockResolvedValueOnce(Response.json(rows));
    expect(await listStandards(signal())).toEqual(rows);
  });

  it.each([
    ['a source the contract names none of', { source: 'typed' }],
    ['the retired "edited" file name', { source: 'edited', source_name: 'edited' }],
    ['an imported version with no file name', { source: 'imported', source_name: null }],
    ['an outside edit with a file name', { source: 'outside', source_name: 'coding.md' }],
    ['a version with no source', { source: null, source_name: null }],
    ['a source with no version', { version: null }],
    ['no unreadable_on_disk', { unreadable_on_disk: undefined }],
  ])('refuses a standard with %s', async (_case, fields) => {
    authFetch.mockResolvedValueOnce(Response.json([{ ...coding, ...fields }, empty('writing'), empty('review')]));
    await expect(listStandards(signal())).rejects.toBeInstanceOf(MalformedBody);
  });

  it('saves a standard with its source and answers the saved standard', async () => {
    authFetch.mockResolvedValueOnce(Response.json(coding));
    expect(await saveStandard('coding', { text: coding.text, source_name: 'coding.md' })).toEqual({ kind: 'saved', standard: coding });
    const [url, init] = lastCall();
    expect(url).toBe(`${ROOT}/standards/coding`);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({ text: coding.text, source_name: 'coding.md' });
  });

  it("maps the sidecar's typed 413 detail to its bytes and limit", async () => {
    authFetch.mockResolvedValueOnce(Response.json({ detail: { error: 'too_large', bytes: 48_001, limit: 48_000 } }, { status: 413 }));
    expect(await saveStandard('writing', { text: 'x', source_name: null })).toEqual({ kind: 'too_large', bytes: 48_001, limit: 48_000 });
  });

  it.each([
    ['a 413 with no body', new Response(null, { status: 413 }), 413, null],
    ['a 413 another layer sent', Response.json({ detail: 'Request Entity Too Large' }, { status: 413 }), 413, 'Request Entity Too Large'],
    ['a 413 with a bad bound', Response.json({ detail: { error: 'too_large', bytes: 1, limit: '48000' } }, { status: 413 }), 413, null],
    ['a pending publication', Response.json({ detail: 'memory_publication_pending' }, { status: 409 }), 409, 'memory_publication_pending'],
    ['an unusable standards folder', Response.json({ detail: 'standards_folder_unusable' }, { status: 409 }), 409, 'standards_folder_unusable'],
    ['a failed publication', Response.json({ detail: 'memory_publication_failed' }, { status: 503 }), 503, 'memory_publication_failed'],
    ['a missing window proof', Response.json({ detail: 'window_proof_required' }, { status: 403 }), 403, 'window_proof_required'],
    ['an invalid argument', Response.json({ detail: [{ type: 'missing' }] }, { status: 422 }), 422, null],
  ])('refuses %s with its status and detail', async (_case, response, status, detail) => {
    authFetch.mockResolvedValueOnce(response);
    const refusal = await saveStandard('review', { text: 'x', source_name: null }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(StandardsRequestRefused);
    expect(refusal).toMatchObject({ status, detail });
  });

  it('names an unusable standards folder only for its own 409', () => {
    expect(standardsFolderUnusable(new StandardsRequestRefused(409, 'standards_folder_unusable'))).toBe(true);
    expect(standardsFolderUnusable(new StandardsRequestRefused(409, 'memory_publication_pending'))).toBe(false);
    expect(standardsFolderUnusable(new StandardsRequestRefused(503, 'standards_folder_unusable'))).toBe(false);
    expect(standardsFolderUnusable(new Error('standards_folder_unusable'))).toBe(false);
  });

  it('clears a standard with a DELETE and answers the cleared standard', async () => {
    const cleared = { ...empty('review'), source: 'edited', version: 4, updated_at: '2026-12-09T12:00:00Z' };
    authFetch.mockResolvedValueOnce(Response.json(cleared));
    expect(await clearStandard('review')).toEqual(cleared);
    expect(lastCall()[0]).toBe(`${ROOT}/standards/review`);
    expect(lastCall()[1]).toMatchObject({ method: 'DELETE' });
    expect(lastCall()[1].body).toBeUndefined();
  });
});

describe('whether a standard holds text agents load', () => {
  /* Python's str.strip() drops these, so the sidecar loads nothing from them. */
  it.each([[''], [' \n\t'], [String.fromCharCode(0x85, 0x1c, 0x1f, 0x3000, 0x2028)]])('says %j holds none', text => {
    expect(holdsText(text)).toBe(false);
  });

  /* Python keeps a byte order mark, which JavaScript's trim() would drop. */
  it.each([['x'], [String.fromCharCode(0xfeff)], ['  Rule.\n']])('says %j holds some', text => {
    expect(holdsText(text)).toBe(true);
  });
});

describe('the memory folder client', () => {
  it('reads the default alone, or a project’s folders with its id', async () => {
    authFetch.mockResolvedValueOnce(Response.json(folders));
    expect(await readMemoryFolders(null, signal())).toEqual(folders);
    expect(lastCall()[0]).toBe(`${ROOT}/memory-folder`);
    authFetch.mockResolvedValueOnce(Response.json({ ...folders, project: '/p', effective: '/p' }));
    expect(await readMemoryFolders('a b', signal())).toEqual({ ...folders, project: '/p', effective: '/p' });
    expect(lastCall()[0]).toBe(`${ROOT}/memory-folder?project_id=a%20b`);
    authFetch.mockResolvedValueOnce(Response.json({ ...folders, effective: 7 }));
    await expect(readMemoryFolders(null, signal())).rejects.toBeInstanceOf(MalformedBody);
  });

  it('sets a folder with its project in the body, and clears one by its project in the query', async () => {
    authFetch.mockResolvedValueOnce(Response.json(folders));
    expect(await setMemoryFolder({ path: '/Users/me/memory', project_id: null })).toEqual(folders);
    expect(lastCall()[0]).toBe(`${ROOT}/memory-folder`);
    expect(lastCall()[1].method).toBe('PUT');
    expect(JSON.parse(String(lastCall()[1].body))).toEqual({ path: '/Users/me/memory', project_id: null });
    authFetch.mockResolvedValueOnce(Response.json(folders));
    expect(await clearMemoryFolder('p1')).toEqual(folders);
    expect(lastCall()[0]).toBe(`${ROOT}/memory-folder?project_id=p1`);
    expect(lastCall()[1].method).toBe('DELETE');
  });

  it.each([
    [422, 'invalid_argument'], [404, 'project_not_found'],
  ])('refuses a %i with its detail', async (status, detail) => {
    authFetch.mockResolvedValueOnce(Response.json({ detail }, { status }));
    await expect(setMemoryFolder({ path: 'relative', project_id: null })).rejects.toMatchObject({ status, detail });
  });

  it.each([
    'invalid_argument', 'memory_folder_private', 'memory_folder_overlaps_code', 'memory_folder_overlaps_library',
  ])('names the 422 refusal %s', async code => {
    authFetch.mockResolvedValueOnce(Response.json({ detail: code }, { status: 422 }));
    const refusal = await setMemoryFolder({ path: '/Users/me/notes', project_id: null }).catch((error: unknown) => error);
    expect(memoryFolderRefusal(refusal)).toBe(code);
  });

  it.each([
    ['a refusal code with another status', new StandardsRequestRefused(409, 'memory_folder_private')],
    ['a 422 with an unknown code', new StandardsRequestRefused(422, 'memory_folder_elsewhere')],
    ['a validation 422', new StandardsRequestRefused(422, null)],
    ['a failed request', new TypeError('Failed to fetch')],
  ])('names no refusal for %s', (_case, error) => {
    expect(memoryFolderRefusal(error)).toBeNull();
  });
});
