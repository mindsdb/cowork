import { act, renderHook, waitFor } from '@testing-library/react';
import { host as platformHost } from '../../../platform/host';
import { beforeEach, expect, it, vi } from 'vitest';
import { savedWorkspace, type SavedWorkspace } from '../../../../shared/factory-workspace';
import type { FactoryStateInclude } from '../../../../shared/factory-contract';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { initialWorkspace, workspaceReducer } from './workspaceModel';
import { useRestoredTabs } from './useRestoredTabs';
import { useWorkspaceTabs } from './useWorkspaceTabs';
import { useNativeWorkspaceClose, useWorkspaceRestore } from './useWorkspaceRestore';

type Read = { scope: string; layout: SavedWorkspace | null };
const host = vi.hoisted(() => ({
  read: vi.fn<() => Promise<Read>>(),
  save: vi.fn<(scope: string, layout: SavedWorkspace) => Promise<void>>(),
  captureClose: vi.fn<(active: boolean, terminalFocused?: boolean) => Promise<void>>(),
  onCloseTab: vi.fn<(callback: () => void) => () => void>(),
}));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryWorkspace: host,
}));
const toasts = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock('../../components/ui/Toast', () => ({ useToastManager: () => toasts }));
vi.mock('../../../lib/i18n', async importOriginal => ({
  ...await importOriginal<typeof import('../../../lib/i18n')>(),
  useTranslation: () => ({
    t: (key: string, args: { count: number; terminals?: number }) => key + ':' + args.count + (args.terminals ? `+${args.terminals}` : ''),
  }),
}));
// Three terminal tabs came back, and their count answers before the saved layout.
vi.mock('../../terminal/useTerminalList', () => ({ useRestoredTerminalCount: () => 3 }));
beforeEach(() => {
  vi.resetAllMocks();
  host.save.mockResolvedValue();
  host.captureClose.mockResolvedValue();
});
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}
const saved = savedWorkspace(workspaceReducer(initialWorkspace(), {
  type: 'open', route: { kind: 'workItem', id: '12' }, options: {},
}));
const steps = (layout: { tabs: { key: string; history: { kind: string; id?: string }[] }[] }, key = 'home') =>
  layout.tabs.find(tab => tab.key === key)!.history.map(route => route.id ? `${route.kind}:${route.id}` : route.kind);
function mount() {
  return renderHook(({ scopeKey }) => {
    const tabs = useWorkspaceTabs(scopeKey);
    const restore = useWorkspaceRestore({ enabled: true, scopeKey, layout: tabs.layout, restoreLayout: tabs.restoreLayout });
    return { tabs, restore };
  }, { initialProps: { scopeKey: 'first' } });
}

it('hydrates before saving and keeps an arrival during restore in the tab that the user opened', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  expect(result.current.restore.loading).toBe(true);
  expect(result.current.restore.restoredTabs).toBeNull();
  act(() => result.current.tabs.open({ kind: 'page', id: '9' }));
  expect(host.save).not.toHaveBeenCalled();
  await act(async () => reply.resolve({ scope: 'account', layout: saved }));
  expect(result.current.restore.restoredTabs).toEqual(['workItem:12']);
  expect(result.current.tabs.route?.id).toBe('9');
  expect(steps(result.current.tabs.layout)).toEqual(['start', 'page:9']);
  await waitFor(() => expect(host.save).toHaveBeenCalledWith('account', savedWorkspace(result.current.tabs.layout)));
});

it('brings New work item to the front once the saved tabs are back, though it already showed while they loaded', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'start' }));
  expect(result.current.restore.loading).toBe(true);
  await act(async () => reply.resolve({ scope: 'account', layout: saved }));
  expect(result.current.tabs.layout.activeTab).toBe('home');
  expect(result.current.tabs.route?.kind).toBe('start');
  expect(steps(result.current.tabs.layout, 'workItem:12')).toEqual(['workItem:12']);
});

it('keeps the saved place when nothing opened during the read', async () => {
  host.read.mockResolvedValue({ scope: 'account', layout: saved });
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.loading).toBe(false));
  expect(result.current.tabs.layout.activeTab).toBe('workItem:12');
});

it('reads no saved file as no tabs restored', async () => {
  host.read.mockResolvedValue({ scope: 'account', layout: null });
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.restoredTabs).toEqual([]));
  expect(steps(result.current.tabs.layout)).toEqual(['start']);
});

