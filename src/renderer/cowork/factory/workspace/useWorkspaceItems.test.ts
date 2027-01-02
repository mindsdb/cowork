import { act, renderHook } from '@testing-library/react';
import { Lightbulb } from 'lucide-react';
import { expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { ToastProvider } from '../../components/ui/Toast';
import { factoryLaunch } from '../../../platform/host';
import { agent, snapshot } from '../inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot } from '../inbox/inboxModel';
import { useFactoryInbox } from '../inbox/useFactoryInbox';
import type { WorkspaceLayout } from './workspaceModel';
import { FACTORY_ROW_GLYPHS } from './FactorySideBar';
import { WorkItemGlyph } from '../parts/glyphs';
import { useWorkspaceItems } from './useWorkspaceItems';
import { useWorkspaceTabs } from './useWorkspaceTabs';

/* A terminal bridge whose restored count never answers, so no test here toasts. */
const terminals = vi.hoisted(() => ({ restoredCount: vi.fn(() => new Promise<number | null>(() => {})) }));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), userTerminal: terminals,
}));

const next: HostedAgentInfo = {
  harness: 'claude_code', sessionId: 'review', workItemId: '12', flowAgent: 'review', name: 'review-12',
  cliVersion: null, model: null, effort: null, ultracode: false, permissionMode: null,
  cwd: '/project', commit: null, running: true, exitCode: null,
};
/* A page's project, as the page reports it. */
const auth = { id: 'auth', name: 'Auth' };
const steps = (layout: WorkspaceLayout, key = layout.activeTab) =>
  layout.tabs.find(tab => tab.key === key)!.history.map(route => route.id ? `${route.kind}:${route.id}` : route.kind);
function mount(enabled = true, listed: InboxSnapshot | null = null) {
  return renderHook(() => {
    const tabs = useWorkspaceTabs('account');
    const inbox = useFactoryInbox({ enabled: false, storeKey: 'account', onOpen: () => {} });
    const items = useWorkspaceItems('account', tabs, listed ? { ...inbox, load: { ...inbox.load, snapshot: listed } } : inbox, null, true, enabled, () => {});
    return { tabs, items };
  }, { wrapper: ToastProvider });
}

it('opens the work item, and not the agent, from an Inbox handoff in the pane that showed the Inbox', () => {
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'inbox' }));
  act(() => result.current.items.started('inbox', '12', next));
  expect(result.current.tabs.layout.activeTab).toBe('workItem:12');
  expect(steps(result.current.tabs.layout)).toEqual(['workItem:12']);
  expect(result.current.tabs.route).toEqual({ kind: 'workItem', id: '12' });
  expect(result.current.items.receipts.get('review')).toBe(next);
});

/* The work item's page shows the new session in its own window, on the tab the user is on. */
it("stays on the work item's page after a start there", () => {
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'workItem', id: '12' }));
  const before = result.current.tabs.layout;
  act(() => result.current.items.started('workItem:12', '12', next));
  expect(result.current.tabs.layout).toBe(before);
  expect(result.current.items.receipts.get('review')).toBe(next);
});

it("opens the next agent alone, in the tab of its source, from an agent's own page", () => {
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'agent', id: 'build', workItemId: '12' }));
  act(() => result.current.items.started('agent:build', '12', next));
  expect(result.current.tabs.layout.activeTab).toBe('workItem:12');
  expect(steps(result.current.tabs.layout)).toEqual(['workItem:12', 'agent:build', 'agent:review']);
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'review', workItemId: '12' });
  expect(steps(result.current.tabs.layout, 'home')).toEqual(['start']);
});

it("opens nothing from another work item's page", () => {
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'workItem', id: '13' }));
  const before = result.current.tabs.layout;
  act(() => result.current.items.started('workItem:13', '12', next));
  expect(result.current.tabs.layout).toBe(before);
});

