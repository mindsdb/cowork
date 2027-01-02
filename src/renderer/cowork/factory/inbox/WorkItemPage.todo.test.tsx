/* A to-do on the work item page: its properties, More menu, card's source
   line and comments. The card and its Start are PreparedStartCard.test.tsx's. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACTORY_WORK_ITEMS_PATH, type WorkItemComment } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { badgeVariants } from '../../components/ui/Badge';
import { ToastProvider } from '../../components/ui/Toast';
import { askCoordinator } from '../coordinator/askCoordinator';
import { FactoryKeysHost } from '../keys/FactoryKeysHost';
import { FactoryWorkItemActions } from '../keys/workItemActions';
import type { PageDetail } from '../library/pages';
import { agent, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, inWorkItemsTab, type InboxSnapshot, type InboxWorkItem } from './inboxModel';
import { TodoSource } from './TodoSource';
import type { InboxLoad } from './useFactoryInbox';
import { WorkItemLifecycleHost } from './WorkItemLifecycleHost';
import { WorkItemPage } from './WorkItemPage';
import type { CloseCheck } from './workItemLifecycle';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
vi.mock('../coordinator/askCoordinator', () => ({ askCoordinator: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { stop: vi.fn(), stopNow: vi.fn() },
}));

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
  /* Holds each comment add until the promise settles. */
  addGate: Promise<void> | null;
}

