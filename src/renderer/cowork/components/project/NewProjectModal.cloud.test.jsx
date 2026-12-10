// The desktop's "Local folder or Cloud?" choice in the new-project dialog
// (ENG-4938). A cloud project is created through the cloud pass-through, never
// the local server, and never selected as a local project.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  createProject: vi.fn(async () => ({ id: 'local-1', name: 'billing' })),
  uploadProjectFiles: vi.fn(async () => ({})),
  writeProjectFile: vi.fn(async () => ({})),
  cloudApi: {
    createProject: vi.fn(async () => ({ id: 'cloud-1', name: 'billing' })),
    uploadProjectFiles: vi.fn(async () => ({})),
    writeProjectFile: vi.fn(async () => ({})),
  },
}));

const platform = vi.hoisted(() => ({
  pickCodeFolder: vi.fn(async () => ({ ok: true, path: '/Users/me/notes' })),
  isElectron: true,
  isWeb: false,
  isMobileShell: false,
  openExternal: vi.fn(),
}));

const cloud = vi.hoisted(() => ({ state: 'ready' }));

vi.mock('../../api', () => ({ ...api, ANTON_PROJECT_INSTRUCTIONS_PATH: '.anton/anton.md' }));
vi.mock('../../../platform/host', () => ({ host: platform, isElectron: true, isWeb: false }));
vi.mock('../../../lib/orgMode', () => ({ useOrgMode: () => false }));
vi.mock('../../lib/cloudAvailability', () => ({
  useCloud: () => ({ state: cloud.state, capabilities: null }),
  showsCloud: (state) => ['ready', 'signedOut', 'unreachable'].includes(state),
}));

import NewProjectModal from './NewProjectModal';
import { ToastProvider } from '../ui/Toast';

function open() {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  render(
    <ToastProvider>
      <NewProjectModal open onClose={onClose} onCreated={onCreated} />
    </ToastProvider>,
  );
  fireEvent.change(screen.getByPlaceholderText('acme-engineering'), { target: { value: 'billing' } });
  return { onClose, onCreated };
}

describe('NewProjectModal location on the desktop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cloud.state = 'ready';
  });

  it('offers Local folder or Cloud, local by default with its folder button', () => {
    open();
    expect(screen.getByText('Where should this project live?')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Local folder/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^Cloud/ })).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Use an existing folder' })).toBeInTheDocument();
  });

  it('creates a cloud project through the cloud only, and does not select it locally', async () => {
    const { onClose, onCreated } = open();
    fireEvent.change(screen.getByPlaceholderText(/Tell the agent/), { target: { value: 'Be brief.' } });
    fireEvent.click(screen.getByRole('radio', { name: /^Cloud/ }));
    expect(screen.queryByRole('button', { name: 'Use an existing folder' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.cloudApi.createProject).toHaveBeenCalledWith('billing');
    expect(api.cloudApi.writeProjectFile).toHaveBeenCalledWith('billing', '.anton/anton.md', 'Be brief.');
    expect(api.createProject).not.toHaveBeenCalled();
    expect(api.writeProjectFile).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(await screen.findByText('Created "billing" in MindsHub cloud.')).toBeInTheDocument();
  });

  it('keeps the dialog open with the reason when the cloud refuses', async () => {
    api.cloudApi.createProject.mockRejectedValueOnce(new Error('Project name taken'));
    const { onClose } = open();
    fireEvent.click(screen.getByRole('radio', { name: /^Cloud/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Project name taken')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows Cloud disabled with the reason when signed out, and creates locally', async () => {
    cloud.state = 'signedOut';
    const { onCreated } = open();
    expect(screen.getByRole('radio', { name: /^Cloud/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Sign in to MindsHub to create projects in the cloud.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(api.createProject).toHaveBeenCalledWith('billing');
    expect(api.cloudApi.createProject).not.toHaveBeenCalled();
  });

  it('asks nothing when this desktop has no cloud', () => {
    cloud.state = 'unavailable';
    open();
    expect(screen.queryByText('Where should this project live?')).toBeNull();
    expect(screen.getByText('Location')).toBeInTheDocument();
  });
});
