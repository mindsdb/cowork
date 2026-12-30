import { createContext } from 'react';
import type { ConnectorConnection } from '../api';

// A renderer can update before its sidecar. Only the unified store advertises
// shared creation and settings, and desktop connection choices stay local.
export const UnifiedProjectsContext = createContext<{
  enabled: boolean;
  connections: ConnectorConnection[];
  accountScope?: string;
  /* The sidecar serves Factory, so a project's page opens Factory's Project settings. */
  factoryAvailable?: boolean;
  onOpenProjectKinds?: (projectId: string) => void;
  projectSettingsSuspended?: boolean;
  /* Set while Project settings waits behind a sign-in tab (useWaitForSignInTab); a click that asks for them calls it. */
  endSignInWait?: (() => void) | null;
}>({
  enabled: false,
  connections: [],
});
