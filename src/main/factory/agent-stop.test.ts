import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { fixtureScreen, inputScreen, transcriptScreen } from '../../../tests/helpers/claudeScreens';
import { codexComposerShowing, codexFixtureScreen, codexPastedText } from '../../../tests/helpers/codexScreens';
import { PASTE_END, PASTE_START } from './terminal-typing';
import {
  FACTORY_TRAY_SEND_PATH, STOP_NOW_PATH, STOP_ALL_NOW_PATH, STOP_OBSERVATION_PATH, STOP_READY_PATH, WRAP_UP_TEXT, type TrayDelivery,
  type TrayPrompt, type HostedTraySendAnswer as TraySendAnswer,
} from '../../shared/factory-contract';
import {
  STOP_PROMPT_NOT_TYPED, createAgentStops, endCodexCommands, stopTurnForNote, typeStopPrompt, type ClaudeAgentRead, type CleanupHolder, type ClosingAgent, type StoppedCoordinator, type StoppedProcessEnd, type StopKeyReceipt, type StopPromptContext,
  type StopPromptResult, type StopPromptTerminal, type StopTerminal,
} from './agent-stop';
import { CODEX_STOP_COMMAND } from './codex-args';
import type { EndAgentResult } from '../../shared/factory-launch';
import { KEY_ECHO_MS } from '../../shared/factory-send-queue';
import type { ClaudeHookSeen } from './cowork-hook';
import type { TypingTerminal } from './launcher';
import type { ScreenSnapshot } from './claude-screen';
import { createRedirectCounter, type EditorMode, type SendContext } from './redirects';
import { waitOutLastKey } from './terminal-hold';
import { createTrayTyping, createTypingTurns, type TurnSlot } from './tray-send';

const id = 'build-1';
const cmd = { session_id: id, attempt_id: 'attempt-1', harness: 'claude_code', how: 'now', force: false,
  turn_index: 1 as number | null, harness_session_id: 'conversation' as string | null, engine_turn_id: null as string | null,
  asked_since_prompt: false, recent_prompts: [] as TrayPrompt[] };
/* A stop prompt's context with no dialog answered in the tab and no recent prompt. */
const NO_PROMPT: StopPromptContext = { askedSincePrompt: false, recentPrompts: [], listedIdle: true };
const wrapUp = { ...cmd, how: 'wrap_up' };
/* The two commands of one Pause: Stop's key to its running turn, then its note. */
const stopTurn = { ...wrapUp, step: 'interrupt' };
const note = { ...wrapUp, step: 'note' };
/* The texts Cowork itself gave the agent, as the launcher's stop terminal lists them. */
const OWN_TEXTS = [WRAP_UP_TEXT, 'Start work item 00000012.'];
const TYPED_AT = '2026-12-05T00:00:12.345Z';
const ENTERED: StopPromptResult = { kind: 'entered', writtenAt: TYPED_AT };
const DRAFT: StopPromptResult = { kind: 'not_typed', draft: true };
const UNCLEAR: StopPromptResult = { kind: 'not_typed', draft: true, unclear: 'passing' };
const TYPED_NOT_SENT: StopPromptResult = { kind: 'typed_not_sent' };
const OWN_COMMAND: StopPromptResult = { kind: 'not_typed', draft: true, ownCommand: true };
const LASTING: StopPromptResult = { kind: 'not_typed', draft: false, unclear: 'lasting' };

