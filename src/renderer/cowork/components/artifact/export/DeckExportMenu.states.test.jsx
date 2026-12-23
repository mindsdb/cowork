// What each row of a deck's menu says through a copy's life, as a person
// sees it: one copy at a time, Stop, a reload, a waiting copy taken out of
// the queue, a later visit, an edited deck, and someone who can only view.
// The menu, the hook and the kept copies run for real; the network, the save
// transport and analytics are mocked.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  reportDownloaded: vi.fn(),
  saveArtifactFile: vi.fn(async () => true),
  fetchDatasources: vi.fn(async () => ({ connections: [{ engine: 'google_drive' }] })),
  fetchOAuthCatalogue: vi.fn(async () => [{ engine: 'google_drive', status: 'available' }]),
  fetchArtifacts: vi.fn(async () => []),
  host: { isWeb: false, oauthConnect: vi.fn(async () => ({ ok: true })), openExternal: vi.fn(async () => undefined) },
}));
vi.mock('../../../api', () => ({
  fetchDatasources: mocks.fetchDatasources, fetchOAuthCatalogue: mocks.fetchOAuthCatalogue, fetchArtifacts: mocks.fetchArtifacts,
}));
vi.mock('../../../../platform/host', () => ({ host: mocks.host }));
vi.mock('../../../lib/analytics', () => ({ trackDataSourceConnected: vi.fn() }));
vi.mock('../../../lib/artifactShareAnalytics', () => ({ reportDownloaded: mocks.reportDownloaded }));
vi.mock('../../../lib/artifactDownload', () => ({ saveArtifactFile: mocks.saveArtifactFile }));

import { DeckDownloadMenu, DeckExportMenu, DeckExportResult, DeckMenuToasts } from './DeckExportMenu';
import { ToastProvider } from '../../ui/Toast';
import { useDeckExport } from './useDeckExport';
import { deckCopyPrompt } from '../../../lib/deckExport';
import { ConversationTranscriptsContext } from '../../../lib/chatTranscriptContext';
import { reportTurnEnd, TURN_NOT_SENT, TURN_STOPPED } from '../../../lib/voice/turnEnds';
import { leftQueueWhy, PAGE_ID, queueChanged, reportQueueDropped, reportQueueNotSent, watchQueued } from '../../../lib/queueDrops';

const DECK = { id: 'c'.repeat(32), slug: 'retro-cccccccc', title: 'Retro', projectId: 'p1', mtime: 1000 };
const ALL = ['pdf', 'pptx', 'google-slides'];
const prompt = deckCopyPrompt(DECK, 'pptx');
const pptx = { ext: 'pptx', slug: 'retro-copy', serveUrl: '/s/retro.pptx' };
const madeIt = { role: 'assistant', content: 'ok', steps: [{ badge: 'Artifact', data: pptx }] };

