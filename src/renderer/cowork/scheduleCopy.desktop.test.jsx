// The desktop app runs scheduled tasks on its own local server, so its copy
// says tasks on this computer run while the app is open. With a MindsHub
// cloud (ENG-4938) a task can also run in the cloud, on time with the
// computer off, and the copy says that for each location. Web builds say
// they run on the server (selfHostedCopy tests).
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ToastProvider from './components/ui/Toast';

vi.mock('../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, isWeb: false, isElectron: true } };
});

import ScheduledView from './views/ScheduledView';
import ScheduleTaskModal from './components/schedule/ScheduleTaskModal';

const noop = vi.fn();
const scheduledProps = {
  scheduled: [], projects: [], selectedProject: null, agentLabel: 'Anton',
  onCreate: noop, onUpdate: noop, onDelete: noop, onPause: noop, onResume: noop,
  onRunNow: noop, onOpenSchedule: noop, onOpenProject: noop,
};
const readyCloud = { state: 'ready', scheduled: [], projects: [], connectors: [], refresh: noop };

describe('desktop app', () => {
  it('says tasks on this computer run while the app is open', () => {
    render(<ScheduledView {...scheduledProps} />, { wrapper: ToastProvider });
    expect(screen.getByText(/^Tasks on this computer run while .+ is open\. If a run was due while it was closed, Anton runs the latest one from the last 7 days when it reopens\.$/)).toBeInTheDocument();
  });

  it('adds that cloud tasks run on time when the cloud is there', () => {
    render(<ScheduledView {...scheduledProps} cloud={readyCloud} />, { wrapper: ToastProvider });
    expect(screen.getByText(/^Tasks on this computer run while .+ is open\..* Cloud tasks run on time, even when this computer is off\.$/)).toBeInTheDocument();
  });

  it('says the app must be open when scheduling on this computer', () => {
    render(<ScheduleTaskModal open onClose={noop} onSubmit={noop} projects={[]} agentLabel="Anton" />);
    expect(screen.getByText('On this computer, Anton runs this on its own while MindsHub is open.')).toBeInTheDocument();
  });

  it('says a cloud task runs on time with the computer off', () => {
    render(<ScheduleTaskModal open onClose={noop} onSubmit={noop} projects={[]} agentLabel="Anton" cloud={readyCloud} />);
    fireEvent.click(screen.getByRole('radio', { name: /MindsHub cloud/ }));
    expect(screen.getByText('In MindsHub cloud, Anton runs this on time, even when this computer is off.')).toBeInTheDocument();
  });
});
