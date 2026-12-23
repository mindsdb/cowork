// An earlier copy offered when the agent changed nothing: judged against the
// deck the copy was asked for, and only when the copy is newer than it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  fetchDatasources: vi.fn(async () => ({ connections: [{ engine: 'google_drive' }] })),
  fetchOAuthCatalogue: vi.fn(async () => [{ engine: 'google_drive', status: 'available' }]),
  fetchArtifacts: vi.fn(async () => []),
}));
vi.mock('../../../api', () => ({
  fetchDatasources: mocks.fetchDatasources, fetchOAuthCatalogue: mocks.fetchOAuthCatalogue, fetchArtifacts: mocks.fetchArtifacts,
}));
vi.mock('../../../../platform/host', () => ({ host: { isWeb: false, openExternal: vi.fn() } }));
vi.mock('../../../lib/analytics', () => ({ trackDataSourceConnected: vi.fn() }));
vi.mock('../../../lib/artifactShareAnalytics', () => ({ reportDownloaded: vi.fn() }));
vi.mock('../../../lib/artifactDownload', () => ({ saveArtifactFile: vi.fn(async () => true) }));

import { DeckExportMenu, DeckExportResult } from './DeckExportMenu';
import { useDeckExport } from './useDeckExport';
import { deckCopyPrompt } from '../../../lib/deckExport';
import { ConversationTranscriptsContext } from '../../../lib/chatTranscriptContext';

const A = { id: 'a'.repeat(32), slug: 'retro', title: 'Retro', projectId: 'p1' };
const B = { id: 'b'.repeat(32), slug: 'budget', title: 'Budget', projectId: 'p1' };
const ALL = ['pdf', 'pptx', 'google-slides'];

function Harness({ artifact, chat, viewer = null, startCopy }) {
  const lookup = (id) => (id === 'chat-1' ? { conversationId: 'chat-1', messages: chat } : null);
  return (
    <ConversationTranscriptsContext.Provider value={lookup}>
      <Viewer artifact={artifact} viewer={viewer} startCopy={startCopy} />
    </ConversationTranscriptsContext.Provider>
  );
}
function Viewer({ artifact, viewer, startCopy }) {
  const deck = useDeckExport({
    artifact, workspace: { capabilities: { deckExports: ALL } }, iframeRef: { current: { contentWindow: { postMessage() {} } } },
    chatLive: false, chatMessages: viewer, canStartCopy: true, startCopy, countInChat: () => 0,
  });
  return (
    <>
      <DeckExportMenu deck={deck} entry="share" />
      <DeckExportResult notice={deck.notice} onClose={deck.dismissNotice} />
    </>
  );
}
const sendTo = (count) => vi.fn(async (_p, { recount, onTarget }) => { recount(count); onTarget('chat-1'); return true; });
async function pick(label) {
  await userEvent.click(screen.getByRole('button', { name: /export/i }));
  await userEvent.click(await screen.findByRole('menuitem', { name: new RegExp(label) }));
}
const pptx = { ext: 'pptx', slug: 'retro-pptx', serveUrl: '/s/retro.pptx' };
const prompt = deckCopyPrompt(A, 'pptx');
const before = [{ role: 'user', content: prompt }, { role: 'assistant', steps: [{ badge: 'Artifact', data: pptx }] }];
const said = { role: 'assistant', content: 'The copy is already up to date.' };

afterEach(() => { cleanup(); vi.clearAllMocks(); window.localStorage.clear(); });

describe('the earlier copy a copy turn left alone', () => {
  it('is judged against the deck the copy was asked for, though the viewer shows another', async () => {
    // The asked-for deck changed after the copy (2000 > 1200); the one shown did not (1000).
    mocks.fetchArtifacts.mockResolvedValue([{ ...A, mtime: 2000 }, { ...B, mtime: 1000 }, { ...pptx, mtime: 1200 }]);
    const send = sendTo(1);
    const { rerender } = render(<Harness artifact={A} chat={before} startCopy={send} />);
    await pick('PowerPoint');
    rerender(<Harness artifact={A} chat={[...before, { role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={send} />);
    rerender(<Harness artifact={B} chat={[...before, { role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={send} />);
    rerender(<Harness artifact={B} chat={[...before, { role: 'user', content: prompt }, said]} startCopy={send} />);
    // Another deck shown: its menu offers its own copies, not this one's.
    expect(screen.getByRole('button', { name: /^Export/ })).toBeInTheDocument();
    rerender(<Harness artifact={A} chat={[...before, { role: 'user', content: prompt }, said]} startCopy={send} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/See this deck's chat/));
    expect(mocks.fetchArtifacts).toHaveBeenCalledWith({ projectId: 'p1' });
    expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
  });

  it("isn't offered when the deck changed in the same second", async () => {
    mocks.fetchArtifacts.mockResolvedValue([{ ...A, mtime: 1200 }, { ...pptx, mtime: 1200 }]);
    const send = sendTo(1);
    const { rerender } = render(<Harness artifact={A} chat={before} startCopy={send} />);
    await pick('PowerPoint');
    rerender(<Harness artifact={A} chat={[...before, { role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={send} />);
    rerender(<Harness artifact={A} chat={[...before, { role: 'user', content: prompt }, said]} startCopy={send} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/See this deck's chat/));
  });

  it('stays Making… while the earlier copy is checked, then offers it', async () => {
    let release;
    mocks.fetchArtifacts.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve([{ ...A, mtime: 1000 }, { ...pptx, mtime: 1200 }]);
    }));
    const send = sendTo(1);
    const { rerender } = render(<Harness artifact={A} chat={before} startCopy={send} />);
    await pick('PowerPoint');
    rerender(<Harness artifact={A} chat={[...before, { role: 'user', content: prompt }, { role: '_streaming' }]} startCopy={send} />);
    rerender(<Harness artifact={A} chat={[...before, { role: 'user', content: prompt }, said]} startCopy={send} />);
    await waitFor(() => expect(mocks.fetchArtifacts).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: /Making PowerPoint/ })).toBeInTheDocument();
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/PowerPoint ready/));
    expect(screen.getByRole('button', { name: /^Export/ })).toBeInTheDocument();
  });
});
