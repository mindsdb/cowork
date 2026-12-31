import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const workspaceMock = vi.hoisted(() => ({
  supported: true,
  mode: 'preview',
  setMode: vi.fn(),
  source: null,
  currentRevision: null,
  revisions: [],
  capabilities: { role: 'owner', canEdit: true },
  commentsReady: true,
  status: 'ready',
  dirty: false,
  error: '',
  conflict: null,
  repair: null,
  save: vi.fn(),
  discard: vi.fn(),
  compareRevision: vi.fn(),
  refreshRepair: vi.fn(),
  addressWithAgent: vi.fn(),
  cancelRepair: vi.fn(),
}));

vi.mock('../../api', () => ({
  fetchPublishStats: vi.fn(),
  setPublishTracking: vi.fn(),
  allocateConversationId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  mountArtifactPreview: vi.fn(async () => ({ kind: 'static', url: '/preview' })),
  previewArtifact: vi.fn(),
  unpublishArtifact: vi.fn(async () => undefined),
}));
vi.mock('../../lib/artifactsStore', () => ({
  deleteArtifactAndSync: vi.fn(async () => undefined),
  noteArtifactRenamed: vi.fn(),
  onArtifactRenamed: () => () => {},
}));
vi.mock('../../lib/artifactDownload', () => ({ downloadArtifactFile: vi.fn(async () => true) }));
vi.mock('../../lib/artifactWorkspaceApi', () => ({
  loadArtifactStats: vi.fn(),
  setArtifactTracking: vi.fn(),
  loadArtifactDraftText: vi.fn(),
  loadArtifactDraftDocument: vi.fn(),
}));
vi.mock('../../../platform/host', () => ({
  host: {
    isElectron: false,
    isLocalApiOrigin: () => false,
    getApiOrigin: () => 'http://localhost',
    openExternal: vi.fn(),
    openPath: vi.fn(),
  },
}));
vi.mock('./publish/usePublish', () => ({
  usePublish: () => ({
    publishedUrl: 'https://view.example/artifact',
    accessMode: 'public',
    accessLoaded: true,
    artifactKey: 'artifact/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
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
  useArtifactCommentLayer: () => ({ exitMode: vi.fn() }),
}));
vi.mock('./workspace/useArtifactWorkspace', () => ({
  useArtifactWorkspace: () => workspaceMock,
}));
vi.mock('./ArtifactViewerHeader', () => ({
  ArtifactViewerHeader: ({ actions, publication }) => (
    <button onClick={actions.onTrash} data-can-manage={String(publication.canManage)}>Open delete</button>
  ),
}));
vi.mock('./ArtifactViewerBody', () => ({
  ArtifactViewerBody: ({ preview }) => (preview?.error ? <p>{preview.error}</p> : null),
}));
vi.mock('./workspace/ArtifactRevisionBar', () => ({ ArtifactRevisionBar: () => null }));
vi.mock('../ui/Modal', () => ({ Modal: ({ children }) => <div>{children}</div> }));
const shareReport = vi.hoisted(() => ({ reportWithdrawal: vi.fn() }));
vi.mock('../../lib/artifactShareAnalytics', async (importOriginal) => ({ ...(await importOriginal()), ...shareReport }));
vi.mock('../ConfirmModal', () => ({
  ConfirmModal: ({ open, onConfirm }) => (open ? <button onClick={onConfirm}>Confirm delete</button> : null),
}));

import { ArtifactPane } from './ArtifactPane';
import { ArtifactViewer } from './ArtifactViewer';
import { useDeckCopies } from './export/useDeckCopies';
import { viewerSession } from './viewerSession';
import { mountArtifactPreview, unpublishArtifact } from '../../api';
import { deleteArtifactAndSync } from '../../lib/artifactsStore';
import { setOrgMode } from '../../../lib/orgMode';

const artifact = {
  id: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa',
  title: 'Launch brief',
  type: 'document',
  ext: '.html',
  path: '/artifacts/launch/index.html',
  canonicalPath: '/artifacts/launch/index.html',
  capabilities: { role: 'owner', canEdit: true },
};

function SidePane(props) {
  const deckCopies = useDeckCopies({ chatTranscript: null });
  return <ArtifactPane variant="side" deckCopies={deckCopies} {...props} />;
}

async function deleteFromViewer() {
  render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
  fireEvent.click(screen.getByText('Open delete'));
  fireEvent.click(screen.getByText('Confirm delete'));
  await waitFor(() => expect(deleteArtifactAndSync).toHaveBeenCalledWith(artifact));
}

describe('published artifact deletion from the viewer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    viewerSession.reset();
    workspaceMock.commentsReady = true;
    workspaceMock.currentRevision = null;
    workspaceMock.capabilities = { role: 'owner', canEdit: true };
  });

  afterEach(() => {
    setOrgMode(false);
  });

  // The header's ⋯ menu disables Delete for someone who may not manage the
  // artifact; in org mode that is whoever the server says is not its owner.
  it.each([
    ['the owner', { role: 'owner', canEdit: true }, 'true'],
    ['a reviewer', { role: 'commenter', canEdit: false }, 'false'],
  ])('lets %s manage the artifact in Cowork SaaS', (_who, capabilities, canManage) => {
    setOrgMode(true);
    workspaceMock.capabilities = capabilities;
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    expect(screen.getByText('Open delete')).toHaveAttribute('data-can-manage', canManage);
  });

  it('takes ownership from the card until the workspace answers in Cowork SaaS', () => {
    setOrgMode(true);
    workspaceMock.capabilities = null;
    render(<ArtifactViewer open artifact={{ ...artifact, capabilities: { role: 'commenter', canEdit: false } }} onClose={vi.fn()} />);
    expect(screen.getByText('Open delete')).toHaveAttribute('data-can-manage', 'false');
  });

  it('leaves unpublish to the scoped server operation in Cowork SaaS', async () => {
    setOrgMode(true);
    await deleteFromViewer();
    expect(unpublishArtifact).not.toHaveBeenCalled();
  });

  it('unpublishes before path-addressed deletion on Desktop', async () => {
    setOrgMode(false);
    await deleteFromViewer();
    expect(unpublishArtifact).toHaveBeenCalledWith(artifact.path);
  });

  it('records deleting a shared artifact on Desktop as a pull-back', async () => {
    setOrgMode(false);
    await deleteFromViewer();
    expect(shareReport.reportWithdrawal).toHaveBeenCalledTimes(1);
    expect(shareReport.reportWithdrawal.mock.calls[0][1]).toMatchObject({
      entry: 'viewer_delete',
      before: { shared: true, audience: 'public' },
      leftLive: false,
    });
  });

  it('records a delete that left the page live as a failed attempt, not a pull-back', async () => {
    setOrgMode(false);
    unpublishArtifact.mockResolvedValueOnce({ status: 'ok', takenDown: false, liveLink: 'https://view.example/r/a', reason: 'no_owner_record' });
    await deleteFromViewer();
    expect(shareReport.reportWithdrawal.mock.calls[0][1]).toMatchObject({ entry: 'viewer_delete', leftLive: true });
  });

  it('records a Web delete of a shared artifact as a pull-back, since the server took the page down', async () => {
    setOrgMode(true);
    await deleteFromViewer();
    await waitFor(() => expect(shareReport.reportWithdrawal).toHaveBeenCalledTimes(1));
    expect(unpublishArtifact).not.toHaveBeenCalled();
    expect(shareReport.reportWithdrawal.mock.calls[0][1]).toMatchObject({
      entry: 'viewer_delete',
      before: { shared: true, audience: 'public' },
    });
    expect(shareReport.reportWithdrawal.mock.calls[0][1].leftLive).toBeFalsy();
  });

  it('records nothing when a Web delete fails, since the page is still up', async () => {
    setOrgMode(true);
    deleteArtifactAndSync.mockRejectedValueOnce(new Error('publisher unavailable'));
    await deleteFromViewer();
    expect(await screen.findByText(/publisher unavailable/)).toBeInTheDocument();
    expect(shareReport.reportWithdrawal).not.toHaveBeenCalled();
  });

  it('stays open and says so when the deleted artifact\'s page is still live', async () => {
    setOrgMode(false);
    unpublishArtifact.mockResolvedValueOnce({
      status: 'ok', takenDown: false, liveLink: 'https://view.example/artifact', reason: 'no_owner_record',
    });
    const onClose = vi.fn();
    render(<ArtifactViewer open artifact={artifact} onClose={onClose} />);
    fireEvent.click(screen.getByText('Open delete'));
    fireEvent.click(screen.getByText('Confirm delete'));
    await waitFor(() => expect(deleteArtifactAndSync).toHaveBeenCalledWith(artifact));
    expect(await screen.findByText(/couldn’t take this page down/)).toBeInTheDocument();
    expect(screen.getByText(/https:\/\/view\.example\/artifact/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closes after deleting an artifact whose page came down', async () => {
    setOrgMode(false);
    unpublishArtifact.mockResolvedValueOnce({ status: 'ok', takenDown: true, liveLink: null, reason: null });
    const onClose = vi.fn();
    render(<ArtifactViewer open artifact={artifact} onClose={onClose} />);
    fireEvent.click(screen.getByText('Open delete'));
    fireEvent.click(screen.getByText('Confirm delete'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('does not remount an HTML preview when collaboration state finishes loading', async () => {
    workspaceMock.commentsReady = false;
    const { rerender } = render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    await waitFor(() => expect(mountArtifactPreview).toHaveBeenCalledTimes(1));

    workspaceMock.commentsReady = true;
    workspaceMock.currentRevision = { id: 'rev-1', number: 1 };
    rerender(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);

    await waitFor(() => expect(mountArtifactPreview).toHaveBeenCalledTimes(1));
  });

  it('keeps a stable hook sequence when the viewer opens', async () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <ArtifactViewer open={false} artifact={artifact} onClose={onClose} />,
    );

    expect(() => rerender(
      <ArtifactViewer open artifact={artifact} onClose={onClose} />,
    )).not.toThrow();

    await waitFor(() => expect(mountArtifactPreview).toHaveBeenCalledTimes(1));
  });

  describe('in the chat column', () => {
    it('stays open and says so when the deleted artifact\'s page is still live', async () => {
      setOrgMode(false);
      unpublishArtifact.mockResolvedValueOnce({
        status: 'ok', takenDown: false, liveLink: 'https://view.example/artifact', reason: 'no_owner_record',
      });
      const onClose = vi.fn();
      const onDelete = vi.fn();
      render(<SidePane artifact={artifact} onClose={onClose} onDelete={onDelete} />);
      fireEvent.click(screen.getByText('Open delete'));
      fireEvent.click(screen.getByText('Confirm delete'));

      expect(await screen.findByText(/couldn’t take this page down/)).toBeInTheDocument();
      expect(onDelete).toHaveBeenCalledWith(artifact.path, { notice: expect.stringContaining('https://view.example/artifact') });
      expect(onClose).not.toHaveBeenCalled();
    });
  });
});
