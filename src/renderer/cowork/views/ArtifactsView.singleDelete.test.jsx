// Delete from a card or row menu asks first, the same way the viewer and the
// bulk delete do: cancelling keeps the artifact, confirming deletes it. Like
// the bulk confirm, this one closes as soon as the delete starts.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../api', () => ({
  revealArtifact: vi.fn(),
  publishArtifact: vi.fn(),
  unpublishArtifact: vi.fn(async () => ({})),
  updateArtifact: vi.fn(),
  deleteArtifact: vi.fn(),
  publishTargetPath: vi.fn(),
  artifactServeUrl: vi.fn(() => ''),
  openArtifactFile: vi.fn(),
}));
vi.mock('../../platform/host', () => ({
  host: { isWeb: false, isMac: () => false, isElectron: true, openExternal: vi.fn(), getApiOrigin: () => 'https://cowork.example' },
}));
vi.mock('../lib/analytics', () => ({ trackArtifactPublished: vi.fn() }));
const toastAdd = vi.hoisted(() => vi.fn());
vi.mock('../components/ui/Toast', () => ({ useToastManager: () => ({ add: toastAdd }) }));
vi.mock('../components/artifact', () => ({ ArtifactViewer: () => null }));
const deleteArtifactAndSync = vi.hoisted(() => vi.fn());
vi.mock('../lib/artifactsStore', async (importOriginal) => ({
  ...(await importOriginal()),
  deleteArtifactAndSync: (...a) => deleteArtifactAndSync(...a),
}));

import ArtifactsView from './ArtifactsView';

const ARTIFACT = {
  id: 'a1', path: '/proj/.anton/artifacts/a1/index.html', title: 'Sales deck', type: 'html-app', kind: 'html',
  mtime: 2000, publishedUrl: '', capabilities: { role: 'owner', canEdit: true },
};

// The list row's item reads "Delete artifact", the grid card's "Delete".
async function chooseDelete(user, view) {
  await user.click(screen.getByLabelText('Artifact menu'));
  await user.click(await screen.findByText(view === 'list' ? 'Delete artifact' : 'Delete'));
  return screen.findByRole('dialog');
}

beforeEach(() => {
  toastAdd.mockReset();
  deleteArtifactAndSync.mockReset().mockResolvedValue({});
});
afterEach(() => localStorage.clear());

describe.each(['list', 'grid'])('ArtifactsView single delete (%s view)', (view) => {
  beforeEach(() => localStorage.setItem('anton:artifacts-view', view));

  it('asks before deleting, naming the artifact', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ArtifactsView artifacts={[ARTIFACT]} />);
    const dialog = await chooseDelete(user, view);

    expect(within(dialog).getByText('Delete "Sales deck"?')).toBeInTheDocument();
    expect(within(dialog).getByText(/The artifact will be permanently deleted/)).toBeInTheDocument();
    expect(deleteArtifactAndSync).not.toHaveBeenCalled();
  });

  it('keeps the artifact when the person cancels', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ArtifactsView artifacts={[ARTIFACT]} />);
    const dialog = await chooseDelete(user, view);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteArtifactAndSync).not.toHaveBeenCalled();
    expect(toastAdd).not.toHaveBeenCalled();
  });

  it('deletes the artifact once the person confirms', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ArtifactsView artifacts={[ARTIFACT]} />);
    const dialog = await chooseDelete(user, view);
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(deleteArtifactAndSync).toHaveBeenCalledTimes(1));
    expect(deleteArtifactAndSync.mock.calls[0][0].id).toBe('a1');
    await waitFor(() => expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ title: 'Deleted.', type: 'success' })));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closes the confirm, says why and keeps the artifact when the delete fails', async () => {
    deleteArtifactAndSync.mockRejectedValue(new Error('locked'));
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ArtifactsView artifacts={[ARTIFACT]} />);
    const dialog = await chooseDelete(user, view);
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete failed: locked', type: 'danger' })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Sales deck')).toBeInTheDocument();
  });

  it('deletes nothing when the artifact left the list while the confirm was open', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { rerender } = render(<ArtifactsView artifacts={[ARTIFACT]} />);
    const dialog = await chooseDelete(user, view);
    rerender(<ArtifactsView artifacts={[]} />);
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deleteArtifactAndSync).not.toHaveBeenCalled();
  });
});
