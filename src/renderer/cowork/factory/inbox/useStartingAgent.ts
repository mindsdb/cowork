import { useState } from 'react';
import type { FlowAgent } from '../../../../shared/factory-contract';
import { agentProposal, type FactoryAsk } from '../asks/types';
import { useSavedStartLaunch } from '../start/savedStartLaunch';
import type { InboxSnapshot } from './inboxModel';

/**
 * The agent a Start in this window is launching on the work item, or null.
 * The Start's ask closes with its answer, and the agent joins the work item
 * only once its launch makes a session, so between the two nothing else says
 * an agent is on its way. A launch that ended still counts until the read
 * after it, which lists the agent, or the ask a failed launch opened again.
 * A saved Start's launch answers no ask, so it names its agent itself
 * (launchSavedStart).
 *
 * The snapshot's `handoff_under_way` can't say this: it also holds for a
 * Start whose window closed before its launch, which still needs a Start.
 */
export function useStartingAgent(workItemId: string, asks: readonly FactoryAsk[] | undefined, snapshot: InboxSnapshot | null | undefined): FlowAgent | null {
  const sent = asks?.find(ask => ask.work_item_id === workItemId && ask.state === 'answered' && ask.submitting && agentProposal(ask));
  const saved = useSavedStartLaunch(workItemId);
  const starting = sent?.proposal?.flow_agent ?? saved;
  const [last, setLast] = useState<{ agent: FlowAgent; snapshot: InboxSnapshot | null | undefined } | null>(null);
  if (starting && (last?.agent !== starting || last.snapshot !== snapshot)) setLast({ agent: starting, snapshot });
  return starting ?? (last && last.snapshot === snapshot ? last.agent : null);
}
