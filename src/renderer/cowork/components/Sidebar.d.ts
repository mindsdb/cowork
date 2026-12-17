import type { ReactElement, ReactNode } from 'react';

import type { WorkspaceMode } from './WorkspaceModeSwitch';

/** The props a typed caller passes; Sidebar.jsx takes many more, all optional here. */
export interface SidebarProps {
  tasks?: unknown[];
  onNavigate?: (key: string) => void;
  showWorkspaceSwitch?: boolean;
  activeWorkspace?: WorkspaceMode;
  onWorkspaceChange?: (next: WorkspaceMode) => void;
  showFactory?: boolean;
  factoryDot?: boolean;
  factoryBody?: ReactNode;
  factoryFoot?: ReactNode;
  factoryRail?: ReactNode;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  [prop: string]: unknown;
}

declare function Sidebar(props: SidebarProps): ReactElement;
export default Sidebar;
