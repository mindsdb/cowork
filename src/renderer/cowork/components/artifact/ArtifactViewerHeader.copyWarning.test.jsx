// The header's address copy warns only for the published page's own link
// while only its owner can open it: a live app's address is another one.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../../platform/host', () => ({
  host: {
    isWeb: true,
    isElectron: false,
    isMac: () => false,
    openExternal: vi.fn(),
    getApiOrigin: () => 'https://cowork.example',
  },
}));
vi.mock('../share/ArtifactShareButton', () => ({ ArtifactShareButton: () => <button type="button">Share</button>, SharedArtifactButton: () => null }));
const clipboard = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));
vi.mock('../../lib/clipboard', () => clipboard);
vi.mock('../../lib/artifactShareAnalytics', async (importOriginal) => ({
  ...(await importOriginal()), reportLinkCopied: vi.fn(), reportCopyWarningAnswered: vi.fn(),
}));

import { ArtifactViewerHeader } from './ArtifactViewerHeader';

const ONLY_ME = {
  publishedUrl: 'https://view.example/a/1',
  orgMode: true,
  accessLoaded: true,
  accessMode: 'restricted',
  ownerOnly: true,
  setError: vi.fn(),
  loadVersions: vi.fn(),
};

function renderHeader(address) {
  render(
    <ArtifactViewerHeader
      title="Weather Dashboard"
      address={address}
      workspace={{
        supported: true, status: 'ready', mode: 'preview', setMode: vi.fn(),
        source: { path: 'index.html', content: '<h1>Hi</h1>' },
        capabilities: { role: 'owner', canEdit: true }, unsupportedReason: '',
      }}
      review={{ enabled: true, open: false, controller: { unreadCount: 0 }, onToggle: vi.fn() }}
      publication={{
        canManage: true, publishable: true, controller: ONLY_ME, hasActionPath: true,
        isPublished: true, disabledReason: '',
      }}
      actions={{
        canOpenInBrowser: false, canOpenInBrowserTab: false, canOpenLocalFile: false, isBackendArtifact: false,
        backendPort: null, artifact: { serveUrl: '' }, deleteBusy: false,
        onReload: vi.fn(), onOpenInBrowser: vi.fn(), onOpenInBrowserTab: vi.fn(), onOpenFolder: vi.fn(),
        onOpenOS: vi.fn(), onDownload: vi.fn(), onTrash: vi.fn(),
      }}
      onClose={vi.fn()}
    />,
  );
}

describe('the header copy of an Only me artifact on Web', () => {
  it('warns before copying the published link', async () => {
    clipboard.copyText.mockClear();
    renderHeader({ kind: 'published', url: ONLY_ME.publishedUrl, fallback: 'x' });
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));

    expect(await screen.findByText('Only you can open this link')).toBeInTheDocument();
    expect(clipboard.copyText).not.toHaveBeenCalled();
  });

  it("copies a live app's address without the warning", async () => {
    clipboard.copyText.mockClear();
    renderHeader({ kind: 'live', url: 'https://app-1.example/', fallback: 'x' });
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));

    await waitFor(() => expect(clipboard.copyText).toHaveBeenCalledWith('https://app-1.example/'));
    expect(screen.queryByText('Only you can open this link')).toBeNull();
  });
});
