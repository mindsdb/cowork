/*
 * Entering Factory, or picking a project there, is the user's go on that
 * project's coordinator: it opens the project's Coordinator page and starts
 * or resumes its coordinator with no click (bringCoordinatorWithNoClick).
 *
 * An entry is Factory turning ready on screen: a click into Factory, or a
 * launch straight into it once its window is restored and the Inbox's first
 * snapshot loaded, while Factory is signed in and the shell runs Claude Code
 * tabs. It brings the coordinator of the project the Coordinator row opens on
 * at that moment, once. An entry that follows a notification, or a restore
 * that brought back a pane on a place of its own, brings the coordinator and
 * leaves that place on screen. A pick is a project the user picks in a
 * Start box's chip or on the Coordinator page's switcher (pickFactoryProject)
 * while Factory is ready; it brings the picked project's coordinator and drops the
 * bring of the project the user left if that one sent nothing yet. Nothing
 * else brings one: not the window's focus, not an agent tab that opens, and
 * not a pick that followed another project's work item, agent or
 * coordinator on screen.
 *
 * What a bring does is noClickStep's answer, so a coordinator the user chose
 * Leave it stopped for stays stopped, an open Replace card waits for its
 * answer, and a failed coordinator resumes at most once per launch in an app
 * run. A start runs only on a MindsHub pick: on the user's own sign-in the
 * page's start card waits for the user's click. A launch warning holds the
 * go for the page's Start anyway. Each bring writes one line to desktop.log
 * naming what it did.
 */
import { useEffect, useEffectEvent, useRef } from 'react';
import type { CoordinatorBringTrigger } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { useFactorySignedOut } from '../account/useFactoryAccount';
import { onFactoryProjectPicked } from '../factoryProject';
import type { StartCatalog } from '../start/StartPicks';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { bringCoordinatorWithNoClick } from './coordinatorOnStart';

export interface CoordinatorOnEntryOptions {
  /* The account and server Factory's project is kept under (factoryProject). */
  readonly storeKey: string;
  /* Factory is on screen, its window restored and the Inbox's first snapshot
     loaded. */
  readonly ready: boolean;
  /* The project the Coordinator row opens on now, or null while none is known. */
  readonly projectId: string | null;
  /* The menus the coordinator's start card offers, as the Start box gets them. */
  readonly catalog: StartCatalog;
  /* What the active pane shows. */
  readonly route: WorkspaceRoute | null;
  /* Opens a route in the active pane. */
  readonly open: (route: WorkspaceRoute) => void;
  /* The workspace's restore brought back a pane on a place of its own, not
     the welcome or the Start box (useWorkspaceRestore's restoredPlace). The
     next entry then brings the coordinator and leaves the restored panes as
     they came back, as a notification's destination does. */
  readonly restoredPlace: boolean;
}

export interface CoordinatorOnEntry {
  /* Says the next entry opens a place of its own, such as a notification's
     or an ask's, so it brings the coordinator but leaves the page it opened.
     It counts only for an entry that comes while Factory is signed in. */
  readonly arriveWithDestination: () => void;
}

function showsStartBox(route: WorkspaceRoute | null): boolean {
  return route?.kind === 'welcome' || route?.kind === 'start';
}

export function useCoordinatorOnEntry({ storeKey, ready, projectId, catalog, route, open, restoredPlace }: CoordinatorOnEntryOptions): CoordinatorOnEntry {
  const signedOut = useFactorySignedOut();
  const hosted = factoryLaunch.supportsHostedClaude();
  const active = ready && !signedOut && hosted;
  /* Each entry's number, the last entry that brought a coordinator, and
     whether the next entry opens a place of its own. */
  const entry = useRef({ seq: 0, brought: 0, active: false, destination: false });
  /* An entry can come now: Factory is signed in in a shell that runs Claude
     Code tabs. */
  const canEnter = useRef(false);
  useEffect(() => {
    canEnter.current = !signedOut && hosted;
  });
  const bringing = useRef<AbortController | null>(null);
  /* A restore that brought back a place says the next entry's destination,
     once per restore. It runs before the entry's effect below, so a restore
     that answers in the render Factory turns ready in still counts. */
  useEffect(() => {
    if (restoredPlace && !entry.current.active && canEnter.current) entry.current.destination = true;
  }, [restoredPlace]);

  const bring = useEffectEvent((trigger: CoordinatorBringTrigger, target: string, opensPage: boolean) => {
    bringing.current?.abort();
    const controller = new AbortController();
    bringing.current = controller;
    if (opensPage && !(route?.kind === 'coordinator' && route.projectId === target)) open({ kind: 'coordinator', projectId: target });
    void bringCoordinatorWithNoClick(target, storeKey, catalog, controller.signal).then(bring => {
      factoryLaunch.logCoordinatorBring?.({ trigger, projectId: target, bring });
    }).catch(() => {});
  });

  useEffect(() => {
    const state = entry.current;
    if (!active) {
      /* A destination this entry left unused, as with no project to bring,
         belongs to no later entry. */
      if (state.active) state.destination = false;
      state.active = false;
      /* A destination said while Factory can't enter belongs to no entry. */
      if (!canEnter.current) state.destination = false;
      return;
    }
    if (!state.active) {
      state.active = true;
      state.seq += 1;
    }
    if (projectId === null || state.brought === state.seq) return;
    state.brought = state.seq;
    const destination = state.destination;
    state.destination = false;
    bring('entry', projectId, !destination);
  }, [active, signedOut, projectId]);

  /* A pick opens the picked project's page too, except over a Start box,
     whose draft stays on screen. The Coordinator page's switcher opens the
     same page, which a pane shows once. A pick that followed the work item,
     the agent or the coordinator on screen is no go. */
  const picked = useEffectEvent((target: string) => {
    if (!active) {
      factoryLaunch.logCoordinatorBring?.({ trigger: 'pick', projectId: target, bring: 'not_ready' });
      return;
    }
    entry.current.brought = entry.current.seq;
    bring('pick', target, !showsStartBox(route));
  });
  useEffect(() => onFactoryProjectPicked(storeKey, (target, pick) => {
    if (pick.source !== 'follow') picked(target);
  }), [storeKey]);

  useEffect(() => () => bringing.current?.abort(), []);

  return {
    arriveWithDestination: () => {
      if (!entry.current.active && canEnter.current) entry.current.destination = true;
    },
  };
}
