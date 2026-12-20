import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FactoryStateInclude } from '../../../../shared/factory-contract';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { initialWorkspace, workspaceReducer, type WorkspaceLayout, type WorkspaceRoute } from './workspaceModel';
import { TERMINAL_COUNT_WAIT_MS, useRestoredPanes } from './useRestoredPanes';
import { useWorkspacePanes } from './useWorkspacePanes';

const toasts = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock('../../components/ui/Toast', () => ({ useToastManager: () => toasts }));
vi.mock('../../../lib/i18n', () => ({ useTranslation: () => ({
  t: (key: string, args: { count: number; terminals?: number }) => key + ':' + args.count + (args.terminals ? `+${args.terminals}` : ''),
}) }));
const terminals = vi.hoisted(() => ({ count: 0 as number | null }));
vi.mock('../../terminal/useTerminalList', () => ({ useRestoredTerminalCount: () => terminals.count }));
beforeEach(() => { toasts.add.mockClear(); terminals.count = 0; });

const item: WorkspaceRoute = { kind: 'workItem', id: '12' };
const page: WorkspaceRoute = { kind: 'page', id: 'plan' };
const agent: WorkspaceRoute = { kind: 'agent', id: 'build' };
function open(layout: WorkspaceLayout, route: WorkspaceRoute, otherPane = false) {
  return workspaceReducer(layout, { type: 'open', route, options: { otherPane } });
}
const steps = (layout: WorkspaceLayout, pane = 0) => layout.panes[pane].history.map(route => route.id ? `${route.kind}:${route.id}` : route.kind);

function boot(layout: WorkspaceLayout, itemExists: boolean = true, stale = false, fresh = false, leftOut: readonly FactoryStateInclude[] = []) {
  const snapshot = { work_items: itemExists ? [{ id: '12' }] : [], left_out: leftOut };
  const inbox = { load: { snapshot, stale, failed: false, loading: false } } as FactoryInbox;
  // The count reads null until the saved layout loads.
  type Props = { scope: string; count: number | null };
  const props: Props = { scope: 'account', count: null };
  const hook = renderHook(({ scope, count }: Props) => {
    const panes = useWorkspacePanes(scope);
    const restore = useRestoredPanes(scope, panes, inbox, count, true, true);
    return { panes, restore };
  }, { initialProps: props });
  act(() => hook.result.current.panes.replaceLayout(layout));
  hook.rerender({ ...props, count: fresh ? 0 : layout.panes.length });
  return hook;
}

it('drops a shown work item that is gone, and the pane shows the step before it', async () => {
  const { result } = boot(open(open(initialWorkspace(), { kind: 'agents' }), item), false);
  await waitFor(() => expect(result.current.panes.route?.kind).toBe('agents'));
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'agents']);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restored:1', description: 'workspace.gone:1' });
});

/* A lean read leaves dropped work items out, so it can't say one is gone. */
it('keeps a shown work item the snapshot left out with the dropped ones', () => {
  const { result } = boot(open(open(initialWorkspace(), { kind: 'agents' }), item), false, false, false, ['dropped']);
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'agents', 'workItem:12']);
  expect(toasts.add).not.toHaveBeenCalledWith(expect.objectContaining({ description: 'workspace.gone:1' }));
});

/* The pane waits on the lean read, and the read that holds the dropped
   items settles it: a work item that read lacks is gone. */
it('drops a work item the lean read left out once a read with the dropped items lacks it too', async () => {
  type Props = { leftOut: readonly FactoryStateInclude[]; count: number | null };
  const { result, rerender } = renderHook(({ leftOut, count }: Props) => {
    const panes = useWorkspacePanes('account');
    const inbox = { load: { snapshot: { work_items: [] as { id: string }[], left_out: leftOut }, stale: false, failed: false, loading: false } } as FactoryInbox;
    const restore = useRestoredPanes('account', panes, inbox, count, true, true);
    return { panes, restore };
  }, { initialProps: { leftOut: ['dropped'], count: null } as Props });
  act(() => result.current.panes.replaceLayout(open(open(initialWorkspace(), { kind: 'agents' }), item)));
  rerender({ leftOut: ['dropped'], count: 1 });
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'agents', 'workItem:12']);
  expect(toasts.add).not.toHaveBeenCalled();
  rerender({ leftOut: [], count: 1 });
  await waitFor(() => expect(result.current.panes.route?.kind).toBe('agents'));
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restored:1', description: 'workspace.gone:1' });
});

