import { useEffect, useMemo } from 'react';
import type { WorkspaceMode } from '../../../../shared/factory-workspace';
import { paneFor, routeKey, selectedTab, workspaceReducer, type WorkspaceRoute } from './workspaceModel';
import { useFactoryInbox, type AgentOpening } from '../inbox/useFactoryInbox';
import { useNotificationClicks } from '../inbox/useNotificationClicks';
import { inboxViewFor } from './FactoryTabContent';
import { useWorkspaceItems } from './useWorkspaceItems';
import { useNativeWorkspaceClose, useWorkspaceRestore } from './useWorkspaceRestore';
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
 * ask's card first. It opens in place in its work item's tab, from that tab's
 * root, unless the agent has its own tab open, which takes focus instead, or
 * has no work item. The root carries the notification, so a click from an
 * older store closes the tab (expireNotifications), and a Claude Code agent's
 * visit carries it too, so its page shows the ask's card first.
 */
export function openAgentOpening(tabs: Pick<WorkspaceTabs, 'layout' | 'open'>, next: AgentOpening): void {
  const agent: WorkspaceRoute = next.notification.anton ? { kind: 'agent', id: next.sessionId }
    : { kind: 'agent', id: next.sessionId, section: 'terminal', notification: next.notification };
  if (!next.workItemId || paneFor(tabs.layout, routeKey(agent)) >= 0) {
    tabs.open({ ...agent, notification: next.notification }, { atRoot: true });
    return;
  }
  const item: WorkspaceRoute = { kind: 'workItem', id: next.workItemId, notification: next.notification };
  tabs.open(item, { atRoot: true });
  tabs.open(agent, { sourceKey: routeKey(item), inPlace: true });
}

export function useFactoryWindow({ scope, enabled, selectedMode, active, bringToFront, dismissDrawer, revealSidebar }: WindowOptions) {
  const tabs = useWorkspaceTabs(scope);
  const inbox = useFactoryInbox({ enabled, storeKey: scope, onOpen: next => {
    dismissDrawer();
    if (next.kind === 'agent') openAgentOpening(tabs, next);
    else if (next.kind === 'item') tabs.open({ kind: 'workItem', id: next.id, notification: next.notification }, { atRoot: true });
    else tabs.open({ kind: 'inbox', notification: next.notification, listTab: next.kind === 'list' ? next.tab : undefined }, { atRoot: true });
  } });
  const epoch = inbox.load.snapshot?.epoch;
  const { expireNotifications } = tabs;
  // The saved layout may keep changing while an early notification waits for the first Inbox snapshot.
  // Save the other tabs normally and include the deep link only once its store is confirmed.
  const persistable = useMemo(() => workspaceReducer(tabs.layout, { type: 'expireNotifications', epoch }), [tabs.layout, epoch]);
  const hasExpired = persistable !== tabs.layout;
  useEffect(() => { if (hasExpired && epoch !== undefined) expireNotifications(epoch); }, [epoch, expireNotifications, hasExpired]);
  const restore = useWorkspaceRestore({ scopeKey: scope, enabled: Boolean(scope && scope !== 'signed-out'), selectedMode,
    layout: tabs.layout, replaceLayout: tabs.replaceLayout, persistable });
  useNativeWorkspaceClose(active, tabs.close);
  const view = inboxViewFor(tabs.route, inbox.view, inbox.load.snapshot?.epoch);
  const items = useWorkspaceItems(scope, tabs, inbox, restore.restoredKeys, active, enabled, bringToFront);
  const notificationsUnavailable = useNotificationClicks(enabled, scope, target => {
    bringToFront();
    inbox.showNotification(target);
    if (target.kind === 'inbox' && target.needsYou) revealSidebar();
  });
  const openAsk = (id: string | null) => {
    bringToFront();
    if (id === null) inbox.showList();
    else inbox.showItem(id);
  };
  const origin = selectedTab(tabs.layout)?.history[0];
  return { tabs, inbox, items, restore, view, itemId: origin?.kind === 'workItem' ? origin.id : undefined,
    notificationsUnavailable, openAsk, navigationKey: JSON.stringify([scope, active, tabs.layout.activePane, tabs.layout.panes[tabs.layout.activePane].active, tabs.route]) };
}
