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

const steps = (layout: WorkspaceLayout, pane = layout.activePane) =>
  layout.panes[pane].history.map(routeKey);

const antonAsk = (fields: Partial<Extract<FactoryNotificationTarget, { kind: 'agent' }>> = {}): FactoryNotificationTarget => ({
  kind: 'agent', workItemId: workItemUuid(9), sessionId: 'conv-1', askId: 'anton-1', storeEpoch: 1, anton: true, ...fields,
});

it("opens an Anton agent's ask on the agent's own page as one step, after the views the pane showed", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.panes.open({ kind: 'workItem', id: workItemUuid(1) }));
  act(() => result.current.panes.open({ kind: 'agent', id: 'other-agent' }));
  const target = antonAsk();
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.panes.route).toEqual({ kind: 'agent', id: 'conv-1', notification: target });
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:' + workItemUuid(1), 'agent:other-agent', 'agent:conv-1']);
  expect(result.current.itemId).toBe(workItemUuid(9));
});

it("opens an Anton agent's ask in the pane that already shows the agent", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.panes.open({ kind: 'agent', id: 'conv-1' }));
  act(() => result.current.panes.open({ kind: 'workItem', id: workItemUuid(1) }, { otherPane: true }));
  expect(result.current.panes.layout.activePane).toBe(1);
  const target = antonAsk();
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.panes.layout.activePane).toBe(0);
  expect(result.current.panes.route).toEqual({ kind: 'agent', id: 'conv-1', notification: target });
  expect(steps(result.current.panes.layout, 0)).toEqual(['welcome', 'agent:conv-1']);
  expect(steps(result.current.panes.layout, 1)).toEqual(['workItem:' + workItemUuid(1)]);
});

it("opens an Anton coordinator's ask on its project's coordinator page", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.panes.open({ kind: 'workItem', id: workItemUuid(1) }));
  const target = {
    kind: 'coordinator', projectId: 'p1', sessionId: 'conv-1', askId: 'anton-1', storeEpoch: 1, anton: true,
  } satisfies FactoryNotificationTarget;
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.panes.route).toMatchObject({ kind: 'coordinator', projectId: 'p1', notification: target });
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:' + workItemUuid(1), 'coordinator:p1']);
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
  expect(result.current.panes.route).toMatchObject({ kind: 'agent', id: 'conv-1' });
  act(() => result.current.panes.open({ kind: 'agents' }));
  await act(async () => { answerRead(); });
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  expect(result.current.panes.route).toEqual({ kind: 'agents' });
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'agent:conv-1', 'agents']);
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
  expect(result.current.panes.route).toMatchObject({ kind: 'agent', id: 'conv-1' });
  await act(async () => { answerRead(); });
  await waitFor(() => expect(steps(result.current.panes.layout)).not.toContain('agent:conv-1'));
  expect(result.current.panes.route).toMatchObject({ kind: 'inbox', listTab: 'open' });
});

it('opens a coordinator lifecycle notification in Chat from the same project’s Terminal', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.panes.open({ kind: 'coordinator', projectId: 'p1', section: 'terminal' }));
  const target = { kind: 'coordinator', section: 'chat', projectId: 'p1', askId: 'replace', storeEpoch: 1 } as const;
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.panes.route).toMatchObject({ kind: 'coordinator', projectId: 'p1', section: 'chat' });
});

it('opens an answered-notes notification on its Library page as one step, with the send’s thread named', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.panes.open({ kind: 'workItem', id: workItemUuid(1) }));
  const target = { kind: 'library-thread', pageId: 'pg_one', sendId: 'snd_' + 'e'.repeat(32), storeEpoch: 1 } satisfies FactoryNotificationTarget;
  act(() => result.current.inbox.showNotification(target));
  expect(result.current.panes.route).toEqual({ kind: 'page', id: 'pg_one', sendId: target.sendId, notification: target });
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:' + workItemUuid(1), 'page:pg_one']);
  // A second click on the page the pane shows lands in place, naming the newer send.
  const newer = { ...target, sendId: 'snd_' + 'f'.repeat(32) };
  act(() => result.current.inbox.showNotification(newer));
  expect(result.current.panes.route).toMatchObject({ kind: 'page', id: 'pg_one', sendId: newer.sendId });
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:' + workItemUuid(1), 'page:pg_one']);
});

it('opens the Inbox list for an answered-notes notification from an older store', async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.inbox.showNotification({ kind: 'library-thread', pageId: 'pg_one', sendId: 'snd_' + 'e'.repeat(32), storeEpoch: 0 }));
  expect(steps(result.current.panes.layout)).not.toContain('page:pg_one');
  expect(result.current.panes.route).toMatchObject({ kind: 'inbox' });
});

it("lands every open of a coordinator's agent on its project's coordinator page, Terminal for a Terminal open", async () => {
  current = { ...current, sessions: [...current.sessions,
    agent('coord-1', null, { flow_agent: 'coordinator', name: 'coordinator', project_id: 'p2' })] };
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot?.sessions.some(row => row.session_id === 'coord-1')).toBe(true));
  act(() => result.current.panes.open({ kind: 'agent', id: 'coord-1' }));
  expect(result.current.panes.route).toEqual({ kind: 'coordinator', projectId: 'p2' });
  act(() => result.current.panes.open({ kind: 'agent', id: 'coord-1', section: 'terminal' }));
  expect(result.current.panes.route).toEqual({ kind: 'coordinator', projectId: 'p2', section: 'terminal' });
  /* Both steps are the one view coordinator:p2, so the pane mounts one page and the coordinator's Terminal shows once. */
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'coordinator:p2', 'coordinator:p2']);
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
  act(() => result.current.panes.open({ kind: 'agent', id: 'coord-1', section: 'terminal' }));
  act(() => result.current.panes.open({ kind: 'workItem', id: workItemUuid(1) }));
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'agent:coord-1', 'workItem:' + workItemUuid(1)]);
  await act(async () => { answerRead(); });
  await waitFor(() => expect(steps(result.current.panes.layout)).toEqual(['welcome', 'coordinator:p2', 'workItem:' + workItemUuid(1)]));
  act(() => result.current.panes.history(-1));
  expect(result.current.panes.route).toEqual({ kind: 'coordinator', projectId: 'p2', section: 'terminal' });
});

it("turns a restored layout's coordinator agent step into its page, and never shows the coordinator in both panes", async () => {
  current = { ...current, sessions: [...current.sessions,
    agent('coord-1', null, { flow_agent: 'coordinator', name: 'coordinator', project_id: 'p2' })] };
  const { result } = mount();
  act(() => result.current.panes.replaceLayout({
    panes: [
      { history: [{ kind: 'coordinator', projectId: 'p2', section: 'terminal' }], index: 0, shown: ['coordinator:p2'], pageOpens: {} },
      { history: [{ kind: 'agents' }, { kind: 'agent', id: 'coord-1' }], index: 1, shown: ['agent:coord-1'], pageOpens: {} },
    ],
    activePane: 0, splitFraction: .5,
  }));
  await waitFor(() => expect(steps(result.current.panes.layout, 1)).toEqual(['agents']));
  expect(steps(result.current.panes.layout, 0)).toEqual(['coordinator:p2']);
  expect(result.current.panes.layout.panes[1].shown).toEqual(['agents']);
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
