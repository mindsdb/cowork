import { useEffect, useMemo } from 'react';
import type { WorkspaceMode } from '../../../../shared/factory-workspace';
import { activeView, workspaceReducer } from './workspaceModel';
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

export function useFactoryWindow({ scope, enabled, selectedMode, active, bringToFront, dismissDrawer, revealSidebar }: WindowOptions) {
  const panes = useWorkspacePanes(scope);
  const inbox = useFactoryInbox({ enabled, storeKey: scope, onOpen: next => {
    dismissDrawer();
    if (next.kind === 'agent') openAgentOpening(panes, next);
    else if (next.kind === 'item') panes.open({ kind: 'workItem', id: next.id, notification: next.notification });
    else panes.open({ kind: 'inbox', notification: next.notification, listTab: next.kind === 'list' ? next.tab : undefined });
  } });
  const epoch = inbox.load.snapshot?.epoch;
  const { expireNotifications } = panes;
  // The saved layout may keep changing while an early notification waits for the first Inbox snapshot.
  // Save the other steps normally and include the deep link only once its store is confirmed.
  const persistable = useMemo(() => workspaceReducer(panes.layout, { type: 'expireNotifications', epoch }), [panes.layout, epoch]);
  const hasExpired = persistable !== panes.layout;
  useEffect(() => { if (hasExpired && epoch !== undefined) expireNotifications(epoch); }, [epoch, expireNotifications, hasExpired]);
  const restore = useWorkspaceRestore({ scopeKey: scope, enabled: Boolean(scope && scope !== 'signed-out'), selectedMode,
    layout: panes.layout, replaceLayout: panes.replaceLayout, persistable });
  useNativeWorkspaceClose(active, panes.closeSecondPane);
  const view = inboxViewFor(panes.route, inbox.view, inbox.load.snapshot?.epoch);
  const items = useWorkspaceItems(scope, panes, inbox, restore.restoredPanes, active, enabled, bringToFront);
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
  /* The work item in view: the one the active pane shows, or whose agent or page it shows. */
  const itemId = items.describe(activeView(panes.layout)).workItem?.id;
  return { panes, inbox, items, restore, view, itemId,
    notificationsUnavailable, openAsk, navigationKey: JSON.stringify([scope, active, panes.layout.activePane, panes.route]) };
}
