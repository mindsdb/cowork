// Home lists the tasks that finished since the person last had them open, each
// saying how it ended (ENG-5106). That needs the task's transcript. The startup
// warm-up only reads the newest conversations, and scheduled runs count among
// them, so an account with a busy schedule had its own tasks past the warm-up.
// Home reads those transcripts itself. Opening a task takes it off the list.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

// Each test renders the whole App, which takes 3 to 5 s on a CI runner, so the
// default 5 s budget leaves too little room on a busy one.
vi.setConfig({ testTimeout: 15_000 });

const spies = vi.hoisted(() => ({
  fetchSessions: vi.fn(),
  fetchSession: vi.fn(),
}));

vi.mock('./api');

vi.mock('../platform/host');

import { host } from '../platform/host';
import App from './App';
import { fetchSessions, fetchSession, fetchSessionResult, fetchSkills, streamMessage, streamNewSession, uploadAttachments } from './api';
import { __resetDraftsForTests } from './lib/draftStore';
import { FINISHED_SEEN_KEY } from './lib/finishedTasks';

fetchSessions.mockImplementation((...args) => spies.fetchSessions(...args));
fetchSession.mockImplementation((...args) => spies.fetchSession(...args));
fetchSkills.mockImplementation(async () => []);

const streams = [];
function captureStream(...args) {
  const handle = { opts: args[args.length - 1], abort: vi.fn() };
  streams.push(handle);
  return handle;
}
streamMessage.mockImplementation(captureStream);
streamNewSession.mockImplementation(captureStream);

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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
  // Seen marks from before these tasks, so they read as finished and unseen.
  window.localStorage.setItem(FINISHED_SEEN_KEY, JSON.stringify({ baseline: iso(48 * HOUR), seen: {} }));
  __resetDraftsForTests();
  streams.length = 0;
  streamNewSession.mockClear();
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
  it('reads the task itself and lists it, saying how it ended', async () => {
    render(<App />);
    const card = await screen.findByTestId('home-finished-task', {}, { timeout: 5000 });
    expect(card).toHaveTextContent('Quarterly budget review');
    expect(card).toHaveTextContent('Your spending is on track for the quarter.');
    expect(spies.fetchSession).toHaveBeenCalledWith('own');
  });

  it('still lists the task when that read fails, and reads it once', async () => {
    spies.fetchSession.mockReset().mockResolvedValue(null);
    render(<App />);
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalledWith('own'));
    await wait(300);
    expect(await screen.findByTestId('home-finished-task', {}, { timeout: 5000 })).toHaveTextContent('Quarterly budget review');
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
    const card = await screen.findByTestId('home-finished-task', {}, { timeout: 5000 });
    expect(card).toHaveTextContent('Rent is your largest cost this quarter.');
    await act(async () => {
      finishRead({
        ...ownTask,
        messagesStatus: 'loaded',
        messages: [{ role: 'assistant', id: 'a0', content: 'An older page that must not replace it.' }],
        hasMoreMessages: false,
        messagesCursor: null,
      });
    });
    expect(screen.getByTestId('home-finished-task')).toHaveTextContent('Rent is your largest cost this quarter.');
    expect(screen.getByTestId('home-finished-task')).not.toHaveTextContent('An older page');
  });

  it('reads the task once, not again after it loads', async () => {
    render(<App />);
    await screen.findByTestId('home-finished-task', {}, { timeout: 5000 });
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
  it('leaves the list once the person has had it open', async () => {
    render(<App />);
    const listed = await screen.findByTestId('home-finished-task', {}, { timeout: 5000 });
    fireEvent.click(listed);
    await waitFor(() => expect(window.location.pathname).not.toBe('/'));
    act(() => { window.history.back(); });
    fireEvent.click(await screen.findByRole('button', { name: /new task/i }));
    await screen.findByRole('button', { name: /^Clear$/ }).catch(() => null);
    await waitFor(() => expect(screen.queryByTestId('home-finished-task')).toBeNull());
  }, 20_000);
});

/* Found in review: Clear marked only the rows on screen, so older unseen
   tasks moved straight up into the list. */
