import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent, within, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Each test renders the whole App, which takes 2 to 4 s on a CI runner, so the
// default 5 s budget leaves too little room on a busy one.
vi.setConfig({ testTimeout: 15_000 });

// Spies asserted on must be reachable inside the hoisted vi.mock factories.
const spies = vi.hoisted(() => ({
  submitAnswer: vi.fn(async () => ({ accepted: true })),
  streamMessage: vi.fn(),
  useActualStreams: false,
  useActualHealth: false,
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  cancelResponse: vi.fn(async () => ({})),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  // Default matches the real fn under this file's denied-network env (an
  // unavailable result, which the render ignores for locally-present tasks);
  // the deep-link test overrides it to control loader resolution.
  fetchSessionResult: vi.fn(async () => ({ status: 'unavailable', code: 0 })),
  // Backs loadSessionMessagesWithRetry's reload after a stream error — empty
  // by default (a turn that recovered), so a test that wants trackTurnFailed
  // to fire on a real failure overrides it with an error-role message.
  fetchSession: vi.fn(async () => ({ messages: [] })),
  // The conversation's doc stream, for the test that has the agent make a doc.
  conversationDocs: null,
  // The passage the doc pane reports picked when its "Pick a passage" is clicked.
  picked: null,
  // The library's artifacts; none unless a test lists some.
  fetchArtifactsStrict: vi.fn(async () => []),
  // An artifact another viewer resolves a repair's chat for, mid-repair.
  otherArtifact: null,
  // The chat the doc pane's ask bar follows, as useDocAsk hands it back.
  docChat: null,
}));

// The live stream handles are captured per streamMessage call so the test can
// push real SSE events (including `response.ask_user`) through App's own
// reducer instead of reaching into its internals.
const streams = [];

vi.mock('./api');

// The chat follows a streaming turn's doc events; kept so a test can have the
// agent make a doc.
vi.mock('./components/doc/docApi', async (importOriginal) => ({
  ...(await importOriginal()),
  followConversationDocs: (_id, handlers) => {
    spies.conversationDocs = handlers;
    return () => {};
  },
}));

// The doc pane is tested on its own; here it reports what it shows (as the
// real one does once its doc has loaded), a passage picked in it, and is where
// "Edit with agent" is asked from.
vi.mock('./components/doc/DocPane', async () => {
  const { useEffect } = await import('react');
  return {
    default: function DocPane({ artifactId, projectRef, onAskAgent, onViewChange }) {
      const view = { artifactId, projectId: projectRef, title: 'Plan', tab: 't_1', rev: 1, mode: 'edit' };
      useEffect(() => {
        onViewChange?.({ artifactId, projectId: projectRef, title: 'Plan', tab: 't_1', rev: 1, mode: 'edit' });
      }, [artifactId, projectRef, onViewChange]);
      return (
        <>
          <button type="button" onClick={() => onViewChange?.({ ...view, selection: spies.picked })}>Pick a passage</button>
          <button
            type="button"
            onClick={() => onAskAgent({
              blockIds: ['b_1'], quote: 'Acme leads', request: 'Make it shorter', tabId: 't_1', mode: 'edit',
              conversationId: spies.docChat,
              onChat: (id) => { spies.docChat = id; },
            })}
          >
            Edit with agent
          </button>
        </>
      );
    },
  };
});

// The artifact viewer is tested on its own; here it addresses a comment the
// way it does from the library (resolve the chat, then send), with another
// viewer's resolution landing in between.
vi.mock('./components/artifact', () => ({
  ArtifactViewer: ({ open, artifact, onAddressWithAgent, resolveRepairConversation }) => (open ? (
    <button
      type="button"
      onClick={async () => {
        const conversationId = await resolveRepairConversation(artifact);
        await resolveRepairConversation(spies.otherArtifact);
        await onAddressWithAgent({ artifact, prompt: 'Address the comment', conversationId });
      }}
    >
      Address the comment
    </button>
  ) : null),
}));

vi.mock('../platform/host');

vi.mock('./lib/analytics', () => ({
  trackViewOpened: vi.fn(), trackProjectCreated: vi.fn(), trackTaskOpened: vi.fn(), trackScheduleCreated: vi.fn(),
  trackSettingsOpened: vi.fn(), trackSettingsSectionViewed: vi.fn(), trackSettingsChanged: vi.fn(),
  trackDataSourceConnected: vi.fn(),
  trackArtifactBuilt: vi.fn(),
  trackAgentSessionStarted: vi.fn(),
  trackNewTaskMessageSent: vi.fn(),
  sendWithStartVia: vi.fn((via, send) => send()),
  trackAppInstalled: vi.fn(),
  trackFirstQuery: vi.fn(),
  classifyFirstResponse: vi.fn(() => ({})),
  fireFirstResponse: vi.fn(),
  trackContinueShown: vi.fn(),
  trackTurnFailed: vi.fn(),
  trackAddonAdded: vi.fn(),
  trackAddonQueued: vi.fn(),
  trackAddonOverridden: vi.fn(),
  trackNextStepsShown: vi.fn(),
  trackNextStepClicked: vi.fn(),
  trackOnboardingRowClicked: vi.fn(),
  trackOnboardingStepCompleted: vi.fn(),
  trackGalleryShown: vi.fn(),
  trackGalleryClosed: vi.fn(),
  trackGalleryExampleOpened: vi.fn(),
  trackGalleryExampleStarted: vi.fn(),
  trackGallerySearched: vi.fn(),
  trackGalleryUnavailable: vi.fn(),
}));

import App, { unsavedRefusedQuestions } from './App';
import { trackTurnFailed, classifyFirstResponse, trackNewTaskMessageSent, trackAgentSessionStarted } from './lib/analytics';
import { completeStep, dismiss as dismissOnboarding, reset as resetOnboarding } from './components/onboarding/onboardingStore';
import { composeOwnWorkMessage } from './components/taskmodes/taskModes';

const OWN_WORK_SEND = composeOwnWorkMessage('Weekly ops notes');
import { markOptimisticConversation, clearOptimisticConversation, isOptimisticConversation } from './CoworkRouter';
import { fetchSessions, fetchProjects, fetchSettings, createProject, uploadAttachments, renameConversation, moveTaskToProject, cancelScratchpad, SHORT_REQUEST_TIMEOUT_MS, deleteConversationTurn, fetchInFlightList, fetchSchedules, runScheduleNow, fetchHealth, fetchSession, fetchSessionResult, fetchArtifactsStrict, fetchPins, fetchInFlightStatus, cancelResponse, submitAnswer, streamNewSession, streamDataVaultSubmission, tailInFlight, streamMessage } from './api';
import {
  setForm as setDataVaultForm,
  clearForm as clearDataVaultForm,
  getForm as getDataVaultForm,
} from './components/datavault/formStore';
import { FINISHED_SEEN_KEY } from './lib/finishedTasks';
import { __resetDraftsForTests } from './lib/draftStore';
import { MINDSHUB_AIR_MODEL_ID } from './lib/modelCatalog';

const actual = await vi.importActual('./api');
fetchHealth.mockImplementation((...args) => spies.useActualHealth
  ? actual.fetchHealth(...args)
  : spies.fetchHealth(...args));
fetchSessions.mockImplementation(async () => [
  { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
  { id: 'conv-b', title: 'Beta task', messages: [], status: 'idle', projectName: 'general' },
]);
fetchSession.mockImplementation((...args) => spies.fetchSession(...args));
fetchSessionResult.mockImplementation((...args) => spies.fetchSessionResult(...args));
fetchArtifactsStrict.mockImplementation((...args) => spies.fetchArtifactsStrict(...args));
fetchPins.mockImplementation(async () => []);
fetchInFlightStatus.mockImplementation((...args) => spies.fetchInFlightStatus(...args));
cancelResponse.mockImplementation((...args) => spies.cancelResponse(...args));
submitAnswer.mockImplementation((...args) => spies.submitAnswer(...args));
streamNewSession.mockImplementation((...args) => {
  const handle = { kind: 'new', opts: args[args.length - 1], abort: vi.fn() };
  streams.push(handle);
  return handle;
});
streamDataVaultSubmission.mockImplementation((...args) => {
  const handle = { kind: 'datavault', opts: args[args.length - 1], abort: vi.fn() };
  streams.push(handle);
  return handle;
});
tailInFlight.mockImplementation((...args) => {
  if (spies.useActualStreams) return actual.tailInFlight(...args);
  const handle = { kind: 'tail', opts: args[args.length - 1], abort: vi.fn() };
  streams.push(handle);
  return handle;
});
streamMessage.mockImplementation((...args) => {
  spies.streamMessage(...args);
  if (spies.useActualStreams) return actual.streamMessage(...args);
  const handle = { kind: 'reply', opts: args[args.length - 1], abort: vi.fn() };
  streams.push(handle);
  return handle;
});

// The sidebar's Artifacts row; the task panel has an "Artifacts" section too.
const artifactsNav = () => screen.getAllByRole('button', { name: 'Artifacts' }).find((b) => b.classList.contains('nav-item'));

const ASK_EVENT = {
  type: 'response.ask_user',
  question_id: 'ask:1',
  prompt: 'Which database?',
  options: [{ value: 'pg', label: 'postgres' }],
  select: 'one',
};

/** Clicks the sidebar row for `title` and resolves once the composer is up. */
async function openByTitle(user, title) {
  await user.click(await screen.findByText(title));
  return waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
}

/** Renders App, opens the seeded conversation, and returns the composer. */
async function openTask(user) {
  render(<App />);
  return openByTitle(user, 'Alpha task');
}

/** Types `text` into the composer and submits it with Enter. */
async function send(user, composer, text) {
  await user.click(composer);
  await user.keyboard(text);
  await user.keyboard('{Enter}');
}

/**
 * Resolves once a stream handle newer than `after` exists. Opening a task only
 * awaits the composer; reconnectInFlight has an extra await (the in-flight
 * probe) before it reaches tailInFlight, so reading streams[] straight after
 * navigating is a race.
 */
async function waitForStream(after = null) {
  return waitFor(() => {
    const last = streams[streams.length - 1];
    if (!last || last === after) throw new Error('stream not started yet');
    return last;
  });
}

/** Pushes an event into a specific stream handle. */
async function emitOn(handle, event) {
  await act(async () => {
    handle.opts.onEvent(event);
    await Promise.resolve();
  });
}

/** Pushes an event into the most recently started stream. */
async function emit(event) {
  return emitOn(streams[streams.length - 1], event);
}

/** Stages a file on the composer through the real hidden file input. */
async function attach(user, name = 'notes.txt') {
  const input = document.querySelector('input[type="file"]');
  if (!input) throw new Error('composer file input not mounted');
  await user.upload(input, new File(['hello'], name, { type: 'text/plain' }));
  return screen.findByText(name);
}

/* Fake setTimeout that also follows the wall clock, started before App mounts,
   so a test waits out a settle time or a retry by moving the clock instead of
   sleeping. Returns the user-event session that moves the same clock. */
function fakeClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

async function settle(ms) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  // App uses createBrowserRouter under jsdom, which writes the shared window
  // history that happy-dom keeps across tests — so a URL one test pushes leaks
  // into the next. Reset to '/' so each test starts on Home.
  window.history.replaceState(null, '', '/');
  // Composer text lives in a module-level, per-surface store (lib/draftStore),
  // so unsent text from the previous test would otherwise still be in the box.
  __resetDraftsForTests();
  streams.length = 0;
  spies.useActualStreams = false;
  spies.useActualHealth = false;
  spies.fetchHealth.mockReset();
  spies.fetchHealth.mockImplementation(async () => ({ status: 'ok', config_ready: true }));
  spies.submitAnswer.mockClear();
  spies.streamMessage.mockClear();
  // mockReset, not mockClear: a test that fails before its Stop click would
  // otherwise leave a queued mockImplementationOnce for the next test's Stop.
  spies.cancelResponse.mockReset();
  spies.cancelResponse.mockImplementation(async () => ({}));
  trackTurnFailed.mockClear();
  spies.submitAnswer.mockImplementation(async () => ({ accepted: true }));
  // mockReset, not just a new implementation: a waitFor on its calls would
  // otherwise pass at once on the previous test's calls.
  spies.fetchInFlightStatus.mockReset();
  spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: false }));
  spies.fetchSessionResult.mockReset();
  spies.fetchSessionResult.mockImplementation(async () => ({ status: 'unavailable', code: 0 }));
  spies.fetchSession.mockReset();
  spies.fetchSession.mockImplementation(async () => ({ messages: [] }));
});

describe('composer send while a question is pending', () => {
  it('routes the typed text into the answer and consumes the send', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);
    await emit(ASK_EVENT);

    await send(user, composer, 'the postgres one');

    expect(spies.submitAnswer).toHaveBeenCalledWith('conv-a', 'ask:1', {
      text: 'the postgres one',
    });
    // Consumed: the send is over. No second turn, nothing left in the
    // composer, and — the whole point of the interception — nothing queued
    // behind the turn that cannot finish until this question is answered.
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(composer.value).toBe(''));
    expect(screen.queryByLabelText('Remove from queue')).toBeNull();
  });

  it('falls through to a normal send when the question is already gone', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await emit(ASK_EVENT);
    // The run died server-side without a terminal event reaching us, so the
    // answer 404s while the client still thinks the question is live.
    spies.submitAnswer.mockImplementationOnce(async () => ({ status: 'not_found' }));

    await send(user, composer, 'still worth saying');

    expect(spies.submitAnswer).toHaveBeenCalledTimes(1);
    // The text was NOT discarded — it fell through to the normal send path,
    // which (a stream still being in flight) queues it for the next turn.
    expect(await screen.findByText('still worth saying')).toBeInTheDocument();
    await waitFor(() => expect(composer.value).toBe(''));

    // And the interception was released, so the send after that is a plain
    // send too rather than a second doomed submitAnswer.
    await send(user, composer, 'and this as well');
    expect(spies.submitAnswer).toHaveBeenCalledTimes(1);
  });

  it('releases only the answered question, not a live sibling\'s interception', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    // Two questions live at once on the same conversation. Only possible once
    // the agent is allowed to ask in parallel — but the release below must not
    // depend on that never happening.
    await emit(ASK_EVENT);
    await emit({ ...ASK_EVENT, question_id: 'ask:2' });

    // The newest question is the one a send answers, and it turns out to be dead.
    spies.submitAnswer.mockImplementationOnce(async () => ({ status: 'not_found' }));
    await send(user, composer, 'answer for the second');
    expect(spies.submitAnswer).toHaveBeenCalledWith('conv-a', 'ask:2', {
      text: 'answer for the second',
    });

    // ask:1 is still pending, so the composer must still be hijacked by it. A
    // blanket clear of the mirror would silently un-hijack it here and this send
    // would be queued behind a turn that cannot finish.
    await send(user, composer, 'answer for the first');
    expect(spies.submitAnswer).toHaveBeenLastCalledWith('conv-a', 'ask:1', {
      text: 'answer for the first',
    });
  });

  it('surfaces a submit failure, keeps the text, and sends nothing', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await emit(ASK_EVENT);
    spies.submitAnswer.mockImplementationOnce(async () => ({ status: 'error' }));

    await send(user, composer, 'my answer');

    expect(await screen.findByText(/could not send your answer/i)).toBeInTheDocument();
    // Text kept for a retry, and nothing was queued or sent as a message.
    expect(composer.value).toBe('my answer');
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Remove from queue')).toBeNull();
  });

  it('blocks the send for a select-only question and keeps the text', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    // allow_custom:false — the card renders no place to type, so the composer is
    // where the user goes, and what they type is often not an answer at all.
    await emit({ ...ASK_EVENT, allow_custom: false });

    await send(user, composer, 'wait, show me the table schema first');

    // Nothing was submitted, so no 400 and no "that answer was rejected" toast
    // about a message that was never an answer.
    expect(spies.submitAnswer).not.toHaveBeenCalled();
    expect(await screen.findByText(/one of the options above/i)).toBeInTheDocument();
    // The words are kept — the user can still copy them out or press Skip.
    expect(composer.value).toBe('wait, show me the table schema first');
    // And it was not smuggled into the queue behind the blocked turn either.
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText('Remove from queue')).toBeNull();
  });

  it('does not survive Stop — the next send is a normal send', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await emit(ASK_EVENT);

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));

    await send(user, composer, 'a brand new message');

    expect(spies.submitAnswer).not.toHaveBeenCalled();
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][1]).toBe('a brand new message');
  });

  it('does not survive a cancelled stream error either', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await emit(ASK_EVENT);

    // handleStreamError bails out early on `cancelled`; releasing the question
    // has to happen before that bail-out.
    await act(async () => {
      streams[streams.length - 1].opts.onError('aborted', { code: 'cancelled' });
      await Promise.resolve();
    });

    await send(user, composer, 'a brand new message');

    // Released: the text is a message of its own, never an answer to the dead
    // question. With the turn gone it starts a new one; the aborted controller
    // left in the shared slot no longer holds it (ENG-4635).
    expect(spies.submitAnswer).not.toHaveBeenCalled();
    await waitFor(() => expect(spies.streamMessage).toHaveBeenLastCalledWith('conv-a', 'a brand new message', expect.anything()));
  });

  it('releases the composer when the card itself learns the question is dead', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await emit(ASK_EVENT);

    spies.submitAnswer.mockImplementationOnce(async () => ({ status: 'not_found' }));
    await user.click(await screen.findByRole('button', { name: /postgres/i }));
    expect(await screen.findByText(/no longer active/i)).toBeInTheDocument();

    await send(user, composer, 'a brand new message');

    // Only the card's own click hit submitAnswer — the send was not intercepted.
    expect(spies.submitAnswer).toHaveBeenCalledTimes(1);
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
  });

  it('tells the user when an option click failed and was never recorded', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await emit(ASK_EVENT);

    // A network blip or a 500. The card clears `busy` so the button comes back,
    // which on its own reads as "nothing happened" — while the agent stays
    // blocked until the 300 s server timeout.
    spies.submitAnswer.mockImplementationOnce(async () => ({ status: 'error' }));
    await user.click(await screen.findByRole('button', { name: /postgres/i }));

    expect(await screen.findByText(/could not send your answer/i)).toBeInTheDocument();
    // Still answerable: the question was not retired, so a retry submits again.
    await user.click(screen.getByRole('button', { name: /postgres/i }));
    expect(spies.submitAnswer).toHaveBeenCalledTimes(2);
  });

  it('tells the user when the server rejected an option click', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await emit(ASK_EVENT);

    // A 400 for a value the card itself rendered means the card is stale, so
    // the copy points at reloading rather than at choosing differently.
    spies.submitAnswer.mockImplementationOnce(async () => ({ status: 'rejected' }));
    await user.click(await screen.findByRole('button', { name: /postgres/i }));

    expect(await screen.findByText(/not accepted/i)).toBeInTheDocument();
  });

  it('keeps staged attachments when the send is consumed as an answer', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await emit(ASK_EVENT);

    await attach(user, 'notes.txt');
    await send(user, composer, 'use this one');

    // The text became the answer — and submitAnswer carries `{text}` only.
    expect(spies.submitAnswer).toHaveBeenCalledWith('conv-a', 'ask:1', {
      text: 'use this one',
    });
    // …so the file must NOT be discarded on the way out. It stays staged for
    // the next real message, and the user is told it did not go.
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    expect(await screen.findByText(/file was not sent/i)).toBeInTheDocument();
  });
});

describe('queue drain when a question appears', () => {
  it('hands the queue back once, appended to the live draft', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    // Queued behind the running turn — it cannot be sent yet.
    await send(user, composer, 'queued one');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();

    // …and the user has started typing something else in the meantime.
    await user.click(composer);
    await user.keyboard('half-written thought');

    await emit(ASK_EVENT);

    // Appended, not replaced: the in-progress draft survives.
    await waitFor(() => expect(composer.value).toBe('half-written thought\nqueued one'));
    expect(screen.queryByLabelText('Remove from queue')).toBeNull();

    // Every later event re-runs the drain check; it must not append again.
    await emit(ASK_EVENT);
    await emit({ ...ASK_EVENT, question_id: 'ask:1' });
    expect(composer.value).toBe('half-written thought\nqueued one');
  });

  it('hands the queued files back too, not just the text', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');

    // A queued message carrying a file. enqueueMessage takes the file with it
    // and clears the composer, so the chip is gone while it sits in the queue…
    await attach(user, 'notes.txt');
    await send(user, composer, 'queued one');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
    expect(screen.queryByText('notes.txt')).toBeNull();

    await emit(ASK_EVENT);

    // …and the drain deletes the queue entry, so the file has nowhere else to
    // live. It has to come back with the text or it is silently lost.
    await waitFor(() => expect(composer.value).toBe('queued one'));
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
  });
});

describe('a background task draining files while another is on screen', () => {
  it('stages the files only when that task\'s composer is opened', async () => {
    const user = userEvent.setup();
    // Both conversations have a live producer, so opening either reattaches.
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: true }));
    render(<App />);

    let composer = await openByTitle(user, 'Beta task');
    const streamB = await waitForStream();
    // Queued behind Beta's running turn, carrying a file.
    await attach(user, 'beta-notes.txt');
    await send(user, composer, 'queued for beta');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
    expect(screen.queryByText('beta-notes.txt')).toBeNull();

    composer = await openByTitle(user, 'Alpha task');
    await waitForStream(streamB);

    // Beta drains while Alpha is on screen. Staging into the app-wide list would
    // put Beta's file on Alpha's composer as a chip — and sending in Alpha would
    // upload and send it against Alpha's conversation.
    await emitOn(streamB, { ...ASK_EVENT, question_id: 'ask:beta' });
    await waitFor(() => expect(composer.value).toBe(''));
    expect(screen.queryByText('beta-notes.txt')).toBeNull();

    // The file is not lost either: it comes back with the text when Beta is
    // opened, which is the only composer it may be sent from.
    composer = await openByTitle(user, 'Beta task');
    await waitFor(() => expect(composer.value).toBe('queued for beta'));
    expect(await screen.findByText('beta-notes.txt')).toBeInTheDocument();
  });
});

