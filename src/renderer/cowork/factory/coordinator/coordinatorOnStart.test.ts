import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryCoordinatorSession } from '../../../../shared/factory-contract';

const host = vi.hoisted(() => ({ launch: vi.fn(), resumeStopped: vi.fn() as ReturnType<typeof vi.fn> | undefined }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../work/newWorkCoordinator', () => ({ readNewWorkCoordinator: vi.fn() }));
vi.mock('./coordinatorApi', () => ({ readCoordinator: vi.fn(), startCoordinator: vi.fn() }));

import { startCoordinator } from './coordinatorApi';
import { bringCoordinator, coordinatorStep } from './coordinatorOnStart';

const PROJECT = '09aca8eb-f48a-46a9-8771-b97447cbd320';
const session: FactoryCoordinatorSession = {
  session_id: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'coord-alpha', state: 'stopped',
  launched_at: '2026-12-13T01:00:00Z', launch_seq: 7, harness: 'codex_tab',
};

beforeEach(() => {
  vi.resetAllMocks();
  host.resumeStopped = vi.fn();
});

describe('coordinatorStep', () => {
  it('starts a coordinator when the project has none', () => {
    expect(coordinatorStep(null, false)).toEqual({ kind: 'start' });
  });

  it('resumes a Stopped coordinator whose process runs nowhere here', () => {
    expect(coordinatorStep(session, false)).toEqual({ kind: 'resume', session });
  });

  it('leaves a Stopped coordinator whose process still runs here', () => {
    expect(coordinatorStep(session, true)).toBeNull();
  });

  it.each(['starting', 'working', 'idle', 'needs_you', 'stopping'] as const)('leaves a coordinator that is %s', state => {
    expect(coordinatorStep({ ...session, state }, false)).toBeNull();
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
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('coordinator-ask', undefined, {});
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

  it('answers false for a refused resume, and for a shell with no resume', async () => {
    host.resumeStopped!.mockResolvedValue({ ok: false, reason: 'not_found' });
    await expect(bringCoordinator(PROJECT, { kind: 'resume', session })).resolves.toBe(false);
    host.resumeStopped = undefined;
    await expect(bringCoordinator(PROJECT, { kind: 'resume', session })).resolves.toBe(false);
  });
});
