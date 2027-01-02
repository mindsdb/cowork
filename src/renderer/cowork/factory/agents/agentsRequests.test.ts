import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EndAgentResult } from '../../../../shared/factory-launch';
import { authFetch } from '../../api';
import { MalformedBody } from '../health/parseHelpers';
import { RECORDS_DELETE_CLEANUP_FAILED, SESSION_RECORDS_PATH } from '../../../../shared/factory-contract';
import { FACTORY_READ_TIMEOUT_MS } from '../factoryRead';
import { onRecordsDelete, type RecordsDelete } from '../records/recordsDeletes';
import {
  AgentsRequestFailed, closeCheckPath, deleteRecords, endAgent, keepRunning, keepRunningPath, readAgentsPreferences, readCloseCheck,
  recordsPath, RECORDS_DELETE_TIMEOUT_MS, saveAgentsPreferences,
} from './agentsRequests';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const launch = vi.hoisted(() => ({
  endAgent: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndAgentResult>>(async () => ({ ok: true })),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { endAgent: launch.endAgent },
}));

afterEach(() => { vi.resetAllMocks(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const check = {
  session_id: 's1', name: 'build-12', open_asks: [{ ask_id: 'a1', kind: 'permission', summary: 'Push?' }],
  running_turn: false, background_tasks: 1, recurring_crons: 0, pending_wakeups: 2, closes_question: true,
};

function answer(body: unknown, status = 200) {
  vi.mocked(authFetch).mockResolvedValue(json(body, status));
}

describe("the Agents list's session routes", () => {
  it("build the contract's close-check and keep paths under BASE, with the id as one segment", () => {
    expect(closeCheckPath('s 1/2')).toBe('/factory/sessions/s%201%2F2/close-check');
    expect(keepRunningPath('s 1/2')).toBe('/factory/sessions/s%201%2F2/close-request/keep');
  });

  it('reads a close check at its path, with the pending wakeups beside the other counts', async () => {
    answer(check);
    const read = await readCloseCheck('s1', new AbortController().signal);
    expect(read).toEqual(check);
    expect(vi.mocked(authFetch).mock.calls[0][0]).toBe('http://localhost/api/v1/factory/sessions/s1/close-check');
  });

  it("reads the files a sub-session's end loses, and leaves them off every other check", async () => {
    answer({ ...check, uncommitted_files: ['src/a.py'], uncommitted_count: 21 });
    expect(await readCloseCheck('s1', new AbortController().signal)).toEqual({ ...check, uncommitted_files: ['src/a.py'], uncommitted_count: 21 });
    answer({ ...check, unread_folders: ['api'] });
    expect(await readCloseCheck('s1', new AbortController().signal)).toEqual({ ...check, unread_folders: ['api'] });
    answer({ ...check, unread_folders: 'api' });
    await expect(readCloseCheck('s1', new AbortController().signal)).rejects.toThrow(MalformedBody);
    answer({ ...check, uncommitted_count: 'many' });
    await expect(readCloseCheck('s1', new AbortController().signal)).rejects.toThrow(MalformedBody);
  });

  /* The sidecar sends a Claude Code agent's own question's texts, and leaves
     the key off every other ask, as it does a draft PR's. */
  it("reads a Claude Code question's texts, and an ask whose texts are null as one without them", async () => {
    const question = { ask_id: 'q1', kind: 'question', summary: 'AskUserQuestion', question_texts: ['Which checks run?', ''] };
    answer({ ...check, open_asks: [question, { ...check.open_asks[0], question_texts: null }] });
    const read = await readCloseCheck('s1', new AbortController().signal);
    expect(read.open_asks).toEqual([question, check.open_asks[0]]);
    expect(read.open_asks[1]).not.toHaveProperty('question_texts');
  });

  it('reads what a Linear ask writes, and leaves it off every other ask', async () => {
    const linear = (['ticket', 'sub_issues', 'update'] as const).map(kind => (
      { ask_id: kind, kind: 'reaches_people', summary: 'Write to Linear', linear_kind: kind }));
    answer({ ...check, open_asks: [...linear, { ...check.open_asks[0], linear_kind: null }] });
    const read = await readCloseCheck('s1', new AbortController().signal);
    expect(read.open_asks).toEqual([...linear, check.open_asks[0]]);
    expect(read.open_asks[3]).not.toHaveProperty('linear_kind');
  });

  it('reads a close check from a sidecar that sends no closes_question as one whose End closes nothing more', async () => {
    const { closes_question: _omitted, ...older } = check;
    answer(older);
    expect((await readCloseCheck('s1', new AbortController().signal)).closes_question).toBe(false);
  });

  it.each([
    ['a closes_question that is not a boolean', { ...check, closes_question: 'yes' }],
    ['a null closes_question', { ...check, closes_question: null }],
    ['no pending wakeups', { ...check, pending_wakeups: undefined }],
    ['negative pending wakeups', { ...check, pending_wakeups: -1 }],
    ['fractional pending wakeups', { ...check, pending_wakeups: 1.5 }],
    ['an ask that is not an object', { ...check, open_asks: ['a1'] }],
    ["a question's texts that are not a list", { ...check, open_asks: [{ ...check.open_asks[0], question_texts: 'Which checks run?' }] }],
    ["a question's text that is not a string", { ...check, open_asks: [{ ...check.open_asks[0], question_texts: ['Which checks run?', 2] }] }],
    ['a Linear ask that writes something else', { ...check, open_asks: [{ ...check.open_asks[0], linear_kind: 'comment' }] }],
    ['a list for a body', [check]],
    ['null for a body', null],
  ])('refuses a close check with %s', async (_name, body) => {
    answer(body);
    await expect(readCloseCheck('s1', new AbortController().signal)).rejects.toThrow(MalformedBody);
  });

  it('treats a 404 as no such agent', async () => {
    answer({ detail: 'session_not_found' }, 404);
    const read = readCloseCheck('s1', new AbortController().signal);
    await expect(read).rejects.toBeInstanceOf(AgentsRequestFailed);
    await expect(read).rejects.toMatchObject({ status: 404 });
  });

  it('posts keep running to its path, and throws on a refusal', async () => {
    vi.mocked(authFetch).mockResolvedValue(new Response(null, { status: 204 }));
    await keepRunning('s1');
    expect(vi.mocked(authFetch).mock.calls[0][0]).toBe('http://localhost/api/v1/factory/sessions/s1/close-request/keep');
    expect(vi.mocked(authFetch).mock.calls[0][1]).toMatchObject({ method: 'POST' });
    answer({ detail: 'close_request_not_found' }, 404);
    await expect(keepRunning('s1')).rejects.toBeInstanceOf(AgentsRequestFailed);
  });
});

describe("the Agents list's saved view", () => {
  it('loads and saves an Anton harness filter', async () => {
    answer({ work_item_id: null, harness: 'anton', show_cost: false });
    await expect(readAgentsPreferences(new AbortController().signal))
      .resolves.toEqual({ work_item_id: null, harness: 'anton', show_cost: false });
    answer({ work_item_id: '00000001-0000-4000-8000-000000000001', harness: 'anton', show_cost: true });
    await expect(saveAgentsPreferences({ harness: 'anton' })).resolves.toEqual({ work_item_id: '00000001-0000-4000-8000-000000000001', harness: 'anton', show_cost: true });
    expect(vi.mocked(authFetch).mock.calls[1][1]).toMatchObject({ method: 'PATCH', body: JSON.stringify({ harness: 'anton' }) });
  });

  it('refuses a saved harness this build has no filter for', async () => {
    answer({ work_item_id: null, harness: 'gemini_cli', show_cost: false });
    await expect(readAgentsPreferences(new AbortController().signal)).rejects.toThrow(MalformedBody);
  });
});

describe('Delete records…', () => {
  it("builds the contract's records path under BASE, with the id as one segment", () => {
    expect(recordsPath('s 1/2')).toBe('/factory/sessions/s%201%2F2/records');
    expect('/api/v1' + recordsPath('s 1/2')).toBe(SESSION_RECORDS_PATH.replace('{session_id}', 's%201%2F2'));
  });

  it('sends DELETE to the records route under its own time bound, and reads a 204 as deleted', async () => {
    const bound = vi.spyOn(AbortSignal, 'timeout');
    vi.mocked(authFetch).mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deleteRecords('s1')).resolves.toEqual({ ok: true });
    const [url, init] = vi.mocked(authFetch).mock.calls[0];
    expect(url).toBe('http://localhost/api/v1/factory/sessions/s1/records');
    expect(init).toMatchObject({ method: 'DELETE' });
    /* The delete's scrub and checkpoint can outlast a read's bound, and a
       delete cut off by it may still finish. */
    expect(bound).toHaveBeenCalledExactlyOnceWith(RECORDS_DELETE_TIMEOUT_MS);
    expect(RECORDS_DELETE_TIMEOUT_MS).toBe(60_000);
    expect(RECORDS_DELETE_TIMEOUT_MS).toBeGreaterThan(FACTORY_READ_TIMEOUT_MS);
    expect(init?.signal).toBe(bound.mock.results[0].value);
    /* Desktop main adds the window's proof to the main window's requests;
       the window sends none of its own. */
    expect(init?.headers).toBeUndefined();
  });

  it.each([
    ['a running agent', 409, { detail: 'agent_running' }, 'agent_running'],
    ['an agent this account doesn’t hold', 404, { detail: 'unknown_agent' }, 'unknown_agent'],
    ['a delete that committed and whose cleanup failed', 500, { detail: RECORDS_DELETE_CLEANUP_FAILED }, RECORDS_DELETE_CLEANUP_FAILED],
  ])('passes the refusal for %s through', async (_name, status, body, reason) => {
    answer(body, status);
    await expect(deleteRecords('s1')).resolves.toEqual({ ok: false, reason });
  });

  it.each([
    ['a 200, which the route never answers', 200, {}],
    ['a 404 without the refusal, as from a sidecar without the route', 404, { detail: 'Not Found' }],
    ['a refusal under another status', 409, { detail: 'unknown_agent' }],
    ['no window proof', 403, { detail: 'window_proof_required' }],
    ['no signed-in owner', 401, { detail: 'signed_in_account_required' }],
    ['a server error', 500, { detail: 'boom' }],
    ['the cleanup failure under another status', 409, { detail: RECORDS_DELETE_CLEANUP_FAILED }],
    ['a body that isn’t JSON', 409, 'agent_running'],
  ])('reads %s as failed, naming no reason', async (_name, status, body) => {
    vi.mocked(authFetch).mockResolvedValue(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
    await expect(deleteRecords('s1')).resolves.toEqual({ ok: false, reason: 'failed' });
  });

  it('reads a network failure or the time bound as failed', async () => {
    vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(deleteRecords('s1')).resolves.toEqual({ ok: false, reason: 'failed' });
    vi.mocked(authFetch).mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'));
    await expect(deleteRecords('s1')).resolves.toEqual({ ok: false, reason: 'failed' });
  });

  /* A delete that failed or timed out may still have removed the rows, so
     the agent's Chat reads its history again whatever the answer. It says
     the delete committed on the answers that tell desktop main to drop the
     agent's unsent text: a 204, and the 500 that names
     RECORDS_DELETE_CLEANUP_FAILED. */
  it("tells the agent's Chat once the delete answers, deleted or not, and whether it committed", async () => {
    const heard: RecordsDelete[] = [];
    const stop = onRecordsDelete(scope => heard.push(scope));
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(null, { status: 204 }));
    await deleteRecords('s1');
    answer({ detail: 'agent_running' }, 409);
    await deleteRecords('s2');
    vi.mocked(authFetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await deleteRecords('s3');
    answer({ detail: RECORDS_DELETE_CLEANUP_FAILED }, 500);
    await deleteRecords('s4');
    answer({ detail: 'boom' }, 500);
    await deleteRecords('s5');
    vi.mocked(authFetch).mockRejectedValueOnce(new DOMException('The operation timed out.', 'TimeoutError'));
    await deleteRecords('s6');
    stop();
    expect(heard).toEqual([
      { kind: 'agent', sessionId: 's1', committed: true }, { kind: 'agent', sessionId: 's2', committed: false },
      { kind: 'agent', sessionId: 's3', committed: false }, { kind: 'agent', sessionId: 's4', committed: true },
      { kind: 'agent', sessionId: 's5', committed: false }, { kind: 'agent', sessionId: 's6', committed: false },
    ]);
  });
});

describe('End agent over the bridge', () => {
  it("forwards the confirm's ask ids, or null for a check that failed", async () => {
    await expect(endAgent('s1', ['a1', 'a2'])).resolves.toEqual({ ok: true });
    await endAgent('s1', []);
    await endAgent('s1', null);
    expect(launch.endAgent.mock.calls).toEqual([['s1', ['a1', 'a2']], ['s1', []], ['s1', null]]);
  });

  it("passes the sidecar's refusal for changed asks through", async () => {
    launch.endAgent.mockResolvedValueOnce({ ok: false, reason: 'close_check_changed' });
    await expect(endAgent('s1', [])).resolves.toEqual({ ok: false, reason: 'close_check_changed' });
  });

  it('reads a bridge call that throws as an end that changed nothing', async () => {
    launch.endAgent.mockRejectedValueOnce(new Error('no such method'));
    await expect(endAgent('s1', null)).resolves.toEqual({ ok: false, reason: 'failed' });
  });
});
