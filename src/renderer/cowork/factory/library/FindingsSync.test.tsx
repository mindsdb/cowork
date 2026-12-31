import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FindingsSyncState, FindingsSyncTarget } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { readFindingsSync, resolveFindingsSync, retryFindingsSync, setFindingsSyncConsent, WorkItemRequestError } from '../workItems';
import { useFindingsSync } from './FindingsSync';
import { LibraryPage } from './LibraryPage';
import type { PageDetail } from './pages';
import { emptyTrayAnswer } from './trayFixtures';
import { versionListOf } from './versionListFixtures';

vi.mock('../../api', async original => ({
  ...await original<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1',
}));
vi.mock('../workItems', async original => ({
  ...await original<typeof import('../workItems')>(), readFindingsSync: vi.fn(), resolveFindingsSync: vi.fn(),
  retryFindingsSync: vi.fn(), setFindingsSyncConsent: vi.fn(),
}));

const page: PageDetail = {
  page_id: 'shared', project_id: 'p', project_name: 'Main', work_item_id: 'one', work_item_title: 'Retry',
  writer_session_id: null, writer_flow_agent: null, read_at: null, asked: null, head_version: 1, version: 1,
  kind: 'findings', title: 'Findings · Retry', path: 'findings/retry.md', updated_at: '2026-12-04T22:41:00Z',
  trashed_at: null, file_missing: false, file_state: 'ok', body_markdown: 'Initial text', is_findings_document: true,
};
const destination: FindingsSyncTarget = {
  project_id: 'p', page_id: page.page_id, work_item_id: 'one', owner_user_id: 'me', issue_id: 'i',
  workspace_id: 'workspace', viewer_id: 'v', connection: 'My team', team: 'ENG', ticket: 'ENG-12',
  ticket_url: 'https://linear.app/me/issue/ENG-12',
};
const local: FindingsSyncState = {
  page_id: page.page_id, destination: null, state: 'local', common_version: null, conflict_version: null,
  document_url: null, error: null, last_synced_at: null,
};
const linked: FindingsSyncState = {
  ...local, destination, state: 'synced', common_version: 1,
  document_url: 'https://linear.app/me/document/findings', last_synced_at: page.updated_at,
};

function server(start: FindingsSyncState = local, current = { ...page }) {
  const store = { state: start, current, localBody: current.body_markdown.replace('Remote text', 'Retained local text'),
    versionReads: [] as number[], pageReads: 0, pageResponse: null as (() => Promise<Response>) | null };
  vi.mocked(readFindingsSync).mockImplementation(async () => store.state);
  vi.mocked(retryFindingsSync).mockImplementation(async () => store.state);
  vi.mocked(authFetch).mockImplementation(async url => {
    const tray = emptyTrayAnswer(url);
    if (tray) return tray;
    const path = new URL(url).pathname;
    if (path.endsWith('/shared')) {
      store.pageReads++;
      if (store.pageResponse) return store.pageResponse();
      return Response.json(store.current);
    }
    if (path.endsWith('/versions')) return Response.json(versionListOf([]));
    const version = path.match(/\/versions\/(\d+)$/)?.[1];
    if (version) {
      store.versionReads.push(Number(version));
      return Response.json({
        page_id: page.page_id, version: Number(version), base_version: 1, sha256: 'a', actor: { kind: 'user', id: 'me' },
        summary: null, restored_from: null, created_at: page.updated_at,
        body_markdown: Number(version) === 2 ? store.localBody : store.current.body_markdown,
      });
    }
    return Response.json({}, { status: 404 });
  });
  return store;
}

