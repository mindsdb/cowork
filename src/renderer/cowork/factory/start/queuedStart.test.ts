/* A Start that queues behind a busy folder: when one can, what its PUT sends,
   and what the window keeps of the click. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchAnswer } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { QUEUED_START_MARKER, type CancelQueuedStartResult } from '../../../../shared/factory-queued-start';
import type { WorktreePreview } from '../../../../shared/factory-worktree';
import { authFetch } from '../../api';
import { heldAnswer, putQueuedStart, StartAnswerRefused, StartWorktreeUnavailable } from '../asks/useFactoryAsks';
import type { FactoryVersionResult } from '../factoryVersion';
import { queuedStart } from '../inbox/inboxFixtures';
import { heldOnWarning, queuedStartServed, queueHolder, queueRequest, subscribeQueueChanges } from './queuedStart';
import { RepositoryNotCloned, StartHeld } from './startRequest';

const host = vi.hoisted(() => ({ cancelQueuedStart: undefined as (() => Promise<CancelQueuedStartResult>) | undefined }));
vi.mock('../../../platform/host', async importActual => ({ ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1', submitAnswer: vi.fn() }));
const version = vi.hoisted(() => ({ result: null as FactoryVersionResult | null }));
vi.mock('../useFactoryVersion', async importActual => ({
  ...await importActual<typeof import('../useFactoryVersion')>(), readFactoryVersion: async () => version.result,
}));

const fetched = vi.mocked(authFetch);
const ANSWER: LaunchAnswer = { decision: 'start', opened_seq: 12, memory_level: 'normal', start_line: 'Review it.',
  pick: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } };
const WARNING: LaunchCheck = { code: 'effort_env_exported', level: 'warning' };
const REQUEST = queueRequest(ANSWER, 'build-session', { acknowledgedWarnings: [WARNING], checkContext: { projectId: 'p1', flowAgent: 'review' } }, undefined);
const QUEUED_AT = '2026-12-30T15:00:00.000000Z';

beforeEach(() => {
  fetched.mockReset();
  host.cancelQueuedStart = async () => ({ ok: true });
  version.result = { kind: 'version', version: 'a', markers: [QUEUED_START_MARKER], branch: null, commit: null };
});

describe('whether a Start can queue', () => {
  it('needs a sidecar that keeps one and a desktop that starts it', async () => {
    await expect(queuedStartServed()).resolves.toBe(true);
    host.cancelQueuedStart = undefined;
    await expect(queuedStartServed()).resolves.toBe(false);
    host.cancelQueuedStart = async () => ({ ok: true });
    const older: (FactoryVersionResult | null)[] = [{ kind: 'version', version: 'a', markers: [], branch: null, commit: null }, { kind: 'failed' }, null];
    for (const result of older) {
      version.result = result;
      await expect(queuedStartServed()).resolves.toBe(false);
    }
  });

  it('names the busy agent to queue behind, and none that only End agent frees', () => {
    const busy: WorktreePreview = { held_by: 'build-12', holder_session_id: 'build-session', holder_busy: true, holder_background: false,
      holder_state_since: null, uncommitted: [], ports: {} };
    expect(queueHolder(busy)).toBe('build-session');
    expect(queueHolder({ ...busy, holder_busy: false })).toBeNull();
    expect(queueHolder({ ...busy, holder_reason: 'holder_codex_terminal' })).toBeNull();
    expect(queueHolder({ ...busy, holder_session_id: null })).toBeNull();
    expect(queueHolder(null)).toBeNull();
  });
});

describe('the PUT that queues a Start', () => {
  it("sends the click, the agent it waits for and what it accepted, on the answer route's own id, and reads the asks again", async () => {
    fetched.mockResolvedValue(Response.json({ queued_at: QUEUED_AT }));
    const changed = vi.fn();
    const stop = subscribeQueueChanges(changed);
    await putQueuedStart('ask/1', REQUEST);
    stop();
    const [url, init] = fetched.mock.calls[0];
    expect(url).toBe('http://localhost/api/v1/factory/asks/~YXNrLzE/queued-start?id_encoding=base64url');
    expect(init).toMatchObject({ method: 'PUT', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(String(init?.body))).toEqual(JSON.parse(JSON.stringify(REQUEST)));
    expect(REQUEST).toMatchObject({ answer: ANSWER, holder_session_id: 'build-session', branch_name: null, accepted: {
      acknowledged_warnings: [WARNING], skill_warning_revision: null, codex_checkouts: [], check_context: { projectId: 'p1', flowAgent: 'review' } } });
    expect(changed).toHaveBeenCalledOnce();
  });

  it('reads the asks again and refuses nothing where the Start is queued already', async () => {
    fetched.mockResolvedValue(Response.json({ reason: 'already_queued' }, { status: 409 }));
    const changed = vi.fn();
    const stop = subscribeQueueChanges(changed);
    await expect(putQueuedStart('next', REQUEST)).resolves.toBeUndefined();
    stop();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("throws any other refusal as the same refusal of a Start's answer", async () => {
    fetched.mockResolvedValueOnce(Response.json({ reason: 'ask_closed' }, { status: 409 }));
    await expect(putQueuedStart('next', REQUEST)).rejects.toBeInstanceOf(StartAnswerRefused);
    fetched.mockResolvedValueOnce(Response.json({ reason: 'code_worktree_unavailable' }, { status: 409 }));
    await expect(putQueuedStart('next', REQUEST)).rejects.toBeInstanceOf(StartWorktreeUnavailable);
    fetched.mockResolvedValueOnce(Response.json({ reason: 'repository_not_cloned', repositories: ['app'] }, { status: 422 }));
    await expect(putQueuedStart('next', REQUEST)).rejects.toBeInstanceOf(RepositoryNotCloned);
    fetched.mockResolvedValueOnce(new Response('', { status: 502 }));
    await expect(putQueuedStart('next', REQUEST)).rejects.toMatchObject({ status: 502 });
  });
});

it("keeps on the start's record why its own read of the folder stopped it", () => {
  expect(heldAnswer(new StartHeld('Start when it’s idle.', { by: 'gate', hold: 'holder_busy' }))).toEqual({ by: 'gate', hold: 'holder_busy' });
});

it('names the one warning that a held queue asks the person to accept', () => {
  const hold = (checks: readonly LaunchCheck[]) => queuedStart({ needs_you: true, hold: { code: 'checks', go: null, reason: null, checks } });
  expect(heldOnWarning(hold([WARNING]))).toEqual(WARNING);
  expect(heldOnWarning(hold([WARNING, { code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } }]))).toBeNull();
  expect(heldOnWarning(hold([{ code: 'cli_missing', level: 'refusal' }]))).toBeNull();
  expect(heldOnWarning(queuedStart())).toBeNull();
});
