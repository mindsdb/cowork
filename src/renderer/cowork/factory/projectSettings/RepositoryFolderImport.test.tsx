import { createRef, type ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { MAX_PROJECT_RESOURCES, type RepositoryImportRow } from '../../../../shared/factory-contract';
import { changeLocale } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import { authFetch } from '../../api';
import { RepositoryFolderImport } from './RepositoryFolderImport';
import { parseRepositoryImportPreview, withImportedResources } from './repositoryImport';
import type { RepositoryResource } from '../../code/api';

const gate = vi.hoisted(() => ({ marker: true }));
vi.mock('../useFactoryVersion', () => ({ useFactoryVersion: () => ({
  result: { kind: 'version', markers: gate.marker ? ['project-repository-folder-import'] : [] },
}) }));
vi.mock('../../../platform/host', () => ({ host: { pickCodeFolder: vi.fn(), isElectron: true } }));
vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://sidecar.test/api/v1' }));

const revision = 'a'.repeat(64);
const fingerprint = 'b'.repeat(64);
const folder = '/work/checkouts';
function row(name: string, status: RepositoryImportRow['status']): RepositoryImportRow {
  const remote = ['available', 'added', 'no_default_branch'].includes(status) ? `https://example.org/${name}.git` : null;
  return { name, remote, status, revision: fingerprint, default_branch: remote && status !== 'no_default_branch' ? 'release' : null };
}
const rows = [row('app', 'available'), row('server', 'available'), row('docs', 'available'), row('empty', 'not_checkout'),
  row('local', 'no_remote'), row('old', 'added'), row('detached', 'no_default_branch'), row('unreadable', 'unavailable')];
const result = { rows, preview_revision: fingerprint };
const saved = { id: 'project', resources: [], settings_revision: 'c'.repeat(64) };

function show(props: Partial<ComponentProps<typeof RepositoryFolderImport>> = {}) {
  const handlers = { onImported: vi.fn(), onStale: vi.fn() };
  render(<RepositoryFolderImport projectId="project" revision={revision} resources={[]} disabled={false} triggerRef={createRef()} savedResourceCount={0} resourceLimit={64} {...handlers} {...props} />);
  return handlers;
}

beforeEach(() => {
  vi.resetAllMocks();
  gate.marker = true;
  vi.mocked(host.pickCodeFolder).mockResolvedValue({ ok: true, path: folder, folderGrant: 'native-grant' });
});

it('selects only the requested checkouts and commits against the precise preview and settings revision, once', async () => {
  const user = userEvent.setup();
  const handlers = show();
  let finish!: (response: Response) => void;
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(result)).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await user.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  const dialog = await screen.findByRole('dialog');
  const checks = within(dialog).getAllByRole('checkbox');
  expect(checks).toHaveLength(8);
  checks.forEach((check, index) => {
    expect(check).not.toBeChecked();
    expect(check.getAttribute('aria-disabled') === 'true' || check.hasAttribute('disabled')).toBe(index >= 3);
  });
  expect(checks[0]).toHaveAccessibleName('app');
  expect(checks[0]).toHaveAccessibleDescription('https://example.org/app.git release');
  expect(checks[4]).toHaveAccessibleDescription('No remote');
  expect(within(dialog).getByText('No remote')).toBeVisible();
  expect(within(dialog).getByText('Not a Git checkout')).toBeVisible();
  expect(within(dialog).getByText('Already added')).toBeVisible();
  expect(within(dialog).getByRole('button', { name: 'Add' })).toBeDisabled();
  await user.click(checks[0]);
  await user.click(checks[1]);
  const add = within(dialog).getByRole('button', { name: 'Add' });
  fireEvent.click(add);
  fireEvent.click(add);
  const calls = vi.mocked(authFetch).mock.calls.map(([url, init]) => [String(url), JSON.parse(String(init?.body))]);
  expect(vi.mocked(authFetch).mock.calls.map(([, init]) => new Headers(init?.headers).get('X-Cowork-Repository-Folder-Grant'))).toEqual(['native-grant', 'native-grant']);
  expect(calls).toEqual([
    ['http://sidecar.test/api/v1/factory/projects/project/repository-import/preview', { folder }],
    ['http://sidecar.test/api/v1/factory/projects/project/repository-import/add', {
      folder, names: ['app', 'server'], row_revisions: { app: fingerprint, server: fingerprint }, expected_settings_revision: revision, preview_revision: fingerprint,
    }],
  ]);
  await act(async () => { finish(Response.json(saved)); });
  expect(handlers.onImported).toHaveBeenCalledWith(saved);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it.each([
  ['inside_private_storage', 'is Cowork’s data folder'],
  ['contains_private_storage', 'holds Cowork’s data folder'],
  ['overlaps_project_folder', 'Cowork’s worktrees folder'],
] as const)('shows the existing folder refusal for %s', async (code, message) => {
  show();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ detail: { code, folder } }, { status: 422 }));
  await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
});

