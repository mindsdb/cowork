import { describe, expect, it } from 'vitest';
import { savedWorkspace, WORKSPACE_HISTORY_LIMIT } from '../../../../shared/factory-workspace';
import {
  activeView, backSteps, initialWorkspace, KEPT_VIEWS, restoredLayout, routeKey, workspaceReducer,
  type WorkspaceAction, type WorkspaceLayout, type WorkspaceRoute,
} from './workspaceModel';

const item: WorkspaceRoute = { kind: 'workItem', id: 'w12' };
const other: WorkspaceRoute = { kind: 'workItem', id: 'w13' };
const agent: WorkspaceRoute = { kind: 'agent', id: 'a3', workItemId: 'w12' };
const page: WorkspaceRoute = { kind: 'page', id: 'p8', workItemId: 'w12' };
const open = (route: WorkspaceRoute, focusExisting = false): WorkspaceAction => ({ type: 'open', route, options: { focusExisting } });
const run = (...actions: WorkspaceAction[]) => actions.reduce(workspaceReducer, initialWorkspace());
const after = (state: WorkspaceLayout, ...actions: WorkspaceAction[]) => actions.reduce(workspaceReducer, state);
const steps = (state: WorkspaceLayout, key = state.activeTab) => state.tabs.find(tab => tab.key === key)!.history.map(routeKey);
const tabKeys = (state: WorkspaceLayout) => state.tabs.map(tab => tab.key);
const owner = 'workItem:w12';
const second = 'workItem:w13';

