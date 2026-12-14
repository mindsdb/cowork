import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agent, workItemUuid } from '../inbox/inboxFixtures';
import { reportAgentsInView } from '../workItems';
import { agentsInView, useAgentsInView } from './agentsInView';
import { restoredLayout, type WorkspaceRoute } from './workspaceModel';

vi.mock('../workItems', () => ({ reportAgentsInView: vi.fn() }));

const item: WorkspaceRoute = { kind: 'workItem', id: workItemUuid(1) };
const build: WorkspaceRoute = { kind: 'agent', id: 'build-1' };
const review: WorkspaceRoute = { kind: 'agent', id: 'review-1' };
const coordinator: WorkspaceRoute = { kind: 'coordinator', projectId: 'p1' };
const sessions = [
  agent('build-1', workItemUuid(1)),
  { ...agent('coord-1', null), flow_agent: 'coordinator' as const, project_id: 'p1' },
];

function single(...history: WorkspaceRoute[]) {
  return restoredLayout({ panes: [{ history, index: history.length - 1 }], activePane: 0, splitFraction: .5 });
}
function split(first: WorkspaceRoute, second: WorkspaceRoute) {
  return restoredLayout({ panes: [{ history: [first], index: 0 }, { history: [second], index: 0 }], activePane: 0, splitFraction: .5 });
}

describe('agentsInView', () => {
  it("names the agent a single pane shows, and nothing for a step back in the pane's history", () => {
    expect(agentsInView(single(item, build), true, sessions)).toEqual(['build-1']);
    expect(agentsInView(single(build, item), true, sessions)).toEqual([]);
  });

  it("names an agent shown in the second pane of a split, and the project's coordinator for its page", () => {
    expect(agentsInView(split(item, build), true, sessions)).toEqual(['build-1']);
    expect(agentsInView(split(review, coordinator), true, sessions)).toEqual(['coord-1', 'review-1']);
  });

  it('names nothing while Factory is off screen', () => {
    expect(agentsInView(split(build, review), false, sessions)).toEqual([]);
  });
});

describe('useAgentsInView', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(reportAgentsInView).mockResolvedValue();
  });
  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });

  it('reports each change once, an empty list when another mode is picked, and the list again on focus', async () => {
    const { rerender } = renderHook(props => useAgentsInView(props), {
      initialProps: { enabled: true, active: true, layout: single(item), sessions },
    });
    expect(reportAgentsInView).not.toHaveBeenCalled();
    rerender({ enabled: true, active: true, layout: single(item, build), sessions });
    rerender({ enabled: true, active: true, layout: single(item, build), sessions: [...sessions] });
    expect(reportAgentsInView).toHaveBeenCalledExactlyOnceWith(['build-1']);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(reportAgentsInView).toHaveBeenLastCalledWith(['build-1']);
    expect(reportAgentsInView).toHaveBeenCalledTimes(2);
    rerender({ enabled: true, active: false, layout: single(item, build), sessions });
    expect(reportAgentsInView).toHaveBeenLastCalledWith([]);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(reportAgentsInView).toHaveBeenCalledTimes(3);
  });

  it('reports an empty list while the window is hidden, and the agents again once it shows', () => {
    renderHook(() => useAgentsInView({ enabled: true, active: true, layout: single(build), sessions }));
    expect(reportAgentsInView).toHaveBeenLastCalledWith(['build-1']);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(reportAgentsInView).toHaveBeenLastCalledWith([]);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(reportAgentsInView).toHaveBeenLastCalledWith(['build-1']);
    expect(reportAgentsInView).toHaveBeenCalledTimes(3);
  });

  it('sends nothing while Factory is off or before the first snapshot', () => {
    const { rerender } = renderHook(props => useAgentsInView(props), {
      initialProps: { enabled: false, active: true, layout: single(build), sessions: sessions as typeof sessions | undefined },
    });
    rerender({ enabled: true, active: true, layout: single(build), sessions: undefined });
    expect(reportAgentsInView).not.toHaveBeenCalled();
  });
});
