import { EventEmitter } from 'events';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

const electronState = vi.hoisted(() => ({ isPackaged: false }));
const homeState = vi.hoisted(() => ({ kind: 'dev' }));
const install = vi.hoisted(() => ({ channel: 'git', ref: 'factory-m0' }));
vi.mock('../server-source', () => ({ getChannel: () => install.channel, getCoworkRef: () => install.ref }));
const serverState = vi.hoisted(() => ({ origin: 'http://127.0.0.1:1', store: null as string | null }));
const shellRead = vi.hoisted(() => vi.fn());
const diagnosticMock = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({ app: { get isPackaged() { return electronState.isPackaged; } } }));
vi.mock('../cowork-home', () => ({ buildKind: () => homeState.kind }));
vi.mock('../server-process', () => ({
  getServerOrigin: () => serverState.origin,
  activeStoreRoot: () => serverState.store,
}));
vi.mock('./login-shell-env', () => ({
  factoryAgentEnv: async () => ({ env: { PATH: '/usr/bin', MY_VAR: 'mine' }, fallback: null }),
  readLoginShellEnv: shellRead,
}));
vi.mock('../../shared/diagnostics', () => ({ diagnostic: diagnosticMock }));

import type { FlowAgent } from '../../shared/factory-contract';
import { WINDOW_PROOF_HEADER } from '../../shared/server-launch';
import type { FactoryAgentEnv } from './login-shell-env';
import {
  createFactoryWorktrees,
  parseWorktreesAnswer,
  postToSidecar,
  PREPARE_DEADLINE_MS,
  RELEASE_DEADLINE_MS,
  type FactoryWorktreeDeps,
  type PrepareBody,
  type PrepareRequest,
  type SidecarAnswer,
  type SidecarPost,
} from './worktrees';

const PLATFORM = process.platform;
const STORE_A = '/Users/me/.cowork-factory/accounts/a/orgs/org-a';
const STORE_B = '/Users/me/.cowork-factory/accounts/a/orgs/org-b';

/* The shapes cowork-server's routes answer: a worktree, a private folder
   (an id, no resource, no commit) and the Project's own folder (no id). */
const ANSWER = {
  worktrees: [
    { worktree_id: 'wt_0f1e2d3c4b5a69788796a5b4c3d2e1f0', resource_id: 'res_server', path: '/home/factory/worktrees/workspaces/s1/res_server', commit: 'abc123', source_dirty: true, reused: false },
    { worktree_id: 'wt_9a8b7c6d5e4f30211203f4e5d6c7b8a9', resource_id: 'res_ui', path: '/home/factory/worktrees/workspaces/s1/res_ui', commit: 'def456', source_dirty: false, reused: false },
  ],
  setup: { ok: false, timed_out: true, output: 'npm install timed out' },
};
const PRIVATE_FOLDER = {
  worktrees: [{ worktree_id: 'wt_5d4c3b2a19087f6e5d4c3b2a19087f6e', resource_id: null, path: '/home/factory/worktrees/workspaces/s3/private', commit: null, source_dirty: false, reused: false }],
  setup: null,
};
const PROJECT_FOLDER = {
  worktrees: [{ worktree_id: null, resource_id: null, path: '/projects/p1', commit: null, source_dirty: false, reused: true }],
  setup: null,
};

