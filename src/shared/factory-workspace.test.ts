import { describe, expect, it } from 'vitest';
import { savedWorkspace } from './factory-workspace';

const layout = (route: Record<string, unknown>) => ({
  tabs: [{ key: 'home', history: [{ kind: 'start' }, route], index: 1 }], activeTab: 'home',
});

describe("a saved layout's first tab", () => {
  it('opens a saved welcome step as New work item, on its project', () => {
    expect(savedWorkspace(layout({ kind: 'welcome' })).tabs[0].history[1]).toEqual({ kind: 'start' });
    expect(savedWorkspace(layout({ kind: 'welcome', projectId: 'p1' })).tabs[0].history[1]).toEqual({ kind: 'start', projectId: 'p1' });
  });

  it.each(['projects', 'connectors'])('keeps a %s step', kind => {
    expect(savedWorkspace(layout({ kind })).tabs[0].history[1]).toEqual({ kind });
  });

  it('refuses a step of a kind it does not know', () => {
    expect(() => savedWorkspace(layout({ kind: 'schedules' }))).toThrow('Invalid Factory workspace layout');
  });
});

describe("a saved layout's coordinator page", () => {
  it('keeps a coordinator step with its project and section', () => {
    expect(savedWorkspace(layout({ kind: 'coordinator', projectId: 'p1', section: 'terminal' })).tabs[0].history[1])
      .toEqual({ kind: 'coordinator', projectId: 'p1', section: 'terminal' });
  });

  it('refuses a coordinator step that names no project, since the page shows one project\'s coordinator', () => {
    expect(() => savedWorkspace(layout({ kind: 'coordinator' }))).toThrow('Invalid Factory workspace layout');
    expect(() => savedWorkspace(layout({ kind: 'coordinator', projectId: '' }))).toThrow('Invalid Factory workspace layout');
  });
});

describe("a saved layout's work item tab", () => {
  function savedSelection(route: Record<string, unknown>) {
    if (route.kind !== 'workItem') return savedWorkspace(layout(route)).tabs[0].history[1];
    return savedWorkspace({
      tabs: [
        { key: 'home', history: [{ kind: 'start' }], index: 0 },
        { key: 'workItem:w1', history: [route], index: 0 },
      ],
      activeTab: 'workItem:w1',
    }).tabs[1].history[0];
  }

  it('keeps the tab a work item step shows', () => {
    expect(savedSelection({ kind: 'workItem', id: 'w1', tab: 'terminal' }))
      .toEqual({ kind: 'workItem', id: 'w1', tab: 'terminal' });
  });

  it('drops a tab the page does not draw, or a tab on another kind of step, and keeps the step', () => {
    expect(savedSelection({ kind: 'workItem', id: 'w1', tab: 'logs' })).toEqual({ kind: 'workItem', id: 'w1' });
    expect(savedSelection({ kind: 'workItem', id: 'w1', tab: 3 })).toEqual({ kind: 'workItem', id: 'w1' });
    expect(savedSelection({ kind: 'page', id: 'p1', tab: 'terminal' })).toEqual({ kind: 'page', id: 'p1' });
  });

  it('reads a layout an older build saved with no tab', () => {
    expect(savedSelection({ kind: 'workItem', id: 'w1' })).toEqual({ kind: 'workItem', id: 'w1' });
  });
});