describe('reconnected background stream (tailInFlight)', () => {
  it.each(['slow read', 'failed read'])('restores the prompt before the finished reply after a %s', async (scenario) => {
    spies.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    await openTask(userEvent.setup());
    const tail = await waitForStream();
    const recovered = { messages: [{ role: 'user', id: 'user-run', content: 'Scheduled question' }] };
    let finishRead;
    const firstRead = new Promise((resolve) => { finishRead = resolve; });
    spies.fetchSession.mockClear().mockReturnValueOnce(firstRead).mockResolvedValue(recovered);

    await emitOn(tail, { type: 'response.created', user_message_id: 'user-run' });
    await emitOn(tail, { type: 'response.output_text.delta', delta: 'Scheduled answer' });
    expect(spies.fetchSession).toHaveBeenCalledTimes(1);
    await emitOn(tail, { type: 'response.completed', assistant_message_id: 'assistant-run' });
    await act(async () => { tail.opts.onDone(); });
    const answer = await screen.findByText('Scheduled answer');

    await act(async () => { finishRead(scenario === 'failed read' ? null : recovered); });
    const prompt = await screen.findByText('Scheduled question');
    expect(prompt.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(spies.fetchSession).toHaveBeenCalledTimes(scenario === 'failed read' ? 2 : 1);
  });

  it.each(['saved failure', 'failure frame'])('shows the shutdown time on reconnect from the %s', async (source) => {
    const started = Date.now() - 350_000;
    const events = [
      { type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-run', at_ms: started },
      { type: 'response.output_text.delta', delta: 'Checking the latest figures.', at_ms: started + 10_000 },
      { type: 'response.in_progress', thought_role: 'thought.progress', phase: 'tool_start',
        content: 'tool_start: search', message: 'search', at_ms: started + 20_000 },
      { type: 'response.in_progress', thought_role: 'thought.progress', phase: 'tool_done',
        content: 'tool_done: search', message: 'search', at_ms: started + 40_000 },
      { type: 'response.output_text.delta', delta: 'Partial report', at_ms: started + 45_000 },
      { type: 'response.failed', code: 'turn_lost', error: 'Run interrupted by shutdown',
        assistant_message_id: 'partial-run', ...(source === 'failure frame' ? { at_ms: started + 157_000 } : {}) },
    ];
    spies.useActualStreams = true;
    spies.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    const api = await vi.importActual('./api');
    spies.fetchSession.mockImplementation(api.fetchSession);
    const items = [{ role: 'user', id: 'user-run', content: 'Run report' }];
    if (source === 'saved failure') {
      // Shutdown can save an unstamped response.failed alongside the assistant row.
      items.push({ role: 'assistant', id: 'partial-run', content: 'Partial report', events,
        created_at: new Date(started + 157_000).toISOString().slice(0, -1) });
    }
    vi.stubGlobal('fetch', async (url) => {
      if (String(url).includes('/conversations/conv-a/items?')) return Response.json({ items });
      if (String(url).endsWith('/conversations/conv-a')) return Response.json({ id: 'conv-a', title: 'Alpha task' });
      if (!String(url).includes('/responses/tail?')) throw new Error(`Unexpected fetch: ${url}`);
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
    });
    try {
      await openTask(userEvent.setup());
      expect(await screen.findByText('Partial report')).toBeInTheDocument();
      expect(await screen.findByText('Worked for 2m 37s')).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('releases a pending question when the reattached stream dies', async () => {
    const user = userEvent.setup();
    // The server says a producer is still running for this conversation, so
    // opening it reattaches via tailInFlight instead of starting a new turn.
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: true }));
    const composer = await openTask(user);

    await waitFor(() => expect(streams.some((s) => s.kind === 'tail')).toBe(true));
    await emit(ASK_EVENT);

    // A send now goes to the question, proving the reconnect path feeds
    // liveStepsRef at all.
    await send(user, composer, 'via the reconnected stream');
    expect(spies.submitAnswer).toHaveBeenCalledWith('conv-a', 'ask:1', {
      text: 'via the reconnected stream',
    });

    // Aborted, so this bails out before handleStreamError — the reconnect
    // call site has to do the release itself.
    await act(async () => {
      streams[streams.length - 1].opts.onError('aborted', { code: 'cancelled' });
      await Promise.resolve();
    });

    await send(user, composer, 'a brand new message');

    // Released: still just the one submit from before the stream died, and the
    // text went out as a message of its own rather than into a dead question.
    // The aborted controller left in the shared slot no longer holds it back
    // (ENG-4635).
    expect(spies.submitAnswer).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(spies.streamMessage).toHaveBeenLastCalledWith('conv-a', 'a brand new message', expect.anything()));
  });
});

describe('two tasks draining while only one is on screen', () => {
  it('keeps each task\'s restored text under its own key', async () => {
    const user = userEvent.setup();
    // Both conversations have a live producer, so opening either reattaches.
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: true }));
    render(<App />);

    let composer = await openByTitle(user, 'Beta task');
    // openByTitle only waits for the composer; reconnectInFlight awaits
    // fetchInFlightStatus before it calls tailInFlight, so wait for the stream.
    const streamB = await waitForStream();
    await send(user, composer, 'queued for beta');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();

    composer = await openByTitle(user, 'Alpha task');
    const streamA = await waitForStream(streamB);
    expect(streamA).not.toBe(streamB);
    await send(user, composer, 'queued for alpha');

    // Beta drains while Alpha is on screen — nothing consumes it.
    await emitOn(streamB, { ...ASK_EVENT, question_id: 'ask:beta' });
    expect(composer.value).toBe('');

    // Then Alpha drains and is consumed straight away. A single shared slot
    // would have discarded Beta's text at this point.
    await emitOn(streamA, { ...ASK_EVENT, question_id: 'ask:alpha' });
    await waitFor(() => expect(composer.value).toBe('queued for alpha'));

    // One Composer instance serves every conversation, but its text comes from
    // the per-surface draft store, so opening Beta shows Beta's restored text on
    // its own — Alpha's must not be spliced in front of it…
    composer = await openByTitle(user, 'Beta task');
    await waitFor(() => expect(composer.value).toBe('queued for beta'));

    // …nor lost: it is still under Alpha's key. Asserted because both halves are
    // append-into-empty otherwise, where append and replace look identical.
    composer = await openByTitle(user, 'Alpha task');
    await waitFor(() => expect(composer.value).toBe('queued for alpha'));
  });
});

describe('a superseded stream\'s late abort', () => {
  it('does not release the question of the run that replaced it', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    const staleStream = streams[streams.length - 1];
    await emitOn(staleStream, ASK_EVENT);

    // Stop bumps the stream generation and kills that run's question.
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));

    // A fresh turn on the same conversation, with its own question.
    await send(user, composer, 'second message');
    const freshStream = streams[streams.length - 1];
    expect(freshStream).not.toBe(staleStream);
    await emitOn(freshStream, { ...ASK_EVENT, question_id: 'ask:2' });

    // The old stream's abort finally lands. It belongs to a superseded
    // generation and must not touch the new run's pending question.
    await act(async () => {
      staleStream.opts.onError('aborted', { code: 'cancelled' });
      await Promise.resolve();
    });

    await send(user, composer, 'this is the answer');

    expect(spies.submitAnswer).toHaveBeenCalledWith('conv-a', 'ask:2', {
      text: 'this is the answer',
    });
  });
});

describe('finished tasks on Home', () => {
  const goHome = (user) => user.click(screen.getByRole('button', { name: /new task/i }));

  it.each(['Home', 'chat'])('marks a new answer seen only in chat (viewing %s)', async (view) => {
    const user = userEvent.setup();
    await openTask(user);
    const { opts } = await startFromHome(user, 'Budget', 'budget');
    if (view === 'Home') await goHome(user);
    await emit({ type: 'response.completed', response: { id: 'resp' } });
    await act(async () => { opts.onDone('budget'); });
    if (view === 'chat') {
      await goHome(user);
      expect(screen.queryByTestId('home-finished-task')).toBeNull();
    } else {
      expect(await screen.findByTestId('home-finished-task')).toHaveTextContent('Budget answer');
    }
  });

  it('keeps the answer unread behind Settings', async () => {
    const user = userEvent.setup();
    await openTask(user);
    const { opts } = await startFromHome(user, 'Plan', 'plan');
    await user.click(screen.getByRole('button', { name: /^(Open )?Settings$/ }));
    await screen.findByRole('dialog', { name: 'Settings' });
    const seen = () => JSON.parse(localStorage.getItem(FINISHED_SEEN_KEY)).seen.plan;
    const before = seen();
    expect(before).toBeTruthy();
    await act(async () => { opts.onDone('plan'); });
    expect(seen()).toBe(before);
  });

  it.each(['first read', 'retry'])('lists an answer recovered after leaving (%s)', async (phase) => {
    const user = userEvent.setup();
    spies.fetchSessionResult.mockResolvedValueOnce({ status: 'ok', task: { id: 'conv-a', messages: [] } });
    await send(user, await openTask(user), 'Budget');
    const { opts } = await waitForStream();
    const question = { role: 'user', id: 'q', content: 'Budget' };
    if (phase === 'retry') spies.fetchSession.mockResolvedValueOnce({ messages: [question] });
    let resolveRead;
    spies.fetchSession.mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve; }));
    await act(async () => { opts.onError('Connection lost', { code: 'stream_error', user_message_id: 'q' }); });
    await goHome(user);
    if (phase === 'retry') await act(async () => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(resolveRead).toBeDefined());
    await act(async () => { resolveRead({ messages: [question, { role: 'assistant', content: 'Recovered', _turnComplete: true }] }); });
    expect(await screen.findByTestId('home-finished-task')).toHaveTextContent('Recovered');
  });
});

