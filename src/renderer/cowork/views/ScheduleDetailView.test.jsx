// Characterization tests for one schedule's detail page: they pin the runs
// fetch, loading and empty states, run rows (open, manual badge, error,
// notes), the facts line, the prompt, and the header actions (pause, run now,
// edit, delete with confirm, breadcrumb back), so the refactor can restyle the
// page without changing what it does. Queries go by role, label and visible
// text, never by class.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import ToastProvider from '../components/ui/Toast';
import userEvent from '@testing-library/user-event';

vi.mock('../api', () => ({
  fetchScheduleRuns: vi.fn(),
  fetchTeamsBotConnection: vi.fn().mockRejectedValue(new Error('Not found')),
}));

import { fetchScheduleRuns } from '../api';
import ScheduleDetailView, { runDay } from './ScheduleDetailView';

const PROJECTS = [{ id: 'proj-metrics', name: 'metrics', display_name: 'Metrics' }];
const TASK = {
  id: 's1', title: 'Weekly metrics', prompt: 'Summarize the KPIs', cadence: 'weekly', enabled: true, state: 'active',
  projectId: 'proj-metrics', model: 'gpt-x', nextRunAt: '2026-10-09T09:00:00Z',
};
const RUNS = [
  { id: 'run-3', status: 'failed', startedAt: '2026-10-01T09:00:00Z', durationMs: 500, error: 'Tool timed out', conversationId: 'conv-3' },
  { id: 'run-2', status: 'success', startedAt: '2026-09-30T09:00:00Z', durationMs: 2500, isManual: true, conversationId: 'conv-2' },
  { id: 'run-1', status: 'success', startedAt: '2026-09-29T09:00:00Z', durationMs: 1000 },
];

function setup(overrides = {}) {
  const props = {
    task: TASK,
    projects: PROJECTS,
    agentLabel: 'Anton',
    onBack: vi.fn(),
    onOpenRunSession: vi.fn(),
    onUpdate: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    onPause: vi.fn().mockResolvedValue(undefined),
    onResume: vi.fn().mockResolvedValue(undefined),
    onRunNow: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { ...render(<ScheduleDetailView {...props} />, { wrapper: ToastProvider }), props, user: userEvent.setup() };
}

beforeEach(() => {
  vi.mocked(fetchScheduleRuns).mockReset();
  vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: RUNS });
});

describe('ScheduleDetailView — runs', () => {
  it('fetches runs for the schedule and shows Loading… until they arrive', async () => {
    let resolve;
    vi.mocked(fetchScheduleRuns).mockReturnValue(new Promise((r) => { resolve = r; }));
    setup();
    expect(fetchScheduleRuns).toHaveBeenCalledWith('s1', { limit: 100 });
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    resolve({ runs: RUNS });
    expect(await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ })).toHaveLength(2);
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('lists each run with its manual note and error, and opens its conversation', async () => {
    const { user, props } = setup();
    const open = await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(screen.getByText('Manual')).toBeInTheDocument();
    // A failure's reason is on its status, and named when opening the run.
    expect(screen.getByLabelText('Failed: Tool timed out')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Open the failed run from .*: Tool timed out$/ })).toBeInTheDocument();
    expect(screen.getByText('Tool timed out')).toBeInTheDocument();
    // A run with no conversation offers nothing to open.
    expect(open).toHaveLength(2);
    await user.click(open[1]);
    expect(props.onOpenRunSession).toHaveBeenCalledWith('conv-2');
  });

  it('titles the page with the task, under a trail back to the list', async () => {
    const { user, props } = setup();
    expect(screen.getByRole('heading', { level: 1, name: 'Weekly metrics' })).toBeInTheDocument();
    await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Scheduled Tasks' }));
    expect(props.onBack).toHaveBeenCalled();
  });

  it('shows older runs on request', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      id: `r${i}`, status: 'success', startedAt: new Date(Date.UTC(2026, 8, 30 - i, 9)).toISOString(), conversationId: `c${i}`,
    }));
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: many });
    const { user } = setup();
    expect(await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ })).toHaveLength(20);
    await user.click(screen.getByRole('button', { name: 'Show older runs' }));
    expect(screen.getAllByRole('button', { name: /^Open the (failed )?run from/ })).toHaveLength(25);
  });

  it('shows an empty state when there are no runs', async () => {
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: [] });
    setup();
    expect(await screen.findByText(/No runs yet\. Click Run now/)).toBeInTheDocument();
  });

  it('treats a failed runs fetch as no runs', async () => {
    vi.mocked(fetchScheduleRuns).mockRejectedValue(new Error('boom'));
    setup();
    expect(await screen.findByText(/No runs yet\. Click Run now/)).toBeInTheDocument();
  });
});

