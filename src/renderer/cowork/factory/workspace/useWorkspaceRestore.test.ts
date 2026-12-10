import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { savedWorkspace, type SavedWorkspace } from '../../../../shared/factory-workspace';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { initialWorkspace, workspaceReducer } from './workspaceModel';
import { useRestoredTabs } from './useRestoredTabs';
import { useWorkspaceTabs } from './useWorkspaceTabs';
import { useNativeWorkspaceClose, useWorkspaceRestore } from './useWorkspaceRestore';

type Read = { scope: string; layout: SavedWorkspace | null };
const host = vi.hoisted(() => ({
  read: vi.fn<() => Promise<Read>>(),
  save: vi.fn<(scope: string, layout: SavedWorkspace) => Promise<void>>(),
  captureClose: vi.fn<(active: boolean) => Promise<void>>(),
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
function mount() {
  return renderHook(({ scopeKey }) => {
    const tabs = useWorkspaceTabs(scopeKey);
    const restore = useWorkspaceRestore({ enabled: true, scopeKey, layout: tabs.layout, replaceLayout: tabs.replaceLayout });
    return { tabs, restore };
  }, { initialProps: { scopeKey: 'first' } });
}

it('hydrates before saving and keeps an arrival during restore in front of the saved item', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  expect(result.current.restore.loading).toBe(true);
  act(() => result.current.tabs.open({ kind: 'page', id: '9' }));
  expect(host.save).not.toHaveBeenCalled();
  await act(async () => reply.resolve({ scope: 'account', layout: saved }));
  expect(result.current.restore.restoredKeys).toEqual(['welcome', 'workItem:12']);
  expect(result.current.tabs.route?.id).toBe('9');
  expect(result.current.tabs.layout.panes[0].tabs.map(tab => tab.key)).toEqual(['welcome', 'workItem:12', 'page:9']);
  await waitFor(() => expect(host.save).toHaveBeenCalledWith('account', savedWorkspace(result.current.tabs.layout)));
});

it('holds the restore toast while the saved layout loads, then counts its tabs and the terminal tabs once', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const inbox = { load: { snapshot: { work_items: [{ id: '12' }] }, stale: false, failed: false, loading: false } } as FactoryInbox;
  const { result } = renderHook(() => {
    const tabs = useWorkspaceTabs('first');
    const restore = useWorkspaceRestore({ enabled: true, scopeKey: 'first', layout: tabs.layout, replaceLayout: tabs.replaceLayout });
    useRestoredTabs('first', tabs, inbox, restore.restoredKeys, true, true);
    return restore;
  });
  expect(result.current.restoredKeys).toBeNull();
  expect(toasts.add).not.toHaveBeenCalled();
  await act(async () => reply.resolve({ scope: 'account', layout: saved }));
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredWithTerminals:2+3', description: undefined });
});

it.each([true, false])('retains the requested ask when the disk layout matches the early open = %s', async matches => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  const target = { kind: 'agent' as const, workItemId: '12', sessionId: 'build', askId: 'approval', storeEpoch: 3 };
  act(() => result.current.tabs.open({ kind: 'workItem', id: '12', notification: target }, { atRoot: true }));
  await act(async () => reply.resolve({ scope: 'account', layout: matches ? saved : initialWorkspace() }));
  expect(result.current.tabs.route?.notification).toEqual(target);
});

it('keeps the live visit identity when a direct read finishes before the matching disk layout', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  const opened = { kind: 'page' as const, id: 'plan' };
  act(() => result.current.tabs.open(opened));
  const disk = savedWorkspace(result.current.tabs.layout);
  await act(async () => reply.resolve({ scope: 'account', layout: disk }));
  expect(result.current.tabs.route).toBe(opened);
});

it('calls a home with no saved Factory window fresh, and a saved one not', async () => {
  host.read.mockResolvedValueOnce({ scope: 'account', layout: null });
  const { result, rerender } = mount();
  expect(result.current.restore.fresh).toBe(false);
  await waitFor(() => expect(result.current.restore.ready).toBe(true));
  expect(result.current.restore.fresh).toBe(true);
  expect(result.current.restore.mode).toBeUndefined();
  host.read.mockResolvedValueOnce({ scope: 'second', layout: { ...saved, mode: 'cowork' } });
  rerender({ scopeKey: 'second' });
  await waitFor(() => expect(result.current.restore.mode).toBe('cowork'));
  expect(result.current.restore.fresh).toBe(false);
});

it('reports a serialization failure and keeps the current window usable', async () => {
  host.read.mockResolvedValue({ scope: 'account', layout: null });
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.loading).toBe(false));
  act(() => result.current.tabs.open({ kind: 'page', id: 'p', line: NaN }));
  expect(result.current.restore.failed).toBe(true);
  expect(host.save).not.toHaveBeenCalled();
  act(() => result.current.tabs.close());
  await waitFor(() => expect(result.current.restore.failed).toBe(false));
});

it('honors a direct early open and a split even if that work item was saved on a nested route', async () => {
  const old = savedWorkspace(workspaceReducer(saved, {
    type: 'open', route: { kind: 'agent', id: 'build' }, options: { inPlace: true },
  }));
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  act(() => {
    result.current.tabs.open({ kind: 'workItem', id: '12' });
    result.current.tabs.open({ kind: 'page', id: 'plan' }, { otherPane: true });
    result.current.tabs.focus(0, 'workItem:12');
  });
  await act(async () => reply.resolve({ scope: 'account', layout: old }));
  expect(result.current.tabs.route).toMatchObject({ kind: 'workItem', id: '12' });
  expect(result.current.tabs.layout.panes.map(pane => pane.active)).toEqual(['workItem:12', 'page:plan']);
  expect(result.current.tabs.layout.activePane).toBe(0);
});

it('ignores a delayed read from the old store and never writes Welcome over the new one', async () => {
  const old = pending<Read>();
  host.read.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ scope: 'second', layout: saved });
  const { result, rerender } = mount();
  rerender({ scopeKey: 'second' });
  await waitFor(() => expect(result.current.tabs.route?.id).toBe('12'));
  await act(async () => old.resolve({ scope: 'first', layout: null }));
  expect(result.current.tabs.route?.id).toBe('12');
  expect(host.save).not.toHaveBeenCalled();
});

it('saves a rapid close even if its preceding open has not finished saving', async () => {
  host.read.mockResolvedValue({ scope: 'first', layout: null });
  const write = pending<void>();
  host.save.mockReturnValueOnce(write.promise);
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.loading).toBe(false));
  act(() => result.current.tabs.open({ kind: 'page', id: '9' }));
  act(() => result.current.tabs.close());
  expect(host.save.mock.calls.map(([, layout]) => layout.panes[0].active)).toEqual(['page:9', 'welcome']);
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
