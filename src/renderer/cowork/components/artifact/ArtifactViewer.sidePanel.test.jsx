// The Comments panel and Stats share one side panel. Stats is the third
// viewer layer (ENG-4455): Live edit, Comments and Stats are exclusive tabs on
// the panel rail, and comment mode is off while Stats is open.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

const publishMock = vi.hoisted(() => ({ url: '', accessMode: 'restricted', accessLoaded: true }));
const workspaceMock = vi.hoisted(() => ({ mode: 'preview', capabilities: null }));
const statsMock = vi.hoisted(() => ({ enabled: [], value: null }));
const layerMock = vi.hoisted(() => ({ exitMode: vi.fn() }));
const analyticsMock = vi.hoisted(() => ({ trackArtifactStatsOpened: vi.fn() }));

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
vi.mock('../../lib/analytics', () => analyticsMock);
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
    publishedUrl: publishMock.url,
    accessMode: publishMock.accessMode,
    accessLoaded: publishMock.accessLoaded,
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
    supported: false, mode: workspaceMock.mode, setMode: vi.fn(), revisions: [],
    capabilities: workspaceMock.capabilities, commentsReady: true, status: 'idle', repair: null,
    refreshRepair: vi.fn(), releaseRepairsForComment: vi.fn(),
  }),
}));
vi.mock('./stats/useArtifactStats', () => ({
  useArtifactStats: (_artifact, { enabled }) => {
    statsMock.enabled.push(enabled);
    return statsMock.value;
  },
}));
const headerMock = vi.hoisted(() => ({ layout: undefined }));
vi.mock('./ArtifactViewerHeader', () => ({
  // Comments is a tab on the panel rail (ENG-4455), not here.
  ArtifactViewerHeader: ({ workspace, layout }) => (
    <>
      {(() => { headerMock.layout = layout; return null; })()}
      {/* The mode calls older callers still make (repair flows, notices). */}
      <button type="button" onClick={() => workspace.setMode('review')}>Review mode</button>
      <button type="button" onClick={() => workspace.setMode('edit')}>Edit mode</button>
    </>
  ),
}));
vi.mock('./ArtifactViewerBody', () => ({
  ArtifactViewerBody: ({ review, stats }) => (
    <>
      <output
        data-testid="panels"
        data-comments={String(!!review.open)}
        data-comments-panel={String(!!(review.open && review.commentsPanelOpen))}
        data-stats={String(!!stats?.open)}
      />
      <button type="button" onClick={() => review.setCommentsPanelOpen(true)}>Open Comments panel</button>
      {/* The same calls CommentsToolbar and CommentsPanel make. */}
      <button type="button" onClick={() => review.setCommentsPanelOpen((v) => !v)}>Toggle Comments panel</button>
      <button type="button" onClick={() => review.setCommentsPanelOpen(false)}>Close Comments panel</button>
      <button type="button" onClick={() => stats.onClose()}>Close stats</button>
    </>
  ),
}));
vi.mock('./workspace/ArtifactRevisionBar', () => ({ ArtifactRevisionBar: () => null }));
vi.mock('./quickEdit/QuickEditBar', () => ({
  QuickEditBar: ({ focusRequest }) => <output data-testid="ask-bar" data-focus={String(focusRequest)} />,
}));
vi.mock('../ui/Modal', () => ({
  Modal: ({ open, children }) => (open ? <div>{children}</div> : null),
}));
vi.mock('../ConfirmModal', () => ({ ConfirmModal: () => null }));

import { ArtifactViewer } from './ArtifactViewer';
import { VoiceCallContext } from '../../lib/voice/voiceCallContext';

const CARD = {
  // Dashed on purpose: the event carries the normalized bare-hex identity.
  id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
  title: 'C',
  type: 'document',
  ext: '.html',
  path: '/artifacts/c/index.html',
};

const CARD_ID = 'cccccccccccccccccccccccccccccccc';
const OTHER = { ...CARD, id: 'dddddddddddddddddddddddddddddddd', path: '/artifacts/d/index.html' };

