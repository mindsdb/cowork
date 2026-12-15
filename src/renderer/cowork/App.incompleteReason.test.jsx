// ENG-3436: a live answer that stopped early shows its reason without a reload.
// Drives App's own onDone, which builds the final message from the stream state;
// the ChatView tests hand it a row with incompleteReason already set.
//
// Mounting pattern copied from App.deleteTurnByMessageId.test.jsx.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  trackFirstResponse: vi.fn(),
  fetchSessions: vi.fn(),
  fetchSession: vi.fn(),
  fetchSessionResult: vi.fn(),
}));

vi.mock('./lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackFirstResponse: spies.trackFirstResponse,
}));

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
  spies.trackFirstResponse.mockClear();
  spies.fetchSessions.mockReset().mockResolvedValue([
    { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
  ]);
  spies.fetchSession.mockReset().mockResolvedValue({ id: 'conv-a', messages: [], hasMoreMessages: false, messagesCursor: null });
  spies.fetchSessionResult.mockReset().mockResolvedValue({ status: 'ok', task: baseTask });
});

const partialAnswer = { type: 'response.output_text.delta', delta: 'Here is how far I got.' };

async function finishTurnWith(user, response, terminal = { type: 'response.completed', response }, event = partialAnswer) {
  render(<App />);
  await user.click(await screen.findByText('Alpha task'));
  const composer = await waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
  await user.click(composer);
  await user.keyboard('Find the figure');
  await user.keyboard('{Enter}');

  const stream = await waitFor(() => {
    if (!streams.length) throw new Error('stream not started yet');
    return streams[streams.length - 1];
  });
  await act(async () => {
    stream.opts.onEvent(event);
    stream.opts.onEvent(terminal);
    stream.opts.onDone();
    await Promise.resolve();
  });
  if (event === partialAnswer) await screen.findByText(partialAnswer.delta);
}

describe('a live answer that stopped early', () => {
  it('shows the reason as soon as the turn ends', async () => {
    await finishTurnWith(userEvent.setup(), {
      status: 'incomplete', incomplete_details: { reason: 'spend_ceiling' },
    });
    expect(screen.getByTestId('incomplete-reason')).toHaveTextContent("Stopped at this task's token limit.");
  });

  // ENG-4345: a turn stopped from elsewhere (another tab, a teammate) says so.
  it('shows a Stop as stopped', async () => {
    await finishTurnWith(userEvent.setup(), null, { type: 'response.cancelled' });
    expect(screen.getByTestId('incomplete-reason')).toHaveTextContent('Stopped.');
  });

  it('keeps a stopped tool-only turn visible without counting it as a successful first response', async () => {
    await finishTurnWith(userEvent.setup(), null, { type: 'response.cancelled' }, {
      type: 'response.in_progress', thought_role: 'thought.tool_call.progress',
      tool_use_id: 'shell-1', tool_name: 'shell', content: 'Running command',
    });
    expect(await screen.findByTestId('incomplete-reason')).toHaveTextContent('Stopped.');
    expect(spies.trackFirstResponse).not.toHaveBeenCalled();
  });

  it.each([
    ['spend_ceiling', "Stopped at this task's token limit."],
    ['round_cap', "Stopped at this task's step limit."],
    ['time_limit', "Stopped at this task's time limit."],
    ['content_filter', "The model's safety filter blocked part of this reply."],
  ])('says why a tool-only turn stopped at %s', async (reason, line) => {
    await finishTurnWith(userEvent.setup(), { status: 'incomplete', incomplete_details: { reason } }, undefined, {
      type: 'response.in_progress', thought_role: 'thought.tool_call.progress',
      tool_use_id: 'shell-1', tool_name: 'shell', content: 'Running command',
    });
    expect(await screen.findByTestId('incomplete-reason')).toHaveTextContent(line);
  });

  it('shows nothing for an answer that finished', async () => {
    await finishTurnWith(userEvent.setup(), { status: 'completed', incomplete_details: null });
    expect(screen.queryByTestId('incomplete-reason')).toBeNull();
    expect(spies.trackFirstResponse).toHaveBeenCalledWith('success', undefined);
  });
});
