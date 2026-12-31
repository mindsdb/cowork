import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RestorableTab } from '../../shared/factory-contract';
import type { RestoreCard, ResumeResult } from '../../shared/factory-launch';
import type { RestorableTabsResult } from './launch-client';
import type { UnexpectedClose } from './close-marker';
import type { RelaunchOptions } from './launcher';
import { createFactoryRestore, LIST_RETRY_DELAYS_MS, namesConversation, STALE_PROCESS_WAIT_MS, type FactoryRestoreDeps } from './restore';

const BUILD = '5b6a9c1e-2f4d-4a8b-9c3e-7d1f0a2b4c6e';
const COORDINATOR = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const BUILD_CONVERSATION = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
/* The conversation the build agent's claude started on, before /clear,
   /resume or /branch moved the row to BUILD_CONVERSATION. */
const FIRST_CONVERSATION = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
/* An account data root with a space in it, as macOS's Application Support. */
const ACCOUNT_HOME = '/Users/me/Library/Application Support/Cowork/accounts/a1';
const BUILD_SETTINGS = `${ACCOUNT_HOME}/factory/sessions/${BUILD}/settings.json`;

function row(overrides: Partial<RestorableTab> = {}): RestorableTab {
  return {
    session_id: BUILD,
    launch_seq: 7,
    name: 'build-12',
    flow_agent: 'build',
    work_item_id: '00000012-0000-4000-8000-000000000012',
    work_item_title: 'Fix the sync job',
    project_label: null,
    state: 'working',
    interrupted_step: true,
    tab_open: true,
    pid: null,
    harness: 'claude_code',
    harness_session_id: BUILD_CONVERSATION,
    ...overrides,
  };
}

const COORDINATOR_ROW = row({
  session_id: COORDINATOR, launch_seq: 3, name: 'coordinator', flow_agent: 'coordinator', work_item_id: null,
  work_item_title: null, project_label: 'engineering', state: 'idle', interrupted_step: false, tab_open: false, harness_session_id: null,
});

interface Harness {
  readonly deps: FactoryRestoreDeps;
  readonly cards: Array<[string, RestoreCard]>;
  readonly queued: Set<string>;
  generation: string | null;
  scope: string | null;
}

function harness(options: {
  readonly listed?: () => RestorableTabsResult;
  readonly relaunch?: (sessionId: string, relaunch: RelaunchOptions) => ResumeResult;
  readonly overrides?: Partial<FactoryRestoreDeps>;
} = {}): Harness {
  const cards: Array<[string, RestoreCard]> = [];
  const state: Harness = { cards, queued: new Set(), generation: 'secret-1', scope: 'account:org', deps: undefined as unknown as FactoryRestoreDeps };
  const deps: FactoryRestoreDeps = {
    generation: () => state.generation,
    currentScope: () => state.scope,
    restorableTabs: vi.fn(async () => (options.listed ? options.listed() : { ok: true as const, tabs: [row(), COORDINATOR_ROW] })),
    holdsSession: vi.fn(() => false),
    queueRestore: vi.fn((sessionId: string) => {
      state.queued.add(sessionId);
      return () => { state.queued.delete(sessionId); };
    }),
    missingTranscript: vi.fn(async () => false),
    reportMissingTranscript: vi.fn(async () => true),
    relaunch: vi.fn(async (sessionId: string, relaunch: RelaunchOptions) => (options.relaunch ? options.relaunch(sessionId, relaunch) : { ok: true as const })),
    stops: () => 0,
    accountHome: () => ACCOUNT_HOME,
    commandLine: vi.fn(async () => null),
    signalGroup: vi.fn(),
    isAlive: vi.fn(() => false),
    unexpectedClose: () => null,
    saveCard: (scope, card) => { cards.push([scope, card]); },
    sleep: vi.fn(async () => {}),
    ...options.overrides,
  };
  (state as { deps: FactoryRestoreDeps }).deps = deps;
  return state;
}