it('keeps a surviving agent the pane shows, with its work item a step back', () => {
  const { result } = boot(open(open(initialWorkspace(), item), agent), false);
  const shown = result.current.panes.route!;
  expect(toasts.add).not.toHaveBeenCalled();
  act(() => result.current.restore.report(shown, { outcome: 'ready', title: 'Build' }));
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:12', 'agent:build']);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restored:1', description: undefined });
});

it('shows the surviving work item when its page is gone, and keeps the other pane active', () => {
  const layout = open(open(open(initialWorkspace(), item), page), { kind: 'agents' }, true);
  const { result } = boot(layout);
  const shown = result.current.panes.layout.panes[0].history[2];
  act(() => result.current.restore.report(shown, { outcome: 'missing' }));
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:12']);
  expect(result.current.panes.layout.activePane).toBe(1);
  expect(result.current.panes.route?.kind).toBe('agents');
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restored:2', description: 'workspace.gone:1' });
});

it.each([true, false])('drops a gone page and then its gone work item when the page reports first = %s', pageFirst => {
  const nested = open(open(initialWorkspace(), item), page);
  const { result, rerender } = renderHook(({ loaded, count }) => {
    const panes = useWorkspacePanes('account');
    const inbox = { load: { snapshot: loaded ? { work_items: [], left_out: [] } : null, stale: false, failed: false, loading: !loaded } } as FactoryInbox;
    const restore = useRestoredPanes('account', panes, inbox, count, true, true);
    return { panes, restore };
  }, { initialProps: { loaded: false, count: null as number | null } });
  act(() => result.current.panes.replaceLayout(nested));
  rerender({ loaded: false, count: 1 });
  const shown = result.current.panes.route!;
  if (pageFirst) act(() => result.current.restore.report(shown, { outcome: 'missing' }));
  rerender({ loaded: true, count: 1 });
  if (!pageFirst) act(() => result.current.restore.report(shown, { outcome: 'missing' }));
  expect(steps(result.current.panes.layout)).toEqual(['welcome']);
  expect(toasts.add).toHaveBeenLastCalledWith({ title: 'workspace.restored:1', description: 'workspace.gone:2' });
});

it('leaves a failed view in place for Retry or Back, and drops it only after a confirmed absence', async () => {
  const { result } = boot(open(initialWorkspace(), page));
  const shown = result.current.panes.route!;
  act(() => result.current.restore.report(shown, { outcome: 'error' }));
  expect(result.current.panes.route).toBe(shown);
  expect(toasts.add).toHaveBeenLastCalledWith({ title: 'workspace.restored:1', description: undefined });
  act(() => result.current.restore.report(shown, { outcome: 'missing' }));
  await waitFor(() => expect(result.current.panes.route?.kind).toBe('welcome'));
  expect(toasts.add).toHaveBeenLastCalledWith({ title: 'workspace.restored:1', description: 'workspace.gone:1' });
});

it('settles a successful retry once and leaves later changes to the open view', () => {
  const { result } = boot(open(initialWorkspace(), page));
  const shown = result.current.panes.route!;
  act(() => result.current.restore.report(shown, { outcome: 'error' }));
  act(() => result.current.restore.report(shown, { outcome: 'ready', title: 'Plan', workItem: { id: '12', title: 'Fix login' } }));
  expect(result.current.restore.title(shown)).toBe('Plan');
  expect(result.current.restore.page(shown)?.workItem).toEqual({ id: '12', title: 'Fix login' });
  act(() => result.current.restore.report(shown, { outcome: 'missing' }));
  expect(result.current.panes.route).toBe(shown);
  expect(toasts.add).toHaveBeenCalledOnce();
});