function Viewer({ chat, formats = ALL, chatLive = false, startCopy, artifact = DECK, way = 'share', shareOpen = true }) {
  const deck = useDeckExport({
    artifact,
    workspace: { capabilities: { deckExports: formats } },
    iframeRef: { current: { contentWindow: { postMessage() {} } } },
    chatLive,
    chatMessages: null,
    chatConversationId: null,
    canStartCopy: true,
    startCopy,
    countInChat: () => 0,
  });
  return (
    <>
      {way === 'download'
        ? <DeckDownloadMenu deck={deck} html={{ onDownload: vi.fn() }} />
        : <DeckExportMenu deck={deck} entry="share" />}
      {shareOpen && <DeckExportResult notice={deck.notice} onClose={deck.dismissNotice} />}
      <span data-testid="chat-size">{chat.length}</span>
    </>
  );
}
function Page(props) {
  // `unfollowed`: the viewer can't see the copy's chat (another chat's deck).
  const lookup = (id) => (id === 'chat-1' && !props.unfollowed ? { conversationId: 'chat-1', messages: props.chat } : null);
  return (
    <ConversationTranscriptsContext.Provider value={lookup}>
      <Viewer {...props} />
    </ConversationTranscriptsContext.Provider>
  );
}
const sendToChat = () => vi.fn(async (_prompt, { recount, onTarget }) => {
  recount(0);
  onTarget('chat-1');
  return true;
});
const rows = async (trigger = /export|making/i) => {
  await userEvent.click(screen.getByRole('button', { name: trigger }));
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
};
const closeMenu = () => userEvent.keyboard('{Escape}');
// The spinner draws a moving glyph; the words are what a person reads.
const words = (texts) => texts.map((text) => text.replace(/[\u2800-\u28ff]/g, ''));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe('a deck\'s menu through a copy', () => {
  it('makes one copy at a time: the other copy waits and the button spins', async () => {
    const startCopy = sendToChat();
    render(<Page chat={[]} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));

    expect(words(await rows(/Making PowerPoint/))).toEqual([
      'PDFInstantSave', 'PowerPointMaking…', 'Google SlidesAfter the PowerPoint',
    ]);
    expect(screen.getByRole('menuitem', { name: /Google Slides/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: /^PowerPoint/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: /^PDF/ })).not.toHaveAttribute('aria-disabled', 'true');
    expect(startCopy).toHaveBeenCalledTimes(1);
  });

  it('counts Stop as a failure: Didn\'t finish on the row, and the message says the deck is unchanged', async () => {
    const startCopy = sendToChat();
    const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    rerender(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
    // Stop removes the live row before any reply, and the app reports the turn stopped.
    rerender(<Page chat={[{ role: 'user', content: prompt }]} startCopy={startCopy} />);
    act(() => { reportTurnEnd(['chat-1'], { error: TURN_STOPPED }); });

    await waitFor(() => expect(screen.getByRole('status').textContent).toBe("Couldn't make the copy. Your deck is unchanged.Try again"));
    expect(await rows()).toEqual([
      'PDFInstantSave', "PowerPointDidn't finishTry again", 'Google SlidesAbout a minuteMake',
    ]);
    await userEvent.click(screen.getByRole('menuitem', { name: /^PowerPoint/ }));
    expect(startCopy).toHaveBeenCalledTimes(2);
  });

  it('keeps a running copy through a reload, so a second one can\'t start', async () => {
    const startCopy = sendToChat();
    const first = render(<Page chat={[]} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    first.unmount();

    render(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
    expect(words(await rows(/Making PowerPoint/))).toEqual([
      'PDFInstantSave', 'PowerPointMaking…', 'Google SlidesAfter the PowerPoint',
    ]);
    expect(startCopy).toHaveBeenCalledTimes(1);
  });

  it('ends a copy still waiting behind a busy chat at once when it is taken out of the queue', async () => {
    const startCopy = sendToChat();
    const busy = [{ role: 'user', content: 'something else' }, { role: '_streaming' }];
    render(<Page chat={busy} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();

    act(() => { reportQueueDropped('chat-1', [{ text: prompt }]); });
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export/ })).toBeInTheDocument());
    expect(screen.getByRole('status').textContent).toMatch(/Couldn't make the copy/);
  });

  it('ignores a queued message that isn\'t the copy', async () => {
    const startCopy = sendToChat();
    render(<Page chat={[{ role: 'user', content: 'x' }, { role: '_streaming' }]} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    act(() => { reportQueueDropped('chat-1', [{ text: 'another message' }]); });
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
  });

  it('offers a finished copy as Ready after a reload while it is newer than the deck', async () => {
    mocks.fetchArtifacts.mockResolvedValue([{ slug: DECK.slug, mtime: 1000 }, { slug: 'retro-copy', mtime: 1200 }]);
    const startCopy = sendToChat();
    const first = render(<Page chat={[]} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    first.rerender(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
    first.rerender(<Page chat={[{ role: 'user', content: prompt }, madeIt]} startCopy={startCopy} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/));
    first.unmount();

    render(<Page chat={[]} startCopy={startCopy} />);
    await waitFor(() => expect(mocks.fetchArtifacts).toHaveBeenCalled());
    await waitFor(async () => {
      await closeMenu();
      expect(await rows()).toEqual(['PDFInstantSave', 'PowerPointReadyDownload', 'Google SlidesAbout a minuteMake']);
    });
    await userEvent.click(screen.getByRole('menuitem', { name: /^PowerPoint/ }));
    expect(mocks.saveArtifactFile).toHaveBeenCalledWith(pptx);
    expect(startCopy).toHaveBeenCalledTimes(1);
  });

  it('offers Make again once the deck changed, and says the earlier copies are in the chat', async () => {
    mocks.fetchArtifacts.mockResolvedValue([{ slug: DECK.slug, mtime: 1500 }, { slug: 'retro-copy', mtime: 1200 }]);
    const startCopy = sendToChat();
    const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    rerender(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
    rerender(<Page chat={[{ role: 'user', content: prompt }, madeIt]} startCopy={startCopy} />);
    await waitFor(() => expect(mocks.fetchArtifacts).toHaveBeenCalled());

    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: /^PowerPoint/ }).textContent).toBe('PowerPointAbout a minuteMake'));
    expect(screen.getByText(/The deck changed after your last copies/)).toBeInTheDocument();
  });

  it('shows someone who can only view the deck PDF, and says who makes the copies', async () => {
    render(<Page chat={[]} formats={['pdf']} startCopy={sendToChat()} />);
    expect(await rows()).toEqual(['PDFInstantSave']);
    expect(screen.getByText(/made by people who can edit this deck/)).toBeInTheDocument();
  });
});

