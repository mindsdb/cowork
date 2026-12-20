import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoordinatorLifecycle, FactoryCoordinator, FactoryCoordinatorSession } from '../../../../shared/factory-contract';
import type { LaunchResult } from '../../../../shared/factory-launch';

const host = vi.hoisted(() => ({
  launch: vi.fn(), resumeStopped: vi.fn() as ReturnType<typeof vi.fn> | undefined,
  supportsHostedClaude: vi.fn(), agents: vi.fn(), onOpened: vi.fn(),
}));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('./coordinatorApi', () => ({ readCoordinator: vi.fn(), startCoordinator: vi.fn() }));
vi.mock('../start/startRequest', () => ({ readStartPrefill: vi.fn() }));

import type { ResolvedStartPrefill } from '../start/firstStart';
import { readStartPrefill } from '../start/startRequest';
import { readCoordinator, startCoordinator } from './coordinatorApi';
import {
  bringCoordinator, bringCoordinatorForSend, coordinatorBringing, coordinatorStep, coordinatorTakesLine, failedLaunchKey, noClickStep, onCoordinatorBringing,
  readCoordinatorOnStart, replaceHoldsSends, sameCoordinatorStep, startAsCoordinatorBring, useCoordinatorOnStart, type CoordinatorRead,
} from './coordinatorOnStart';
import { heldCoordinatorStart } from './heldStart';

const PROJECT = '09aca8eb-f48a-46a9-8771-b97447cbd320';
const session: FactoryCoordinatorSession = {
  session_id: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'coord-alpha', state: 'stopped',
  launched_at: '2026-12-13T01:00:00Z', launch_seq: 7, harness: 'codex_tab', left_stopped: false,
};

/* The catalog whose Claude menu lists Opus 5.5, at every level. */
const catalog = {
  models: [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }],
  modelMeta: {
    modelProviders: { 'opus-5-5': 'anthropic' }, modelFamilies: { 'opus-5-5': 'opus' },
    modelEfforts: { 'opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh'] } },
  },
};
const opus = { model: 'claude-opus-5-5', effort: 'high', ultracode: false } as const;
const recommended: ResolvedStartPrefill = {
  prefill_source: 'recommended', prefill: { harness: 'claude_code', launch_mode: 'own_login', ...opus, mode: 'manual' },
};

beforeEach(() => {
  vi.resetAllMocks();
  host.resumeStopped = vi.fn();
  /* The start card's opening doesn't answer unless a test says so. */
  vi.mocked(readStartPrefill).mockRejectedValue(new TypeError('Failed to fetch'));
});

describe('coordinatorStep', () => {
  it('starts a coordinator when the project has none', () => {
    expect(coordinatorStep(null, false)).toEqual({ kind: 'start' });
  });

  it('resumes a Stopped coordinator whose process runs nowhere here', () => {
    expect(coordinatorStep(session, false)).toEqual({ kind: 'resume', session });
  });

  it('resumes a coordinator whose process failed', () => {
    expect(coordinatorStep({ ...session, state: 'failed' }, false)).toEqual({ kind: 'resume', session: { ...session, state: 'failed' } });
  });

  it('leaves a Stopped coordinator whose process still runs here', () => {
    expect(coordinatorStep(session, true)).toBeNull();
  });

  it.each(['starting', 'working', 'idle', 'needs_you', 'stopping'] as const)('leaves a coordinator that is %s', state => {
    expect(coordinatorStep({ ...session, state }, false)).toBeNull();
  });
});

