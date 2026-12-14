/*
 * Which agents' pages the user has in view, for the sidecar's Inbox: an
 * event from an agent whose page is in view marks nothing New, since the
 * user watches it happen (cowork-server's cowork/factory/inbox_view.py).
 */
import { useEffect, useRef, useState } from 'react';
import { INBOX_IN_VIEW_MAX } from '../../../../shared/factory-contract';
import { coordinatorOf } from '../coordinator/CoordinatorPage';
import type { InboxAgent } from '../inbox/inboxModel';
import { reportAgentsInView } from '../workItems';
import { currentView, type WorkspaceLayout } from './workspaceModel';

/**
 * The agent sessions whose page a pane shows, in order. Each pane shows one
 * view, and a split shows both. An agent's page names its session; a
 * coordinator's page shows its project's coordinator (coordinatorOf). Nothing
 * is in view while Factory isn't on screen: another mode is picked, or the
 * window is hidden.
 */
export function agentsInView(layout: WorkspaceLayout, onScreen: boolean, sessions: readonly InboxAgent[]): string[] {
  if (!onScreen) return [];
  const ids = new Set<string>();
  for (const pane of layout.panes) {
    const route = currentView(pane);
    if (route.kind === 'agent' && route.id) ids.add(route.id);
    if (route.kind === 'coordinator' && route.projectId) {
      const coordinator = coordinatorOf(sessions, route.projectId);
      if (coordinator) ids.add(coordinator.session_id);
    }
  }
  return [...ids].sort().slice(0, INBOX_IN_VIEW_MAX);
}

function windowShown(): boolean {
  return document.visibilityState !== 'hidden';
}

/**
 * Reports the agents in view whenever they change, and again when the window
 * comes back into focus, since a restarted sidecar forgets the last report.
 * A hidden window has nothing in view. `active` is whether Factory is the
 * picked mode with nothing covering it; `enabled` whether Factory runs.
 */
export function useAgentsInView({ enabled, active, layout, sessions }: {
  enabled: boolean; active: boolean; layout: WorkspaceLayout; sessions: readonly InboxAgent[] | undefined;
}): void {
  const [shown, setShown] = useState(windowShown);
  /* Bumps on each focus, so the effect below sends the same list again. */
  const [focuses, setFocuses] = useState(0);
  useEffect(() => {
    const visibility = () => setShown(windowShown());
    const focus = () => setFocuses(count => count + 1);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focus);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focus);
    };
  }, []);
  const key = sessions ? JSON.stringify(agentsInView(layout, active && shown, sessions)) : null;
  /* What the sidecar last heard, starting from its own empty list. */
  const sent = useRef({ key: '[]', focuses: 0 });
  useEffect(() => {
    if (!enabled || key === null) return;
    const refocused = focuses !== sent.current.focuses && key !== '[]';
    if (key === sent.current.key && !refocused) return;
    sent.current = { key, focuses };
    /* A lost report leaves the sidecar's last list, so the next change or
       focus sends the whole list again. */
    reportAgentsInView(JSON.parse(key) as string[]).catch(() => {
      if (sent.current.key === key) sent.current = { key: '', focuses };
    });
  }, [enabled, key, focuses]);
}
