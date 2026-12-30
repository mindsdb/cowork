import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloseCheck } from '../agents/agentsRequests';
import { agent } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { forgetReportThenEnd, reportThenEnd, useReportThenEnd, useReportThenEndPhase } from './reportThenEnd';

const calls = vi.hoisted(() => ({ ask: vi.fn(), check: vi.fn(), end: vi.fn() }));
vi.mock('./subSessionRequests', () => ({ askForReport: calls.ask }));
vi.mock('../agents/agentsRequests', () => ({ readCloseCheck: calls.check, endAgent: calls.end }));

const SUB = 'sub-1';
const BEFORE = '2026-12-29T18:00:00Z', ASKED = '2026-12-29T19:00:00Z', ARRIVED = '2026-12-29T19:01:00Z';
const row = (fields: Partial<InboxAgent> = {}) => agent(SUB, 'w1', { flow_agent: 'sub_session', group: 'idle', state: 'idle', ...fields });
const report = (asked_at: string | null, arrived_at: string | null) => ({ sub_session_report: { asked_at, to: 'parent' as const, arrived_at } });
const quiet: CloseCheck = {
  session_id: SUB, name: 'sub-12', open_asks: [], running_turn: false, background_tasks: 0, recurring_crons: 0, pending_wakeups: 0, closes_question: false,
};
const ask = (ask_id: string) => ({ ask_id, kind: 'question', summary: 'Which?' });

function mount() {
  return renderHook(({ rows, live }) => {
    useReportThenEnd(rows, live);
    return useReportThenEndPhase(SUB);
  }, { initialProps: { rows: [row()], live: true } });
}
type View = ReturnType<typeof mount>;
const show = (view: View, fields: Partial<InboxAgent>, live = true) => act(async () => { view.rerender({ rows: [row(fields)], live }); });
const press = (fields: Partial<InboxAgent> = {}, check = quiet) => act(async () => { await reportThenEnd(row(fields), check); });

beforeEach(() => {
  calls.ask.mockResolvedValue({ kind: 'asked' });
  calls.check.mockResolvedValue(quiet);
  calls.end.mockResolvedValue({ ok: true });
});
afterEach(() => { act(() => forgetReportThenEnd(SUB)); vi.resetAllMocks(); });

describe('Report, then end', () => {
  it('ends the agent once the report it asked for arrived and the turn is over', async () => {
    const view = mount();
    await press();
    expect(view.result.current).toBe('waiting');
    await show(view, { ...report(ASKED, null), group: 'working' });
    await show(view, { ...report(ASKED, ARRIVED), group: 'working' });
    expect(calls.end).not.toHaveBeenCalled();
    await show(view, report(ASKED, ARRIVED));
    expect(calls.end.mock.calls).toEqual([[SUB, []]]);
    expect(view.result.current).toBeNull();
  });

  it('never ends on a report from before the press, a snapshot that is not live, or text on its way', async () => {
    const view = mount();
    await press(report(BEFORE, ARRIVED));
    await show(view, report(BEFORE, ARRIVED));
    await show(view, report(ASKED, ARRIVED), false);
    await show(view, { ...report(ASKED, ARRIVED), text_on_its_way: true });
    expect(calls.check).not.toHaveBeenCalled();
    expect(view.result.current).toBe('waiting');
  });

  it("doesn't wait when the ask didn't go out", async () => {
    calls.ask.mockResolvedValue({ kind: 'refused', reason: 'no_agent' });
    const view = mount();
    await press();
    expect(view.result.current).toBeNull();
  });

  it.each<[string, Partial<CloseCheck>]>([
    ['a question that came later', { open_asks: [ask('q1'), ask('q2')] }],
    ['more uncommitted files', { uncommitted_files: ['a.py', 'b.py'], uncommitted_count: 2 }],
  ])('stops at %s, which the person never agreed to lose', async (_case, later) => {
    calls.check.mockResolvedValue({ ...quiet, ...later });
    const view = mount();
    await press({}, { ...quiet, open_asks: [ask('q1')], uncommitted_files: ['a.py'], uncommitted_count: 1 });
    await show(view, report(ASKED, ARRIVED));
    expect(calls.end).not.toHaveBeenCalled();
    expect(view.result.current).toBe('changed');
  });

  it('ends with what the dialog named still open, by its ids', async () => {
    const named = { ...quiet, open_asks: [ask('q1')], uncommitted_files: ['a.py'], uncommitted_count: 1 };
    calls.check.mockResolvedValue(named);
    const view = mount();
    await press({}, named);
    await show(view, report(ASKED, ARRIVED));
    expect(calls.end.mock.calls).toEqual([[SUB, ['q1']]]);
  });

  it('waits on when a turn started since the snapshot', async () => {
    calls.check.mockResolvedValueOnce({ ...quiet, running_turn: true });
    const view = mount();
    await press();
    await show(view, report(ASKED, ARRIVED));
    expect(view.result.current).toBe('waiting');
    await show(view, { ...report(ASKED, ARRIVED), group: 'working' });
    await show(view, report(ASKED, ARRIVED));
    expect(calls.end).toHaveBeenCalledOnce();
  });

  it.each([['failed', 'failed'], ['close_check_changed', 'changed'], ['not_found', null]])('says how a refused end went (%s)', async (reason, phase) => {
    calls.end.mockResolvedValue({ ok: false, reason });
    const view = mount();
    await press();
    await show(view, report(ASKED, ARRIVED));
    expect(view.result.current).toBe(phase);
  });

  it('says so when the last check fails, and ends nothing', async () => {
    calls.check.mockRejectedValue(new Error('offline'));
    const view = mount();
    await press();
    await show(view, report(ASKED, ARRIVED));
    expect(view.result.current).toBe('failed');
    expect(calls.end).not.toHaveBeenCalled();
  });

  it('forgets an agent that ended another way, and one the person dropped while its last check ran', async () => {
    const view = mount();
    await press();
    await show(view, { group: 'ended' });
    expect(view.result.current).toBeNull();
    let answer!: (check: CloseCheck) => void;
    calls.check.mockReturnValue(new Promise<CloseCheck>(resolve => { answer = resolve; }));
    await press();
    await show(view, report(ASKED, ARRIVED));
    act(() => forgetReportThenEnd(SUB));
    await act(async () => { answer(quiet); });
    expect(calls.end).not.toHaveBeenCalled();
  });
});