describe('ScheduleDetailView — header and summary', () => {
  it('states the schedule in words and its project, and only the settings that were changed', async () => {
    const connectors = [{ engine: 'gmail', name: 'work' }, { engine: 'linear', name: 'main' }];
    const { unmount } = setup({ task: { ...TASK, model: 'default', disabledConnections: [] }, connectors });
    const facts = () => screen.getByLabelText('Schedule');
    expect(facts()).toHaveTextContent(/^Every Friday at 9:00 AM.*ProjectMetrics$/);
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    unmount();

    setup({ task: { ...TASK, deliverToTeams: true, disabledConnections: [{ engine: 'linear', name: 'main' }] }, connectors });
    expect(facts()).toHaveTextContent(/ProjectMetricsModelgpt-x1 of 2 connectionsSends results to Teams$/);
  });

  it('shows the prompt as instructions to copy, keeping its line breaks', async () => {
    setup({ task: { ...TASK, prompt: 'First line\nSecond line' } });
    expect(screen.getByRole('heading', { level: 2, name: 'Instructions' })).toBeInTheDocument();
    expect(screen.getByTestId('prompt-text').querySelector('br')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Copy: Instructions' })).toBeInTheDocument();
  });

  it('names a pinned model by its catalog name', () => {
    setup({ models: [{ id: 'gpt-x', name: 'GPT X' }] });
    expect(screen.getByText('GPT X')).toBeInTheDocument();
  });

  it('re-reads the runs until a Teams delivery settles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const sending = { ...RUNS[1], id: 'r-s', teamsDelivery: 'sending' };
      vi.mocked(fetchScheduleRuns)
        .mockResolvedValueOnce({ runs: [sending] })
        .mockResolvedValue({ runs: [{ ...sending, teamsDelivery: 'delivered' }] });
      setup({ task: { ...TASK, deliverToTeams: true } });
      expect(await screen.findByText('Sending to Teams…')).toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(3500);

      expect(await screen.findByText('Sent to Teams')).toBeInTheDocument();
      const calls = vi.mocked(fetchScheduleRuns).mock.calls.length;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(vi.mocked(fetchScheduleRuns).mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says how posting each run's result to Teams went", async () => {
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: [
      { ...RUNS[0], id: 'r-a', teamsDelivery: 'delivered' },
      { ...RUNS[1], id: 'r-b', teamsDelivery: 'failed' },
      { ...RUNS[2], id: 'r-c', teamsDelivery: 'unknown' },
      { ...RUNS[2], id: 'r-d', startedAt: '2026-09-28T09:00:00Z', teamsDelivery: null },
    ] });
    setup();

    expect(await screen.findByText('Sent to Teams')).toBeInTheDocument();
    expect(screen.getByText('Not sent to Teams')).toBeInTheDocument();
    expect(screen.getByText('May not have reached Teams')).toBeInTheDocument();
    expect(screen.getAllByText(/Teams/)).toHaveLength(3);
  });
  it('says when a run used the default because its model was unavailable', async () => {
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: [{ ...RUNS[1], unavailableModel: 'gpt-x' }] });
    const { user } = setup({ models: [{ id: 'gpt-x', name: 'GPT X' }] });
    const note = await screen.findByText('Default model');
    await user.hover(note);
    expect(await screen.findByText("GPT X isn't available, so this run used your default model.")).toBeInTheDocument();
  });

  it('names the databases a run lost since its last run', async () => {
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: [
      { ...RUNS[1], datasourceLost: [{ id: 69, name: 'Sales warehouse' }] },
    ] });
    const { user } = setup();
    const note = await screen.findByText('A database was unavailable');
    await user.hover(note);
    expect(await screen.findByText('Sales warehouse was not available for this run.')).toBeInTheDocument();
  });

  it('says nothing about databases for a run that lost none, or could not tell', async () => {
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: [
      { ...RUNS[1], id: 'none', datasourceLost: [] },
      { ...RUNS[2], id: 'unknown', datasourceLost: null },
    ] });
    setup();
    // Runs that went fine carry no state, so wait for the rows themselves.
    await waitFor(() => expect(document.querySelectorAll('[class~="group/item"]')).toHaveLength(2));
    expect(screen.queryByTestId('connections-lost')).toBeNull();
  });

  it('marks a run that started well after its slot as late', async () => {
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: [
      { ...RUNS[2], id: 'late', slotAt: '2026-09-29T08:30:00Z' },
      { ...RUNS[1], id: 'on-time', slotAt: '2026-09-30T08:59:30Z' },
    ] });
    const { user } = setup();
    const notes = await screen.findAllByText('Late');
    expect(notes).toHaveLength(1);
    await user.hover(notes[0]);
    expect(await screen.findByText(/^Due .+\. (MindsHub was closed|The server was down)/)).toBeInTheDocument();
  });

  it('goes back from the breadcrumb', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: /Scheduled Tasks/ }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it('runs now, showing Running… while the run starts', async () => {
    let resolve;
    const onRunNow = vi.fn(() => new Promise((r) => { resolve = r; }));
    const { user } = setup({ onRunNow });
    await user.click(screen.getByRole('button', { name: 'Run now' }));
    expect(onRunNow).toHaveBeenCalledWith('s1');
    expect(screen.getByRole('button', { name: 'Running…' })).toBeDisabled();
    resolve();
    expect(await screen.findByRole('button', { name: 'Run now' })).toBeEnabled();
  });

  it('shows the error when an action fails', async () => {
    const { user } = setup({ onRunNow: vi.fn().mockRejectedValue(new Error('Runner offline')) });
    await user.click(screen.getByRole('button', { name: 'Run now' }));
    expect(await screen.findByText('Runner offline')).toBeInTheDocument();
  });

  it('pauses from the menu, and resumes a paused schedule from the header', async () => {
    const { user, props, unmount } = setup();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Pause' }));
    expect(props.onPause).toHaveBeenCalledWith('s1');
    unmount();

    const paused = setup({ task: { ...TASK, enabled: false, state: 'paused' } });
    expect(screen.getByText('Paused')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run now' })).not.toBeInTheDocument();
    await paused.user.click(screen.getByRole('button', { name: 'Resume' }));
    expect(paused.props.onResume).toHaveBeenCalledWith('s1');
    // Running once without resuming is still there.
    await paused.user.click(screen.getByRole('button', { name: 'More actions' }));
    await paused.user.click(await screen.findByRole('menuitem', { name: 'Run now' }));
    expect(paused.props.onRunNow).toHaveBeenCalledWith('s1');
  });

  it('opens the edit form from the overflow menu', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(await screen.findByText('Edit scheduled task')).toBeInTheDocument();
  });

  it('deletes only after confirming, and Keep cancels', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete scheduled task?')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(props.onDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(props.onDelete).toHaveBeenCalledWith('s1');
  });

  it('offers a way back when the schedule is missing', async () => {
    const { user, props } = setup({ task: null });
    expect(screen.getByText(/Schedule not found\./)).toBeInTheDocument();
    expect(fetchScheduleRuns).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Back to scheduled tasks' }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });
});

