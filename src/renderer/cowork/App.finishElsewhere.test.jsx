/* Which conversation stays on screen when a turn finishes. A person can start
   an answer, open another conversation and keep working there; the answer
   finishing must not pull them back. The chat tree is stubbed so the test
   reads App's active task directly. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/* The handlers each stream site hands its API call, by site. */
const streams = vi.hoisted(() => {
  const opened = { send: [], newSession: [] };
  const capture = (list) => (...args) => {
    const handle = { opts: args[args.length - 1], abort: () => {} };
    list.push(handle);
    return handle;
  };
  return { opened, capture };
});

vi.mock('./api');

vi.mock('./views/ChatView', () => ({
  default: ({ task, onSend }) => (
    <div>
      <div>{`Chat task: ${task?.title || 'none'}`}</div>
      <button type="button" onClick={() => onSend?.('How many units?')}>Send</button>
    </div>
  ),
}));

vi.mock('./views/HomeView', () => ({
  default: ({ onSend }) => (
    <button type="button" onClick={() => onSend?.('Build a stock page')}>Send from home</button>
  ),
}));

vi.mock('./views/ProjectsView', () => ({
  default: ({ tasks, onSelectTask }) => (
    <div>
      {(tasks || []).map((t) => (
        <button key={t.id} type="button" onClick={() => onSelectTask(t.id)}>
          {`Open task ${t.title}`}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('../platform/host');

import App from './App';
import { fetchSessions, fetchSession, fetchSessionResult, fetchOlderMessages, fetchProjects, streamMessage, streamNewSession } from './api';

fetchSessions.mockImplementation(async () => [
  { id: 'conv-a', title: 'Stock task', messages: [], status: 'idle' },
  { id: 'conv-b', title: 'Sales task', messages: [], status: 'idle' },
]);
fetchSession.mockImplementation(async (id) => ({ id, messages: [] }));
fetchSessionResult.mockImplementation(async (id) => ({ status: 'ok', task: { id, messages: [] } }));
fetchOlderMessages.mockImplementation(async () => null);
fetchProjects.mockImplementation(async () => [{ id: 'proj-general', name: 'general', path: '/tmp/general' }]);
streamMessage.mockImplementation(streams.capture(streams.opened.send));
streamNewSession.mockImplementation(streams.capture(streams.opened.newSession));

/* A whole turn, then its end, as the stream site's API call delivers them.
   The new-conversation path learns its server id only at the end, the case
   where App still has to rename the conversation it is showing. */
const finishTurn = (handle, conversationId) => act(() => {
  handle.opts.onEvent({ type: 'response.output_text.delta', delta: 'Done.' });
  handle.opts.onEvent({
    type: 'response.completed',
    assistant_message_id: 'a1',
    response: { id: 'r1', status: 'completed', output: [{ id: 'msg-1', status: 'completed', content: [{ type: 'output_text', text: 'Done.' }] }] },
  });
  handle.opts.onDone(conversationId);
});

const openTask = async (user, title) => {
  await user.click(await screen.findByRole('button', { name: 'Projects' }));
  await user.click(await screen.findByRole('button', { name: `Open task ${title}` }));
  expect(await screen.findByText(`Chat task: ${title}`)).toBeInTheDocument();
};

const startFromHome = async (user) => {
  await user.click(await screen.findByRole('button', { name: 'Send from home' }));
  await waitFor(() => expect(streams.opened.newSession).toHaveLength(1));
  expect(screen.getByText('Chat task: Build a stock page')).toBeInTheDocument();
};

describe('a turn finishing', () => {
  beforeEach(() => {
    // App reads its first route from the address bar, which a test before this one moved.
    window.history.replaceState(null, '', '/');
    localStorage.clear();
    for (const list of Object.values(streams.opened)) list.length = 0;
  });

  it('leaves another conversation on screen when a new conversation finishes', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startFromHome(user);

    await openTask(user, 'Sales task');
    await finishTurn(streams.opened.newSession[0], 'conv-new');
    expect(screen.getByText('Chat task: Sales task')).toBeInTheDocument();
  });

  it('keeps showing a new conversation that finishes while it is on screen', async () => {
    const user = userEvent.setup();
    render(<App />);
    await startFromHome(user);

    await finishTurn(streams.opened.newSession[0], 'conv-new');
    expect(screen.getByText('Chat task: Build a stock page')).toBeInTheDocument();
    expect(screen.queryByLabelText('Finished since you last opened it')).toBeNull();
  });

  it('leaves another conversation on screen when a follow-up finishes', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openTask(user, 'Stock task');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(streams.opened.send).toHaveLength(1));

    await openTask(user, 'Sales task');
    await finishTurn(streams.opened.send[0], 'conv-a');
    expect(screen.getByText('Chat task: Sales task')).toBeInTheDocument();
    expect(await screen.findByLabelText('Finished since you last opened it')).toBeInTheDocument();

    await openTask(user, 'Stock task');
    await waitFor(() => expect(screen.queryByLabelText('Finished since you last opened it')).toBeNull());
    await openTask(user, 'Sales task');
    expect(screen.queryByLabelText('Finished since you last opened it')).toBeNull();
  });
});
