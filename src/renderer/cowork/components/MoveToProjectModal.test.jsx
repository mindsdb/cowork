// The Move to project dialog takes one task from a row's menu, or several
// from a list's selection (ENG-4937).
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import MoveToProjectModal from './MoveToProjectModal';

const PROJECTS = [
  { name: 'metrics', display_name: 'Metrics' },
  { name: 'ops', display_name: 'Ops' },
];

function setup(tasks) {
  const onConfirm = vi.fn(async () => {});
  render(<MoveToProjectModal open tasks={tasks} projects={PROJECTS} onClose={() => {}} onConfirm={onConfirm} />);
  return { onConfirm, user: userEvent.setup() };
}

describe('MoveToProjectModal', () => {
  it('names the one task it moves', () => {
    setup([{ id: 't1', title: 'Alpha', projectName: 'metrics' }]);
    expect(screen.getByText('Move “Alpha” and its work')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Metrics' })).toBeNull();
  });

  it('counts several tasks, and hides the project they all share', async () => {
    const { user, onConfirm } = setup([
      { id: 't1', title: 'Alpha', projectName: 'metrics' },
      { id: 't2', title: 'Beta', projectName: 'metrics' },
    ]);
    expect(screen.getByText('Move 2 tasks and their work')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Metrics' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Ops' }));
    await user.click(screen.getByRole('button', { name: 'Move to Ops' }));
    expect(onConfirm).toHaveBeenCalledWith('ops', { isNew: false, moveEverything: true });
  });

  it('offers every project when the tasks come from different ones', () => {
    setup([
      { id: 't1', title: 'Alpha', projectName: 'metrics' },
      { id: 't2', title: 'Beta', projectName: 'ops' },
    ]);
    expect(screen.getByRole('button', { name: 'Metrics' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ops' })).toBeTruthy();
  });

  // Desktop: its General is everyone's default, and nothing marks it.
  it('shows no Default marker or access tag on desktop', () => {
    render(<MoveToProjectModal open tasks={[{ id: 't1', title: 'A', projectName: 'ops' }]} projects={[{ name: 'general', is_default: true }, ...PROJECTS]} onClose={() => {}} onConfirm={() => {}} />);
    expect(screen.queryByTestId('project-default-badge')).toBeNull();
    expect(screen.queryByTestId('move-project-access-tag')).toBeNull();
  });
});
