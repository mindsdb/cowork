import { describe, expect, it, vi } from 'vitest';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import {
  isOwnPick, launchHarness, readFirstStart, readLaunchOpening, samePick, startBoxPick, validPick, validStartPrefill,
} from './firstStart';
import { readStartPrefill } from './startRequest';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: '' }));

it('recognizes an approved hosted hand-off with a reserved session before spawn', async () => {
  const record = { work_item_id: '00000012-0000-4000-8000-000000000012', ask_id: 'ask', opened_seq: 12, original_opening: false, state: 'approved',
    pick: { model: null, effort: null, ultracode: false }, work_kind: 'general', flow_agent: 'answer',
    start_line: 'Read the report.', session_id: 'reserved-session' };
  const signal = new AbortController().signal;
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(record));
  expect(await readLaunchOpening('00000012-0000-4000-8000-000000000012', signal, 'ask')).toEqual(record);

  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...record, state: 'open' }));
  await expect(readLaunchOpening('00000012-0000-4000-8000-000000000012', signal)).rejects.toThrow();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...record, pick: { ...record.pick, harness: 'codex_engine' } }));
  await expect(readLaunchOpening('00000012-0000-4000-8000-000000000012', signal)).rejects.toThrow();

  const first = { ...record, flow_agent: 'start_work', start_line: undefined };
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(first));
  await expect(readFirstStart('00000012-0000-4000-8000-000000000012', signal)).rejects.toThrow();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...first, session_id: null }));
  expect(await readFirstStart('00000012-0000-4000-8000-000000000012', signal)).toMatchObject({ state: 'approved', session_id: null });
});

it("takes the user's own Codex with Codex's efforts and no Ultracode, and names it to the launch", () => {
  const tab = { harness: 'codex_tab', model: null, effort: 'ultra', ultracode: false } as const;
  expect(validPick(tab)).toBe(true);
  expect(validPick({ ...tab, effort: 'none' })).toBe(false);
  expect(validPick({ ...tab, ultracode: true })).toBe(false);
  expect(validPick({ ...tab, harness: 'claude_code' })).toBe(false);
  expect(validPick({ ...tab, harness: 'anton', effort: 'medium' })).toBe(true);
  expect(launchHarness({ ...tab, harness: 'anton' }, [], '00000012-0000-4000-8000-000000000012')).toEqual({ antonWorkItemId: '00000012-0000-4000-8000-000000000012' });

  const opening = { prefill_source: 'kind_of_work_table', prefill: { ...tab, launch_mode: null, mode: 'manual' } } as const;
  expect(validStartPrefill(opening)).toBe(true);
  expect(validStartPrefill({ ...opening, prefill_source: 'recommended' })).toBe(true);
  expect(validStartPrefill({ ...opening, prefill_source: 'previous_launch' })).toBe(true);
  expect(validStartPrefill({ ...opening, prefill: { ...opening.prefill, launch_mode: 'own_login' } })).toBe(false);

  expect(launchHarness(tab)).toEqual({ harness: 'codex_tab' });
  expect(launchHarness({ ...tab, harness: 'codex_engine' })).toEqual({});
  expect(launchHarness({ model: null, effort: null, ultracode: false })).toEqual({});
});

/* Picks as the window sends them. A recorded go may hold ask_first, from its
   work item's Mode or from an older sidecar that recorded the window's own. */
const PICKS = [
  ['Claude Code', { model: 'opus', effort: 'xhigh', ultracode: true }],
  ['Claude Code, named', { harness: 'claude_code', launch_mode: 'mindshub', model: 'opus', effort: 'xhigh', ultracode: true }],
  ['a Codex tab', { harness: 'codex_tab', model: null, effort: 'ultra', ultracode: false }],
  ['the Codex engine', { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'medium', ultracode: false, engine_permission_mode: 'supervised' }],
] as const satisfies readonly (readonly [string, FactoryStartPick])[];

it.each(PICKS)('matches a recorded go on %s whatever ask_first it holds', (_name, pick) => {
  for (const ask_first of [true, false]) {
    expect(samePick({ ...pick, ask_first }, pick)).toBe(true);
    expect(samePick(pick, { ...pick, ask_first })).toBe(true);
    expect(samePick({ ...pick, ask_first }, { ...pick, model: 'another-model' })).toBe(false);
  }
});

it('still tells apart engine picks by the Code Project mode they carry', () => {
  const [, engine] = PICKS[3];
  expect(samePick({ ...engine, ask_first: true }, { ...engine, engine_permission_mode: 'full_access' })).toBe(false);
});

it.each(PICKS)('sends a Start box pick on %s with no ask_first, since the Mode sets its permission', (_name, pick) => {
  /* toStrictEqual also refuses an `ask_first` key added as undefined. */
  expect(startBoxPick(pick)).toStrictEqual(pick);
  expect(startBoxPick({ ...pick, ask_first: true })).toStrictEqual(pick);
  expect(startBoxPick({ ...pick, ask_first: false })).toStrictEqual(pick);
});

it.each(['max', 'ultra'])('restores an engine opening with its saved %s effort', async effort => {
  const pick = { harness: 'codex_engine', model: 'gpt-example', effort, ultracode: false } as const;
  const opening = { prefill_source: 'kind_of_work_table', prefill: { ...pick, launch_mode: null, mode: 'manual' } } as const;
  const record = { work_item_id: '00000012-0000-4000-8000-000000000012', ask_id: 'ask', opened_seq: 12, original_opening: true, state: 'approved',
    pick, opening, work_kind: 'debug', flow_agent: 'start_work', session_id: null };
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(record));
  expect(await readFirstStart('00000012-0000-4000-8000-000000000012', new AbortController().signal)).toEqual(record);
  expect(validStartPrefill({ ...opening, prefill: { ...opening.prefill, effort: 'turbo' } })).toBe(false);
});

