import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DIALOG_OFFSETS, dialogScreen } from '../../../tests/helpers/claudeScreens';
import { AGENT_VIEW_PATH, type AgentViewRequest } from '../../shared/factory-contract';
import {
  AGENT_LIST_SETTINGS, boundedWaitingFor, createAgentList, parseAgentList, runClaudeAgents, type AgentListRun, type ClaudeProcess,
} from './agent-list';
import type { ScreenRead, ScreenSnapshot } from './claude-screen';
import { TAB_ENV_ADDED } from './launch-env';

const HOME = '/Users/me';
const WORK_CONFIG = '/Users/me/.claude-work';
const CREDENTIAL = 'sk-ant-api03-planted-credential';
/* 2026-12-06T09:29:00.000Z, a minute before each test's clock starts. */
const SPAWNED_AT = Date.UTC(2026, 11, 6, 9, 29);

/* Recorded Claude Code 2.1.355 screens, rendered before the fake timers
   start, since the headless terminal parses on its own timers. */
const SCREENS = new Map<string, ScreenSnapshot>();
beforeAll(async () => {
  for (const name of ['mcp-permission-write', 'mcp-permission-held', 'bash-permission', 'elicitation'] as const) {
    SCREENS.set(name, await dialogScreen(name));
  }
  SCREENS.set('idle', await dialogScreen('bash-permission', 1_000));
  SCREENS.set('mcp-panel', await dialogScreen('slash-panels-idle', DIALOG_OFFSETS.slashPanelsIdle.mcp));
  SCREENS.set('memory-panel-busy', await dialogScreen('slash-panels-busy', DIALOG_OFFSETS.slashPanelsBusy.memory));
  SCREENS.set('overwrite', await dialogScreen('overwrite', DIALOG_OFFSETS.overwrite['120x32'].header));
  SCREENS.set('overwrite-header-off', await dialogScreen('overwrite', DIALOG_OFFSETS.overwrite['100x24'].headerOff, '100x24'));
  SCREENS.set('mcp-server-detail', await dialogScreen('mcp-panel-views', DIALOG_OFFSETS.mcpPanelViews.claudeAi));
  SCREENS.set('mcp-tool-list', await dialogScreen('mcp-panel-views', DIALOG_OFFSETS.mcpPanelViews.toolList));
  SCREENS.set('teammate-edit-29', await dialogScreen('teammate', DIALOG_OFFSETS.teammate['29x30'].edit, '29x30'));
  SCREENS.set('transcript-view', await dialogScreen('transcript-view', DIALOG_OFFSETS.transcriptView.working));
});
const shows = (name: string) => async (): Promise<ScreenRead> => ({ kind: 'read', screen: SCREENS.get(name)! });

/* A tab whose pty host keeps no mirror, as one that asked for none. */
const NO_MIRROR = async (): Promise<ScreenRead> => ({ kind: 'unread', reason: 'no_mirror' });

function claude(n: number, env: Record<string, string> = {}, readScreen: () => Promise<ScreenRead> = NO_MIRROR): ClaudeProcess {
  return {
    sessionId: `3b2f6a9e-1c44-4d5e-9e8a-${String(n).padStart(12, '0')}`, launchSeq: 40 + n, pid: 4240 + n,
    spawnedAt: SPAWNED_AT + n * 1_000, claudePath: '/Users/me/.local/bin/claude',
    env: { HOME, PATH: '/usr/bin', ANTHROPIC_API_KEY: CREDENTIAL, ...TAB_ENV_ADDED, ...env },
    readScreen,
  };
}

interface ListedRow { pid: number; status: string; waitingFor?: unknown; name?: string; sessionId?: string }

/* What `claude agents --json` prints for one agent. */
function printed(row: ListedRow) {
  return { cwd: '/Users/me/wt', kind: 'interactive', startedAt: '2026-12-06T09:00:00.000Z', sessionId: 'conversation', name: 'start-work-12', ...row };
}