describe('Clear on Home', () => {
  it('marks every unseen finished task, not only the ones listed', async () => {
    const own = Array.from({ length: 5 }, (_, i) => row(`own-${i}`, (3 + i) * HOUR, { title: `Own task ${i}` }));
    spies.fetchSessions.mockReset().mockResolvedValue(own);
    spies.fetchSession.mockReset().mockResolvedValue(null);
    render(<App />);
    await waitFor(() => expect(screen.getAllByTestId('home-finished-task')).toHaveLength(3), { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(screen.queryByTestId('home-finished-task')).toBeNull());
   }, 20_000);
});

describe('a task whose turn ends in this window', () => {
  /* The task was last touched before the seen baseline, so only the new turn
     can put it on Home. */
  beforeEach(() => {
    const read = { ...ownTask, updatedAt: iso(72 * HOUR) };
    spies.fetchSessions.mockReset().mockResolvedValue([read]);
  });

  async function startTurn(id = 'own') {
    render(<App />);
    fireEvent.click(await screen.findByText('Quarterly budget review'));
    // Re-enter Home after startup so the composer skips the intro.
    if (id !== 'own') {
      await waitFor(() => expect(document.querySelector('textarea')).not.toBeNull());
      await goHome();
    }
    const composer = await waitFor(() => {
      const box = document.querySelector('textarea');
      expect(box).not.toBeNull();
      return box;
    });
    fireEvent.change(composer, { target: { value: 'And next quarter?' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(streams).toHaveLength(1));
    if (id !== 'own') expect(streamNewSession).toHaveBeenCalledTimes(1);
    await act(async () => {
      streams[0].opts.onEvent({ type: 'response.created', response: { id: 'resp_1' }, conversation_id: id });
    });
  }

  async function finishTurn(sid) {
    await act(async () => {
      streams[0].opts.onEvent({ type: 'response.output_text.delta', delta: 'Next quarter looks fine.' });
      streams[0].opts.onEvent({ type: 'response.completed', response: { id: 'resp_1' } });
      streams[0].opts.onDone(sid);
    });
    await wait(100);
  }

  const goHome = async () => fireEvent.click(await screen.findByRole('button', { name: /new task/i }));

  it.each(['web', 'desktop'])('lists a new task after the server assigns its id on %s', async (platform) => {
    const original = { isElectron: host.isElectron, isWeb: host.isWeb };
    try {
      host.isElectron = platform === 'desktop';
      host.isWeb = platform === 'web';
      await startTurn('new-task');
      await goHome();
      await finishTurn('new-task');
      expect(await screen.findByTestId('home-finished-task')).toHaveTextContent('Next quarter looks fine.');
    } finally {
      Object.assign(host, original);
    }
  }, 20_000);

  it('lists the answer on return from Projects', async () => {
    await startTurn('new-task');
    fireEvent.click(await screen.findByLabelText('Projects', { selector: 'button' }));
    await finishTurn('new-task');
    await goHome();
    expect(await screen.findByTestId('home-finished-task')).toHaveTextContent('Next quarter looks fine.');
  }, 20_000);

  it('does not mark an answer seen behind Settings', async () => {
    await startTurn();
    fireEvent.click(await screen.findByRole('button', { name: /^(Open )?Settings$/ }));
    await screen.findByRole('dialog', { name: 'Settings' });
    const seen = () => JSON.parse(localStorage.getItem(FINISHED_SEEN_KEY)).seen.own;
    const before = seen();
    expect(before).toBeTruthy();
    await finishTurn();
    expect(seen()).toBe(before);
  }, 20_000);

  it('does not resurface a previous answer when an upload fails after leaving', async () => {
    render(<App />);
    fireEvent.click(await screen.findByText('Quarterly budget review'));
    await waitFor(() => expect(document.querySelector('textarea')).not.toBeNull());
    let rejectUpload;
    uploadAttachments.mockImplementationOnce(() => new Promise((_, reject) => { rejectUpload = reject; }));
    fireEvent.change(document.querySelector('input[type="file"]'), {
      target: { files: [new File(['hello'], 'notes.txt', { type: 'text/plain' })] },
    });
    await screen.findByText('notes.txt');
    const composer = document.querySelector('textarea');
    fireEvent.change(composer, { target: { value: 'Read this' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await waitFor(() => expect(rejectUpload).toBeDefined());
    await goHome();
    await act(async () => { rejectUpload(new Error('Upload failed')); });
    await screen.findByText(/upload failed/i);
    expect(streams).toHaveLength(0);
    expect(screen.queryByTestId('home-finished-task')).toBeNull();
  }, 20_000);

  it('lists it when it finishes while the person is on Home', async () => {
    await startTurn();
    await goHome();
    await finishTurn();
    expect(await screen.findByTestId('home-finished-task')).toHaveTextContent('Quarterly budget review');
  }, 20_000);

  it('lists it when it fails while the person is on Home', async () => {
    await startTurn();
    await goHome();
    await act(async () => { streams[0].opts.onError({ message: 'The server had a problem.' }); });
    expect(await screen.findByTestId('home-finished-task')).toHaveTextContent('Quarterly budget review');
  }, 20_000);

  it.each([
    ['lists the recovered answer when the person leaves during the first read', true, true],
    ['lists the recovered answer when the person saw the connection drop and left', true],
    ['does not list the recovered answer when the person stayed', false],
  ])('%s', async (_name, left, firstRead = false) => {
    const earlier = [
      { role: 'user', id: 'u1', content: 'Review my budget' },
      { role: 'assistant', id: 'a1', content: 'Your spending is on track.', _turnComplete: true },
    ];
    const asked = [...earlier, { role: 'user', id: 'u2', content: 'And next quarter?' }];
    const answered = [...asked, { role: 'assistant', id: 'a2', content: 'Next quarter looks fine.', _turnComplete: true }];
    fetchSessionResult.mockResolvedValueOnce({ status: 'ok', task: { ...ownTask, updatedAt: iso(72 * HOUR), messages: earlier } });
    let saved = asked;
    spies.fetchSession.mockReset().mockImplementation(async () => ({ ...ownTask, messages: saved }));
    await startTurn();
    let finishRead;
    if (firstRead) spies.fetchSession.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
    await act(async () => {
      streams[0].opts.onError('Connection lost', { code: 'stream_error', user_message_id: 'u2' });
    });
    await wait(100);
    if (left) {
      await goHome();
      expect(screen.queryByTestId('home-finished-task')).toBeNull();
    }
    saved = answered;
    if (firstRead) {
      await act(async () => { finishRead({ ...ownTask, messages: saved }); });
    } else {
      const readsBefore = spies.fetchSession.mock.calls.length;
      await act(async () => { window.dispatchEvent(new Event('online')); });
      await waitFor(() => expect(spies.fetchSession.mock.calls.length).toBeGreaterThan(readsBefore));
    }
    await wait(100);
    if (left) {
      expect(await screen.findByTestId('home-finished-task')).toHaveTextContent('Next quarter looks fine.');
    } else {
      await goHome();
      await wait(300);
      expect(screen.queryByTestId('home-finished-task')).toBeNull();
    }
  }, 20_000);

  it('does not list it when the person watched it finish', async () => {
    await startTurn();
    await finishTurn();
    await goHome();
    await wait(300);
    expect(screen.queryByTestId('home-finished-task')).toBeNull();
  }, 20_000);
});
