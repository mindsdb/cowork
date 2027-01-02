import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { FACTORY_SEARCH_PATH } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { ToastProvider } from '../../components/ui/Toast';
import { useLibraryRequests } from '../library/libraryRequests';
import { defaultPreferences } from '../library/pages';
import { folderLevelAnswer } from '../library/folderTreeFixtures';
import { FactoryViewContent } from '../workspace/FactoryViewContent';
import { FactoryWorkspace } from '../workspace/FactoryWorkspace';
import { useWorkspaceTabs } from '../workspace/useWorkspaceTabs';
import { createFactorySearchStore, useFactorySearchStore } from './useFactorySearchQuery';
import { WorkspaceSearchModal } from './WorkspaceSearchModal';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1',
}));

const item = { type: 'work_item', id: 'wi12', item_type: 'work_item', title: 'Fix the login flake', state: 'in_progress',
  work_kind: 'small_fix', flow_step: 'review', agent_step: 'fix_plan', needs_you: true, running: false,
  created_at: '2026-12-01T12:00:00Z', updated_at: '2026-12-06T12:00:00Z', snoozed_until: null };
const agent = { type: 'agent', id: 'a12', title: 'start-12', work_item_title: item.title, harness: 'claude_code',
  model: 'claude-opus-5-5', effort: 'xhigh', state: 'needs_you', group: 'needs_you' };
const page = { type: 'page', id: 'p12', title: 'Login flake: a shared fixture races', kind: 'findings', writer: 'build', work_item_title: item.title };
const message = { type: 'message', id: 'm12', title: 'Which login fixture?', sender_id: 'review-12',
  sender_name: 'Review', recipient_name: 'Build', created_at: item.created_at, work_item_title: item.title };
const recent = { type: 'task', id: 't12', title: 'Cowork confidential' };
const json = results => new Response(JSON.stringify({ results }));
const input = () => screen.getByRole('combobox');

/* The modal as App mounts it, with Factory's query kept for the account. */
function AppSearch(props) {
  const searchStore = useFactorySearchStore(props.accountKey);
  return <WorkspaceSearchModal {...props} searchStore={searchStore} />;
}

function setup() {
  const props = { factory: true, accountKey: 'alice', open: true, openView: vi.fn(), onClose: vi.fn(),
    onSelect: vi.fn(), onSearch: vi.fn(async () => ({ results: [recent] })), recents: [recent] };
  const view = render(<AppSearch {...props} />);
  return { ...view, props };
}

function query(text) {
  fireEvent.change(input(), { target: { value: text } });
}

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('opens the existing search box with account-scoped results in Factory order and opens each destination', async () => {
  vi.mocked(authFetch).mockImplementation(async () => json([message, page, agent, item]));
  const { props } = setup();
  expect(input()).toHaveAccessibleName('Search Factory');
  expect(screen.queryByText(recent.title)).toBeNull();
  expect(screen.getByText('Search work items, agents, Library pages, and message subjects.')).toBeVisible();
  expect(screen.queryByText(/Search only this list/)).toBeNull();

  query('login flake');
  await screen.findByRole('group', { name: 'Work items' });
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-labelledby'))
    .map(id => document.getElementById(id).textContent)).toEqual(['Work items', 'Agents', 'Library', 'Messages']);
  const url = new URL(authFetch.mock.calls[0][0]);
  expect([url.pathname, url.searchParams.get('q')]).toEqual([FACTORY_SEARCH_PATH, 'login flake']);
  expect(props.onSearch).not.toHaveBeenCalled();

  const option = group => within(screen.getByRole('group', { name: group })).getByRole('option');
  expect(option('Work items')).toHaveTextContent('Small fix · Review · Fix plan');
  expect(option('Work items')).toHaveTextContent('Needs you');
  expect(option('Agents')).toHaveTextContent('On Fix the login flake · Claude · Opus 5.5 · Xhigh');
  expect(option('Library')).toHaveTextContent('Finding · Build · Fix the login flake');
  expect(option('Messages')).toHaveTextContent('Review asked Build: Which login fixture?');
  expect(option('Messages')).toHaveTextContent('Message · Fix the login flake');
  for (const group of ['Work items', 'Agents', 'Library', 'Messages']) fireEvent.click(option(group));
  expect(props.openView.mock.calls.map(([route]) => [route.kind, route.id]))
    .toEqual([['workItem', 'wi12'], ['agent', 'a12'], ['page', 'p12'], ['agent', 'review-12']]);
  expect(props.onSelect).not.toHaveBeenCalled();
});