function sidecar(fields: Partial<Sidecar> = {}): Sidecar {
  const state: Sidecar = { comments: [], readStatus: 0, addStatus: 0, pages: [], posts: [], addGate: null, ...fields };
  vi.mocked(authFetch).mockImplementation(async (url, init = {}) => {
    const { pathname, searchParams } = new URL(String(url));
    const path = pathname.replace(/^\/api\/v1/, '');
    const body: unknown = init.body === undefined ? undefined : JSON.parse(String(init.body));
    if (init.method === 'POST') state.posts.push({ path, body });
    if (path === `/factory/work-items/${ID}/events`) {
      return json({ items: [], as_of_seq: 40, epoch: Number(searchParams.get('epoch')), more: false });
    }
    if (path.endsWith('/tray/sends')) return json({ sends: [] });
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
      return state.readStatus ? json({ detail: 'unavailable' }, state.readStatus) : json({ comments: [...state.comments] });
    }
    const move = path.match(/^\/factory\/work-items\/[^/]+\/(done|drop)$/);
    if (move) {
      const check: CloseCheck = {
        kind: 'transition', closed: move[1] === 'done', dropped: move[1] === 'drop', needs_confirm: false, results: [{ ...todoItem(), dropped_from: null }],
        open_asks: [], running_agents: [], uncommitted_files: [], session_files: [], unpushed_branches: [], missing_checkouts: [], unavailable: [],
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

/* The to-do's page as Factory draws it: its key view, the page's keys and the lifecycle host that runs its actions. */
function Page({ state, load = {}, justAdded }: { state: InboxSnapshot | null; load?: Partial<InboxLoad>; justAdded?: boolean }) {
  const latest = state ? buildEntries(state) : [];
  const inboxLoad: InboxLoad = { snapshot: state, loading: false, failed: false, stale: false, live: true, syncedAt: null, retry, ...load };
  return <ToastProvider><FactoryWorkItemActions>
    <div data-factory-key-view="">
      <WorkItemPage entry={latest.find(entry => entry.item.id === ID)} load={inboxLoad} titleOf={() => undefined} models={undefined}
        justAdded={justAdded} navigationActive visible connected />
    </div>
    <FactoryKeysHost pageVisible inbox={{ view: { kind: 'item', id: ID }, latest, load: { snapshot: state } }} />
    <WorkItemLifecycleHost storeKey="account-a" inbox={{ latest, applyUpdates: vi.fn(), moveItems: vi.fn(), clearMoves: vi.fn(), load: inboxLoad }} showPending={false} />
  </FactoryWorkItemActions></ToastProvider>;
}

const withTodo = (fields: Partial<InboxWorkItem> = {}, parts: Partial<InboxSnapshot> = {}) =>
  snapshot({ work_items: [todoItem(fields)], ...parts });
const page = () => screen.getByRole('article', { name: TITLE });
/* The row under the title. The Properties card's own editors are outside it. */
const chips = () => page().querySelector<HTMLElement>('.factory-wi-chips')!;
/* The Close or Drop dialog, found by its own title: every toast is a dialog too. */
const lifecycleDialog = () => screen.queryByRole('dialog', { name: /^(Close .+|Drop .+|Discard local changes)\?$/ });
async function openMore() {
  await userEvent.click(within(page()).getByRole('button', { name: 'More for this work item' }));
  return within(await screen.findByRole('menu'));
}
const activityTab = () => userEvent.click(within(page()).getByRole('tab', { name: 'Activity' }));
const commentField = () => screen.getByRole('textbox', { name: 'Add a comment' });
const commentBodies = () => Array.from(within(page()).getByRole('tabpanel', { name: 'Activity' })
  .querySelectorAll('[data-type="todoComment"] .factory-wi-event__body'), row => row.textContent);

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("a to-do's page", () => {
  it('shows the title, what it waits on, and its Priority and Due as chips that edit it', async () => {
    sidecar();
    render(<Page state={withTodo()} />);
    expect(within(page()).getByRole('heading', { name: TITLE })).toBeVisible();
    expect(page().querySelector('.factory-wi-title__state')).toHaveTextContent('Needs you');
    expect(within(chips()).getByRole('button', { name: 'Priority: High' })).toBeVisible();
    const due = within(chips()).getByRole('button', { name: 'Due Tue' });
    for (const chip of within(chips()).getAllByRole('button')) expect(chip).toHaveClass(...badgeVariants({ shape: 'chip' }).split(' '));
    await userEvent.click(due);
    const calendar = await screen.findByRole('dialog', { name: 'Due date' });
    expect(within(calendar).getByRole('grid')).toHaveAccessibleName('December 2026');
    expect(due).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(within(calendar).getByRole('button', { name: 'No due date' }));
    const patch = vi.mocked(authFetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(new URL(String(patch?.[0])).pathname).toBe(`/api/v1/factory/work-items/${ID}`);
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ due: null });
  });

  it('offers a due date on a to-do with none', () => {
    sidecar();
    render(<Page state={withTodo({ due: null })} />);
    expect(within(chips()).getByRole('button', { name: 'Set due date' })).toBeVisible();
  });

  it('holds Mark done and Drop, and no Close, under More; Drop asks nothing, and Undo brings the to-do back', async () => {
    const state = sidecar();
    render(<Page state={withTodo()} />);
    const menu = await openMore();
    expect(menu.getByRole('menuitem', { name: /^Mark done/ })).toHaveTextContent(/^Mark doneE$/);
    expect(menu.queryByRole('menuitem', { name: /^Close/ })).toBeNull();
    await userEvent.click(menu.getByRole('menuitem', { name: /^Drop/ }));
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
    await userEvent.click((await openMore()).getByRole('menuitem', { name: /^Mark done/ }));
    expect(await screen.findByText('Marked done: ' + TITLE)).toBeVisible();
    expect(lifecycleDialog()).toBeNull();
    expect(state.posts.map(post => post.path)).toEqual([`/factory/work-items/${ID}/done`]);
    expect(retry).toHaveBeenCalled();

    const done = withTodo({ state: 'done', closed_reason: 'done' });
    view.rerender(<Page state={done} />);
    expect(inWorkItemsTab(buildEntries(done)[0], 'open')).toBe(false);
    expect(page().querySelector('.factory-wi-title__state')).toHaveTextContent(/^Done$/);
    const menu = await openMore();
    expect(menu.queryByRole('menuitem', { name: /^Mark done/ })).toBeNull();
    expect(menu.queryByRole('menuitem', { name: /^Drop/ })).toBeNull();
  });

  /* WorkItemLifecycleHost's Mark done and Drop wait for the live stream, so
     the menu draws them disabled and says what they wait for. */
  it('disables Mark done and Drop while the stream is down, says why, and sends nothing on a click, E or X', async () => {
    const state = sidecar();
    render(<Page state={withTodo()} load={{ live: false }} />);
    const menu = await openMore();
    for (const [name, words] of [['Mark done', 'Mark done waits until Cowork reconnects.'], ['Drop', 'Drop waits until Cowork reconnects.']] as const) {
      const row = menu.getByRole('menuitem', { name: new RegExp('^' + name) });
      expect(row).toHaveAttribute('aria-disabled', 'true');
      expect(row).toHaveAttribute('title', words);
      await userEvent.click(row);
    }
    await userEvent.keyboard('{Escape}');
    const heading = within(page()).getByRole('heading', { name: TITLE });
    fireEvent.keyDown(heading, { key: 'e' });
    fireEvent.keyDown(heading, { key: 'x' });
    await act(async () => {});
    expect(state.posts).toEqual([]);
    expect(lifecycleDialog()).toBeNull();
  });

  it("runs Mark done on E through the page's keys, starts nothing on S, and leaves both to the comment field", async () => {
    const state = sidecar();
    render(<Page state={withTodo()} />);
    await activityTab();
    commentField().focus();
    fireEvent.keyDown(commentField(), { key: 's' });
    fireEvent.keyDown(commentField(), { key: 'e' });
    commentField().blur();
    const heading = within(page()).getByRole('heading', { name: TITLE });
    expect(fireEvent.keyDown(heading, { key: 's' })).toBe(true);
    await act(async () => {});
    expect(state.posts).toEqual([]);
    expect(fireEvent.keyDown(heading, { key: 'e' })).toBe(false);
    expect(await screen.findByText('Marked done: ' + TITLE)).toBeVisible();
    expect(state.posts.map(post => post.path)).toEqual([`/factory/work-items/${ID}/done`]);
  });

  it('types nothing into the coordinator and starts nothing when the page opens, reads again or opens again', async () => {
    const state = sidecar();
    const suggestion = { work_kind: 'ops', model: null, depth: 'lean', reason: 'One key to rotate.', coordinator_name: 'coord-auth',
      stored_at: '2026-12-04T11:00:00Z' } as const;
    const view = render(<Page state={withTodo({ suggestion: null })} />);
    view.rerender(<Page state={withTodo({ suggestion }, { as_of_seq: 41 })} />);
    view.unmount();
    render(<Page state={withTodo({ suggestion }, { as_of_seq: 42 })} />);
    await act(async () => { await Promise.resolve(); });
    expect(askCoordinator).not.toHaveBeenCalled();
    expect(state.posts).toEqual([]);
    expect(vi.mocked(authFetch).mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContain(FACTORY_WORK_ITEMS_PATH);
  });
});

describe("a to-do's comments, in its Activity", () => {
  it('has the field on a to-do only', async () => {
    sidecar();
    const view = render(<Page state={withTodo()} />);
    await activityTab();
    expect(commentField()).toBeVisible();
    view.rerender(<Page state={withTodo({ item_type: 'work_item', state: 'in_progress' })} />);
    expect(screen.queryByRole('textbox', { name: 'Add a comment' })).toBeNull();
  });

  it('adds one with Enter, which the timeline shows on top, and adds nothing for spaces', async () => {
    const state = sidecar({ comments: [{ id: 'c1', work_item_id: ID, body: 'Seen twice on CI.', created_at: TUESDAY }] });
    render(<Page state={withTodo()} />);
    await activityTab();
    await waitFor(() => expect(commentBodies()).toEqual(['Seen twice on CI.']));
    await userEvent.type(commentField(), '   {Enter}');
    expect(state.posts).toEqual([]);
    await userEvent.clear(commentField());
    await userEvent.type(commentField(), '  Retry with --runInBand  {Enter}');
    await waitFor(() => expect(commentBodies()).toEqual(['Retry with --runInBand', 'Seen twice on CI.']));
    expect(commentField()).toHaveValue('');
    expect(state.posts.map(post => post.body)).toEqual([{ body: 'Retry with --runInBand' }]);
  });

  it('adds one comment for a double Enter, and none for the Enter that ends a composition', async () => {
    const state = sidecar();
    let release = () => {};
    state.addGate = new Promise(resolve => { release = resolve; });
    render(<Page state={withTodo()} />);
    await activityTab();
    await userEvent.type(commentField(), 'Pinned the seed.');
    expect(fireEvent.keyDown(commentField(), { key: 'Enter', isComposing: true })).toBe(false);
    expect(state.posts).toEqual([]);
    await userEvent.keyboard('{Enter}{Enter}');
    await act(async () => release());
    await waitFor(() => expect(commentBodies()).toEqual(['Pinned the seed.']));
    expect(state.posts).toEqual([{ path: `/factory/work-items/${ID}/comments`, body: { body: 'Pinned the seed.' } }]);
  });

  it('keeps a comment’s text, and a failed add’s line, through a look at another tab', async () => {
    sidecar({ addStatus: 503 });
    render(<Page state={withTodo()} />);
    await activityTab();
    await userEvent.type(commentField(), 'Pinned the seed.');
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.queryByRole('textbox', { name: 'Add a comment' })).toBeNull();
    await activityTab();
    expect(commentField()).toHaveValue('Pinned the seed.');
    await userEvent.type(commentField(), '{Enter}');
    expect(await screen.findByText(/Your text is still here/)).toBeVisible();
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }));
    await activityTab();
    expect(commentField()).toHaveValue('Pinned the seed.');
    expect(screen.getByText(/Your text is still here/)).toBeVisible();
  });

  it('keeps the text and says so when adding a comment fails, and adds it on the next try', async () => {
    const state = sidecar({ addStatus: 503 });
    render(<Page state={withTodo()} />);
    await activityTab();
    await userEvent.type(commentField(), 'Lost on the way{Enter}');
    expect(await screen.findByText('Couldn’t add the comment. Your text is still here.')).toHaveAttribute('role', 'alert');
    expect(commentField()).toHaveValue('Lost on the way');
    expect(commentField()).toHaveAttribute('aria-invalid', 'true');
    state.addStatus = 0;
    await userEvent.type(commentField(), '{Enter}');
    await waitFor(() => expect(commentBodies()).toEqual(['Lost on the way']));
    expect(screen.queryByText('Couldn’t add the comment. Your text is still here.')).toBeNull();
    expect(commentField()).toHaveValue('');
  });
});

