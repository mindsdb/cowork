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
  return restoredLayout({ tabs: [{ key: 'home', history, index: history.length - 1 }], activeTab: 'home' });
}
function withBackgroundTab(first: WorkspaceRoute, second: WorkspaceRoute) {
  return restoredLayout({ tabs: [{ key: 'home', history: [second], index: 0 }, { key: 'workItem:1', history: [first], index: 0 }], activeTab: 'home' });
}

describe('agentsInView', () => {
  it("names the agent a single pane shows, and nothing for a step back in the pane's history", () => {
    expect(agentsInView(single(item, build), true, sessions)).toEqual(['build-1']);
    expect(agentsInView(single(build, item), true, sessions)).toEqual([]);
  });

  it("reports only the active agent or coordinator while another tab has an agent open", () => {
    expect(agentsInView(withBackgroundTab(item, build), true, sessions)).toEqual(['build-1']);
    expect(agentsInView(withBackgroundTab(review, coordinator), true, sessions)).toEqual(['coord-1']);
    const tabs = [
      { key: 'home', history: [{ kind: 'inbox' as const }], index: 0 },
      { key: 'workItem:1', history: [{ ...build, workItemId: '1' }], index: 0 },
      { key: 'workItem:2', history: [{ ...review, workItemId: '2' }], index: 0 },
    ];
    expect(agentsInView(restoredLayout({ tabs, activeTab: 'workItem:1' }), true, sessions)).toEqual(['build-1']);
    expect(agentsInView(restoredLayout({ tabs, activeTab: 'workItem:2' }), true, sessions)).toEqual(['review-1']);
  });

  it('names nothing while Factory is off screen', () => {
    expect(agentsInView(withBackgroundTab(build, review), false, sessions)).toEqual([]);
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
    /* The first report goes even when it is empty: the sidecar may hold the list of a document before a reload. */
    expect(reportAgentsInView).toHaveBeenCalledExactlyOnceWith([]);
    rerender({ enabled: true, active: true, layout: single(item, build), sessions });
    rerender({ enabled: true, active: true, layout: single(item, build), sessions: [...sessions] });
    expect(reportAgentsInView).toHaveBeenLastCalledWith(['build-1']);
    expect(reportAgentsInView).toHaveBeenCalledTimes(2);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(reportAgentsInView).toHaveBeenLastCalledWith(['build-1']);
    expect(reportAgentsInView).toHaveBeenCalledTimes(3);
    rerender({ enabled: true, active: false, layout: single(item, build), sessions });
    expect(reportAgentsInView).toHaveBeenLastCalledWith([]);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(reportAgentsInView).toHaveBeenCalledTimes(4);
  });

  it('sends the list again each time the event stream opens again, even an unchanged empty one', () => {
    const { rerender } = renderHook(props => useAgentsInView(props), {
      initialProps: { enabled: true, active: true, layout: single(item), sessions, streamOpens: 1 },
    });
    expect(reportAgentsInView).toHaveBeenCalledExactlyOnceWith([]);
    rerender({ enabled: true, active: true, layout: single(item), sessions, streamOpens: 2 });
    expect(reportAgentsInView).toHaveBeenCalledTimes(2);
    expect(reportAgentsInView).toHaveBeenLastCalledWith([]);
    rerender({ enabled: true, active: true, layout: single(build), sessions, streamOpens: 2 });
    rerender({ enabled: true, active: true, layout: single(build), sessions, streamOpens: 3 });
    expect(reportAgentsInView).toHaveBeenCalledTimes(4);
    expect(reportAgentsInView).toHaveBeenLastCalledWith(['build-1']);
  });

  it('sends the same list again after a report that failed', async () => {
    vi.mocked(reportAgentsInView).mockRejectedValueOnce(new Error('offline'));
    const { rerender } = renderHook(props => useAgentsInView(props), {
      initialProps: { enabled: true, active: true, layout: single(build), sessions },
    });
    expect(reportAgentsInView).toHaveBeenCalledExactlyOnceWith(['build-1']);
    await act(async () => {});
    rerender({ enabled: true, active: true, layout: single(build), sessions });
    expect(reportAgentsInView).toHaveBeenCalledTimes(2);
    expect(reportAgentsInView).toHaveBeenLastCalledWith(['build-1']);
    /* A report that landed holds until the list changes. */
    await act(async () => {});
    rerender({ enabled: true, active: true, layout: single(build), sessions });
    expect(reportAgentsInView).toHaveBeenCalledTimes(2);
  });

  it('sends a focus report from the listener, without rendering again', () => {
    let renders = 0;
    renderHook(() => {
      renders += 1;
      useAgentsInView({ enabled: true, active: true, layout: single(build), sessions });
    });
    const before = renders;
    act(() => { window.dispatchEvent(new Event('focus')); });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(reportAgentsInView).toHaveBeenCalledTimes(2);
    expect(renders).toBe(before);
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
