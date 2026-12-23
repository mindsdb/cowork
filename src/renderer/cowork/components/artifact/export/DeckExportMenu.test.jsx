/*
 * A slide deck's Export end to end in the viewer's terms: the menu, the
 * print request to the preview frame, and a copy followed through the deck's
 * chat to the message it ends on. The chat is a prop here, as the viewer
 * hands it over; only the analytics and the save transport are mocked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  reportDownloaded: vi.fn(),
  saveArtifactFile: vi.fn(async () => true),
  fetchDatasources: vi.fn(async () => ({ connections: [{ engine: 'google_drive' }] })),
  fetchOAuthCatalogue: vi.fn(async () => [{ engine: 'google_drive', status: 'available' }]),
  fetchArtifacts: vi.fn(async () => []),
  host: { isWeb: false, oauthConnect: vi.fn(async () => ({ ok: true })), openExternal: vi.fn(async () => undefined) },
  trackDataSourceConnected: vi.fn(),
}));
vi.mock('../../../api', () => ({
  fetchDatasources: mocks.fetchDatasources, fetchOAuthCatalogue: mocks.fetchOAuthCatalogue, fetchArtifacts: mocks.fetchArtifacts,
}));
vi.mock('../../../../platform/host', () => ({ host: mocks.host }));
vi.mock('../../../lib/analytics', () => ({ trackDataSourceConnected: mocks.trackDataSourceConnected }));
vi.mock('../../../lib/artifactShareAnalytics', () => ({ reportDownloaded: mocks.reportDownloaded }));
vi.mock('../../../lib/artifactDownload', () => ({ saveArtifactFile: mocks.saveArtifactFile }));

import { DeckExportMenu, DeckExportResult } from './DeckExportMenu';
import { useDeckExport } from './useDeckExport';
import { deckCopyPrompt } from '../../../lib/deckExport';
import { ConversationTranscriptsContext } from '../../../lib/chatTranscriptContext';

const DECK = { id: 'a'.repeat(32), slug: 'retro-aaaaaaaa', title: 'Retro' };
const ALL = ['pdf', 'pptx', 'google-slides'];

function Harness({ formats = ALL, chatLive = false, chatMessages = [], canStartCopy = true, startCopy, frameWindow }) {
  const iframeRef = { current: frameWindow === null ? null : { contentWindow: frameWindow } };
  const deck = useDeckExport({
    artifact: DECK,
    workspace: { capabilities: { deckExports: formats } },
    iframeRef,
    chatLive,
    chatMessages,
    canStartCopy,
    startCopy,
    countInChat: () => 0,
  });
  return (
    <>
      <DeckExportMenu deck={deck} entry="share" />
      <DeckExportResult notice={deck.notice} onClose={deck.dismissNotice} />
    </>
  );
}

async function pick(label) {
  await userEvent.click(screen.getByRole('button', { name: /export/i }));
  await userEvent.click(await screen.findByRole('menuitem', { name: new RegExp(label) }));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe('DeckExportMenu', () => {
  it('lists PDF, PowerPoint and Google Slides, and no Word', async () => {
    render(<Harness startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'PDFInstantSave', 'PowerPointAbout a minuteMake', 'Google SlidesAbout a minuteMake',
    ]);
  });

  it('leaves out Google Slides where Google Drive cannot be connected', async () => {
    mocks.fetchOAuthCatalogue.mockResolvedValueOnce([{ engine: 'google_drive', status: 'needs_config' }]);
    mocks.fetchDatasources.mockResolvedValueOnce({ connections: [{ engine: 'slack' }] });
    render(<Harness startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await waitFor(() => expect(mocks.fetchDatasources).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['PDFInstantSave', 'PowerPointAbout a minuteMake']);
  });

  it('keeps Google Slides where only a connection the catalogue does not count reaches Drive', async () => {
    mocks.fetchOAuthCatalogue.mockResolvedValueOnce([{ engine: 'google_drive', status: 'needs_config' }]);
    mocks.fetchDatasources.mockResolvedValueOnce({ connections: [{ engine: 'google_drive' }] });
    render(<Harness startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await waitFor(() => expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'PDFInstantSave', 'PowerPointAbout a minuteMake', 'Google SlidesAbout a minuteMake',
    ]));
  });

  it('holds Google Slides back until it is known whether Drive can be connected', async () => {
    let answer;
    mocks.fetchOAuthCatalogue.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    render(<Harness startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      'PDFInstantSave', 'PowerPointAbout a minuteMake',
    ]);
    answer([{ engine: 'google_drive', status: 'available' }]);
    await waitFor(() => expect(screen.getAllByRole('menuitem')).toHaveLength(3));
  });

  it('offers Google Slides after a few seconds when the Drive answer never comes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.fetchOAuthCatalogue.mockReturnValueOnce(new Promise(() => {}));
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      render(<Harness startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
      await vi.advanceTimersByTimeAsync(5_000);
      await user.click(screen.getByRole('button', { name: /export/i }));
      expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
        'PDFInstantSave', 'PowerPointAbout a minuteMake', 'Google SlidesAbout a minuteMake',
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps Google Slides when the connector list cannot be read', async () => {
    mocks.fetchOAuthCatalogue.mockRejectedValueOnce(new Error('offline'));
    render(<Harness startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await waitFor(() => expect(mocks.fetchOAuthCatalogue).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'PDFInstantSave', 'PowerPointAbout a minuteMake', 'Google SlidesAbout a minuteMake',
    ]);
  });

  it('asks the preview frame to print for PDF, and records it', async () => {
    const frameWindow = { postMessage: vi.fn() };
    render(<Harness startCopy={vi.fn()} frameWindow={frameWindow} />);
    await pick('PDF');
    expect(frameWindow.postMessage).toHaveBeenCalledWith({ source: 'anton-preview-parent', type: 'print' }, '*');
    expect(mocks.reportDownloaded).toHaveBeenCalledWith(DECK, { entry: 'viewer', kind: 'deck_export', format: 'pdf', exportFrom: 'share' });
  });

  it('says so when there is no frame to print yet', async () => {
    render(<Harness startCopy={vi.fn()} frameWindow={null} />);
    await pick('PDF');
    expect(screen.getByRole('status').textContent).toMatch(/isn't ready to print/);
  });

  it('keeps the copies off while the chat runs another turn', async () => {
    render(<Harness chatLive startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    expect(await screen.findByRole('menuitem', { name: /PowerPoint/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: /^PDF/ })).not.toHaveAttribute('aria-disabled', 'true');
    // A screen reader hears why, not just that it is off.
    expect(screen.getByRole('menuitem', { name: 'PowerPoint, Available when the current task finishes' })).toBeInTheDocument();
  });

  it('follows a PowerPoint copy through the chat to Download', async () => {
    const startCopy = vi.fn(async () => true);
    const prompt = deckCopyPrompt(DECK, 'pptx');
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('PowerPoint');

    expect(startCopy).toHaveBeenCalledWith(prompt, expect.objectContaining({ recount: expect.any(Function) }));
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
    expect(mocks.reportDownloaded).toHaveBeenCalledWith(DECK, { entry: 'viewer', kind: 'deck_export', format: 'pptx', exportFrom: 'share', copyAction: 'make' });

    const pptx = { ext: 'pptx', slug: 'retro-pptx', serveUrl: '/s/retro.pptx', draftUrl: '/d/retro.pptx' };
    rerender(<Harness chatLive chatMessages={[{ role: 'user', content: prompt }]} startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    rerender(<Harness
      chatLive={false}
      chatMessages={[{ role: 'user', content: prompt }, { role: 'assistant', steps: [{ badge: 'Artifact', data: pptx }] }]}
      startCopy={startCopy}
      frameWindow={{ postMessage: vi.fn() }}
    />);

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/));
    expect(screen.getByRole('button', { name: /^Export/ })).not.toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(mocks.saveArtifactFile).toHaveBeenCalledWith(pptx);
  });

  // Asked again, the agent may find its earlier copy up to date and change nothing.
  it.each([
    ['newer than the deck', 1200, /PowerPoint ready/],
    ['older than the deck', 900, /See this deck's chat/],
  ])('offers an earlier copy the turn left alone only when it is %s', async (_, copyAt, shown) => {
    const startCopy = vi.fn(async () => true);
    const prompt = deckCopyPrompt(DECK, 'pptx');
    const pptx = { ext: 'pptx', slug: 'retro-pptx', serveUrl: '/s/retro.pptx' };
    mocks.fetchArtifacts.mockResolvedValueOnce([{ ...DECK, mtime: 1000 }, { ...pptx, mtime: copyAt }]);
    const before = [{ role: 'user', content: prompt }, { role: 'assistant', steps: [{ badge: 'Artifact', data: pptx }] }];
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('PowerPoint');
    rerender(<Harness chatLive chatMessages={[...before, { role: 'user', content: prompt }]} startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    rerender(<Harness
      chatMessages={[...before, { role: 'user', content: prompt }, { role: 'assistant', content: 'The copy is already up to date.' }]}
      startCopy={startCopy}
      frameWindow={{ postMessage: vi.fn() }}
    />);

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(shown));
    expect(mocks.fetchArtifacts).toHaveBeenCalled();
  });

  it('offers Try again when the copy fails, and the deck stays as it was', async () => {
    const startCopy = vi.fn(async () => true);
    const prompt = deckCopyPrompt(DECK, 'pptx');
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('PowerPoint');
    rerender(<Harness chatLive chatMessages={[{ role: 'user', content: prompt }]} startCopy={startCopy} />);
    rerender(<Harness
      chatMessages={[{ role: 'user', content: prompt }, { role: 'error', content: 'boom' }]}
      startCopy={startCopy}
    />);

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Couldn't make the copy/));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(startCopy).toHaveBeenCalledTimes(2);
  });

  it('offers Try again at once when the chat asks for a model provider', async () => {
    const startCopy = vi.fn(async () => true);
    const prompt = deckCopyPrompt(DECK, 'pptx');
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('PowerPoint');
    rerender(<Harness chatLive chatMessages={[{ role: 'user', content: prompt }]} startCopy={startCopy} />);
    rerender(<Harness chatMessages={[{ role: 'user', content: prompt }, { role: 'provider_required' }]} startCopy={startCopy} />);

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Couldn't make the copy/));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  it('says so when the copy cannot start', async () => {
    render(<Harness startCopy={vi.fn(async () => false)} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Couldn't start the copy/));
    expect(screen.getByRole('button', { name: /^Export/ })).not.toBeDisabled();
    expect(mocks.reportDownloaded).not.toHaveBeenCalled();
  });

  it('says Google Slides needs Google Drive, and connects it from its row', async () => {
    mocks.fetchDatasources.mockResolvedValue({ connections: [{ engine: 'slack' }] });
    const startCopy = vi.fn(async () => true);
    render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await waitFor(() => expect(mocks.fetchDatasources).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: /Google Slides/ }).textContent).toBe('Google SlidesNeeds Google DriveConnect'));
    await userEvent.click(screen.getByRole('menuitem', { name: /Google Slides/ }));

    expect(startCopy).not.toHaveBeenCalled();
    expect(mocks.host.oauthConnect).toHaveBeenCalledWith({ engine: 'google_drive', name: '' });
    expect(mocks.trackDataSourceConnected).toHaveBeenCalledWith('google_drive');
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Choose Google Slides again/));
    mocks.fetchDatasources.mockReset();
    mocks.fetchDatasources.mockImplementation(async () => ({ connections: [{ engine: 'google_drive' }] }));
  });

  it('offers to connect Google Drive, or PowerPoint instead, when Drive went away since the menu was read', async () => {
    mocks.fetchDatasources
      .mockResolvedValueOnce({ connections: [{ engine: 'google_drive' }] })
      .mockResolvedValueOnce({ connections: [{ engine: 'slack' }] });
    const startCopy = vi.fn(async () => true);
    render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await waitFor(() => expect(mocks.fetchDatasources).toHaveBeenCalledTimes(1));
    await pick('Google Slides');

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Connect Google Drive to put this deck/));
    expect(startCopy).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Get PowerPoint instead' }));
    expect(startCopy).toHaveBeenCalledWith(deckCopyPrompt(DECK, 'pptx'), expect.anything());
  });

  it('holds Get PowerPoint instead while the deck\'s chat is busy', async () => {
    mocks.fetchDatasources
      .mockResolvedValueOnce({ connections: [{ engine: 'google_drive' }] })
      .mockResolvedValueOnce({ connections: [] });
    const startCopy = vi.fn(async () => true);
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await waitFor(() => expect(mocks.fetchDatasources).toHaveBeenCalledTimes(1));
    await pick('Google Slides');
    await screen.findByRole('button', { name: 'Get PowerPoint instead' });
    rerender(<Harness chatLive startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    expect(screen.getByRole('button', { name: 'Get PowerPoint instead' })).toBeDisabled();
  });

  it('starts the Google Slides copy when Drive is connected', async () => {
    const startCopy = vi.fn(async () => true);
    render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');
    await waitFor(() => expect(startCopy).toHaveBeenCalledWith(deckCopyPrompt(DECK, 'google-slides'), expect.anything()));
    expect(screen.getByRole('button', { name: /Making Google Slides/ })).toBeInTheDocument();
  });

  it('lists only PDF in a viewer with no agent to make a copy', async () => {
    render(<Harness canStartCopy={false} startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['PDFInstantSave']);
  });

  it('offers Open in Google Slides when the Google Slides copy is made', async () => {
    const startCopy = vi.fn(async () => true);
    const prompt = deckCopyPrompt(DECK, 'google-slides');
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');
    await waitFor(() => expect(startCopy).toHaveBeenCalled());
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz_012345';
    rerender(<Harness chatLive chatMessages={[{ role: 'user', content: prompt }]} startCopy={startCopy} />);
    rerender(<Harness
      chatMessages={[{ role: 'user', content: prompt }, { role: 'assistant', content: `Done: https://docs.google.com/presentation/d/${id}/edit` }]}
      startCopy={startCopy}
    />);

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/in Google Drive as Google Slides/));
    await userEvent.click(screen.getByRole('button', { name: 'Open in Google Slides' }));
    expect(mocks.host.openExternal).toHaveBeenCalledWith(`https://docs.google.com/presentation/d/${id}/edit`);
  });

  it('says Google Slides was not made when the turn gave only the PowerPoint', async () => {
    const startCopy = vi.fn(async () => true);
    const prompt = deckCopyPrompt(DECK, 'google-slides');
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');
    await waitFor(() => expect(startCopy).toHaveBeenCalled());
    const pptx = { ext: 'pptx', slug: 'retro-pptx' };
    rerender(<Harness chatLive chatMessages={[{ role: 'user', content: prompt }]} startCopy={startCopy} />);
    rerender(<Harness
      chatMessages={[{ role: 'user', content: prompt }, { role: 'assistant', steps: [{ badge: 'Artifact', data: pptx }] }]}
      startCopy={startCopy}
    />);

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Google Slides couldn't be made/));
    expect(screen.queryByRole('button', { name: 'Open in Google Slides' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
  });

  describe('following the copy\'s own chat', () => {
    // The Live Artifacts page: the viewer follows no chat once it is closed
    // or shows another deck, so the copy's chat comes from the app's tasks.
    function Page({ chat, startCopy, viewerMessages = null }) {
      const lookup = (id) => (id === 'chat-1' ? { conversationId: 'chat-1', messages: chat } : null);
      return (
        <ConversationTranscriptsContext.Provider value={lookup}>
          <Harness chatMessages={viewerMessages} startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />
        </ConversationTranscriptsContext.Provider>
      );
    }
    const sendTo = (count = 0) => vi.fn(async (_prompt, { recount, onTarget }) => {
      recount(count);
      onTarget('chat-1');
      return true;
    });
    const prompt = deckCopyPrompt(DECK, 'pptx');
    const pptx = (slug, at) => ({ role: 'assistant', content: 'ok', steps: [{ badge: 'Artifact', completedAt: at, data: { ext: 'pptx', slug } }] });

    it('ends on its own turn though the viewer follows no chat', async () => {
      const startCopy = sendTo();
      const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
      await pick('PowerPoint');
      rerender(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
      rerender(<Page chat={[{ role: 'user', content: prompt }, pptx('new', Date.now())]} startCopy={startCopy} />);

      await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/));
      await userEvent.click(screen.getByRole('button', { name: 'Download' }));
      expect(mocks.saveArtifactFile).toHaveBeenCalledWith({ ext: 'pptx', slug: 'new' });
    });

    it('waits behind a busy chat until its queued prompt has run', async () => {
      const startCopy = sendTo();
      const other = { role: 'user', content: 'something else' };
      const { rerender } = render(<Page chat={[other, { role: '_streaming' }]} startCopy={startCopy} />);
      await pick('PowerPoint');
      rerender(<Page chat={[other, { role: 'assistant', content: 'done with that' }]} startCopy={startCopy} />);
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
      expect(screen.getByRole('status').textContent).not.toMatch(/See this deck's chat/);

      rerender(<Page chat={[other, { role: 'assistant', content: 'done with that' }, { role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
      rerender(<Page chat={[other, { role: 'assistant', content: 'done with that' }, { role: 'user', content: prompt }, pptx('new', Date.now())]} startCopy={startCopy} />);
      await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/));
    });

    it('takes its own file whatever the clocks say', async () => {
      // A browser clock minutes fast: the server stamps the new file before the click.
      const startCopy = sendTo();
      const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
      await pick('PowerPoint');
      rerender(<Page chat={[{ role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
      rerender(<Page chat={[{ role: 'user', content: prompt }, pptx('new', Date.now() - 5 * 60_000)]} startCopy={startCopy} />);

      await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/));
      await userEvent.click(screen.getByRole('button', { name: 'Download' }));
      expect(mocks.saveArtifactFile).toHaveBeenCalledWith({ ext: 'pptx', slug: 'new' });
    });

    it('is not ended by an earlier copy that failed, loaded after the click', async () => {
      const startCopy = sendTo(0);
      const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
      await pick('PowerPoint');
      rerender(<Page chat={[{ role: 'user', content: prompt }, { role: 'error', content: 'boom' }]} startCopy={startCopy} />);
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    });

    it('never offers an earlier copy\'s file or ending', async () => {
      const startCopy = sendTo(0);
      const yesterday = Date.now() - 86_400_000;
      const old = [{ role: 'user', content: prompt }, pptx('OLD-yesterday', yesterday)];
      const failedOld = [{ role: 'user', content: prompt }, { role: 'error', content: 'boom' }];
      const { rerender } = render(<Page chat={[]} startCopy={startCopy} />);
      await pick('PowerPoint');
      rerender(<Page chat={[...failedOld, ...old]} startCopy={startCopy} />);
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
      rerender(<Page chat={[...old]} startCopy={startCopy} />);
      expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();

      rerender(<Page chat={[...old, { role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={startCopy} />);
      rerender(<Page chat={[...old, { role: 'user', content: prompt }, pptx('new', Date.now())]} startCopy={startCopy} />);
      await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/));
      await userEvent.click(screen.getByRole('button', { name: 'Download' }));
      expect(mocks.saveArtifactFile).toHaveBeenCalledWith({ ext: 'pptx', slug: 'new' });
    });
  });
});