describe('ScheduleDetailView — auto-pause', () => {
  const AUTO_PAUSED = {
    ...TASK, enabled: false, state: 'auto_paused', autoPausedAt: '2026-10-14T09:00:00Z', consecutiveFailures: 3,
    lastError: 'Run did not complete — open the run’s task for details.',
  };

  it('explains an auto-pause and resumes from the alert', async () => {
    const { props, user } = setup({ task: AUTO_PAUSED });
    const alert = await screen.findByText('Paused after 3 failed runs in a row');
    const box = alert.closest('[role="alert"]') || alert.parentElement.parentElement;
    expect(within(box).getByText(AUTO_PAUSED.lastError)).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'Resume' }));
    expect(props.onResume).toHaveBeenCalledWith('s1');
  });

  it('shows no auto-pause alert for a schedule the user paused', async () => {
    setup({ task: { ...TASK, enabled: false, state: 'paused' } });
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(screen.queryByText(/failed runs in a row/)).not.toBeInTheDocument();
  });
});

describe('ScheduleDetailView — how the last run went', () => {
  const failed = (outcome, extra = {}) => ({
    id: 'run-9', status: 'failed', outcome, error: 'The provider is overloaded.', conversationId: 'conv-9', ...extra,
  });

  it('counts opening an auto-paused schedule as reviewing that pause, once', async () => {
    const task = { ...TASK, enabled: false, state: 'auto_paused', autoPausedAt: '2026-10-14T09:00:00Z' };
    const { props, rerender } = setup({ task, onReviewedAutoPause: vi.fn() });
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(props.onReviewedAutoPause).toHaveBeenCalledWith(task);
    rerender(<ScheduleDetailView {...props} task={{ ...task }} />);
    expect(props.onReviewedAutoPause).toHaveBeenCalledTimes(1);
  });

  it('opens the run that led to an auto-pause', async () => {
    const task = {
      ...TASK, enabled: false, state: 'auto_paused', autoPausedAt: '2026-10-14T09:00:00Z',
      consecutiveFailures: 3, lastRun: failed('failed_during_execution'),
    };
    const { props, user } = setup({ task });
    const box = (await screen.findByText('Paused after 3 failed runs in a row')).closest('[role="alert"]');
    expect(within(box).getByText(/Resume turns the schedule back on and may catch up a pending run/)).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'Review run' }));
    expect(props.onOpenRunSession).toHaveBeenCalledWith('conv-9');
  });

  it.each(['failed_during_execution', 'interrupted', 'uncertain'])(
    'says a run that ended %s may have acted, and offers review before running again',
    async (outcome) => {
      const { props, user } = setup({ task: { ...TASK, state: 'active', lastRun: failed(outcome) } });
      const box = (await screen.findByText('The last run stopped partway')).closest('[role="alert"]');
      expect(within(box).getByText(/Some of its actions may have completed/)).toBeInTheDocument();
      await user.click(within(box).getByRole('button', { name: 'Run again' }));
      expect(props.onRunNow).toHaveBeenCalledWith('s1');
    },
  );

  it('says a run stopped at a limit, with its reason, and opens Settings to raise it', async () => {
    const lastRun = failed('stopped_at_limit', { error: 'Run reached its step limit and stopped before it finished.' });
    const { props, user } = setup({ task: { ...TASK, state: 'active', lastRun }, onOpenSettings: vi.fn() });
    const box = (await screen.findByText('The last run stopped at a limit')).closest('[role="alert"]');
    expect(within(box).getByText('Run reached its step limit and stopped before it finished.')).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'Open Settings' }));
    expect(props.onOpenSettings).toHaveBeenCalledWith('agent');
    await user.click(within(box).getByRole('button', { name: 'Review run' }));
    expect(props.onOpenRunSession).toHaveBeenCalledWith('conv-9');
    await user.click(within(box).getByRole('button', { name: 'Run again' }));
    expect(props.onRunNow).toHaveBeenCalledWith('s1');
  });

  it('keeps the Settings shortcut when repeated limit stops auto-pause the task', async () => {
    const lastRun = failed('stopped_at_limit', { error: 'Raise Max Steps per Task in Settings to let it do more.' });
    const { props, user } = setup({ task: {
      ...TASK, enabled: false, state: 'auto_paused', consecutiveFailures: 3,
      autoPausedAt: '2026-10-14T09:00:00Z', lastRun,
    }, onOpenSettings: vi.fn() });
    const box = (await screen.findByText('Paused after 3 failed runs in a row')).closest('[role="alert"]');
    expect(within(box).getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(within(box).getByRole('button', { name: 'Review run' })).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'Open Settings' }));
    expect(props.onOpenSettings).toHaveBeenCalledWith('agent');
  });

  it('labels a run that stopped at a limit in the run list', async () => {
    vi.mocked(fetchScheduleRuns).mockResolvedValue({
      runs: [{ id: 'run-4', status: 'failed', outcome: 'stopped_at_limit', startedAt: '2026-10-02T09:00:00Z', error: 'Run reached its step limit.' }],
    });
    setup();
    expect(await screen.findByRole('img', { name: /^Stopped at a limit/ })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /^Failed/ })).not.toBeInTheDocument();
  });

  it('says a run whose changes went unapproved, and offers the run and Run again, not Settings', async () => {
    const lastRun = failed('writes_refused', { error: 'Run stopped short: a change needed approval.' });
    const { props, user } = setup({ task: { ...TASK, state: 'active', lastRun }, onOpenSettings: vi.fn() });
    const box = (await screen.findByText('The last run’s changes weren’t approved')).closest('[role="alert"]');
    expect(within(box).getByText('Run stopped short: a change needed approval.')).toBeInTheDocument();
    expect(within(box).queryByRole('button', { name: 'Open Settings' })).not.toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'Review run' }));
    expect(props.onOpenRunSession).toHaveBeenCalledWith('conv-9');
    await user.click(within(box).getByRole('button', { name: 'Run again' }));
    expect(props.onRunNow).toHaveBeenCalledWith('s1');
  });

  it.each([
    ['success', 'partial_refusal', 'Partly completed', 'The assistant completed part of this task and declined the rest.'],
    ['failed', 'task_refused', 'Declined', 'The assistant declined this task.'],
  ])('labels %s runs with their specific %s outcome', async (status, outcome, label, title) => {
    const lastRun = { ...failed(outcome), status, error: null };
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: [lastRun] });
    setup({ task: { ...TASK, state: 'active', lastRun } });
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(await screen.findAllByText(label)).not.toHaveLength(0);
    expect(screen.queryByText('Needs your answer')).not.toBeInTheDocument();
  });

  it('opens the original conversation when a scheduled run needs an answer', async () => {
    const lastRun = failed('waiting_for_user');
    vi.mocked(fetchScheduleRuns).mockResolvedValue({ runs: [lastRun] });
    const { props, user } = setup({ task: { ...TASK, lastRun } });
    const alert = (await screen.findByText('The last run needs your answer')).closest('[role="alert"]');
    expect(await screen.findByRole('img', { name: /^Needs your answer/ })).toBeInTheDocument();
    await user.click(within(alert).getByRole('button', { name: 'Review run' }));
    expect(props.onOpenRunSession).toHaveBeenCalledWith('conv-9');
  });

  it('labels a run whose changes went unapproved in the run list', async () => {
    vi.mocked(fetchScheduleRuns).mockResolvedValue({
      runs: [{ id: 'run-5', status: 'failed', outcome: 'writes_refused', startedAt: '2026-10-02T09:00:00Z', error: 'Run stopped short.' }],
    });
    setup();
    expect(await screen.findByRole('img', { name: /^Not approved/ })).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /^Failed/ })).not.toBeInTheDocument();
  });

  it('offers no Run again while a run is still going', async () => {
    setup({ task: { ...TASK, state: 'active', running: true, lastRun: failed('interrupted') } });
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(screen.queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
  });

  it('offers no Run again when a run failed before work began', async () => {
    setup({ task: { ...TASK, state: 'active', lastRun: failed('failed_before_execution') } });
    const box = (await screen.findByText('The last run failed')).closest('[role="alert"]');
    expect(within(box).queryByRole('button', { name: 'Run again' })).not.toBeInTheDocument();
  });

  it('shows a one-off’s failure though its run disabled it', async () => {
    setup({
      task: { ...TASK, cadence: 'once', enabled: false, state: 'done', lastRun: failed('failed_before_execution', { error: 'That model isn’t available.' }) },
    });
    const box = (await screen.findByText('The last run failed')).closest('[role="alert"]');
    expect(within(box).getByText('That model isn’t available.')).toBeInTheDocument();
  });

  it('says nothing when the last run succeeded', async () => {
    setup({ task: { ...TASK, state: 'active', lastRun: { id: 'run-1', status: 'success' } } });
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ScheduleDetailView — controls by state', () => {
  it('says what happens when a recurring task misses its time', async () => {
    const nextRunAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const { user } = setup({ task: { ...TASK, nextRunAt } });
    await user.hover(screen.getByText(/^Next run/));
    expect(await screen.findByText(/runs once when it’s back, for the latest time it missed in the last 7 days/)).toBeInTheDocument();
  });

  it.each([
    ['recurring', { cadence: 'daily', enabled: false }],
    ['one-off', { cadence: 'once', enabled: false }],
  ])('says a %s task that can never run can\'t run, with nothing to resume or run', async (_kind, fields) => {
    setup({ task: { ...TASK, ...fields, state: 'disabled', actions: [] } });
    const box = (await screen.findByText('This task can’t run')).closest('[role="alert"]');
    expect(within(box).getByText(/can’t be found/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Run now' })).not.toBeInTheDocument();
    expect(screen.getByText('Can’t run')).toBeInTheDocument();
  });

  it('gives a missed one-off Run now, and no Resume to a time that has passed', async () => {
    const task = { ...TASK, cadence: 'once', enabled: false, state: 'missed', nextRunAt: '2026-10-01T09:00:00Z' };
    const { props, user } = setup({ task });
    const box = (await screen.findByText('This one-time task’s time passed while the server was down')).closest('[role="alert"]');
    await user.click(within(box).getByRole('button', { name: 'Run now' }));
    expect(props.onRunNow).toHaveBeenCalledWith('s1');
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    // The status says Missed once; no next run is offered.
    expect(screen.getByText('Missed')).toBeInTheDocument();
    expect(screen.queryByText(/^Next run/)).not.toBeInTheDocument();
  });

  it('lets the run of a paused task finish, and says Stop run ends it', async () => {
    const task = { ...TASK, enabled: false, state: 'paused', running: true };
    setup({ task });
    expect(screen.getByText('Paused · finishing run')).toBeInTheDocument();
    // An informational notice, not an error: a status, not an alert.
    const box = screen.getByText('Paused — the current run will finish').closest('[role="status"]');
    expect(within(box).getByText(/Stop run ends it now; anything it has already done stays done/)).toBeInTheDocument();
    expect(within(box).getByText(/Nothing else starts while it’s paused/)).toBeInTheDocument();
  });

  it('shows a done one-off with nothing to resume and no next run', async () => {
    setup({ task: { ...TASK, cadence: 'once', enabled: false, state: 'done', lastRun: { id: 'r', status: 'success' } } });
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Next run/)).not.toBeInTheDocument();
  });
});

describe('ScheduleDetailView — a paused one-off past its time', () => {
  it('offers no Resume, since it would be refused', async () => {
    const task = { ...TASK, cadence: 'once', enabled: false, state: 'paused', nextRunAt: '2026-10-01T09:00:00Z' };
    setup({ task });
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(screen.queryByRole('button', { name: 'Resume' })).not.toBeInTheDocument();
  });

  it('offers Resume for a paused one-off still ahead', async () => {
    const nextRunAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    setup({ task: { ...TASK, cadence: 'once', enabled: false, state: 'paused', nextRunAt } });
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
  });
});

describe('ScheduleDetailView — one run at a time', () => {
  it('turns Run now into Stop run while a run is going', async () => {
    const { props, user } = setup({ task: { ...TASK, state: 'active', running: true }, onStopRun: vi.fn().mockResolvedValue(undefined) });
    await screen.findAllByRole('button', { name: /^Open the (failed )?run from/ });
    expect(screen.queryByRole('button', { name: /Run now/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Stop run/ }));
    expect(props.onStopRun).toHaveBeenCalledWith('s1');
  });
});

describe('runDay', () => {
  const now = new Date('2026-10-02T12:00:00Z');
  it.each([
    ['2026-10-02T09:00:00Z', 'Today, 9:00 AM'],
    ['2026-10-01T23:30:00Z', 'Yesterday, 11:30 PM'],
    ['2026-09-30T09:00:00Z', 'Wed, Sep 30, 9:00 AM'],
    [null, '—'],
  ])('reads %s as %s', (iso, expected) => {
    expect(runDay(iso, now).replace(/\u202f/g, ' ')).toBe(expected);
  });
});