it('names an image as one, with the image icon, and opens its page', async () => {
  const image = { type: 'page', id: 'img1', title: 'login-flake.png', kind: 'image', writer: null, work_item_title: null };
  vi.mocked(authFetch).mockImplementation(async () => json([page, image]));
  const { props } = setup();
  query('login flake');
  const [note, shot] = within(await screen.findByRole('group', { name: 'Library' })).getAllByRole('option');
  expect(note.querySelector('svg')).toHaveClass('lucide-book');
  expect(shot.querySelector('svg')).toHaveClass('lucide-image');
  expect(shot).toHaveTextContent('login-flake.pngImage');
  fireEvent.click(shot);
  expect(props.openView.mock.calls[0][0]).toMatchObject({ kind: 'page', id: 'img1', title: 'login-flake.png' });
});

it('keeps dated, running, closed, combined, and snoozed work items identifiable', async () => {
  const variants = [
    { id: 'run', title: 'Running item', running: true },
    { id: 'todo', title: 'To-do item', item_type: 'todo', state: 'draft' },
    { id: 'done', title: 'Done item', state: 'done' },
    { id: 'combined', title: 'Combined item', state: 'combined' },
    { id: 'dropped', title: 'Dropped item', state: 'dropped' },
    { id: 'remind', title: 'Reminded item', snoozed_until: '2099-01-01T00:00:00Z' },
  ].map(fields => ({ ...item, needs_you: false, ...fields }));
  authFetch.mockResolvedValue(json(variants));
  setup();
  query('item');
  for (const [title, subtitle] of [
    ['Running', 'Review · Fix plan · running'], ['To-do', 'To-do · added'], ['Done', 'Small fix · Done'],
    ['Combined', 'Small fix · Combined'], ['Dropped', 'Small fix · Dropped'], ['Reminded', 'Reminded later'],
  ]) expect(await screen.findByRole('option', { name: new RegExp(title + ' item') })).toHaveTextContent(subtitle);
  expect(screen.getByRole('option', { name: /To-do item/ }))
    .toHaveAttribute('title', expect.stringMatching(/^Tuesday, December 1, 2026(?:,| at) 12:00\sPM$/));
});

it.each(['¿Qué cambió?', '哪个测试？', 'أي اختبار؟'])('preserves question punctuation in %s', async title => {
  authFetch.mockResolvedValue(json([{ ...message, title, recipient_name: 'user' }]));
  setup();
  query('Which');
  expect(await screen.findByRole('option')).toHaveTextContent('Review asked you: ' + title);
});

it('attributes a statement without inventing a question or a missing recipient', async () => {
  authFetch.mockResolvedValue(json([{ ...message, title: 'Retry ready', recipient_name: null }]));
  setup();
  query('ready');
  expect(await screen.findByRole('option')).toHaveTextContent('Review to unknown recipient: Retry ready');
});

it.each(['another account', 'Cowork'])('discards a late result when switching to %s', async scope => {
  let reply;
  authFetch.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
  const { props, rerender } = setup();
  query('alice');
  await waitFor(() => expect(authFetch).toHaveBeenCalledOnce());
  const { signal } = authFetch.mock.calls[0][1];
  rerender(<AppSearch {...props} factory={scope !== 'Cowork'} accountKey="bob" />);
  expect(input()).toHaveValue('');
  expect(signal.aborted).toBe(true);
  if (scope === 'Cowork') expect(screen.getByText(recent.title)).toBeVisible();
  else expect(screen.queryByText(recent.title)).toBeNull();
  await act(async () => reply(json([item])));
  expect(screen.queryByText(item.title)).toBeNull();
  expect(props.openView).not.toHaveBeenCalled();
});

it('starts a fresh lookup when reopening the same query or returning to it after an edit', async () => {
  authFetch.mockResolvedValueOnce(json([page]))
    .mockResolvedValueOnce(json([{ ...page, title: 'Reopened page' }]))
    .mockResolvedValueOnce(json([{ ...page, title: 'Updated page' }]));
  const { props, rerender } = setup();
  query('login');
  expect(await screen.findByRole('option')).toHaveTextContent(page.title);
  rerender(<AppSearch {...props} open={false} />);
  rerender(<AppSearch {...props} />);
  expect(screen.queryByRole('option')).toBeNull();
  expect(await screen.findByRole('option')).toHaveTextContent('Reopened page');
  query('different');
  query('login');
  expect(screen.queryByRole('option')).toBeNull();
  expect(await screen.findByRole('option')).toHaveTextContent('Updated page');
});