function answered(status: number, body: unknown, headers: http.IncomingHttpHeaders = {}): SidecarAnswer {
  return { kind: 'answered', status, body, headers };
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function harness(options: {
  readonly answers: (post: SidecarPost) => SidecarAnswer | Promise<SidecarAnswer>;
  readonly quitting?: () => boolean;
  readonly agentEnv?: () => Promise<FactoryAgentEnv>;
  readonly store?: () => string | null;
}) {
  const posts: SidecarPost[] = [];
  const deps: FactoryWorktreeDeps = {
    send: async (post) => {
      posts.push(post);
      return options.answers(post);
    },
    origin: () => 'http://127.0.0.1:26866',
    headers: () => ({ Authorization: 'Bearer token', [WINDOW_PROOF_HEADER]: 'proof' }),
    agentEnv: options.agentEnv ?? (async () => ({ env: { PATH: '/usr/bin', MY_VAR: 'mine' }, fallback: null })),
    quitting: options.quitting ?? (() => false),
    storeScope: options.store ?? (() => STORE_A),
  };
  return { posts, worktrees: createFactoryWorktrees(deps) };
}

const START_WORK: PrepareRequest = { sessionId: 's1', workItemId: '00000007-0000-4000-8000-000000000007', flowAgent: 'start_work' };

beforeEach(() => {
  diagnosticMock.mockReset();
});

describe('prepare', () => {
  it('sends the session, the work item, the agent and the environment, with both headers and the 45-minute deadline', async () => {
    const { posts, worktrees } = harness({ answers: () => answered(200, ANSWER) });
    const result = await worktrees.prepare(START_WORK);
    expect(posts).toEqual([{
      url: 'http://127.0.0.1:26866/api/v1/factory/worktrees',
      headers: { Authorization: 'Bearer token', [WINDOW_PROOF_HEADER]: 'proof' },
      body: { session_id: 's1', work_item_id: '00000007-0000-4000-8000-000000000007', flow_agent: 'start_work', env: { PATH: '/usr/bin', MY_VAR: 'mine' } },
      deadlineMs: 2_700_000,
    }]);
    expect(result).toEqual({
      ok: true,
      shellFallback: null,
      answer: {
        worktrees: [
          { worktreeId: ANSWER.worktrees[0].worktree_id, resourceId: 'res_server', path: ANSWER.worktrees[0].path, commit: 'abc123', sourceDirty: true, reused: false },
          { worktreeId: ANSWER.worktrees[1].worktree_id, resourceId: 'res_ui', path: ANSWER.worktrees[1].path, commit: 'def456', sourceDirty: false, reused: false },
        ],
        setup: { ok: false, timedOut: true, output: 'npm install timed out' },
      },
    });
  });

  it('sends the selected flow agent to the sidecar for workspace preparation', async () => {
    const { posts, worktrees } = harness({ answers: () => answered(200, ANSWER) });
    const agents = ['answer', 'pr_review', 'build'] as const;
    for (const flowAgent of agents) {
      await worktrees.prepare({ sessionId: `session-${flowAgent}`, workItemId: '00000007-0000-4000-8000-000000000007', flowAgent });
    }
    expect(posts.map((post) => ('flow_agent' in post.body ? post.body.flow_agent : null))).toEqual(agents);
    expectTypeOf<PrepareRequest['flowAgent']>().toEqualTypeOf<FlowAgent>();
  });

  it("sends the coordinator's request with no work item", async () => {
    const { posts, worktrees } = harness({ answers: () => answered(200, ANSWER) });
    await worktrees.prepare({ sessionId: 's1', workItemId: null, flowAgent: 'coordinator' });
    expect(posts[0].body).toEqual({ session_id: 's1', work_item_id: null, flow_agent: 'coordinator', env: { PATH: '/usr/bin', MY_VAR: 'mine' } });
    expectTypeOf<PrepareBody['work_item_id']>().toEqualTypeOf<string | null>();
  });

  it('passes the shell fallback on, so the caller can warn', async () => {
    const fallback = { reason: 'timed_out' as const, shell: '/bin/zsh', detail: null };
    const { worktrees } = harness({ answers: () => answered(200, ANSWER), agentEnv: async () => ({ env: {}, fallback }) });
    expect(await worktrees.prepare(START_WORK)).toMatchObject({ ok: true, shellFallback: fallback });
  });

  it("reads a private folder's id and a Project folder's null id as the sidecar sends them", async () => {
    const { worktrees } = harness({ answers: (post) => answered(200, post.body.session_id === 's3' ? PRIVATE_FOLDER : PROJECT_FOLDER) });
    expect(await worktrees.prepare({ ...START_WORK, sessionId: 's3' })).toMatchObject({
      ok: true,
      answer: { setup: null, worktrees: [{ worktreeId: PRIVATE_FOLDER.worktrees[0].worktree_id, resourceId: null, commit: null }] },
    });
    expect(await worktrees.prepare({ ...START_WORK, sessionId: 's4' })).toMatchObject({
      ok: true,
      answer: { setup: null, worktrees: [{ worktreeId: null, resourceId: null, path: '/projects/p1', commit: null, reused: true }] },
    });
  });

  it("surfaces a 422 as a typed refusal with Git's error", async () => {
    const { worktrees } = harness({ answers: () => answered(422, { error: 'base_branch_missing', git: 'fatal: invalid reference: release' }) });
    expect(await worktrees.prepare(START_WORK)).toEqual({
      ok: false, status: 422, error: 'base_branch_missing', git: 'fatal: invalid reference: release', detail: null,
    });
  });

  it.each([
    ['anton_git_source_unwritable', 'Open the repository as the Project.'],
    ['anton_port_name_not_supported', 'PYTHON_APP_PORT'],
  ] as const)('preserves the sidecar preparation refusal %s and its detail', async (error, git) => {
    const { worktrees } = harness({ answers: () => answered(422, { error, git }) });
    expect(await worktrees.prepare(START_WORK)).toEqual({ ok: false, status: 422, error, git, detail: null });
  });

  it('reads the Held 409 by its code, naming the holder only for worktree_held, and folders with no remote', async () => {
    const held = harness({ answers: () => answered(409, { error: 'worktree_held', held_by: 'build-12', holder_session_id: 's-old' }) });
    expect(await held.worktrees.prepare(START_WORK)).toEqual({ ok: false, status: 409, error: 'worktree_held', git: null, detail: 'build-12' });
    const changed = harness({ answers: () => answered(409, { error: 'holder_changed', held_by: null, holder_session_id: null }) });
    expect(await changed.worktrees.prepare(START_WORK)).toEqual({ ok: false, status: 409, error: 'holder_changed', git: null, detail: null });
    const noRemote = harness({ answers: () => answered(422, { error: 'no_remote_repository', git: null }) });
    expect(await noRemote.worktrees.prepare(START_WORK)).toMatchObject({ ok: false, status: 422, error: 'no_remote_repository', git: null });
  });

  /* An Anton opening's prepare, refused before any worktree or setup, with
     the go check's headers under node:http's lowercase names. */
  it("reads the sidecar's Anton refusal with its versions and problem", async () => {
    const tooOld = { 'x-cowork-anton-installed': '2.26.11.1', 'x-cowork-anton-required': '2.26.12.1', 'x-cowork-anton-problem': 'too_old' };
    const refused = harness({ answers: () => answered(409, { detail: 'anton_too_old' }, tooOld) });
    expect(await refused.worktrees.prepare(START_WORK)).toEqual({ ok: false, status: 409, error: 'anton_too_old',
      refusal: { code: 'anton_too_old', problem: 'too_old', installed: '2.26.11.1', required: '2.26.12.1' } });
    const missing = harness({ answers: () => answered(409, { detail: 'anton_too_old' },
      { 'x-cowork-anton-required': '2.26.12.1', 'x-cowork-anton-problem': 'not_installed' }) });
    expect(await missing.worktrees.prepare(START_WORK)).toEqual({ ok: false, status: 409, error: 'anton_too_old',
      refusal: { code: 'anton_too_old', problem: 'not_installed', required: '2.26.12.1' } });
    const unreadable = harness({ answers: () => answered(409, { detail: 'anton_too_old' }, { 'x-cowork-anton-required': '2.26.12.1' }) });
    expect(await unreadable.worktrees.prepare(START_WORK)).toMatchObject({ ok: false, status: 409, error: 'unexpected_answer' });
    /* Only prepare refuses for Anton. */
    const restore = harness({ answers: () => answered(409, { detail: 'anton_too_old' }, tooOld) });
    expect(await restore.worktrees.restore('s1')).toMatchObject({ ok: false, status: 409, error: 'unexpected_answer' });
  });

  it('surfaces a work item that selects no repository for code work, and an unknown work item', async () => {
    const none = harness({ answers: () => answered(422, { error: 'no_repository_selected', git: null }) });
    expect(await none.worktrees.prepare(START_WORK)).toMatchObject({ ok: false, status: 422, error: 'no_repository_selected', git: null });
    const missing = harness({ answers: () => answered(404, { error: 'work_item_not_found' }) });
    expect(await missing.worktrees.prepare(START_WORK)).toMatchObject({ ok: false, status: 404, error: 'work_item_not_found' });
  });

  it("reads a validation 422's detail as an invalid request, not as a refusal, and logs the status", async () => {
    const { worktrees } = harness({
      answers: () => answered(422, {
        detail: [{ loc: ['body', 'env'], msg: 'Value error, environment variable names must not contain =', type: 'value_error' }],
      }),
    });
    expect(await worktrees.prepare(START_WORK)).toEqual({
      ok: false, status: 422, error: 'invalid_request', git: null,
      detail: 'body.env: Value error, environment variable names must not contain =',
    });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_answer_refused', { status: 422 });
  });

  it("keeps a signed-out sidecar's 401 text and logs its status", async () => {
    const { worktrees } = harness({ answers: () => answered(401, { detail: 'signed_in_account_required' }) });
    expect(await worktrees.prepare(START_WORK)).toEqual({
      ok: false, status: 401, error: 'unexpected_answer', git: null, detail: 'signed_in_account_required',
    });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_answer_refused', { status: 401 });
  });

  it('reports a passed deadline as timed out, apart from an unreachable sidecar, and logs each', async () => {
    const slow = harness({ answers: () => ({ kind: 'timed_out' }) });
    expect(await slow.worktrees.prepare(START_WORK)).toEqual({ ok: false, status: 0, error: 'timed_out', git: null, detail: null });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_call_timed_out');

    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:26866'), { code: 'ECONNREFUSED' });
    const down = harness({ answers: () => ({ kind: 'unreachable', error: refused }) });
    expect(await down.worktrees.prepare(START_WORK)).toEqual({
      ok: false, status: 0, error: 'sidecar_unreachable', git: null, detail: 'connect ECONNREFUSED 127.0.0.1:26866',
    });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_sidecar_unreachable', refused);
  });

  it('reports an answer it cannot read', async () => {
    const { worktrees } = harness({ answers: () => answered(200, { worktrees: [] }) });
    expect(await worktrees.prepare(START_WORK)).toMatchObject({ ok: false, status: 200, error: 'unexpected_answer' });
  });
});

describe('restore', () => {
  it('sends the session and the environment with the 45-minute deadline, and reads the stored setup', async () => {
    const stored = { ...ANSWER, worktrees: ANSWER.worktrees.map((entry) => ({ ...entry, reused: true })) };
    const { posts, worktrees } = harness({ answers: () => answered(200, stored) });
    const result = await worktrees.restore('s1');
    expect(posts[0]).toEqual({
      url: 'http://127.0.0.1:26866/api/v1/factory/worktrees/restore',
      headers: { Authorization: 'Bearer token', [WINDOW_PROOF_HEADER]: 'proof' },
      body: { session_id: 's1', env: { PATH: '/usr/bin', MY_VAR: 'mine' } },
      deadlineMs: PREPARE_DEADLINE_MS,
    });
    expect(result).toMatchObject({ ok: true, answer: { setup: { ok: false, timedOut: true } } });
  });

  it('surfaces an unknown session as a refusal', async () => {
    const { worktrees } = harness({ answers: () => answered(404, { error: 'session_not_found' }) });
    expect(await worktrees.restore('nope')).toEqual({ ok: false, status: 404, error: 'session_not_found', git: null, detail: null });
  });

  it('sends nothing once its store is no longer the one the relaunch began in, and sends while it is', async () => {
    let current = false;
    const { posts, worktrees } = harness({ answers: () => answered(200, ANSWER) });
    expect(await worktrees.restore('s1', () => current)).toEqual({
      ok: false, status: 0, git: null, error: 'sidecar_unreachable', detail: null,
    });
    expect(posts).toEqual([]);
    current = true;
    expect(await worktrees.restore('s1', () => current)).toMatchObject({ ok: true });
    expect(posts).toHaveLength(1);
  });

  it('sends nothing once a quit or a sign-out aborted it, and hands its signal to the post', async () => {
    const { posts, worktrees } = harness({ answers: () => answered(200, ANSWER) });
    const stopped = new AbortController();
    stopped.abort();
    expect(await worktrees.restore('s1', () => true, stopped.signal)).toEqual({
      ok: false, status: 0, git: null, error: 'sidecar_unreachable', detail: null,
    });
    expect(posts).toEqual([]);
    const running = new AbortController();
    expect(await worktrees.restore('s1', () => true, running.signal)).toMatchObject({ ok: true });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ signal: running.signal });
  });
});