function harness(initial: ClaudeProcess[] = []) {
  let processes = initial;
  let elsewhere = false;
  let current = true;
  let connected = true;
  const rows = new Map<number, ListedRow>(initial.map(p => [p.pid, { pid: p.pid, status: 'busy' }]));
  const runs: { at: number; claudePath: string; env: Readonly<Record<string, string>> }[] = [];
  const outputs = new Map<string, () => Promise<AgentListRun>>();
  const posts: AgentViewRequest[] = [];
  const inits: RequestInit[] = [];
  let answer = (body: AgentViewRequest): Response => Response.json({
    sessions: body.sessions.filter(s => s.row).map(s => ({ session_id: s.session_id, turn_index: 1, harness_session_id: 'conversation' })),
  });
  const run = vi.fn(async (claudePath: string, env: Readonly<Record<string, string>>): Promise<AgentListRun> => {
    runs.push({ at: Date.now(), claudePath, env });
    const custom = outputs.get(env.CLAUDE_CONFIG_DIR ?? 'default');
    if (custom) return custom();
    return { ok: true, stdout: JSON.stringify([...rows.values()].map(printed)) };
  });
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(new URL(String(input)).pathname).toBe(AGENT_VIEW_PATH);
    const body = JSON.parse(String(init?.body)) as AgentViewRequest;
    posts.push(body);
    inits.push(init ?? {});
    return answer(body);
  });
  const list = createAgentList({
    processes: () => (elsewhere ? [] : processes),
    running: () => processes.length > 0,
    run,
    connect: () => (connected ? { origin: 'http://127.0.0.1:47311', headers: { Authorization: 'Bearer bearer-1' }, current: () => current } : null),
    fetch,
    homeDir: HOME,
  });
  return {
    list, run, runs, posts, inits, fetch, rows,
    spawn(...more: ClaudeProcess[]) {
      processes = [...processes, ...more];
      for (const p of more) rows.set(p.pid, { pid: p.pid, status: 'busy' });
      list.update();
    },
    exit(...gone: ClaudeProcess[]) {
      processes = processes.filter(p => !gone.includes(p));
      list.update();
    },
    otherScope(value: boolean) { elsewhere = value; },
    output(folder: string, result: () => Promise<AgentListRun>) { outputs.set(folder, result); },
    answer(next: (body: AgentViewRequest) => Response) { answer = next; },
    disconnect() { connected = false; },
    staleConnection(stale = true) { current = !stale; },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-06T09:30:00.000Z'));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('the agent-list poll', () => {
  it('runs once per config folder every 5 s while a Claude Code process runs', async () => {
    const own = claude(1);
    const ownAgain = claude(2, { CLAUDE_CONFIG_DIR: '/Users/me/.claude/' });
    const work = claude(3, { CLAUDE_CONFIG_DIR: WORK_CONFIG });
    const h = harness();
    h.spawn(own, ownAgain, work);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.runs.map(r => r.env.CLAUDE_CONFIG_DIR ?? 'default')).toEqual(['/Users/me/.claude/', WORK_CONFIG]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.runs).toHaveLength(10);
    const ticks = [...new Set(h.runs.map(r => r.at))];
    expect(ticks).toHaveLength(5);
    for (const [index, at] of ticks.slice(1).entries()) {
      expect(Math.abs(at - ticks[index] - 5_000)).toBeLessThanOrEqual(1_000);
    }
    expect(h.posts).toHaveLength(5);
    expect(h.posts[0].sessions.map(s => s.session_id)).toEqual([own.sessionId, ownAgain.sessionId, work.sessionId]);
  });

  it('never starts a second run for a folder while its run is in flight', async () => {
    const own = claude(1);
    const work = claude(2, { CLAUDE_CONFIG_DIR: WORK_CONFIG });
    const h = harness();
    let finish!: (run: AgentListRun) => void;
    h.output(WORK_CONFIG, () => new Promise(done => { finish = done; }));
    h.spawn(own, work);
    await vi.advanceTimersByTimeAsync(20_000);
    const folders = () => h.runs.map(r => r.env.CLAUDE_CONFIG_DIR ?? 'default');
    expect(folders().filter(f => f === WORK_CONFIG)).toHaveLength(1);
    expect(folders().filter(f => f === 'default')).toHaveLength(4);
    expect(h.posts.map(post => post.sessions.map(s => s.session_id))).toEqual([[own.sessionId], [own.sessionId], [own.sessionId]]);
    finish({ ok: true, stdout: '[]' });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.posts).toHaveLength(4);
    expect(await h.list.read(own.sessionId)).toMatchObject({ seq: 4 });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(folders().filter(f => f === WORK_CONFIG)).toHaveLength(2);
  });

  it('runs zero times with no process, and stops after the last one exits', async () => {
    const h = harness();
    h.list.update();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.run).not.toHaveBeenCalled();
    expect(h.fetch).not.toHaveBeenCalled();
    const agent = claude(1);
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.run).toHaveBeenCalledOnce();
    h.exit(agent);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.run).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('runs nothing while the only running processes belong to another store', async () => {
    const h = harness();
    h.spawn(claude(1));
    h.otherScope(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.run).not.toHaveBeenCalled();
    h.otherScope(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.run).toHaveBeenCalledOnce();
  });

  it('matches a row to its process by pid alone', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    h.rows.clear();
    h.rows.set(9999, { pid: 9999, status: 'idle', sessionId: agent.sessionId, name: 'start-work-12' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions).toEqual([{
      session_id: agent.sessionId, launch_seq: 41, pid: 4241, spawned_at: '2026-12-06T09:29:01.000Z', row: null, screen: null,
      screen_lost: true,
    }]);
    expect(await h.list.read(agent.sessionId)).toBeNull();
    h.rows.set(agent.pid, { pid: agent.pid, status: 'busy' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[1].sessions[0].row).toEqual({ status: 'busy', waiting_for: null });
    expect(await h.list.read(agent.sessionId)).toMatchObject({ status: 'busy', turnIndex: 1, harnessSessionId: 'conversation' });
  });

  it('runs with the tab environment minus the agent-view switch, and sends the sidecar no environment', async () => {
    const agent = claude(1, { CLAUDE_CONFIG_DIR: WORK_CONFIG });
    expect(agent.env.CLAUDE_CODE_DISABLE_AGENT_VIEW).toBe('1');
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    const [run] = h.runs;
    expect(run.claudePath).toBe('/Users/me/.local/bin/claude');
    expect(run.env).not.toHaveProperty('CLAUDE_CODE_DISABLE_AGENT_VIEW');
    expect(run.env).toMatchObject({ CLAUDE_CONFIG_DIR: WORK_CONFIG, HOME, ANTHROPIC_API_KEY: CREDENTIAL });
    expect(agent.env.CLAUDE_CODE_DISABLE_AGENT_VIEW).toBe('1');
    expect(JSON.stringify(h.posts)).not.toContain(CREDENTIAL);
    expect(h.inits[0]).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer bearer-1', 'Content-Type': 'application/json' } });
  });

  it.each([
    ['fails', async (): Promise<AgentListRun> => ({ ok: false, reason: 'exit' })],
    ['throws', async (): Promise<AgentListRun> => { throw new Error('spawn EACCES'); }],
    ['prints no JSON', async (): Promise<AgentListRun> => ({ ok: true, stdout: 'Usage: claude agents' })],
    ['prints an object', async (): Promise<AgentListRun> => ({ ok: true, stdout: '{"agents":[]}' })],
  ])('leaves out the sessions of a folder whose run %s, and keeps their last read', async (_case, failure) => {
    const own = claude(1);
    const work = claude(2, { CLAUDE_CONFIG_DIR: WORK_CONFIG });
    const h = harness();
    h.spawn(own, work);
    await vi.advanceTimersByTimeAsync(5_000);
    const before = await h.list.read(work.sessionId);
    expect(before).toMatchObject({ status: 'busy' });
    h.output(WORK_CONFIG, failure);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[1].sessions.map(s => s.session_id)).toEqual([own.sessionId]);
    expect(await h.list.read(work.sessionId)).toEqual(before);
    h.output('default', failure);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts).toHaveLength(2);
  });

  it('posts nothing for a process whose only row it cannot read, and keeps its last read', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    const before = await h.list.read(agent.sessionId);
    expect(before).toMatchObject({ seq: 1, status: 'busy' });
    for (const row of [{ pid: agent.pid, status: 'starting' }, { pid: agent.pid, status: 'idle', waitingFor: 7 }]) {
      h.output('default', async () => ({ ok: true, stdout: JSON.stringify([printed(row)]) }));
      await vi.advanceTimersByTimeAsync(5_000);
      expect(h.posts).toHaveLength(1);
      expect(await h.list.read(agent.sessionId)).toEqual(before);
    }
    const other = claude(2);
    h.spawn(other);
    h.output('default', async () => ({ ok: true, stdout: JSON.stringify([printed({ pid: agent.pid, status: 'starting' })]) }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[1].sessions).toEqual([expect.objectContaining({ session_id: other.sessionId, row: null })]);
    h.output('default', async () => ({ ok: true, stdout: JSON.stringify([
      printed({ pid: agent.pid, status: 'starting' }), printed({ pid: agent.pid, status: 'idle' }),
    ]) }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[2].sessions[0]).toMatchObject({ session_id: agent.sessionId, row: { status: 'idle', waiting_for: null } });
  });

  it('logs a folder\u2019s failed run once, with its reason code alone, and again only after one of its runs succeeds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logged = () => warn.mock.calls.map(call => JSON.parse(String(call[0])) as Record<string, unknown>)
      .filter(line => line.logger === 'main.factory.agent-list' && line.event === 'factory_agent_list_run_failed');
    const own = claude(1);
    const work = claude(2, { CLAUDE_CONFIG_DIR: WORK_CONFIG });
    const h = harness();
    h.spawn(own, work);
    h.output(WORK_CONFIG, async () => ({ ok: true, stdout: `Usage: claude agents ${CREDENTIAL}` }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logged().map(line => line.reason)).toEqual(['not_json']);
    h.output(WORK_CONFIG, async () => ({ ok: false, reason: 'timeout' }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(logged()).toHaveLength(1);
    h.output(WORK_CONFIG, async () => ({ ok: true, stdout: '[]' }));
    await vi.advanceTimersByTimeAsync(5_000);
    h.output(WORK_CONFIG, async () => ({ ok: false, reason: 'timeout' }));
    await vi.advanceTimersByTimeAsync(10_000);
    h.output('default', async () => { throw new Error(`spawn ${CREDENTIAL}`); });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(logged().map(line => line.reason)).toEqual(['not_json', 'timeout', 'other']);
    const raw = warn.mock.calls.map(call => String(call[0])).join('\n');
    for (const secret of [CREDENTIAL, 'Usage', WORK_CONFIG]) expect(raw).not.toContain(secret);
    warn.mockRestore();
  });

  it('reads waiting as busy with what it waits for', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'permission prompt' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions[0].row).toEqual({ status: 'waiting', waiting_for: 'permission prompt' });
    expect(await h.list.read(agent.sessionId)).toEqual({
      seq: 1, at: '2026-12-06T09:30:05.000Z', turnIndex: 1, harnessSessionId: 'conversation', status: 'busy', waitingFor: 'permission prompt',
    });
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[1].sessions[0].row).toEqual({ status: 'waiting', waiting_for: null });
    expect(await h.list.read(agent.sessionId)).toMatchObject({ seq: 2, status: 'busy', waitingFor: 'waiting' });
    h.rows.set(agent.pid, { pid: agent.pid, status: 'idle' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await h.list.read(agent.sessionId)).toMatchObject({ seq: 3, status: 'idle', waitingFor: null });
  });

  it('cuts a long waitingFor to 200 code units without leaving half a pair', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'a'.repeat(199) + '😀 and more' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions[0].row?.waiting_for).toBe('a'.repeat(199));
    expect(boundedWaitingFor('ok \ud83d then')).toBe('ok � then');
    expect(boundedWaitingFor('😀'.repeat(150))).toBe('😀'.repeat(100));
  });

  it('keeps the good rows, names the pids of rows it cannot read, and skips elements with no pid', () => {
    const list = parseAgentList(JSON.stringify([
      printed({ pid: 4241, status: 'busy' }),
      printed({ pid: 4242, status: 'running' }),
      printed({ pid: 4243, status: 'idle', waitingFor: 7 }),
      { ...printed({ pid: 0, status: 'idle' }) },
      { status: 'idle' },
      'agent',
      printed({ pid: 4244, status: 'waiting', waitingFor: '  ' }),
    ]));
    expect(list?.rows).toEqual([{ pid: 4241, status: 'busy', waitingFor: null }, { pid: 4244, status: 'waiting', waitingFor: null }]);
    expect(list?.unreadablePids).toEqual(new Set([4242, 4243]));
    expect(parseAgentList('')).toBeNull();
    expect(parseAgentList('null')).toBeNull();
  });

  it.each([
    ['a 404 from an older sidecar', () => new Response('Not Found', { status: 404 })],
    ['a turn index that is not a number', () => Response.json({ sessions: [{ session_id: claude(1).sessionId, turn_index: '1', harness_session_id: 'conversation' }] })],
    ['an answer without the session', () => Response.json({ sessions: [] })],
    ['an answer that names the session twice', () => {
      const turn = { session_id: claude(1).sessionId, turn_index: 1, harness_session_id: 'conversation' };
      return Response.json({ sessions: [turn, turn] });
    }],
    ['an answer that is not JSON', () => new Response('<html>', { status: 200 })],
  ])('reads %s as no row', async (_case, reply) => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await h.list.read(agent.sessionId)).toMatchObject({ seq: 1, status: 'busy' });
    h.answer(reply);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts).toHaveLength(2);
    expect(await h.list.read(agent.sessionId)).toBeNull();
  });

  it('drops an answer once the sidecar it went to is no longer current', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    h.answer(body => {
      h.staleConnection();
      return Response.json({ sessions: [{ session_id: body.sessions[0].session_id, turn_index: 1, harness_session_id: 'conversation' }] });
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts).toHaveLength(1);
    expect(await h.list.read(agent.sessionId)).toBeNull();
  });

  it('lists at most 256 sessions in one post', async () => {
    const many = Array.from({ length: 300 }, (_, index) => claude(index + 1));
    const h = harness();
    h.spawn(...many);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions).toHaveLength(256);
  });

  it('starts a poll on a fresh read and answers from it without waiting for the timer', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'idle' });
    const fresh = h.list.read(agent.sessionId, true);
    let answered: unknown = 'pending';
    void fresh.then(read => { answered = read; });
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toMatchObject({ seq: 2, status: 'idle', at: '2026-12-06T09:30:05.000Z' });
    expect(h.runs).toHaveLength(2);
    expect(h.posts).toHaveLength(2);
  });

  it('answers a fresh read only from a poll that starts after the call, and runs that poll as soon as a run in flight ends', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    let finish!: (run: AgentListRun) => void;
    h.output('default', () => new Promise(done => { finish = done; }));
    await vi.advanceTimersByTimeAsync(5_000);
    const fresh = h.list.read(agent.sessionId, true);
    let answered: unknown = 'pending';
    void fresh.then(read => { answered = read; });
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toBe('pending');
    /* The run in flight started before the call, so its busy row doesn't
       answer; the poll its end starts does, with no wait for the timer. */
    h.output('default', async () => ({ ok: true, stdout: JSON.stringify([printed({ pid: agent.pid, status: 'idle' })]) }));
    finish({ ok: true, stdout: JSON.stringify([printed({ pid: agent.pid, status: 'busy' })]) });
    await vi.advanceTimersByTimeAsync(0);
    expect(answered).toMatchObject({ status: 'idle', at: '2026-12-06T09:30:10.000Z' });
    expect(h.runs).toHaveLength(3);
  });

  it('gives a fresh read null after 12 s without a poll of its folder, and at once for a session that does not run', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    h.output('default', async () => ({ ok: false, reason: 'timeout' }));
    const fresh = h.list.read(agent.sessionId, true);
    let answered: unknown = 'pending';
    void fresh.then(read => { answered = read; });
    await vi.advanceTimersByTimeAsync(11_999);
    expect(answered).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(answered).toBeNull();
    await expect(h.list.read(claude(2).sessionId, true)).resolves.toBeNull();
  });

  it('gives a read older than 15 s as no read', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await h.list.read(agent.sessionId)).toMatchObject({ status: 'busy' });
    h.disconnect();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await h.list.read(agent.sessionId)).toMatchObject({ status: 'busy' });
    await vi.advanceTimersByTimeAsync(1);
    expect(await h.list.read(agent.sessionId)).toBeNull();
  });

  it('forgets every read and answers waiting fresh reads with null when it stops', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    const fresh = h.list.read(agent.sessionId, true);
    h.list.stop();
    await expect(fresh).resolves.toBeNull();
    expect(await h.list.read(agent.sessionId)).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    /* The fresh read's own run started before the stop; its post never goes. */
    expect(h.run).toHaveBeenCalledTimes(2);
    expect(h.posts).toHaveLength(1);
  });

  it('posts the dialog on each process\u2019s own screen, with or without a row', async () => {
    const connector = claude(1, {}, shows('mcp-permission-write'));
    const bash = claude(2, {}, shows('bash-permission'));
    const elicitation = claude(3, {}, shows('elicitation'));
    const idle = claude(4, {}, shows('idle'));
    const busyBash = claude(5, {}, shows('bash-permission'));
    const h = harness();
    h.spawn(connector, bash, elicitation, idle, busyBash);
    h.rows.delete(connector.pid);
    h.rows.set(bash.pid, { pid: bash.pid, status: 'waiting', waitingFor: 'permission prompt' });
    /* The row 2.1.355 lists while an MCP server's request for input shows. */
    h.rows.set(elicitation.pid, { pid: elicitation.pid, status: 'waiting', waitingFor: 'input needed' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions.map(s => [s.session_id, s.row?.status ?? null, s.screen])).toEqual([
      [connector.sessionId, null, { dialog: 'permission', tool: 'Claude Docs — Create doc, tab, or comment', agent: null, header_shown: true }],
      [bash.sessionId, 'waiting', { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }],
      [elicitation.sessionId, 'waiting', { dialog: 'unreadable', tool: null, agent: null, header_shown: false }],
      [idle.sessionId, 'busy', null],
      [busyBash.sessionId, 'busy', { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }],
    ]);
  });

  /* A panel the user's own keys open, as /mcp's, reads `unreadable` on the
     screen like the elicitation's dialog, but the agent's row doesn't wait. */
  it.each<[string, 'idle' | 'busy' | null]>([
    ['an idle row', 'idle'], ['a busy row', 'busy'], ['no row', null],
  ])('posts no screen for an unreadable dialog over %s, and the same dialog over a waiting row', async (_case, status) => {
    const panel = claude(1, {}, shows('elicitation'));
    const asking = claude(2, {}, shows('elicitation'));
    const h = harness();
    h.spawn(panel, asking);
    if (status) h.rows.set(panel.pid, { pid: panel.pid, status, waitingFor: null });
    else h.rows.delete(panel.pid);
    h.rows.set(asking.pid, { pid: asking.pid, status: 'waiting', waitingFor: 'input needed' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions.map(s => [s.row?.status ?? null, s.screen])).toEqual([
      [status, null],
      ['waiting', { dialog: 'unreadable', tool: null, agent: null, header_shown: false }],
    ]);
  });

  /* Claude Code 2.1.355 lists an agent as waiting for "dialog open" while
     a panel the user's own keys open shows, over an idle or a busy agent. */
  it('posts no screen for an unreadable dialog over a row that waits for "dialog open", and the same dialog over "input needed"', async () => {
    const panel = claude(1, {}, shows('elicitation'));
    const asking = claude(2, {}, shows('elicitation'));
    const h = harness();
    h.spawn(panel, asking);
    h.rows.set(panel.pid, { pid: panel.pid, status: 'waiting', waitingFor: 'dialog open' });
    h.rows.set(asking.pid, { pid: asking.pid, status: 'waiting', waitingFor: 'input needed' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions.map(s => [s.row, s.screen])).toEqual([
      [{ status: 'waiting', waiting_for: 'dialog open' }, null],
      [{ status: 'waiting', waiting_for: 'input needed' }, { dialog: 'unreadable', tool: null, agent: null, header_shown: false }],
    ]);
  });

  /* The recorded Bash permission dialog redrawn before its choices show
     again, which reads `unreadable` (claude-screen.ts's readScreenDialog)
     with the dialog's own header (readDialogShape). */
  const REDRAW: ScreenSnapshot = {
    cols: 120,
    rows: ['❯ Run this exact Bash command.', '', '─'.repeat(120), ' Bash command', ' Create empty file x at the probe scratchpad path', '',
      ' Do you want to proceed?'].map(text => [{ text, dim: false }]),
  };
  const redraw = async (): Promise<ScreenRead> => ({ kind: 'read', screen: REDRAW });
  /* The both-ways critic's typed teammate tip, a screen of another shape
     that reads `unreadable`. Claude Code 2.1.355 draws a teammate's message
     as a transcript row over the box instead. */
  const TIP: ScreenSnapshot = {
    cols: 120,
    rows: [' ▐▛███▛█   Claude Code v2.1.355', '', '─'.repeat(120), ' from the worker2 agent: done', '', ' ❯ 1. Reply']
      .map(text => [{ text, dim: false }]),
  };
  const tip = async (): Promise<ScreenRead> => ({ kind: 'read', screen: TIP });

  it.each<[string, 'idle' | 'busy' | null]>([
    ['an idle row', 'idle'], ['a busy row', 'busy'], ['no row', null],
  ])('posts null for an unreadable screen of another shape over %s right after a posted permission, and posts it over "input needed"', async (_case, status) => {
    let read: () => Promise<ScreenRead> = shows('bash-permission');
    const agent = claude(1, {}, () => read());
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'permission prompt' });
    await vi.advanceTimersByTimeAsync(5_000);
    read = tip;
    if (status) h.rows.set(agent.pid, { pid: agent.pid, status, waitingFor: null });
    else h.rows.delete(agent.pid);
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    await vi.advanceTimersByTimeAsync(5_000);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'input needed' });
    read = tip;
    await vi.advanceTimersByTimeAsync(5_000);
    /* The tip posted null, so the redraw after it posts null too. */
    expect(h.posts.map(post => post.sessions[0].screen)).toEqual([
      { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, null, null, { dialog: 'unreadable', tool: null, agent: null, header_shown: false },
    ]);
  });

  /* The both-ways recording r09-teammate-busy-leader's frame 373, with the
     scratch folder's path replaced: the screen right after the teammate's
     dialog closed, while the leader's row still read "permission prompt"
     for up to 0.45 s. The critic's typed tip (TIP) and the transcript view
     with no rule over its footer match no recorded screen; the real ones
     read as no dialog under any row. */
  const R09_AFTER_DIALOG: ScreenSnapshot = {
    cols: 120,
    rows: [' ▐▛███▛█   Claude Code v2.1.355', '▝▜██████▀  Haiku 5.5 with medium effort · Claude Ultra',
      ' ▝▝   ▝▝   /tmp/cowork-fixtures/claude-code-2.1.355/screens/xxxxxxxxxxxxxxxxxxxxx/proj-team', '', '',
      '❯ Create an agent team. Spawn one teammate named worker3 and tell it to run the Bash command touch busy3.txt in the',
      '  current directory and report back. Right after spawning it, in the same turn, run the Bash command sleep 30 yourself',
      "  in the foreground, then wait for worker3's report.", '', '⏺ Agent(Spawn worker3 teammate)', '', '  Bash(sleep 30)', '  ⎿  Running… (12s)',
      '     (ctrl+b to run in background)', '', '✢ Swirling… (4s · ↓ 732 tokens)', '', '─'.repeat(120), '❯', '─'.repeat(120),
      '  ⏸ manual mode on · esc to interrupt · ↓ to manage', '', '  ⏺ main',
      '  ◯ worker3  Spawn worker3 teammate                                                               13s · ↓ 25.6k tokens']
      .map(text => [{ text, dim: false }]),
  };

  it('posts null for the recorded screen right after a teammate\u2019s dialog closed, under the row that still waits for it', async () => {
    let read: () => Promise<ScreenRead> = shows('bash-permission');
    const agent = claude(1, {}, () => read());
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'permission prompt' });
    await vi.advanceTimersByTimeAsync(5_000);
    read = async () => ({ kind: 'read', screen: R09_AFTER_DIALOG });
    await vi.advanceTimersByTimeAsync(5_000);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'input needed' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.map(post => post.sessions[0].screen)).toEqual([{ dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, null, null]);
  });

  /* The both-ways recording r02's request for input: the row turned from
     "input needed" to busy for a poll while the same dialog showed. */
  it('keeps posting a request for input on a busy row right after it posted, by its header', async () => {
    const agent = claude(1, {}, shows('elicitation'));
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'input needed' });
    await vi.advanceTimersByTimeAsync(5_000);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'busy' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.map(post => post.sessions[0].screen)).toEqual([{ dialog: 'unreadable', tool: null, agent: null, header_shown: false }, { dialog: 'unreadable', tool: null, agent: null, header_shown: false }]);
  });

  /* Claude Code's row can lag the screen by a poll or more, so a dialog
     that showed and posted keeps posting through a redraw that reads
     `unreadable` while the row still says busy. */
  it('keeps posting an unreadable redraw on a busy row right after a posted permission, until a poll posts null', async () => {
    let read: () => Promise<ScreenRead> = shows('bash-permission');
    const agent = claude(1, {}, () => read());
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'permission prompt' });
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    h.rows.set(agent.pid, { pid: agent.pid, status: 'busy' });
    await vi.advanceTimersByTimeAsync(10_000);
    read = shows('idle');
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.map(post => post.sessions[0].screen)).toEqual([
      { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, { dialog: 'unreadable', tool: null, agent: null, header_shown: false }, { dialog: 'unreadable', tool: null, agent: null, header_shown: false }, null, null,
    ]);
  });

  it('keeps the last posted dialog across a poll whose screen read timed out, and over no row', async () => {
    let read: () => Promise<ScreenRead> = shows('bash-permission');
    const agent = claude(1, {}, () => read());
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    read = async () => ({ kind: 'unread', reason: 'timeout' });
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    h.rows.delete(agent.pid);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.map(post => post.sessions[0].screen)).toEqual([{ dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, undefined, { dialog: 'unreadable', tool: null, agent: null, header_shown: false }]);
  });

  /* Ctrl+O's transcript view hides the dialog under it (the both-ways
     recording r01-transcript-prose), so its poll leaves the screen out, as
     for a read that timed out, and the dialog's shape stays the last one
     posted. */
  it('leaves the screen out while the transcript view covers the screen, and keeps the last posted dialog', async () => {
    let read: () => Promise<ScreenRead> = shows('bash-permission');
    const agent = claude(1, {}, () => read());
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'permission prompt' });
    await vi.advanceTimersByTimeAsync(5_000);
    read = shows('transcript-view');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[1].sessions[0]).toEqual({ session_id: agent.sessionId, launch_seq: 41, pid: 4241, spawned_at: '2026-12-06T09:29:01.000Z',
      row: { status: 'waiting', waiting_for: 'permission prompt' } });
    read = redraw;
    h.rows.set(agent.pid, { pid: agent.pid, status: 'busy' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.map(post => post.sessions[0].screen)).toEqual([
      { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, undefined, { dialog: 'unreadable', tool: null, agent: null, header_shown: false },
    ]);
  });

  /* The sidecar holds only the screens it took, so a dialog it refused, or
     one no post carried, leaves the session's last posted screen as it was. */
  it('counts only a screen the sidecar took as posted', async () => {
    let read: () => Promise<ScreenRead> = shows('idle');
    const agent = claude(1, {}, () => read());
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    read = shows('bash-permission');
    h.answer(() => new Response(null, { status: 500 }));
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    h.answer(body => Response.json({ sessions: body.sessions.map(s => ({ session_id: s.session_id, turn_index: 1, harness_session_id: 'conversation' })) }));
    await vi.advanceTimersByTimeAsync(5_000);
    read = shows('bash-permission');
    h.staleConnection();
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    h.staleConnection(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.map(post => post.sessions[0].screen)).toEqual([null, { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, null, null]);
    /* A 200 whose answer isn't valid still took the screen. */
    read = shows('bash-permission');
    h.answer(() => new Response('not json', { status: 200 }));
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.slice(4).map(post => post.sessions[0].screen)).toEqual([{ dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, { dialog: 'unreadable', tool: null, agent: null, header_shown: false }]);
  });

  /* A panel the user's own keys open, as one no title rule names, reads
     `unreadable` like the request for input's dialog. */
  it('posts null for a panel over an idle agent after a null, and over a busy one', async () => {
    let read: () => Promise<ScreenRead> = shows('idle');
    const idle = claude(1, {}, () => read());
    const busy = claude(2, {}, () => read());
    const h = harness();
    h.spawn(idle, busy);
    h.rows.set(idle.pid, { pid: idle.pid, status: 'idle' });
    await vi.advanceTimersByTimeAsync(5_000);
    read = shows('elicitation');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.posts.map(post => post.sessions.map(s => s.screen))).toEqual([[null, null], [null, null], [null, null]]);
  });

  it('never posts unreadable over a row that waits for "dialog open", even right after a posted permission', async () => {
    let read: () => Promise<ScreenRead> = shows('bash-permission');
    const agent = claude(1, {}, () => read());
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'permission prompt' });
    await vi.advanceTimersByTimeAsync(5_000);
    read = shows('elicitation');
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'dialog open' });
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    h.rows.set(agent.pid, { pid: agent.pid, status: 'busy' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.map(post => post.sessions[0].screen)).toEqual([{ dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, null, null]);
  });

  it('starts a new launch or a new process of a session with no posted dialog', async () => {
    let read: () => Promise<ScreenRead> = shows('bash-permission');
    const first = claude(1, {}, () => read());
    const other = claude(2);
    const h = harness();
    h.spawn(first, other);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions[0].screen).toEqual({ dialog: 'permission', tool: 'Bash', agent: null, header_shown: true });
    read = redraw;
    const relaunched: ClaudeProcess = { ...first, launchSeq: first.launchSeq + 1, pid: first.pid + 100, readScreen: () => read() };
    /* The same launch in a process of its own. */
    const respawned: ClaudeProcess = { ...relaunched, pid: relaunched.pid + 100 };
    h.exit(first);
    h.spawn(relaunched);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[1].sessions.find(s => s.session_id === first.sessionId)?.screen).toBeNull();
    read = shows('bash-permission');
    await vi.advanceTimersByTimeAsync(5_000);
    read = redraw;
    h.exit(relaunched);
    h.spawn(respawned);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts.slice(2).map(post => post.sessions.find(s => s.session_id === first.sessionId)?.screen)).toEqual([
      { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }, null,
    ]);
  });

  it('posts Write over a file that exists as a permission for Write, with its header on the screen or off it', async () => {
    const header = claude(1, {}, shows('overwrite'));
    const headerOff = claude(2, {}, shows('overwrite-header-off'));
    const h = harness();
    h.spawn(header, headerOff);
    await vi.advanceTimersByTimeAsync(5_000);
    /* With the header off the top, the null agent says only that the
       header couldn't be read. */
    expect(h.posts[0].sessions.map(s => s.screen)).toEqual([
      { dialog: 'permission', tool: 'Write', agent: null, header_shown: true }, { dialog: 'permission', tool: 'Write', agent: null, header_shown: false },
    ]);
  });

  it('posts a null screen for the views /mcp opens from its server list, under any row', async () => {
    const detail = claude(1, {}, shows('mcp-server-detail'));
    const tools = claude(2, {}, shows('mcp-tool-list'));
    const h = harness();
    h.spawn(detail, tools);
    for (const agent of [detail, tools]) h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'input needed' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions.map(s => s.screen)).toEqual([null, null]);
  });

  it('posts a null screen for the recorded /mcp and /memory panels, whatever the row says', async () => {
    const idle = claude(1, {}, shows('mcp-panel'));
    const busy = claude(2, {}, shows('memory-panel-busy'));
    const h = harness();
    h.spawn(idle, busy);
    for (const agent of [idle, busy]) h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'input needed' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions.map(s => s.screen)).toEqual([null, null]);
  });

  /* These failures last as long as the tab's pty host. The sidecar keeps its
     last reading while the screen is left out, so a left-out screen would
     hold a Terminal-only ask open after the user answered it. */
  it.each<[string, () => Promise<ScreenRead>]>([
    ['gives no mirror', NO_MIRROR],
    ['lost its mirror', async () => ({ kind: 'unread', reason: 'mirror_dropped' })],
    ['lost its host', async () => ({ kind: 'unread', reason: 'host_gone' })],
  ])('posts a null screen with screen_lost for a tab whose screen read %s, after a poll that read its dialog', async (_case, lasting) => {
    let read: () => Promise<ScreenRead> = shows('mcp-permission-held');
    const agent = claude(1, {}, () => read());
    const h = harness();
    h.spawn(agent);
    h.rows.set(agent.pid, { pid: agent.pid, status: 'waiting', waitingFor: 'permission prompt' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions[0].screen).toEqual({ dialog: 'permission', tool: 'Claude Docs — Guide', agent: null, header_shown: true });
    read = lasting;
    h.rows.set(agent.pid, { pid: agent.pid, status: 'busy' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[1].sessions[0]).toEqual({ session_id: agent.sessionId, launch_seq: 41, pid: 4241, spawned_at: '2026-12-06T09:29:01.000Z',
      row: { status: 'busy', waiting_for: null }, screen: null, screen_lost: true });
  });

  /* screen_lost goes only with a tab that has no screen to read: a read
     that found no dialog, or a dialog the row doesn't let through, sends a
     null screen alone. */
  it('sends no screen_lost with a screen it read, whether it found a dialog or none', async () => {
    const asking = claude(1, {}, shows('bash-permission'));
    const idle = claude(2, {}, shows('idle'));
    const panel = claude(3, {}, shows('elicitation'));
    const h = harness();
    h.spawn(asking, idle, panel);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions.map(s => [s.screen?.dialog ?? null, 'screen_lost' in s])).toEqual([['permission', false], [null, false], [null, false]]);
  });

  /* The both-ways critic's recording m3 at 29 columns: a teammate's Edit,
     whose header Claude Code draws in two columns. */
  it('posts the name of the teammate whose dialog shows, and cuts it to its bound', async () => {
    const teammate = claude(1, {}, shows('teammate-edit-29'));
    const long = `${'w'.repeat(199)}😀`;
    const screen = { cols: 120, rows: [`${'─'.repeat(120)}`, ` Bash command · from the ${long} agent`, ' Create a.txt', '', ' Do you want to proceed?',
      ' ❯ 1. Yes'].map(text => [{ text, dim: false }]) };
    const named = claude(2, {}, async () => ({ kind: 'read', screen }));
    const h = harness();
    h.spawn(teammate, named);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions.map(s => s.screen)).toEqual([
      { dialog: 'permission', tool: 'Edit', agent: 'worker3', header_shown: true }, { dialog: 'permission', tool: 'Bash', agent: 'w'.repeat(199), header_shown: true },
    ]);
  });

  it.each<[string, () => Promise<ScreenRead>]>([
    ['times out', async () => ({ kind: 'unread', reason: 'timeout' })],
    ['rejects', async () => { throw new Error('pty host closed'); }],
    ['throws', () => { throw new Error('pty host closed'); }],
    ['gives a screen the reader cannot take', async () => ({ kind: 'read', screen: { cols: 120, rows: null } as never })],
  ])('leaves the screen out for a tab whose screen read %s, and still posts its row and the other tabs\u2019 screens', async (_case, readScreen) => {
    const failing = claude(1, {}, readScreen);
    const asking = claude(2, {}, shows('mcp-permission-held'));
    const idle = claude(3, {}, shows('idle'));
    const h = harness();
    h.spawn(failing, asking, idle);
    await vi.advanceTimersByTimeAsync(5_000);
    const [left, read, empty] = h.posts[0].sessions;
    expect(left).toEqual({ session_id: failing.sessionId, launch_seq: 41, pid: 4241, spawned_at: '2026-12-06T09:29:01.000Z',
      row: { status: 'busy', waiting_for: null } });
    expect('screen' in left).toBe(false);
    expect(read.screen).toEqual({ dialog: 'permission', tool: 'Claude Docs — Guide', agent: null, header_shown: true });
    /* A read that found no dialog still sends null. */
    expect('screen' in empty && empty.screen).toBeNull();
    expect(await h.list.read(failing.sessionId)).toMatchObject({ status: 'busy' });
  });

  it('cuts a long tool label to 200 code units without leaving half a pair', async () => {
    const label = `${'a'.repeat(199)}😀 — Create`;
    const screen = { cols: 120, rows: [`${'─'.repeat(120)}`, ' Tool use', ` ${label} Tool: (MCP)`, '', ' Do you want to proceed?', ' ❯ 1. Yes']
      .map(text => [{ text, dim: false }]) };
    const agent = claude(1, {}, async () => ({ kind: 'read', screen }));
    const h = harness();
    h.spawn(agent);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts[0].sessions[0].screen).toEqual({ dialog: 'permission', tool: 'a'.repeat(199), agent: null, header_shown: true });
  });

  it('logs a failed post once, with its HTTP status or the error\u2019s type alone, and again only after a post succeeds', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logged = () => warn.mock.calls.map(call => JSON.parse(String(call[0])) as Record<string, unknown>)
      .filter(line => line.logger === 'main.factory.agent-list' && line.event === 'factory_agent_view_post_failed');
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    h.answer(() => new Response(`{"detail":"${CREDENTIAL}"}`, { status: 422 }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logged()).toEqual([expect.objectContaining({ log_level: 'WARNING', http_status: 422 })]);
    h.answer(() => { throw new TypeError(`fetch failed ${CREDENTIAL}`); });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(logged()).toHaveLength(1);
    h.answer(body => Response.json({ sessions: [{ session_id: body.sessions[0].session_id, turn_index: 1, harness_session_id: 'conversation' }] }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(logged()).toHaveLength(1);
    h.answer(() => { throw new TypeError(`fetch failed ${CREDENTIAL}`); });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(logged().map(line => [line.http_status, line.error_type])).toEqual([[422, undefined], [undefined, 'TypeError']]);
    const raw = warn.mock.calls.map(call => String(call[0])).join('\n');
    for (const secret of [CREDENTIAL, agent.sessionId, 'detail']) expect(raw).not.toContain(secret);
    warn.mockRestore();
  });

  it.each<[string, () => Response]>([
    ['a 503', () => new Response('gone', { status: 503 })],
    ['a transport error', () => { throw new TypeError('fetch failed'); }],
  ])('logs no failed post for %s that comes after the sidecar it went to stopped being current', async (_case, reply) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness();
    h.spawn(claude(1));
    h.answer(() => {
      h.staleConnection();
      return reply();
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.posts).toHaveLength(1);
    expect(warn.mock.calls.map(call => String(call[0])).filter(line => line.includes('factory_agent_view_post_failed'))).toEqual([]);
    warn.mockRestore();
  });

  it('polls at once on a kick', async () => {
    const agent = claude(1);
    const h = harness();
    h.spawn(agent);
    await h.list.kick();
    expect(h.run).toHaveBeenCalledOnce();
    expect(await h.list.read(agent.sessionId)).toMatchObject({ seq: 1, status: 'busy' });
  });
});

