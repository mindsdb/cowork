/* task_opened counts an existing chat the person picked: not a new task, and
   not the chat already on screen. The chat tree is stubbed; the real Sidebar
   renders. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('./api');

vi.mock('./views/ChatView', () => ({
  default: ({ task }) => <div>{`Chat task: ${task?.title || 'none'}`}</div>,
}));

vi.mock('./views/HomeView', () => ({
  default: ({ onSend }) => (
    <button type="button" onClick={() => onSend?.('Build a stock page')}>Send from home</button>
  ),
}));

vi.mock('../platform/host');

vi.mock('./lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackTaskOpened: vi.fn(),
  trackViewOpened: vi.fn(),
}));

import App from './App';
import { fetchSessions, fetchSession, fetchSessionResult, fetchOlderMessages, fetchProjects, fetchInFlightList } from './api';
import { trackTaskOpened, trackViewOpened } from './lib/analytics';

fetchSessions.mockImplementation(async () => [
  { id: 'conv-a', title: 'Stock task', messages: [], status: 'idle' },
  { id: 'conv-b', title: 'Sales task', messages: [], status: 'idle' },
]);
fetchSession.mockImplementation(async (id) => ({ id, messages: [] }));
fetchSessionResult.mockImplementation(async (id) => ({ status: 'ok', task: { id, messages: [] } }));
fetchOlderMessages.mockImplementation(async () => null);
fetchProjects.mockImplementation(async () => [{ id: 'proj-general', name: 'general', path: '/tmp/general' }]);
fetchInFlightList.mockResolvedValue([]);

describe('task_opened', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    localStorage.clear();
    vi.mocked(trackTaskOpened).mockClear();
    vi.mocked(trackViewOpened).mockClear();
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

  it('reports each route it lands on to the screen tracker', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Send from home' });
    await waitFor(() => expect(trackViewOpened).toHaveBeenCalledWith('home'));
  });
});
