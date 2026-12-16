/*
 * The both-ways check of the rows a page shows under "N waiting on you":
 * each ask kind the rows show, in each state, and a Start's go in each
 * recovery state, rendered as FactoryAskCards layout="rows" draws them. Each
 * cell reads `row` (inside the region), `card` (outside it) or `gone`.
 *
 * With ASK_ROWS_CAPTURE=<sha> set, the test writes what this build shows to
 * fixtures/ask-rows-both-ways-<sha>.json and passes, which is how each
 * column was captured: the head's at its own commit, and the base's by
 * running this one file at the base commit. Otherwise it checks this build
 * against the head column, and the head column against the base's.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { ask, minutesAgo } from '../inbox/inboxFixtures';
import { FactoryAskCards, type FactoryAskCardsProps } from './FactoryAskCards';
import type { AskState, FactoryAsk, MemoryChange, RuleItem } from './types';

const project = vi.hoisted(() => vi.fn(async (): Promise<{ resources: unknown[] }> => ({ resources: [] })));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
vi.mock('../../code/api', () => ({
  codingApi: { project, models: async () => ({ items: [] }) },
  projectResources: (read: { resources: unknown[] }) => read.resources,
}));
const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, supportsEngine: () => true, readMemory: async () => null,
  preflight: vi.fn<() => Promise<readonly LaunchCheck[]>>(async () => []),
  readPermission: vi.fn(async () => null), agents: async () => [], onOpened: () => () => {},
}));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));

beforeEach(() => { project.mockReset().mockResolvedValue({ resources: [] }); });

type Placement = 'row' | 'card' | 'gone';
type Recovery = NonNullable<FactoryAskCardsProps['recoveries']>[number];

interface Cell {
  id: string;
  ask: FactoryAsk;
  recovery?: Recovery;
  /** Whether the cell still waits on the user: an open ask, or a go that needs its Start or Retry. */
  waits: boolean;
}

const HANDOFF_PROPOSAL = { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
  start_line: 'Answer work item 1.', proposed_by_session_id: null, proposed_by_name: null } as const;
const RULE: RuleItem = { slot: 'rules', text: 'Use a retry limit.', rule_kind: 'always', scope: 'project', quote: 'cap retries at three',
  quote_turn_id: 'turn-5', replaces: null, learned_by_anton: false };
const MEMORY: MemoryChange = { slot: 'rules', scope: 'project', external_version_id: '2', diff: 'short preview', initial_snapshot: false };
const HANDOFF: Partial<FactoryAsk> = { kind: 'next_agent', summary: 'The parser keeps line breaks.',
  handoff: { kind: 'next', flow_agent: 'start_work', report_written: true }, proposal: HANDOFF_PROPOSAL };

/* Each kind the rows show, open, with the decision its answered state records. */
const KINDS: readonly { kind: string; fields: Partial<FactoryAsk>; decision: string | null }[] = [
  { kind: 'permission', decision: 'allow_once', fields: { harness: 'claude_code', summary: 'Run touch probe.txt?',
    grant: { type: 'command', command: 'touch probe.txt', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } } },
  { kind: 'question', decision: 'Left', fields: { kind: 'question', harness: 'claude_code', summary: 'Which side?',
    questions: [{ text: 'Which side?', options: [{ label: 'Left', description: null }, { label: 'Right', description: null }], multi_select: false, is_other: true }] } },
  { kind: 'plan_review', decision: 'approve', fields: { kind: 'plan_review', harness: 'claude_code', summary: 'Review the plan.', plan: '1. Read the parser.',
    handoff: { kind: 'plan', flow_agent: 'build', report_written: true } } },
  { kind: 'sign_off', decision: 'sign_off', fields: { kind: 'sign_off', summary: 'Check the parser change.',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } } },
  { kind: 'next_agent handoff', decision: 'start', fields: HANDOFF },
  { kind: 'start box', decision: 'start', fields: { kind: 'next_agent', session_id: null, summary: 'Start work on work item 1.', handoff: null,
    proposal: { ...HANDOFF_PROPOSAL, flow_agent: 'start_work', start_line: 'Start work item 1.' } } },
  { kind: 'memory_change', decision: 'keep', fields: { kind: 'memory_change', summary: 'Your rules changed outside Cowork', memory_change: MEMORY } },
  { kind: 'rule_proposal', decision: null, fields: { kind: 'rule_proposal', summary: 'Build wants to remember a rule', rules: [RULE] } },
];
const STATES: readonly AskState[] = ['open', 'answered', 'answered_in_tab', 'withdrawn', 'expired'];

