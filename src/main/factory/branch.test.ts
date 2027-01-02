import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../shared/diagnostics', () => ({ diagnostic: vi.fn() }));

import { CODEX_START_LINE_SHELL } from '../../shared/factory-contract';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import {
  BRANCH_CHECK_PATH, BRANCH_CHECK_STATES, BRANCH_CREATE_STATES, BRANCH_PATH, BRANCH_PHASES, BRANCH_RUN_PATH, NO_REPOSITORY_REASONS,
  type BranchCheck, type BranchRefusal, type BranchResult, type BranchRunAnswer, type BranchTarget,
} from '../../shared/factory-branch';
import {
  BRANCH_CHECK_DEADLINE_MS,
  BRANCH_CHECK_MS_PER_REPOSITORY,
  BRANCH_CREATE_DEADLINE_MS,
  BRANCH_CREATE_MS_PER_REPOSITORY,
  createFactoryBranch,
  parseBranchRefusal,
  parseBranchTarget,
  type BranchBody,
  type BranchCreateBody,
  type FactoryBranchDeps,
} from './branch';
import type { SidecarAnswer, SidecarPost } from './worktrees';

const TARGET = { origin: 'http://127.0.0.1:47311', headers: { Authorization: 'Bearer b', 'X-Cowork-App-Secret': 's' }, generation: 'g1' };
const WORK_ITEM_ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const BUILD: BranchTarget = { workItemId: WORK_ITEM_ID, flowAgent: 'build', name: 'jdoe/wi-3f9a1c2e-fix-the-flaky-login-test' };
const ENV = { PATH: '/usr/bin', HOME: '/Users/me', GIT_TERMINAL_PROMPT: '1' };
const FREE = { resource_id: 'res_1', repo: 'alpha-api', state: 'free', git: null };
const TAKEN = { resource_id: 'res_2', repo: 'alpha-web', state: 'taken', git: 'abc123\trefs/heads/jdoe/wi-3f9a1c2e-fix-the-flaky-login-test' };
const MISSING = { resource_id: 'res_3', repo: 'alpha-docs', state: 'missing', git: 'Repository alpha-docs has no checkout on this computer' };
/* Fix my PR's states for the PR's branch in the user's checkout. */
const CHECKED_OUT = { resource_id: 'res_1', repo: 'alpha-api', state: 'checked_out', git: "'jdoe/fix-login' is checked out at '/Users/jdoe/alpha-api'" };
const DIVERGED = { resource_id: 'res_1', repo: 'alpha-api', state: 'diverged', git: "'jdoe/fix-login' has commits that origin/jdoe/fix-login doesn't" };
const BEHIND = { resource_id: 'res_1', repo: 'alpha-api', state: 'behind', git: null };
const GIT_FAILURES = [
  { resource_id: 'res_1', repo: 'alpha-api', git: 'fatal: could not read from remote repository' },
  { resource_id: 'res_2', repo: 'alpha-web', git: 'The remote did not answer in time' },
] as const;
const YES = () => true;

function branch(answer: SidecarAnswer | (() => SidecarAnswer), overrides: Partial<FactoryBranchDeps> = {}) {
  const posts: SidecarPost<BranchBody | BranchCreateBody>[] = [];
  const deps: FactoryBranchDeps = {
    sidecar: () => TARGET,
    send: vi.fn(async (post: SidecarPost<BranchBody | BranchCreateBody>) => {
      posts.push(post);
      return typeof answer === 'function' ? answer() : answer;
    }),
    agentEnv: async () => ({ env: ENV, fallback: null }),
    ...overrides,
  };
  return { api: createFactoryBranch(deps), posts };
}

const answered = (status: number, body: unknown): SidecarAnswer => ({ kind: 'answered', status, body, headers: {} });

