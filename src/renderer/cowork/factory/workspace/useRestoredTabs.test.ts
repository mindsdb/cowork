import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { FactoryStateInclude } from '../../../../shared/factory-contract';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { initialWorkspace, workspaceReducer, type WorkspaceLayout, type WorkspaceRoute } from './workspaceModel';
import { TERMINAL_COUNT_WAIT_MS, useRestoredTabs } from './useRestoredTabs';
import { useWorkspaceTabs } from './useWorkspaceTabs';

const toasts = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock('../../components/ui/Toast', () => ({ useToastManager: () => toasts }));
vi.mock('../../../lib/i18n', async importOriginal => ({ ...await importOriginal<typeof import('../../../lib/i18n')>(), useTranslation: () => ({
  t: (key: string, args: { count: number; terminals?: number }) => key + ':' + args.count + (args.terminals ? `+${args.terminals}` : ''),
}) }));
const terminals = vi.hoisted(() => ({ count: 0 as number | null }));
vi.mock('../../terminal/useTerminalList', () => ({ useRestoredTerminalCount: () => terminals.count }));
beforeEach(() => { toasts.add.mockClear(); terminals.count = 0; });

const item: WorkspaceRoute = { kind: 'workItem', id: '12' };
const page: WorkspaceRoute = { kind: 'page', id: 'plan', workItemId: '12' };
const agent: WorkspaceRoute = { kind: 'agent', id: 'build', workItemId: '12' };
const itemKey = 'workItem:12';

function open(layout: WorkspaceLayout, route: WorkspaceRoute) {
  return workspaceReducer(layout, { type: 'open', route, options: {} });
}

interface RestoreProps {
  keys: readonly string[] | null;
  ids: string[];
  leftOut: readonly FactoryStateInclude[];
  stale: boolean;
  scope: string;
}

function boot(layout: WorkspaceLayout, options: Partial<RestoreProps> = {}) {
  const props: RestoreProps = {
    keys: layout.tabs.slice(1).map(tab => tab.key), ids: ['12'], leftOut: [], stale: false, scope: 'account', ...options,
  };
  const release = vi.fn();
  const followPart = vi.fn(() => release);
  const hook = renderHook(({ keys, ids, leftOut, stale, scope }: RestoreProps) => {
    const tabs = useWorkspaceTabs(scope);
    const inbox = { load: { snapshot: { work_items: ids.map(id => ({ id })), left_out: leftOut }, stale,
      failed: false, loading: false, followPart } } as unknown as FactoryInbox;
    const restore = useRestoredTabs(scope, tabs, inbox, keys, true, true);
    return { tabs, restore };
  }, { initialProps: { ...props, keys: null } as RestoreProps });
  act(() => hook.result.current.tabs.replaceLayout(layout));
  hook.rerender(props);
  return { ...hook, props, followPart, release };
}

it('closes a confirmed missing owner even when its restored tab shows a finding and another tab is active', () => {
  const layout = open(open(open(initialWorkspace(), item), page), { kind: 'workItem', id: '13' });
  const { result } = boot(layout, { ids: ['13'] });
  expect(result.current.tabs.layout.tabs.map(tab => tab.key)).toEqual(['home', 'workItem:13']);
  expect(result.current.tabs.layout.activeTab).toBe('workItem:13');
  expect(result.current.tabs.layout.closed).toHaveLength(0);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ type: 'factory-workspace-restored', title: 'workspace.restored:1' });
});

it.each([true, false])('checks an absent owner against a full read, dropped owner exists = %s', exists => {
  const hook = boot(open(initialWorkspace(), page), { ids: [], leftOut: ['dropped'] });
  expect(hook.result.current.tabs.route).toBe(page);
  expect(hook.followPart).toHaveBeenCalledWith('dropped');
  expect(toasts.add).not.toHaveBeenCalled();
  hook.rerender({ ...hook.props, ids: exists ? ['12'] : [], leftOut: [] });
  expect(hook.result.current.tabs.layout.tabs.some(tab => tab.key === itemKey)).toBe(exists);
  if (exists) expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ type: 'factory-workspace-restored', title: 'workspace.restored:1' });
  else expect(toasts.add).not.toHaveBeenCalled();
  expect(hook.release).toHaveBeenCalledOnce();
});

