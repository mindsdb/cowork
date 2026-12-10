import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { ToastProvider } from '../../components/ui/Toast';
import { factoryLaunch } from '../../../platform/host';
import { useFactoryInbox } from '../inbox/useFactoryInbox';
import { selectedTab } from './workspaceModel';
import { useWorkspaceItems } from './useWorkspaceItems';
import { useWorkspaceTabs } from './useWorkspaceTabs';

/* A terminal bridge whose restored count never answers, so no test here toasts. */
const terminals = vi.hoisted(() => ({ restoredCount: vi.fn(() => new Promise<number | null>(() => {})) }));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), userTerminal: terminals,
}));

const noRestoredKeys: string[] = [];
const next: HostedAgentInfo = {
  harness: 'claude_code', sessionId: 'review', workItemId: '12', flowAgent: 'review', name: 'review-12',
  claudeVersion: null, model: null, effort: null, ultracode: false, permissionMode: null,
  cwd: '/project', commit: null, running: true, exitCode: null,
};
function mount(enabled = true) {
  return renderHook(() => {
    const tabs = useWorkspaceTabs('account');
    const inbox = useFactoryInbox({ enabled: false, storeKey: 'account', onOpen: () => {} });
    const items = useWorkspaceItems('account', tabs, inbox, noRestoredKeys, true, enabled, () => {});
    return { tabs, items };
  }, { wrapper: ToastProvider });
}

it('opens the agent from an Inbox handoff over its work item, then Back returns to the item', () => {
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'inbox' }, { otherPane: true }));
  act(() => result.current.items.started('inbox', '12', next));
  expect(result.current.tabs.layout.activePane).toBe(1);
  const item = selectedTab(result.current.tabs.layout);
  expect(item?.key).toBe('workItem:12');
  expect(item?.history).toEqual([{ kind: 'workItem', id: '12' }, { kind: 'agent', id: 'review' }]);
  act(() => result.current.tabs.history(-1));
  expect(result.current.tabs.route).toEqual({ kind: 'workItem', id: '12' });
});

it.each([false, true])('opens the next agent from its original pane with a nested source of %s', nested => {
  const { result } = mount();
  act(() => result.current.tabs.open(nested ? { kind: 'workItem', id: '12' } : { kind: 'agent', id: 'build' }, { otherPane: true }));
  if (nested) act(() => result.current.tabs.open({ kind: 'agent', id: 'build' }, { inPlace: true }));
  const sourceKey = nested ? 'workItem:12' : 'agent:build';
  act(() => result.current.items.started(sourceKey, '12', next));
  expect(result.current.tabs.layout.activePane).toBe(1);
  expect(selectedTab(result.current.tabs.layout)?.key).toBe(nested ? sourceKey : 'agent:review');
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'review' });
  expect(result.current.tabs.layout.panes[0].active).toBe('welcome');
});

it('keeps a closed handoff from reopening through a delayed receipt or launch broadcast', () => {
  const opened = vi.spyOn(factoryLaunch, 'onOpened');
  try {
    const { result } = mount();
    act(() => result.current.tabs.open({ kind: 'agent', id: 'build' }));
    const complete = result.current.items.started;
    act(() => result.current.tabs.close());
    const before = result.current.tabs.layout;
    act(() => {
      complete('agent:build', '12', next);
      opened.mock.lastCall![0](next);
    });
    expect(result.current.tabs.layout).toBe(before);
    expect(result.current.items.receipts.has('review')).toBe(false);
  } finally {
    opened.mockRestore();
  }
});

it('asks main for the restored terminal count only while Factory is on', () => {
  terminals.restoredCount.mockClear();
  mount(false).unmount();
  expect(terminals.restoredCount).not.toHaveBeenCalled();
  mount(true);
  expect(terminals.restoredCount).toHaveBeenCalledOnce();
});

it.each(['welcome', 'start'] as const)('opens the agent in place over its work item after a start from the %s tab, and Back returns to the item', source => {
  const { result } = mount();
  if (source === 'start') act(() => result.current.tabs.open({ kind: 'start' }));
  act(() => result.current.items.started(source, '12', next));
  const item = selectedTab(result.current.tabs.layout);
  expect(item?.key).toBe('workItem:12');
  expect(item?.history).toEqual([{ kind: 'workItem', id: '12' }, { kind: 'agent', id: 'review' }]);
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'review' });
  act(() => result.current.tabs.history(-1));
  expect(result.current.tabs.route).toEqual({ kind: 'workItem', id: '12' });
});

/* Its trust step shows only in Terminal, and Chat isn't on this build. */
it("opens a Codex tab's trust-step launch on Terminal, and an ordinary launch on Chat", () => {
  const trust: HostedAgentInfo = { ...next, harness: 'codex_tab', trustStep: true };
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'inbox' }, { otherPane: true }));
  act(() => result.current.items.started('inbox', '12', trust));
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'review', section: 'terminal' });

  act(() => result.current.tabs.open({ kind: 'agent', id: 'build' }));
  act(() => result.current.items.started('agent:build', '12', { ...trust, sessionId: 'debug', trustStep: false }));
  expect(result.current.tabs.route).toStrictEqual({ kind: 'agent', id: 'debug' });
});

it("opens a coordinator's trust-step launch on Terminal from its broadcast", () => {
  const opened = vi.spyOn(factoryLaunch, 'onOpened');
  try {
    const { result } = mount();
    const coordinator: HostedAgentInfo = { ...next, harness: 'codex_tab', sessionId: 'coord-1', workItemId: null, flowAgent: 'coordinator' };
    act(() => opened.mock.lastCall![0]({ ...coordinator, trustStep: true }));
    expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'coord-1', section: 'terminal' });
    act(() => opened.mock.lastCall![0]({ ...coordinator, sessionId: 'coord-2' }));
    expect(result.current.tabs.route).toStrictEqual({ kind: 'agent', id: 'coord-2' });
  } finally {
    opened.mockRestore();
  }
});
