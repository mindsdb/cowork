import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { factoryWorkspace } from '../../../platform/host';
import { savedWorkspace, type SavedWorkspace, type WorkspaceMode } from '../../../../shared/factory-workspace';
import { dialogOwnsFactoryKeys } from '../keys/factoryKeys';
import { initialWorkspace, restoredLayout, workspaceReducer, type WorkspaceLayout } from './workspaceModel';

interface RestoreOptions {
  enabled: boolean;
  persistable?: WorkspaceLayout;
  selectedMode?: WorkspaceMode;
  scopeKey?: string | null;
  layout: WorkspaceLayout;
  replaceLayout: (layout: WorkspaceLayout) => void;
}

interface Loaded {
  attempt: object;
  scope: string;
  /* The panes the last quit saved: none when nothing was saved. */
  restoredPanes: number;
  /* A saved pane showed a place of its own: a view other than the welcome or the Start box. */
  restoredPlace: boolean;
  mode?: WorkspaceMode;
  initialContents: string;
}

/* A notification or a side bar click can arrive before the desktop read.
   Replay the views opened since onto the saved layout, each in the pane it
   opened in, and keep the pane the user was in active. A saved layout that
   matches the live one keeps the live one, so its views keep their routes. */
function includeEarlyOpens(saved: WorkspaceLayout, current: WorkspaceLayout) {
  if (sameSaved(saved, current)) return current;
  const opened = current.panes.map(pane => pane.history.slice(0, pane.index + 1).filter(route => route.kind !== 'welcome'));
  if (!opened.some(steps => steps.length)) return saved;
  let layout = saved;
  opened.forEach((steps, index) => {
    for (const route of steps) {
      const options = index === 1 && layout.panes.length === 1 ? { otherPane: true, pane: 0 } : { pane: index };
      layout = workspaceReducer(layout, { type: 'open', route, options });
    }
  });
  return workspaceReducer(layout, { type: 'focus', pane: Math.min(current.activePane, layout.panes.length - 1) });
}

/* Whether a saved pane shows a place the user went to, which the coordinator's
   entry leaves on screen. The welcome and the Start box are where a fresh pane opens. */
function showsPlace(saved: SavedWorkspace | null): boolean {
  return saved?.panes.some(pane => {
    const kind = pane.history[pane.index].kind;
    return kind !== 'welcome' && kind !== 'start';
  }) ?? false;
}

function sameSaved(a: WorkspaceLayout, b: WorkspaceLayout) {
  try {
    return JSON.stringify(savedWorkspace(a)) === JSON.stringify(savedWorkspace(b));
  } catch {
    return false;
  }
}

export function useWorkspaceRestore({ enabled, scopeKey, layout, persistable = layout, selectedMode, replaceLayout }: RestoreOptions) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [readFailure, setReadFailure] = useState<object | null>(null);
  const [writeFailure, setWriteFailure] = useState<Loaded | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [writeAttempt, setWriteAttempt] = useState(0);
  const attempt = useMemo(() => ({ scopeKey, enabled, readAttempt }), [scopeKey, enabled, readAttempt]);
  const submitted = useRef<{ lease: Loaded; contents: string } | null>(null);
  const live = useRef({ layout, replaceLayout });
  useLayoutEffect(() => { live.current = { layout, replaceLayout }; }, [layout, replaceLayout]);

  useEffect(() => {
    let cancelled = false;
    if (attempt.enabled && factoryWorkspace) {
      void factoryWorkspace.read().then(({ scope, layout: saved }) => {
        if (cancelled) return;
        const contents = saved ?? savedWorkspace(initialWorkspace());
        const { mode, ...panes } = contents;
        if (saved) live.current.replaceLayout(includeEarlyOpens(restoredLayout(panes), live.current.layout));
        setLoaded({ attempt, scope, mode, restoredPanes: saved?.panes.length ?? 0, restoredPlace: showsPlace(saved),
          initialContents: JSON.stringify(savedWorkspace(contents)) });
      }).catch(() => { if (!cancelled) setReadFailure(attempt); });
    }
    return () => { cancelled = true; };
  }, [attempt]);

  const saved = useMemo(() => {
    if (!enabled || !loaded || loaded.attempt !== attempt || !factoryWorkspace) return undefined;
    try {
      return savedWorkspace({ ...persistable, mode: selectedMode ?? loaded.mode });
    } catch {
      return null;
    }
  }, [enabled, loaded, attempt, persistable, selectedMode]);
  useEffect(() => {
    if (!saved || !loaded || !factoryWorkspace) return;
    const contents = JSON.stringify(saved);
    const previous = submitted.current?.lease === loaded ? submitted.current.contents : loaded.initialContents;
    if (contents === previous) return;
    const request = { lease: loaded, contents };
    submitted.current = request;
    void factoryWorkspace.save(loaded.scope, saved).then(() => {
      if (submitted.current === request) setWriteFailure(null);
    }).catch(() => {
      if (submitted.current === request) setWriteFailure(loaded);
    });
  }, [saved, loaded, writeAttempt]);

  const retry = useCallback(() => {
    if (loaded && loaded.attempt === attempt) {
      submitted.current = { lease: loaded, contents: '' };
      setWriteAttempt(attempt => attempt + 1);
    } else setReadAttempt(attempt => attempt + 1);
  }, [loaded, attempt]);
  const ready = loaded && loaded.attempt === attempt;
  const failed = readFailure === attempt || (ready && (writeFailure === loaded || saved === null));
  const loading = Boolean(enabled && factoryWorkspace && !ready && !failed);
  return {
    loading,
    mode: ready ? loaded.mode : undefined,
    ready: Boolean(ready),
    /* Null while the saved layout loads, so the restore toast waits for the
       panes it should count. */
    restoredPanes: ready ? loaded.restoredPanes : loading ? null : 0,
    /* The read brought back a pane on a place of its own (showsPlace). False until the read answers. */
    restoredPlace: Boolean(ready && loaded.restoredPlace),
    failed: Boolean(failed),
    retry,
  };
}

/** Takes desktop main's close chord, which closes the second pane, while Factory shows. Other workspaces, settings and windows keep the native menu accelerator. */
export function useNativeWorkspaceClose(active: boolean, closeSecondPane: () => void) {
  const close = useRef(closeSecondPane);
  useLayoutEffect(() => { close.current = closeSecondPane; }, [closeSecondPane]);
  useLayoutEffect(() => {
    const bridge = factoryWorkspace;
    if (!bridge || !active) return;
    const unsubscribe = bridge.onClosePane(() => {
      if (!dialogOwnsFactoryKeys(document.activeElement)) close.current();
    });
    void bridge.captureClose(true).catch(() => {});
    return () => {
      unsubscribe();
      void bridge.captureClose(false).catch(() => {});
    };
  }, [active]);
}
