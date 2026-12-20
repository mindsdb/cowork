import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkItemComment } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { ToastProvider } from '../../components/ui/Toast';
import { FactoryKeysHost } from '../keys/FactoryKeysHost';
import { FactoryWorkItemActions } from '../keys/workItemActions';
import type { OpenLibraryTab } from '../library/LibraryPage';
import type { PageDetail } from '../library/pages';
import { requestTodoStart } from '../start/todoStart';
import { askCoordinator } from '../coordinator/askCoordinator';
import type { WorkItemSuggestion } from '../../../../shared/factory-contract';
import { agent, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, inWorkItemsTab, type InboxSnapshot, type InboxWorkItem } from './inboxModel';
import type { CloseCheck } from './workItemLifecycle';
import { TodoPage, type TodoPageProps } from './TodoPage';
import { WorkspaceViewShownContext } from '../workspace/workspaceViewContext';
import type { InboxLoad } from './useFactoryInbox';
import { WorkItemLifecycleHost } from './WorkItemLifecycleHost';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
vi.mock('../start/todoStart', () => ({ requestTodoStart: vi.fn() }));
vi.mock('../coordinator/askCoordinator', () => ({ askCoordinator: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { stop: vi.fn(), stopNow: vi.fn() },
}));

/* The window's event stream, as an EventSource the test sends frames on. */
class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
}

/* Sends one `factory-event` frame on every open stream. */
async function frame(kind: string, seq: number, workItemId: string) {
  await act(async () => {
    for (const stream of Stream.instances) stream.dispatchEvent(new MessageEvent('factory-event', {
      data: JSON.stringify({ kind, seq, work_item_id: workItemId, project_id: 'p1', data: { comment_id: 'c' + seq } }),
    }));
  });
}

const ID = workItemUuid(21);
const TITLE = 'Check the flaky login test';
/* Tuesday, Dec 1, three days before NOW. */
const TUESDAY = '2026-12-01T10:00:00Z';
const retry = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function todoItem(fields: Partial<InboxWorkItem> = {}): InboxWorkItem {
  return workItem(21, {
    item_type: 'todo', state: 'draft', title: TITLE, flow_step: 'start_work', agent_step: null, work_kind: null,
    priority: 2, due: '2026-12-08', created_at: TUESDAY, ...fields,
  });
}

function originPage(fields: Partial<PageDetail> = {}): PageDetail {
  return {
    page_id: 'pg1', project_id: 'p1', project_name: 'general', kind: 'findings', title: 'Login flake',
    path: 'findings/2026-12-01-login-flake-pg1.md', work_item_id: null, work_item_title: null,
    writer_session_id: null, writer_flow_agent: null, read_at: null, asked: null, head_version: 1,
    updated_at: TUESDAY, trashed_at: null, file_missing: false, version: 1, body_markdown: 'Login fails.', file_state: 'ok',
    ...fields,
  };
}

/* The sidecar's comment, Done, Drop and page routes for the to-do. */
interface Sidecar {
  comments: WorkItemComment[];
  /* A status the comment list read fails with, or 0. */
  readStatus: number;
  /* A status adding a comment fails with, or 0. */
  addStatus: number;
  pages: PageDetail[];
  posts: { path: string; body: unknown }[];
  /* Holds the next comments read, which answers the comments it found when it
     arrived, until the promise settles. */
  readGate: Promise<void> | null;
  /* Holds each comment add until the promise settles. */
  addGate: Promise<void> | null;
}

/* The store's cursor the sidecar's /factory/state answers, which the comments'
   stream joins from. */
const CURSOR = { epoch: 1, as_of_seq: 45 };

function sidecar(fields: Partial<Sidecar> = {}): Sidecar {
  const state: Sidecar = { comments: [], readStatus: 0, addStatus: 0, pages: [], posts: [], readGate: null, addGate: null, ...fields };
  vi.mocked(authFetch).mockImplementation(async (url, init = {}) => {
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, '');
    const body: unknown = init.body === undefined ? undefined : JSON.parse(String(init.body));
    if (init.method === 'POST') state.posts.push({ path, body });
    if (path === '/factory/state') return json(CURSOR);
    if (path === `/factory/work-items/${ID}/comments`) {
      if (init.method === 'POST') {
        await state.addGate;
        if (state.addStatus) return json({ detail: 'unavailable' }, state.addStatus);
        const comment: WorkItemComment = {
          id: 'c' + (state.comments.length + 1), work_item_id: ID, body: (body as { body: string }).body, created_at: new Date().toISOString(),
        };
        state.comments.push(comment);
        return json(comment, 201);
      }
      const found = [...state.comments];
      const gate = state.readGate;
      state.readGate = null;
      await gate;
      return state.readStatus ? json({ detail: 'unavailable' }, state.readStatus) : json({ comments: found });
    }
    const move = path.match(/^\/factory\/work-items\/[^/]+\/(done|drop)$/);
    if (move) {
      const check: CloseCheck = {
        kind: 'transition', closed: move[1] === 'done', dropped: move[1] === 'drop', needs_confirm: false, results: [{ ...todoItem(), dropped_from: null }],
        open_asks: [], running_agents: [], uncommitted_files: [], unpushed_branches: [], unavailable: [],
        confirmation_token: null, undo_token: 'group-1', undo_until: new Date(Date.now() + 15_000).toISOString(),
      };
      return json(check);
    }
    if (path === '/factory/work-items/bulk/undo') return json({ results: [todoItem()] });
    const page = path.match(/^\/factory\/library\/pages\/([^/]+)$/);
    const found = page && state.pages.find(row => row.page_id === decodeURIComponent(page[1]));
    return found ? json(found) : json({ detail: 'not_found' }, 404);
  });
  return state;
}

