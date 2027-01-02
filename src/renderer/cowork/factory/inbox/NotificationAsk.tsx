import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { FactoryAskCards, type FactoryAskCardsProps } from '../asks/FactoryAskCards';
import type { FactoryAsk } from '../asks/types';
import { openFactoryAgentTerminal } from '../agent/agentPage';

type AskTarget = Exclude<FactoryNotificationTarget, { kind: 'inbox' | 'library-thread' }>;

export function matchesNotificationOpening(ask: FactoryAsk, target: AskTarget): boolean {
  return ask.ask_id === target.askId
    && (target.storeEpoch === undefined || ask.storeEpoch === target.storeEpoch)
    && (target.openedSeq === undefined || ask.opened_seq === target.openedSeq)
    && (target.openedAt === undefined || ask.opened_at === target.openedAt);
}

export function NotificationAsk({ target, asks, answer, agentRow, onOpenPage }: {
  target: AskTarget; asks: FactoryAsk[]; answer: FactoryAskCardsProps['onAnswer'];
  /* The asking agent's row, so a request to end names the agent by its kind. */
  agentRow?: FactoryAskCardsProps['agentRow'];
  /* Opens a page question's Library page at its item. */
  onOpenPage?: FactoryAskCardsProps['onOpenPage'];
}) {
  return <FactoryAskCards asks={asks.filter(ask => ask.state === 'open' && matchesNotificationOpening(ask, target)
    && (target.kind !== 'coordinator' || (ask.project_id === target.projectId && (!target.sessionId || ask.session_id === target.sessionId))))}
    onAnswer={answer} agentRow={agentRow} onOpenTerminal={openFactoryAgentTerminal} onOpenPage={onOpenPage} />;
}
