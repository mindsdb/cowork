import { beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { createStartWorkItem, readStartPrefill, StartCreateRefused } from './startRequest';
import type { FactoryStartRequest } from '../../../../shared/factory-contract';

vi.mock('../../api', () => ({ BASE: '/api/v1', authFetch: vi.fn() }));
const request: FactoryStartRequest = {
  request_id: '54743143-a731-49f5-85fa-3fa0f8483dc7', project_id: 'c276af9a-b700-44ec-b9c0-3070c9c72646',
  text: 'Investigate $(id) https://github.com/mindsdb/cowork/issues/45', work_kind: 'debug',
  pick: { model: null, effort: 'high', ultracode: false }, memory_level: 'warning',
};
const signal = new AbortController().signal;
const receipt = { id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', proposal_ask_id: 'proposal:12' };

beforeEach(() => vi.mocked(authFetch).mockReset());

const opening = {
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'low', ultracode: false, mode: 'manual' },
  prefill_source: 'kind_of_work_table',
};

it('reads the resolved pick for the selected project, kind, and launchable harness', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json(opening));
  await expect(readStartPrefill('project / one', 'docs', signal, 'claude_code')).resolves.toEqual(opening);
  const url = new URL(String(vi.mocked(authFetch).mock.calls[0][0]));
  expect(url.pathname).toBe('/api/v1/factory/kind-of-work/prefill');
  expect(Object.fromEntries(url.searchParams)).toEqual({ project_id: 'project / one', work_kind: 'docs', harness: 'claude_code' });
  expect(authFetch).toHaveBeenCalledExactlyOnceWith(url.href, { signal });
});

it('reads the picks with no kind by leaving out the kind', async () => {
  const userDefault = { ...opening, prefill_source: 'user_default' };
  vi.mocked(authFetch).mockResolvedValue(Response.json(userDefault));
  await expect(readStartPrefill('alpha', null, signal, 'claude_code')).resolves.toEqual(userDefault);
  const url = new URL(String(vi.mocked(authFetch).mock.calls[0][0]));
  expect(url.searchParams.has('work_kind')).toBe(false);
  expect(Object.fromEntries(url.searchParams)).toEqual({ project_id: 'alpha', harness: 'claude_code' });
});

it('only accepts an engine row on the unrestricted read or an explicit engine selection', async () => {
  const engine = { ...opening, prefill: { ...opening.prefill, harness: 'codex_engine', launch_mode: null,
    model: 'gpt-sol-6-1', effort: 'minimal' } };
  vi.mocked(authFetch).mockImplementation(async () => Response.json(engine));
  await expect(readStartPrefill('alpha', 'tests', signal)).resolves.toEqual(engine);
  expect(new URL(String(vi.mocked(authFetch).mock.calls[0][0])).href).not.toContain('harness=');
  await expect(readStartPrefill('alpha', 'tests', signal, 'codex_engine')).resolves.toEqual(engine);
  await expect(readStartPrefill('alpha', 'tests', signal, 'claude_code')).rejects.toThrow();
});

it('reads a saved hosted Claude opening', async () => {
  const hosted = { ...opening, prefill: { ...opening.prefill, launch_mode: 'mindshub' } };
  vi.mocked(authFetch).mockResolvedValue(Response.json(hosted));
  await expect(readStartPrefill('project', 'docs', signal)).resolves.toEqual(hosted);
});

it.each([
  { ...opening, prefill: { ...opening.prefill, harness: 'anton' } },
  { ...opening, prefill: { ...opening.prefill, harness: 'codex_tab', launch_mode: 'mindshub' } },
  { ...opening, prefill: { ...opening.prefill, effort: 'unrecognized' } },
  { ...opening, prefill: { ...opening.prefill, mode: 'auto' } },
  { ...opening, prefill: { ...opening.prefill, harness: 'codex_engine', launch_mode: null, ultracode: true } },
  { ...opening, prefill_source: 'unrecognized' },
])('rejects an unusable opening', async result => {
  vi.mocked(authFetch).mockResolvedValue(Response.json(result));
  await expect(readStartPrefill('project', 'docs', signal)).rejects.toThrow('Couldn’t load the starting picks.');
});

it('posts the unmodified text and picks exactly once to Cowork’s own sidecar, and takes a receipt with no number', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json(receipt, { status: 201 }));
  await expect(createStartWorkItem(request, signal)).resolves.toEqual(receipt);
  expect(authFetch).toHaveBeenCalledExactlyOnceWith(new URL('/api/v1/factory/work-items', window.location.href).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  });
});

it('propagates the sidecar refusal and never converts an incomplete receipt to a launch', async () => {
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ detail: 'window_proof_required' }, { status: 403 }));
  await expect(createStartWorkItem(request, signal)).rejects.toThrow('Reopen Start work in the Cowork window and try again.');
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ id: receipt.id }));
  await expect(createStartWorkItem(request, signal)).rejects.toThrow('Couldn’t start this work item. Try again.');
});

it.each([
  [401, 'signed_in_account_required', 'Sign in to Cowork and try again.'],
  [404, 'project_not_found', 'Choose an available Project and try again.'],
])('offers an actionable message for a refused create (%s)', async (status, detail, message) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail }, { status: Number(status) }));
  const error = await createStartWorkItem(request, signal).catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.message).toBe(message);
});

it.each([
  ['update_page_not_found', 'This page is no longer in the Library. Remove its address to start without it.'],
  ['update_page_not_in_text', 'The page’s address is no longer in the text, so the agent would start without it. Start again.'],
] as const)('names the refusal of the page a Start would update (%s)', async (detail, message) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail }, { status: 422 }));
  const error = await createStartWorkItem({ ...request, update_page_id: 'pg_0123456789abcdef0123456789abcdef' }, signal)
    .catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.message).toBe(message);
  expect(error.refusal).toBe(detail);
});

it('keeps the generic 422 sentence, and no page refusal, for any other invalid Start', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'work_kind is invalid' }, { status: 422 }));
  const error = await createStartWorkItem(request, signal).catch(cause => cause);
  expect(error).toBeInstanceOf(StartCreateRefused);
  expect(error.message).toBe('Check the description and the Project’s repository settings, then try again.');
  expect(error.refusal).toBeNull();
});
