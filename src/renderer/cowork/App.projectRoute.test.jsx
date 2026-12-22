import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  fetchProjects: vi.fn(),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  drivePickerProject: vi.fn(),
}));

// The real hook, with the project App hands it recorded.
vi.mock('./hooks/useGoogleDrivePicker', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useGoogleDrivePicker: (context, deps) => {
      spies.drivePickerProject(context.selectedProject);
      return actual.useGoogleDrivePicker(context, deps);
    },
  };
});

vi.mock('./api');

vi.mock('./views/ProjectsView', () => ({
  default: ({ projects, selectedProject, onSendInProject }) => (
    <div>
      <span>Selected project: {selectedProject?.name || 'none'}</span>
      {(projects || []).map((project) => (
        <span key={project.id}>Project: {project.name}</span>
      ))}
      {(selectedProject?.shared || selectedProject?.capabilities?.canRun === false) && <button onClick={(event) => {
        const button = event.currentTarget;
        onSendInProject('Run', { project: selectedProject }).catch((error) => { button.textContent = error.message; });
      }}>Attempt recipient send</button>}
    </div>
  ),
}));

vi.mock('./views/HomeView', () => ({
  default: ({ project, projects }) => <div>
    <span>Home project: {project?.name || 'none'}</span>
    {(projects || []).map((item) => <span key={item.id}>Runnable: {item.id}</span>)}
  </div>,
}));

vi.mock('./views/ChatView', () => ({
  default: () => <div>Chat</div>,
}));

vi.mock('../platform/host');

import App from './App';
import { fetchHealth, fetchProjects } from './api';

fetchHealth.mockImplementation((...args) => spies.fetchHealth(...args));
fetchProjects.mockImplementation((...args) => spies.fetchProjects(...args));

const general = { id: 'general-id', name: 'general', path: '/projects/general' };

/* Lets the boot default to general run if it is going to: the server comes
   online, the project list loads, and any selection it makes reaches the URL. */
async function settle() {
  await screen.findByText(`Project: ${general.name}`);
  for (let i = 0; i < 5; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
}

beforeEach(() => {
  spies.fetchProjects.mockReset().mockResolvedValue([{ ...general }]);
  spies.fetchHealth.mockClear();
  spies.drivePickerProject.mockClear();
});

describe('the projects route on a cold load', () => {
  it('opens shared projects by UUID, refuses sends, and excludes them from the home picker', async () => {
    const user = userEvent.setup();
    const shared = { id: 'shared-id', name: 'planning', shared: true, path: '', capabilities: { canRun: false } };
    spies.fetchProjects.mockResolvedValue([general, shared]);
    window.history.replaceState(null, '', '/projects/shared-id');
    render(<App />);
    await screen.findByText('Selected project: planning');
    const healthCalls = spies.fetchHealth.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Attempt recipient send' }));
    await screen.findByText('Only the owner can run tasks in this shared project.');
    expect(spies.fetchHealth.mock.calls.length).toBe(healthCalls);
    await user.click(screen.getByRole('button', { name: /New task/ }));
    await screen.findByText(`Runnable: ${general.id}`);
    expect(screen.queryByText('Runnable: shared-id')).not.toBeInTheDocument();
  });

  // A project shared with the caller as a viewer (ENG-5283): theirs to read,
  // not to run tasks in.
  it("refuses sends in a project the caller may only view, and leaves it out of the home picker", async () => {
    const user = userEvent.setup();
    const viewing = { id: 'viewing-id', name: 'planning', path: '/p', capabilities: { canRun: false, canWriteFiles: false } };
    spies.fetchProjects.mockResolvedValue([general, viewing]);
    window.history.replaceState(null, '', '/projects/viewing-id');
    render(<App />);
    await screen.findByText('Selected project: planning');
    const healthCalls = spies.fetchHealth.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Attempt recipient send' }));
    await screen.findByText('Only the owner can run tasks in this shared project.');
    expect(spies.fetchHealth.mock.calls.length).toBe(healthCalls);
    await user.click(screen.getByRole('button', { name: /New task/ }));
    await screen.findByText(`Runnable: ${general.id}`);
    expect(screen.queryByText('Runnable: viewing-id')).not.toBeInTheDocument();
  });

  it('never hands a shared project to the Drive picker, so Drive files are not tagged with it', async () => {
    const user = userEvent.setup();
    const shared = { id: 'shared-id', name: 'planning', shared: true, path: '', capabilities: { canRun: false } };
    spies.fetchProjects.mockResolvedValue([general, shared]);
    window.history.replaceState(null, '', '/projects/shared-id');
    render(<App />);
    await screen.findByText('Selected project: planning');
    await user.click(screen.getByRole('button', { name: /New task/ }));
    await screen.findByText(`Runnable: ${general.id}`);
    expect(spies.drivePickerProject).toHaveBeenCalled();
    expect(spies.drivePickerProject.mock.calls.filter(([project]) => project?.id === shared.id)).toEqual([]);
  });

  it("lands on the grid with no selection for a project link the caller can't open", async () => {
    window.history.replaceState(null, '', '/projects/not-mine');
    render(<App />);

    await settle();

    await waitFor(() => expect(window.location.pathname).toBe('/projects'));
    expect(screen.getByText('Selected project: none')).toBeInTheDocument();
  });

  it('stays on /projects for a bare /projects load', async () => {
    window.history.replaceState(null, '', '/projects');
    render(<App />);

    await settle();

    expect(window.location.pathname).toBe('/projects');
    expect(screen.getByText('Selected project: none')).toBeInTheDocument();
  });

  it('selects general once the person goes Home', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '/projects/not-mine');
    render(<App />);
    await settle();
    await waitFor(() => expect(window.location.pathname).toBe('/projects'));

    await user.click(screen.getByRole('button', { name: /New task/ }));

    expect(await screen.findByText(`Home project: ${general.name}`)).toBeInTheDocument();
  });
});
