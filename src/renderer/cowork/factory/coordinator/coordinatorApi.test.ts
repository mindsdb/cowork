import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { FLOW_AGENTS, SESSION_STATES, type FactoryCoordinator, type FactoryCoordinatorStartRequest } from '../../../../shared/factory-contract';
import { StartRequestError } from '../start/startRequest';
import { CoordinatorAnswerUnreadable, parseCoordinator, readCoordinator, startCoordinator } from './coordinatorApi';

vi.mock('../../api', () => ({ BASE: '/api/v1', authFetch: vi.fn() }));
const signal = new AbortController().signal;
const running: FactoryCoordinator = {
  project_id: 'p 1', name: 'alpha coordinator',
  coordinator: {
    session_id: 's1', name: 'alpha coordinator', state: 'working', launched_at: '2026-12-01T09:30:00Z', launch_seq: 2, harness: 'claude_code',
    left_stopped: false,
  },
  replies: [{ id: 'm1', sender: 'alpha coordinator', subject: 'Work item 12', body: 'Build needs your go.', sent_at: '2026-12-01T09:31:00Z' }],
  started: [{ ask_id: 'a1', flow_agent: 'review', work_item_id: '00000012-0000-4000-8000-000000000012', work_item_title: 'Add retry to the sync job', started_at: '2026-12-01T09:32:00Z' }],
};
const request: FactoryCoordinatorStartRequest = {
  request_id: '54743143-a731-49f5-85fa-3fa0f8483dc7', project_id: 'p 1',
  pick: { model: 'opus', effort: 'high', ultracode: false }, memory_level: 'warning',
};

beforeEach(() => vi.mocked(authFetch).mockReset());

