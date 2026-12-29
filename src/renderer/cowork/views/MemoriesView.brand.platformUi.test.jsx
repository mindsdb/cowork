import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// A deployment brand's name in the Memories page's copy, on a web build with
// the platform UI off. MemoriesView.test.jsx keeps the stock name.
vi.hoisted(() => {
  window.COWORK_DEPLOYMENT_BRAND = { productName: 'Acme Cowork' };
});
vi.mock('../../lib/deployment', () => ({ PLATFORM_UI: false }));

const own = vi.hoisted(() => ({
  path: 'Global:global:profile',
  scope: 'Global',
  projectId: null,
  projectName: null,
  category: 'profile',
  content: 'Favorite part P-1111.',
  capabilities: { canEdit: false, canDelete: true },
}));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchMemory: vi.fn(async () => ({
    sections: [{ scope: 'Global', projectName: null, projectId: null, files: [own] }],
  })),
  fetchMemoryCapabilities: vi.fn(async () => ({ canReset: true })),
}));

import { ToastProvider } from '../components/ui/Toast';
import MemoriesView from './MemoriesView';

describe('MemoriesView own memory under a deployment brand', () => {
  it('names the brand, not Cowork, in the own-memory note and the reset confirm', async () => {
    render(<ToastProvider><MemoriesView /></ToastProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Profile' }));
    expect(screen.getByRole('note')).toHaveTextContent('Yours alone. Acme Cowork saves this on its own');

    fireEvent.click(screen.getByRole('button', { name: 'Memories' }));
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Reset my memory' }));
    expect(await screen.findByText(/everything Acme Cowork has learned for you/)).toBeInTheDocument();
  });
});
