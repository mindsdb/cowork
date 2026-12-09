import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { initialWorkspace, selectedTab, workspaceReducer, type WorkspaceLayout, type WorkspaceRoute } from './workspaceModel';
import { TERMINAL_COUNT_WAIT_MS, useRestoredTabs } from './useRestoredTabs';
import { useWorkspaceTabs } from './useWorkspaceTabs';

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
function open(layout: WorkspaceLayout, route: WorkspaceRoute, inPlace = false) {
  return workspaceReducer(layout, { type: 'open', route, options: { inPlace } });
}
function boot(layout: WorkspaceLayout, rootExists: boolean = true, stale = false, fresh = false) {
  const snapshot = { work_items: rootExists ? [{ id: '12' }] : [] };
  const inbox = { load: { snapshot, stale, failed: false, loading: false } } as FactoryInbox;
  // The keys read null until the saved layout loads.
  type Props = { scope: string; keys: string[] | null };
  const props: Props = { scope: 'account', keys: null };
  const hook = renderHook(({ scope, keys }: Props) => {
    const tabs = useWorkspaceTabs(scope);
    const restore = useRestoredTabs(scope, tabs, inbox, keys, true, true);
    return { tabs, restore };
  }, { initialProps: props });
  act(() => hook.result.current.tabs.replaceLayout(layout));
  hook.rerender({ ...props, keys: fresh ? [] : layout.panes.flatMap(pane => pane.tabs.map(tab => tab.key)) });
  return hook;
}

it('closes an absent work item even when its last stop was a surviving agent', async () => {
  const saved = open(open(initialWorkspace(), item), agent, true);
  const { result } = boot(saved, false);
  await waitFor(() => expect(result.current.tabs.route?.kind).toBe('welcome'));
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restored:1', description: 'workspace.gone:1' });
});

it('returns to a surviving work item if its nested page has gone, preserving the other active pane', async () => {
  let layout = open(open(initialWorkspace(), item), page, true);
  layout = workspaceReducer(layout, { type: 'open', route: { kind: 'agents' }, options: { otherPane: true } });
  const { result } = boot(layout);
  act(() => result.current.restore.report('workItem:12', page, 'missing'));
  expect(selectedTab(result.current.tabs.layout, 0)?.history).toEqual([item]);
  expect(result.current.tabs.layout.activePane).toBe(1);
  expect(result.current.tabs.route?.kind).toBe('agents');
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restored:3', description: undefined });
});

it.each([true, false])('closes a deleted root when the missing child reports first = %s', pageFirst => {
  const nested = open(open(initialWorkspace(), item), page, true);
  const keys = nested.panes[0].tabs.map(tab => tab.key);
  const { result, rerender } = renderHook(({ loaded, keys }) => {
    const tabs = useWorkspaceTabs('account');
    const inbox = { load: { snapshot: loaded ? { work_items: [] } : null, stale: false, failed: false, loading: !loaded } } as FactoryInbox;
    const restore = useRestoredTabs('account', tabs, inbox, keys, true, true);
    return { tabs, restore };
  }, { initialProps: { loaded: false, keys: [] as string[] } });
  act(() => result.current.tabs.replaceLayout(nested));
  rerender({ loaded: false, keys });
  if (pageFirst) act(() => result.current.restore.report('workItem:12', page, 'missing'));
  rerender({ loaded: true, keys });
  if (!pageFirst) act(() => result.current.restore.report('workItem:12', page, 'missing'));
  expect(result.current.tabs.layout.panes[0].tabs.map(tab => tab.key)).toEqual(['welcome']);
  expect(toasts.add).toHaveBeenLastCalledWith({ title: 'workspace.restored:1', description: 'workspace.gone:1' });
});

it('leaves a failed tab open for Retry or Close and closes it only after a confirmed absence', async () => {
  const { result } = boot(open(initialWorkspace(), page));
  act(() => result.current.restore.report('page:plan', page, 'error'));
  expect(result.current.tabs.route).toBe(page);
  expect(toasts.add).toHaveBeenLastCalledWith({ title: 'workspace.restored:2', description: undefined });
  act(() => result.current.restore.report('page:plan', page, 'missing'));
  await waitFor(() => expect(result.current.tabs.route?.kind).toBe('welcome'));
  expect(toasts.add).toHaveBeenLastCalledWith({ title: 'workspace.restored:1', description: 'workspace.gone:1' });
});

