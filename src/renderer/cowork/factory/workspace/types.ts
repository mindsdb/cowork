import type { ComponentType, ReactElement, ReactNode } from 'react';
import type { LucideProps } from 'lucide-react';
import type { StatusTone } from '../../components/collection/StatusDot';
import type { WorkItemTab } from '../../../../shared/factory-workspace';

import type { WorkspaceTabs } from './useWorkspaceTabs';
import type { InboxEntry } from '../inbox/inboxModel';
import type { OpenOptions, WorkspaceRoute } from './workspaceModel';

/** The side bar rows that open something. Coordinator opens the Chat of a coordinator that waits on the user, else its project's coordinator page. */
export type FactoryRow = 'inbox' | 'agents' | 'library' | 'coordinator';

/** A list a row opens in the main area. */
export type FactoryPage = Exclude<FactoryRow, 'coordinator'>;

/** What the main area shows: Welcome, or one row's view. */
export type FactoryView = 'welcome' | FactoryPage;

/**
 * The views on this build. A view's own ticket adds its entry with one line; a row whose
 * entry is missing shows disabled and opens nothing. A true entry advertises a feature whose content comes from the workspace host.
 */
export type FactoryViews = Partial<Record<FactoryPage, ReactElement | true>>;

/** Whether a row's view is on this build. */
export function hasView(views: FactoryViews, page: FactoryPage): boolean {
  return views[page] != null;
}

/** A count that isn't read yet shows nothing, and a count of 0 shows nothing too. */
export interface FactoryCounts {
  /** A coordinator of a project Cowork can run waits on the user (waitingCoordinatorProject): the Coordinator row's dot. */
  coordinatorWaiting?: boolean;
  /** Open asks: the Inbox row's count and the amber dot on Factory in the switch. */
  openAsks?: number | null;
  /** Running agents: the Agents row's count, and its cyan dot on the rail. */
  agents?: number | null;
  /** The running agents in Needs you: the Agents row's amber dot on the rail. */
  agentsWaiting?: number | null;
}

export interface FactorySideBarProps {
  /** The current workspace view, so its row shows as open. */
  view: FactoryView;
  views: FactoryViews;
  counts?: FactoryCounts;
  /** Opens a row's view in the main area. Called only for rows whose view is on the build. */
  onOpen: (view: FactoryPage) => void;
  /** Overrides whether a row shows as open, for a view with pages of its own, such as the Inbox's list. */
  rowActive?: Partial<Record<FactoryRow, boolean>>;
  /** Start work, from the Start box's ticket. Absent: no Start work item. */
  onStartWork?: () => void;
  /** Opens the coordinator's page. Absent: the row is disabled. */
  onOpenCoordinator?: () => void;
  /** The Inbox's groups, from the Inbox's ticket. Absent: the slot renders nothing. */
  groups?: ReactNode;
  /** A line under the scrolling rows and groups, such as Reconnecting, that stays in view above the foot. */
  status?: ReactNode;
}

/** The collapsed side bar takes the side bar's props, and search, which the expanded side bar's header holds. */
export interface FactoryRailProps extends FactorySideBarProps {
  /** Opens Factory's search, as Cmd-K does. Absent: no search button. */
  onOpenSearch?: () => void;
}

export interface ViewRenderContext {
  tabKey: string;
  /** The view's key, which a page edit marks and saves under. */
  viewKey: string;
  pageOpen?: number;
  visible: boolean;
  active: boolean;
  /** Opens a view from this one, in its owning tab. */
  open: (route: WorkspaceRoute, options?: OpenOptions) => void;
  /** Back in this tab, or the Inbox when this is its first step. */
  back: () => void;
  removePage: (id: string) => void;
  /** Remembers the work item's selected subview on this history step for relaunch. */
  workItemTab: (tab: WorkItemTab) => void;
  /** Opens Factory's search, from the current view. Absent when the workspace has no search. */
  openSearch?: () => void;
}

/** What the breadcrumb, the "Back to" menu and the side bar's selection read about a view. */
export interface ViewDescription {
  /** The view's own name: a work item's title, an agent's name or a page's title. */
  title?: string;
  /** The line icon before the view's own name in the breadcrumb, such as a Library page's kind. */
  icon?: ComponentType<LucideProps>;
  /** An agent's dot, in the tone the side bar and the work item page give it. */
  tone?: StatusTone;
  /** The work item the view belongs to. The breadcrumb names it first and links to its page. */
  workItem?: { id: string; title?: string };
  /** The project a Library page with no work item belongs to. The breadcrumb names it first and links to its Library. */
  project?: { id: string; name: string };
  /** The side bar row a view with no work item belongs to, which the breadcrumb names first. */
  row?: FactoryPage;
  /** The agent the side bar selects under its work item. */
  agentId?: string;
}

export interface FactoryWorkspaceProps {
  tabs: WorkspaceTabs;
  getTabEntry?: (id: string) => InboxEntry | undefined;
  renderRoute: (route: WorkspaceRoute, context: ViewRenderContext) => ReactNode;
  describeRoute?: (route: WorkspaceRoute) => ViewDescription | undefined;
  keysActive?: boolean;
  onOpenList?: (list: FactoryPage) => void;
  onToggleSidebar?: () => void;
  onOpenSearch?: () => void;
  onStartWork?: () => void;
  modeSwitch?: ReactNode;
  startBox?: ReactNode;
  terminal?: ReactNode;
  /* Whether the workspace's mode panel shows. App keeps the workspace
     mounted, hidden, while another workspace mode is on screen. */
  shown?: boolean;
}
