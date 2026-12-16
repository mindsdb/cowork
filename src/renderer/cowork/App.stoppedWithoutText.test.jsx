/* A turn can end after running tools or making a file, before any answer.
   Each of App's four stream sites builds the finished message on its own, so
   each is driven here: a reply, a reconnect to a running turn, a chat started
   from home, and a turn a connection form started. The chat tree is stubbed to
   read App's finished message; ChatView.incompleteReason.test.jsx covers the
   line itself. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const streams = vi.hoisted(() => {
  const opened = { send: [], tail: [], newSession: [], vault: [] };
  const capture = (list) => (...args) => {
    const handle = { opts: args[args.length - 1], abort: () => {} };
    list.push(handle);
    return handle;
  };
  return { opened, capture };
});

vi.mock('./api');

vi.mock('./views/ChatView', () => ({
  default: ({ task, onSend, onSubmitDataVaultForm }) => (
    <div>
      <div>{`Chat task: ${task?.title || 'none'}`}</div>
      <div data-testid="status">{task?.status}</div>
      <div data-testid="home-row">{JSON.stringify(finishedSummary({ ...task, messagesStatus: 'loaded' }))}</div>
      <button type="button" onClick={() => onSend?.('How many units?')}>Send</button>
      <button
        type="button"
        onClick={() => onSubmitDataVaultForm?.({
          formId: 'form-1', formSpec: { engine: 'postgres' }, values: {}, skipped: [], name: 'stock', method: null,
        })}
      >Submit form</button>
      {(task?.messages || []).filter((m) => m.role === 'assistant').map((m, i) => (
        <pre key={i} data-testid="answer">
          {JSON.stringify({ reason: m.incompleteReason || null, worked: !!m.steps?.length })}
        </pre>
      ))}
    </div>
  ),
}));

vi.mock('./views/HomeView', () => ({
  default: ({ onSend }) => (
    <button type="button" onClick={() => onSend?.('How many units?')}>Send from home</button>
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
import { finishedSummary } from './lib/finishedTasks';
import { fetchInFlightStatus, fetchProjects, fetchSessions, fetchSession, fetchSessionResult, fetchOlderMessages, streamMessage, tailInFlight, streamNewSession, streamDataVaultSubmission } from './api';

fetchSessions.mockImplementation(async () => [{ id: 'conv-a', title: 'Stock task', messages: [], status: 'idle' }]);
fetchSession.mockImplementation(async (id) => ({ id, messages: [] }));
fetchSessionResult.mockImplementation(async (id) => ({ status: 'ok', task: { id, messages: [] } }));
fetchOlderMessages.mockImplementation(async () => null);
fetchProjects.mockImplementation(async () => [{ id: 'proj-general', name: 'general', path: '/tmp/general' }]);
streamMessage.mockImplementation(streams.capture(streams.opened.send));
tailInFlight.mockImplementation(streams.capture(streams.opened.tail));
streamNewSession.mockImplementation(streams.capture(streams.opened.newSession));
streamDataVaultSubmission.mockImplementation(streams.capture(streams.opened.vault));

const TOOL = {
  type: 'response.in_progress', thought_role: 'thought.tool_call.progress',
  tool_use_id: 'shell-1', tool_name: 'shell', content: 'Running command',
};

const ARTIFACT = {
  type: 'response.artifact_created',
  artifact: { slug: 'stock-report', title: 'Stock report', type: 'html-app', file_path: '/tmp/general/stock-report/index.html' },
};

const openStockTask = async (user) => {
  await user.click(await screen.findByRole('button', { name: 'Projects' }));
  await user.click(await screen.findByRole('button', { name: 'Open task Stock task' }));
  expect(await screen.findByText('Chat task: Stock task')).toBeInTheDocument();
};

/* Starts a turn at each site and returns its stream handle and conversation. */
const SITES = {
  'a reply': async (user) => {
    await openStockTask(user);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(streams.opened.send).toHaveLength(1));
    return [streams.opened.send[0], 'conv-a'];
  },
  'a reconnect to a running turn': async (user) => {
    vi.mocked(fetchInFlightStatus).mockResolvedValue({ in_flight: true });
    await openStockTask(user);
    await waitFor(() => expect(streams.opened.tail).toHaveLength(1));
    return [streams.opened.tail[0], 'conv-a'];
  },
  'a chat started from home': async (user) => {
    await user.click(await screen.findByRole('button', { name: 'Send from home' }));
    await waitFor(() => expect(streams.opened.newSession).toHaveLength(1));
    return [streams.opened.newSession[0], 'conv-new'];
  },
  'a connection form': async (user) => {
    await openStockTask(user);
    await user.click(screen.getByRole('button', { name: 'Submit form' }));
    await waitFor(() => expect(streams.opened.vault).toHaveLength(1));
    return [streams.opened.vault[0], 'conv-a'];
  },
};

const endWithoutText = async (site, reason, { tool = true, artifact = false, response = { status: 'incomplete', incomplete_details: { reason } } } = {}) => {
  const user = userEvent.setup();
  render(<App />);
  const [handle, conversationId] = await SITES[site](user);
  await act(async () => {
    handle.opts.onEvent({ type: 'response.created', response: { id: 'r1' }, conversation_id: conversationId });
    if (tool) handle.opts.onEvent(TOOL);
    if (artifact) handle.opts.onEvent(ARTIFACT);
    handle.opts.onEvent({ type: 'response.completed', response: { id: 'r1', ...response } });
    handle.opts.onDone(conversationId);
  });
  await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('idle'));
};

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  for (const list of Object.values(streams.opened)) list.length = 0;
  vi.mocked(fetchInFlightStatus).mockResolvedValue({ in_flight: false });
});

describe.each(Object.keys(SITES))('%s that ends with no answer text', (site) => {
  it('keeps its work and the limit that stopped it', async () => {
    await endWithoutText(site, 'time_limit');
    expect(JSON.parse(screen.getByTestId('answer').textContent)).toEqual({ reason: 'time_limit', worked: true });
  });

  it('keeps the limit when no tool ran either', async () => {
    await endWithoutText(site, 'content_filter', { tool: false });
    expect(JSON.parse(screen.getByTestId('answer').textContent)).toEqual({ reason: 'content_filter', worked: false });
  });

  it('adds no empty answer for an internal reason', async () => {
    await endWithoutText(site, 'handback_stuck');
    expect(screen.queryByTestId('answer')).toBeNull();
  });

  it('keeps what it made when an internal reason ended it, and Home names it', async () => {
    await endWithoutText(site, 'handback_stuck', { artifact: true });
    expect(screen.getByTestId('answer')).toBeInTheDocument();
    expect(JSON.parse(screen.getByTestId('home-row').textContent)).toMatchObject({ state: 'artifact', artifactTitle: 'Stock report' });
  });

  it('keeps what it made when it finished normally', async () => {
    await endWithoutText(site, null, { artifact: true, response: { status: 'completed' } });
    expect(JSON.parse(screen.getByTestId('home-row').textContent)).toMatchObject({ state: 'artifact', artifactTitle: 'Stock report' });
  });
});
