// Cloud tasks on the desktop's Scheduled page (ENG-4938): one list, cloud
// ones labelled Cloud, and an action on a cloud task goes to the cloud.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ToastProvider from '../components/ui/Toast';

vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, isWeb: false, isElectron: true } };
});
vi.mock('../lib/cloudAvailability', async (importOriginal) => ({
  ...(await importOriginal()), refreshCloud: vi.fn(async () => ({})), signInToCloud: vi.fn(async () => ({})),
}));

import ScheduledView from './ScheduledView';

const soon = new Date(Date.now() + 3600_000).toISOString();
const localTask = { id: 'l1', title: 'Local digest', prompt: 'x', cadence: 'daily', state: 'active', nextRunAt: soon };
const cloudTask = { id: 'c1', title: 'Cloud report', prompt: 'y', cadence: 'daily', state: 'active', nextRunAt: soon, __cloud__: true };

function setup(cloudOverrides = {}) {
  const local = { onCreate: vi.fn(), onUpdate: vi.fn(), onDelete: vi.fn(), onPause: vi.fn(async () => {}), onResume: vi.fn(), onRunNow: vi.fn(async () => {}) };
  const cloud = {
    state: 'ready', scheduled: [cloudTask], projects: [], connectors: [], refresh: vi.fn(),
    onCreate: vi.fn(), onUpdate: vi.fn(), onDelete: vi.fn(), onPause: vi.fn(async () => {}), onResume: vi.fn(), onRunNow: vi.fn(async () => {}),
    ...cloudOverrides,
  };
  render(
    <ScheduledView scheduled={[localTask]} projects={[]} agentLabel="Anton" onOpenSchedule={vi.fn()} {...local} cloud={cloud} />,
    { wrapper: ToastProvider },
  );
  return { local, cloud };
}

const rowOf = (title) => screen.getByText(title).closest('[data-slot], li, article, div[role]') || screen.getByText(title).parentElement;

describe('Scheduled page with a cloud', () => {
  it('lists local and cloud tasks together, the cloud one labelled', () => {
    setup();
    expect(screen.getByText('Local digest')).toBeInTheDocument();
    expect(screen.getByText('Cloud report')).toBeInTheDocument();
    expect(screen.getAllByText('Cloud')).toHaveLength(1);
  });

  it('marks the cloud project so it never reads as the local one of the same name', () => {
    const local = { ...localTask, projectId: 'local-general' };
    const remote = { ...cloudTask, projectId: 'cloud-general' };
    render(
      <ScheduledView
        scheduled={[local]}
        projects={[{ id: 'local-general', name: 'general', display_label: 'General' }]}
        agentLabel="Anton"
        onOpenSchedule={vi.fn()}
        cloud={{ state: 'ready', scheduled: [remote], projects: [{ id: 'cloud-general', name: '_general-1', display_label: 'General' }], connectors: [], refresh: vi.fn() }}
      />,
      { wrapper: ToastProvider },
    );
    expect(screen.getAllByText('General')).toHaveLength(2);
    // One cloud mark, on the cloud task's project.
    const marks = screen.getAllByRole('img', { name: 'Project in MindsHub cloud' });
    expect(marks).toHaveLength(1);
    expect(marks[0].parentElement).toHaveTextContent('General');
  });

  it('shows only cloud tasks when the Location filter says Cloud', async () => {
    localStorage.removeItem('anton:location-filter:scheduled');
    setup();
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Location/ }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Cloud' }));
    await waitFor(() => expect(screen.queryByText('Local digest')).toBeNull());
    expect(screen.getByText('Cloud report')).toBeInTheDocument();
    localStorage.removeItem('anton:location-filter:scheduled');
  });

  it('runs a cloud task in the cloud and a local one here', async () => {
    const { local, cloud } = setup();
    const runButtons = screen.getAllByRole('button', { name: /^Run$/ });
    expect(runButtons).toHaveLength(2);
    // Rows keep list order: local first, then the cloud task.
    fireEvent.click(runButtons[1]);
    await waitFor(() => expect(cloud.onRunNow).toHaveBeenCalledWith('c1'));
    expect(local.onRunNow).not.toHaveBeenCalled();
    fireEvent.click(runButtons[0]);
    await waitFor(() => expect(local.onRunNow).toHaveBeenCalledWith('l1'));
  });

  it("shows can't-reach in the cloud section only, local tasks still listed", () => {
    setup({ state: 'unreachable', scheduled: [] });
    expect(screen.getByText("Can't reach MindsHub cloud right now")).toBeInTheDocument();
    expect(screen.getByText('Local digest')).toBeInTheDocument();
  });

  it('offers sign-in when signed out', () => {
    setup({ state: 'signedOut', scheduled: [] });
    expect(screen.getByText('Sign in to see your cloud')).toBeInTheDocument();
    expect(within(document.body).queryByText('Cloud report')).toBeNull();
  });

  void rowOf;
});
