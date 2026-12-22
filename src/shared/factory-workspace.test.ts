import { describe, expect, it } from 'vitest';
import { savedWorkspace } from './factory-workspace';

const layout = (route: Record<string, unknown>) => ({
  panes: [{ history: [{ kind: 'welcome' }, route], index: 1 }], activePane: 0, splitFraction: 0.5,
});

describe("a saved layout's coordinator page", () => {
  it('keeps a coordinator step with its project and section', () => {
    expect(savedWorkspace(layout({ kind: 'coordinator', projectId: 'p1', section: 'terminal' })).panes[0].history[1])
      .toEqual({ kind: 'coordinator', projectId: 'p1', section: 'terminal' });
  });

  it('refuses a coordinator step that names no project, since the page shows one project\'s coordinator', () => {
    expect(() => savedWorkspace(layout({ kind: 'coordinator' }))).toThrow('Invalid Factory workspace layout');
    expect(() => savedWorkspace(layout({ kind: 'coordinator', projectId: '' }))).toThrow('Invalid Factory workspace layout');
  });
});

describe("a saved layout's work item tab", () => {
  it('keeps the tab a work item step shows', () => {
    expect(savedWorkspace(layout({ kind: 'workItem', id: 'w1', tab: 'terminal' })).panes[0].history[1])
      .toEqual({ kind: 'workItem', id: 'w1', tab: 'terminal' });
  });

  it('drops a tab the page does not draw, or a tab on another kind of step, and keeps the step', () => {
    expect(savedWorkspace(layout({ kind: 'workItem', id: 'w1', tab: 'logs' })).panes[0].history[1]).toEqual({ kind: 'workItem', id: 'w1' });
    expect(savedWorkspace(layout({ kind: 'workItem', id: 'w1', tab: 3 })).panes[0].history[1]).toEqual({ kind: 'workItem', id: 'w1' });
    expect(savedWorkspace(layout({ kind: 'page', id: 'p1', tab: 'terminal' })).panes[0].history[1]).toEqual({ kind: 'page', id: 'p1' });
  });

  it('reads a layout an older build saved with no tab', () => {
    expect(savedWorkspace(layout({ kind: 'workItem', id: 'w1' })).panes[0].history[1]).toEqual({ kind: 'workItem', id: 'w1' });
  });
});
