import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { authFetch } from '../../api';
import { ToastProvider } from '../../components/ui/Toast';
import { agent, fourGroups, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { routeKey, type WorkspaceLayout } from './workspaceModel';
import { coordinatorRoute, useFactoryWindow } from './useFactoryWindow';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
/* A terminal bridge whose restored count never answers, so no test here toasts. */
const terminals = vi.hoisted(() => ({ restoredCount: vi.fn(() => new Promise<number | null>(() => {})) }));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), userTerminal: terminals,
}));

class Stream extends EventTarget {
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
}

let current: InboxSnapshot;
beforeEach(() => {
  const base = fourGroups();
  current = { ...base, sessions: [...base.sessions, agent('conv-1', workItemUuid(9), { harness: 'anton', name: 'Anton' })] };
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async () => new Response(JSON.stringify(current), { status: 200 }));
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

function mount() {
  return renderHook(() => useFactoryWindow({
    scope: 'account-1', enabled: true, active: true,
    bringToFront: vi.fn(), dismissDrawer: vi.fn(), revealSidebar: vi.fn(),
  }), { wrapper: ToastProvider });
}

const steps = (layout: WorkspaceLayout, key = layout.activeTab) =>
  layout.tabs.find(tab => tab.key === key)!.history.map(routeKey);

const antonAsk = (fields: Partial<Extract<FactoryNotificationTarget, { kind: 'agent' }>> = {}): FactoryNotificationTarget => ({
  kind: 'agent', workItemId: workItemUuid(9), sessionId: 'conv-1', askId: 'anton-1', storeEpoch: 1, anton: true, ...fields,
});

it("opens an Anton agent's ask on the agent's own page as one step, inside its own work item", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  act(() => result.current.tabs.open({ kind: 'agent', id: 'other-agent' }));
  const target = antonAsk();
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'conv-1', workItemId: workItemUuid(9), notification: target });
  expect(steps(result.current.tabs.layout)).toEqual(['workItem:' + workItemUuid(9), 'agent:conv-1']);
  expect(result.current.itemId).toBe(workItemUuid(9));
});

it("opens an Anton agent's ask in the tab that already shows the agent", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.tabs.open({ kind: 'agent', id: 'conv-1' }));
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(result.current.tabs.layout.activeTab).toBe('workItem:' + workItemUuid(1));
  const target = antonAsk();
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.tabs.layout.activeTab).toBe('workItem:' + workItemUuid(9));
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'conv-1', workItemId: workItemUuid(9), notification: target });
  expect(steps(result.current.tabs.layout, 'workItem:' + workItemUuid(9))).toEqual(['workItem:' + workItemUuid(9), 'agent:conv-1']);
  expect(steps(result.current.tabs.layout, 'workItem:' + workItemUuid(1))).toEqual(['workItem:' + workItemUuid(1)]);
});

it("opens an Anton coordinator's ask on its project's coordinator page", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  const target = {
    kind: 'coordinator', projectId: 'p1', sessionId: 'conv-1', askId: 'anton-1', storeEpoch: 1, anton: true,
  } satisfies FactoryNotificationTarget;
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.tabs.route).toMatchObject({ kind: 'coordinator', projectId: 'p1', notification: target });
  expect(steps(result.current.tabs.layout)).toEqual(['start', 'coordinator:p1']);
});

it("opens an Anton agent's ask clicked before the first snapshot at once, and the snapshot moves nothing after", async () => {
  let answerRead: () => void = () => {};
  const read = new Promise<void>(resolve => { answerRead = resolve; });
  vi.mocked(authFetch).mockImplementation(async () => {
    await read;
    return new Response(JSON.stringify(current), { status: 200 });
  });
  const { result } = mount();
  expect(result.current.inbox.load.snapshot).toBeNull();
  act(() => result.current.inbox.showNotification(antonAsk()));
  expect(result.current.tabs.route).toMatchObject({ kind: 'agent', id: 'conv-1' });
  act(() => result.current.tabs.open({ kind: 'agents' }));
  await act(async () => { answerRead(); });
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  expect(result.current.tabs.route).toEqual({ kind: 'agents' });
  expect(steps(result.current.tabs.layout)).toEqual(['start', 'agents']);
});