describe('a run of claude agents --json', () => {
  let dir: string;
  beforeEach(async () => {
    vi.useRealTimers();
    dir = await mkdtemp(join(tmpdir(), 'agent-list-run-'));
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  async function claudeScript(name: string, body: string): Promise<string> {
    const path = join(dir, name);
    await writeFile(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o755);
    return path;
  }

  const env = { PATH: '/usr/bin:/bin' };

  it.skipIf(process.platform === 'win32')('names a missing binary and a non-zero exit, and passes a good run\u2019s output', async () => {
    expect(await runClaudeAgents(join(dir, 'claude'), env)).toEqual({ ok: false, reason: 'missing' });
    expect(await runClaudeAgents(await claudeScript('exits', 'echo "unknown command: agents" >&2; exit 2'), env)).toEqual({ ok: false, reason: 'exit' });
    expect(await runClaudeAgents(await claudeScript('lists', 'echo "[]"'), env)).toEqual({ ok: true, stdout: '[]\n' });
  });

  /* A user or project disableAgentView setting makes `claude agents --json`
     exit 1, so each run passes the setting turned off. */
  it.skipIf(process.platform === 'win32')('passes the setting that turns the agent view back on', async () => {
    expect(AGENT_LIST_SETTINGS).toBe('{"disableAgentView":false}');
    const strict = await claudeScript('strict', `[ "$*" = 'agents --json --settings {"disableAgentView":false}' ] && echo "[]" || exit 1`);
    expect(await runClaudeAgents(strict, env)).toEqual({ ok: true, stdout: '[]\n' });
  });

  it.skipIf(process.platform === 'win32')('names a run its 4 s timeout killed', async () => {
    expect(await runClaudeAgents(await claudeScript('hangs', 'exec sleep 30'), env)).toEqual({ ok: false, reason: 'timeout' });
  }, 10_000);
});
