import { HOSTED_HARNESSES, isOneOf, isServiceHarness } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import type { FactoryAsk } from '../asks/types';
import { replyingAgents, waitingAsks, type InboxAgent, type InboxEntry } from './inboxModel';
import type { FactoryInbox } from './useFactoryInbox';

/** What a Needs you row's button opens: the ask on the work item's page, the
 * box its reply goes in there, or the agent whose terminal holds the prompt. */
export type NeedsYouStep =
  | { readonly kind: 'answer'; readonly ask: FactoryAsk }
  | { readonly kind: 'terminal'; readonly agent: InboxAgent }
  | { readonly kind: 'reply' };

/* An ask that only its agent's terminal answers, such as a Codex tab's Plan mode question. */
function answeredInTerminal(ask: FactoryAsk, agent: InboxAgent | undefined): agent is InboxAgent {
  return agent !== undefined && isOneOf(HOSTED_HARNESSES, agent.harness) && ask.answerable_in.includes('tab') && !ask.answerable_in.includes('inbox');
}

/** The one thing a Needs you row's button opens: its oldest open ask, else the
 * agent that waits at a prompt in its terminal, else the reply an agent waits
 * for. Null on a row that needs nothing. */
export function needsYouStep(entry: InboxEntry): NeedsYouStep | null {
  if (entry.standing !== 'needs_you') return null;
  const ask = waitingAsks(entry).at(0);
  if (ask) {
    const agent = entry.agents.find(row => row.session_id === ask.session_id);
    return answeredInTerminal(ask, agent) ? { kind: 'terminal', agent } : { kind: 'answer', ask };
  }
  const waiting = entry.prompt ?? (entry.wait?.kind === 'agent' ? entry.wait.agent
    : entry.agents.find(agent => agent.group === 'needs_you' && agent.flow_agent !== 'sub_session'));
  if (waiting) return { kind: 'terminal', agent: waiting };
  return replyingAgents(entry.agents).length ? { kind: 'reply' } : null;
}

/** The button at a Needs you row's end. It opens the work item at what the row
 * asks, and never answers from the list. */
export function NeedsYouButton({ step, entry, inbox }: {
  step: NeedsYouStep; entry: InboxEntry; inbox: Pick<FactoryInbox, 'showItem' | 'showNotification' | 'markRead' | 'listSnapshot'>;
}) {
  const { t } = useTranslation('factoryInbox');
  const { id } = entry.item;
  switch (step.kind) {
    case 'answer': {
      const { ask } = step;
      return <Button size="sm" onClick={() => inbox.showNotification({ kind: 'work-item', workItemId: id, askId: ask.ask_id,
        storeEpoch: inbox.listSnapshot?.epoch, openedSeq: ask.opened_seq ?? undefined })}>{t('stageRow.answer')}</Button>;
    }
    case 'terminal': {
      /* A Codex engine or Anton agent has no terminal, so its Chat opens. */
      const { session_id: sessionId, harness } = step.agent;
      const chat = isServiceHarness(harness);
      return <Button size="sm" onClick={() => {
        inbox.markRead(id);
        (chat ? openFactoryAgentPage : openFactoryAgentTerminal)(sessionId);
      }}>{t(chat ? 'asks.reply.openChat' : 'asks.openTerminal', { ns: 'factory' })}</Button>;
    }
    case 'reply': return <Button size="sm" onClick={() => inbox.showItem(id)}>{t('row.reply')}</Button>;
  }
}
