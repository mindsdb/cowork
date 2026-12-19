// ENG-5823: the Move to project dialog names projects as people see them
// ("Move to My workspace", never the slug), says who can see each with the
// project header's tag, marks the default, and warns before a task leaves a
// private project for a shared one.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useSharingCapabilities: () => ({ status: 'ready', capabilities: { enabled: true }, retry: () => {} }),
  useSharingOrgName: () => 'Acme',
  useMindsHubTeams: () => ({ status: 'ready', reachable: true, teams: [] }),
}));

import MoveToProjectModal from './MoveToProjectModal';

const access = (over = {}) => ({
  mode: 'private', owner_user_id: 'u-me', is_owner: true, org_allowed: false,
  allowed_team_ids: [], allowed_user_ids: [], ...over,
});
const workspace = {
  id: 'p-own', name: '_general-86006bc47f03', display_name: null, display_label: 'My workspace',
  is_default: true, is_personal: true, access: access(),
};
const research = { id: 'p-r', name: 'research', display_label: 'Research', access: access() };
const orgGeneral = {
  id: 'p-g', name: 'general', display_label: 'General',
  access: access({ mode: 'org', org_allowed: true, is_owner: false, owner_user_id: null }),
};
const sales = { id: 'p-s', name: 'sales', display_label: 'Sales', access: access({ mode: 'specific', allowed_user_ids: ['u2', 'u3'] }) };
const PROJECTS = [workspace, research, orgGeneral, sales];

function setup(task) {
  const onConfirm = vi.fn(async () => {});
  render(<MoveToProjectModal open tasks={[task]} projects={PROJECTS} onClose={() => {}} onConfirm={onConfirm} />);
  return { onConfirm, user: userEvent.setup({ pointerEventsCheck: 0 }) };
}
const row = (label) => screen.getAllByRole('button').find((b) => b.textContent.startsWith(label));

describe('MoveToProjectModal access', () => {
  it('names the target by its label on the button, and moves by slug', async () => {
    const { user, onConfirm } = setup({ id: 't1', title: 'Taxes', projectName: 'research' });
    await user.click(row('My workspace'));
    expect(screen.getByRole('button', { name: 'Move to My workspace' })).toBeEnabled();
    expect(screen.queryByText(/_general-86006bc47f03/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Move to My workspace' }));
    expect(onConfirm).toHaveBeenCalledWith('_general-86006bc47f03', { isNew: false, moveEverything: true });
  });

  it('shows who can see each project, and marks the default', () => {
    setup({ id: 't1', title: 'Taxes', projectName: 'research' });
    expect(within(row('My workspace')).getByTestId('move-project-access-tag')).toHaveTextContent('Only you');
    expect(within(row('My workspace')).getByTestId('project-default-badge')).toHaveTextContent('Default');
    expect(within(row('General')).getByTestId('move-project-access-tag')).toHaveTextContent('Everyone at Acme');
    expect(within(row('Sales')).getByTestId('move-project-access-tag')).toHaveTextContent('Shared · 2');
    expect(within(row('Sales')).queryByTestId('project-default-badge')).toBeNull();
  });

  it('warns when a task leaves a private project for a shared one', async () => {
    const { user } = setup({ id: 't1', title: 'Taxes', projectName: '_general-86006bc47f03' });
    expect(screen.queryByTestId('move-reveal')).toBeNull();
    await user.click(row('General'));
    expect(screen.getByTestId('move-reveal')).toHaveTextContent('Everyone at Acme will be able to see this task and its files.');
    await user.click(row('Sales'));
    expect(screen.getByTestId('move-reveal')).toHaveTextContent('The people this project is shared with will be able to see this task and its files.');
    await user.click(row('Research'));
    expect(screen.queryByTestId('move-reveal')).toBeNull();
  });

  it('says nothing when the task is already visible to others', async () => {
    const { user } = setup({ id: 't1', title: 'Plan', projectName: 'general' });
    await user.click(row('Sales'));
    expect(screen.queryByTestId('move-reveal')).toBeNull();
  });

  it('names the project the task is already in by its label', () => {
    render(<MoveToProjectModal open tasks={[{ id: 't1', title: 'Taxes', projectName: workspace.name }]} projects={[workspace]} onClose={() => {}} onConfirm={() => {}} />);
    expect(screen.getByText('This task is already in “My workspace”.')).toBeInTheDocument();
  });
});
