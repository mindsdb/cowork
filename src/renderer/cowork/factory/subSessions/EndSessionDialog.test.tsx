import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTranslator } from '../../../lib/i18n';
import { EndAgentConfirm } from '../agents/EndAgentConfirm';
import type { CloseCheck } from '../agents/agentsRequests';
import { agent, snapshot, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { forgetReportThenEnd, useReportThenEnd } from './reportThenEnd';
import { SendReportButton } from './SendReportButton';
import { sessionOf } from './sessionFixtures';
import type { ReportAsked } from './subSessionRequests';

const calls = vi.hoisted(() => ({ ask: vi.fn(), check: vi.fn(), end: vi.fn() }));
vi.mock('./subSessionRequests', () => ({ askForReport: calls.ask }));
vi.mock('../agents/agentsRequests', async importOriginal => ({
  ...await importOriginal<typeof import('../agents/agentsRequests')>(), readCloseCheck: calls.check, endAgent: calls.end,
}));

const ID = workItemUuid(1);
const ASKED = '2026-12-29T19:00:00Z', ARRIVED = '2026-12-29T19:01:00Z';
const build = agent('build', ID, { group: 'working', state: 'working' });
const endedBuild = agent('build', ID, { group: 'ended', state: 'done' });
const row = (fields: Partial<InboxAgent> = {}) => sessionOf('build', ID, [1], { group: 'idle', state: 'idle', ...fields });
const checked: CloseCheck = {
  session_id: 's1', name: 'session-3f9a1c2e-1', open_asks: [], running_turn: false, background_tasks: 0, recurring_crons: 0, pending_wakeups: 0,
  closes_question: false, uncommitted_files: ['tests/restart.spec.ts', 'scripts/replay.ts'], uncommitted_count: 2,
};
const onClose = vi.fn(), onEnded = vi.fn();
/* Each answer that asked for no report, and what the person reads. */
const FAILURES: [ReportAsked, string][] = [
  [{ kind: 'failed' }, 'Couldn’t ask for its report. Try again.'],
  [{ kind: 'refused', reason: 'no_agent' }, 'It isn’t running, so it can’t send a report.'],
  [{ kind: 'refused', reason: 'not_found' }, 'Cowork couldn’t find Session 1. It may have ended already.'],
  ...(['agent_stopped', 'folder_moved', 'queue_full'] as const).map((reason): [ReportAsked, string] =>
    [{ kind: 'refused', reason }, sharedTranslator('factory')('asks.kept.refusals.' + reason)]),
  [{ kind: 'refused', reason: 'dialog_open' }, 'Couldn’t ask for its report. Try again.'],
];

function Window({ session, parent = build }: { session: InboxAgent; parent?: InboxAgent }) {
  useReportThenEnd([parent, session], true);
  return <InboxSnapshotProvider value={snapshot({ sessions: [parent, session] })}>
    <EndAgentConfirm sessionId="s1" name="Session 1" handle="session-3f9a1c2e-1" onClose={onClose} onEnded={onEnded} />
  </InboxSnapshotProvider>;
}
async function open(session = row(), parent = build) {
  const view = render(<Window session={session} parent={parent} />);
  await screen.findByText(/uncommitted file/);
  return { show: (next: InboxAgent) => act(async () => { view.rerender(<Window session={next} parent={parent} />); }) };
}
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  calls.ask.mockResolvedValue({ kind: 'asked' });
  calls.check.mockResolvedValue(checked);
  calls.end.mockResolvedValue({ ok: true });
});
afterEach(() => { act(() => forgetReportThenEnd('s1')); vi.resetAllMocks(); });

