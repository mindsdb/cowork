/*
 * The work item page's word on the line of the user's answer to its Codex
 * tab writer's plan, Approve build plan's or Keep planning's. While desktop
 * main's queue holds the line, it says the agent hasn't got the answer yet
 * and why the line waits, in the queue's own words, which name the user's
 * step where the tab can't take text (ReasonLine). Once no line waits,
 * Continue shows while the line is due, as after Cowork quit before it
 * typed the line (ContinueCard, which reads only a plan's line here, since
 * the page names no step).
 */
import { KEEP_PLANNING_LINE } from '../../../../shared/factory-send-queue';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { ContinueCard } from '../agent/ContinueCard';
import type { FactoryAsk } from '../asks/types';
import { ReasonLine } from '../queue/QueuedItem';
import { queueOf, useSendQueue } from '../queue/sendQueueStore';
import type { InboxAgent } from './inboxModel';

export function WorkItemPlanLine({ agent, name, events, openAsks }: {
  /* The work item's current agent. */
  agent: InboxAgent;
  /* The agent's title: "Build". */
  name: string;
  events: readonly WorkItemEvent[];
  openAsks: readonly Pick<FactoryAsk, 'session_id' | 'state' | 'kind'>[];
}) {
  const { t } = useTranslation('factoryInbox');
  const { state } = useSendQueue();
  if (agent.harness !== 'codex_tab') return null;
  const waiting = queueOf(state, agent.session_id)?.items.find(item => item.kind === 'text' && item.box === 'plan_delivery');
  return <>
    {waiting?.kind === 'text' && <div role="status">
      <p className="factory-wi-empty">
        {t(waiting.text === KEEP_PLANNING_LINE ? 'workItemPage.planLine.keepPlanning' : 'workItemPage.planLine.approved', { agent: name })}
      </p>
      <ReasonLine reason={waiting.reason} agent={name} watchCause={null} screen={waiting.screen ?? null} />
    </div>}
    {/* The page reads no hosted tab: a Continue whose tab ended says so. */}
    <ContinueCard agent={agent} name={name} step={null} takesTicket={false} signOff={{ events, openAsks }} running mayWrite />
  </>;
}
