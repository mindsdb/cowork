import { useCallback, useState, type Dispatch, type SetStateAction } from 'react';


export interface FactoryWorkspaceState {
  /** Factory is offered: Code mode is on and the sidecar answers the factory version route. */
  enabled: boolean;
  /** The panel has been picked once since Factory was last offered, and stays mounted. */
  mounted: boolean;
  /** Mounts the panel on its first pick. */
  mount: () => void;
}

interface Options {
  codeModeEnabled: boolean;
  /** The factory version route answered `version`. */
  factoryAvailable: boolean;
  /** The window's workspace setter, so Factory going away returns the window to Cowork. It must
   * belong to the component that calls this hook, since it is called while rendering. */
  setWorkspaceMode: Dispatch<SetStateAction<string>>;
}

/**
 * Factory's place in the window: whether it is offered and whether its panel
 * is mounted.
 *
 * Factory needs Code mode, since its agents run as Code mode engine sessions.
 * Code mode turning off, or the factory route going away, returns the window
 * to Cowork and unmounts the panel. The open view is kept, as Code keeps its
 * selected task, so a later pick reopens where the user left it.
 */
export function useFactoryWorkspace({ codeModeEnabled, factoryAvailable, setWorkspaceMode }: Options): FactoryWorkspaceState {
  const enabled = codeModeEnabled && factoryAvailable;
  const [mounted, setMounted] = useState(false);
  const mount = useCallback(() => setMounted(true), []);
  // Adjusted while rendering, not in an effect, so the frame that hides Factory
  // also unmounts it. The caller's component owns the workspace setter.
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled);
    if (!enabled) {
      setMounted(false);
      setWorkspaceMode((mode) => (mode === 'factory' ? 'cowork' : mode));
    }
  }
  return { enabled, mounted, mount };
}
