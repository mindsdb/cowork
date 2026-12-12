// "Address with agent" from Live Artifacts resumes the chat that made the
// artifact. These drive App's real send path through stubbed views: the
// stubbed ArtifactsView runs the viewer's resolve-then-address sequence, and
// the stubbed ChatView exposes the composer's mutes and the transcript.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { spies, streams, streamStub } = vi.hoisted(() => {
  const streams = [];
  return {
    spies: {
      sessions: [],
      fetchSessionResult: vi.fn(),
      streamMessage: vi.fn(),
      streamNewSession: vi.fn(),
      submitAnswer: vi.fn(async () => ({ status: 'accepted' })),
      repairResults: [],
      renameConversation: vi.fn(async () => ({})),
      fetchConversationTitle: vi.fn(async () => ''),
    },
    streams,
    // Records each stream's handle so a test can finish or fail it.
    streamStub: (spy) => (...args) => {
      spy(...args);
      const handle = { opts: args.at(-1), abort: vi.fn() };
      streams.push(handle);
      return handle;
    },
  };
});

const GMAIL = { engine: 'gmail', name: 'gmail' };
const SLACK = { engine: 'slack', name: 'slack' };

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: vi.fn(async () => ({ status: 'ok', config_ready: true })),
  fetchSessions: vi.fn(async () => spies.sessions.map((t) => ({ ...t }))),
  fetchSession: vi.fn(async () => ({ messages: [] })),
  fetchSessionResult: (...args) => spies.fetchSessionResult(...args),
  fetchConversationList: vi.fn(async () => []),
  fetchProjects: vi.fn(async () => [
    { id: 'proj-general', name: 'general', path: '/tmp/general' },
    { id: 'proj-shared', name: 'shared', path: '/tmp/shared', shared: true },
  ]),
  fetchArtifacts: vi.fn(async () => []),
  fetchArtifactsStrict: vi.fn(async () => []),
  fetchSettings: vi.fn(async () => ({})),
  fetchPins: vi.fn(async () => ({ pins: [] })),
  fetchSchedules: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchInFlightList: vi.fn(async () => []),
  fetchInFlightStatus: vi.fn(async () => ({ in_flight: false })),
  fetchRecommendedModels: vi.fn(async () => []),
  fetchConnector: vi.fn(async () => ({})),
  fetchSavedConnection: vi.fn(async () => ({})),
  updateSettings: vi.fn(async () => ({})),
  recordTaskVisit: vi.fn(async () => ({})),
  allocateConversationId: vi.fn(() => 'conv-new'),
  renameConversation: (...args) => spies.renameConversation(...args),
  fetchConversationTitle: (...args) => spies.fetchConversationTitle(...args),
  submitAnswer: (...args) => spies.submitAnswer(...args),
  streamMessage: streamStub(spies.streamMessage),
  streamNewSession: streamStub(spies.streamNewSession),
  tailInFlight: (...args) => ({ opts: args[args.length - 1], abort: vi.fn() }),
}));

vi.mock('./views/ChatView', () => ({
  default: ({ task, onSend, disabledConnections, onUpdateConnectorMute }) => (
    <div>
      <div data-testid="chat-id">{task?.id}</div>
      <div data-testid="chat-mutes">{JSON.stringify((disabledConnections || []).map((d) => d.name))}</div>
      <ul data-testid="chat-messages">
        {(task?.messages || []).map((m, i) => (
          <li key={i}>{`${m.role}:${typeof m.content === 'string' ? m.content : ''}`}</li>
        ))}
      </ul>
      <button type="button" onClick={() => onUpdateConnectorMute({ engine: 'gmail', name: 'gmail' }, false)}>mute gmail</button>
      <button type="button" onClick={() => onUpdateConnectorMute({ engine: 'gmail', name: 'gmail' }, true)}>unmute gmail</button>
      <button type="button" onClick={() => onUpdateConnectorMute({ engine: 'slack', name: 'slack' }, false)}>mute slack</button>
      <button type="button" onClick={() => onSend('hello')}>send</button>
    </div>
  ),
}));

