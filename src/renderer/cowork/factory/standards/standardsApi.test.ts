import { afterEach, describe, expect, it, vi } from 'vitest';
import { MalformedBody } from '../health/parseHelpers';
import {
  StandardsRequestRefused, clearMemoryFolder, clearStandard, listStandards, readMemoryFolders, saveStandard, setMemoryFolder,
  type Standard,
} from './standardsApi';

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ BASE: 'http://127.0.0.1:26866/api/v1', authFetch }));
afterEach(() => vi.resetAllMocks());

const ROOT = 'http://127.0.0.1:26866/api/v1/factory';
const coding: Standard = {
  kind: 'coding', text: '# Coding\n', bytes: 9, source_name: 'coding.md', version: 3, updated_at: '2026-12-09T12:00:00Z',
  over_cap_on_disk: false,
};
const empty = (kind: Standard['kind']): Standard => ({
  kind, text: '', bytes: 0, source_name: null, version: null, updated_at: null, over_cap_on_disk: false,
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

  it('saves a standard with its source and answers the saved standard', async () => {
    authFetch.mockResolvedValueOnce(Response.json(coding));
    expect(await saveStandard('coding', { text: coding.text, source_name: 'coding.md' })).toEqual({ kind: 'saved', standard: coding });
    const [url, init] = lastCall();
    expect(url).toBe(`${ROOT}/standards/coding`);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual({ text: coding.text, source_name: 'coding.md' });
  });

  it("maps the sidecar's 413 too_large to its bytes and limit", async () => {
    authFetch.mockResolvedValueOnce(Response.json({ detail: { error: 'too_large', bytes: 48_001, limit: 48_000 } }, { status: 413 }));
    expect(await saveStandard('writing', { text: 'x', source_name: null })).toEqual({ kind: 'too_large', bytes: 48_001, limit: 48_000 });
  });

  it.each([
    ['a 413 with no body', new Response(null, { status: 413 }), 413, null],
    ['a 413 another layer sent', Response.json({ detail: 'Request Entity Too Large' }, { status: 413 }), 413, 'Request Entity Too Large'],
    ['a 413 with a bad bound', Response.json({ detail: { error: 'too_large', bytes: 1, limit: '48000' } }, { status: 413 }), 413, null],
    ['a pending publication', Response.json({ detail: 'memory_publication_pending' }, { status: 409 }), 409, 'memory_publication_pending'],
    ['a failed publication', Response.json({ detail: 'memory_publication_failed' }, { status: 503 }), 503, 'memory_publication_failed'],
    ['a missing window proof', Response.json({ detail: 'window_proof_required' }, { status: 403 }), 403, 'window_proof_required'],
    ['an invalid argument', Response.json({ detail: [{ type: 'missing' }] }, { status: 422 }), 422, null],
  ])('refuses %s with its status and detail', async (_case, response, status, detail) => {
    authFetch.mockResolvedValueOnce(response);
    const refusal = await saveStandard('review', { text: 'x', source_name: null }).catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(StandardsRequestRefused);
    expect(refusal).toMatchObject({ status, detail });
  });

  it('clears a standard with a DELETE and answers the cleared standard', async () => {
    const cleared = { ...empty('review'), source_name: 'edited', version: 4, updated_at: '2026-12-09T12:00:00Z' };
    authFetch.mockResolvedValueOnce(Response.json(cleared));
    expect(await clearStandard('review')).toEqual(cleared);
    expect(lastCall()[0]).toBe(`${ROOT}/standards/review`);
    expect(lastCall()[1]).toMatchObject({ method: 'DELETE' });
    expect(lastCall()[1].body).toBeUndefined();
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
});
