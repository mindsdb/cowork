import { WORKSPACE_HISTORY_LIMIT, type WorkItemTab, type WorkspaceLocation } from '../../../../shared/factory-workspace';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import type { AgentHarness, WorkItemsTab } from '../inbox/inboxModel';

/** One view a pane showed: a step in its history. */
export interface WorkspaceRoute extends WorkspaceLocation {
  title?: string;
  notification?: FactoryNotificationTarget;
  listTab?: WorkItemsTab;
  /** One search visit to a row in the Agents list. Only the list itself is restored on restart. */
  revealAgent?: { id: string };
  /** One visit to the Agents list from the Load card's harness line, which sets the list's Harness filter. */
  harnessFilter?: { harness: AgentHarness };
  /** One visit to a Library page with a tray send's thread in view. Only the page itself is restored on restart. */
  sendId?: string;
}

/**
 * A pane shows one view at a time. Every view it showed is one step in its
 * history, across work items, agents, Library pages and lists, so Back
 * retraces the user's steps.
 */
export interface WorkspacePane {
  history: WorkspaceRoute[];
  index: number;
  /** The keys of the views the pane keeps mounted, the one it shows first, then the most recently shown. */
  shown: string[];
  /** How often an open, Back or Forward landed again on a page the pane keeps mounted, so the page starts a new read visit. */
  pageOpens: Record<string, number>;
}

export interface WorkspaceLayout {
  panes: WorkspacePane[];
  activePane: number;
  splitFraction: number;
}

/** The views a pane keeps mounted, hidden, so a step back finds them as the user left them. It matches KEPT_TERMINALS. */
export const KEPT_VIEWS = 6;

