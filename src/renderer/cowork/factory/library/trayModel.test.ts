import { describe, expect, it } from 'vitest';
import { SESSION_STATES, type TrayAnchor, type TrayWriter } from '../../../../shared/factory-contract';
import { WORKTREE_UNREACHABLE, type WorktreeAuthority, type WorktreeCall } from '../../../../shared/factory-worktree';
import { WAITING_ASK_KINDS } from '../asks/types';
import type { WatchLevel } from '../health/snapshot';
import { WATCH_CAUSES, type InboxAgent, type InboxSnapshot, type WatchCause } from '../inbox/inboxModel';
import type { RenderedText } from './anchorResolver';
import { changeLocale, sharedTranslator } from '../../../lib/i18n';
import {
  CONTEXT_CHARS, fileName, folderPaused, folderWriter, handleSession, isOpenSend, placeNote, quoteContext, rowAnswer, trayAgentName,
  trayRecipient, withFolder, writerOpenAsk, writerState, writerWatchCause, type TrayRowAnswer,
  type TrayWriterState,
} from './trayModel';

function anchor(quote: string, more: Partial<TrayAnchor> = {}): TrayAnchor {
  return { page_id: 'pg', version: 3, block_line: 3, quote, end_quote: null, prefix: '', suffix: '', ...more };
}

/* Two blocks: a heading on line 1 and a long paragraph on line 3. */
const LONG = 'In the three runs that failed, every failure follows a login response with an empty Set-Cookie header, and the parser throws on it.';
const RENDERED: RenderedText = {
  text: `Login flake ${LONG}`,
  blocks: [{ line: 1, start: 0, end: 11 }, { line: 3, start: 12, end: 12 + LONG.length }],
};

/* The fields of an open ask the tray reads. */
interface AskShape {
  kind: string;
  state?: string;
  session_id?: string;
  page_id?: string | null;
  proposal?: Record<string, unknown> | null;
  source?: string;
}

describe('an open send', () => {
  it('counts a send as open from Sending to Answered, Queued included, and never Returned or Resolved', () => {
    const open = (['sending', 'queued', 'typed', 'next_step', 'read', 'answered', 'returned', 'resolved'] as const)
      .filter(state => isOpenSend({ state }));
    expect(open).toEqual(['sending', 'queued', 'typed', 'next_step', 'read', 'answered']);
  });
});

describe('a row’s words around its quote', () => {
  it('keeps its block’s words, cut on a word where the block goes on', () => {
    const placed = placeNote(anchor('an empty Set-Cookie header'), RENDERED);
    expect(placed).toMatchObject({ outcome: 'found', line: 3, cutBefore: true, cutAfter: false });
    if (placed.outcome !== 'found') throw new Error('not found');
    expect(placed.before).toBe('every failure follows a login response with ');
    expect(placed.before.length).toBeLessThanOrEqual(CONTEXT_CHARS);
    expect(placed.after).toBe(', and the parser throws on it.');
  });

  it('stops at its block’s edges, so a heading never shows in a paragraph’s row', () => {
    const placed = placeNote(anchor('In the three runs'), RENDERED);
    expect(placed).toMatchObject({ before: '', cutBefore: false, cutAfter: true });
  });

  it('reads a held note’s words from its anchor, cut where the anchor’s context was', () => {
    const full = anchor('gone', { prefix: 'ery failure follows a login resp', suffix: ' the parser throws on it.' });
    expect(quoteContext(full, { outcome: 'changed' })).toEqual({
      before: 'failure follows a login resp', after: ' the parser throws on it.', cutBefore: true, cutAfter: false,
    });
    expect(quoteContext(anchor('gone', { prefix: 'Login ' }), undefined)).toMatchObject({ before: 'Login ', cutBefore: false });
  });

  it('names a row’s file by the last part of the page’s path', () => {
    expect(fileName('findings/2026/login-flake.md')).toBe('login-flake.md');
    expect(fileName('login-flake.md')).toBe('login-flake.md');
  });
});