it('keeps a restored work item through a stale read and counts it once the read is current', () => {
  const hook = boot(open(initialWorkspace(), agent), { ids: [], stale: true });
  expect(hook.result.current.tabs.route).toBe(agent);
  expect(toasts.add).not.toHaveBeenCalled();
  hook.rerender({ ...hook.props, stale: false, ids: ['12'] });
  expect(hook.result.current.tabs.route).toBe(agent);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ type: 'factory-workspace-restored', title: 'workspace.restored:1' });
});

it('uses the surviving work item when its restored page reports a confirmed absence after a failed read', () => {
  const hook = boot(open(open(initialWorkspace(), item), page));
  const { result } = hook;
  act(() => result.current.restore.report(page, { outcome: 'error' }));
  expect(result.current.tabs.route).toBe(page);
  act(() => result.current.restore.report(page, { outcome: 'missing' }));
  expect(result.current.tabs.route).toEqual(item);
  expect(result.current.tabs.layout.tabs).toHaveLength(2);
});

it('drops a restored home page that is gone without treating the fixed tab as a restored work item', () => {
  const unowned: WorkspaceRoute = { kind: 'page', id: 'standalone' };
  const { result } = boot(open(initialWorkspace(), unowned));
  act(() => result.current.restore.report(unowned, { outcome: 'missing' }));
  expect(result.current.tabs.route?.kind).toBe('welcome');
  expect(toasts.add).not.toHaveBeenCalled();
});

it('retains a successful retry, and a later failure does not move the user away from it', () => {
  const { result } = boot(open(initialWorkspace(), page));
  act(() => result.current.restore.report(page, { outcome: 'error' }));
  act(() => result.current.restore.report(page, { outcome: 'ready', title: 'Plan', workItem: { id: '12' } }));
  expect(result.current.restore.title(page)).toBe('Plan');
  expect(result.current.restore.page(page)?.workItem).toEqual({ id: '12' });
  act(() => result.current.restore.report(page, { outcome: 'missing' }));
  expect(result.current.tabs.route).toBe(page);
});

it('ignores a late report from a closed tab and from an earlier account', () => {
  const hook = boot(open(initialWorkspace(), page));
  const { result } = hook;
  const old = result.current.restore.report;
  act(() => result.current.tabs.close());
  act(() => old(page, { outcome: 'missing', title: 'Stale' }));
  expect(result.current.restore.title(page)).toBeUndefined();
  hook.rerender({ ...hook.props, scope: 'new account', keys: [] });
  act(() => result.current.tabs.open(page));
  act(() => old(page, { outcome: 'ready', title: 'From earlier account' }));
  expect(result.current.restore.title(page)).toBeUndefined();
});

it('counts three work items and two terminals, including when the inactive tabs have no view mounted', () => {
  terminals.count = null;
  const layout = open(open(open(initialWorkspace(), item), { kind: 'workItem', id: '13' }), { kind: 'workItem', id: '14' });
  const hook = boot(layout, { ids: ['12', '13', '14'] });
  expect(toasts.add).not.toHaveBeenCalled();
  terminals.count = 2;
  hook.rerender(hook.props);
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ type: 'factory-workspace-restored', title: 'workspace.restoredWithTerminals:3+2' });
});

it('toasts without the terminal count once the count has not answered in time', () => {
  vi.useFakeTimers();
  try {
    terminals.count = null;
    boot(open(initialWorkspace(), item));
    act(() => { vi.advanceTimersByTime(TERMINAL_COUNT_WAIT_MS - 1); });
    expect(toasts.add).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ type: 'factory-workspace-restored', title: 'workspace.restored:1' });
  } finally { vi.useRealTimers(); }
});

it('holds the terminal-only toast until disk answers and counts the terminals only once across retries', () => {
  terminals.count = 3;
  const hook = boot(initialWorkspace(), { keys: null });
  expect(toasts.add).not.toHaveBeenCalled();
  hook.rerender({ ...hook.props, keys: [] });
  expect(toasts.add).toHaveBeenCalledExactlyOnceWith({ type: 'factory-workspace-restored', title: 'workspace.restoredTerminals:3' });
  act(() => hook.result.current.tabs.replaceLayout(open(initialWorkspace(), item)));
  hook.rerender({ ...hook.props, keys: [itemKey] });
  expect(toasts.add).toHaveBeenLastCalledWith({ type: 'factory-workspace-restored', title: 'workspace.restored:1' });
});