interface PageProps {
  state: InboxSnapshot | null;
  load?: Partial<InboxLoad>;
  onOpenPage?: OpenLibraryTab;
  onOpenAgent?: TodoPageProps['onOpenAgent'];
}

/* The to-do's page as Factory draws it: its key view, the page's keys and the lifecycle host that runs its actions. */
function Page({ state, load = {}, onOpenPage, onOpenAgent }: PageProps) {
  const latest = state ? buildEntries(state) : [];
  const inboxLoad: InboxLoad = { snapshot: state, loading: false, failed: false, stale: false, live: true, syncedAt: null, retry, ...load };
  return <ToastProvider><FactoryWorkItemActions>
    <div data-factory-key-view="">
      <TodoPage entry={latest.find(entry => entry.item.id === ID)} load={inboxLoad} projectName={id => id === 'p1' ? 'general' : undefined}
        onOpenPage={onOpenPage} onOpenAgent={onOpenAgent} navigationActive visible connected />
    </div>
    <FactoryKeysHost pageVisible inbox={{ view: { kind: 'item', id: ID }, latest, load: { snapshot: state } }} />
    <WorkItemLifecycleHost storeKey="account-a" inbox={{ latest, applyUpdates: vi.fn(), moveItems: vi.fn(), clearMoves: vi.fn(), load: inboxLoad }} showPending={false} />
  </FactoryWorkItemActions></ToastProvider>;
}

const withTodo = (fields: Partial<InboxWorkItem> = {}, parts: Partial<InboxSnapshot> = {}) =>
  snapshot({ work_items: [todoItem(fields)], ...parts });
const page = () => screen.getByRole('article', { name: TITLE });
/* The Close or Drop dialog, found by its own title: every toast is a dialog too. */
const lifecycleDialog = () => screen.queryByRole('dialog', { name: /^(Close .+|Drop .+|Discard local changes)\?$/ });
const comments = () => screen.getByRole('group', { name: 'Comments' });
const commentField = () => within(comments()).getByRole('textbox', { name: 'Add a comment' });

