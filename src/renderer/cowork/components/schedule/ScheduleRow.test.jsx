import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ScheduleRow, { taskMenuItems } from './ScheduleRow';

// ENG-1255: the row displays the schedule's project by resolving the stored
// `task.projectId` (a UUID the server returns as `projectId`) against the
// `projects` list — the server never sends a project name on the schedule, so
// the name has to come from the resolved project. These tests pin that
// resolution: a matching id shows the name (clickable when onOpenProject is
// given), and an id that can't be resolved shows no project label at all.
const PROJECTS = [{ id: 'proj-metrics', name: 'Metrics', path: '/work/metrics' }];

const baseTask = {
  id: 's1',
  title: 'Weekly metrics',
  prompt: 'summarize',
  cadence: 'weekly',
  enabled: true,
  nextRunAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
};

describe('ScheduleRow — project display (ENG-1255)', () => {
  it('resolves projectId to the project name and links it when openable', () => {
    const onOpenProject = vi.fn();
    render(
      <ScheduleRow
        task={{ ...baseTask, projectId: 'proj-metrics' }}
        projects={PROJECTS}
        onOpenProject={onOpenProject}
      />,
    );

    const link = screen.getByRole('button', { name: 'Metrics' });
    // The resolved project name surfaces as the link's label; the "Open Metrics"
    // hover affordance now lives on the ui/Tooltip wrapper (ENG-1152), which
    // portals its content on hover instead of exposing a native `title`.
    expect(link).not.toHaveAttribute('title');

    fireEvent.click(link);
    expect(onOpenProject).toHaveBeenCalledWith(PROJECTS[0]);
  });

  it('shows no project label when the projectId does not resolve', () => {
    render(
      <ScheduleRow
        task={{ ...baseTask, projectId: 'proj-unknown' }}
        projects={PROJECTS}
        onOpenProject={vi.fn()}
      />,
    );

    // Neither the "project:" prefix nor the (unresolved) project name renders.
    expect(screen.queryByText(/project:/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Metrics' })).not.toBeInTheDocument();
  });

  it('shows no project label when the task has no projectId (pre-fix schedules)', () => {
    render(<ScheduleRow task={baseTask} projects={PROJECTS} onOpenProject={vi.fn()} />);

    expect(screen.queryByText(/project:/i)).not.toBeInTheDocument();
  });
});

// The overflow-menu composition on each row
// (ENG-1245). Delete moved out of the edit form into this menu; it must route
// to the caller's confirm flow (onDelete) rather than deleting inline.
describe('taskMenuItems', () => {
  const handlers = () => ({
    onEdit: vi.fn(), onPause: vi.fn(), onResume: vi.fn(), onDelete: vi.fn(),
  });

  it('offers Edit, Pause (when active), and a danger Delete under a divider', () => {
    const items = taskMenuItems({ task: { id: 's1', state: 'active' }, ...handlers() });
    expect(items.filter((i) => i.label).map((i) => i.label)).toEqual(['Edit', 'Pause', 'Delete']);
    expect(items.some((i) => i.separator)).toBe(true);
    expect(items.find((i) => i.id === 'delete').danger).toBe(true);
  });

  it('shows Resume instead of Pause when the task is paused', () => {
    const items = taskMenuItems({ task: { id: 's1', state: 'paused' }, ...handlers() });
    expect(items.filter((i) => i.label).map((i) => i.label)).toEqual(['Edit', 'Resume', 'Delete']);
  });

  // The server refuses to resume a one-off whose time has passed.
  it.each([
    ['done', { cadence: 'once', state: 'done', enabled: false }],
    ['missed', { cadence: 'once', state: 'missed', enabled: false }],
    ['paused past its time', { cadence: 'once', state: 'paused', enabled: false, nextRunAt: '2020-01-01T00:00:00Z' }],
  ])('offers neither Pause nor Resume on a one-off that is %s', (_name, task) => {
    const items = taskMenuItems({ task: { id: 's1', ...task }, ...handlers() });
    expect(items.filter((i) => i.label).map((i) => i.label)).toEqual(['Edit', 'Delete']);
  });

  it('routes Delete to onDelete with the task (no inline delete)', () => {
    const h = handlers();
    const task = { id: 's1', state: 'active' };
    taskMenuItems({ task, ...h }).find((i) => i.id === 'delete').onClick();
    expect(h.onDelete).toHaveBeenCalledWith(task);
    expect(h.onEdit).not.toHaveBeenCalled();
  });

  it('routes Edit and Pause/Resume to their handlers', () => {
    const h = handlers();
    const task = { id: 's1', state: 'active' };
    const items = taskMenuItems({ task, ...h });
    items.find((i) => i.id === 'edit').onClick();
    items.find((i) => i.id === 'pause').onClick();
    expect(h.onEdit).toHaveBeenCalledWith(task);
    expect(h.onPause).toHaveBeenCalledWith(task);
  });
});

describe('ScheduleRow — one run at a time', () => {
  it('offers Stop instead of Run while a run is going', () => {
    const onStopRun = vi.fn();
    const onRunNow = vi.fn();
    const { rerender } = render(
      <ScheduleRow task={{ ...baseTask, running: true }} projects={PROJECTS} onStopRun={onStopRun} onRunNow={onRunNow} />,
    );
    expect(screen.queryByRole('button', { name: /^Run$/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Stop$/ }));
    expect(onStopRun).toHaveBeenCalled();
    rerender(<ScheduleRow task={baseTask} projects={PROJECTS} onStopRun={onStopRun} onRunNow={onRunNow} />);
    fireEvent.click(screen.getByRole('button', { name: /^Run$/ }));
    expect(onRunNow).toHaveBeenCalled();
  });
});

describe('ScheduleRow — a task that can never run', () => {
  it.each(['daily', 'once'])('offers no Run or Resume on a %s task', (cadence) => {
    const task = { ...baseTask, cadence, enabled: false, state: 'disabled', actions: [] };
    render(<ScheduleRow task={task} projects={PROJECTS} onRunNow={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Run$/ })).not.toBeInTheDocument();
    expect(taskMenuItems({ task }).map((item) => item.id)).not.toContain('resume');
  });
});
