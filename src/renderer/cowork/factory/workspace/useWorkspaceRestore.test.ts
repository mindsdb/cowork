import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { savedWorkspace, type SavedWorkspace } from '../../../../shared/factory-workspace';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { initialWorkspace, workspaceReducer } from './workspaceModel';
import { useRestoredPanes } from './useRestoredPanes';
import { useWorkspacePanes } from './useWorkspacePanes';
import { useNativeWorkspaceClose, useWorkspaceRestore } from './useWorkspaceRestore';

type Read = { scope: string; layout: SavedWorkspace | null };
const host = vi.hoisted(() => ({
  read: vi.fn<() => Promise<Read>>(),
  save: vi.fn<(scope: string, layout: SavedWorkspace) => Promise<void>>(),
  captureClose: vi.fn<(active: boolean) => Promise<void>>(),
  onClosePane: vi.fn<(callback: () => void) => () => void>(),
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
const steps = (layout: { panes: { history: { kind: string; id?: string }[] }[] }, pane = 0) =>
  layout.panes[pane].history.map(route => route.id ? `${route.kind}:${route.id}` : route.kind);
function mount() {
  return renderHook(({ scopeKey }) => {
    const panes = useWorkspacePanes(scopeKey);
    const restore = useWorkspaceRestore({ enabled: true, scopeKey, layout: panes.layout, replaceLayout: panes.replaceLayout });
    return { panes, restore };
  }, { initialProps: { scopeKey: 'first' } });
}

it('hydrates before saving and keeps an arrival during restore as a step after the saved item', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  expect(result.current.restore.loading).toBe(true);
  expect(result.current.restore.restoredPanes).toBeNull();
  act(() => result.current.panes.open({ kind: 'page', id: '9' }));
  expect(host.save).not.toHaveBeenCalled();
  await act(async () => reply.resolve({ scope: 'account', layout: saved }));
  expect(result.current.restore.restoredPanes).toBe(1);
  expect(result.current.panes.route?.id).toBe('9');
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:12', 'page:9']);
  await waitFor(() => expect(host.save).toHaveBeenCalledWith('account', savedWorkspace(result.current.panes.layout)));
});

it('reads no saved file as no panes restored', async () => {
  host.read.mockResolvedValue({ scope: 'account', layout: null });
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.restoredPanes).toBe(0));
  expect(steps(result.current.panes.layout)).toEqual(['welcome']);
});

it('holds the restore toast while the saved layout loads, then counts its panes and the terminal tabs once', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const inbox = { load: { snapshot: { work_items: [{ id: '12' }] }, stale: false, failed: false, loading: false } } as FactoryInbox;
  const { result } = renderHook(() => {
    const panes = useWorkspacePanes('first');
    const restore = useWorkspaceRestore({ enabled: true, scopeKey: 'first', layout: panes.layout, replaceLayout: panes.replaceLayout });
    useRestoredPanes('first', panes, inbox, restore.restoredPanes, true, true);
    return restore;
  });
  expect(result.current.restoredPanes).toBeNull();
  expect(toasts.add).not.toHaveBeenCalled();
  await act(async () => reply.resolve({ scope: 'account', layout: saved }));
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredWithTerminals:1+3', description: undefined });
});

it.each([true, false])('retains the requested ask when the disk layout matches the early open = %s', async matches => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  const target = { kind: 'agent' as const, workItemId: '12', sessionId: 'build', askId: 'approval', storeEpoch: 3 };
  act(() => result.current.panes.open({ kind: 'workItem', id: '12', notification: target }));
  await act(async () => reply.resolve({ scope: 'account', layout: savedWorkspace(matches ? saved : initialWorkspace()) }));
  expect(result.current.panes.route?.notification).toEqual(target);
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:12']);
});

it('keeps the live visit identity when a direct read finishes before the matching disk layout', async () => {
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  const opened = { kind: 'page' as const, id: 'plan' };
  act(() => result.current.panes.open(opened));
  const live = result.current.panes.layout;
  const disk = savedWorkspace(live);
  await act(async () => reply.resolve({ scope: 'account', layout: disk }));
  expect(result.current.panes.route).toBe(opened);
  /* The live layout stays, so the page counts no second open. */
  expect(result.current.panes.layout).toBe(live);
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
  act(() => result.current.panes.open({ kind: 'page', id: 'p', line: NaN }));
  expect(result.current.restore.failed).toBe(true);
  expect(host.save).not.toHaveBeenCalled();
  act(() => result.current.panes.removePage('p'));
  await waitFor(() => expect(result.current.restore.failed).toBe(false));
});

