import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ previewMoveArtifactToCloud: vi.fn() }));
vi.mock('../../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));

import MoveToCloudDialog from './MoveToCloudDialog';

const artifact = { id: '0123456789abcdef0123456789abcdef', projectId: 'p-local', path: '/x/report.html' };

describe('MoveToCloudDialog (ENG-4938)', () => {
  it("explains the move and lists what the cloud won't have", async () => {
    api.previewMoveArtifactToCloud.mockResolvedValue({
      files: 3, bytes: 100, leftBehind: ['/Users/me/data.csv'], localConnectors: ['Office Postgres'], published: false, link: null,
    });
    render(<MoveToCloudDialog open artifact={artifact} onConfirm={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("Publishing moves this artifact to your MindsHub cloud, so you can open and change it from anywhere. Files on this computer that it reads won't come along.")).toBeInTheDocument();
    expect(await screen.findByText('/Users/me/data.csv')).toBeInTheDocument();
    expect(screen.getByText('Office Postgres')).toBeInTheDocument();
    expect(api.previewMoveArtifactToCloud).toHaveBeenCalledWith({ projectId: 'p-local', artifactId: artifact.id });
  });

  it('passes "Don\'t ask again" with the confirm', async () => {
    api.previewMoveArtifactToCloud.mockResolvedValue({ files: 1, bytes: 1, leftBehind: [], localConnectors: [], published: false, link: null });
    const onConfirm = vi.fn();
    render(<MoveToCloudDialog open artifact={artifact} onConfirm={onConfirm} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("Don't ask again"));
    await waitFor(() => expect(screen.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(screen.getByRole('button', { name: 'Move to cloud' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith({ dontAskAgain: true }));
  });

  it('offers no "Don\'t ask again" for the banner\'s moves', () => {
    api.previewMoveArtifactToCloud.mockResolvedValue(null);
    render(<MoveToCloudDialog open artifact={artifact} offerSkip={false} onConfirm={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByText("Don't ask again")).toBeNull();
  });

  it('says why a move failed', () => {
    api.previewMoveArtifactToCloud.mockResolvedValue(null);
    const error = Object.assign(new Error('Too many files'), { status: 422, code: 'bundle_refused' });
    render(<MoveToCloudDialog open artifact={artifact} error={error} onConfirm={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText('The cloud refused this artifact: Too many files')).toBeInTheDocument();
  });
});
