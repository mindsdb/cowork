import { createContext } from 'react';
import type { ConnectorConnection } from '../api';

// A renderer can update before its sidecar. Only the unified store advertises
// shared creation and settings, and desktop connection choices stay local.
export const UnifiedProjectsContext = createContext<{
  enabled: boolean;
  connections: ConnectorConnection[];
  accountScope?: string;
  onOpenProjectKinds?: (projectId: string) => void;
  projectSettingsSuspended?: boolean;
}>({
  enabled: false,
  connections: [],
});