function closing(state: AskState, decision: string | null): Partial<FactoryAsk> {
  if (state === 'open') return {};
  const closed = { state, closed_at: minutesAgo(1) };
  if (state === 'answered') return { ...closed, decision, answered_at: minutesAgo(1), answered_in: 'inbox' };
  if (state === 'expired') return { ...closed, expires_at: minutesAgo(1) };
  return closed;
}

const kindCells: Cell[] = KINDS.flatMap(({ kind, fields, decision }) => STATES.map(state => ({
  id: `${kind}/${state}`, waits: state === 'open',
  ask: ask('cell', { session_id: 's1', work_item_id: 'wi_1', opened_seq: 7, opened_at: minutesAgo(2), ...fields, ...closing(state, decision) }),
})));

/* A hand-off whose Start recorded a go, with the go record as the work item's
   launch-opening read returns it, in each state a recovery can hold. */
const started = ask('cell', { session_id: 's1', work_item_id: 'wi_1', opened_seq: 7, opened_at: minutesAgo(2), ...HANDOFF,
  ...closing('answered', 'start') });
const goRecord = { work_item_id: 'wi_1', ask_id: 'cell', opened_seq: 7, original_opening: false, work_kind: 'small_fix', flow_agent: 'answer',
  pick: { model: null, effort: null, ultracode: false }, start_line: 'Answer work item 1.' } as const;
const setupFailed = { code: 'setup_failed', output: 'npm ci failed.', timedOut: false } as const;
const recovery = (state: 'approved' | 'used', session_id: string | null, held: Recovery['held']): Recovery =>
  ({ record: { ...goRecord, state, session_id }, held, refresh: vi.fn() });
const recoveryCells: Cell[] = [
  { id: 'go/saved', ask: started, recovery: recovery('approved', null, null), waits: true },
  { id: 'go/held', ask: started, recovery: recovery('approved', null, setupFailed), waits: true },
  { id: 'go/claimed', ask: started, recovery: recovery('approved', 'answer-1', null), waits: false },
  { id: 'go/claimed then held', ask: started, recovery: recovery('approved', 'answer-1', setupFailed), waits: true },
  { id: 'go/used', ask: started, recovery: recovery('used', 'answer-1', null), waits: false },
  /* The sidecar reopens the same ask with a new opening after a failed launch. */
  { id: 'go/reopened', ask: { ...started, state: 'open', decision: null, answered_at: null, answered_in: null, closed_at: null, opened_seq: 8,
    launch_failure_reason: 'go_check_unanswered' }, waits: true },
];
const CELLS: readonly Cell[] = [...kindCells, ...recoveryCells];

function placement(cell: Cell): Placement {
  const { container } = render(<FactoryAskCards layout="rows" asks={[cell.ask]} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()}
    recoveries={cell.recovery ? [cell.recovery] : undefined} />);
  const shown: Placement = within(container).queryByRole('region', { name: /waiting on you/ }) ? 'row'
    : container.textContent?.trim() ? 'card' : 'gone';
  cleanup();
  return shown;
}

const FIXTURES = join(__dirname, 'fixtures');
const fixture = (sha: string) => join(FIXTURES, `ask-rows-both-ways-${sha}.json`);
const HEAD = '23da9263';
const BASE = 'd410bfff';

interface Column {
  commit: string;
  cells: Record<string, Placement>;
}

function column(sha: string): Column {
  return JSON.parse(readFileSync(fixture(sha), 'utf8')) as Column;
}

it('keeps every ask that waits on you a row, and leaves each closed ask that waits on nothing to History', () => {
  const cells = Object.fromEntries(CELLS.map(cell => [cell.id, placement(cell)]));
  const capture = process.env.ASK_ROWS_CAPTURE;
  if (capture) {
    mkdirSync(FIXTURES, { recursive: true });
    writeFileSync(fixture(capture), JSON.stringify({ commit: capture, cells } satisfies Column, null, 2) + '\n');
    return;
  }
  const head = column(HEAD).cells;
  const base = column(BASE).cells;
  /* This build draws the page as the head column does. */
  expect(cells).toEqual(head);
  /* Each column holds every cell. */
  expect(Object.keys(base).sort()).toEqual(CELLS.map(cell => cell.id).sort());
  /* Nothing that waits on you leaves the rows. */
  expect(CELLS.filter(cell => cell.waits && head[cell.id] !== 'row').map(cell => cell.id)).toEqual([]);
  /* A row the base showed stays a row, unless its ask closed and nothing waits. */
  expect(CELLS.filter(cell => base[cell.id] === 'row' && head[cell.id] !== 'row' && (cell.waits || cell.ask.state === 'open'))
    .map(cell => cell.id)).toEqual([]);
  /* A closed ask that waits on nothing is History's alone. */
  expect(CELLS.filter(cell => !cell.waits && cell.ask.state !== 'open' && head[cell.id] !== 'gone').map(cell => cell.id)).toEqual([]);
}, 60_000);
