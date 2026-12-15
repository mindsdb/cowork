import { lightsCoordinator } from '../../../../shared/factory-notifications';
import { countActiveAgents } from '../agents/agentsModel';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import type { FactoryCounts } from './types';

/** Whether a count input has something to show. No feed (null or undefined) and 0 show nothing. */
export function hasCount(n: number | null | undefined): n is number {
  return typeof n === 'number' && n > 0;
}

/**
 * Factory's counts, read from the Inbox the window loads whenever Factory is
 * offered (useFactoryWindow), so the switch's dot stays live in Cowork and Code.
 * The open-ask count is the Dock badge's: countOpenFactoryAsks over the same
 * snapshot. The agents count waits for the first snapshot.
 */
export function factoryCountsOf(inbox: Pick<FactoryInbox, 'openAskCount' | 'load'>, coordinatorProject?: string | null): FactoryCounts {
  const snapshot = inbox.load.snapshot;
  /* A restart or replace card, or a change card, of the project's coordinator. */
  const waiting = coordinatorProject && snapshot?.open_asks.some(ask => ask.project_id === coordinatorProject
    && lightsCoordinator(ask));
  return { ...(waiting && { coordinatorWaiting: true }), openAsks: inbox.openAskCount, agents: snapshot ? countActiveAgents(snapshot.sessions) : null };
}
