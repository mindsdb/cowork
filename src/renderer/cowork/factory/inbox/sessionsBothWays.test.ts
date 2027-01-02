/*
 * The both-ways check of a work item beside a session (sub_session in code):
 * its place in the side bar, its stage row, its "+" menu and its Start and
 * sign-off, for Build in each of the states CELLS names, as the base commit
 * shows them, which has no sessions, and as this build shows them with none
 * and with one in each of the states SESSIONS names.
 *
 * With SESSIONS_CAPTURE=<sha> set, the test writes what this build shows to
 * fixtures/sessions-both-ways-<sha>.json, which is how the base column was
 * captured: by running this one file in an export of the base commit. So it
 * imports only what the base had.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FLOW_AGENTS, type WorkItemEvent } from '../../../../shared/factory-contract';
import { addEntries } from '../agents/addMenuModel';
import type { AskProposal, FactoryAsk } from '../asks/types';
import { flowFor } from '../flow';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, waitingAsks, type InboxAgent, type InboxWorkItem } from './inboxModel';
import { stageRowView } from './stageRowView';
import { stageState } from './stageState';
import { currentAgent, signOffAgent, startCard } from './workItemControlView';

const BASE = 'd6d39383b';
const ID = workItemUuid(12);
const FIXTURES = join(import.meta.dirname, 'fixtures');

interface Cell {
  id: string;
  item?: Partial<InboxWorkItem>;
  build: Partial<InboxAgent>;
  asks?: readonly FactoryAsk[];
  events?: readonly WorkItemEvent[];
}

const NEXT: AskProposal = { harness: 'claude_code', effort: 'high', flow_agent: 'review', launch_mode: 'own_login', model: null,
  ultracode: false, start_line: 'Review the PR.', proposed_by_session_id: null, proposed_by_name: null };
const IDLE = { group: 'idle', state: 'idle' } as const;
const NEEDS_YOU = { group: 'needs_you', state: 'needs_you' } as const;

function event(seq: number, kind: string, data: Record<string, unknown>): WorkItemEvent {
  return { seq, kind, at: minutesAgo(60 - seq), session_id: 'build', work_item_id: ID, harness: 'claude_code', source: 'window', data };
}
const SIGNED_OFF = [event(1, 'ask.opened', { ask_id: 'so-1', kind: 'sign_off' }), event(2, 'ask.answered', { ask_id: 'so-1', decision: 'sign_off' })];

function buildAsk(kind: FactoryAsk['kind'], fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask(`build-${kind}`, { kind, session_id: 'build', work_item_id: ID, ...fields });
}

const CELLS: readonly Cell[] = [
  { id: 'works', build: {} },
  { id: 'rests', build: IDLE },
  { id: 'asks for a permission', build: NEEDS_YOU, asks: [buildAsk('permission')] },
  { id: 'waits for its sign-off', build: NEEDS_YOU, item: { agent_step: 'sign_off' },
    asks: [buildAsk('sign_off', { handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } })] },
  { id: 'is signed off', build: IDLE, item: { agent_step: 'sign_off' }, events: SIGNED_OFF },
  { id: 'hands off to Review', build: IDLE, item: { agent_step: 'sign_off' }, events: SIGNED_OFF,
    asks: [buildAsk('next_agent', { proposal: NEXT, handoff: { kind: 'next', flow_agent: 'build', report_written: true } })] },
  { id: 'stopped', build: { group: 'stopped', state: 'stopped' } },
  { id: 'ended', build: { group: 'ended', state: 'done' } },
  { id: 'ended, on a done work item', build: { group: 'ended', state: 'done' }, item: { state: 'done', finished_at: minutesAgo(5) } as Partial<InboxWorkItem> },
];

const PLAN = agent('plan', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });

function shown({ item = {}, build, asks = [], events = [] }: Cell, sessions: readonly InboxAgent[] = [], sessionAsks: readonly FactoryAsk[] = []) {
  const rows = [PLAN, agent('build', ID, build), ...sessions];
  const [entry] = buildEntries(snapshot({
    work_items: [workItem(12, { session_ids: rows.map(row => row.session_id), ...item })], sessions: rows, open_asks: [...asks, ...sessionAsks],
  }));
  const current = currentAgent(entry);
  const row = stageRowView(entry, current, events);
  const start = startCard(entry, events);
  return {
    standing: entry.standing,
    progress: entry.progress,
    waits_on: waitingAsks(entry).map(open => open.ask_id),
    current: current?.session_id ?? null,
    stages: Object.fromEntries(flowFor(entry.item.work_kind).filter(stage => FLOW_AGENTS.includes(stage)).map(stage => [stage, stageState(entry, stage)])),
    row: row && { mode: row.mode, state: row.state, step: row.step },
    add: addEntries(entry, events).map(add => (add.kind === 'next' ? [add.kind, add.agent, add.state, add.waits] : [add.kind, add.agent, add.ends?.session_id ?? null])),
    start: start && [start.kind, 'start' in start ? start.start : null],
    sign_off: signOffAgent(entry, events)?.session_id ?? null,
  };
}
type Shown = ReturnType<typeof shown>;
/* As the fixture holds it: undefined fields left out. */
const plain = (value: Shown): Shown => JSON.parse(JSON.stringify(value));