describe('interrupted stream recovery', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(['pending question', 'unavailable transcript', 'older completed turn', 'missing turn identity'])(
    'keeps the partial text and quietly gets the latest updates after a real EOF with %s history', async (historyKind) => {
      const user = userEvent.setup();
      const composer = await openTask(user);
      spies.useActualStreams = true;
      const pending = { id: 'user-current', role: 'user', content: 'do something' };
      spies.fetchSession.mockResolvedValue(historyKind === 'unavailable transcript' ? null : {
        messages: historyKind === 'older completed turn'
          ? [{ id: 'user-previous', role: 'user', content: 'previous question' },
            { role: 'assistant', content: 'old answer', _turnComplete: true }]
          : historyKind === 'missing turn identity'
            ? [pending, { role: 'assistant', content: 'unverified answer', _turnComplete: true }]
            : [pending],
      });
      const enc = new TextEncoder();
      const frames = [
        { type: 'response.created', conversation_id: 'conv-a',
          ...(historyKind !== 'missing turn identity' ? { user_message_id: 'user-current' } : {}) },
        { type: 'response.output_text.delta', delta: 'Partial answer survives' },
      ];
      vi.stubGlobal('fetch', vi.fn(async (url) => {
        if (!String(url).endsWith('/responses')) throw new Error(`Unexpected fetch: ${url}`);
        return { ok: true, status: 200, body: new ReadableStream({
          start(controller) {
            frames.forEach((frame) => controller.enqueue(enc.encode(`data: ${JSON.stringify(frame)}\n\n`)));
            controller.close(); // no terminal event: exercise api.js and App together
          },
        }) };
      }));

      await send(user, composer, 'do something');

      // A dropped connection, not a failed turn (ENG-6107): a calm status
      // while the app reaches the turn again, not the error.
      expect(await screen.findByText(/Getting the latest updates/)).toBeInTheDocument();
      expect(screen.queryByText(/interrupted before it finished/i)).toBeNull();
      expect(screen.getByText('Partial answer survives')).toBeInTheDocument();
      expect(screen.getByText('do something')).toBeInTheDocument();
      expect(spies.fetchSession).toHaveBeenCalledWith('conv-a', { timeoutMs: 10_000 });
      expect(trackTurnFailed).toHaveBeenCalledWith('conv-a', {
        code: 'interrupted',
        ...(historyKind !== 'missing turn identity' ? { user_message_id: 'user-current' } : {}),
      });
    },
  );

  it('keeps a server-declared interruption visible when history has not saved it yet', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    spies.fetchSession.mockResolvedValue({ messages: [{ role: 'user', content: 'do something' }] });
    await send(user, composer, 'do something');
    const handle = await waitForStream();
    await emit({ type: 'response.output_text.delta', delta: 'Partial before restart' });
    await act(async () => {
      handle.opts.onError('The response was interrupted before it finished.', {
        type: 'response.failed', code: 'interrupted',
      });
    });
    expect(await screen.findByText(/interrupted before it finished/i)).toBeInTheDocument();
    expect(screen.getByText('Partial before restart')).toBeInTheDocument();
  });

  it('stops retrying history when a failed read returns after unmount', async () => {
    const user = fakeClock();
    const composer = await openTask(user);
    spies.fetchSession.mockResolvedValue({ messages: [{ id: 'user-current', role: 'user', content: 'do something' }] });
    await send(user, composer, 'do something');
    const handle = await waitForStream();
    await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
    await act(async () => {
      handle.opts.onError('connection lost', { code: 'stream_error', user_message_id: 'user-current' });
    });
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalled());
    let resolveHistory;
    spies.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    spies.fetchSession.mockImplementationOnce(() => new Promise((resolve) => { resolveHistory = resolve; }));
    await waitFor(() => expect(resolveHistory).toBeTypeOf('function'), { timeout: 4000 });

    cleanup();
    spies.fetchSession.mockClear();
    resolveHistory(null);
    // Give the 50 ms retry time to issue its request.
    await settle(250);
    expect(spies.fetchSession.mock.calls.filter(([cid]) => cid === 'conv-a')).toEqual([]);
  });

  it('does not reattach when the reconnect probe answers after unmount', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    spies.fetchSession.mockResolvedValue({ messages: [{ id: 'user-current', role: 'user', content: 'do something' }] });
    await send(user, composer, 'do something');
    const handle = await waitForStream();
    await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
    await act(async () => {
      handle.opts.onError('connection lost', { code: 'stream_error', user_message_id: 'user-current' });
    });
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalled());
    let resolveProbe;
    let recoverySeen = false;
    spies.fetchInFlightStatus.mockImplementation((cid, opts) => {
      if (opts?.strict) {
        recoverySeen = true;
        return Promise.resolve({ in_flight: true });
      }
      if (recoverySeen) return new Promise((resolve) => { resolveProbe = resolve; });
      return Promise.resolve({ in_flight: false });
    });
    await waitFor(() => expect(resolveProbe).toBeTypeOf('function'), { timeout: 4000 });
    // The recovery probe has handed off to reconnectInFlight, whose own
    // status request is still pending when the app goes away.
    const tails = streams.filter((s) => s.kind === 'tail').length;
    cleanup();
    await act(async () => { resolveProbe({ in_flight: true }); });
    expect(streams.filter((s) => s.kind === 'tail')).toHaveLength(tails);
  });

  it('stops trying to reach a dropped turn once the app unmounts', async () => {
    const user = fakeClock();
    const composer = await openTask(user);
    spies.fetchSession.mockResolvedValue({ messages: [{ id: 'user-current', role: 'user', content: 'do something' }] });
    await send(user, composer, 'do something');
    const handle = await waitForStream();
    await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
    await act(async () => {
      handle.opts.onError('connection lost', { code: 'stream_error', user_message_id: 'user-current' });
    });
    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalled());

    // The first reconnect try is due a second after the drop. Its requests
    // would land in whichever test runs next and answer that test's mocks.
    cleanup();
    spies.fetchSession.mockClear();
    spies.fetchInFlightStatus.mockClear();
    await settle(1200);
    // Only this conversation's: under a shuffled order, another test's
    // leftover work can still land here.
    const forThisTurn = (fn) => fn.mock.calls.filter(([cid]) => cid === 'conv-a');
    expect(forThisTurn(spies.fetchInFlightStatus)).toEqual([]);
    expect(forThisTurn(spies.fetchSession)).toEqual([]);
  });

  it('ends the live turn when the reload shows the dropped stream actually completed', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    spies.fetchSession.mockResolvedValue({ messages: [
      { id: 'user-current', role: 'user', content: 'do something' },
      { id: 'assistant-current', role: 'assistant', content: 'finished answer', _turnComplete: true },
    ] });
    await send(user, composer, 'do something');
    const handle = await waitForStream();
    await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
    await emit({ type: 'response.output_text.delta', delta: 'finished' });

    await act(async () => {
      handle.opts.onError('connection lost', { code: 'stream_error', user_message_id: 'user-current' });
    });

    expect(await screen.findByText('finished answer')).toBeInTheDocument();
    expect(screen.getAllByText('finished answer')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Stop generation' })).not.toBeInTheDocument();
  });

  it.each([
    ['fails', null],
    ['returns only an earlier turn', { messages: [
      { id: 'user-previous', role: 'user', content: 'previous question' },
      { id: 'assistant-previous', role: 'assistant', content: 'old answer', _turnComplete: true },
    ] }],
  ])('keeps the failed turn deletable by its persisted reply id when the reload %s', async (_kind, reload) => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    spies.fetchSession.mockResolvedValue(reload);
    await send(user, composer, 'do something');
    const handle = await waitForStream();
    await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
    await emit({ type: 'response.output_text.delta', delta: 'Partial answer kept' });

    await act(async () => {
      handle.opts.onError('The provider rejected the request.', {
        type: 'response.failed', code: 'provider_error',
        assistant_message_id: 'assistant-partial', user_message_id: 'user-current',
      });
    });

    // The settled turn that offers Delete. While recovery runs, the live turn
    // can show the same words as its in-progress step (ENG-3554).
    const answer = await waitFor(() => {
      const turn = screen.getAllByText('Partial answer kept')
        .map((el) => el.closest('.answer-turn'))
        .find((t) => t && within(t).queryByRole('button', { name: 'Delete' }));
      expect(turn).toBeTruthy();
      return turn;
    });
    // The resync after the delete has no transcript here and warns via alert().
    const originalAlert = window.alert;
    window.alert = vi.fn();
    try {
      await user.click(within(answer).getByRole('button', { name: 'Delete' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(deleteConversationTurn).toHaveBeenLastCalledWith('conv-a', 'assistant-partial'));
    } finally {
      window.alert = originalAlert;
    }
  });

  describe('a message sent while a failed turn is still being recovered', () => {
    /** Fails the turn and leaves its history reload open until `release`. */
    async function failWithReloadHeld(user, failure) {
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      spies.fetchSession.mockImplementation(() => held);
      const composer = await openTask(user);
      await send(user, composer, 'do something');
      const handle = await waitForStream();
      await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
      await emit({ type: 'response.output_text.delta', delta: 'Partial answer kept' });
      await act(async () => { handle.opts.onError('The provider rejected the request.', failure); });
      return { composer, release: (value) => act(async () => { release(value); }) };
    }

    const sentTexts = () => spies.streamMessage.mock.calls.map((c) => c[1]);

    it('waits, then goes out once, and the failed partial keeps its own reply id', async () => {
      const user = userEvent.setup();
      const { composer, release } = await failWithReloadHeld(user, {
        type: 'response.failed', code: 'provider_error',
        assistant_message_id: 'assistant-partial', user_message_id: 'user-current',
      });

      await send(user, composer, 'follow up');
      expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
      expect(sentTexts()).toEqual(['do something']);

      await release(null);

      await waitFor(() => expect(sentTexts()).toEqual(['do something', 'follow up']));
      expect(screen.queryByLabelText('Remove from queue')).toBeNull();
      const answer = screen.getByText('Partial answer kept').closest('.answer-turn');
      const originalAlert = window.alert;
      window.alert = vi.fn();
      try {
        await user.click(within(answer).getByRole('button', { name: 'Delete' }));
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(deleteConversationTurn).toHaveBeenLastCalledWith('conv-a', 'assistant-partial'));
      } finally {
        window.alert = originalAlert;
      }
    });

    it('waits, and its live answer survives the recovery that replaces history', async () => {
      const user = userEvent.setup();
      const { composer, release } = await failWithReloadHeld(user, {
        code: 'stream_error', user_message_id: 'user-current',
      });

      await send(user, composer, 'follow up');
      expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
      expect(sentTexts()).toEqual(['do something']);

      await release({ messages: [
        { id: 'user-current', role: 'user', content: 'do something' },
        { id: 'assistant-current', role: 'assistant', content: 'finished answer', _turnComplete: true },
      ] });

      await waitFor(() => expect(sentTexts()).toEqual(['do something', 'follow up']));
      const followUp = streams[streams.length - 1];
      await emitOn(followUp, { type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-follow-up' });
      await emitOn(followUp, { type: 'response.output_text.delta', delta: 'fresh live text' });
      // Stop shows only while this conversation holds a live row.
      expect(await screen.findByRole('button', { name: 'Stop generation' })).toBeInTheDocument();
      expect(screen.getByText('finished answer')).toBeInTheDocument();
    });

    it('Stop during recovery waits for it, keeps the failed partial, and still cancels', async () => {
      const user = fakeClock();
      const { release } = await failWithReloadHeld(user, {
        type: 'response.failed', code: 'provider_error',
        assistant_message_id: 'assistant-partial', user_message_id: 'user-current',
      });
      spies.cancelResponse.mockClear();

      await user.click(screen.getByRole('button', { name: 'Stop generation' }));
      await settle(50);
      expect(spies.cancelResponse).not.toHaveBeenCalled();

      // Later reads return a real page that ends at the question: a reload by
      // Stop after recovery would merge that over the partial and drop it.
      spies.fetchSession.mockImplementation(async () => ({
        messages: [{ id: 'user-current', role: 'user', content: 'do something' }],
      }));
      await release(null);

      await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
      await settle(50);
      const answer = screen.getByText('Partial answer kept').closest('.answer-turn');
      expect(screen.getByText('The provider rejected the request.')).toBeInTheDocument();
      const originalAlert = window.alert;
      window.alert = vi.fn();
      try {
        await user.click(within(answer).getByRole('button', { name: 'Delete' }));
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
        await waitFor(() => expect(deleteConversationTurn).toHaveBeenLastCalledWith('conv-a', 'assistant-partial'));
      } finally {
        window.alert = originalAlert;
      }
    });

    describe('when a reconnect replays the same failure', () => {
      const failure = {
        type: 'response.failed', code: 'provider_error',
        assistant_message_id: 'assistant-partial', user_message_id: 'user-current',
      };
      const pendingPage = { messages: [{ id: 'user-current', role: 'user', content: 'do something' }] };

      /** Each history reload waits in `reloads` until the test answers it. */
      function holdReloads() {
        const reloads = [];
        spies.fetchSession.mockImplementation(() => new Promise((resolve) => { reloads.push(resolve); }));
        return reloads;
      }

      /** Fails the turn (recovery A), then reattaches a tail that replays it. */
      async function failTwice(user) {
        const reloads = holdReloads();
        const composer = await openTask(user);
        await send(user, composer, 'do something');
        const handle = await waitForStream();
        await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
        await emit({ type: 'response.output_text.delta', delta: 'Partial answer kept' });
        await act(async () => { handle.opts.onError('The provider rejected the request.', failure); });
        await waitFor(() => expect(reloads).toHaveLength(1));

        spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-a' }));
        await openByTitle(user, 'Beta task');
        const alphaComposer = await openByTitle(user, 'Alpha task');
        const tail = await waitFor(() => {
          const t = streams.find((s) => s.kind === 'tail');
          if (!t) throw new Error('tail not attached');
          return t;
        });
        await emitOn(tail, { type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
        await emitOn(tail, { type: 'response.output_text.delta', delta: 'Partial answer kept' });
        return { reloads, tail, composer: alphaComposer };
      }

      it('holds sends until both recoveries settle, and only one writes the failed turn', async () => {
        const user = fakeClock();
        const { reloads, tail, composer } = await failTwice(user);
        await act(async () => { tail.opts.onError('The provider rejected the request.', failure); });
        await waitFor(() => expect(reloads).toHaveLength(2));
        await send(user, composer, 'follow one');
        await send(user, composer, 'follow two');
        expect(sentTexts()).toEqual(['do something']);

        // The replay's recovery lands first; the turn's own is still out.
        await act(async () => { reloads[1](pendingPage); });
        await settle(50);
        expect(sentTexts()).toEqual(['do something']);

        await act(async () => { reloads[0](pendingPage); });
        await waitFor(() => expect(sentTexts()).toEqual(['do something', 'follow one']));
        expect(screen.getAllByText('Partial answer kept')).toHaveLength(1);
        expect(screen.getAllByText('The provider rejected the request.')).toHaveLength(1);
        const followOne = streams[streams.length - 1];
        await act(async () => { followOne.opts.onDone(); });
        await waitFor(() => expect(sentTexts()).toEqual(['do something', 'follow one', 'follow two']));
        const followTwo = streams[streams.length - 1];
        await act(async () => { followTwo.opts.onDone(); });

        // The failed turn's id stays on its own partial, not on a later answer.
        const answer = screen.getByText('Partial answer kept').closest('.answer-turn');
        const originalAlert = window.alert;
        window.alert = vi.fn();
        try {
          await user.click(within(answer).getByRole('button', { name: 'Delete' }));
          await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
          await waitFor(() => expect(deleteConversationTurn).toHaveBeenLastCalledWith('conv-a', 'assistant-partial'));
        } finally {
          window.alert = originalAlert;
        }
      });

      it('leaves a turn the reattached stream completed alone when the older recovery lands', async () => {
        const user = fakeClock();
        const { reloads, tail } = await failTwice(user);
        await emitOn(tail, { type: 'response.completed', assistant_message_id: 'assistant-done' });
        await act(async () => { tail.opts.onDone(); });
        trackTurnFailed.mockClear();

        await act(async () => { reloads[0](pendingPage); });
        await settle(50);

        expect(screen.queryByText('The provider rejected the request.')).toBeNull();
        expect(trackTurnFailed).not.toHaveBeenCalled();
      });

      it('leaves the reattached stream\'s live row alone when the older recovery lands', async () => {
        const user = fakeClock();
        const { reloads } = await failTwice(user);

        await act(async () => { reloads[0](pendingPage); });
        await settle(50);

        // The tail still owns the turn: no failed partial or error card from
        // the older recovery, and it is still streaming.
        expect(screen.queryByText('The provider rejected the request.')).toBeNull();
        expect(screen.getByRole('button', { name: 'Stop generation' })).toBeInTheDocument();
      });
    });

    it('a connect form submitted meanwhile starts its stream only after recovery', async () => {
      const user = fakeClock();
      const { release } = await failWithReloadHeld(user, {
        type: 'response.failed', code: 'provider_error',
        assistant_message_id: 'assistant-partial', user_message_id: 'user-current',
      });
      await act(async () => {
        setDataVaultForm('conv-a', { form_id: 'fm_1', title: 'Connect Postgres', fields: [] });
      });
      const vaultStarted = () => streams.some((x) => x.kind === 'datavault');
      try {
        await user.click(await screen.findByRole('button', { name: /^submit$/i }));
        await settle(50);
        expect(vaultStarted()).toBe(false);
        // The form stays busy while held, so a second click submits nothing more.
        const busyButton = screen.getByRole('button', { name: 'Working…' });
        expect(busyButton).toBeDisabled();
        await user.click(busyButton);

        await release(null);

        await waitFor(() => expect(vaultStarted()).toBe(true));
        await settle(50);
        expect(streams.filter((x) => x.kind === 'datavault')).toHaveLength(1);
        const answer = screen.getByText('Partial answer kept').closest('.answer-turn');
        expect(within(answer).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
      } finally {
        clearDataVaultForm('conv-a');
      }
    });
  });

  it('ends the live turn when the reload shows the dropped stream persisted a failure', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    spies.fetchSession.mockResolvedValue({ messages: [
      { id: 'user-current', role: 'user', content: 'do something' },
      { role: 'error', content: 'The provider rejected the request.' },
    ] });
    await send(user, composer, 'do something');
    const handle = await waitForStream();
    await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
    await emit({ type: 'response.output_text.delta', delta: 'partial' });

    await act(async () => {
      handle.opts.onError('The provider rejected the request.', {
        type: 'response.failed', code: 'provider_error', user_message_id: 'user-current',
      });
    });

    expect(await screen.findByText('The provider rejected the request.')).toBeInTheDocument();
    expect(screen.getAllByText('The provider rejected the request.')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Stop generation' })).not.toBeInTheDocument();
  });
});

describe('coming back to a turn the page left behind (ENG-6107)', () => {
  const PENDING = { messages: [{ id: 'user-current', role: 'user', content: 'do something' }] };
  const drop = async (event, { history = PENDING, inFlight = false } = {}) => {
    const user = fakeClock();
    const composer = await openTask(user);
    spies.fetchSession.mockResolvedValue(PENDING);
    await send(user, composer, 'do something');
    spies.fetchSession.mockResolvedValue(history);
    if (inFlight) spies.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    const handle = await waitForStream();
    await emit({ type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' });
    await emit({ type: 'response.output_text.delta', delta: 'Halfway there' });
    await act(async () => { handle.opts.onError('The connection was lost.', { user_message_id: 'user-current', ...event }); });
    return handle;
  };

  it('reattaches at once to a turn still running, with no error', async () => {
    const tails = streams.filter((s) => s.kind === 'tail').length;
    await drop({ code: 'stream_error', woke: true }, { inFlight: true });
    // At once, not after the first two-second wait, and never as an error.
    await settle(100);
    await waitFor(() => expect(streams.filter((s) => s.kind === 'tail').length).toBeGreaterThan(tails));
    expect(screen.queryByText('The connection was lost.')).toBeNull();
  });

  it('shows a turn that finished meanwhile as finished, and reloads its artifacts', async () => {
    spies.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    const artifactLoads = spies.fetchArtifactsStrict.mock.calls.length;
    await drop({ code: 'stream_error', woke: true }, { history: { messages: [
      { id: 'user-current', role: 'user', content: 'do something' },
      { id: 'assistant-current', role: 'assistant', content: 'All done', _turnComplete: true },
    ] } });
    await settle(100);
    expect(await screen.findByText('All done')).toBeInTheDocument();
    expect(screen.queryByText(/Getting the latest updates/)).toBeNull();
    expect(screen.queryByText('The connection was lost.')).toBeNull();
    await waitFor(() => expect(spies.fetchArtifactsStrict.mock.calls.length).toBeGreaterThan(artifactLoads));
  });

  const ENDED = { messages: [
    { id: 'user-current', role: 'user', content: 'do something' },
    { id: 'assistant-current', role: 'assistant', content: 'All done', _turnComplete: true },
  ] };

  it('keeps trying a turn reported not running whose ending is not saved yet, and recovers it quietly', async () => {
    spies.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    let saved = false;
    const handle = await drop({ code: 'stream_error' });
    spies.fetchSession.mockImplementation(async () => (saved ? ENDED : PENDING));
    void handle;
    // First try (2 s): not running, and history holds no ending yet.
    await settle(2500);
    expect(screen.getByText(/Getting the latest updates/)).toBeInTheDocument();
    expect(screen.queryByText('The connection was lost.')).toBeNull();
    // The answer lands in history before the next try.
    saved = true;
    await settle(4500);
    expect(await screen.findByText('All done')).toBeInTheDocument();
    expect(screen.queryByText(/Getting the latest updates/)).toBeNull();
    expect(screen.queryByText('The connection was lost.')).toBeNull();
  });

  it('keeps trying past a "not running, no ending yet" answer, and reattaches once the turn shows as running', async () => {
    let running = false;
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: running }));
    const tails = streams.filter((s) => s.kind === 'tail').length;
    await drop({ code: 'stream_error' });
    // First try (2 s): not running, and history holds no ending.
    await settle(2500);
    expect(screen.getByText(/Getting the latest updates/)).toBeInTheDocument();
    // The turn shows as running again (a pod picking it back up).
    running = true;
    await settle(4500);
    await waitFor(() => expect(streams.filter((s) => s.kind === 'tail').length).toBeGreaterThan(tails));
    expect(screen.queryByText('The connection was lost.')).toBeNull();
    expect(screen.queryByText(/Getting the latest updates/)).toBeNull();
  });

  it("shows the server's saved failure for the turn", async () => {
    spies.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    await drop({ code: 'stream_error', woke: true }, { history: { messages: [
      { id: 'user-current', role: 'user', content: 'do something' },
      { role: 'error', content: 'The provider rejected the request.' },
    ] } });
    await settle(100);
    expect(await screen.findByText('The provider rejected the request.')).toBeInTheDocument();
    expect(screen.queryByText(/Getting the latest updates/)).toBeNull();
  });

  it('tries at once for a page that came back, even when the turn is not running', async () => {
    spies.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    const strictProbes = () => spies.fetchInFlightStatus.mock.calls.filter(([cid, opts]) => cid === 'conv-a' && opts?.strict).length;
    await drop({ code: 'stream_error', woke: true });
    // The first try ran at once, with no wait: not running, no ending yet.
    await settle(0);
    expect(strictProbes()).toBe(1);
    expect(screen.queryByText('The connection was lost.')).toBeNull();
    // Saved by the next try, on the usual schedule.
    spies.fetchSession.mockResolvedValue(ENDED);
    await settle(4500);
    expect(await screen.findByText('All done')).toBeInTheDocument();
    expect(screen.queryByText(/Getting the latest updates/)).toBeNull();
  });

  it('stops trying, error kept, once the turn stays without an ending', async () => {
    spies.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    const strictProbes = () => spies.fetchInFlightStatus.mock.calls.filter(([cid, opts]) => cid === 'conv-a' && opts?.strict).length;
    await drop({ code: 'stream_error' });
    // Still trying, quietly, after three tries (2 + 4 + 8 s).
    await settle(2000 + 4000 + 8000 + 500);
    expect(strictProbes()).toBe(3);
    expect(screen.getByText(/Getting the latest updates/)).toBeInTheDocument();
    // Ten tries in all: then 15 s, then every 30 s.
    await settle(15000 + 30000 * 6 + 500);
    expect(strictProbes()).toBe(10);
    expect(await screen.findByText('The connection was lost.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try now' })).toBeNull();
    const probes = spies.fetchInFlightStatus.mock.calls.filter(([cid, opts]) => cid === 'conv-a' && opts?.strict).length;
    await settle(60000);
    expect(spies.fetchInFlightStatus.mock.calls.filter(([cid, opts]) => cid === 'conv-a' && opts?.strict)).toHaveLength(probes);
  });

  it('shows the error, with Try now, only after five tries have missed', async () => {
    spies.fetchInFlightStatus.mockRejectedValue(new Error('offline'));
    await drop({ code: 'stream_error' });
    expect(await screen.findByText(/Getting the latest updates/)).toBeInTheDocument();
    // 2 + 4 + 8 + 15 s: four tries missed, still quiet.
    await settle(2000 + 4000 + 8000 + 15000 + 500);
    expect(screen.getByText(/Getting the latest updates/)).toBeInTheDocument();
    await settle(30000);
    expect(await screen.findByText('The connection was lost.')).toBeInTheDocument();
    expect(screen.queryByText(/Getting the latest updates/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try now' })).toBeInTheDocument();
  });
});

describe('health preflight falls back to cached readiness', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it.each([false, true])('keeps cached config_ready=%s when the real health request times out', async (ready) => {
    spies.fetchHealth.mockImplementation(async () => ({ status: 'ok', config_ready: ready }));
    const composer = await openTask(userEvent.setup());
    // Finish boot before replacing only the send preflight with the real API.
    await act(async () => {});
    spies.useActualHealth = true;
    const healthFetch = vi.fn(async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(
        new DOMException('The request timed out', 'AbortError'),
      ), { once: true });
    }));
    vi.stubGlobal('fetch', healthFetch);
    vi.useFakeTimers();

    fireEvent.change(composer, { target: { value: 'use the cached readiness' } });
    fireEvent.keyDown(composer, { key: 'Enter', code: 'Enter' });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(healthFetch).toHaveBeenCalledTimes(1);
    expect(spies.streamMessage).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(SHORT_REQUEST_TIMEOUT_MS); });
    vi.useRealTimers();

    if (ready) {
      await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    } else {
      expect(spies.streamMessage).not.toHaveBeenCalled();
      expect(await screen.findByText('Connect a provider to start chatting')).toBeInTheDocument();
    }
  });
});

/* cowork-server refuses a question before the stream with a 503 when no
   database connection frees in time, and with a 409 when the conversation
   already has a running turn. Real api.js streams, so the refusal travels the
   same path a tester's does: response, onError, handleStreamError, ChatView. */
describe('a question the server refuses', () => {
  const BUSY = 'Cowork is busy. Try again in about 5 seconds.';
  const SECOND = 'Another question is still being answered in this conversation. Wait for it to finish, then send yours again.';

  afterEach(() => vi.unstubAllGlobals());

  /** Answers the question POST with `status` and a JSON body. */
  const refuseWith = (status, body, headers = {}) => vi.fn(async (url) => {
    if (!String(url).endsWith('/responses')) throw new Error(`Unexpected fetch: ${url}`);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  });

  /** Opens conv-a with real streams and a history reload that never answers,
   *  as it wouldn't from a server whose pool is exhausted. */
  async function openWithStalledReload(user) {
    const composer = await openTask(user);
    spies.useActualStreams = true;
    spies.fetchSession.mockClear();
    spies.fetchSession.mockImplementation(() => new Promise(() => {}));
    return composer;
  }

  it('shows the busy card at once, gated on Retry-After, without reloading the conversation', async () => {
    const user = userEvent.setup();
    const composer = await openWithStalledReload(user);
    vi.stubGlobal('fetch', refuseWith(503, { detail: BUSY, code: 'server_busy' }, { 'Retry-After': '5' }));

    await send(user, composer, 'do something');

    expect(await screen.findByText('The server is busy')).toBeInTheDocument();
    expect(screen.getByText(BUSY)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try again in \d+s/ })).toBeDisabled();
    expect(spies.fetchSession).not.toHaveBeenCalled();
  });

  it("shows a second question's 409 sentence at once, with nothing to retry", async () => {
    const user = userEvent.setup();
    const composer = await openWithStalledReload(user);
    vi.stubGlobal('fetch', refuseWith(409, { detail: SECOND, code: 'turn_in_progress' }));

    await send(user, composer, 'a second question');

    const sentence = await screen.findByText(SECOND);
    expect(sentence.closest('[role="alert"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull();
    expect(spies.fetchSession).not.toHaveBeenCalled();
  });

  /* The 409 says another turn is running here. The conversation stays in the
     in-flight set, so the poll that no longer lists it refetches the other
     answer, and the refused question with its sentence stays under it. */
  it('keeps the conversation in flight after a 409, so the poll that reports it finished refetches its history', async () => {
    const user = userEvent.setup();
    const composer = await openWithStalledReload(user);
    vi.stubGlobal('fetch', refuseWith(409, { detail: SECOND, code: 'turn_in_progress' }));
    await send(user, composer, 'a second question');
    await screen.findByText(SECOND);
    expect(spies.fetchSession).not.toHaveBeenCalled();

    // Saved rows carry server ids; the page is merged by them.
    spies.fetchSession.mockImplementation(async () => ({
      messages: [
        { id: 'u-first', role: 'user', content: 'the first question' },
        { id: 'a-other', role: 'assistant', content: 'The other answer' },
      ],
    }));
    fetchInFlightList.mockResolvedValueOnce([]);
    await act(async () => { window.dispatchEvent(new Event('focus')); });

    await waitFor(() => expect(spies.fetchSession).toHaveBeenCalledWith('conv-a'));
    const otherAnswer = await screen.findByText('The other answer');
    const refused = screen.getByText('a second question');
    expect(screen.getByText(SECOND)).toBeInTheDocument();
    expect(otherAnswer.compareDocumentPosition(refused) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('carries every trailing refused question past a refetch, and nothing else', () => {
    const refused = (text) => [
      { role: 'user', content: text },
      { role: 'error', content: SECOND, code: 'turn_in_progress' },
    ];
    const answered = [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }];

    expect(unsavedRefusedQuestions([...answered, ...refused('one'), ...refused('two')]))
      .toEqual([...refused('one'), ...refused('two')]);
    expect(unsavedRefusedQuestions([...refused('one'), ...answered])).toEqual([]);
    expect(unsavedRefusedQuestions([
      { role: 'user', content: 'q' },
      { role: 'error', content: 'Something broke', code: 'anton_error' },
    ])).toEqual([]);
    expect(unsavedRefusedQuestions(undefined)).toEqual([]);
  });

  it('shows a busy failure inside the stream at once, as the same gated card, without reloading the conversation', async () => {
    const user = userEvent.setup();
    const composer = await openWithStalledReload(user);
    const enc = new TextEncoder();
    const frames = [
      { type: 'response.created', conversation_id: 'conv-a', user_message_id: 'user-current' },
      {
        type: 'response.failed',
        code: 'server_busy',
        error: BUSY,
        retry_after: 5,
        retry_at: new Date(Date.now() + 5_000).toISOString(),
      },
    ];
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (!String(url).endsWith('/responses')) throw new Error(`Unexpected fetch: ${url}`);
      return { ok: true, status: 200, body: new ReadableStream({
        start(controller) {
          frames.forEach((frame) => controller.enqueue(enc.encode(`data: ${JSON.stringify(frame)}\n\n`)));
          controller.close();
        },
      }) };
    }));

    await send(user, composer, 'do something');

    expect(await screen.findByText('The server is busy')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try again in \d+s/ })).toBeDisabled();
    expect(spies.fetchSession).not.toHaveBeenCalled();
  });
});

/* A failure card's resend goes through handleSendInTask with the failed
   question's own attachments, so its files go to the server again and a file
   staged in the composer since stays there for the next message. */
