import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../platform/host', () => ({
  host: { isWeb: true, isElectron: false, isMac: () => false, getApiOrigin: () => 'https://cowork.example' },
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

describe('the header name', () => {
  it('stays text without onRename and names the dialog', () => {
    render(<ArtifactViewerHeader {...props()} />);
    expect(document.getElementById('artifact-viewer-title')).toHaveTextContent('Deck');
    expect(screen.queryByRole('button', { name: /Rename artifact/ })).toBeNull();
  });

  it('names the dialog by the artifact name and offers a rename button when renamable', () => {
    render(<ArtifactViewerHeader {...props()} onRename={vi.fn()} />);
    expect(document.getElementById('artifact-viewer-title')).toHaveTextContent('Deck');
    expect(screen.getByRole('button', { name: 'Rename artifact: Deck' })).toBeInTheDocument();
  });

  it('passes the typed name to onRename', async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();
    render(<ArtifactViewerHeader {...props()} onRename={onRename} />);
    await user.click(screen.getByRole('button', { name: 'Rename artifact: Deck' }));
    await user.keyboard('Usage deck{Enter}');
    expect(onRename).toHaveBeenCalledWith('Usage deck');
  });
});