export interface OpenOptions {
  /** Opens in the other pane, and splits the window first when it has one pane. */
  otherPane?: boolean;
  /** The pane the open comes from. Absent: the active pane. */
  pane?: number;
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

/* A list can show in both panes. A work item, an agent, a coordinator's
   page, a Library page and the Start box show in one pane only, so one
   agent's Terminal never shows twice. */
function showsOnce(key: string): boolean {
  return key !== 'inbox' && key !== 'agents' && key !== 'library' && key !== 'welcome';
}

const INBOX: WorkspaceRoute = { kind: 'inbox' };

function paneOf(route: WorkspaceRoute): WorkspacePane {
  return { history: [route], index: 0, shown: [routeKey(route)], pageOpens: {} };
}

export function initialWorkspace(): WorkspaceLayout {
  return { panes: [paneOf({ kind: 'welcome' })], activePane: 0, splitFraction: .5 };
}

/** The view a pane shows. */
export function currentView(pane: WorkspacePane): WorkspaceRoute {
  return pane.history[pane.index];
}

/** The view the active pane shows. */
export function activeView(layout: WorkspaceLayout): WorkspaceRoute {
  return currentView(layout.panes[layout.activePane]);
}

/** The pane that shows the view with this key, or -1 when neither does. */
export function paneShowing(layout: WorkspaceLayout, key: string): number {
  return layout.panes.findIndex(pane => routeKey(currentView(pane)) === key);
}

/* Whether the other pane shows this step's item, so this pane can't show it too. */
function shownElsewhere(layout: WorkspaceLayout, pane: number, route: WorkspaceRoute): boolean {
  const key = routeKey(route);
  const other = layout.panes[1 - pane];
  return showsOnce(key) && other !== undefined && layout.panes.length === 2 && routeKey(currentView(other)) === key;
}

/** The step Back (-1) or Forward (1) moves a pane to, passing over what the other pane shows, or -1 when there is none. */
export function stepTarget(layout: WorkspaceLayout, pane: number, delta: -1 | 1): number {
  const { history, index } = layout.panes[pane];
  for (let at = index + delta; at >= 0 && at < history.length; at += delta) {
    if (!shownElsewhere(layout, pane, history[at])) return at;
  }
  return -1;
}

/** The steps Back can return to, nearest first, as the "Back to" menu lists them. */
export function backSteps(layout: WorkspaceLayout, pane: number): { index: number; route: WorkspaceRoute }[] {
  const { history, index } = layout.panes[pane];
  return history.slice(0, index).map((route, at) => ({ index: at, route }))
    .filter(step => !shownElsewhere(layout, pane, step.route)).reverse();
}

/* Whether `b` opens the view `a` shows at the same place: the same item and
   spot, and for the Library list or Start the same project and work item. */
function samePlace(a: WorkspaceRoute, b: WorkspaceRoute) {
  return routeKey(a) === routeKey(b) && a.line === b.line && a.heading === b.heading && a.fallbackHeading === b.fallbackHeading
    && a.section === b.section
    && (b.projectId === undefined || a.projectId === b.projectId)
    && (b.kind !== 'library' || a.workItemId === b.workItemId);
}

/* An open of the view the pane shows, at the same place, adds no step. It
   lands in place when it carries something the view reads: a notification, a
   list tab, an agent to reveal or a harness to filter by, or when the step it replaces carried one,
   as the Inbox's own breadcrumb leaves a notification for the list. */
function carriesNews(route: WorkspaceRoute) {
  return route.notification !== undefined || route.listTab !== undefined || route.revealAgent !== undefined
    || route.harnessFilter !== undefined;
}

/* The pane's page opens, with one more for `route` when it is a page the
   pane keeps mounted. A page the pane doesn't keep mounts again and reads. */
function countPageOpen(pane: WorkspacePane, route: WorkspaceRoute): Record<string, number> {
  const key = routeKey(route);
  return route.kind === 'page' && pane.shown.includes(key)
    ? { ...pane.pageOpens, [key]: (pane.pageOpens[key] ?? 0) + 1 } : pane.pageOpens;
}

/* Moves the pane to the step at `index` of its history, as Back, Forward
   and the "Back to" menu do. Arriving at a page counts as an open, so a page
   whose first read the sidecar refused reads again. */
function stepTo(pane: WorkspacePane, index: number): WorkspacePane {
  return { ...pane, index, pageOpens: countPageOpen(pane, pane.history[index]) };
}

function visit(pane: WorkspacePane, route: WorkspaceRoute): WorkspacePane {
  const current = currentView(pane);
  const pageOpens = countPageOpen(pane, route);
  if (samePlace(current, route)) {
    if (!carriesNews(route) && !carriesNews(current) && route.kind !== 'page') return pane;
    const history = [...pane.history];
    history[pane.index] = route;
    return { ...pane, history, pageOpens };
  }
  /* Opening something new clears the steps ahead, as a browser does. */
  const history = [...pane.history.slice(0, pane.index + 1), route].slice(-WORKSPACE_HISTORY_LIMIT);
  return { ...pane, history, index: history.length - 1, pageOpens };
}

/* Rebuilds a pane's history with each step as `step` gives it, and without
   the steps it returns null for. The pane then shows what its step became,
   or the nearest step before it, and the Inbox when no step is left. Two
   steps left side by side at the same place merge into one. */
function mapSteps(pane: WorkspacePane, step: (route: WorkspaceRoute) => WorkspaceRoute | null): WorkspacePane {
  const history: WorkspaceRoute[] = [];
  let index = 0;
  pane.history.forEach((route, at) => {
    const next = step(route);
    if (next === null) return;
    if (history.length && samePlace(history[history.length - 1], next)) history[history.length - 1] = next;
    else history.push(next);
    if (at <= pane.index) index = history.length - 1;
  });
  if (!history.length) return { ...pane, history: [INBOX], index: 0 };
  return { ...pane, history, index };
}

/* Removes the steps `drop` names. */
function withoutSteps(pane: WorkspacePane, drop: (route: WorkspaceRoute) => boolean): WorkspacePane {
  if (!pane.history.some(drop)) return pane;
  return mapSteps(pane, route => drop(route) ? null : route);
}

/** The coordinator page an agent step of a coordinator's session shows instead: keep the agent section on its project page. */
export function asCoordinatorStep(route: WorkspaceRoute, projectId: string): WorkspaceRoute {
  return { kind: 'coordinator', projectId, ...((route.section === 'terminal' || route.section === 'messages') && { section: route.section }),
    ...(route.notification && { notification: route.notification }) };
}

/* Keeps each pane's mounted views to the steps of its own history, never a
   view the other pane shows, and at most KEPT_VIEWS of them. */
function settle(layout: WorkspaceLayout): WorkspaceLayout {
  layout.panes = layout.panes.map((pane, at) => {
    const current = routeKey(currentView(pane));
    const other = layout.panes[1 - at];
    const elsewhere = other && layout.panes.length === 2 ? routeKey(currentView(other)) : null;
    const inHistory = new Set(pane.history.map(routeKey));
    const shown = [current, ...pane.shown.filter(key => key !== current && inHistory.has(key)
      && !(key === elsewhere && showsOnce(key)))].slice(0, KEPT_VIEWS);
    const pageOpens = Object.fromEntries(Object.entries(pane.pageOpens).filter(([key]) => shown.includes(key)));
    const same = shown.length === pane.shown.length && shown.every((key, i) => key === pane.shown[i])
      && Object.keys(pageOpens).length === Object.keys(pane.pageOpens).length;
    return same ? pane : { ...pane, shown, pageOpens };
  });
  return layout;
}

function notificationEpoch(route: WorkspaceRoute) {
  return route.notification?.kind === 'inbox' ? undefined : route.notification?.storeEpoch;
}

/** A saved layout's panes: each pane's history and the step it shows. */
export interface SavedPanes {
  panes: { history: WorkspaceRoute[]; index: number }[];
  activePane: number;
  splitFraction: number;
}

/** A layout from a saved one, with each pane keeping only the view it shows mounted. */
export function restoredLayout(saved: SavedPanes): WorkspaceLayout {
  let layout: WorkspaceLayout = {
    panes: saved.panes.map(pane => ({ history: [...pane.history], index: pane.index, shown: [], pageOpens: {} })),
    activePane: saved.activePane, splitFraction: saved.splitFraction,
  };
  /* Both panes saved on one item: the second steps away from it. */
  if (layout.panes.length === 2 && shownElsewhere(layout, 1, currentView(layout.panes[1]))) {
    const key = routeKey(currentView(layout.panes[1]));
    layout = { ...layout, panes: [layout.panes[0], withoutSteps(layout.panes[1], route => routeKey(route) === key)] };
  }
  return settle(layout);
}

export type WorkspaceAction =
  | { type: 'open'; route: WorkspaceRoute; options: OpenOptions }
  | { type: 'history'; delta: -1 | 1; pane?: number }
  | { type: 'goTo'; pane: number; index: number }
  | { type: 'focus'; pane: number }
  | { type: 'split' | 'closeSecondPane' }
  | { type: 'removePage'; id: string }
  | { type: 'expireNotifications'; epoch?: number }
  | { type: 'resize'; fraction: number }
  | { type: 'dropMissing'; pane: number; expectedRoute: WorkspaceRoute }
  /* The tab the work item's page shows, kept on the pane's current step in place, with no new step. */
  | { type: 'workItemTab'; pane: number; workItemId: string; tab: WorkItemTab }
  /* Each coordinator's session id with its project's id. */
  | { type: 'coordinatorSteps'; projects: ReadonlyMap<string, string> };

/* The state itself when an action changed nothing, so the workspace and its saved layout skip the update. */
export function workspaceReducer(state: WorkspaceLayout, action: WorkspaceAction): WorkspaceLayout {
  const next = reduce(state, action);
  const same = next.activePane === state.activePane && next.splitFraction === state.splitFraction
    && next.panes.length === state.panes.length && next.panes.every((pane, at) => pane === state.panes[at]);
  return same ? state : next;
}

function reduce(state: WorkspaceLayout, action: WorkspaceAction): WorkspaceLayout {
  const layout: WorkspaceLayout = { ...state, panes: [...state.panes] };
  switch (action.type) {
    case 'open': {
      const { route, options } = action;
      const from = options.pane ?? state.activePane;
      if (!layout.panes[from]) return state;
      const key = routeKey(route);
      if (options.otherPane) {
        const to = 1 - from;
        layout.panes[to] = layout.panes.length === 1 ? paneOf(route) : visit(layout.panes[to], route);
        /* A view sent to the other pane moves there. */
        if (showsOnce(key) && routeKey(currentView(layout.panes[from])) === key) {
          layout.panes[from] = withoutSteps(layout.panes[from], step => routeKey(step) === key);
        }
        layout.activePane = to;
        return settle(layout);
      }
      const other = layout.panes.length === 2 ? 1 - from : -1;
      const to = other >= 0 && shownElsewhere(layout, from, route) ? other : from;
      layout.panes[to] = visit(layout.panes[to], route);
      layout.activePane = to;
      return settle(layout);
    }
    case 'history': {
      const pane = action.pane ?? state.activePane;
      if (!layout.panes[pane]) return state;
      const index = stepTarget(state, pane, action.delta);
      if (index < 0) return state;
      layout.panes[pane] = stepTo(layout.panes[pane], index);
      layout.activePane = pane;
      return settle(layout);
    }
    case 'goTo': {
      const target = layout.panes[action.pane]?.history[action.index];
      if (!target || action.index === layout.panes[action.pane].index || shownElsewhere(state, action.pane, target)) return state;
      layout.panes[action.pane] = stepTo(layout.panes[action.pane], action.index);
      layout.activePane = action.pane;
      return settle(layout);
    }
    case 'focus':
      if (!layout.panes[action.pane] || state.activePane === action.pane) return state;
      layout.activePane = action.pane;
      return layout;
    case 'split':
      if (layout.panes.length === 2) return state;
      layout.panes.push(paneOf(INBOX));
      layout.activePane = 1;
      return settle(layout);
    case 'closeSecondPane':
      layout.panes = [layout.panes[0]];
      layout.activePane = 0;
      return settle(layout);
    case 'removePage': {
      const removed = (route: WorkspaceRoute) => route.kind === 'page' && route.id === action.id;
      layout.panes = layout.panes.map(pane => withoutSteps(pane, removed));
      return layout.panes.every((pane, at) => pane === state.panes[at]) ? state : settle(layout);
    }
    case 'expireNotifications': {
      const stale = (route: WorkspaceRoute) => {
        const epoch = notificationEpoch(route);
        return epoch !== undefined && epoch !== action.epoch;
      };
      /* A pane that showed an expired step lands on the Inbox's list, as a
         click from an older store does. */
      layout.panes = layout.panes.map(pane => {
        const kept = withoutSteps(pane, stale);
        return kept !== pane && stale(currentView(pane)) ? visit(kept, { kind: 'inbox', listTab: 'open' }) : kept;
      });
      return layout.panes.every((pane, at) => pane === state.panes[at]) ? state : settle(layout);
    }
    case 'dropMissing': {
      const pane = layout.panes[action.pane];
      if (!pane || currentView(pane) !== action.expectedRoute) return state;
      const key = routeKey(action.expectedRoute);
      layout.panes[action.pane] = withoutSteps(pane, route => routeKey(route) === key);
      return settle(layout);
    }
    case 'workItemTab': {
      /* Only while the pane still shows that work item: a report that comes after the pane moved on changes nothing. */
      const pane = layout.panes[action.pane];
      const current = pane && currentView(pane);
      if (!current || current.kind !== 'workItem' || current.id !== action.workItemId || current.tab === action.tab) return state;
      const history = [...pane.history];
      history[pane.index] = { ...current, tab: action.tab };
      layout.panes[action.pane] = { ...pane, history };
      return layout;
    }
    case 'resize':
      layout.splitFraction = Math.max(.2, Math.min(.8, action.fraction));
      return layout;
    case 'coordinatorSteps': {
      /* A coordinator's agent step, from a saved layout or from an open before
         the snapshot listed its session, becomes its coordinator page, as an
         open does (coordinatorRoute). So the page holds its one Terminal. */
      const projectOf = (route: WorkspaceRoute) => route.kind === 'agent' && route.id ? action.projects.get(route.id) : undefined;
      layout.panes = layout.panes.map(pane => pane.history.some(route => projectOf(route) !== undefined)
        ? mapSteps(pane, route => {
          const projectId = projectOf(route);
          return projectId === undefined ? route : asCoordinatorStep(route, projectId);
        })
        : pane);
      if (layout.panes.every((pane, at) => pane === state.panes[at])) return state;
      /* Both panes now on one coordinator's page: the pane the user isn't in steps away from it. */
      const away = 1 - layout.activePane;
      if (layout.panes.length === 2 && shownElsewhere(layout, away, currentView(layout.panes[away]))) {
        const key = routeKey(currentView(layout.panes[away]));
        layout.panes[away] = withoutSteps(layout.panes[away], route => routeKey(route) === key);
      }
      return settle(layout);
    }
  }
}