describe('coordinatorTakesLine', () => {
  const claude = { ...session, harness: 'claude_code' as const };
  it.each([
    ['a coordinator Start starts', { step: { kind: 'start' as const }, coordinator: null }, null, true],
    ['an idle Claude Code coordinator', { step: null, coordinator: { ...claude, state: 'idle' as const } }, 'full', true],
    ['a working Claude Code coordinator', { step: null, coordinator: { ...claude, state: 'working' as const } }, 'full', true],
    ['a Codex tab coordinator Cowork watches fully', { step: null, coordinator: { ...session, state: 'idle' as const } }, 'full', true],
    ['a Stopped coordinator Start resumes', { step: { kind: 'resume' as const, session: claude }, coordinator: claude }, 'full', true],
    ['a Codex tab coordinator at telemetry', { step: null, coordinator: { ...session, state: 'idle' as const } }, 'telemetry', false],
    ['a Stopped Codex tab coordinator at telemetry that Start resumes', { step: { kind: 'resume' as const, session }, coordinator: session },
      'telemetry', false],
    ['a Stopped coordinator whose process still runs', { step: null, coordinator: claude }, 'full', false],
    ['a coordinator on its way to Stopped', { step: null, coordinator: { ...claude, state: 'stopping' as const } }, 'full', false],
    ['a failed coordinator whose process still runs', { step: null, coordinator: { ...claude, state: 'failed' as const } }, 'full', false],
    ['no coordinator and no step', { step: null, coordinator: null }, null, false],
  ])('answers for %s', (_label, read, watchLevel, takes) => {
    expect(coordinatorTakesLine(read, watchLevel)).toBe(takes);
  });

  /* Only a Codex tab takes no typed text at telemetry: Claude Code's level
     says nothing about its input. */
  it('takes the line from a Claude Code coordinator at any watch level', () => {
    expect(coordinatorTakesLine({ step: null, coordinator: { ...claude, state: 'idle' } }, 'telemetry')).toBe(true);
  });
});

describe('useCoordinatorOnStart', () => {
  beforeEach(() => {
    host.supportsHostedClaude.mockReturnValue(true);
    host.agents.mockResolvedValue([]);
    host.onOpened.mockReturnValue(() => {});
    vi.mocked(readCoordinator).mockRejectedValue(new Error('offline'));
  });

  /* A failed read at the click answers the tooltip's step with no
     coordinator: the click brings that step, and only a start of one
     prepares the work item. */
  it.each([
    ['a start', { kind: 'start' as const }, true],
    ['a resume', { kind: 'resume' as const, session }, false],
    ['no step', null, false],
  ])('answers the tooltip’s %s with no coordinator when the read at the click fails', async (_label, shown, prepares) => {
    const { result } = renderHook(() => useCoordinatorOnStart(PROJECT));
    const answer = await result.current.confirm(shown, new AbortController().signal);
    expect(answer).toEqual({ step: shown, coordinator: null });
    expect(coordinatorTakesLine(answer!, null)).toBe(prepares);
  });

  it('reads a failed read as no step and no coordinator', async () => {
    const { result } = renderHook(() => useCoordinatorOnStart(PROJECT));
    await waitFor(() => expect(result.current.read).toMatchObject({ step: null, coordinator: null }));
  });

  /* A coordinator's exit reaches the window before the sidecar records it,
     so the caller's rest revision, from the sidecar's snapshot, reads again
     once it has; the last answer stays until the new one comes. */
  it('reads again when the rest revision changes, keeping the last answer meanwhile', async () => {
    const running = { ...session, state: 'working' as const };
    const coordinator = (row: FactoryCoordinatorSession) => ({ project_id: PROJECT, name: 'coord-alpha', coordinator: row, replies: [], started: [] });
    vi.mocked(readCoordinator).mockResolvedValue(coordinator(running));
    host.agents.mockResolvedValue([{ sessionId: session.session_id, running: true }]);
    const { result, rerender } = renderHook(({ rest }) => useCoordinatorOnStart(PROJECT, rest), { initialProps: { rest: `${session.session_id}:false` } });
    await waitFor(() => expect(result.current.read).toMatchObject({ step: null, coordinator: running }));
    let answer!: (value: ReturnType<typeof coordinator>) => void;
    vi.mocked(readCoordinator).mockReturnValue(new Promise(resolve => { answer = resolve; }));
    host.agents.mockResolvedValue([]);
    rerender({ rest: `${session.session_id}:true` });
    await waitFor(() => expect(readCoordinator).toHaveBeenCalledTimes(2));
    expect(result.current.read).toMatchObject({ step: null, coordinator: running });
    answer(coordinator(session));
    await waitFor(() => expect(result.current.read).toMatchObject({ step: { kind: 'resume', session } }));
  });
});