// Mirrors the viewer: settle the chat first, then hand the prompt over. The
// "… in place" buttons hand it over as the open viewer's chat bar does
// (ENG-4560): in the background, following the chat's transcript, which the
// page lists as the bar would mirror it.
vi.mock('./views/ArtifactsView', async () => {
  const { useState } = await import('react');
  const { useConversationTranscript } = await import('./lib/chatTranscriptContext');
  function Followed({ conversationId }) {
    const transcript = useConversationTranscript(conversationId);
    if (!transcript) return null;
    return (
      <ul data-testid="followed">
        {transcript.messages.map((m, i) => (
          <li key={i}>{`${m.role}:${typeof m.content === 'string' ? m.content : ''}`}</li>
        ))}
      </ul>
    );
  }
  const artifact = (originConversationId, projectId = 'proj-general') => ({
    id: `art-${originConversationId}`,
    slug: `art-${originConversationId}`,
    projectId,
    originConversationId,
  });
  const targets = {
    'repair A': artifact('conv-a'),
    'repair C': artifact('conv-c', 'proj-shared'),
    'repair Y': artifact('conv-y'),
    'repair Z': artifact('conv-z'),
  };
  function Page({ resolveRepairConversation, onAddressWithAgent, onOpenConversation }) {
    const [followed, setFollowed] = useState(null);
    return (
      <div>
        {Object.entries(targets).map(([label, art]) => (
          <button
            key={label}
            type="button"
            onClick={async () => {
              const conversationId = await resolveRepairConversation(art);
              const started = await onAddressWithAgent({ artifact: art, prompt: 'fix it', conversationId });
              spies.repairResults.push(started);
            }}
          >
            {label}
          </button>
        ))}
        {Object.entries(targets).map(([label, art]) => (
          <button
            key={`${label} in place`}
            type="button"
            onClick={async () => {
              // The viewer's last resort: a chat id of its own.
              const conversationId = (await resolveRepairConversation(art)) || 'conv-fresh';
              setFollowed(conversationId);
              const started = await onAddressWithAgent({
                artifact: art, prompt: 'fix it', conversationId, inBackground: true,
              });
              spies.repairResults.push(started);
            }}
          >
            {`${label} in place`}
          </button>
        ))}
        <button
          type="button"
          onClick={async () => {
            const { deckCopyPrompt } = await import('./lib/deckExport');
            const art = targets['repair Z'];
            const conversationId = (await resolveRepairConversation(art)) || 'conv-fresh';
            setFollowed(conversationId);
            spies.repairResults.push(await onAddressWithAgent({
              artifact: art, prompt: deckCopyPrompt(art, 'pptx'), conversationId, inBackground: true,
            }));
          }}
        >
          copy Z to PowerPoint
        </button>
        <button type="button" onClick={() => onOpenConversation(followed)}>open followed chat</button>
        <Followed conversationId={followed} />
      </div>
    );
  }
  return { default: Page };
});

vi.mock('../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    host: {
      ...actual.host,
      isElectron: false,
      isWeb: true,
      isMac: () => false,
      getApiOrigin: () => 'http://localhost:1',
      openPath: vi.fn(),
      openExternal: vi.fn(),
      onUpdateStatus: () => () => {},
      onOAuthRefreshError: () => () => {},
      onMindsHubAuthChanged: () => () => {},
      serverDiagnostics: vi.fn(async () => ({})),
      getShellUpdate: vi.fn(async () => null),
      removeCodingTask: vi.fn(async () => ({})),
    },
    getAccessToken: vi.fn(async () => null),
    getVersionInfo: vi.fn(async () => ({ app: '', ui: null, source: 'web' })),
    isElectron: false,
  };
});

import App from './App';
import { SHORT_REQUEST_TIMEOUT_MS } from './api';
import { __resetDraftsForTests } from './lib/draftStore';
import { clearOptimisticConversation, isOptimisticConversation } from './CoworkRouter';

// The sidebar's Artifacts row; the task panel has an "Artifacts" section too.
const artifactsNav = () => screen.getAllByRole('button', { name: 'Artifacts' }).find((b) => b.classList.contains('nav-item'));
const findArtifactsNav = async () => { await screen.findAllByRole('button', { name: 'Artifacts' }); return artifactsNav(); };

const listed = (id, title, extra = {}) => ({
  id,
  title,
  messages: [],
  status: 'idle',
  projectName: 'general',
  projectId: 'proj-general',
  ...extra,
});

// What the server returns: no `disabled_connections`, so no mutes field.
const loadedTask = (id, title, messages = []) => ({
  status: 'ok',
  task: {
    id,
    title,
    messages,
    messagesStatus: 'loaded',
    status: 'idle',
    projectName: 'general',
    projectId: 'proj-general',
    disabledConnections: undefined,
    hasMoreMessages: false,
    messagesCursor: null,
  },
});