function harness(commands = [cmd]) {
  const writeKey = vi.fn<StopTerminal['writeKey']>(() => true);
  const typePrompt = vi.fn<StopTerminal['typePrompt']>(async () => ENTERED);
  const waitOutLastKey = vi.fn<StopTerminal['waitOutLastKey']>(async () => undefined);
  const stopTurn = vi.fn<StopTerminal['stopTurn']>(async () => writeKey('escape'));
  const endCommands = vi.fn<StopTerminal['endCommands']>(async () => ENTERED);
  const terminal: StopTerminal = { harness: 'claude_code', writeKey, stopTurn, typePrompt, ownTexts: OWN_TEXTS, waitOutLastKey, endCommands };
  const calls: { path: string; body: Record<string, unknown>; init?: RequestInit }[] = [];
  let pending = false;
  let seq = 3;
  const watches: (typeof cmd & { sent_at: string; force_offered: boolean })[] = [];
  const cancel = vi.fn(async () => Response.json({}));
  let current = true;
  let storeKey = 'original';
  let document = 0;
  let connected = true;
  let hasTerminal = true;
  let row: ClaudeAgentRead | null = { seq, turnIndex: 1, harnessSessionId: 'conversation', at: new Date().toISOString(), status: 'busy', waitingFor: null };
  const observe = vi.fn(async () => new Response(null, { status: 204 }));
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
    calls.push({ path, body, init });
    if (path === STOP_OBSERVATION_PATH) return observe();
    if (path.endsWith('/cancel')) return cancel();
    const reply = { commands: commands.splice(0), pending, watches };
    return Response.json(reply);
  });
  const claudeRow = vi.fn<(sessionId: string, fresh?: boolean) => ClaudeAgentRead | null>(() => row);
  const typingTurns = createTypingTurns();
  const releaseStoppedWriter = vi.fn(async (_holder: CleanupHolder, release: () => Promise<boolean>) => release());
  const endClosedAgent = vi.fn<(agent: ClosingAgent) => Promise<unknown>>(async () => ({ ok: true }));
  const endStopped = vi.fn<(coordinator: StoppedCoordinator) => Promise<StoppedProcessEnd>>(async () => 'ended');
  const endCoordinator = vi.fn<(sessionId: string) => Promise<EndAgentResult>>(async () => ({ ok: true }));
  const stops = createAgentStops({
    connect: () => {
      if (!connected) return null;
      const bound = document;
      return { origin: 'http://localhost:1033', headers: { Authorization: 'test' }, generation: '1', storeKey,
        current: () => current && bound === document };
    },
    fetch, claudeRow, terminal: () => (hasTerminal ? terminal : null), typingTurns, releaseStoppedWriter, endClosedAgent, endStopped,
    endCoordinator,
  });
  return {
    stops, releaseStoppedWriter, endClosedAgent, endStopped, endCoordinator, writeKey, stopTurn, typePrompt, endCommands, waitOutLastKey, calls, observe, commands, terminal, claudeRow, fetch, watches, cancel, typingTurns,
    changeStore: () => { current = false; },
    navigate: (newStore: string) => { document++; storeKey = newStore; connected = true; },
    disconnect: () => { document++; connected = false; },
    read: (status: 'busy' | 'idle', waitingFor: string | null = null, turnIndex: number | null = 1, harnessSessionId: string | null = 'conversation') => {
      row = { seq: ++seq, turnIndex, harnessSessionId, at: new Date().toISOString(), status, waitingFor };
    },
    failRead: () => { row = null; },
    loseTerminal: () => { hasTerminal = false; },
    setPending: (v: boolean) => { pending = v; },
    outcomes: () => calls.filter(c => c.path === STOP_OBSERVATION_PATH).map(c => c.body.outcome),
    /* Each receipt's outcome with the step it names. */
    receipts: () => calls.filter(c => c.path === STOP_OBSERVATION_PATH).map(c => [c.body.outcome, c.body.step]),
    polls: () => calls.filter(c => c.path === STOP_READY_PATH).length,
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('desktop main dispatches each claimed stop in the current store', () => {
  it('binds immediate and graceful requests to the confirmed launch and leaves stale attempts alone', async () => {
    const h = harness([]);
    await h.stops.stopNow(id, false, false, 42, 'item-1', 'close-1');
    await h.stops.stop(id, 41, 'item-1', 'close-2');
    await h.stops.stop(id);
    expect(h.calls.map(call => call.body.close_operation_id)).toEqual(['close-1', 'close-2', undefined]);
    expect(h.calls.map(call => call.body.close_work_item_id)).toEqual(['item-1', 'item-1', undefined]);
    expect(h.calls.map(call => new Headers(call.init?.headers).get('X-Cowork-Launch-Seq'))).toEqual(['42', '41', null]);
    h.fetch.mockResolvedValueOnce(new Response(null, { status: 412 }));
    await expect(h.stops.stopNow(id, false, false, 42)).resolves.toBe(false);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it('releases a stopped grant only through its writer host, using its scope, launch and stop timestamp', async () => {
    const h = harness([]);
    const holder = { session_id: id, work_item_id: 'wi1', launch_seq: 41, stopped_since: new Date().toISOString(), harness: 'claude_code' };
    const ready = () => h.fetch.mockResolvedValueOnce(Response.json({ commands: [], pending: false, cleanup_holders: [holder] }));
    ready();
    h.releaseStoppedWriter.mockResolvedValueOnce(true); // This desktop does not own the process.
    await h.stops.ready();
    expect(h.calls).toHaveLength(0);
    ready();
    await h.stops.ready();
    expect(h.releaseStoppedWriter).toHaveBeenCalledWith(holder, expect.any(Function));
    const sent = h.calls.at(-1)!;
    expect(sent.path).toBe('/api/v1/factory/worktrees/release');
    expect(sent.body).toEqual({ session_id: id, closed_work_item_id: 'wi1', stopped_since: holder.stopped_since });
    expect(new Headers(sent.init?.headers).get('X-Cowork-Launch-Seq')).toBe('41');
  });

  it.each([409, 412, 500, 'timeout'])('rechecks the stopped grant only after a transient release failure (%s)', async failure => {
    const h = harness([]);
    const reply = { commands: [], pending: false, cleanup_holders: [
      { session_id: id, work_item_id: 'wi1', launch_seq: 41, stopped_since: new Date().toISOString(), harness: 'claude_code' },
    ] };
    h.fetch.mockResolvedValueOnce(Response.json(reply));
    if (failure === 'timeout') h.fetch.mockRejectedValueOnce(new Error('timeout'));
    else h.fetch.mockResolvedValueOnce(new Response(null, { status: Number(failure) }));
    await h.stops.ready();
    expect(h.releaseStoppedWriter).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.fetch).toHaveBeenCalledTimes(failure === 500 || failure === 'timeout' ? 3 : 2);
    // No grant remains after the new stop-ready read. A new document's startup checks once.
    h.stops.clear();
    h.navigate('original');
    await h.stops.ready();
    const checked = h.fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.fetch).toHaveBeenCalledTimes(checked);
  });

  it("ends each closed item's due agent once through End agent's path, and asks again while the sidecar still lists it", async () => {
    const h = harness([]);
    const agent = { session_id: id, work_item_id: 'wi1', launch_seq: 41 };
    let finish: (value: unknown) => void = () => undefined;
    h.endClosedAgent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    h.fetch.mockImplementation(async () => Response.json({ commands: [], pending: true, ending_agents: [agent] }));
    await h.stops.ready();
    expect(h.endClosedAgent).toHaveBeenCalledExactlyOnceWith(agent);
    // The next poll lists it while its end is underway, and ends nothing twice.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.endClosedAgent).toHaveBeenCalledOnce();
    finish({ ok: false, reason: 'failed' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.endClosedAgent).toHaveBeenCalledTimes(2);
    // Once the end committed, the sidecar lists nothing and stops the poll.
    h.fetch.mockImplementation(async () => Response.json({ commands: [], pending: false }));
    await vi.advanceTimersByTimeAsync(5_000);
    const polls = h.fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.fetch).toHaveBeenCalledTimes(polls);
    expect(h.endClosedAgent).toHaveBeenCalledTimes(2);
  });

  it.each([
    { session_id: '', work_item_id: 'wi1', launch_seq: 41 },
    { session_id: id, work_item_id: 'wi1', launch_seq: 0 },
    { session_id: id, work_item_id: 'wi1', launch_seq: 1.5 },
    { session_id: id, launch_seq: 41 },
  ])('ends nothing from a batch with an unreadable closing agent (%o)', async agent => {
    const h = harness([]);
    h.fetch.mockResolvedValueOnce(Response.json({ commands: [], pending: false, ending_agents: [agent] }));
    await expect(h.stops.ready()).resolves.toBe(false);
    expect(h.endClosedAgent).not.toHaveBeenCalled();
  });

  it("ends a deleted project's coordinator once, tries a failed end again, and logs one line for it", async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness([]);
    let finish: (value: EndAgentResult) => void = () => undefined;
    h.endCoordinator.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('gone'));
    h.fetch.mockImplementation(async () => Response.json({ commands: [], pending: true, ending_coordinators: [id] }));
    await h.stops.ready();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.endCoordinator).toHaveBeenCalledExactlyOnceWith(id);
    finish({ ok: false, reason: 'failed' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.endCoordinator).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.endCoordinator).toHaveBeenCalledTimes(3);
    const lines = warned.mock.calls.filter(call => call.some(part => String(part).includes('factory_deleted_project_coordinator_end_failed')));
    expect(lines).toHaveLength(1);
    warned.mockRestore();
    // Once the end committed, the sidecar lists nothing and stops the poll.
    h.fetch.mockImplementation(async () => Response.json({ commands: [], pending: false }));
    await vi.advanceTimersByTimeAsync(5_000);
    const polls = h.fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.fetch).toHaveBeenCalledTimes(polls);
    expect(h.endClosedAgent).not.toHaveBeenCalled();
  });

  it.each([[['']], [[7]], ['not-a-list']])('ends nothing from a batch with unreadable ending coordinators (%o)', async ending => {
    const h = harness([]);
    h.fetch.mockResolvedValueOnce(Response.json({ commands: [], pending: false, ending_coordinators: ending }));
    await expect(h.stops.ready()).resolves.toBe(false);
    expect(h.endCoordinator).not.toHaveBeenCalled();
  });

  it('backs off an inconclusive writer observation and stops polling after it succeeds', async () => {
    const h = harness([]);
    const holder = { session_id: id, work_item_id: 'wi1', launch_seq: 41, stopped_since: new Date().toISOString(), harness: 'claude_code' };
    h.fetch.mockImplementation(async () => Response.json({ commands: [], pending: false, cleanup_holders: [holder] }));
    h.releaseStoppedWriter.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await h.stops.ready();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.releaseStoppedWriter).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(h.releaseStoppedWriter).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.releaseStoppedWriter).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.releaseStoppedWriter).toHaveBeenCalledTimes(3);
  });

  it.each([1, 6])('waits as long for a stopped writer after %i polls in a row, then doubles the wait', async polls => {
    const h = harness([]);
    const holder = { session_id: id, work_item_id: 'wi1', launch_seq: 41, stopped_since: new Date().toISOString(), harness: 'claude_code' };
    h.fetch.mockImplementation(async () => Response.json({ commands: [], pending: false, cleanup_holders: [holder] }));
    h.releaseStoppedWriter.mockResolvedValue(false);
    for (let poll = 0; poll < polls; poll++) await h.stops.ready();
    for (const [wait, tries] of [[4_999, 0], [1, 1], [9_999, 1], [1, 2]]) {
      await vi.advanceTimersByTimeAsync(wait);
      expect(h.releaseStoppedWriter).toHaveBeenCalledTimes(polls + tries);
    }
  });

  it('dispatches a new Stop while another stopped writer waits for cleanup', async () => {
    const h = harness([]);
    h.fetch.mockResolvedValueOnce(Response.json({ commands: [cmd], pending: false, cleanup_holders: [
      { session_id: 'earlier', work_item_id: 'wi1', launch_seq: 41, stopped_since: new Date().toISOString(), harness: 'claude_code' },
    ] }));
    let finish!: () => void;
    h.releaseStoppedWriter.mockImplementationOnce(() => new Promise<boolean>(resolve => { finish = () => resolve(true); }));
    const checking = h.stops.ready();
    await vi.waitFor(() => expect(h.writeKey).toHaveBeenCalledWith('escape'));
    finish();
    await checking;
  });

  it('leaves cleanup to the new document if the confirmed account changes before the release', async () => {
    const h = harness([]);
    h.fetch.mockResolvedValueOnce(Response.json({ commands: [], pending: false, cleanup_holders: [
      { session_id: id, work_item_id: 'wi1', launch_seq: 41, stopped_since: new Date().toISOString(), harness: 'codex_tab' },
    ] }));
    h.releaseStoppedWriter.mockImplementationOnce(async (_holder, release) => { h.changeStore(); return release(); });
    await h.stops.ready();
    expect(h.calls).toEqual([]);
  });

  it('shows a confirmed idle turn before the five-second poll without sending another key', async () => {
    const h = harness();
    await h.stops.stopNow(id, false);
    await vi.advanceTimersByTimeAsync(500);
    h.read('idle');
    await vi.advanceTimersByTimeAsync(3_500);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched', 'stopped']);
    expect(h.claudeRow).toHaveBeenLastCalledWith(id, true);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched', 'stopped']);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('keeps the early status check out of the two busy reads needed for Force Stop', async () => {
    const h = harness();
    await h.stops.stopNow(id, false);
    h.read('busy');
    await vi.advanceTimersByTimeAsync(3_000);
    h.read('busy');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
    h.read('busy');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched', 'force_offered']);
  });

  it('writes one Esc across repeated clicks, counts two distinct busy reads, and timestamps the confirming idle read', async () => {
    const h = harness();
    await h.stops.stopNow(id, false);
    await h.stops.stopNow(id, false);
    await h.stops.stopNow(id, false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
    h.read('busy'); await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
    h.read('busy'); await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched', 'force_offered']);
    h.commands.push({ ...cmd, force: true });
    await h.stops.stopNow(id, true);
    expect(h.claudeRow).toHaveBeenCalledWith(id, true);
    expect(h.writeKey.mock.calls).toEqual([['escape'], ['interrupt']]);
    const observed = new Date().toISOString();
    h.read('idle'); await vi.advanceTimersByTimeAsync(5_000);
    expect(h.calls.at(-1)?.body).toEqual({ session_id: id, attempt_id: 'attempt-1', outcome: 'stopped', at: observed, watching: true });
  });

  it.each([false, true])('requires a busy, dialog-free Claude row for each key (force=%s)', async force => {
    for (const condition of ['idle', 'dialog', 'missing'] as const) {
      const h = harness([{ ...cmd, force }]);
      if (condition === 'missing') h.failRead();
      if (condition === 'idle') h.read('idle');
      if (condition === 'dialog') h.read('busy', 'permission');
      await h.stops.stopNow(id, force);
      expect(h.writeKey).not.toHaveBeenCalled();
      const expected = condition === 'missing' ? 'no_row' : condition === 'dialog' ? 'dialog' : force ? 'stopped' : 'unconfirmed';
      expect(h.outcomes()).toEqual([expected]);
    }
  });

  it.each(['idle', 'an earlier turn', 'dialog', 'missing'] as const)('reads the agent list again before a kept reading (%s) refuses the key', async kept => {
    const h = harness();
    const busy = h.claudeRow.getMockImplementation()!;
    h.claudeRow.mockImplementation((sessionId, fresh) => {
      const row = busy(sessionId, fresh)!;
      if (fresh) return row;
      if (kept === 'missing') return null;
      if (kept === 'an earlier turn') return { ...row, turnIndex: 0 };
      return kept === 'idle' ? { ...row, status: 'idle' } : { ...row, waitingFor: 'permission' };
    });
    await h.stops.stopNow(id, false);
    expect(h.claudeRow.mock.calls).toEqual([[id, false], [id, true], [id, true]]);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('reports a failed CLI read on one agent and still cancels its engine sibling', async () => {
    const h = harness([cmd, { ...cmd, session_id: 'engine-1', harness: 'codex_engine', engine_turn_id: 'engine-turn-1' }]);
    h.claudeRow.mockImplementation(() => { throw new Error('agent list failed'); });
    await expect(h.stops.stopAllNow()).resolves.toBe(true);
    expect(h.outcomes()).toContain('no_row');
    expect(h.calls.some(call => call.path === '/api/v1/coding/sessions/engine-1/cancel')).toBe(true);
    expect(h.writeKey).not.toHaveBeenCalled();
  });

  it('accounts for a dialog opening after reserving Esc', async () => {
    const h = harness();
    h.observe.mockImplementationOnce(async () => { h.read('busy', 'permission'); return new Response(null, { status: 204 }); });
    await h.stops.stopNow(id, false);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['authorized', 'dialog']);
  });

  it.each(['stale', 'scope', 'shutdown'] as const)('drops a command that became %s before its key', async mode => {
    const h = harness();
    h.observe.mockImplementationOnce(async () => {
      if (mode === 'scope') h.changeStore();
      if (mode === 'shutdown') h.stops.clear();
      return new Response(null, { status: mode === 'stale' ? 409 : 204 });
    });
    await h.stops.stopNow(id, false);
    expect(h.writeKey).not.toHaveBeenCalled();
  });

  it('sends the Codex tab one Esc and reports the missing Interrupt confirmation', async () => {
    const h = harness([{ ...cmd, harness: 'codex_tab' }]);
    h.terminal.harness = 'codex_tab';
    await h.stops.stopAllNow();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched', 'awaiting_confirmation']);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    expect(h.claudeRow).not.toHaveBeenCalled();
  });

  it('cancels only a claimed engine turn through the local coding endpoint', async () => {
    const h = harness([{ ...cmd, harness: 'codex_engine', engine_turn_id: 'engine-turn-1', session_id: 'engine/1' }]);
    await h.stops.stopAllNow();
    expect(h.calls.map(c => c.path)).toEqual([STOP_ALL_NOW_PATH, STOP_OBSERVATION_PATH, '/api/v1/coding/sessions/engine%2F1/cancel', STOP_OBSERVATION_PATH]);
    expect(h.calls[2].body).toEqual({ expected_turn_id: 'engine-turn-1' });
    expect(h.calls[2].init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'test' } });
    await h.stops.stopNow('engine/1', false);
    await h.stops.stopAllNow();
    expect(h.calls.filter(c => c.path.endsWith('/cancel'))).toHaveLength(1);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['authorized', 'awaiting_confirmation']);
  });

  it('keeps a read timestamp across an unavailable confirmation and never resends the key', async () => {
    const h = harness();
    await h.stops.stopNow(id, false);
    h.read('idle');
    const at = new Date().toISOString();
    h.observe.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched', 'stopped', 'stopped']);
    expect(h.calls.at(-1)?.body.at).toBe(at);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('abandons a lost authorization reply without typing or replaying the grant', async () => {
    const h = harness();
    h.observe.mockRejectedValueOnce(new Error('connection lost after commit'));
    await h.stops.stopNow(id, false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['authorized', 'unconfirmed']);
  });

  it('checks pending commands after a lost request reply without repeating the click', async () => {
    const h = harness([]);
    h.fetch.mockRejectedValueOnce(new Error('connection lost after claim'));
    await expect(h.stops.stopNow(id, false)).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.calls.map(c => c.path)).toEqual([STOP_READY_PATH]);
    expect(h.writeKey).not.toHaveBeenCalled();
  });

  it('collects a released pending stop, then stops polling', async () => {
    const h = harness([]);
    h.setPending(true);
    await h.stops.stopNow(id, false);
    expect(h.calls[0]).toMatchObject({ path: STOP_NOW_PATH, body: { session_id: id, force: false, interrupt_pending: false } });
    h.commands.push(cmd);
    h.setPending(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    expect(h.calls.filter(c => c.path === STOP_READY_PATH)).toHaveLength(1);
  });

  it.each(['turn', 'conversation'] as const)('declines a changed %s between reservation and final read', async changed => {
    const h = harness();
    h.observe.mockImplementationOnce(async () => {
      h.read('busy', null, changed === 'turn' ? 2 : 1, changed === 'conversation' ? 'new-conversation' : 'conversation');
      return new Response(null, { status: 204 });
    });
    await h.stops.stopNow(id, false);
    expect(h.outcomes()).toEqual(['authorized', 'unconfirmed']);
    expect(h.writeKey).not.toHaveBeenCalled();
  });

  it('stamps delivery only after writing and retries only its receipt if the reply is lost', async () => {
    const h = harness();
    h.observe.mockImplementationOnce(async () => {
      expect(h.writeKey).not.toHaveBeenCalled();
      return new Response(null, { status: 204 });
    }).mockImplementationOnce(async () => {
      expect(h.writeKey.mock.calls).toEqual([['escape']]);
      throw new Error('receipt lost');
    });
    await h.stops.stopNow(id, false);
    await vi.advanceTimersByTimeAsync(5_000);
    const receipts = h.calls.filter(call => call.body.outcome === 'dispatched');
    expect(receipts).toHaveLength(2);
    expect(receipts[0].body.at).toEqual(receipts[1].body.at);
    h.read('idle');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes().at(-1)).toBe('stopped');
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('uses the host write time and keeps an uncertain key reserved without a delivery claim', async () => {
    for (const delivery of [{ writtenAt: '2026-12-05T00:00:10.123Z' }, 'unknown', false] satisfies StopKeyReceipt[]) {
      const h = harness();
      h.writeKey.mockImplementation(() => Promise.resolve(delivery));
      await h.stops.stopNow(id, false);
      if (typeof delivery === 'object') {
        expect(h.calls.at(-1)?.body).toMatchObject({ outcome: 'dispatched', at: delivery.writtenAt });
      } else {
        expect(h.outcomes()).toEqual(delivery === 'unknown' ? ['authorized'] : ['authorized', 'unconfirmed']);
      }
      expect(h.writeKey.mock.calls).toEqual([['escape']]);
    }
  });

  it.each(['original', 'different'])('retries only the receipt in its original store after navigating to %s', async newStore => {
    const h = harness();
    h.observe.mockResolvedValueOnce(new Response(null, { status: 204 })).mockImplementationOnce(async () => {
      h.navigate(newStore);
      throw new Error('receipt lost on navigation');
    });
    await h.stops.stopNow(id, false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes().filter(outcome => outcome === 'dispatched')).toHaveLength(newStore === 'original' ? 2 : 1);
    h.read('idle'); await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes().includes('stopped')).toBe(newStore === 'original');
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('discards a host receipt that arrives after shutdown even when the same store reopens', async () => {
    const h = harness();
    let acknowledge!: () => void;
    const issued = new Promise<void>(resolve => {
      h.writeKey.mockImplementationOnce(() => new Promise<StopKeyReceipt>(done => {
        acknowledge = () => done({ writtenAt: new Date().toISOString() });
        resolve();
      }));
    });
    const pending = h.stops.stopNow(id, false);
    await issued;
    h.stops.clear();
    h.navigate('original');
    acknowledge();
    await pending;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.outcomes()).toEqual(['authorized']);
  });

  it.each(['original', 'different', 'shutdown'])('retains a receipt through unavailable sidecar reads until %s', async recovery => {
    const h = harness();
    h.observe.mockResolvedValueOnce(new Response(null, { status: 204 })).mockImplementationOnce(async () => {
      h.disconnect();
      throw new Error('sidecar restarted before receipt reply');
    });
    await h.stops.stopNow(id, false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
    if (recovery === 'shutdown') h.stops.clear();
    h.navigate(recovery === 'different' ? 'different' : 'original');
    await vi.advanceTimersByTimeAsync(5_000);
    const receipts = h.calls.filter(call => call.body.outcome === 'dispatched');
    expect(receipts).toHaveLength(recovery === 'original' ? 2 : 1);
    if (recovery === 'original') expect(receipts[1].body.at).toBe(receipts[0].body.at);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('does not report a Force delivery when the final read confirms the original Esc', async () => {
    const h = harness([{ ...cmd, force: true }]);
    h.observe.mockImplementationOnce(async () => {
      h.read('idle');
      return new Response(null, { status: 204 });
    });
    await h.stops.stopNow(id, true);
    expect(h.outcomes()).toEqual(['force_authorized', 'stopped']);
    expect(h.calls.at(-1)?.body).not.toHaveProperty('watching');
    expect(h.writeKey).not.toHaveBeenCalled();
  });

  it.each(['missing', 'dialog'] as const)('keeps watching an issued Esc across a %s poll', async gap => {
    const h = harness();
    await h.stops.stopNow(id, false);
    if (gap === 'missing') h.failRead();
    else h.read('busy', 'permission');
    await vi.advanceTimersByTimeAsync(5_000);
    await h.stops.stopNow(id, false);
    h.read('idle');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched', gap === 'missing' ? 'no_row' : 'dialog', 'stopped']);
    expect(h.calls.filter(c => ['no_row', 'dialog', 'stopped'].includes(String(c.body.outcome))).every(c => c.body.watching === true)).toBe(true);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('offers Force again after a missing poll clears its action', async () => {
    const h = harness();
    await h.stops.stopNow(id, false);
    h.read('busy'); await vi.advanceTimersByTimeAsync(5_000);
    h.read('busy'); await vi.advanceTimersByTimeAsync(5_000);
    h.failRead(); await vi.advanceTimersByTimeAsync(5_000);
    h.read('busy'); await vi.advanceTimersByTimeAsync(5_000);
    h.read('busy'); await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched', 'force_offered', 'no_row', 'force_offered']);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('reconnects a delivered Esc with Force offered and confirms idle without sending input', async () => {
    const h = harness([]);
    h.watches.push({ ...cmd, sent_at: new Date().toISOString(), force_offered: true });
    await h.stops.ready();
    h.read('idle');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes()).toEqual(['stopped']);
    expect(h.writeKey).not.toHaveBeenCalled();
  });

  it('ignores a new turn’s idle poll and stops checking an attempt rejected as stale', async () => {
    const h = harness();
    await h.stops.stopNow(id, false);
    h.read('busy'); await vi.advanceTimersByTimeAsync(5_000);
    h.observe.mockResolvedValueOnce(new Response(null, { status: 409 }));
    h.read('busy'); await vi.advanceTimersByTimeAsync(5_000);
    const reads = h.claudeRow.mock.calls.length;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.claudeRow).toHaveBeenCalledTimes(reads);

    h.commands.push({ ...cmd, attempt_id: 'other' });
    await h.stops.stopNow(id, false);
    h.read('idle', null, 2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.outcomes()).not.toContain('stopped');
  });

  it.each(['lost', 'server-error', 'refused'] as const)('distinguishes a %s engine cancellation response', async result => {
    const h = harness([{ ...cmd, harness: 'codex_engine', engine_turn_id: 'engine-turn-1' }]);
    if (result === 'lost') h.cancel.mockRejectedValueOnce(new Error('no response'));
    else h.cancel.mockResolvedValueOnce(new Response(null, { status: result === 'refused' ? 409 : 503 }));
    await h.stops.stopNow(id, false);
    expect(h.outcomes()).toEqual(['authorized', result === 'refused' ? 'unconfirmed' : 'awaiting_confirmation']);
    expect(h.cancel).toHaveBeenCalledOnce();
  });

  it('does not issue a session-wide cancel when the expected engine turn is unknown', async () => {
    const h = harness([{ ...cmd, harness: 'codex_engine' }]);
    await h.stops.stopNow(id, false);
    expect(h.outcomes()).toEqual(['unconfirmed']);
    expect(h.cancel).not.toHaveBeenCalled();
  });

  const anton = { ...cmd, session_id: 'conversation-7', harness: 'anton', turn_index: 3, harness_session_id: 'conversation-7',
    engine_turn_id: '6f1d2c3b-4a5e-4f60-8a71-9b8c7d6e5f40' };

  it("cancels a claimed Anton run through the responses route, by its conversation and the run's id", async () => {
    const h = harness([anton]);
    h.cancel.mockResolvedValueOnce(Response.json({ cancelled: true, conversation_id: 'conversation-7' }));
    await expect(h.stops.stopNow('conversation-7', false)).resolves.toBe(true);
    expect(h.calls.map(c => c.path)).toEqual([STOP_NOW_PATH, STOP_OBSERVATION_PATH, '/api/v1/responses/cancel', STOP_OBSERVATION_PATH]);
    expect(h.calls[2].body).toEqual({ conversation_id: 'conversation-7', expected_run_id: anton.engine_turn_id });
    expect(h.calls[2].init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'test', 'Content-Type': 'application/json' } });
    expect(h.outcomes()).toEqual(['authorized', 'awaiting_confirmation']);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.claudeRow).not.toHaveBeenCalled();
  });

  it.each([
    ['a 200 that cancelled the run', 'awaiting_confirmation', () => Response.json({ cancelled: true, conversation_id: 'conversation-7' })],
    ['a 200 that cancelled nothing', 'unconfirmed', () => Response.json({ cancelled: false, conversation_id: 'conversation-7' })],
    ['a 404 for a run that is not running', 'unconfirmed', () => Response.json({ status: 'not_found' }, { status: 404 })],
    ['a 422 for a run id the route refuses', 'unconfirmed', () => Response.json({ detail: [] }, { status: 422 })],
    ['a 403', 'unconfirmed', () => new Response(null, { status: 403 })],
    ['a 503 that may follow a cancel', 'awaiting_confirmation', () => new Response(null, { status: 503 })],
    ['a 500 whose body says it cancelled nothing, which only a 200 is read for', 'awaiting_confirmation',
      () => Response.json({ cancelled: false }, { status: 500 })],
    ['a 200 whose body is unreadable', 'awaiting_confirmation', () => new Response('not json', { status: 200 })],
    ["a 200 whose body isn't cancel_response's answer", 'awaiting_confirmation', () => Response.json({ cancelled: false })],
  ] as const)('reports %s as %s', async (_name, outcome, answer) => {
    const h = harness([anton]);
    h.cancel.mockResolvedValueOnce(answer());
    await h.stops.stopNow('conversation-7', false);
    expect(h.outcomes()).toEqual(['authorized', outcome]);
    expect(h.cancel).toHaveBeenCalledOnce();
  });

  it('waits for the turn to end after an Anton cancel whose answer was lost', async () => {
    const h = harness([anton]);
    h.cancel.mockRejectedValueOnce(new Error('no response'));
    await h.stops.stopNow('conversation-7', false);
    expect(h.outcomes()).toEqual(['authorized', 'awaiting_confirmation']);
  });

  it.each([
    ['run', { engine_turn_id: null }],
    ['conversation', { harness_session_id: null }],
  ] as const)('sends no Anton cancel when the claimed %s is unknown', async (_name, missing) => {
    const h = harness([{ ...anton, ...missing }]);
    await h.stops.stopNow('conversation-7', false);
    expect(h.outcomes()).toEqual(['unconfirmed']);
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("takes Stop all's batch with an Anton command beside a Claude Code one, and stops both", async () => {
    const h = harness([cmd, anton]);
    h.cancel.mockResolvedValueOnce(Response.json({ cancelled: true, conversation_id: 'conversation-7' }));
    await expect(h.stops.stopAllNow()).resolves.toBe(true);
    expect(h.calls.filter(c => c.path === '/api/v1/responses/cancel').map(c => c.body))
      .toEqual([{ conversation_id: 'conversation-7', expected_run_id: anton.engine_turn_id }]);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    expect(h.calls.filter(c => c.path === STOP_OBSERVATION_PATH).map(c => [c.body.session_id, c.body.outcome])).toEqual(expect.arrayContaining([
      [id, 'dispatched'], ['conversation-7', 'awaiting_confirmation'],
    ]));
  });

  it('refuses a force command for Anton, which has no Force stop', async () => {
    const h = harness([{ ...anton, force: true }]);
    await expect(h.stops.stopNow('conversation-7', true)).resolves.toBe(false);
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual([]);
  });

  it('never types into a different harness or accepts a force command from a bulk stop', async () => {
    const h = harness([{ ...cmd, force: true }]);
    await expect(h.stops.stopAllNow()).resolves.toBe(false);
    h.commands.push(cmd); h.terminal.harness = 'codex_tab';
    await h.stops.stopNow(id, false);
    expect(h.outcomes()).toEqual(['unconfirmed']);
    expect(h.writeKey).not.toHaveBeenCalled();
  });
});

describe('Stop types the wrap-up text once after the running turn ends', () => {
  it('posts a wrap-up for one agent and for every agent, with neither force nor interrupt_pending', async () => {
    const h = harness([]);
    await h.stops.stop(id);
    await h.stops.stopAll();
    expect(h.calls.map(c => [c.path, c.body])).toEqual([
      [STOP_NOW_PATH, { session_id: id, how: 'wrap_up', force: false, interrupt_pending: false }],
      [STOP_ALL_NOW_PATH, { how: 'wrap_up' }],
    ]);
    expect(h.calls[1].init).toMatchObject({ headers: { 'Content-Type': 'application/json' } });
  });

  it("hands the command's prompt context to the typing, so a dialog answered in the tab or a sent prompt reads as no draft", async () => {
    const prompt = { at: '2026-12-05T00:00:01Z', digest: 'a'.repeat(64), queued: false, drained_at: null };
    const h = harness([{ ...wrapUp, asked_since_prompt: true, recent_prompts: [prompt] }]);
    h.read('idle');
    await expect(h.stops.ready()).resolves.toBe(true);
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, {
      askedSincePrompt: true, recentPrompts: [{ at: new Date(prompt.at), digest: prompt.digest, queued: false, drainedAt: null }],
      listedIdle: true,
    }]]);
  });

  it.each([
    ['no asked_since_prompt', { asked_since_prompt: undefined }],
    ['a recent prompt with no digest', { recent_prompts: [{ at: '2026-12-05T00:00:01Z', queued: false, drained_at: null }] }],
  ])('takes no command with %s', async (_name, change) => {
    const h = harness([{ ...wrapUp, ...change } as unknown as typeof wrapUp]);
    h.read('idle');
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
  });

  it('Replace delivers only the named coordinator’s wrap-up and Cancel cannot type anything', async () => {
    const action = { project_id: 'project', session_id: id, ask_id: 'ask-1', action: 'replace' as const };
    const h = harness([wrapUp]);
    h.read('idle');
    expect(await h.stops.coordinatorLifecycle(action)).toBe(true);
    expect(h.typePrompt).toHaveBeenCalledExactlyOnceWith(WRAP_UP_TEXT, NO_PROMPT);
    expect(h.calls[0]).toMatchObject({ path: '/api/v1/factory/coordinator/lifecycle', body: action });
    for (const change of [{ session_id: 'someone-else' }, { action: 'cancel' as const }]) {
      const other = harness([wrapUp]);
      other.read('idle');
      expect(await other.stops.coordinatorLifecycle({ ...action, ...change })).toBe(false);
      expect(other.typePrompt).not.toHaveBeenCalled();
    }
  });
  it('types the text into an idle Claude Code agent from a ready poll, reports its delivery and watches nothing', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    await expect(h.stops.ready()).resolves.toBe(true);
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, NO_PROMPT]]);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
    expect(h.calls.at(-1)?.body).toEqual({ session_id: id, attempt_id: 'attempt-1', outcome: 'dispatched', at: TYPED_AT });
    expect(h.claudeRow.mock.calls).toEqual([[id, true], [id, true]]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
    expect(h.writeKey).not.toHaveBeenCalled();
  });

  it('types nothing more when a later ready poll hands over the same attempt', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    await h.stops.ready();
    h.commands.push(wrapUp);
    await h.stops.ready();
    expect(h.typePrompt).toHaveBeenCalledOnce();
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
  });

  it('types nothing more when two ready polls hand over the same attempt at once', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    /* The first poll takes the batch as it starts, so the second gets the attempt again. */
    const first = h.stops.ready();
    h.commands.push(wrapUp);
    await Promise.all([first, h.stops.ready()]);
    expect(h.typePrompt).toHaveBeenCalledOnce();
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
  });

  it.each([
    ['busy', 'unconfirmed'], ['dialog', 'dialog'], ['missing', 'no_row'], ['another turn', 'unconfirmed'],
  ] as const)('types nothing into a %s Claude row and reports it as %s', async (row, outcome) => {
    const h = harness([wrapUp]);
    if (row === 'busy') h.read('busy');
    if (row === 'dialog') h.read('idle', 'permission');
    if (row === 'missing') h.failRead();
    if (row === 'another turn') h.read('idle', null, 2);
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual([outcome]);
    expect(h.calls.at(-1)?.body).not.toHaveProperty('reason');
  });

  it('types nothing when the store changes during the read after the grant', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    const row = h.claudeRow.getMockImplementation()!;
    h.claudeRow.mockImplementationOnce(row).mockImplementationOnce((...args) => { h.changeStore(); return row(...args); });
    await h.stops.ready();
    expect(h.claudeRow).toHaveBeenCalledTimes(2);
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['authorized']);
  });

  it('types nothing with no terminal for the agent and reports it as no_row', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    h.loseTerminal();
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['no_row']);
  });

  /* An agent restored after a quit has had no turn since, so the sidecar's
     command and the agent list's row both carry no turn number. */
  const restored = { ...wrapUp, turn_index: null };

  it('types the text into a restored agent that has had no turn since, on its conversation alone', async () => {
    const h = harness([restored]);
    h.read('idle', null, null);
    await expect(h.stops.ready()).resolves.toBe(true);
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, NO_PROMPT]]);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
    expect(h.claudeRow.mock.calls).toEqual([[id, true], [id, true]]);
  });

  it('Replace on a restored coordinator that has had no turn since types its wrap-up', async () => {
    const h = harness([restored]);
    h.read('idle', null, null);
    expect(await h.stops.coordinatorLifecycle({ project_id: 'project', session_id: id, ask_id: 'ask-1', action: 'replace' })).toBe(true);
    expect(h.typePrompt).toHaveBeenCalledExactlyOnceWith(WRAP_UP_TEXT, NO_PROMPT);
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
  });

  it.each([
    ['the row has a turn since', 2, 'conversation', 'conversation'],
    ['the row is another conversation', null, 'another', 'conversation'],
    ['neither names a conversation', null, null, null],
  ] as const)('types nothing for a command with no turn when %s', async (_case, turnIndex, rowConversation, commandConversation) => {
    const h = harness([{ ...restored, harness_session_id: commandConversation }]);
    h.read('idle', null, turnIndex, rowConversation);
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['unconfirmed']);
  });

  it('types nothing for a command that names a turn when the row carries none', async () => {
    const h = harness([wrapUp]);
    h.read('idle', null, null);
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['unconfirmed']);
  });

  it.each([['busy', 'unconfirmed'], ['dialog', 'dialog']] as const)(
    'types nothing into a restored agent whose row reads %s', async (row, outcome) => {
      const h = harness([restored]);
      h.read(row === 'busy' ? 'busy' : 'idle', row === 'dialog' ? 'dialog' : null, null);
      await h.stops.ready();
      expect(h.typePrompt).not.toHaveBeenCalled();
      expect(h.outcomes()).toEqual([outcome]);
    });

  it('Stop now writes no key for a command that names no turn', async () => {
    const h = harness([{ ...restored, how: 'now' }]);
    h.read('busy', null, null);
    await h.stops.ready();
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['unconfirmed']);
  });

  it('types nothing when a turn starts between the grant and the final read', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    h.observe.mockImplementationOnce(async () => { h.read('busy'); return new Response(null, { status: 204 }); });
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['authorized', 'unconfirmed']);
  });

  it('types once and never again after a lost receipt, reporting no delivery', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    h.typePrompt.mockResolvedValue({ kind: 'entered', writtenAt: null });
    await h.stops.ready();
    h.commands.push(wrapUp);
    await h.stops.ready();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.typePrompt).toHaveBeenCalledOnce();
    expect(h.outcomes()).toEqual(['authorized']);
  });

  it('reports a typing that wrote nothing as unconfirmed, with no reason', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    h.typePrompt.mockResolvedValue(STOP_PROMPT_NOT_TYPED);
    await h.stops.ready();
    expect(h.typePrompt).toHaveBeenCalledOnce();
    expect(h.outcomes()).toEqual(['authorized', 'unconfirmed']);
    expect(h.calls.at(-1)?.body).toEqual({ session_id: id, attempt_id: 'attempt-1', outcome: 'unconfirmed', at: expect.any(String) });
  });

  /* The sidecar hands a refused attempt over again once it may type. */
  it('types an attempt the sidecar hands over again after a typing that wrote nothing', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    h.typePrompt.mockResolvedValueOnce(STOP_PROMPT_NOT_TYPED);
    await h.stops.ready();
    h.commands.push(wrapUp);
    await h.stops.ready();
    h.commands.push(wrapUp);
    await h.stops.ready();
    /* The first typing wrote nothing, so the text went in once. */
    expect(h.typePrompt).toHaveBeenCalledTimes(2);
    expect(h.outcomes()).toEqual(['authorized', 'unconfirmed', 'authorized', 'dispatched']);
  });

  it("reports the user's draft in the box as the reason a typing wrote nothing", async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    h.typePrompt.mockResolvedValueOnce(DRAFT);
    await h.stops.ready();
    expect(h.calls.at(-1)?.body).toEqual({
      session_id: id, attempt_id: 'attempt-1', outcome: 'unconfirmed', at: expect.any(String), reason: 'draft',
    });
    h.commands.push(wrapUp);
    await h.stops.ready();
    expect(h.outcomes()).toEqual(['authorized', 'unconfirmed', 'authorized', 'dispatched']);
  });

  it('reports a typing that left its text in the box unsent as typed_not_sent, and never types that attempt again', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    h.typePrompt.mockResolvedValueOnce(TYPED_NOT_SENT);
    await h.stops.ready();
    h.commands.push(wrapUp);
    await h.stops.ready();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.typePrompt).toHaveBeenCalledOnce();
    expect(h.outcomes()).toEqual(['authorized', 'typed_not_sent']);
    expect(h.calls.find(c => c.body.outcome === 'typed_not_sent')?.body)
      .toEqual({ session_id: id, attempt_id: 'attempt-1', outcome: 'typed_not_sent', at: expect.any(String) });
  });

  it('forgets the attempts it typed once the store it typed them for closes', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    h.typePrompt.mockResolvedValueOnce(TYPED_NOT_SENT);
    await h.stops.ready();
    h.stops.clear();
    h.commands.push(wrapUp);
    await h.stops.ready();
    expect(h.typePrompt).toHaveBeenCalledTimes(2);
  });

  /* A tray send to the same terminal types in the same turn (tray-send.ts's TypingTurns). */
  it('waits for a typing that holds the terminal, then types', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    let release!: () => void;
    const send = h.typingTurns.take(id, { afterEnter: false, entered: false }, () => new Promise<void>(done => { release = done; }));
    const ready = h.stops.ready();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual([]);
    release();
    await Promise.all([send, ready]);
    expect(h.typePrompt).toHaveBeenCalledOnce();
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
  });

  /* The send queue joins a held send only once the terminal's typing in flight is done (tray-send.ts's joinInTurn). */
  it('holds the terminal as its current typing while a wrap-up types, until the wrap-up reports', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    expect(h.typingTurns.current(id)).toBeUndefined();
    let enter!: () => void;
    h.typePrompt.mockImplementationOnce(() => new Promise(done => { enter = () => done(ENTERED); }));
    const ready = h.stops.ready();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.typePrompt).toHaveBeenCalledOnce();
    const current = h.typingTurns.current(id);
    expect(current).toBeDefined();
    let done = false;
    void current!.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toBe(false);
    enter();
    await ready;
    expect(await current).toBe(true);
    expect(h.typingTurns.current(id)).toBeUndefined();
  });

  it('types nothing after a typing it waited behind pressed Enter, and a typing after it waits for its report', async () => {
    const h = harness([wrapUp]);
    h.read('idle');
    let release!: () => void;
    const sendSlot: TurnSlot = { afterEnter: false, entered: false };
    const send = h.typingTurns.take(id, sendSlot, () => new Promise<void>(done => { release = done; }));
    const ready = h.stops.ready();
    await vi.advanceTimersByTimeAsync(0);
    sendSlot.entered = true;
    release();
    await Promise.all([send, ready]);
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['unconfirmed']);

    h.commands.push(wrapUp);
    const later: TurnSlot = { afterEnter: false, entered: false };
    let next: Promise<unknown[]> | undefined;
    h.typePrompt.mockImplementationOnce(async () => {
      next = h.typingTurns.take(id, later, async () => h.outcomes());
      return ENTERED;
    });
    await h.stops.ready();
    expect(await next).toEqual(['unconfirmed', 'authorized', 'dispatched']);
    expect(later.afterEnter).toBe(true);
  });

  it('types nothing for an engine wrap-up, which the sidecar queues itself', async () => {
    const h = harness([{ ...wrapUp, harness: 'codex_engine', engine_turn_id: 'turn-1' }]);
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.claudeRow).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['unconfirmed']);
  });

  /* The sidecar sends an Anton agent's wrap-up into its chat and strips the
     command (cowork-server's deliver_anton_wrap_ups, in
     cowork/factory/anton_wrap_up.py), so one that came anyway reports while
     a tray send holds the terminal's typing turn. */
  it('types nothing for an Anton wrap-up the sidecar should have kept, takes no typing turn, and cancels no run', async () => {
    const h = harness([{ ...wrapUp, harness: 'anton', harness_session_id: 'conversation', engine_turn_id: 'run-1' }]);
    let release!: () => void;
    const send = h.typingTurns.take(id, { afterEnter: false, entered: false }, () => new Promise<void>(done => { release = done; }));
    const ready = h.stops.ready();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.outcomes()).toEqual(['unconfirmed']);
    release();
    await Promise.all([send, ready]);
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.claudeRow).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['unconfirmed']);
  });

  it('types once into a Codex tab without reading the agent list', async () => {
    const h = harness([{ ...wrapUp, harness: 'codex_tab' }]);
    h.terminal.harness = 'codex_tab';
    await h.stops.ready();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, { ...NO_PROMPT, listedIdle: false, screenIdle: true }]]);
    expect(h.claudeRow).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['authorized', 'dispatched']);
  });

  it('types nothing into a terminal that runs another harness', async () => {
    const h = harness([{ ...wrapUp, harness: 'codex_tab' }]);
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual(['unconfirmed']);
  });

  it("refuses a Stop reply that holds a Stop now command, and a Stop now reply that holds a wrap-up", async () => {
    const h = harness([cmd]);
    await expect(h.stops.stop(id)).resolves.toBe(false);
    h.read('idle');
    h.commands.push(wrapUp);
    await expect(h.stops.stopNow(id, false)).resolves.toBe(false);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual([]);
  });

  it("refuses a wrap-up reply with a forced command, another session's command, or a forced wrap-up", async () => {
    const h = harness([{ ...cmd, force: true }]);
    await expect(h.stops.stop(id)).resolves.toBe(false);
    h.commands.push({ ...wrapUp, session_id: 'other' });
    await expect(h.stops.stop(id)).resolves.toBe(false);
    h.commands.push({ ...cmd, force: true });
    await expect(h.stops.stopAll()).resolves.toBe(false);
    h.commands.push({ ...wrapUp, force: true });
    await expect(h.stops.ready()).resolves.toBe(false);
    const unknownHow = { ...wrapUp, how: 'later' };
    h.commands.push(unknownHow);
    await expect(h.stops.ready()).resolves.toBe(false);
    const noHow: Partial<typeof wrapUp> = { ...wrapUp };
    delete noHow.how;
    h.commands.push(noHow as typeof wrapUp);
    await expect(h.stops.ready()).resolves.toBe(false);
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual([]);
  });
});