it('keeps a handoff the user stepped away from from opening through a delayed receipt or launch broadcast', () => {
  const opened = vi.spyOn(factoryLaunch, 'onOpened');
  try {
    const { result } = mount();
    act(() => result.current.tabs.open({ kind: 'agent', id: 'build', workItemId: '12' }));
    const complete = result.current.items.started;
    act(() => result.current.tabs.history(-1));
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

it('names an agent after its receipt and its work item, and a coordinator under the Agents row', () => {
  const opened = vi.spyOn(factoryLaunch, 'onOpened');
  try {
    const { result } = mount();
    act(() => result.current.tabs.open({ kind: 'inbox' }));
    act(() => result.current.items.started('inbox', '12', next));
    expect(result.current.items.describe({ kind: 'agent', id: 'review' })).toMatchObject({ agentId: 'review', workItem: { id: '12' } });
    const coordinator: HostedAgentInfo = { ...next, sessionId: 'coord-1', workItemId: null, flowAgent: 'coordinator' };
    act(() => opened.mock.lastCall![0](coordinator));
    expect(result.current.items.describe({ kind: 'agent', id: 'coord-1' })).toEqual({ title: 'Coordinator', row: 'agents', agentId: 'coord-1', tone: undefined });
    expect(result.current.items.describe({ kind: 'library' })).toEqual({ row: 'library', icon: FACTORY_ROW_GLYPHS.library });
  } finally {
    opened.mockRestore();
  }
});

it.each<[string, Partial<InboxAgent>, string]>([
  ['pauses', { group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' }, 'accent'],
  ['ended its turn before its note', { group: 'idle', state: 'idle', line_code: 'stop_wrap_up_unfinished' }, 'accent'],
  ['paused', { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' }, 'muted'],
  ['stopped', { group: 'stopped', state: 'stopped', line_code: 'stopped' }, 'muted'],
])("gives an agent's tab its tone while the agent %s", (_name, fields, tone) => {
  const { result } = mount(true, snapshot({ sessions: [agent('build', null, fields)] }));
  expect(result.current.items.describe({ kind: 'agent', id: 'build' }).tone).toBe(tone);
});

it("gives a page the icon of its kind once it reports one, and a work item its page icon", () => {
  const { result } = mount();
  const finding = { kind: 'page' as const, id: 'f' };
  const note = { kind: 'page' as const, id: 'n' };
  act(() => result.current.tabs.open(finding));
  act(() => result.current.tabs.open(note));
  expect(result.current.items.describe(finding)).toEqual({ title: undefined, row: 'library' });
  act(() => result.current.items.report(finding, { outcome: 'ready', title: 'Login flake', workItem: { id: '12', title: 'Fix login' },
    kind: 'findings', project: auth }));
  act(() => result.current.items.report(note, { outcome: 'ready', title: 'Loose note', kind: 'user_story' }));
  expect(result.current.items.describe(finding)).toEqual({ title: 'Login flake', icon: Lightbulb, workItem: { id: '12', title: 'Fix login' } });
  /* A kind in no Library group has no icon of its own. */
  expect(result.current.items.describe(note)).toEqual({ title: 'Loose note', row: 'library' });
  expect(result.current.items.describe({ kind: 'workItem', id: '12' })).toMatchObject({ icon: WorkItemGlyph });
});

it("names a page's work item from its opener until the page reports", () => {
  const { result } = mount();
  const finding = { kind: 'page' as const, id: 'f', workItemId: '12', workItemTitle: 'Fix login' };
  act(() => result.current.tabs.open(finding));
  expect(result.current.items.describe(finding).workItem).toEqual({ id: '12', title: 'Fix login' });
  act(() => result.current.items.report(finding, { outcome: 'ready', title: 'Login flake', workItem: { id: '12', title: 'Fix the login' }, kind: 'findings' }));
  expect(result.current.items.describe(finding).workItem).toEqual({ id: '12', title: 'Fix the login' });
});

/* The project, not the Library, comes first for a page with no work item,
   once the page names it. Until then the Library does. */
it('names a page\'s project once it reports one with no work item', () => {
  const { result } = mount();
  const finding = { kind: 'page' as const, id: 'f' };
  act(() => result.current.tabs.open(finding));
  expect(result.current.items.describe(finding)).toEqual({ title: undefined, row: 'library' });
  act(() => result.current.items.report(finding, { outcome: 'ready', title: 'Login flake', kind: 'findings', project: auth }));
  expect(result.current.items.describe(finding)).toEqual({ title: 'Login flake', icon: Lightbulb, project: auth });
});

/* A page the pane keeps mounted reports once, when it loads. A later open of
   the same page puts a new step object in the history, and the kept view
   doesn't report again, so the breadcrumb still reads the first report. */
it('keeps a page\'s title, kind and work item in its breadcrumb when an open puts a new step for it in the history', () => {
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'library' }));
  act(() => result.current.tabs.open({ kind: 'page', id: 'f' }));
  const first = result.current.tabs.route;
  act(() => result.current.items.report(first, { outcome: 'ready', title: 'Login flake', workItem: { id: '12', title: 'Fix login' }, kind: 'findings' }));
  const described = { title: 'Login flake', icon: Lightbulb, workItem: { id: '12', title: 'Fix login' } };
  expect(result.current.items.describe(first)).toEqual(described);

  // Back to the list, then the same page again from its row.
  act(() => result.current.tabs.history(-1));
  act(() => result.current.tabs.open({ kind: 'page', id: 'f', workItemId: '12' }));
  const reopened = result.current.tabs.route;
  expect(reopened).not.toBe(first);
  expect(result.current.items.describe(reopened)).toEqual(described);

  // The side bar opens the page the pane shows, which replaces its step in place.
  act(() => result.current.tabs.open({ kind: 'page', id: 'f' }));
  expect(result.current.tabs.route).not.toBe(reopened);
  expect(result.current.items.describe(result.current.tabs.route)).toEqual(described);
});

/* Its trust step shows only in Terminal, and Chat isn't on this build. A
   start from the Inbox opens the work item, whose Overview shows the terminal. */
it("opens a Codex tab's trust-step launch on Terminal from an agent's page, and an ordinary launch on Chat", () => {
  const trust: HostedAgentInfo = { ...next, harness: 'codex_tab', trustStep: true };
  const { result } = mount();
  act(() => result.current.tabs.open({ kind: 'inbox' }));
  act(() => result.current.items.started('inbox', '12', trust));
  expect(result.current.tabs.route).toEqual({ kind: 'workItem', id: '12' });

  act(() => result.current.tabs.open({ kind: 'agent', id: 'other' }));
  act(() => result.current.items.started('agent:other', '12', trust));
  expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'review', workItemId: '12', section: 'terminal' });

  act(() => result.current.tabs.open({ kind: 'agent', id: 'build', workItemId: '12' }));
  act(() => result.current.items.started('agent:build', '12', { ...trust, sessionId: 'debug', trustStep: false }));
  expect(result.current.tabs.route).toStrictEqual({ kind: 'agent', id: 'debug', workItemId: '12' });
});

it("opens a coordinator's trust-step launch on Terminal from its broadcast", () => {
  const opened = vi.spyOn(factoryLaunch, 'onOpened');
  try {
    const { result } = mount();
    const coordinator: HostedAgentInfo = { ...next, harness: 'codex_tab', sessionId: 'coord-1', workItemId: null, flowAgent: 'coordinator' };
    act(() => result.current.tabs.open({ kind: 'coordinator', projectId: 'p1' }));
    act(() => opened.mock.lastCall![0]({ ...coordinator, trustStep: true }));
    expect(result.current.tabs.route).toEqual({ kind: 'agent', id: 'coord-1', section: 'terminal' });
    act(() => opened.mock.lastCall![0]({ ...coordinator, sessionId: 'coord-2' }));
    expect(result.current.tabs.route).toStrictEqual({ kind: 'agent', id: 'coord-2' });
  } finally {
    opened.mockRestore();
  }
});

it.each([
  { kind: 'start' }, { kind: 'page', id: 'f' }, { kind: 'inbox' }, { kind: 'agent', id: 'mine', workItemId: '12' }, { kind: 'agent', id: 'unowned' },
] as const)('keeps the selected $kind on screen when a background coordinator opens', route => {
  const opened = vi.spyOn(factoryLaunch, 'onOpened');
  try {
    const { result } = mount();
    act(() => result.current.tabs.open(route));
    const before = result.current.tabs.layout;
    const coordinator: HostedAgentInfo = { ...next, sessionId: 'coord-1', workItemId: null, flowAgent: 'coordinator' };
    act(() => opened.mock.lastCall![0](coordinator));
    expect(result.current.tabs.layout).toBe(before);
    expect(result.current.items.receipts.get('coord-1')).toBe(coordinator);
  } finally {
    opened.mockRestore();
  }
});