const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const panels = () => screen.getByTestId('panels').dataset;
const click = (name) => fireEvent.click(screen.getByRole('button', { name }));

function renderViewer(call = { shortcut: null, card: null }) {
  const props = { open: true, artifact: CARD, onClose: vi.fn(), onChange: vi.fn() };
  const wrap = (value) => <VoiceCallContext.Provider value={value}><ArtifactViewer {...props} /></VoiceCallContext.Provider>;
  const view = render(wrap(call));
  const rerender = () => view.rerender(wrap(call));
  rerender.withCall = (next) => view.rerender(wrap(next));
  return rerender;
}

beforeEach(() => {
  publishMock.url = 'https://view.example/a/1';
  publishMock.accessMode = 'restricted';
  publishMock.accessLoaded = true;
  workspaceMock.mode = 'preview';
  workspaceMock.capabilities = null;
  statsMock.enabled = [];
  statsMock.value = {
    data: null, loading: false, error: null, trackingBusy: false,
    reload: vi.fn(), setTracking: vi.fn(),
  };
  layerMock.exitMode.mockClear();
  analyticsMock.trackArtifactStatsOpened.mockClear();
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
});

describe('ArtifactViewer side panel', () => {
  it('offers Stats as a tab on the panel rail beside Comments, pressed while open', async () => {
    renderViewer();
    await settle();

    const rail = screen.getByRole('toolbar', { name: 'Viewer panels' });
    const stats = within(rail).getByRole('button', { name: 'Stats' });
    expect(within(rail).getByRole('button', { name: 'Comments' })).toBeInTheDocument();
    expect(stats).toHaveAttribute('aria-pressed', 'false');
    expect(stats).toHaveAccessibleDescription('Who viewed and for how long');
    expect(panels().stats).toBe('false');
    expect(statsMock.enabled.every((enabled) => enabled === false)).toBe(true);

    click('Stats');

    expect(panels().stats).toBe('true');
    expect(screen.getByRole('button', { name: 'Stats' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('turns the Stats toggle off from the panel close button', async () => {
    renderViewer();
    await settle();
    click('Stats');

    click('Close stats');

    expect(panels().stats).toBe('false');
    expect(screen.getByRole('button', { name: 'Stats' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('does not remember Stats across a viewer close', async () => {
    const props = { onClose: vi.fn(), onChange: vi.fn(), artifact: CARD };
    const view = render(<ArtifactViewer {...props} open />);
    await settle();
    click('Stats');

    view.rerender(<ArtifactViewer {...props} open={false} />);
    await settle();
    view.rerender(<ArtifactViewer {...props} open />);
    await settle();

    expect(panels().stats).toBe('false');
    expect(screen.getByRole('button', { name: 'Stats' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('turns comment mode and the Comments panel off when Stats opens', async () => {
    renderViewer();
    await settle();
    click('Comments');
    click('Open Comments panel');
    expect(panels()).toMatchObject({ comments: 'true', commentsPanel: 'true', stats: 'false' });

    click('Stats');

    expect(panels()).toMatchObject({ comments: 'false', commentsPanel: 'false', stats: 'true' });
    expect(layerMock.exitMode).toHaveBeenCalled();
  });

  it('closes Stats from the Comments button', async () => {
    renderViewer();
    await settle();
    click('Stats');

    click('Comments');

    expect(panels()).toMatchObject({ comments: 'true', stats: 'false' });
  });

  it('closes Stats when the Comments panel opens', async () => {
    renderViewer();
    await settle();
    click('Stats');

    click('Open Comments panel');

    expect(panels().stats).toBe('false');
  });

  it("opens the comment controls and panel after closing Stats on setMode('review')", async () => {
    renderViewer();
    await settle();
    click('Stats');

    click('Review mode');
    await settle();

    expect(panels()).toMatchObject({ comments: 'true', commentsPanel: 'true', stats: 'false' });
  });

  it("turns Comments off for Source: setMode('edit') turns Source on and closes Comments", async () => {
    renderViewer();
    await settle();
    click('Comments');

    click('Edit mode');
    await settle();

    expect(panels()).toMatchObject({ comments: 'false', commentsPanel: 'false', stats: 'false' });
  });

  it('loads stats only while the panel is open', async () => {
    renderViewer();
    await settle();
    expect(statsMock.enabled.at(-1)).toBe(false);

    click('Stats');
    expect(statsMock.enabled.at(-1)).toBe(true);

    click('Stats');
    expect(statsMock.enabled.at(-1)).toBe(false);
  });

  it('does not offer Stats for an unpublished artifact', async () => {
    publishMock.url = '';
    renderViewer();
    await settle();

    expect(screen.queryByRole('button', { name: 'Stats' })).toBeNull();
    expect(statsMock.enabled.at(-1)).toBe(false);
    expect(panels().stats).toBe('false');
  });

  it('toggles the Comments panel through an updater without touching Stats', async () => {
    renderViewer();
    await settle();
    click('Comments');
    // The Comments tab opens the toolbar and panel.
    expect(panels()).toMatchObject({ comments: 'true', commentsPanel: 'true', stats: 'false' });

    click('Toggle Comments panel');
    expect(panels()).toMatchObject({ comments: 'true', commentsPanel: 'false', stats: 'false' });
    click('Toggle Comments panel');
    expect(panels()).toMatchObject({ comments: 'true', commentsPanel: 'true', stats: 'false' });
    click('Toggle Comments panel');

    click('Stats');
    click('Close Comments panel');
    expect(panels()).toMatchObject({ comments: 'false', commentsPanel: 'false', stats: 'true' });
  });

  it('keeps the Comments panel open across a viewer close', async () => {
    const props = { onClose: vi.fn(), onChange: vi.fn(), artifact: CARD };
    const view = render(<ArtifactViewer {...props} open />);
    await settle();
    click('Comments');
    click('Open Comments panel');

    view.rerender(<ArtifactViewer {...props} open={false} />);
    await settle();
    view.rerender(<ArtifactViewer {...props} open />);
    await settle();

    expect(panels()).toMatchObject({ comments: 'true', commentsPanel: 'true' });
  });

  it('closes Stats when the artifact stops being published', async () => {
    const rerender = renderViewer();
    await settle();
    click('Stats');

    publishMock.url = '';
    rerender();
    await settle();

    expect(panels().stats).toBe('false');
  });
});

describe('ArtifactViewer stats analytics', () => {
  const track = () => analyticsMock.trackArtifactStatsOpened;

  it('reports the first successful load of each open, once', async () => {
    const rerender = renderViewer();
    await settle();
    click('Stats');
    expect(track()).not.toHaveBeenCalled();

    statsMock.value = { ...statsMock.value, data: { total_views: 3 } };
    rerender();
    await settle();
    expect(track()).toHaveBeenCalledTimes(1);
    expect(track()).toHaveBeenCalledWith({
      artifactId: CARD_ID,
      accessMode: 'restricted',
      hasViews: true,
    });

    rerender();
    await settle();
    expect(track()).toHaveBeenCalledTimes(1);

    click('Stats');
    statsMock.value = { ...statsMock.value, data: null };
    rerender();
    click('Stats');
    statsMock.value = { ...statsMock.value, data: { total_views: 0 } };
    rerender();
    await settle();

    expect(track()).toHaveBeenCalledTimes(2);
    expect(track()).toHaveBeenLastCalledWith({
      artifactId: CARD_ID,
      accessMode: 'restricted',
      hasViews: false,
    });
  });

  // The hosts keep the viewer mounted and only flip `open`.
  it('does not reopen Stats or report it for the next artifact after a close', async () => {
    const props = { onClose: vi.fn(), onChange: vi.fn() };
    const view = render(<ArtifactViewer {...props} open artifact={CARD} />);
    await settle();
    click('Stats');
    statsMock.value = { ...statsMock.value, data: { total_views: 3 } };
    view.rerender(<ArtifactViewer {...props} open artifact={CARD} />);
    await settle();
    expect(track()).toHaveBeenCalledTimes(1);

    view.rerender(<ArtifactViewer {...props} open={false} artifact={CARD} />);
    await settle();
    view.rerender(<ArtifactViewer {...props} open artifact={OTHER} />);
    await settle();

    expect(panels().stats).toBe('false');
    expect(statsMock.enabled.at(-1)).toBe(false);
    expect(track()).toHaveBeenCalledTimes(1);
  });

  // usePublish reports 'public' until the real access mode loads.
  it('sends a null access mode until access has loaded', async () => {
    publishMock.accessMode = 'public';
    publishMock.accessLoaded = false;
    const rerender = renderViewer();
    await settle();
    click('Stats');

    statsMock.value = { ...statsMock.value, data: { total_views: 5 } };
    rerender();
    await settle();

    expect(track()).toHaveBeenCalledWith({ artifactId: CARD_ID, accessMode: null, hasViews: true });
  });

  // Another artifact on screen mounts a new pane, and Stats is not remembered.
  it('starts another artifact without Stats, and reports it once Stats is opened there', async () => {
    const props = { open: true, onClose: vi.fn(), onChange: vi.fn() };
    const view = render(<ArtifactViewer {...props} artifact={CARD} />);
    await settle();
    click('Stats');
    statsMock.value = { ...statsMock.value, data: { total_views: 3 } };
    view.rerender(<ArtifactViewer {...props} artifact={CARD} />);
    await settle();
    expect(track()).toHaveBeenCalledTimes(1);

    // The real hook returns no data for an artifact it has not loaded yet.
    statsMock.value = { ...statsMock.value, data: null };
    view.rerender(<ArtifactViewer {...props} artifact={OTHER} />);
    await settle();
    expect(panels().stats).toBe('false');
    expect(track()).toHaveBeenCalledTimes(1);

    click('Stats');
    statsMock.value = { ...statsMock.value, data: { total_views: 0 } };
    view.rerender(<ArtifactViewer {...props} artifact={OTHER} />);
    await settle();

    expect(track()).toHaveBeenCalledTimes(2);
    expect(track()).toHaveBeenLastCalledWith({
      artifactId: 'dddddddddddddddddddddddddddddddd',
      accessMode: 'restricted',
      hasViews: false,
    });
  });

  // ENG-4560: the Artifacts page's open-comments counter.
  it('opens on Comments for a comments request, without remembering it for the next open', async () => {
    const props = { onClose: vi.fn(), onChange: vi.fn(), artifact: CARD };
    const view = render(<ArtifactViewer {...props} open commentsRequest={{}} />);
    await settle();

    expect(panels()).toMatchObject({ comments: 'true', commentsPanel: 'true', stats: 'false' });
    expect(screen.getByRole('button', { name: 'Comments' })).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('cowork.artifactViewer.layers.v1')).toBeNull();

    view.rerender(<ArtifactViewer {...props} open={false} />);
    await settle();
    view.rerender(<ArtifactViewer {...props} open />);
    await settle();

    expect(panels()).toMatchObject({ comments: 'false', commentsPanel: 'false' });
  });
});


// A phone or a narrow window edits by chatting (the bar at the bottom) only:
// the rail offers Edit, which goes to that bar, and Stats. No Live edit, no
// Comments.
describe.each([['a phone', 390], ['a narrow window', 800]])('ArtifactViewer on %s', (_name, width) => {
  let wide;
  beforeEach(() => {
    wide = window.innerWidth;
    act(() => { window.innerWidth = width; window.dispatchEvent(new Event('resize')); });
  });
  afterEach(() => {
    act(() => { window.innerWidth = wide; window.dispatchEvent(new Event('resize')); });
  });

  it('offers Edit and Stats on its rail, and opens with comments off', async () => {
    workspaceMock.capabilities = { canQuickEdit: true, canEdit: true };
    window.localStorage.setItem('cowork.artifactViewer.layers.v1', JSON.stringify({ comments: true }));
    renderViewer();
    await settle();
    const rail = screen.getByRole('toolbar', { name: 'Viewer panels' });
    expect(within(rail).getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent))
      .toEqual(expect.arrayContaining(['Edit', 'Stats']));
    expect(within(rail).queryByRole('button', { name: 'Comments' })).toBeNull();
    expect(within(rail).queryByRole('button', { name: 'Live edit' })).toBeNull();
    expect(panels().comments).toBe('false');
  });

  it('takes the person to the ask bar from Edit, and not before', async () => {
    workspaceMock.capabilities = { canQuickEdit: true, canEdit: true };
    renderViewer();
    await settle();
    const bar = screen.getByTestId('ask-bar');
    const before = bar.dataset.focus;
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Viewer panels' })).getByRole('button', { name: 'Edit' }));
    expect(Number(bar.dataset.focus)).toBe(Number(before) + 1);
  });

  it('offers no Edit where the artifact takes no asked-for changes', async () => {
    renderViewer();
    await settle();
    expect(within(screen.getByRole('toolbar', { name: 'Viewer panels' })).queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});

// The voice call from the viewer (it covers the app's floating card): the
// app's own call button under Stats, with all its rules, and the call's card
// inside the viewer while a call is up.
describe('ArtifactViewer voice call', () => {
  const railButton = (name) => within(screen.getByRole('toolbar', { name: 'Viewer panels' })).queryByRole('button', { name });

  it('starts a call from under Stats', async () => {
    const onClick = vi.fn();
    renderViewer({ shortcut: { label: 'Call Anton', onClick }, card: null });
    await settle();
    const names = within(screen.getByRole('toolbar', { name: 'Viewer panels' })).getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names.indexOf('Call Anton')).toBe(names.indexOf('Stats') + 1);
    fireEvent.click(railButton('Call Anton'));
    expect(onClick).toHaveBeenCalledOnce();
    expect(railButton('Call Anton')).toHaveAccessibleDescription('Ask for changes by voice');
  });

  it('shows the call that is on, with its card inside the viewer', async () => {
    const rerender = renderViewer({ shortcut: { label: 'Call Anton', onClick: vi.fn() }, card: null });
    await settle();
    expect(screen.queryByTestId('call-card')).toBeNull();
    rerender.withCall({ shortcut: { label: 'On a call with Anton', live: true }, card: <div data-testid="call-card" /> });
    expect(railButton('On a call with Anton')).toHaveAttribute('data-live');
    expect(screen.getByTestId('call-card')).toBeInTheDocument();
  });

  it('is dim while another call is on, and absent where voice is not offered', async () => {
    const rerender = renderViewer({ shortcut: { label: 'Another call is on', disabled: true }, card: null });
    await settle();
    expect(railButton('Another call is on')).toHaveAttribute('aria-disabled', 'true');
    rerender.withCall({ shortcut: null, card: null });
    expect(railButton(/call/i)).toBeNull();
  });
});

describe('ArtifactViewer full screen toggle', () => {
  let wide;
  beforeEach(() => { wide = window.innerWidth; });
  afterEach(() => {
    act(() => { window.innerWidth = wide; window.dispatchEvent(new Event('resize')); });
  });

  it('is offered on a wide screen, and not on a phone, where the viewer is always full screen', async () => {
    act(() => { window.innerWidth = 1280; window.dispatchEvent(new Event('resize')); });
    const rerender = renderViewer();
    await settle();
    expect(headerMock.layout).toBeTruthy();
    act(() => { window.innerWidth = 390; window.dispatchEvent(new Event('resize')); });
    rerender();
    expect(headerMock.layout).toBeNull();
  });
});