describe("the project's coordinator", () => {
  it('reads the coordinator of the one project asked for', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json(running));
    await expect(readCoordinator('p 1', signal)).resolves.toEqual(running);
    expect(vi.mocked(authFetch).mock.calls[0][0]).toBe('/api/v1/factory/coordinator?project_id=p%201');
    expect(parseCoordinator({ project_id: 'p 1', name: 'alpha coordinator', coordinator: null, replies: [], started: [] }, 'p 1'))
      .toEqual({ project_id: 'p 1', name: 'alpha coordinator', coordinator: null, replies: [], started: [] });
    for (const launch_mode of ['own_login', 'mindshub', null]) {
      const saved = { ...running.coordinator, harness: 'claude_code', launch_mode };
      expect(parseCoordinator({ ...running, coordinator: saved }, 'p 1').coordinator).toEqual(saved);
    }
    /* Leave it stopped reads as itself, and an earlier sidecar's answer,
       which omits it, reads as not left stopped. */
    const leftStopped = { ...running.coordinator!, state: 'stopped', left_stopped: true };
    expect(parseCoordinator({ ...running, coordinator: leftStopped }, 'p 1').coordinator?.left_stopped).toBe(true);
    const { left_stopped: _omitted, ...earlier } = running.coordinator!;
    expect(parseCoordinator({ ...running, coordinator: earlier }, 'p 1').coordinator?.left_stopped).toBe(false);
    /* Each state and agent the sidecar names reads as itself. */
    for (const state of SESSION_STATES) {
      expect(parseCoordinator({ ...running, coordinator: { ...running.coordinator, state } }, 'p 1').coordinator?.state).toBe(state);
    }
    for (const flowAgent of FLOW_AGENTS) {
      expect(parseCoordinator({ ...running, started: [{ ...running.started[0], flow_agent: flowAgent }] }, 'p 1').started[0].flow_agent)
        .toBe(flowAgent);
    }
  });

  it('reads a held Replace, a refused one and the note a Replace started from', () => {
    const hold = { code: 'checks', go: null, reason: null, checks: [{ code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } }] };
    const card = { ask_id: 'a', session_id: 's1', kind: 'coordinator_replace', stage: 'held', note: null, stopped_at: null, hold };
    expect(parseCoordinator({ ...running, lifecycle: card }, 'p 1').lifecycle).toEqual(card);
    const restart = { ask_id: 'r', session_id: 's1', kind: 'coordinator_restart', stage: 'offer', note: null,
      stopped_at: '2026-12-01T09:40:00Z', replace_refused: 'note_changed' };
    expect(parseCoordinator({ ...running, lifecycle: restart }, 'p 1').lifecycle).toEqual(restart);
    const startedFrom = { page_id: 'pg_1', version: 4, writer_name: 'coord-mindsdb', written_at: '2026-12-01T09:29:00Z' };
    expect(parseCoordinator({ ...running, coordinator: { ...running.coordinator, started_from: startedFrom } }, 'p 1')
      .coordinator?.started_from).toEqual(startedFrom);
  });

  it.each([
    ['a held card with no hold', { ...running, lifecycle: { ask_id: 'a', session_id: 's1', kind: 'coordinator_replace',
      stage: 'held', note: null, stopped_at: null } }],
    ['a hold on a card still starting', { ...running, lifecycle: { ask_id: 'a', session_id: 's1', kind: 'coordinator_replace',
      stage: 'starting', note: null, stopped_at: null, hold: { code: 'launch_failed', go: null, checks: [] } } }],
    ['a refusal the sidecar never names', { ...running, lifecycle: { ask_id: 'r', session_id: 's1', kind: 'coordinator_restart',
      stage: 'offer', note: null, stopped_at: null, replace_refused: 'too_long' } }],
    ['a review stage, which no sidecar sends now', { ...running, lifecycle: { ask_id: 'a', session_id: 's1',
      kind: 'coordinator_replace', stage: 'review', note: null, stopped_at: null } }],
    ['a start from a note with no version', { ...running, coordinator: { ...running.coordinator,
      started_from: { page_id: 'pg_1', version: 0, writer_name: 'coord-mindsdb', written_at: '2026-12-01T09:29:00Z' } } }],
    ['another project', { ...running, project_id: 'p2' }],
    ['no name', { ...running, name: '' }],
    ['a session with no id', { ...running, coordinator: { ...running.coordinator, session_id: '' } }],
    ['an empty state', { ...running, coordinator: { ...running.coordinator, state: '' } }],
    ['a card for the wrong session', { ...running, lifecycle: { ask_id: 'a', session_id: 'someone-else',
      kind: 'coordinator_replace', stage: 'offer', note: null, stopped_at: null } }],
    ['no state', { ...running, coordinator: { ...running.coordinator, state: null } }],
    ['a state the sidecar never names', { ...running, coordinator: { ...running.coordinator, state: 'busy' } }],
    ['a launch time that is no time', { ...running, coordinator: { ...running.coordinator, launched_at: 'soon' } }],
    ['no launch seq', { ...running, coordinator: { ...running.coordinator, launch_seq: undefined } }],
    ['a launch seq that is no whole number', { ...running, coordinator: { ...running.coordinator, launch_seq: 2.5 } }],
    ['a launch seq below 1', { ...running, coordinator: { ...running.coordinator, launch_seq: 0 } }],
    ['a harness that runs no tab', { ...running, coordinator: { ...running.coordinator, harness: 'codex_engine' } }],
    ['an unknown Claude payer', { ...running, coordinator: { ...running.coordinator, harness: 'claude_code', launch_mode: 'unknown' } }],
    ['a Claude payer on Codex', { ...running, coordinator: { ...running.coordinator, harness: 'codex_tab', launch_mode: 'mindshub' } }],
    ['a left stopped that is no boolean', { ...running, coordinator: { ...running.coordinator, left_stopped: 'yes' } }],
    ['no coordinator field', { project_id: 'p 1', name: 'alpha coordinator', replies: [], started: [] }],
    ['no replies field', { project_id: 'p 1', name: 'alpha coordinator', coordinator: null, started: [] }],
    ['no started field', { project_id: 'p 1', name: 'alpha coordinator', coordinator: null, replies: [] }],
    ['a reply with no sender', { ...running, replies: [{ ...running.replies[0], sender: '' }] }],
    ['a reply with no body', { ...running, replies: [{ ...running.replies[0], body: undefined }] }],
    ['a reply time that is no time', { ...running, replies: [{ ...running.replies[0], sent_at: 'soon' }] }],
    ['a start with no role', { ...running, started: [{ ...running.started[0], flow_agent: '' }] }],
    ['a start with a role the sidecar never names', { ...running, started: [{ ...running.started[0], flow_agent: 'planner' }] }],
    ['a start with no work item title', { ...running, started: [{ ...running.started[0], work_item_title: null }] }],
    ['a start time that is no time', { ...running, started: [{ ...running.started[0], started_at: 'soon' }] }],
  ])('refuses an answer with %s', (_label, body) => {
    expect(() => parseCoordinator(body, 'p 1')).toThrow(CoordinatorAnswerUnreadable);
  });

  it('rejects a sidecar without the route and a failed read', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(readCoordinator('p 1', signal)).rejects.toThrow(CoordinatorAnswerUnreadable);
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(null, { status: 500 }));
    await expect(readCoordinator('p 1', signal)).rejects.toThrow('500');
  });
});

