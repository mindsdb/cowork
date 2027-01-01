/* Both ways for the wrap-up's typing into a Claude Code tab: what desktop
   main did with each claimed command at deef3b995, beside what it does here,
   cell by cell. Each cell hands createAgentStops one command and one read of
   Claude Code's agent list, and records whether the text was typed, whether a
   key was written, and the receipts sent.

   The base column is __fixtures__/wrap-up-typing-both-ways-deef3b995.json,
   which this file wrote in an export of that commit, the factory-m0 commit
   the branch starts from (WRAP_UP_TYPING_BOTH_WAYS_OUT names the file to
   write). There a restored tab that has had no turn since never gets the
   text, since its command names no turn. This file imports nothing the
   change adds, so it runs unchanged at the base. The bar:

   - Must change: the text goes into an idle restored tab whose command and
     row both carry no turn and name the same conversation.
   - Must stay: every other refusal types nothing (a turn on one side only,
     another conversation, a command that names no conversation, a busy row,
     a dialog, a missing row, no terminal, a turn that starts after the
     grant), a tab with a turn gets the text as before, and Stop now's key
     still refuses a command that names no turn.
   - Changed receipts, with nothing typed as before: a missing row, a missing
     terminal and an open dialog now report as no_row and dialog, where the
     base sent unconfirmed. The sidecar treats all three as "typed nothing"
     (_GAPS in cowork-server's cowork/factory/session_wrap_up.py). A restored
     tab where a turn starts after the grant now gets the grant and is refused
     at the final read, where the base refused it before the grant. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { STOP_OBSERVATION_PATH, type TrayPrompt } from '../../shared/factory-contract';
import { createAgentStops, type ClaudeAgentRead, type StopTerminal } from './agent-stop';
import { createTypingTurns } from './tray-send';

const BASE_COMMIT = 'deef3b995948200989c9f5a6f6cff949d9368514';
/* The head column, captured at the pushed commit after the last change to
   the rule. A later change to the rule captures a new one beside it. */
const HEAD_COMMIT = '49205699b1aac153e095362f4ec4d0a84f3e5b70';
const SESSION = 'coordinator-1';
const CONVERSATION = 'conversation';

interface Cell {
  cell: string;
  how: 'wrap_up' | 'now';
  /* The command's turn and conversation, as the sidecar's projection holds them. */
  turn: number | null;
  conversation: string | null;
  /* The agent list's read, or null when it holds no row for the agent. */
  row: Pick<ClaudeAgentRead, 'turnIndex' | 'harnessSessionId' | 'status' | 'waitingFor'> | null;
  terminal?: false;
  /* The row turns busy once the grant is given. */
  busyAfterGrant?: true;
}

interface Outcome { cell: string; typed: boolean; key: boolean; receipts: string[] }

const idle = (turnIndex: number | null, harnessSessionId: string | null = CONVERSATION): NonNullable<Cell['row']> =>
  ({ turnIndex, harnessSessionId, status: 'idle', waitingFor: null });

const CELLS: Cell[] = [
  { cell: 'restored tab, no turn since: no turn on either side, same conversation, idle', how: 'wrap_up', turn: null, conversation: CONVERSATION, row: idle(null) },
  { cell: 'tab with a turn: the same turn, idle', how: 'wrap_up', turn: 1, conversation: CONVERSATION, row: idle(1) },
  { cell: 'no turn in the command, and the row has one since', how: 'wrap_up', turn: null, conversation: CONVERSATION, row: idle(2) },
  { cell: 'a turn in the command, and the row has none', how: 'wrap_up', turn: 1, conversation: CONVERSATION, row: idle(null) },
  { cell: 'no turn on either side, another conversation', how: 'wrap_up', turn: null, conversation: CONVERSATION, row: idle(null, 'another') },
  { cell: 'no turn on either side, and neither names a conversation', how: 'wrap_up', turn: null, conversation: null, row: idle(null, null) },
  { cell: 'no turn on either side, busy', how: 'wrap_up', turn: null, conversation: CONVERSATION, row: { ...idle(null), status: 'busy' } },
  { cell: 'no turn on either side, a dialog open', how: 'wrap_up', turn: null, conversation: CONVERSATION, row: { ...idle(null), waitingFor: 'dialog' } },
  { cell: 'no turn on either side, a turn starts after the grant', how: 'wrap_up', turn: null, conversation: CONVERSATION, row: idle(null), busyAfterGrant: true },
  { cell: 'the same turn, busy', how: 'wrap_up', turn: 1, conversation: CONVERSATION, row: { ...idle(1), status: 'busy' } },
  { cell: 'the same turn, a dialog open', how: 'wrap_up', turn: 1, conversation: CONVERSATION, row: { ...idle(1), waitingFor: 'permission' } },
  { cell: 'another turn, idle', how: 'wrap_up', turn: 1, conversation: CONVERSATION, row: idle(2) },
  { cell: 'the agent list holds no row', how: 'wrap_up', turn: 1, conversation: CONVERSATION, row: null },
  { cell: 'the same turn, idle, no terminal', how: 'wrap_up', turn: 1, conversation: CONVERSATION, row: idle(1), terminal: false },
  { cell: 'Stop now: no turn on either side, busy', how: 'now', turn: null, conversation: CONVERSATION, row: { ...idle(null), status: 'busy' } },
  { cell: 'Stop now: the same turn, busy', how: 'now', turn: 1, conversation: CONVERSATION, row: { ...idle(1), status: 'busy' } },
];