beforeEach(() => {
  localStorage.clear();
  Stream.instances = [];
  vi.stubGlobal('EventSource', Stream);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("a to-do's page", () => {
  it('shows the title, the Priority and Due pills, the meta line and a note only the user edits, and names E and S in the action tips', async () => {
    sidecar({ pages: [originPage({ page_id: 'note1', kind: 'note', title: TITLE, path: 'notes/check-the-flaky-login-test-note1.md' })] });
    render(<Page state={withTodo({ notes_page_id: 'note1' })} />);
    expect(within(page()).getByRole('heading', { name: TITLE })).toBeVisible();
    expect(within(page()).getByRole('button', { name: 'Priority: High' })).toBeVisible();
    expect(within(page()).getByRole('button', { name: 'Due Tue' })).toBeVisible();
    const meta = within(page()).getByText('To-do · general · added Tue, Dec 1');
    expect(meta).toBeVisible();
    expect(meta.getAttribute('title')).toMatch(/^Tuesday, December 1, 2026(?:,| at) 10:00\sAM$/);
    expect(within(page()).getByText(/^A to-do runs no agents\. Start work opens the Start box/)).toBeVisible();
    expect(within(page()).queryByRole('button', { name: /Remind/ })).toBeNull();
    expect(await within(page()).findByText('You keep it up to date ·')).toBeVisible();
    expect(within(page()).queryByText(/the agents keep it/)).toBeNull();

    await userEvent.hover(within(page()).getByRole('button', { name: 'Mark done' }));
    expect((await screen.findByText('E', { selector: 'kbd' })).parentElement).toHaveTextContent(/^Mark doneE$/);
    await userEvent.hover(within(page()).getByRole('button', { name: 'Start work' }));
    expect((await screen.findByText('S', { selector: 'kbd' })).parentElement).toHaveTextContent(/^Start workS$/);
  });

  /* The Inbox moves `fileRead` after a read that follows a change with no
     event, such as an edit of the note's file outside Cowork (useFactoryAsks).
     No agent appends to a to-do's note: the sidecar refuses the append. */
  it("reads its note again when the Inbox reports a Library change, so an edit of the note's file outside Cowork shows with no reload", async () => {
    const note = originPage({ page_id: 'note1', kind: 'note', title: TITLE, path: 'notes/check-the-flaky-login-test-note1.md' });
    const state = sidecar({ pages: [note] });
    const todo = withTodo({ notes_page_id: 'note1' });
    const noteReads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/factory/library/pages/note1')).length;
    const view = render(<Page state={todo} load={{ fileRead: 1 }} />);
    expect(await within(page()).findByText('Login fails.')).toBeVisible();
    expect(noteReads()).toBe(1);

    state.pages = [{ ...note, head_version: 2, version: 2, body_markdown: 'Login fails.\n\nIt fails on the second sign-in.' }];
    view.rerender(<Page state={todo} load={{ fileRead: 1 }} />);
    expect(noteReads()).toBe(1);
    view.rerender(<Page state={todo} load={{ fileRead: 2 }} />);
    expect(await within(page()).findByText(/It fails on the second sign-in\.$/)).toBeVisible();
    expect(noteReads()).toBe(2);
  });

  it("reads nothing of its note while a kept view hides it, and once when it shows again", async () => {
    const note = originPage({ page_id: 'note1', kind: 'note', title: TITLE, path: 'notes/check-the-flaky-login-test-note1.md' });
    const state = sidecar({ pages: [note] });
    const todo = withTodo({ notes_page_id: 'note1' });
    const noteReads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/factory/library/pages/note1')).length;
    const shown = (fileRead: number, visible: boolean) => <WorkspaceViewShownContext.Provider value={visible}>
      <Page state={todo} load={{ fileRead }} />
    </WorkspaceViewShownContext.Provider>;
    const view = render(shown(1, true));
    expect(await within(page()).findByText('Login fails.')).toBeVisible();
    expect(noteReads()).toBe(1);

    state.pages = [{ ...note, head_version: 2, version: 2, body_markdown: 'Login fails.\n\nIt fails on the second sign-in.' }];
    view.rerender(shown(1, false));
    view.rerender(shown(2, false));
    view.rerender(shown(3, false));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(noteReads()).toBe(1);
    view.rerender(shown(3, true));
    expect(await within(page()).findByText(/It fails on the second sign-in\.$/)).toBeVisible();
    expect(noteReads()).toBe(2);
  });

  /* The to-do's page reads its note on the count a work item's page reads
     its description on (workItemFileRead), which moves with each
     `report.written` that names the note's page (libraryWrites). The sidecar
     refuses an agent's append to a to-do, so no such event names a to-do's
     note today: this pins only that the to-do follows the shared count. */
  it("reads its note again for a version saved to its note, and not for another work item's", async () => {
    const note = originPage({ page_id: 'note1', kind: 'note', title: TITLE, path: 'notes/check-the-flaky-login-test-note1.md' });
    const state = sidecar({ pages: [note] });
    const todo = withTodo({ notes_page_id: 'note1' });
    const noteReads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/factory/library/pages/note1')).length;
    const other = workItemUuid(22);
    const writes = (items: [string, number][], pages: [string, number][]) => ({ workItems: new Map(items), pages: new Map(pages) });
    const view = render(<Page state={todo} load={{ fileRead: 1, libraryWrites: writes([], []) }} />);
    expect(await within(page()).findByText('Login fails.')).toBeVisible();
    expect(noteReads()).toBe(1);

    /* A version saved to another work item's note, then one saved to this note. */
    state.pages = [{ ...note, head_version: 2, version: 2, body_markdown: 'Login fails.\n\nIt fails on the second sign-in.' }];
    view.rerender(<Page state={todo} load={{ fileRead: 1, libraryWrites: writes([[other, 1]], [['note2', 1]]) }} />);
    await act(async () => {});
    expect(noteReads()).toBe(1);
    view.rerender(<Page state={todo} load={{ fileRead: 1, libraryWrites: writes([[other, 1]], [['note2', 1], ['note1', 1]]) }} />);
    expect(await within(page()).findByText(/It fails on the second sign-in\.$/)).toBeVisible();
    expect(noteReads()).toBe(2);
  });

  it("opens the month calendar from its Due pill, as the work item page's Due does, and saves a pick at once", async () => {
    sidecar();
    render(<Page state={withTodo()} />);
    const due = within(page()).getByRole('button', { name: 'Due Tue' });
    await userEvent.click(due);
    const calendar = await screen.findByRole('dialog', { name: 'Due date' });
    expect(within(calendar).getByRole('grid')).toHaveAccessibleName('December 2026');
    expect(due).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(within(calendar).getByRole('button', { name: 'No due date' }));
    const patch = vi.mocked(authFetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(new URL(String(patch?.[0])).pathname).toBe(`/api/v1/factory/work-items/${ID}`);
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ due: null });
  });

  it('holds Drop and no Close under More, drops the to-do with no dialog, and Undo brings it back', async () => {
    const state = sidecar();
    render(<Page state={withTodo()} />);
    await userEvent.click(within(page()).getByRole('button', { name: 'More actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Drop']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Drop' }));
    expect(await screen.findByText('Dropped: ' + TITLE)).toBeVisible();
    expect(lifecycleDialog()).toBeNull();
    expect(state.posts.map(post => post.path)).toEqual([`/factory/work-items/${ID}/drop`]);
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await vi.waitFor(() => expect(state.posts).toHaveLength(2));
    expect(state.posts[1]).toEqual({ path: '/factory/work-items/bulk/undo', body: { undo_token: 'group-1' } });
  });

  it('marks the to-do done with no dialog, after which it leaves Open and its page says how it ended', async () => {
    const state = sidecar();
    const view = render(<Page state={withTodo()} />);
    expect(inWorkItemsTab(buildEntries(withTodo())[0], 'open')).toBe(true);
    await userEvent.click(within(page()).getByRole('button', { name: 'Mark done' }));
    expect(await screen.findByText('Marked done: ' + TITLE)).toBeVisible();
    expect(lifecycleDialog()).toBeNull();
    expect(state.posts.map(post => post.path)).toEqual([`/factory/work-items/${ID}/done`]);
    expect(retry).toHaveBeenCalled();

    const done = withTodo({ state: 'done', closed_reason: 'done' });
    view.rerender(<Page state={done} />);
    expect(inWorkItemsTab(buildEntries(done)[0], 'open')).toBe(false);
    expect(within(page()).getByText('Done · marked done')).toBeVisible();
    for (const name of ['Mark done', 'Start work', 'More actions']) expect(within(page()).queryByRole('button', { name })).toBeNull();
    /* Start work is a Draft's action, so a done to-do's page leaves out the line that explains it. */
    expect(within(page()).queryByText(/^A to-do runs no agents/)).toBeNull();
  });

  it('opens the Start box on the to-do from Start work', async () => {
    sidecar();
    render(<Page state={withTodo()} />);
    await userEvent.click(within(page()).getByRole('button', { name: 'Start work' }));
    expect(requestTodoStart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: ID, title: TITLE }));
    expect(authFetch).not.toHaveBeenCalledWith(expect.stringMatching(/\/(done|drop)$/), expect.anything());
  });

  /* WorkItemLifecycleHost's Mark done and Drop wait for the live stream, so
     the page draws them disabled and says what they wait for. */
  it('disables Mark done and Drop while the stream is down, says why, and sends nothing on a click, E or X', async () => {
    const state = sidecar();
    const view = render(<Page state={withTodo()} load={{ live: false }} />);
    const markDone = within(page()).getByRole('button', { name: 'Mark done' });
    expect(markDone).toHaveAttribute('aria-disabled', 'true');
    await userEvent.hover(markDone);
    expect(await screen.findByText('Mark done waits until Cowork reconnects.')).toBeVisible();
    await userEvent.click(markDone);
    await userEvent.click(within(page()).getByRole('button', { name: 'More actions' }));
    const drop = within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Drop' });
    expect(drop).toHaveAttribute('aria-disabled', 'true');
    expect(drop).toHaveAttribute('title', 'Drop waits until Cowork reconnects.');
    await userEvent.click(drop);
    await userEvent.keyboard('{Escape}');
    const heading = within(page()).getByRole('heading', { name: TITLE });
    fireEvent.keyDown(heading, { key: 'e' });
    fireEvent.keyDown(heading, { key: 'x' });
    await act(async () => {});
    expect(state.posts).toEqual([]);
    expect(lifecycleDialog()).toBeNull();
    /* Once the stream is live again, Mark done runs. */
    view.rerender(<Page state={withTodo()} />);
    expect(markDone).not.toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(markDone);
    expect(await screen.findByText('Marked done: ' + TITLE)).toBeVisible();
    expect(state.posts.map(post => post.path)).toEqual([`/factory/work-items/${ID}/done`]);
  });

  it("runs Mark done on E and Start work on S through the page's keys, and leaves them to the comment field", async () => {
    const state = sidecar();
    render(<Page state={withTodo()} />);
    commentField().focus();
    fireEvent.keyDown(commentField(), { key: 's' });
    fireEvent.keyDown(commentField(), { key: 'e' });
    expect(requestTodoStart).not.toHaveBeenCalled();
    commentField().blur();
    const heading = within(page()).getByRole('heading', { name: TITLE });
    expect(fireEvent.keyDown(heading, { key: 's' })).toBe(false);
    expect(requestTodoStart).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: ID }));
    expect(fireEvent.keyDown(heading, { key: 'e' })).toBe(false);
    expect(await screen.findByText('Marked done: ' + TITLE)).toBeVisible();
    expect(state.posts.map(post => post.path)).toEqual([`/factory/work-items/${ID}/done`]);
  });

  it('lists the comments oldest first with their times and count, and adds one with Enter', async () => {
    const state = sidecar({ comments: [
      { id: 'c1', work_item_id: ID, body: 'Seen twice on CI.', created_at: TUESDAY },
      { id: 'c2', work_item_id: ID, body: 'Fails on Linux only.', created_at: '2026-12-04T11:30:00Z' },
    ] });
    render(<Page state={withTodo()} />);
    await within(comments()).findByText('Seen twice on CI.');
    /* A time may hold a narrow space before AM, so the words compare with their spaces made plain. */
    expect(within(comments()).getAllByRole('listitem').map(item => item.textContent?.replace(/\s+/g, ' ')))
      .toEqual(['Seen twice on CI.Tue, Dec 1', 'Fails on Linux only.today, 11:30 AM']);
    expect(Array.from(comments().querySelectorAll('time'), time => time.getAttribute('title'))).toEqual([
      expect.stringMatching(/^Tuesday, December 1, 2026(?:,| at) 10:00\sAM$/), expect.stringMatching(/^Friday, December 4, 2026(?:,| at) 11:30\sAM$/),
    ]);
    expect(within(comments()).getByRole('heading')).toHaveTextContent(/^Comments\s*2$/);

    /* Enter in an empty field, or one holding only spaces, adds nothing. */
    await userEvent.type(commentField(), '   {Enter}');
    expect(state.posts).toEqual([]);
    await userEvent.clear(commentField());
    await userEvent.type(commentField(), '  Retry with --runInBand  {Enter}');
    expect(await within(comments()).findByText('Retry with --runInBand')).toBeVisible();
    expect(commentField()).toHaveValue('');
    await userEvent.type(commentField(), 'Pinned the seed.{Enter}');
    expect(await within(comments()).findByText('Pinned the seed.')).toBeVisible();
    expect(within(comments()).getAllByRole('listitem').at(-1)).toHaveTextContent('Pinned the seed.today, 12:00 PM');
    expect(within(comments()).getByRole('heading')).toHaveTextContent(/^Comments\s*4$/);
    expect(state.posts.map(post => post.body)).toEqual([{ body: 'Retry with --runInBand' }, { body: 'Pinned the seed.' }]);
  });

  it('counts no comments as Comments 0, and adds one comment for a double Enter', async () => {
    const state = sidecar();
    let release = () => {};
    state.addGate = new Promise(resolve => { release = resolve; });
    render(<Page state={withTodo()} />);
    expect(await within(comments()).findByRole('heading', { name: 'Comments 0' })).toBeVisible();
    await userEvent.type(commentField(), 'Pinned the seed.');
    await userEvent.keyboard('{Enter}{Enter}');
    await act(async () => release());
    expect(await within(comments()).findByText('Pinned the seed.')).toBeVisible();
    expect(state.posts).toEqual([{ path: `/factory/work-items/${ID}/comments`, body: { body: 'Pinned the seed.' } }]);
    expect(within(comments()).getByRole('heading')).toHaveTextContent(/^Comments 1$/);
  });

  it('keeps a new comment when a comments read sent before the add lands after it', async () => {
    const state = sidecar({ comments: [{ id: 'c1', work_item_id: ID, body: 'Seen twice on CI.', created_at: TUESDAY }] });
    render(<Page state={withTodo()} />);
    await within(comments()).findByText('Seen twice on CI.');
    await act(async () => {});
    let release = () => {};
    state.readGate = new Promise(resolve => { release = resolve; });
    await frame('work_item.comment_added', 46, ID);
    await userEvent.type(commentField(), 'Pinned the seed.{Enter}');
    expect(await within(comments()).findByText('Pinned the seed.')).toBeVisible();
    await act(async () => release());
    await act(async () => {});
    expect(within(comments()).getByText('Pinned the seed.')).toBeVisible();
    expect(within(comments()).getAllByRole('listitem')).toHaveLength(2);
  });

  it('keeps the text and says so when adding a comment fails, and adds it on the next try', async () => {
    const state = sidecar({ addStatus: 503 });
    render(<Page state={withTodo()} />);
    await userEvent.type(commentField(), 'Lost on the way{Enter}');
    expect(await within(comments()).findByRole('alert')).toHaveTextContent('Couldn’t add the comment. Your text is still here.');
    expect(commentField()).toHaveValue('Lost on the way');
    expect(commentField()).toHaveAttribute('aria-invalid', 'true');
    state.addStatus = 0;
    await userEvent.type(commentField(), '{Enter}');
    expect(await within(comments()).findByText('Lost on the way')).toBeVisible();
    expect(within(comments()).queryByRole('alert')).toBeNull();
    expect(commentField()).toHaveValue('');
  });

  it('says when the comments fail to load, and Retry reads them again', async () => {
    const state = sidecar({ readStatus: 503, comments: [{ id: 'c1', work_item_id: ID, body: 'Seen twice on CI.', created_at: TUESDAY }] });
    render(<Page state={withTodo()} />);
    expect(await within(comments()).findByRole('alert')).toHaveTextContent('Couldn’t load the comments.');
    state.readStatus = 0;
    await userEvent.click(within(comments()).getByRole('button', { name: 'Retry' }));
    expect(await within(comments()).findByText('Seen twice on CI.')).toBeVisible();
    expect(within(comments()).queryByRole('alert')).toBeNull();
  });

  it('follows the stream from the store’s cursor, and reads the comments again when one is added to this to-do or the store changes', async () => {
    const state = sidecar({ comments: [{ id: 'c1', work_item_id: ID, body: 'Seen twice on CI.', created_at: TUESDAY }] });
    const view = render(<Page state={withTodo()} />);
    await within(comments()).findByText('Seen twice on CI.');
    const reads = () => vi.mocked(authFetch).mock.calls.filter(([url, init]) =>
      String(url).endsWith(`/work-items/${ID}/comments`) && init?.method !== 'POST').length;
    await act(async () => {});
    /* The stream joins at /factory/state's cursor, not the Inbox snapshot's 1:40. */
    expect(Stream.instances).toHaveLength(1);
    expect(Stream.instances[0].url).toContain('after=' + encodeURIComponent('1:45'));
    const joined = reads();

    /* A new Inbox snapshot, a comment on another to-do, or another kind of frame leaves the list as it is. */
    view.rerender(<Page state={withTodo({}, { as_of_seq: 41 })} />);
    await frame('work_item.comment_added', 46, workItemUuid(22));
    await frame('work_item.changed', 47, ID);
    expect(reads()).toBe(joined);

    state.comments.push({ id: 'c2', work_item_id: ID, body: 'Added in another window.', created_at: TUESDAY });
    await frame('work_item.comment_added', 48, ID);
    expect(await within(comments()).findByText('Added in another window.')).toBeVisible();
    expect(reads()).toBe(joined + 1);

    await act(async () => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
    expect(reads()).toBe(joined + 2);
  });

  it('says so when the Inbox fails to load, and Retry recovers the to-do', async () => {
    sidecar();
    function Recovering() {
      const [state, setState] = useState<InboxSnapshot | null>(null);
      return <Page state={state} load={{ failed: state === null, retry: () => setState(withTodo()) }} />;
    }
    render(<Recovering />);
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load this to-do.');
    /* The line and Retry sit in a card, as ST-Pages draws a page's load error. */
    expect(screen.getByRole('alert').parentElement).toHaveClass('factory-todo__failed-card');
    expect(screen.getByRole('alert').parentElement).toContainElement(screen.getByRole('button', { name: 'Retry' }));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('article', { name: TITLE })).toBeVisible();
    expect(screen.queryByText('Couldn’t load this to-do.')).toBeNull();
  });

  it('holds one Retry and one Back in the card of a failed load, and Back goes back', async () => {
    sidecar();
    const back = vi.fn();
    render(<TodoPage entry={undefined} onBack={back}
      load={{ snapshot: null, stale: false, failed: true, live: false, loading: false, syncedAt: null, retry } as InboxLoad} />);
    const card = screen.getByRole('alert').parentElement!;
    expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['Retry', 'Back']);
    expect(screen.getAllByRole('button')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(back).toHaveBeenCalledOnce();
  });

  it('waits for a to-do the Inbox has yet to read, as after Capture opens it', () => {
    sidecar();
    const view = render(<Page state={snapshot({ work_items: [] })} />);
    expect(screen.getByText('Loading the Inbox…')).toBeVisible();
    expect(screen.queryByText('This to-do isn’t in the Inbox.')).toBeNull();
    view.rerender(<Page state={withTodo({}, { as_of_seq: 41 })} />);
    expect(screen.getByRole('article', { name: TITLE })).toBeVisible();
  });

  it('says the to-do is missing once a newer snapshot still leaves it out', () => {
    sidecar();
    const view = render(<Page state={snapshot({ work_items: [] })} />);
    view.rerender(<Page state={snapshot({ work_items: [], as_of_seq: 41 })} />);
    expect(screen.getByText('This to-do isn’t in the Inbox.')).toBeVisible();
    expect(screen.queryByText('Loading the Inbox…')).toBeNull();
  });

  /* A newer read that left the dropped items out can't say the to-do is gone,
     so the page waits for the read with them, which says so. */
  it('waits on a newer read that left the dropped items out, and says the to-do is missing once one with them lacks it', () => {
    sidecar();
    const view = render(<Page state={snapshot({ work_items: [] })} />);
    view.rerender(<Page state={{ ...snapshot({ work_items: [], as_of_seq: 41 }), left_out: ['dropped'] }} />);
    expect(screen.getByText('Loading the Inbox…')).toBeVisible();
    expect(screen.queryByText('This to-do isn’t in the Inbox.')).toBeNull();
    view.rerender(<Page state={snapshot({ work_items: [], as_of_seq: 42 })} />);
    expect(screen.getByText('This to-do isn’t in the Inbox.')).toBeVisible();
  });

  it('keeps the to-do it last loaded under the Reconnecting line while the connection is lost', async () => {
    sidecar();
    const view = render(<Page state={withTodo()} load={{ stale: true, live: false, syncedAt: Date.parse('2026-12-04T11:41:00Z') }} />);
    expect(screen.getByText('Reconnecting… as of 11:41 AM')).toBeVisible();
    expect(within(page()).getByRole('heading', { name: TITLE })).toBeVisible();
    expect(within(page()).getByText('To-do · general · added Tue, Dec 1')).toBeVisible();
    view.rerender(<Page state={withTodo()} load={{ stale: true, live: false, syncedAt: null }} />);
    expect(screen.getByText('Reconnecting… showing the to-do as last loaded')).toBeVisible();
    view.rerender(<Page state={withTodo()} />);
    expect(screen.queryByText(/^Reconnecting/)).toBeNull();
  });
});