describe('release', () => {
  it.each([[41, 412], [undefined, 428]] as const)('retires release sequence %s on HTTP %s and keeps the current store record', async (seq, status) => {
    let scope = 'one';
    const { worktrees, posts } = harness({
      store: () => scope,
      answers: post => post.url.endsWith('/release') ? answered(status, {}) : answered(200, ANSWER),
    });
    await worktrees.prepare(START_WORK);
    expect(await worktrees.release(START_WORK.sessionId, undefined, seq)).toEqual({
      skipped: null, removed: [], error: 'launch_precondition_failed',
    });
    expect(posts[1].headers).toEqual({
      Authorization: 'Bearer token', [WINDOW_PROOF_HEADER]: 'proof', ...(seq !== undefined && { 'X-Cowork-Launch-Seq': '41' }),
    });
    scope = 'two';
    expect(await worktrees.release(START_WORK.sessionId)).toMatchObject({ skipped: 'other_store' });
    expect(posts).toHaveLength(2);
  });

  it("asks the sidecar to release the session, with both headers and a 10-second deadline, and answers the ids it removed", async () => {
    const removed = ANSWER.worktrees.map((entry) => entry.worktree_id);
    const { posts, worktrees } = harness({
      answers: (post) => (post.url.endsWith('/release') ? answered(200, { removed }) : answered(200, ANSWER)),
    });
    await worktrees.prepare(START_WORK);
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed, error: null });
    expect(posts[1]).toEqual({
      url: 'http://127.0.0.1:26866/api/v1/factory/worktrees/release',
      headers: { Authorization: 'Bearer token', [WINDOW_PROOF_HEADER]: 'proof' },
      body: { session_id: 's1' },
      deadlineMs: 10_000,
    });
    expect(RELEASE_DEADLINE_MS).toBe(10_000);
  });

  it("counts nothing removed for a session that holds only the Project's folder", async () => {
    const { worktrees } = harness({
      answers: (post) => (post.url.endsWith('/release') ? answered(200, { removed: [] }) : answered(200, PROJECT_FOLDER)),
    });
    await worktrees.prepare(START_WORK);
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed: [], error: null });
  });

  it('still asks the sidecar about a session this run never saw, and reports an unknown one as such, never as removed', async () => {
    const { posts, worktrees } = harness({ answers: () => answered(404, { error: 'session_not_found' }) });
    expect(await worktrees.release('from-last-run')).toEqual({ skipped: null, removed: [], error: 'unknown_session' });
    expect(posts.map((post) => post.body)).toEqual([{ session_id: 'from-last-run' }]);
  });

  it('skips a session prepared on another store and keeps it for a release on that store', async () => {
    let store: string | null = STORE_A;
    const { posts, worktrees } = harness({
      store: () => store,
      answers: (post) => (post.url.endsWith('/release') ? answered(200, { removed: ['wt_a'] }) : answered(200, ANSWER)),
    });
    await worktrees.prepare(START_WORK);
    store = STORE_B;
    expect(await worktrees.release('s1')).toEqual({ skipped: 'other_store', removed: [], error: null });
    expect(posts).toHaveLength(1);
    store = STORE_A;
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed: ['wt_a'], error: null });
    store = STORE_B;
    await worktrees.release('s1');
    expect(posts.filter((post) => post.url.endsWith('/release'))).toHaveLength(2);
  });

  it('answers unreachable while no sidecar runs, sends nothing and keeps the record for the restarted store', async () => {
    let store: string | null = STORE_A;
    const { posts, worktrees } = harness({
      store: () => store,
      answers: (post) => (post.url.endsWith('/release') ? answered(200, { removed: ['wt_a'] }) : answered(200, ANSWER)),
    });
    await worktrees.prepare(START_WORK);
    store = null;
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed: [], error: 'sidecar_unreachable' });
    expect(await worktrees.release('never-seen')).toEqual({ skipped: null, removed: [], error: 'sidecar_unreachable' });
    expect(posts).toHaveLength(1);
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_release_without_sidecar');
    store = STORE_A;
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed: ['wt_a'], error: null });
  });

  it('records the store of a restore, and of a prepare whose answer never came', async () => {
    let store: string | null = STORE_A;
    const { posts, worktrees } = harness({
      store: () => store,
      answers: (post) => (post.url.endsWith('/restore') ? answered(200, ANSWER) : { kind: 'timed_out' }),
    });
    await worktrees.restore('restored');
    await worktrees.prepare({ ...START_WORK, sessionId: 'slow' });
    store = STORE_B;
    expect(await worktrees.release('restored')).toMatchObject({ skipped: 'other_store' });
    expect(await worktrees.release('slow')).toMatchObject({ skipped: 'other_store' });
    expect(posts.filter((post) => post.url.endsWith('/release'))).toHaveLength(0);
  });

  it('records no store for a prepare that never reached the sidecar', async () => {
    let store: string | null = STORE_A;
    const { posts, worktrees } = harness({
      store: () => store,
      answers: (post) => (post.url.endsWith('/release')
        ? answered(404, { error: 'session_not_found' })
        : { kind: 'unreachable', error: new Error('connect ECONNREFUSED') }),
    });
    await worktrees.prepare(START_WORK);
    store = STORE_B;
    expect(await worktrees.release('s1')).toMatchObject({ skipped: null, error: 'unknown_session' });
    expect(posts.filter((post) => post.url.endsWith('/release'))).toHaveLength(1);
  });

  it('records the store of a prepare or restore whose connection broke after it opened, as a switch that stops the sidecar does', async () => {
    let store: string | null = STORE_A;
    const reset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    const { posts, worktrees } = harness({
      store: () => store,
      answers: () => ({ kind: 'broken', error: reset }),
    });
    expect(await worktrees.prepare(START_WORK)).toEqual({
      ok: false, status: 0, error: 'sidecar_unreachable', git: null, detail: 'socket hang up',
    });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_connection_broken', reset);
    expect(await worktrees.restore('restored')).toMatchObject({ ok: false, error: 'sidecar_unreachable' });
    store = STORE_B;
    expect(await worktrees.release('s1')).toEqual({ skipped: 'other_store', removed: [], error: null });
    expect(await worktrees.release('restored')).toEqual({ skipped: 'other_store', removed: [], error: null });
    expect(posts.filter((post) => post.url.endsWith('/release'))).toHaveLength(0);
  });

  it("keeps the session's store when another store answers a restore with 404", async () => {
    let store: string | null = STORE_A;
    const { posts, worktrees } = harness({
      store: () => store,
      answers: (post) => {
        if (post.url.endsWith('/release')) return answered(200, { removed: ['wt_a'] });
        if (post.url.endsWith('/restore')) return answered(404, { error: 'session_not_found' });
        return answered(200, ANSWER);
      },
    });
    await worktrees.prepare(START_WORK);
    store = STORE_B;
    expect(await worktrees.restore('s1')).toMatchObject({ ok: false, status: 404, error: 'session_not_found' });
    expect(await worktrees.release('s1')).toMatchObject({ skipped: 'other_store' });
    expect(posts.filter((post) => post.url.endsWith('/release'))).toHaveLength(0);
    store = STORE_A;
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed: ['wt_a'], error: null });
  });

  it('records no store for a prepare whose work item that store lacks', async () => {
    let store: string | null = STORE_A;
    const { posts, worktrees } = harness({
      store: () => store,
      answers: (post) => (post.url.endsWith('/release')
        ? answered(404, { error: 'session_not_found' })
        : answered(404, { error: 'work_item_not_found' })),
    });
    await worktrees.prepare(START_WORK);
    store = STORE_B;
    expect(await worktrees.release('s1')).toMatchObject({ skipped: null, error: 'unknown_session' });
    expect(posts.filter((post) => post.url.endsWith('/release'))).toHaveLength(1);
  });

  it('records the store the POST reached, read after the login shell read', async () => {
    let store: string | null = STORE_A;
    const { posts, worktrees } = harness({
      store: () => store,
      agentEnv: async () => {
        store = STORE_B;
        return { env: { PATH: '/usr/bin' }, fallback: null };
      },
      answers: (post) => (post.url.endsWith('/release') ? answered(200, { removed: ['wt_b'] }) : answered(200, ANSWER)),
    });
    await worktrees.prepare(START_WORK);
    store = STORE_A;
    expect(await worktrees.release('s1')).toMatchObject({ skipped: 'other_store' });
    store = STORE_B;
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed: ['wt_b'], error: null });
    expect(posts.filter((post) => post.url.endsWith('/release'))).toHaveLength(1);
  });

  it('drops the store record when its store answers that it holds no such session', async () => {
    let store: string | null = STORE_A;
    const { posts, worktrees } = harness({
      store: () => store,
      answers: (post) => (post.url.endsWith('/release') ? answered(404, { error: 'session_not_found' }) : answered(200, ANSWER)),
    });
    await worktrees.prepare(START_WORK);
    expect(await worktrees.release('s1')).toMatchObject({ skipped: null, error: 'unknown_session' });
    store = STORE_B;
    expect(await worktrees.release('s1')).toMatchObject({ skipped: null, error: 'unknown_session' });
    expect(posts.filter((post) => post.url.endsWith('/release'))).toHaveLength(2);
  });

  it('keeps the store record when a release gets no answer', async () => {
    let store: string | null = STORE_A;
    const { worktrees } = harness({
      store: () => store,
      answers: (post) => (post.url.endsWith('/release') ? { kind: 'timed_out' } : answered(200, ANSWER)),
    });
    await worktrees.prepare(START_WORK);
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed: [], error: 'timed_out' });
    store = STORE_B;
    expect(await worktrees.release('s1')).toMatchObject({ skipped: 'other_store' });
  });

  it('reports a failed or unreadable release answer and a validation 422, and logs a failed answer with its status and an unreadable one as unreadable', async () => {
    const broken = harness({ answers: () => answered(500, { detail: 'Internal Server Error' }) });
    expect(await broken.worktrees.release('s1')).toEqual({ skipped: null, removed: [], error: 'unexpected_answer' });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_release_refused', { status: 500 });
    const signedOut = harness({ answers: () => answered(401, { detail: 'signed_in_account_required' }) });
    expect(await signedOut.worktrees.release('s1')).toEqual({ skipped: null, removed: [], error: 'unexpected_answer' });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_release_refused', { status: 401 });
    diagnosticMock.mockReset();
    const odd = harness({ answers: () => answered(200, { removed: [3] }) });
    expect(await odd.worktrees.release('s1')).toEqual({ skipped: null, removed: [], error: 'unexpected_answer' });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_answer_unreadable');
    expect(diagnosticMock).not.toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_release_refused', expect.anything());
    const invalid = harness({ answers: () => answered(422, { detail: [{ loc: ['body', 'session_id'], msg: 'String should match pattern' }] }) });
    expect(await invalid.worktrees.release('bad id')).toEqual({ skipped: null, removed: [], error: 'invalid_request' });
  });

  it("reads a 404 without session_not_found, as a sidecar without the release route answers, as unexpected and keeps the record", async () => {
    let store: string | null = STORE_A;
    const { worktrees } = harness({
      store: () => store,
      answers: (post) => (post.url.endsWith('/release') ? answered(404, { detail: 'Not Found' }) : answered(200, ANSWER)),
    });
    await worktrees.prepare(START_WORK);
    expect(await worktrees.release('s1')).toEqual({ skipped: null, removed: [], error: 'unexpected_answer' });
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_worktrees_release_refused', { status: 404 });
    store = STORE_B;
    expect(await worktrees.release('s1')).toMatchObject({ skipped: 'other_store' });
  });

  it('does nothing while Cowork quits, since the agent comes back', async () => {
    let quitting = false;
    const { posts, worktrees } = harness({ answers: () => answered(200, ANSWER), quitting: () => quitting });
    await worktrees.prepare(START_WORK);
    quitting = true;
    expect(await worktrees.release('s1')).toEqual({ skipped: 'quitting', removed: [], error: null });
    expect(posts).toHaveLength(1);
  });
});