describe('the branch check', () => {
  it('posts the agent, the name and the login shell environment to the work item’s route', async () => {
    const check = { name: BUILD.name, own: false, refusal: null, startable: false, repositories: [FREE, TAKEN] };
    const { api, posts } = branch(answered(200, check));
    expect(await api.check(BUILD, YES)).toEqual({ ok: true, check });
    expect(posts).toEqual([{
      url: `http://127.0.0.1:47311/api/v1/factory/work-items/${WORK_ITEM_ID}/branch-check`,
      headers: TARGET.headers,
      body: { flow_agent: 'build', name: BUILD.name, environment: ENV },
      deadlineMs: BRANCH_CHECK_DEADLINE_MS,
    }]);
  });

  it('reads a repository the name can’t go in', async () => {
    const check = { name: BUILD.name, own: false, refusal: null, startable: false, repositories: [FREE, MISSING] };
    expect(await branch(answered(200, check)).api.check(BUILD, YES)).toEqual({ ok: true, check });
  });

  it.each([['checked out', CHECKED_OUT, false], ['diverged', DIVERGED, false], ['behind the PR', BEHIND, true]] as const)(
    "reads a Fix my PR branch that is %s", async (_case, repository, startable) => {
      const check = { name: 'jdoe/fix-login', own: true, refusal: null, startable, repositories: [repository] };
      const { api, posts } = branch(answered(200, check));
      expect(await api.check({ ...BUILD, flowAgent: 'review', workKind: 'pr_fix', name: null }, YES)).toEqual({ ok: true, check });
      /* The sidecar reads the kind from the work item, so the body names none. */
      expect(posts[0].body).toEqual({ flow_agent: 'review', name: null, environment: ENV });
    });

  it('posts nothing when the store changed while the shell read ran', async () => {
    let active = true;
    const { api, posts } = branch(answered(200, {}), {
      agentEnv: async () => { active = false; return { env: ENV, fallback: null }; },
    });
    expect(await api.check(BUILD, () => active)).toEqual({ ok: false, error: 'unavailable' });
    expect(await api.create(BUILD, 'ask_1', () => active)).toEqual({ ok: false, refusal: { error: 'unavailable' } });
    expect(posts).toEqual([]);
  });

  it('reads a refused name, a Project with no repository and a work item that names none', async () => {
    expect(await branch(answered(422, { error: 'invalid_branch_name' })).api.check(BUILD, YES)).toEqual({ ok: false, error: 'invalid_branch_name' });
    const none = { name: 'wi-3f9a1c2e', own: false, refusal: 'no_repository', startable: false, repositories: [] };
    expect(await branch(answered(200, none)).api.check(BUILD, YES)).toEqual({ ok: true, check: none });
    for (const refusal of ['no_remote_repository', 'no_repository_selected']) {
      const check = { ...none, refusal };
      expect(await branch(answered(200, check)).api.check(BUILD, YES)).toEqual({ ok: true, check });
    }
  });

  it.each([
    ['an answer it can’t read', answered(200, { name: 'x', own: false, refusal: null, startable: true, repositories: [{ ...FREE, state: 'created' }] })],
    ['a 404 from an older sidecar', answered(404, { detail: 'Not Found' })],
    ['a server error', answered(500, null)],
    ['a call that timed out', { kind: 'timed_out' } as const],
    ['a refused connection', { kind: 'unreachable', error: new Error('ECONNREFUSED') } as const],
  ])('answers unavailable for %s, never a free name', async (_case, answer) => {
    expect(await branch(answer).api.check(BUILD, YES)).toEqual({ ok: false, error: 'unavailable' });
  });

  it('sends nothing while no proven sidecar runs', async () => {
    const { api, posts } = branch(answered(200, {}), { sidecar: () => null });
    expect(await api.check(BUILD, YES)).toEqual({ ok: false, error: 'unavailable' });
    expect(posts).toEqual([]);
  });
});

