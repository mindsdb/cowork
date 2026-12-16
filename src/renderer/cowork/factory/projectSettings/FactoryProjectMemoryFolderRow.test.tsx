import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const pick = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importOriginal => {
  const original = await importOriginal<typeof import('../../../platform/host')>();
  return { ...original, host: { ...original.host, pickCodeFolder: pick } };
});
vi.mock('../standards/standardsApi', async importOriginal => ({
  ...await importOriginal<typeof import('../standards/standardsApi')>(),
  readMemoryFolders: vi.fn(), setMemoryFolder: vi.fn(), clearMemoryFolder: vi.fn(),
}));

import { SkillScopeContext } from '../../code/useSkillLibrary';
import { clearMemoryFolder, readMemoryFolders, setMemoryFolder, StandardsRequestRefused } from '../standards/standardsApi';
import { FactoryProjectMemoryFolderRow } from './FactoryProjectMemoryFolderRow';

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readMemoryFolders).mockResolvedValue({ default: '/memory/default', project: null, effective: '/memory/default' });
  pick.mockResolvedValue({ ok: true, path: '/Users/me/code' });
});

async function changeFolder() {
  const row = screen.getByRole('group', { name: 'Claude Code memory folder' });
  const change = within(row).getByRole('button', { name: 'Change folder…' });
  await waitFor(() => expect(change).toBeEnabled());
  fireEvent.click(change);
  return row;
}

it.each([
  ['memory_folder_private', 'Pick a folder outside Cowork’s own data.'],
  ['memory_folder_overlaps_code', 'Pick a folder outside your repositories and your agents’ settings, since agents save memory files there without asking.'],
  ['memory_folder_overlaps_library', 'Pick a folder outside each Project’s Library folder, since Cowork lists the memory files agents save there as the Project’s pages.'],
  ['invalid_argument', 'Pick a folder on this computer.'],
])('says why the sidecar refused the project’s folder (%s), and keeps the folder shown', async (detail, message) => {
  vi.mocked(setMemoryFolder).mockRejectedValue(new StandardsRequestRefused(422, detail));
  render(<FactoryProjectMemoryFolderRow projectId="alpha-id" />);
  const row = await changeFolder();
  expect(await within(row).findByRole('alert')).toHaveTextContent(message);
  expect(setMemoryFolder).toHaveBeenCalledWith({ path: '/Users/me/code', project_id: 'alpha-id' });
  expect(within(row).getByText('/memory/default')).toBeVisible();
});

it('says the folder didn’t change when a save fails for any other reason', async () => {
  vi.mocked(readMemoryFolders).mockResolvedValue({ default: '/memory/default', project: '/memory/alpha', effective: '/memory/alpha' });
  vi.mocked(clearMemoryFolder).mockRejectedValue(new StandardsRequestRefused(503, 'memory_publication_failed'));
  render(<FactoryProjectMemoryFolderRow projectId="alpha-id" />);
  const row = screen.getByRole('group', { name: 'Claude Code memory folder' });
  fireEvent.click(await within(row).findByRole('button', { name: 'Use the default' }));
  expect(await within(row).findByRole('alert')).toHaveTextContent('Couldn’t change the folder. Try again.');
  expect(clearMemoryFolder).toHaveBeenCalledWith('alpha-id');
});

it('starts afresh for another account, reading that account’s folders', async () => {
  const view = render(<SkillScopeContext.Provider value="account-a"><FactoryProjectMemoryFolderRow projectId="alpha-id" /></SkillScopeContext.Provider>);
  await screen.findByText('/memory/default');
  vi.mocked(setMemoryFolder).mockRejectedValue(new StandardsRequestRefused(422, 'invalid_argument'));
  await changeFolder();
  expect(await screen.findByRole('alert')).toBeVisible();

  vi.mocked(readMemoryFolders).mockResolvedValue({ default: null, project: null, effective: null });
  view.rerender(<SkillScopeContext.Provider value="account-b"><FactoryProjectMemoryFolderRow projectId="alpha-id" /></SkillScopeContext.Provider>);
  expect(await screen.findByText('Folder: each repository’s own (the default)')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});
