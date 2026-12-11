import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const workspaceMock = vi.hoisted(() => ({
  supported: true,
  mode: 'preview',
  setMode: vi.fn(),
  source: null,
  currentRevision: null,
  revisions: [],
  capabilities: { role: 'owner', canEdit: true, canRename: true },
  comparison: null,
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
const store = vi.hoisted(() => ({ listeners: new Set(), noteArtifactRenamed: vi.fn() }));
vi.mock('../../lib/artifactsStore', () => ({
  deleteArtifactAndSync: vi.fn(async () => undefined),
  noteArtifactRenamed: (...a) => store.noteArtifactRenamed(...a),
  onArtifactRenamed: (fn) => { store.listeners.add(fn); return () => store.listeners.delete(fn); },
}));
const renameArtifact = vi.hoisted(() => vi.fn());
vi.mock('../../lib/artifactDownload', () => ({ downloadArtifactFile: vi.fn(async () => true) }));
vi.mock('../../lib/artifactWorkspaceApi', () => ({
  loadArtifactStats: vi.fn(),
  setArtifactTracking: vi.fn(),
  loadArtifactDraftText: vi.fn(),
  loadArtifactDraftDocument: vi.fn(),
  renameArtifact: (...a) => renameArtifact(...a),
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
const publishState = vi.hoisted(() => ({ url: 'https://view.example/artifact' }));
vi.mock('./publish/usePublish', () => ({
  usePublish: () => ({
    publishedUrl: publishState.url,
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
  ArtifactViewerHeader: ({ title, onRename }) => (
    <div>
      <span data-testid="title">{title}</span>
      {onRename && <button onClick={() => onRename('New name')}>Rename</button>}
      {onRename && <button onClick={() => onRename('Second')}>Rename again</button>}
    </div>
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

import { ArtifactViewer } from './ArtifactViewer';

const artifact = {
  id: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa',
  title: 'Launch brief',
  type: 'document',
  ext: '.html',
  path: '/artifacts/launch/index.html',
  canonicalPath: '/artifacts/launch/index.html',
  capabilities: { role: 'owner', canEdit: true },
};

describe('renaming from the viewer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    store.listeners.clear();
    publishState.url = 'https://view.example/artifact';
    workspaceMock.capabilities = { role: 'owner', canEdit: true, canRename: true };
    workspaceMock.comparison = null;
  });

  it('shows the new name at once and tells the lists the name the server kept', async () => {
    renameArtifact.mockResolvedValue({ name: 'New name', linkTitle: 'updated' });
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    expect(screen.getByTestId('title')).toHaveTextContent('New name');
    await waitFor(() => expect(store.noteArtifactRenamed).toHaveBeenCalledWith(artifact.id, 'New name'));
  });

  it('puts the old name back and says why when the rename fails', async () => {
    renameArtifact.mockRejectedValue(new Error('Nope'));
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    await waitFor(() => expect(screen.getByTestId('title')).toHaveTextContent('Launch brief'));
    expect(screen.getByRole('alert')).toHaveTextContent('Nope');
  });

  it('falls back to the last saved name, not the opening title, when a later rename fails', async () => {
    renameArtifact.mockResolvedValueOnce({ name: 'New name', linkTitle: 'updated' })
      .mockRejectedValueOnce(new Error('Nope'));
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    await waitFor(() => expect(store.noteArtifactRenamed).toHaveBeenCalledWith(artifact.id, 'New name'));
    fireEvent.click(screen.getByText('Rename again'));
    await screen.findByRole('alert');
    expect(screen.getByTestId('title')).toHaveTextContent('New name');
  });

  it('falls back to a name made elsewhere when a rename fails', async () => {
    renameArtifact.mockRejectedValue(new Error('Nope'));
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    act(() => { for (const fn of store.listeners) fn({ id: artifact.id, title: 'Agent name' }); });
    fireEvent.click(screen.getByText('Rename'));
    await screen.findByRole('alert');
    expect(screen.getByTestId('title')).toHaveTextContent('Agent name');
  });

  it.each([
    ['before', true],
    ['after', false],
  ])('shows and lists a superseded rename that saved %s the newer one failed', async (_when, olderFirst) => {
    let resolveFirst;
    let rejectSecond;
    renameArtifact.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockImplementationOnce(() => new Promise((_r, j) => { rejectSecond = j; }));
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    fireEvent.click(screen.getByText('Rename again'));
    const resolve = () => resolveFirst({ name: 'New name', linkTitle: 'updated' });
    const reject = () => rejectSecond(new Error('Nope'));
    await act(async () => { (olderFirst ? resolve : reject)(); });
    expect(store.noteArtifactRenamed).not.toHaveBeenCalled();
    await act(async () => { (olderFirst ? reject : resolve)(); });
    expect(screen.getByTestId('title')).toHaveTextContent('New name');
    expect(store.noteArtifactRenamed).toHaveBeenCalledTimes(1);
    expect(store.noteArtifactRenamed).toHaveBeenCalledWith(artifact.id, 'New name');
  });

  it('offers a retry when the link title failed', async () => {
    renameArtifact.mockResolvedValueOnce({ name: 'New name', linkTitle: 'failed' })
      .mockResolvedValueOnce({ name: 'New name', linkTitle: 'updated' });
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(renameArtifact).toHaveBeenCalledTimes(2));
    expect(renameArtifact.mock.calls[1][1]).toBe('New name');
  });

  it('offers no rename without canRename or while comparing', () => {
    workspaceMock.capabilities = { role: 'owner', canEdit: true, canRename: false };
    const { unmount } = render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    expect(screen.queryByText('Rename')).toBeNull();
    unmount();
    workspaceMock.capabilities = { role: 'owner', canEdit: true, canRename: true };
    workspaceMock.comparison = { kind: 'revision' };
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    expect(screen.queryByText('Rename')).toBeNull();
  });

  it('takes a rename made elsewhere while it is open', async () => {
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    act(() => { for (const fn of store.listeners) fn({ id: artifact.id, title: 'Agent name' }); });
    expect(screen.getByTestId('title')).toHaveTextContent('Agent name');
  });

  it('keeps the Retry when the list catches up with the new name', async () => {
    renameArtifact.mockResolvedValue({ name: 'New name', linkTitle: 'failed' });
    const { rerender } = render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    await screen.findByRole('button', { name: 'Retry' });
    rerender(<ArtifactViewer open artifact={{ ...artifact, title: 'New name' }} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('keeps the saved name when a retry fails', async () => {
    renameArtifact.mockResolvedValueOnce({ name: 'New name', linkTitle: 'failed' })
      .mockRejectedValueOnce(new Error('offline'));
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(renameArtifact).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('title')).toHaveTextContent('New name');
  });

  it('retries with the name shown now, not the one that failed', async () => {
    renameArtifact.mockResolvedValueOnce({ name: 'New name', linkTitle: 'failed' })
      .mockResolvedValueOnce({ name: 'Agent name', linkTitle: 'updated' });
    const { rerender } = render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    await screen.findByRole('button', { name: 'Retry' });
    rerender(<ArtifactViewer open artifact={{ ...artifact, title: 'Agent name' }} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(renameArtifact).toHaveBeenCalledTimes(2));
    expect(renameArtifact.mock.calls[1][1]).toBe('Agent name');
  });

  it('says a link title is unsupported only for a published artifact', async () => {
    renameArtifact.mockResolvedValue({ name: 'New name', linkTitle: 'unsupported' });
    const { unmount } = render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    expect(await screen.findByRole('status')).toBeTruthy();
    unmount();
    publishState.url = '';
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    await waitFor(() => expect(renameArtifact).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/link/i)).toBeNull();
  });

  it('drops a notice when the viewer closes', async () => {
    renameArtifact.mockRejectedValue(new Error('Nope'));
    const { rerender } = render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    await screen.findByRole('alert');
    rerender(<ArtifactViewer open={false} artifact={artifact} onClose={vi.fn()} />);
    rerender(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the latest rename when responses arrive out of order', async () => {
    let resolveFirst;
    renameArtifact.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce({ name: 'Second', linkTitle: 'updated' });
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Rename'));
    fireEvent.click(screen.getByText('Rename again'));
    await waitFor(() => expect(store.noteArtifactRenamed).toHaveBeenCalledTimes(1));
    await act(async () => { resolveFirst({ name: 'First', linkTitle: 'updated' }); });
    expect(store.noteArtifactRenamed).toHaveBeenCalledTimes(1);
    expect(store.noteArtifactRenamed).toHaveBeenCalledWith(artifact.id, 'Second');
  });
});
