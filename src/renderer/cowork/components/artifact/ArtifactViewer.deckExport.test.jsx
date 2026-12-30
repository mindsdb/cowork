/*
 * A slide deck's copy outlives the viewer that asked for it: the agent keeps
 * making it after the viewer closes, so the next open must show the copy in
 * the making, or the message it ended on. The menu and each kind of ending are
 * covered in export/DeckExportMenu.test.jsx.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  saveArtifactFile: vi.fn(async () => true),
  workspace: {
    supported: true, mode: 'preview', setMode: vi.fn(), source: null, dirty: false, draft: '',
    currentRevision: { id: 'r1' }, revisions: [],
    capabilities: { role: 'owner', canEdit: true, deckExports: ['pdf', 'pptx'] },
    capabilitiesFromServer: true, commentsReady: false, status: 'ready', error: '', conflict: null, repair: null,
    load: vi.fn(async () => {}), save: vi.fn(), discard: vi.fn(), compareRevision: vi.fn(),
    refreshRepair: vi.fn(), addressWithAgent: vi.fn(), cancelRepair: vi.fn(),
    releaseRepairsForComment: vi.fn(async () => {}),
  },
}));

vi.mock('../../api', () => ({
  allocateConversationId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  artifactServeUrl: vi.fn(),
  fetchArtifacts: vi.fn(async () => []),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchOAuthCatalogue: vi.fn(async () => []),
  mountArtifactPreview: vi.fn(),
  previewArtifact: vi.fn(),
  sendablePicks: () => ({ sendsPicks: false, model: null, reasoningEffort: null }),
  submitArtifactCheck: vi.fn(),
  unpublishArtifact: vi.fn(),
}));
vi.mock('../../lib/artifactsStore', () => ({
  deleteArtifactAndSync: vi.fn(),
  noteArtifactRenamed: vi.fn(),
  onArtifactRenamed: () => () => {},
}));
vi.mock('../../lib/artifactDownload', () => ({
  downloadArtifactFile: vi.fn(async () => true),
  saveArtifactFile: mocks.saveArtifactFile,
}));
vi.mock('../../lib/artifactShareAnalytics', async (importOriginal) => ({
  ...(await importOriginal()),
  reportDownloaded: vi.fn(),
}));
vi.mock('../../lib/artifactWorkspaceApi', () => ({
  canUseArtifactWorkspace: () => true,
  loadArtifactDraftDocument: vi.fn(async () => ({
    content: '<html><body>Deck</body></html>', contentType: 'text/html', isHtml: true,
  })),
  loadArtifactDraftText: vi.fn(),
  loadArtifactRevisions: vi.fn(async () => ({ revisions: [{ id: 'r1' }] })),
}));
vi.mock('../../../platform/host', () => ({
  getAccessToken: () => Promise.resolve(null),
  host: {
    isElectron: false,
    isWeb: true,
    isMac: () => false,
    isLocalApiOrigin: () => false,
    getApiOrigin: () => 'https://cowork.example',
    openExternal: vi.fn(),
    openPath: vi.fn(),
  },
}));
vi.mock('./publish/usePublish', () => ({
  usePublish: () => ({ publishedUrl: '', accessMode: 'public', artifactKey: '', busy: false }),
}));
// Export sits beside Share, in the slot these buttons are given.
vi.mock('../share/ArtifactShareButton', () => ({
  ArtifactShareButton: ({ headerAction }) => headerAction,
  SharedArtifactButton: ({ headerAction }) => headerAction,
}));
vi.mock('./comments', () => ({
  useArtifactComments: () => ({ threads: [], viewer: null, unreadCount: 0, setStatus: vi.fn() }),
  useArtifactCommentLayer: () => ({ mode: false, anchorStates: {}, onIframeLoad: vi.fn(), exitMode: vi.fn() }),
  CommentsPanel: () => null,
  CommentsToolbar: () => null,
}));
vi.mock('./workspace/useArtifactWorkspace', () => ({ useArtifactWorkspace: () => mocks.workspace }));

import { ArtifactViewer } from './ArtifactViewer';
import { viewerSession } from './viewerSession';
import { deckCopyPrompt } from '../../lib/deckExport';
import { ChatTranscriptContext, ConversationTranscriptsContext, transcriptLookup } from '../../lib/chatTranscriptContext';

const DECK = {
  id: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa',
  projectId: 'proj-1',
  slug: 'retro',
  title: 'Retro',
  type: 'html-app',
  ext: '.html',
  path: '/artifacts/retro/index.html',
  canonicalPath: '/artifacts/retro/index.html',
  draftUrl: '/api/v1/artifacts/drafts/proj-1/aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa/index.html',
};
const PROMPT = deckCopyPrompt(DECK, 'pptx');
const PPTX = { ext: 'pptx', slug: 'retro-pptx', serveUrl: '/s/retro.pptx' };
const RUNNING = [{ role: 'user', content: PROMPT }, { role: '_streaming' }];
const DONE = [{ role: 'user', content: PROMPT }, { role: 'assistant', steps: [{ badge: 'Artifact', data: PPTX }] }];

/** The viewer inside chat `conv-1`, as ChatView keeps it mounted. */
function inChat(open, messages) {
  return (
    <ChatTranscriptContext.Provider value={{ conversationId: 'conv-1', messages }}>
      <ArtifactViewer
        open={open}
        artifact={open ? DECK : null}
        onClose={vi.fn()}
        conversationId="conv-1"
        onAddressWithAgent={async () => true}
      />
    </ChatTranscriptContext.Provider>
  );
}