it('keeps a work item absent from a stale snapshot, and ignores a report for a view no longer in the history', () => {
  const { result } = boot(open(open(initialWorkspace(), item), page), false, true);
  const shown = result.current.panes.route!;
  act(() => result.current.restore.report(shown, { outcome: 'error' }));
  expect(result.current.panes.route).toBe(shown);
  act(() => {
    result.current.panes.history(-1);
    result.current.panes.open({ kind: 'library' });
  });
  act(() => result.current.restore.report(shown, { outcome: 'missing', title: 'Stale' }));
  expect(steps(result.current.panes.layout)).toEqual(['welcome', 'workItem:12', 'library']);
  expect(result.current.restore.title(shown)).toBeUndefined();
  expect(toasts.add.mock.calls.some(([toast]) => Boolean(toast.description))).toBe(false);
});

it('produces no restore toast on a fresh home and ignores callbacks from an earlier account', () => {
  const { result, rerender } = boot(initialWorkspace(), true, false, true);
  const stale = result.current.restore.report;
  rerender({ scope: 'other', count: 0 });
  act(() => result.current.panes.open(page));
  act(() => stale(page, { outcome: 'missing', title: 'Earlier account' }));
  expect(result.current.panes.route).toBe(page);
  expect(result.current.restore.title(page)).toBeUndefined();
  expect(toasts.add).not.toHaveBeenCalled();
});

it('counts the terminal tabs that came back, once their list loads', () => {
  terminals.count = null;
  const saved = open(initialWorkspace(), { kind: 'library' });
  const hook = boot(saved);
  expect(toasts.add).not.toHaveBeenCalled();
  terminals.count = 3;
  hook.rerender({ scope: 'account', count: 1 });
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredWithTerminals:1+3', description: undefined });
});

it('toasts without the terminal count once the count has not answered in time', () => {
  vi.useFakeTimers();
  try {
    terminals.count = null;
    boot(open(initialWorkspace(), { kind: 'library' }));
    act(() => { vi.advanceTimersByTime(TERMINAL_COUNT_WAIT_MS - 1); });
    expect(toasts.add).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restored:1', description: undefined });
  } finally {
    vi.useRealTimers();
  }
});

it('toasts the terminal tabs that came back when no Factory pane did', () => {
  terminals.count = 3;
  boot(initialWorkspace(), true, false, true);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredTerminals:3', description: undefined });
});

it('counts the terminal tabs in one toast only, when a later read brings the Factory panes back', () => {
  terminals.count = 3;
  const saved = open(open(initialWorkspace(), { kind: 'library' }), { kind: 'agents' }, true);
  const hook = boot(initialWorkspace(), true, false, true);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredTerminals:3', description: undefined });
  act(() => hook.result.current.panes.replaceLayout(saved));
  hook.rerender({ scope: 'account', count: 2 });
  expect(toasts.add).toHaveBeenCalledTimes(2);
  expect(toasts.add).toHaveBeenLastCalledWith({ title: 'workspace.restored:2', description: undefined });
  hook.rerender({ scope: 'account', count: 0 });
  expect(toasts.add).toHaveBeenCalledTimes(2);
});

it('holds a terminal count that answers first until the saved layout loads, then toasts once', () => {
  terminals.count = 3;
  const saved = open(initialWorkspace(), { kind: 'library' });
  const snapshot = { work_items: [{ id: '12' }], left_out: [] as readonly FactoryStateInclude[] };
  const inbox = { load: { snapshot, stale: false, failed: false, loading: false } } as FactoryInbox;
  const { result, rerender } = renderHook(({ count }: { count: number | null }) => {
    const panes = useWorkspacePanes('account');
    const restore = useRestoredPanes('account', panes, inbox, count, true, true);
    return { panes, restore };
  }, { initialProps: { count: null as number | null } });
  act(() => result.current.panes.replaceLayout(saved));
  expect(toasts.add).not.toHaveBeenCalled();
  rerender({ count: 1 });
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredWithTerminals:1+3', description: undefined });
});
