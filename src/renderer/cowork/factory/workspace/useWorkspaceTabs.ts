import { useCallback, useMemo, useState } from 'react';
import {
  initialWorkspace, selectedTab, workspaceReducer, type OpenOptions, type WorkspaceAction,
  type WorkspaceLayout, type WorkspaceRoute,
} from './workspaceModel';

export function useWorkspaceTabs(storeKey?: string) {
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
    reconcileRestore: (key: string, expectedRoute: WorkspaceRoute, remove: boolean) =>
      dispatch({ type: 'reconcileRestore', key, expectedRoute, remove }),
    open: (route: WorkspaceRoute, options: OpenOptions = {}) => dispatch({ type: 'open', route, options }),
    close: (key?: string) => dispatch({ type: 'close', key }),
    focus: (pane: number, key?: string) => dispatch({ type: 'focus', pane, key }),
    history: (delta: number, pane?: number) => dispatch({ type: 'history', delta, pane }),
    split: () => dispatch({ type: 'split' }),
    collapseEmpty: () => dispatch({ type: 'collapseEmpty' }),
    removePage: (id: string) => dispatch({ type: 'removePage', id }),
    expireNotifications: (epoch: number) => dispatch({ type: 'expireNotifications', epoch }),
    move: (key: string, pane: number) => dispatch({ type: 'move', key, pane }),
    resize: (fraction: number) => dispatch({ type: 'resize', fraction }),
  }), [dispatch, replaceLayout]);
  const tab = selectedTab(layout);
  const route = tab?.history[tab.index];
  return { ...actions, layout, route };
}
export type WorkspaceTabs = ReturnType<typeof useWorkspaceTabs>;
