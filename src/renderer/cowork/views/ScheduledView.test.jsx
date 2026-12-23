// Characterization tests for the scheduled-tasks index: they pin search,
// sort, the row layout, run now, the overflow
// actions (edit, pause/resume, delete with confirm) and the empty state, so
// the collection-kit refactor can restyle the page without changing what it
// does. Queries go by role, label and visible text, never by class.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import ToastProvider from '../components/ui/Toast';
import userEvent from '@testing-library/user-event';
import { orderOf, pickOption } from '../../../../tests/helpers/pickOption';

import ScheduledView from './ScheduledView';

const VIEW_KEY = 'anton:scheduled-view-v2';
const PROJECTS = [{ id: 'proj-metrics', name: 'metrics', display_name: 'Metrics', path: '/work/metrics' }];
const SCHEDULED = [
  {
    id: 's1', title: 'Weekly metrics', prompt: 'summarize KPIs', cadence: 'weekly', enabled: true, state: 'active',
    projectId: 'proj-metrics', nextRunAt: '2026-10-09T09:00:00Z', createdAt: '2026-09-01T09:00:00Z',
  },
  {
    id: 's2', title: 'Alpha sweep', prompt: 'sweep logs', cadence: 'hourly', enabled: true, state: 'active',
    nextRunAt: '2026-10-03T09:00:00Z', createdAt: '2026-09-20T09:00:00Z', missedRuns: 2,
  },
  {
    id: 's3', title: 'Paused digest', prompt: 'digest', cadence: 'daily', enabled: false, state: 'paused',
    nextRunAt: '2026-10-05T09:00:00Z', createdAt: '2026-09-10T09:00:00Z',
  },
];
const TITLES = SCHEDULED.map((s) => s.title);

function setup(overrides = {}) {
  const props = {
    scheduled: SCHEDULED,
    projects: PROJECTS,
    selectedProject: null,
    agentLabel: 'Anton',
    onCreate: vi.fn().mockResolvedValue(undefined),
    onUpdate: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    onPause: vi.fn().mockResolvedValue(undefined),
    onResume: vi.fn().mockResolvedValue(undefined),
    onRunNow: vi.fn().mockResolvedValue(undefined),
    onOpenSchedule: vi.fn(),
    onOpenProject: vi.fn(),
    ...overrides,
  };
  // pointerEventsCheck off: happy-dom keeps a stale computed `pointer-events`
  // after a hover reveal flips the inline style. Visibility is styling; these
  // tests pin that each action exists, is named, and does the right thing.
  const user = userEvent.setup({ pointerEventsCheck: 0 });
  return { ...render(<ScheduledView {...props} />, { wrapper: ToastProvider }), props, user };
}

// Narrow the page to one schedule so per-item actions are unambiguous.
async function only(user, title) {
  await user.type(screen.getByLabelText('Search scheduled tasks'), title);
  expect(orderOf(TITLES)).toEqual([title]);
}

beforeEach(() => {
  localStorage.clear();
});