describe('Factory work-item tabs', () => {
  it('keeps the last position on item selection and opens an explicit breadcrumb in place', () => {
    const state = run(open(item), open(agent), open(page), open(other), open(item, true));
    expect(tabKeys(state)).toEqual(['home', owner, second]);
    expect(activeView(state)).toBe(page);
    const back = after(state, { type: 'history', delta: -1 });
    expect(activeView(back)).toBe(agent);
    expect(backSteps(back, owner).map(step => step.route)).toEqual([item]);
    expect(activeView(after(back, { type: 'history', delta: 1 }))).toBe(page);
    const branched = after(back, open(item));
    expect(steps(branched)).toEqual([owner, 'agent:a3', owner]);
    expect(after(branched, { type: 'history', delta: 1 })).toBe(branched);
    expect(steps(branched, second)).toEqual([second]);
  });

  it('opens every global destination in the fixed tab, including a coordinator and a page without an owner', () => {
    const routes: WorkspaceRoute[] = [{ kind: 'inbox' }, { kind: 'agents' }, { kind: 'library', workItemId: 'w12' },
      { kind: 'start', projectId: 'p1' }, { kind: 'coordinator', projectId: 'p1' }, { kind: 'page', id: 'global' }];
    for (const route of routes) {
      const next = run(open(item), open(route));
      expect(next.activeTab).toBe('home');
      expect(activeView(next)).toEqual(route);
      expect(after(next, { type: 'close' })).toBe(next);
    }
  });

  it.each([agent, { kind: 'coordinator', projectId: 'p1' }] as const)('passes a fresh $kind Terminal link to the page in place', route => {
    const first = { ...route, section: 'terminal' } as const;
    const next = { ...route, section: 'messages' } as const;
    const back = run(open(first), open(next), { type: 'history', delta: -1 });
    const link = { ...first };
    const repeated = after(back, open(link));
    expect(activeView(repeated)).toBe(link);
    expect(steps(repeated)).toEqual(steps(back));
    expect(activeView(after(repeated, { type: 'history', delta: 1 }))).toBe(next);
    expect(after(repeated, open(link))).toBe(repeated);
  });

  it.each([agent, { kind: 'coordinator', projectId: 'p1' }] as const)('leaves repeated $kind opens without a Terminal request alone', route => {
    for (const section of [undefined, 'chat', 'messages'] as const) {
      const state = run(open({ ...route, section }));
      expect(after(state, open({ ...route, section }))).toBe(state);
    }
  });

  it('revisits an agent clicked by name from Agents but preserves the visit on tab focus', () => {
    const home = run(open({ kind: 'agents' }), open(agent), { type: 'focus', key: 'home' });
    const link = { ...agent };
    expect(activeView(after(home, { type: 'focus', key: owner }))).toBe(agent);
    const visit = after(home, open(link));
    expect(activeView(visit)).toBe(link);
    expect(steps(visit)).toEqual([owner, 'agent:a3']);
  });

  it('keeps one New work item step for a repeated open, and moves it to another project in place', () => {
    const fresh = run();
    expect(steps(fresh)).toEqual(['start']);
    expect(after(fresh, open({ kind: 'start' }))).toBe(fresh);
    const library = after(fresh, open({ kind: 'library' }), open({ kind: 'start' }));
    expect(steps(library)).toEqual(['start', 'library', 'start']);
    const moved = after(library, open({ kind: 'start', projectId: 'p2' }));
    expect(steps(moved)).toHaveLength(3);
    expect(activeView(moved)).toEqual({ kind: 'start', projectId: 'p2' });
  });

  it('restores two saved New work item steps in a row as one', () => {
    const saved = savedWorkspace({ tabs: [{ key: 'home', history: [{ kind: 'welcome' }, { kind: 'start' }, { kind: 'projects' }], index: 2 }], activeTab: 'home' });
    const restored = restoredLayout(saved!);
    expect(steps(restored)).toEqual(['start', 'projects']);
    expect(activeView(restored)).toEqual({ kind: 'projects' });
    expect(activeView(after(restored, { type: 'history', delta: -1 }))).toEqual({ kind: 'start' });
  });

  it('closes and reopens the specific tab with its history, and keeps focus when closing the background tab', () => {
    const both = run(open(item), open(agent), open(other));
    const closed = after(both, { type: 'close', key: owner });
    expect(closed.activeTab).toBe(second);
    expect(tabKeys(closed)).toEqual(['home', second]);
    const allClosed = after(closed, { type: 'close' });
    expect(allClosed.activeTab).toBe('home');
    const undone = after(allClosed, { type: 'reopen', key: owner });
    expect(activeView(undone)).toEqual(agent);
    expect(steps(undone)).toEqual([owner, 'agent:a3']);
    expect(after(undone, { type: 'reopen' }).activeTab).toBe(second);
    const reopened = after(closed, open(item));
    expect(after(reopened, { type: 'reopen' })).toBe(reopened);
  });

  it('reorders and cycles without moving or closing the fixed tab', () => {
    const both = run(open(item), open(other));
    const moved = after(both, { type: 'move', key: second, beforeKey: owner });
    expect(tabKeys(moved)).toEqual(['home', second, owner]);
    expect(moved.activeTab).toBe(second);
    expect(after(moved, { type: 'move', key: 'home', beforeKey: null })).toBe(moved);
    expect(after(moved, { type: 'move', key: owner, beforeKey: 'home' })).toBe(moved);
    expect(after(moved, { type: 'move', key: second, beforeKey: null }).tabs).toEqual(both.tabs);
    expect(after(moved, { type: 'cycle', delta: -1 }, { type: 'cycle', delta: -1 }).activeTab).toBe(owner);
    expect(after(moved, { type: 'cycle', delta: 1 }, { type: 'cycle', delta: 1 }).activeTab).toBe('home');
  });

  it('bounds each history, counts page rereads, and bounds mounted views across all open tabs', () => {
    const routes: WorkspaceRoute[] = Array.from({ length: WORKSPACE_HISTORY_LIMIT + 2 }, (_, i) => ({ kind: 'page', id: 'p' + i }));
    const state = run(...routes.map(route => open(route)));
    expect(steps(state)).toHaveLength(WORKSPACE_HISTORY_LIMIT);
    const read = run(open(item), open(page), open(agent), { type: 'goTo', key: owner, index: 1 });
    expect(read.tabs[1].pageOpens['page:p8']).toBe(1);
    expect(after(read, open(page)).tabs[1].pageOpens['page:p8']).toBe(2);
    const many = after(read, ...routes.map(route => open({ kind: 'workItem', id: route.id })));
    expect(many.tabs.flatMap(tab => tab.shown)).toHaveLength(KEPT_VIEWS);
    expect(activeView(after(many, { type: 'focus', key: owner }))).toBe(page);
  });

  it('restores the active tab and each history, with no closed stack or eagerly mounted terminals', () => {
    const state = run(open(item), open(agent), open(other), { type: 'close' }, { type: 'focus', key: owner });
    const restored = restoredLayout({ tabs: state.tabs, activeTab: state.activeTab });
    expect(activeView(restored)).toBe(agent);
    expect(steps(restored)).toEqual([owner, 'agent:a3']);
    expect(restored.tabs.flatMap(tab => tab.shown)).toEqual(['agent:a3']);
    expect(restored.closed).toEqual([]);
  });

  it('drops a removed page from open and closed histories and ignores a stale missing-view answer', () => {
    const both = run(open(item), open(page), open(other), { type: 'close', key: owner });
    const clean = after(both, { type: 'removePage', id: 'p8' }, { type: 'reopen' });
    expect(steps(clean)).toEqual([owner]);
    expect(after(clean, { type: 'dropMissing', key: owner, expectedRoute: page })).toBe(clean);
    const gone = after(clean, { type: 'closeMissing', key: owner });
    expect(tabKeys(gone)).toEqual(['home', second]);
    expect(after(gone, { type: 'reopen' })).toBe(gone);
  });

  it('drops a tab opened by an obsolete notification and keeps a separately opened item', () => {
    const notification = { kind: 'agent' as const, workItemId: 'w12', sessionId: 'a3', askId: 'ask', storeEpoch: 3 };
    const stale = run(open({ ...agent, notification }));
    expect(after(stale, { type: 'expireNotifications', epoch: 3 })).toBe(stale);
    const expired = after(stale, { type: 'expireNotifications', epoch: 4 });
    expect(tabKeys(expired)).toEqual(['home']);
    expect(activeView(expired).kind).toBe('inbox');
    const own = run(open(item), open({ ...agent, notification }), open(other));
    const kept = after(own, { type: 'expireNotifications', epoch: 4 });
    expect(steps(kept, owner)).toEqual([owner]);
    expect(kept.activeTab).toBe(second);
  });

  it('resolves an early page into its item and a coordinator into the first tab', () => {
    const resolve: WorkspaceAction = { type: 'resolveOwners', owners: new Map([['page:p8', 'w12']]), coordinators: new Map([['a3', 'p1']]) };
    const claimed = run(open({ kind: 'page', id: 'p8' }), resolve);
    expect(activeView(claimed)).toEqual(page);
    expect(steps(claimed)).toEqual([owner, 'page:p8']);
    expect(steps(claimed, 'home')).toEqual(['start']);
    expect(after(claimed, resolve)).toBe(claimed);
    const coordinator = after(claimed, open({ ...agent, section: 'terminal' }), resolve);
    expect(coordinator.activeTab).toBe('home');
    expect(activeView(coordinator)).toEqual({ kind: 'coordinator', projectId: 'p1', section: 'terminal' });
    expect(steps(coordinator, owner)).toEqual([owner, 'page:p8']);
  });

  it("drops the old work item's title from a page that moves to another item", () => {
    const moved = run(open({ ...page, workItemTitle: 'Fix login' }),
      { type: 'resolveOwners', owners: new Map([['page:p8', 'w13']]), coordinators: new Map() });
    expect(activeView(moved)).toEqual({ ...page, workItemId: 'w13' });
  });

  it('does not let a late owner change the next selection or reopen a closed work item', () => {
    const resolve: WorkspaceAction = { type: 'resolveOwners', owners: new Map([['page:p8', 'w12']]), coordinators: new Map() };
    const pending = run(open({ kind: 'page', id: 'p8' }), open(other));
    expect(after(pending, resolve).activeTab).toBe(second);
    const closed = run(open(item), open({ kind: 'page', id: 'p8' }), open(other), { type: 'close', key: owner });
    expect(tabKeys(after(closed, resolve))).toEqual(['home', second]);
    const closedInBackground = run(open(item), open({ kind: 'page', id: 'p8' }), { type: 'close', key: owner });
    expect(tabKeys(after(closedInBackground, resolve))).toEqual(['home']);
    const explicitlyOpenedLater = after(closedInBackground, open({ kind: 'page', id: 'p8', heading: 'latest' }), resolve);
    expect(explicitlyOpenedLater.activeTab).toBe(owner);
    expect(activeView(explicitlyOpenedLater).heading).toBe('latest');
  });
});

