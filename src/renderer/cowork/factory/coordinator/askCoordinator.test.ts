import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryCoordinator, FactoryCoordinatorSession } from '../../../../shared/factory-contract';

const host = vi.hoisted(() => ({
  launch: vi.fn(), resumeStopped: vi.fn(), supportsHostedClaude: vi.fn(), agents: vi.fn(),
}));
const type = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host, askFactoryCoordinator: type,
}));
vi.mock('./coordinatorApi', () => ({ readCoordinator: vi.fn(), startCoordinator: vi.fn() }));
vi.mock('../start/startRequest', () => ({ readStartPrefill: vi.fn() }));

import { readStartPrefill } from '../start/startRequest';
import { prepareWithCoordinator } from './askCoordinator';
import { readCoordinator, startCoordinator } from './coordinatorApi';

const WORK_ITEM = '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c';
const session: FactoryCoordinatorSession = {
  session_id: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'coord-alpha', state: 'idle',
  launched_at: '2026-12-13T01:00:00Z', launch_seq: 7, harness: 'claude_code', left_stopped: false,
};
const read = (coordinator: FactoryCoordinatorSession | null): FactoryCoordinator => ({
  project_id: 'p1', name: 'coord-alpha', coordinator, lifecycle: null, replies: [], started: [],
});
const prepare = (watch: string | null = null) => prepareWithCoordinator({ projectId: 'p1', workItemId: WORK_ITEM, catalog: {}, watchLevel: () => watch });

beforeEach(() => {
  vi.resetAllMocks();
  host.supportsHostedClaude.mockReturnValue(true);
  host.agents.mockResolvedValue([]);
  type.mockResolvedValue({ kind: 'typed' });
  vi.mocked(readStartPrefill).mockRejectedValue(new TypeError('Failed to fetch'));
});

describe('prepareWithCoordinator', () => {
  it('types the prepare line once into a coordinator that runs, and brings none', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(read(session));
    await prepare();
    expect(type).toHaveBeenCalledExactlyOnceWith(session.session_id, 'coordinator_prepare', WORK_ITEM);
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.resumeStopped).not.toHaveBeenCalled();
  });

  it('starts a coordinator for a project with none, then types the line into the new one', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(read(null)).mockResolvedValueOnce(read(null)).mockResolvedValue(read({ ...session, state: 'starting' }));
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'coordinator-ask', name: 'coord-alpha' } });
    host.launch.mockResolvedValue({ ok: true, agent: { sessionId: session.session_id, workItemId: null } });
    await prepare();
    expect(startCoordinator).toHaveBeenCalledOnce();
    expect(type).toHaveBeenCalledExactlyOnceWith(session.session_id, 'coordinator_prepare', WORK_ITEM);
  });

  it('resumes a Stopped coordinator and types the line, though the sidecar still lists it Stopped', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(read({ ...session, state: 'stopped' }));
    host.resumeStopped.mockResolvedValue({ ok: true });
    await prepare();
    expect(host.resumeStopped).toHaveBeenCalledOnce();
    expect(type).toHaveBeenCalledExactlyOnceWith(session.session_id, 'coordinator_prepare', WORK_ITEM);
  });

  it('brings and types nothing in a shell that runs no Claude Code tabs', async () => {
    host.supportsHostedClaude.mockReturnValue(false);
    await prepare();
    expect(readCoordinator).not.toHaveBeenCalled();
    expect(type).not.toHaveBeenCalled();
  });

  it('types nothing into a Codex tab coordinator that takes no typed text', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(read({ ...session, harness: 'codex_tab' }));
    await prepare('telemetry');
    expect(type).not.toHaveBeenCalled();
  });

  it.each([
    ['the read fails', () => vi.mocked(readCoordinator).mockRejectedValue(new TypeError('Failed to fetch'))],
    ['the start is refused', () => {
      vi.mocked(readCoordinator).mockResolvedValue(read(null));
      vi.mocked(startCoordinator).mockRejectedValue(new Error('signed out'));
    }],
  ])('types nothing and throws nothing when %s', async (_label, fail) => {
    fail();
    await expect(prepare()).resolves.toBeUndefined();
    expect(type).not.toHaveBeenCalled();
  });
});