const MUST_CHANGE = 'restored tab, no turn since: no turn on either side, same conversation, idle';
/* The cells that type nothing as before and send other receipts: a refusal
   that now names itself, and the final read's refusal after the grant. */
const RECEIPTS_CHANGED: Record<string, string[]> = {
  'no turn on either side, a turn starts after the grant': ['authorized', 'unconfirmed'],
  'no turn on either side, a dialog open': ['dialog'],
  'the same turn, a dialog open': ['dialog'],
  'the agent list holds no row': ['no_row'],
  'the same turn, idle, no terminal': ['no_row'],
};

async function run(cell: Cell): Promise<Outcome> {
  let row: ClaudeAgentRead | null = cell.row && { seq: 1, at: new Date().toISOString(), ...cell.row };
  const receipts: string[] = [];
  const command = {
    session_id: SESSION, attempt_id: 'attempt-1', harness: 'claude_code', how: cell.how, force: false,
    turn_index: cell.turn, harness_session_id: cell.conversation, engine_turn_id: null,
    asked_since_prompt: false, recent_prompts: [] as TrayPrompt[],
  };
  const commands = [command];
  const writeKey = vi.fn<StopTerminal['writeKey']>(() => true);
  const typePrompt = vi.fn<StopTerminal['typePrompt']>(async () => ({ kind: 'entered', writtenAt: '2026-12-17T00:00:00.000Z' }));
  const terminal: StopTerminal = { harness: 'claude_code', writeKey, typePrompt, ownTexts: [], waitOutLastKey: async () => undefined,
    stopTurn: async () => writeKey('escape'), endCommands: async () => ({ kind: 'entered', writtenAt: null }) };
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input)).pathname !== STOP_OBSERVATION_PATH) {
      return Response.json({ commands: commands.splice(0), pending: false, watches: [] });
    }
    const outcome = String(JSON.parse(String(init?.body)).outcome);
    receipts.push(outcome);
    if (outcome === 'authorized' && cell.busyAfterGrant && row) row = { ...row, seq: 2, status: 'busy' };
    return new Response(null, { status: 204 });
  });
  const stops = createAgentStops({
    connect: () => ({ origin: 'http://localhost:1033', headers: { Authorization: 'test' }, generation: '1', storeKey: 'store', current: () => true }),
    fetch, claudeRow: () => row, terminal: () => (cell.terminal === false ? null : terminal), typingTurns: createTypingTurns(),
    releaseStoppedWriter: async (_holder, release) => release(), endClosedAgent: async () => ({ ok: true }), endStopped: async () => 'gone',
    endCoordinator: async () => ({ ok: true }),
  });
  await stops.ready();
  stops.clear();
  return { cell: cell.cell, typed: typePrompt.mock.calls.length > 0, key: writeKey.mock.calls.length > 0, receipts };
}

describe('the wrap-up text into a Claude Code tab, both ways', () => {
  it('types into a restored tab that has had no turn, and refuses every other row as the base did', async () => {
    vi.useFakeTimers();
    const head: Outcome[] = [];
    try {
      for (const cell of CELLS) head.push(await run(cell));
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
    if (process.env.WRAP_UP_TYPING_BOTH_WAYS_OUT) {
      writeFileSync(process.env.WRAP_UP_TYPING_BOTH_WAYS_OUT, `${JSON.stringify({ commit: process.env.WRAP_UP_TYPING_BOTH_WAYS_COMMIT, outcomes: head }, null, 1)}\n`);
      return;
    }
    const column = (commit: string): { commit: string; outcomes: Outcome[] } => JSON.parse(
      readFileSync(join(__dirname, '__fixtures__', `wrap-up-typing-both-ways-${commit.slice(0, 9)}.json`), 'utf8'),
    );
    const fixture = column(BASE_COMMIT);
    expect(fixture.commit).toBe(BASE_COMMIT);
    /* The rule changed since the recorded head column: capture it again at the new commit. */
    expect(head).toEqual(column(HEAD_COMMIT).outcomes);
    const base = new Map(fixture.outcomes.map(outcome => [outcome.cell, outcome]));
    expect(head.map(outcome => outcome.cell)).toEqual([...base.keys()]);
    const changed = head.filter(outcome => JSON.stringify(outcome) !== JSON.stringify(base.get(outcome.cell))).map(outcome => outcome.cell);
    expect(changed.sort()).toEqual([MUST_CHANGE, ...Object.keys(RECEIPTS_CHANGED)].sort());
    /* The one catch: the base refused the restored tab, and the head types into it. */
    expect(base.get(MUST_CHANGE)).toEqual({ cell: MUST_CHANGE, typed: false, key: false, receipts: ['unconfirmed'] });
    expect(head.find(outcome => outcome.cell === MUST_CHANGE)).toEqual({ cell: MUST_CHANGE, typed: true, key: false, receipts: ['authorized', 'dispatched'] });
    /* No new typing: every other cell types, and writes its key, exactly where the base did. */
    for (const outcome of head) {
      if (outcome.cell === MUST_CHANGE) continue;
      expect({ cell: outcome.cell, typed: outcome.typed, key: outcome.key })
        .toEqual({ cell: outcome.cell, typed: base.get(outcome.cell)?.typed, key: base.get(outcome.cell)?.key });
    }
    for (const [cell, receipts] of Object.entries(RECEIPTS_CHANGED)) {
      expect(base.get(cell)?.receipts).toEqual(['unconfirmed']);
      expect(head.find(outcome => outcome.cell === cell)?.receipts).toEqual(receipts);
    }
  });
});