describe('calls for one session', () => {
  it('run one at a time, so a release waits for the prepare before it', async () => {
    const prepareAnswer = deferred<SidecarAnswer>();
    const { posts, worktrees } = harness({
      answers: (post) => (post.url.endsWith('/release') ? answered(200, { removed: ['wt_a'] }) : prepareAnswer.promise),
    });
    const prepare = worktrees.prepare(START_WORK);
    const release = worktrees.release('s1');
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(posts).toHaveLength(1);
    prepareAnswer.resolve(answered(200, ANSWER));
    expect(await prepare).toMatchObject({ ok: true });
    expect(await release).toEqual({ skipped: null, removed: ['wt_a'], error: null });
    expect(posts.map((post) => post.url.split('/').pop())).toEqual(['worktrees', 'release']);
  });

  it("don't wait for another session's calls", async () => {
    const first = deferred<SidecarAnswer>();
    const { posts, worktrees } = harness({
      answers: (post) => (post.body.session_id === 's1' ? first.promise : answered(200, ANSWER)),
    });
    const blocked = worktrees.prepare(START_WORK);
    expect(await worktrees.prepare({ ...START_WORK, sessionId: 's2' })).toMatchObject({ ok: true });
    expect(posts.map((post) => post.body.session_id)).toEqual(['s1', 's2']);
    first.resolve(answered(200, ANSWER));
    await blocked;
  });

  it('go on after a call that threw', async () => {
    let calls = 0;
    const { worktrees } = harness({
      answers: () => answered(200, ANSWER),
      agentEnv: async () => {
        calls += 1;
        if (calls === 1) throw new Error('shell read threw');
        return { env: { PATH: '/usr/bin' }, fallback: null };
      },
    });
    await expect(worktrees.prepare(START_WORK)).rejects.toThrow('shell read threw');
    expect(await worktrees.restore('s1')).toMatchObject({ ok: true });
  });
});

