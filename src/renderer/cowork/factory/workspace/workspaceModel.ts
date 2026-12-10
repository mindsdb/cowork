import type { WorkspaceLocation } from '../../../../shared/factory-workspace';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import type { WorkItemsTab } from '../inbox/inboxModel';

/** A tab keeps the identity of its first route while it follows links in place. */
export interface WorkspaceRoute extends WorkspaceLocation {
  title?: string;
  notification?: FactoryNotificationTarget;
  listTab?: WorkItemsTab;
  /** One search visit to a row in the Agents list. Only the list itself is restored on restart. */
  revealAgent?: { id: string };
}

export interface WorkspaceTab {
  key: string;
  /** An explicit reopen starts a new read visit without moving the reader. */
  pageOpen?: number;
  history: WorkspaceRoute[];
  index: number;
}
export interface WorkspacePane {
  tabs: WorkspaceTab[];
  active: string | null;
}
export interface WorkspaceLayout {
  panes: WorkspacePane[];
  activePane: number;
  splitFraction: number;
  /** Tab keys in the order the user last visited them. */
  recent: string[];
}

export interface OpenOptions {
  inPlace?: boolean;
  otherPane?: boolean;
  sourceKey?: string;
  atRoot?: boolean;
}

export function routeKey(route: WorkspaceRoute): string {
  switch (route.kind) {
    case 'agent':
    case 'page':
    case 'workItem':
      return `${route.kind}:${route.id}`;
    default:
      return route.kind;
  }
}

function makeTab(route: WorkspaceRoute): WorkspaceTab {
  return { key: routeKey(route), history: [route], index: 0 };
}

export function initialWorkspace(): WorkspaceLayout {
  const tab = makeTab({ kind: 'welcome' });
  return { panes: [{ tabs: [tab], active: tab.key }], activePane: 0, splitFraction: .5, recent: [tab.key] };
}

export function selectedTab(layout: WorkspaceLayout, index = layout.activePane) {
  const pane = layout.panes[index];
  return pane?.tabs.find(tab => tab.key === pane.active);
}

/** The pane that holds the tab with this key, or -1 when none does. */
export function paneFor(layout: WorkspaceLayout, key: string) {
  return layout.panes.findIndex(pane => pane.tabs.some(tab => tab.key === key));
}

export type WorkspaceAction =
  | { type: 'open'; route: WorkspaceRoute; options: OpenOptions }
  | { type: 'close'; key?: string }
  | { type: 'focus'; pane: number; key?: string }
  | { type: 'move'; key: string; pane: number }
  | { type: 'history'; delta: number; pane?: number }
  | { type: 'split' | 'collapseEmpty' }
  | { type: 'removePage'; id: string }
  | { type: 'expireNotifications'; epoch?: number }
  | { type: 'resize'; fraction: number }
  | { type: 'reconcileRestore'; key: string; expectedRoute: WorkspaceRoute; remove: boolean };

function activate(layout: WorkspaceLayout, pane: number, key?: string | null) {
  layout.activePane = pane;
  if (!key) return;
  layout.panes[pane].active = key;
  layout.recent = [key, ...layout.recent.filter(other => other !== key)];
}

function takeTab(layout: WorkspaceLayout, pane: WorkspacePane, key: string) {
  const at = pane.tabs.findIndex(tab => tab.key === key);
  const [tab] = pane.tabs.splice(at, 1);
  if (pane.active === key) {
    pane.active = layout.recent.find(prior => pane.tabs.some(t => t.key === prior))
      ?? pane.tabs[Math.min(at, pane.tabs.length - 1)]?.key ?? null;
  }
  return tab;
}

function withRoute(tab: WorkspaceTab, route: WorkspaceRoute) {
  const current = tab.history[tab.index];
  if (routeKey(current) === routeKey(route) && current.line === route.line
    && current.heading === route.heading && current.section === route.section) {
    if (route.kind !== 'page' && route.heading === undefined && route.line === undefined && route.section === undefined) return tab;
    const history = [...tab.history];
    history[tab.index] = route;
    return { ...tab, history };
  }
  const history = [...tab.history.slice(0, tab.index + 1), route];
  return { ...tab, history, index: history.length - 1 };
}