const capture = process.env.SESSIONS_CAPTURE;

it.runIf(capture)('captures what this build shows', () => {
  mkdirSync(FIXTURES, { recursive: true });
  const column = Object.fromEntries(CELLS.map(cell => [cell.id, shown(cell)]));
  writeFileSync(join(FIXTURES, `sessions-both-ways-${capture}.json`), JSON.stringify(column, null, 1) + '\n');
});

const SESSIONS = {
  works: {}, asks: NEEDS_YOU, rests: IDLE, stopped: { group: 'stopped', state: 'stopped' }, ended: { group: 'ended', state: 'done' },
} as const satisfies Record<string, Partial<InboxAgent>>;
type SessionState = keyof typeof SESSIONS;

/* Session `numbers.at(-1)`, started from `parent`. */
function session(parent: string, numbers: number[], fields: Partial<InboxAgent>): InboxAgent {
  return agent(`s${numbers.at(-1)}`, ID, { flow_agent: 'sub_session',
    sub_session: { parent_session_id: parent, root_agent: 'build', numbers, fork_of: null, may_write: true }, ...fields });
}

/* The one change: a session keeps its work item under In progress as any other agent on it does. On an open work item
   it does so while it works or asks, and on a closed one until it stops or ends (retainedAgents). */
function keepsInProgress(standing: Shown['standing'], state: SessionState): boolean {
  if (standing === 'done') return state !== 'stopped' && state !== 'ended';
  return standing === 'idle' && (state === 'works' || state === 'asks');
}

/* The one word that changed since the base commit: the stage of an agent between turns reads Idle, where the base read
   Stopped. */
function idleStage(base: Shown, cell: Cell): Shown {
  return cell.build === IDLE ? JSON.parse(JSON.stringify(base).replaceAll('"stopped"', '"idle"')) : base;
}

it.skipIf(capture).each(CELLS)('changes nothing but its place in the side bar on a work item whose Build $id', cell => {
  const column = JSON.parse(readFileSync(join(FIXTURES, `sessions-both-ways-${BASE}.json`), 'utf8')) as Record<string, Shown>;
  const base = idleStage(column[cell.id], cell);
  expect(plain(shown(cell))).toEqual(base);
  for (const state of Object.keys(SESSIONS) as SessionState[]) {
    const beside = [session('build', [1], SESSIONS[state]), session('s1', [1, 2], SESSIONS[state])];
    const asks = state === 'asks' ? beside.map(row => ask(`ask-${row.session_id}`, { kind: 'question', session_id: row.session_id, work_item_id: ID })) : [];
    const standing = keepsInProgress(base.standing, state) ? 'in_progress' : base.standing;
    expect(plain(shown(cell, beside, asks)), state).toEqual({ ...base, standing });
  }
});
