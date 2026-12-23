/*
 * The chat's artifact column with the real pane and the real artifacts store:
 * what the store learns while the artifact is open must not undo what the
 * pane shows.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const server = vi.hoisted(() => ({ cards: [], deleted: false, loads: [] }));

vi.mock('../../api', async (original) => ({
  ...(await original()),
  fetchArtifactsStrict: vi.fn(async () => server.cards),
  deleteArtifact: vi.fn(async () => {
    server.deleted = true;
    server.cards = [];
    return { status: 'ok' };
  }),
  unpublishArtifact: vi.fn(async () => ({
    status: 'ok', takenDown: false, liveLink: 'https://view.example/a', reason: 'no_owner_record',
  })),
}));
vi.mock('../../../platform/host', async (original) => ({
  ...(await original()),
  host: {
    isElectron: true, isWeb: false, isMac: () => false, getPlatform: () => 'linux',
    isLocalApiOrigin: () => true, getApiOrigin: () => 'http://127.0.0.1:26866',
    openExternal: vi.fn(), openPath: vi.fn(),
  },
  getAccessToken: async () => null,
}));
vi.mock('./publish/usePublish', () => ({
  usePublish: () => ({
    publishedUrl: 'https://view.example/a', accessMode: 'public', accessLoaded: true, artifactKey: '', busy: false,
  }),
}));
vi.mock('./workspace/useArtifactWorkspace', () => ({
  useArtifactWorkspace: () => ({
    supported: false, mode: 'preview', setMode: vi.fn(), revisions: [],
    capabilities: { role: 'owner', canEdit: true },
    commentsReady: false, status: 'ready', repair: null, dirty: false, refreshRepair: vi.fn(),
  }),
}));
vi.mock('./htmlPreviewSource', async (original) => ({
  ...(await original()),
  loadHtmlPreview: vi.fn(async ({ cacheVersion }) => {
    server.loads.push(cacheVersion);
    if (server.deleted) throw new Error('Artifact file not found');
    return { kind: 'static', url: 'http://127.0.0.1:26866/preview' };
  }),
}));
vi.mock('./ArtifactViewerHeader', () => ({
  ArtifactViewerHeader: ({ actions }) => <button type="button" onClick={actions.onTrash}>Delete</button>,
}));
vi.mock('./ArtifactViewerBody', () => ({
  ArtifactViewerBody: ({ preview }) => <div data-testid="error">{preview?.error}</div>,
}));
vi.mock('./workspace/ArtifactRevisionBar', () => ({ ArtifactRevisionBar: () => null }));
vi.mock('../ConfirmModal', () => ({
  ConfirmModal: ({ open, onConfirm }) => (open ? <button type="button" onClick={onConfirm}>Confirm delete</button> : null),
}));

import ArtifactColumn from './ArtifactColumn';
import { useArtifactBesideChat } from './useArtifactBesideChat';
import { useDeckCopies } from './export/useDeckCopies';
import { __resetForTests, revalidate } from '../../lib/artifactsStore';

const card = (mtime) => ({
  id: '0123456789abcdef0123456789abcdef', title: 'Report', type: 'html-app', ext: '.html', slug: 'report',
  path: '/p/report/index.html', folder: '/p/report', publishedUrl: 'https://view.example/a', projectId: 'p', mtime,
});
const layout = {
  share: null, expanded: false, resizing: false,
  setShare: vi.fn(), setResizing: vi.fn(), setExpanded: vi.fn(), toggleExpand: vi.fn(),
};
const areaRef = { current: null };

function Chat({ shown }) {
  const side = useArtifactBesideChat({ taskId: 'c1' });
  const deckCopies = useDeckCopies({ chatTranscript: null });
  return (
    <>
      <button type="button" onClick={() => side.open(shown)}>Open</button>
      {side.item && (
        <ArtifactColumn side={side} layout={layout} narrow={false} areaRef={areaRef} deckCopies={deckCopies} conversationId="c1" />
      )}
    </>
  );
}

async function openCard(shown) {
  render(<Chat shown={shown} />);
  fireEvent.click(screen.getByRole('button', { name: 'Open' }));
  await waitFor(() => expect(server.loads.at(-1)).toMatch(/^200\./));
}

beforeEach(() => {
  __resetForTests();
  Object.assign(server, { cards: [card(200)], deleted: false, loads: [] });
});

describe('ArtifactColumn with the artifacts store', () => {
  it.each([['as new as the listed one', 200], ['older than the listed one', 100]])(
    'keeps saying the page is still public after a delete, opened from a card %s', async (_name, mtime) => {
      await openCard(card(mtime));
      const loads = server.loads.length;

      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' })); });
      await act(async () => { await revalidate(); });

      expect(screen.getByTestId('error')).toHaveTextContent(/take this page down/);
      expect(server.loads).toHaveLength(loads);
    },
  );

  it('reloads the preview once for each newer listed version', async () => {
    await openCard(card(100));
    const loads = server.loads.length;
    server.cards = [card(300)];
    await act(async () => { await revalidate(); });
    await waitFor(() => expect(server.loads).toHaveLength(loads + 1));
    expect(server.loads.at(-1)).toMatch(/^300\./);
  });
});
