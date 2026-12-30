import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { factoryWorkspace } from '../../../platform/host';
import { savedWorkspace, type WorkspaceMode } from '../../../../shared/factory-workspace';
import { dialogOwnsFactoryKeys, terminalOwnsCtrlKeys } from '../keys/factoryKeys';
import { initialWorkspace, restoredLayout, type WorkspaceLayout } from './workspaceModel';

interface RestoreOptions {
  enabled: boolean;
  persistable?: WorkspaceLayout;
  selectedMode?: WorkspaceMode;
  scopeKey?: string | null;
  layout: WorkspaceLayout;
  restoreLayout: (layout: WorkspaceLayout) => void;
}

interface Loaded {
  attempt: object;
  scope: string;
  /* Only work-item tabs count in the relaunch toast. */
  restoredTabs: readonly string[];
  mode?: WorkspaceMode;
  initialContents: string;
}

const NO_RESTORED_TABS: readonly string[] = [];

export function useWorkspaceRestore({ enabled, scopeKey, layout, persistable = layout, selectedMode, restoreLayout }: RestoreOptions) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [readFailure, setReadFailure] = useState<object | null>(null);
  const [writeFailure, setWriteFailure] = useState<Loaded | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [writeAttempt, setWriteAttempt] = useState(0);
  const attempt = useMemo(() => ({ scopeKey, enabled, readAttempt }), [scopeKey, enabled, readAttempt]);
  const submitted = useRef<{ lease: Loaded; contents: string } | null>(null);
  const hydrate = useRef(restoreLayout);
  useLayoutEffect(() => { hydrate.current = restoreLayout; }, [restoreLayout]);

  useEffect(() => {
    let cancelled = false;
    if (attempt.enabled && factoryWorkspace) {
      void factoryWorkspace.read().then(({ scope, layout: saved }) => {
        if (cancelled) return;
        const contents = savedWorkspace(saved ?? initialWorkspace());
        const restoredTabs = contents.tabs.slice(1).map(tab => tab.key);
        hydrate.current(restoredLayout(contents));
        setLoaded({ attempt, scope, mode: contents.mode, restoredTabs, initialContents: JSON.stringify(contents) });
      }).catch(() => { if (!cancelled) setReadFailure(attempt); });
    } else hydrate.current(initialWorkspace());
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
       work-item tabs it should count. */
    restoredTabs: ready ? loaded.restoredTabs : loading ? null : NO_RESTORED_TABS,
    failed: Boolean(failed),
    retry,
  };
}

/** Takes desktop main's close chord, which closes the active work-item tab, while Factory shows. Other workspaces, settings and windows keep the native menu accelerator. Off a Mac, a focused terminal gets Ctrl+W, so main takes the chord only while focus is elsewhere, and is told that a terminal has focus. */
export function useNativeWorkspaceClose(active: boolean, closeActiveTab: () => void) {
  const close = useRef(closeActiveTab);
  useLayoutEffect(() => { close.current = closeActiveTab; }, [closeActiveTab]);
  useLayoutEffect(() => {
    const bridge = factoryWorkspace;
    if (!bridge || !active) return;
    const unsubscribe = bridge.onCloseTab(() => {
      if (!dialogOwnsFactoryKeys(document.activeElement)) close.current();
    });
    let inTerminal: boolean | null = null;
    const follow = (focused: EventTarget | null) => {
      const next = terminalOwnsCtrlKeys(focused);
      if (next === inTerminal) return;
      inTerminal = next;
      void (next ? bridge.captureClose(false, true) : bridge.captureClose(true)).catch(() => {});
    };
    follow(document.activeElement);
    const followFocus = (event: FocusEvent) => follow(event.type === 'focusout' ? event.relatedTarget : event.target);
    document.addEventListener('focusin', followFocus);
    document.addEventListener('focusout', followFocus);
    return () => {
      document.removeEventListener('focusin', followFocus);
      document.removeEventListener('focusout', followFocus);
      unsubscribe();
      void bridge.captureClose(false).catch(() => {});
    };
  }, [active]);
}
