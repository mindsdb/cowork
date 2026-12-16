import { useCallback, useEffect, useMemo } from 'react';
import type { WorkspaceMode } from '../../../../shared/factory-workspace';
import { activeView, asCoordinatorStep, workspaceReducer, type OpenOptions, type WorkspaceAction, type WorkspaceRoute } from './workspaceModel';
import { useAgentsInView } from './agentsInView';
import { coordinatorAskTarget, type FactoryAsk } from '../asks/types';
import type { InboxAgent } from '../inbox/inboxModel';
import { useFactoryInbox, type AgentOpening } from '../inbox/useFactoryInbox';
import { useNotificationClicks } from '../inbox/useNotificationClicks';
import { inboxViewFor } from './FactoryViewContent';
import { useWorkspaceItems } from './useWorkspaceItems';
import { useNativeWorkspaceClose, useWorkspaceRestore } from './useWorkspaceRestore';
import { useWorkspacePanes, type WorkspacePanes } from './useWorkspacePanes';

interface WindowOptions {
  scope: string;
  enabled: boolean;
  selectedMode?: WorkspaceMode;
  active: boolean;
  bringToFront: () => void;
  dismissDrawer: () => void;
  revealSidebar: () => void;
}

/*
 * An agent's ask notification opens the agent where its page shows the ask: an
 * Anton agent on its Chat, and a Claude Code agent on its Terminal with the
 * ask's card first. It is one new step in the active pane, or focuses the
 * other pane when that pane shows the agent. The step carries the
 * notification, so a click from an older store drops out of the history
 * (expireNotifications), and the page shows the ask's card first.
 */
export function openAgentOpening(panes: Pick<WorkspacePanes, 'open'>, next: AgentOpening): void {
  panes.open(next.notification.anton ? { kind: 'agent', id: next.sessionId, notification: next.notification }
    : { kind: 'agent', id: next.sessionId, section: 'terminal', notification: next.notification });
}

/*
 * Every open of a coordinator's agent lands on its project's coordinator
 * page, preserving its requested section. The page
 * holds the coordinator's one Terminal, so it never shows twice. A session
 * the snapshot doesn't list yet opens as an agent, and turns into its page
 * once the snapshot lists it (coordinatorSteps).
 */
export function coordinatorRoute(route: WorkspaceRoute, sessions: readonly InboxAgent[] | undefined): WorkspaceRoute {
  if (route.kind !== 'agent' || !route.id) return route;
  const row = sessions?.find(agent => agent.session_id === route.id);
  if (row?.flow_agent !== 'coordinator') return route;
  return asCoordinatorStep(route, row.project_id);
}