describe('the message a copy leaves', () => {
  it('stays until it is closed when it has a button', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const startCopy = sendToChat();
      const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
      await user.click(screen.getByRole('button', { name: /export/i }));
      await user.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
      rerender(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
      rerender(<Page chat={[{ role: 'user', content: prompt }, madeIt]} startCopy={startCopy} />);
      await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/));

      // Longer than a plain message stays: the copy's only Download is here.
      await act(async () => { await vi.advanceTimersByTimeAsync(7_000); });
      expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/);

      await user.click(screen.getByRole('button', { name: 'Close this message' }));
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('goes after a few seconds when it has none', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      function NoFrame() {
        const deck = useDeckExport({
          artifact: DECK, workspace: { capabilities: { deckExports: ALL } }, iframeRef: { current: null },
          chatLive: false, chatMessages: null, chatConversationId: null, canStartCopy: true, startCopy: vi.fn(), countInChat: () => 0,
        });
        return <><DeckExportMenu deck={deck} entry="share" /><DeckExportResult notice={deck.notice} onClose={deck.dismissNotice} /></>;
      }
      render(<NoFrame />);
      await user.click(screen.getByRole('button', { name: /export/i }));
      await user.click(await screen.findByRole('menuitem', { name: /^PDF/ }));
      expect(screen.getByRole('status').textContent).toMatch(/isn't ready to print/);
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a finished copy\'s message while Share is closed', () => {
  it('waits to be seen: it is there when Share opens, then goes a few seconds later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const startCopy = sendToChat();
      const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
      await user.click(screen.getByRole('button', { name: /export/i }));
      await user.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));

      // Share is closed while the agent answers without a file.
      rerender(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} shareOpen={false} />);
      rerender(<Page chat={[{ role: 'user', content: prompt }, { role: 'assistant', content: 'ok' }]} startCopy={startCopy} shareOpen={false} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });

      rerender(<Page chat={[{ role: 'user', content: prompt }, { role: 'assistant', content: 'ok' }]} startCopy={startCopy} />);
      expect(screen.getByRole('status').textContent).toBe("See this deck's chat for the copy.");
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000); });
      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('where an export started', () => {
  it('records the download menu as its way in', async () => {
    render(<Page chat={[]} startCopy={sendToChat()} way="download" />);
    expect(await rows(/download options/i)).toEqual([
      'HTML pageNowDownload', 'PDFInstantSave', 'PowerPointAbout a minuteMake', 'Google SlidesAbout a minuteMake',
    ]);
    await userEvent.click(screen.getByRole('menuitem', { name: /^PowerPoint/ }));
    await waitFor(() => expect(mocks.reportDownloaded).toHaveBeenCalledWith(
      DECK, { entry: 'viewer', kind: 'deck_export', format: 'pptx', exportFrom: 'download_menu', copyAction: 'make' },
    ));
  });

  it('counts Try again where the copy was started, not as Share', async () => {
    const startCopy = sendToChat();
    const { rerender } = render(<Page chat={[]} startCopy={startCopy} way="download" />);
    await userEvent.click(screen.getByRole('button', { name: /download options/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^PowerPoint/ }));
    rerender(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} way="download" />);
    rerender(<Page chat={[{ role: 'user', content: prompt }]} startCopy={startCopy} way="download" />);
    act(() => { reportTurnEnd(['chat-1'], { error: TURN_STOPPED }); });

    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(startCopy).toHaveBeenCalledTimes(2));
    expect(mocks.reportDownloaded.mock.calls.map(([, info]) => info.exportFrom)).toEqual(['download_menu', 'download_menu']);
  });
});

