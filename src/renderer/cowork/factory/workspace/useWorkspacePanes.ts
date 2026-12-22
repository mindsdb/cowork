import { useCallback, useMemo, useState } from 'react';
import type { WorkItemTab } from '../../../../shared/factory-workspace';
import {
  activeView, initialWorkspace, workspaceReducer, type OpenOptions, type WorkspaceAction,
  type WorkspaceLayout, type WorkspaceRoute,
} from './workspaceModel';

/** The workspace's panes for one account: each pane's history, and the actions that move them. */
export function useWorkspacePanes(storeKey?: string) {
  const [record, setRecord] = useState(() => ({ storeKey, generation: {}, layout: initialWorkspace() }));
  let { layout, generation } = record;
  if (record.storeKey !== storeKey) {
    layout = initialWorkspace();
    generation = {};
    setRecord({ storeKey, generation, layout });
  }
  /* A late callback from a previous account must never navigate or overwrite the current one. */
  const dispatch = useCallback((action: WorkspaceAction) => {
    setRecord(previous => {
      if (previous.generation !== generation) return previous;
      const next = workspaceReducer(previous.layout, action);
      return next === previous.layout ? previous : { ...previous, layout: next };
    });
  }, [generation]);
  const replaceLayout = useCallback((next: WorkspaceLayout) => {
    setRecord(previous => previous.generation === generation ? { ...previous, layout: next } : previous);
  }, [generation]);
  const actions = useMemo(() => ({
    replaceLayout,
    dropMissing: (pane: number, expectedRoute: WorkspaceRoute) => dispatch({ type: 'dropMissing', pane, expectedRoute }),
    workItemTab: (pane: number, workItemId: string, tab: WorkItemTab) => dispatch({ type: 'workItemTab', pane, workItemId, tab }),
    open: (route: WorkspaceRoute, options: OpenOptions = {}) => dispatch({ type: 'open', route, options }),
    focus: (pane: number) => dispatch({ type: 'focus', pane }),
    history: (delta: -1 | 1, pane?: number) => dispatch({ type: 'history', delta, pane }),
    goTo: (pane: number, index: number) => dispatch({ type: 'goTo', pane, index }),
    split: () => dispatch({ type: 'split' }),
    closeSecondPane: () => dispatch({ type: 'closeSecondPane' }),
    removePage: (id: string) => dispatch({ type: 'removePage', id }),
    expireNotifications: (epoch: number) => dispatch({ type: 'expireNotifications', epoch }),
    resize: (fraction: number) => dispatch({ type: 'resize', fraction }),
    coordinatorSteps: (projects: ReadonlyMap<string, string>) => dispatch({ type: 'coordinatorSteps', projects }),
  }), [dispatch, replaceLayout]);
  return { ...actions, layout, route: activeView(layout) };
}
export type WorkspacePanes = ReturnType<typeof useWorkspacePanes>;
