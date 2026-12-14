// The Artifacts page's Stop sharing and Copy URL report through the same
// sharing events as the viewer's panel. Its Share opens that panel, which
// reports for itself (PublishMenu.viewerAnalytics.test.jsx).

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('../../lib/deployment', () => ({ PLATFORM_UI: false }));
// Sharing off and already known, so the page doesn't hold its skeleton
// waiting for it (ENG-4585); these tests aren't about sections.
vi.mock('../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useSharingCapabilities: () => ({ status: 'ready', capabilities: null, retry: () => {} }),
}));
vi.mock('../api', () => ({
  revealArtifact: vi.fn(),
  publishArtifact: vi.fn(),
  unpublishArtifact: vi.fn(),
  updateArtifact: vi.fn(),
  deleteArtifact: vi.fn(),
  publishTargetPath: vi.fn((a) => a.path),
  artifactServeUrl: vi.fn(() => ''),
  openArtifactFile: vi.fn(),
}));
vi.mock('../../platform/host', () => ({
  host: {
    isWeb: true, isMac: () => false, isElectron: false, openExternal: vi.fn(),
    getApiOrigin: () => 'https://cowork.example',
  },
  getAccessToken: vi.fn(async () => null),
}));
vi.mock('../lib/analytics', () => ({ trackArtifactPublished: vi.fn() }));
const toast = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock('../components/ui/Toast', () => ({ useToastManager: () => toast }));
vi.mock('../components/artifact', () => ({ ArtifactViewer: () => null }));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn() }));
vi.mock('../lib/clipboard', () => clipboard);
const report = vi.hoisted(() => ({
  reportLinkCopied: vi.fn(),
  reportWithdrawal: vi.fn(),
}));
vi.mock('../lib/artifactShareAnalytics', async (importOriginal) => ({ ...(await importOriginal()), ...report }));

import ArtifactsView from './ArtifactsView';
import { setOrgMode } from '../../lib/orgMode';
import * as api from '../api';

const unpublished = {
  id: 'a1', path: '/proj/.anton/artifacts/share-test/index.html',
  title: 'share test', type: 'html-app', mtime: 2000, publishedUrl: '',
};
const published = { ...unpublished, publishedUrl: 'https://share/a1', accessMode: 'public' };

afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  setOrgMode(false);
});

function openMenuItem(name) {
  fireEvent.click(screen.getByLabelText('Artifact menu'));
  fireEvent.click(screen.getByText(name));
}

// Delete from a card asks first; this accepts that confirm.
async function confirmDelete() {
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
}