function withoutVisits(tab: WorkspaceTab, remove: (visit: WorkspaceRoute) => boolean): WorkspaceTab {
  const history = tab.history.filter(visit => !remove(visit));
  if (history.length === tab.history.length) return tab;
  const keptBefore = tab.history.slice(0, tab.index + 1).filter(visit => !remove(visit)).length;
  return { ...tab, history, index: Math.max(0, keptBefore - 1) };
}

function notificationEpoch(route: WorkspaceRoute) {
  return route.notification?.kind === 'inbox' ? undefined : route.notification?.storeEpoch;
}

export function workspaceReducer(state: WorkspaceLayout, action: WorkspaceAction): WorkspaceLayout {
  const layout = { ...state, panes: state.panes.map(pane => ({ ...pane, tabs: [...pane.tabs] })) };
  const ensureSplit = () => {
    if (layout.panes.length === 1) layout.panes.push({ tabs: [], active: null });
  };
  switch (action.type) {
    case 'open': {
      const { route, options } = action;
      const source = options.sourceKey ? paneFor(layout, options.sourceKey) : state.activePane;
      if (source < 0) return state;
      const sourceTab = options.sourceKey ?? layout.panes[source].active;
      if (options.inPlace && !options.otherPane && sourceTab) {
        const pane = layout.panes[source];
        const at = pane.tabs.findIndex(tab => tab.key === sourceTab);
        pane.tabs[at] = withRoute(pane.tabs[at], route);
        activate(layout, source, sourceTab);
        return layout;
      }
      const key = routeKey(route);
      const existing = paneFor(layout, key);
      if (options.otherPane) ensureSplit();
      const dest = options.otherPane ? 1 - source : existing >= 0 ? existing : source;
      const pane = layout.panes[dest];
      if (existing < 0) {
        if (options.otherPane && pane.active) activate(layout, dest, pane.active);
        pane.tabs.push(makeTab(route));
      }
      else if (existing !== dest) pane.tabs.push(takeTab(layout, layout.panes[existing], key));
      /* A link to a specific location must land at its address even when its tab is open. */
      const at = pane.tabs.findIndex(tab => tab.key === key);
      const switchProject = (route.kind === 'start' || route.kind === 'library') && route.projectId !== undefined
        && route.projectId !== pane.tabs[at].history[0].projectId;
      if (existing >= 0 && (options.atRoot || route.notification || route.listTab || switchProject || pane.tabs[at].history[0].revealAgent)) {
        const tab = pane.tabs[at];
        pane.tabs[at] = { ...tab, index: 0, history: [route, ...tab.history.slice(1)] };
      } else if (existing >= 0 && (route.heading !== undefined || route.line !== undefined || route.section !== undefined)) {
        pane.tabs[at] = withRoute(pane.tabs[at], route);
      } else if (existing >= 0 && route.kind === 'page' && !options.otherPane) {
        const tab = pane.tabs[at];
        pane.tabs[at] = { ...tab, pageOpen: (tab.pageOpen ?? 0) + 1 };
      }
      activate(layout, dest, key);
      return layout;
    }
    case 'reconcileRestore': {
      const index = paneFor(layout, action.key);
      if (index < 0) return state;
      const pane = layout.panes[index];
      const at = pane.tabs.findIndex(tab => tab.key === action.key);
      const tab = pane.tabs[at];
      if (tab.history[tab.index] !== action.expectedRoute) return state;
      if (action.remove) return workspaceReducer(state, { type: 'close', key: tab.key });
      pane.tabs[at] = withoutVisits(tab, visit => routeKey(visit) === routeKey(action.expectedRoute));
      return layout;
    }
    case 'removePage': {
      const removed = (visit: WorkspaceRoute) => visit.kind === 'page' && visit.id === action.id;
      for (const pane of layout.panes) pane.tabs = pane.tabs.map(tab => removed(tab.history[0]) ? tab : withoutVisits(tab, removed));
      const key = routeKey({ kind: 'page', id: action.id });
      return paneFor(layout, key) < 0 ? layout : workspaceReducer(layout, { type: 'close', key });
    }
    case 'expireNotifications': {
      const stale = (route: WorkspaceRoute) => {
        const epoch = notificationEpoch(route);
        return epoch !== undefined && epoch !== action.epoch;
      };
      const expired = state.panes.flatMap(pane => pane.tabs).filter(tab => stale(tab.history[0]));
      if (!expired.length) return state;
      let next = state;
      for (const tab of expired) {
        const wasSelected = selectedTab(next)?.key === tab.key;
        if (tab.key === 'inbox') {
          const index = paneFor(next, tab.key);
          const pane = next.panes[index];
          const inbox = { ...tab, history: [{ kind: 'inbox' as const }, ...tab.history.slice(1)] };
          next = { ...next, panes: next.panes.map((group, i) => i !== index ? group :
            { ...pane, tabs: pane.tabs.map(entry => entry.key === tab.key ? inbox : entry) }) };
        } else {
          if (wasSelected) next = workspaceReducer(next, { type: 'open', route: { kind: 'inbox', notification: undefined, listTab: 'open' },
            options: { sourceKey: tab.key, atRoot: true } });
          next = workspaceReducer(next, { type: 'close', key: tab.key });
        }
      }
      return next;
    }
    case 'collapseEmpty': {
      const empty = layout.panes.findIndex(pane => !pane.tabs.length);
      if (layout.panes.length !== 2 || empty < 0) return state;
      layout.panes.splice(empty, 1);
      layout.activePane = 0;
      return layout;
    }
    case 'focus': {
      const pane = layout.panes[action.pane];
      if (!pane || (action.key && !pane.tabs.some(t => t.key === action.key))) return state;
      const key = action.key ?? pane.active;
      if (state.activePane === action.pane && pane.active === key) return state;
      activate(layout, action.pane, key);
      return layout;
    }
    case 'close': {
      const key = action.key ?? selectedTab(state)?.key;
      if (!key) return state;
      const source = paneFor(layout, key);
      if (source < 0) return state;
      const wasActive = state.activePane === source && state.panes[source].active === key;
      takeTab(layout, layout.panes[source], key);
      layout.recent = state.recent.filter(other => other !== key);
      if (layout.panes.length === 2 && layout.panes[source].tabs.length === 0) {
        layout.panes.splice(source, 1);
        layout.activePane = 0;
      }
      if (!layout.panes.some(pane => pane.tabs.length)) return initialWorkspace();
      if (wasActive) {
        const previous = layout.recent[0] ?? layout.panes[layout.activePane].active;
        if (previous) activate(layout, paneFor(layout, previous), previous);
      }
      return layout;
    }
    case 'move': {
      const source = paneFor(layout, action.key);
      if (source < 0 || action.pane < 0 || action.pane > 1) return state;
      ensureSplit();
      if (source !== action.pane) {
        layout.panes[action.pane].tabs.push(takeTab(layout, layout.panes[source], action.key));
      }
      activate(layout, action.pane, action.key);
      return layout;
    }
    case 'history': {
      const dest = action.pane ?? layout.activePane;
      const active = selectedTab(layout, dest);
      if (!active) return state;
      const index = active.index + action.delta;
      if (index < 0 || index >= active.history.length) return state;
      const pane = layout.panes[dest];
      pane.tabs = pane.tabs.map(tab => tab.key === active.key ? { ...tab, index } : tab);
      activate(layout, dest, active.key);
      return layout;
    }
    case 'split':
      if (layout.panes.length === 2) return state;
      ensureSplit();
      return layout;
    case 'resize':
      layout.splitFraction = Math.max(.2, Math.min(.8, action.fraction));
      return layout;
  }
}
