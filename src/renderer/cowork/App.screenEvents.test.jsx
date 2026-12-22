/* task_opened counts an existing chat the person picked: not a new task, and
   not the chat already on screen. The chat tree is stubbed; the real Sidebar
   renders. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('./api');

vi.mock('./views/ChatView', () => ({
  default: ({ task, onOpenTaskBrowser }) => (
    <div>
      <div>{`Chat task: ${task?.title || 'none'}`}</div>
      <button type="button" onClick={() => onOpenTaskBrowser?.('conv-a', 'browser-1')}>Show browser</button>
    </div>
  ),
}));

vi.mock('./views/HomeView', () => ({
  default: ({ onSend }) => (
    <button type="button" onClick={() => onSend?.('Build a stock page')}>Send from home</button>
  ),
}));

vi.mock('./views/ProjectsView', () => ({
  default: ({ onCreateProject }) => (
    <div>
      <button type="button" onClick={() => onCreateProject({ name: 'Made by the dialog', _alreadyCreated: true })}>Dialog created</button>
      <button type="button" onClick={() => onCreateProject({ name: 'Made here' })}>Create here</button>
    </div>
  ),
}));

vi.mock('../platform/host');

vi.mock('./lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackTaskOpened: vi.fn(),
  trackProjectCreated: vi.fn(),
  trackViewOpened: vi.fn(),
}));

import App from './App';
import { fetchSessions, fetchSession, fetchSessionResult, fetchOlderMessages, fetchProjects, fetchInFlightList, createProject } from './api';
import { trackTaskOpened, trackProjectCreated, trackViewOpened } from './lib/analytics';

const SESSIONS = [
  { id: 'conv-a', title: 'Stock task', messages: [], status: 'idle' },
  { id: 'conv-b', title: 'Sales task', messages: [], status: 'idle' },
];
const sessionOf = (id) => SESSIONS.find((s) => s.id === id) || { id, messages: [] };
fetchSessions.mockImplementation(async () => SESSIONS);
fetchSession.mockImplementation(async (id) => sessionOf(id));
fetchSessionResult.mockImplementation(async (id) => ({ status: 'ok', task: sessionOf(id) }));
fetchOlderMessages.mockImplementation(async () => null);
fetchProjects.mockImplementation(async () => [{ id: 'proj-general', name: 'general', path: '/tmp/general' }]);
fetchInFlightList.mockResolvedValue([]);

describe("Cowork's own screen events", () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    localStorage.clear();
    vi.mocked(trackTaskOpened).mockClear();
    vi.mocked(trackViewOpened).mockClear();
    vi.mocked(trackProjectCreated).mockClear();
  });

  it('counts a chat picked in the sidebar, not a new task or the chat already open', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Send from home' }));
    await screen.findByText(/^Chat task:/);
    expect(trackTaskOpened).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByText('Sales task'));
    await screen.findByText('Chat task: Sales task');
    expect(trackTaskOpened).toHaveBeenCalledExactlyOnceWith('sidebar');

    // Picking the chat already on screen is not another opening.
    fireEvent.click(screen.getAllByText('Sales task')[0]);
    expect(trackTaskOpened).toHaveBeenCalledTimes(1);
  });

  it('does not count the chat the page opens on', async () => {
    window.history.replaceState(null, '', '/c/conv-b');
    render(<App />);
    await screen.findByText('Chat task: Sales task');
    expect(trackTaskOpened).not.toHaveBeenCalled();
  });

  it("does not count the app's own move to another chat", async () => {
    render(<App />);
    fireEvent.click(await screen.findByText('Sales task'));
    await screen.findByText('Chat task: Sales task');
    vi.mocked(trackTaskOpened).mockClear();

    // A click while the first chat is still loading is dropped, so click again
    // until the move lands.
    await waitFor(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Show browser' }));
      expect(screen.getByText('Chat task: Stock task')).toBeTruthy();
    });
    expect(trackTaskOpened).not.toHaveBeenCalled();
  });

  it('does not count the general project the app creates for a first send', async () => {
    fetchProjects.mockResolvedValue([]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Send from home' }));
    await waitFor(() => expect(createProject).toHaveBeenCalledWith('general'));
    await screen.findByText(/^Chat task:/);
    expect(trackProjectCreated).not.toHaveBeenCalled();
    fetchProjects.mockResolvedValue([{ id: 'proj-general', name: 'general', path: '/tmp/general' }]);
  });

  it('leaves a project the new-project dialog made to the dialog, and counts one made here', async () => {
    window.history.replaceState(null, '', '/projects');
    render(<App />);
    fetchProjects.mockClear();
    fireEvent.click(await screen.findByRole('button', { name: 'Dialog created' }));
    await waitFor(() => expect(fetchProjects).toHaveBeenCalled());
    expect(trackProjectCreated).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Create here' }));
    await waitFor(() => expect(trackProjectCreated).toHaveBeenCalledExactlyOnceWith({ from: 'projects_page' }));
  });

  it('reports each route it lands on to the screen tracker', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Send from home' });
    await waitFor(() => expect(trackViewOpened).toHaveBeenCalledWith('home'));
  });
});
