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
  host: { isWeb: false, oauthConnect: vi.fn(async () => ({ ok: true })), openExternal: vi.fn(async () => undefined) },
  trackDataSourceConnected: vi.fn(),
}));
vi.mock('../../../api', () => ({ fetchDatasources: mocks.fetchDatasources }));
vi.mock('../../../../platform/host', () => ({ host: mocks.host }));
vi.mock('../../../lib/analytics', () => ({ trackDataSourceConnected: mocks.trackDataSourceConnected }));
vi.mock('../../../lib/artifactShareAnalytics', () => ({ reportDownloaded: mocks.reportDownloaded }));
vi.mock('../../../lib/artifactDownload', () => ({ saveArtifactFile: mocks.saveArtifactFile }));

import { DeckExportMenu } from './DeckExportMenu';
import { useDeckExport } from './useDeckExport';
import { deckCopyPrompt } from '../../../lib/deckExport';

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
  return <DeckExportMenu {...deck} />;
}

async function pick(label) {
  await userEvent.click(screen.getByRole('button', { name: /export/i }));
  await userEvent.click(await screen.findByRole('menuitem', { name: new RegExp(label) }));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DeckExportMenu', () => {
  it('lists PDF, PowerPoint and Google Slides, and no Word', async () => {
    render(<Harness startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'PDF', 'PowerPointAbout a minute', 'Google SlidesAbout a minute',
    ]);
  });

  it('asks the preview frame to print for PDF, and records it', async () => {
    const frameWindow = { postMessage: vi.fn() };
    render(<Harness startCopy={vi.fn()} frameWindow={frameWindow} />);
    await pick('PDF');
    expect(frameWindow.postMessage).toHaveBeenCalledWith({ source: 'anton-preview-parent', type: 'print' }, '*');
    expect(mocks.reportDownloaded).toHaveBeenCalledWith(DECK, { entry: 'viewer', kind: 'deck_export', format: 'pdf' });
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
  });

  it('follows a PowerPoint copy through the chat to Download', async () => {
    const startCopy = vi.fn(async () => true);
    const prompt = deckCopyPrompt(DECK, 'pptx');
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('PowerPoint');

    expect(startCopy).toHaveBeenCalledWith(prompt, expect.objectContaining({ recount: expect.any(Function) }));
    const button = screen.getByRole('button', { name: /Making PowerPoint/ });
    expect(button).toBeDisabled();
    expect(mocks.reportDownloaded).toHaveBeenCalledWith(DECK, { entry: 'viewer', kind: 'deck_export', format: 'pptx' });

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

  it('says so when the copy cannot start', async () => {
    render(<Harness startCopy={vi.fn(async () => false)} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Couldn't start the copy/));
    expect(screen.getByRole('button', { name: /^Export/ })).not.toBeDisabled();
    expect(mocks.reportDownloaded).not.toHaveBeenCalled();
  });

  it('offers to connect Google Drive, or PowerPoint instead, when Drive is not connected', async () => {
    mocks.fetchDatasources.mockResolvedValueOnce({ connections: [{ engine: 'slack' }] });
    const startCopy = vi.fn(async () => true);
    render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Connect Google Drive to put this deck/));
    expect(startCopy).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Get PowerPoint instead' }));
    expect(startCopy).toHaveBeenCalledWith(deckCopyPrompt(DECK, 'pptx'), expect.anything());
  });

  it('connects Google Drive and asks to pick Google Slides again', async () => {
    mocks.fetchDatasources.mockResolvedValueOnce({ connections: [] });
    render(<Harness startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');
    await userEvent.click(await screen.findByRole('button', { name: 'Connect Google Drive' }));

    expect(mocks.host.oauthConnect).toHaveBeenCalledWith({ engine: 'google_drive', name: '' });
    expect(mocks.trackDataSourceConnected).toHaveBeenCalledWith('google_drive');
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Choose Google Slides again/));
  });

  it('starts the Google Slides copy when Drive is connected', async () => {
    const startCopy = vi.fn(async () => true);
    render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');
    await waitFor(() => expect(startCopy).toHaveBeenCalledWith(deckCopyPrompt(DECK, 'google-slides'), expect.anything()));
    expect(screen.getByRole('button', { name: /Making Google Slides/ })).toBeDisabled();
  });

  it('lists only PDF in a viewer with no agent to make a copy', async () => {
    render(<Harness canStartCopy={false} startCopy={vi.fn()} frameWindow={{ postMessage: vi.fn() }} />);
    await userEvent.click(screen.getByRole('button', { name: /export/i }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['PDF']);
  });

  it('holds Get PowerPoint instead while the deck\'s chat is busy', async () => {
    mocks.fetchDatasources.mockResolvedValueOnce({ connections: [] });
    const startCopy = vi.fn(async () => true);
    const { rerender } = render(<Harness startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    await pick('Google Slides');
    await screen.findByRole('button', { name: 'Get PowerPoint instead' });
    rerender(<Harness chatLive startCopy={startCopy} frameWindow={{ postMessage: vi.fn() }} />);
    expect(screen.getByRole('button', { name: 'Get PowerPoint instead' })).toBeDisabled();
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
});

