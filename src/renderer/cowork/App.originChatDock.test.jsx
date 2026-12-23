// Open chat on a doc opened from Live Artifacts: App shows the doc's chat with
// the doc docked beside it, on the tab the preview showed; any other preview's
// Open chat only shows the chat. Stubbed views stand in for the preview's rail
// (calling the app's OriginChatContext) and the chat (showing what it docks).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const listed = (id, title) => ({
  id, title, messages: [], status: 'idle', projectName: 'general', projectId: 'proj-general',
});
const sessions = vi.hoisted(() => ({ current: [] }));
const loaded = vi.hoisted(() => (id) => ({
  status: 'ok',
  task: {
    id, title: id, messages: [], messagesStatus: 'loaded', status: 'idle', projectName: 'general',
    projectId: 'proj-general', hasMoreMessages: false, messagesCursor: null,
  },
}));

vi.mock('./api');

vi.mock('./views/ChatView', async () => {
  const { useEffect, useState } = await import('react');
  // Keeps what it was asked to dock, as the real chat opens it beside itself.
  function Chat({ task, dockItem, onItemDocked }) {
    const [docked, setDocked] = useState(null);
    useEffect(() => {
      if (!dockItem) return;
      setDocked(dockItem);
      onItemDocked?.();
    }, [dockItem, onItemDocked]);
    return (
      <div>
        <div data-testid="chat-id">{task?.id}</div>
        <div data-testid="docked">{docked ? `${docked.artifact.id}@${docked.tabId}@${JSON.stringify(docked.view ?? null)}` : 'none'}</div>
      </div>
    );
  }
  return { default: ({ task, ...props }) => <Chat key={task?.id} task={task} {...props} /> };
});

vi.mock('./views/ArtifactsView', async () => {
  const { useContext } = await import('react');
  const { OriginChatContext } = await import('./lib/originChat');
  const art = { id: 'doc-1', projectId: 'proj-general', originConversationId: 'conv-a' };
  const page = { id: '0123456789abcdef0123456789abcdef', path: '/p/a/index.html', title: 'A', originConversationId: 'conv-a' };
  function Page() {
    const chats = useContext(OriginChatContext);
    return (
      <div>
        <button type="button" onClick={() => chats.open('conv-a', { dock: { artifact: art, tabId: 't_2' } })}>
          open chat from doc
        </button>
        <button type="button" onClick={() => chats.open('conv-b')}>open chat from page</button>
        <button type="button" onClick={() => chats.open('conv-a')}>open doc chat from page</button>
        <button type="button" onClick={() => chats.open('conv-a', { dock: { artifact: page, view: { scroll: 4 } } })}>
          open chat from page preview
        </button>
      </div>
    );
  }
  return { default: Page };
});

vi.mock('../platform/host');

import App from './App';
import { fetchSessionResult, fetchSessions, fetchProjects } from './api';
import { __resetDraftsForTests } from './lib/draftStore';

fetchSessions.mockImplementation(async () => sessions.current.map((t) => ({ ...t })));
fetchSessionResult.mockImplementation(async (id) => loaded(id));
fetchProjects.mockImplementation(async () => [{ id: 'proj-general', name: 'general', path: '/tmp/general' }]);

// The sidebar's Artifacts row; the task panel has an "Artifacts" section too.
async function openLiveArtifacts(user) {
  await screen.findAllByRole('button', { name: 'Artifacts' });
  const nav = screen.getAllByRole('button', { name: 'Artifacts' }).find((b) => b.classList.contains('nav-item'));
  await user.click(nav);
  await screen.findByRole('button', { name: 'open chat from doc' });
}

// Lets the chat's effects run before asserting nothing was docked.
const settle = () => act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  vi.mocked(fetchSessionResult).mockImplementation(async (id) => loaded(id));
  __resetDraftsForTests();
  sessions.current = [listed('conv-a', 'Alpha task'), listed('conv-b', 'Beta task')];
});

describe('Open chat from a preview in Live Artifacts', () => {
  it("opens a doc's chat with the doc docked beside it, on the tab it showed, once", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);

    await user.click(screen.getByRole('button', { name: 'open chat from doc' }));

    expect(await screen.findByTestId('chat-id')).toHaveTextContent('conv-a');
    expect(screen.getByTestId('docked')).toHaveTextContent('doc-1@t_2');

    // Docked once: coming back to the chat later brings nothing up again.
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'open chat from page' }));
    expect(await screen.findByTestId('chat-id')).toHaveTextContent('conv-b');
    await user.click(await screen.findByText('Alpha task'));
    await vi.waitFor(() => expect(screen.getByTestId('chat-id')).toHaveTextContent('conv-a'));
    await settle();
    expect(screen.getByTestId('docked')).toHaveTextContent('none');
  });

  it("opens a regular artifact's chat with the artifact and its view to dock", async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);

    await user.click(screen.getByRole('button', { name: 'open chat from page preview' }));

    expect(await screen.findByTestId('chat-id')).toHaveTextContent('conv-a');
    expect(screen.getByTestId('docked')).toHaveTextContent('0123456789abcdef0123456789abcdef@undefined@{"scroll":4}');
  });

  it('drops the doc when another chat is opened before its own chat shows', async () => {
    const user = userEvent.setup();
    // Older than the list: Open chat has to load it, and the load hangs.
    sessions.current = [listed('conv-b', 'Beta task')];
    let hang = true;
    vi.mocked(fetchSessionResult).mockImplementation(async (id) => (
      id === 'conv-a' && hang ? new Promise(() => {}) : loaded(id)
    ));
    render(<App />);
    await openLiveArtifacts(user);

    await user.click(screen.getByRole('button', { name: 'open chat from doc' }));
    await user.click(await screen.findByText('Beta task'));
    expect(await screen.findByTestId('chat-id')).toHaveTextContent('conv-b');
    hang = false;

    // Opened later for something else, the chat comes up alone.
    await openLiveArtifacts(user);
    await user.click(screen.getByRole('button', { name: 'open doc chat from page' }));
    await vi.waitFor(() => expect(screen.getByTestId('chat-id')).toHaveTextContent('conv-a'));
    await settle();
    expect(screen.getByTestId('docked')).toHaveTextContent('none');
  });

  it('drops the doc when the person leaves the chat page before its chat shows', async () => {
    const user = userEvent.setup();
    sessions.current = [listed('conv-b', 'Beta task')];
    let hang = true;
    vi.mocked(fetchSessionResult).mockImplementation(async (id) => (
      id === 'conv-a' && hang ? new Promise(() => {}) : loaded(id)
    ));
    render(<App />);
    await openLiveArtifacts(user);

    await user.click(screen.getByRole('button', { name: 'open chat from doc' }));
    await openLiveArtifacts(user);
    hang = false;

    await user.click(screen.getByRole('button', { name: 'open doc chat from page' }));
    await vi.waitFor(() => expect(screen.getByTestId('chat-id')).toHaveTextContent('conv-a'));
    await settle();
    expect(screen.getByTestId('docked')).toHaveTextContent('none');
  });

  it('opens the chat alone for a preview that docks nothing', async () => {
    const user = userEvent.setup();
    render(<App />);
    await openLiveArtifacts(user);

    await user.click(screen.getByRole('button', { name: 'open chat from page' }));

    expect(await screen.findByTestId('chat-id')).toHaveTextContent('conv-b');
    expect(screen.getByTestId('docked')).toHaveTextContent('none');
  });
});
