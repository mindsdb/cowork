import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { factoryWorkspace } from '../../../platform/host';
import { savedWorkspace, type WorkspaceMode } from '../../../../shared/factory-workspace';
import { dialogOwnsFactoryKeys } from '../keys/factoryKeys';
import { initialWorkspace, selectedTab, workspaceReducer, type WorkspaceLayout } from './workspaceModel';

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
  restoredKeys: string[];
  mode?: WorkspaceMode;
  /** The account has no saved Factory window yet. */
  fresh: boolean;
  initialContents: string;
}

const NO_TABS: string[] = [];

/* A notification or a sidebar click can arrive before the desktop read. Replay
   those freshly opened tabs over the saved layout and keep the new destination selected. */
function includeEarlyOpens(saved: WorkspaceLayout, current: WorkspaceLayout) {
  let layout = saved;
  const splitEarly = current.panes.length === 2;
  if (splitEarly) layout = workspaceReducer(layout, { type: 'split' });
  for (const [index, pane] of current.panes.entries()) {
    for (const tab of pane.tabs) {
      if (tab.key === 'welcome') continue;
      layout = workspaceReducer(layout, { type: 'open', route: tab.history[0], options: { atRoot: true } });
      if (splitEarly) layout = workspaceReducer(layout, { type: 'move', key: tab.key, pane: index });
      for (const route of tab.history.slice(1, tab.index + 1)) {
        layout = workspaceReducer(layout, { type: 'open', route, options: { inPlace: true } });
      }
    }
    if (splitEarly && pane.active && pane.active !== 'welcome') {
      layout = workspaceReducer(layout, { type: 'focus', pane: index, key: pane.active });
    }
  }
  if (splitEarly) {
    layout = workspaceReducer(layout, { type: 'focus', pane: current.activePane });
  } else {
    const active = selectedTab(current);
    if (active && active.key !== 'welcome') {
      const pane = layout.panes.findIndex(group => group.tabs.some(tab => tab.key === active.key));
      layout = workspaceReducer(layout, { type: 'focus', pane, key: active.key });
    }
  }
  return layout;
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
        const { mode, ...tabLayout } = contents;
        const keys = saved?.panes.flatMap(pane => pane.tabs.map(tab => tab.key)) ?? [];
        if (saved) live.current.replaceLayout(includeEarlyOpens(tabLayout, live.current.layout));
        setLoaded({ attempt, scope, mode, fresh: !saved, restoredKeys: keys, initialContents: JSON.stringify(savedWorkspace(contents)) });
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
    /* True once the read finds no saved Factory window for the account: a
       fresh home, which opens on Factory. */
    fresh: Boolean(ready && loaded.fresh),
    ready: Boolean(ready),
    /* Null while the saved layout loads, so the restore toast waits for the
       Factory tabs it should count. */
    restoredKeys: ready ? loaded.restoredKeys : loading ? null : NO_TABS,
    failed: Boolean(failed),
    retry,
  };
}

/** Keep the native menu accelerator for other workspaces, settings and windows. */
export function useNativeWorkspaceClose(active: boolean, closeActiveTab: () => void) {
  const close = useRef(closeActiveTab);
  useLayoutEffect(() => { close.current = closeActiveTab; }, [closeActiveTab]);
  useLayoutEffect(() => {
    const bridge = factoryWorkspace;
    if (!bridge || !active) return;
    const unsubscribe = bridge.onCloseTab(() => {
      if (!dialogOwnsFactoryKeys(document.activeElement)) close.current();
    });
    void bridge.captureClose(true).catch(() => {});
    return () => {
      unsubscribe();
      void bridge.captureClose(false).catch(() => {});
    };
  }, [active]);
}