it('settles a successful retry once and leaves later changes to the open view', () => {
  const { result } = boot(open(initialWorkspace(), page));
  act(() => result.current.restore.report('page:plan', page, 'error'));
  act(() => result.current.restore.report('page:plan', page, 'ready', 'Plan'));
  expect(result.current.restore.title(page)).toBe('Plan');
  act(() => result.current.restore.report('page:plan', page, 'missing'));
  expect(result.current.tabs.route).toBe(page);
  expect(toasts.add).toHaveBeenCalledOnce();
});

it('keeps a work item absent from a stale snapshot and ignores a report for a tab closed and reopened', () => {
  const { result } = boot(open(open(initialWorkspace(), item), page, true), false, true);
  act(() => result.current.restore.report('workItem:12', page, 'error'));
  expect(result.current.tabs.route).toBe(page);
  const reopened = { ...item };
  act(() => { result.current.tabs.close(); result.current.tabs.open(reopened); });
  act(() => result.current.restore.report('workItem:12', page, 'missing', 'Stale'));
  expect(result.current.tabs.route).toBe(reopened);
  expect(result.current.restore.title(reopened)).toBeUndefined();
  expect(toasts.add.mock.calls.some(([toast]) => Boolean(toast.description))).toBe(false);
});

it('produces no restore toast on a fresh home and ignores callbacks from an earlier account', () => {
  const { result, rerender } = boot(initialWorkspace(), true, false, true);
  const stale = result.current.restore.report;
  rerender({ scope: 'other', keys: [] });
  act(() => result.current.tabs.open(page));
  act(() => stale('page:plan', page, 'missing', 'Earlier account'));
  expect(result.current.tabs.route).toBe(page);
  expect(result.current.restore.title(page)).toBeUndefined();
  expect(toasts.add).not.toHaveBeenCalled();
});

it('counts the terminal tabs that came back, once their list loads', () => {
  terminals.count = null;
  const saved = open(initialWorkspace(), { kind: 'library' });
  const hook = boot(saved);
  expect(toasts.add).not.toHaveBeenCalled();
  terminals.count = 3;
  hook.rerender({ scope: 'account', keys: saved.panes.flatMap(pane => pane.tabs.map(tab => tab.key)) });
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredWithTerminals:2+3', description: undefined });
});

it('toasts without the terminal count once the count has not answered in time', () => {
  vi.useFakeTimers();
  try {
    terminals.count = null;
    const saved = open(initialWorkspace(), { kind: 'library' });
    boot(saved);
    act(() => { vi.advanceTimersByTime(TERMINAL_COUNT_WAIT_MS - 1); });
    expect(toasts.add).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restored:2', description: undefined });
  } finally {
    vi.useRealTimers();
  }
});

it('toasts the terminal tabs that came back when no Factory tab did', () => {
  terminals.count = 3;
  boot(initialWorkspace(), true, false, true);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredTerminals:3', description: undefined });
});

it('counts the terminal tabs in one toast only, when a later read brings the Factory tabs back', () => {
  terminals.count = 3;
  const saved = open(initialWorkspace(), { kind: 'library' });
  const hook = boot(initialWorkspace(), true, false, true);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredTerminals:3', description: undefined });
  act(() => hook.result.current.tabs.replaceLayout(saved));
  hook.rerender({ scope: 'account', keys: saved.panes.flatMap(pane => pane.tabs.map(tab => tab.key)) });
  expect(toasts.add).toHaveBeenCalledTimes(2);
  expect(toasts.add).toHaveBeenLastCalledWith({ title: 'workspace.restored:2', description: undefined });
  hook.rerender({ scope: 'account', keys: [] });
  expect(toasts.add).toHaveBeenCalledTimes(2);
});

it('holds a terminal count that answers first until the saved layout loads, then toasts once', () => {
  terminals.count = 3;
  const saved = open(initialWorkspace(), { kind: 'library' });
  const snapshot = { work_items: [{ id: '12' }] };
  const inbox = { load: { snapshot, stale: false, failed: false, loading: false } } as FactoryInbox;
  const { result, rerender } = renderHook(({ keys }: { keys: string[] | null }) => {
    const tabs = useWorkspaceTabs('account');
    const restore = useRestoredTabs('account', tabs, inbox, keys, true, true);
    return { tabs, restore };
  }, { initialProps: { keys: null as string[] | null } });
  act(() => result.current.tabs.replaceLayout(saved));
  expect(toasts.add).not.toHaveBeenCalled();
  rerender({ keys: saved.panes.flatMap(pane => pane.tabs.map(tab => tab.key)) });
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ title: 'workspace.restoredWithTerminals:2+3', description: undefined });
});