describe("a Pause's two steps", () => {
  const CONFLICT = () => new Response(null, { status: 409 });
  const ACCEPTED = () => new Response(null, { status: 204 });
  const STOPPED = [['authorized', 'interrupt'], ['dispatched', 'interrupt']];
  const NOTED = [['authorized', 'note'], ['dispatched', 'note']];
  const AFTER_KEY: StopPromptContext = { ...NO_PROMPT, screenIdle: true, screenOverKeys: true, ownTexts: OWN_TEXTS };

  it.each(['idle', 'busy'] as const)("sends one Esc with its step on each receipt, then reports nothing more while the agent reads %s", async (status) => {
    const h = harness([stopTurn]);
    await h.stops.stop(id);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    expect(h.receipts()).toEqual(STOPPED);
    const reads = h.claudeRow.mock.calls.length;
    for (let tick = 0; tick < 6; tick++) {
      h.read(status);
      await vi.advanceTimersByTimeAsync(5_000);
    }
    /* No watch reads the agent list, so no `stopped` and no `force_offered`. */
    expect(h.claudeRow).toHaveBeenCalledTimes(reads);
    expect(h.receipts()).toEqual(STOPPED);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    expect(h.typePrompt).not.toHaveBeenCalled();
  });

  it('asks for the note once the turn ended, after its own Esc had time to show, and outside the typing turn until then', async () => {
    const h = harness([stopTurn]);
    h.setPending(true);
    await h.stops.stop(id);
    h.read('idle');
    let shown!: () => void;
    h.waitOutLastKey.mockImplementationOnce(() => new Promise(done => { shown = done; }));
    h.commands.push(note);
    await vi.advanceTimersByTimeAsync(5_000);
    const wanted = h.waitOutLastKey.mock.calls[0][0];
    expect(wanted()).toBe(true);
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.typingTurns.current(id)).toBeUndefined();
    expect(h.receipts()).toEqual(STOPPED);
    shown();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, AFTER_KEY]]);
    expect(h.receipts()).toEqual([...STOPPED, ...NOTED]);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    h.changeStore();
    expect(wanted()).toBe(false);
  });

  it('types a note with no Esc of its own before it as every other wrap-up types, with no wait and nothing the screen answers for', async () => {
    const h = harness([note]);
    h.read('idle');
    await h.stops.stop(id);
    expect(h.waitOutLastKey).not.toHaveBeenCalled();
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, NO_PROMPT]]);
    expect(h.receipts()).toEqual(NOTED);
    expect(h.writeKey).not.toHaveBeenCalled();
  });

  it("forgets its own Esc once the store it sent it for closes", async () => {
    const h = harness([stopTurn]);
    await h.stops.stop(id);
    h.stops.clear();
    h.read('idle');
    h.commands.push(note);
    await h.stops.ready();
    expect(h.waitOutLastKey).not.toHaveBeenCalled();
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, NO_PROMPT]]);
  });

  /* The Interrupt hook reaches the sidecar 37 to 156 ms after the Esc, often
     before the key's receipt, which the sidecar then refuses. */
  it('asks the ready path at once when the turn ended before the receipt of its Esc, and types the note', async () => {
    const h = harness([stopTurn]);
    h.observe.mockImplementationOnce(async () => ACCEPTED()).mockImplementationOnce(async () => {
      h.read('idle');
      h.commands.push(note);
      return CONFLICT();
    });
    await h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.polls()).toBe(1);
    expect(h.receipts()).toEqual([...STOPPED, ...NOTED]);
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, AFTER_KEY]]);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('sends one Esc into a Codex tab, and types the note after it', async () => {
    const h = harness([{ ...stopTurn, harness: 'codex_tab' }]);
    h.terminal.harness = 'codex_tab';
    await h.stops.stop(id);
    h.commands.push({ ...note, harness: 'codex_tab' });
    await h.stops.ready();
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, { ...AFTER_KEY, listedIdle: false }]]);
    expect(h.receipts()).toEqual([...STOPPED, ...NOTED]);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  /* A Codex tab after its Pause's Esc, with its note given out. */
  async function codexNote(): Promise<ReturnType<typeof harness>> {
    const h = harness([{ ...stopTurn, harness: 'codex_tab' }]);
    h.terminal.harness = 'codex_tab';
    await h.stops.stop(id);
    h.commands.push({ ...note, harness: 'codex_tab' });
    return h;
  }

  it("ends what a Codex tab's stopped turn left running before it types the note", async () => {
    const h = await codexNote();
    await h.stops.ready();
    expect(h.endCommands).toHaveBeenCalledOnce();
    expect(h.endCommands.mock.invocationCallOrder[0]).toBeGreaterThan(h.writeKey.mock.invocationCallOrder[0]);
    expect(h.endCommands.mock.invocationCallOrder[0]).toBeLessThan(h.typePrompt.mock.invocationCallOrder[0]);
  });

  /* The running command has to end within 5 seconds of the click, which is as long as the wait for a key's echo. */
  it("ends a Codex tab's commands at once after the Esc, with no wait for the key to show", async () => {
    const h = await codexNote();
    h.waitOutLastKey.mockImplementation(() => new Promise(resolve => { setTimeout(resolve, KEY_ECHO_MS); }));
    void h.stops.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.endCommands).toHaveBeenCalledOnce();
    expect(h.typePrompt).toHaveBeenCalledOnce();
  });

  it('says that the terminal is gone when a Pause finds none for its key, and a Stop only that it went unconfirmed', async () => {
    const pause = harness([{ ...stopTurn, harness: 'codex_tab' }]);
    pause.loseTerminal();
    await pause.stops.stop(id);
    expect(pause.outcomes()).toEqual(['no_row']);
    const stop = harness([{ ...cmd, harness: 'codex_tab' }]);
    stop.loseTerminal();
    await stop.stops.stopNow(id, false);
    expect(stop.outcomes()).toEqual(['unconfirmed']);
  });

  it.each<[string, StopPromptResult, { reason?: string }]>([
    ["the user's text holds the composer", DRAFT, { reason: 'draft' }],
    ['the command sits there with no Enter', TYPED_NOT_SENT, {}],
    ['the command still sits there from the last try', OWN_COMMAND, {}],
    ['something else holds the keys', STOP_PROMPT_NOT_TYPED, {}],
  ])('types no note while %s, and tries the command again with the next one', async (_name, held, reason) => {
    const h = await codexNote();
    h.endCommands.mockResolvedValueOnce(held);
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
    const last = h.calls.filter(c => c.path === STOP_OBSERVATION_PATH).at(-1)?.body;
    expect(last).toMatchObject({ outcome: 'unconfirmed', step: 'note', ...reason });
    expect(last?.reason).toBe(reason.reason);
    h.commands.push({ ...note, harness: 'codex_tab' });
    await h.stops.ready();
    expect(h.endCommands).toHaveBeenCalledTimes(2);
    expect(h.typePrompt).toHaveBeenCalledOnce();
  });

  it('names no draft when the note itself finds the command still in the composer', async () => {
    const h = await codexNote();
    h.typePrompt.mockResolvedValueOnce(OWN_COMMAND);
    await h.stops.ready();
    expect(h.receipts().at(-1)).toEqual(['unconfirmed', 'note']);
    expect(h.calls.at(-1)?.body).not.toHaveProperty('reason');
  });

  /* A refused Esc stopped no turn, so what the agent runs in the background stays. */
  it.each<[string, readonly (false | 'unknown' | true)[], number]>([
    ['leaves the commands running after an Esc the terminal refused', [false], 0],
    ['ends the commands after an Esc whose receipt never came', ['unknown'], 1],
    ['ends the commands after a refused second Esc, since the first one went', [true, false], 1],
    ['ends the commands after a second Esc that went, when the first was refused', [false, true], 1],
  ])('%s, and types the note in a Codex tab', async (_name, answers, ended) => {
    const h = harness([]);
    h.terminal.harness = 'codex_tab';
    for (const answer of answers) {
      h.writeKey.mockReturnValueOnce(answer === 'unknown' ? Promise.resolve(answer) : answer);
      h.commands.push({ ...stopTurn, harness: 'codex_tab' });
      await h.stops.ready();
    }
    h.commands.push({ ...note, harness: 'codex_tab' });
    await h.stops.ready();
    expect(h.endCommands).toHaveBeenCalledTimes(ended);
    expect(h.typePrompt).toHaveBeenCalledOnce();
  });

  /* The Interrupt hook can bring the note before the key's receipt. */
  it('ends the commands for a note that comes while the Esc is still on its way', async () => {
    const h = harness([{ ...stopTurn, harness: 'codex_tab' }]);
    h.terminal.harness = 'codex_tab';
    let written!: (receipt: StopKeyReceipt) => void;
    h.writeKey.mockReturnValueOnce(new Promise(done => { written = done; }));
    const pausing = h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(0);
    h.commands.push({ ...note, harness: 'codex_tab' });
    await h.stops.ready();
    expect(h.endCommands).toHaveBeenCalledOnce();
    written({ writtenAt: TYPED_AT });
    await pausing;
  });

  it("sends no Esc for a Pause into a Codex tab whose screen reads idle, and a Stop's Esc as before", async () => {
    const h = harness([{ ...stopTurn, harness: 'codex_tab' }]);
    h.terminal.harness = 'codex_tab';
    const screen = { ...inputScreen('', 80), status: { state: 'done', kind: null } } as const;
    h.stopTurn.mockImplementation(() => stopTurnForNote({
      harness: 'codex_tab', screen: async () => ({ kind: 'read', screen }), inputMark: () => 0, typedSince: () => false, writeKey: h.writeKey,
    }, { now: () => Date.now(), sleep: async () => undefined }));
    await h.stops.stop(id);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.receipts()).toEqual([['authorized', 'interrupt'], ['unconfirmed', 'interrupt']]);
    h.commands.push({ ...note, harness: 'codex_tab' });
    await h.stops.ready();
    expect(h.endCommands).not.toHaveBeenCalled();
    expect(h.typePrompt).toHaveBeenCalledOnce();
    h.commands.push({ ...cmd, attempt_id: 'attempt-2', harness: 'codex_tab' });
    await h.stops.stopNow(id, false);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('sends the command once, also when the note itself has to be typed again', async () => {
    const h = await codexNote();
    h.typePrompt.mockResolvedValueOnce(STOP_PROMPT_NOT_TYPED);
    await h.stops.ready();
    h.commands.push({ ...note, harness: 'codex_tab' });
    await h.stops.ready();
    expect(h.endCommands).toHaveBeenCalledOnce();
    expect(h.typePrompt).toHaveBeenCalledTimes(2);
  });

  it('types no note once the store it was for closed during the command', async () => {
    const h = await codexNote();
    h.endCommands.mockImplementationOnce(async () => { h.changeStore(); return ENTERED; });
    await h.stops.ready();
    expect(h.typePrompt).not.toHaveBeenCalled();
  });

  /* A Codex agent whose turn ended by itself keeps what it runs in the background, such as a dev server. */
  it.each([
    ['a Codex tab whose turn no key of a Pause stopped', 'codex_tab', note],
    ['a Claude Code tab, whose Esc ends its commands', 'claude_code', stopTurn],
  ] as const)('ends no commands in %s', async (_name, kind, first) => {
    const h = harness([{ ...first, harness: kind }]);
    h.terminal.harness = kind;
    await h.stops.stop(id);
    h.read('idle');
    if (first === stopTurn) { h.commands.push({ ...note, harness: kind }); await h.stops.ready(); }
    expect(h.typePrompt).toHaveBeenCalledOnce();
    expect(h.endCommands).not.toHaveBeenCalled();
  });

  it('asks the ready path at once when a Codex tab ended its turn before the receipt of its Esc', async () => {
    const h = harness([{ ...stopTurn, harness: 'codex_tab' }]);
    h.terminal.harness = 'codex_tab';
    h.observe.mockImplementationOnce(async () => ACCEPTED()).mockImplementationOnce(async () => CONFLICT());
    await h.stops.stop(id);
    expect(h.polls()).toBe(1);
  });

  it.each([
    ['Code mode', { harness: 'codex_engine', engine_turn_id: 'turn-1' }, '/api/v1/coding/sessions/build-1/cancel', { expected_turn_id: 'turn-1' }],
    ['Anton', { harness: 'anton', engine_turn_id: 'run-1' }, '/api/v1/responses/cancel', { conversation_id: 'conversation', expected_run_id: 'run-1' }],
  ])("cancels the running turn of a %s agent by its id, and asks the ready path at once only when the turn ended first", async (_name, engine, path, body) => {
    for (const stale of [false, true]) {
      const h = harness([{ ...stopTurn, ...engine }]);
      h.observe.mockImplementationOnce(async () => ACCEPTED()).mockImplementationOnce(async () => (stale ? CONFLICT() : ACCEPTED()));
      await h.stops.stop(id);
      expect(h.calls.filter(c => c.path === path).map(c => c.body)).toEqual([body]);
      expect(h.receipts()).toEqual([['authorized', 'interrupt'], ['awaiting_confirmation', 'interrupt']]);
      expect(h.polls()).toBe(stale ? 1 : 0);
      expect(h.writeKey).not.toHaveBeenCalled();
      expect(h.typePrompt).not.toHaveBeenCalled();
    }
  });

  /* A Stop's late receipt from an engine asks nothing, as before. */
  it.each([{ harness: 'codex_engine', engine_turn_id: 'turn-1' }, { harness: 'anton', engine_turn_id: 'run-1' }])(
    "asks nothing after a Stop's late receipt from $harness, and names no step", async (engine) => {
      const h = harness([{ ...cmd, ...engine }]);
      h.observe.mockImplementationOnce(async () => ACCEPTED()).mockImplementationOnce(async () => CONFLICT());
      await h.stops.stopNow(id, false);
      expect(h.receipts()).toEqual([['authorized', undefined], ['awaiting_confirmation', undefined]]);
      expect(h.polls()).toBe(0);
    });

  it('sends no Esc to a turn that ended before the key, and says so with its step', async () => {
    const before = harness([stopTurn]);
    before.read('idle');
    await before.stops.stop(id);
    expect(before.receipts()).toEqual([['unconfirmed', 'interrupt']]);
    const between = harness([stopTurn]);
    between.observe.mockImplementationOnce(async () => { between.read('idle'); return ACCEPTED(); });
    await between.stops.stop(id);
    expect(between.receipts()).toEqual([['authorized', 'interrupt'], ['unconfirmed', 'interrupt']]);
    for (const h of [before, between]) expect(h.writeKey).not.toHaveBeenCalled();
  });

  it.each([['dialog', 'dialog'], ['missing', 'no_row']] as const)('sends no Esc over a %s row, and names the step', async (condition, outcome) => {
    const h = harness([stopTurn]);
    if (condition === 'dialog') h.read('busy', 'permission');
    else h.failRead();
    await h.stops.stop(id);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.receipts()).toEqual([[outcome, 'interrupt']]);
  });

  /* A message the agent had queued opens a new turn as the Esc ends the first one. */
  it('sends one more Esc for the turn a queued message opened, then types the note once', async () => {
    const h = harness([stopTurn]);
    await h.stops.stop(id);
    h.read('busy', null, 2);
    h.commands.push({ ...stopTurn, turn_index: 2 });
    await h.stops.ready();
    expect(h.writeKey.mock.calls).toEqual([['escape'], ['escape']]);
    h.read('idle', null, 2);
    h.commands.push({ ...note, turn_index: 2 });
    await h.stops.ready();
    expect(h.receipts()).toEqual([...STOPPED, ...STOPPED, ...NOTED]);
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, AFTER_KEY]]);
  });

  it('reports nothing for an Esc whose receipt never came, sends no other, and types the note once the turn ended', async () => {
    const h = harness([stopTurn]);
    h.writeKey.mockResolvedValueOnce('unknown');
    await h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(h.receipts()).toEqual([['authorized', 'interrupt']]);
    h.read('idle');
    h.commands.push(note);
    await h.stops.ready();
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, AFTER_KEY]]);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  it('reports an Esc the terminal refused as unconfirmed, and still types the note over it', async () => {
    const h = harness([stopTurn]);
    h.writeKey.mockReturnValueOnce(false);
    await h.stops.stop(id);
    expect(h.receipts()).toEqual([['authorized', 'interrupt'], ['unconfirmed', 'interrupt']]);
    h.read('idle');
    h.commands.push(note);
    await h.stops.ready();
    expect(h.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, AFTER_KEY]]);
  });

  it('keeps the step on a receipt it sends again', async () => {
    const h = harness([stopTurn]);
    h.observe.mockImplementationOnce(async () => ACCEPTED()).mockImplementationOnce(async () => new Response(null, { status: 503 }));
    await h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.receipts()).toEqual([...STOPPED, ['dispatched', 'interrupt']]);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
  });

  /* The sidecar gives a Stop its own attempt while the Pause's isn't authorized yet, and refuses the Pause's grant. */
  it('sends one Esc when a Stop comes before the Pause is authorized', async () => {
    const h = harness([stopTurn]);
    let answer!: (response: Response) => void;
    h.observe.mockImplementationOnce(() => new Promise(done => { answer = done; }));
    const pausing = h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.receipts()).toEqual([['authorized', 'interrupt']]);
    h.commands.push({ ...cmd, attempt_id: 'attempt-2' });
    await h.stops.stopNow(id, false);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    answer(CONFLICT());
    await pausing;
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    expect(h.calls.filter(c => c.path === STOP_OBSERVATION_PATH).map(c => [c.body.attempt_id, c.body.outcome, c.body.step])).toEqual([
      ['attempt-1', 'authorized', 'interrupt'], ['attempt-2', 'authorized', undefined], ['attempt-2', 'dispatched', undefined],
    ]);
  });

  /* After that, the Stop takes the Pause's attempt over, so its reply holds no command, and the next poll its watch. */
  it("sends one Esc when a Stop comes while the Pause's key is on its way, and confirms the stop from the Stop's watch", async () => {
    const h = harness([stopTurn]);
    let written!: (receipt: StopKeyReceipt) => void;
    h.writeKey.mockReturnValueOnce(new Promise(done => { written = done; }));
    const pausing = h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    h.setPending(true);
    await expect(h.stops.stopNow(id, false)).resolves.toBe(true);
    const sentAt = new Date().toISOString();
    written({ writtenAt: sentAt });
    await pausing;
    expect(h.receipts()).toEqual(STOPPED);
    h.watches.push({ ...cmd, sent_at: sentAt, force_offered: false });
    await vi.advanceTimersByTimeAsync(5_000);
    h.read('idle');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.receipts()).toEqual([...STOPPED, ['stopped', undefined]]);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    expect(h.typePrompt).not.toHaveBeenCalled();
  });

  /* The Stop's own reply said nothing is pending, so only the key's receipt starts the poll that brings the watch. */
  it("fetches the Stop's watch after the key's receipt when the sidecar's last answer left nothing to poll for", async () => {
    const h = harness([stopTurn]);
    let written!: (receipt: StopKeyReceipt) => void;
    h.writeKey.mockReturnValueOnce(new Promise(done => { written = done; }));
    const pausing = h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(0);
    await h.stops.stopNow(id, false);
    const sentAt = new Date().toISOString();
    written({ writtenAt: sentAt });
    await pausing;
    h.watches.push({ ...cmd, sent_at: sentAt, force_offered: false });
    await vi.advanceTimersByTimeAsync(5_000);
    h.read('idle');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.receipts()).toEqual([...STOPPED, ['stopped', undefined]]);
  });

  /* The sidecar refuses it for a Pause, and moves a Stop that took the key over to "Codex hasn't confirmed". */
  it("says 10 seconds after a Codex tab's key that Codex hasn't confirmed it, for a Stop that took the key over", async () => {
    const h = harness([{ ...stopTurn, harness: 'codex_tab' }]);
    h.terminal.harness = 'codex_tab';
    await h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(h.receipts()).toEqual(STOPPED);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.receipts()).toEqual([...STOPPED, ['awaiting_confirmation', 'interrupt']]);
  });

  /* A message's turn took the first note back, and its end gave the note out again. */
  it('types a note given out again while the first one still waits for the Esc to show', async () => {
    const h = harness([stopTurn]);
    await h.stops.stop(id);
    h.read('idle');
    let shown!: () => void;
    h.waitOutLastKey.mockImplementationOnce(() => new Promise(done => { shown = done; }));
    h.commands.push(note);
    void h.stops.ready();
    await vi.advanceTimersByTimeAsync(0);
    h.commands.push(note);
    void h.stops.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.typePrompt).not.toHaveBeenCalled();
    h.observe.mockImplementationOnce(async () => CONFLICT());
    shown();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.receipts().slice(2)).toEqual([['authorized', 'note'], ...NOTED]);
    expect(h.typePrompt).toHaveBeenCalledOnce();
  });

  it("sends no reason when the prompt isn't clear for a cause other than text in the box", async () => {
    const h = harness([note]);
    h.read('idle');
    h.typePrompt.mockResolvedValueOnce(UNCLEAR);
    await h.stops.ready();
    expect(h.calls.at(-1)?.body).toEqual({
      session_id: id, attempt_id: 'attempt-1', step: 'note', outcome: 'unconfirmed', at: expect.any(String),
    });
  });

  it.each([
    ['a step on a Stop', { ...cmd, step: 'interrupt' }],
    ["a note's step on a Stop", { ...cmd, step: 'note' }],
    ['a step it does not know', { ...wrapUp, step: 'later' }],
    ['a step that is no text', { ...wrapUp, step: 1 as unknown as string }],
    ['a forced key for a Pause', { ...stopTurn, force: true }],
  ])('refuses a reply that holds %s', async (_name, command) => {
    const h = harness([command]);
    await expect(h.stops.ready()).resolves.toBe(false);
    expect(h.writeKey).not.toHaveBeenCalled();
    expect(h.typePrompt).not.toHaveBeenCalled();
    expect(h.receipts()).toEqual([]);
  });

  it("reads a command whose step is null as one that names none: a Stop's key, and a wrap-up's note", async () => {
    const stop = harness([{ ...cmd, step: null } as typeof cmd]);
    await stop.stops.ready();
    expect(stop.writeKey.mock.calls).toEqual([['escape']]);
    expect(stop.receipts()).toEqual([['authorized', undefined], ['dispatched', undefined]]);
    const pause = harness([{ ...wrapUp, step: null } as typeof cmd]);
    pause.read('idle');
    await pause.stops.ready();
    expect(pause.typePrompt.mock.calls).toEqual([[WRAP_UP_TEXT, NO_PROMPT]]);
    expect(pause.receipts()).toEqual([['authorized', undefined], ['dispatched', undefined]]);
  });

  /* One Pause of a Claude Code agent through the real key log, screen reader
     and prompt typing. `putBack` is what the Esc leaves in the box, and
     `after` a key of the user's one second later, with what it leaves there.
     `vim` is the mode a vim box starts in, whose first Esc in insert mode
     only leaves that mode. `left` is what still runs after the Esc while the
     agent list reads busy: a background command, or a turn. */
  async function pause({ putBack = '', vim, after, left }: {
    readonly putBack?: string; readonly vim?: 'insert' | 'normal'; readonly after?: { readonly key: string; readonly box: string };
    readonly left?: 'command' | 'turn';
  }) {
    const editorMode: EditorMode = vim ? 'vim' : 'normal';
    let mode = vim;
    let running = true;
    const h = harness([stopTurn]);
    const counter = createRedirectCounter({
      fetch: vi.fn(async () => Response.json({ recorded: true })), origin: () => 'http://127.0.0.1:26866', headers: () => ({}),
      now: () => new Date(), monotonicNow: () => Date.now(), timeoutMs: 1_000,
    });
    const clock = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>(done => { setTimeout(done, ms); }) };
    let box = '';
    const written: { readonly data: string; readonly at: number }[] = [];
    const typing = {
      running: () => true, inputHold: async () => null, submitHeld: () => false, editorMode: async () => editorMode,
      screen: async () => {
        const shown = inputScreen(box, 80);
        const rest = left === 'command' ? '  ⏸ manual mode on · 1 shell · ↓ to manage' : '  ? for shortcuts';
        const footer = mode === 'insert' ? '  -- INSERT --' : running ? '  esc to interrupt' : rest;
        return { kind: 'read' as const, screen: vim || left ? { ...shown, rows: [...shown.rows, [{ text: footer, dim: false }]] } : shown };
      },
      promptInput: (context: SendContext) => counter.promptInput(id, { ...context, permissionMode: null }),
      keyAgeMs: () => counter.keyAgeMs(id), inputMark: () => counter.inputMark(), typedSince: (mark: number) => counter.keysSince(id, mark),
      toolPending: () => false, coworkWordsPressedOut: () => counter.coworkWordsPressedOut(id),
      write: async (data: string) => {
        written.push({ data, at: Date.now() });
        box = data === '\r' || data === '\x15' ? '' : box + data;
        void counter.input(id, data, { typedByCowork: true });
        return { writtenAt: new Date().toISOString() };
      },
    } satisfies StopPromptTerminal & Partial<TypingTerminal>;
    h.typePrompt.mockImplementation((text, prompt) => typeStopPrompt(typing, 'claude_code', text, clock, prompt));
    h.waitOutLastKey.mockImplementation(wanted => waitOutLastKey(typing, typing.inputMark(), wanted, clock.sleep));
    h.writeKey.mockImplementation((key) => {
      void counter.input(id, key === 'escape' ? '\x1b' : 'a', { typedByCowork: true, asKey: true });
      if (key === 'insert') mode = 'insert';
      else if (mode === 'insert') mode = 'normal';
      else {
        running = left === 'turn';
        box = putBack;
        h.read(left ? 'busy' : 'idle');
      }
      return true;
    });
    h.stopTurn.mockImplementation(() => stopTurnForNote({ ...typing, harness: 'claude_code', writeKey: h.writeKey }, clock));
    const escAt = Date.now();
    h.observe.mockImplementationOnce(async () => ACCEPTED()).mockImplementationOnce(async () => { h.commands.push(note); return CONFLICT(); });
    const stopping = h.stops.stop(id);
    if (vim) await vi.advanceTimersByTimeAsync(1_000);
    await stopping;
    if (after !== undefined) {
      await vi.advanceTimersByTimeAsync(1_000);
      await counter.input(id, after.key, { typedByCowork: false });
      box = after.box;
    }
    await vi.advanceTimersByTimeAsync(KEY_ECHO_MS + 2_000);
    return { keys: h.writeKey.mock.calls.flat(), receipt: h.calls.filter(c => c.path === STOP_OBSERVATION_PATH).at(-1)?.body, typed: written.map(each => each.data), waited: written.map(each => each.at - escAt) };
  }
  const WROTE = { step: 'note', outcome: 'dispatched' };

  it("types the note over its own Esc, once the Esc is KEY_ECHO_MS old", async () => {
    const paused = await pause({});
    expect(paused.typed).toEqual([WRAP_UP_TEXT, '\r']);
    expect(paused.waited[0]).toBeGreaterThanOrEqual(KEY_ECHO_MS);
    expect(paused.receipt).toMatchObject(WROTE);
  });

  /* Claude Code 2.1.358 lists an agent busy while a command it left in the background runs, also between turns. */
  it('types the note while a command the turn left in the background still runs, and none while the screen shows a turn', async () => {
    const command = await pause({ left: 'command' });
    expect(command.typed).toEqual([WRAP_UP_TEXT, '\r']);
    expect(command.receipt).toMatchObject(WROTE);
    const turn = await pause({ left: 'turn' });
    expect(turn.typed).toEqual([]);
    expect(turn.receipt).toMatchObject({ step: 'note', outcome: 'unconfirmed' });
    expect(turn.receipt).not.toHaveProperty('reason');
  });

  it('presses out a start line of its own that the Esc put back, then types the note', async () => {
    const paused = await pause({ putBack: 'Start work item 00000012.' });
    expect(paused.typed).toEqual(['\x15', WRAP_UP_TEXT, '\r']);
    expect(paused.receipt).toMatchObject(WROTE);
  });

  it("leaves a prompt of the user's that the Esc put back, and says the draft holds the note", async () => {
    const paused = await pause({ putBack: 'fix the intro' });
    expect(paused.typed).toEqual([]);
    expect(paused.receipt).toMatchObject({ step: 'note', outcome: 'unconfirmed', reason: 'draft' });
  });

  it("types nothing over a key of the user's that came while it waited, and names a draft only when the box holds text", async () => {
    const draft = await pause({ after: { key: 'w', box: 'w' } });
    expect(draft.typed).toEqual([]);
    expect(draft.receipt).toMatchObject({ step: 'note', outcome: 'unconfirmed', reason: 'draft' });
    const recalled = await pause({ after: { key: '\x1b[A', box: '' } });
    expect(recalled.typed).toEqual([]);
    expect(recalled.receipt).toMatchObject({ step: 'note', outcome: 'unconfirmed' });
    expect(recalled.receipt).not.toHaveProperty('reason');
  });

  it("stops a turn from vim's insert mode with a second Esc and types the note there, and types none in normal mode", async () => {
    const insert = await pause({ vim: 'insert' });
    expect(insert.keys).toEqual(['escape', 'escape', 'insert']);
    expect(insert.typed).toEqual([WRAP_UP_TEXT, '\r']);
    expect(insert.receipt).toMatchObject(WROTE);
    const normal = await pause({ vim: 'normal' });
    expect(normal.keys).toEqual(['escape']);
    expect(normal.typed).toEqual([]);
    expect(normal.receipt).toMatchObject({ step: 'note', outcome: 'unconfirmed' });
    expect(normal.receipt).not.toHaveProperty('reason');
  });

  /* Cowork presses no text out of a vim box, its own included (tray-send.ts's mayClearBox). */
  it.each(['fix the intro', 'Start work item 00000012.'])('puts a vim box that holds text back in insert mode, where the text holds the note: %s', async (putBack) => {
    const paused = await pause({ vim: 'insert', putBack });
    expect([paused.keys, paused.typed]).toEqual([['escape', 'escape', 'insert'], []]);
    expect(paused.receipt).toMatchObject({ step: 'note', outcome: 'unconfirmed', reason: 'draft' });
  });

  it("types nothing into a vim box the user left in normal mode, and names a draft only for text of their own", async () => {
    const draft = await pause({ vim: 'normal', putBack: 'fix the intro' });
    expect([draft.keys, draft.typed]).toEqual([['escape'], []]);
    expect(draft.receipt).toMatchObject({ step: 'note', outcome: 'unconfirmed', reason: 'draft' });
    const own = await pause({ vim: 'normal', putBack: 'Start work item 00000012.' });
    expect([own.keys, own.typed]).toEqual([['escape'], []]);
    expect(own.receipt).toMatchObject({ step: 'note', outcome: 'unconfirmed' });
    expect(own.receipt).not.toHaveProperty('reason');
  });
});