const TITLES = { 'conv-a': 'Alpha task', 'conv-b': 'Beta task', 'conv-c': 'Shared task' };

async function openChat(user, title) {
  await user.click(await screen.findByText(title));
  await screen.findByTestId('chat-id');
}

async function sendAndFinish(user) {
  const before = streams.length;
  await user.click(screen.getByRole('button', { name: 'send' }));
  await waitFor(() => expect(streams.length).toBe(before + 1));
  await act(async () => { streams[streams.length - 1].opts.onDone(); await Promise.resolve(); });
}

async function openLiveArtifacts(user) {
  await user.click(await findArtifactsNav());
  await screen.findByRole('button', { name: 'repair A' });
}

const lastStreamOpts = () => spies.streamMessage.mock.calls.at(-1).at(-1);

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  __resetDraftsForTests();
  // The optimistic set is module-level, and a repair turn left running by an
  // earlier test never clears its id.
  Object.keys(TITLES).forEach(clearOptimisticConversation);
  streams.length = 0;
  spies.repairResults.length = 0;
  spies.sessions = [
    listed('conv-a', 'Alpha task'),
    listed('conv-b', 'Beta task'),
    listed('conv-c', 'Shared task', { projectName: 'shared', projectId: 'proj-shared' }),
  ];
  spies.streamMessage.mockClear();
  spies.streamNewSession.mockClear();
  spies.submitAnswer.mockClear();
  spies.renameConversation.mockClear();
  spies.fetchConversationTitle.mockReset();
  spies.fetchConversationTitle.mockImplementation(async () => '');
  spies.fetchSessionResult.mockReset();
  spies.fetchSessionResult.mockImplementation(async (id) => (
    TITLES[id] ? loadedTask(id, TITLES[id]) : { status: 'not_found' }
  ));
});

