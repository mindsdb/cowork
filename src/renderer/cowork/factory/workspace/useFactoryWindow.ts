import { useEffect, useMemo } from 'react';
import type { WorkspaceMode } from '../../../../shared/factory-workspace';
import { paneFor, routeKey, selectedTab, workspaceReducer, type WorkspaceRoute } from './workspaceModel';
import { useFactoryInbox } from '../inbox/useFactoryInbox';
import { useNotificationClicks } from '../inbox/useNotificationClicks';
import { inboxViewFor } from './FactoryTabContent';
import { useWorkspaceItems } from './useWorkspaceItems';
import { useNativeWorkspaceClose, useWorkspaceRestore } from './useWorkspaceRestore';
import { useWorkspaceTabs } from './useWorkspaceTabs';

interface WindowOptions {
  scope: string;
  enabled: boolean;
  selectedMode?: WorkspaceMode;
  active: boolean;
  bringToFront: () => void;
  dismissDrawer: () => void;
  revealSidebar: () => void;
}

export function useFactoryWindow({ scope, enabled, selectedMode, active, bringToFront, dismissDrawer, revealSidebar }: WindowOptions) {
  const tabs = useWorkspaceTabs(scope);
  const inbox = useFactoryInbox({ enabled, storeKey: scope, onOpen: next => {
    dismissDrawer();
    if (next.kind === 'agent') {
      /* An Anton agent's ask opens in the agent's Chat: in place in its work
         item's tab, from that tab's root, unless the agent has its own tab
         open. The root route carries the notification, so a click from an
         older store closes the tab (expireNotifications). */
      const agent: WorkspaceRoute = { kind: 'agent', id: next.sessionId };
      if (next.workItemId && paneFor(tabs.layout, routeKey(agent)) < 0) {
        const item: WorkspaceRoute = { kind: 'workItem', id: next.workItemId, notification: next.notification };
        tabs.open(item, { atRoot: true });
        tabs.open(agent, { sourceKey: routeKey(item), inPlace: true });
      } else tabs.open({ ...agent, notification: next.notification }, { atRoot: true });
    } else if (next.kind === 'item') tabs.open({ kind: 'workItem', id: next.id, notification: next.notification }, { atRoot: true });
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
