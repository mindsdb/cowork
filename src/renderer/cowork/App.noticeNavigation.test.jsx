import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';


const spies = vi.hoisted(() => ({
  openNotice: null,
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
      {selectedProject?.shared && <button onClick={(event) => {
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

vi.mock('./hooks/useNotices', () => ({
  useNotices: ({ onOpen }) => { spies.openNotice = onOpen; return { available: false }; },
}));

vi.mock('./lib/analytics', async (importOriginal) => ({ ...(await importOriginal()), trackTaskOpened: vi.fn() }));

import App from './App';
import { trackTaskOpened } from './lib/analytics';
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

describe('notice navigation', () => {
  it('opens the notified conversation even when it is absent from recents', async () => {
    window.history.replaceState(null, '', '/projects');
    render(<App />);
    await settle();
    act(() => spies.openNotice({ target: { scheduleId: 'schedule-1', runId: 'older-run', conversationId: 'older-conversation' } }));
    await waitFor(() => expect(window.location.pathname).toBe('/c/older-conversation'));
    expect(trackTaskOpened).toHaveBeenCalledExactlyOnceWith('notification');

    // A notice for the chat already on screen is not another opening.
    act(() => spies.openNotice({ target: { conversationId: 'older-conversation' } }));
    expect(trackTaskOpened).toHaveBeenCalledTimes(1);
  });

  it('falls back to the schedule for a run that never created a conversation', async () => {
    window.history.replaceState(null, '', '/projects');
    render(<App />);
    await settle();
    act(() => spies.openNotice({ target: { scheduleId: 'schedule-1', runId: 'setup-failure', conversationId: null } }));
    await waitFor(() => expect(window.location.pathname).toBe('/scheduled/schedule-1'));
  });

  it('opens a supported destination for an unfamiliar notice kind', async () => {
    window.history.replaceState(null, '', '/projects');
    render(<App />);
    await settle();
    act(() => spies.openNotice({
      kind: 'approval.requested',
      target: { approvalId: 'approval-1' },
      fallback: { summary: 'A task is waiting for approval.', destination: { kind: 'schedule', id: 'schedule-1' } },
    }));
    await waitFor(() => expect(window.location.pathname).toBe('/scheduled/schedule-1'));
  });
});
