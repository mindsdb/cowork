import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const http = vi.hoisted(() => vi.fn());
const pick = vi.hoisted(() => vi.fn());
vi.mock('../../api', () => ({ authFetch: http, BASE: '/api/v1' }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), host: { pickCodeFolder: pick },
}));

import type { WorktreesFolderRefusal } from '../../../../shared/factory-contract';
import { WorktreesFolderSetting } from './WorktreesFolderSetting';

const globalRoute = '/api/v1/factory/worktrees-folder';
const projectRoute = '/api/v1/factory/projects/alpha/worktrees-folder';
const anotherRoute = '/api/v1/factory/projects/beta/worktrees-folder';

function sidecar(initial: string | null = null, refusal?: string) {
  let globalFolder = initial;
  const projects = new Map<string, string | null>();
  const writes: { url: string; folder: string | null }[] = [];
  http.mockImplementation(async (url: string, init: RequestInit) => {
    if (![globalRoute, projectRoute, anotherRoute].includes(url)) throw new Error('Unexpected route: ' + url);
    if (init.method === 'PUT') {
      const { folder } = JSON.parse(String(init.body));
      writes.push({ url, folder });
      if (refusal) return Response.json({ detail: { code: refusal } }, { status: 422 });
      // The server returns the saved, resolved path, including for a link picked in the dialog.
      const resolved = folder === '/alias' ? '/worktrees' : folder;
      if (url === globalRoute) globalFolder = resolved;
      else projects.set(url, resolved);
    }
    return Response.json({ folder: url === globalRoute ? globalFolder : projects.get(url) ?? null, default_folder: globalFolder });
  });
  return writes;
}

beforeEach(() => { http.mockReset(); pick.mockReset(); });

it('refreshes both project rows when the default changes, preserves a project override, and resets each scope independently', async () => {
  const writes = sidecar();
  const view = render(<>
    <section aria-label="All"><WorktreesFolderSetting /></section>
    <section aria-label="A"><WorktreesFolderSetting projectId="alpha" /></section>
    <section aria-label="B"><WorktreesFolderSetting projectId="beta" /></section>
  </>);
  const all = within(screen.getByRole('region', { name: 'All' }));
  const a = within(screen.getByRole('region', { name: 'A' }));
  const b = within(screen.getByRole('region', { name: 'B' }));
  expect(await all.findByText('Cowork’s data folder')).toBeVisible();
  expect(await a.findByText(/^Folder: Cowork’s data folder/)).toHaveTextContent('Folder: Cowork’s data folder (the default)');
  pick.mockResolvedValueOnce({ ok: true, path: '/alias' });
  fireEvent.click(all.getByRole('button', { name: 'Change folder…' }));
  expect((await b.findByText('/worktrees')).parentElement).toHaveTextContent('Folder: /worktrees (the default)');
  expect((await a.findByText('/worktrees')).parentElement).toHaveTextContent('Folder: /worktrees (the default)');
  pick.mockResolvedValueOnce({ ok: true, path: '/alpha' });
  fireEvent.click(a.getByRole('button', { name: 'Change folder…' }));
  expect((await a.findByText('/alpha')).parentElement).toHaveTextContent('Folder: /alpha');
  fireEvent.click(all.getByRole('button', { name: 'Use Cowork’s data folder' }));
  expect(await b.findByText(/^Folder: Cowork’s data folder/)).toHaveTextContent('Folder: Cowork’s data folder (the default)');
  expect((a.getByText('/alpha')).parentElement).toHaveTextContent('Folder: /alpha');
  view.unmount();
  render(<WorktreesFolderSetting projectId="alpha" />);
  expect((await screen.findByText('/alpha')).parentElement).toHaveTextContent('Folder: /alpha');
  fireEvent.click(screen.getByRole('button', { name: 'Use the default' }));
  expect(await screen.findByText(/^Folder: Cowork’s data folder/)).toHaveTextContent('Folder: Cowork’s data folder (the default)');
  expect(writes).toEqual([
    { url: globalRoute, folder: '/alias' }, { url: projectRoute, folder: '/alpha' },
    { url: globalRoute, folder: null }, { url: projectRoute, folder: null },
  ]);
});

/* Each refusal's line, so a code added to WORKTREES_FOLDER_REFUSALS fails typecheck here until it has one. */
const REFUSAL_LINES = {
  worktrees_folder_private: 'Choose a folder outside Cowork’s data folders.',
  worktrees_folder_git: 'Choose a folder outside a Git checkout. A worktree there shows up as new files in that checkout.',
  worktrees_folder_unwritable: 'Cowork can’t write to this folder. Choose a folder you own.',
  worktrees_folder_overlap: 'Choose a worktrees folder separate from the Project’s extra folders.',
  worktrees_folder_library: 'Choose a worktrees folder outside each Project’s Library folder.',
} satisfies Record<WorktreesFolderRefusal, string>;

it.each([
  ...Object.entries(REFUSAL_LINES),
  /* A launch code, never a pick's refusal, so the generic line. */
  ['worktrees_folder_default_unavailable', 'Couldn’t save the worktrees folder. Try again.'],
])('keeps the saved folder on both surfaces when the sidecar refuses %s', async (refusal, message) => {
  sidecar('/previous', refusal);
  pick.mockResolvedValue({ ok: true, path: '/refused' });
  const view = render(<WorktreesFolderSetting />);
  fireEvent.click(await screen.findByRole('button', { name: 'Change folder…' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(screen.getByText('/previous')).toBeVisible();
  view.rerender(<WorktreesFolderSetting projectId="alpha" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Change folder…' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect((screen.getByText('/previous')).parentElement).toHaveTextContent('Folder: /previous (the default)');
});

it('sends nothing for a canceled pick or a picker opened for a project the user has since left', async () => {
  const writes = sidecar();
  const view = render(<WorktreesFolderSetting projectId="alpha" />);
  const button = await screen.findByRole('button', { name: 'Change folder…' });
  pick.mockResolvedValueOnce({ ok: false, cancelled: true });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  expect(screen.queryByRole('alert')).toBeNull();
  let finish!: (result: { ok: boolean; path: string }) => void;
  pick.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(button);
  view.rerender(<WorktreesFolderSetting projectId="beta" />);
  await screen.findByRole('button', { name: 'Change folder…' });
  await act(async () => { finish({ ok: true, path: '/alpha-only' }); });
  expect(writes).toEqual([]);
});

it('keeps the original Project row when the sidecar predates the route', async () => {
  http.mockResolvedValue(Response.json({}, { status: 404 }));
  render(<WorktreesFolderSetting projectId="alpha" />);
  await act(async () => {});
  expect(screen.getByText('Always on')).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});