describe('sameCoordinatorStep', () => {
  const resume = { kind: 'resume' as const, session };
  it.each([
    ['no step and no step', null, null, true],
    ['a start and a start', { kind: 'start' as const }, { kind: 'start' as const }, true],
    ['a resume of the same launch, failed since', resume, { kind: 'resume' as const, session: { ...session, state: 'failed' as const } }, true],
    ['no step and a start', null, { kind: 'start' as const }, false],
    ['a start and a resume', { kind: 'start' as const }, resume, false],
    ['a resume of another launch', resume, { kind: 'resume' as const, session: { ...session, launch_seq: 8 } }, false],
  ])('answers for %s', (_label, a, b, same) => {
    expect(sameCoordinatorStep(a, b)).toBe(same);
    expect(sameCoordinatorStep(b, a)).toBe(same);
  });
});

describe('bringCoordinator', () => {
  const started = { kind: 'started' as const, receipt: { proposal_ask_id: 'coordinator-ask', name: 'coord-alpha' } };

  it('starts one on the start card’s picks and launches its go', async () => {
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    await expect(bringCoordinator(PROJECT, { kind: 'start' })).resolves.toBe(true);
    expect(startCoordinator).toHaveBeenCalledWith({
      request_id: expect.any(String), project_id: PROJECT, pick: { model: null, effort: null, ultracode: false }, memory_level: null,
    });
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('coordinator-ask', undefined, { checkContext: { projectId: PROJECT, flowAgent: 'coordinator' } });
  });

  it('starts one on the pick its start card opens on for Claude Code', async () => {
    vi.mocked(readStartPrefill).mockResolvedValue(recommended);
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    await expect(bringCoordinator(PROJECT, { kind: 'start' }, [], catalog)).resolves.toBe(true);
    expect(readStartPrefill).toHaveBeenCalledExactlyOnceWith(PROJECT, null, expect.any(AbortSignal), 'claude_code');
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith({ request_id: expect.any(String), project_id: PROJECT, pick: opus, memory_level: null });
  });

  it('starts one on Claude Code’s own default where the menu lists no recommended model, as offline', async () => {
    vi.mocked(readStartPrefill).mockResolvedValue(recommended);
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    await expect(bringCoordinator(PROJECT, { kind: 'start' })).resolves.toBe(true);
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pick: { model: null, effort: null, ultracode: false } }));
  });

  it('starts one at the recommended model’s own default effort where the catalog’s model takes no such level', async () => {
    vi.mocked(readStartPrefill).mockResolvedValue(recommended);
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    const lower = { ...catalog, modelMeta: { ...catalog.modelMeta, modelEfforts: { 'opus-5-5': { efforts: ['low', 'medium'] } } } };
    await expect(bringCoordinator(PROJECT, { kind: 'start' }, [], lower)).resolves.toBe(true);
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pick: { ...opus, effort: null } }));
  });

  it('holds a refused go with the pick it recorded, and reads no opening to launch it again', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000005';
    vi.mocked(readStartPrefill).mockResolvedValue(recommended);
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'checks', checks: [] } });
    await expect(bringCoordinator(project, { kind: 'start' }, [], catalog)).resolves.toBe(false);
    expect(heldCoordinatorStart(project)).toEqual({ askId: 'coordinator-ask', pick: opus });
    /* A second refusal holds the same go, still with its pick. */
    host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'checks', checks: [] } });
    await expect(bringCoordinator(project, { kind: 'start' }, [], catalog)).resolves.toBe(false);
    expect(heldCoordinatorStart(project)).toEqual({ askId: 'coordinator-ask', pick: opus });
    expect(readStartPrefill).toHaveBeenCalledOnce();
    host.launch.mockResolvedValueOnce({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    await expect(bringCoordinator(project, { kind: 'start' }, [], catalog)).resolves.toBe(true);
    expect(heldCoordinatorStart(project)).toBeNull();
  });

  it.each(['mindshub', 'own_login', null, undefined] as const)('resumes a cold Claude coordinator on its saved payer %s', async launch_mode => {
    host.resumeStopped!.mockResolvedValue({ ok: true });
    const saved = { ...session, harness: 'claude_code' as const, launch_mode };
    await expect(bringCoordinator(PROJECT, { kind: 'resume', session: saved })).resolves.toBe(true);
    expect(host.resumeStopped).toHaveBeenCalledExactlyOnceWith(session.session_id, {
      launchSeq: session.launch_seq, harness: 'claude_code', ...(launch_mode === 'mindshub' && { hostedProjectId: PROJECT }),
    });
  });

  it('launches with the warnings the Start box showed, so only one it didn’t show holds the go', async () => {
    const warning = { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.283' } } as const;
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    await expect(bringCoordinator(PROJECT, { kind: 'start' }, [warning])).resolves.toBe(true);
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('coordinator-ask', undefined, {
      acknowledgedWarnings: [warning], checkContext: { projectId: PROJECT, flowAgent: 'coordinator' },
    });
  });

  it('counts one another start began as running, and launches nothing', async () => {
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'running' });
    await expect(bringCoordinator(PROJECT, { kind: 'start' })).resolves.toBe(true);
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('answers false when the launch is refused or the start throws', async () => {
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: false, refusal: { code: 'checks_failed' } });
    await expect(bringCoordinator(PROJECT, { kind: 'start' })).resolves.toBe(false);
    vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
    await expect(bringCoordinator(PROJECT, { kind: 'start' })).resolves.toBe(false);
  });

  it('resumes a Stopped one on its own launch and harness', async () => {
    host.resumeStopped!.mockResolvedValue({ ok: true });
    await expect(bringCoordinator(PROJECT, { kind: 'resume', session })).resolves.toBe(true);
    expect(host.resumeStopped).toHaveBeenCalledExactlyOnceWith(session.session_id, { launchSeq: 7, harness: 'codex_tab' });
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  it('counts a resume whose tab already runs as running', async () => {
    host.resumeStopped!.mockResolvedValue({ ok: false, reason: 'running' });
    await expect(bringCoordinator(PROJECT, { kind: 'resume', session })).resolves.toBe(true);
  });

  it.each([
    ['a tab row the sidecar hasn’t confirmed yet', { code: 'row_pending', sessionId: 's1' }, 'c4f1a2b3-0000-4000-8000-000000000001'],
    ['another start’s coordinator the go check found open', { code: 'go_refused', go: 'coordinator_running' }, 'c4f1a2b3-0000-4000-8000-000000000002'],
  ])('counts %s as running', async (_label, refusal, project) => {
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: false, refusal });
    await expect(bringCoordinator(project, { kind: 'start' })).resolves.toBe(true);
  });

  it('holds a go a launch check refused, and launches that go on the next Start rather than recording another', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000003';
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'checks', checks: [] } });
    await expect(bringCoordinator(project, { kind: 'start' })).resolves.toBe(false);
    expect(heldCoordinatorStart(project)).toEqual({ askId: 'coordinator-ask', pick: { model: null, effort: null, ultracode: false } });
    host.launch.mockResolvedValueOnce({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    await expect(bringCoordinator(project, { kind: 'start' })).resolves.toBe(true);
    expect(startCoordinator).toHaveBeenCalledOnce();
    expect(host.launch.mock.calls.map(call => call[0])).toEqual(['coordinator-ask', 'coordinator-ask']);
    expect(heldCoordinatorStart(project)).toBeNull();
  });

  it('sends a start whose answer was lost again with its request_id', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000004';
    vi.mocked(startCoordinator).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    await expect(bringCoordinator(project, { kind: 'start' })).resolves.toBe(false);
    await expect(bringCoordinator(project, { kind: 'start' })).resolves.toBe(true);
    const [first, second] = vi.mocked(startCoordinator).mock.calls.map(([body]) => body);
    expect(second).toEqual(first);
    /* Once answered, the next start is a new request. */
    vi.mocked(startCoordinator).mockResolvedValueOnce(started);
    await bringCoordinator(project, { kind: 'start' });
    expect(vi.mocked(startCoordinator).mock.calls[2][0].request_id).not.toBe(first.request_id);
  });

  it('answers false for a refused resume, and for a shell with no resume', async () => {
    host.resumeStopped!.mockResolvedValue({ ok: false, reason: 'not_found' });
    await expect(bringCoordinator(PROJECT, { kind: 'resume', session })).resolves.toBe(false);
    host.resumeStopped = undefined;
    await expect(bringCoordinator(PROJECT, { kind: 'resume', session })).resolves.toBe(false);
  });
});

