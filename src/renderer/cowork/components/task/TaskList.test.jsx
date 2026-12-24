// Characterization tests for the project page's task list: they pin
// schedule-run grouping, the header count, opening a task or a schedule, and
// the row menu actions. Queries go by role, label and visible text, never by
// class.
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { pickOption, orderOf } from '../../../../../tests/helpers/pickOption';

import { TaskList } from './TaskList';

const TASKS = [
  { id: 't1', title: 'Alpha report', subtitle: 'Drafted the Q3 summary', updatedAt: '2026-09-28T10:00:00Z', projectName: 'metrics' },
  { id: 't2', title: 'Beta notes', updatedAt: '2026-09-27T10:00:00Z' },
  { id: 'r1', title: 'Digest run one', scheduledId: 's1', subtitle: 'first run', updatedAt: '2026-09-29T10:00:00Z' },
  { id: 'r2', title: 'Digest run two', scheduledId: 's1', subtitle: 'latest run', updatedAt: '2026-10-01T10:00:00Z' },
];
const SCHEDULES = [{ id: 's1', title: 'Daily digest', project: 'metrics' }];

function setup(overrides = {}) {
  const props = {
    tasks: TASKS,
    schedules: SCHEDULES,
    onSelectTask: vi.fn(),
    onOpenSchedule: vi.fn(),
    onDeleteTask: vi.fn(),
    onMoveTaskToProject: vi.fn(),
    ...overrides,
  };
  const user = userEvent.setup();
  return { ...render(<TaskList {...props} />), props, user };
}

// Menu tests render a single task, so its kebab is the only one on screen.
async function openMenu(user) {
  await user.click(screen.getByRole('button', { name: /^Actions for/ }));
}

describe('TaskList', () => {
  it('collapses every run of a schedule into one row and counts rows, not runs', () => {
    setup();
    expect(screen.getByText('Tasks')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('Daily digest')).toBeInTheDocument();
    expect(screen.getByText('2 runs')).toBeInTheDocument();
    expect(screen.queryByText('Digest run one')).not.toBeInTheDocument();
  });

  // A row is one line, and every row's project is the page's own.
  it('shows neither a subtitle nor the project', () => {
    setup();
    expect(screen.queryByText('Drafted the Q3 summary')).not.toBeInTheDocument();
    expect(screen.queryByText('metrics')).not.toBeInTheDocument();
  });

  it('opens a task, the schedule for a group row, or its latest run', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: 'Alpha report' }));
    expect(props.onSelectTask).toHaveBeenCalledWith('t1');
    await user.click(screen.getByRole('button', { name: 'Daily digest' }));
    expect(props.onOpenSchedule).toHaveBeenCalledWith('s1');
    await user.click(screen.getByRole('button', { name: 'Actions for Daily digest' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Open latest run' }));
    expect(props.onSelectTask).toHaveBeenLastCalledWith('r2');
  });

  it('offers only the latest run in a schedule group row\'s menu', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Actions for Daily digest' }));
    expect(await screen.findAllByRole('menuitem')).toHaveLength(1);
  });

  it('moves and deletes from the task menu without opening the task', async () => {
    const { user, props } = setup({ tasks: [TASKS[0]] });

    await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'Move to project…' }));
    expect(props.onMoveTaskToProject).toHaveBeenCalledWith(TASKS[0]);

    await openMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(props.onDeleteTask).toHaveBeenCalledWith('t1');
    expect(props.onSelectTask).not.toHaveBeenCalled();
  });

  it('hides Move to project when the caller does not handle it', async () => {
    const { user } = setup({ tasks: [TASKS[0]], onMoveTaskToProject: undefined });
    await openMenu(user);
    expect(await screen.findByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Move to project…' })).not.toBeInTheDocument();
  });

  it('renders no task menu when no menu handlers are wired', () => {
    setup({ onDeleteTask: undefined, onMoveTaskToProject: undefined });
    // The schedule group keeps its own menu, for its latest run.
    expect(screen.getAllByRole('button', { name: /^Actions for/ }).map((b) => b.getAttribute('aria-label')))
      .toEqual(['Actions for Daily digest']);
  });

  it('shows the empty state', () => {
    setup({ tasks: [] });
    expect(screen.getByText('No tasks in this project yet')).toBeInTheDocument();
  });
});

describe('TaskList — run counts', () => {
  it('counts the schedule’s whole history, not just the runs on this page', () => {
    setup({ schedules: [{ ...SCHEDULES[0], runCount: 42 }] });
    expect(screen.getByText('42 runs')).toBeInTheDocument();
  });
});

// ENG-4937: a project's tasks search and sort like the Tasks page, and select
// several to delete or move at once.
describe('TaskList — search and sort', () => {
  const TITLES = ['Alpha report', 'Beta notes', 'Daily digest'];

  it('lists newest first, and sorts by name', async () => {
    const { user } = setup();
    expect(orderOf(TITLES)).toEqual(['Daily digest', 'Alpha report', 'Beta notes']);
    await pickOption(user, /^Sort/, 'Name (A–Z)');
    expect(orderOf(TITLES)).toEqual(['Alpha report', 'Beta notes', 'Daily digest']);
  });

  it('offers no project sort: every task here is in this project', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('combobox', { name: /^Sort/ }));
    expect(await screen.findByRole('option', { name: 'Name (A–Z)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Project' })).not.toBeInTheDocument();
  });

  it('searches titles, counts the matches, and clears from the no-match state', async () => {
    const { user } = setup();
    const search = screen.getByLabelText('Search tasks');
    await user.type(search, 'beta');
    expect(orderOf(TITLES)).toEqual(['Beta notes']);
    expect(screen.getByText('1 of 3 tasks')).toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'zzz');
    await user.click(screen.getByRole('button', { name: /Clear search/ }));
    expect(orderOf(TITLES)).toHaveLength(3);
  });
});

describe('TaskList — select several', () => {
  it('ticks rows instead of opening them, and deletes the selection at once', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: 'Select' }));
    // The schedule's group row is not selectable.
    expect(screen.getAllByRole('checkbox', { name: /^Select (?!all$)/ })).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Alpha report' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Beta notes' }));
    expect(props.onSelectTask).not.toHaveBeenCalled();
    expect(screen.getByText('2 selected')).toBeInTheDocument();

    await user.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: 'Delete' }));
    expect(props.onDeleteTask).toHaveBeenCalledWith(['t1', 't2']);
  });

  it('moves the selected tasks in one go', async () => {
    const { user, props } = setup();
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await user.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: 'Move to project…' }));
    expect(props.onMoveTaskToProject).toHaveBeenCalledWith([TASKS[0], TASKS[1]]);
  });

  it('acts on what the search shows, and Done leaves select mode', async () => {
    const { user, props } = setup();
    await user.type(screen.getByLabelText('Search tasks'), 'beta');
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: 'Delete' }));
    expect(props.onDeleteTask).toHaveBeenCalledWith(['t2']);

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('swaps the toolbar for the selection bar, rather than adding a box under it', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getByRole('toolbar', { name: 'Selection' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Search tasks')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select' })).not.toBeInTheDocument();
  });

  it('offers no Select without a bulk action to take', () => {
    setup({ onDeleteTask: undefined, onMoveTaskToProject: undefined });
    expect(screen.queryByRole('button', { name: 'Select' })).not.toBeInTheDocument();
  });
});
