// A comment key that arrives after the preview painted must not reload it
// (ENG-3070).
//
// The comment bridge is baked into the preview URL. The key that enables it
// can come from the publish hook's status refresh, which on a slow connection
// settles after the iframe has loaded. Swapping `src` then reloads the page
// the user is looking at.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const publishMock = vi.hoisted(() => ({ key: '', url: '', accessMode: 'public' }));
const workspaceMock = vi.hoisted(() => ({ capabilities: null, commentsReady: true }));
const bodyMock = vi.hoisted(() => ({ urls: [] }));

vi.mock('../../api', () => ({
  fetchPublishStats: vi.fn(),
  setPublishTracking: vi.fn(),
  allocateConversationId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  mountArtifactPreview: vi.fn(async () => ({ kind: 'static', url: 'http://localhost/preview' })),
  previewArtifact: vi.fn(),
  unpublishArtifact: vi.fn(),
}));
vi.mock('../../lib/artifactsStore', () => ({ deleteArtifactAndSync: vi.fn() }));
vi.mock('../../lib/artifactDownload', () => ({ downloadArtifactFile: vi.fn() }));
vi.mock('../../lib/artifactWorkspaceApi', () => ({
  loadArtifactStats: vi.fn(),
  setArtifactTracking: vi.fn(),
  loadArtifactDraftText: vi.fn(),
  loadArtifactDraftDocument: vi.fn(),
}));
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
    publishedUrl: publishMock.url, accessMode: publishMock.accessMode, artifactKey: publishMock.key, busy: false,
  }),
}));
const commentsMock = vi.hoisted(() => ({ threads: [], enterMode: null }));
vi.mock('./comments', () => ({
  useArtifactComments: () => ({
    threads: commentsMock.threads, viewer: null, unreadCount: 0,
    create: vi.fn(), reply: vi.fn(), setStatus: vi.fn(),
    editThread: vi.fn(), deleteThread: vi.fn(), editReply: vi.fn(),
    deleteReply: vi.fn(), markRead: vi.fn(),
  }),
  useArtifactCommentLayer: () => ({ exitMode: vi.fn(), enterModeWhenReady: commentsMock.enterMode }),
}));
vi.mock('./workspace/useArtifactWorkspace', () => ({
  useArtifactWorkspace: () => ({
    supported: false, mode: 'preview', setMode: vi.fn(), revisions: [],
    capabilities: workspaceMock.capabilities, commentsReady: workspaceMock.commentsReady,
    status: 'idle', repair: null,
    refreshRepair: vi.fn(), releaseRepairsForComment: vi.fn(),
  }),
}));
vi.mock('./ArtifactViewerHeader', () => ({
  // Comments is a layer toggle on the revision line (ENG-4227), not in the header.
  ArtifactViewerHeader: () => null,
}));
vi.mock('./ArtifactViewerBody', () => ({
  ArtifactViewerBody: ({ preview }) => {
    const previewUrl = preview?.url;
    if (previewUrl && bodyMock.urls.at(-1) !== previewUrl) bodyMock.urls.push(previewUrl);
    return null;
  },
}));
vi.mock('./workspace/ArtifactRevisionBar', () => ({ ArtifactRevisionBar: () => null }));
vi.mock('../ui/Modal', () => ({
  Modal: ({ open, children }) => (open ? <div>{children}</div> : null),
}));
vi.mock('../ConfirmModal', () => ({ ConfirmModal: () => null }));

import { mountArtifactPreview } from '../../api';
import { ArtifactViewer } from './ArtifactViewer';

// A chat-card artifact: no id, so the viewer can't derive the comment key.
const CARD = { title: 'C', type: 'document', ext: '.html', path: '/artifacts/c/index.html' };
const KEY = 'artifact/cccccccc-cccc-cccc-cccc-cccccccccccc';

const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

function renderViewer() {
  const props = { open: true, artifact: CARD, onClose: vi.fn(), onChange: vi.fn() };
  const view = render(<ArtifactViewer {...props} />);
  return () => view.rerender(<ArtifactViewer {...props} />);
}

describe('ArtifactViewer comment layer', () => {
  beforeEach(() => {
    publishMock.key = '';
    publishMock.url = '';
    publishMock.accessMode = 'public';
    workspaceMock.capabilities = null;
    workspaceMock.commentsReady = true;
    commentsMock.threads = [];
    commentsMock.enterMode = vi.fn();
    bodyMock.urls = [];
    mountArtifactPreview.mockClear();
  });

  it('keeps the painted preview when the comment key arrives late', async () => {
    const rerender = renderViewer();
    await settle();
    expect(bodyMock.urls).toHaveLength(1);

    publishMock.key = KEY;
    rerender();
    await settle();

    expect(mountArtifactPreview).toHaveBeenCalledTimes(1);
    expect(bodyMock.urls).toHaveLength(1);
  });

  it('reloads with the bridge once the user opens comments', async () => {
    const rerender = renderViewer();
    await settle();
    publishMock.key = KEY;
    rerender();
    await settle();

    fireEvent.click(screen.getByRole('button', { name: 'Comments' }));
    await settle();

    expect(bodyMock.urls).toHaveLength(2);
    expect(bodyMock.urls[1]).toContain('__antonComments=1');

    fireEvent.click(screen.getByRole('button', { name: 'Comments' }));
    fireEvent.click(screen.getByRole('button', { name: 'Comments' }));
    await settle();
    expect(bodyMock.urls).toHaveLength(2);
  });

  // A viewer who reached the draft through a public link or legacy key can't
  // comment: no Comments tab, even on a restricted shared link, and no banner.
  it('offers no comments to a viewer the server says cannot comment', async () => {
    publishMock.key = KEY;
    publishMock.url = 'https://example.test/p/c';
    publishMock.accessMode = 'restricted';
    workspaceMock.capabilities = { role: 'reviewer', canEdit: false, canComment: false };
    workspaceMock.commentsReady = false;
    renderViewer();
    await settle();

    expect(screen.queryByRole('button', { name: 'Comments' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // The Comments tab counts what is still to review, as an inbox does.
  it('badges the Comments tab with the open comments, not resolved or dismissed ones', async () => {
    publishMock.key = KEY;
    commentsMock.threads = [
      { id: 'a', status: 'open' },
      { id: 'b', status: 'open' },
      { id: 'c', status: 'resolved' },
      { id: 'd', status: 'dismissed' },
    ];
    renderViewer();
    await settle();

    const tab = screen.getByRole('button', { name: 'Comments, 2 open' });
    expect(tab.parentElement.parentElement.querySelector('.artifact-feedback-badge')).toHaveTextContent('2');
  });

  it('shows no badge with nothing left to review', async () => {
    publishMock.key = KEY;
    commentsMock.threads = [{ id: 'c', status: 'resolved' }];
    renderViewer();
    await settle();

    expect(screen.getByRole('button', { name: 'Comments' })).toBeInTheDocument();
    expect(document.querySelector('.artifact-feedback-badge')).toBeNull();
  });

  it('opens Comments from its tab in Comment mode, not Navigate', async () => {
    publishMock.key = KEY;
    renderViewer();
    await settle();
    expect(commentsMock.enterMode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Comments' }));
    await settle();
    expect(commentsMock.enterMode).toHaveBeenCalledTimes(1);

    // Closing it asks for nothing more.
    fireEvent.click(screen.getByRole('button', { name: 'Comments' }));
    await settle();
    expect(commentsMock.enterMode).toHaveBeenCalledTimes(1);
  });
});