describe('who Send reaches', () => {
  const page = { sessionId: 'build-1', label: 'Build' };
  const listed = (harness: TrayWriter['harness'], name = 'Start work'): TrayWriter =>
    ({ session_id: 'build-1', agent_name: name, harness });
  function inbox(state: string | null, watch: WatchLevel | null = 'full', name = 'Snapshot name', cause: WatchCause | null = null,
    flowAgent = 'build', asks: AskShape[] = []): InboxSnapshot {
    return {
      epoch: 1, as_of_seq: 1,
      open_asks: asks.map((ask, index) => ({ ask_id: `ask-${index}`, state: 'open', session_id: 'build-1', ...ask })),
      sessions: [{
        session_id: 'build-1', work_item_id: 'w1', name, harness: 'claude_code', state, watch_level: watch, watch_cause: cause,
        flow_agent: flowAgent,
      }],
      work_items: [{ id: 'w1', title: 'Fix the flaky login test' }],
    } as unknown as InboxSnapshot;
  }
  const session = (state: string | null, watch: WatchLevel | null = 'full', cause: WatchCause | null = null) =>
    inbox(state, watch, 'Snapshot name', cause).sessions[0] as InboxAgent;

  /* cowork-server's STATE_ANSWERS in cowork/factory/tray.py, with `done`
     read as a gone tab. Stopped writers require a confirmed resume. The Inbox reads a state this build
     lacks as null. */
  const answers: [string | null, TrayWriterState][] = [
    ['idle', 'idle'], ['working', 'working'],
    ['needs_you', 'needs_you'], ['waiting_on_trust', 'needs_you'], ['waiting_on_setup', 'needs_you'], ['waiting_on_approval', 'needs_you'],
    ['stopped', 'stopped'], ['interrupted', 'stopped'], ['failed', 'stopped'],
    ['starting', 'no_input_state'], ['stopping', 'no_input_state'], ['waiting_outside', 'no_input_state'],
    ['limit_reached', 'no_input_state'], ['done', 'tab_gone'], [null, 'no_input_state'],
  ];

  it('answers every Agents state', () => {
    expect(new Set(answers.map(([state]) => state))).toEqual(new Set([...SESSION_STATES, null]));
  });

  it.each(answers)('reads a writer at %s with watch level full as %s', (state, answer) => {
    expect(writerState(session(state))).toBe(answer);
  });

  it.each(['agent_list', 'telemetry', 'none', null] as const)('reads an idle or working writer at watch level %s as no_input_state', watch => {
    expect(writerState(session('idle', watch))).toBe('no_input_state');
    expect(writerState(session('working', watch))).toBe('no_input_state');
  });

  /* Below full watch the row alone doesn't say whether a send types, so the
     menu says the case it can see. */
  it.each([null, ...WATCH_CAUSES])('reads a writer whose process ended below full watch, for cause %s, as its row does', cause => {
    for (const [state, answer] of [['interrupted', 'stopped'], ['failed', 'stopped'], ['done', 'tab_gone']]) {
      expect(writerState(session(state, 'agent_list', cause)), state).toBe(answer);
      expect(writerState(session(state, 'agent_list', cause), true), state).toBe(answer);
    }
  });

  it('reads a writer that ran while Cowork restarted by its row and its open ask', () => {
    const restarted = (state: string) => session(state, 'agent_list', 'sidecar_restarted');
    expect(writerState(restarted('idle'))).toBe('restarted');
    expect(writerState(restarted('stopped'))).toBe('stopped');
    expect(writerState(restarted('working'))).toBe('restarted');
    expect(writerState(restarted('working'), true)).toBe('needs_you');
    expect(writerState(restarted('needs_you'))).toBe('needs_you');
    expect(writerState(restarted('waiting_on_trust'))).toBe('needs_you');
    expect(writerState(restarted('starting'))).toBe('no_input_state');
    expect(writerState(restarted('limit_reached'))).toBe('no_input_state');
  });

  it.each(WATCH_CAUSES.filter(cause => cause !== 'sidecar_restarted'))('reads a running writer below full for cause %s as unwatched', cause => {
    expect(writerState(session('stopped', 'agent_list', cause))).toBe('unwatched');
    expect(writerState(session('stopped', 'agent_list', cause), true)).toBe('needs_you');
    for (const state of ['idle', 'working', 'needs_you', 'starting']) {
      expect(writerState(session(state, 'agent_list', cause)), state).toBe('unwatched');
      expect(writerState(session(state, 'agent_list', cause), true), state).toBe('unwatched');
    }
  });

  /* cowork-server's session_state._ask fills blocking_asks only from
     WAITING_ASK_KINDS, and skips an ask about a page or one that carries a
     proposal; writer_answer then holds a working writer's send as
     needs_you while its screen shows no uncovered input box. next_agent and
     session_close wait in the Inbox, but never hold a send. */
  it('names an open ask of the writer’s that the sidecar holds a send for, and no other ask', () => {
    const asks = (kind: string, more: Omit<AskShape, 'kind'> = {}) =>
      inbox('working', 'full', 'Snapshot name', null, 'build', [{ kind, ...more }]);
    expect([...WAITING_ASK_KINDS].sort()).toEqual(['permission', 'plan_review', 'question', 'reaches_people', 'repository_add', 'sign_off', 'skill_stop']);
    for (const kind of ['permission', 'question', 'plan_review', 'sign_off', 'skill_stop', 'reaches_people', 'repository_add']) {
      expect(writerOpenAsk(asks(kind), 'build-1'), kind).toBe(true);
      expect(writerOpenAsk(asks(kind, { page_id: null, proposal: null }), 'build-1'), kind).toBe(true);
    }
    for (const kind of ['next_agent', 'session_close', 'rule_proposal', 'memory_change', 'work_item_change']) {
      expect(writerOpenAsk(asks(kind), 'build-1'), kind).toBe(false);
    }
    expect(writerOpenAsk(asks('question', { page_id: 'page-1' }), 'build-1'), 'an ask about a page').toBe(false);
    expect(writerOpenAsk(asks('sign_off', { proposal: { title: 'Ship it' } }), 'build-1'), 'an ask with a proposal').toBe(false);
    expect(writerOpenAsk(asks('permission', { state: 'answered' }), 'build-1')).toBe(false);
    expect(writerOpenAsk(asks('permission', { session_id: 'debug-1' }), 'build-1')).toBe(false);
    expect(writerOpenAsk(null, 'build-1')).toBe(false);
  });

  /* session_state._ask skips the sub-issues' card, which Cowork opens when
     the user approves Build's split (opened_ahead in cowork-server's
     cowork/factory/ask_records.py), so a send to a working Build types. A
     Linear card that Build's own call opens still holds it. */
  it('holds no send for the sub-issues’ card that Cowork opened ahead of Build', () => {
    const asked = (source: string) => inbox('working', 'full', 'Snapshot name', null, 'build', [{ kind: 'reaches_people', source }]);
    expect(writerOpenAsk(asked('sidecar'), 'build-1')).toBe(false);
    expect(trayRecipient(page, listed('claude_code'), asked('sidecar'))).toMatchObject({ state: 'working', openAsk: false });
    expect(writerOpenAsk(asked('mcp'), 'build-1')).toBe(true);
    expect(trayRecipient(page, listed('claude_code'), asked('mcp'))).toMatchObject({ state: 'needs_you', openAsk: true });
  });

  /* At full watch the sidecar answers needs_you for a working writer with
     such an ask while its screen shows no uncovered input box, so the menu
     says so before the send. */
  it('reads a working writer at full watch with an open ask the sidecar holds a send for as needs_you', () => {
    const asked = (kind: string) => inbox('working', 'full', 'Snapshot name', null, 'build', [{ kind }]);
    expect(writerState(session('working'), true)).toBe('needs_you');
    expect(writerState(session('working'), false)).toBe('working');
    expect(writerState(session('idle'), true)).toBe('idle');
    expect(writerState(session('stopped'), true)).toBe('needs_you');
    expect(writerState(session('interrupted'), true)).toBe('stopped');
    expect(trayRecipient(page, listed('claude_code'), asked('question'))).toMatchObject({ state: 'needs_you', row: 'working', openAsk: true });
    expect(trayRecipient(page, listed('claude_code'), asked('next_agent'))).toMatchObject({ state: 'working', openAsk: false });
  });

  it('reads a writer the snapshot lacks as unknown', () => {
    expect(writerState(null)).toBe('unknown');
  });

  /* The restart words follow the row, which the agent list keeps reading
     below full watch. */
  it.each(['agent_list', 'telemetry', 'none', null, 'full'] as const)('reads the row’s own answer at watch level %s', watch => {
    for (const [state, answer] of answers) expect(rowAnswer(session(state, watch))).toBe(state === null ? null : answer);
    expect(rowAnswer(null)).toBeNull();
  });

  it('names the writer and its harness as the notes list does, with the state from the snapshot', () => {
    expect(trayRecipient(page, listed('claude_code'), inbox('working')))
      .toEqual({
        kind: 'writer', sessionId: 'build-1', name: 'Start work', state: 'working', row: 'working',
        watchCause: null, openAsk: false, agentState: 'working',
      });
  });

  it.each(WATCH_CAUSES)('names the cause %s of a writer Cowork watches below full', cause => {
    expect(writerWatchCause(session('idle', 'agent_list', cause))).toBe(cause);
    expect(trayRecipient(page, listed('claude_code'), inbox('idle', 'none', 'Snapshot name', cause)))
      .toEqual({
        kind: 'writer', sessionId: 'build-1', name: 'Start work', state: cause === 'sidecar_restarted' ? 'restarted' : 'unwatched',
        row: 'idle', watchCause: cause, openAsk: false, agentState: 'idle',
      });
  });

  /* A launch's row starts below full with no cause until its first hook. */
  it('names no cause for a writer at full watch, below full with none named, or missing from the snapshot', () => {
    expect(writerWatchCause(session('idle', 'full', 'sidecar_restarted'))).toBeNull();
    expect(writerWatchCause(session('starting', 'none'))).toBeNull();
    expect(writerWatchCause(null)).toBeNull();
  });

  it.each(['codex_tab', 'codex_engine', 'anton'] as const)('offers the %s writer to the tray', harness => {
    expect(trayRecipient(page, listed(harness), inbox('idle'))).toMatchObject({ kind: 'writer', sessionId: 'build-1', name: 'Start work', state: 'idle' });
  });

  it.each(['codex_engine', 'anton'] as const)('shows that %s waits for an open human question during a turn', harness => {
    const pending = inbox('working', 'full', 'Build', null, 'build', [{ kind: 'question' }]);
    expect(trayRecipient(page, listed(harness), pending)).toMatchObject({ state: 'needs_you', openAsk: true });
  });

  it('retains the recorded author when its launch is missing and only names an observed end', () => {
    expect(trayRecipient(page, null, null)).toMatchObject({ kind: 'writer', sessionId: page.sessionId, state: 'unavailable' });
    expect(trayRecipient(page, null, null, true)).toMatchObject({ kind: 'writer', sessionId: page.sessionId, state: 'tab_gone' });
  });

  it('falls back on the page record until the notes list answers', () => {
    expect(trayRecipient(page, undefined, inbox('idle')))
      .toEqual({
        kind: 'writer', sessionId: 'build-1', name: 'Snapshot name', state: 'idle', row: 'idle',
        watchCause: null, openAsk: false, agentState: 'idle',
      });
    expect(trayRecipient(page, undefined, null)).toEqual({
      kind: 'writer', sessionId: 'build-1', name: 'Build', state: 'unknown', row: null, watchCause: null, openAsk: false, agentState: null,
    });
    expect(trayRecipient({ ...page, sessionId: null }, undefined, inbox('idle'))).toEqual({ kind: 'none' });
  });
});