it('drops the step an Anton ask opened before the first snapshot when that snapshot is from a newer store', async () => {
  let answerRead: () => void = () => {};
  const read = new Promise<void>(resolve => { answerRead = resolve; });
  vi.mocked(authFetch).mockImplementation(async () => {
    await read;
    return new Response(JSON.stringify(current), { status: 200 });
  });
  const { result } = mount();
  act(() => result.current.inbox.showNotification(antonAsk({ storeEpoch: 0 })));
  expect(result.current.tabs.route).toMatchObject({ kind: 'agent', id: 'conv-1' });
  await act(async () => { answerRead(); });
  await waitFor(() => expect(steps(result.current.tabs.layout)).not.toContain('agent:conv-1'));
  expect(result.current.tabs.route).toMatchObject({ kind: 'inbox', listTab: 'open' });
});

it('opens a coordinator lifecycle notification in Chat from the same project’s Terminal', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.tabs.open({ kind: 'coordinator', projectId: 'p1', section: 'terminal' }));
  const target = { kind: 'coordinator', section: 'chat', projectId: 'p1', askId: 'replace', storeEpoch: 1 } as const;
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.tabs.route).toMatchObject({ kind: 'coordinator', projectId: 'p1', section: 'chat' });
});

it('opens an answered-notes notification on its Library page as one step, with the send’s thread named', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  const target = { kind: 'library-thread', pageId: 'pg_one', sendId: 'snd_' + 'e'.repeat(32), storeEpoch: 1 } satisfies FactoryNotificationTarget;
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.tabs.route).toEqual({ kind: 'page', id: 'pg_one', sendId: target.sendId, notification: target });
  expect(steps(result.current.tabs.layout)).toEqual(['start', 'page:pg_one']);
  // A second click on the page the pane shows lands in place, naming the newer send.
  const newer = { ...target, sendId: 'snd_' + 'f'.repeat(32) };
  act(() => result.current.inbox.showNotification(newer));
  expect(result.current.tabs.route).toMatchObject({ kind: 'page', id: 'pg_one', sendId: newer.sendId });
  expect(steps(result.current.tabs.layout)).toEqual(['start', 'page:pg_one']);
});

it('opens the Inbox list for an answered-notes notification from an older store', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.inbox.showNotification({ kind: 'library-thread', pageId: 'pg_one', sendId: 'snd_' + 'e'.repeat(32), storeEpoch: 0 }));
  expect(steps(result.current.tabs.layout)).not.toContain('page:pg_one');
  expect(result.current.tabs.route).toMatchObject({ kind: 'inbox' });
});

it("lands every open of a coordinator's agent on its project's coordinator page, Terminal for a Terminal open", async () => {
  current = { ...current, sessions: [...current.sessions,
    agent('coord-1', null, { flow_agent: 'coordinator', name: 'coordinator', project_id: 'p2' })] };
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot?.sessions.some(row => row.session_id === 'coord-1')).toBe(true));
  act(() => result.current.tabs.open({ kind: 'agent', id: 'coord-1' }));
  expect(result.current.tabs.route).toEqual({ kind: 'coordinator', projectId: 'p2' });
  act(() => result.current.tabs.open({ kind: 'agent', id: 'coord-1', section: 'terminal' }));
  expect(result.current.tabs.route).toEqual({ kind: 'coordinator', projectId: 'p2', section: 'terminal' });
  /* Both steps are the one view coordinator:p2, so the pane mounts one page and the coordinator's Terminal shows once. */
  expect(steps(result.current.tabs.layout)).toEqual(['start', 'coordinator:p2', 'coordinator:p2']);
});

it("turns a coordinator's agent step into its page once the snapshot lists it, so Back lands on the page", async () => {
  current = { ...current, sessions: [...current.sessions,
    agent('coord-1', null, { flow_agent: 'coordinator', name: 'coordinator', project_id: 'p2' })] };
  let answerRead: () => void = () => {};
  const read = new Promise<void>(resolve => { answerRead = resolve; });
  vi.mocked(authFetch).mockImplementation(async () => {
    await read;
    return new Response(JSON.stringify(current), { status: 200 });
  });
  const { result } = mount();
  /* Before the first snapshot, Cowork can't tell a coordinator from an agent. */
  act(() => result.current.tabs.open({ kind: 'agent', id: 'coord-1', section: 'terminal' }));
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(steps(result.current.tabs.layout, 'home')).toEqual(['start', 'agent:coord-1']);
  await act(async () => { answerRead(); });
  await waitFor(() => expect(steps(result.current.tabs.layout, 'home')).toEqual(['start', 'coordinator:p2']));
  act(() => result.current.tabs.focus('home'));
  expect(result.current.tabs.route).toEqual({ kind: 'coordinator', projectId: 'p2', section: 'terminal' });
});

