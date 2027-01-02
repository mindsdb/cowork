/*
 * Regression guards for the viewer split into ArtifactPane and the modal shell.
 * The pane mounts on every open, so what the old always-mounted viewer kept by
 * staying mounted now depends on these guards: the leave wrapper, the open
 * counter key, mountedRef, the per-open cache-buster and viewerSession.
 *
 * The mocks are those of ArtifactViewer.unsavedEdit.test.jsx (real header,
 * body, workspace hook and modal), plus a loadHtmlPreview spy, a publish hook
 * that hands out its onChange, and a stubbed rename request.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';

const publishMock = vi.hoisted(() => ({ onChange: null }));

vi.mock('../../api', () => ({
  allocateConversationId: () => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  artifactServeUrl: () => '',
  mountArtifactPreview: vi.fn(),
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
  canUseArtifactWorkspace: () => true,
  loadArtifactSource: vi.fn(),
  saveArtifactSource: vi.fn(),
  loadArtifactRevisions: vi.fn(async () => ({ revisions: [] })),
  loadArtifactDraftText: vi.fn(),
  loadArtifactDraftDocument: vi.fn(),
  renameArtifact: vi.fn(),
}));
vi.mock('../../../platform/host', () => ({
  // The model picker's console links read the signed-in account.
  getAccessToken: () => Promise.resolve(null),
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
  usePublish: (_artifact, { onChange }) => {
    publishMock.onChange = onChange;
    return { publishedUrl: '', accessMode: 'public', artifactKey: '', busy: false };
  },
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
const loadHtmlPreview = vi.hoisted(() => vi.fn(async () => ({ kind: 'static', doc: '<p>A</p>' })));
vi.mock('./htmlPreviewSource', async (importOriginal) => ({ ...(await importOriginal()), loadHtmlPreview }));

import { ArtifactViewer } from './ArtifactViewer';
import { HtmlPreviewError } from './htmlPreviewSource';
import { host } from '../../../platform/host';
import { viewerSession } from './viewerSession';
import { previewArtifact } from '../../api';
import { loadArtifactSource, renameArtifact } from '../../lib/artifactWorkspaceApi';
import { ModelPickerContext } from '../../lib/modelPickerContext';

const DATA = load(readFileSync(resolve(__dirname, 'ArtifactViewer.unsavedEdit.test.yaml'), 'utf8'));
const SAVED_TEXT = DATA.savedText;
const TYPED_TEXT = DATA.typedText;
const EDITED_TEXT = `${SAVED_TEXT}${TYPED_TEXT}`;
const ARTIFACT = DATA.artifact;

function savedSource(capabilities = {}) {
  return {
    ...DATA.source,
    artifactId: ARTIFACT.id,
    content: SAVED_TEXT,
    revisions: [],
    capabilities: { ...DATA.source.capabilities, ...capabilities },
  };
}

let user;

const editor = () => screen.queryByLabelText('Edit notes.md');

async function openEditor() {
  const toggle = await screen.findByRole('button', { name: 'Live edit' });
  if (toggle.getAttribute('aria-pressed') !== 'true') await user.click(toggle);
  return screen.findByLabelText('Edit notes.md');
}

async function typeUnsavedText() {
  await user.type(await openEditor(), TYPED_TEXT);
  expect(editor()).toHaveValue(EDITED_TEXT);
  expect(editor()).toHaveFocus();
}

const pressEscape = () => user.keyboard('{Escape}');

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  viewerSession.reset();
  loadHtmlPreview.mockClear();
  publishMock.onChange = null;
  user = userEvent.setup();
  previewArtifact.mockResolvedValue({ content: SAVED_TEXT, truncated: false });
  loadArtifactSource.mockImplementation(async () => savedSource());
});

describe('ArtifactViewer after the split', () => {
  it('asks before Esc drops text that became unsaved after it opened', async () => {
    const onClose = vi.fn();
    render(<ArtifactViewer open artifact={ARTIFACT} onClose={onClose} />);
    await typeUnsavedText();

    await pressEscape();

    expect(await screen.findByRole('dialog', { name: 'Discard changes?' })).toBeInTheDocument();
    expect(editor()).toHaveValue(EDITED_TEXT);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('opens a running app in the browser when its preview fails', async () => {
    loadHtmlPreview.mockRejectedValueOnce(new HtmlPreviewError('Preview proxy unavailable', { stage: 'mount', port: 5000 }));
    const app = { title: 'App', ext: '.html', type: 'fullstack-stateless-app', path: '/p/app/static/index.html' };
    render(<ArtifactViewer open artifact={app} onClose={vi.fn()} />);

    expect(await screen.findByText('Preview proxy unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open' }));

    expect(host.openExternal).toHaveBeenCalledWith('http://127.0.0.1:5000');
  });

  it('keeps one mount while an id-less artifact changes', async () => {
    const card = { title: 'A', ext: '.html', type: 'document', path: '/p/a.html' };
    const { rerender } = render(<ArtifactViewer open artifact={card} onClose={vi.fn()} />);
    const close = await screen.findByRole('button', { name: 'Close' });
    rerender(<ArtifactViewer open artifact={{ ...card, mtime: 9 }} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Close' })).toBe(close);
  });

  it('reports nothing from a late change after close', async () => {
    const onChange = vi.fn();
    // As the hosts wire it: `open` derives from the state onChange writes.
    function Host() {
      const [shown, setShown] = useState(ARTIFACT);
      return (
        <ArtifactViewer
          open={!!shown}
          artifact={shown}
          onClose={() => setShown(null)}
          onChange={(updated) => { onChange(updated); setShown(updated); }}
        />
      );
    }
    render(<Host />);
    await screen.findByRole('button', { name: 'Close' });
    const lateReport = publishMock.onChange;
    onChange.mockClear();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    act(() => lateReport({ ...ARTIFACT, accessMode: 'restricted', accessEmails: ['x@y.com'] }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('gives an artifact with no mtime a new preview URL on every open', async () => {
    const card = { id: 'a1', title: 'A', ext: '.html', type: 'document', path: '/a/index.html' };
    const { rerender } = render(<ArtifactViewer open artifact={card} onClose={vi.fn()} />);
    await waitFor(() => expect(loadHtmlPreview).toHaveBeenCalledTimes(1));
    rerender(<ArtifactViewer open={false} artifact={card} onClose={vi.fn()} />);
    rerender(<ArtifactViewer open artifact={card} onClose={vi.fn()} />);
    await waitFor(() => expect(loadHtmlPreview).toHaveBeenCalledTimes(2));
    const [first, second] = loadHtmlPreview.mock.calls.map(([options]) => options.cacheVersion);
    expect(second).not.toBe(first);
  });

  it('keeps a rename in the header while the props still carry the old title', async () => {
    loadArtifactSource.mockImplementation(async () => savedSource({ canRename: true }));
    renameArtifact.mockResolvedValue({ name: 'New name', linkTitle: 'updated' });
    const { rerender } = render(<ArtifactViewer open artifact={ARTIFACT} onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: `Rename artifact: ${ARTIFACT.title}` }));
    await user.keyboard('New name{Enter}');
    await waitFor(() => expect(renameArtifact).toHaveBeenCalledWith(ARTIFACT, 'New name'));

    // The host renders again before its lists catch up: a new object, old title.
    rerender(<ArtifactViewer open artifact={{ ...ARTIFACT }} onClose={vi.fn()} />);
    await waitFor(() => expect(document.getElementById('artifact-viewer-title')).toHaveTextContent('New name'));
    expect(screen.getByRole('button', { name: 'Rename artifact: New name' })).toBeInTheDocument();
  });

  it('opens the quick edit bar on the last model picked, and on the router once that model is gone', async () => {
    loadArtifactSource.mockImplementation(async () => savedSource({ canQuickEdit: true }));
    const catalog = {
      models: [
        { id: 'claude-sonnet', name: 'Claude Sonnet' },
        { id: 'fast-model', name: 'Fast model' },
      ],
      modelMeta: { modelProviders: {}, modelEfforts: {} },
    };
    const withoutFast = { ...catalog, models: catalog.models.filter((m) => m.id !== 'fast-model') };
    const viewer = (open, models) => (
      <ModelPickerContext.Provider value={models}>
        <ArtifactViewer open={open} artifact={ARTIFACT} onClose={vi.fn()} />
      </ModelPickerContext.Provider>
    );
    const modelPill = () => screen.findByRole('combobox', { name: 'Choose model' });
    const { rerender } = render(viewer(true, catalog));

    await user.click(await modelPill());
    await user.click(await screen.findByRole('option', { name: /Fast model/ }));
    expect(await modelPill()).toHaveTextContent('Fast model');

    rerender(viewer(false, catalog));
    rerender(viewer(true, catalog));
    expect(await modelPill()).toHaveTextContent('Fast model');

    rerender(viewer(false, withoutFast));
    rerender(viewer(true, withoutFast));
    expect(await modelPill()).toHaveTextContent('Model Router');
  });
});