describe('making the branch', () => {
  it('posts to the branch route and reads the branch it made', async () => {
    const result = { branch: BUILD.name, repositories: [{ ...FREE, state: 'created' }, { ...TAKEN, state: 'own', git: null }] };
    const { api, posts } = branch(answered(200, result));
    expect(await api.create(BUILD, 'ask_1', YES)).toEqual({ ok: true, result });
    expect(posts[0].url).toBe(`http://127.0.0.1:47311/api/v1/factory/work-items/${WORK_ITEM_ID}/branch`);
    expect(posts[0].body).toEqual({ flow_agent: 'build', name: BUILD.name, environment: ENV, ask_id: 'ask_1' });
    expect(posts[0].deadlineMs).toBe(BRANCH_CREATE_DEADLINE_MS);
  });

  it.each([
    ['a taken name', answered(409, { error: 'branch_taken', repositories: [FREE, TAKEN] }), { error: 'branch_taken', repositories: [FREE, TAKEN] }],
    ['a PR branch checked out in a folder', answered(409, { error: 'branch_checked_out', repositories: [CHECKED_OUT] }),
      { error: 'branch_checked_out', repositories: [CHECKED_OUT] }],
    ['a PR branch with commits the PR lacks', answered(409, { error: 'branch_diverged', repositories: [DIVERGED] }),
      { error: 'branch_diverged', repositories: [DIVERGED] }],
    ['a missing repository', answered(409, { error: 'repository_missing', repositories: [FREE, MISSING] }),
      { error: 'repository_missing', repositories: [FREE, MISSING] }],
    ['an ask that changed', answered(409, { error: 'ask_changed' }), { error: 'ask_changed' }],
    ['a start Auto declined', answered(409, { error: 'auto_declined' }), { error: 'auto_declined' }],
    ['no repository', answered(409, { error: 'no_repository' }), { error: 'no_repository' }],
    ['folders with no remote', answered(409, { error: 'no_remote_repository' }), { error: 'no_remote_repository' }],
    ['a work item that names no repository', answered(409, { error: 'no_repository_selected' }), { error: 'no_repository_selected' }],
    ['a refused name', answered(422, { error: 'invalid_branch_name' }), { error: 'invalid_branch_name' }],
    ['a Codex start line that opens with !', answered(422, { detail: [
      { type: 'value_error', loc: ['body', 'name'], msg: 'x' },
      { type: 'codex_start_line_shell', loc: ['body', 'approval'], msg: 'Codex would run the start line as a shell command' },
    ] }), { error: 'codex_start_line_shell' }],
    ['another validation refusal', answered(422, { detail: [{ type: 'value_error', loc: ['body', 'approval'], msg: 'x' }] }), { error: 'unavailable' }],
    ['the ask route’s refusal in a string detail', answered(422, { detail: 'codex_start_line_shell' }), { error: 'unavailable' }],
    ['Git’s failure in two repositories', answered(503, { error: 'git_failed', failures: GIT_FAILURES }), { error: 'git_failed', failures: GIT_FAILURES }],
    ['a 409 it can’t read', answered(409, { error: 'branch_taken' }), { error: 'unavailable' }],
    ['a 503 without Git’s failures', answered(503, { error: 'git_failed' }), { error: 'unavailable' }],
    ['a 503 with an empty list of failures', answered(503, { error: 'git_failed', failures: [] }), { error: 'unavailable' }],
    ['a 503 with one failure it can’t read', answered(503, { error: 'git_failed', failures: [GIT_FAILURES[0], { ...GIT_FAILURES[1], git: null }] }), { error: 'unavailable' }],
    ['a 503 with a failure that is no object', answered(503, { error: 'git_failed', failures: [GIT_FAILURES[0], 'fatal: not found'] }), { error: 'unavailable' }],
    ['a 503 with a failure that names no repository', answered(503, { error: 'git_failed', failures: [{ ...GIT_FAILURES[0], repo: null }] }), { error: 'unavailable' }],
    ['Git’s failure as an older sidecar names it, with no list', answered(503, { error: 'git_failed', ...GIT_FAILURES[0] }), { error: 'git_failed', failures: [GIT_FAILURES[0]] }],
    ['an older sidecar’s failure that names no repository', answered(503, { error: 'git_failed', ...GIT_FAILURES[0], repo: null }), { error: 'unavailable' }],
    ['a 200 it can’t read', answered(200, { branch: 7, repositories: [] }), { error: 'unavailable' }],
    ['a broken connection', { kind: 'broken', error: new Error('socket hang up') } as const, { error: 'unavailable' }],
  ])('refuses on %s', async (_case, answer, refusal) => {
    expect(await branch(answer).api.create(BUILD, 'ask_1', YES)).toEqual({ ok: false, refusal });
  });
});