describe('bringCoordinatorForSend', () => {
  const started = { kind: 'started' as const, receipt: { proposal_ask_id: 'coordinator-ask', name: 'coord-alpha' } };
  const listed: FactoryCoordinatorSession = { ...session, harness: 'claude_code', state: 'starting' };
  /* The sidecar's read of the project's coordinator, as GET /coordinator answers it. */
  const read = (coordinator: FactoryCoordinatorSession | null, lifecycle: CoordinatorLifecycle | null = null): FactoryCoordinator => ({
    project_id: PROJECT, name: 'coord-alpha', coordinator, lifecycle, replies: [], started: [],
  });
  const signal = () => new AbortController().signal;
  afterEach(() => vi.useRealTimers());

  it('starts one, then answers once the sidecar lists it, so the send finds it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    vi.mocked(readCoordinator).mockResolvedValueOnce(read(null)).mockResolvedValueOnce(read(null))
      .mockResolvedValue(read(listed));
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    const brought = bringCoordinatorForSend(PROJECT, catalog, signal());
    await vi.advanceTimersByTimeAsync(500);
    await expect(brought).resolves.toBe('ready');
    expect(startCoordinator).toHaveBeenCalledTimes(1);
    expect(readCoordinator).toHaveBeenCalledTimes(3);
  });

  it('answers starting when the sidecar doesn’t list the new one in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    vi.mocked(readCoordinator).mockResolvedValue(read(null));
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    const brought = bringCoordinatorForSend(PROJECT, catalog, signal());
    await vi.advanceTimersByTimeAsync(15_500);
    await expect(brought).resolves.toBe('starting');
  });

  it('resumes a Stopped one and answers at once, since the sidecar already lists it', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(read(session));
    host.agents.mockResolvedValue([]);
    host.resumeStopped!.mockResolvedValue({ ok: true });
    await expect(bringCoordinatorForSend(PROJECT, catalog, signal())).resolves.toBe('ready');
    expect(host.resumeStopped).toHaveBeenCalledTimes(1);
    expect(readCoordinator).toHaveBeenCalledTimes(1);
  });

  it('brings nothing for one that runs', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(read({ ...session, state: 'idle' }));
    await expect(bringCoordinatorForSend(PROJECT, catalog, signal())).resolves.toBe('ready');
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.resumeStopped).not.toHaveBeenCalled();
  });

  it.each(['writing', 'review'] as const)('brings nothing while a Replace card is %s, and answers replacing', async stage => {
    const replace: CoordinatorLifecycle = { session_id: session.session_id, ask_id: 'replace-ask', kind: 'coordinator_replace', stage,
      stopped_at: null, note: null };
    vi.mocked(readCoordinator).mockResolvedValue(read(session, replace));
    host.agents.mockResolvedValue([]);
    await expect(bringCoordinatorForSend(PROJECT, catalog, signal())).resolves.toBe('replacing');
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.resumeStopped).not.toHaveBeenCalled();
  });

  it('answers failed, and starts nothing, when the read fails or the start fails', async () => {
    vi.mocked(readCoordinator).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(bringCoordinatorForSend(PROJECT, catalog, signal())).resolves.toBe('failed');
    expect(startCoordinator).not.toHaveBeenCalled();
    vi.mocked(readCoordinator).mockResolvedValue(read(null));
    vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
    await expect(bringCoordinatorForSend(PROJECT, catalog, signal())).resolves.toBe('failed');
    expect(readCoordinator).toHaveBeenCalledTimes(2);
  });
});