describe('a to-do Capture just added', () => {
  it('waits for the read that lists it', () => {
    sidecar();
    const view = render(<Page justAdded state={snapshot({ work_items: [] })} />);
    expect(screen.getByText('Loading the Inbox…')).toBeVisible();
    expect(screen.queryByText('This work item isn’t in the Inbox.')).toBeNull();
    view.rerender(<Page justAdded state={withTodo({}, { as_of_seq: 41 })} />);
    expect(page()).toBeVisible();
  });

  it('says it is missing once a newer snapshot with the dropped items still leaves it out', () => {
    sidecar();
    const view = render(<Page justAdded state={snapshot({ work_items: [] })} />);
    view.rerender(<Page justAdded state={{ ...snapshot({ work_items: [], as_of_seq: 41 }), left_out: ['dropped'] }} />);
    expect(screen.getByText('Loading the Inbox…')).toBeVisible();
    view.rerender(<Page justAdded state={snapshot({ work_items: [], as_of_seq: 42 })} />);
    expect(screen.getByText('This work item isn’t in the Inbox.')).toBeVisible();
  });
});

describe("a to-do's source line", () => {
  const source = () => screen.getByText(/^Captured /);
  const line = (fields: Partial<InboxWorkItem> = {}, rest: Partial<Parameters<typeof TodoSource>[0]> = {}) =>
    <TodoSource item={todoItem(fields)} agents={[]} {...rest} />;

  it('says Captured with C for a to-do with no origin', () => {
    sidecar();
    render(line());
    expect(source()).toHaveTextContent('Captured with C, Tue, Dec 1');
    expect(source().getAttribute('title')).toMatch(/^Tuesday, December 1, 2026(?:,| at) 10:00\sAM$/);
  });

  it('names the Library page and line a to-do came from, and opens the page at that line', async () => {
    sidecar({ pages: [originPage()] });
    const onOpenPage = vi.fn();
    const view = render(line({ origin: { page_id: 'pg1', session_id: null, url: null, line: 42 } }, { onOpenPage }));
    expect(source()).toHaveTextContent('Captured from a Library page, line 42, Tue, Dec 1');
    await userEvent.click(await screen.findByRole('button', { name: 'Login flake' }));
    expect(source()).toHaveTextContent('Captured from Login flake, line 42, Tue, Dec 1');
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'pg1', title: 'Login flake', projectId: 'p1', line: 42 },
      expect.objectContaining({ page_id: 'pg1' }));
    view.rerender(line({ origin: { page_id: 'pg1', session_id: null, url: null, line: null } }, { onOpenPage }));
    expect(source()).toHaveTextContent('Captured from Login flake, Tue, Dec 1');
  });

  it("names the agent whose chat a to-do came from, and opens the agent's tab", async () => {
    sidecar();
    const onOpenAgent = vi.fn();
    render(line({ origin: { page_id: null, session_id: 'build-9', url: null, line: null } },
      { onOpenAgent, agents: [agent('build-9', null, { name: 'build-9', flow_agent: 'build' })] }));
    expect(source()).toHaveTextContent('Captured from Build’s chat, Tue, Dec 1');
    await userEvent.click(within(source()).getByRole('button', { name: 'Build' }));
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('build-9', { terminal: false });
  });

  it("names an agent no longer in the Inbox without a link", () => {
    sidecar();
    render(line({ origin: { page_id: null, session_id: 'gone-1', url: null, line: null } }));
    expect(source()).toHaveTextContent('Captured from an agent’s chat, Tue, Dec 1');
    expect(within(source()).queryByRole('button')).toBeNull();
  });

  it("names a web address by its host, linked to the address", () => {
    sidecar();
    render(line({ origin: { page_id: null, session_id: null, url: 'https://github.com/o/r/issues/7', line: null } }));
    expect(source()).toHaveTextContent('Captured from github.com, Tue, Dec 1');
    expect(within(source()).getByRole('link', { name: 'github.com' })).toHaveAttribute('href', 'https://github.com/o/r/issues/7');
  });
});