describe('the deadline', () => {
  const repositories = (count: number) => Array.from({ length: count }, (_, index) => ({ ...FREE, resource_id: 'res_' + index }));

  it('allows every repository the last check counted a turn of its own, from the fixed floor', async () => {
    let next: SidecarAnswer = answered(200, { name: BUILD.name, own: false, refusal: null, startable: true, repositories: repositories(4) });
    const { api, posts } = branch(() => next);
    await api.check(BUILD, YES);
    await api.check(BUILD, YES);
    next = answered(200, { branch: BUILD.name, repositories: [] });
    await api.create(BUILD, 'ask_1', YES);
    await api.check({ ...BUILD, workItemId: '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f' }, YES);
    expect(posts.map(post => post.deadlineMs)).toEqual([130_000, 180_000, 760_000, 130_000]);
  });

  it('counts the repositories a taken name lists, and keeps the floor for one repository', async () => {
    let next: SidecarAnswer = answered(409, { error: 'branch_taken', repositories: [FREE, TAKEN, { ...FREE, resource_id: 'res_3' }] });
    const { api, posts } = branch(() => next);
    await api.create(BUILD, 'ask_1', YES);
    await api.create(BUILD, 'ask_1', YES);
    next = answered(200, { name: BUILD.name, own: false, refusal: null, startable: true, repositories: [FREE] });
    await api.check(BUILD, YES);
    await api.create(BUILD, 'ask_1', YES);
    expect(posts.map(post => post.deadlineMs)).toEqual([380_000, 570_000, 135_000, 380_000]);
  });

  it('doubles after each call that timed out, to at most four times the usual deadline, and drops back after an answer', async () => {
    let next: SidecarAnswer = { kind: 'timed_out' };
    const { api, posts } = branch(() => next);
    for (let call = 0; call < 4; call += 1) await api.check(BUILD, YES);
    next = answered(200, { name: BUILD.name, own: false, refusal: null, startable: true, repositories: [FREE] });
    await api.check(BUILD, YES);
    await api.check(BUILD, YES);
    expect(posts.map(post => post.deadlineMs)).toEqual([130_000, 260_000, 520_000, 520_000, 520_000, 130_000]);
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('leaves each repository, and the floor, the longest the paired sidecar gives their Git commands', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json',
      'from cowork.factory.work_item_branch import FETCH_TIMEOUT_SECONDS, GIT_TIMEOUT_SECONDS',
      'print(json.dumps([GIT_TIMEOUT_SECONDS * 1000, FETCH_TIMEOUT_SECONDS * 1000]))',
    ].join('\n')], { encoding: 'utf8', timeout: 25_000 });
    const [git, fetch] = JSON.parse(output) as [number, number];
    /* A remote is asked twice, half a second apart. */
    const asked = 2 * git + 500;
    expect(BRANCH_CHECK_MS_PER_REPOSITORY).toBeGreaterThan(asked);
    /* A create may look for an earlier branch's commits before it fetches. */
    expect(BRANCH_CREATE_MS_PER_REPOSITORY).toBeGreaterThan(asked + git + fetch);
    /* Two repositories on one checkout, or one Fix my PR's fetch. */
    expect(BRANCH_CHECK_DEADLINE_MS).toBeGreaterThan(Math.max(2 * asked, fetch));
    /* Two repositories on one checkout, or one whose earlier commits don't
       fetch before its base does. */
    expect(BRANCH_CREATE_DEADLINE_MS).toBeGreaterThan(Math.max(2 * (asked + git + fetch), asked + git + 2 * fetch));
  }, 30_000);
});

