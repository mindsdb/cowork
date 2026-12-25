import { useCallback, useMemo, useState } from 'react';
import { sameSavedWorkspace, type WorkItemTab } from '../../../../shared/factory-workspace';
import {
  activeView, initialWorkspace, workspaceReducer, type OpenOptions, type WorkspaceAction,
  type WorkspaceLayout, type WorkspaceRoute,
} from './workspaceModel';

function newWorkspace(storeKey?: string) {
  return { storeKey, generation: {}, layout: initialWorkspace(), pending: [] as WorkspaceAction[] | null };
}

/** Each account has its own workspace and its own pending disk read. */
export function useWorkspaceTabs(storeKey?: string) {
  const [record, setRecord] = useState(() => newWorkspace(storeKey));
  const current = record.storeKey === storeKey ? record : newWorkspace(storeKey);
  if (current !== record) setRecord(current);
  const { generation, layout } = current;
  const dispatch = useCallback((action: WorkspaceAction) => {
    setRecord(previous => {
      if (previous.generation !== generation) return previous;
      const next = workspaceReducer(previous.layout, action);
      /* An open during the read counts even when its view already shows, since
         the saved layout can put another view in front. */
      if (next === previous.layout && !(previous.pending && action.type === 'open')) return previous;
      return { ...previous, layout: next, pending: previous.pending && [...previous.pending, action] };
    });
  }, [generation]);
  const restoreLayout = useCallback((saved: WorkspaceLayout) => {
    setRecord(previous => {
      if (previous.generation !== generation || previous.pending === null) return previous;
      /* User actions during the read win over the saved selection and order. */
      const replayed = previous.pending.reduce(workspaceReducer, saved);
      const next = sameSavedWorkspace(replayed, previous.layout) ? previous.layout : replayed;
      return { ...previous, layout: next, pending: null };
    });
  }, [generation]);
  const replaceLayout = useCallback((next: WorkspaceLayout) => {
    setRecord(previous => previous.generation === generation ? { ...previous, layout: next } : previous);
  }, [generation]);
  const actions = useMemo(() => ({
    replaceLayout, restoreLayout,
    open: (route: WorkspaceRoute, options?: OpenOptions) => dispatch({ type: 'open', route, options }),
    focus: (key: string) => dispatch({ type: 'focus', key }),
    history: (delta: -1 | 1, key?: string) => dispatch({ type: 'history', delta, key }),
    goTo: (key: string, index: number) => dispatch({ type: 'goTo', key, index }),
    dropMissing: (key: string, expectedRoute: WorkspaceRoute) => dispatch({ type: 'dropMissing', key, expectedRoute }),
    workItemTab: (key: string, workItemId: string, tab: WorkItemTab) => dispatch({ type: 'workItemTab', key, workItemId, tab }),
    closeMissing: (key: string) => dispatch({ type: 'closeMissing', key }),
    close: (key?: string) => dispatch({ type: 'close', key }),
    reopen: (key?: string) => dispatch({ type: 'reopen', key }),
    move: (key: string, beforeKey: string | null) => dispatch({ type: 'move', key, beforeKey }),
    cycle: (delta: -1 | 1) => dispatch({ type: 'cycle', delta }),
    removePage: (id: string) => dispatch({ type: 'removePage', id }),
    expireNotifications: (epoch?: number) => dispatch({ type: 'expireNotifications', epoch }),
    resolveOwners: (owners: ReadonlyMap<string, string | null>, coordinators: ReadonlyMap<string, string>) =>
      dispatch({ type: 'resolveOwners', owners, coordinators }),
  }), [dispatch, replaceLayout, restoreLayout]);
  return { ...actions, layout, route: activeView(layout) };
}
export type WorkspaceTabs = ReturnType<typeof useWorkspaceTabs>;
