// A slide deck's menu from each of its ways in (ENG-5767): Web's download
// button carries a ▾ and lists the deck's rows; Desktop's Open ▾ lists the
// same rows with Show in Finder; anything that isn't a deck keeps its plain
// Download. The deck's state is handed in as the viewer would.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const hostState = vi.hoisted(() => ({ isWeb: false }));
vi.mock('../../../platform/host', () => ({
  host: {
    get isWeb() { return hostState.isWeb; },
    get isElectron() { return !hostState.isWeb; },
    isMac: () => true,
    openExternal: vi.fn(),
    getApiOrigin: () => 'http://127.0.0.1:26866',
    isLocalApiOrigin: () => true,
  },
}));
vi.mock('../share/ArtifactShareButton', () => ({
  ArtifactShareButton: ({ headerAction, topNotice }) => (
    <div data-testid="share-dialog">{topNotice}{headerAction}</div>
  ),
  SharedArtifactButton: () => null,
}));

import ArtifactViewerHeaderBare from './ArtifactViewerHeader';
import { ToastProvider } from '../ui/Toast';

// The app mounts one toast provider at its root; the header's deck menus use it.
const ArtifactViewerHeader = (props) => <ToastProvider><ArtifactViewerHeaderBare {...props} /></ToastProvider>;

const deck = (over = {}) => ({
  formats: ['pdf', 'pptx', 'google-slides'],
  rows: [{ format: 'pdf', state: 'instant' }, { format: 'pptx', state: 'ready' }, { format: 'google-slides', state: 'new' }],
  making: null,
  edited: false,
  viewOnly: false,
  notice: null,
  dismissNotice: vi.fn(),
  onExport: vi.fn(),
  ...over,
});

function props({ deckExport = null, canOpenLocalFile = true } = {}) {
  return {
    title: 'Q4 deck',
    workspace: {
      supported: true, status: 'ready', mode: 'preview', setMode: vi.fn(),
      source: { path: 'index.html', content: '<h1>Hi</h1>' }, capabilities: { role: 'owner', canEdit: true }, unsupportedReason: '',
    },
    review: { enabled: false, open: false, controller: { unreadCount: 0 }, onToggle: vi.fn() },
    publication: {
      canManage: true, publishable: true,
      controller: { publishedUrl: '', setError: vi.fn(), loadVersions: vi.fn() },
      hasActionPath: true, isPublished: false, disabledReason: '',
    },
    actions: {
      canOpenInBrowserTab: false, canOpenLocalFile, isBackendArtifact: false, backendPort: null,
      artifact: { id: 'a1', path: '/p/deck/index.html', draftUrl: '/api/v1/artifacts/drafts/p/a/index.html' },
      deleteBusy: false, onReload: vi.fn(), onOpenInBrowserTab: vi.fn(), onOpenFolder: vi.fn(), onOpenOS: vi.fn(),
      onDownload: vi.fn(), onTrash: vi.fn(), deckExport,
    },
    onClose: vi.fn(),
  };
}
const texts = () => screen.getAllByRole('menuitem').map((item) => item.textContent);

afterEach(() => {
  cleanup();
  hostState.isWeb = false;
});

describe('a deck\'s menu, from each way in', () => {
  it('opens from the download button on Web, and the HTML row downloads the page', () => {
    hostState.isWeb = true;
    const p = props({ deckExport: deck() });
    render(<ArtifactViewerHeader {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    expect(texts()).toEqual(['HTML pageNowDownload', 'PDFInstantSave', 'PowerPointReadyDownload', 'Google SlidesAbout a minuteMake']);
    fireEvent.click(screen.getByRole('menuitem', { name: /HTML page/ }));
    expect(p.actions.onDownload).toHaveBeenCalledTimes(1);
    expect(p.actions.onDownload).toHaveBeenCalledWith('download_menu');
  });

  it('starts a row from Web\'s download menu as the download menu', () => {
    hostState.isWeb = true;
    const p = props({ deckExport: deck() });
    render(<ArtifactViewerHeader {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^PowerPoint/ }));
    expect(p.actions.deckExport.onExport).toHaveBeenCalledWith('pptx', 'download_menu');
  });

  it('keeps the plain Download button on Web for anything that isn\'t a deck', () => {
    hostState.isWeb = true;
    render(<ArtifactViewerHeader {...props()} />);
    expect(screen.getByRole('button', { name: 'Download' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download options' })).toBeNull();
  });

  it('lists the deck\'s rows in Desktop\'s Open menu, with Show in Finder', () => {
    const p = props({ deckExport: deck() });
    render(<ArtifactViewerHeader {...p} />);
    fireEvent.click(screen.getByRole('button', { name: 'More ways to open' }));
    expect(texts()).toEqual([
      'HTML pageNowDownload', 'PDFInstantSave', 'PowerPointReadyDownload', 'Google SlidesAbout a minuteMake', 'Show in Finder',
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: /Google Slides/ }));
    expect(p.actions.deckExport.onExport).toHaveBeenCalledWith('google-slides', 'open_menu');
  });

  it('keeps Desktop\'s Open menu as it was for anything that isn\'t a deck', () => {
    render(<ArtifactViewerHeader {...props()} />);
    fireEvent.click(screen.getByRole('button', { name: 'More ways to open' }));
    expect(texts()).toEqual(['Download', 'Show in Finder']);
  });

  it('gives Export in the Share dialog the same rows, and the dialog the message', () => {
    const notice = { tone: 'success', text: 'PowerPoint ready.', actions: [] };
    const p = props({ deckExport: deck({ notice }) });
    render(<ArtifactViewerHeader {...p} />);
    const share = screen.getByTestId('share-dialog');
    expect(share.firstElementChild).toHaveTextContent('PowerPoint ready.');
    fireEvent.click(screen.getByRole('button', { name: /^Export/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: /^PDF/ }));
    expect(p.actions.deckExport.onExport).toHaveBeenCalledWith('pdf', 'share');
  });
});
