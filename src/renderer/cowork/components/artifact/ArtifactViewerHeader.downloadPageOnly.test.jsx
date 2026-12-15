// "Download page only" (ENG-5509): a page with files beside it downloads as a
// .zip, and the header also offers the page alone. Only when the viewer says
// the artifact is multi-file (onDownloadPageOnly), on desktop beside
// Download in the Open button's menu, on web in More actions.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const hostState = vi.hoisted(() => ({ isWeb: false }));
vi.mock('../../../platform/host', () => ({
  host: {
    get isWeb() { return hostState.isWeb; },
    get isElectron() { return !hostState.isWeb; },
    isMac: () => true,
    openExternal: vi.fn(),
    getApiOrigin: () => 'http://127.0.0.1:26866',
  },
}));

import ArtifactViewerHeader from './ArtifactViewerHeader';

function props(onDownloadPageOnly) {
  return {
    title: 'Q4 deck',
    workspace: {
      supported: true,
      status: 'ready',
      mode: 'preview',
      setMode: vi.fn(),
      source: { path: 'index.html', content: '<h1>Hi</h1>' },
      capabilities: { role: 'owner', canEdit: true },
      unsupportedReason: '',
    },
    review: { enabled: true, open: false, controller: { unreadCount: 0 }, onToggle: vi.fn() },
    publication: {
      canManage: true,
      publishable: true,
      controller: { publishedUrl: '', setError: vi.fn(), loadVersions: vi.fn() },
      hasActionPath: true,
      isPublished: false,
      disabledReason: '',
    },
    actions: {
      canOpenInBrowserTab: false,
      canOpenLocalFile: false,
      isBackendArtifact: false,
      backendPort: null,
      artifact: { path: '/p/deck/index.html', draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' },
      deleteBusy: false,
      onReload: vi.fn(),
      onOpenInBrowserTab: vi.fn(),
      onOpenFolder: vi.fn(),
      onOpenOS: vi.fn(),
      onDownload: vi.fn(),
      onDownloadPageOnly,
      onTrash: vi.fn(),
    },
    onClose: vi.fn(),
  };
}

afterEach(() => {
  hostState.isWeb = false;
});

describe('ArtifactViewerHeader: Download page only', () => {
  it('sits beside Download in the Open menu on desktop, for a multi-file page', () => {
    const onDownloadPageOnly = vi.fn();
    render(<ArtifactViewerHeader {...props(onDownloadPageOnly)} />);

    fireEvent.click(screen.getByRole('button', { name: 'More ways to open' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download page only' }));

    expect(onDownloadPageOnly).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menuitem', { name: 'Download page only' })).not.toBeInTheDocument();
  });

  it('is in More actions on web, where Download is its own button', () => {
    hostState.isWeb = true;
    const onDownloadPageOnly = vi.fn();
    render(<ArtifactViewerHeader {...props(onDownloadPageOnly)} />);

    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download page only' }));

    expect(onDownloadPageOnly).toHaveBeenCalledTimes(1);
  });

  it('is not offered for a single-file page', () => {
    render(<ArtifactViewerHeader {...props(null)} />);

    fireEvent.click(screen.getByRole('button', { name: 'More ways to open' }));

    expect(screen.getByRole('menuitem', { name: 'Download' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Download page only' })).not.toBeInTheDocument();
  });
});
