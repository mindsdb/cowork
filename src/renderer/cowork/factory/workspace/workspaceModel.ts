import { HOME_TAB, tabKeyForRoute, WORKSPACE_HISTORY_LIMIT, type WorkItemTab, type WorkspaceLocation } from '../../../../shared/factory-workspace';
import type { WorkKind } from '../../../../shared/factory-contract';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import type { AgentHarness, WorkItemsTab } from '../inbox/inboxModel';

/** One step in a workspace tab’s history. */
export interface WorkspaceRoute extends WorkspaceLocation {
  title?: string;
  /** A work item's kind, for its tab's icon until the window's list holds the item. */
  workKind?: WorkKind;
  /** The title of the work item a page belongs to, for that item's tab until the window's list holds the item. */
  workItemTitle?: string;
  notification?: FactoryNotificationTarget;
  listTab?: WorkItemsTab;
  /** One search visit to a row in the Agents list. Only the list itself is restored on restart. */
  revealAgent?: { id: string };
  /** One visit to the Agents list from the Load card's harness line, which sets the list's Harness filter. */
  harnessFilter?: { harness: AgentHarness };
  /** One visit to a Library page with a tray send's thread in view. Only the page itself is restored on restart. */
  sendId?: string;
}

/** The first tab hosts the lists. Every other tab belongs to a single work item. */
export interface WorkspaceTab {
  key: string;
  history: WorkspaceRoute[];
  index: number;
  shown: string[];
  pageOpens: Record<string, number>;
}

export interface WorkspaceLayout {
  tabs: WorkspaceTab[];
  activeTab: string;
  closed: (WorkspaceTab & {
    position: number;
    /** Opens still waiting for ownership when this tab closed must respect the close. */
    pendingAtClose: ReadonlySet<WorkspaceRoute>;
  })[];
  /** The last visible views across the whole window, most recent first. */
  recent: { tab: string; view: string }[];
}

export { HOME_TAB, tabKeyForRoute };
export const KEPT_VIEWS = 6;
const CLOSED_TAB_LIMIT = 20;

export interface OpenOptions {
  /** An item selected in the side bar or search returns to where the user left it. */
  focusExisting?: boolean;
}

export function routeKey(route: WorkspaceRoute): string {
  switch (route.kind) {
    case 'agent':
    case 'page':
    case 'workItem':
      return `${route.kind}:${route.id}`;
    case 'coordinator':
      return `coordinator:${route.projectId}`;
    default:
      return route.kind;
  }
}

function rootRoute(key: string): WorkspaceRoute {
  return key === HOME_TAB ? { kind: 'inbox' } : { kind: 'workItem', id: key.slice('workItem:'.length) };
}

function newTab(key: string, route = rootRoute(key)): WorkspaceTab {
  return { key, history: [route], index: 0, shown: [], pageOpens: {} };
}

export function initialWorkspace(): WorkspaceLayout {
  const home = newTab(HOME_TAB, { kind: 'start' });
  return settle({ tabs: [home], activeTab: HOME_TAB, closed: [], recent: [] });
}

export function currentView(tab: WorkspaceTab): WorkspaceRoute {
  return tab.history[tab.index];
}

export function activeView(layout: WorkspaceLayout): WorkspaceRoute {
  return currentView(layout.tabs.find(tab => tab.key === layout.activeTab)!);
}

export function stepTarget(layout: WorkspaceLayout, key: string, delta: -1 | 1): number {
  const tab = layout.tabs.find(row => row.key === key);
  if (!tab) return -1;
  const index = tab.index + delta;
  return index >= 0 && index < tab.history.length ? index : -1;
}

export function backSteps(layout: WorkspaceLayout, key: string) {
  const tab = layout.tabs.find(row => row.key === key);
  return tab ? tab.history.slice(0, tab.index).map((route, index) => ({ route, index })).reverse() : [];
}

/* Whether `b` opens the view `a` shows at the same place: the same item and
   spot, and for the Library list the same project and work item. New work
   item is one page whichever project it opens on. */
function samePlace(a: WorkspaceRoute, b: WorkspaceRoute) {
  if (a.kind === 'start' && b.kind === 'start') return true;
  return routeKey(a) === routeKey(b) && a.line === b.line && a.heading === b.heading && a.fallbackHeading === b.fallbackHeading
    && a.section === b.section
    && (b.projectId === undefined || a.projectId === b.projectId)
    && (b.kind !== 'library' || a.workItemId === b.workItemId);
}

/* An open of the view the tab shows, at the same place, adds no step. It
   lands in place when it carries something the view reads: a notification, a
   list tab, an agent to reveal or a harness to filter by, or when the step it replaces carried one,
   as the Inbox's own breadcrumb leaves a notification for the list. */