describe('addressing an artifact from Live Artifacts', () => {
  it("sends with the artifact chat's mutes, not the chat that was open before", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');
    await user.click(screen.getByRole('button', { name: 'mute gmail' }));
    await sendAndFinish(user);
    await openChat(user, 'Beta task');
    await waitFor(() => expect(screen.getByTestId('chat-id')).toHaveTextContent('conv-b'));
    await user.click(screen.getByRole('button', { name: 'mute slack' }));
    await sendAndFinish(user);

    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A' }));

    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(spies.streamMessage.mock.calls.at(-1)[0]).toBe('conv-a');
    expect(lastStreamOpts().disabledConnections).toEqual([GMAIL]);
    await waitFor(() => expect(screen.getByTestId('chat-mutes')).toHaveTextContent('["gmail"]'));
  });

  it("queues with the artifact chat's mutes while that chat is busy", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');
    await user.click(screen.getByRole('button', { name: 'mute gmail' }));
    await user.click(screen.getByRole('button', { name: 'send' }));
    await waitFor(() => expect(streams).toHaveLength(1));
    const running = streams[0];
    await openChat(user, 'Beta task');
    await waitFor(() => expect(screen.getByTestId('chat-id')).toHaveTextContent('conv-b'));
    await user.click(screen.getByRole('button', { name: 'mute slack' }));

    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A' }));
    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);

    await act(async () => { running.opts.onDone(); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1][0]).toBe('conv-a');
    expect(lastStreamOpts().disabledConnections).toEqual([GMAIL]);
    expect(lastStreamOpts().disabledConnections).not.toContainEqual(SLACK);
  });

  it('keeps a toggle made after a message was queued once that message drains', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');
    await user.click(screen.getByRole('button', { name: 'send' }));
    await waitFor(() => expect(streams).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: 'send' }));
    await user.click(screen.getByRole('button', { name: 'mute gmail' }));

    await act(async () => { streams[0].opts.onDone(); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    // The queued message carries the mutes it was sent with...
    expect(lastStreamOpts().disabledConnections).toEqual([]);
    // ...and does not undo the later toggle on the chat.
    expect(screen.getByTestId('chat-mutes')).toHaveTextContent('["gmail"]');
    await act(async () => { streams[1].opts.onDone(); await Promise.resolve(); });
    await sendAndFinish(user);
    expect(lastStreamOpts().disabledConnections).toEqual([GMAIL]);
  });

  it("keeps the last open chat's unsent mute changes, as the composer shows them", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');
    await user.click(screen.getByRole('button', { name: 'mute gmail' }));
    await sendAndFinish(user);
    await user.click(screen.getByRole('button', { name: 'unmute gmail' }));

    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A' }));

    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(lastStreamOpts().disabledConnections).toEqual([]);
    await waitFor(() => expect(screen.getByTestId('chat-id')).toHaveTextContent('conv-a'));
    expect(screen.getByTestId('chat-mutes')).toHaveTextContent('[]');
  });

  it("sends the artifact chat's unsent mute toggles after another chat was opened", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');
    await user.click(screen.getByRole('button', { name: 'mute gmail' }));
    await openChat(user, 'Beta task');
    await waitFor(() => expect(screen.getByTestId('chat-id')).toHaveTextContent('conv-b'));
    await user.click(screen.getByRole('button', { name: 'mute slack' }));

    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A' }));

    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(lastStreamOpts().disabledConnections).toEqual([GMAIL]);
    await waitFor(() => expect(screen.getByTestId('chat-mutes')).toHaveTextContent('["gmail"]'));
  });

  it("queues the prompt behind a turn waiting on the agent's question instead of answering it", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Alpha task');
    await user.click(screen.getByRole('button', { name: 'send' }));
    await waitFor(() => expect(streams).toHaveLength(1));
    const running = streams[0];
    await act(async () => {
      running.opts.onEvent({
        type: 'response.ask_user',
        question_id: 'ask:1',
        prompt: 'Which database?',
        options: [{ value: 'pg', label: 'postgres' }],
        select: 'one',
      });
      await Promise.resolve();
    });

    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A' }));
    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(spies.submitAnswer).not.toHaveBeenCalled();
    expect(spies.streamMessage).toHaveBeenCalledTimes(1);

    await act(async () => { running.opts.onDone(); await Promise.resolve(); });
    await waitFor(() => expect(spies.streamMessage).toHaveBeenCalledTimes(2));
    expect(spies.streamMessage.mock.calls[1].slice(0, 2)).toEqual(['conv-a', 'fix it']);
  });

  it('loads the chat history before sending, and the loader leaves it alone', async () => {
    spies.sessions = [listed('conv-a', 'Alpha task', { messagesStatus: 'loading' })];
    spies.fetchSessionResult.mockImplementation(async (id) => loadedTask(id, 'Alpha task', [
      { id: 'u1', role: 'user', content: 'old question' },
      { id: 'a1', role: 'assistant', content: 'old answer' },
    ]));
    const user = userEvent.setup();
    render(<App />);

    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A' }));

    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    const list = await screen.findByTestId('chat-messages');
    await waitFor(() => expect(list).toHaveTextContent('user:old question'));
    expect(list).toHaveTextContent('assistant:old answer');
    expect(list).toHaveTextContent('user:fix it');
    // One fetch, made by the repair before the stream; the route loader saw
    // the optimistic flag and did not fetch again.
    expect(spies.fetchSessionResult).toHaveBeenCalledTimes(1);
    expect(spies.fetchSessionResult).toHaveBeenCalledWith('conv-a', { timeoutMs: SHORT_REQUEST_TIMEOUT_MS });
    expect(spies.fetchSessionResult.mock.invocationCallOrder[0])
      .toBeLessThan(spies.streamMessage.mock.invocationCallOrder[0]);
  });

  it('hydrates a chat missing from recents from the resolver fetch, without fetching it again', async () => {
    spies.fetchSessionResult.mockImplementation(async (id) => (id === 'conv-y'
      ? loadedTask(id, 'Older task', [{ id: 'u1', role: 'user', content: 'old question' }])
      : { status: 'not_found' }));
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair Y' }));

    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(spies.streamMessage.mock.calls.at(-1)[0]).toBe('conv-y');
    const list = await screen.findByTestId('chat-messages');
    await waitFor(() => expect(list).toHaveTextContent('user:old question'));
    expect(spies.fetchSessionResult.mock.calls.filter(([id]) => id === 'conv-y')).toHaveLength(1);
  });

  it.each([
    ['unavailable', async () => ({ status: 'unavailable', code: 0 })],
    ['a thrown error', async () => { throw new Error('network'); }],
  ])('still sends when loading the chat fails (%s)', async (_label, impl) => {
    spies.sessions = [listed('conv-a', 'Alpha task', { disabledConnections: [GMAIL] })];
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    // Local record found by the resolver; only the pre-send load fails.
    spies.fetchSessionResult.mockImplementation(impl);
    await user.click(screen.getByRole('button', { name: 'repair A' }));

    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(spies.streamMessage.mock.calls.at(-1)[0]).toBe('conv-a');
    expect(lastStreamOpts().disabledConnections).toEqual([GMAIL]);
  });

  it("refuses a chat in a project the user can't run before leaving the viewer", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair C' }));

    await waitFor(() => expect(spies.repairResults).toEqual([false]));
    expect(spies.streamMessage).not.toHaveBeenCalled();
    // Still on Live Artifacts, so the viewer can say why; no stale flag left.
    expect(screen.getByRole('button', { name: 'repair C' })).toBeInTheDocument();
    expect(screen.queryByTestId('chat-id')).toBeNull();
    expect(isOptimisticConversation('conv-c')).toBe(false);
  });

  it('refuses a chat deleted since the resolver found it', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    spies.fetchSessionResult.mockImplementation(async () => ({ status: 'not_found' }));
    await user.click(screen.getByRole('button', { name: 'repair A' }));

    await waitFor(() => expect(spies.repairResults).toEqual([false]));
    expect(spies.streamMessage).not.toHaveBeenCalled();
    expect(screen.queryByTestId('chat-id')).toBeNull();
    expect(isOptimisticConversation('conv-a')).toBe(false);
  });

  it('forgets a deleted chat, so the next repair of its artifact starts a new chat', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    spies.fetchSessionResult.mockImplementation(async () => ({ status: 'not_found' }));
    await user.click(screen.getByRole('button', { name: 'repair A' }));
    await waitFor(() => expect(spies.repairResults).toEqual([false]));
    await waitFor(() => expect(screen.queryByText('Alpha task')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'repair A' }));
    await waitFor(() => expect(spies.streamNewSession).toHaveBeenCalled());
    expect(spies.streamMessage).not.toHaveBeenCalled();
  });

  it('drops the optimistic flag when the turn fails, so a later visit hydrates', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A' }));
    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(isOptimisticConversation('conv-a')).toBe(true);

    await act(async () => { streams.at(-1).opts.onError('boom'); await Promise.resolve(); });
    expect(isOptimisticConversation('conv-a')).toBe(false);
  });

  it("starts a new chat for an unreachable origin without the last chat's composer mutes", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openChat(user, 'Beta task');
    await user.click(screen.getByRole('button', { name: 'mute slack' }));

    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair Z' }));

    await waitFor(() => expect(spies.streamNewSession).toHaveBeenCalled());
    expect(spies.streamMessage.mock.calls.some(([id]) => id === 'conv-z')).toBe(false);
    expect(spies.streamNewSession.mock.calls.at(-1).at(-1).disabledConnections).toEqual([]);
  });
});