it('moves a Library search hit into its work item once the page loads and keeps a newer selection', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  const page = { kind: 'page' as const, id: 'pg_one' };
  act(() => result.current.tabs.open(page));
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(2) }));
  act(() => result.current.items.report(page, { outcome: 'ready', workItem: { id: workItemUuid(1) } }));
  const owner = 'workItem:' + workItemUuid(1);
  await waitFor(() => expect(steps(result.current.tabs.layout, owner)).toContain('page:pg_one'));
  expect(steps(result.current.tabs.layout, 'home')).not.toContain('page:pg_one');
  expect(result.current.tabs.layout.activeTab).toBe('workItem:' + workItemUuid(2));
  act(() => result.current.tabs.open(page));
  expect(result.current.tabs.layout.activeTab).toBe(owner);
});

it('leaves an agent route alone when its session is not a coordinator, or the snapshot does not list it', () => {
  const sessions = [agent('a1', workItemUuid(1)), agent('c1', null, { flow_agent: 'coordinator', project_id: 'p1' })];
  expect(coordinatorRoute({ kind: 'agent', id: 'a1' }, sessions)).toEqual({ kind: 'agent', id: 'a1' });
  expect(coordinatorRoute({ kind: 'agent', id: 'zz' }, sessions)).toEqual({ kind: 'agent', id: 'zz' });
  expect(coordinatorRoute({ kind: 'agent', id: 'c1' }, undefined)).toEqual({ kind: 'agent', id: 'c1' });
  expect(coordinatorRoute({ kind: 'agents' }, sessions)).toEqual({ kind: 'agents' });
  expect(coordinatorRoute({ kind: 'agent', id: 'c1', section: 'messages' }, sessions)).toEqual({ kind: 'coordinator', projectId: 'p1', section: 'messages' });
  expect(coordinatorRoute({ kind: 'agent', id: 'c1', section: 'chat' }, sessions)).toEqual({ kind: 'coordinator', projectId: 'p1' });
});

it('marks a New work item read through the snapshot when it opens, once, and shows the mark again when the read fails', async () => {
  current = { ...current, unread: [{ entry_key: workItemUuid(1), last_read_seq: 3, marked_seq: 38, unread_reason: 'failed', unread_params: {} }] };
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  const entry = () => result.current.inbox.latest.find(row => row.item.id === workItemUuid(1));
  expect(entry()?.newLine).toEqual({ code: 'failed', params: {} });
  const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/read'));
  let refuse!: () => void;
  vi.mocked(authFetch).mockImplementationOnce(() => new Promise(resolve => { refuse = () => resolve(new Response(null, { status: 503 })); }));
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(reads()).toEqual([[`http://localhost/api/v1/factory/work-items/${workItemUuid(1)}/read`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ through_seq: current.as_of_seq }) }]]);
  expect(entry()?.newLine).toBeNull();
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(2) }));
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(reads()).toHaveLength(1);
  await act(async () => refuse());
  await waitFor(() => expect(entry()?.newLine).toEqual({ code: 'failed', params: {} }));
});

/* The reads this window posted: each work item's ID and its `through_seq`. */
function postedReads(): [string, number][] {
  return vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/read')).map(([url, init]) =>
    [String(url).split('/').at(-2)!, (JSON.parse(String(init?.body)) as { through_seq: number }).through_seq]);
}

function newMark(id: string, marked_seq: number) {
  return { entry_key: id, last_read_seq: 3, marked_seq, unread_reason: 'failed' as const, unread_params: {} };
}

it('marks a work item opened before the first snapshot read once the snapshot names its mark', async () => {
  current = { ...current, unread: [newMark(workItemUuid(1), 38)] };
  let answerRead: () => void = () => {};
  const read = new Promise<void>(resolve => { answerRead = resolve; });
  vi.mocked(authFetch).mockImplementation(async url => {
    if (!String(url).endsWith('/read')) await read;
    return new Response(JSON.stringify(current), { status: 200 });
  });
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(postedReads()).toEqual([]);
  await act(async () => { answerRead(); });
  await waitFor(() => expect(postedReads()).toEqual([[workItemUuid(1), current.as_of_seq]]));
  expect(result.current.inbox.latest.find(row => row.item.id === workItemUuid(1))?.newLine).toBeNull();
});

