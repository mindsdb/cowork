// The rules that live only in the viewer's wiring between the preview frame
// and the comments panel, so the real layer hook, body and panel run here and
// only the comments' data is mocked. The artifact's own code shares the frame,
// so every message from it may be forged.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const commentsMock = vi.hoisted(() => ({
  threads: [], viewer: null, capabilities: { canComment: true, canResolve: true },
  anchorStates: {}, error: '', expired: false, unreadCount: 0,
  create: vi.fn(), reply: vi.fn(), setStatus: vi.fn(),
  editThread: vi.fn(), deleteThread: vi.fn(), editReply: vi.fn(),
  deleteReply: vi.fn(), markRead: vi.fn(),
}));
const releaseRepairsForComment = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('./comments/useArtifactComments', () => ({ useArtifactComments: () => ({ ...commentsMock }) }));
vi.mock('./workspace/useArtifactWorkspace', () => {
  const workspace = {
    supported: false, mode: 'preview', setMode: vi.fn(), source: null, revisions: [],
    currentRevision: null, capabilities: { role: 'owner', canEdit: true }, commentsReady: true,
    status: 'ready', dirty: false, error: '', conflict: null, repair: null,
    refreshRepair: vi.fn(), releaseRepairsForComment,
  };
  return { useArtifactWorkspace: () => workspace };
});
vi.mock('../../api', () => ({
  fetchPublishStats: vi.fn(),
  setPublishTracking: vi.fn(),
  allocateConversationId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  mountArtifactPreview: vi.fn(),
  previewArtifact: vi.fn(),
  unpublishArtifact: vi.fn(),
  artifactServeUrl: vi.fn(),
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
  // A srcdoc preview: the frame loads nothing over the network.
  loadArtifactDraftDocument: vi.fn(async () => ({
    content: '<html><head></head><body><h1 id="total">42</h1></body></html>',
    contentType: 'text/html; charset=utf-8',
    isHtml: true,
  })),
  uploadCommentImage: vi.fn(),
  loadCommentImage: vi.fn(),
}));
vi.mock('../../../platform/host', () => ({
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
vi.mock('./ArtifactViewerHeader', () => ({ ArtifactViewerHeader: () => null }));
vi.mock('./workspace/ArtifactRevisionBar', () => ({ ArtifactRevisionBar: () => null }));
vi.mock('../ui/Modal', () => ({
  Modal: ({ open, children }) => (open ? <div>{children}</div> : null),
}));
vi.mock('../ConfirmModal', () => ({ ConfirmModal: () => null }));

import { ArtifactViewer } from './ArtifactViewer';

const artifactOf = (id, title) => ({
  id,
  title,
  type: 'document',
  ext: '.html',
  path: `/artifacts/${title}/index.html`,
  draftUrl: `/api/v1/artifacts/drafts/proj-1/${id}/index.html`,
  artifactKey: `artifact/${id}`,
  capabilities: { role: 'owner', canEdit: true },
});
const FIRST = artifactOf('aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa', 'first');
const SECOND = artifactOf('cccccccccccc4ccc8ccccccccccccccc', 'second');
const THREAD = {
  id: 't1', status: 'open', selector: '#total', created_at: '2026-01-01T00:00:00Z',
  payload: { text: 'Check this', author: { user_id: 'u1', email: 'a@example.com' }, replies: [] },
};
const HINT = 'Send or clear your comment first, then pick an element.';

const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
const composer = () => screen.getByRole('textbox', { name: 'Add a comment' });
const type = (value) => fireEvent.change(composer(), { target: { value } });
const toggleComments = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^Comments/ }));
  await settle();
};

// Each message comes a second after the last, so the frame event gate, which
// drops faster ones, never decides a case here.
let now;
function fromFrame(title, data) {
  now += 1000;
  vi.setSystemTime(now);
  fireEvent(window, new MessageEvent('message', {
    source: screen.getByTitle(title).contentWindow,
    data: { source: 'anton-comments', ...data },
  }));
}
const pick = (selector, label, title = 'first') => fromFrame(title, { type: 'pick', selector, label });

const reply = () => screen.queryByRole('textbox', { name: 'Reply to this comment' });
// The panel fills the left 300px; everything right of it is the preview.
const pointerAt = (clientX) => fireEvent.pointerMove(document.body, { clientX, clientY: 10 });
const panelOnTheLeft = () => vi.spyOn(Element.prototype, 'getBoundingClientRect')
  .mockReturnValue({ left: 0, right: 300, top: 0, bottom: 600, width: 300, height: 600, x: 0, y: 0 });

async function openWithComments() {
  const props = { open: true, onClose: vi.fn(), onChange: vi.fn() };
  const view = render(<ArtifactViewer {...props} artifact={FIRST} />);
  await settle();
  await toggleComments();
  fromFrame('first', { type: 'ready', version: 2 });
  return (artifact) => view.rerender(<ArtifactViewer {...props} artifact={artifact} />);
}