it('honors the latest query even when the older reply arrives last', async () => {
  let first, last;
  authFetch.mockImplementationOnce(() => new Promise(resolve => { first = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { last = resolve; }));
  setup();
  query('older');
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(1));
  query('newer');
  await waitFor(() => expect(authFetch).toHaveBeenCalledTimes(2));
  await act(async () => last(json([{ ...page, title: 'Newer page' }])));
  await screen.findByRole('group', { name: 'Library' });
  await act(async () => first(json([item])));
  expect(screen.getByRole('option')).toHaveTextContent('Newer page');
  expect(screen.queryByRole('group', { name: 'Work items' })).toBeNull();
});

it.each([
  ['STRASSE', 'Zur Straße', 'Straße'],
  ['ffi', 'Oﬃce', 'ﬃ'],
  ['οσ', 'Ος', 'Ος'],
  ['👋ss', 'A👋ẞ!', '👋ẞ'],
])('highlights the original title span for the folded query %s', async (term, title, expected) => {
  authFetch.mockResolvedValue(json([{ ...page, title }]));
  setup();
  query(term);
  const match = (await screen.findByRole('option')).querySelector('.text-accent');
  expect(match?.textContent).toBe(expected);
});

function SearchWorkspace() {
  const tabs = useWorkspaceTabs('alice');
  const [open, setOpen] = useState(false);
  const searchStore = useFactorySearchStore('alice');
  return <>
    <button onClick={() => { tabs.open({ kind: 'workItem', id: 'other' }); tabs.focus('home'); }}>Open background tab</button>
    <FactoryWorkspace tabs={tabs} keysActive onOpenSearch={() => setOpen(true)}
      renderRoute={route => route.kind === 'start' ? <input aria-label="Task" /> : <p>{route.id}</p>} />
    <WorkspaceSearchModal factory accountKey="alice" open={open} openView={tabs.open} onClose={() => setOpen(false)}
      searchStore={searchStore} />
  </>;
}

it.each([false, true])('returns focus on cancel and focuses the view of the selected result after opening (background tab: %s)', async background => {
  authFetch.mockResolvedValue(json([page]));
  render(<SearchWorkspace />);
  const user = userEvent.setup();
  if (background) await user.click(screen.getByRole('button', { name: 'Open background tab' }));
  const origin = screen.getByRole('textbox', { name: 'Task' });
  await user.click(origin);
  fireEvent.keyDown(origin, { key: 'k', metaKey: true });
  await waitFor(() => expect(input()).toHaveFocus());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(origin).toHaveFocus());

  fireEvent.keyDown(origin, { key: 'k', metaKey: true });
  query('login');
  await screen.findByRole('option');
  await user.keyboard('{Enter}');
  /* The view names the page by the title its result carried. */
  const target = screen.getByRole('region', { name: page.title });
  await waitFor(() => expect(target).toHaveFocus());
  expect(within(target).getByText(page.id)).toBeVisible();
  expect(screen.getAllByText(page.id)).toHaveLength(1);
});

it('moves keyboard focus onto an owned ended agent opened from search', async () => {
  authFetch.mockResolvedValue(json([{ ...agent, group: 'ended', state: 'done' }]));
  render(<SearchWorkspace />);
  const user = userEvent.setup();
  fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
  query('start');
  await screen.findByRole('option');
  await user.keyboard('{Enter}');
  const agentView = screen.getByText(agent.id).closest('[data-factory-key-view]');
  await waitFor(() => expect(agentView).toHaveFocus());
});

it('shows the query in the store it is given in Factory, looks it up, and writes each edit back to the store', async () => {
  authFetch.mockResolvedValue(json([page]));
  const searchStore = createFactorySearchStore();
  searchStore.set('sync');
  render(<WorkspaceSearchModal factory accountKey="alice" open searchStore={searchStore} openView={vi.fn()} onClose={vi.fn()} />);
  expect(input()).toHaveValue('sync');
  await waitFor(() => expect(authFetch).toHaveBeenCalledOnce());
  expect(new URL(authFetch.mock.calls[0][0]).searchParams.get('q')).toBe('sync');
  query('sync now');
  expect(searchStore.get()).toBe('sync now');
  expect(input()).toHaveValue('sync now');
  /* The store is the caller's: a change there reaches the input. */
  act(() => searchStore.set('retry'));
  expect(input()).toHaveValue('retry');
});

it('keeps Factory\'s query through a visit to Cowork search, which keeps its own', () => {
  authFetch.mockResolvedValue(json([]));
  const { props, rerender } = setup();
  query('login');
  rerender(<AppSearch {...props} factory={false} />);
  expect(input()).toHaveValue('');
  rerender(<AppSearch {...props} />);
  expect(input()).toHaveValue('login');
});