describe('End agent on a session', () => {
  it('offers its report first and names the files the end loses', async () => {
    await open();
    expect(screen.getByRole('dialog', { name: 'End Session 1?' })).toBeInTheDocument();
    expect(screen.getByText('It hasn’t sent Build a report yet. Build keeps working either way.')).toBeInTheDocument();
    expect(screen.getByText('2 uncommitted files will be lost.')).toBeInTheDocument();
    expect(screen.getByText('scripts/replay.ts')).toBeInTheDocument();
    await userEvent.click(button('End without report'));
    expect(calls.ask).not.toHaveBeenCalled();
    expect(calls.end).toHaveBeenCalledWith('s1', []);
    expect(onEnded).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('waits for the report, then ends', async () => {
    const view = await open();
    await userEvent.click(button('Send report, then end'));
    expect(screen.getByText('Waiting for its report')).toBeInTheDocument();
    expect(screen.getByText('It ends when Build gets it.')).toBeInTheDocument();
    expect(button('End now without report')).toBeEnabled();
    expect(calls.end).not.toHaveBeenCalled();
    await view.show(row({ sub_session_report: { asked_at: ASKED, to: 'parent', arrived_at: ARRIVED } }));
    expect(calls.end).toHaveBeenCalledWith('s1', []);
    await view.show(row({ group: 'ended', state: 'done' }));
    expect(onEnded).toHaveBeenCalledOnce();
  });

  it('keeps the session when the person cancels the wait', async () => {
    const view = await open();
    await userEvent.click(button('Send report, then end'));
    await userEvent.click(button('Cancel'));
    expect(onClose).toHaveBeenCalledOnce();
    await view.show(row({ sub_session_report: { asked_at: ASKED, to: 'parent', arrived_at: ARRIVED } }));
    expect(calls.end).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<InboxAgent>, string]>([
    ['is stopped', { group: 'stopped', state: 'stopped' }, 'It isn’t running, so it can’t send a report.'],
    ['waits for an answer', { group: 'needs_you', state: 'needs_you' }, 'It’s waiting for your answer, so it can’t send a report.'],
  ])('offers only the end when the session %s', async (_, fields, why) => {
    await open(row(fields));
    expect(screen.getByText(why)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send report, then end' })).toBeNull();
    expect(button('End without report')).toBeEnabled();
  });

  it('ends as any agent does once it reported', async () => {
    await open(row({ sub_session_report: { asked_at: ASKED, to: 'parent', arrived_at: ARRIVED } }));
    expect(screen.queryByRole('button', { name: 'Send report, then end' })).toBeNull();
    expect(button('End agent')).toBeEnabled();
  });

  it('says that the report goes in the findings once the agent it was started from has ended', async () => {
    await open(row(), endedBuild);
    expect(screen.getByText('It hasn’t written a report yet. Build has ended, so the report goes in the findings.')).toBeInTheDocument();
    await userEvent.click(button('Send report, then end'));
    expect(screen.getByText('It ends when the report is in the findings.')).toBeInTheDocument();
  });

  it.each([
    ['findings', 'Its report is in the findings.'],
    ['parent', 'It sent Build its report. Build has ended.'],
  ] as const)('never says an ended Build keeps working after a report to its %s', async (to, line) => {
    await open(row({ sub_session_report: { asked_at: ASKED, to, arrived_at: ARRIVED } }), endedBuild);
    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it.each(FAILURES)('says why the report could not be asked for (%o)', async (asked, line) => {
    calls.ask.mockResolvedValue(asked);
    await open();
    await userEvent.click(button('Send report, then end'));
    expect(screen.getByRole('alert')).toHaveTextContent(line);
    expect(calls.end).not.toHaveBeenCalled();
  });

  const working = { group: 'working', state: 'working', state_since: '2026-12-29T19:00:05Z' } as const;
  const asked = { sub_session_report: { asked_at: ASKED, to: 'parent' as const, arrived_at: null } };

  it.each<[string, Partial<InboxAgent>, string, boolean]>([
    ['its turn ended without one', { ...asked, state_since: '2026-12-29T19:00:30Z' }, 'It finished without sending a report.', true],
    ['its line never reached it', {}, 'Couldn’t ask for its report. Try again.', true],
    ['it needs an answer', { ...asked, group: 'needs_you', state: 'needs_you' }, 'It’s waiting for your answer, so it can’t send a report.', false],
    ['it stopped', { ...asked, group: 'stopped', state: 'stopped' }, 'It isn’t running, so it can’t send a report.', false],
  ])('stops waiting for a report that can’t come, with the reason: %s', async (_name, next, line, again) => {
    const view = await open();
    await userEvent.click(button('Send report, then end'));
    await view.show(row({ ...asked, ...working }));
    expect(screen.getByText('Waiting for its report')).toBeInTheDocument();
    calls.check.mockResolvedValue({ ...checked, uncommitted_files: ['later.py'], uncommitted_count: 1 });
    await view.show(row(next));
    expect(screen.queryByText('Waiting for its report')).toBeNull();
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(await screen.findByText('later.py')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Send report, then end' })).toHaveLength(again ? 1 : 0);
    expect(button('End without report')).toBeEnabled();
    expect(calls.end).not.toHaveBeenCalled();
  });

  it('offers another report when the session worked on after the last one', async () => {
    const sent = { sub_session_report: { asked_at: ASKED, to: 'parent' as const, arrived_at: ARRIVED } };
    await open(row({ ...sent, ...working, state_since: '2026-12-29T19:05:00Z' }));
    expect(screen.getByText('It has worked since it sent that report.')).toBeInTheDocument();
    expect(button('End agent')).toBeEnabled();
    await userEvent.click(button('Send report, then end'));
    expect(calls.ask).toHaveBeenCalledOnce();
    expect(screen.getByText('Waiting for its report')).toBeInTheDocument();
  });

  it('names the folders Cowork couldn’t read', async () => {
    calls.check.mockResolvedValue({ ...checked, uncommitted_count: 21, unread_folders: ['api'] });
    await open();
    expect(screen.getByText('and 19 more')).toBeInTheDocument();
    expect(screen.getByText('Cowork couldn’t read this folder. Uncommitted files in it will be lost.')).toBeInTheDocument();
    expect(screen.getByText('api')).toBeInTheDocument();
  });
});

describe('Send report to Build', () => {
  it('asks once, waits while the session writes it, and can ask a session at rest again', async () => {
    const { rerender } = render(<SendReportButton agent={row()} parent={build} />);
    await userEvent.click(button('Send report to Build'));
    expect(calls.ask).toHaveBeenCalledOnce();
    const asked = { sub_session_report: { asked_at: ASKED, to: 'parent' as const, arrived_at: null } };
    rerender(<SendReportButton agent={row({ ...asked, group: 'working', state: 'working' })} parent={build} />);
    await userEvent.click(button('Waiting for its report'));
    expect(calls.ask).toHaveBeenCalledOnce();
    rerender(<SendReportButton agent={row(asked)} parent={build} />);
    expect(button('Send report to Build')).not.toHaveAttribute('aria-disabled');
  });

  it('adds the report to the findings once Build has ended', async () => {
    render(<SendReportButton agent={row()} parent={endedBuild} />);
    await userEvent.click(button('Add report to the findings'));
    expect(calls.ask).toHaveBeenCalledOnce();
  });

  it.each(FAILURES)('says why it could not ask (%o)', async (asked, line) => {
    calls.ask.mockResolvedValue(asked);
    render(<SendReportButton agent={row()} parent={build} />);
    await userEvent.click(button('Send report to Build'));
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
  });

  it('is off while the session waits for an answer', async () => {
    render(<SendReportButton agent={row({ group: 'needs_you', state: 'needs_you' })} parent={build} />);
    await userEvent.click(button('Send report to Build'));
    expect(calls.ask).not.toHaveBeenCalled();
  });
});