describe('ArtifactViewer picks from the preview', () => {
  beforeEach(() => {
    now = Date.now();
    window.localStorage.clear();
    commentsMock.threads = [];
    commentsMock.capabilities = { canComment: true, canResolve: true };
    commentsMock.create.mockReset().mockResolvedValue(true);
    commentsMock.setStatus.mockReset().mockResolvedValue(true);
    releaseRepairsForComment.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('pins the empty composer to the picked element, and posts there', async () => {
    await openWithComments();
    pick('#total', 'h1 "42"');
    expect(screen.getByText('On: h1 "42"')).toBeInTheDocument();
    pick('#other', 'p');
    expect(screen.getByText('On: p')).toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();

    type('Too high');
    fireEvent.keyDown(composer(), { key: 'Enter' });
    await settle();
    expect(commentsMock.create).toHaveBeenCalledWith(expect.objectContaining({ selector: '#other', text: 'Too high' }));
    expect(screen.queryByText('On: p')).not.toBeInTheDocument();
  });

  it('keeps the anchor of a comment being written, and says why', async () => {
    await openWithComments();
    pick('#total', 'h1 "42"');
    type('Too high');
    composer().focus();
    pick('#other', 'p');

    expect(composer()).toHaveFocus();
    expect(screen.getByText('On: h1 "42"')).toBeInTheDocument();
    expect(screen.queryByText('On: p')).not.toBeInTheDocument();
    expect(screen.getByText(HINT)).toBeInTheDocument();

    type('');
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    pick('#other', 'p');
    expect(screen.getByText('On: p')).toBeInTheDocument();
  });

  it('does not pin a general comment being written, and drops the hint once it is posted', async () => {
    await openWithComments();
    type('Overall fine');
    pick('#total', 'h1 "42"');
    expect(screen.queryByText('On: h1 "42"')).not.toBeInTheDocument();
    expect(screen.getByText(HINT)).toBeInTheDocument();

    fireEvent.keyDown(composer(), { key: 'Enter' });
    await settle();
    expect(commentsMock.create).toHaveBeenCalledWith(expect.objectContaining({ selector: null }));
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });

  it('ignores a pick while the pointer is over the panel', async () => {
    await openWithComments();
    panelOnTheLeft();
    pointerAt(10);
    pick('#total', 'h1 "42"');
    expect(screen.queryByText('On: h1 "42"')).not.toBeInTheDocument();
    type('Too high');
    pick('#total', 'h1 "42"');
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();

    pointerAt(500);
    pick('#total', 'h1 "42"');
    expect(screen.getByText(HINT)).toBeInTheDocument();
  });

  it('opens a card from its pin, unless the pointer is over the panel', async () => {
    commentsMock.threads = [THREAD];
    await openWithComments();
    panelOnTheLeft();
    pointerAt(10);
    fromFrame('first', { type: 'open', id: 't1' });
    expect(reply()).not.toBeInTheDocument();
    pointerAt(500);
    fromFrame('first', { type: 'open', id: 't1' });
    expect(reply()).toBeInTheDocument();
  });

  it('takes no pick from someone who may not comment', async () => {
    commentsMock.capabilities = { canComment: false };
    const show = await openWithComments();
    pick('#total', 'h1 "42"');
    // The composer comes back with nothing the page picked meanwhile.
    commentsMock.capabilities = { canComment: true };
    show(FIRST);
    await settle();
    expect(composer()).toBeInTheDocument();
    expect(screen.queryByText('On: h1 "42"')).not.toBeInTheDocument();
  });

  it('resolves nothing on the word of the frame, only from the card', async () => {
    commentsMock.threads = [THREAD];
    await openWithComments();
    fromFrame('first', { type: 'status', id: 't1', status: 'resolved' });
    await settle();
    expect(commentsMock.setStatus).not.toHaveBeenCalled();
    expect(releaseRepairsForComment).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Mark as resolved' }));
    await settle();
    expect(commentsMock.setStatus).toHaveBeenCalledWith('t1', 'resolved');
    expect(releaseRepairsForComment).toHaveBeenCalledWith('t1');
  });

  it('forgets the anchor and the hint when Comments closes', async () => {
    await openWithComments();
    pick('#total', 'h1 "42"');
    type('Too high');
    pick('#other', 'p');
    await toggleComments();
    await toggleComments();
    expect(composer()).toBeInTheDocument();
    expect(screen.queryByText('On: h1 "42"')).not.toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });

  it('takes the pins off the page when Comments closes', async () => {
    commentsMock.threads = [THREAD];
    await openWithComments();
    const post = vi.spyOn(screen.getByTitle('first').contentWindow, 'postMessage');
    await toggleComments();
    const lists = post.mock.calls.map(([m]) => m).filter((m) => m.type === 'list');
    expect(lists.at(-1)?.comments).toEqual([]);
  });

  it('forgets the anchor and the hint when another artifact opens', async () => {
    const show = await openWithComments();
    pick('#total', 'h1 "42"');
    type('Too high');
    pick('#other', 'p');
    show(SECOND);
    await settle();
    expect(screen.getByTitle('second')).toBeInTheDocument();
    expect(screen.queryByText('On: h1 "42"')).not.toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
  });
});
