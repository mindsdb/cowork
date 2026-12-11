import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../../platform/host', () => ({
  host: { isWeb: true, isElectron: false, isMac: () => false, getApiOrigin: () => 'https://cowork.example' },
}));
vi.mock('./publish/PublishMenu', () => ({ PublishMenu: () => <button type="button">Share</button> }));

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

  it('renames from the name, while the dialog keeps the name as its label', async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();
    render(<ArtifactViewerHeader {...props()} onRename={onRename} />);
    expect(document.getElementById('artifact-viewer-title')).toHaveTextContent('Deck');
    await user.click(screen.getByRole('button', { name: 'Rename artifact: Deck' }));
    await user.keyboard('Usage deck{Enter}');
    expect(onRename).toHaveBeenCalledWith('Usage deck');
  });

  it('keeps Escape inside the field', async () => {
    const onRename = vi.fn();
    const onKeyDown = vi.fn();
    document.addEventListener('keydown', onKeyDown);
    try {
      const user = userEvent.setup();
      render(<ArtifactViewerHeader {...props()} onRename={onRename} />);
      await user.click(screen.getByRole('button', { name: 'Rename artifact: Deck' }));
      await user.keyboard('Other{Escape}');
      expect(onRename).not.toHaveBeenCalled();
      expect(onKeyDown.mock.calls.filter(([e]) => e.key === 'Escape')).toHaveLength(0);
    } finally {
      document.removeEventListener('keydown', onKeyDown);
    }
  });
});