describe('replaceHoldsSends', () => {
  const card = (kind: CoordinatorLifecycle['kind'], stage: CoordinatorLifecycle['stage']): CoordinatorLifecycle => ({
    session_id: session.session_id, ask_id: 'a1', kind, stage, stopped_at: null, note: null,
  });
  it.each<[string, CoordinatorLifecycle | null, boolean]>([
    ['no card', null, false],
    ['a Replace card on its offer', card('coordinator_replace', 'offer'), false],
    ['a Replace card writing its note', card('coordinator_replace', 'writing'), true],
    ['a Replace card in review', card('coordinator_replace', 'review'), true],
    ['a Restart card', card('coordinator_restart', 'offer'), false],
  ])('answers for %s', (_label, lifecycle, held) => {
    expect(replaceHoldsSends(lifecycle)).toBe(held);
  });
});

describe('noClickStep', () => {
  const failed = { ...session, state: 'failed' as const };
  const replace = (stage: 'offer' | 'writing' | 'review') => ({
    session_id: session.session_id, ask_id: 'replace-ask', kind: 'coordinator_replace' as const, stage, stopped_at: null, note: null,
  });
  const restart = { ...replace('offer'), kind: 'coordinator_restart' as const };
  const none = new Set<string>();
  it.each<[string, CoordinatorRead | null, ReadonlySet<string>, ReturnType<typeof noClickStep>]>([
    ['a read that failed', null, none, 'read_failed'],
    ['an open Replace card offered', { step: { kind: 'resume', session }, coordinator: session, lifecycle: replace('offer') }, none, 'replace_open'],
    ['an open Replace card writing its note', { step: null, coordinator: { ...session, state: 'working' }, lifecycle: replace('writing') }, none,
      'replace_open'],
    ['an open Replace card in review', { step: { kind: 'resume', session }, coordinator: session, lifecycle: replace('review') }, none, 'replace_open'],
    ['a coordinator left stopped', { step: { kind: 'resume', session: { ...session, left_stopped: true } },
      coordinator: { ...session, left_stopped: true }, lifecycle: null }, none, 'left_stopped'],
    ['a failed launch this run resumed already', { step: { kind: 'resume', session: failed }, coordinator: failed, lifecycle: null },
      new Set([failedLaunchKey(failed)]), 'failed_already_resumed'],
    ['a failed launch this run never resumed', { step: { kind: 'resume', session: failed }, coordinator: failed, lifecycle: null },
      new Set([failedLaunchKey({ ...failed, launch_seq: 6 })]), { kind: 'resume', session: failed }],
    ['a Stopped coordinator with its Restart card', { step: { kind: 'resume', session }, coordinator: session, lifecycle: restart }, none,
      { kind: 'resume', session }],
    ['no coordinator', { step: { kind: 'start' }, coordinator: null, lifecycle: null }, none, { kind: 'start' }],
    ['a coordinator that runs', { step: null, coordinator: { ...session, state: 'working' }, lifecycle: null }, none, 'running'],
  ])('answers for %s', (_label, read, resumed, step) => {
    expect(noClickStep(read, resumed)).toEqual(step);
  });
});

