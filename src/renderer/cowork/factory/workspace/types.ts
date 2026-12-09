import type { ReactElement, ReactNode } from 'react';

import type { WorkspaceTabs } from './useWorkspaceTabs';
import type { OpenOptions, WorkspaceRoute } from './workspaceModel';

/** The side bar rows that open something. Coordinator opens a panel beside the page, not a view. */
export type FactoryRow = 'inbox' | 'agents' | 'library' | 'coordinator';

/** A view a row opens in the main pane. */
export type FactoryPage = Exclude<FactoryRow, 'coordinator'>;

/** What the main pane shows: the Welcome tab, or one row's view. */
export type FactoryView = 'welcome' | FactoryPage;

/**
 * The views on this build. A view's own ticket adds its entry with one line; a row whose
 * entry is missing shows disabled and opens nothing. A true entry advertises a feature whose content comes from the tab host.
 */
export type FactoryViews = Partial<Record<FactoryPage, ReactElement | true>>;

/** Whether a row's view is on this build. */
export function hasView(views: FactoryViews, page: FactoryPage): boolean {
  return views[page] != null;
}

/** A count that isn't read yet shows nothing, and a count of 0 shows nothing too. */
export interface FactoryCounts {
  /** Open asks: the Inbox row's count and the amber dot on Factory in the switch. */
  openAsks?: number | null;
  /** Running agents: the Agents row's count. */
  agents?: number | null;
}

export interface FactorySideBarProps {
  /** The current main-pane view, so its row shows as open. */
  view: FactoryView;
  views: FactoryViews;
  counts?: FactoryCounts;
  /** Opens a row's view in the main pane. Called only for rows whose view is on the build. */
  onOpen: (view: FactoryPage) => void;
  /** Overrides whether a row shows as open, for a view with pages of its own, such as the Inbox's list. */
  rowActive?: Partial<Record<FactoryPage, boolean>>;
  /** Start work, from the Start box's ticket. Absent: no Start work item. */
  onStartWork?: () => void;
  /** Opens the coordinator's panel beside the current page. Absent: the row is disabled. */
  onOpenCoordinator?: () => void;
  /** Whether the coordinator's panel is open, so its row shows as pressed. */
  coordinatorOpen?: boolean;
  /** The Inbox's groups, from the Inbox's ticket. Absent: the slot renders nothing. */
  groups?: ReactNode;
}

export interface TabRenderContext {
  pane: number;
  tabKey: string;
  pageOpen?: number;
  visible: boolean;
  active: boolean;
  open: (route: WorkspaceRoute, options?: OpenOptions) => void;
  close: () => void;
  removePage: (id: string) => void;
}

export interface FactoryWorkspaceProps {
  tabs: WorkspaceTabs;
  renderRoute: (route: WorkspaceRoute, context: TabRenderContext) => ReactNode;
  describeRoute?: (route: WorkspaceRoute) => { title?: string; state?: string; breadcrumb?: string } | undefined;
  keysActive?: boolean;
  onOpenList?: (list: FactoryPage) => void;
  onToggleSidebar?: () => void;
  onOpenSearch?: () => void;
  onStartWork?: () => void;
  modeSwitch?: ReactNode;
  startBox?: ReactNode;
  coordinator?: ReactNode;
  terminal?: ReactNode;
  /* Whether the workspace's mode panel shows. App keeps the workspace
     mounted, hidden, while another workspace mode is on screen. */
  shown?: boolean;
}
