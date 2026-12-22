// The pane as the chat's right-hand column shows it: the column's own controls
// in the header, a region instead of a dialog, and nothing that only makes
// sense over the page (maximize, Open chat, the bar taking the caret).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const workspaceMock = vi.hoisted(() => ({ dirty: false }));
const layerMock = vi.hoisted(() => ({ exitMode: vi.fn() }));
const callMock = vi.hoisted(() => ({ shortcut: null, card: null }));

vi.mock('../../api', () => ({
  fetchPublishStats: vi.fn(),
  setPublishTracking: vi.fn(),
  allocateConversationId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  mountArtifactPreview: vi.fn(async () => ({ kind: 'static', url: 'http://localhost/preview' })),
  previewArtifact: vi.fn(),
  unpublishArtifact: vi.fn(),
}));
vi.mock('../../lib/artifactsStore', () => ({
  deleteArtifactAndSync: vi.fn(),
  noteArtifactRenamed: vi.fn(),
  onArtifactRenamed: () => () => {},
}));
vi.mock('../../lib/artifactDownload', () => ({ downloadArtifactFile: vi.fn() }));
vi.mock('../../lib/artifactWorkspaceApi', () => ({
  loadArtifactStats: vi.fn(),
  setArtifactTracking: vi.fn(),
  loadArtifactDraftText: vi.fn(),
  loadArtifactDraftDocument: vi.fn(),
}));
vi.mock('../../lib/analytics', () => ({ trackArtifactStatsOpened: vi.fn() }));
vi.mock('../../../platform/host', () => ({
  host: {
    isElectron: false,
    isWeb: true,
    isLocalApiOrigin: () => false,
    getApiOrigin: () => 'http://localhost',
    openExternal: vi.fn(),
    openPath: vi.fn(),
  },
}));
vi.mock('./publish/usePublish', () => ({
  usePublish: () => ({
    publishedUrl: '',
    accessMode: 'restricted',
    accessLoaded: true,
    artifactKey: 'artifact/cccccccc-cccc-cccc-cccc-cccccccccccc',
    busy: false,
  }),
}));
vi.mock('./comments', () => ({
  useArtifactComments: () => ({
    threads: [], viewer: null, unreadCount: 0,
    create: vi.fn(), reply: vi.fn(), setStatus: vi.fn(),
    editThread: vi.fn(), deleteThread: vi.fn(), editReply: vi.fn(),
    deleteReply: vi.fn(), markRead: vi.fn(),
  }),
  // Stable, like the real hook's callback: the review/edit effect depends on it.
  useArtifactCommentLayer: () => layerMock,
}));
vi.mock('./workspace/useArtifactWorkspace', () => ({
  useArtifactWorkspace: () => ({
    supported: false, mode: 'preview', setMode: vi.fn(), revisions: [],
    capabilities: { role: 'owner', canEdit: true, canQuickEdit: true }, commentsReady: true, status: 'idle', repair: null, dirty: workspaceMock.dirty,
    refreshRepair: vi.fn(), releaseRepairsForComment: vi.fn(),
  }),
}));
vi.mock('./stats/useArtifactStats', () => ({ useArtifactStats: () => ({ data: null, loading: false, error: null }) }));
// What the pane hands the header; the header itself has its own tests.
vi.mock('./ArtifactViewerHeader', () => ({
  ArtifactViewerHeader: ({ title, titleId, layout, columnControls, corner, onClose }) => (
    <div data-testid="header" data-corner={corner || ''}>
      <span id={titleId || 'artifact-viewer-title'}>{title}</span>
      {layout && <button type="button" onClick={() => layout.onToggle('maximized')}>Full screen</button>}
      {columnControls?.onToggleExpand && (
        <button type="button" onClick={columnControls.onToggleExpand}>{columnControls.expanded ? 'Show the chat' : 'Expand'}</button>
      )}
      <button type="button" onClick={onClose}>Close</button>
    </div>
  ),
}));
vi.mock('./ArtifactViewerBody', () => ({ ArtifactViewerBody: () => null }));
vi.mock('./workspace/ArtifactRevisionBar', () => ({ ArtifactRevisionBar: () => null }));
vi.mock('../../lib/voice/voiceCallContext', () => ({ useVoiceCallContext: () => callMock }));
// The unsaved-edits prompt as two buttons: leave (confirm) or keep editing.
vi.mock('../ConfirmModal', () => ({
  ConfirmModal: ({ open, onConfirm, onClose, confirmLabel }) => (open && confirmLabel ? (
    <div role="dialog" aria-label="Close prompt">
      <button type="button" onClick={onConfirm}>Leave</button>
      <button type="button" onClick={onClose}>Keep editing</button>
    </div>
  ) : null),
}));

