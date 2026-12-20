import { describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { launchHarness, readFirstStart, readLaunchOpening, samePick, startBoxPick, validPick, validStartPrefill } from './firstStart';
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
  expect(validStartPrefill({ ...opening, prefill: { ...opening.prefill, launch_mode: 'own_login' } })).toBe(false);

  expect(launchHarness(tab)).toEqual({ harness: 'codex_tab' });
  expect(launchHarness({ ...tab, harness: 'codex_engine' })).toEqual({});
  expect(launchHarness({ model: null, effort: null, ultracode: false })).toEqual({});
});

it("matches a recorded Claude Code go whatever ask_first its Mode recorded, and still tells a Codex pick's ask_first apart", () => {
  const claude = { model: 'opus', effort: 'xhigh', ultracode: true } as const;
  /* Manual records ask_first true and Auto false; the window sends none. */
  expect(samePick({ ...claude, ask_first: true }, claude)).toBe(true);
  expect(samePick({ ...claude, harness: 'claude_code', ask_first: false }, claude)).toBe(true);
  expect(samePick({ ...claude, ask_first: true }, { ...claude, model: 'sonnet' })).toBe(false);
  const tab = { harness: 'codex_tab', model: null, effort: 'ultra', ultracode: false } as const;
  expect(samePick({ ...tab, ask_first: true }, tab)).toBe(false);
  expect(samePick({ ...tab, ask_first: true }, { ...tab, ask_first: true })).toBe(true);
  const engine = { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'medium', ultracode: false, engine_permission_mode: 'supervised' } as const;
  expect(samePick({ ...engine, ask_first: true }, engine)).toBe(false);
});

it('sends a Claude Code pick with no ask_first, since the Mode sets its permission mode, and a Codex pick as it is', () => {
  const claude = { model: 'opus', effort: 'xhigh', ultracode: true } as const;
  /* toStrictEqual also refuses an `ask_first` key added as undefined. */
  expect(startBoxPick(claude)).toStrictEqual(claude);
  expect(startBoxPick({ ...claude, ask_first: true })).toStrictEqual(claude);
  expect(startBoxPick({ ...claude, harness: 'claude_code', ask_first: false })).toStrictEqual({ ...claude, harness: 'claude_code' });
  expect(startBoxPick({ ...claude, harness: 'claude_code', launch_mode: 'mindshub', ask_first: true }))
    .toStrictEqual({ ...claude, harness: 'claude_code', launch_mode: 'mindshub' });

  const engine = { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'medium', ultracode: false, engine_permission_mode: 'supervised' } as const;
  const tab = { harness: 'codex_tab', model: null, effort: 'ultra', ultracode: false } as const;
  expect(startBoxPick(engine)).toStrictEqual(engine);
  expect(startBoxPick({ ...engine, ask_first: true })).toStrictEqual({ ...engine, ask_first: true });
  expect(startBoxPick(tab)).toStrictEqual(tab);
  expect(startBoxPick({ ...tab, ask_first: true })).toStrictEqual({ ...tab, ask_first: true });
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

it('reads a first start with no kind as Start work, and refuses one that names another first agent', async () => {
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
   PR review on a PR review, and Start work on every other kind. */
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
