// Home lists the tasks that finished since the person last had them open, each
// saying how it ended (ENG-5106). That needs the task's transcript. The startup
// warm-up only reads the newest conversations, and scheduled runs count among
// them, so an account with a busy schedule had its own tasks past the warm-up.
// Home reads those transcripts itself. Opening a task takes it off the list.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Each test renders the whole App, which takes 3 to 5 s on a CI runner, so the
// default 5 s budget leaves too little room on a busy one.
vi.setConfig({ testTimeout: 15_000 });

const spies = vi.hoisted(() => ({
  fetchSessions: vi.fn(),
  fetchSession: vi.fn(),
}));

vi.mock('./api');

vi.mock('../platform/host');

import App from './App';
import { fetchSessions, fetchSession, fetchSkills } from './api';
import { __resetDraftsForTests } from './lib/draftStore';
import { FINISHED_SEEN_KEY } from './lib/finishedTasks';

fetchSessions.mockImplementation((...args) => spies.fetchSessions(...args));
fetchSession.mockImplementation((...args) => spies.fetchSession(...args));
fetchSkills.mockImplementation(async () => []);

const HOUR = 60 * 60 * 1000;
const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();

// What fetchSessions hands back: list rows, transcripts not read yet.
const row = (id, msAgo, extra = {}) => ({
  id, title: `Task ${id}`, updatedAt: iso(msAgo), messages: [], messagesStatus: 'loading', projectName: 'general', ...extra,
});
const ownTask = row('own', 3 * HOUR, { title: 'Quarterly budget review' });
const scheduledRuns = Array.from({ length: 60 }, (_, i) => row(`run-${i}`, 2 * HOUR - i * 60_000, { scheduledId: 'sched-1' }));

/* Fake setTimeout that also follows the wall clock, so App keeps running and a
   test can move its clock past a settle time instead of sleeping through it. */
async function wait(ms) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