describe('the restore pass', () => {
  it('shows the next agent while a stale process blocks the first restore and clears a skipped row promptly', async () => {
    const h = harness({ listed: () => ({ ok: true, tabs: [
      row({ pid: 4242 }), COORDINATOR_ROW, row({ session_id: 'stopped', inspect_only: true }),
    ] }) });
    let answer!: (line: string) => void;
    vi.mocked(h.deps.commandLine).mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    let finish!: () => void;
    vi.mocked(h.deps.relaunch).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ ok: true }); }));
    const pass = createFactoryRestore(h.deps).run();
    await vi.waitFor(() => expect(h.deps.commandLine).toHaveBeenCalledWith(4242));
    expect([...h.queued]).toEqual([BUILD, COORDINATOR]);
    expect(h.deps.relaunch).not.toHaveBeenCalled();
    answer(`claude --resume ${BUILD_CONVERSATION}`);
    await vi.waitFor(() => expect(h.deps.relaunch).toHaveBeenCalledWith(COORDINATOR, expect.anything()));
    expect([...h.queued]).toEqual([COORDINATOR]);
    finish();
    await pass;
    expect(h.queued.size).toBe(0);
    expect(h.deps.queueRestore).not.toHaveBeenCalledWith('stopped');
  });

  it('clears the whole queue on an exception and allows the next pass to try again', async () => {
    const h = harness();
    vi.mocked(h.deps.relaunch).mockRejectedValueOnce(new Error('unavailable'));
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    expect(h.queued.size).toBe(0);
    expect(h.deps.relaunch).toHaveBeenCalledOnce();
    await restore.run();
    expect(h.deps.relaunch).toHaveBeenCalledTimes(3);
    expect(h.queued.size).toBe(0);
  });

  it('never queues an old list after a sidecar change', async () => {
    const h = harness();
    vi.mocked(h.deps.restorableTabs).mockImplementationOnce(async () => {
      h.generation = 'next';
      return { ok: true, tabs: [row()] };
    });
    await createFactoryRestore(h.deps).run();
    expect(h.deps.queueRestore).not.toHaveBeenCalled();
    expect(h.deps.relaunch).not.toHaveBeenCalled();
  });

  it('relaunches each restorable agent in turn with the restore intent, its newest launch and no page', async () => {
    const order: string[] = [];
    let running = 0;
    const h = harness({ overrides: { relaunch: vi.fn(async (sessionId: string) => {
      running += 1;
      expect(running).toBe(1);
      order.push(sessionId);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running -= 1;
      return { ok: true as const };
    }) } });
    await createFactoryRestore(h.deps).run();
    expect(order).toEqual([BUILD, COORDINATOR]);
    const calls = vi.mocked(h.deps.relaunch).mock.calls;
    expect(calls).toEqual([
      [BUILD, { intent: 'restore', harness: 'claude_code', announce: false, seq: 7, restorePass: { shellRead: false } }],
      [COORDINATOR, { intent: 'restore', harness: 'claude_code', announce: false, seq: 3, restorePass: { shellRead: false } }],
    ]);
    /* One pass's relaunches share its record of the fresh shell read, and
       the next pass starts its own. */
    expect(calls[1][1].restorePass).toBe(calls[0][1].restorePass);
    await createFactoryRestore(h.deps).run();
    expect(calls[2][1].restorePass).not.toBe(calls[0][1].restorePass);
  });

  it('reads the hosted project profile for a saved MindsHub tab before its restore', async () => {
    const h = harness({ listed: () => ({ ok: true, tabs: [row({ launch_mode: 'mindshub', project_id: 'project-1' })] }) });
    await createFactoryRestore(h.deps).run();
    expect(h.deps.relaunch).toHaveBeenCalledWith(BUILD, expect.objectContaining({ hostedProjectId: 'project-1' }));
  });

  it('leaves alone an agent whose process or start this run holds, as after a sidecar that restarted alone', async () => {
    const h = harness({ overrides: { holdsSession: vi.fn((sessionId: string) => sessionId === BUILD) } });
    await createFactoryRestore(h.deps).run();
    expect(vi.mocked(h.deps.relaunch).mock.calls.map(([sessionId]) => sessionId)).toEqual([COORDINATOR]);
    expect(h.deps.commandLine).not.toHaveBeenCalled();
    expect(h.deps.signalGroup).not.toHaveBeenCalled();
  });

  it('records a missing nonempty Claude conversation before restore can open a process', async () => {
    const missing = row({ conversation_empty: false });
    const h = harness({ listed: () => ({ ok: true, tabs: [missing, COORDINATOR_ROW] }),
      overrides: { missingTranscript: vi.fn(async () => true) } });
    await createFactoryRestore(h.deps).run();
    expect(h.deps.reportMissingTranscript).toHaveBeenCalledWith(missing);
    expect(vi.mocked(h.deps.relaunch).mock.calls.map(([id]) => id)).toEqual([COORDINATOR]);
  });

  it('saves the interrupted worker’s crash offer when another tab’s missing report fails', async () => {
    const missing = { ...COORDINATOR_ROW, inspect_only: true, conversation_empty: false, harness_session_id: BUILD_CONVERSATION };
    const h = harness({ listed: () => ({ ok: true, tabs: [missing, row()] }), overrides: {
      missingTranscript: vi.fn(async target => target.session_id === COORDINATOR),
      reportMissingTranscript: vi.fn(async () => false),
      unexpectedClose: () => ({ closedAt: '2026-12-13T11:00:00Z', scope: null, scopeKnown: false }),
    } });
    await createFactoryRestore(h.deps).run();
    expect(h.cards[0][1].agents).toEqual([expect.objectContaining({ sessionId: BUILD, interrupted: true, back: 'back' })]);
  });

  it('inspects a deliberately stopped tab after quit without restoring it or including it in the crash card', async () => {
    const stopped = row({ state: 'stopped', inspect_only: true, conversation_empty: false, pid: 4242 });
    for (const alive of [false, true]) {
      const h = harness({ listed: () => ({ ok: true, tabs: [stopped, COORDINATOR_ROW] }), overrides: {
        missingTranscript: vi.fn(async () => true),
        unexpectedClose: () => ({ closedAt: '2026-12-13T11:00:00Z', scope: null, scopeKnown: false }),
        isAlive: () => alive, commandLine: async () => 'claude --resume ' + BUILD_CONVERSATION,
      } });
      await createFactoryRestore(h.deps).run();
      expect(h.deps.reportMissingTranscript).toHaveBeenCalledTimes(alive ? 0 : 1);
      expect(h.deps.signalGroup).not.toHaveBeenCalled();
      expect(vi.mocked(h.deps.relaunch).mock.calls.map(([id]) => id)).toEqual([COORDINATOR]);
      expect(h.cards[0][1].agents.map(agent => agent.sessionId)).toEqual([COORDINATOR]);
    }
  });

  it('keeps going after a relaunch that fails, which launches nothing more', async () => {
    const h = harness({ relaunch: (sessionId) => (sessionId === BUILD ? { ok: false, reason: 'worktree_failed' } : { ok: true }) });
    await createFactoryRestore(h.deps).run();
    expect(h.deps.relaunch).toHaveBeenCalledTimes(2);
  });

  it('relaunches nothing more once a sign-out or a switch stops the agents during the pass', async () => {
    let stops = 0;
    const h = harness({ overrides: { stops: () => stops } });
    vi.mocked(h.deps.relaunch).mockImplementationOnce(async () => { stops += 1; return { ok: false, reason: 'spawn_failed' }; });
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    expect(vi.mocked(h.deps.relaunch).mock.calls.map(([sessionId]) => sessionId)).toEqual([BUILD]);
    /* again(), as after an organization switch that failed, starts a pass
       that relaunches what the stop left down. */
    await restore.again();
    expect(vi.mocked(h.deps.relaunch).mock.calls.map(([sessionId]) => sessionId)).toEqual([BUILD, BUILD, COORDINATOR]);
  });

  it('relaunches nothing when a stop lands while it ends a stale process', async () => {
    let stops = 0;
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242 })] }),
      overrides: {
        stops: () => stops,
        commandLine: vi.fn(async () => { stops += 1; return `claude --resume ${BUILD_CONVERSATION}`; }),
      },
    });
    await createFactoryRestore(h.deps).run();
    expect(h.deps.signalGroup).not.toHaveBeenCalled();
    expect(h.deps.relaunch).not.toHaveBeenCalled();
  });

  it('stops when the store changes during the pass, and runs again for the store when it comes back', async () => {
    const h = harness();
    vi.mocked(h.deps.relaunch).mockImplementationOnce(async () => { h.scope = 'other'; return { ok: true }; });
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    expect(h.queued.size).toBe(0);
    expect(h.deps.relaunch).toHaveBeenCalledTimes(1);
    h.scope = 'account:org';
    await restore.run();
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(2);
  });
});

