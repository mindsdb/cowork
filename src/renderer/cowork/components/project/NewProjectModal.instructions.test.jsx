import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  createProject: vi.fn(async () => ({ id: 'project-1', name: 'billing' })),
  uploadProjectFiles: vi.fn(),
  writeProjectFile: vi.fn(async () => ({})),
}));

vi.mock('../../api', () => ({
  ...api,
  ANTON_PROJECT_INSTRUCTIONS_PATH: '.anton/anton.md',
}));

const analytics = vi.hoisted(() => ({ trackProjectCreated: vi.fn() }));
vi.mock('../../lib/analytics', () => analytics);

import NewProjectModal from './NewProjectModal';
import { ToastProvider } from '../ui/Toast';

describe('NewProjectModal instructions', () => {
  it('writes initial instructions immediately after creating the project', async () => {
    /* The dialog calls useToastManager(), which throws outside a provider. The
       real tree always has one (App wraps AppCore), so the test wraps it too. */
    render(
      <ToastProvider>
        <NewProjectModal open onClose={vi.fn()} onCreated={vi.fn()} />
      </ToastProvider>,
    );

    fireEvent.change(screen.getByPlaceholderText('acme-engineering'), {
      target: { value: 'billing' },
    });
    fireEvent.change(screen.getByPlaceholderText(/Tell the agent how to work/), {
      target: { value: 'Keep billing changes backwards compatible.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(api.writeProjectFile).toHaveBeenCalledWith(
        'billing',
        '.anton/anton.md',
        'Keep billing changes backwards compatible.',
      );
    });
    expect(api.createProject).toHaveBeenCalledWith('billing');
  });
});

describe('NewProjectModal usage event', () => {
  const renderModal = () => render(
    <ToastProvider>
      <NewProjectModal from="projects_page" open onClose={vi.fn()} onCreated={vi.fn()} />
    </ToastProvider>,
  );

  it('counts a created project with where it started, never its name or instructions', async () => {
    analytics.trackProjectCreated.mockClear();
    renderModal();
    fireEvent.change(screen.getByPlaceholderText('acme-engineering'), { target: { value: 'billing' } });
    fireEvent.change(screen.getByPlaceholderText(/Tell the agent how to work/), { target: { value: 'Keep billing changes backwards compatible.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(analytics.trackProjectCreated).toHaveBeenCalledExactlyOnceWith({
      from: 'projects_page', fileCount: 0, hasInstructions: true, ownFolder: false,
    }));
  });

  it('counts nothing when the server refuses the project', async () => {
    analytics.trackProjectCreated.mockClear();
    api.createProject.mockRejectedValueOnce(new Error('name taken'));
    renderModal();
    fireEvent.change(screen.getByPlaceholderText('acme-engineering'), { target: { value: 'billing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByText(/name taken/);
    expect(analytics.trackProjectCreated).not.toHaveBeenCalled();
  });
});