import { ArtifactPane } from './ArtifactPane';
import { useDeckCopies } from './export/useDeckCopies';
import { viewerSession } from './viewerSession';
import { OriginChatContext } from '../../lib/originChat';

const CARD = {
  id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
  title: 'Launch brief',
  type: 'document',
  ext: '.html',
  path: '/artifacts/c/index.html',
  originConversationId: '3f6a1c8e-6b1d-4a2f-9a1e-2c7d5b0e4a11',
};

// The deck copies belong to the pane's host, as in the chat.
function SidePane(props) {
  const deckCopies = useDeckCopies({ chatTranscript: null });
  return <ArtifactPane variant="side" deckCopies={deckCopies} {...props} />;
}

// Outside the artifact's chat, where the modal would offer Open chat.
function renderSide(props = {}) {
  const onClose = vi.fn();
  const chats = { open: vi.fn(), check: vi.fn().mockResolvedValue('ok') };
  const view = render(
    <OriginChatContext.Provider value={chats}>
      <SidePane artifact={CARD} conversationId={null} onClose={onClose} onChange={vi.fn()} {...props} />
    </OriginChatContext.Provider>,
  );
  return { ...view, onClose };
}

beforeEach(() => {
  workspaceMock.dirty = false;
  callMock.shortcut = null;
  callMock.card = null;
  viewerSession.reset();
  window.localStorage.clear();
});

describe('ArtifactPane in the chat column', () => {
  it('has expand and close, no maximize, and no Open chat', async () => {
    const onToggleExpand = vi.fn();
    renderSide({ onToggleExpand, onToggleMaximized: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(onToggleExpand).toHaveBeenCalledTimes(1);
    await act(async () => {});
    expect(screen.queryByRole('button', { name: 'Open chat' })).toBeNull();
    expect(screen.queryByRole('button', { name: /full screen|maximize/i })).toBeNull();
  });

  it('has no expand control on the narrow sheet', () => {
    renderSide({ onToggleExpand: undefined, fillsWindow: true });
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('asks before the header X drops unsaved text', () => {
    workspaceMock.dirty = true;
    const { onClose } = renderSide();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Keep editing' })).toBeInTheDocument();
  });

  it('is a labelled region, and the quick edit bar does not take the caret', () => {
    renderSide();
    expect(screen.getByRole('region', { name: CARD.title })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Ask for a change' })).not.toHaveFocus();
  });

  it('leaves the dialog title id to a viewer open over the page', () => {
    renderSide();
    expect(screen.getByText(CARD.title).id).not.toBe('artifact-viewer-title');
  });

  it('does nothing on Esc', () => {
    const { onClose } = renderSide();
    fireEvent.keyDown(document.activeElement || document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('region', { name: CARD.title })).toBeInTheDocument();
  });

  it('shows the call button and card only on the narrow sheet', () => {
    callMock.shortcut = { label: 'Call', onClick: vi.fn(), live: false, disabled: false };
    callMock.card = <div>Call card</div>;
    const { unmount } = renderSide();
    expect(screen.queryByText('Call card')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Call' })).toBeNull();
    unmount();
    renderSide({ fillsWindow: true });
    expect(screen.getByText('Call card')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Call' })).toBeInTheDocument();
  });

  it('passes the main corner when expanded, and no corner beside the chat', () => {
    const { unmount } = renderSide({ expanded: true, onToggleExpand: vi.fn() });
    expect(screen.getByTestId('header')).toHaveAttribute('data-corner', 'main');
    unmount();
    renderSide({ onToggleExpand: vi.fn() });
    expect(screen.getByTestId('header')).toHaveAttribute('data-corner', '');
  });

  // The shell floats its open-sidebar button over the main column's corner:
  // the header starts past it, from where the pane itself starts.
  it('says where it starts in the window', () => {
    let observed;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb) { observed = cb; }
      observe() {}
      disconnect() {}
    });
    try {
      renderSide({ expanded: true });
      const pane = screen.getByRole('region', { name: CARD.title });
      vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue({ left: 20.4 });
      act(() => observed([{ target: pane }]));
      expect(pane.style.getPropertyValue('--doc-left')).toBe('20px');
    } finally { vi.unstubAllGlobals(); }
  });
});
