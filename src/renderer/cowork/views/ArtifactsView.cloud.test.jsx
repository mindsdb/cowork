/*
 * Cloud artifacts on the desktop's Artifacts page (ENG-4938): listed with a
 * Cloud label, and their Stop sharing and Delete go to the cloud, never the
 * local server.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  revealArtifact: vi.fn(),
  publishArtifact: vi.fn(),
  unpublishArtifact: vi.fn(),
  updateArtifact: vi.fn(),
  deleteArtifact: vi.fn(),
  publishTargetPath: vi.fn((artifact) => artifact?.path),
  artifactServeUrl: vi.fn(() => ''),
  openArtifactFile: vi.fn(),
  cloudApi: { fetchArtifactsStrict: vi.fn(), deleteArtifact: vi.fn(), fetchSession: vi.fn() },
}));
vi.mock('../api', () => api);
vi.mock('../../platform/host', () => ({
  host: { isWeb: false, isMac: () => false, isElectron: true, openExternal: vi.fn(), getApiOrigin: () => 'http://127.0.0.1:26866' },
}));
vi.mock('../lib/cloudAvailability', () => ({
  useCloud: () => ({ state: 'ready', capabilities: null }),
  refreshCloud: vi.fn(),
  signInToCloud: vi.fn(),
  showsCloud: (state) => ['ready', 'signedOut', 'unreachable'].includes(state),
}));
const stopSharing = vi.hoisted(() => vi.fn());
vi.mock('../lib/cloudArtifactActions', async (importOriginal) => ({
  ...(await importOriginal()),
  stopSharingCloudArtifact: (...a) => stopSharing(...a),
  deleteCloudArtifact: (...a) => api.cloudApi.deleteArtifact(...a),
}));
vi.mock('../lib/analytics', () => ({ trackArtifactPublished: vi.fn() }));
const toastAdd = vi.hoisted(() => vi.fn());
vi.mock('../components/ui/Toast', () => ({ useToastManager: () => ({ add: toastAdd }) }));
vi.mock('../components/artifact', () => ({ ArtifactViewer: () => null }));

import ArtifactsView from './ArtifactsView';
import { setOrgMode } from '../../lib/orgMode';

const CLOUD = {
  id: '0123456789abcdef0123456789abcdef', projectId: 'p-cloud', title: 'Cloud Dashboard',
  type: 'html-app', mtime: 2000, publishedUrl: 'https://view.example/r/cloud',
};

beforeEach(() => {
  localStorage.setItem('anton:artifacts-view', 'grid');
  setOrgMode(false);
  vi.clearAllMocks();
  api.cloudApi.fetchArtifactsStrict.mockResolvedValue([CLOUD]);
  api.cloudApi.deleteArtifact.mockResolvedValue({ status: 'deleted' });
  stopSharing.mockResolvedValue({ url: CLOUD.publishedUrl });
});
afterEach(() => localStorage.clear());

async function openMenu() {
  await screen.findByText('Cloud Dashboard');
  fireEvent.click(screen.getByLabelText('Artifact menu'));
}

describe('cloud artifacts on the Artifacts page', () => {
  it('lists the cloud artifact with a Cloud label', async () => {
    render(<ArtifactsView artifacts={[]} />);
    expect(await screen.findByText('Cloud Dashboard')).toBeInTheDocument();
    expect(screen.getByText('Cloud')).toBeInTheDocument();
    // Its project is marked as the cloud's, beside the name.
    expect(screen.getByRole('img', { name: 'Project in MindsHub cloud' })).toBeInTheDocument();
  });

  it('stops sharing in the cloud, not on the local server', async () => {
    render(<ArtifactsView artifacts={[]} />);
    await openMenu();
    fireEvent.click(screen.getByText('Stop sharing'));
    await waitFor(() => expect(stopSharing).toHaveBeenCalledTimes(1));
    expect(stopSharing.mock.calls[0][0]).toMatchObject({ projectId: 'p-cloud' });
    expect(api.unpublishArtifact).not.toHaveBeenCalled();
  });

  it('deletes in the cloud, not on the local server', async () => {
    render(<ArtifactsView artifacts={[]} />);
    await openMenu();
    fireEvent.click(screen.getByText(/^Delete/));
    await waitFor(() => expect(api.cloudApi.deleteArtifact).toHaveBeenCalledTimes(1));
    expect(api.deleteArtifact).not.toHaveBeenCalled();
    expect(api.unpublishArtifact).not.toHaveBeenCalled();
  });
});