describe('a claude the last run left behind', () => {
  it('names a conversation only as a whole argument', () => {
    expect(namesConversation(`/Users/me/.local/bin/claude --name build-12 --resume ${BUILD_CONVERSATION} --settings /x`, BUILD_CONVERSATION)).toBe(true);
    expect(namesConversation(`claude --session-id ${BUILD_CONVERSATION}`, BUILD_CONVERSATION)).toBe(true);
    expect(namesConversation(`claude --session-id ${BUILD_CONVERSATION}0`, BUILD_CONVERSATION)).toBe(false);
    expect(namesConversation('node server.js', BUILD_CONVERSATION)).toBe(false);
  });

  it("isn't the sub-session's that only copies its conversation", () => {
    const fork = `claude --name sub --resume ${BUILD_CONVERSATION} --fork-session --session-id ${FIRST_CONVERSATION} --settings /x`;
    expect(namesConversation(fork, BUILD_CONVERSATION)).toBe(false);
    expect(namesConversation(fork, FIRST_CONVERSATION)).toBe(true);
  });

  it('gets SIGHUP before the relaunch, so two processes never share one conversation', async () => {
    const order: string[] = [];
    let alive = true;
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242 })] }),
      overrides: {
        commandLine: vi.fn(async () => `claude --resume ${BUILD_CONVERSATION} --settings ${BUILD_SETTINGS}`),
        signalGroup: vi.fn((pid: number, signal: string) => { order.push(`${signal} ${pid}`); alive = false; }),
        isAlive: vi.fn(() => alive),
        relaunch: vi.fn(async () => { order.push('relaunch'); return { ok: true as const }; }),
      },
    });
    await createFactoryRestore(h.deps).run();
    expect(h.deps.commandLine).toHaveBeenCalledWith(4242);
    expect(order).toEqual(['SIGHUP 4242', 'relaunch']);
  });

  it('gets SIGKILL when it outlives the wait after SIGHUP', async () => {
    let slept = 0;
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242 })] }),
      overrides: {
        commandLine: vi.fn(async () => `claude --session-id ${BUILD_CONVERSATION} --settings ${BUILD_SETTINGS}`),
        isAlive: vi.fn(() => true),
        sleep: vi.fn(async (ms: number) => { slept += ms; }),
      },
    });
    await createFactoryRestore(h.deps).run();
    expect(vi.mocked(h.deps.signalGroup).mock.calls).toEqual([[4242, 'SIGHUP'], [4242, 'SIGKILL']]);
    expect(slept).toBe(STALE_PROCESS_WAIT_MS * 2);
    expect(h.deps.relaunch).not.toHaveBeenCalled();
  });

  it("ends a claude whose conversation moved after it started, by the session's settings file under a folder with a space", async () => {
    const order: string[] = [];
    let alive = true;
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242 })] }),
      overrides: {
        commandLine: vi.fn(async () => `/Users/me/.local/bin/claude --name build-12 --session-id ${FIRST_CONVERSATION} --settings ${BUILD_SETTINGS} --mcp-config x`),
        signalGroup: vi.fn((pid: number, signal: string) => { order.push(`${signal} ${pid}`); alive = false; }),
        isAlive: vi.fn(() => alive),
        relaunch: vi.fn(async () => { order.push('relaunch'); return { ok: true as const }; }),
      },
    });
    await createFactoryRestore(h.deps).run();
    expect(order).toEqual(['SIGHUP 4242', 'relaunch']);
  });

  it('ends a claude the settings file names when the row records no conversation', async () => {
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242, harness_session_id: null })] }),
      overrides: { commandLine: vi.fn(async () => `claude --session-id ${FIRST_CONVERSATION} --settings ${BUILD_SETTINGS}`) },
    });
    await createFactoryRestore(h.deps).run();
    expect(vi.mocked(h.deps.signalGroup).mock.calls[0]).toEqual([4242, 'SIGHUP']);
  });

  it("leaves alone another agent's claude, and a claude of this agent when no account root is known and the conversation moved", async () => {
    const other = `${ACCOUNT_HOME}/factory/sessions/${COORDINATOR}/settings.json`;
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242 })] }),
      overrides: { commandLine: vi.fn(async () => `claude --session-id ${FIRST_CONVERSATION} --settings ${other}`) },
    });
    await createFactoryRestore(h.deps).run();
    expect(h.deps.signalGroup).not.toHaveBeenCalled();
    const noHome = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242 })] }),
      overrides: { accountHome: () => null, commandLine: vi.fn(async () => `claude --session-id ${FIRST_CONVERSATION} --settings ${BUILD_SETTINGS}`) },
    });
    await createFactoryRestore(noHome.deps).run();
    expect(noHome.deps.signalGroup).not.toHaveBeenCalled();
  });

  it("ends a Codex tab's leftover codex by its session folder, with no conversation id, and leaves another session's codex alone", async () => {
    const codexArgs = (session: string) => `/Users/me/.local/bin/codex resume -c mcp_servers.cowork.command="x" `
      + `-c mcp_servers.cowork.args=["${ACCOUNT_HOME}/factory/sessions/${session}"] --no-daemon`;
    const order: string[] = [];
    let alive = true;
    const codexRow = row({ pid: 4242, harness: 'codex_tab', harness_session_id: null });
    const h = harness({
      listed: () => ({ ok: true, tabs: [codexRow] }),
      overrides: {
        commandLine: vi.fn(async () => codexArgs(BUILD)),
        signalGroup: vi.fn((pid: number, signal: string) => { order.push(`${signal} ${pid}`); alive = false; }),
        isAlive: vi.fn(() => alive),
        relaunch: vi.fn(async () => { order.push('relaunch'); return { ok: true as const }; }),
      },
    });
    await createFactoryRestore(h.deps).run();
    expect(order).toEqual(['SIGHUP 4242', 'relaunch']);
    const other = harness({ listed: () => ({ ok: true, tabs: [codexRow] }), overrides: { commandLine: vi.fn(async () => codexArgs(COORDINATOR)) } });
    await createFactoryRestore(other.deps).run();
    expect(other.deps.signalGroup).not.toHaveBeenCalled();
    /* A Claude Code row's mark is its settings file, never a Codex argument. */
    const claude = harness({ listed: () => ({ ok: true, tabs: [row({ pid: 4242 })] }), overrides: { commandLine: vi.fn(async () => codexArgs(BUILD)) } });
    await createFactoryRestore(claude.deps).run();
    expect(claude.deps.signalGroup).not.toHaveBeenCalled();
  });

  it("leaves running the user's own claude or codex on the agent's conversation, and brings the agent back only with its Resume", async () => {
    const conversation = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
    for (const [tab, command, accountHome] of [
      [row({ pid: 4242 }), `claude --resume ${BUILD_CONVERSATION}`, ACCOUNT_HOME],
      [row({ pid: 4242 }), `claude --resume ${BUILD_CONVERSATION} --settings ${BUILD_SETTINGS}`, null],
      [row({ pid: 4242, harness: 'codex_tab', harness_session_id: conversation }), `codex resume --no-daemon ${conversation}`, null],
    ] as const) {
      const h = harness({
        listed: () => ({ ok: true, tabs: [tab] }),
        overrides: { accountHome: () => accountHome, commandLine: vi.fn(async () => command), isAlive: vi.fn(() => true) },
      });
      await createFactoryRestore(h.deps).run();
      expect(h.deps.signalGroup).not.toHaveBeenCalled();
      expect(h.deps.relaunch).not.toHaveBeenCalled();
    }
  });

  it("reads the list only once the start's sweep has ended what the last run left", async () => {
    let swept: () => void = () => undefined;
    const h = harness({ overrides: { swept: vi.fn(() => new Promise<void>(resolve => { swept = resolve; })) } });
    const run = createFactoryRestore(h.deps).run();
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(h.deps.restorableTabs).not.toHaveBeenCalled();
    swept();
    await run;
    expect(h.deps.restorableTabs).toHaveBeenCalledOnce();
  });

  it('leaves alone a pid that is gone, or that another program now runs', async () => {
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242 }), row({ session_id: COORDINATOR, pid: 5151 }), row({ pid: null })] }),
      overrides: { commandLine: vi.fn(async (pid: number) => (pid === 4242 ? null : '/usr/bin/vim notes.txt')) },
    });
    await createFactoryRestore(h.deps).run();
    expect(vi.mocked(h.deps.commandLine).mock.calls).toEqual([[4242], [5151]]);
    expect(h.deps.signalGroup).not.toHaveBeenCalled();
    expect(vi.mocked(h.deps.queueRestore).mock.calls).toEqual([[BUILD], [COORDINATOR]]);
    expect(h.queued.size).toBe(0);
    expect(h.deps.relaunch).toHaveBeenCalledTimes(3);
  });
});

