import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { WorkspaceMode } from '../../../../shared/factory-workspace';
import { HOME_TAB, activeView, routeKey, asCoordinatorStep, workspaceReducer, type OpenOptions, type WorkspaceAction, type WorkspaceRoute } from './workspaceModel';
import { useAgentsInView } from './agentsInView';
import { coordinatorAskTarget, type FactoryAsk } from '../asks/types';
import type { InboxAgent } from '../inbox/inboxModel';
import { useFactoryInbox, type AgentOpening } from '../inbox/useFactoryInbox';
import { useNotificationClicks } from '../inbox/useNotificationClicks';
import { inboxViewFor } from './FactoryViewContent';
import { useWorkspaceItems } from './useWorkspaceItems';
import { useWorkspaceRestore } from './useWorkspaceRestore';
import { useWorkspaceTabs, type WorkspaceTabs } from './useWorkspaceTabs';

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
 * ask's card first. The notification names its work item even before the
 * first snapshot, and carries the store epoch so an expired click drops out.
 */
export function openAgentOpening(tabs: Pick<WorkspaceTabs, 'open'>, next: AgentOpening): void {
  const owner = next.workItemId ? { workItemId: next.workItemId } : {};
  tabs.open(next.notification.anton ? { kind: 'agent', id: next.sessionId, ...owner, notification: next.notification }
    : { kind: 'agent', id: next.sessionId, ...owner, section: 'terminal', notification: next.notification });
}

/*
 * Every open of a coordinator's agent lands on its project's coordinator
 * page, preserving its requested section. The page
 * holds the coordinator's one Terminal, so it never shows twice. A session
 * the snapshot doesn't list yet opens as an agent, and turns into its page
 * once the snapshot lists it.
 */
export function coordinatorRoute(route: WorkspaceRoute, sessions: readonly InboxAgent[] | undefined): WorkspaceRoute {
  if (route.kind !== 'agent' || !route.id) return route;
  const row = sessions?.find(agent => agent.session_id === route.id);
  if (row?.flow_agent !== 'coordinator') return route;
  return asCoordinatorStep(route, row.project_id);
}

