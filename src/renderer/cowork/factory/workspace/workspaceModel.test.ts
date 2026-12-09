import { describe, expect, it } from 'vitest';
import { initialWorkspace, selectedTab, workspaceReducer, type WorkspaceAction, type WorkspaceRoute } from './workspaceModel';

const item: WorkspaceRoute = { kind: 'workItem', id: 'w12' };
const agent: WorkspaceRoute = { kind: 'agent', id: 'a3' };
const page: WorkspaceRoute = { kind: 'page', id: 'p8' };
const open = (route: WorkspaceRoute, options = {}): WorkspaceAction => ({ type: 'open', route, options });
const run = (...actions: WorkspaceAction[]) => actions.reduce(workspaceReducer, initialWorkspace());

describe('Factory workspace', () => {
  it('focuses a standalone tab across panes and moves an already-open Cmd-click target with its history', () => {
    const state = run(open(page), open({ ...page, heading: 'cost' }), open(item, { otherPane: true }), open(page));
    expect(state.activePane).toBe(0);
    const moved = workspaceReducer(state, open(page, { otherPane: true }));
    expect(moved.activePane).toBe(1);
    expect(moved.panes[0].tabs.map(tab => tab.key)).toEqual(['welcome']);
    expect(selectedTab(moved)).toMatchObject({ key: 'page:p8', index: 1, history: [page, { ...page, heading: 'cost' }] });
    expect(selectedTab(state)?.key).toBe('page:p8');
  });

  it('keeps child navigation local to the work item, retaining its own history when a standalone agent opens', () => {
    const state = run(open(item), open(agent, { inPlace: true }), open(agent), open(item), { type: 'history', delta: -1 });
    expect(state.panes[0].tabs.map(tab => tab.key)).toEqual(['welcome', 'workItem:w12', 'agent:a3']);
    expect(selectedTab(state)).toMatchObject({ key: 'workItem:w12', index: 0, history: [item, agent] });
    expect(selectedTab(workspaceReducer(state, { type: 'history', delta: 1 }))?.index).toBe(1);
    const branch = workspaceReducer(state, open(page, { inPlace: true }));
    expect(selectedTab(branch)?.history).toEqual([item, page]);
  });

  it('delivers a repeated explicit address with a new route identity and one history entry', () => {
    const link = { ...page, line: 6 };
    const state = run(open(link));
    const repeated = { ...link };
    const next = workspaceReducer(state, open(repeated));
    expect(selectedTab(next)?.history).toHaveLength(1);
    expect(selectedTab(next)?.history[0]).toBe(repeated);
  });

  it('returns an open item to its root for a new notification', () => {
    const state = run(open(item), open(agent, { inPlace: true }), open(item, { atRoot: true }));
    expect(selectedTab(state)).toMatchObject({ index: 0, history: [item, agent] });
  });

  it('keeps one Start tab and honors a new source project on reopen', () => {
    const state = run(open({ kind: 'start', projectId: 'p1' }), open(item), open({ kind: 'start', projectId: 'p2' }));
    expect(state.panes[0].tabs.filter(tab => tab.key === 'start')).toHaveLength(1);
    expect(selectedTab(state)?.history[0].projectId).toBe('p2');
  });

  it('focuses the previously active tab across panes on close and removes the last empty pane', () => {
    const state = run(open(item), open(page, { otherPane: true }), open(item), open(page), { type: 'close' });
    expect(state.panes).toHaveLength(1);
    expect(selectedTab(state)?.key).toBe('workItem:w12');
    expect(workspaceReducer(state, { type: 'close', key: 'welcome' }).panes[0].active).toBe('workItem:w12');
  });

  it('returns to the left work item after closing a note opened there by Cmd-click from the right reader', () => {
    const note: WorkspaceRoute = { kind: 'page', id: 'note' };
    const state = run(open(item), open(page, { otherPane: true }), open(note, { otherPane: true, sourceKey: 'page:p8' }), { type: 'close' });
    expect(state.activePane).toBe(0);
    expect(state.panes.map(pane => pane.active)).toEqual(['workItem:w12', 'page:p8']);
  });

  it('opens from the initiating pane and ignores callbacks after the source tab closes', () => {
    const state = run(open(item), open(agent, { otherPane: true }), open(page, { sourceKey: 'workItem:w12', otherPane: true }));
    expect(state.panes[1].active).toBe('page:p8');
    const closed = workspaceReducer(state, { type: 'close', key: 'workItem:w12' });
    expect(workspaceReducer(closed, open(agent, { sourceKey: 'workItem:w12' }))).toBe(closed);
  });

  it('allows a tab to create the second pane by drag and bounds its resize', () => {
    const state = run(open(item), { type: 'move', key: 'workItem:w12', pane: 1 }, { type: 'resize', fraction: 1.2 });
    expect(state.panes.map(pane => pane.active)).toEqual(['welcome', 'workItem:w12']);
    expect(state.splitFraction).toBe(.8);
  });
  it('returns to the previously focused pane after closing an existing refocused tab', () => {
    const state = run(open(item), open(agent), open(page, { otherPane: true }), open(item), { type: 'close' });
    expect(selectedTab(state)?.key).toBe('page:p8');
    expect(state.panes[0].active).toBe('agent:a3');
  });

  it('removes a trashed page from both panes and retains other Back and Forward entries', () => {
    const elsewhere: WorkspaceRoute = { kind: 'page', id: 'next' };
    const state = run(open(item), open(agent, { inPlace: true }), open(page, { inPlace: true }),
      open(elsewhere, { inPlace: true }), { type: 'history', delta: -1 }, open(page, { otherPane: true }),
      { type: 'removePage', id: 'p8' });
    expect(selectedTab(state)).toMatchObject({ key: 'workItem:w12', history: [item, agent, elsewhere], index: 1 });
    expect(state.panes).toHaveLength(1);
  });

  it('discards an obsolete deep link while retaining the active pane and valid notifications', () => {
    const target = { kind: 'work-item' as const, workItemId: 'w12', storeEpoch: 3 };
    const start = run(open({ ...item, notification: target }));
    expect(workspaceReducer(start, { type: 'expireNotifications', epoch: 3 })).toBe(start);
    const ended = workspaceReducer(start, { type: 'expireNotifications', epoch: 4 });
    expect(selectedTab(ended)?.key).toBe('inbox');
    expect(ended.panes[0].tabs.map(tab => tab.key)).toEqual(['welcome', 'inbox']);
    const activePage = workspaceReducer(start, open(page, { otherPane: true }));
    expect(selectedTab(workspaceReducer(activePage, { type: 'expireNotifications', epoch: 4 }))?.key).toBe('page:p8');
  });

});