describe('parseWorktreesAnswer', () => {
  it('refuses a malformed entry or setup', () => {
    expect(parseWorktreesAnswer({ worktrees: [{ ...ANSWER.worktrees[0], path: 3 }], setup: null })).toBeNull();
    expect(parseWorktreesAnswer({ worktrees: ANSWER.worktrees, setup: { ok: 'yes' } })).toBeNull();
    expect(parseWorktreesAnswer(null)).toBeNull();
  });
});

/* A ClientRequest stand-in, for driving postToSidecar's clock by hand. */
class FakeRequest extends EventEmitter {
  readonly written: string[] = [];
  destroyed = false;
  end(body: string): void { this.written.push(body); }
  destroy(): void { this.destroyed = true; }
}

function fakeRequest() {
  const calls: { url: string; options: http.RequestOptions; request: FakeRequest; respond: (response: http.IncomingMessage) => void }[] = [];
  const request = ((url: string, options: http.RequestOptions, respond: (response: http.IncomingMessage) => void) => {
    const fake = new FakeRequest();
    calls.push({ url, options, request: fake, respond });
    return fake;
  }) as unknown as typeof http.request;
  return { calls, request };
}

function fakeResponse(status: number, body: string): http.IncomingMessage {
  const response = new EventEmitter() as http.IncomingMessage;
  response.statusCode = status;
  queueMicrotask(() => {
    response.emit('data', Buffer.from(body));
    response.emit('end');
  });
  return response;
}