// A copy kept from a page that is gone: this tab before a reload, or another tab.
const keptFromAnotherPage = (extra = {}) => window.localStorage.setItem(`cowork.deckCopies.${DECK.id}`, JSON.stringify({
  pptx: { format: 'pptx', status: 'running', prompt, before: 0, startedAt: Date.now(), chatId: 'chat-1', page: 'gone', ...extra },
}));

// The pages the browser says are open, by their lock.
const openPages = (...pages) => Object.defineProperty(window.navigator, 'locks', {
  configurable: true,
  value: {
    request: () => new Promise(() => {}),
    query: async () => ({ held: pages.map((page) => ({ name: `cowork.page.${page}` })) }),
  },
});
// What another page's queue said it held, last.
const heldBy = (page, texts) => window.localStorage.setItem(`cowork.deckQueue.${page}`, JSON.stringify({ at: Date.now(), texts }));
const pptxPrompt = () => deckCopyPrompt(DECK, 'pptx');
const idleChat = [{ role: 'user', content: 'something else' }, { role: 'assistant', content: 'done' }];

describe('a copy waiting in a queue', () => {
  afterEach(() => { queueChanged([]); });

  it('ends as Didn\'t finish once the page whose queue held it is gone (a reload)', async () => {
    openPages();
    keptFromAnotherPage({ page: 'gone', started: true });
    heldBy('gone', [pptxPrompt()]);
    render(<Page chat={idleChat} startCopy={sendToChat()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export/ })).toBeInTheDocument());
    expect(await rows()).toEqual([
      'PDFInstantSave', "PowerPointDidn't finishTry again", 'Google SlidesAbout a minuteMake',
    ]);
  });

  it('keeps waiting while the page holding it is open, with its viewer closed or its tab hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      openPages('other');
      keptFromAnotherPage({ page: 'other', started: true });
      heldBy('other', [pptxPrompt()]);
      render(<Page chat={idleChat} startCopy={sendToChat()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(11 * 60_000); });
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not lost when its page sent it before going, even while its chat loads', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      openPages();
      keptFromAnotherPage({ page: 'gone', started: true });
      render(<Page chat={[]} startCopy={sendToChat()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is stored as held while this page\'s queue holds it, then with when it left', async () => {
    openPages(PAGE_ID);
    render(<Page chat={[{ role: 'user', content: 'something else' }, { role: '_streaming' }]} startCopy={sendToChat()} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    const stored = () => JSON.parse(window.localStorage.getItem(`cowork.deckQueue.${PAGE_ID}`) || 'null');
    act(() => { queueChanged(['another message', pptxPrompt()]); });
    expect(stored().texts).toEqual([pptxPrompt()]);
    act(() => { queueChanged(['another message']); });
    expect(stored().texts).toEqual([]);
    expect(stored().left[pptxPrompt()]).toEqual(expect.any(Number));
  });

  it('isn\'t failed by a Stop of the turn it waits behind when Stop leaves it queued', async () => {
    openPages(PAGE_ID);
    render(<Page chat={[{ role: 'user', content: 'something else' }, { role: '_streaming' }]} startCopy={sendToChat()} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    act(() => { queueChanged([pptxPrompt()]); });
    // Another tab's Stop: this tab's queue keeps the copy, which runs next.
    await act(async () => {
      reportTurnEnd(['chat-1'], { error: TURN_STOPPED });
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    });
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
  });

  it('ends as Didn\'t finish when its chat couldn\'t send it after it left the queue', async () => {
    openPages(PAGE_ID);
    render(<Page chat={idleChat} startCopy={sendToChat()} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    act(() => { reportTurnEnd(['chat-1'], { error: TURN_NOT_SENT }); });
    expect(await screen.findByText(/Couldn't make the copy/)).toBeInTheDocument();
  });

  it('keeps Making… when the queue sends it after a wait of more than ten minutes', async () => {
    openPages(PAGE_ID);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const busy = [{ role: 'user', content: 'something else' }, { role: '_streaming' }];
      const { rerender } = render(<Page chat={busy} startCopy={sendToChat()} />);
      await userEvent.click(screen.getByRole('button', { name: /export/i }));
      await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
      act(() => { queueChanged([pptxPrompt()]); });
      await act(async () => { await vi.advanceTimersByTimeAsync(11 * 60_000); });
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
      // The queue sends it; the chat shows it a moment later.
      act(() => { queueChanged([]); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
      rerender(<Page chat={[...idleChat, { role: 'user', content: pptxPrompt() }, { role: '_streaming' }]} startCopy={sendToChat()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(11 * 60_000); });
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
      expect(screen.queryByText("See this deck's chat for the copy.")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops showing Making… ten minutes after a request that never got going', async () => {
    openPages(PAGE_ID);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const pending = vi.fn((_prompt, { onTarget }) => { onTarget('chat-1'); return new Promise(() => {}); });
      render(<Page unfollowed chat={[]} startCopy={pending} />);
      await userEvent.click(screen.getByRole('button', { name: /export/i }));
      await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
      await act(async () => { await vi.advanceTimersByTimeAsync(11 * 60_000); });
      expect(screen.getByRole('button', { name: /^Export/ })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is made in the chat when the running task takes it', async () => {
    render(<Page chat={[{ role: 'user', content: 'something else' }, { role: '_streaming' }]} startCopy={sendToChat()} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    act(() => { reportQueueDropped('chat-1', [{ text: pptxPrompt() }], { taken: true }); });
    expect(await screen.findByText("See this deck's chat for the copy.")).toBeInTheDocument();
  });
});

describe('a queued copy cancelled while its viewer is closed', () => {
  afterEach(() => { queueChanged([]); });
  const busy = [{ role: 'user', content: 'something else' }, { role: '_streaming' }];
  // Starts a copy that waits in this page's queue, then closes the viewer.
  const queueAndClose = async () => {
    openPages(PAGE_ID);
    const view = render(<Page chat={busy} startCopy={sendToChat()} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    act(() => { queueChanged([pptxPrompt()]); });
    view.unmount();
  };
  const reopen = () => render(<Page chat={busy} startCopy={sendToChat()} />);

  it.each([
    ['removed or dropped by a Stop (reported, then removed)', () => {
      reportQueueDropped('chat-1', [{ text: pptxPrompt() }]);
      queueChanged([]);
    }],
    ['removed (removed, then reported)', () => {
      queueChanged([]);
      reportQueueDropped('chat-1', [{ text: pptxPrompt() }]);
    }],
    ['taken from the queue but not sent', () => {
      queueChanged([]);
      reportQueueNotSent(pptxPrompt());
    }],
  ])('ends as Didn\'t finish when the deck is opened again, once %s', async (_case, cancel) => {
    await queueAndClose();
    act(cancel);
    reopen();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export/ })).toBeInTheDocument());
    expect(await rows()).toContain("PowerPointDidn't finishTry again");
  });

  it('says the copy is in the chat when the running task took it', async () => {
    await queueAndClose();
    act(() => {
      reportQueueDropped('chat-1', [{ text: pptxPrompt() }], { taken: true });
      queueChanged([]);
    });
    reopen();
    expect(await screen.findByText("See this deck's chat for the copy.")).toBeInTheDocument();
    expect(await rows()).toContain('PowerPointAbout a minuteMake');
  });

  it('stays Making… when the queue sent it', async () => {
    await queueAndClose();
    act(() => { queueChanged([]); });
    reopen();
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
  });

  it('ends as Didn\'t finish in another tab, from what the queue\'s page stored', async () => {
    openPages('other');
    keptFromAnotherPage({ page: 'other', started: true });
    window.localStorage.setItem('cowork.deckQueue.other', JSON.stringify({
      at: Date.now(), texts: [], left: { [pptxPrompt()]: Date.now() }, why: { [pptxPrompt()]: 'dropped' },
    }));
    render(<Page chat={idleChat} startCopy={sendToChat()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /^Export/ })).toBeInTheDocument());
    expect(await rows()).toContain("PowerPointDidn't finishTry again");
  });

  it('ignores a reason stored for an earlier copy when another tab sees a new one first', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      openPages('other');
      window.localStorage.setItem('cowork.deckQueue.other', JSON.stringify({
        at: Date.now() - 60_000, texts: [], left: { [pptxPrompt()]: Date.now() - 60_000 }, why: { [pptxPrompt()]: 'dropped' },
      }));
      keptFromAnotherPage({ page: 'other' });
      render(<Page chat={idleChat} startCopy={sendToChat()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the reason of each of two copies a question drain hands back one at a time', () => {
    const other = deckCopyPrompt({ ...DECK, id: 'deck-2', slug: 'plan-dddddddd' }, 'pptx');
    watchQueued(pptxPrompt());
    watchQueued(other);
    queueChanged([pptxPrompt(), other]);
    reportQueueDropped('chat-1', [{ text: pptxPrompt() }, { text: other }]);
    queueChanged([other]);
    queueChanged([]);
    expect(leftQueueWhy(PAGE_ID, pptxPrompt())).toBe('dropped');
    expect(leftQueueWhy(PAGE_ID, other)).toBe('dropped');
  });
});

describe('a copy sent to a chat this page can\'t see', () => {
  it('stays Making… in a tab that never sees the turn another tab started', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      openPages('other');
      keptFromAnotherPage({ page: 'other', started: true });
      render(<Page chat={idleChat} startCopy={sendToChat()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts a Stop of its turn as a failure in a viewer that doesn\'t follow its chat', async () => {
    openPages('other');
    keptFromAnotherPage({ page: 'other', started: true });
    render(<Page unfollowed chat={[]} startCopy={sendToChat()} />);
    await act(async () => {
      reportTurnEnd(['chat-1'], { error: TURN_STOPPED });
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    });
    expect(await screen.findByText(/Couldn't make the copy/)).toBeInTheDocument();
  });

  it('isn\'t failed by a Stop while its request is still on its way to the chat', async () => {
    openPages(PAGE_ID);
    const pending = vi.fn((_prompt, { onTarget }) => { onTarget('chat-1'); return new Promise(() => {}); });
    render(<Page unfollowed chat={[]} startCopy={pending} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
    await act(async () => {
      reportTurnEnd(['chat-1'], { error: TURN_STOPPED });
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    });
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
  });
});

describe('a slow copy', () => {
  it('stays Making… past ten minutes while its chat shows the turn running', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      keptFromAnotherPage({ startedAt: Date.now() - 11 * 60_000 });
      render(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={sendToChat()} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('two picks at once', () => {
  it('starts one copy when PowerPoint is picked while Google Slides checks Drive', async () => {
    let answer;
    mocks.fetchDatasources.mockImplementationOnce(async () => ({ connections: [{ engine: 'google_drive' }] }))
      .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const startCopy = sendToChat();
    render(<Page chat={[]} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Google Slides/ }));
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^PowerPoint/ }));
    await act(async () => { answer({ connections: [{ engine: 'google_drive' }] }); });
    expect(startCopy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
  });
});

describe('a copy offered on a later visit', () => {
  it('stays Ready when the artifact list can\'t be read', async () => {
    mocks.fetchArtifacts.mockRejectedValue(new Error('offline'));
    window.localStorage.setItem(`cowork.deckCopies.${DECK.id}`, JSON.stringify({
      pptx: { format: 'pptx', status: 'ready', prompt, before: 0, startedAt: Date.now() - 60_000, finishedAt: Date.now(), card: pptx },
    }));
    render(<Page chat={[]} startCopy={sendToChat()} />);
    await waitFor(() => expect(mocks.fetchArtifacts).toHaveBeenCalled());
    await waitFor(async () => {
      await closeMenu();
      expect(await rows()).toEqual(['PDFInstantSave', 'PowerPointReadyDownload', 'Google SlidesAbout a minuteMake']);
    });
    expect(screen.queryByText(/The deck changed after your last copies/)).toBeNull();
  });

  it('closes the message when Open in Google Slides is used', async () => {
    const link = 'https://docs.google.com/presentation/d/abcdefghijklmnopqrstuvwxyz/edit';
    const startCopy = sendToChat();
    const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Google Slides/ }));
    const slidesPrompt = deckCopyPrompt(DECK, 'google-slides');
    rerender(<Page chat={[{ role: 'user', content: slidesPrompt }, { role: '_streaming' }]} startCopy={startCopy} />);
    rerender(<Page chat={[{ role: 'user', content: slidesPrompt }, { ...madeIt, content: `Here it is: ${link}` }]} startCopy={startCopy} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open in Google Slides' }));
    expect(mocks.host.openExternal).toHaveBeenCalledWith(link);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('a message from a menu outside Share', () => {
  function OutsideShare({ entryWay }) {
    const deck = useDeckExport({
      artifact: DECK, workspace: { capabilities: { deckExports: ALL } }, iframeRef: { current: null },
      chatLive: false, chatMessages: null, chatConversationId: null, canStartCopy: true, startCopy: vi.fn(), countInChat: () => 0,
    });
    return (
      <ToastProvider>
        {entryWay === 'download'
          ? <DeckDownloadMenu deck={deck} html={{ onDownload: vi.fn() }} />
          : <DeckExportMenu deck={deck} entry="share" />}
        <DeckMenuToasts deck={deck} />
        <div data-testid="share-row"><DeckExportResult notice={deck.notice} onClose={deck.dismissNotice} /></div>
      </ToastProvider>
    );
  }

  it('shows where the click was, as a toast, and not in the Share row', async () => {
    render(<OutsideShare entryWay="download" />);
    await userEvent.click(screen.getByRole('button', { name: /download options/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^PDF/ }));
    expect(await screen.findByText(/isn't ready to print/)).toBeInTheDocument();
    expect(screen.getByTestId('share-row')).toBeEmptyDOMElement();
  });

  it('stays in the Share row when the click was in Share', async () => {
    render(<OutsideShare entryWay="share" />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^PDF/ }));
    expect(screen.getByTestId('share-row').textContent).toMatch(/isn't ready to print/);
  });
});

describe('a finished copy used from the menu', () => {
  it('records the download and the way in it came from', async () => {
    mocks.fetchArtifacts.mockResolvedValue([{ slug: DECK.slug, mtime: 1000 }, { slug: 'retro-copy', mtime: 1200 }]);
    window.localStorage.setItem(`cowork.deckCopies.${DECK.id}`, JSON.stringify({
      pptx: { format: 'pptx', status: 'ready', prompt, before: 0, startedAt: Date.now() - 60_000, finishedAt: Date.now(), card: pptx },
    }));
    render(<Page chat={[]} startCopy={sendToChat()} way="download" />);
    await waitFor(async () => {
      await closeMenu();
      expect(await rows(/download options/i)).toContain('PowerPointReadyDownload');
    });
    await userEvent.click(screen.getByRole('menuitem', { name: /^PowerPoint/ }));
    await waitFor(() => expect(mocks.reportDownloaded).toHaveBeenCalledWith(
      DECK, { entry: 'viewer', kind: 'deck_export', format: 'pptx', exportFrom: 'download_menu', copyAction: 'download' },
    ));
  });
});
