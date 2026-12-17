import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({ fetchProjectsStrict: vi.fn() }));
const platform = vi.hoisted(() => ({ isElectron: true, isWeb: false }));
const orgMode = vi.hoisted(() => ({ value: false }));

vi.mock('../../api', () => api);
vi.mock('../../../platform/host', () => ({ host: platform }));
vi.mock('../../../lib/orgMode', () => ({ useOrgMode: () => orgMode.value }));

import { ProjectLocationRow } from './ProjectLocationRow';

const FIXED = 'You can’t change or clear the working folder after you create the project. To use another folder, make a new project and move this project’s chats to it with Move to project.';
const chosen = { id: 'p1', name: 'notes', path: '/Users/me/Documents/notes', capabilities: { directoryIsExternal: true } };
const own = { id: 'p2', name: 'billing', path: '/Users/me/.cowork/projects/billing', capabilities: { directoryIsExternal: false } };

describe('ProjectLocationRow', () => {
  beforeEach(() => {
    api.fetchProjectsStrict.mockReset();
    api.fetchProjectsStrict.mockResolvedValue([own, chosen]);
    platform.isElectron = true;
    orgMode.value = false;
  });

  it('shows a chosen folder read-only, with the line that names Move to project', async () => {
    render(<ProjectLocationRow projectId="p1" />);
    const field = await screen.findByLabelText('Working folder');
    expect((field as HTMLInputElement).value).toBe('/Users/me/Documents/notes');
    expect((field as HTMLInputElement).readOnly).toBe(true);
    expect(field.getAttribute('aria-describedby')).toBe(screen.getByText(FIXED).id);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says Cowork’s own folder for a project whose folder Cowork made, never its path', async () => {
    render(<ProjectLocationRow projectId="p2" />);
    const field = await screen.findByLabelText('Working folder');
    expect((field as HTMLInputElement).value).toBe('Cowork’s own folder');
    expect(screen.queryByDisplayValue(own.path)).toBeNull();
  });

  it('uses the row the caller holds and reads nothing', () => {
    render(<ProjectLocationRow projectId="p1" project={chosen} />);
    expect((screen.getByLabelText('Working folder') as HTMLInputElement).value).toBe(chosen.path);
    expect(api.fetchProjectsStrict).not.toHaveBeenCalled();
  });

  it('draws nothing in the browser for Cowork’s own folder, but still shows a chosen one', () => {
    platform.isElectron = false;
    const { container, rerender } = render(<ProjectLocationRow projectId="p2" project={own} />);
    expect(container.textContent).toBe('');
    rerender(<ProjectLocationRow projectId="p1" project={chosen} />);
    expect((screen.getByLabelText('Working folder') as HTMLInputElement).value).toBe(chosen.path);
  });

  it('draws nothing in org mode', () => {
    orgMode.value = true;
    const { container } = render(<ProjectLocationRow projectId="p1" project={chosen} />);
    expect(container.textContent).toBe('');
  });

  it('draws nothing when the project is not in the list or the list fails', async () => {
    const { container, rerender } = render(<ProjectLocationRow projectId="missing" />);
    await waitFor(() => expect(api.fetchProjectsStrict).toHaveBeenCalledTimes(1));
    expect(container.textContent).toBe('');
    api.fetchProjectsStrict.mockRejectedValueOnce(new Error('offline'));
    rerender(<ProjectLocationRow projectId="p1-other" />);
    await waitFor(() => expect(api.fetchProjectsStrict).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe('');
  });
});
