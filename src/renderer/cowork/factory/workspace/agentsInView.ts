/*
 * Which agents' pages the user has in view, for the sidecar's Inbox: an
 * event from an agent whose page is in view marks nothing New, since the
 * user watches it happen (cowork-server's cowork/factory/inbox_view.py).
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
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
  return [...ids].sort();
}

function windowShown(): boolean {
  return document.visibilityState !== 'hidden';
}

/* Why the window reports: the agents in view may have changed, the window
   came back into focus, or the event stream opened again. */
type ReportCause = 'change' | 'focus' | 'open';

/**
 * Reports the agents in view whenever they change, and again when the window
 * comes back into focus or the event stream opens again, since a sidecar
 * that restarted forgets the last report. Each document sends its first list,
 * even an empty one, since the sidecar may still hold the list of the
 * document before a reload. A hidden window has nothing in view. `active` is
 * whether Factory is the picked mode with nothing covering it; `enabled`
 * whether Factory runs; `streamOpens` counts the stream's opens
 * (InboxLoad.streamOpens). Focus and visibility read the window as they
 * happen and set no state, so they render nothing.
 */
export function useAgentsInView({ enabled, active, layout, sessions, streamOpens = 0 }: {
  enabled: boolean; active: boolean; layout: WorkspaceLayout; sessions: readonly InboxAgent[] | undefined; streamOpens?: number;
}): void {
  /* The list the sidecar last heard, as its JSON; null matches no list. */
  const sent = useRef<string | null>(null);
  const report = useRef<(cause: ReportCause) => void>(() => {});
  useLayoutEffect(() => {
    report.current = cause => {
      if (!enabled || !sessions) return;
      const key = JSON.stringify(agentsInView(layout, active && windowShown(), sessions));
      /* Focus sends the same list again unless it is empty, as a restarted sidecar's own list is. */
      if (key === sent.current && (cause === 'change' || (cause === 'focus' && key === '[]'))) return;
      sent.current = key;
      /* A lost report leaves the sidecar's last list, so the next change or
         focus sends the whole list again. */
      reportAgentsInView(JSON.parse(key) as string[]).catch(() => {
        if (sent.current === key) sent.current = null;
      });
    };
  });
  useEffect(() => {
    const visibility = () => report.current('change');
    const focus = () => report.current('focus');
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focus);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focus);
    };
  }, []);
  useEffect(() => { report.current('change'); }, [enabled, active, layout, sessions]);
  /* The opens before this document mounted need nothing: its first report goes anyway. */
  const opensSeen = useRef(streamOpens);
  useEffect(() => {
    if (streamOpens === opensSeen.current) return;
    opensSeen.current = streamOpens;
    report.current('open');
  }, [streamOpens]);
}