describe('a writer factory-m0 paused', () => {
  const page = { sessionId: 'build-1', label: 'Build' };
  const listed: TrayWriter = { session_id: 'build-1', agent_name: 'Start work', harness: 'claude_code' };
  function inbox(state: string, flowAgent = 'build', watch: WatchLevel = 'full'): InboxSnapshot {
    return {
      epoch: 1, as_of_seq: 1, open_asks: [],
      sessions: [{
        session_id: 'build-1', work_item_id: 'w1', name: 'Start work', harness: 'claude_code', state, watch_level: watch,
        watch_cause: null, flow_agent: flowAgent,
      }],
      work_items: [{ id: 'w1', title: 'Fix the flaky login test' }],
    } as unknown as InboxSnapshot;
  }
  const authority = (authorized: boolean): WorktreeCall<WorktreeAuthority> => ({
    kind: 'ok',
    value: {
      authorized, held_by: authorized ? null : 'Debug', holder_session_id: authorized ? null : 'debug-1', holder_busy: false,
      holder_background: false, holder_state_since: null,
    },
  });
  const REFUSED: WorktreeCall<WorktreeAuthority> = { kind: 'refused', status: 404, error: 'not_found', detail: null };

  /* HostedAgentTerminal makes the writer's tab read-only for the same
     answers, except a read that hasn't answered, which desktop main reads
     again before it types. */
  it.each([
    ['answers it doesn’t hold its folder', authority(false), true],
    ['refuses the read', REFUSED, true],
    ['answers it holds its folder', authority(true), false],
    ['can’t be reached', WORKTREE_UNREACHABLE, false],
    ['hasn’t answered yet', undefined, false],
  ] as const)('reads whether a writer is paused when the sidecar %s', (_case, call, paused) => {
    expect(folderPaused(call)).toBe(paused);
  });

  it.each(['build', 'debug', 'review'])('reads the folder of a running %s writer', flowAgent => {
    for (const state of ['idle', 'working', 'needs_you', 'starting']) {
      const snapshot = inbox(state, flowAgent);
      expect(folderWriter(trayRecipient(page, listed, snapshot), snapshot)).toBe('build-1');
    }
    const below = inbox('idle', flowAgent, 'agent_list');
    expect(folderWriter(trayRecipient(page, listed, below), below)).toBe('build-1');
  });

  it('reads no folder for a writer that writes no code, has no running process, or isn’t in the snapshot', () => {
    for (const flowAgent of ['plan', 'research', '']) {
      const snapshot = inbox('idle', flowAgent);
      expect(folderWriter(trayRecipient(page, listed, snapshot), snapshot)).toBeNull();
    }
    for (const state of ['failed', 'interrupted', 'done']) {
      for (const watch of ['full', 'agent_list', 'telemetry', 'none'] as const) {
        const snapshot = inbox(state, 'build', watch);
        expect(folderWriter(trayRecipient(page, listed, snapshot), snapshot), `${state} at ${watch}`).toBeNull();
      }
    }
    expect(folderWriter(trayRecipient(page, listed, null), null)).toBeNull();
    expect(folderWriter(trayRecipient(page, null, inbox('idle')), inbox('idle'))).toBeNull();
  });

  it('shows a paused writer as paused and keeps what its row answers', () => {
    const snapshot = inbox('working');
    expect(withFolder(trayRecipient(page, listed, snapshot), snapshot, authority(false))).toEqual({
      kind: 'writer', sessionId: 'build-1', name: 'Start work', state: 'paused', row: 'working' satisfies TrayRowAnswer,
      watchCause: null, openAsk: false, agentState: 'working',
    });
    expect(withFolder(trayRecipient(page, listed, snapshot), snapshot, authority(true))).toEqual(trayRecipient(page, listed, snapshot));
  });

  it('never pauses a writer whose folder it doesn’t read, whatever the read says', () => {
    for (const snapshot of [inbox('idle', 'plan'), inbox('interrupted'), inbox('done'), inbox('failed', 'build', 'agent_list'),
      inbox('interrupted', 'build', 'agent_list'), inbox('done', 'build', 'agent_list')]) {
      const recipient = trayRecipient(page, listed, snapshot);
      expect(withFolder(recipient, snapshot, authority(false))).toBe(recipient);
    }
    expect(withFolder({ kind: 'none' }, inbox('idle'), authority(false))).toEqual({ kind: 'none' });
  });
});

