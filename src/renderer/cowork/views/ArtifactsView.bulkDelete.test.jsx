// Select several artifacts and delete them at once (ENG-4937): one confirm,
// each delete goes the way a single one does, and one toast sums it up. Only
// artifacts the person can delete take part, in list and grid view alike.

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

const art = (id, title, extra = {}) => ({
  id, path: `/proj/.anton/artifacts/${id}/index.html`, title, type: 'html-app', kind: 'html', mtime: 2000,
  publishedUrl: '', capabilities: { role: 'owner', canEdit: true }, ...extra,
});
const ARTIFACTS = [
  art('a1', 'Sales deck', { mtime: 3000 }),
  art('a2', 'Board notes', { mtime: 2000 }),
  art('a3', 'Their report', { mtime: 1000, capabilities: { role: 'commenter', canEdit: false } }),
];

const bar = () => screen.getByRole('toolbar', { name: 'Selection' });

async function selectAndDelete(user, titles) {
  await user.click(screen.getByRole('button', { name: 'Select' }));
  for (const title of titles) await user.click(screen.getByRole('checkbox', { name: `Select ${title}` }));
  await user.click(within(bar()).getByRole('button', { name: 'Delete' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText(`Delete ${titles.length} artifacts?`)).toBeInTheDocument();
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
}

beforeEach(() => {
  toastAdd.mockReset();
  deleteArtifactAndSync.mockReset().mockResolvedValue({});
});
afterEach(() => localStorage.clear());

describe.each(['list', 'grid'])('ArtifactsView select several (%s view)', (view) => {
  beforeEach(() => localStorage.setItem('anton:artifacts-view', view));

  it('offers a checkbox only on artifacts the person can delete', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ArtifactsView artifacts={ARTIFACTS} />);
    await user.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getByRole('checkbox', { name: 'Select Sales deck' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select Board notes' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Select Their report' })).not.toBeInTheDocument();
  });

  it('deletes the selection after one confirm, with one toast', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ArtifactsView artifacts={ARTIFACTS} />);
    await selectAndDelete(user, ['Sales deck', 'Board notes']);

    await waitFor(() => expect(deleteArtifactAndSync).toHaveBeenCalledTimes(2));
    expect(deleteArtifactAndSync.mock.calls.map(([a]) => a.id).sort()).toEqual(['a1', 'a2']);
    await waitFor(() => expect(toastAdd).toHaveBeenCalledTimes(1));
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ title: 'Deleted 2 artifacts.', type: 'success' }));
  });
});

describe('ArtifactsView bulk delete failures', () => {
  beforeEach(() => localStorage.setItem('anton:artifacts-view', 'list'));

  it('says how many failed, and still deletes the rest', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    deleteArtifactAndSync.mockImplementation(async (a) => {
      if (a.id === 'a2') throw new Error('locked');
      return {};
    });
    render(<ArtifactsView artifacts={ARTIFACTS} />);
    await selectAndDelete(user, ['Sales deck', 'Board notes']);

    await waitFor(() => expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Couldn't delete 1 of 2: locked", type: 'danger' }),
    ));
    expect(deleteArtifactAndSync).toHaveBeenCalledTimes(2);
  });

  it('keeps everything when the person cancels the confirm', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<ArtifactsView artifacts={ARTIFACTS} />);
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Sales deck' }));
    await user.click(within(bar()).getByRole('button', { name: 'Delete' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(deleteArtifactAndSync).not.toHaveBeenCalled();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });
});
