import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { authFetch } from '../../api';
import { ToastProvider } from '../../components/ui/Toast';
import { agent, fourGroups } from '../inbox/inboxFixtures';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { selectedTab, type WorkspaceLayout } from './workspaceModel';
import { useFactoryWindow } from './useFactoryWindow';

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
  current = { ...base, sessions: [...base.sessions, agent('conv-1', 'wi_9', { harness: 'anton', name: 'Anton' })] };
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async () => new Response(JSON.stringify(current), { status: 200 }));
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

function mount() {
  return renderHook(() => useFactoryWindow({
    scope: 'account-1', enabled: true, mounted: false, active: true,
    bringToFront: vi.fn(), dismissDrawer: vi.fn(), revealSidebar: vi.fn(),
  }), { wrapper: ToastProvider });
}

function tab(layout: WorkspaceLayout, key: string) {
  return layout.panes.flatMap(pane => pane.tabs).find(entry => entry.key === key);
}

const antonAsk = (fields: Partial<Extract<FactoryNotificationTarget, { kind: 'agent' }>> = {}): FactoryNotificationTarget => ({
  kind: 'agent', workItemId: 'wi_9', sessionId: 'conv-1', askId: 'anton-1', storeEpoch: 1, anton: true, ...fields,
});

it("opens an Anton agent's ask in place in its own work item's tab, not the work item page that shows", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.tabs.open({ kind: 'workItem', id: 'wi_1' }));
  act(() => result.current.tabs.open({ kind: 'agent', id: 'other-agent' }, { inPlace: true }));
  const other = tab(result.current.tabs.layout, 'workItem:wi_1');
  const target = antonAsk();
  act(() => result.current.inbox.showNotification(target));
  expect(selectedTab(result.current.tabs.layout)?.key).toBe('workItem:wi_9');
  expect(selectedTab(result.current.tabs.layout)?.history).toEqual([
    { kind: 'workItem', id: 'wi_9', notification: target }, { kind: 'agent', id: 'conv-1' },
  ]);
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'conv-1' });
  expect(tab(result.current.tabs.layout, 'workItem:wi_1')).toEqual(other);
});

it("opens an Anton agent's ask from its work item tab's root, wherever that tab had gone", async () => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  act(() => result.current.tabs.open({ kind: 'workItem', id: 'wi_9' }));
  act(() => result.current.tabs.open({ kind: 'page', id: 'notes' }, { inPlace: true }));
  act(() => result.current.tabs.open({ kind: 'workItem', id: 'wi_1' }));
  const target = antonAsk();
  act(() => result.current.inbox.showNotification(target));
  expect(selectedTab(result.current.tabs.layout)).toMatchObject({
    key: 'workItem:wi_9', index: 1, history: [{ kind: 'workItem', id: 'wi_9', notification: target }, { kind: 'agent', id: 'conv-1' }],
  });
});

it.each([
  ['its own tab is open', antonAsk(), true],
  ['it works on no work item', {
    kind: 'coordinator', projectId: 'p1', sessionId: 'conv-1', askId: 'anton-1', storeEpoch: 1, anton: true,
  } satisfies FactoryNotificationTarget, false],
] as const)("opens an Anton agent's ask in the agent's own tab when %s", async (_, target, ownTab) => {
  const { result } = mount();
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  if (ownTab) act(() => result.current.tabs.open({ kind: 'agent', id: 'conv-1' }));
  act(() => result.current.tabs.open({ kind: 'workItem', id: 'wi_1' }));
  const other = tab(result.current.tabs.layout, 'workItem:wi_1');
  act(() => result.current.inbox.showNotification(target));
  expect(selectedTab(result.current.tabs.layout)).toMatchObject({
    key: 'agent:conv-1', history: [{ kind: 'agent', id: 'conv-1', notification: target }],
  });
  expect(tab(result.current.tabs.layout, 'workItem:wi_9')).toBeUndefined();
  expect(tab(result.current.tabs.layout, 'workItem:wi_1')).toEqual(other);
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
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'conv-1' });
  act(() => result.current.tabs.open({ kind: 'agents' }));
  await act(async () => { answerRead(); });
  await waitFor(() => expect(result.current.inbox.load.snapshot).not.toBeNull());
  expect(result.current.tabs.route).toEqual({ kind: 'agents' });
  expect(tab(result.current.tabs.layout, 'workItem:wi_9')?.history).toHaveLength(2);
});

it("closes the tab an Anton ask opened before the first snapshot when that snapshot is from a newer store", async () => {
  let answerRead: () => void = () => {};
  const read = new Promise<void>(resolve => { answerRead = resolve; });
  vi.mocked(authFetch).mockImplementation(async () => {
    await read;
    return new Response(JSON.stringify(current), { status: 200 });
  });
  const { result } = mount();
  act(() => result.current.inbox.showNotification(antonAsk({ storeEpoch: 0 })));
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'conv-1' });
  await act(async () => { answerRead(); });
  await waitFor(() => expect(tab(result.current.tabs.layout, 'workItem:wi_9')).toBeUndefined());
  expect(result.current.tabs.route).toMatchObject({ kind: 'inbox', listTab: 'open' });
});