it.each([['selection_changed', 422], ['stale_settings', 409]] as const)('discards a stale selection on %s', async (code, status) => {
  const handlers = show();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json({ detail: { code, folder } }, { status }));
  await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  await userEvent.click(await screen.findByRole('checkbox', { name: /^app\b/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  expect(handlers.onImported).not.toHaveBeenCalled();
  if (status === 409) expect(handlers.onStale).toHaveBeenCalledOnce();
  else expect(screen.getByRole('alert')).toHaveTextContent('Choose it again');
});

it('shows the capacity message at the limit, then allows a smaller selection', async () => {
  show();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json({ detail: { code: 'capacity', folder } }, { status: 422 }));
  await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  await userEvent.click(await screen.findByRole('checkbox', { name: /^app\b/ }));
  await userEvent.click(screen.getByRole('checkbox', { name: /^server\b/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(`up to ${MAX_PROJECT_RESOURCES}`);
  await userEvent.click(screen.getByRole('checkbox', { name: /^server\b/ }));
  expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
});

it('discards a closed scan even if it returns after the next folder has opened', async () => {
  show();
  let finish!: (response: Response) => void;
  vi.mocked(authFetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ rows: [row('latest', 'available')], preview_revision: revision }));
  await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  await screen.findByText('Reading checkouts…');
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Add from a folder…' }));
  await screen.findByRole('checkbox', { name: /^latest\b/ });
  await act(async () => { finish(Response.json(result)); });
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  expect(screen.getByRole('checkbox', { name: /^latest\b/ })).not.toBeChecked();
});

it.each(['git@example.org:server.git', 'https://example.org:443/server.git'])('keeps the manually drafted checkout %s out of the batch', async (remote) => {
  const draft: RepositoryResource = {
    id: 'draft-id', name: 'server', kind: 'repository', checkout_strategy: 'worktree', commands: [],
    source_url: remote, default_branch: 'staging',
  };
  render(<RepositoryFolderImport projectId="project" revision={revision} resources={[draft]} disabled={false}
    triggerRef={createRef()} savedResourceCount={0} resourceLimit={64} onImported={vi.fn()} onStale={vi.fn()} />);
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(result));
  await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  expect(await screen.findByText('In unsaved changes')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: /^server\b/ })).toHaveAttribute('aria-disabled', 'true');
});

it('hides the picker for older sidecars', () => {
  gate.marker = false;
  show();
  expect(screen.queryByRole('button')).toBeNull();
});

it('keeps unsaved resource changes and removals when the selected rows land', () => {
  function repo(name: string): RepositoryResource {
    return { id: name, name, kind: 'repository', checkout_strategy: 'worktree', default_branch: 'main', commands: [] };
  }
  const before = [repo('api'), repo('to-remove')];
  const draft = [{ ...before[0], default_branch: 'release' }, repo('draft')];
  expect(withImportedResources(draft, before, [...before, repo('added')])).toEqual([...draft, repo('added')]);
});