function carriesNews(route: WorkspaceRoute) {
  return route.notification !== undefined || route.listTab !== undefined || route.revealAgent !== undefined
    || route.harnessFilter !== undefined || route.sendId !== undefined;
}

/* The tab's page opens, with one more for `route` when it is a page the
   tab keeps mounted. A page the tab doesn't keep mounts again and reads. */
function countPageOpen(tab: WorkspaceTab, route: WorkspaceRoute): Record<string, number> {
  const key = routeKey(route);
  return route.kind === 'page' && tab.shown.includes(key)
    ? { ...tab.pageOpens, [key]: (tab.pageOpens[key] ?? 0) + 1 } : tab.pageOpens;
}

/* Moves the tab to the step at `index` of its history, as Back, Forward
   and the "Back to" menu do. Arriving at a page counts as an open, so a page
   whose first read the sidecar refused reads again. */
function stepTo(tab: WorkspaceTab, index: number): WorkspaceTab {
  return { ...tab, index, pageOpens: countPageOpen(tab, tab.history[index]) };
}

function visit(tab: WorkspaceTab, route: WorkspaceRoute, fromAnotherTab = false): WorkspaceTab {
  const current = currentView(tab);
  const pageOpens = countPageOpen(tab, route);
  if (samePlace(current, route)) {
    const movesProject = route.kind === 'start' && route.projectId !== undefined && route.projectId !== current.projectId;
    /* Both pages can switch pills locally. A fresh Terminal link asks the
       page to choose again, even if the history already names Terminal. */
    const opensTerminal = current !== route && route.section === 'terminal' && (route.kind === 'agent' || route.kind === 'coordinator');
    /* Opening an agent by name from another tab also revisits its page.
       Focusing the tab itself never calls visit. */
    const opensAgent = fromAnotherTab && route.kind === 'agent' && !route.section;
    if (!carriesNews(route) && !carriesNews(current) && route.kind !== 'page' && !movesProject && !opensTerminal && !opensAgent) return tab;
    const history = [...tab.history];
    history[tab.index] = route;
    return { ...tab, history, pageOpens };
  }
  /* Opening something new clears the steps ahead, as a browser does. */
  const history = [...tab.history.slice(0, tab.index + 1), route].slice(-WORKSPACE_HISTORY_LIMIT);
  return { ...tab, history, index: history.length - 1, pageOpens };
}

/** The coordinator page an agent step of a coordinator's session shows instead: keep the agent section on its project page. */
export function asCoordinatorStep(route: WorkspaceRoute, projectId: string): WorkspaceRoute {
  return { kind: 'coordinator', projectId, ...((route.section === 'terminal' || route.section === 'messages') && { section: route.section }),
    ...(route.notification && { notification: route.notification }) };
}

/** Keep at most six views mounted, including any hidden editors and terminals. */
function settle(layout: WorkspaceLayout): WorkspaceLayout {
  const active = { tab: layout.activeTab, view: routeKey(activeView(layout)) };
  const recent = [active, ...layout.recent.filter(entry => {
    if (entry.view === active.view) return false;
    const tab = layout.tabs.find(row => row.key === entry.tab);
    return tab?.history.some(route => routeKey(route) === entry.view);
  })].slice(0, KEPT_VIEWS);
  const tabs = layout.tabs.map(tab => {
    const shown = recent.filter(entry => entry.tab === tab.key).map(entry => entry.view);
    if (shown.length === tab.shown.length && shown.every((key, index) => key === tab.shown[index])) return tab;
    const pageOpens = Object.fromEntries(Object.entries(tab.pageOpens).filter(([key]) => shown.includes(key)));
    return { ...tab, shown, pageOpens };
  });
  return { ...layout, tabs, recent };
}

function updateTab(layout: WorkspaceLayout, tab: WorkspaceTab, focus: boolean): WorkspaceLayout {
  const index = layout.tabs.findIndex(row => row.key === tab.key);
  const activeTab = focus ? tab.key : layout.activeTab;
  if (layout.tabs[index] === tab && layout.activeTab === activeTab) return layout;
  const tabs = [...layout.tabs];
  tabs[index < 0 ? tabs.length : index] = tab;
  const closed = index < 0 ? layout.closed.filter(row => row.key !== tab.key) : layout.closed;
  return settle({ ...layout, tabs, activeTab, closed });
}

function closeTab(layout: WorkspaceLayout, key: string, remember: boolean): WorkspaceLayout {
  const position = layout.tabs.findIndex(tab => tab.key === key);
  if (position <= 0) return layout;
  const tab = layout.tabs[position];
  const tabs = layout.tabs.filter(row => row !== tab);
  const closed = remember ? [{
    ...tab, position, shown: [], pageOpens: {},
    pendingAtClose: new Set(tabs[0].history.filter(step => step.kind === 'page' || step.kind === 'agent')),
  }, ...layout.closed].slice(0, CLOSED_TAB_LIMIT) : layout.closed;
  const activeTab = key === layout.activeTab ? tabs[Math.min(position, tabs.length - 1)].key : layout.activeTab;
  return settle({ ...layout, tabs, closed, activeTab });
}

