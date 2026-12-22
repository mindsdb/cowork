// Deleting a doc from its pane: the artifact viewer's ⋯ menu, confirmation
// and delete flow, then the pane closes.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const state = vi.hoisted(() => ({ orgMode: false, publishedUrl: '' }));
const deleteArtifactWithPage = vi.hoisted(() => vi.fn());

vi.mock('./docApi');
vi.mock('../../../platform/host', () => ({
  host: {
    isElectron: true,
    isWeb: false,
    openExternal: vi.fn(),
    openPath: vi.fn(),
    getApiOrigin: () => 'http://localhost:1',
  },
  isElectron: true,
  isWeb: false,
}));
vi.mock('../../../lib/orgMode', () => ({ useOrgMode: () => state.orgMode }));
vi.mock('../artifact/publish/usePublish', () => ({
  usePublish: () => ({ publishedUrl: state.publishedUrl, refresh: vi.fn() }),
}));
vi.mock('../share/ArtifactShareButton', () => ({ ArtifactShareButton: () => null }));
vi.mock('../../lib/artifactDelete', () => ({ deleteArtifactWithPage }));

import DocPane from './DocPane';
import { fetchDoc, resetDocApi } from './docApi';

const CARD = {
  id: 'a1', title: 'Plan', format: 'doc', folder: '/p/.anton/artifacts/plan',
  path: '/p/.anton/artifacts/plan/doc.cdoc.json', htmlPath: '/p/.anton/artifacts/plan/doc.html',
};

// The server sends the card to the doc's owner only.
function load(capabilities = { canEdit: true }, card = CARD) {
  fetchDoc.mockResolvedValue({
    doc: { schema: 'cowork.doc/1', id: 'a1', title: 'Plan', rev: 2, tabs: [{ id: 't_1', title: 'Plan', blocks: [] }] },
    capabilities,
    card,
  });
}

// Delete from the ⋯ menu, then `answer` in the confirmation.
async function confirmDelete(user, answer = 'Delete') {
  await user.click(await screen.findByRole('button', { name: 'More actions' }));
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Delete' }));
  const dialog = await screen.findByRole('dialog', { name: 'Delete artifact?' });
  await user.click(within(dialog).getByRole('button', { name: answer }));
}

beforeEach(() => {
  resetDocApi();
  load();
  state.orgMode = false;
  state.publishedUrl = '';
  deleteArtifactWithPage.mockReset().mockResolvedValue({ leftLive: '' });
});

describe('DocPane delete', () => {
  it('deletes the doc after confirmation and closes the pane', async () => {
    state.publishedUrl = 'https://view.example/plan';
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onClose={onClose} />);
    await confirmDelete(user);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    // The card is deleted; a shared doc is unpublished as its page, the path it was published by.
    expect(deleteArtifactWithPage).toHaveBeenCalledWith(CARD, expect.objectContaining({
      orgMode: false,
      entry: 'viewer_delete',
      unpublishPath: CARD.htmlPath,
      publish: expect.objectContaining({ publishedUrl: 'https://view.example/plan' }),
    }));
  });

  it('cancelling the confirmation deletes nothing', async () => {
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" onClose={vi.fn()} />);
    await confirmDelete(user, 'Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete artifact?' })).toBeNull());
    expect(deleteArtifactWithPage).not.toHaveBeenCalled();
  });

  it('stays open and says so when the delete fails', async () => {
    deleteArtifactWithPage.mockRejectedValue(new Error('Server said no'));
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onClose={onClose} />);
    await confirmDelete(user);
    expect(await screen.findByText('Server said no')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays open when the shared link was left live', async () => {
    deleteArtifactWithPage.mockResolvedValue({ leftLive: 'The shared link is still live.' });
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onClose={onClose} />);
    await confirmDelete(user);
    expect(await screen.findByText('The shared link is still live.')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('deletes the doc in org mode for its owner, through the org flow', async () => {
    state.orgMode = true;
    load({ role: 'owner', canEdit: true });
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<DocPane projectRef="p1" artifactId="a1" onClose={onClose} />);
    await confirmDelete(user);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(deleteArtifactWithPage).toHaveBeenCalledWith(CARD, expect.objectContaining({ orgMode: true }));
  });

  it.each([
    ['on desktop', false],
    ['in org mode', true],
  ])('shows Delete disabled to someone who may not edit the doc %s', async (_where, orgMode) => {
    state.orgMode = orgMode;
    load({ role: 'commenter', canEdit: false }, null);
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'More actions' }));
    const del = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Delete' });
    expect(del).toHaveAttribute('aria-disabled', 'true');
    expect(del).toHaveTextContent('Owner only');
    await user.click(del);
    expect(screen.queryByRole('dialog', { name: 'Delete artifact?' })).toBeNull();
    expect(deleteArtifactWithPage).not.toHaveBeenCalled();
  });

  it('disables Delete, without the owner-only reason, when the owner\'s card is missing', async () => {
    load({ role: 'owner', canEdit: true }, null);
    const user = userEvent.setup();
    render(<DocPane projectRef="p1" artifactId="a1" />);
    await user.click(await screen.findByRole('button', { name: 'More actions' }));
    const del = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Delete' });
    expect(del).toHaveAttribute('aria-disabled', 'true');
    expect(del).not.toHaveTextContent('Owner only');
  });
});