it('holds the restore toast while the saved layout loads, then counts its tabs and the terminal tabs once', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const inbox = { load: { snapshot: { work_items: [{ id: '12' }], left_out: [] as readonly FactoryStateInclude[] }, stale: false, failed: false, loading: false } } as FactoryInbox;
  const { result } = renderHook(() => {
    const tabs = useWorkspaceTabs('first');
    const restore = useWorkspaceRestore({ enabled: true, scopeKey: 'first', layout: tabs.layout, restoreLayout: tabs.restoreLayout });
    useRestoredTabs('first', tabs, inbox, restore.restoredTabs, true, true);
    return restore;
  });
  expect(result.current.restoredTabs).toBeNull();
  expect(toasts.add).not.toHaveBeenCalled();
  await act(async () => reply.resolve({ scope: 'account', layout: saved }));
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ type: 'factory-workspace-restored', title: 'workspace.restoredWithTerminals:1+3' });
});

it.each([true, false])('retains the requested ask when the disk layout matches the early open = %s', async matches => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  const target = { kind: 'agent' as const, workItemId: '12', sessionId: 'build', askId: 'approval', storeEpoch: 3 };
  act(() => result.current.tabs.open({ kind: 'workItem', id: '12', notification: target }));
  await act(async () => reply.resolve({ scope: 'account', layout: savedWorkspace(matches ? saved : initialWorkspace()) }));
  expect(result.current.tabs.route?.notification).toEqual(target);
  expect(steps(result.current.tabs.layout, 'workItem:12')).toEqual(['workItem:12']);
});

it('keeps the live visit identity when a direct read finishes before the matching disk layout', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  const opened = { kind: 'page' as const, id: 'plan' };
  act(() => result.current.tabs.open(opened));
  const live = result.current.tabs.layout;
  const disk = savedWorkspace(live);
  await act(async () => reply.resolve({ scope: 'account', layout: disk }));
  expect(result.current.tabs.route).toBe(opened);
  /* The live layout stays, so the page counts no second open. */
  expect(result.current.tabs.layout).toBe(live);
});

it('reports a serialization failure and keeps the current window usable', async () => {
  host.read.mockResolvedValue({ scope: 'account', layout: null });
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.loading).toBe(false));
  act(() => result.current.tabs.open({ kind: 'page', id: 'p', line: NaN }));
  expect(result.current.restore.failed).toBe(true);
  expect(host.save).not.toHaveBeenCalled();
  act(() => result.current.tabs.removePage('p'));
  await waitFor(() => expect(result.current.restore.failed).toBe(false));
});

it('replays early opens, close and focus on the saved work-item tabs before saving', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  act(() => {
    result.current.tabs.open({ kind: 'workItem', id: '12' });
    result.current.tabs.close();
    result.current.tabs.open({ kind: 'page', id: 'plan', workItemId: '23' });
    result.current.tabs.focus('home');
  });
  await act(async () => reply.resolve({ scope: 'account', layout: saved }));
  const layout = result.current.tabs.layout;
  expect(layout.tabs.map(tab => tab.key)).toEqual(['home', 'workItem:23']);
  expect(steps(layout, 'workItem:23')).toEqual(['workItem:23', 'page:plan']);
  expect(layout.activeTab).toBe('home');
  expect(layout.closed[0].key).toBe('workItem:12');
});

it('restores work-item tabs in order with their histories, positions and active selection', async () => {
  const item = workspaceReducer(initialWorkspace(), { type: 'open', route: { kind: 'workItem', id: '12' }, options: {} });
  const agent = workspaceReducer(item, { type: 'open', route: { kind: 'agent', id: 'build', workItemId: '12' }, options: {} });
  const second = workspaceReducer(agent, { type: 'open', route: { kind: 'page', id: 'plan', workItemId: '23' }, options: {} });
  const previous = workspaceReducer(second, { type: 'history', delta: -1 });
  host.read.mockResolvedValue({ scope: 'account', layout: savedWorkspace(previous) });
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.restoredTabs).toEqual(['workItem:12', 'workItem:23']));
  const layout = result.current.tabs.layout;
  expect(steps(layout, 'workItem:12')).toEqual(['workItem:12', 'agent:build']);
  expect(steps(layout, 'workItem:23')).toEqual(['workItem:23', 'page:plan']);
  expect(layout.activeTab).toBe('workItem:23');
  expect(result.current.tabs.route).toMatchObject({ kind: 'workItem', id: '23' });
});