describe('Artifacts page sharing analytics', () => {
  it("clears the card's page id on Stop sharing", async () => {
    api.unpublishArtifact.mockResolvedValue({});
    const onArtifactChanged = vi.fn();
    render(<ArtifactsView artifacts={[{ ...published, reportId: 'rep-1' }]} onArtifactChanged={onArtifactChanged} />);
    openMenuItem('Stop sharing');
    await waitFor(() => expect(onArtifactChanged).toHaveBeenCalledWith(expect.objectContaining({ publishedUrl: '', reportId: '' })));
  });

  it('records Stop sharing as a pull-back', async () => {
    api.unpublishArtifact.mockResolvedValue({});
    render(<ArtifactsView artifacts={[published]} onArtifactChanged={vi.fn()} />);
    openMenuItem('Stop sharing');

    await waitFor(() => expect(report.reportWithdrawal).toHaveBeenCalledTimes(1));
    expect(report.reportWithdrawal.mock.calls[0][1]).toMatchObject({
      entry: 'list',
      before: { shared: true, audience: 'public' },
      leftLive: false,
    });
  });

  it('records a Stop sharing or delete that left the page live as a failed attempt', async () => {
    api.unpublishArtifact.mockResolvedValue({ status: 'ok', takenDown: false, liveLink: 'https://view.example/r/a', reason: 'no_owner_record' });
    api.deleteArtifact.mockResolvedValue(undefined);
    render(<ArtifactsView artifacts={[published]} onArtifactChanged={vi.fn()} />);
    openMenuItem('Stop sharing');
    await waitFor(() => expect(report.reportWithdrawal).toHaveBeenCalledTimes(1));
    expect(report.reportWithdrawal.mock.calls[0][1]).toMatchObject({ entry: 'list', leftLive: true });
  });

  it('records a delete that left the page live as left live', async () => {
    api.unpublishArtifact.mockResolvedValue({ status: 'ok', takenDown: false, liveLink: 'https://view.example/r/a', reason: 'no_owner_record' });
    api.deleteArtifact.mockResolvedValue(undefined);
    render(<ArtifactsView artifacts={[published]} onArtifactChanged={vi.fn()} />);
    openMenuItem('Delete');
    await confirmDelete();
    await waitFor(() => expect(report.reportWithdrawal).toHaveBeenCalledTimes(1));
    expect(report.reportWithdrawal.mock.calls[0][1]).toMatchObject({ entry: 'list_delete', leftLive: true });
  });

  it('records deleting a shared artifact as a pull-back from the delete', async () => {
    api.unpublishArtifact.mockResolvedValue({});
    api.deleteArtifact.mockResolvedValue(undefined);
    render(<ArtifactsView artifacts={[published]} onArtifactChanged={vi.fn()} />);
    openMenuItem('Delete');
    await confirmDelete();

    await waitFor(() => expect(report.reportWithdrawal).toHaveBeenCalledTimes(1));
    expect(report.reportWithdrawal.mock.calls[0][1]).toMatchObject({
      entry: 'list_delete', before: { shared: true }, leftLive: false,
    });
  });

  it('records a Web delete of a shared artifact as a pull-back, with no unpublish of its own', async () => {
    setOrgMode(true);
    api.deleteArtifact.mockResolvedValue(undefined);
    render(<ArtifactsView artifacts={[published]} onArtifactChanged={vi.fn()} />);
    openMenuItem('Delete');
    await confirmDelete();

    await waitFor(() => expect(report.reportWithdrawal).toHaveBeenCalledTimes(1));
    expect(api.unpublishArtifact).not.toHaveBeenCalled();
    expect(report.reportWithdrawal.mock.calls[0][1]).toMatchObject({
      entry: 'list_delete', before: { shared: true, audience: 'public' },
    });
    expect(report.reportWithdrawal.mock.calls[0][1].leftLive).toBeFalsy();
  });

  it('records nothing for a Web delete that failed or of an artifact with no page', async () => {
    setOrgMode(true);
    api.deleteArtifact.mockRejectedValueOnce(new Error('publisher unavailable'));
    const { unmount } = render(<ArtifactsView artifacts={[published]} onArtifactChanged={vi.fn()} />);
    openMenuItem('Delete');
    await confirmDelete();
    await waitFor(() => expect(toast.add).toHaveBeenCalled());
    unmount();

    api.deleteArtifact.mockResolvedValue(undefined);
    render(<ArtifactsView artifacts={[unpublished]} onArtifactChanged={vi.fn()} />);
    openMenuItem('Delete');
    await confirmDelete();
    await waitFor(() => expect(api.deleteArtifact).toHaveBeenCalledTimes(2));

    expect(report.reportWithdrawal).not.toHaveBeenCalled();
  });

  it('records a copied link only when the copy worked', async () => {
    // The list view's row menu offers Copy URL; the grid's card menu doesn't.
    localStorage.setItem('anton:artifacts-view', 'list');
    render(<ArtifactsView artifacts={[published]} />);

    clipboard.copyText.mockResolvedValueOnce(false);
    openMenuItem('Copy URL');
    await waitFor(() => expect(clipboard.copyText).toHaveBeenCalledTimes(1));
    expect(report.reportLinkCopied).not.toHaveBeenCalled();

    clipboard.copyText.mockResolvedValueOnce(true);
    openMenuItem('Copy URL');
    await waitFor(() => expect(report.reportLinkCopied).toHaveBeenCalledWith(published, { entry: 'list' }));
  });
});