describe("a to-do's suggestion from the project's coordinator", () => {
  const ops: WorkItemSuggestion = {
    work_kind: 'ops', model: null, depth: 'lean', reason: 'One key to rotate and one CI secret to update.',
    coordinator_name: 'coord-auth', stored_at: '2026-12-04T11:00:00Z',
  };
  const block = () => page().querySelector('.factory-todo__suggestion');

  it('names the suggested picks under the title, with the reason under them, and says Start work puts them in place', () => {
    sidecar();
    render(<Page state={withTodo({ suggestion: ops })} />);
    expect(block()).toHaveTextContent(/^Suggested by Coordinator: Ops · LeanOne key to rotate and one CI secret to update\.$/);
    expect(within(page()).getByText('Ops · Lean')).toHaveClass('factory-todo__suggested-picks');
    /* Under the title, over the Priority and Due row. */
    const heading = within(page()).getByRole('heading', { name: TITLE });
    expect(heading.compareDocumentPosition(block()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block()!.compareDocumentPosition(within(page()).getByRole('button', { name: 'Priority: High' }))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(page()).getByText('A to-do runs no agents. Start work opens the Start box with this note filled in and '
      + 'Coordinator’s suggested picks in place.')).toBeVisible();
  });

  it.each([
    ['a model and a depth', { work_kind: null, model: 'claude-opus-5-5', depth: 'thorough' as const }, 'Opus 5.5 · Thorough'],
    ['a kind alone', { work_kind: 'small_fix' as const, model: null, depth: null }, 'Small fix'],
  ])('names only the picks it suggested: %s', (_label, picks, words) => {
    sidecar();
    render(<Page state={withTodo({ suggestion: { ...ops, ...picks } })} />);
    expect(within(page()).getByText(words)).toHaveClass('factory-todo__suggested-picks');
  });

  it('shows no suggestion and the old line for a to-do with none', () => {
    sidecar();
    render(<Page state={withTodo({ suggestion: null })} />);
    expect(block()).toBeNull();
    expect(within(page()).getByText('A to-do runs no agents. Start work opens the Start box with this note filled in, '
      + 'and you pick its kind of work there.')).toBeVisible();
  });

  it('types nothing into the coordinator when the page opens, reads again or opens again', async () => {
    sidecar();
    const view = render(<Page state={withTodo({ suggestion: null })} />);
    view.rerender(<Page state={withTodo({ suggestion: ops }, { as_of_seq: 41 })} />);
    view.unmount();
    render(<Page state={withTodo({ suggestion: ops }, { as_of_seq: 42 })} />);
    await act(async () => { await Promise.resolve(); });
    expect(askCoordinator).not.toHaveBeenCalled();
    expect(vi.mocked(authFetch).mock.calls.map(([url]) => String(url))).not.toContainEqual(expect.stringMatching(/send-records|model-menu/));
  });
});

describe("a to-do's source line", () => {
  const source = () => within(page()).getByText(/^Captured /);

  it('says Captured with C for a to-do with no origin', () => {
    sidecar();
    render(<Page state={withTodo()} />);
    expect(source()).toHaveTextContent('Captured with C, Tue, Dec 1');
    expect(source().getAttribute('title')).toMatch(/^Tuesday, December 1, 2026(?:,| at) 10:00\sAM$/);
  });

  it('names the Library page and line a to-do came from, and opens the page at that line', async () => {
    sidecar({ pages: [originPage()] });
    const onOpenPage = vi.fn();
    const view = render(<Page state={withTodo({ origin: { page_id: 'pg1', session_id: null, url: null, line: 42 } })} onOpenPage={onOpenPage} />);
    expect(source()).toHaveTextContent('Captured from a Library page, line 42, Tue, Dec 1');
    await userEvent.click(await within(page()).findByRole('button', { name: 'Login flake' }));
    expect(source()).toHaveTextContent('Captured from Login flake, line 42, Tue, Dec 1');
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'pg1', title: 'Login flake', projectId: 'p1', line: 42 }, false,
      expect.objectContaining({ page_id: 'pg1' }));
    view.rerender(<Page state={withTodo({ origin: { page_id: 'pg1', session_id: null, url: null, line: null } })} onOpenPage={onOpenPage} />);
    expect(source()).toHaveTextContent('Captured from Login flake, Tue, Dec 1');
  });

  it("names the agent whose chat a to-do came from, and opens the agent's tab", async () => {
    sidecar();
    const onOpenAgent = vi.fn();
    render(<Page onOpenAgent={onOpenAgent} state={withTodo({ origin: { page_id: null, session_id: 'build-9', url: null, line: null } },
      { sessions: [agent('build-9', null, { name: 'build-9', flow_agent: 'build' })] })} />);
    expect(source()).toHaveTextContent('Captured from Build’s chat, Tue, Dec 1');
    await userEvent.click(within(source()).getByRole('button', { name: 'Build' }));
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('build-9', { terminal: false, otherPane: false });
  });

  it("names an agent no longer in the Inbox without a link", () => {
    sidecar();
    render(<Page state={withTodo({ origin: { page_id: null, session_id: 'gone-1', url: null, line: null } })} />);
    expect(source()).toHaveTextContent('Captured from an agent’s chat, Tue, Dec 1');
    expect(within(source()).queryByRole('button')).toBeNull();
  });

  it('says Added by Coordinator for a to-do the coordinator added, with no link', () => {
    sidecar();
    render(<Page state={withTodo({ origin: { page_id: null, session_id: 'coord-1', url: null, line: null, added_by: 'coordinator' as const } })} />);
    const line = within(page()).getByText(/^Added by /);
    expect(line).toHaveTextContent('Added by Coordinator, Tue, Dec 1');
    expect(within(line).queryByRole('button')).toBeNull();
    expect(within(page()).queryByText(/^Captured /)).toBeNull();
  });

  it('names the ticket the coordinator gave as the to-do\'s source, linked to it', () => {
    sidecar();
    render(<Page state={withTodo({
      origin: { page_id: null, session_id: 'coord-1', url: null, line: null, added_by: 'coordinator' as const },
      sources: [{ provider: 'linear', ref: 'ENG-5784', url: 'https://linear.app/mindsdb/issue/ENG-5784' }],
    })} />);
    const line = within(page()).getByText(/^Added by /);
    expect(line).toHaveTextContent('Added by Coordinator from ENG-5784, Tue, Dec 1');
    expect(within(line).getByRole('link', { name: 'ENG-5784' })).toHaveAttribute('href', 'https://linear.app/mindsdb/issue/ENG-5784');
  });

  it("names a web address by its host, linked to the address", () => {
    sidecar();
    render(<Page state={withTodo({ origin: { page_id: null, session_id: null, url: 'https://github.com/o/r/issues/7', line: null } })} />);
    expect(source()).toHaveTextContent('Captured from github.com, Tue, Dec 1');
    expect(within(source()).getByRole('link', { name: 'github.com' })).toHaveAttribute('href', 'https://github.com/o/r/issues/7');
  });
});