it('reads a first start with no kind as Plan, and refuses one that names another first agent', async () => {
  const record = { work_item_id: '00000012-0000-4000-8000-000000000012', ask_id: 'ask', opened_seq: 1, original_opening: true, state: 'open',
    pick: { model: null, effort: null, ultracode: false }, work_kind: null, flow_agent: 'start_work', session_id: null };
  const signal = new AbortController().signal;
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(record));
  expect(await readFirstStart('00000012-0000-4000-8000-000000000012', signal)).toEqual(record);
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...record, flow_agent: 'pr_review' }));
  await expect(readFirstStart('00000012-0000-4000-8000-000000000012', signal)).rejects.toThrow();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...record, work_kind: 'chores' }));
  await expect(readFirstStart('00000012-0000-4000-8000-000000000012', signal)).rejects.toThrow();
});

it("reads a Codex tab hand-off's go with the session its setup reserved", async () => {
  const record = { work_item_id: '00000012-0000-4000-8000-000000000012', ask_id: 'ask', opened_seq: 12, original_opening: false, state: 'approved',
    pick: { harness: 'codex_tab', model: null, effort: 'high', ultracode: false }, work_kind: 'general', flow_agent: 'build',
    start_line: 'Build it.', session_id: 'reserved-session' };
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(record));
  expect(await readLaunchOpening('00000012-0000-4000-8000-000000000012', new AbortController().signal, 'ask')).toEqual(record);
});

/* Each kind's first Start launches its first agent: Review on Fix my PR,
   PR review on a PR review, and Plan on every other kind. */
it.each([
  ['pr_fix', 'review', 'start_work'], ['pr_review', 'pr_review', 'start_work'], ['feature', 'start_work', 'review'],
] as const)("reads a %s first Start whose agent is %s, and refuses one whose agent is %s", async (work_kind, agent, other) => {
  const record = { work_item_id: '00000012-0000-4000-8000-000000000012', ask_id: 'ask', opened_seq: 3, original_opening: true, state: 'open',
    pick: { model: null, effort: null, ultracode: false }, work_kind, flow_agent: agent, session_id: null };
  const signal = new AbortController().signal;
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(record));
  expect(await readFirstStart(record.work_item_id, signal)).toEqual(record);
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...record, flow_agent: other }));
  await expect(readFirstStart(record.work_item_id, signal)).rejects.toThrow('Unexpected first agent');
});

/* The sidecar reports the work item's own mode on every opening: Tests,
   Docs and Dependency update ship in Auto, as does no kind when "Mode for
   new work items" is Auto. */
describe("an opening of a work item in Auto", () => {
  const ID = '00000012-0000-4000-8000-000000000012';
  const pick = { harness: 'claude_code', model: null, effort: null, ultracode: false } as const;
  const opening = (mode: unknown) => ({ prefill_source: 'kind_of_work_table', prefill: { ...pick, launch_mode: 'own_login', mode } });
  const record = (mode: unknown) => ({ work_item_id: ID, ask_id: 'ask', opened_seq: 4, original_opening: true, state: 'open',
    pick, opening: opening(mode), work_kind: 'tests', flow_agent: 'start_work', session_id: null });
  const signal = new AbortController().signal;

  it.each(['manual', 'auto'])("reads the Start box's %s prefill", async mode => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(opening(mode)));
    expect(await readStartPrefill('p1', 'tests', signal)).toEqual(opening(mode));
  });

  it.each(['manual', 'auto'])("reads a Draft's reopened %s opening and a hand-off's", async mode => {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(record(mode)));
    expect(await readFirstStart(ID, signal)).toEqual(record(mode));
    const handoff = { ...record(mode), original_opening: false, flow_agent: 'build', start_line: 'Build it.' };
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(handoff));
    expect(await readLaunchOpening(ID, signal, 'ask')).toEqual(handoff);
  });

  it.each([['another mode', 'other'], ['no mode', undefined]])('refuses %s', async (_, mode) => {
    expect(validStartPrefill(opening(mode) as never)).toBe(false);
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(opening(mode)));
    await expect(readStartPrefill('p1', 'tests', signal)).rejects.toThrow();
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(record(mode)));
    await expect(readFirstStart(ID, signal)).rejects.toThrow();
  });
});

it("tells the person's own pick from the one the ask proposes, however each writes its harness, payer and modes", () => {
  const proposed = { harness: 'claude_code', launch_mode: null, model: 'claude-sonnet-5-5', effort: 'high', ultracode: false } as const;
  const same: FactoryStartPick = { model: 'claude-sonnet-5-5', effort: 'high', ultracode: false };
  expect(isOwnPick(same, proposed)).toBe(false);
  expect(isOwnPick({ ...same, harness: 'claude_code', launch_mode: 'own_login', ask_first: true }, proposed)).toBe(false);
  expect(isOwnPick({ ...same, harness: 'codex_engine', engine_permission_mode: 'workspace' }, { ...proposed, harness: 'codex_engine' })).toBe(false);
  expect(isOwnPick({ ...same, launch_mode: 'mindshub' }, proposed)).toBe(true);
  expect(isOwnPick({ ...same, effort: 'max' }, proposed)).toBe(true);
  expect(isOwnPick({ ...same, harness: 'codex_tab' }, proposed)).toBe(true);
});