describe('readCoordinatorOnStart', () => {
  it('carries the open Restart or Replace card', async () => {
    const lifecycle = { session_id: session.session_id, ask_id: 'a1', kind: 'coordinator_replace' as const, stage: 'offer' as const,
      stopped_at: null, note: null };
    vi.mocked(readCoordinator).mockResolvedValue({ project_id: PROJECT, name: 'coord-alpha', coordinator: session, lifecycle, replies: [], started: [] });
    host.agents.mockResolvedValue([]);
    await expect(readCoordinatorOnStart(PROJECT, new AbortController().signal)).resolves.toEqual({
      step: { kind: 'resume', session }, coordinator: session, lifecycle,
    });
  });
});

describe('bringCoordinator for one project at a time', () => {
  const started = { kind: 'started' as const, receipt: { proposal_ask_id: 'coordinator-ask', name: 'coord-alpha' } };
  /* A start whose answer waits until the test gives it. */
  function heldAnswer() {
    let answer!: () => void;
    vi.mocked(startCoordinator).mockImplementationOnce(() => new Promise(resolve => { answer = () => resolve(started); }));
    return () => answer();
  }

  it('joins a bring that runs, so two at once send one start and one launch', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000010';
    const answer = heldAnswer();
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    const first = bringCoordinator(project, { kind: 'start' });
    const second = bringCoordinator(project, { kind: 'start' });
    await vi.waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    answer();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(startCoordinator).toHaveBeenCalledOnce();
    expect(host.launch).toHaveBeenCalledOnce();
  });

  it('tells its readers while a bring runs for the project', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000011';
    const answer = heldAnswer();
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    const changed = vi.fn();
    const stop = onCoordinatorBringing(changed);
    const bring = bringCoordinator(project, { kind: 'start' });
    expect(coordinatorBringing(project)).toBe(true);
    expect(coordinatorBringing(PROJECT)).toBe(false);
    expect(changed).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    answer();
    await bring;
    expect(coordinatorBringing(project)).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
    stop();
  });

  it('sends nothing once its signal aborts before the start', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000012';
    const controller = new AbortController();
    const bring = bringCoordinator(project, { kind: 'start' }, [], {}, controller.signal);
    controller.abort();
    await expect(bring).resolves.toBe(false);
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('sends no resume once its signal aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(bringCoordinator(PROJECT, { kind: 'resume', session }, [], {}, controller.signal)).resolves.toBe(false);
    expect(host.resumeStopped).not.toHaveBeenCalled();
  });

  it('launches no held go once its signal aborted', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000013';
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'checks', checks: [] } });
    await bringCoordinator(project, { kind: 'start' });
    expect(heldCoordinatorStart(project)).not.toBeNull();
    const controller = new AbortController();
    controller.abort();
    await expect(bringCoordinator(project, { kind: 'start' }, [], {}, controller.signal)).resolves.toBe(false);
    expect(host.launch).toHaveBeenCalledOnce();
  });

  it('brings on its own when the bring it joined dropped before sending anything', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000014';
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    const controller = new AbortController();
    const left = bringCoordinator(project, { kind: 'start' }, [], {}, controller.signal);
    const joined = bringCoordinator(project, { kind: 'start' });
    controller.abort();
    await expect(left).resolves.toBe(false);
    await expect(joined).resolves.toBe(true);
    expect(startCoordinator).toHaveBeenCalledOnce();
    expect(host.launch).toHaveBeenCalledOnce();
  });

  /* Entering Factory acknowledges no warning, so its go waits held; a Start
     box click that showed the warning and joined it launches that go. */
  it('launches the go a joined bring held on a warning this Start acknowledged', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000015';
    const warning = { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.283' } } as const;
    vi.mocked(startCoordinator).mockResolvedValue(started);
    host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'checks', checks: [warning] } })
      .mockResolvedValueOnce({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    const entry = bringCoordinator(project, { kind: 'start' });
    const click = bringCoordinator(project, { kind: 'start' }, [warning]);
    await expect(entry).resolves.toBe(false);
    await expect(click).resolves.toBe(true);
    expect(startCoordinator).toHaveBeenCalledOnce();
    expect(host.launch.mock.calls).toEqual([
      ['coordinator-ask', undefined, { checkContext: { projectId: project, flowAgent: 'coordinator' } }],
      ['coordinator-ask', undefined, { acknowledgedWarnings: [warning], checkContext: { projectId: project, flowAgent: 'coordinator' } }],
    ]);
  });

  /* The sidecar recorded the go, so the left project's page shows Start for
     it rather than a launch on a project the user left. */
  it('launches nothing and holds the go when its signal aborts while the start is on its way', async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000016';
    const answer = heldAnswer();
    const controller = new AbortController();
    const bring = bringCoordinator(project, { kind: 'start' }, [], {}, controller.signal);
    await vi.waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    controller.abort();
    answer();
    await expect(bring).resolves.toBe(false);
    expect(host.launch).not.toHaveBeenCalled();
    expect(heldCoordinatorStart(project)).toEqual({ askId: 'coordinator-ask', pick: { model: null, effort: null, ultracode: false } });
  });

  it("waits for a bring that runs before the page's own start, and starts nothing once that one runs", async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000017';
    const answer = heldAnswer();
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
    const bring = bringCoordinator(project, { kind: 'start' });
    const own = vi.fn(async () => null);
    const click = startAsCoordinatorBring(project, own);
    await vi.waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    answer();
    await expect(bring).resolves.toBe(true);
    await expect(click).resolves.toBeNull();
    expect(own).not.toHaveBeenCalled();
  });

  it("makes a bring wait for the page's own start, and join what it launched", async () => {
    const project = 'c4f1a2b3-0000-4000-8000-000000000018';
    const ok = { ok: true, agent: { sessionId: 's1', workItemId: null } } as LaunchResult;
    let launched!: () => void;
    const click = startAsCoordinatorBring(project, () => new Promise(resolve => { launched = () => resolve(ok); }));
    expect(coordinatorBringing(project)).toBe(true);
    const bring = bringCoordinator(project, { kind: 'start' });
    launched();
    await expect(click).resolves.toBe(ok);
    await expect(bring).resolves.toBe(true);
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(coordinatorBringing(project)).toBe(false);
  });
});