it('replays an early open and a split onto a saved layout that showed an agent after the work item', async () => {
  const old = savedWorkspace(workspaceReducer(workspaceReducer(initialWorkspace(), {
    type: 'open', route: { kind: 'workItem', id: '12' }, options: {},
  }), { type: 'open', route: { kind: 'agent', id: 'build' }, options: {} }));
  const reply = pending<Read>();
  host.read.mockReturnValue(reply.promise);
  const { result } = mount();
  act(() => {
    result.current.panes.open({ kind: 'workItem', id: '12' });
    result.current.panes.open({ kind: 'page', id: 'plan' }, { otherPane: true });
    result.current.panes.focus(0);
  });
  await act(async () => reply.resolve({ scope: 'account', layout: old }));
  expect(result.current.panes.route).toMatchObject({ kind: 'workItem', id: '12' });
  expect(steps(result.current.panes.layout, 0)).toEqual(['welcome', 'workItem:12', 'agent:build', 'workItem:12']);
  expect(steps(result.current.panes.layout, 1).at(-1)).toBe('page:plan');
  expect(result.current.panes.layout.activePane).toBe(0);
});

it('restores a saved split, with each pane on its own step and the active pane kept', async () => {
  const item = workspaceReducer(initialWorkspace(), { type: 'open', route: { kind: 'workItem', id: '12' }, options: {} });
  const split = workspaceReducer(workspaceReducer(item, { type: 'split' }), {
    type: 'open', route: { kind: 'page', id: 'plan' }, options: {},
  });
  host.read.mockResolvedValue({ scope: 'account', layout: savedWorkspace(split) });
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.restoredPanes).toBe(2));
  expect(steps(result.current.panes.layout, 0)).toEqual(['welcome', 'workItem:12']);
  expect(steps(result.current.panes.layout, 1)).toEqual(['inbox', 'page:plan']);
  expect(result.current.panes.layout.activePane).toBe(1);
  expect(result.current.panes.route).toMatchObject({ kind: 'page', id: 'plan' });
});

it('ignores a delayed read from the old store and never writes Welcome over the new one', async () => {
  const old = pending<Read>();
  host.read.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ scope: 'second', layout: saved });
  const { result, rerender } = mount();
  rerender({ scopeKey: 'second' });
  await waitFor(() => expect(result.current.panes.route?.id).toBe('12'));
  await act(async () => old.resolve({ scope: 'first', layout: null }));
  expect(result.current.panes.route?.id).toBe('12');
  expect(host.save).not.toHaveBeenCalled();
});

it('saves a rapid step back even if its preceding open has not finished saving', async () => {
  host.read.mockResolvedValue({ scope: 'first', layout: null });
  const write = pending<void>();
  host.save.mockReturnValueOnce(write.promise);
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.loading).toBe(false));
  act(() => result.current.panes.open({ kind: 'page', id: '9' }));
  act(() => result.current.panes.history(-1));
  expect(host.save.mock.calls.map(([, layout]) => layout.panes[0].index)).toEqual([1, 0]);
  await act(async () => write.resolve());
});

it('retries an unavailable read without overwriting the saved file, and retries the newest failed write', async () => {
  host.read.mockRejectedValueOnce(Error('server starting')).mockResolvedValueOnce({ scope: 'own', layout: saved });
  host.save.mockRejectedValueOnce(Error('disk unavailable')).mockResolvedValue(undefined);
  const { result } = mount();
  await waitFor(() => expect(result.current.restore.failed).toBe(true));
  expect(host.save).not.toHaveBeenCalled();
  act(() => result.current.restore.retry());
  await waitFor(() => expect(result.current.panes.route?.id).toBe('12'));
  act(() => result.current.panes.open({ kind: 'agents' }));
  await waitFor(() => expect(result.current.restore.failed).toBe(true));
  act(() => result.current.restore.retry());
  await waitFor(() => expect(result.current.restore.failed).toBe(false));
  expect(host.save.mock.calls).toHaveLength(2);
  expect(host.save.mock.calls[1]).toEqual(host.save.mock.calls[0]);
});

it('subscribes to native Close only while Factory owns the window, using the current callback', () => {
  const unsubscribe = vi.fn();
  host.onClosePane.mockReturnValue(unsubscribe);
  const first = vi.fn();
  const current = vi.fn();
  const { rerender } = renderHook(({ active, close }) => useNativeWorkspaceClose(active, close),
    { initialProps: { active: true, close: first } });
  rerender({ active: true, close: current });
  act(() => host.onClosePane.mock.calls[0][0]());
  expect(current).toHaveBeenCalledOnce();
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  const field = document.createElement('input');
  dialog.appendChild(field);
  document.body.appendChild(dialog);
  field.focus();
  try {
    act(() => host.onClosePane.mock.calls[0][0]());
    expect(current).toHaveBeenCalledOnce();
  } finally { dialog.remove(); }
  expect(first).not.toHaveBeenCalled();
  rerender({ active: false, close: current });
  expect(host.captureClose.mock.calls).toEqual([[true], [false]]);
  expect(unsubscribe).toHaveBeenCalledOnce();
});