describe('parseBranchTarget', () => {
  it('keeps a well-formed target and a null name', () => {
    expect(parseBranchTarget(BUILD)).toEqual(BUILD);
    expect(parseBranchTarget({ ...BUILD, name: null })).toEqual({ ...BUILD, name: null });
  });

  it("keeps the work item's kind, or none", () => {
    const review = { ...BUILD, flowAgent: 'review', workKind: 'pr_fix', name: null };
    expect(parseBranchTarget(review)).toEqual(review);
    expect(parseBranchTarget({ ...review, workKind: null })).toEqual({ ...review, workKind: null });
    expect(parseBranchTarget({ ...review, workKind: 'pr_fixes' })).toBeNull();
    expect(parseBranchTarget({ ...review, workKind: 7 })).toBeNull();
  });

  /* The work item ID must be canonical, as the worktree checks require: an
     old `wi_` ID, a bare number and an uppercase UUID are malformed. */
  it.each([
    null, [], WORK_ITEM_ID, { ...BUILD, workItemId: '' }, { ...BUILD, workItemId: 'w'.repeat(257) },
    { ...BUILD, workItemId: 'wi_3' }, { ...BUILD, workItemId: '3' }, { ...BUILD, workItemId: WORK_ITEM_ID.toUpperCase() },
    { ...BUILD, workItemId: '{' + WORK_ITEM_ID + '}' }, { ...BUILD, flowAgent: 'builder' },
    { ...BUILD, name: undefined }, { ...BUILD, name: 'x'.repeat(256) },
  ])('refuses %j', (value) => {
    expect(parseBranchTarget(value)).toBeNull();
  });
});