describe('stopTurnForNote', () => {
  interface VimAgent {
    /* The Esc that leaves insert mode, or none that does. */
    readonly leaves?: boolean;
    /* The turn ends by itself as the first Esc goes in. */
    readonly endsItself?: boolean;
    /* The write, counted from 1, that a key of the user's follows. */
    readonly userKeyAfter?: number;
    readonly receipts?: readonly (boolean | StopKeyReceipt)[];
    readonly harness?: 'claude_code' | 'codex_tab';
    readonly insert?: boolean;
    /* The text in the box. */
    readonly box?: string;
    /* The write, counted from 1, that a dialog in the box's place follows. */
    readonly dialogAfter?: number;
    /* The state Codex's status reports, or `unread` for no screen. */
    readonly codex?: 'idle' | 'done' | 'working' | 'blocked' | 'unread';
  }

  /* A permission dialog in the box's place, under a turn that still runs. */
  const DIALOG: ScreenSnapshot = { cols: 80, rows: [
    '─'.repeat(80), ' Bash command', '', '   rm notes.txt', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · esc to interrupt',
  ].map(text => [{ text, dim: false }]) };

  async function press({
    leaves = true, endsItself = false, userKeyAfter, receipts = [], harness: kind = 'claude_code', insert = true, box = '', dialogAfter = Infinity, codex,
  }: VimAgent) {
    const keys: string[] = [];
    let mode = insert ? 'insert' : 'normal';
    let working = true;
    let typed = false;
    const receipt = await stopTurnForNote({
      harness: kind,
      screen: async () => {
        if (codex === 'unread') return { kind: 'unread' as const, reason: 'timeout' as const };
        if (keys.length >= dialogAfter) return { kind: 'read' as const, screen: DIALOG };
        const shown = inputScreen(box, 80);
        const footer = mode === 'insert' ? '  -- INSERT --' : working ? '  esc to interrupt' : '  ? for shortcuts';
        const status = codex && { status: { state: codex, kind: null } };
        return { kind: 'read' as const, screen: { ...shown, ...status, rows: [...shown.rows, [{ text: footer, dim: false }]] } };
      },
      inputMark: () => 0, typedSince: () => typed,
      writeKey: (key) => {
        keys.push(key);
        if (key === 'insert') mode = 'insert';
        else if (mode === 'insert') { if (leaves) mode = 'normal'; } else working = false;
        if (endsItself) working = false;
        if (keys.length === userKeyAfter) typed = true;
        const answer = receipts[keys.length - 1] ?? true;
        return typeof answer === 'boolean' ? answer : Promise.resolve(answer);
      },
    }, { now: () => Date.now(), sleep: async (ms) => { vi.setSystemTime(Date.now() + ms); } });
    return { keys, receipt, mode, working };
  }

  it("answers with the second Esc's receipt, the one that stopped the turn", async () => {
    const second = { writtenAt: TYPED_AT };
    expect(await press({ receipts: [true, second, true] })).toEqual({ keys: ['escape', 'escape', 'insert'], receipt: second, mode: 'insert', working: false });
  });

  it.each<[string, VimAgent, readonly string[], boolean | StopKeyReceipt]>([
    ['one Esc outside insert mode', { insert: false }, ['escape'], true],
    ['one Esc in a Codex tab', { harness: 'codex_tab' }, ['escape'], true],
    ['one Esc in a Codex tab that runs a turn', { harness: 'codex_tab', codex: 'working' }, ['escape'], true],
    ['one Esc in a Codex tab that waits on an approval', { harness: 'codex_tab', codex: 'blocked' }, ['escape'], true],
    ['one Esc in a Codex tab whose screen it cannot read', { harness: 'codex_tab', codex: 'unread' }, ['escape'], true],
    ['nothing in a Codex tab whose turn ended', { harness: 'codex_tab', codex: 'done' }, [], false],
    ['nothing in a Codex tab at its prompt', { harness: 'codex_tab', codex: 'idle' }, [], false],
    ['the same keys over a box that holds text', { box: 'fix the intro' }, ['escape', 'escape', 'insert'], true],
    ["nothing more once a dialog took the box's place", { dialogAfter: 1 }, ['escape'], true],
    ["no insert key once a dialog took the box's place after the second Esc", { dialogAfter: 2 }, ['escape', 'escape'], true],
    ['no second Esc once the turn ended by itself, and goes back to insert mode', { endsItself: true }, ['escape', 'insert'], true],
    ['nothing more while insert mode still shows', { leaves: false }, ['escape'], true],
    ["nothing more after a key of the user's", { userKeyAfter: 1 }, ['escape'], true],
    ["no insert key after a key of the user's that came with the second Esc", { userKeyAfter: 2 }, ['escape', 'escape'], true],
    ['nothing more after an Esc the pty refused', { receipts: [false] }, ['escape'], false],
    ['nothing more after an Esc with no receipt', { receipts: ['unknown'] }, ['escape'], 'unknown'],
    ['no insert key after a second Esc the pty refused', { receipts: [true, false] }, ['escape', 'escape'], false],
  ])('presses %s', async (_name, agent, keys, receipt) => {
    expect(await press(agent)).toMatchObject({ keys, receipt });
  });
});