export function useFactoryWindow({ scope, enabled, selectedMode, active, bringToFront, dismissDrawer, revealSidebar }: WindowOptions) {
  const ownTabs = useWorkspaceTabs(scope);
  /* onOpen runs on a click, after `tabs` below is set. */
  const inbox = useFactoryInbox({ enabled, storeKey: scope, onOpen: next => {
    dismissDrawer();
    if (next.kind === 'coordinator') tabs.open({ kind: 'coordinator', projectId: next.notification.projectId,
      ...(next.notification.section && { section: next.notification.section }), notification: next.notification });
    else if (next.kind === 'agent' && next.notification.kind === 'coordinator') {
      tabs.open({ kind: 'coordinator', projectId: next.notification.projectId, notification: next.notification });
    } else if (next.kind === 'agent') openAgentOpening(tabs, next);
    else if (next.kind === 'item') {
      const target = next.notification;
      const focusExisting = !target || (target.kind === 'work-item' && !target.askId && !target.changeLine);
      tabs.open({ kind: 'workItem', id: next.id, notification: target, ...(next.title && { title: next.title }) }, { focusExisting });
    } else if (next.kind === 'library-thread') {
      /* The step carries the notification, so a click from an older store drops out (expireNotifications). */
      tabs.open({ kind: 'page', id: next.notification.pageId, sendId: next.notification.sendId, notification: next.notification });
    }
    else tabs.open({ kind: 'inbox', notification: next.notification, listTab: next.kind === 'list' ? next.tab : undefined });
  } });
  const sessions = inbox.load.snapshot?.sessions;
  const ownOpen = ownTabs.open;
  const reportedOwners = useRef<ReadonlyMap<string, string | null>>(new Map());
  const { markRead } = inbox;
  /* Every open of a work item's page clears its New mark: a row's click in
     the side bar or Work items, a notification's, a search result's or a
     breadcrumb's. So does an agent's ask notification, which opens the agent
     for its work item. */
  const open = useCallback((route: WorkspaceRoute, options?: OpenOptions) => {
    if (route.kind === 'workItem' && route.id) markRead(route.id);
    if (route.kind === 'agent' && route.notification?.kind === 'agent') markRead(route.notification.workItemId);
    const destination = coordinatorRoute(route, sessions);
    const owner = destination.kind === 'agent'
      ? sessions?.find(row => row.session_id === destination.id)?.work_item_id ?? destination.workItemId
      : destination.workItemId;
    const workItemId = owner ?? reportedOwners.current.get(routeKey(destination));
    ownOpen(workItemId && (destination.kind === 'page' || destination.kind === 'agent')
      ? { ...destination, workItemId } : destination, options);
  }, [ownOpen, sessions, markRead]);
  /* Back, Forward and a pick from a tab's history open a work item's page
     too, and clear its mark the same way. */
  const { layout: ownLayout, history: ownHistory, goTo: ownGoTo } = ownTabs;
  const readStep = useCallback((step: Extract<WorkspaceAction, { type: 'history' | 'goTo' }>) => {
    const next = workspaceReducer(ownLayout, step);
    const reached = activeView(next);
    if (next !== ownLayout && reached.kind === 'workItem' && reached.id) markRead(reached.id);
  }, [ownLayout, markRead]);
  const history = useCallback((delta: -1 | 1, key?: string) => {
    readStep({ type: 'history', delta, key });
    ownHistory(delta, key);
  }, [readStep, ownHistory]);
  const goTo = useCallback((key: string, index: number) => {
    readStep({ type: 'goTo', key, index });
    ownGoTo(key, index);
  }, [readStep, ownGoTo]);
  const tabs: WorkspaceTabs = { ...ownTabs, open, history, goTo };
  const epoch = inbox.load.snapshot?.epoch;
  const { expireNotifications } = tabs;
  // The saved layout may keep changing while an early notification waits for the first Inbox snapshot.
  // Save the other steps normally and include the deep link only once its store is confirmed.
  const persistable = useMemo(() => workspaceReducer(ownLayout, { type: 'expireNotifications', epoch }), [ownLayout, epoch]);
  const hasExpired = persistable !== ownLayout;
  useEffect(() => { if (hasExpired && epoch !== undefined) expireNotifications(epoch); }, [epoch, expireNotifications, hasExpired]);
  const restore = useWorkspaceRestore({ scopeKey: scope, enabled: Boolean(scope && scope !== 'signed-out'), selectedMode,
    layout: ownLayout, restoreLayout: tabs.restoreLayout, persistable });
  useAgentsInView({ enabled, active, layout: ownLayout, sessions, streamOpens: inbox.load.streamOpens });
  const view = inboxViewFor(ownTabs.route, inbox.view, inbox.load.snapshot?.epoch);
  const items = useWorkspaceItems(scope, tabs, inbox, restore.restoredTabs, active, enabled, bringToFront);
  const owners = useMemo(() => {
    const known = new Map<string, string | null>();
    for (const [id, receipt] of items.receipts) known.set('agent:' + id, receipt.workItemId);
    for (const row of sessions ?? []) known.set('agent:' + row.session_id, row.work_item_id);
    for (const [key, page] of items.reports) {
      if (key.startsWith('page:') && page.outcome === 'ready') known.set(key, page.workItem?.id ?? null);
    }
    return known;
  }, [sessions, items.receipts, items.reports]);
  const coordinators = useMemo(() => new Map((sessions ?? []).filter(row => row.flow_agent === 'coordinator')
    .map(row => [row.session_id, row.project_id])), [sessions]);
  const { resolveOwners } = tabs;
  useLayoutEffect(() => { reportedOwners.current = owners; }, [owners]);
  useEffect(() => {
    if (owners.size || coordinators.size) resolveOwners(owners, coordinators);
  }, [owners, coordinators, resolveOwners, ownLayout]);
  const notificationsUnavailable = useNotificationClicks(enabled, scope, target => {
    bringToFront();
    inbox.showNotification(target);
    if (target.kind === 'inbox' && target.needsYou) revealSidebar();
  });
  const openAsk = (ask: FactoryAsk) => {
    bringToFront();
    if (ask.work_item_id === null) inbox.showNotification(coordinatorAskTarget(ask, epoch));
    else tabs.open({ kind: 'workItem', id: ask.work_item_id });
  };
  /* The work item in view: the one the active tab shows, or whose agent or page it shows. */
  const itemId = ownLayout.activeTab === HOME_TAB ? undefined : ownLayout.activeTab.slice('workItem:'.length);
  return { tabs, inbox, items, restore, view, itemId,
    notificationsUnavailable, openAsk, navigationKey: JSON.stringify([scope, active, ownLayout.activeTab, ownTabs.route]) };
}
