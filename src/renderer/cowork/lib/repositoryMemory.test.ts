import { afterEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../api';
import { MalformedBody } from '../factory/health/parseHelpers';
import { fetchRepositoryMemory, parseRepositoryMemory, removeProjectLesson, removeRepositoryFact, type LearnedMemory } from './repositoryMemory';

vi.mock('../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
afterEach(() => { vi.resetAllMocks(); });

const source = {
  agent: 'build-12', work_item_id: '00000012-0000-4000-8000-000000000012', work_item_title: 'Fix the export', session_id: 's-1',
  at: '2026-12-10T15:00:00Z', command: 'uv run pytest -x', saved_by: 'card',
} as const;
const body = { repositories: [
  { key: 'github.com/mindsdb/cowork-server', name: 'cowork-server', version: 3, facts: [
    { id: 'a'.repeat(64), text: 'Run the tests with uv run pytest -x.', source },
    { id: 'b'.repeat(64), text: 'Release from staging.', source: {
      agent: null, work_item_id: null, work_item_title: null, session_id: null, at: null, command: null, saved_by: 'outside',
    } },
  ], unreadable: false },
  { key: 'github.com/mindsdb/anton', name: 'anton', version: null, facts: [], unreadable: false },
  { key: 'github.com/mindsdb/docs', name: 'docs', version: null, facts: [], unreadable: true },
], projects: [
  { project_id: '6f1c2e3a-0000-4000-8000-000000000001', version: 7, lessons: [
    { id: 'c'.repeat(64), text: 'The retry tests need the fake clock.', source: { ...source, command: null, saved_by: 'automatically' } },
  ] },
] } satisfies LearnedMemory;

describe("the sidecar's repository facts", () => {
  it('reads every repository and fact as the route sends them', () => {
    expect(parseRepositoryMemory(body)).toEqual(body);
  });

  it('reads no project lessons from a sidecar that sends none', () => {
    expect(parseRepositoryMemory({ repositories: body.repositories })).toEqual({ repositories: body.repositories, projects: [] });
  });

  it.each([
    ['no repositories list', {}],
    ['a repository with no key', { repositories: [{ ...body.repositories[1], key: '' }] }],
    ['a version that is not a whole number', { repositories: [{ ...body.repositories[1], version: 1.5 }] }],
    ['no word on whether the file was readable', { repositories: [{ ...body.repositories[1], unreadable: undefined }] }],
    ['a fact with no text', { repositories: [{ ...body.repositories[0], facts: [{ id: 'a', text: '', source }] }] }],
    ['a saver the contract never names', { repositories: [{ ...body.repositories[0], facts: [{ id: 'a', text: 'x', source: { ...source, saved_by: 'agent' } }] }] }],
    ['a time that is no text', { repositories: [{ ...body.repositories[0], facts: [{ id: 'a', text: 'x', source: { ...source, at: 7 } }] }] }],
    ['a project with no id', { ...body, projects: [{ ...body.projects[0], project_id: '' }] }],
    ['a project lesson with no text', { ...body, projects: [{ ...body.projects[0], lessons: [{ id: 'a', text: '', source }] }] }],
    ['projects that are no list', { ...body, projects: {} }],
    ['a command that is no text', { repositories: [{ ...body.repositories[0], facts: [{ id: 'a', text: 'x', source: { ...source, command: 7 } }] }] }],
  ])('refuses %s', (_name, value) => {
    expect(() => parseRepositoryMemory(value)).toThrow(MalformedBody);
  });

  it('reads the route, and no repositories from a sidecar without it', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(JSON.stringify(body)));
    expect(await fetchRepositoryMemory(new AbortController().signal, 'signed_in')).toEqual({ kind: 'read', ...body });
    expect(authFetch).toHaveBeenCalledWith('http://localhost/api/v1/factory/memory/repositories', expect.anything());
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('{"detail":"Not Found"}', { status: 404 }));
    expect(await fetchRepositoryMemory(new AbortController().signal, 'signed_in')).toEqual({ kind: 'read', repositories: [], projects: [] });
  });

  it('reads nobody signed in, with no request, while desktop main says Factory is signed out', async () => {
    expect(await fetchRepositoryMemory(new AbortController().signal, 'signed_out')).toEqual({ kind: 'signedOut' });
    expect(authFetch).not.toHaveBeenCalled();
  });

  /* Main decides who is signed in, so the sidecar's 401 alone is a failed read. */
  it.each([
    ['signed_in', 'signed_in_account_required', '{"detail":"signed_in_account_required"}'],
    ['signed_in', 'another detail', '{"detail":"window_proof_required"}'],
    ['signed_in', 'no detail', '{}'],
    ['signed_in', 'a body that is no JSON', 'Unauthorized'],
    ['unknown', 'signed_in_account_required', '{"detail":"signed_in_account_required"}'],
  ] as const)('fails a 401 while the account is %s, with %s, rather than reading it as nobody signed in', async (account, _case, text) => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(text, { status: 401 }));
    await expect(fetchRepositoryMemory(new AbortController().signal, account)).rejects.toThrow('401');
  });

  it('fails a read the sidecar refuses, rather than showing no facts', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('{"detail":"signed_in_account_required"}', { status: 500 }));
    await expect(fetchRepositoryMemory(new AbortController().signal, 'signed_in')).rejects.toThrow('500');
  });

  it('removes one fact by its repository and id, and returns the new version', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(JSON.stringify({ version: 4 })));
    expect(await removeRepositoryFact('github.com/mindsdb/cowork-server', 'a'.repeat(64))).toBe(4);
    expect(authFetch).toHaveBeenCalledOnce();
    expect(authFetch).toHaveBeenCalledWith('http://localhost/api/v1/factory/memory/repositories/remove', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'github.com/mindsdb/cowork-server', fact_id: 'a'.repeat(64) }),
    });
    vi.mocked(authFetch).mockResolvedValueOnce(new Response('{"detail":"gone"}', { status: 404 }));
    await expect(removeRepositoryFact('github.com/mindsdb/cowork-server', 'a'.repeat(64))).rejects.toThrow('404');
  });

  it("removes one saved lesson by its project's id, never naming a repository", async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(JSON.stringify({ version: 8 })));
    expect(await removeProjectLesson(body.projects[0].project_id, 'c'.repeat(64))).toBe(8);
    expect(authFetch).toHaveBeenCalledWith('http://localhost/api/v1/factory/memory/repositories/remove', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: body.projects[0].project_id, fact_id: 'c'.repeat(64) }),
    });
  });
});