describe('the name the tray gives an agent', () => {
  const t = sharedTranslator('factory');
  /* Two Build agents, on work items 1 and 2: the sidecar names them build-1
     and build-2 (_launch_names in cowork-server's
     cowork/factory/launches.py), and their tabs "Build · <work item>". */
  const snapshot = {
    epoch: 1, as_of_seq: 1, open_asks: [],
    sessions: [
      { session_id: 's-1', work_item_id: 'w1', name: 'build-1', harness: 'claude_code', state: 'idle', flow_agent: 'build' },
      { session_id: 's-2', work_item_id: 'w2', name: 'build-2', harness: 'claude_code', state: 'idle', flow_agent: 'build' },
      { session_id: 's-3', work_item_id: 'w2', name: 'plan-2', harness: 'claude_code', state: 'idle', flow_agent: 'plan' },
    ],
    work_items: [],
  } as unknown as InboxSnapshot;
  const writer = (sessionId: string, name: string) => ({
    kind: 'writer' as const, sessionId, name, state: 'idle' as const, row: 'idle' as const, watchCause: null, openAsk: false,
    agentState: 'idle' as const,
  });

  it('names an agent the Inbox snapshot lists by its title, as its tab does, and any other by its handle', () => {
    expect(trayAgentName(t, snapshot, 's-1', 'build-1')).toBe('Build');
    expect(trayAgentName(t, snapshot, 's-2', 'build-2')).toBe('Build');
    expect(trayAgentName(t, snapshot, 's-9', 'review-4')).toBe('review-4');
    /* Notes an earlier agent returned name it without its session. */
    expect(trayAgentName(t, snapshot, null, 'build-1')).toBe('Build');
    expect(trayAgentName(t, null, 's-1', 'build-1')).toBe('build-1');
    /* A kind this build doesn't name keeps the handle, as agentTitle does. */
    expect(trayAgentName(t, snapshot, 's-3', 'plan-2')).toBe('plan-2');
  });

  it('names an agent in the window’s language', async () => {
    await changeLocale('de');
    try {
      expect(trayAgentName(t, snapshot, 's-1', 'build-1')).toBe('Umsetzung');
    } finally {
      await changeLocale('en');
    }
  });

  it('reads the page’s writer’s session for a line that names it by its handle alone', () => {
    expect(handleSession(writer('s-2', 'build-2'), 'build-2')).toBe('s-2');
    expect(handleSession(writer('s-2', 'build-2'), 'build-1')).toBeNull();
    expect(handleSession({ kind: 'none' }, 'build-2')).toBeNull();
  });
});