// The viewer's chat bar hands a message to the agent from Live Artifacts
// (ENG-4560): the turn runs in the artifact's chat while the page, and the
// viewer on it, stay on screen.
describe('handing a message to the agent from the open viewer', () => {
  const stillOnArtifacts = () => {
    expect(screen.getByRole('button', { name: 'repair A' })).toBeInTheDocument();
    expect(screen.queryByTestId('chat-id')).toBeNull();
  };

  it('runs the turn in the artifact chat without leaving the page, and the page follows it', async () => {
    spies.fetchSessionResult.mockImplementation(async (id) => loadedTask(id, TITLES[id] || 'Alpha task', [
      { id: 'u1', role: 'user', content: 'old question' },
      { id: 'a1', role: 'assistant', content: 'old answer' },
    ]));
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A in place' }));

    await waitFor(() => expect(spies.repairResults).toEqual([true]));
    expect(spies.streamMessage.mock.calls.at(-1).slice(0, 2)).toEqual(['conv-a', 'fix it']);
    stillOnArtifacts();
    // The chat was loaded first, so it holds its history under the new turn.
    const followed = await screen.findByTestId('followed');
    await waitFor(() => expect(followed).toHaveTextContent('user:old question'));
    expect(followed).toHaveTextContent('user:fix it');
    expect(followed).toHaveTextContent('_streaming:');

    await act(async () => {
      const { opts } = streams.at(-1);
      opts.onEvent({ type: 'response.output_text.delta', delta: 'Fixed the chart.' });
      opts.onEvent({
        type: 'response.completed',
        assistant_message_id: 'a2',
        response: { id: 'r1', status: 'completed', output: [{ id: 'msg-1', status: 'completed', content: [{ type: 'output_text', text: 'Fixed the chart.' }] }] },
      });
      opts.onDone('conv-a');
      await Promise.resolve();
    });
    await waitFor(() => expect(followed).toHaveTextContent('assistant:Fixed the chart.'));
    expect(followed).not.toHaveTextContent('_streaming');
    stillOnArtifacts();
    expect(spies.fetchSessionResult.mock.calls.filter(([id]) => id === 'conv-a')).toHaveLength(1);
  });

  it('opens the chat when asked, with its history and the turn', async () => {
    spies.fetchSessionResult.mockImplementation(async (id) => loadedTask(id, 'Alpha task', [
      { id: 'u1', role: 'user', content: 'old question' },
    ]));
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair A in place' }));
    await waitFor(() => expect(spies.repairResults).toEqual([true]));

    await user.click(screen.getByRole('button', { name: 'open followed chat' }));
    await waitFor(() => expect(screen.getByTestId('chat-id')).toHaveTextContent('conv-a'));
    const list = screen.getByTestId('chat-messages');
    expect(list).toHaveTextContent('user:old question');
    expect(list).toHaveTextContent('user:fix it');
  });

  it('starts a new chat in the background when the artifact has none to resume', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair Z in place' }));

    await waitFor(() => expect(spies.streamNewSession).toHaveBeenCalled());
    expect(spies.streamNewSession.mock.calls.at(-1).at(-1).conversationId).toBe('conv-fresh');
    expect(spies.repairResults).toEqual([true]);
    stillOnArtifacts();
    const followed = await screen.findByTestId('followed');
    await waitFor(() => expect(followed).toHaveTextContent('user:fix it'));
  });

  it("titles a chat Export's copy request starts by its short line, on the server too", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'copy Z to PowerPoint' }));

    // The server's own title: the start of the request, as it titles a new chat.
    spies.fetchConversationTitle.mockImplementation(async () => 'Make an editable PowerPoint (.pptx) copy of the web presentation `art-conv-z`: t');
    await waitFor(() => expect(spies.streamNewSession).toHaveBeenCalled());
    expect(spies.renameConversation).not.toHaveBeenCalled();
    act(() => streams.at(-1).opts.onEvent({ type: 'response.created', response: { conversation_id: 'conv-fresh' } }));
    act(() => streams.at(-1).opts.onEvent({ type: 'response.in_progress', response: { conversation_id: 'conv-fresh' } }));
    await waitFor(() => expect(spies.renameConversation.mock.calls).toEqual([['conv-fresh', 'Make an editable PowerPoint copy of this deck.']]));
  });

  it('keeps the title of an older chat the copy request joined', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    spies.fetchConversationTitle.mockImplementation(async () => 'Quarterly retro planning');
    await user.click(screen.getByRole('button', { name: 'copy Z to PowerPoint' }));

    await waitFor(() => expect(spies.streamNewSession).toHaveBeenCalled());
    act(() => streams.at(-1).opts.onEvent({ type: 'response.created', response: { conversation_id: 'conv-fresh' } }));
    await waitFor(() => expect(spies.fetchConversationTitle).toHaveBeenCalledWith('conv-fresh'));
    await act(async () => { await Promise.resolve(); });
    expect(spies.renameConversation).not.toHaveBeenCalled();
  });

  it('leaves the title of any other new chat to the server', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair Z in place' }));

    await waitFor(() => expect(spies.streamNewSession).toHaveBeenCalled());
    act(() => streams.at(-1).opts.onEvent({ type: 'response.created', response: { conversation_id: 'conv-fresh' } }));
    expect(spies.renameConversation).not.toHaveBeenCalled();
  });

  it("refuses a chat in a project the user can't run, staying put", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'repair C in place' }));

    await waitFor(() => expect(spies.repairResults).toEqual([false]));
    expect(spies.streamMessage).not.toHaveBeenCalled();
    stillOnArtifacts();
    expect(isOptimisticConversation('conv-c')).toBe(false);
  });

  it('refuses a chat deleted since the resolver found it, staying put', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);
    spies.fetchSessionResult.mockImplementation(async () => ({ status: 'not_found' }));
    await user.click(screen.getByRole('button', { name: 'repair A in place' }));

    await waitFor(() => expect(spies.repairResults).toEqual([false]));
    expect(spies.streamMessage).not.toHaveBeenCalled();
    stillOnArtifacts();
  });
});
