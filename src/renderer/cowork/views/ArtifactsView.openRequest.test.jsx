// The Artifacts page opens an artifact another view sent it to, such as an
// Anton agent's artifact link on Factory's Agents list, in the viewer a click
// on its card opens.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

vi.mock('../api', () => ({
  revealArtifact: vi.fn(),
  publishArtifact: vi.fn(),
  unpublishArtifact: vi.fn(),
  updateArtifact: vi.fn(),
  deleteArtifact: vi.fn(),
  publishTargetPath: vi.fn(),
  artifactServeUrl: vi.fn(() => ''),
  openArtifactFile: vi.fn(),
  listCommentThreads: vi.fn(async () => ({ threads: [] })),
}));
vi.mock('../../platform/host', () => ({
  host: {
    isWeb: false, isMac: () => false, isElectron: true, openExternal: vi.fn(),
    getApiOrigin: () => 'https://cowork.example',
  },
}));
vi.mock('../lib/analytics', () => ({ trackArtifactPublished: vi.fn() }));
vi.mock('../components/ui/Toast', () => ({ useToastManager: () => ({ add: vi.fn() }) }));
vi.mock('../components/artifact', () => ({
  ArtifactViewer: (props) => (props.open
    ? (
      <div data-testid="artifact-viewer" data-comments={String(!!props.commentsRequest)}>
        Preview: {props.artifact.title}
        <button type="button" onClick={props.onClose}>Close viewer</button>
      </div>
    )
    : null),
}));
vi.mock('../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useSharingCapabilities: () => ({ capabilities: null }),
  useSharingOrgName: () => null,
  useMindsHubTeams: () => ({ status: 'ready', reachable: true, failure: null, teams: [] }),
  useKnownPeople: (ids) => ({ people: ids.map((id) => ({ id, name: null })) }),
}));

import ArtifactsView from './ArtifactsView';

const hex = (n) => n.toString(16).padStart(32, '0');
const art = (n, title) => ({
  id: hex(n), path: `/proj/.anton/artifacts/${n}/index.html`, title, type: 'html-app', mtime: 2000,
  publishedUrl: '', capabilities: { role: 'owner', canEdit: true },
});
const ARTIFACTS = [art(1, 'Sales deck'), art(2, 'Sync dashboard')];

afterEach(() => { localStorage.clear(); });

describe('ArtifactsView opens the artifact another view asks for', () => {
  it('opens its viewer on arrival, keeps it closed once closed, and opens it again for a new ask', () => {
    const ask = { path: ARTIFACTS[1].path };
    const view = render(<ArtifactsView artifacts={ARTIFACTS} openRequest={ask} />);
    const viewer = screen.getByTestId('artifact-viewer');
    expect(viewer).toHaveTextContent('Preview: Sync dashboard');
    expect(viewer).toHaveAttribute('data-comments', 'false');

    fireEvent.click(within(viewer).getByRole('button', { name: 'Close viewer' }));
    expect(screen.queryByTestId('artifact-viewer')).toBeNull();
    view.rerender(<ArtifactsView artifacts={ARTIFACTS} openRequest={ask} />);
    expect(screen.queryByTestId('artifact-viewer')).toBeNull();

    view.rerender(<ArtifactsView artifacts={ARTIFACTS} openRequest={{ path: ARTIFACTS[1].path }} />);
    expect(screen.getByTestId('artifact-viewer')).toHaveTextContent('Preview: Sync dashboard');
  });

  it('opens the artifact once the list it waits for holds it', () => {
    const ask = { path: ARTIFACTS[1].path };
    const view = render(<ArtifactsView artifacts={[ARTIFACTS[0]]} openRequest={ask} />);
    expect(screen.queryByTestId('artifact-viewer')).toBeNull();
    view.rerender(<ArtifactsView artifacts={ARTIFACTS} openRequest={ask} />);
    expect(screen.getByTestId('artifact-viewer')).toHaveTextContent('Preview: Sync dashboard');
  });

  it('opens nothing without an ask, and keeps a viewer open when the ask goes', () => {
    const view = render(<ArtifactsView artifacts={ARTIFACTS} />);
    expect(screen.queryByTestId('artifact-viewer')).toBeNull();
    view.rerender(<ArtifactsView artifacts={ARTIFACTS} openRequest={{ path: ARTIFACTS[0].path }} />);
    view.rerender(<ArtifactsView artifacts={ARTIFACTS} openRequest={null} />);
    expect(screen.getByTestId('artifact-viewer')).toHaveTextContent('Preview: Sales deck');
  });
});
