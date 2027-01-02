import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SubSessionStartRequest } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { MalformedBody } from '../health/parseHelpers';
import { askForReport, readSubSessionOpening, startMayStand, startSubSession } from './subSessionRequests';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const host = vi.hoisted(() => ({ ask: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), askFactorySubSessionForReport: host.ask,
}));

afterEach(() => { vi.resetAllMocks(); });

const signal = new AbortController().signal;
function answer(body: unknown, status = 200) {
  vi.mocked(authFetch).mockResolvedValue(new Response(status === 204 ? null : JSON.stringify(body), { status }));
}

describe('the popover opening', () => {
  const opening = {
    root_agent: 'build', numbers: [1], forks: true, parent_conversation_empty: false, may_write: true, folder: 'worktrees',
    harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false,
  };

  it('reads what the sub-session would be, on the agent it starts from', async () => {
    answer(opening);
    expect(await readSubSessionOpening('s 1', signal)).toEqual(opening);
    expect(vi.mocked(authFetch).mock.calls[0][0]).toBe('http://localhost/api/v1/factory/sessions/s%201/sub-session');
  });

  it.each([
    [409, { reason: 'work_item_closed' }, 'work_item_closed'], [404, { reason: 'unknown_session' }, 'unknown_session'],
    [409, { reason: 'something_new' }, null], [500, {}, null],
  ])('names why an agent takes none (%s %o)', async (status, body, reason) => {
    answer(body, status);
    await expect(readSubSessionOpening('s1', signal)).rejects.toMatchObject({ status, reason });
  });

  it.each([{ root_agent: 'coordinator' }, { numbers: [] }, { forks: 'yes' }, { folder: 'elsewhere' }, { harness: 'other' }])(
    'refuses a body out of shape (%o)', async (wrong) => {
      answer({ ...opening, ...wrong });
      await expect(readSubSessionOpening('s1', signal)).rejects.toThrow(MalformedBody);
    });
});

describe('the start', () => {
  const request: SubSessionStartRequest = {
    request_id: '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55', parent_session_id: 's1', passage: { text: 'fails on empty input', source: 'chat' },
    note: null, model: null, effort: null, ultracode: false, forks: true, may_write: true, memory_level: null,
  };

  it('posts the request as the popover holds it and answers the ask to launch', async () => {
    const receipt = { proposal_ask_id: 'ask-1', opened_seq: 7, work_item_id: 'w1' };
    answer(receipt, 201);
    expect(await startSubSession(request)).toEqual(receipt);
    const [url, init] = vi.mocked(authFetch).mock.calls[0];
    expect(url).toBe('http://localhost/api/v1/factory/sub-sessions');
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify(request), signal: expect.any(AbortSignal) });
  });

  it('stops waiting for a start that never answers, which may stand', async () => {
    const limit = AbortSignal.abort(new DOMException('Too slow', 'TimeoutError'));
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => { throw (init?.signal as AbortSignal).reason; });
    const error = await startSubSession(request).catch((reason: unknown) => reason);
    expect(startMayStand(error)).toBe(true);
    /* Longer than the 120 seconds the sidecar gives Git for one repository. */
    expect(timeout.mock.calls[0][0]).toBeGreaterThan(120_000);
    timeout.mockRestore();
  });

  it.each([[500, true], [409, false], [404, false]])('may stand after a %s: %s', async (status, stands) => {
    answer({ reason: 'opening_changed' }, status);
    expect(startMayStand(await startSubSession(request).catch((reason: unknown) => reason))).toBe(stands);
  });

  it('says when the start would be another than the popover showed', async () => {
    answer({ reason: 'opening_changed' }, 409);
    await expect(startSubSession(request)).rejects.toMatchObject({ reason: 'opening_changed' });
  });
});

it("carries Git's own error when Git couldn't read the branch", async () => {
  answer({ reason: 'folder_unavailable', git: 'fatal: not a git repository' }, 409);
  await expect(readSubSessionOpening('s1', signal)).rejects.toMatchObject({ reason: 'folder_unavailable', git: 'fatal: not a git repository' });
});

describe('Report to {agent}', () => {
  it.each([
    [{ kind: 'typed', id: 'r', agentName: 'a', state: 'typed' }, { kind: 'asked' }],
    [{ kind: 'queued', id: 'r', agentName: 'a', reason: 'needs_you' }, { kind: 'queued' }],
    [{ kind: 'refused', refusal: 'no_agent' }, { kind: 'refused', reason: 'no_agent' }],
    [{ kind: 'failed', failure: 'unavailable' }, { kind: 'failed' }],
  ])("goes through desktop main's queue for a hosted agent (%o)", async (outcome, asked) => {
    host.ask.mockResolvedValue(outcome);
    for (const harness of ['claude_code', 'codex_tab'] as const) expect(await askForReport({ session_id: 's1', harness })).toEqual(asked);
    expect(authFetch).not.toHaveBeenCalled();
  });

  it.each([
    [204, null, { kind: 'asked' }], [404, { reason: 'unknown_session' }, { kind: 'refused', reason: 'not_found' }],
    [409, { reason: 'agent_stopped' }, { kind: 'refused', reason: 'agent_stopped' }], [409, { reason: 'line_not_sent' }, { kind: 'failed' }],
    [500, {}, { kind: 'failed' }],
  ])('goes through the sidecar for every other agent (%s %o)', async (status, body, asked) => {
    for (const harness of ['codex_engine', 'anton'] as const) {
      answer(body, status);
      expect(await askForReport({ session_id: 's1', harness })).toEqual(asked);
    }
    expect(host.ask).not.toHaveBeenCalled();
    expect(vi.mocked(authFetch).mock.calls[0]).toEqual([
      'http://localhost/api/v1/factory/sessions/s1/sub-session/report', expect.objectContaining({ method: 'POST' }),
    ]);
  });
});