describe("a resend from a failure card carries the failed question's files", () => {
  afterEach(() => {
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
    fetchSettings.mockReset();
    fetchSettings.mockResolvedValue({});
  });

  /** Sends `text` with `notes.txt`, uploaded as att-1, and fails the turn. */
  async function failWithFile(user, composer, text, failure) {
    uploadAttachments.mockResolvedValueOnce([{ id: 'att-1', name: 'notes.txt' }]);
    await attach(user, 'notes.txt');
    await send(user, composer, text);
    const handle = await waitForStream();
    expect(spies.streamMessage.mock.calls[0][2].attachmentIds).toEqual(['att-1']);
    await act(async () => {
      handle.opts.onError(failure.message, failure.event);
      await Promise.resolve();
    });
  }

  it("busy card: Try again resends att-1, and leaves a file staged since in the composer", async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await failWithFile(user, composer, 'chart these sales', {
      message: 'Cowork is busy. Try again in about 5 seconds.',
      event: { code: 'server_busy', retry_at: new Date(Date.now() - 1_000).toISOString() },
    });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    await attach(user, 'later.txt');

    await user.click(retry);

    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][1]).toBe('chart these sales');
    expect(spies.streamMessage.mock.calls[1][2].attachmentIds).toEqual(['att-1']);
    expect(uploadAttachments).toHaveBeenCalledTimes(1);
    expect(screen.getByText('later.txt')).toBeInTheDocument();
  });

  it('Switch to MindsHub Air resends att-1 on Air', async () => {
    fetchSettings.mockResolvedValue({ recommendedModels: { 'minds-cloud': [MINDSHUB_AIR_MODEL_ID] } });
    const user = userEvent.setup();
    const composer = await openTask(user);
    await failWithFile(user, composer, 'chart these sales', {
      message: "You don't have enough credits for this model.",
      event: { code: 'model_access_denied', http_status: 402 },
    });

    await user.click(await screen.findByRole('button', { name: 'Switch to MindsHub Air' }));

    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][2].model).toBe(MINDSHUB_AIR_MODEL_ID);
    expect(spies.streamMessage.mock.calls[1][2].attachmentIds).toEqual(['att-1']);
  });
});

describe('turn failure telemetry', () => {
  it('tracks a real turn failure, but not a cancelled one', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    // The reload after the error must show the failure persisted server-side
    // for trackTurnFailed to count it — see the recovered-turn test below.
    spies.fetchSession.mockImplementation(async () => ({
      messages: [{ role: 'error', content: 'boom' }],
    }));

    await send(user, composer, 'do something');
    const handle = await waitForStream();

    await act(async () => {
      handle.opts.onError('boom', { code: 'anton_error' });
      await Promise.resolve();
    });

    expect(trackTurnFailed).toHaveBeenCalledWith('conv-a', { code: 'anton_error' });

    trackTurnFailed.mockClear();
    await send(user, composer, 'try again');
    const secondHandle = await waitForStream(handle);
    await act(async () => {
      secondHandle.opts.onError('aborted', { code: 'cancelled' });
      await Promise.resolve();
    });

    expect(trackTurnFailed).not.toHaveBeenCalled();
  });

  it('does not count a turn as failed when the reload shows it actually finished', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    // The persisted terminal proves this turn finished despite a dropped stream.
    spies.fetchSession.mockResolvedValue({ messages: [
      { id: 'user-current', role: 'user', content: 'do something' },
      { role: 'assistant', content: 'finished answer', _turnComplete: true },
    ] });
    await send(user, composer, 'do something');
    const handle = await waitForStream();

    await act(async () => {
      handle.opts.onError('boom', { code: 'anton_error', user_message_id: 'user-current' });
      await Promise.resolve();
    });

    expect(await screen.findByText('finished answer')).toBeInTheDocument();
    expect(screen.queryByText('boom')).not.toBeInTheDocument();
    expect(trackTurnFailed).not.toHaveBeenCalled();
  });

  it('does not count a recovered turn just because an earlier turn in the same conversation once failed', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    // An older turn left a persisted error row, but the reload's last
    // message is this turn's real answer — `some()` over the whole
    // conversation would find the stale error and count it forever.
    spies.fetchSession.mockImplementation(async () => ({
      messages: [
        { role: 'user', content: 'turn 1' },
        { role: 'error', content: 'boom' },
        { id: 'user-current', role: 'user', content: 'turn 2' },
        { role: 'assistant', content: 'here is your answer', _turnComplete: true },
      ],
    }));

    await send(user, composer, 'do something');
    const handle = await waitForStream();

    await act(async () => {
      handle.opts.onError('connection lost', { code: 'stream_error', user_message_id: 'user-current' });
      await Promise.resolve();
    });

    expect(trackTurnFailed).not.toHaveBeenCalled();
  });

  it('counts a server-declared response.failed on its own, without waiting on the reload', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    // Default mock: reload comes back empty (not yet persisted, or racing
    // the failure). A response.failed the server itself sent is
    // authoritative and must count regardless.
    await send(user, composer, 'do something');
    const handle = await waitForStream();

    const event = { type: 'response.failed', code: 'provider_error' };
    await act(async () => {
      handle.opts.onError('The agent failed', event);
      await Promise.resolve();
    });

    expect(trackTurnFailed).toHaveBeenCalledWith('conv-a', event);
  });
});

describe('new-session stream (send from home)', () => {
  it('releases a pending question when the new turn is aborted', async () => {
    const user = userEvent.setup();
    // Open a task first, then go back home: App passes skipIntro once the
    // backend has been online, so HomeView mounts straight at 'idle' with the
    // composer present instead of playing the boot choreography.
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    const composer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta) throw new Error('composer not mounted');
      return ta;
    });

    await send(user, composer, 'start a new conversation');
    const handle = await waitFor(() => {
      const h = streams.find((x) => x.kind === 'new');
      if (!h) throw new Error('new-session stream not started');
      return h;
    });
    // The route flipped to the chat view, which mounts its own Composer.
    const chatComposer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta || ta === composer) throw new Error('chat composer not mounted');
      return ta;
    });

    // The server mints the canonical id, so liveSteps ends up under both the
    // tmp- id and the adopted one.
    await emitOn(handle, { type: 'response.created', conversation_id: 'conv-new' });
    await emitOn(handle, ASK_EVENT);

    await send(user, chatComposer, 'my answer');
    expect(spies.submitAnswer).toHaveBeenCalledWith('conv-new', 'ask:1', { text: 'my answer' });

    await act(async () => {
      handle.opts.onError('aborted', { code: 'cancelled' });
      await Promise.resolve();
    });

    await send(user, chatComposer, 'a brand new message');

    // A message of its own, not an answer to the dead question (ENG-4635: no
    // longer held behind the aborted controller left in the shared slot).
    expect(spies.submitAnswer).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(spies.streamMessage).toHaveBeenLastCalledWith('conv-new', 'a brand new message', expect.anything()));
  });
});

describe('the first message of a new task (analytics)', () => {
  // This file does not clear its mocks between tests, and a failed assertion
  // here must not leave upload calls or a queued result for the next one.
  afterEach(() => {
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
  });

  it('carries what Home did with a task mode\'s instruction line into the event', async () => {
    trackNewTaskMessageSent.mockClear();
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    await user.click(await screen.findByRole('button', { name: 'Create slides' }));
    const composer = document.querySelector('textarea');
    await user.click(composer);
    await user.paste('Make a deck');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(trackNewTaskMessageSent).toHaveBeenCalledTimes(1));
    expect(trackNewTaskMessageSent).toHaveBeenCalledWith(expect.objectContaining({
      taskMode: { task_mode: 'slides', mode_line: 'appended', example_placed: false },
    }));
  });

  it('is described to analytics once, before the session event, as the kind of start it was', async () => {
    // This file does not clear its mocks between tests, so count from here.
    trackNewTaskMessageSent.mockClear();
    trackAgentSessionStarted.mockClear();
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    const composer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta) throw new Error('composer not mounted');
      return ta;
    });

    // Paste the long own-work message instead of typing it: typing renders the
    // whole App once per character, which can push this test past its timeout
    // on a busy CI runner.
    await user.click(composer);
    await user.paste(OWN_WORK_SEND);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(streams.some((x) => x.kind === 'new')).toBe(true));

    expect(trackNewTaskMessageSent).toHaveBeenCalledTimes(1);
    expect(trackNewTaskMessageSent).toHaveBeenCalledWith({
      text: OWN_WORK_SEND,
      attachments: 0,
      start: { start_kind: 'own_work', added_chars: 16 },
    });
    // It reads the console attribution that the session event clears, so it goes first.
    expect(trackNewTaskMessageSent.mock.invocationCallOrder[0])
      .toBeLessThan(trackAgentSessionStarted.mock.invocationCallOrder[0]);
  });

  it('counts the files that went with it', async () => {
    trackNewTaskMessageSent.mockClear();
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    const composer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta) throw new Error('composer not mounted');
      return ta;
    });

    uploadAttachments.mockResolvedValueOnce([{ id: 'att-1', name: 'report.txt' }]);
    await attach(user, 'report.txt');
    await send(user, composer, 'summarize this file');
    await waitFor(() => expect(trackNewTaskMessageSent).toHaveBeenCalledTimes(1));

    expect(trackNewTaskMessageSent).toHaveBeenCalledWith(expect.objectContaining({ attachments: 1 }));
  });
});

describe('the checklist\'s own-work row', () => {
  // App dismisses an untouched checklist once the account has tasks, as this
  // harness's does; someone who has started the steps keeps it.
  beforeEach(() => { resetOnboarding(); completeStep('see-it-work'); });
  afterEach(() => {
    dismissOnboarding();
    // The next tests count upload calls on this shared mock.
    uploadAttachments.mockClear();
  });

  it('opens Home in the own-work mode and sends what the mode composes, labelled as the checklist\'s', async () => {
    trackNewTaskMessageSent.mockClear();
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /Start with your own work/ }));
    await screen.findByText('What should Cowork work on?');
    const composer = document.querySelector('textarea');

    await user.click(composer);
    await user.paste('Weekly ops notes');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(streams.some((x) => x.kind === 'new')).toBe(true));

    expect(trackNewTaskMessageSent).toHaveBeenCalledTimes(1);
    expect(trackNewTaskMessageSent).toHaveBeenCalledWith(expect.objectContaining({
      text: OWN_WORK_SEND,
      start: { start_kind: 'own_work', added_chars: 16 },
      startVia: 'checklist',
    }));
  });

  it('keeps a file already attached on Home, which is what the mode asks for', async () => {
    trackNewTaskMessageSent.mockClear();
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    await waitFor(() => {
      if (!document.querySelector('textarea')) throw new Error('composer not mounted');
    });
    await attach(user, 'customers.csv');

    await user.click(screen.getByRole('button', { name: /Start with your own work/ }));
    await screen.findByText('What should Cowork work on?');

    expect(screen.getByText('customers.csv')).toBeInTheDocument();
    uploadAttachments.mockResolvedValueOnce([{ id: 'att-1', name: 'customers.csv' }]);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(trackNewTaskMessageSent).toHaveBeenCalledTimes(1));
    expect(trackNewTaskMessageSent).toHaveBeenCalledWith(expect.objectContaining({
      attachments: 1,
      start: expect.objectContaining({ start_kind: 'own_work' }),
    }));
  });
});

describe('a second Enter while a send from Home is still preparing', () => {
  it('starts one conversation, not two', async () => {
    const user = fakeClock();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    const homeComposer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta) throw new Error('composer not mounted');
      return ta;
    });

    // Hold the send before its stream starts, as loading attached Notion
    // pages does; the composer keeps its text until the send resolves.
    let releaseUpload;
    uploadAttachments.mockImplementationOnce(
      () => new Promise((resolve) => { releaseUpload = () => resolve([]); }),
    );
    // Later tests count upload calls, and the shared mock is never cleared.
    try {
      await attach(user, 'brief.txt');
      await send(user, homeComposer, 'summarize the brief');
      await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));
      await user.keyboard('{Enter}');

      await act(async () => { releaseUpload(); await Promise.resolve(); });
      await waitFor(() => expect(streams.some((x) => x.kind === 'new')).toBe(true));
      await settle(50);
      expect(streams.filter((x) => x.kind === 'new')).toHaveLength(1);
    } finally {
      uploadAttachments.mockClear();
    }
  });
});

describe('a queue filed under a pre-adoption tmp- id', () => {
  it('still reaches the composer of the adopted conversation', async () => {
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    const homeComposer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta) throw new Error('composer not mounted');
      return ta;
    });

    await send(user, homeComposer, 'start a new conversation');
    const handle = await waitFor(() => {
      const h = streams.find((x) => x.kind === 'new');
      if (!h) throw new Error('new-session stream not started');
      return h;
    });
    const composer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta || ta === homeComposer) throw new Error('chat composer not mounted');
      return ta;
    });

    // Queued BEFORE response.created, so enqueueMessage files it under the
    // task's tmp- id.
    await send(user, composer, 'queued before adoption');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();

    // …and the user is mid-way through another line, still under the tmp- id.
    await user.click(composer);
    await user.keyboard('still typing this');

    // The server mints the canonical id; the task is renamed but the queue key
    // is not.
    await emitOn(handle, { type: 'response.created', conversation_id: 'conv-new' });
    await emitOn(handle, ASK_EVENT);

    // The drain has to find the queue under the dead tmp- key and still hand
    // the text back to conv-new, which is the id ChatView renders — joining the
    // draft, because the rename did not make it another conversation's.
    await waitFor(() => expect(composer.value).toBe('still typing this\nqueued before adoption'));
  });
});

describe('two events in one synchronous burst', () => {
  it('drains the queue once, not once per event', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    await send(user, composer, 'queued one');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();

    const handle = streams[streams.length - 1];
    // Both events in the same tick, with no await between them — the burst the
    // exactly-once property has to survive. Two guards hold it, and this test
    // does not isolate either: the drainedQuestionsRef entry for this
    // question_id, and clearQueueForTask emptying messageQueueRef at once.
    await act(async () => {
      handle.opts.onEvent(ASK_EVENT);
      handle.opts.onEvent({ ...ASK_EVENT, question_id: 'ask:1' });
      await Promise.resolve();
    });

    await waitFor(() => expect(composer.value).toBe('queued one'));
    expect(composer.value).toBe('queued one');
  });
});

describe('superseded data-vault stream', () => {
  // The fourth stream site. It is the only one whose callbacks used to run
  // unguarded, and the standing defence ("that stream cannot carry ask_user")
  // is a claim about today's server, not about this code: its onEvent pushes
  // through the same updateLiveStepsAndDrainQueue and reduceStream.
  afterEach(() => clearDataVaultForm('conv-a'));

  // The connect form is a modal, so the composer behind it is hidden from the
  // accessibility tree while it is open. The stream it started is what these
  // tests are about, so reach the composer's Stop through the hidden tree.
  const stopBehindConnectForm = () => screen.findByRole('button', { name: /stop/i, hidden: true });

  /** Opens the connect form for conv-a and submits it, returning the stream. */
  async function submitConnectForm(user) {
    await act(async () => {
      setDataVaultForm('conv-a', {
        form_id: 'fm_1',
        title: 'Connect Postgres',
        fields: [],
      });
    });
    await user.click(await screen.findByRole('button', { name: /^submit$/i }));
    const handle = await waitFor(() => {
      const h = streams.find((x) => x.kind === 'datavault');
      if (!h) throw new Error('data-vault stream not started');
      return h;
    });
    // One innocuous event so flushStreaming commits the `_streaming` message —
    // that is what surfaces the composer's Stop button.
    await emitOn(handle, { type: 'response.created' });
    return handle;
  }

  it('replaces a live reply on the same conversation instead of running beside it', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const reply = await waitForStream();
    expect(reply.kind).toBe('reply');
    await emitOn(reply, { type: 'response.created', conversation_id: 'conv-a' });

    // A second stream on one conversation must abort the first, or the first
    // keeps replaying into a turn nobody reads.
    const vault = await submitConnectForm(user);
    expect(reply.abort).toHaveBeenCalled();

    await user.click(await stopBehindConnectForm());
    await waitFor(() => expect(vault.abort).toHaveBeenCalled());
  });

  it('does not hijack the composer with a question from a dead stream', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    const vault = await submitConnectForm(user);

    // Stop supersedes the stream: bump, then abort.
    await user.click(await stopBehindConnectForm());
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
    await act(async () => { clearDataVaultForm('conv-a'); });

    // A late event from the aborted stream. Without the generation guard on
    // onEvent this writes a pending question into liveStepsRef and the next
    // send is routed into submitAnswer against a run that no longer exists.
    await emitOn(vault, ASK_EVENT);

    await send(user, composer, 'a brand new message');
    expect(spies.submitAnswer).not.toHaveBeenCalled();
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0][1]).toBe('a brand new message');
  });

  it('stops the connection-test spinner when the submission fails', async () => {
    const user = userEvent.setup();
    await openTask(user);
    const vault = await submitConnectForm(user);
    await act(async () => {
      setDataVaultForm('conv-a', { ...getDataVaultForm('conv-a'), _is_probing: true });
    });

    await act(async () => { vault.opts.onError('The form submission stalled and was ended. Please try again.'); });

    const form = getDataVaultForm('conv-a');
    expect(form._is_probing).toBe(false);
    expect(form.form_error).toMatch(/stalled/);
  });

  it('does not release a newer run when the dead stream finishes late', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    const vault = await submitConnectForm(user);

    await user.click(await stopBehindConnectForm());
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
    await act(async () => { clearDataVaultForm('conv-a'); });

    // A new turn on the same conversation, blocked on a question.
    await send(user, composer, 'first message');
    const live = await waitForStream(vault);
    await emitOn(live, ASK_EVENT);

    // The dead data-vault stream finally terminates. Unguarded, its onDone
    // deletes liveStepsRef['conv-a'] — the newer run's entry — and the
    // interception silently stops working.
    await act(async () => { vault.opts.onDone(); await Promise.resolve(); });

    await send(user, composer, 'the postgres one');
    expect(spies.submitAnswer).toHaveBeenCalledWith('conv-a', 'ask:1', {
      text: 'the postgres one',
    });
  });
});

describe('tasks running side by side (ENG-4635)', () => {
  it('starts a message in an idle task at once while another task streams', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user); // Alpha (conv-a)

    // Alpha starts a turn and holds the shared stream slot.
    await send(user, composer, 'alpha turn');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));

    // Beta has nothing running: its message starts its own turn now, beside
    // Alpha's. It used to queue behind Alpha until Alpha finished.
    const betaComposer = await openByTitle(user, 'Beta task');
    await send(user, betaComposer, 'beta now');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][0]).toBe('conv-b');
    expect(spies.streamMessage.mock.calls[1][1]).toBe('beta now');
    expect(screen.queryByLabelText('Remove from queue')).toBeNull();
  });

  it('sends a task\'s queued message when its own turn ends, while another task still streams', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user); // Alpha (conv-a)
    await send(user, composer, 'alpha turn');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));

    const betaComposer = await openByTitle(user, 'Beta task');
    await send(user, betaComposer, 'beta turn');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    const betaStream = streams[streams.length - 1];
    // Beta is busy: a follow-up there queues behind Beta's own turn.
    await send(user, betaComposer, 'beta follow-up');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
    expect(spies.streamMessage).toHaveBeenCalledTimes(2);

    // Beta's turn ends while Alpha's still runs: the follow-up goes out now,
    // not once Alpha finishes (the drain no longer waits on the shared slot).
    await act(async () => { betaStream.opts.onDone('conv-b'); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(3));
    expect(spies.streamMessage.mock.calls[2][0]).toBe('conv-b');
    expect(spies.streamMessage.mock.calls[2][1]).toBe('beta follow-up');
    await waitFor(() => expect(screen.queryByLabelText('Remove from queue')).toBeNull());
  });
});

describe('Stop when the cancel request never lands (ENG-1919)', () => {
  it('keeps the in-flight turn alive and surfaces an actionable failure', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);

    await send(user, composer, 'first message');
    // Commit the `_streaming` message so the composer shows a Stop control.
    await emit({ type: 'response.created' });
    const live = streams[streams.length - 1];

    // The cancel POST never reaches the server (network down / 5xx).
    spies.cancelResponse.mockResolvedValueOnce({
      status: 'error', conversation_id: 'conv-a',
    });

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));

    // The user is told the turn may still be running instead of seeing a fake
    // stopped state.
    expect(await screen.findByText(/may still be running/i)).toBeInTheDocument();

    // The in-flight state was never torn down: the stream was not aborted and
    // the Stop control is still there, so the toast's "try again" is real.
    expect(live.abort).not.toHaveBeenCalled();
    const retry = await screen.findByRole('button', { name: /stop/i });

    // A second Stop actually retries the cancel — this time it lands (the
    // default mock returns a non-error result) and tears the turn down.
    await user.click(retry);
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(live.abort).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /stop/i })).toBeNull(),
    );
  });
});

