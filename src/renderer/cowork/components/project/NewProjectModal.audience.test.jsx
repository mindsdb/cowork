import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setOrgMode } from '../../../lib/orgMode';
import * as api from '../../api';
import * as sharing from '../../hooks/useOrgSharing';
import * as toastUi from '../ui/Toast';
import NewProjectModal from './NewProjectModal';

const MAY_SHARE = { enabled: true, canShareArtifactsOrg: true, permissionsKnown: true };
const EVERYONE = 'Everyone at Acme will be able to edit this project. You can change that with Share.';

describe('NewProjectModal audience', () => {
  const toast = { add: vi.fn() };

  beforeEach(() => {
    setOrgMode(true);
    vi.spyOn(api, 'createProject').mockResolvedValue({ id: 'project-1', name: 'billing', access: { mode: 'org' } });
    vi.spyOn(toastUi, 'useToastManager').mockReturnValue(toast);
    vi.spyOn(sharing, 'useSharingOrgName').mockImplementation((active) => (active ? 'Acme' : null));
    toast.add.mockClear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    setOrgMode(false);
  });

  const open = (answer, props = { forOrganization: true }) => {
    vi.spyOn(sharing, 'useSharingCapabilities').mockImplementation((active) => (active ? answer : { status: 'idle', capabilities: {} }));
    render(<NewProjectModal open onClose={vi.fn()} onCreated={vi.fn()} {...props} />, { wrapper: toastUi.ToastProvider });
    fireEvent.change(screen.getByPlaceholderText('acme-engineering'), { target: { value: 'billing' } });
  };
  const create = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createProject).toHaveBeenCalled());
  };

  it('says everyone can edit the project, and asks for that', async () => {
    open({ status: 'ready', capabilities: MAY_SHARE });
    expect(screen.getByText(EVERYONE)).toBeVisible();
    await create();
    expect(api.createProject).toHaveBeenCalledWith('billing', undefined, [], true);
    expect(toast.add).not.toHaveBeenCalled();
  });

  it.each([
    ['the role withholds it', { status: 'ready', capabilities: { ...MAY_SHARE, canShareArtifactsOrg: false } },
      'Only you will be able to open this project, because your role can’t share with everyone in the organization.'],
    ['MindsHub gave no permissions', { status: 'ready', capabilities: { ...MAY_SHARE, canShareArtifactsOrg: false, permissionsKnown: false } },
      'Only you will be able to open this project until you share it, because Cowork couldn’t reach MindsHub.'],
    ['the read failed', { status: 'error', capabilities: {} },
      'Only you will be able to open this project until you share it, because Cowork couldn’t reach MindsHub.'],
  ])('says why the project starts private when %s, and asks for no sharing', async (_why, answer, line) => {
    open(answer);
    expect(screen.getByText(line)).toBeVisible();
    await create();
    expect(api.createProject).toHaveBeenCalledWith('billing');
  });

  it('waits for the answer before it creates', () => {
    open({ status: 'loading', capabilities: {} });
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.keyDown(screen.getByPlaceholderText('acme-engineering'), { key: 'Enter' });
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it('says so when the server made the project and could not share it', async () => {
    api.createProject.mockResolvedValue({ id: 'project-1', name: 'billing', access: { mode: 'private' } });
    open({ status: 'ready', capabilities: MAY_SHARE });
    await create();
    await waitFor(() => expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({
      title: '"billing" was created, but only you can open it. Use Share to let others in.',
    })));
  });

  it('says nothing outside the Factory', async () => {
    open({ status: 'ready', capabilities: MAY_SHARE }, {});
    expect(screen.queryByText(/will be able to/)).toBeNull();
    await create();
    expect(api.createProject).toHaveBeenCalledWith('billing');
  });

  it('says nothing on the desktop', async () => {
    setOrgMode(false);
    open({ status: 'ready', capabilities: MAY_SHARE });
    expect(screen.queryByText(/will be able to/)).toBeNull();
    await create();
    expect(api.createProject).toHaveBeenCalledWith('billing');
  });
});
