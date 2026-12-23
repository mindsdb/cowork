// In the chat column the header shows the column's own controls (expand,
// close) instead of the full-screen toggle.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../platform/host', () => ({
  host: {
    isWeb: true,
    isElectron: false,
    isMac: () => false,
    getApiOrigin: () => 'https://cowork.example',
  },
}));
vi.mock('../share/ArtifactShareButton', () => ({ ArtifactShareButton: () => <button type="button">Share</button>, SharedArtifactButton: () => null }));

import { ArtifactViewerHeader } from './ArtifactViewerHeader';

function props() {
  return {
    title: 'Deck',
    workspace: { supported: true, status: 'ready', mode: 'preview', setMode: vi.fn(), source: null, capabilities: { canEdit: true } },
    review: { enabled: false, open: false, controller: { unreadCount: 0 }, onToggle: vi.fn() },
    publication: { canManage: true, publishable: true, controller: { publishedUrl: '' }, hasActionPath: true, isPublished: false, disabledReason: '' },
    actions: {
      canOpenInBrowserTab: true, canOpenLocalFile: false, isBackendArtifact: false, backendPort: null,
      artifact: { path: 'deck.html', type: 'html-app' }, deleteBusy: false,
      onReload: vi.fn(), onOpenInBrowserTab: vi.fn(), onOpenFolder: vi.fn(), onOpenOS: vi.fn(), onDownload: vi.fn(), onTrash: vi.fn(),
    },
    address: { kind: 'draft', url: 'https://cowork.example/d/deck-a1b2', fallback: 'deck' },
    onClose: vi.fn(),
  };
}

const renderHeader = (over) => render(<ArtifactViewerHeader {...props()} {...over} />);

describe('ArtifactViewerHeader in the chat column', () => {
  it('shows expand and close, no maximize, and toggles', () => {
    const onToggleExpand = vi.fn();
    renderHeader({ layout: null, columnControls: { expanded: false, onToggleExpand } });
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(onToggleExpand).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /full screen|maximize/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('says Show the chat while expanded, and has no expand control without onToggleExpand', () => {
    const { unmount } = renderHeader({ layout: null, columnControls: { expanded: true, onToggleExpand: vi.fn() } });
    expect(screen.getByRole('button', { name: 'Show the chat' })).toBeInTheDocument();
    unmount();
    renderHeader({ layout: null, columnControls: { expanded: false } });
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull();
  });

  it('takes the corner and the title id it is given', () => {
    const { container } = renderHeader({ layout: null, corner: 'main', titleId: 'pane-title-1' });
    expect(container.querySelector('.artifact-viewer-topbar')).toHaveAttribute('data-corner', 'main');
    expect(container.querySelector('#pane-title-1')).not.toBeNull();
    expect(container.querySelector('#artifact-viewer-title')).toBeNull();
  });
});