describe('a send while a task is still setting up its turn (ENG-1378, ENG-4635)', () => {
  beforeEach(() => uploadAttachments.mockClear());
  afterEach(() => {
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
  });

  it('starts another task\'s message at once, and the parked send still starts after its upload', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user); // Alpha (conv-a)

    // Beta sends with a file. Its upload is held open, parking Beta's send
    // between reserving the shared slot and its stream registering.
    let releaseUpload;
    uploadAttachments.mockImplementationOnce(
      () => new Promise((resolve) => { releaseUpload = () => resolve([]); }),
    );
    const betaComposer = await openByTitle(user, 'Beta task');
    await attach(user, 'beta-notes.txt');
    await send(user, betaComposer, 'beta with file');
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage).not.toHaveBeenCalled();

    // A send to Alpha in that window is another conversation: it starts now.
    await openByTitle(user, 'Alpha task');
    await send(user, composer, 'manual alpha');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0][0]).toBe('conv-a');
    expect(screen.queryByLabelText('Remove from queue')).toBeNull();

    // Beta's upload completes: its own stream starts too.
    await act(async () => { releaseUpload(); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][0]).toBe('conv-b');
    expect(spies.streamMessage.mock.calls[1][1]).toBe('beta with file');
  });

  it('reopening a task still uploading doesn\'t attach a second stream after another task took the slot', async () => {
    const user = fakeClock();
    const composer = await openTask(user); // Alpha (conv-a)
    let releaseUpload;
    uploadAttachments.mockImplementationOnce(
      () => new Promise((resolve) => { releaseUpload = () => resolve([]); }),
    );
    await attach(user, 'notes.txt');
    await send(user, composer, 'alpha with file');
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));

    // Beta's send takes the shared slot while Alpha still uploads.
    const betaComposer = await openByTitle(user, 'Beta task');
    await send(user, betaComposer, 'beta now');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0][0]).toBe('conv-b');

    // The server already lists Alpha's turn. Reopening Alpha must not tail it:
    // a second stream there would abort Alpha's own once it registers.
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: true }));
    try {
      await openByTitle(user, 'Alpha task');
      await settle(50);
      expect(streams.some((h) => h.kind === 'tail')).toBe(false);
    } finally {
      spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: false }));
    }

    await act(async () => { releaseUpload(); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][0]).toBe('conv-a');
  });

  it('takes a second Enter into the same task as the same send, not a second message (ENG-5258)', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user); // Alpha (conv-a)
    let releaseUpload;
    uploadAttachments.mockImplementationOnce(
      () => new Promise((resolve) => { releaseUpload = () => resolve([]); }),
    );
    await attach(user, 'notes.txt');
    await send(user, composer, 'with a file');
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));

    // The composer still holds the text while the send is parked on its
    // upload, so Enter again is the same message asked for twice: it neither
    // queues a copy nor starts a second stream on this conversation.
    expect(composer).toHaveValue('with a file');
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByLabelText('Remove from queue')).toBeNull();
    expect(spies.streamMessage).not.toHaveBeenCalled();

    await act(async () => { releaseUpload(); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0][1]).toBe('with a file');
    await waitFor(() => expect(composer).toHaveValue(''));

    // Its turn ends with nothing queued behind it.
    const first = streams[streams.length - 1];
    await act(async () => { first.opts.onDone('conv-a'); await Promise.resolve(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);
  });
});

describe('a send whose upload fails', () => {
  beforeEach(() => uploadAttachments.mockClear());
  afterEach(() => {
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
  });

  it('lets the next send into that task start instead of queueing behind the failed one', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user); // Alpha (conv-a)
    let failUpload;
    uploadAttachments.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { failUpload = () => reject(new Error('Upload failed (500)')); }),
    );
    await attach(user, 'notes.txt');
    await send(user, composer, 'with a file');
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));

    // The failure ends the setup: nothing is left marking Alpha as starting a
    // turn (ENG-4635), so the next message is not queued behind a turn that
    // will never come.
    await act(async () => { failUpload(); await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByLabelText('Active')).toBeNull());
    // The composer kept the failed text (and its file) for a retry.
    await user.clear(composer);
    await send(user, composer, 'try again without it');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0][1]).toContain('try again without it');
    expect(screen.queryByLabelText('Remove from queue')).toBeNull();
  });

  it('clears the task\'s running dot when its upload fails', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user); // Alpha (conv-a)
    let failUpload;
    uploadAttachments.mockImplementationOnce(
      () => new Promise((_resolve, reject) => { failUpload = () => reject(new Error('Upload failed (500)')); }),
    );
    await attach(user, 'notes.txt');
    await send(user, composer, 'with a file');
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));

    // The send marks the task in flight before its upload, so the dot shows.
    expect(await screen.findByLabelText('Active')).toBeInTheDocument();

    // The failure must clear it itself. Waiting for the next in-flight poll
    // would leave the dot on a task that isn't running for up to 5s.
    await act(async () => { failUpload(); await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByLabelText('Active')).toBeNull());
  });
});

describe('the scheduled-task poll', () => {
  afterEach(() => {
    vi.useRealTimers();
    fetchSchedules.mockReset();
    fetchSchedules.mockResolvedValue([]);
  });

  it('keeps polling after a failed fetch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
    render(<App />);
    await waitFor(() => expect(fetchSchedules).toHaveBeenCalled());
    const afterBoot = fetchSchedules.mock.calls.length;

    // With nothing due, the first tick waits for the 10-minute heartbeat.
    fetchSchedules.mockRejectedValueOnce(new Error('network down'));
    await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60 * 1000); });
    expect(fetchSchedules.mock.calls.length).toBe(afterBoot + 1);

    // The failed tick retries at the one-minute floor instead of stopping.
    await act(async () => { await vi.advanceTimersByTimeAsync(60 * 1000); });
    expect(fetchSchedules.mock.calls.length).toBe(afterBoot + 2);
  });
});

