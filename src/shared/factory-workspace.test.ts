import { describe, expect, it } from 'vitest';
import { savedWorkspace } from './factory-workspace';

const layout = (route: Record<string, unknown>) => ({
  tabs: [{ key: 'home', history: [{ kind: 'welcome' }, route], index: 1 }], activeTab: 'home',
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