it('drops an open from before the first snapshot when the account changes before the snapshot comes', async () => {
  current = { ...current, unread: [newMark(workItemUuid(1), 38)] };
  let answerRead: () => void = () => {};
  const read = new Promise<void>(resolve => { answerRead = resolve; });
  vi.mocked(authFetch).mockImplementation(async url => {
    if (!String(url).endsWith('/read')) await read;
    return new Response(JSON.stringify(current), { status: 200 });
  });
  const { result, rerender } = renderHook(({ scope }) => useFactoryWindow({
    scope, enabled: true, active: true, bringToFront: vi.fn(), dismissDrawer: vi.fn(), revealSidebar: vi.fn(),
  }), { wrapper: ToastProvider, initialProps: { scope: 'account-1' } });
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  rerender({ scope: 'account-2' });
  await act(async () => { answerRead(); });
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  expect(postedReads()).toEqual([]);
});

it('clears only the opened one of two New work items, and shows a newer mark after the clear', async () => {
  current = { ...current, unread: [newMark(workItemUuid(1), 38), newMark(workItemUuid(2), 39)] };
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  const newLine = (n: number) => result.current.inbox.latest.find(row => row.item.id === workItemUuid(n))?.newLine;
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(postedReads()).toEqual([[workItemUuid(1), 40]]);
  expect(newLine(1)).toBeNull();
  expect(newLine(2)).toEqual({ code: 'failed', params: {} });
  /* An event after the read marks work item 1 New again, past what the read covered. */
  current = { ...current, as_of_seq: 45, unread: [newMark(workItemUuid(1), 44), newMark(workItemUuid(2), 39)] };
  act(() => result.current.inbox.load.retry());
  await waitFor(() => expect(newLine(1)).toEqual({ code: 'failed', params: {} }));
  expect(newLine(2)).toEqual({ code: 'failed', params: {} });
});

it('forgets the reads of an epoch when a restore starts another, whose seq starts again', async () => {
  current = { ...current, unread: [newMark(workItemUuid(1), 38)] };
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  const newLine = () => result.current.inbox.latest.find(row => row.item.id === workItemUuid(1))?.newLine;
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(postedReads()).toEqual([[workItemUuid(1), 40]]);
  expect(newLine()).toBeNull();
  /* The restored store marks work item 1 at seq 8, below the read through 40 of the epoch before. */
  current = { ...current, epoch: 2, as_of_seq: 10, unread: [newMark(workItemUuid(1), 8)] };
  act(() => result.current.inbox.load.retry());
  await waitFor(() => expect(result.current.inbox.load.snapshot?.epoch).toBe(2));
  expect(newLine()).toEqual({ code: 'failed', params: {} });
});

it('marks a work item read when Back, Forward or a pick from the history reaches its page', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  const id = workItemUuid(1);
  const key = 'workItem:' + id;
  act(() => result.current.tabs.open({ kind: 'workItem', id }));
  act(() => result.current.tabs.open({ kind: 'page', id: 'finding', workItemId: id }));
  const mark = async (seq: number) => {
    current = { ...current, as_of_seq: seq, unread: [newMark(id, seq)] };
    act(() => result.current.inbox.load.retry());
    await waitFor(() => expect(result.current.inbox.load.snapshot?.as_of_seq).toBe(seq));
  };
  await mark(41);
  act(() => result.current.tabs.history(-1));
  expect(postedReads()).toEqual([[id, 41]]);
  act(() => result.current.tabs.history(1));
  await mark(42);
  act(() => result.current.tabs.goTo(key, 0));
  expect(postedReads()).toEqual([[id, 41], [id, 42]]);
  await mark(43);
  act(() => result.current.tabs.goTo(key, 0));
  expect(postedReads()).toHaveLength(2);
});

it('posts no read for an entry that is not New', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.tabs.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(vi.mocked(authFetch).mock.calls.some(([url]) => String(url).endsWith('/read'))).toBe(false);
});

it("gives a to-do Capture just added its name before the window's list holds it", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.inbox.showAdded('new-todo', 'Rotate the deploy key'));
  expect(result.current.tabs.route).toEqual({ kind: 'workItem', id: 'new-todo', title: 'Rotate the deploy key' });
});
