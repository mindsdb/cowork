// The chat cards, the rail and open viewers read the shared artifacts store, so
// a turn that renames an artifact must refresh it. Only a turn end does: App's
// own list reloads (startup, a route change) leave the store alone.
//
// Mounting pattern copied from App.incompleteReason.test.jsx.
import { it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  revalidate: vi.fn(),
  fetchSessions: vi.fn(),
  fetchSession: vi.fn(),
  fetchSessionResult: vi.fn(),
}));

vi.mock('./lib/artifactsStore', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    revalidate: (...args) => {
      spies.revalidate(...args);
      return actual.revalidate(...args);
    },
  };
});

const streams = [];

vi.mock('./api');

vi.mock('../platform/host');

import App from './App';
import { fetchSessions, fetchSession, fetchSessionResult, streamMessage } from './api';
import { __resetDraftsForTests } from './lib/draftStore';

fetchSessions.mockImplementation((...args) => spies.fetchSessions(...args));
fetchSession.mockImplementation((...args) => spies.fetchSession(...args));
fetchSessionResult.mockImplementation((...args) => spies.fetchSessionResult(...args));
streamMessage.mockImplementation((...args) => {
  const handle = { kind: 'reply', opts: args[args.length - 1], abort: vi.fn() };
  streams.push(handle);
  return handle;
});

const baseTask = {
  id: 'conv-a', title: 'Alpha task', status: 'idle', projectName: 'general',
  hasMoreMessages: false, messagesCursor: null, messages: [],
};

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  __resetDraftsForTests();
  streams.length = 0;
  spies.revalidate.mockClear();
  spies.fetchSessions.mockReset().mockResolvedValue([
    { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
  ]);
  spies.fetchSession.mockReset().mockResolvedValue({ id: 'conv-a', messages: [], hasMoreMessages: false, messagesCursor: null });
  spies.fetchSessionResult.mockReset().mockResolvedValue({ status: 'ok', task: baseTask });
});

it('refreshes the shared store with a fresh load when a turn ends', async () => {
  const user = userEvent.setup();
  render(<App />);
  await user.click(await screen.findByText('Alpha task'));
  const composer = await waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
  await user.click(composer);
  await user.keyboard('Rename the deck');
  await user.keyboard('{Enter}');
  const stream = await waitFor(() => {
    if (!streams.length) throw new Error('stream not started yet');
    return streams[streams.length - 1];
  });
  expect(spies.revalidate).not.toHaveBeenCalled();

  await act(async () => {
    stream.opts.onEvent({ type: 'response.output_text.delta', delta: 'Renamed it.' });
    stream.opts.onEvent({ type: 'response.completed', response: { status: 'completed' } });
    stream.opts.onDone();
    await Promise.resolve();
  });

  expect(spies.revalidate).toHaveBeenCalledTimes(1);
  expect(spies.revalidate).toHaveBeenCalledWith({ fresh: true });
});
