import { describe, expect, it } from 'vitest';
import { savedWorkspace, WORKSPACE_HISTORY_LIMIT } from '../../../../shared/factory-workspace';
import {
  activeView, backSteps, currentView, initialWorkspace, KEPT_VIEWS, restoredLayout, routeKey, stepTarget, workspaceReducer,
  type WorkspaceAction, type WorkspaceLayout, type WorkspaceRoute,
} from './workspaceModel';

const item: WorkspaceRoute = { kind: 'workItem', id: 'w12' };
const other: WorkspaceRoute = { kind: 'workItem', id: 'w13' };
const agent: WorkspaceRoute = { kind: 'agent', id: 'a3' };
const page: WorkspaceRoute = { kind: 'page', id: 'p8' };
const open = (route: WorkspaceRoute, options = {}): WorkspaceAction => ({ type: 'open', route, options });
const run = (...actions: WorkspaceAction[]) => actions.reduce(workspaceReducer, initialWorkspace());
const after = (state: WorkspaceLayout, ...actions: WorkspaceAction[]) => actions.reduce(workspaceReducer, state);
const steps = (state: WorkspaceLayout, pane = 0) => state.panes[pane].history.map(routeKey);

describe('Factory workspace panes', () => {
  it('keeps one history per pane across work items, agents and pages, and a new step clears the steps ahead', () => {
    const state = run(open(item), open(agent), open(page), open(other));
    expect(steps(state)).toEqual(['welcome', 'workItem:w12', 'agent:a3', 'page:p8', 'workItem:w13']);
    const back = after(state, { type: 'history', delta: -1 }, { type: 'history', delta: -1 });
    expect(activeView(back)).toBe(agent);
    expect(activeView(after(back, { type: 'history', delta: 1 }))).toBe(page);
    const branched = after(back, open({ kind: 'library' }));
    expect(steps(branched)).toEqual(['welcome', 'workItem:w12', 'agent:a3', 'library']);
    expect(after(branched, { type: 'history', delta: 1 })).toBe(branched);
  });

  it("keys a coordinator's page by its project, and shows it in one pane only, so its Terminal never shows twice", () => {
    const coordinator: WorkspaceRoute = { kind: 'coordinator', projectId: 'p1' };
    expect(routeKey(coordinator)).toBe('coordinator:p1');
    expect(routeKey({ kind: 'coordinator', projectId: 'p2' })).toBe('coordinator:p2');
    const moved = after(run(open(item), open(coordinator)), open(coordinator, { otherPane: true }));
    expect(moved.panes[0].shown).not.toContain('coordinator:p1');
    expect(moved.panes[1].shown).toEqual(['coordinator:p1']);
  });

  it(`keeps the newest ${WORKSPACE_HISTORY_LIMIT} steps`, () => {
    const pages = Array.from({ length: WORKSPACE_HISTORY_LIMIT + 10 }, (_, at): WorkspaceRoute => ({ kind: 'page', id: 'p' + at }));
    const state = run(...pages.map(route => open(route)));
    expect(state.panes[0].history).toHaveLength(WORKSPACE_HISTORY_LIMIT);
    expect(state.panes[0].history.at(-1)).toBe(pages.at(-1));
    expect(state.panes[0].index).toBe(WORKSPACE_HISTORY_LIMIT - 1);
  });

  it('adds no step for an open of the view at the same place, and lands a notification or a repeated page address in place', () => {
    const state = run(open(item));
    expect(after(state, open({ ...item }))).toBe(state);
    const target = { kind: 'work-item' as const, workItemId: 'w12', storeEpoch: 3 };
    const notified = after(state, open({ ...item, notification: target }));
    expect(steps(notified)).toEqual(['welcome', 'workItem:w12']);
    expect(activeView(notified).notification).toBe(target);

    const link = { ...page, line: 6 };
    const read = after(state, open(link));
    const repeated = { ...link };
    const again = after(read, open(repeated));
    expect(again.panes[0].history).toHaveLength(3);
    expect(activeView(again)).toBe(repeated);
    expect(again.panes[0].pageOpens['page:p8']).toBe(1);
    expect(steps(after(again, open({ ...page, line: 9 })))).toEqual(['welcome', 'workItem:w12', 'page:p8', 'page:p8']);
  });

  it('counts Back, Forward and a pick from the "Back to" menu that land on a page the pane keeps mounted as an open of it', () => {
    const state = run(open(page), open(item));
    expect(state.panes[0].pageOpens).toEqual({});
    const back = after(state, { type: 'history', delta: -1 });
    expect(activeView(back)).toBe(page);
    expect(back.panes[0].pageOpens).toEqual({ 'page:p8': 1 });
    const forward = after(back, { type: 'history', delta: -1 }, { type: 'history', delta: 1 });
    expect(activeView(forward)).toBe(page);
    expect(forward.panes[0].pageOpens).toEqual({ 'page:p8': 2 });
    /* A step to another view counts nothing. */
    const away = after(forward, { type: 'history', delta: 1 });
    expect(away.panes[0].pageOpens).toEqual({ 'page:p8': 2 });
    const picked = after(away, { type: 'goTo', pane: 0, index: 1 });
    expect(activeView(picked)).toBe(page);
    expect(picked.panes[0].pageOpens).toEqual({ 'page:p8': 3 });
  });

  it('opens Start again on a new source project as a new step', () => {
    const state = run(open({ kind: 'start', projectId: 'p1' }), open(item), open({ kind: 'start', projectId: 'p2' }));
    expect(activeView(state).projectId).toBe('p2');
    expect(after(state, open({ kind: 'start', projectId: 'p2' }))).toBe(state);
  });

  it('splits with the Inbox in the new pane, which becomes active, and bounds the resize', () => {
    const state = run(open(item), { type: 'split' }, { type: 'resize', fraction: 1.2 });
    expect(state.panes.map(pane => routeKey(currentView(pane)))).toEqual(['workItem:w12', 'inbox']);
    expect(state.activePane).toBe(1);
    expect(state.splitFraction).toBe(.8);
    expect(after(state, { type: 'split' })).toBe(state);
  });

  it('shows an item in one pane only: an open of what the other pane shows focuses that pane, and a list shows in both', () => {
    const state = run(open(item), { type: 'split' }, open(item));
    expect(state.activePane).toBe(0);
    expect(steps(state, 1)).toEqual(['inbox']);
    expect(steps(state, 0)).toEqual(['welcome', 'workItem:w12']);
    const lists = after(state, open({ kind: 'inbox' }));
    expect(steps(lists, 0)).toEqual(['welcome', 'workItem:w12', 'inbox']);
    expect(lists.activePane).toBe(0);
  });

  it('moves a view Cmd-click sends to the other pane, and the first pane steps back to the view before it, or the Inbox', () => {
    const state = run(open(item), open(page), open(page, { otherPane: true }));
    expect(state.panes).toHaveLength(2);
    expect(state.activePane).toBe(1);
    expect(steps(state, 0)).toEqual(['welcome', 'workItem:w12']);
    expect(steps(state, 1)).toEqual(['page:p8']);
    const elsewhere = after(state, { type: 'focus', pane: 0 }, open(agent, { otherPane: true }));
    expect(steps(elsewhere, 1)).toEqual(['page:p8', 'agent:a3']);
    expect(steps(elsewhere, 0)).toEqual(['welcome', 'workItem:w12']);

    const alone = restoredLayout({ panes: [{ history: [page], index: 0 }], activePane: 0, splitFraction: .5 });
    const moved = after(alone, open(page, { otherPane: true }));
    expect(steps(moved, 0)).toEqual(['inbox']);
    expect(steps(moved, 1)).toEqual(['page:p8']);
  });

  it('passes over a step the other pane shows, in Back, Forward, the "Back to" menu and a pick from it', () => {
    const state = run(open(item), open(agent), open(item, { otherPane: true }), { type: 'focus', pane: 0 });
    expect(steps(state, 0)).toEqual(['welcome', 'workItem:w12', 'agent:a3']);
    expect(stepTarget(state, 0, -1)).toBe(0);
    expect(backSteps(state, 0).map(step => routeKey(step.route))).toEqual(['welcome']);
    expect(after(state, { type: 'goTo', pane: 0, index: 1 })).toBe(state);
    const back = after(state, { type: 'history', delta: -1 });
    expect(activeView(back).kind).toBe('welcome');
    expect(stepTarget(back, 0, 1)).toBe(2);
    expect(backSteps(run(open(item), open(agent), open(page)), 0).map(step => routeKey(step.route)))
      .toEqual(['agent:a3', 'workItem:w12', 'welcome']);
  });

  it('closes the second pane from either pane and keeps the first pane\'s history', () => {
    const state = run(open(item), open(page, { otherPane: true }));
    for (const pane of [0, 1]) {
      const closed = after(state, { type: 'focus', pane }, { type: 'closeSecondPane' });
      expect(closed.panes).toHaveLength(1);
      expect(closed.activePane).toBe(0);
      expect(steps(closed)).toEqual(['welcome', 'workItem:w12']);
    }
    /* Cmd-W with one pane does nothing. */
    const single = run(open(item));
    expect(after(single, { type: 'closeSecondPane' })).toBe(single);
  });

  it('drops a trashed page from both panes, merges the steps it parted, and shows the Inbox in a pane it emptied', () => {
    const state = run(open(item), open(page), open(item), open(page, { otherPane: true }));
    const removed = after(state, { type: 'removePage', id: 'p8' });
    expect(steps(removed, 0)).toEqual(['welcome', 'workItem:w12']);
    expect(removed.panes[0].index).toBe(1);
    expect(steps(removed, 1)).toEqual(['inbox']);
    expect(after(removed, { type: 'removePage', id: 'p8' })).toBe(removed);
  });

  it('drops an obsolete deep link for the Inbox list, and keeps valid notifications and the active pane', () => {
    const target = { kind: 'work-item' as const, workItemId: 'w12', storeEpoch: 3 };
    const start = run(open({ ...item, notification: target }));
    expect(workspaceReducer(start, { type: 'expireNotifications', epoch: 3 })).toBe(start);
    const ended = workspaceReducer(start, { type: 'expireNotifications', epoch: 4 });
    expect(steps(ended)).toEqual(['welcome', 'inbox']);
    expect(activeView(ended)).toEqual({ kind: 'inbox', listTab: 'open' });
    /* A deep link a step back drops out and leaves the view the pane shows. */
    const behind = workspaceReducer(run(open({ ...item, notification: target }), open(agent)), { type: 'expireNotifications', epoch: 4 });
    expect(steps(behind)).toEqual(['welcome', 'agent:a3']);
    const activePage = workspaceReducer(start, open(page, { otherPane: true }));
    const kept = workspaceReducer(activePage, { type: 'expireNotifications', epoch: 4 });
    expect(kept.activePane).toBe(1);
    expect(routeKey(activeView(kept))).toBe('page:p8');
  });

  it('drops a missing item\'s steps only while the pane still shows the view the restore checked', () => {
    const state = run(open(item), open(agent));
    const shown = activeView(state);
    expect(after(state, { type: 'dropMissing', pane: 0, expectedRoute: { ...shown } })).toBe(state);
    const dropped = after(state, { type: 'dropMissing', pane: 0, expectedRoute: shown });
    expect(steps(dropped)).toEqual(['welcome', 'workItem:w12']);
    expect(dropped.panes[0].index).toBe(1);
  });

  it(`keeps at most ${KEPT_VIEWS} views of a pane mounted, the shown one first, and only views of its own history`, () => {
    const pages = Array.from({ length: KEPT_VIEWS + 2 }, (_, at): WorkspaceRoute => ({ kind: 'page', id: 'p' + at }));
    const state = run(...pages.map(route => open(route)));
    expect(state.panes[0].shown).toEqual(pages.slice(-KEPT_VIEWS).reverse().map(routeKey));
    const back = after(state, { type: 'history', delta: -1 });
    expect(back.panes[0].shown[0]).toBe(routeKey(pages.at(-2)!));
    expect(back.panes[0].shown).toContain(routeKey(pages.at(-1)!));
    const branched = after(back, open(item));
    expect(branched.panes[0].shown).not.toContain(routeKey(pages.at(-1)!));
    expect(branched.panes[0].shown[0]).toBe('workItem:w12');
    /* A view moved to the other pane leaves the first pane's mounted views. */
    const moved = after(run(open(item), open(agent)), open(agent, { otherPane: true }));
    expect(moved.panes[0].shown).toEqual(['workItem:w12', 'welcome']);
    expect(moved.panes[1].shown).toEqual(['agent:a3']);
  });

  it('restores each pane\'s history with only its shown view mounted, and steps the second pane away from an item the first shows', () => {
    const restored = restoredLayout({
      panes: [{ history: [item, agent], index: 1 }, { history: [page, agent], index: 1 }], activePane: 1, splitFraction: .4,
    });
    expect(restored.panes.map(pane => pane.shown)).toEqual([['agent:a3'], ['page:p8']]);
    expect(steps(restored, 1)).toEqual(['page:p8']);
    expect(restored).toMatchObject({ activePane: 1, splitFraction: .4 });
  });

  describe("a coordinator's agent steps", () => {
    const projects: ReadonlyMap<string, string> = new Map([['coord', 'p1']]);
    const rewrite: WorkspaceAction = { type: 'coordinatorSteps', projects };
    const coordinatorAgent: WorkspaceRoute = { kind: 'agent', id: 'coord' };
    const coordinatorTerminal: WorkspaceRoute = { kind: 'agent', id: 'coord', section: 'terminal' };

    it('become its page in every step of the history, a Terminal step on its Terminal, and the pane keeps its place', () => {
      const state = after(run(open(item), open(coordinatorTerminal), open(agent), open(coordinatorAgent)), { type: 'history', delta: -1 });
      expect(activeView(state)).toBe(agent);
      const next = after(state, rewrite);
      expect(steps(next)).toEqual(['welcome', 'workItem:w12', 'coordinator:p1', 'agent:a3', 'coordinator:p1']);
      expect(next.panes[0].history[2]).toEqual({ kind: 'coordinator', projectId: 'p1', section: 'terminal' });
      expect(next.panes[0].history[4]).toEqual({ kind: 'coordinator', projectId: 'p1' });
      expect(activeView(next)).toBe(agent);
      expect(next.panes[0].shown).not.toContain('agent:coord');
      expect(activeView(after(next, { type: 'history', delta: -1 }))).toEqual({ kind: 'coordinator', projectId: 'p1', section: 'terminal' });
    });

    it('merge into the coordinator page step beside them at the same place', () => {
      const next = after(run(open({ kind: 'coordinator', projectId: 'p1' }), open(coordinatorAgent)), rewrite);
      expect(steps(next)).toEqual(['welcome', 'coordinator:p1']);
    });

    it("leave the other pane's coordinator page alone, and the pane the user isn't in steps away from it", () => {
      const restored = restoredLayout({
        panes: [{ history: [item, { kind: 'coordinator', projectId: 'p1', section: 'terminal' }], index: 1 },
          { history: [page, coordinatorAgent], index: 1 }],
        activePane: 0, splitFraction: .5,
      });
      const next = after(restored, rewrite);
      expect(activeView(next)).toEqual({ kind: 'coordinator', projectId: 'p1', section: 'terminal' });
      expect(steps(next, 1)).toEqual(['page:p8']);
      expect(next.panes.map(pane => routeKey(currentView(pane)))).toEqual(['coordinator:p1', 'page:p8']);
    });

    it('change nothing when no step shows a coordinator', () => {
      const state = run(open(item), open(agent));
      expect(after(state, rewrite)).toBe(state);
      expect(after(state, { type: 'coordinatorSteps', projects: new Map() })).toBe(state);
    });
  });
});