describe('ScheduledView — toolbar', () => {
  it('lists schedules soonest-next-run first and counts them, with missed runs', () => {
    setup();
    expect(screen.getByRole('heading', { name: 'Scheduled Tasks' })).toBeInTheDocument();
    expect(orderOf(TITLES)).toEqual(['Alpha sweep', 'Paused digest', 'Weekly metrics']);
    expect(screen.getByText(/3 scheduled tasks/)).toBeInTheDocument();
    expect(screen.getByText('2 missed runs')).toBeInTheDocument();
  });

  it('sorts by next run, name, and most recently created', async () => {
    // Fixture where every key yields a different order.
    const scheduled = [
      { id: 'a', title: 'Bravo', cadence: 'daily', enabled: true, nextRunAt: '2026-10-05T00:00:00Z', createdAt: '2026-09-03T00:00:00Z' },
      { id: 'b', title: 'Charlie', cadence: 'daily', enabled: true, nextRunAt: '2026-10-04T00:00:00Z', createdAt: '2026-09-01T00:00:00Z' },
      { id: 'c', title: 'Alpha', cadence: 'daily', enabled: true, nextRunAt: '2026-10-06T00:00:00Z', createdAt: '2026-09-02T00:00:00Z' },
    ];
    const names = ['Alpha', 'Bravo', 'Charlie'];
    const { user } = setup({ scheduled });
    expect(orderOf(names)).toEqual(['Charlie', 'Bravo', 'Alpha']);
    await pickOption(user, /^Sort/, 'Name');
    expect(orderOf(names)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    await pickOption(user, /^Sort/, 'Recently created');
    expect(orderOf(names)).toEqual(['Bravo', 'Alpha', 'Charlie']);
  });

  it('searches title, prompt and project name', async () => {
    const { user } = setup();
    const search = screen.getByLabelText('Search scheduled tasks');
    await user.type(search, 'logs');
    expect(orderOf(TITLES)).toEqual(['Alpha sweep']);
    expect(screen.getByText(/1 of 3 scheduled tasks/)).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, 'metrics');
    expect(orderOf(TITLES)).toEqual(['Weekly metrics']);
  });

  // Rows only: a grid preference saved before the toggle went away is ignored.
  it('renders rows with no view toggle, even with a stored grid preference', () => {
    localStorage.setItem(VIEW_KEY, 'grid');
    setup();
    expect(screen.queryByRole('button', { name: 'Grid' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Run' })).toHaveLength(3);
  });
});

describe('ScheduledView — row actions', () => {
  const runLabel = 'Run';

  it('opens the schedule when the item is clicked', async () => {
    const { user, props } = setup();
    await user.click(screen.getByText('Weekly metrics'));
    expect(props.onOpenSchedule).toHaveBeenCalledWith(SCHEDULED[0]);
  });

  it('runs a schedule now without opening it', async () => {
    const { user, props } = setup();
    await only(user, 'Weekly metrics');
    await user.hover(screen.getByText('Weekly metrics'));
    await user.click(screen.getByRole('button', { name: runLabel }));
    expect(props.onRunNow).toHaveBeenCalledWith('s1');
    expect(props.onOpenSchedule).not.toHaveBeenCalled();
  });

  it('shows the error when an action fails', async () => {
    const { user } = setup({ onRunNow: vi.fn().mockRejectedValue(new Error('Runner offline')) });
    await only(user, 'Weekly metrics');
    await user.hover(screen.getByText('Weekly metrics'));
    await user.click(screen.getByRole('button', { name: runLabel }));
    expect(await screen.findByText('Runner offline')).toBeInTheDocument();
  });

  it('pauses an enabled schedule and resumes a paused one from the overflow menu', async () => {
    const { user, props } = setup();
    await only(user, 'Weekly metrics');
    await user.hover(screen.getByText('Weekly metrics'));
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Resume' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: 'Pause' }));
    expect(props.onPause).toHaveBeenCalledWith('s1');

    await user.clear(screen.getByLabelText('Search scheduled tasks'));
    await only(user, 'Paused digest');
    await user.hover(screen.getByText('Paused digest'));
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Resume' }));
    expect(props.onResume).toHaveBeenCalledWith('s3');
    expect(props.onOpenSchedule).not.toHaveBeenCalled();
  });

  it('opens the edit form from the overflow menu', async () => {
    const { user } = setup();
    await only(user, 'Weekly metrics');
    await user.hover(screen.getByText('Weekly metrics'));
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    expect(await screen.findByText('Edit scheduled task')).toBeInTheDocument();
  });

  it('deletes only after confirming, and Keep cancels', async () => {
    const { user, props } = setup();
    await only(user, 'Weekly metrics');

    await user.hover(screen.getByText('Weekly metrics'));
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete scheduled task?')).toBeInTheDocument();
    expect(within(dialog).getByText(/"Weekly metrics" will be permanently deleted/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Keep' }));
    expect(props.onDelete).not.toHaveBeenCalled();
    expect(screen.queryByText('Delete scheduled task?')).not.toBeInTheDocument();

    await user.hover(screen.getByText('Weekly metrics'));
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(props.onDelete).toHaveBeenCalledWith('s1');
  });

  it('opens the project without opening the schedule', async () => {
    const { user, props } = setup();
    await only(user, 'Weekly metrics');
    await user.click(screen.getByRole('button', { name: 'Metrics' }));
    expect(props.onOpenProject).toHaveBeenCalledWith(PROJECTS[0]);
    expect(props.onOpenSchedule).not.toHaveBeenCalled();
  });
});

describe('ScheduledView — no match and empty', () => {

  it('says nothing matches the search and clears it on request', async () => {
    const { user } = setup();
    await user.type(screen.getByLabelText('Search scheduled tasks'), 'zzz');
    expect(screen.getByText('No results for “zzz”')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByLabelText('Search scheduled tasks')).toHaveValue('');
    expect(orderOf(TITLES)).toHaveLength(3);
  });
});

describe('ScheduledView — create and empty', () => {
  it('opens the create form from the header', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Schedule task' }));
    expect(await screen.findByText('Schedule a task')).toBeInTheDocument();
  });

  it('shows an empty state with a create action and no toolbar', async () => {
    const { user } = setup({ scheduled: [] });
    expect(screen.getByText('No scheduled tasks yet')).toBeInTheDocument();
    expect(screen.queryByLabelText('Search scheduled tasks')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Grid' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Schedule your first task' }));
    expect(await screen.findByText('Schedule a task')).toBeInTheDocument();
  });
});

// ENG-4937: with no schedules yet, the page offers ideas to start from, as the
// empty Artifacts page offers the gallery's examples.
describe('ScheduledView — ideas to start from', () => {
  it('offers the ideas while there are no schedules, and not once there are', () => {
    const { unmount } = setup({ scheduled: [] });
    const row = screen.getByRole('region', { name: 'Start from an idea' });
    expect(within(row).getByRole('button', { name: 'Competitive & price intelligence' })).toHaveAccessibleDescription(/Product Hunt/);
    expect(within(row).getByRole('button', { name: 'Personalized morning briefing' })).toBeInTheDocument();
    expect(within(row).getByText('Every weekday at 9:00 AM')).toBeInTheDocument();
    unmount();
    setup();
    expect(screen.queryByRole('region', { name: 'Start from an idea' })).not.toBeInTheDocument();
  });

  it('opens New schedule filled in from the idea picked', async () => {
    const { user } = setup({ scheduled: [] });
    await user.click(screen.getByRole('button', { name: 'Morning executive & inbox brief' }));
    expect(await screen.findByText('Schedule a task')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name/)).toHaveValue('Morning executive & inbox brief');
    expect(screen.getByLabelText(/What should Anton do/).value).toMatch(/^Prepare my morning brief\./);
    expect(screen.getByLabelText('Time')).toHaveValue('08:00');
  });

  it('opens a blank form from the empty card after an idea was picked', async () => {
    const { user } = setup({ scheduled: [] });
    await user.click(screen.getByRole('button', { name: 'Pipeline & SLA watchdog' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Schedule your first task' }));
    await screen.findByText('Schedule a task');
    expect(screen.getByLabelText(/^Name/)).toHaveValue('');
  });
});

describe('ScheduledView — unseen auto-pauses', () => {
  const autoPaused = { ...SCHEDULED[2], state: 'auto_paused', autoPausedAt: '2026-10-14T09:00:00Z' };

  it('says a task was paused for failing, and opens it to review', async () => {
    const { props, user } = setup({ scheduled: [SCHEDULED[0], autoPaused], unseenAutoPauses: [autoPaused] });
    const box = screen.getByText('“Paused digest” was paused after failing several runs in a row').closest('[role="alert"]');
    await user.click(within(box).getByRole('button', { name: 'Review' }));
    expect(props.onOpenSchedule).toHaveBeenCalledWith(autoPaused);
  });

  it('names each when several were paused', () => {
    const other = { ...SCHEDULED[0], state: 'auto_paused', autoPausedAt: '2026-10-14T10:00:00Z' };
    setup({ unseenAutoPauses: [autoPaused, other] });
    expect(screen.getByText('2 scheduled tasks were paused after failing several runs in a row')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review “Weekly metrics”' })).toBeInTheDocument();
  });

  it('says nothing once each has been reviewed', () => {
    setup({ scheduled: [autoPaused], unseenAutoPauses: [] });
    expect(screen.queryByText(/paused after failing/)).not.toBeInTheDocument();
  });
});

describe('ScheduledView — save and run once', () => {
  it('creates the task, then runs the new task once', async () => {
    const onCreate = vi.fn().mockResolvedValue({ id: 'new-1' });
    const { props, user } = setup({ onCreate });
    await user.click(screen.getAllByRole('button', { name: /Schedule task/ })[0]);
    await user.type(screen.getByPlaceholderText(/Ask Anton/i), 'try it');
    await user.click(screen.getByRole('button', { name: 'Save and run once' }));
    await vi.waitFor(() => expect(props.onRunNow).toHaveBeenCalledWith('new-1', { trial: true }));
    expect(onCreate.mock.calls[0][0]).toMatchObject({ prompt: 'try it' });
  });

  it('runs a one-off as a trial, so its own time still comes', async () => {
    const onCreate = vi.fn().mockResolvedValue({ id: 'new-1' });
    const { props, user } = setup({ onCreate });
    await user.click(screen.getAllByRole('button', { name: /Schedule task/ })[0]);
    await user.type(screen.getByPlaceholderText(/Ask Anton/i), 'try it');
    await user.click(screen.getByRole('combobox', { name: 'How often' }));
    await user.click(await screen.findByRole('option', { name: 'Once' }));
    await user.click(screen.getByRole('button', { name: 'Save and run once' }));
    await vi.waitFor(() => expect(props.onRunNow).toHaveBeenCalledWith('new-1', { trial: true }));
    expect(onCreate.mock.calls[0][0]).toMatchObject({ cadence: 'once' });
  });

  it('closes the form when the trial run fails, so saving again can’t make a second task', async () => {
    const onCreate = vi.fn().mockResolvedValue({ id: 'new-1' });
    const onRunNow = vi.fn().mockRejectedValue(new Error('The organization is running as many tasks as it can.'));
    const { user } = setup({ onCreate, onRunNow });
    await user.click(screen.getAllByRole('button', { name: /Schedule task/ })[0]);
    await user.type(screen.getByPlaceholderText(/Ask Anton/i), 'try it');
    await user.click(screen.getByRole('button', { name: 'Save and run once' }));
    expect(await screen.findByText(/but its trial run didn’t start: The organization is running as many tasks as it can\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save and run once' })).not.toBeInTheDocument();
    expect(onCreate).toHaveBeenCalledTimes(1);
  });
});

describe('ScheduledView — needs attention first', () => {
  const failedRun = { status: 'failed', outcome: 'failed_during_execution', error: 'boom' };
  const rows = [
    { ...SCHEDULED[0], state: 'active' },
    { ...SCHEDULED[1], state: 'active', lastRun: failedRun },
    { ...SCHEDULED[2], state: 'auto_paused', autoPausedAt: '2026-10-14T09:00:00Z' },
  ];

  it('puts tasks that need you in their own group above the rest', () => {
    setup({ scheduled: rows });
    const attention = screen.getByRole('heading', { name: 'Needs attention' }).closest('section');
    expect(within(attention).getByText('Alpha sweep')).toBeInTheDocument();
    expect(within(attention).getByText('Paused digest')).toBeInTheDocument();
    const rest = screen.getByRole('heading', { name: 'Everything else' }).closest('section');
    expect(within(rest).getByText('Weekly metrics')).toBeInTheDocument();
  });

  it('shows one plain list when nothing needs attention', () => {
    setup({ scheduled: [rows[0]] });
    expect(screen.queryByRole('heading', { name: 'Needs attention' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Everything else' })).toBeNull();
  });

  it('reads each schedule in words, with its next run in the time column', () => {
    setup({ scheduled: [rows[0]] });
    expect(screen.getByText('Every Friday at 9:00 AM')).toBeInTheDocument();
    expect(screen.queryByText(/· next/)).not.toBeInTheDocument();
  });

  // A row marks only the state worth noticing; an active schedule is the norm.
  it('shows no state on an active schedule, and one on a paused schedule', () => {
    setup({ scheduled: [rows[0], { ...rows[0], id: 'paused', title: 'Paused one', state: 'paused' }] });
    const states = screen.getAllByRole('img');
    expect(states).toHaveLength(1);
    expect(states[0].closest('[class~="group/item"]')).toHaveTextContent('Paused one');
  });
});