describe("the coordinator's start", () => {
  it('posts the request once to the sidecar, with no abort signal, and returns its receipt', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json({ proposal_ask_id: 'ask7', name: 'alpha coordinator' }, { status: 201 }));
    await expect(startCoordinator(request)).resolves.toEqual({
      kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' },
    });
    /* A closed panel can't cut off a start whose go the sidecar records. */
    expect(authFetch).toHaveBeenCalledExactlyOnceWith(new URL('/api/v1/factory/coordinator', window.location.href).href, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    });
  });

  it('reads the running refusal as a coordinator that already runs', async () => {
    vi.mocked(authFetch).mockResolvedValue(Response.json({ reason: 'coordinator_running' }, { status: 409 }));
    await expect(startCoordinator(request)).resolves.toEqual({ kind: 'running' });
  });

  it.each([
    [401, { detail: 'invalid_token' }, 'Sign in to Cowork and try again.'],
    /* Desktop main says whether Factory is signed out, and Start is off then. */
    [401, { detail: 'factory_assertion_required' }, 'Couldn’t start the coordinator. Try again.'],
    [401, { detail: 'signed_in_account_required' }, 'Couldn’t start the coordinator. Try again.'],
    [403, { detail: 'window_proof_required' }, 'Reopen the coordinator’s page in the Cowork window and try again.'],
    [404, { detail: 'project_not_found' }, 'Choose an available Project and try again.'],
    [422, { detail: 'Clone this repository to start an agent on it.' }, 'Clone this repository to start an agent on it.'],
    [422, { detail: 'Repository api (repo_1) is missing its default branch' }, 'Check the Project’s repository settings, then try again.'],
  ])('words a %s refusal the user can act on', async (status, body, message) => {
    vi.mocked(authFetch).mockResolvedValue(Response.json(body, { status }));
    const error = await startCoordinator(request).catch(cause => cause);
    expect(error).toBeInstanceOf(StartRequestError);
    expect(error.message).toBe(message);
  });

  it.each([
    [409, { reason: 'start_request_conflict' }],
    [409, { detail: 'coordinator_running' }],
    [422, { detail: [{ msg: 'Field required' }] }],
    [500, {}],
  ])('words any other %s refusal as a failed start', async (status, body) => {
    vi.mocked(authFetch).mockResolvedValue(Response.json(body, { status }));
    const error = await startCoordinator(request).catch(cause => cause);
    expect(error).toBeInstanceOf(StartRequestError);
    expect(error.message).toBe('Couldn’t start the coordinator. Try again.');
  });

  it('throws an incomplete receipt', async () => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ proposal_ask_id: 'ask7' }, { status: 201 }));
    await expect(startCoordinator(request)).rejects.toThrow(CoordinatorAnswerUnreadable);
  });
});
