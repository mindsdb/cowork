// The viewer's top line and revision line are centred (ENG-4227): three
// columns, 1fr auto 1fr, the address pill and the layer toggles in the true
// centre. jsdom computes no layout, so this checks the structure and the
// stylesheet rules the layout rests on, at full and at narrow width.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

const platform = vi.hoisted(() => ({ isElectron: false, isMac: false, isLinux: false }));
vi.mock('../../../platform/host', () => ({
  host: {
    isWeb: true,
    get isElectron() { return platform.isElectron; },
    isMac: () => platform.isMac,
    hasWindowButtonOverlay: () => platform.isLinux,
    getApiOrigin: () => 'https://cowork.example',
  },
}));
vi.mock('../share/ArtifactShareButton', () => ({ ArtifactShareButton: () => <button type="button">Share</button>, SharedArtifactButton: () => null }));

import { ArtifactViewerHeader } from './ArtifactViewerHeader';

const css = readFileSync(resolve(__dirname, 'artifactWorkspace.css'), 'utf8');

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

describe('the centred header', () => {
  it('lays the top line out as title, address, actions in a centred grid', () => {
    render(<ArtifactViewerHeader {...props()} />);
    const bar = document.querySelector('.artifact-viewer-topbar');
    expect(bar).toHaveClass('is-centered');
    expect([...bar.children].map((child) => child.classList[0])).toEqual([
      'artifact-viewer-title-zone', 'artifact-viewer-mode-zone', 'artifact-viewer-action-zone',
    ]);
    expect(bar.children[1].querySelector('.artifact-address-pill')).not.toBeNull();
  });

  it('centres with 1fr auto 1fr, the middle shrinking before the sides overlap it', () => {
    expect(css).toMatch(/\.artifact-viewer-topbar\.is-centered\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, auto\) minmax\(max-content, 1fr\)/);
    // The title keeps a minimum, so the pill gives way before it.
    expect(css).toMatch(/\.artifact-viewer-topbar\.is-centered \{ grid-template-columns: minmax\(min\(11rem, 28%\), 1fr\) minmax\(0, auto\) minmax\(max-content, 1fr\); \}/);
    // A long address stops at a readable width and shrinks first, so the
    // actions keep to one line (the header used to wrap them into a stack).
    expect(css).toMatch(/\.artifact-viewer-topbar \.artifact-address-pill \{ max-width: min\(520px, 100%\); \}/);
  });

  it('keeps a narrow viewer centred: title and actions on one row, the address centred under them', () => {
    const narrow = css.slice(css.indexOf('@media (max-width: 820px)'));
    expect(narrow).toMatch(/\.artifact-viewer-topbar\.is-centered \{[^}]*grid-template-areas: "title actions" "address address"/);
    // The revision line (ENG-4455) has no centre any more: on a phone it
    // wraps, History under the revision when it must.
    const phone = css.slice(css.indexOf('@media (max-width: 600px)'));
    expect(phone).toMatch(/\.artifact-revision-bar \{ flex-wrap: wrap;/);
  });
});

describe('the action line', () => {
  it('keeps the actions on one line', () => {
    render(<ArtifactViewerHeader {...props()} />);
    const actions = document.querySelector('.artifact-viewer-action-zone');
    expect(actions).toHaveClass('flex-nowrap');
  });
});

describe('the header under the window\'s buttons', () => {
  const corner = (layout) => {
    render(<ArtifactViewerHeader {...props()} layout={layout} />);
    return document.querySelector('.artifact-viewer-topbar').getAttribute('data-corner');
  };
  const full = { maximized: true, onToggle: vi.fn() };

  it('starts past the buttons when the viewer fills the window of the Mac app', () => {
    Object.assign(platform, { isElectron: true, isMac: true });
    try {
      expect(corner(full)).toBe('window');
      expect(css).toMatch(/\.artifact-viewer-topbar\[data-corner='window'\] \{[^}]*padding-left: 103px/);
    } finally { Object.assign(platform, { isElectron: false, isMac: false }); }
  });

  it('clears the desktop\'s own buttons at either end when the viewer fills the window on Linux', () => {
    Object.assign(platform, { isElectron: true, isLinux: true });
    try {
      expect(corner(full)).toBe('window-buttons');
      expect(css).toMatch(/\[data-corner='window-buttons'\] \{[^}]*--window-controls-start[^}]*--window-controls-end/);
    } finally { Object.assign(platform, { isElectron: false, isLinux: false }); }
  });

  it('keeps its own padding at the modal\'s size, on Windows and on the web', () => {
    expect(corner(full)).toBeNull(); // the web
    Object.assign(platform, { isElectron: true, isMac: true });
    try {
      expect(corner({ maximized: false, onToggle: vi.fn() })).toBeNull();
      platform.isMac = false; // Windows draws its title bar above the page
      expect(corner(full)).toBeNull();
    } finally { Object.assign(platform, { isElectron: false, isMac: false }); }
  });
});