describe("a work item page's tab", () => {
  const tab = (state: WorkspaceLayout, pane: number, workItemId: string, next: 'terminal' | 'activity' = 'terminal'): WorkspaceLayout =>
    after(state, { type: 'workItemTab', pane, workItemId, tab: next });

  it('stays on the step the pane shows, in place, with no new step', () => {
    const state = run(open(item));
    const next = tab(state, 0, 'w12');
    expect(steps(next)).toEqual(steps(state));
    expect(next.panes[0].index).toBe(state.panes[0].index);
    expect(activeView(next)).toEqual({ kind: 'workItem', id: 'w12', tab: 'terminal' });
    expect(tab(next, 0, 'w12')).toBe(next);
    /* Back and an open of the same work item keep the tab on its step. */
    expect(activeView(after(next, open(item)))).toEqual({ kind: 'workItem', id: 'w12', tab: 'terminal' });
  });

  it('changes nothing once the pane shows another view, or in a pane that does not exist', () => {
    const state = run(open(item), open(other));
    expect(tab(state, 0, 'w12')).toBe(state);
    expect(tab(state, 1, 'w13')).toBe(state);
    const onPage = run(open(page));
    expect(tab(onPage, 0, 'p8')).toBe(onPage);
  });

  it('comes back on its Terminal tab after a relaunch, through the saved layout', () => {
    const left = tab(run(open(item), open(page, { otherPane: true })), 0, 'w12');
    const restored = restoredLayout(savedWorkspace(JSON.parse(JSON.stringify(savedWorkspace(left)))));
    expect(currentView(restored.panes[0])).toEqual({ kind: 'workItem', id: 'w12', tab: 'terminal' });
    expect(currentView(restored.panes[1])).toEqual(page);
  });
});
