/*
 * Escape in the header's rename field puts the name back and leaves the viewer
 * open. The header, the workspace hook and the modal are the real ones, so the
 * Escape goes through the dialog's own dismissal; only the network, the host
 * and the comment and publish controllers are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

const renameArtifact = vi.hoisted(() => vi.fn());

vi.mock('../../api', () => ({
  allocateConversationId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  artifactServeUrl: () => '',
  mountArtifactPreview: vi.fn(),
  previewArtifact: vi.fn(async () => ({ content: 'Saved line', truncated: false })),
  unpublishArtifact: vi.fn(),
}));
vi.mock('../../lib/artifactsStore', () => ({
  deleteArtifactAndSync: vi.fn(),
  noteArtifactRenamed: vi.fn(),
  onArtifactRenamed: () => () => {},
}));
vi.mock('../../lib/artifactDownload', () => ({ downloadArtifactFile: vi.fn() }));
vi.mock('../../lib/artifactWorkspaceApi', () => ({
  canUseArtifactWorkspace: () => true,
  loadArtifactSource: vi.fn(async () => ({
    artifactId: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa',
    path: 'notes.md',
    content: 'Saved line',
    revision: { id: 'rev-1', number: 1 },
    revisions: [],
    capabilities: { role: 'owner', canPreview: true, canComment: true, canEdit: true, canRename: true },
  })),
  saveArtifactSource: vi.fn(),
  loadArtifactRevisions: vi.fn(async () => ({ revisions: [] })),
  loadArtifactDraftText: vi.fn(),
  loadArtifactDraftDocument: vi.fn(),
  renameArtifact: (...a) => renameArtifact(...a),
}));
vi.mock('../../../platform/host', () => ({
  host: {
    isElectron: true,
    isWeb: false,
    isMac: () => false,
    hasWindowButtonOverlay: () => false,
    isLocalApiOrigin: () => true,
    getApiOrigin: () => 'http://127.0.0.1:26866',
    openExternal: vi.fn(),
    openPath: vi.fn(),
  },
}));
vi.mock('./publish/usePublish', () => ({
  usePublish: () => ({ publishedUrl: '', accessMode: 'public', artifactKey: '', busy: false }),
}));
vi.mock('./comments', async (importOriginal) => ({
  ...(await importOriginal()),
  useArtifactComments: () => ({
    threads: [], viewer: null, unreadCount: 0,
    create: vi.fn(), reply: vi.fn(), setStatus: vi.fn(),
    editThread: vi.fn(), deleteThread: vi.fn(), editReply: vi.fn(),
    deleteReply: vi.fn(), markRead: vi.fn(),
  }),
  useArtifactCommentLayer: () => ({ exitMode: vi.fn() }),
}));
import { ArtifactViewer } from './ArtifactViewer';

const ARTIFACT = {
  id: 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa',
  title: 'Notes',
  type: 'document',
  ext: '.md',
  path: '/artifacts/notes/notes.md',
  canonicalPath: '/artifacts/notes/notes.md',
};

const onClose = vi.fn();

/* Mirrors how hosts wire the viewer: `open` is their state, and onClose clears it. */
function Host() {
  const [open, setOpen] = useState(true);
  return <ArtifactViewer open={open} artifact={ARTIFACT} onClose={() => { onClose(); setOpen(false); }} />;
}

describe('Escape in the rename field', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('puts the name back and keeps the viewer open', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(await screen.findByRole('button', { name: 'Rename artifact: Notes' }));
    const field = screen.getByRole('textbox', { name: 'Artifact name' });
    await user.clear(field);
    await user.type(field, 'Other name');
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('textbox', { name: 'Artifact name' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename artifact: Notes' })).toHaveFocus();
    expect(screen.getByRole('dialog', { name: 'Notes' })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(renameArtifact).not.toHaveBeenCalled();
  });

  it('lets a second Escape close the viewer', async () => {
    const user = userEvent.setup();
    render(<Host />);
    await user.click(await screen.findByRole('button', { name: 'Rename artifact: Notes' }));
    await user.keyboard('{Escape}');
    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