export function useFactoryWindow({ scope, enabled, selectedMode, active, bringToFront, dismissDrawer, revealSidebar }: WindowOptions) {
  const ownPanes = useWorkspacePanes(scope);
  /* onOpen runs on a click, after `panes` below is set. */
  const inbox = useFactoryInbox({ enabled, storeKey: scope, onOpen: next => {
    dismissDrawer();
    if (next.kind === 'coordinator') panes.open({ kind: 'coordinator', projectId: next.notification.projectId,
      ...(next.notification.section && { section: next.notification.section }), notification: next.notification });
    else if (next.kind === 'agent' && next.notification.kind === 'coordinator') {
      panes.open({ kind: 'coordinator', projectId: next.notification.projectId, notification: next.notification });
    } else if (next.kind === 'agent') openAgentOpening(panes, next);
    else if (next.kind === 'item') panes.open({ kind: 'workItem', id: next.id, notification: next.notification });
    else if (next.kind === 'library-thread') {
      /* The step carries the notification, so a click from an older store drops out (expireNotifications). */
      panes.open({ kind: 'page', id: next.notification.pageId, sendId: next.notification.sendId, notification: next.notification });
    }
    else panes.open({ kind: 'inbox', notification: next.notification, listTab: next.kind === 'list' ? next.tab : undefined });
  } });
  const sessions = inbox.load.snapshot?.sessions;
  const ownOpen = ownPanes.open;
  const { markRead } = inbox;
  /* Every open of a work item's page clears its New mark: a row's click in
     the side bar or Work items, a notification's, a search result's or a
     breadcrumb's. So does an agent's ask notification, which opens the agent
     for its work item. */
  const open = useCallback((route: WorkspaceRoute, options?: OpenOptions) => {
    if (route.kind === 'workItem' && route.id) markRead(route.id);
    if (route.kind === 'agent' && route.notification?.kind === 'agent') markRead(route.notification.workItemId);
    ownOpen(coordinatorRoute(route, sessions), options);
  }, [ownOpen, sessions, markRead]);
  /* Back, Forward and a pick from a pane's history open a work item's page
     too, and clear its mark the same way. */
  const { layout: ownLayout, history: ownHistory, goTo: ownGoTo } = ownPanes;
  const readStep = useCallback((step: Extract<WorkspaceAction, { type: 'history' | 'goTo' }>) => {
    const next = workspaceReducer(ownLayout, step);
    const reached = activeView(next);
    if (next !== ownLayout && reached.kind === 'workItem' && reached.id) markRead(reached.id);
  }, [ownLayout, markRead]);
  const history = useCallback((delta: -1 | 1, pane?: number) => {
    readStep({ type: 'history', delta, pane });
    ownHistory(delta, pane);
  }, [readStep, ownHistory]);
  const goTo = useCallback((pane: number, index: number) => {
    readStep({ type: 'goTo', pane, index });
    ownGoTo(pane, index);
  }, [readStep, ownGoTo]);
  const panes: WorkspacePanes = { ...ownPanes, open, history, goTo };
  const epoch = inbox.load.snapshot?.epoch;
  const { expireNotifications } = panes;
  // The saved layout may keep changing while an early notification waits for the first Inbox snapshot.
  // Save the other steps normally and include the deep link only once its store is confirmed.
  const persistable = useMemo(() => workspaceReducer(panes.layout, { type: 'expireNotifications', epoch }), [panes.layout, epoch]);
  const hasExpired = persistable !== panes.layout;
  useEffect(() => { if (hasExpired && epoch !== undefined) expireNotifications(epoch); }, [epoch, expireNotifications, hasExpired]);
  /* A coordinator's agent step that a saved layout brought back, or that an
     open took before the snapshot listed the session, becomes its page once
     the snapshot lists it, so Back and a restore never show its Terminal twice. */
  const coordinators = useMemo(() => new Map((sessions ?? []).filter(row => row.flow_agent === 'coordinator')
    .map(row => [row.session_id, row.project_id])), [sessions]);
  const { coordinatorSteps } = panes;
  const holdsCoordinatorSteps = useMemo(
    () => workspaceReducer(panes.layout, { type: 'coordinatorSteps', projects: coordinators }) !== panes.layout,
    [panes.layout, coordinators]);
  useEffect(() => { if (holdsCoordinatorSteps) coordinatorSteps(coordinators); }, [coordinatorSteps, coordinators, holdsCoordinatorSteps]);
  const restore = useWorkspaceRestore({ scopeKey: scope, enabled: Boolean(scope && scope !== 'signed-out'), selectedMode,
    layout: panes.layout, replaceLayout: panes.replaceLayout, persistable });
  useNativeWorkspaceClose(active, panes.closeSecondPane);
  useAgentsInView({ enabled, active, layout: panes.layout, sessions, streamOpens: inbox.load.streamOpens });
  const view = inboxViewFor(panes.route, inbox.view, inbox.load.snapshot?.epoch);
  const items = useWorkspaceItems(scope, panes, inbox, restore.restoredPanes, active, enabled, bringToFront);
  const notificationsUnavailable = useNotificationClicks(enabled, scope, target => {
    bringToFront();
    inbox.showNotification(target);
    if (target.kind === 'inbox' && target.needsYou) revealSidebar();
  });
  const openAsk = (ask: FactoryAsk) => {
    bringToFront();
    if (ask.work_item_id === null) inbox.showNotification(coordinatorAskTarget(ask, epoch));
    else inbox.showItem(ask.work_item_id);
  };
  /* The work item in view: the one the active pane shows, or whose agent or page it shows. */
  const itemId = items.describe(activeView(panes.layout)).workItem?.id;
  return { panes, inbox, items, restore, view, itemId,
    notificationsUnavailable, openAsk, navigationKey: JSON.stringify([scope, active, panes.layout.activePane, panes.route]) };
}