describe('once per sidecar generation and store', () => {
  it('runs one pass for each, however often the started hook runs', async () => {
    const h = harness();
    const restore = createFactoryRestore(h.deps);
    await Promise.all([restore.run(), restore.run()]);
    await restore.run();
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(1);
    expect(h.deps.relaunch).toHaveBeenCalledTimes(2);
    h.generation = 'secret-2';
    await restore.run();
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(2);
    h.scope = 'account:other-org';
    await restore.run();
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(3);
  });

  it('runs nothing without a sidecar or a store', async () => {
    const h = harness();
    const restore = createFactoryRestore(h.deps);
    h.generation = null;
    await restore.run();
    h.generation = 'secret-1';
    h.scope = null;
    await restore.run();
    expect(h.deps.restorableTabs).not.toHaveBeenCalled();
  });

  it('runs a new pass on the same sidecar and store when asked again, after the pass under way', async () => {
    const h = harness({ overrides: { unexpectedClose: () => ({ closedAt: '2026-12-07T02:41:00.000Z', scopeKnown: true, scope: 'account:org' }) } });
    let finishList: () => void = () => {};
    vi.mocked(h.deps.restorableTabs).mockImplementationOnce(() => new Promise((resolve) => {
      finishList = () => resolve({ ok: true, tabs: [row()] });
    }));
    const restore = createFactoryRestore(h.deps);
    const first = restore.run();
    const again = [restore.again(), restore.again()];
    await Promise.resolve();
    /* Nothing new starts while the first pass reads the list. */
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(1);
    finishList();
    await Promise.all([first, ...again]);
    /* One new pass for both asks, which relaunches what the first left down;
       the card stays the first pass's. */
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(2);
    expect(vi.mocked(h.deps.relaunch).mock.calls.map(([sessionId]) => sessionId)).toEqual([BUILD, BUILD, COORDINATOR]);
    expect(h.cards).toHaveLength(1);
    await restore.run();
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(2);
  });

  it('runs a pass when asked again after one that read no list, and nothing without a store', async () => {
    const answers: RestorableTabsResult[] = [{ ok: false, status: null }];
    const h = harness({ listed: () => answers.shift() ?? { ok: true, tabs: [row()] } });
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    await restore.again();
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(2);
    expect(h.deps.relaunch).toHaveBeenCalledTimes(1);
    h.scope = null;
    await restore.again();
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(2);
  });

  describe('after a list read that failed', () => {
    afterEach(() => { vi.useRealTimers(); });

    it.each([
      ['a 503', { ok: false, status: 503 }],
      ['a 500', { ok: false, status: 500 }],
      ['a body it could not read', { ok: false, status: 200 }],
      ['no proven sidecar', { ok: false, status: null }],
    ] as const)('asks again after %s, at the next started hook or after a short wait', async (_case, failed) => {
      vi.useFakeTimers();
      const answers: RestorableTabsResult[] = [failed, failed];
      const h = harness({ listed: () => answers.shift() ?? { ok: true, tabs: [row()] } });
      const restore = createFactoryRestore(h.deps);
      await restore.run();
      expect(h.deps.relaunch).not.toHaveBeenCalled();
      /* The next started hook asks again at once. */
      await restore.run();
      expect(h.deps.restorableTabs).toHaveBeenCalledTimes(2);
      /* With no started hook, the pass asks again after the wait. */
      await vi.advanceTimersByTimeAsync(LIST_RETRY_DELAYS_MS[0]);
      expect(h.deps.restorableTabs).toHaveBeenCalledTimes(3);
      expect(vi.mocked(h.deps.relaunch).mock.calls.map(([sessionId]) => sessionId)).toEqual([BUILD]);
    });

    it('stops asking after the last wait, and asks nothing for a sidecar or a store that changed', async () => {
      vi.useFakeTimers();
      const h = harness({ listed: () => ({ ok: false, status: 503 }) });
      const restore = createFactoryRestore(h.deps);
      await restore.run();
      for (const delay of LIST_RETRY_DELAYS_MS) await vi.advanceTimersByTimeAsync(delay);
      expect(h.deps.restorableTabs).toHaveBeenCalledTimes(1 + LIST_RETRY_DELAYS_MS.length);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.deps.restorableTabs).toHaveBeenCalledTimes(1 + LIST_RETRY_DELAYS_MS.length);

      const moved = harness({ listed: () => ({ ok: false, status: 503 }) });
      await createFactoryRestore(moved.deps).run();
      moved.generation = 'secret-2';
      await vi.advanceTimersByTimeAsync(LIST_RETRY_DELAYS_MS[0]);
      expect(moved.deps.restorableTabs).toHaveBeenCalledTimes(1);
    });
  });

  it('asks again when no proven sidecar answered the list, and not after a refusal', async () => {
    const answers: RestorableTabsResult[] = [{ ok: false, status: null }, { ok: false, status: 404 }];
    const h = harness({ listed: () => answers.shift() ?? { ok: true, tabs: [] } });
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    await restore.run();
    await restore.run();
    expect(h.deps.restorableTabs).toHaveBeenCalledTimes(2);
    expect(h.deps.relaunch).not.toHaveBeenCalled();
  });
});