describe('the branch routes with the paired sidecar', () => {
  it('posts the exact click or resume generation with desktop account and window credentials', async () => {
    const { api, posts } = branch(answered(409, { error: 'code_worktree_unavailable' }));
    const approval = { decision: 'start' as const, opened_seq: 7, start_line: 'My edit',
      pick: { model: null, effort: null, ultracode: false }, memory_level: null };
    expect(await api.create(BUILD, 'ask_1', YES, approval)).toEqual({ ok: false, refusal: { error: 'code_worktree_unavailable' } });
    await api.create(BUILD, 'ask_1', YES, 7);
    expect(posts.map(post => post.body)).toEqual([
      { flow_agent: 'build', environment: ENV, name: BUILD.name, ask_id: 'ask_1', approval },
      { flow_agent: 'build', environment: ENV, name: BUILD.name, ask_id: 'ask_1', resume_opened_seq: 7 },
    ]);
    expect(posts[0].headers).toEqual({ ...TARGET.headers, [FACTORY_SIGNED_IN_HEADER]: '1' });
  });

  it("reads a queued Start's wait for its folder, and hands the send the signal that ends it", async () => {
    const { api, posts } = branch(answered(409, { error: 'queue_waits' }));
    const approval = { decision: 'start' as const, opened_seq: 7, queued_at: '2026-12-30T15:04:05Z',
      pick: { model: null, effort: null, ultracode: false }, memory_level: null };
    const { signal } = new AbortController();
    expect(await api.create(BUILD, 'ask_1', YES, approval, signal)).toEqual({ ok: false, refusal: { error: 'queue_waits' } });
    expect(posts[0].body).toMatchObject({ approval });
    expect(posts[0].signal).toBe(signal);
  });

  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar)('takes the bodies desktop main sends and answers the shapes it reads', () => {
    const check = { flow_agent: 'build', name: BUILD.name, environment: ENV } satisfies BranchBody;
    const approval = { decision: 'start' as const, opened_seq: 7, start_line: 'My edit',
      pick: { model: null, effort: null, ultracode: false }, memory_level: null };
    const create = { ...check, ask_id: 'ask_1', approval } satisfies BranchCreateBody;
    const resume = { ...check, ask_id: 'ask_1', resume_opened_seq: 7 } satisfies BranchCreateBody;
    const answer = { name: BUILD.name!, own: false, refusal: null, startable: false, repositories: [FREE, TAKEN, MISSING] } as BranchCheck;
    const noRemote: BranchCheck = { name: BUILD.name!, own: false, refusal: 'no_remote_repository', startable: false, repositories: [] };
    const result = { branch: BUILD.name, repositories: [{ ...FREE, state: 'created' }, { ...FREE, resource_id: 'res_9', state: 'own' }] } as BranchResult;
    const refusals: BranchRefusal[] = [
      { error: 'branch_taken', repositories: [TAKEN] } as BranchRefusal,
      { error: 'repository_missing', repositories: [MISSING] } as BranchRefusal,
      { error: 'ask_changed' }, { error: 'auto_declined' }, { error: 'no_repository' }, { error: 'no_remote_repository' },
      { error: 'no_repository_selected' }, { error: 'code_worktree_unavailable' },
      { error: 'git_failed', failures: GIT_FAILURES },
    ];
    const run: BranchRunAnswer = { run: { id: 1, ask_id: 'ask_1', running: true, repositories: BRANCH_PHASES.map((phase, index) => (
      { resource_id: `res_${index}`, repo: 'alpha-api', phase })) } };
    /* The hand-off's Codex start line that opens with `!`: the route's
       request model refuses it, and FastAPI answers its errors as `detail`. */
    const shell = { ...create, approval: { ...approval, start_line: '!git status', pick: { ...approval.pick, harness: 'codex_tab' } } };
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys',
      'from typing import get_args',
      'from pydantic import ValidationError',
      'from cowork.factory import branch_routes',
      'from cowork.factory.branch_runs import BranchRunPhase',
      'from cowork.factory.work_item_branch import BranchCheck, BranchResult, CheckState, CreateState, NoRepositoryReason',
      'check, create, resume, answer, no_remote, result, refusals, shell, run = json.load(sys.stdin)',
      'try:',
      '    branch_routes.BranchCreateRequest.model_validate(shell)',
      '    raise SystemExit("the shell start line passed")',
      'except ValidationError as error:',
      '    shell_detail = json.loads(error.json(include_url=False, include_context=False, include_input=False))',
      'branch_routes.BranchRequest.model_validate(check)',
      'branch_routes.BranchCreateRequest.model_validate(create)',
      'branch_routes.BranchCreateRequest.model_validate(resume)',
      'assert set(create) | set(resume) == set(branch_routes.BranchCreateRequest.model_fields)',
      'BranchCheck.model_validate(answer)',
      'BranchCheck.model_validate(no_remote)',
      'run_route, = (route for route in branch_routes.router.routes if route.path.endswith("/branch-run"))',
      'run_answer = run_route.response_model.model_validate(run)',
      'assert json.loads(run_answer.model_dump_json()) == run',
      'BranchResult.model_validate(result)',
      'models = [branch_routes.BranchBlockedRefusal, branch_routes.BranchBlockedRefusal, branch_routes.AskChangedRefusal,',
      '          branch_routes.AutoDeclinedRefusal, branch_routes.NoRepositoryRefusal, branch_routes.NoRepositoryRefusal,',
      '          branch_routes.NoRepositoryRefusal,',
      '          branch_routes.WorktreeUnavailableRefusal, branch_routes.GitFailedRefusal]',
      'for model, body in zip(models, refusals, strict=True):',
      '    assert set(body) == set(model.model_fields), (model.__name__, body)',
      '    model.model_validate(body)',
      'paths = sorted("/api/v1/factory" + route.path for route in branch_routes.router.routes if route.path.startswith("/work-items/"))',
      'print(json.dumps([paths, sorted(get_args(CheckState)), sorted(get_args(CreateState)), sorted(get_args(NoRepositoryReason)), sorted(get_args(BranchRunPhase)), shell_detail]))',
    ].join('\n')], { input: JSON.stringify([check, create, resume, answer, noRemote, result, refusals, shell, run]), encoding: 'utf8', timeout: 25_000 });
    const [paths, checkStates, createStates, noRepository, runPhases, shellDetail] = JSON.parse(output) as [string[], string[], string[], string[], string[], unknown];
    expect(parseBranchRefusal(422, { detail: shellDetail })).toEqual({ error: CODEX_START_LINE_SHELL });
    expect(paths).toEqual([BRANCH_PATH, BRANCH_CHECK_PATH, BRANCH_RUN_PATH].sort());
    expect(checkStates).toEqual([...BRANCH_CHECK_STATES].sort());
    expect(createStates).toEqual([...BRANCH_CREATE_STATES].sort());
    expect(noRepository).toEqual([...NO_REPOSITORY_REASONS].sort());
    expect(runPhases).toEqual([...BRANCH_PHASES].sort());
  }, 30_000);
});
