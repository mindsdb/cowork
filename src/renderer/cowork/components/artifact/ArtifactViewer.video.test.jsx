/*
 * A video artifact in the viewer (ENG-6072, ENG-6075): the player with the
 * sidecar's scenes, time comments (made from the player, shown as markers,
 * sent to Anton with their anchor), the "Ask for a change" bar's scope, and
 * "Insert clip". The quick-edit stream is mocked at streamQuickEdit, the
 * sidecar at fetchAuthenticatedResponse.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const commentsPanel = vi.hoisted(() => ({ props: null }));
const workspaceMock = vi.hoisted(() => ({
  supported: true, mode: 'preview', setMode: vi.fn(), source: null, dirty: false,
  currentRevision: { id: 'r1' }, revisions: [],
  // As a video's workspace answers: no editable source, so no quick-edit grant.
  capabilities: { role: 'owner', canEdit: true }, capabilitiesFromServer: true,
  commentsReady: true, status: 'ready', error: '', conflict: null, repair: null,
  load: vi.fn(async () => {}), save: vi.fn(), draft: '', discard: vi.fn(), compareRevision: vi.fn(),
  refreshRepair: vi.fn(), addressWithAgent: vi.fn(), cancelRepair: vi.fn(),
  releaseRepairsForComment: vi.fn(async () => {}),
}));
const workspaceApi = vi.hoisted(() => ({
  loadArtifactDraftDocument: vi.fn(), loadArtifactDraftText: vi.fn(), streamQuickEdit: vi.fn(), undoQuickEdit: vi.fn(),
  loadArtifactRevisions: vi.fn(async () => ({ revisions: [{ id: 'r1' }] })),
  canUseArtifactWorkspace: (a) => !!a?.id,
  loadArtifactSource: vi.fn(async () => { throw Object.assign(new Error('missing'), { status: 404 }); }),
  saveArtifactSource: vi.fn(),
  workspaceRequest: vi.fn(), workspaceRequestError: vi.fn(),
}));
const sidecarFetch = vi.hoisted(() => vi.fn());

vi.mock('../../api', () => ({
  allocateConversationId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  mountArtifactPreview: vi.fn(), previewArtifact: vi.fn(), unpublishArtifact: vi.fn(), artifactServeUrl: vi.fn(),
  submitArtifactCheck: vi.fn(), fetchArtifacts: vi.fn(async () => []),
  sendablePicks: () => ({ sendsPicks: false, model: null, reasoningEffort: null }),
}));
vi.mock('../../lib/authenticatedResource', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchAuthenticatedResponse: sidecarFetch,
}));
vi.mock('../../lib/artifactsStore', () => ({
  deleteArtifactAndSync: vi.fn(), noteArtifactChanged: vi.fn(), noteArtifactRenamed: vi.fn(), onArtifactRenamed: () => () => {},
}));
vi.mock('../../lib/artifactWorkspaceApi', () => workspaceApi);
// The desktop: the local server takes the token from the network layer, so the player streams the file.
vi.mock('../../../platform/host', () => ({
  getAccessToken: () => Promise.resolve(null),
  host: {
    isElectron: true, isWeb: false, isMac: () => true, isLocalApiOrigin: () => true,
    getApiOrigin: () => 'http://127.0.0.1:26866', openExternal: vi.fn(), openPath: vi.fn(),
  },
}));
vi.mock('./publish/usePublish', () => ({
  usePublish: () => ({ publishedUrl: '', accessMode: 'public', artifactKey: 'artifact/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', busy: false }),
}));
vi.mock('../share/ArtifactShareButton', () => ({ ArtifactShareButton: () => null, SharedArtifactButton: () => null }));
const commentsState = vi.hoisted(() => ({ threads: [] }));
vi.mock('./comments', () => ({
  useArtifactComments: () => ({
    threads: commentsState.threads, viewer: null, unreadCount: 0, capabilities: { canComment: true },
    create: vi.fn(), reply: vi.fn(), setStatus: async () => true,
    editThread: vi.fn(), deleteThread: vi.fn(), editReply: vi.fn(), deleteReply: vi.fn(), markRead: vi.fn(),
  }),
  useArtifactCommentLayer: () => ({
    mode: false, anchorStates: {}, onIframeLoad: vi.fn(), exitMode: vi.fn(),
    toggleMode: vi.fn(), focus: vi.fn(), hlOn: vi.fn(), hlOff: vi.fn(),
  }),
  CommentsPanel: (props) => { commentsPanel.props = props; return null; },
  CommentsToolbar: () => null,
}));
vi.mock('./workspace/useArtifactWorkspace', () => ({ useArtifactWorkspace: () => workspaceMock }));
vi.mock('./workspace/ArtifactComparison', () => ({ ArtifactComparison: () => null }));
vi.mock('./workspace/TextSelectionComment', () => ({ TextSelectionComment: () => null }));
vi.mock('./workspace/ArtifactRevisionBar', () => ({ ArtifactRevisionBar: () => <div className="artifact-revision-bar" /> }));
vi.mock('../ui/Modal', () => ({
  Modal: ({ children, open = true }) => (open ? <div data-testid="modal">{children}</div> : null),
  ModalHeader: ({ title }) => <h2>{title}</h2>,
  ModalBody: ({ children }) => <div>{children}</div>,
  ModalFooter: ({ children }) => <div>{children}</div>,
}));

import { ArtifactViewer } from './ArtifactViewer';
import { ModelPickerContext } from '../../lib/modelPickerContext';

const ID = 'aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa';
const CLIP_ID = 'cccccccccccc4ccc8ccccccccccccccc';
const artifact = {
  id: ID, projectId: 'proj-1', slug: 'promo', title: 'Promo', type: 'file', ext: '.mp4',
  path: '/artifacts/promo/promo.mp4', canonicalPath: '/artifacts/promo/promo.mp4',
  draftUrl: `/api/v1/artifacts/drafts/proj-1/${ID}/promo.mp4`,
  capabilities: { role: 'owner', canEdit: true },
};
const SIDECAR = {
  version: 1, duration: 30, fps: 30,
  scenes: [
    { id: 'intro', start: 0, end: 10, label: 'Intro' },
    { id: 'features', start: 10, end: 20, label: 'Features' },
    { id: 'pricing', start: 20, end: 30, label: 'Pricing' },
  ],
};
const TIME_THREAD = {
  id: 'th-1', status: 'open', created_at: '2026-12-01T00:00:00Z',
  selector: JSON.stringify({ kind: 'time', start: 12, end: 15 }),
  payload: { text: 'Too fast here', replies: [] },
};

const plays = (...events) => async (_artifact, _body, { onEvent }) => { events.forEach((event) => onEvent(event)); };
const agentDone = { type: 'done', status: 'agent', summary: '', scope: { message: 'scoped' } };

beforeEach(() => {
  vi.clearAllMocks();
  commentsState.threads = [];
  commentsPanel.props = null;
  sidecarFetch.mockResolvedValue({ json: async () => SIDECAR });
  workspaceApi.streamQuickEdit.mockImplementation(plays({ type: 'route', route: 'agent', reason: 'video_not_editable' }, agentDone));
  vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(30);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

async function renderVideo({ video = { available: true, profile: null } } = {}) {
  const onAddressWithAgent = vi.fn(async () => true);
  const view = render(
    <ModelPickerContext.Provider value={{ models: [], modelMeta: null, video }}>
      <ArtifactViewer open artifact={artifact} onClose={vi.fn()} conversationId="conv-1" onAddressWithAgent={onAddressWithAgent} />
    </ModelPickerContext.Provider>,
  );
  const player = await screen.findByTestId('video-preview');
  const el = player.querySelector('video');
  act(() => { fireEvent.loadedMetadata(el); });
  await waitFor(() => expect(player.querySelectorAll('[data-scene-id]')).toHaveLength(3));
  return { ...view, player, el, onAddressWithAgent };
}

function seekTo(el, seconds) {
  el.currentTime = seconds;
  act(() => { fireEvent.timeUpdate(el); });
}

describe('a video in the viewer', () => {
  it('plays the file directly and draws the sidecar scenes', async () => {
    const { el } = await renderVideo();
    expect(el.getAttribute('src')).toContain(`/drafts/proj-1/${ID}/promo.mp4`);
    expect(sidecarFetch.mock.calls[0][0]).toContain('/promo.video.json');
    expect(screen.queryByTitle(/preview/i)).toBeNull();
  });

  it('is a plain player when the video has no sidecar', async () => {
    sidecarFetch.mockRejectedValue(Object.assign(new Error('nf'), { status: 404 }));
    render(<ArtifactViewer open artifact={artifact} onClose={vi.fn()} conversationId="conv-1" />);
    const player = await screen.findByTestId('video-preview');
    await waitFor(() => expect(sidecarFetch).toHaveBeenCalled());
    expect(player.querySelector('.video-timeline-scenes')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('comments at the playhead: the composer opens on that moment', async () => {
    const { el } = await renderVideo();
    seekTo(el, 12.4);
    fireEvent.click(screen.getByRole('button', { name: /Comment at 0:12/ }));
    await waitFor(() => expect(commentsPanel.props?.anchor?.label).toBe('0:12'));
    expect(JSON.parse(commentsPanel.props.anchor.selector)).toEqual({ kind: 'time', start: 12.4 });
  });

  it('shows a time comment as a marker that seeks, and its card seeks too', async () => {
    commentsState.threads = [TIME_THREAD];
    const { el } = await renderVideo();
    fireEvent.click(screen.getByRole('button', { name: /^Comments/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Too fast here/ }));
    expect(el.currentTime).toBe(12);
    seekTo(el, 0);
    await waitFor(() => expect(commentsPanel.props).not.toBeNull());
    act(() => { commentsPanel.props.onFocusThread('th-1'); });
    expect(el.currentTime).toBe(12);
  });

  it('sends a time comment to Anton with its anchor and its scene', async () => {
    commentsState.threads = [TIME_THREAD];
    await renderVideo();
    fireEvent.click(screen.getByRole('button', { name: /^Comments/ }));
    await waitFor(() => expect(commentsPanel.props?.onAddressWithAgent).toBeTypeOf('function'));
    await act(async () => { await commentsPanel.props.onAddressWithAgent(TIME_THREAD); });
    await waitFor(() => expect(workspaceApi.streamQuickEdit).toHaveBeenCalled());
    const body = workspaceApi.streamQuickEdit.mock.calls[0][1];
    // The server heads it with "At 0:12–0:15 (scene: Features)"; the message doesn't repeat it.
    expect(body.anchor).toEqual({ kind: 'time', start: 12, end: 15 });
    expect(body.message).toBe('Address this comment:\n> Too fast here');
  });

  it('scopes "Ask for a change": whole video by default, then the moment on screen', async () => {
    const { el } = await renderVideo();
    const group = screen.getByRole('group', { name: 'What to change' });
    expect(group).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Whole video' })).toHaveAttribute('aria-pressed', 'true');
    const box = screen.getByRole('textbox', { name: 'Ask for a change' });
    fireEvent.change(box, { target: { value: 'Brighter' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(workspaceApi.streamQuickEdit).toHaveBeenCalledTimes(1));
    expect(workspaceApi.streamQuickEdit.mock.calls[0][1]).not.toHaveProperty('anchor');

    seekTo(el, 21);
    fireEvent.click(await screen.findByRole('button', { name: /^At 0:21/ }));
    fireEvent.change(box, { target: { value: 'Bigger price' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(workspaceApi.streamQuickEdit).toHaveBeenCalledTimes(2));
    expect(workspaceApi.streamQuickEdit.mock.calls[1][1]).toMatchObject({ message: 'Bigger price', anchor: { kind: 'time', start: 21 } });
  });

  it('inserts a clip from the project at the playhead, as a change scoped there that names the clip', async () => {
    const api = await import('../../api');
    api.fetchArtifacts.mockResolvedValue([
      { id: CLIP_ID, projectId: 'proj-1', title: 'City at dusk', path: '/artifacts/clips/city.mp4', draftUrl: `/api/v1/artifacts/drafts/proj-1/${CLIP_ID}/city.mp4` },
    ]);
    const { el } = await renderVideo({ video: { available: false, profile: null } });
    seekTo(el, 7);
    fireEvent.click(screen.getByRole('button', { name: 'Insert clip at 0:07' }));
    fireEvent.click(await screen.findByRole('radio', { name: 'City at dusk' }));
    fireEvent.click(screen.getByRole('button', { name: 'Insert' }));
    await waitFor(() => expect(workspaceApi.streamQuickEdit).toHaveBeenCalled());
    const body = workspaceApi.streamQuickEdit.mock.calls[0][1];
    expect(body.anchor).toEqual({ kind: 'time', start: 7 });
    expect(body).not.toHaveProperty('clip');
    expect(body.message).toBe(`Insert the clip “City at dusk” (artifact ${CLIP_ID}, file city.mp4) at this point, and re-cut the video around it.`);
  });
});