/** Real streams over a fake /responses: each request's body is kept, and each turn ends when the test says. */
function serveTurns() {
  const enc = new TextEncoder();
  const bodies = [];
  const finish = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    if (!String(url).endsWith('/responses')) throw new Error(`Unexpected fetch: ${url}`);
    bodies.push(JSON.parse(init.body));
    return { ok: true, status: 200, body: new ReadableStream({
      start(controller) {
        finish.push(() => {
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ type: 'response.completed' })}\n\n`));
          controller.close();
        });
      },
    }) };
  }));
  return { bodies, finish: async (i) => { await act(async () => { finish[i](); await Promise.resolve(); }); } };
}

describe('"Write it as a doc" on a message that waits its turn', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('goes with that message when it drains, not with the turn that starts first', async () => {
    // Found in review: the choice was one global flag taken by whichever
    // stream started next, so a doc request queued in one conversation went
    // out with another conversation's message.
    const user = userEvent.setup();
    const composer = await openTask(user); // Alpha
    spies.useActualStreams = true;
    const turns = serveTurns();
    // A send into the running task is offered to its turn first; the server
    // keeps this one for a turn of its own, so it queues.
    const served = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => (String(url).endsWith('/responses/addon')
      ? new Response(JSON.stringify({ status: 'queued', reason: 'next_task' }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
      : served(url, init))));
    await send(user, composer, 'alpha turn');
    await waitFor(() => expect(turns.bodies).toHaveLength(1));

    // Alpha asks for a doc while its own turn runs: it queues.
    await user.click(screen.getByRole('button', { name: 'Add context' }));
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Write it as a doc' }));
    await send(user, composer, 'alpha as a doc');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
    // Beta, idle, starts its plain message at once, before Alpha's drains.
    await openByTitle(user, 'Beta task');
    await send(user, composer, 'beta plain');
    await waitFor(() => expect(turns.bodies).toHaveLength(2));
    expect(turns.bodies[1]).toMatchObject({ conversation: 'conv-b', input: 'beta plain' });
    expect(turns.bodies[1]).not.toHaveProperty('output');

    await turns.finish(0);
    await waitFor(() => expect(turns.bodies).toHaveLength(3));
    expect(turns.bodies[2]).toMatchObject({ conversation: 'conv-a', input: 'alpha as a doc', output: 'doc' });
    expect(turns.bodies[0]).not.toHaveProperty('output');
  });
});

describe('the doc a message was sent beside', () => {
  const DOC = 'a'.repeat(32);
  afterEach(() => vi.unstubAllGlobals());

  /** Alpha's turn runs over real streams and makes a doc, which docks beside the chat. */
  async function docBesideARunningTurn(user) {
    const composer = await openTask(user);
    spies.useActualStreams = true;
    spies.conversationDocs = null;
    const turns = serveTurns();
    await send(user, composer, 'write it up as a doc');
    await waitFor(() => expect(turns.bodies).toHaveLength(1));
    await waitFor(() => expect(spies.conversationDocs).not.toBeNull());
    act(() => spies.conversationDocs.onEvent({ type: 'doc.created', artifactId: DOC, title: 'Plan', card: { projectId: 'p1' } }));
    await screen.findByRole('button', { name: 'Pick a passage' });
    return { composer, turns };
  }
  const pick = async (user, quote) => {
    spies.picked = { blockIds: ['b_1'], quote };
    await user.click(screen.getByRole('button', { name: 'Pick a passage' }));
  };
  const about = (quote) => ({ doc_context: { artifactId: DOC, tab: 't_1', selection: { blockIds: ['b_1'], quote } } });

  it('goes out with the passage each waiting message was sent about', async () => {
    // Found in review: a queued message took the doc view as it was when the
    // queue drained, so two sent about two passages both went with the last.
    const user = userEvent.setup();
    const { composer, turns } = await docBesideARunningTurn(user);
    await pick(user, 'Acme leads');
    await send(user, composer, 'about Acme');
    await pick(user, 'Beta trails');
    await send(user, composer, 'about Beta');

    await turns.finish(0);
    await waitFor(() => expect(turns.bodies).toHaveLength(2));
    expect(turns.bodies[1]).toMatchObject({ input: 'about Acme', ...about('Acme leads') });
    await turns.finish(1);
    await waitFor(() => expect(turns.bodies).toHaveLength(3));
    expect(turns.bodies[2]).toMatchObject({ input: 'about Beta', ...about('Beta trails') });
  });

  it('keeps the doc it was sent beside after the person moves to another chat', async () => {
    // Found in review: moving to another chat closed the doc's view there, so
    // the message waiting in the first chat went out with no doc at all.
    const user = userEvent.setup();
    const { composer, turns } = await docBesideARunningTurn(user);
    await pick(user, 'Acme leads');
    await send(user, composer, 'about Acme');
    await openByTitle(user, 'Beta task');

    await turns.finish(0);
    await waitFor(() => expect(turns.bodies).toHaveLength(2));
    expect(turns.bodies[1]).toMatchObject({ conversation: 'conv-a', input: 'about Acme', ...about('Acme leads') });
  });
});

describe('"Edit with agent" from the doc beside the chat', () => {
  // Before, not after: an upload an earlier test started can land late.
  beforeEach(() => {
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
  });

  it('leaves the files staged in the composer for the next message', async () => {
    // Found in review: the request went out as if typed in the composer, so it
    // took the composer's staged files with it and cleared them.
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'write it up as a doc');
    const turn = await waitForStream();
    // The agent makes a doc mid-turn: it opens beside the chat.
    act(() => spies.conversationDocs.onEvent({ type: 'doc.created', artifactId: 'a'.repeat(32), title: 'Plan', card: { projectId: 'p1' } }));
    await act(async () => { turn.opts.onDone('conv-a'); await Promise.resolve(); });

    await attach(user, 'notes.txt');
    await user.click(screen.getByRole('button', { name: 'Edit with agent' }));

    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][1]).toBe('> Acme leads\n\nMake it shorter');
    expect(spies.streamMessage.mock.calls[1][2].attachmentIds).toEqual([]);
    expect(uploadAttachments).not.toHaveBeenCalled();
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
  });
});

describe('"Edit with agent" on a doc opened from the library', () => {
  const plan = {
    id: 'b'.repeat(32), title: 'Hiring plan', format: 'doc', type: 'document', mtime: 1, projectName: 'general',
    path: '/tmp/general/.anton/artifacts/hiring-plan/doc.cdoc.json', primary: 'doc.cdoc.json',
  };
  const docRequest = {
    artifactId: plan.id, projectId: 'local', tab: 't_1', selection: { blockIds: ['b_1'], quote: 'Acme leads' }, request: 'Make it shorter',
  };
  // Before, not after: an upload an earlier test started can land late.
  beforeEach(() => {
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
  });
  afterEach(() => {
    spies.fetchArtifactsStrict.mockReset().mockResolvedValue([]);
    spies.docChat = null;
  });

  async function askFromTheLibrary(user) {
    await user.click(artifactsNav());
    await user.click(await screen.findByRole('button', { name: /Hiring plan/ }));
    await user.click(await screen.findByRole('button', { name: 'Edit with agent' }));
  }

  // The request goes in the background: the doc stays open over the library
  // and no chat shows (its ask bar follows the chat instead).
  function expectDocStillOpen() {
    expect(screen.getByRole('button', { name: 'Edit with agent' })).toBeInTheDocument();
    expect(document.querySelector('textarea')).toBeNull();
  }

  it('asks in the doc\'s own chat in the background, which keeps its history, and leaves the composer\'s files staged', async () => {
    // Found in review: the library sent the request through the new-chat
    // path under the doc's chat's id, so it built an empty task over that
    // chat (its history gone from view, a second row with its key, a new
    // session streamed) and took the composer's staged files with it.
    spies.fetchArtifactsStrict.mockResolvedValue([{ ...plan, originConversationId: 'conv-a' }]);
    spies.fetchSessionResult.mockImplementation(async (id) => (id === 'conv-a'
      ? { status: 'ok', task: {
        id: 'conv-a', title: 'Alpha task', status: 'idle', projectName: 'general', messagesStatus: 'loaded',
        messages: [{ role: 'user', content: 'Draft the hiring plan' }, { role: 'assistant', content: 'The plan is in a doc.' }],
      } }
      : { status: 'unavailable', code: 0 }));
    const user = userEvent.setup();
    await openTask(user);
    expect(await screen.findByText('The plan is in a doc.')).toBeInTheDocument();
    await attach(user, 'notes.txt');
    await askFromTheLibrary(user);

    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    const [conversation, text, opts] = spies.streamMessage.mock.calls[0];
    expect(conversation).toBe('conv-a');
    expect(text).toBe('> Acme leads\n\nMake it shorter');
    expect(opts).toMatchObject({ attachmentIds: [], docContext: docRequest });
    expect(streams.filter((h) => h.kind === 'new')).toHaveLength(0);
    expect(uploadAttachments).not.toHaveBeenCalled();
    expectDocStillOpen();
    // That chat, opened later: its history and the file still staged, and no
    // doc docked beside it, since the preview kept it.
    await openByTitle(user, 'Alpha task');
    expect(await screen.findByText('The plan is in a doc.')).toBeInTheDocument();
    expect(screen.getByText('Draft the hiring plan')).toBeInTheDocument();
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pick a passage' })).toBeNull();
  });

  it('starts a new chat in the background when the doc has no chat to go back to', async () => {
    spies.fetchArtifactsStrict.mockResolvedValue([plan]);
    const user = userEvent.setup();
    // Home, past the boot choreography (see the new-session tests above).
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    await waitFor(() => { if (!document.querySelector('textarea')) throw new Error('composer not mounted'); });
    await attach(user, 'notes.txt');
    await askFromTheLibrary(user);

    const started = await waitFor(() => {
      const handle = streams.find((h) => h.kind === 'new');
      if (!handle) throw new Error('no new session yet');
      return handle;
    });
    expect(started.opts).toMatchObject({ conversationId: 'conv-new', attachmentIds: [], docContext: docRequest });
    expect(spies.streamMessage).not.toHaveBeenCalled();
    expect(uploadAttachments).not.toHaveBeenCalled();
    expectDocStillOpen();
  });

  it('sends a second ask to the chat the first one started, when the doc has no chat of its own', async () => {
    // Found in review: every ask from the open preview started a chat of its
    // own, so two agents wrote the doc at once.
    spies.fetchArtifactsStrict.mockResolvedValue([plan]);
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    await waitFor(() => { if (!document.querySelector('textarea')) throw new Error('composer not mounted'); });
    await askFromTheLibrary(user);
    const started = await waitFor(() => {
      const handle = streams.find((h) => h.kind === 'new');
      if (!handle) throw new Error('no new session yet');
      return handle;
    });
    await act(async () => { started.opts.onDone('conv-new'); await Promise.resolve(); });

    await user.click(screen.getByRole('button', { name: 'Edit with agent' }));
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0].slice(0, 2)).toEqual(['conv-new', '> Acme leads\n\nMake it shorter']);
    expect(streams.filter((h) => h.kind === 'new')).toHaveLength(1);
    expectDocStillOpen();
  });

  it('starts nothing and keeps the doc open when no provider is set up', async () => {
    // In the background no chat opens to show the provider card: the send
    // answers that nothing started, and the preview's bar says so.
    spies.fetchArtifactsStrict.mockResolvedValue([plan]);
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    await waitFor(() => { if (!document.querySelector('textarea')) throw new Error('composer not mounted'); });
    spies.fetchHealth.mockImplementation(async () => ({ status: 'ok', config_ready: false }));
    await askFromTheLibrary(user);

    await waitFor(() => expect(spies.fetchHealth).toHaveBeenCalled());
    expect(streams.filter((h) => h.kind === 'new')).toHaveLength(0);
    expect(screen.queryByText('Connect a provider to start chatting')).toBeNull();
    expectDocStillOpen();
  });

  it('lets the doc\'s chat read its history again when no turn starts', async () => {
    // Found in review: the chat was marked as holding a turn in flight before
    // the send, and a send the provider check stopped never cleared it, so the
    // chat kept its local copy instead of the server's for the rest of the session.
    spies.fetchArtifactsStrict.mockResolvedValue([{ ...plan, originConversationId: 'conv-a' }]);
    spies.fetchSessionResult.mockImplementation(async (id) => (id === 'conv-a'
      ? { status: 'ok', task: {
        id: 'conv-a', title: 'Alpha task', status: 'idle', projectName: 'general', messagesStatus: 'loaded',
        messages: [{ role: 'user', content: 'Draft the hiring plan' }, { role: 'assistant', content: 'The plan is in a doc.' }],
      } }
      : { status: 'unavailable', code: 0 }));
    const user = userEvent.setup();
    await openTask(user);
    spies.fetchHealth.mockImplementation(async () => ({ status: 'ok', config_ready: false }));
    await askFromTheLibrary(user);

    expectDocStillOpen();
    // The provider card lands in that chat, opened by hand: the send is over.
    await openByTitle(user, 'Alpha task');
    expect(await screen.findByText('Connect a provider to start chatting')).toBeInTheDocument();
    expect(spies.streamMessage).not.toHaveBeenCalled();
    await waitFor(() => expect(isOptimisticConversation('conv-a')).toBe(false));
  });

  it('lets the doc\'s chat read its history again when its queued request is taken out', async () => {
    // Found in review: queued behind a running turn, the request kept the
    // chat marked as holding a turn in flight; taken out of the queue, no turn
    // came to clear it.
    spies.fetchArtifactsStrict.mockResolvedValue([{ ...plan, originConversationId: 'conv-a' }]);
    spies.fetchSessionResult.mockImplementation(async (id) => (id === 'conv-a'
      ? { status: 'ok', task: {
        id: 'conv-a', title: 'Alpha task', status: 'idle', projectName: 'general', messagesStatus: 'loaded',
        messages: [{ role: 'user', content: 'Draft the hiring plan' }, { role: 'assistant', content: 'The plan is in a doc.' }],
      } }
      : { status: 'unavailable', code: 0 }));
    const user = userEvent.setup();
    const composer = await openTask(user);
    spies.useActualStreams = true;
    const turns = serveTurns();
    // The doc's own chat runs a turn; the server keeps the library request
    // for a turn of its own, so it queues behind that one.
    const served = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => (String(url).endsWith('/responses/addon')
      ? new Response(JSON.stringify({ status: 'queued', reason: 'next_task' }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
      : served(url, init))));
    await send(user, composer, 'alpha turn');
    await waitFor(() => expect(turns.bodies).toHaveLength(1));
    await turns.finish(0);
    await send(user, composer, 'alpha second turn');
    await waitFor(() => expect(turns.bodies).toHaveLength(2));

    await askFromTheLibrary(user);
    await waitFor(() => expect(isOptimisticConversation('conv-a')).toBe(true));
    // Sent in the background: the queue is in that chat, opened by hand.
    await openByTitle(user, 'Alpha task');
    await user.click(await screen.findByLabelText('Remove from queue'));
    // The chat's own turn still runs; once it ends, nothing holds the mark.
    await turns.finish(1);
    await waitFor(() => expect(isOptimisticConversation('conv-a')).toBe(false));
    expect(turns.bodies).toHaveLength(2);
  });
});

describe('a comment addressed from the library while another viewer resolves its chat', () => {
  afterEach(() => { spies.fetchArtifactsStrict.mockReset().mockResolvedValue([]); });

  it('still resumes the chat the artifact came from, never a new one under its id', async () => {
    // Found in review: a resolution for another artifact replaced the one
    // held for this repair, and the repair's chat id went to the new-chat
    // path, which built an empty task over that chat.
    const card = (id, title, chat) => ({ id, title, type: 'html', mtime: 1, projectName: 'general', path: `/tmp/general/.anton/artifacts/${id}/index.html`, originConversationId: chat });
    spies.fetchArtifactsStrict.mockResolvedValue([card('alpha-page', 'Alpha page', 'conv-a')]);
    spies.otherArtifact = card('beta-page', 'Beta page', 'conv-b');
    const user = userEvent.setup();
    await openTask(user);
    await user.click(artifactsNav());
    await user.click(await screen.findByRole('button', { name: /Alpha page/ }));
    await user.click(await screen.findByRole('button', { name: 'Address the comment' }));

    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0].slice(0, 2)).toEqual(['conv-a', 'Address the comment']);
    expect(streams.filter((h) => h.kind === 'new')).toHaveLength(0);
  });
});

describe('a drained message whose send fails (ENG-1378)', () => {
  afterEach(() => {
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
  });

  it('re-queues the item instead of dropping it silently', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user); // conv-a, project general

    // Turn 1 holds the slot.
    await send(user, composer, 'first message');
    const stream = streams[streams.length - 1];

    // Queue a second message carrying a file.
    await attach(user, 'shot.png');
    await send(user, composer, 'queued with file');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
    const streamCallsBefore = spies.streamMessage.mock.calls.length;

    // The drained send will fail to upload.
    uploadAttachments.mockRejectedValue(new Error('Upload failed (500)'));

    // Turn 1 completes → drain fires → the queued send throws.
    await act(async () => { stream.opts.onDone('conv-a'); await Promise.resolve(); });

    // The message is NOT lost — it's back on the queue — and no doomed stream
    // was started for it.
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
    await waitFor(() =>
      expect(spies.streamMessage.mock.calls.length).toBe(streamCallsBefore),
    );
  });

  it('tries each task once when two tasks\' queued uploads keep failing', async () => {
    const user = userEvent.setup();
    const alpha = await openTask(user); // conv-a

    // Alpha and Beta each run a turn, and each queues a file behind its own.
    await send(user, alpha, 'first message');
    const stream = streams[streams.length - 1];
    await attach(user, 'alpha.txt');
    await send(user, alpha, 'queued alpha');
    const beta = await openByTitle(user, 'Beta task');
    await send(user, beta, 'beta first');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    const betaStream = streams[streams.length - 1];
    await attach(user, 'beta.txt');
    await send(user, beta, 'queued beta');
    await waitFor(() => expect(screen.getAllByLabelText('Remove from queue').length).toBeGreaterThan(0));
    const streamCallsBefore = spies.streamMessage.mock.calls.length;

    uploadAttachments.mockClear();
    // Fail after a timer tick, as a real upload does. An immediate rejection
    // would let a regression loop in microtasks alone, starving the timers
    // waitFor and the test timeout need, so the run would hang, not fail.
    uploadAttachments.mockImplementation(() => new Promise((_, reject) => {
      setTimeout(() => reject(new Error('Upload failed (500)')), 0);
    }));
    // Both turns end together, so each drains its own queue while the other's
    // send is still uploading.
    await act(async () => {
      betaStream.opts.onDone('conv-b');
      stream.opts.onDone('conv-a');
      await Promise.resolve();
    });

    // One upload attempt per task, then the drain chain stops.
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(2));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(uploadAttachments).toHaveBeenCalledTimes(2);
    expect(spies.streamMessage.mock.calls.length).toBe(streamCallsBefore);

    // The next turn to finish drains them again, and a working upload sends.
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
    await openByTitle(user, 'Alpha task');
    await send(user, alpha, 'second message');
    await waitFor(() => expect(spies.streamMessage.mock.calls.length).toBe(streamCallsBefore + 1));
    const second = streams[streams.length - 1];
    await act(async () => { second.opts.onDone('conv-a'); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage.mock.calls.length).toBe(streamCallsBefore + 2));
  });
});

describe('attachment send that would strand at "Queued"', () => {
  const DEFAULT_SESSIONS = [
    { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
    { id: 'conv-b', title: 'Beta task', messages: [], status: 'idle', projectName: 'general' },
  ];
  afterEach(() => {
    fetchSessions.mockResolvedValue(DEFAULT_SESSIONS);
    fetchProjects.mockResolvedValue([{ name: 'general', path: '/tmp/general' }]);
    createProject.mockReset();
    createProject.mockResolvedValue({});
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
  });

  it('bootstraps a project and sends instead of stranding the file (no project set)', async () => {
    const user = userEvent.setup();
    // A task with no project, and no projects loaded — so nothing is
    // auto-selected and resolveComposerAttachmentsForSend would otherwise throw
    // "Pick a project…", leaving the image stuck at "Queued".
    fetchSessions.mockResolvedValue([
      { id: 'conv-np', title: 'No project task', messages: [], status: 'idle' },
    ]);
    fetchProjects.mockResolvedValue([]);

    render(<App />);
    const composer = await openByTitle(user, 'No project task');
    await attach(user, 'shot.png');
    await send(user, composer, 'look at this');

    // The fix bootstraps `general` and the send goes through against it.
    await waitFor(() => expect(createProject).toHaveBeenCalledWith('general'));
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0][0]).toBe('conv-np');
    // The staged file was consumed by the send, not left stranded.
    await waitFor(() => expect(screen.queryByText('shot.png')).toBeNull());
  });

  it('keeps the previous answer off Home if an upload fails before sending', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    let fail;
    uploadAttachments.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await attach(user);
    await send(user, composer, 'Read this');
    await waitFor(() => expect(fail).toBeDefined());
    await user.click(screen.getByRole('button', { name: /new task/i }));
    await act(async () => { fail(new Error('Upload failed')); });
    await screen.findByText(/upload failed/i);
    expect(screen.queryByTestId('home-finished-task')).toBeNull();
  });

  it('surfaces a toast when the attachment upload fails, instead of failing silently', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user); // conv-a, project general
    uploadAttachments.mockRejectedValueOnce(new Error('Upload failed (500)'));

    await attach(user, 'shot.png');
    await send(user, composer, 'here it is');

    // Before the toast this failure was silent — nothing visible surfaced (the
    // image just kept sitting at "Queued"). The toast is now the one thing that
    // tells the user the upload failed.
    expect(await screen.findByText(/upload failed/i)).toBeInTheDocument();
    expect(spies.streamMessage).not.toHaveBeenCalled();
    // Text and the staged file are kept for a retry, not silently dropped.
    expect(composer.value).toBe('here it is');
    expect(screen.getByText('shot.png')).toBeInTheDocument();
  });

  it('keeps a file of an unsupported type off the composer and says why, staging the rest', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    const input = document.querySelector('input[type="file"]');

    await user.upload(input, [new File(['a'], 'main.ts'), new File(['b'], 'setup.exe')]);

    expect(await screen.findByText('Files not uploaded: setup.exe. Archives, executables and SVG images aren’t supported.')).toBeInTheDocument();
    expect(screen.getByText('main.ts')).toBeInTheDocument();
    expect(screen.queryByText('setup.exe')).toBeNull();

    await send(user, composer, 'review this');
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalledTimes(1));
    expect(uploadAttachments.mock.calls[0][0].map((f) => f.name)).toEqual(['main.ts']);
  });

  it("shows the server's sentence when it refuses a file's type", async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    uploadAttachments.mockRejectedValueOnce(Object.assign(new Error('data.dat is not a supported file type.'), { status: 415 }));

    await attach(user, 'data.dat');
    await send(user, composer, 'here it is');

    expect(await screen.findByText('data.dat is not a supported file type.')).toBeInTheDocument();
    expect(spies.streamMessage).not.toHaveBeenCalled();
  });

  it('surfaces the failure instead of sending against a phantom project when the bootstrap fails', async () => {
    const user = userEvent.setup();
    // No project, none loaded, and creating one fails.
    fetchSessions.mockResolvedValue([
      { id: 'conv-np', title: 'No project task', messages: [], status: 'idle' },
    ]);
    fetchProjects.mockResolvedValue([]);
    createProject.mockRejectedValueOnce(new Error('boom'));

    render(<App />);
    const composer = await openByTitle(user, 'No project task');
    await attach(user, 'shot.png');
    await send(user, composer, 'look at this');

    // The bootstrap failure is surfaced (toast) rather than masked by sending
    // against a 'general' project that was never created.
    expect(await screen.findByText(/pick a project/i)).toBeInTheDocument();
    expect(spies.streamMessage).not.toHaveBeenCalled();
    expect(screen.getByText('shot.png')).toBeInTheDocument();
  });
});

describe('a requested conversation id not present locally (ENG-1233 Major 4)', () => {
  it('renders a loading state, never the tasks[0] recent-conversation fallback', async () => {
    // The render condition the fix targets: route === 'task' with a requested
    // activeTaskId that isn't in `tasks` and hasn't errored. We reach it stably
    // via the optimistic deep link (the loader returns { optimistic } and
    // openConversation deliberately doesn't merge it into `tasks`) — the same
    // "requested id, unresolved" state a deep link / scheduled-run open passes
    // through transiently. The old `tasks[0]` fallback would have rendered
    // "Alpha task" (conv-a) here; the fix shows the loading state.
    markOptimisticConversation('conv-ghost');
    window.history.replaceState(null, '', '/c/conv-ghost');
    render(<App />);

    // Loading shows — which means currentTask did NOT fall back to a recent.
    await waitFor(() => expect(screen.getByTestId('conversation-loading')).toBeInTheDocument());

    clearOptimisticConversation('conv-ghost');
  });
});

describe('a sidebar-known task whose messages have not loaded yet', () => {
  // fetchSessions has no global reset (only fetchSessionResult/fetchSession
  // do, in the top-level beforeEach) — restore the file's own default shape
  // so a later test in this file doesn't inherit messagesStatus: 'loading'
  // rows and get stuck showing the loading state instead of its ChatView.
  afterEach(() => {
    fetchSessions.mockResolvedValue([
      { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
      { id: 'conv-b', title: 'Beta task', messages: [], status: 'idle', projectName: 'general' },
    ]);
  });

  it('shows the loading state instead of an empty transcript, then clears once messages arrive', async () => {
    const user = userEvent.setup();
    // Every sidebar-listed task is already in `tasks` (messages: [],
    // messagesStatus: 'loading') before its own transcript fetch resolves —
    // the bug this fixes: a gate keyed only on "task known locally" flips
    // to ready the instant the row is clicked, showing an empty transcript
    // for however long that fetch takes.
    fetchSessions.mockResolvedValue([
      { id: 'conv-a', title: 'Alpha task', messages: [], messagesStatus: 'loading', status: 'idle', projectName: 'general' },
      { id: 'conv-b', title: 'Beta task', messages: [], messagesStatus: 'loading', status: 'idle', projectName: 'general' },
    ]);
    let resolveFetch;
    spies.fetchSessionResult.mockImplementationOnce(() => new Promise((resolve) => { resolveFetch = resolve; }));

    render(<App />);
    await user.click(await screen.findByText('Alpha task'));

    await waitFor(() => expect(screen.getByTestId('conversation-loading')).toBeInTheDocument());
    // Not the wrong/empty ChatView rendered underneath at the same time.
    expect(screen.queryByPlaceholderText(/message/i)).not.toBeInTheDocument();

    resolveFetch({
      status: 'ok',
      task: {
        id: 'conv-a', title: 'Alpha task', status: 'idle', projectName: 'general',
        messages: [{ role: 'user', content: 'hello from the loaded page' }],
        messagesStatus: 'loaded',
      },
    });

    await waitFor(() => expect(screen.queryByTestId('conversation-loading')).not.toBeInTheDocument());
    expect(await screen.findByText('hello from the loaded page')).toBeInTheDocument();
  });
});

// ─── ENG-2246: a server refresh must not blank the open transcript ──────────
//
// fetchSessions now resolves on the conversation LIST alone, so every row it
// returns carries `messages: []`. Two call sites still replaced `tasks`
// wholesale with that, which wiped the transcript of whatever chat was open —
// ChatView renders the task, and nothing refetches on a `tasks` change, so
// there was no way back short of a reload. Both now merge.
describe('a background refresh must not blank the open transcript (ENG-2246)', () => {
  const LINE = 'remember this line';
  const rows = (messages) => ([
    { id: 'conv-a', title: 'Alpha task', messages, status: 'idle', projectName: 'general' },
    { id: 'conv-b', title: 'Beta task', messages: [], status: 'idle', projectName: 'general' },
  ]);

  // Flipped to false once the chat is open, so the refresh under test returns
  // the real post-ENG-2246 shape while the local task still holds the messages.
  let listCarriesTranscript = true;

  beforeEach(() => {
    listCarriesTranscript = true;
    fetchSessions.mockImplementation(async () => rows(listCarriesTranscript ? [{ role: 'user', content: LINE }] : []));
  });
  afterEach(() => {
    fetchSessions.mockImplementation(async () => rows([]));
    renameConversation.mockReset();
    renameConversation.mockImplementation(async () => ({}));
    moveTaskToProject.mockClear();
  });

  /** Opens the sidebar row's kebab menu. The kebab carries pointer-events:none
   *  until the row is hovered, which userEvent's pointer model refuses to
   *  traverse — hence fireEvent for the hover. */
  async function openRowMenu() {
    // Scoped to the sidebar: the chat header carries the same accessible name.
    const sidebar = within(document.querySelector('aside'));
    const row = sidebar.getByRole('button', { name: 'Alpha task' });
    fireEvent.mouseEnter(row.parentElement);
    // fireEvent, not user.click: opening the chat above already moved
    // userEvent's virtual pointer, so its move onto the kebab fires the
    // hoverProps mouseleave first — which re-hides the kebab (pointer-events:
    // none) a moment before userEvent asserts it is clickable.
    fireEvent.click(within(row.parentElement).getByRole('button', { name: 'Task menu' }));
  }

  it('survives the rollback refetch when a rename fails', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openByTitle(user, 'Alpha task');
    expect(await screen.findByText(LINE)).toBeInTheDocument();

    listCarriesTranscript = false;
    renameConversation.mockRejectedValueOnce(new Error('server said no'));

    await openRowMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const input = await screen.findByLabelText('Rename task');
    await user.clear(input);
    await user.keyboard('Renamed{Enter}');

    await waitFor(() => expect(renameConversation).toHaveBeenCalled());
    // The rollback reloads from the server to recover the canonical title. It
    // must not take the empty transcript along with it.
    await waitFor(() => expect(screen.getByText(LINE)).toBeInTheDocument());
  });

  it('survives the refresh after a move to another project', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openByTitle(user, 'Alpha task');
    expect(await screen.findByText(LINE)).toBeInTheDocument();

    listCarriesTranscript = false;

    await openRowMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'Move to project…' }));
    await user.type(await screen.findByPlaceholderText(/Search projects/i), 'Archive');
    await user.click(await screen.findByRole('button', { name: /Move to Archive/i }));

    await waitFor(() => expect(moveTaskToProject).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText(LINE)).toBeInTheDocument());
  });
});

describe('a tail displaced by opening another running conversation', () => {
  it('is still torn down when its own conversation is stopped', async () => {
    const user = userEvent.setup();
    // Both conversations have a live producer, so opening either reattaches.
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: true }));
    render(<App />);

    await openByTitle(user, 'Alpha task');
    const tailA = await waitForStream();
    expect(tailA.kind).toBe('tail');

    // Opening Beta attaches a second tail. Concurrent background streams are
    // intended (see the two draining suites above), so Alpha's must survive.
    await openByTitle(user, 'Beta task');
    const tailB = await waitForStream(tailA);
    expect(tailB.kind).toBe('tail');
    expect(tailA.abort).not.toHaveBeenCalled();

    // Back on Alpha, which keeps its own tail although Beta now holds the
    // shared slot: a second tail would abort it and replay the turn from 0.
    await openByTitle(user, 'Alpha task');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(streams).toHaveLength(2);
    expect(tailA.abort).not.toHaveBeenCalled();

    // Stopping conv-a tears down that tail and leaves the other conversation streaming.
    await emitOn(tailA, { type: 'response.output_text.delta', delta: 'working' });
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
    await waitFor(() => expect(tailA.abort).toHaveBeenCalled());
    expect(tailB.abort).not.toHaveBeenCalled();
  });

  it('leaves a running conversation attached when the opened one is idle', async () => {
    const user = userEvent.setup();
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-a' }));
    render(<App />);

    await openByTitle(user, 'Alpha task');
    const tailA = await waitForStream();
    expect(tailA.kind).toBe('tail');

    // Beta has no producer, so opening it must not reach any teardown: the
    // common navigation must never touch the conversation that is running.
    await openByTitle(user, 'Beta task');
    await waitFor(() => expect(spies.fetchInFlightStatus).toHaveBeenCalledWith('conv-b'));
    expect(tailA.abort).not.toHaveBeenCalled();
  });
});

describe('Stop with a scratchpad cell open', () => {
  it('cancels the cell of a conversation started from home', async () => {
    const user = userEvent.setup();
    // Open a task first so HomeView mounts with its composer (see the
    // new-session suite above for why).
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    const composer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta) throw new Error('composer not mounted');
      return ta;
    });
    cancelScratchpad.mockClear();

    await send(user, composer, 'start something');
    const handle = await waitFor(() => {
      const h = streams.find((x) => x.kind === 'new');
      if (!h) throw new Error('new-session stream not started');
      return h;
    });

    // The agent opens a cell, so Stop has to cancel it: cancelling the turn
    // alone leaves the cell executing on the server.
    await emitOn(handle, {
      type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'tc1',
    });
    await emitOn(handle, {
      type: 'response.in_progress',
      thought_role: 'thought.scratchpad.end',
      tool_use_id: 'tc1',
      content: JSON.stringify({ name: 'pad-1', one_line_description: 'run', code: 'x=1' }),
    });

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(cancelScratchpad).toHaveBeenCalledWith('pad-1'));
  });
});

describe('Stop after coming back to a conversation with a cell open', () => {
  it('still cancels the cell the conversation opened before the user left', async () => {
    const user = userEvent.setup();
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: true }));
    render(<App />);

    await openByTitle(user, 'Alpha task');
    const tailA = await waitForStream();
    cancelScratchpad.mockClear();

    // Alpha opens a cell, then the user leaves and comes back.
    await emitOn(tailA, {
      type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'tc1',
    });
    await emitOn(tailA, {
      type: 'response.in_progress',
      thought_role: 'thought.scratchpad.end',
      tool_use_id: 'tc1',
      content: JSON.stringify({ name: 'pad-1', one_line_description: 'run', code: 'x=1' }),
    });
    await openByTitle(user, 'Beta task');
    await waitForStream(tailA);
    await openByTitle(user, 'Alpha task');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(streams).toHaveLength(2);

    // Alpha's record is what remembers the cell. Stop must still cancel it
    // rather than leave it executing.
    await emitOn(tailA, { type: 'response.output_text.delta', delta: 'working' });
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(cancelScratchpad).toHaveBeenCalledWith('pad-1'));
  });
});

/* Opening a conversation re-attaches only when nothing streams for it here.
   Which conversation holds the shared slot must not matter: a second stream
   on the same conversation aborts the one already running. */
describe('opening a conversation that already streams here', () => {
  afterEach(() => {
    uploadAttachments.mockReset();
    uploadAttachments.mockResolvedValue([]);
  });

  it('leaves its tail alone while a task started from Home holds the slot', async () => {
    const user = userEvent.setup();
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-b' }));
    render(<App />);
    await openByTitle(user, 'Beta task');
    const tailB = await waitForStream();
    expect(tailB.kind).toBe('tail');

    await startFromHome(user, GAMMA, 'conv-home-g');
    const streamCount = streams.length;
    await openByTitle(user, 'Beta task');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

    expect(streams).toHaveLength(streamCount);
    expect(tailB.abort).not.toHaveBeenCalled();
  });

  it('leaves its send alone while a task started from Home holds the slot', async () => {
    const user = userEvent.setup();
    render(<App />);
    const composer = await openByTitle(user, 'Beta task');
    await send(user, composer, 'beta turn');
    const replyB = await waitForStream();
    expect(replyB.kind).toBe('reply');
    await emitOn(replyB, { type: 'response.created', conversation_id: 'conv-b' });

    await startFromHome(user, GAMMA, 'conv-home-g');
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-b' }));
    const streamCount = streams.length;
    await openByTitle(user, 'Beta task');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

    expect(streams).toHaveLength(streamCount);
    expect(replyB.abort).not.toHaveBeenCalled();
  });

  it('leaves a send that is still uploading its files alone', async () => {
    const user = userEvent.setup();
    let finishUpload;
    uploadAttachments.mockImplementationOnce(() => new Promise((resolve) => {
      finishUpload = () => resolve([{ id: 'att-1', name: 'notes.txt' }]);
    }));
    render(<App />);
    const composer = await openByTitle(user, 'Beta task');
    await attach(user, 'notes.txt');
    await send(user, composer, 'beta turn');
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalled());

    // The send holds the slot but has no stream yet when Beta is reopened.
    await openByTitle(user, 'Alpha task');
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-b' }));
    await openByTitle(user, 'Beta task');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(streams).toHaveLength(0);

    await act(async () => { finishUpload(); await Promise.resolve(); });
    const replyB = await waitForStream();
    expect(replyB.kind).toBe('reply');
    expect(streams).toHaveLength(1);
    expect(replyB.abort).not.toHaveBeenCalled();
  });

  it('leaves a send that started while its in-flight check was out alone', async () => {
    const user = userEvent.setup();
    let answerProbe = null;
    spies.fetchInFlightStatus.mockImplementation((cid) => (cid === 'conv-b'
      ? new Promise((resolve) => { answerProbe = resolve; })
      : Promise.resolve({ in_flight: false })));
    render(<App />);
    const composer = await openByTitle(user, 'Beta task');
    await waitFor(() => expect(answerProbe).not.toBeNull());

    await send(user, composer, 'beta turn');
    const replyB = await waitForStream();
    expect(replyB.kind).toBe('reply');
    // The check answers for the turn the send just started.
    await act(async () => { answerProbe({ in_flight: true }); await Promise.resolve(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

    expect(streams).toHaveLength(1);
    expect(replyB.abort).not.toHaveBeenCalled();
  });

  it('re-attaches once its own stream has ended, while another holds the slot', async () => {
    const user = userEvent.setup();
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: true }));
    render(<App />);
    await openByTitle(user, 'Beta task');
    const tailB = await waitForStream();
    await openByTitle(user, 'Alpha task');
    const tailA = await waitForStream(tailB);

    await act(async () => { tailB.opts.onDone(); await Promise.resolve(); });
    await openByTitle(user, 'Beta task');
    const tailB2 = await waitForStream(tailA);

    expect(tailB2.kind).toBe('tail');
    expect(tailA.abort).not.toHaveBeenCalled();
  });
});

describe('a stream that ends while silenced by a Stop elsewhere', () => {
  it('still drops its registry record', async () => {
    const user = userEvent.setup();
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: true }));
    render(<App />);

    await openByTitle(user, 'Alpha task');
    const tailA = await waitForStream();
    await openByTitle(user, 'Beta task');
    const tailB = await waitForStream(tailA);

    // Stop on Beta bumps the shared generation, which silences Alpha's tail.
    await emitOn(tailB, { type: 'response.output_text.delta', delta: 'working' });
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-b'));

    // Alpha's turn then finishes. The record has to go even though the rest of
    // the terminal is skipped, or the registry keeps claiming a dead stream.
    await act(async () => { tailA.opts.onDone('conv-a'); await Promise.resolve(); });

    // Proof it went: re-attaching finds nothing to replace, so the finished
    // tail is never aborted on its way out.
    await openByTitle(user, 'Alpha task');
    await waitForStream(tailB);
    expect(tailA.abort).not.toHaveBeenCalled();
  });
});

describe('a Stop on one conversation', () => {
  it('does not silence another conversation that is still streaming', async () => {
    const user = userEvent.setup();
    // Only Beta has a producer to re-attach to, so Alpha's stream is its own
    // send and navigating back to it opens no tail to confuse the assertion.
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-b' }));
    const composer = await openTask(user);

    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    expect(alpha.kind).toBe('reply');
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });

    // Stop Beta, whose turn is unrelated to Alpha's.
    await openByTitle(user, 'Beta task');
    const tailB = await waitForStream(alpha);
    await emitOn(tailB, { type: 'response.output_text.delta', delta: 'beta answer' });
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-b'));

    // Alpha's turn then completes. Its terminal has to run: it is what commits
    // the answer, records the turn and releases Alpha's queue.
    classifyFirstResponse.mockClear();
    await act(async () => { alpha.opts.onDone(); await Promise.resolve(); });
    expect(classifyFirstResponse).toHaveBeenCalledWith(
      expect.objectContaining({ completed: expect.any(Boolean) }),
    );
  });
});

/**
 * Alpha streams its own reply, then Beta re-attaches a tail and claims the
 * shared slot. Back on Alpha nothing re-claims it: Alpha's reply is still
 * registered, so its in-flight check is never asked. Resolves with Alpha's
 * transcript on screen.
 */
async function streamAlphaWhileBetaHoldsTheSlot(user) {
  spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-b' }));
  const composer = await openTask(user);
  await send(user, composer, 'alpha turn');
  const alpha = await waitForStream();
  // Deletes go by message id, so the running question needs the one the server assigns.
  await emitOn(alpha, { type: 'response.created', conversation_id: 'conv-a', user_message_id: 'u-alpha' });
  await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });

  await openByTitle(user, 'Beta task');
  const tailB = await waitForStream(alpha);
  await emitOn(tailB, { type: 'response.output_text.delta', delta: 'beta answer' });

  spies.fetchInFlightStatus.mockClear();
  await openByTitle(user, 'Alpha task');
  await screen.findByText('alpha turn');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(spies.fetchInFlightStatus).not.toHaveBeenCalledWith('conv-a');
  return { alpha, tailB };
}

describe('Stop on the conversation on screen', () => {
  it('cancels that conversation, not the one holding the shared slot', async () => {
    const user = userEvent.setup();
    const { alpha, tailB } = await streamAlphaWhileBetaHoldsTheSlot(user);

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
    expect(alpha.abort).toHaveBeenCalled();
    expect(spies.cancelResponse).not.toHaveBeenCalledWith('conv-b');
    expect(tailB.abort).not.toHaveBeenCalled();
  });

  it('leaves the other conversation stoppable from its own chat', async () => {
    const user = userEvent.setup();
    const { tailB } = await streamAlphaWhileBetaHoldsTheSlot(user);

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
    expect(spies.cancelResponse).not.toHaveBeenCalledWith('conv-b');
    expect(tailB.abort).not.toHaveBeenCalled();

    // Beta still holds the shared slot, so reopening it must not re-attach a
    // second tail over the one already running.
    const streamCount = streams.length;
    await openByTitle(user, 'Beta task');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(streams).toHaveLength(streamCount);
    expect(tailB.abort).not.toHaveBeenCalled();

    // Beta's tail is still the one its conversation holds, so its Stop reaches it.
    await emitOn(tailB, { type: 'response.output_text.delta', delta: ' more' });
    spies.cancelResponse.mockClear();
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-b'));
    expect(tailB.abort).toHaveBeenCalled();
  });

  it('leaves Beta holding the slot when Alpha\'s cancelled frame lands before its cancel answers', async () => {
    const user = userEvent.setup();
    const { alpha, tailB } = await streamAlphaWhileBetaHoldsTheSlot(user);
    // cowork-server seals the stopped turn before it answers the cancel, so
    // Alpha's own terminal runs while Stop still waits.
    spies.cancelResponse.mockImplementationOnce(async () => {
      alpha.opts.onDone();
      await Promise.resolve();
      return { status: 'ok', cancelled: true };
    });

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));

    const streamCount = streams.length;
    await openByTitle(user, 'Beta task');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(streams).toHaveLength(streamCount);
    expect(tailB.abort).not.toHaveBeenCalled();
  });

  it('frees the slot when the stopped stream holds it after a sibling finished', async () => {
    const user = userEvent.setup();
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-b' }));
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();

    await openByTitle(user, 'Beta task');
    const tailB = await waitForStream(alpha);
    await emitOn(tailB, { type: 'response.output_text.delta', delta: 'beta answer' });

    // Alpha finishing clears the shared task id but not Beta's controller, so
    // the two shared refs now disagree about who holds the slot.
    await act(async () => { alpha.opts.onDone(); await Promise.resolve(); });

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-b'));

    // A stale controller left in the slot would queue this send forever.
    spies.streamMessage.mockClear();
    const betaComposer = document.querySelector('textarea');
    await send(user, betaComposer, 'next turn');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalled());
  });

  it('does not cancel the cell of the conversation holding the slot', async () => {
    const user = userEvent.setup();
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-b' }));
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });

    await openByTitle(user, 'Beta task');
    const tailB = await waitForStream(alpha);
    await emitOn(tailB, {
      type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: 'tc1',
    });
    await emitOn(tailB, {
      type: 'response.in_progress',
      thought_role: 'thought.scratchpad.end',
      tool_use_id: 'tc1',
      content: JSON.stringify({ name: 'pad-b', one_line_description: 'run', code: 'x=1' }),
    });

    // A synthetic way to drop Alpha's record but keep its placeholder (the
    // server reports a cancel as response.cancelled, not this code), so Stop
    // has no record of its own to take a cell from.
    await act(async () => { alpha.opts.onError('cancelled', { code: 'cancelled' }); await Promise.resolve(); });
    await openByTitle(user, 'Alpha task');
    await screen.findByText('alpha turn');
    cancelScratchpad.mockClear();
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
    // The placeholder is stripped after the pad step, so the check below is not early.
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());
    expect(cancelScratchpad).not.toHaveBeenCalledWith('pad-b');
    expect(tailB.abort).not.toHaveBeenCalled();
  });

  it('stops the stream of a turn deleted while another conversation holds the slot', async () => {
    const user = userEvent.setup();
    const { alpha, tailB } = await streamAlphaWhileBetaHoldsTheSlot(user);
    // The post-delete re-sync reads this file's unavailable session and warns
    // through a bare alert(), which this environment does not define.
    const originalAlert = window.alert;
    window.alert = vi.fn();
    try {
      await user.click(screen.getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('Delete this exchange?')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Delete' }));

      await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
      expect(alpha.abort).toHaveBeenCalled();
      expect(spies.cancelResponse).not.toHaveBeenCalledWith('conv-b');
      expect(tailB.abort).not.toHaveBeenCalled();
      await waitFor(() => expect(deleteConversationTurn).toHaveBeenCalledWith('conv-a', 'u-alpha'));
      expect(spies.cancelResponse.mock.invocationCallOrder[0])
        .toBeLessThan(deleteConversationTurn.mock.invocationCallOrder.at(-1));
    } finally {
      window.alert = originalAlert;
    }
  });

  it('leaves the running indicators of another streaming conversation', async () => {
    const user = userEvent.setup();
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-b' }));
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });

    await openByTitle(user, 'Beta task');
    const tailB = await waitForStream(alpha);
    await emitOn(tailB, { type: 'response.output_text.delta', delta: 'beta answer' });
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-b'));

    // Alpha emits nothing after the Stop, so its placeholder is the only thing
    // that can keep its Stop button up: Beta's Stop must not have stripped it.
    await openByTitle(user, 'Alpha task');
    await screen.findByText('alpha turn');
    expect(await screen.findByRole('button', { name: /stop/i })).toBeTruthy();
    expect(alpha.abort).not.toHaveBeenCalled();
  });
});

describe('a stream that ends while another conversation holds the shared slot', () => {
  it.each([
    ['finishes', (alpha) => alpha.opts.onDone()],
    ['fails', (alpha) => alpha.opts.onError('boom', { code: 'anton_error' })],
  ])('leaves that conversation\'s claim when it %s, so reopening it attaches no second stream', async (_how, end) => {
    const user = userEvent.setup();
    const { alpha, tailB } = await streamAlphaWhileBetaHoldsTheSlot(user);

    await act(async () => { end(alpha); await new Promise((resolve) => setTimeout(resolve, 20)); });

    const streamCount = streams.length;
    await openByTitle(user, 'Beta task');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(streams).toHaveLength(streamCount);
    expect(tailB.abort).not.toHaveBeenCalled();
  });
});

const BETA = 'beta from home';
const GAMMA = 'gamma from home';
const ECHO = 'echo from home';

/** The sidebar row for `title`. A task started from Home is titled with its
 *  own text, which its user bubble repeats, so the lookup stays in the sidebar. */
function sidebarRow(title) {
  return within(document.querySelector('aside')).findByRole('button', { name: title });
}

/** Whether the sidebar marks `title` as running. */
async function showsActive(title) {
  return within(await sidebarRow(title)).queryByLabelText('Active') !== null;
}

/** Opens a conversation from its sidebar row and resolves with its composer. */
async function openFromSidebar(user, title) {
  await user.click(await sidebarRow(title));
  return waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
}

/** Opens a scratchpad cell named `name` on `handle`'s turn. */
async function openPad(handle, name) {
  await emitOn(handle, {
    type: 'response.in_progress', thought_role: 'thought.scratchpad.start', tool_use_id: `tc-${name}`,
  });
  await emitOn(handle, {
    type: 'response.in_progress',
    thought_role: 'thought.scratchpad.end',
    tool_use_id: `tc-${name}`,
    content: JSON.stringify({ name, one_line_description: 'run', code: 'x=1' }),
  });
}

/**
 * Starts a task from Home with `text`, adopts the server id `sid` so no two
 * Home tasks share a `tmp-` id, and streams the first words of its answer.
 * The new task takes the shared slot and is left on screen.
 */
async function startFromHome(user, text, sid) {
  await user.click(screen.getByRole('button', { name: /new task/i }));
  const homeComposer = await waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
  const before = new Set(streams);
  await send(user, homeComposer, text);
  const handle = await waitFor(() => {
    const h = streams.find((x) => x.kind === 'new' && !before.has(x));
    if (!h) throw new Error('new-session stream not started');
    return h;
  });
  await emitOn(handle, { type: 'response.created', conversation_id: sid });
  await emitOn(handle, { type: 'response.output_text.delta', delta: `${text} answer` });
  return handle;
}

/** Alpha streams its own reply with a cell open, then Beta starts from Home
 *  with a cell of its own and takes the shared slot. */
async function startAlphaThenBetaFromHome(user) {
  const composer = await openTask(user);
  await send(user, composer, 'alpha turn');
  const alpha = await waitForStream();
  // Deletes go by message id, so the running question needs the one the server assigns.
  await emitOn(alpha, { type: 'response.created', conversation_id: 'conv-a', user_message_id: 'u-alpha' });
  await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });
  await openPad(alpha, 'pad-a');

  const beta = await startFromHome(user, BETA, 'conv-home-b');
  await openPad(beta, 'pad-b');
  return { alpha, beta };
}

// The real fetchInFlightStatus answers "not in flight" for any failure.
const probeFailed = () => ({ in_flight: false });
const probeRunning = () => ({ in_flight: true });

/** Goes back to Alpha and resolves once Alpha shows `line`. With `alphaProbe`
 *  (Alpha has no stream here) it answers Alpha's in-flight check, which must be
 *  asked. Without it Alpha still streams here, so the check must not be asked,
 *  even though it would answer running. */
async function returnToAlpha(user, alphaProbe = null, line = 'alpha turn') {
  spies.fetchInFlightStatus.mockClear();
  spies.fetchInFlightStatus.mockImplementation(async (cid) => (
    cid === 'conv-a' ? (alphaProbe ?? probeRunning)() : { in_flight: false }
  ));
  await openByTitle(user, 'Alpha task');
  await screen.findByText(line);
  if (alphaProbe) {
    await waitFor(() => expect(spies.fetchInFlightStatus).toHaveBeenCalledWith('conv-a'));
    return;
  }
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  expect(spies.fetchInFlightStatus).not.toHaveBeenCalledWith('conv-a');
}

/** A run the server lists as running that this window never streamed, such
 *  as a scheduled task: Alpha's transcript holds only the prompt. */
function listAlphaAsServerRun() {
  fetchInFlightList.mockImplementation(async () => [{ conversation_id: 'conv-a' }]);
  spies.fetchSessionResult.mockImplementation(async (cid) => (cid === 'conv-a'
    ? {
        status: 'ok',
        task: {
          id: 'conv-a',
          title: 'Alpha task',
          messages: [{ id: 'u-scheduled', role: 'user', content: 'scheduled prompt' }],
          status: 'idle',
          projectName: 'general',
        },
      }
    : { status: 'unavailable', code: 0 }));
}

/** Confirms the "Delete this exchange?" dialog for the only deletable turn on screen. */
async function deleteTheRunningTurn(user) {
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  expect(await screen.findByText('Delete this exchange?')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(deleteConversationTurn).toHaveBeenCalled());
}

describe('Stop in one task while a task started from Home runs', () => {
  const originalAlert = window.alert;

  beforeEach(() => {
    cancelScratchpad.mockClear();
    deleteConversationTurn.mockClear();
    // The post-delete re-sync reads this file's unavailable session and warns
    // through a bare alert(), which this environment does not define.
    window.alert = vi.fn();
  });
  afterEach(() => {
    window.alert = originalAlert;
    fetchInFlightList.mockImplementation(async () => []);
  });

  it('cancels only Alpha and Alpha\'s cell, with no second stream for Alpha', async () => {
    const user = userEvent.setup();
    const { alpha, beta } = await startAlphaThenBetaFromHome(user);
    await returnToAlpha(user);
    expect(streams.some((x) => x.kind === 'tail')).toBe(false);
    expect(alpha.abort).not.toHaveBeenCalled();

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(cancelScratchpad.mock.calls).toEqual([['pad-a']]);
    expect(alpha.abort).toHaveBeenCalled();
    expect(beta.abort).not.toHaveBeenCalled();
    expect(await showsActive(BETA)).toBe(true);
  });

  it('leaves Beta\'s running dot and question card in place', async () => {
    const user = userEvent.setup();
    const { beta } = await startAlphaThenBetaFromHome(user);
    await emitOn(beta, ASK_EVENT);
    // Alpha's own reply is the target, so only the clean-up after the cancel
    // can touch Beta here.
    await returnToAlpha(user);

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledWith('conv-a'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());
    expect(await showsActive(BETA)).toBe(true);

    await openFromSidebar(user, BETA);
    await user.click(await screen.findByRole('button', { name: /postgres/i }));
    expect(spies.submitAnswer).toHaveBeenCalledWith('conv-home-b', 'ask:1', expect.anything());
    expect(beta.abort).not.toHaveBeenCalled();
  });

  it('cancels Alpha, not the newest running task, after a third task\'s turn ends', async () => {
    const user = userEvent.setup();
    const { beta } = await startAlphaThenBetaFromHome(user);
    const gamma = await startFromHome(user, GAMMA, 'conv-home-c');
    // Beta finishing leaves Gamma holding the shared slot.
    await act(async () => { beta.opts.onDone('conv-home-b'); await Promise.resolve(); });
    await returnToAlpha(user);

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(gamma.abort).not.toHaveBeenCalled();
    expect(await showsActive(GAMMA)).toBe(true);
  });

  it('cancels Alpha, not Beta, after a third task is stopped', async () => {
    const user = userEvent.setup();
    const { beta } = await startAlphaThenBetaFromHome(user);
    const gamma = await startFromHome(user, GAMMA, 'conv-home-c');
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(gamma.abort).toHaveBeenCalled());
    await returnToAlpha(user);

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-home-c'], ['conv-a']]);
    expect(cancelScratchpad.mock.calls).toEqual([['pad-a']]);
    expect(beta.abort).not.toHaveBeenCalled();
    expect(await showsActive(BETA)).toBe(true);
  });

  it('cancels only a server-listed run that has no stream in this window', async () => {
    const user = userEvent.setup();
    listAlphaAsServerRun();
    await openTask(user);
    const beta = await startFromHome(user, BETA, 'conv-home-b');
    await openPad(beta, 'pad-b');
    await returnToAlpha(user, probeFailed, 'scheduled prompt');

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(cancelScratchpad).not.toHaveBeenCalled();
    expect(beta.abort).not.toHaveBeenCalled();
    expect(await showsActive(BETA)).toBe(true);

    // With no record of its own, Stop leaves Beta's controller in the slot, so
    // reopening Beta finds it there and attaches no second stream.
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-home-b' }));
    const streamCount = streams.length;
    await openFromSidebar(user, BETA);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(streams).toHaveLength(streamCount);
    expect(beta.abort).not.toHaveBeenCalled();
  });

  it('never cancels a cell Alpha did not open, even while Alpha holds the slot', async () => {
    const user = userEvent.setup();
    listAlphaAsServerRun();
    await openTask(user);
    const beta = await startFromHome(user, BETA, 'conv-home-b');
    const gamma = await startFromHome(user, GAMMA, 'conv-home-c');
    // Gamma finishing frees the shared slot while Beta keeps running.
    await act(async () => { gamma.opts.onDone('conv-home-c'); await Promise.resolve(); });
    await openPad(beta, 'pad-b');

    // A file sent into the server-listed run reserves the slot for Alpha and
    // waits on its upload, so Alpha holds the slot with no stream of its own.
    let releaseUpload;
    uploadAttachments.mockImplementationOnce(
      () => new Promise((resolve) => { releaseUpload = () => resolve([]); }),
    );
    await returnToAlpha(user, probeFailed, 'scheduled prompt');
    await attach(user, 'alpha-notes.txt');
    await send(user, document.querySelector('textarea'), 'with a file');
    await waitFor(() => expect(uploadAttachments).toHaveBeenCalled());

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(cancelScratchpad).not.toHaveBeenCalled();
    expect(beta.abort).not.toHaveBeenCalled();

    // The message was sent before Stop and is not part of the stopped run, so
    // it still goes out once its upload finishes.
    await act(async () => { releaseUpload(); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(1));
    expect(spies.streamMessage.mock.calls[0].slice(0, 2)).toEqual(['conv-a', 'with a file']);
  });

  it('holds a running task\'s queued follow-ups until that task\'s turn ends, in order', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });
    await send(user, composer, 'alpha follow-up');
    await send(user, composer, 'alpha second follow-up');
    expect(await screen.findAllByLabelText('Remove from queue')).toHaveLength(2);

    const echo = await startFromHome(user, ECHO, 'conv-home-e');
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(echo.abort).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

    expect(spies.streamMessage).toHaveBeenCalledTimes(1);
    expect(alpha.abort).not.toHaveBeenCalled();

    await act(async () => { alpha.opts.onDone(); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][0]).toBe('conv-a');
    expect(spies.streamMessage.mock.calls[1][1]).toBe('alpha follow-up');
  });

  it('queues a message typed into a running task after another task\'s Stop freed the slot', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });

    const echo = await startFromHome(user, ECHO, 'conv-home-e');
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(echo.abort).toHaveBeenCalled());

    const alphaComposer = await openByTitle(user, 'Alpha task');
    await send(user, alphaComposer, 'typed while running');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);
    expect(alpha.abort).not.toHaveBeenCalled();
  });

  it('cancels Alpha before deleting Alpha\'s running turn', async () => {
    const user = userEvent.setup();
    const { alpha, beta } = await startAlphaThenBetaFromHome(user);
    await returnToAlpha(user);

    await deleteTheRunningTurn(user);

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(cancelScratchpad.mock.calls).toEqual([['pad-a']]);
    expect(deleteConversationTurn.mock.calls[0][0]).toBe('conv-a');
    expect(spies.cancelResponse.mock.invocationCallOrder[0])
      .toBeLessThan(deleteConversationTurn.mock.invocationCallOrder[0]);
    expect(cancelScratchpad.mock.invocationCallOrder[0])
      .toBeLessThan(deleteConversationTurn.mock.invocationCallOrder[0]);
    expect(alpha.abort).toHaveBeenCalled();
    expect(beta.abort).not.toHaveBeenCalled();
    expect(await showsActive(BETA)).toBe(true);
  });

  it('cancels a server-listed run before deleting its running turn', async () => {
    const user = userEvent.setup();
    listAlphaAsServerRun();
    await openTask(user);
    const beta = await startFromHome(user, BETA, 'conv-home-b');
    await returnToAlpha(user, probeFailed, 'scheduled prompt');

    await deleteTheRunningTurn(user);

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(deleteConversationTurn.mock.calls[0][0]).toBe('conv-a');
    expect(spies.cancelResponse.mock.invocationCallOrder[0])
      .toBeLessThan(deleteConversationTurn.mock.invocationCallOrder[0]);
    expect(beta.abort).not.toHaveBeenCalled();
  });

  it.each([
    ['fails', { status: 'error', conversation_id: 'conv-a' }, [['conv-a'], ['conv-a']]],
    ['succeeds', { status: 'ok', cancelled: true }, [['conv-a']]],
  ])('tears Alpha down before deleting its turn when a Stop on Alpha is still waiting and then %s', async (_how, answer, cancels) => {
    const user = userEvent.setup();
    const { alpha, beta } = await startAlphaThenBetaFromHome(user);
    await returnToAlpha(user);
    let answerCancel;
    spies.cancelResponse.mockImplementationOnce(() => new Promise((resolve) => { answerCancel = resolve; }));
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Delete this exchange?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    // The delete waits for the Stop in progress before it sends anything.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(deleteConversationTurn).not.toHaveBeenCalled();

    await act(async () => { answerCancel(answer); await Promise.resolve(); });
    await waitFor(() => expect(deleteConversationTurn).toHaveBeenCalled());

    expect(spies.cancelResponse.mock.calls).toEqual(cancels);
    expect(alpha.abort).toHaveBeenCalled();
    expect(alpha.abort.mock.invocationCallOrder[0])
      .toBeLessThan(deleteConversationTurn.mock.invocationCallOrder[0]);
    expect(beta.abort).not.toHaveBeenCalled();
  });

  it('deletes Alpha\'s turn only after a Stop on Alpha has finished its history reload', async () => {
    const user = userEvent.setup();
    const { alpha } = await startAlphaThenBetaFromHome(user);
    await returnToAlpha(user);
    let answerCancel;
    spies.cancelResponse.mockImplementationOnce(() => new Promise((resolve) => { answerCancel = resolve; }));
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Delete this exchange?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    // Hold the Stop's history reload. It read the conversation before the
    // delete, so landing after the delete's resync would restore the exchange.
    let answerReload;
    spies.fetchSession.mockImplementationOnce(() => new Promise((resolve) => { answerReload = resolve; }));
    await act(async () => { answerCancel({ status: 'ok', cancelled: true }); await Promise.resolve(); });
    await waitFor(() => expect(answerReload).toBeDefined());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(alpha.abort).toHaveBeenCalled();
    expect(deleteConversationTurn).not.toHaveBeenCalled();

    await act(async () => { answerReload({ messages: [] }); await Promise.resolve(); });
    await waitFor(() => expect(deleteConversationTurn).toHaveBeenCalled());
    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
  });

  it('holds a message sent during a delete of Alpha\'s turn until the delete is done', async () => {
    const user = userEvent.setup();
    const { beta } = await startAlphaThenBetaFromHome(user);
    // Beta finishing frees the shared slot, so only the delete can hold the message.
    await act(async () => { beta.opts.onDone('conv-home-b'); await Promise.resolve(); });
    await returnToAlpha(user);
    let answerCancel;
    spies.cancelResponse.mockImplementationOnce(() => new Promise((resolve) => { answerCancel = resolve; }));
    let answerDelete;
    deleteConversationTurn.mockImplementationOnce(() => new Promise((resolve) => { answerDelete = resolve; }));

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Delete this exchange?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledTimes(1));
    await send(user, document.querySelector('textarea'), 'typed during delete');

    await act(async () => { answerCancel({ status: 'ok', cancelled: true }); await Promise.resolve(); });
    await waitFor(() => expect(deleteConversationTurn).toHaveBeenCalled());
    // The Stop is over, but the DELETE is still out: a message sent now waits too.
    await send(user, document.querySelector('textarea'), 'typed while deleting');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);

    await act(async () => { answerDelete({}); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1].slice(0, 2)).toEqual(['conv-a', 'typed during delete']);
  });

  it('cancels Alpha\'s cell when Alpha\'s cancelled frame lands before its cancel answers', async () => {
    const user = userEvent.setup();
    const { alpha, beta } = await startAlphaThenBetaFromHome(user);
    await returnToAlpha(user);
    // Alpha's own terminal drops its stream record, and the cell with it,
    // while Stop still waits on the cancel.
    spies.cancelResponse.mockImplementationOnce(async () => {
      alpha.opts.onDone();
      await Promise.resolve();
      return { status: 'ok', cancelled: true };
    });

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(cancelScratchpad).toHaveBeenCalled());

    expect(cancelScratchpad.mock.calls).toEqual([['pad-a']]);
    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(beta.abort).not.toHaveBeenCalled();
    expect(await showsActive(BETA)).toBe(true);
  });

  it('sends one cancel when Stop is clicked twice before the cancel answers', async () => {
    const user = userEvent.setup();
    const { alpha, beta } = await startAlphaThenBetaFromHome(user);
    await returnToAlpha(user);
    let answerCancel;
    spies.cancelResponse.mockImplementationOnce(() => new Promise((resolve) => { answerCancel = resolve; }));

    const stop = await screen.findByRole('button', { name: /stop/i });
    await user.click(stop);
    expect(screen.getByRole('button', { name: /stop/i })).toBe(stop);
    await user.click(stop);
    await act(async () => { answerCancel({ status: 'ok', cancelled: true }); await Promise.resolve(); });
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(alpha.abort).toHaveBeenCalled();
    expect(beta.abort).not.toHaveBeenCalled();
  });

  it('keeps Alpha running and names no other task when Alpha\'s cancel fails', async () => {
    const user = userEvent.setup();
    const { alpha, beta } = await startAlphaThenBetaFromHome(user);
    await returnToAlpha(user);
    spies.cancelResponse.mockResolvedValueOnce({ status: 'error', conversation_id: 'conv-a' });

    await user.click(await screen.findByRole('button', { name: /stop/i }));

    expect(await screen.findByText(/may still be running/i)).toBeInTheDocument();
    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(await screen.findByRole('button', { name: /stop/i })).toBeTruthy();
    expect(alpha.abort).not.toHaveBeenCalled();
    expect(cancelScratchpad).not.toHaveBeenCalled();
    expect(beta.abort).not.toHaveBeenCalled();
    expect(await showsActive(BETA)).toBe(true);
  });
});

describe('Stop racing its own turn\'s end', () => {
  it('frees a slot Alpha held with a controller no stream owns', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });
    // A synthetic way to drop Alpha's record but keep Alpha holding the slot
    // with its live row up: the server reports a cancel as response.cancelled,
    // not this code. Stop is the only thing left that can free the slot.
    await act(async () => { alpha.opts.onError('cancelled', { code: 'cancelled' }); await Promise.resolve(); });

    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /stop/i })).toBeNull());
    expect(alpha.abort).toHaveBeenCalled();

    await send(user, document.querySelector('textarea'), 'alpha again');
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][0]).toBe('conv-a');
  });

  it('drops the stopped task\'s own follow-up when its cancelled frame lands first', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });
    await send(user, composer, 'alpha follow-up');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();

    // cowork-server seals the stopped turn before it answers the cancel, so the
    // stream's response.cancelled (an onDone) can run while Stop still waits.
    spies.cancelResponse.mockImplementationOnce(async () => {
      alpha.opts.onDone();
      await Promise.resolve();
      return { status: 'ok', cancelled: true };
    });
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(screen.queryByLabelText('Remove from queue')).toBeNull());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

    expect(spies.cancelResponse.mock.calls).toEqual([['conv-a']]);
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);
  });

  it('sends a message sent during Alpha\'s Stop once Alpha has stopped, and drops the one queued before', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });
    await send(user, composer, 'queued before stop');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();

    // Alpha's cancelled frame lands first and frees its record and the slot.
    let answerCancel;
    spies.cancelResponse.mockImplementationOnce(() => {
      alpha.opts.onDone();
      return new Promise((resolve) => { answerCancel = resolve; });
    });
    await user.click(await screen.findByRole('button', { name: /stop/i }));
    await waitFor(() => expect(spies.cancelResponse).toHaveBeenCalledTimes(1));
    await send(user, document.querySelector('textarea'), 'typed while stopping');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);

    // Hold Stop's history reload: the message waits for it, or the reload
    // would replace the new turn's rows with the server's copy.
    let answerReload;
    spies.fetchSession.mockImplementationOnce(() => new Promise((resolve) => { answerReload = resolve; }));
    await act(async () => { answerCancel({ status: 'ok', cancelled: true }); await Promise.resolve(); });
    await waitFor(() => expect(answerReload).toBeDefined());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);

    await act(async () => { answerReload({ messages: [] }); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1].slice(0, 2)).toEqual(['conv-a', 'typed while stopping']);
    const reply = streams[streams.length - 1];
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(reply.abort).not.toHaveBeenCalled();
    expect(spies.streamMessage).toHaveBeenCalledTimes(2);
    expect(screen.getByText('typed while stopping')).toBeInTheDocument();
  });

  it('sends Alpha\'s queued follow-up when Alpha\'s cancelled frame lands and its cancel then fails', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'alpha turn');
    const alpha = await waitForStream();
    await emitOn(alpha, { type: 'response.output_text.delta', delta: 'alpha answer' });
    await send(user, composer, 'alpha follow-up');
    expect(await screen.findByLabelText('Remove from queue')).toBeInTheDocument();

    spies.cancelResponse.mockImplementationOnce(async () => {
      alpha.opts.onDone();
      await Promise.resolve();
      return { status: 'error', conversation_id: 'conv-a' };
    });
    await user.click(await screen.findByRole('button', { name: /stop/i }));

    expect(await screen.findByText(/may still be running/i)).toBeInTheDocument();
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1].slice(0, 2)).toEqual(['conv-a', 'alpha follow-up']);
  });
});

/* A scheduled run the poll lists as running gets a "Running task…" placeholder
   when it is opened. If the run ends before the reconnect probe asks, no stream
   attaches to clear it, so the refetch that brings the answer must drop it. */
describe('a server-listed run that finishes before this window attaches to it', () => {
  afterEach(() => fetchInFlightList.mockImplementation(async () => []));

  it('drops the "Running task…" placeholder when the poll reports the run finished', async () => {
    const user = userEvent.setup();
    listAlphaAsServerRun();
    render(<App />);
    await waitFor(() => expect(fetchInFlightList).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });

    await openByTitle(user, 'Alpha task');
    expect(await screen.findByText(/Running task/)).toBeInTheDocument();

    spies.fetchSession.mockImplementation(async () => ({
      messages: [
        { id: 'u-scheduled', role: 'user', content: 'scheduled prompt' },
        { id: 'a-scheduled', role: 'assistant', content: 'The scheduled answer' },
      ],
    }));
    fetchInFlightList.mockImplementation(async () => []);
    await act(async () => { window.dispatchEvent(new Event('focus')); });

    expect(await screen.findByText('The scheduled answer')).toBeInTheDocument();
    expect(screen.queryByText(/Running task/)).toBeNull();
  });
});

/* The reopen's load can resolve after the attached stream finished, carrying a
   page read before the answer was saved. It must not bring the placeholder back. */
describe('a server-listed run whose messages load after its stream finished', () => {
  afterEach(() => fetchInFlightList.mockImplementation(async () => []));

  it('keeps the "Running task…" placeholder away', async () => {
    const user = userEvent.setup();
    listAlphaAsServerRun();
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-a' }));
    render(<App />);
    await waitFor(() => expect(fetchInFlightList).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });

    await openByTitle(user, 'Alpha task');
    expect(await screen.findByText(/Running task/)).toBeInTheDocument();
    const tail = await waitForStream();
    expect(tail.kind).toBe('tail');

    // Leave and come back with the reopen's load held, so it resolves only
    // after the stream has finished and carries the page read before the
    // answer was saved.
    await openByTitle(user, 'Beta task');
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const stalePage = spies.fetchSessionResult.getMockImplementation();
    spies.fetchSessionResult.mockImplementation((cid) => (cid === 'conv-a' ? held : stalePage(cid)));
    await user.click(await screen.findByText('Alpha task'));
    await waitFor(() => expect(spies.fetchSessionResult.mock.lastCall?.[0]).toBe('conv-a'));

    await emitOn(tail, { type: 'response.created', conversation_id: 'conv-a', user_message_id: 'u-scheduled' });
    await emitOn(tail, { type: 'response.output_text.delta', delta: 'The scheduled answer' });
    await emitOn(tail, { type: 'response.completed', assistant_message_id: 'a-scheduled' });
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: false }));
    await act(async () => { tail.opts.onDone(); });
    expect(await screen.findByText('The scheduled answer')).toBeInTheDocument();

    await act(async () => { release(await stalePage('conv-a')); });

    expect(await screen.findByText('The scheduled answer')).toBeInTheDocument();
    expect(screen.queryByText(/Running task/)).toBeNull();
  });
});

/* "Run now" answers with the run's conversation before the server starts the
   run, so the probe the open makes finds nothing to attach to. The window must
   keep asking until the run starts, or the answer never shows until the
   conversation is opened again. */
describe('"Run now" before the server has started the run', () => {
  afterEach(() => {
    fetchSchedules.mockImplementation(async () => []);
    runScheduleNow.mockImplementation(async () => ({}));
  });

  /** Opens the Scheduled page and presses Run on its one schedule, whose run is conv-run. */
  async function runNow(user) {
    fetchSchedules.mockImplementation(async () => ({
      schedules: [{
        id: 'sched-1', title: 'Morning digest', prompt: 'Summarize my inbox',
        enabled: true, cadence: 'daily', nextRunAt: '2099-01-01T09:00:00Z',
      }],
    }));
    runScheduleNow.mockImplementation(async () => ({ conversation_id: 'conv-run' }));
    spies.fetchSessionResult.mockImplementation(async (cid) => (cid === 'conv-run'
      ? { status: 'ok', task: { id: 'conv-run', title: 'Morning digest', status: 'idle', projectName: 'general', messages: [] } }
      : { status: 'unavailable', code: 0 }));
    render(<App />);
    await user.click((await screen.findAllByText('Scheduled Tasks'))[0]);
    await user.click(await screen.findByRole('button', { name: /^Run$/ }));
    await waitFor(() => expect(spies.fetchInFlightStatus).toHaveBeenCalledWith('conv-run'));
  }

  it('skips the list refresh when the run ends after unmount', async () => {
    await runNow(userEvent.setup());
    let resolveStatus;
    spies.fetchInFlightStatus.mockImplementationOnce(() => new Promise((resolve) => { resolveStatus = resolve; }));
    await waitFor(() => expect(resolveStatus).toBeTypeOf('function'), { timeout: 4000 });

    cleanup();
    fetchInFlightList.mockClear();
    await act(async () => { resolveStatus({ in_flight: false, has_buffer: true }); });
    expect(fetchInFlightList).not.toHaveBeenCalled();
  });

  it('loads the answer of a run that started and ended between asks', async () => {
    const user = userEvent.setup();
    await runNow(user);
    expect(await screen.findByText(/Running task/)).toBeInTheDocument();

    // The next ask finds the run already over: no producer, but its buffer.
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: false, has_buffer: true }));
    spies.fetchSession.mockImplementation(async (cid) => ({
      messages: cid === 'conv-run' ? [
        { id: 'u-run', role: 'user', content: 'Summarize my inbox' },
        { id: 'a-run', role: 'assistant', content: 'Nothing urgent today' },
      ] : [],
    }));

    // Well inside the 30-second start grace, which would otherwise hide it.
    expect(await screen.findByText('Nothing urgent today', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByText(/Running task/)).toBeNull();
    expect(streams.some((s) => s.kind === 'tail')).toBe(false);
  });

  it('attaches to the run once the server starts it', async () => {
    const user = userEvent.setup();
    let started = false;
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: started && cid === 'conv-run' }));

    // The open's own probe comes before the server has started the run.
    await runNow(user);
    expect(streams.some((s) => s.kind === 'tail')).toBe(false);

    started = true;
    const tail = await waitFor(() => {
      const handle = streams.find((s) => s.kind === 'tail');
      if (!handle) throw new Error('not attached yet');
      return handle;
    }, { timeout: 4000 });
    await emitOn(tail, { type: 'response.created', conversation_id: 'conv-run', user_message_id: 'u-run' });
    await emitOn(tail, { type: 'response.output_text.delta', delta: 'Three emails need a reply' });
    await emitOn(tail, { type: 'response.completed', assistant_message_id: 'a-run' });
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: false }));
    await act(async () => { tail.opts.onDone(); });

    expect(await screen.findByText('Three emails need a reply')).toBeInTheDocument();
    expect(screen.queryByText(/Running task/)).toBeNull();
  });

  it('loads the answer of a short run that started off screen and ended before a poll listed it', async () => {
    const user = userEvent.setup();
    await runNow(user);
    await openByTitle(user, 'Alpha task');

    // An ask sees the run going while it's off screen, then it ends at once.
    // The in-flight list never names it.
    let sawItRun;
    const sawRunning = new Promise((resolve) => { sawItRun = resolve; });
    spies.fetchInFlightStatus.mockImplementation(async (cid) => {
      if (cid !== 'conv-run') return { in_flight: false };
      sawItRun();
      return { in_flight: true };
    });
    await sawRunning;
    spies.fetchInFlightStatus.mockImplementation(async () => ({ in_flight: false }));
    spies.fetchSession.mockClear();

    // The next five-second poll loads it, well inside the 30-second start grace.
    await waitFor(
      () => expect(spies.fetchSession).toHaveBeenCalledWith('conv-run'),
      { timeout: 7000 },
    );
    expect(streams.some((s) => s.kind === 'tail')).toBe(false);
  }, 15000);
});

/* An answer can quote the strings that mark a provider error, for example
   advice to "configure ANTON_RENDER_CHECK_URL". A turn that finished is an
   answer: it must show, and only a failed turn may become the connect card. */
describe('a finished answer that quotes a provider-error string', () => {
  const ANSWER = 'Ensure production deployments configure ANTON_RENDER_CHECK_URL or an equivalent service.';
  const CARD = 'Connect a provider to start chatting';

  it('shows the answer when a reply in an open chat finishes', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'how do I deploy it?');
    const reply = await waitForStream();
    expect(reply.kind).toBe('reply');
    await emitOn(reply, { type: 'response.output_text.delta', delta: ANSWER });
    classifyFirstResponse.mockClear();
    await act(async () => { reply.opts.onDone(); await Promise.resolve(); });

    expect(await screen.findByText(ANSWER)).toBeInTheDocument();
    expect(screen.queryByText(CARD)).not.toBeInTheDocument();
    expect(classifyFirstResponse).toHaveBeenCalledWith(
      expect.not.objectContaining({ isConfigError: true }),
    );
  });

  it('shows the answer when a new task from Home finishes', async () => {
    const user = userEvent.setup();
    await openTask(user);
    await user.click(screen.getByRole('button', { name: /new task/i }));
    const composer = await waitFor(() => {
      const ta = document.querySelector('textarea');
      if (!ta) throw new Error('composer not mounted');
      return ta;
    });
    await send(user, composer, 'how do I deploy it?');
    const handle = await waitFor(() => {
      const h = streams.find((x) => x.kind === 'new');
      if (!h) throw new Error('new session not started');
      return h;
    });
    await emitOn(handle, { type: 'response.output_text.delta', delta: ANSWER });
    await act(async () => { handle.opts.onDone('conv-new'); await Promise.resolve(); });

    expect(await screen.findByText(ANSWER)).toBeInTheDocument();
    expect(screen.queryByText(CARD)).not.toBeInTheDocument();
  });

  it('shows the answer when a reconnected turn finishes', async () => {
    spies.fetchInFlightStatus.mockImplementation(async (cid) => ({ in_flight: cid === 'conv-a' }));
    const user = userEvent.setup();
    await openTask(user);
    const tail = await waitForStream();
    expect(tail.kind).toBe('tail');
    await emitOn(tail, { type: 'response.output_text.delta', delta: ANSWER });
    await act(async () => { tail.opts.onDone(); await Promise.resolve(); });

    expect(await screen.findByText(ANSWER)).toBeInTheDocument();
    expect(screen.queryByText(CARD)).not.toBeInTheDocument();
  });

  it("saves the finished turn's steps, so a reload restores them", async () => {
    localStorage.removeItem('anton:conv-turns:conv-a');
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'how do I deploy it?');
    const reply = await waitForStream();
    await emitOn(reply, {
      type: 'response.in_progress',
      thought_role: 'thought.tool_call.message',
      tool_use_id: 't1',
      tool_name: 'generate_artifact',
      content: 'Deployment notes',
      at_ms: 10,
    });
    await emitOn(reply, { type: 'response.output_text.delta', delta: ANSWER });
    await emitOn(reply, { type: 'response.completed', assistant_message_id: 'msg-answer', at_ms: 20 });
    await act(async () => { reply.opts.onDone(); await Promise.resolve(); });

    await screen.findByText(ANSWER);
    const saved = JSON.parse(localStorage.getItem('anton:conv-turns:conv-a') || '{}');
    expect(saved['msg-answer']?.steps?.length).toBeGreaterThan(0);
  });

  it('still shows the connect card when a failed turn carries an auth error message', async () => {
    const user = userEvent.setup();
    const composer = await openTask(user);
    await send(user, composer, 'hello');
    const reply = await waitForStream();
    await act(async () => {
      reply.opts.onError('Could not resolve authentication method', { type: 'response.failed' });
      await Promise.resolve();
    });

    expect(await screen.findByText(CARD)).toBeInTheDocument();
  });
});