/** Keep the displayed step, or the preceding step when the current one disappears. */
function mapHistory<T extends WorkspaceTab>(tab: T, map: (route: WorkspaceRoute) => WorkspaceRoute | null): T {
  const history: WorkspaceRoute[] = [];
  let index = 0;
  let changed = false;
  tab.history.forEach((step, at) => {
    const next = map(step);
    if (next !== step) changed = true;
    if (next) {
      if (history.length && samePlace(history[history.length - 1], next)) history[history.length - 1] = next;
      else history.push(next);
    }
    if (at <= tab.index) index = Math.max(0, history.length - 1);
  });
  if (!changed) return tab;
  return { ...tab, history: history.length ? history : [rootRoute(tab.key)], index };
}

function withoutSteps(layout: WorkspaceLayout, drop: (route: WorkspaceRoute) => boolean): WorkspaceLayout {
  const keep = (route: WorkspaceRoute) => drop(route) ? null : route;
  const tabs = layout.tabs.map(tab => mapHistory(tab, keep));
  const closed = layout.closed.map(tab => mapHistory(tab, keep));
  return tabs.every((tab, i) => tab === layout.tabs[i]) && closed.every((tab, i) => tab === layout.closed[i])
    ? layout : settle({ ...layout, tabs, closed });
}

/* A saved 'welcome' step reads as New work item and can sit next to one, so
   Back would step from the page to itself. */
function withoutRepeatedStart(tab: WorkspaceTab): WorkspaceTab {
  const kept = tab.history.filter((step, at) => step.kind !== 'start' || tab.history[at + 1]?.kind !== 'start');
  if (kept.length === tab.history.length) return tab;
  const dropped = tab.history.slice(0, tab.index).filter((step, at) => step.kind === 'start' && tab.history[at + 1].kind === 'start').length;
  return { ...tab, history: kept, index: tab.index - dropped };
}

export interface SavedTabs {
  tabs: { key: string; history: WorkspaceRoute[]; index: number }[];
  activeTab: string;
}

export function restoredLayout(saved: SavedTabs): WorkspaceLayout {
  const tabs = saved.tabs.map(tab => withoutRepeatedStart({ ...tab, shown: [], pageOpens: {} }));
  return settle({ tabs, activeTab: saved.activeTab, closed: [], recent: [] });
}

export type WorkspaceAction =
  | { type: 'open'; route: WorkspaceRoute; options?: OpenOptions }
  | { type: 'history'; delta: -1 | 1; key?: string }
  | { type: 'goTo'; key: string; index: number }
  | { type: 'focus'; key: string }
  | { type: 'closeMissing'; key: string }
  | { type: 'close' | 'reopen'; key?: string }
  | { type: 'cycle'; delta: -1 | 1 }
  | { type: 'move'; key: string; beforeKey: string | null }
  | { type: 'dropMissing'; key: string; expectedRoute: WorkspaceRoute }
  | { type: 'workItemTab'; key: string; workItemId: string; tab: WorkItemTab }
  | { type: 'removePage'; id: string }
  | { type: 'expireNotifications'; epoch?: number }
  | { type: 'resolveOwners'; owners: ReadonlyMap<string, string | null>; coordinators: ReadonlyMap<string, string> };

function resolveOwners(state: WorkspaceLayout, action: Extract<WorkspaceAction, { type: 'resolveOwners' }>): WorkspaceLayout {
  function resolve(route: WorkspaceRoute) {
    if (route.kind !== 'agent' && route.kind !== 'page') return route;
    const project = route.kind === 'agent' && route.id && action.coordinators.get(route.id);
    if (project) return asCoordinatorStep(route, project);
    const owner = action.owners.get(routeKey(route));
    if (owner === undefined || owner === (route.workItemId ?? null)) return route;
    const { workItemId: _previous, workItemTitle: _title, ...rest } = route;
    return owner === null ? rest : { ...rest, workItemId: owner };
  }
  const moves: { route: WorkspaceRoute; foreground: boolean }[] = [];
  const tabs = state.tabs.map(tab => mapHistory(tab, route => {
    const next = resolve(route);
    if (tabKeyForRoute(next) === tab.key) return next;
    if (state.closed.find(row => row.key === tabKeyForRoute(next))?.pendingAtClose.has(route)) return null;
    moves.push({ route: next, foreground: tab.key === state.activeTab && currentView(tab) === route });
    return null;
  }));
  if (!moves.length && tabs.every((tab, i) => tab === state.tabs[i])) return state;
  let layout = { ...state, tabs };
  for (const { route, foreground } of moves) {
    const key = tabKeyForRoute(route);
    if (!foreground && layout.closed.some(tab => tab.key === key)) continue;
    const existing = layout.tabs.find(tab => tab.key === key);
    const tab = existing ?? newTab(key);
    if (!foreground && existing) {
      /* A lookup that finished after another visit must not displace it or erase Forward history. */
      if (tab.history.some(step => samePlace(step, route))) continue;
      const history = [route, ...tab.history];
      if (history.length <= WORKSPACE_HISTORY_LIMIT) layout = updateTab(layout, { ...tab, history, index: tab.index + 1 }, false);
    } else {
      layout = updateTab(layout, visit(tab, route), foreground);
    }
  }
  return settle(layout);
}