it('requires a revision and a remote default branch before offering a choice', () => {
  expect(() => parseRepositoryImportPreview({ rows, preview_revision: 'unknown' })).toThrow();
  expect(() => parseRepositoryImportPreview({ rows: [{ ...rows[0], default_branch: null }], preview_revision: fingerprint })).toThrow();
});

it.each([[64, 63], [63, 64]])('preserves a %i-row draft against %i saved rows when both cannot fit a new checkout', async (draftCount, savedCount) => {
  const resources: RepositoryResource[] = Array.from({ length: draftCount }, (_, i) => ({
    id: String(i), name: 'repo-' + i, kind: 'repository', checkout_strategy: 'worktree', commands: [],
  }));
  show({ resources, savedResourceCount: savedCount });
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(result));
  await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  await userEvent.click(await screen.findByRole('checkbox', { name: /^app\b/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('up to 64');
  expect(authFetch).toHaveBeenCalledTimes(1);
});

it('lets the person choose which of two checkouts of the same remote to add', async () => {
  show();
  const first = row('first', 'available');
  const second = { ...row('second', 'available'), remote: first.remote!.replace('example.org/', 'example.org:443/') };
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...result, rows: [first, second] }))
    .mockResolvedValueOnce(Response.json(saved));
  await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  const left = await screen.findByRole('checkbox', { name: /^first\b/ });
  const right = screen.getByRole('checkbox', { name: /^second\b/ });
  await userEvent.click(left);
  expect(right).toHaveAccessibleDescription(/Another checkout of this repository is selected/);
  await userEvent.click(left);
  await userEvent.click(right);
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(JSON.parse(String(vi.mocked(authFetch).mock.calls.at(-1)?.[1]?.body)).names).toEqual(['second']);
});

it('keeps unchanged selections on an in-dialog refresh and drops a changed checkout', async () => {
  show();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(result))
    .mockResolvedValueOnce(Response.json({ detail: { code: 'selection_changed', folder } }, { status: 422 }))
    .mockResolvedValueOnce(Response.json({ ...result, rows: rows.map(item => item.name === 'app' ? { ...item, revision } : item) }));
  await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
  await userEvent.click(await screen.findByRole('checkbox', { name: /^app\b/ }));
  await userEvent.click(screen.getByRole('checkbox', { name: /^server\b/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Choose a folder' }));
  expect(await screen.findByRole('checkbox', { name: /^app\b/ })).not.toBeChecked();
  expect(screen.getByRole('checkbox', { name: /^server\b/ })).toBeChecked();
});

it('reuses the original selection after its response times out', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
  const handlers = show();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(result))
    .mockImplementationOnce((_url, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new Error('deadline')));
    })).mockResolvedValueOnce(Response.json(saved));
  try {
    await userEvent.click(screen.getByRole('button', { name: 'Add from a folder…' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: /^app\b/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(timeout).toHaveBeenCalledWith(60_000);
    act(() => deadline.abort());
    expect(await screen.findByRole('alert')).toHaveTextContent('did not confirm');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(handlers.onImported).toHaveBeenCalledWith(saved);
    const calls = vi.mocked(authFetch).mock.calls;
    expect(calls[2][1]?.body).toBe(calls[1][1]?.body);
  } finally { timeout.mockRestore(); }
});

it('opens the native picker with the localized title and parent-folder option on repeat', async () => {
  await changeLocale('de');
  try {
    show();
    vi.mocked(authFetch).mockImplementation(async () => Response.json(result));
    for (let pick = 0; pick < 2; pick++) {
      const title = 'Aus einem Ordner hinzufügen…';
      await userEvent.click(screen.getByRole('button', { name: title }));
      await screen.findByRole('checkbox', { name: /^app\b/ });
      expect(host.pickCodeFolder).toHaveBeenNthCalledWith(pick + 1, { title, parent: true, repositoryImportProjectId: 'project' });
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
  } finally { await act(() => changeLocale('en').then(() => undefined)); }
});