it('ignores a delayed read from the old store and never writes a fresh workspace over the new one', async () => {
  const old = pending<Read>();
  host.read.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ scope: 'second', layout: saved });
  const { result, rerender } = mount();
  rerender({ scopeKey: 'second' });
  await waitFor(() => expect(result.current.tabs.route?.id).toBe('12'));
  await act(async () => old.resolve({ scope: 'first', layout: null }));
  expect(result.current.tabs.route?.id).toBe('12');
  expect(host.save).not.toHaveBeenCalled();
});

it('saves a rapid step back even if its preceding open has not finished saving', async () => {
  host.read.mockResolvedValue({ scope: 'first', layout: null });
  const write = pending<void>();
  host.save.mockReturnValueOnce(write.promise);
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.loading).toBe(false));
  act(() => result.current.tabs.open({ kind: 'page', id: '9' }));
  act(() => result.current.tabs.history(-1));
  expect(host.save.mock.calls.map(([, layout]) => layout.tabs[0].index)).toEqual([1, 0]);
  await act(async () => write.resolve());
});

it('retries an unavailable read without overwriting the saved file, and retries the newest failed write', async () => {
  host.read.mockRejectedValueOnce(Error('server starting')).mockResolvedValueOnce({ scope: 'own', layout: saved });
  host.save.mockRejectedValueOnce(Error('disk unavailable')).mockResolvedValue(undefined);
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.failed).toBe(true));
  expect(host.save).not.toHaveBeenCalled();
  act(() => result.current.restore.retry());
  await waitFor(() => expect(result.current.tabs.route?.id).toBe('12'));
  act(() => result.current.tabs.open({ kind: 'agents' }));
  await waitFor(() => expect(result.current.restore.failed).toBe(true));
  act(() => result.current.restore.retry());
  await waitFor(() => expect(result.current.restore.failed).toBe(false));
  expect(host.save.mock.calls).toHaveLength(2);
  expect(host.save.mock.calls[1]).toEqual(host.save.mock.calls[0]);
});

it('subscribes to native Close only while Factory owns the window, using the current callback', () => {
  const unsubscribe = vi.fn();
  host.onCloseTab.mockReturnValue(unsubscribe);
  const first = vi.fn();
  const current = vi.fn();
  const { rerender } = renderHook(({ active, close }) => useNativeWorkspaceClose(active, close),
    { initialProps: { active: true, close: first } });
  rerender({ active: true, close: current });
  act(() => host.onCloseTab.mock.calls[0][0]());
  expect(current).toHaveBeenCalledOnce();
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  const field = document.createElement('input');
  dialog.appendChild(field);
  document.body.appendChild(dialog);
  field.focus();
  try {
    act(() => host.onCloseTab.mock.calls[0][0]());
    expect(current).toHaveBeenCalledOnce();
  } finally { dialog.remove(); }
  expect(first).not.toHaveBeenCalled();
  rerender({ active: false, close: current });
  expect(host.captureClose.mock.calls).toEqual([[true], [false]]);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it.each([['off a Mac, leaves the close chord to a terminal while it has focus', false], ['on a Mac, keeps the close chord in a terminal', true]] as const)('%s', (_, mac) => {
  const platform = vi.spyOn(platformHost, 'isMac').mockReturnValue(mac);
  host.onCloseTab.mockReturnValue(() => {});
  const field = document.createElement('input');
  const terminal = document.createElement('div');
  terminal.className = 'xterm';
  const shell = document.createElement('textarea');
  terminal.append(shell);
  document.body.append(field, terminal);
  const calls = () => host.captureClose.mock.calls.map(([active, terminal]) => terminal ? 'terminal' : active);
  try {
    shell.focus();
    const first = renderHook(() => useNativeWorkspaceClose(true, vi.fn()));
    expect(calls()).toEqual(mac ? [true] : ['terminal']);
    field.focus();
    expect(calls()).toEqual(mac ? [true] : ['terminal', true]);
    shell.focus();
    expect(calls()).toEqual(mac ? [true] : ['terminal', true, 'terminal']);
    shell.blur();
    expect(calls()).toEqual(mac ? [true] : ['terminal', true, 'terminal', true]);
    first.unmount();
    expect(calls().at(-1)).toBe(false);
    const settled = calls().length;
    field.focus();
    expect(calls()).toHaveLength(settled);
  } finally {
    field.remove();
    terminal.remove();
    platform.mockRestore();
  }
});