const POST: SidecarPost = {
  url: 'http://127.0.0.1:26866/api/v1/factory/worktrees',
  headers: { Authorization: 'Bearer token' },
  body: { session_id: 's1' },
  deadlineMs: PREPARE_DEADLINE_MS,
};

describe('postToSidecar', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads an answer that comes after fetch's 300-second header limit, on a connection of its own", async () => {
    vi.useFakeTimers();
    const { calls, request } = fakeRequest();
    let settled = false;
    const answer = postToSidecar(POST, request).then((value) => { settled = true; return value; });
    expect(calls[0].options).toMatchObject({ method: 'POST', agent: false });
    expect(calls[0].options).not.toHaveProperty('timeout');
    await vi.advanceTimersByTimeAsync(301_000);
    expect(settled).toBe(false);
    calls[0].respond(fakeResponse(200, JSON.stringify(ANSWER)));
    expect(await answer).toEqual({ kind: 'answered', status: 200, body: ANSWER });
    expect(calls[0].request.destroyed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears its deadline when the connection fails', async () => {
    vi.useFakeTimers();
    const { calls, request } = fakeRequest();
    const answer = postToSidecar(POST, request);
    calls[0].request.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    expect(await answer).toMatchObject({ kind: 'unreachable' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up at its deadline, closes the connection, and answers timed out', async () => {
    vi.useFakeTimers();
    const { calls, request } = fakeRequest();
    let settled = false;
    const answer = postToSidecar(POST, request).then((value) => { settled = true; return value; });
    await vi.advanceTimersByTimeAsync(2_699_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toEqual({ kind: 'timed_out' });
    expect(calls[0].request.destroyed).toBe(true);
    calls[0].request.emit('error', new Error('socket hang up'));
    expect(await answer).toEqual({ kind: 'timed_out' });
  });

  describe('against a real loopback server', () => {
    let server: http.Server | null = null;

    afterEach(async () => {
      server?.closeAllConnections();
      await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
      server = null;
    });

    function listen(handler: http.RequestListener): Promise<number> {
      return new Promise((resolve) => {
        server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => resolve((server!.address() as AddressInfo).port));
      });
    }

    it('sends the headers and the JSON body, and reads the JSON answer and its status', async () => {
      const received: { method?: string; headers?: http.IncomingHttpHeaders; body?: string } = {};
      const port = await listen((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          Object.assign(received, { method: req.method, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
          res.writeHead(422, { 'Content-Type': 'application/json', 'X-Cowork-Anton-Problem': 'too_old' });
          res.end(JSON.stringify({ error: 'checkout_failed', git: 'fatal: not a git repository' }));
        });
      });
      const answer = await postToSidecar({ ...POST, url: `http://127.0.0.1:${port}/api/v1/factory/worktrees`, deadlineMs: 5_000 });
      expect(answer).toEqual({ kind: 'answered', status: 422, body: { error: 'checkout_failed', git: 'fatal: not a git repository' },
        headers: expect.objectContaining({ 'content-type': 'application/json', 'x-cowork-anton-problem': 'too_old' }) });
      expect(received.method).toBe('POST');
      expect(received.headers).toMatchObject({ authorization: 'Bearer token', 'content-type': 'application/json' });
      expect(JSON.parse(received.body ?? '')).toEqual({ session_id: 's1' });
    });

    it('answers unreachable with the cause when nothing listens', async () => {
      const port = await listen(() => undefined);
      await new Promise((resolve) => server!.close(resolve));
      server = null;
      const answer = await postToSidecar({ ...POST, url: `http://127.0.0.1:${port}/x`, deadlineMs: 5_000 });
      expect(answer.kind).toBe('unreachable');
      expect(answer.kind === 'unreachable' && (answer.error as NodeJS.ErrnoException).code).toBe('ECONNREFUSED');
    });

    it('answers broken when the sidecar breaks the connection mid-answer', async () => {
      const port = await listen((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"worktrees": [');
        setTimeout(() => res.socket?.destroy(), 20);
      });
      const answer = await postToSidecar({ ...POST, url: `http://127.0.0.1:${port}/x`, deadlineMs: 5_000 });
      expect(answer.kind).toBe('broken');
    });

    it('answers broken when the sidecar took the body and stopped before it answered', async () => {
      let took = false;
      const port = await listen((req) => {
        req.on('data', () => undefined);
        req.on('end', () => {
          took = true;
          setTimeout(() => req.socket.destroy(), 20);
        });
      });
      const answer = await postToSidecar({ ...POST, url: `http://127.0.0.1:${port}/x`, deadlineMs: 5_000 });
      expect(took).toBe(true);
      expect(answer.kind).toBe('broken');
      expect(answer.kind === 'broken' && (answer.error as NodeJS.ErrnoException).code).toBe('ECONNRESET');
    });
  });
});

describe("the module's default calls", () => {
  let server: http.Server | null = null;
  const received: { url?: string; headers: http.IncomingHttpHeaders; body: unknown }[] = [];

  beforeEach(() => {
    vi.resetModules();
    received.length = 0;
    shellRead.mockReset();
    shellRead.mockResolvedValue({ ok: true, shell: '/bin/zsh', env: { PATH: '/usr/bin' } });
    electronState.isPackaged = false;
    homeState.kind = 'dev';
    serverState.store = STORE_A;
    Object.defineProperty(process, 'platform', { value: 'darwin' });
  });

  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: PLATFORM });
    vi.useRealTimers();
    server?.closeAllConnections();
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    server = null;
  });

  /* `answer` gives the reply, null for none, or 'drop' to close the
     connection after the body arrived, as a sidecar an organization switch
     stops does. */
  function sidecar(answer: (url: string) => { status: number; body: unknown } | null | 'drop'): Promise<void> {
    return new Promise((resolve) => {
      server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          received.push({ url: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          const reply = answer(req.url ?? '');
          if (reply === 'drop') {
            req.socket.destroy();
            return;
          }
          if (!reply) return;
          res.writeHead(reply.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(reply.body));
        });
      });
      server.listen(0, '127.0.0.1', () => {
        serverState.origin = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
        resolve();
      });
    });
  }

  async function loadModules() {
    const auth = await import('../server-auth');
    auth.publishServerCredentials({ authToken: 'launch-token', windowProof: 'launch-proof' });
    return import('./worktrees');
  }

  it('reject, without throwing, before app.ts hands over the quit flag', async () => {
    const worktrees = await import('./worktrees');
    const calls = [
      () => worktrees.prepareFactoryWorktrees(START_WORK),
      () => worktrees.restoreFactoryWorktrees('s1'),
      () => worktrees.releaseFactoryWorktrees('s1'),
    ];
    for (const call of calls) {
      let pending: Promise<unknown> | null = null;
      expect(() => { pending = call(); }).not.toThrow();
      await expect(pending).rejects.toThrow(/initFactoryWorktrees/);
    }
  });

  it("send the launch's bearer token and window proof on prepare and release", async () => {
    await sidecar((url) => (url.endsWith('/release') ? { status: 200, body: { removed: ['wt_a'] } } : { status: 200, body: ANSWER }));
    const worktrees = await loadModules();
    await worktrees.initFactoryWorktrees(() => false);
    expect(await worktrees.prepareFactoryWorktrees(START_WORK)).toMatchObject({ ok: true });
    expect(await worktrees.releaseFactoryWorktrees('s1')).toEqual({ skipped: null, removed: ['wt_a'], error: null });
    expect(received.map((request) => request.url)).toEqual(['/api/v1/factory/worktrees', '/api/v1/factory/worktrees/release']);
    for (const request of received) {
      expect(request.headers).toMatchObject({ authorization: 'Bearer launch-token', 'x-cowork-window-proof': 'launch-proof' });
    }
    expect(received[0].body).toMatchObject({ env: { PATH: '/usr/bin', MY_VAR: 'mine' } });
  });

  it("read app.ts's quit flag, and send nothing while Cowork quits", async () => {
    await sidecar(() => ({ status: 200, body: { removed: [] } }));
    const worktrees = await loadModules();
    let quitting = false;
    await worktrees.initFactoryWorktrees(() => quitting);
    quitting = true;
    expect(await worktrees.releaseFactoryWorktrees('s1')).toEqual({ skipped: 'quitting', removed: [], error: null });
    expect(received).toHaveLength(0);
  });

  it("skip a release after a switch to another organization's store", async () => {
    await sidecar((url) => (url.endsWith('/release') ? { status: 200, body: { removed: ['wt_a'] } } : { status: 200, body: ANSWER }));
    const worktrees = await loadModules();
    await worktrees.initFactoryWorktrees(() => false);
    await worktrees.prepareFactoryWorktrees(START_WORK);
    serverState.store = STORE_B;
    expect(await worktrees.releaseFactoryWorktrees('s1')).toEqual({ skipped: 'other_store', removed: [], error: null });
    expect(received).toHaveLength(1);
  });

  it('skip the release after a switch when the stopped sidecar broke the prepare it had taken', async () => {
    await sidecar((url) => (url.endsWith('/release') ? { status: 404, body: { error: 'session_not_found' } } : 'drop'));
    const worktrees = await loadModules();
    await worktrees.initFactoryWorktrees(() => false);
    expect(await worktrees.prepareFactoryWorktrees(START_WORK)).toMatchObject({ ok: false, status: 0, error: 'sidecar_unreachable' });
    serverState.store = STORE_B;
    expect(await worktrees.releaseFactoryWorktrees('s1')).toEqual({ skipped: 'other_store', removed: [], error: null });
    expect(received.map((request) => request.url)).toEqual(['/api/v1/factory/worktrees']);
  });

  it('give up on a release the sidecar does not answer within 10 seconds', async () => {
    await sidecar(() => null);
    const worktrees = await loadModules();
    await worktrees.initFactoryWorktrees(() => false);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const release = worktrees.releaseFactoryWorktrees('s1');
    await vi.waitFor(() => expect(received).toHaveLength(1), { interval: 5, timeout: 2_000 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await release).toEqual({ skipped: null, removed: [], error: 'timed_out' });
  });

  it('start the login shell read at app ready in a factory run', async () => {
    const worktrees = await loadModules();
    await worktrees.initFactoryWorktrees(() => false);
    expect(shellRead).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['preview', 'git', 'factory-m0', 'darwin', true],
    ['preview', 'git', 'staging', 'darwin', false],
    ['preview', 'pypi', 'factory-m0', 'darwin', false],
    ['stable', 'git', 'factory-m0', 'darwin', false],
    ['prod', 'git', 'factory-m0', 'darwin', false],
    ['preview', 'git', 'factory-m0', 'linux', true],
    ['preview', 'git', 'staging', 'linux', false],
    ['stable', 'git', 'factory-m0', 'linux', false],
    ['preview', 'git', 'factory-m0', 'win32', false],
  ] as const)('enables a packaged %s/%s/%s build on %s: %s', async (kind, channel, ref, platform, expected) => {
    electronState.isPackaged = true;
    homeState.kind = kind;
    Object.assign(install, { channel, ref });
    Object.defineProperty(process, 'platform', { value: platform });
    expect((await loadModules()).factoryRunEnabled()).toBe(expected);
  });

  it('leave the login shell read to the first prepare outside a factory run', async () => {
    const worktrees = await loadModules();
    electronState.isPackaged = true;
    await worktrees.initFactoryWorktrees(() => false);
    electronState.isPackaged = false;
    homeState.kind = 'preview';
    await worktrees.initFactoryWorktrees(() => false);
    homeState.kind = 'dev';
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await worktrees.initFactoryWorktrees(() => false);
    expect(shellRead).not.toHaveBeenCalled();
  });

  it('log a shell read that threw, without rejecting', async () => {
    const worktrees = await loadModules();
    const error = new Error('spawn threw');
    shellRead.mockRejectedValue(error);
    await expect(worktrees.initFactoryWorktrees(() => false)).resolves.toBeUndefined();
    expect(diagnosticMock).toHaveBeenCalledWith('main.factory.worktrees', 'WARNING', 'factory_login_shell_read_failed', error);
  });
});