it('opens again on Cmd-K with the query typed last', async () => {
  authFetch.mockImplementation(async () => json([page]));
  render(<SearchWorkspace />);
  const user = userEvent.setup();
  const origin = screen.getByRole('textbox', { name: 'Task' });
  await user.click(origin);
  fireEvent.keyDown(origin, { key: 'k', metaKey: true });
  await waitFor(() => expect(input()).toHaveFocus());
  query('login');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(origin).toHaveFocus());
  fireEvent.keyDown(origin, { key: 'k', metaKey: true });
  await waitFor(() => expect(input()).toHaveFocus());
  expect(input()).toHaveValue('login');
});

it('discards a late Cowork answer and keeps the current query visible', async () => {
  let finish;
  const onSearch = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ results: [recent] });
  render(<WorkspaceSearchModal factory={false} open onSearch={onSearch} />);
  query('old');
  await waitFor(() => expect(onSearch).toHaveBeenCalledWith('old'));
  query('new');
  await screen.findByRole('option', { name: recent.title });
  await act(async () => finish({ results: [{ ...recent, title: 'Old result' }] }));
  expect(screen.getByRole('option')).toHaveTextContent(recent.title);
});

it('keeps a failed Factory request inside the dialog and leaves Cowork search available outside Factory', async () => {
  authFetch.mockResolvedValue(new Response(null, { status: 401 }));
  const { props, rerender } = setup();
  query('login');
  expect(await screen.findByText('Search failed.')).toBeVisible();
  expect(props.onSearch).not.toHaveBeenCalled();
  rerender(<AppSearch {...props} factory={false} />);
  expect(screen.getByText(recent.title)).toBeVisible();
  await userEvent.setup().type(input(), 'cowork');
  await waitFor(() => expect(props.onSearch).toHaveBeenCalledWith('cowork'));
  expect(screen.queryByRole('group', { name: 'Work items' })).toBeNull();
});

/* The Library list's stream: it opens and stays quiet, as a live sidecar's does between writes. */
class QuietStream extends EventTarget {
  constructor() { super(); setTimeout(() => this.onopen?.(), 0); }
  close() {}
}

/* The workspace as App mounts it, with the Library route that FactoryViewContent draws. */
function LibraryWorkspace() {
  const tabs = useWorkspaceTabs('alice');
  const [open, setOpen] = useState(false);
  const searchStore = useFactorySearchStore('alice');
  const requests = useLibraryRequests('alice');
  const inbox = { latest: [], load: { snapshot: null } };
  return <ToastProvider>
    <button onClick={() => tabs.open({ kind: 'library' })}>Open the Library</button>
    <FactoryWorkspace tabs={tabs} keysActive onOpenSearch={() => setOpen(true)}
      renderRoute={(route, context) => route.kind === 'library' && <FactoryViewContent route={route} context={context} inbox={inbox} requests={requests}
        loadProjects={async () => [{ id: 'auth', name: 'Auth' }]} serverOnline />} />
    <WorkspaceSearchModal factory accountKey="alice" open={open} openView={tabs.open} onClose={() => setOpen(false)}
      searchStore={searchStore} />
  </ToastProvider>;
}

it('opens from the Library list with slash, through the workspace\'s library route', async () => {
  const listed = {
    page_id: page.id, project_id: 'auth', project_name: 'Auth', kind: 'findings', title: page.title, path: 'findings/p12.md',
    work_item_id: null, work_item_title: null, writer_session_id: null, writer_flow_agent: null, read_at: null, asked: null,
    head_version: 1, updated_at: item.updated_at, trashed_at: null, file_missing: false,
  };
  vi.stubGlobal('EventSource', QuietStream);
  authFetch.mockImplementation(async url => {
    const { pathname } = new URL(url);
    if (pathname.split('?')[0].endsWith('/factory/state')) return Response.json({ epoch: 1, as_of_seq: 1 });
    if (pathname.endsWith('/library/preferences')) return Response.json(defaultPreferences);
    if (pathname.endsWith('/library/pages')) return Response.json({ pages: [listed] });
    return folderLevelAnswer([listed], url) ?? json([]);
  });
  render(<LibraryWorkspace />);
  fireEvent.click(screen.getByRole('button', { name: 'Open the Library' }));
  const row = await screen.findByRole('button', { name: page.title });
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(fireEvent.keyDown(row, { key: '/' })).toBe(false);
  await waitFor(() => expect(input()).toHaveFocus());
  expect(input()).toHaveAccessibleName('Search Factory');
});