describe('typeStopPrompt', () => {
  const CTRL_U = '\x15';

  interface PromptTerminalOptions {
    /* The box's text before the typing. */
    readonly draft?: string;
    /* Whether the pty takes Enter, refuses it, or takes it with no receipt, and whether it takes Ctrl+U. */
    readonly enter?: boolean | 'unknown';
    readonly clearLine?: boolean;
    /* A key of the user's comes with Cowork's first write, and leaves the
       box as it reads or empties it. */
    readonly keyAfterWrite?: 'keeps' | 'clears';
    /* The characters a row of the box holds, where the words wrap and
       Ctrl+U deletes only the last row, as Claude Code's does. Without it,
       the words take one row, and Ctrl+U deletes them all. */
    readonly rowChars?: number;
  }

  /* A terminal whose screen shows the box's words: the user's draft, then
     what Cowork writes, which Enter clears and Ctrl+U deletes. */
  function promptTerminal({ draft = '', enter = true, clearLine = true, keyAfterWrite, rowChars = Number.POSITIVE_INFINITY }: PromptTerminalOptions = {}) {
    let input = draft;
    const rowsOf = (text: string) => {
      const rows: string[] = [];
      for (let from = 0; from < text.length; from += rowChars) rows.push(text.slice(from, from + rowChars));
      return rows;
    };
    let clock = 0;
    let keyed = false;
    const screen = vi.fn<StopPromptTerminal['screen']>(async () => ({ kind: 'read', screen: inputScreen(rowsOf(input).join('\n'), 80) }));
    const write = vi.fn<StopPromptTerminal['write']>(async (data) => {
      if ((data === '\r' && !enter) || (data === CTRL_U && !clearLine)) return false;
      if (data === CTRL_U) input = rowsOf(input).slice(0, -1).join('');
      else input = data === '\r' ? '' : input + data;
      if (keyAfterWrite && !keyed) {
        keyed = true;
        if (keyAfterWrite === 'clears') input = '';
      }
      return data === '\r' && enter === 'unknown' ? 'unknown' : { writtenAt: TYPED_AT };
    });
    const pressedOut = vi.fn<StopPromptTerminal['coworkWordsPressedOut']>();
    const terminal: StopPromptTerminal = {
      running: () => true,
      inputHold: async () => null,
      submitHeld: () => false,
      editorMode: async () => 'normal',
      screen,
      promptInput: () => ({ kind: 'clear' }),
      inputMark: () => 0,
      typedSince: () => keyed,
      toolPending: () => false,
      write,
      coworkWordsPressedOut: pressedOut,
    };
    return { terminal, screen, write, pressedOut, key: () => { keyed = true; }, clock: { now: () => clock, sleep: async (ms: number) => { clock += ms; } } };
  }

  it("types the text into a Claude Code tab's empty box, then Enter, and answers Enter's time", async () => {
    const t = promptTerminal();
    const typed = await typeStopPrompt(t.terminal, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT);
    expect(t.write.mock.calls).toEqual([[WRAP_UP_TEXT], ['\r']]);
    expect(typed).toEqual({ kind: 'entered', writtenAt: new Date().toISOString() });
  });

  /* The prompt types only into an empty box, where Claude Code's task pill
     can hold the focus, so the text's leading white space goes nowhere
     (terminal-typing.ts). */
  it("writes a text's first word first into a Claude Code tab's empty box", async () => {
    const t = promptTerminal();
    await expect(typeStopPrompt(t.terminal, 'claude_code', ` \n\u00a0${WRAP_UP_TEXT}`, t.clock, NO_PROMPT)).resolves.toMatchObject({ kind: 'entered' });
    expect(t.write.mock.calls).toEqual([[WRAP_UP_TEXT], ['\r']]);
  });

  it("types nothing over the user's draft in a Claude Code box, and says the draft held it", async () => {
    const t = promptTerminal({ draft: 'half a thought' });
    await expect(typeStopPrompt(t.terminal, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(DRAFT);
    expect(t.write).not.toHaveBeenCalled();
  });

  /* Vim's normal mode shows no marker. The box still shows what it holds. */
  it.each([
    ["the user's draft", 'half a thought', DRAFT],
    ["one of Cowork's own prompts", OWN_TEXTS[1], LASTING],
    ['nothing', '', LASTING],
  ])('types nothing into a vim box in normal mode that holds %s, and says what it holds', async (_name, draft, expected) => {
    const t = promptTerminal({ draft });
    await expect(typeStopPrompt({ ...t.terminal, editorMode: async () => 'vim' }, 'claude_code', WRAP_UP_TEXT, t.clock, { ...NO_PROMPT, ownTexts: OWN_TEXTS }))
      .resolves.toEqual(expected);
    expect(t.write).not.toHaveBeenCalled();
  });

  it.each([
    ['input factory-m0 holds', { inputHold: async () => 'writer_paused' as const }, STOP_PROMPT_NOT_TYPED],
    ["an Enter of the user's the window may hold", { submitHeld: () => true }, STOP_PROMPT_NOT_TYPED],
    ['a terminal that stopped running', { running: () => false }, STOP_PROMPT_NOT_TYPED],
    ['a screen it cannot read', { screen: async () => ({ kind: 'unread', reason: 'timeout' }) as const }, STOP_PROMPT_NOT_TYPED],
    ['a prompt the user typed into', { promptInput: () => ({ kind: 'draft' as const }) }, DRAFT],
    ['a prompt that is not clear', { promptInput: () => ({ kind: 'not_clear' as const, cause: 'recalled' as const }) }, UNCLEAR],
    ["a prompt vim's keys hold", { promptInput: () => ({ kind: 'not_clear' as const, cause: 'vim_keys' as const }) }, { kind: 'not_typed', draft: true, unclear: 'lasting' }],
  ] as const)('types nothing for %s', async (_name, change, expected) => {
    const t = promptTerminal();
    await expect(typeStopPrompt({ ...t.terminal, ...change }, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(expected);
    expect(t.write).not.toHaveBeenCalled();
  });

  /* The default level drops INFO, so the hold's cause logs at WARNING,
     once for each stop prompt it holds, with no text. A draft logs
     nothing. */
  it("logs a not-clear prompt's cause at WARNING once, and nothing for a draft", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const events = () => warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
    try {
      const held = promptTerminal();
      const terminal = { ...held.terminal, promptInput: () => ({ kind: 'not_clear' as const, cause: 'recalled' as const }) };
      await expect(typeStopPrompt(terminal, 'claude_code', WRAP_UP_TEXT, held.clock, NO_PROMPT)).resolves.toEqual(UNCLEAR);
      expect(events()).toEqual([expect.objectContaining({
        logger: 'main.factory.agent-stop', log_level: 'WARNING', event: 'factory_stop_prompt_input_not_clear_recalled',
      })]);
      const draft = promptTerminal();
      await typeStopPrompt({ ...draft.terminal, promptInput: () => ({ kind: 'draft' as const }) }, 'claude_code', WRAP_UP_TEXT, draft.clock, NO_PROMPT);
      expect(events()).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("answers no Enter time when Enter's receipt never came, and that it typed nothing when no write went in", async () => {
    const lost = promptTerminal({ enter: 'unknown' });
    await expect(typeStopPrompt(lost.terminal, 'claude_code', WRAP_UP_TEXT, lost.clock, NO_PROMPT))
      .resolves.toEqual({ kind: 'entered', writtenAt: null });
    const refused = promptTerminal();
    refused.write.mockResolvedValue(false);
    await expect(typeStopPrompt(refused.terminal, 'claude_code', WRAP_UP_TEXT, refused.clock, NO_PROMPT))
      .resolves.toEqual(STOP_PROMPT_NOT_TYPED);
  });

  /* A box its presses emptied goes to the prompt log (redirects.ts's
     coworkWordsPressedOut), which drops its words only when no Enter of
     Cowork's came after them, so after a refused Enter it drops nothing:
     that Enter already started the log afresh. */
  it('presses its words back out after the pty host refused Enter, and answers that it typed nothing', async () => {
    const t = promptTerminal({ enter: false });
    await expect(typeStopPrompt(t.terminal, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(STOP_PROMPT_NOT_TYPED);
    expect(t.write.mock.calls).toEqual([[WRAP_UP_TEXT], ['\r'], [CTRL_U]]);
    expect(t.pressedOut).toHaveBeenCalledTimes(1);
  });

  /* A row of this box at 80 columns holds 71 characters, nine fewer than
     the screen, as a row of Claude Code's held 111 at 120 columns, so these
     words wrap over four rows, and Cowork presses once for each. */
  it('presses once for each row its words wrap over after the pty host refused Enter, and answers that it typed nothing', async () => {
    const words = `${WRAP_UP_TEXT} Say in it what you changed, which tests you ran and what they answered, which step comes next, and anything the next agent must know before it picks this branch up again, each in one line.`;
    const t = promptTerminal({ enter: false, rowChars: 71 });
    await expect(typeStopPrompt(t.terminal, 'claude_code', words, t.clock, NO_PROMPT)).resolves.toEqual(STOP_PROMPT_NOT_TYPED);
    expect(t.write.mock.calls).toEqual([[words], ['\r'], [CTRL_U], [CTRL_U], [CTRL_U], [CTRL_U]]);
    expect(t.pressedOut).toHaveBeenCalledTimes(1);
  });

  /* The pty host refuses Enter when its mirror went, and then no screen
     shows the box to press in. */
  it("presses nothing when no screen can be read after the pty host refused Enter, and answers typed_not_sent", async () => {
    const t = promptTerminal({ enter: false });
    const shown = t.terminal.screen;
    const terminal: StopPromptTerminal = {
      ...t.terminal, screen: async () => (t.write.mock.calls.length > 1 ? { kind: 'unread', reason: 'mirror_dropped' } : shown()),
    };
    await expect(typeStopPrompt(terminal, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(TYPED_NOT_SENT);
    expect(t.write.mock.calls).toEqual([[WRAP_UP_TEXT], ['\r']]);
    expect(t.pressedOut).not.toHaveBeenCalled();
  });

  it('presses its words back out after Enter held past its bound for a tool that may ask', async () => {
    const t = promptTerminal();
    const terminal = { ...t.terminal, toolPending: () => true };
    await expect(typeStopPrompt(terminal, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(STOP_PROMPT_NOT_TYPED);
    expect(t.write.mock.calls).toEqual([[WRAP_UP_TEXT], [CTRL_U]]);
    expect(t.pressedOut).toHaveBeenCalledTimes(1);
  });

  it('answers typed_not_sent when the presses leave its words in the box', async () => {
    const t = promptTerminal({ enter: false, clearLine: false });
    await expect(typeStopPrompt(t.terminal, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(TYPED_NOT_SENT);
    expect(t.write.mock.calls).toEqual([[WRAP_UP_TEXT], ['\r'], [CTRL_U]]);
    expect(t.pressedOut).not.toHaveBeenCalled();
  });

  /* A box that read empty before any press of Cowork's says nothing of
     where its words went, so the prompt log keeps them. */
  it("presses nothing after a key of the user's: typed_not_sent while the box holds the words, and not clear for now once it reads empty", async () => {
    const kept = promptTerminal({ keyAfterWrite: 'keeps' });
    await expect(typeStopPrompt(kept.terminal, 'claude_code', WRAP_UP_TEXT, kept.clock, NO_PROMPT)).resolves.toEqual(TYPED_NOT_SENT);
    expect(kept.write.mock.calls).toEqual([[WRAP_UP_TEXT]]);
    const cleared = promptTerminal({ keyAfterWrite: 'clears' });
    await expect(typeStopPrompt(cleared.terminal, 'claude_code', WRAP_UP_TEXT, cleared.clock, NO_PROMPT)).resolves.toEqual(UNCLEAR);
    expect(cleared.write.mock.calls).toEqual([[WRAP_UP_TEXT]]);
    expect(kept.pressedOut).not.toHaveBeenCalled();
    expect(cleared.pressedOut).not.toHaveBeenCalled();
  });

  it("says the user's draft held the typing when their key came before its first write", async () => {
    const t = promptTerminal();
    const terminal = { ...t.terminal, typedSince: () => true };
    await expect(typeStopPrompt(terminal, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(DRAFT);
    expect(t.write).not.toHaveBeenCalled();
  });

  it("types after the digit that answered a dialog in the tab, which the command says came since the prompt", async () => {
    const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
    const counter = createRedirectCounter({
      fetch: vi.fn(async () => Response.json({ recorded: true })),
      origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => new Date(TYPED_AT), timeoutMs: 1_000,
    });
    /* The user pressed 2 in Claude Code's permission dialog, which took the key and left the box empty. */
    void counter.input(SESSION, '2', { typedByCowork: false });
    const t = promptTerminal();
    const terminal = { ...t.terminal, promptInput: (context: SendContext) => counter.promptInput(SESSION, { ...context, permissionMode: null }) };
    await expect(typeStopPrompt(terminal, 'claude_code', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(DRAFT);
    const typed = await typeStopPrompt(terminal, 'claude_code', WRAP_UP_TEXT, t.clock, { ...NO_PROMPT, askedSincePrompt: true });
    expect(t.write.mock.calls).toEqual([[WRAP_UP_TEXT], ['\r']]);
    expect(typed).toEqual({ kind: 'entered', writtenAt: expect.any(String) });
  });

  /* The user answered a permission dialog in the tab with Down and Enter.
     The screen reads the box clear, so a wrap-up types. */
  it('types after a dialog the user answered with Down and Enter, once the screen reads the box clear', async () => {
    const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000003';
    const counter = createRedirectCounter({
      fetch: vi.fn(async () => Response.json({ recorded: true })),
      origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => new Date(TYPED_AT), timeoutMs: 1_000,
    });
    const hook = (event: string, more: Partial<ClaudeHookSeen> = {}): ClaudeHookSeen => ({
      event, notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null, toolCall: null, agentId: null,
      startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false, ...more,
    });
    counter.claudeHook(SESSION, hook('PermissionRequest', { toolName: 'Bash' }));
    await counter.input(SESSION, '\x1b[B', { typedByCowork: false });
    await counter.input(SESSION, '\r', { typedByCowork: false });
    counter.claudeHook(SESSION, hook('Interrupt', { source: 'user', reason: 'permission_denied', via: 'terminal' }));
    const claude = promptTerminal();
    const terminal = { ...claude.terminal, promptInput: (context: SendContext) => counter.promptInput(SESSION, { ...context, permissionMode: null }) };
    expect(await typeStopPrompt(terminal, 'claude_code', WRAP_UP_TEXT, claude.clock, NO_PROMPT)).toEqual({ kind: 'entered', writtenAt: expect.any(String) });
    expect(claude.write.mock.calls).toEqual([[WRAP_UP_TEXT], ['\r']]);
  });

  /* The user pressed Down in the tab, which recalled nothing the box shows.
     The prompt reads it as gone only on a screen that shows the box clear
     with no turn running, once it came KEY_ECHO_MS before the typing's
     input mark, which comes before the screen read. */
  it.each<[string, string, number, number, StopPromptResult | 'entered']>([
    ['a turn runs', 'running-empty', 6_000, 0, UNCLEAR],
    ['the writer is idle', 'idle-empty', 6_000, 0, 'entered'],
    ['the writer is idle, but the Down came 4.5 s before the mark and the read took 1 s', 'idle-empty', 4_500, 1_000, UNCLEAR],
  ])('reads an old Down by the screen when %s', async (_name, label, keyAge, readMs, expected) => {
    /* The recorded screens replay through xterm.js, whose write callback
       needs real timers. */
    vi.useRealTimers();
    const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000004';
    let at = 0;
    const clock = { now: () => at, sleep: async (ms: number) => { at += ms; } };
    const counter = createRedirectCounter({
      fetch: vi.fn(async () => Response.json({ recorded: true })),
      origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => new Date(TYPED_AT), monotonicNow: () => at, timeoutMs: 1_000,
    });
    await counter.input(SESSION, '\x1b[B', { typedByCowork: false });
    at = keyAge;
    const shown = (await fixtureScreen(label)).screen;
    const written: string[] = [];
    let reads = 0;
    const terminal: StopPromptTerminal = {
      running: () => true,
      inputHold: async () => null,
      submitHeld: () => false,
      editorMode: async () => 'normal',
      /* The first read, the one the prompt's check follows, takes `readMs`.
         Once Cowork writes, the box shows its words since the last Enter. */
      screen: async () => {
        if (reads++ === 0) at += readMs;
        const words = written.slice(written.lastIndexOf('\r') + 1).join('');
        return { kind: 'read', screen: written.length > 0 ? inputScreen(words, 100) : shown };
      },
      promptInput: (context) => counter.promptInput(SESSION, { ...context, permissionMode: null }),
      inputMark: () => counter.inputMark(),
      typedSince: (mark) => counter.keysSince(SESSION, mark),
      toolPending: () => false,
      write: async (data) => {
        written.push(data);
        return { writtenAt: TYPED_AT };
      },
      coworkWordsPressedOut: () => counter.coworkWordsPressedOut(SESSION),
    };
    const typed = await typeStopPrompt(terminal, 'claude_code', WRAP_UP_TEXT, clock, NO_PROMPT);
    if (expected === 'entered') {
      /* Real timers run here, so the Enter's time is the real clock's. */
      expect(typed).toEqual({ kind: 'entered', writtenAt: expect.any(String) });
      expect(written).toEqual([WRAP_UP_TEXT, '\r']);
    } else {
      expect(typed).toEqual(expected);
      expect(written).toEqual([]);
    }
  });

  /* A Codex tab's screens are Codex 0.178.0's own (codex-screens.json). */
  async function codexPrompt(label = 'main-120x40.ansi#idle-empty', enter = true) {
    const t = promptTerminal({ enter });
    /* The replay waits on the headless terminal's own timers. */
    vi.useRealTimers();
    const shown = (await codexFixtureScreen(label)).screen;
    vi.useFakeTimers();
    const written: string[] = [];
    t.write.mockImplementation(async (data) => {
      written.push(data);
      return data === '\r' && !enter ? false : { writtenAt: TYPED_AT };
    });
    t.screen.mockImplementation(async () => {
      const pasted = codexPastedText(written);
      return { kind: 'read', screen: pasted && !written.includes('\r') ? codexComposerShowing(shown, pasted) : shown };
    });
    return t;
  }

  it("pastes the text into a Codex tab's empty composer, then Enter once the composer shows it", async () => {
    const t = await codexPrompt();
    const typed = await typeStopPrompt(t.terminal, 'codex_tab', WRAP_UP_TEXT, t.clock, NO_PROMPT);
    expect(t.write.mock.calls).toEqual([[`${PASTE_START}${WRAP_UP_TEXT}${PASTE_END}`], ['\r']]);
    expect(typed).toEqual({ kind: 'entered', writtenAt: expect.any(String) });
  });

  it.each([
    ["the user's draft", 'main-120x40.ansi#draft', DRAFT],
    ["a command's approval", 'main-120x40.ansi#exec-approval', STOP_PROMPT_NOT_TYPED],
    ['the model menu', 'main-120x40.ansi#model-menu', STOP_PROMPT_NOT_TYPED],
  ])('types nothing into a Codex tab that shows %s', async (_name, label, result) => {
    const t = await codexPrompt(label);
    await expect(typeStopPrompt(t.terminal, 'codex_tab', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(result);
    expect(t.write).not.toHaveBeenCalled();
  });

  it("pastes Codex's own stop command as one paste, then Enter, and waits until the composer is empty again", async () => {
    const t = await codexPrompt();
    await expect(endCodexCommands(t.terminal, t.clock)).resolves.toEqual({ kind: 'entered', writtenAt: expect.any(String) });
    expect(t.write.mock.calls).toEqual([[`${PASTE_START}${CODEX_STOP_COMMAND}${PASTE_END}`], ['\r']]);
    expect(CODEX_STOP_COMMAND).toBe('/stop ');
  });

  /* `codexPrompt` with the turn its screen shows, which `turn` answers on each read. */
  async function codexTurns(turn: (reads: number) => 'working' | 'idle', label?: string) {
    const t = await codexPrompt(label);
    const read = t.screen.getMockImplementation()!;
    let reads = 0;
    t.screen.mockImplementation(async () => {
      const shown = await read();
      reads += 1;
      return shown.kind === 'read' && shown.screen.status
        ? { ...shown, screen: { ...shown.screen, status: { ...shown.screen.status, state: turn(reads) } } } : shown;
    });
    return t;
  }

  it("waits for a Codex screen that still shows the stopped turn, then types", async () => {
    const t = await codexTurns(reads => (reads <= 3 ? 'working' : 'idle'));
    await expect(endCodexCommands(t.terminal, t.clock)).resolves.toMatchObject({ kind: 'entered' });
    expect(t.write).toHaveBeenCalledTimes(2);
  });

  it('types neither the command nor the note into a Codex turn the user started', async () => {
    const command = await codexTurns(() => 'working');
    await expect(endCodexCommands(command.terminal, command.clock)).resolves.toEqual(STOP_PROMPT_NOT_TYPED);
    const text = await codexTurns(() => 'working');
    await expect(typeStopPrompt(text.terminal, 'codex_tab', WRAP_UP_TEXT, text.clock, { ...NO_PROMPT, screenIdle: true }))
      .resolves.toEqual(STOP_PROMPT_NOT_TYPED);
    expect([command.write.mock.calls, text.write.mock.calls]).toEqual([[], []]);
  });

  it("holds the note when Codex doesn't show that it took the command", async () => {
    const t = await codexPrompt();
    const read = t.screen.getMockImplementation()!;
    t.screen.mockImplementation(async () => {
      const shown = await read();
      return t.write.mock.calls.length === 2 && shown.kind === 'read' && shown.screen.status
        ? { ...shown, screen: { ...shown.screen, status: { ...shown.screen.status, state: 'working' } } } : shown;
    });
    await expect(endCodexCommands(t.terminal, t.clock)).resolves.toEqual(STOP_PROMPT_NOT_TYPED);
    expect(t.write).toHaveBeenCalledTimes(2);
  });

  it('holds the note when a key such as a Stop came after the command went in', async () => {
    const t = await codexPrompt();
    const write = t.write.getMockImplementation()!;
    t.write.mockImplementation(async (data) => {
      const receipt = await write(data);
      if (data === '\r') t.key();
      return receipt;
    });
    await expect(endCodexCommands(t.terminal, t.clock)).resolves.toEqual(STOP_PROMPT_NOT_TYPED);
    expect(t.write).toHaveBeenCalledTimes(2);
  });

  it("types no stop command over the user's draft in a Codex tab", async () => {
    const t = await codexPrompt('main-120x40.ansi#draft');
    await expect(endCodexCommands(t.terminal, t.clock)).resolves.toEqual(DRAFT);
    expect(t.write).not.toHaveBeenCalled();
  });

  /* A stop command that went in with no Enter stays in the composer, which reads as text. */
  it.each([
    ["exactly Cowork's own stop command as its own", '/stop', OWN_COMMAND],
    ["a longer line as the user's draft", '/stop the server', DRAFT],
  ])('reads a Codex composer that holds %s, for the command and for the note', async (_name, text, expected) => {
    const t = await codexPrompt();
    const shown = await t.screen();
    if (shown.kind !== 'read') throw new Error('expected a screen');
    t.screen.mockResolvedValue({ ...shown, screen: codexComposerShowing(shown.screen, text) });
    await expect(endCodexCommands(t.terminal, t.clock)).resolves.toEqual(expected);
    await expect(typeStopPrompt(t.terminal, 'codex_tab', WRAP_UP_TEXT, t.clock, { ...NO_PROMPT, screenIdle: true })).resolves.toEqual(expected);
    expect(t.write).not.toHaveBeenCalled();
  });

  /* Codex's Ctrl+C, which empties a composer, would stop a running turn, so
     Cowork presses nothing to take its words back out. */
  it('answers typed_not_sent for a Codex tab that refused Enter, with no press', async () => {
    const t = await codexPrompt(undefined, false);
    await expect(typeStopPrompt(t.terminal, 'codex_tab', WRAP_UP_TEXT, t.clock, NO_PROMPT)).resolves.toEqual(TYPED_NOT_SENT);
    expect(t.write.mock.calls).toEqual([[`${PASTE_START}${WRAP_UP_TEXT}${PASTE_END}`], ['\r']]);
  });
});

describe("Cowork's stop key and a tray send's take-back watch", () => {
  const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
  const KEY_AT = new Date('2026-12-05T15:00:07.250Z');
  const ENTERED_AT = new Date('2026-12-05T15:00:06.000Z');
  const WRITTEN: TrayDelivery = {
    result: 'written', reason: null, at: null, entered_at: ENTERED_AT.toISOString(), evidence: null, recipient_session_id: SESSION,
  };
  const TAKEN_BACK: TrayDelivery = {
    result: 'taken_back', reason: null, at: KEY_AT.toISOString(), entered_at: null, evidence: 'fresh', recipient_session_id: SESSION,
  };
  /* The writer's screen as the stop key goes in: the send's prompt row, and
     its turn's spinner and tip, or a reply row once the turn showed one. */
  const FRESH = ['❯ Notes on the intro (ts_1):', '', '✻ Whirlpooling…', '  ⎿  Tip: Use /btw to ask a side question', ''];
  const REPLIED = ['❯ Notes on the intro (ts_1):', '', '⏺ The intro reads well.', ''];
  const TOOLED = ['❯ Notes on the intro (ts_1):', '', '  Bash(ls docs)', '  ⎿  Running… (2s)', ''];

  function hookSeen(event: string): ClaudeHookSeen {
    return {
      event, notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null, toolCall: null, agentId: null,
      startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false,
    };
  }

  /* A tray send typed into an idle writer through the real redirect counter,
     whose prompt hook the writer then ran, and the agent stops whose stop
     key goes into that counter as the launcher's stop terminal writes it. */
  async function typedSend(atKey: readonly string[] = FRESH) {
    let clock = 0;
    const counter = createRedirectCounter({
      fetch: vi.fn(async () => Response.json({ recorded: true })),
      origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => KEY_AT, timeoutMs: 1_000,
    });
    /* The words in the writer's input, as its screen shows them. */
    let input = '';
    const terminal: TypingTerminal = {
      harness: 'claude_code',
      running: () => true,
      planGoCommand: () => null,
      planGoTyped: () => {},
      readFolders: () => [],
      inputHold: async () => null,
      watchRestore: () => () => {},
      promptInput: (context) => counter.promptInput(SESSION, { ...context, permissionMode: null }),
      keyAgeMs: () => counter.keyAgeMs(SESSION),
      watchTakeBack: (onKey) => counter.watchTakeBack(SESSION, onKey),
      submitHeld: () => counter.submitHeld(SESSION),
      editorMode: async () => 'normal',
      screen: async () => ({ kind: 'read', screen: inputScreen(input) }),
      stoppedSince: (mark) => counter.stopKeysSince(SESSION, mark),
      userKeysSince: (mark) => counter.userKeysSince(SESSION, mark),
      coworkWordsPressedOut: () => counter.coworkWordsPressedOut(SESSION),
      inputMark: () => counter.inputMark(),
      typedSince: (mark) => counter.keysSince(SESSION, mark),
      toolPending: () => counter.toolPending(SESSION),
      pendingTools: () => counter.pendingTools(SESSION),
      hooksSeen: () => counter.hooksSeen(SESSION),
      async write(data) {
        input = data === '\r' ? '' : input + data;
        void counter.input(SESSION, data, { typedByCowork: true });
        return { writtenAt: KEY_AT.toISOString() };
      },
    };
    const answer: TraySendAnswer = {
      send_id: 'ts_1', session_id: SESSION, agent_name: 'start-work-12', harness: 'claude_code', delivered: 'to_type', reason: null,
      writer_state: 'idle', parts: [{ kind: 'typed', text: 'Notes on the intro (ts_1):' }], inline: true, asked_since_prompt: false,
      recent_prompts: [],
    };
    const deliveries: TrayDelivery[] = [];
    const send = createTrayTyping({
      fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (new URL(String(input)).pathname === FACTORY_TRAY_SEND_PATH) return Response.json(answer);
        /* The notes list, read for the writer's screen turn. */
        if ((init?.method ?? 'GET') === 'GET') return Response.json({ notes: [], writer: null, returned: null });
        const delivery = JSON.parse(String(init?.body)) as TrayDelivery;
        deliveries.push(delivery);
        return Response.json(delivery.result === 'written' ? { state: 'typed' } : { state: 'returned', reason: 'taken_back' });
      }),
      sidecar: () => ({ origin: 'http://127.0.0.1:26866', headers: {}, generation: 'gen-1' }),
      terminal: () => terminal,
      trustStep: () => false,
      readAgent: async () => null,
      typingTurns: createTypingTurns(),
      clock: { now: () => clock, sleep: async (ms: number) => { clock += ms; } },
      wallClock: () => ENTERED_AT,
      queue: { waiting: () => null, fence: () => ({ scope: null, switches: 0, ends: 0 }), join: () => {} },
    }).send;
    expect(await send({ pageId: 'pg_1', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], sendAnyway: false }))
      .toEqual({ kind: 'typed', sendId: 'ts_1', agentName: 'start-work-12', state: 'typed' });
    counter.claudeHook(SESSION, hookSeen('UserPromptSubmit'));
    const h = harness([{ ...cmd, session_id: SESSION }]);
    h.writeKey.mockImplementation((key) => {
      void counter.input(SESSION, key === 'escape' ? '\x1b' : '\x03', {
        typedByCowork: true, asKey: true, keyScreen: Promise.resolve(transcriptScreen(atKey)),
      });
      return true;
    });
    return { counter, deliveries, h };
  }

  /* Claude Code puts the prompt of a turn that has shown nothing yet back in
     an empty input when Esc stops it, so Cowork's own stop key takes the
     send back as the user's Esc does. */
  it("posts taken_back when Cowork's stop Esc stops the turn the send started before it showed anything", async () => {
    const { deliveries, h } = await typedSend();
    await h.stops.stopNow(SESSION, false);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    await vi.waitFor(() => expect(deliveries).toEqual([WRITTEN, TAKEN_BACK]));
  });

  /* Desktop main reports every take-back key, and the sidecar's own rules
     judge one with no evidence. */
  it("posts taken_back with no evidence at Cowork's stop Esc once the send's turn ran a tool step", async () => {
    const { counter, deliveries, h } = await typedSend(TOOLED);
    counter.claudeHook(SESSION, hookSeen('PostToolUse'));
    await h.stops.stopNow(SESSION, false);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    await vi.waitFor(() => expect(deliveries).toEqual([WRITTEN, { ...TAKEN_BACK, evidence: null }]));
  });

  /* A streamed reply runs no hook, so only the screen at the key shows the
     turn already answered and Esc leaves the input empty. */
  it("posts taken_back with no evidence at Cowork's stop Esc once the send's turn showed a reply row", async () => {
    const { deliveries, h } = await typedSend(REPLIED);
    await h.stops.stopNow(SESSION, false);
    expect(h.writeKey.mock.calls).toEqual([['escape']]);
    await vi.waitFor(() => expect(deliveries).toEqual([WRITTEN, { ...TAKEN_BACK, evidence: null }]));
  });
});

describe("a stopped coordinator's process", () => {
  const listed: StoppedCoordinator = { session_id: id, attempt_id: 'attempt-9', launch_seq: 41 };
  const reply = (pending = true) => Response.json({ commands: [], pending, stopped_coordinators: [listed] });

  it.each(['ended', 'gone', 'kept'] as const)('is reported settled only once the launcher answers %s', async (end) => {
    const h = harness([]);
    let finish!: (end: StoppedProcessEnd) => void;
    h.endStopped.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    h.fetch.mockResolvedValueOnce(reply());
    await h.stops.stop(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.endStopped).toHaveBeenCalledExactlyOnceWith(listed);
    expect(h.outcomes()).toEqual([]);
    finish(end);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls.at(-1)?.body).toMatchObject({ session_id: id, attempt_id: 'attempt-9', outcome: 'process_settled' });
    expect(h.outcomes()).toEqual(['process_settled']);
  });

  it('ends once while two polls list it', async () => {
    const h = harness([]);
    let finish!: (end: StoppedProcessEnd) => void;
    h.endStopped.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    h.fetch.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());
    await Promise.all([h.stops.ready(), h.stops.ready()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.endStopped).toHaveBeenCalledOnce();
    finish('ended');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.outcomes()).toEqual(['process_settled']);
  });

  it('is tried again at the next poll when it cannot end yet, with nothing reported', async () => {
    const h = harness([]);
    h.endStopped.mockResolvedValueOnce('later');
    h.fetch.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply(false));
    await h.stops.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.outcomes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.endStopped).toHaveBeenCalledTimes(2);
    expect(h.outcomes()).toEqual(['process_settled']);
  });

  it('waits for the typing into its terminal, and keeps running when that typing pressed Enter', async () => {
    const h = harness([]);
    let typed!: () => void;
    const slot: TurnSlot = { afterEnter: false, entered: true };
    void h.typingTurns.take(id, slot, () => new Promise<void>((resolve) => { typed = resolve; }));
    await vi.advanceTimersByTimeAsync(0);
    h.fetch.mockResolvedValueOnce(reply(false));
    await h.stops.ready();
    expect(h.endStopped).not.toHaveBeenCalled();
    typed();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.endStopped).not.toHaveBeenCalled();
    expect(h.outcomes()).toEqual([]);
  });

  it('refuses an answer whose coordinator it cannot read', async () => {
    const h = harness([]);
    h.fetch.mockResolvedValueOnce(Response.json({ commands: [], pending: false, stopped_coordinators: [{ ...listed, launch_seq: 0 }] }));
    expect(await h.stops.ready()).toBe(false);
    expect(h.endStopped).not.toHaveBeenCalled();
  });
});