async function choose(user: ReturnType<typeof userEvent.setup>, item: string) {
  await user.click(await screen.findByRole('button', { name: 'Linear sync' }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

const props = { listed: true, connected: true, onLinkedPage: vi.fn(), onDisplayed: vi.fn(),
  onMarkUnread: vi.fn(), markDisabled: false, markError: null };

beforeEach(() => { vi.resetAllMocks(); });

it('shows a local page, then uses a fresh page and destination when the same reader reopens', async () => {
  const store = server();
  const view = render(<LibraryPage {...props} summary={page} opened={page} />);
  expect(await screen.findByText('Only in the Library · no Linear ticket')).toBeVisible();
  expect(screen.queryByText('Open in Linear')).toBeNull();
  view.rerender(<LibraryPage {...props} summary={page} opened={page} visible={false} />);
  store.state = { ...linked, common_version: 2 };
  store.current = { ...page, version: 2, head_version: 2, body_markdown: 'The latest remote text' };
  view.rerender(<LibraryPage {...props} summary={page} opened={page} visible />);
  expect(await screen.findByText('The latest remote text')).toBeVisible();
  expect(await screen.findByRole('link', { name: 'Open in Linear' })).toHaveAttribute('href', linked.document_url);
  expect(screen.getByTitle('ENG-12')).toHaveTextContent('On Linear · ENG-12');
  expect(retryFindingsSync).not.toHaveBeenCalled();
  expect(readFindingsSync).toHaveBeenCalledWith('one', expect.any(AbortSignal));
  expect(store.pageReads).toBeGreaterThanOrEqual(2);
});

it('lets the newly opened document act while the previous document is still saving', async () => {
  vi.mocked(readFindingsSync).mockImplementation(async id => ({ ...local, page_id: id }));
  const view = renderHook(({ id }) => useFindingsSync(id, id, 1, true, true), { initialProps: { id: 'one' } });
  await waitFor(() => expect(view.result.current.state?.page_id).toBe('one'));
  let finishFirst!: (state: FindingsSyncState) => void;
  act(() => { void view.result.current.run(() => new Promise(resolve => { finishFirst = resolve; })); });
  expect(view.result.current.busy).toBe(true);

  view.rerender({ id: 'two' });
  await waitFor(() => expect(view.result.current.state?.page_id).toBe('two'));
  expect(view.result.current.busy).toBe(false);
  let finishSecond!: (state: FindingsSyncState) => void;
  act(() => { void view.result.current.run(() => new Promise(resolve => { finishSecond = resolve; })); });
  await act(async () => { finishFirst({ ...linked, page_id: 'one' }); });
  expect(view.result.current.busy).toBe(true);
  expect(view.result.current.state).toMatchObject({ page_id: 'two', state: 'local' });
  vi.mocked(readFindingsSync).mockResolvedValue({ ...linked, page_id: 'two' });
  await act(async () => { finishSecond({ ...linked, page_id: 'two' }); });
  expect(view.result.current.busy).toBe(false);
  expect(view.result.current.state).toMatchObject({ page_id: 'two', state: 'synced' });
});

it('keeps Stop in flight across a new head and rechecks status when it settles', async () => {
  const store = server(linked);
  const view = renderHook(({ version }) => useFindingsSync('one', 'shared', version, true, true), { initialProps: { version: 1 } });
  await waitFor(() => expect(view.result.current.state).toEqual(linked));
  let done!: (state: FindingsSyncState) => void;
  act(() => { void view.result.current.run(() => new Promise(resolve => { done = resolve; })); });
  view.rerender({ version: 2 });
  expect(view.result.current.busy).toBe(true);
  expect(readFindingsSync).toHaveBeenCalledTimes(1);
  store.state = { ...linked, state: 'stopped' };
  await act(async () => { done(store.state); });
  expect(view.result.current.busy).toBe(false);
  expect(view.result.current.state?.state).toBe('stopped');
  expect(readFindingsSync).toHaveBeenCalledTimes(2);
});

it('asks about the displayed ticket and connection before future writes, and can stop them', async () => {
  const user = userEvent.setup();
  const store = server({ ...local, state: 'needs_consent', destination });
  vi.mocked(setFindingsSyncConsent).mockImplementation(async (_, { enabled }) => {
    store.state = enabled ? linked : { ...linked, state: 'stopped' };
    return store.state;
  });
  render(<LibraryPage {...props} summary={page} opened={page} />);
  expect(await screen.findByText('Not synced')).toHaveClass('factory-sync-word');
  await choose(user, 'Turn sync on');
  expect(screen.getByText(/Share this document and future edits.*ENG-12 through My team/)).toBeVisible();
  expect(setFindingsSyncConsent).not.toHaveBeenCalled();
  // The menu gives the focus back to its button, and the question then takes it.
  const start = screen.getByRole('button', { name: 'Start syncing' });
  await waitFor(() => expect(start).toHaveFocus());
  await user.click(start);
  expect(setFindingsSyncConsent).toHaveBeenLastCalledWith('one', { enabled: true, destination });
  expect(await screen.findByText('Synced')).toBeVisible();
  await choose(user, 'Stop syncing');
  expect(setFindingsSyncConsent).toHaveBeenLastCalledWith('one', { enabled: false, destination });
  expect(await screen.findByText('Not synced')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open in Linear' })).toHaveAttribute('href', linked.document_url);
});

it.each(['apply', 'discard'] as const)('reads the two retained versions and scopes %s to the shown ticket and pair', async action => {
  const user = userEvent.setup();
  const store = server({ ...linked, state: 'conflict', common_version: 3, conflict_version: 2 },
    { ...page, version: 3, head_version: 3, body_markdown: '## Decisions\n\n- Agreed decision\n- Remote text\n- Unchanged decision' });
  vi.mocked(resolveFindingsSync).mockImplementation(async () => {
    store.state = { ...linked, common_version: 3 };
    return store.state;
  });
  render(<LibraryPage {...props} summary={store.current} opened={store.current} />);
  expect(await screen.findByRole('group', { name: 'Your change · kept here' })).toBeVisible();
  // The page shows Linear's version, so the two agree until the person decides about the other one.
  expect(screen.getByText('Synced')).toBeVisible();
  expect(store.versionReads).toEqual([3, 2]);
  const change = screen.getByRole('group', { name: 'Linear’s version · on the page' });
  const editor = await screen.findByRole('textbox', { name: 'Markdown' });
  expect(change.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(change).not.toHaveTextContent('Agreed decision');
  expect(change).not.toHaveTextContent('Unchanged decision');
  expect(editor).toHaveTextContent('Agreed decision');
  expect(editor).toHaveTextContent('Remote text');
  expect(editor).toHaveTextContent('Unchanged decision');
  expect(editor).not.toHaveTextContent('Retained local text');
  expect(screen.getByRole('group', { name: 'Your change · kept here' })).toHaveTextContent('Retained local text');
  expect(screen.getByRole('group', { name: 'Linear’s version · on the page' })).toHaveTextContent('Remote text');
  await user.click(screen.getByRole('button', { name: action === 'apply' ? 'Apply my change' : 'Discard' }));
  expect(resolveFindingsSync).toHaveBeenCalledWith('one', { action, destination, common_version: 3, conflict_version: 2 });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull());
});

it('keeps the conflict beside its original list item on a read-only page', async () => {
  const store = server({ ...linked, state: 'conflict', common_version: 3, conflict_version: 2 },
    { ...page, version: 3, head_version: 3, file_state: 'not_text', body_markdown: '- Agreed decision\n- Remote text\n- Unchanged decision' });
  render(<LibraryPage {...props} summary={store.current} opened={store.current} />);
  const change = await screen.findByRole('group', { name: 'Linear’s version · on the page' });
  expect(screen.queryByRole('textbox', { name: 'Markdown' })).toBeNull();
  expect(change.closest('li')).not.toBeNull();
  expect(change).toHaveTextContent('Remote text');
  expect(change).not.toHaveTextContent('Unchanged decision');
  expect(screen.getByText('Agreed decision').compareDocumentPosition(change) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it.each(['delayed', 'failed'])('compares saved versions while a stale page refresh is %s', async result => {
  const old = { ...page, version: 2, head_version: 2, body_markdown: '## Decisions\n\n- Friday' };
  const store = server({ ...linked, state: 'conflict', common_version: 3, conflict_version: 2 },
    { ...page, version: 3, head_version: 3, body_markdown: '## Decisions\n\n- Monday' });
  store.localBody = old.body_markdown;
  let finish!: (response: Response) => void;
  store.pageResponse = () => result === 'failed' ? Promise.reject(new Error('offline'))
    : new Promise<Response>(resolve => { finish = resolve; });
  render(<LibraryPage {...props} summary={old} opened={old} />);
  expect(await screen.findByRole('group', { name: 'Linear’s version · on the page' })).toHaveTextContent('Monday');
  expect(screen.getByRole('group', { name: 'Your change · kept here' })).toHaveTextContent('Friday');
  expect(screen.getByRole('button', { name: 'Apply my change' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
  if (result === 'delayed') {
    await act(async () => { finish(Response.json(store.current)); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Apply my change' })).toBeEnabled());
  }
  /* The comparison reads both versions, and the editor reads the one it joins. */
  expect(store.versionReads).toEqual([3, 2, 3]);
});

it('groups separate changes, navigates between them and scopes the only choice to all of them', async () => {
  const user = userEvent.setup();
  const store = server({ ...linked, state: 'conflict', common_version: 3, conflict_version: 2 },
    { ...page, version: 3, head_version: 3, body_markdown: '## Decisions\n\nMonday\n\n## Findings\n\nRemote text' });
  store.localBody = store.localBody.replace('Monday', 'Friday');
  vi.mocked(resolveFindingsSync).mockImplementation(async () => {
    store.state = { ...linked, common_version: 3 };
    return store.state;
  });
  render(<LibraryPage {...props} summary={store.current} opened={store.current} />);
  expect(await screen.findByText('Review all 2 differences. Your choice applies to the whole document.')).toBeVisible();
  const changes = screen.getAllByRole('group', { name: 'Your change · kept here' });
  expect(changes[0]).toHaveTextContent('Friday');
  expect(changes[1]).toHaveTextContent('Retained local text');
  await user.click(screen.getByRole('button', { name: 'Next change' }));
  expect(changes[1].closest('section')).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Previous change' }));
  expect(changes[0].closest('section')).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Apply my change' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Discard all my changes' })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Apply all my changes' }));
  expect(resolveFindingsSync).toHaveBeenCalledWith('one', { action: 'apply', destination, common_version: 3, conflict_version: 2 });
});

it('highlights the inserted words and leaves the shared error code unchanged on both sides', async () => {
  const registry = new Map<string, Set<Range>>();
  vi.stubGlobal('Highlight', Set);
  vi.stubGlobal('CSS', Object.assign(Object.create(globalThis.CSS ?? {}), { highlights: registry }));
  const store = server({ ...linked, state: 'conflict', common_version: 3, conflict_version: 2 },
    { ...page, version: 3, head_version: 3, body_markdown: '- **Retry.** A 429 retries too. A 404 fails at once.' });
  store.localBody = '- **Retry.** A 404 fails at once and logs the response body.';
  const view = render(<LibraryPage {...props} summary={store.current} opened={store.current} />);
  try {
    await screen.findByRole('group', { name: 'Your change · kept here' });
    const text = (name: string) => Array.from(registry.get(name) ?? [], range => range.toString());
    expect(text('library-findings-linear')).toEqual(['A 429 retries too.']);
    expect(text('library-findings-local')).toEqual(['and logs the response body']);
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it('keeps the local text readable offline and retries the same document', async () => {
  const user = userEvent.setup();
  const store = server({ ...linked, state: 'unavailable', error: 'connection_unavailable' });
  render(<LibraryPage {...props} summary={page} opened={page} />);
  const failed = await screen.findByRole('button', { name: 'Sync failed' });
  expect(failed).toHaveAccessibleDescription('Linear isn’t connected. Click to retry.');
  expect(screen.getByText(page.body_markdown)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open in Linear' })).toBeVisible();
  store.state = linked;
  await user.click(failed);
  expect(retryFindingsSync).toHaveBeenCalledTimes(1);
  expect(await screen.findByText('Synced')).toBeVisible();
});

it.each([
  ['team_missing', 'This project has no Linear team key. Set it on the project’s page in Cowork, under Connections.'],
  ['destination_changed', 'The Linear destination changed. Check the ticket and the project’s Linear team and connection before retrying.'],
  ['empty_document', 'Linear can’t sync an empty page. Add some text, then retry.'],
  ['document_unavailable', 'Cowork can’t find the linked document. Check that it still exists on the Linear ticket and that you can open it. Click to retry.'],
  ['connection_ambiguous', 'This project has more than one Linear connection. Pick one and enter its team key on the project’s page in Cowork, under Connections.'],
  ['conflict_changed', 'The document changed. Review the latest versions and try again.'],
])('explains the %s refusal without exposing a server code', async (error, message) => {
  server({ ...linked, state: 'unavailable', error });
  render(<LibraryPage {...props} summary={page} opened={page} />);
  expect(await screen.findByRole('button', { name: 'Sync failed' })).toHaveAccessibleDescription(message);
});

it('keeps the actual refusal from an explicit retry visible through the next status read', async () => {
  const user = userEvent.setup();
  server({ ...linked, state: 'unavailable', error: 'connection_unavailable' });
  vi.mocked(retryFindingsSync).mockRejectedValueOnce(new WorkItemRequestError(409, null, { detail: 'too_large' }, 'too_large'));
  render(<LibraryPage {...props} summary={page} opened={page} />);
  await user.click(await screen.findByRole('button', { name: 'Sync failed' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Sync failed' }))
    .toHaveAccessibleDescription('The page is too large to sync with Linear.'));
});

it('observes a conflict discovered by the page read without a retry or a new local head', async () => {
  vi.useFakeTimers();
  try {
    const store = server(linked);
    const view = renderHook(() => useFindingsSync('one', 'shared', 1, true, true));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(view.result.current.state?.state).toBe('synced');
    store.state = { ...linked, state: 'conflict', common_version: 3, conflict_version: 2 };
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(view.result.current.state).toEqual(store.state);
    expect(retryFindingsSync).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('recovers after a retry still reports unavailable, without a new head or a second retry', async () => {
  vi.useFakeTimers();
  try {
    const store = server({ ...linked, state: 'unavailable', error: 'connection_unavailable' });
    const view = renderHook(() => useFindingsSync('one', 'shared', 1, true, true));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await view.result.current.run(() => retryFindingsSync('one')); });
    expect(view.result.current.state?.state).toBe('unavailable');
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    store.state = linked;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(view.result.current.state?.state).toBe('synced');
    expect(retryFindingsSync).toHaveBeenCalledTimes(1);
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('leaves a legacy findings page outside the shared document workflow', async () => {
  const legacy = { ...page, is_findings_document: false };
  server(local, legacy);
  render(<LibraryPage {...props} summary={legacy} opened={legacy} />);
  expect(await screen.findByText(legacy.body_markdown)).toBeVisible();
  expect(retryFindingsSync).not.toHaveBeenCalled();
  expect(readFindingsSync).not.toHaveBeenCalled();
  expect(screen.queryByText('Only in the Library · no Linear ticket')).toBeNull();
});

it('asks before it stops a findings document with an open conflict, and Cancel leaves the sync on', async () => {
  const user = userEvent.setup();
  const store = server({ ...linked, state: 'conflict', common_version: 3, conflict_version: 2 },
    { ...page, version: 3, head_version: 3, body_markdown: 'Remote text' });
  vi.mocked(setFindingsSyncConsent).mockImplementation(async () => {
    store.state = { ...linked, state: 'stopped' };
    return store.state;
  });
  render(<LibraryPage {...props} summary={store.current} opened={store.current} />);
  await choose(user, 'Stop syncing');
  const asked = await screen.findByRole('dialog', { name: 'Stop syncing this page?' });
  await user.click(within(asked).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(setFindingsSyncConsent).not.toHaveBeenCalled();
  await choose(user, 'Stop syncing');
  await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Stop syncing' }));
  expect(setFindingsSyncConsent).toHaveBeenCalledWith('one', { enabled: false, destination });
});

it('says why an unreachable Linear leaves a document that never synced off, with nothing to retry or stop', async () => {
  server({ ...local, state: 'unavailable', error: 'linear_connection_missing' });
  render(<LibraryPage {...props} summary={page} opened={page} />);
  const word = await screen.findByText('Not synced');
  expect(word.closest('[data-sync]')).toHaveAccessibleDescription('Linear isn’t connected.');
  expect(screen.queryByRole('button', { name: 'Linear sync' })).toBeNull();
});

it('stops offering actions on a findings document while the window has no connection', async () => {
  const user = userEvent.setup();
  server({ ...linked, state: 'unavailable', error: 'connection_unavailable' });
  render(<LibraryPage {...props} connected={false} summary={page} opened={page} />);
  const word = await screen.findByText('Sync failed');
  expect(word.closest('[data-sync]')).toHaveAccessibleDescription('Linear isn’t connected.');
  await user.click(word);
  expect(retryFindingsSync).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Linear sync' }));
  for (const item of await screen.findAllByRole('menuitem')) expect(item).toHaveAttribute('aria-disabled', 'true');
});

it('syncs a findings document now, and shows the edit made in Linear', async () => {
  const user = userEvent.setup();
  const store = server(linked);
  vi.mocked(retryFindingsSync).mockImplementation(async () => {
    store.state = { ...linked, common_version: 2 };
    store.localBody = 'Edited in Linear.';
    store.current = { ...page, version: 2, head_version: 2, body_markdown: store.localBody };
    return store.state;
  });
  render(<LibraryPage {...props} summary={page} opened={page} />);
  expect(await screen.findByText('Synced')).toBeVisible();
  await choose(user, 'Sync now');
  expect(await screen.findByText('Edited in Linear.')).toBeVisible();
  expect(retryFindingsSync).toHaveBeenCalledExactlyOnceWith('one');
});

it('offers no retry when Start syncing fails, since the sync is still off', async () => {
  const user = userEvent.setup();
  server({ ...linked, state: 'stopped' });
  vi.mocked(setFindingsSyncConsent).mockRejectedValue(new WorkItemRequestError(409, null, { detail: 'missing_connection' }, 'missing_connection'));
  render(<LibraryPage {...props} summary={page} opened={page} />);
  await choose(user, 'Turn sync on');
  await user.click(screen.getByRole('button', { name: 'Start syncing' }));
  const word = await screen.findByText('Sync failed');
  expect(word.closest('[data-sync]')).toHaveAccessibleDescription('Linear isn’t connected.');
  expect(screen.queryByRole('button', { name: 'Sync failed' })).toBeNull();
});