export function workspaceReducer(state: WorkspaceLayout, action: WorkspaceAction): WorkspaceLayout {
  switch (action.type) {
    case 'open': {
      const key = tabKeyForRoute(action.route);
      const existing = state.tabs.find(tab => tab.key === key);
      const root = rootRoute(key);
      if (key !== HOME_TAB && action.route.notification) root.notification = action.route.notification;
      const tab = existing ?? newTab(key, action.route.kind === 'workItem' ? action.route : root);
      const keepPlace = existing && action.options?.focusExisting && action.route.kind === 'workItem';
      return updateTab(state, keepPlace ? tab : visit(tab, action.route, state.activeTab !== key), true);
    }
    case 'history':
    case 'goTo': {
      const key = action.key ?? state.activeTab;
      const tab = state.tabs.find(row => row.key === key);
      const index = action.type === 'history' ? stepTarget(state, key, action.delta) : action.index;
      return !tab || index === tab.index || !tab.history[index] ? state : updateTab(state, stepTo(tab, index), true);
    }
    case 'focus':
    case 'cycle': {
      const active = state.tabs.findIndex(tab => tab.key === state.activeTab);
      const key = action.type === 'focus' ? action.key : state.tabs[(active + action.delta + state.tabs.length) % state.tabs.length].key;
      return key === state.activeTab || !state.tabs.some(tab => tab.key === key) ? state : settle({ ...state, activeTab: key });
    }
    case 'close': return closeTab(state, action.key ?? state.activeTab, true);
    case 'closeMissing': return closeTab(state, action.key, false);
    case 'reopen': {
      const tab = action.key ? state.closed.find(row => row.key === action.key) : state.closed[0];
      if (!tab) return state;
      const tabs = [...state.tabs];
      const { position, pendingAtClose: _pending, ...reopened } = tab;
      tabs.splice(Math.min(position, tabs.length), 0, reopened);
      return settle({ ...state, tabs, activeTab: tab.key, closed: state.closed.filter(row => row !== tab) });
    }
    case 'move': {
      const tab = state.tabs.find(row => row.key === action.key);
      if (!tab || tab.key === HOME_TAB || action.beforeKey === HOME_TAB || tab.key === action.beforeKey) return state;
      const tabs = state.tabs.filter(row => row !== tab);
      const to = action.beforeKey === null ? tabs.length : tabs.findIndex(row => row.key === action.beforeKey);
      if (to < 0 || to === state.tabs.indexOf(tab)) return state;
      tabs.splice(to, 0, tab);
      return { ...state, tabs };
    }
    case 'removePage': return withoutSteps(state, route => route.kind === 'page' && route.id === action.id);
    case 'expireNotifications': {
      const stale = (route: WorkspaceRoute) => route.notification && route.notification.kind !== 'inbox'
        && route.notification.storeEpoch !== undefined && route.notification.storeEpoch !== action.epoch;
      let layout = state;
      for (const tab of state.tabs) {
        if (tab.key !== HOME_TAB && tab.history.every(stale)) layout = closeTab(layout, tab.key, false);
      }
      layout = withoutSteps(layout, route => Boolean(stale(route)));
      return stale(activeView(state)) ? updateTab(layout, visit(layout.tabs[0], { kind: 'inbox', listTab: 'open' }), true) : layout;
    }
    case 'workItemTab': {
      const tab = state.tabs.find(row => row.key === action.key);
      if (!tab) return state;
      const current = currentView(tab);
      if (current.kind !== 'workItem' || current.id !== action.workItemId || current.tab === action.tab) return state;
      const history = [...tab.history];
      history[tab.index] = { ...current, tab: action.tab };
      return updateTab(state, { ...tab, history }, false);
    }
    case 'dropMissing': {
      const tab = state.tabs.find(row => row.key === action.key);
      if (!tab || currentView(tab) !== action.expectedRoute) return state;
      const key = routeKey(action.expectedRoute);
      return updateTab(state, mapHistory(tab, step => routeKey(step) === key ? null : step), false);
    }
    case 'resolveOwners': return resolveOwners(state, action);
  }
}