describe('the restore card', () => {
  const closed: UnexpectedClose = { closedAt: '2026-12-07T02:41:00.000Z', scopeKnown: true, scope: 'account:org' };

  it('names every restorable agent after an unexpected close: back, back idle, or not back', async () => {
    const h = harness({
      listed: () => ({ ok: true, tabs: [row(), COORDINATOR_ROW, row({ session_id: '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a', name: 'review-12', flow_agent: 'review' })] }),
      relaunch: (sessionId) => (sessionId === '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a' ? { ok: false, reason: 'worktree_failed' } : { ok: true }),
      overrides: { unexpectedClose: () => closed },
    });
    await createFactoryRestore(h.deps).run();
    expect(h.cards).toEqual([['account:org', {
      closedAt: closed.closedAt,
      agentCount: 3,
      agents: [
        { sessionId: BUILD, name: 'build-12', flowAgent: 'build', workItemTitle: 'Fix the sync job', projectLabel: null, back: 'back', interrupted: true },
        { sessionId: COORDINATOR, name: 'coordinator', flowAgent: 'coordinator', workItemTitle: null, projectLabel: 'engineering', back: 'back_idle' },
        { sessionId: '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a', name: 'review-12', flowAgent: 'review', workItemTitle: 'Fix the sync job', projectLabel: null, back: 'not_back' },
      ],
    }]]);
  });

  it('records the launch before a Codex restore unless this run already holds the tab', async () => {
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ harness: 'codex_tab' }), { ...COORDINATOR_ROW, harness: 'codex_tab' }] }),
      overrides: { unexpectedClose: () => closed, holdsSession: id => id === COORDINATOR },
    });
    await createFactoryRestore(h.deps).run();
    const [restored, held] = h.cards[0][1].agents;
    expect(restored).toMatchObject({ back: 'back', previousLaunchSeq: 7 });
    expect(held.back).toBe('back_idle');
    expect(held).not.toHaveProperty('previousLaunchSeq');
  });

  it('offers no continuation for an older list or an agent that was idle under an ask', async () => {
    for (const interrupted_step of [undefined, false]) {
      const h = harness({ listed: () => ({ ok: true, tabs: [row({ state: 'needs_you', interrupted_step })] }),
        overrides: { unexpectedClose: () => closed } });
      await createFactoryRestore(h.deps).run();
      expect(h.cards[0][1].agents[0]).not.toHaveProperty('interrupted');
    }
  });

  it('is saved once a run, by its first pass, and never after a clean quit or with no agent to name', async () => {
    const h = harness({ overrides: { unexpectedClose: () => closed } });
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    h.generation = 'secret-2';
    await restore.run();
    h.scope = 'account:other-org';
    await restore.run();
    expect(h.cards.map(([scope]) => scope)).toEqual(['account:org']);

    const clean = harness();
    await createFactoryRestore(clean.deps).run();
    expect(clean.cards).toEqual([]);

    const empty = harness({ listed: () => ({ ok: true, tabs: [] }), overrides: { unexpectedClose: () => closed } });
    await createFactoryRestore(empty.deps).run();
    expect(empty.cards).toEqual([]);
  });

  it('waits for a pass that read the list', async () => {
    const answers: RestorableTabsResult[] = [{ ok: false, status: null }];
    const h = harness({ listed: () => answers.shift() ?? { ok: true, tabs: [row()] }, overrides: { unexpectedClose: () => closed } });
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    expect(h.cards).toEqual([]);
    await restore.run();
    expect(h.cards).toHaveLength(1);
  });

  /* The run opens on another organization's store, whose agents a sign-out
     or a switch stopped before the close: its pass restores them and saves
     no card, and the store open at the close gets the card once it opens. */
  it('lands only on the store that was open at the close', async () => {
    const h = harness({ overrides: { unexpectedClose: () => closed } });
    h.scope = 'account:other-org';
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    expect(h.deps.relaunch).toHaveBeenCalledTimes(2);
    expect(h.cards).toEqual([]);

    h.scope = 'account:org';
    await restore.run();
    expect(h.cards.map(([scope]) => scope)).toEqual(['account:org']);
  });

  it('lands on no store when none was open at the close', async () => {
    const h = harness({ overrides: { unexpectedClose: () => ({ closedAt: closed.closedAt, scopeKnown: true, scope: null }) } });
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    h.scope = 'account:other-org';
    await restore.run();
    expect(h.cards).toEqual([]);
  });

  it("lands on the run's first store that read the list when the marker could not name the store", async () => {
    const h = harness({ overrides: { unexpectedClose: () => ({ closedAt: closed.closedAt, scopeKnown: false }) } });
    h.scope = 'account:other-org';
    const restore = createFactoryRestore(h.deps);
    await restore.run();
    h.scope = 'account:org';
    await restore.run();
    expect(h.cards.map(([scope]) => scope)).toEqual(['account:other-org']);
  });
});

describe('the restore log lines', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("name the agent and the pid of a claude the last run left behind", async () => {
    vi.stubEnv('LOG_LEVEL', 'INFO');
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const h = harness({
      listed: () => ({ ok: true, tabs: [row({ pid: 4242 })] }),
      overrides: { commandLine: vi.fn(async () => `claude --resume ${BUILD_CONVERSATION} --settings ${BUILD_SETTINGS}`) },
    });
    await createFactoryRestore(h.deps).run();
    const printed = log.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(printed).toContainEqual(expect.objectContaining({ event: 'factory_restore_stale_process', session_id: BUILD, pid: 4242 }));
  });

  it.each([
    ['no proven sidecar answered', { ok: false, status: null }, 'factory_restore_list_unanswered', undefined],
    ['its body could not be read', { ok: false, status: 200 }, 'factory_restore_list_unreadable', undefined],
    ['the sidecar failed', { ok: false, status: 503 }, 'factory_restore_list_failed', 503],
  ] as const)('say when %s', async (_case, failed, event, statusCode) => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await createFactoryRestore(harness({ listed: () => failed }).deps).run();
    const printed = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(printed).toEqual([expect.objectContaining({ event })]);
    expect(printed[0].status_code).toBe(statusCode);
  });
});