/* Hovers a task's sidebar row, for the hint a finished one shows. */
async function hoverSidebarRow(title) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.hover(await screen.findByRole('button', { name: title }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  // Seen marks from before these tasks, so they read as finished and unseen.
  window.localStorage.setItem(FINISHED_SEEN_KEY, JSON.stringify({ baseline: iso(48 * HOUR), seen: {} }));
  __resetDraftsForTests();
  spies.fetchSessions.mockReset().mockResolvedValue([...scheduledRuns, ownTask]);
  spies.fetchSession.mockReset().mockImplementation(async (id) => (id === 'own' ? {
    ...ownTask,
    messagesStatus: 'loaded',
    messages: [
      { role: 'user', id: 'u1', content: 'Review my budget' },
      { role: 'assistant', id: 'a1', content: 'Your spending is on track for the quarter.' },
    ],
    hasMoreMessages: false,
    messagesCursor: null,
  } : null));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a finished task the warm-up never read', () => {
  it('keeps old sidebar marks neutral until their failed or stopped outcome loads', async () => {
    const day = 24 * HOUR;
    window.localStorage.setItem(FINISHED_SEEN_KEY, JSON.stringify({ baseline: iso(60 * day), seen: {} }));
    const recent = Array.from({ length: 3 }, (_, i) => row(`recent-${i}`, (i + 1) * HOUR));
    const old = [row('failed-old', 30 * day), row('stopped-old', 31 * day)];
    let onItems;
    spies.fetchSessions.mockReset().mockImplementation(async (opts = {}) => {
      if (opts.onItems) onItems = opts.onItems;
      return [...scheduledRuns, ...recent, ...old];
    });
    spies.fetchSession.mockReset().mockResolvedValue(null);
    render(<App />);
    await waitFor(() => expect(onItems).toBeTypeOf('function'));
    await waitFor(() => expect(screen.getAllByLabelText('Updated since you last opened it')).toHaveLength(5));
    // Only the newest few get their transcripts read; old ones wait for the warm-up.
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalledWith('recent-0'), { timeout: 5000 });
    expect(spies.fetchSession).not.toHaveBeenCalledWith('failed-old');
    expect(spies.fetchSession).not.toHaveBeenCalledWith('stopped-old');
    act(() => {
      onItems('failed-old', [{ role: 'user', content: 'Build' }, { role: 'error', content: 'Failed' }]);
      onItems('stopped-old', [{ role: 'user', content: 'Build' }, { role: 'assistant', content: 'Partial', incompleteReason: 'user_stopped' }]);
    });
    expect(await screen.findByLabelText('Failed since you last opened it')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Updated since you last opened it')).toHaveLength(3);
    expect(screen.queryByLabelText('Finished since you last opened it')).toBeNull();
  });

  it('reads the task itself, and its sidebar row says how it ended', async () => {
    render(<App />);
    await screen.findByLabelText('Finished since you last opened it', {}, { timeout: 5000 });
    await hoverSidebarRow('Quarterly budget review');
    expect(await screen.findByText('Your spending is on track for the quarter.')).toBeInTheDocument();
    expect(spies.fetchSession).toHaveBeenCalledWith('own');
  });

  it('still marks the task when that read fails, and reads it once', async () => {
    spies.fetchSession.mockReset().mockResolvedValue(null);
    render(<App />);
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalledWith('own'));
    await wait(300);
    expect(await screen.findByLabelText('Updated since you last opened it', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(spies.fetchSession).toHaveBeenCalledTimes(1);
  });

  it('keeps a transcript that arrived while its read was pending', async () => {
    let finishRead;
    spies.fetchSession.mockReset().mockImplementation((id) => (id === 'own'
      ? new Promise((resolve) => { finishRead = resolve; })
      : Promise.resolve(null)));
    let onItems;
    spies.fetchSessions.mockReset().mockImplementation(async (opts = {}) => {
      if (opts.onItems) onItems = opts.onItems;
      return [...scheduledRuns, ownTask];
    });
    render(<App />);
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalledWith('own'));
    // The task fills by another path (here the warm-up's callback) first.
    act(() => {
      onItems('own', [
        { role: 'user', id: 'u1', content: 'Review my budget' },
        { role: 'assistant', id: 'a1', content: 'Rent is your largest cost this quarter.' },
      ], { hasMoreMessages: false, messagesCursor: null });
    });
    await screen.findByLabelText('Finished since you last opened it', {}, { timeout: 5000 });
    await act(async () => {
      finishRead({
        ...ownTask,
        messagesStatus: 'loaded',
        messages: [{ role: 'assistant', id: 'a0', content: 'An older page that must not replace it.' }],
        hasMoreMessages: false,
        messagesCursor: null,
      });
    });
    await hoverSidebarRow('Quarterly budget review');
    expect(await screen.findByText('Rent is your largest cost this quarter.')).toBeInTheDocument();
    expect(screen.queryByText(/An older page/)).toBeNull();
  });

  it('reads the task once, not again after it loads', async () => {
    render(<App />);
    await screen.findByLabelText('Finished since you last opened it', {}, { timeout: 5000 });
    await wait(300);
    expect(spies.fetchSession.mock.calls.filter(([id]) => id === 'own')).toHaveLength(1);
  });

  it('leaves a task the warm-up reads to the warm-up', async () => {
    spies.fetchSessions.mockReset().mockResolvedValue([ownTask, ...scheduledRuns.slice(0, 5)]);
    render(<App />);
    await screen.findByText('Quarterly budget review');
    await wait(300);
    expect(spies.fetchSession).not.toHaveBeenCalledWith('own');
  });
});

/* ENG-5106: the Continue card hid a task only once dismissed, so opening it
   changed nothing and it came back on every visit to Home. */
describe('a finished task the person opens', () => {
  it('loses its mark once the person has had it open', async () => {
    render(<App />);
    await screen.findByLabelText('Finished since you last opened it', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Quarterly budget review' }));
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    fireEvent.click(await screen.findByRole('button', { name: /new task/i }));
    await waitFor(() => expect(screen.queryByLabelText('Finished since you last opened it')).toBeNull());
  }, 20_000);
});
