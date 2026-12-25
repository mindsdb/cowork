import { isCoordinatorRequest } from '../../../../shared/factory-notifications';
import { agentsLoad, isCoordinator } from '../agents/agentsModel';
import { isPageQuestion, type FactoryAsk } from '../asks/types';
import type { InboxAgent, InboxSnapshot } from '../inbox/inboxModel';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import type { FactoryCounts } from './types';

/** Whether a count input has something to show. No feed (null or undefined) and 0 show nothing. */
export function hasCount(n: number | null | undefined): n is number {
  return typeof n === 'number' && n > 0;
}

/**
 * Factory's counts, read from the Inbox the window loads whenever Factory is
 * offered (useFactoryWindow), so the switch's dot stays live in Cowork and Code.
 * The open-ask count is the one that lights the Dock's dot: countOpenFactoryAsks
 * over the same snapshot. The agents counts wait for the first snapshot: the running agents
 * and, among them, the ones in Needs you, from one agentsLoad pass. The Coordinator
 * row's dot shows while `waitingProject`, waitingCoordinatorProject's answer,
 * names a project, which the row then opens.
 */
export function factoryCountsOf(inbox: Pick<FactoryInbox, 'openAskCount' | 'load'>, waitingProject?: string | null): FactoryCounts {
  const snapshot = inbox.load.snapshot;
  const load = snapshot ? agentsLoad(snapshot.sessions) : null;
  return {
    ...(waitingProject && { coordinatorWaiting: true }),
    openAsks: inbox.openAskCount,
    agents: load?.running ?? null,
    agentsWaiting: load?.waiting ?? null,
  };
}

/* A coordinator's request that waits on the user while its agent doesn't
   wait in its Terminal, so the agent's own group never reads Needs you for
   it. A Replace waits through its offer and, once its note is written, its
   review; isCoordinatorRequest leaves it out while the note is being
   written. The other kinds wait until the user's answer is sent. */
function waitsBesideItsAgent(ask: FactoryAsk, sessions: readonly InboxAgent[]): boolean {
  if (!isCoordinatorRequest(ask, sessions)) return false;
  if (ask.kind === 'coordinator_replace' || ask.kind === 'coordinator_restart') return true;
  return !ask.sent_at && (ask.kind === 'work_item_change' || ask.kind === 'session_close' || isPageQuestion(ask));
}

/**
 * The project whose coordinator waits on the user, which the side bar's
 * Coordinator row marks and opens on its Chat. A coordinator waits while its
 * agent is in Needs you, as at the folder trust prompt, which opens no ask,
 * or while its permission's prompt still shows after an Allow; an allowed
 * command that runs takes it out of Needs you. It also waits on a request
 * beside its agent (waitsBesideItsAgent). Only a project Cowork can run
 * counts. The project the user came from wins when it waits, else the one
 * whose oldest wait began first. Null when no coordinator waits.
 */
export function waitingCoordinatorProject(snapshot: InboxSnapshot | null, canRun: (projectId: string) => boolean,
  sourceProject?: string | null): string | null {
  if (!snapshot) return null;
  /* Each waiting project, with the time its oldest wait began. */
  const since = new Map<string, number>();
  const wait = (projectId: string, at: string) => {
    if (canRun(projectId)) since.set(projectId, Math.min(since.get(projectId) ?? Infinity, Date.parse(at)));
  };
  for (const row of snapshot.sessions) {
    if (isCoordinator(row) && row.group === 'needs_you') wait(row.project_id, row.state_since);
  }
  for (const ask of snapshot.open_asks) {
    if (waitsBesideItsAgent(ask, snapshot.sessions)) wait(ask.project_id, ask.opened_at);
  }
  if (sourceProject && since.has(sourceProject)) return sourceProject;
  let oldest: [string, number] | null = null;
  for (const entry of since) {
    if (!oldest || entry[1] < oldest[1]) oldest = entry;
  }
  return oldest?.[0] ?? null;
}