describe("a work item's selected page tab", () => {
  const terminal = (key: string, workItemId: string): WorkspaceAction => ({ type: 'workItemTab', key, workItemId, tab: 'terminal' });

  it('keeps the selection on the current step without adding history', () => {
    const state = run(open(item));
    const next = after(state, terminal(owner, 'w12'));
    expect(steps(next)).toEqual(steps(state));
    expect(activeView(next)).toEqual({ ...item, tab: 'terminal' });
    expect(after(next, terminal(owner, 'w12'))).toBe(next);
    expect(activeView(after(next, open(item)))).toEqual({ ...item, tab: 'terminal' });
  });

  it('ignores reports for a different work item, a closed tab, or a step that has moved on', () => {
    const state = run(open(item), open(other), open(page));
    expect(after(state, terminal(second, 'w12'))).toBe(state);
    expect(after(state, terminal('workItem:missing', 'missing'))).toBe(state);
    expect(after(state, terminal(owner, 'w12'))).toBe(state);
  });

  it('restores a background item’s Terminal selection alongside the active item', () => {
    const state = run(open(item), terminal(owner, 'w12'), open(other));
    const restored = restoredLayout(savedWorkspace(JSON.parse(JSON.stringify(state))));
    expect(activeView(restored)).toEqual(other);
    expect(activeView(after(restored, open(item, true)))).toEqual({ ...item, tab: 'terminal' });
  });
});