/** The viewer on the Live Artifacts page, over the app's task list. */
function onPage(open, messages, resolveRepairConversation) {
  return (
    <ConversationTranscriptsContext.Provider value={transcriptLookup([{ id: 'origin-chat', messages }])}>
      <ArtifactViewer
        open={open}
        artifact={open ? DECK : null}
        onClose={vi.fn()}
        resolveRepairConversation={resolveRepairConversation}
        onAddressWithAgent={async () => true}
      />
    </ConversationTranscriptsContext.Provider>
  );
}

async function pickPowerPoint() {
  await userEvent.click(await screen.findByRole('button', { name: /^Export/ }));
  await userEvent.click(await screen.findByRole('menuitem', { name: /PowerPoint/ }));
}

const making = () => screen.findByRole('button', { name: /Making PowerPoint/ });

async function expectReady() {
  // The message's own Download: the header has one for the deck.
  const message = (await screen.findByText(/PowerPoint ready/)).closest('[role="status"]');
  await userEvent.click(within(message).getByRole('button', { name: 'Download' }));
  expect(mocks.saveArtifactFile).toHaveBeenCalledWith(PPTX);
}

describe('ArtifactViewer deck copy across a close', () => {
  beforeEach(() => {
    window.localStorage.clear();
    viewerSession.reset();
  });
  afterEach(() => { vi.clearAllMocks(); });

  it('still shows the copy being made when reopened while its turn runs', async () => {
    const { rerender } = render(inChat(true, []));
    await pickPowerPoint();
    expect(await making()).toBeDisabled();
    rerender(inChat(true, RUNNING));

    rerender(inChat(false, RUNNING));
    expect(screen.queryByRole('button', { name: /Making PowerPoint/ })).toBeNull();
    rerender(inChat(true, RUNNING));

    expect(await making()).toBeDisabled();
  });

  it('offers the file when reopened after the turn ended behind a closed viewer', async () => {
    const { rerender } = render(inChat(true, []));
    await pickPowerPoint();
    await making();
    rerender(inChat(false, []));
    rerender(inChat(false, RUNNING));
    rerender(inChat(false, DONE));

    rerender(inChat(true, DONE));

    await expectReady();
  });

  // The chat is known only once the page answers, here after the close: the
  // copy is then followed by that chat's id.
  it('follows a copy whose chat is resolved after the viewer closed', async () => {
    let answer;
    const resolveChat = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const { rerender } = render(onPage(true, [], resolveChat));
    await pickPowerPoint();
    await waitFor(() => expect(resolveChat).toHaveBeenCalled());

    rerender(onPage(false, [], resolveChat));
    await act(async () => { answer('origin-chat'); });
    rerender(onPage(false, RUNNING, resolveChat));
    rerender(onPage(true, RUNNING, resolveChat));
    expect(await making()).toBeDisabled();

    rerender(onPage(true, DONE, resolveChat));
    await expectReady();
  });
});
