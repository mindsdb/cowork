/*
 * The card at the top of the work items list after Cowork closed
 * unexpectedly: when it closed, how many agents were open, and each agent by
 * its kind, with its work item's title or, for the coordinator, its project.
 * An agent the restore brought back reads "Back", or "Back, idle" when it
 * came back idle. Dismiss closes the card until Cowork closes unexpectedly
 * again, and changes no agent. Desktop main keeps the card per store.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Check, X } from 'lucide-react';
import { diagnostic } from '../../../../shared/diagnostics';
import type { RestoreCard as RestoreCardData, RestoreCardAgent } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import { agentTitle } from '../agents/agentsLabels';
import type { Translate } from './inboxLabels';
import './RestoreCard.css';

const LOGGER = 'renderer.factory';
/* The Work items heading above the card (WorkItemsList.tsx). */
const WORK_ITEMS_HEADING = '[data-work-items-heading]';

async function reportFailure(action: () => Promise<void>, event: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', event, error);
  }
}

/* The card desktop main holds for the current store, or null while none
   shows. It reads the card on mount, since the restore can save it before
   the list mounts, and follows every change after that. */
function useRestoreCard(): [RestoreCardData | null, (card: RestoreCardData | null) => void] {
  const [card, setCard] = useState<RestoreCardData | null>(null);
  useEffect(() => {
    let active = true;
    /* A card pushed while the read is in flight is newer than its answer. */
    let pushed = false;
    const unsubscribe = factoryLaunch.onRestoreCard?.((next) => {
      pushed = true;
      if (active) setCard(next);
    });
    void reportFailure(async () => {
      const current = await factoryLaunch.restoreCard?.();
      if (active && !pushed && current !== undefined) setCard(current);
    }, 'restore_card_read_failed');
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, []);
  return [card, setCard];
}

function backLabel(t: Translate, agent: RestoreCardAgent): string | null {
  if (agent.back === 'back') return t('restoreCard.back');
  if (agent.back === 'back_idle') return t('restoreCard.backIdle');
  return null;
}

export function RestoreCard() {
  const { t, i18n } = useTranslation('factoryInbox');
  const [card, setCard] = useRestoreCard();
  const headerId = useId();
  const section = useRef<HTMLElement>(null);
  if (!card) return null;

  const time = new Date(card.closedAt).toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' });
  const dismiss = () => {
    /* The Dismiss button goes with the card, so focus moves to the heading
       first rather than dropping to the page. */
    section.current?.ownerDocument.querySelector<HTMLElement>(WORK_ITEMS_HEADING)?.focus();
    setCard(null);
    void reportFailure(async () => { await factoryLaunch.dismissRestoreCard?.(); }, 'restore_card_dismiss_failed');
  };
  return <section ref={section} className="factory-restore" aria-labelledby={headerId}>
    <div className="factory-restore__header">
      <p id={headerId} className="factory-restore__title">
        {t('restoreCard.header', { time, count: card.agentCount })}
      </p>
      <button type="button" className="factory-restore__dismiss" aria-label={t('restoreCard.dismiss')} title={t('restoreCard.dismiss')}
        onClick={dismiss}>
        <X size={18} aria-hidden />
      </button>
    </div>
    {card.agents.length > 0 && <ul className="factory-restore__rows">
      {card.agents.map((agent) => {
        const detail = agent.workItemTitle ?? agent.projectLabel;
        const back = backLabel(t, agent);
        return <li key={agent.sessionId} className="factory-restore__row">
          <span>{agentTitle(t, { name: agent.name, flow_agent: agent.flowAgent })}</span>
          {detail && <span className="factory-restore__detail">· {detail}</span>}
          {back && <span className="factory-restore__status">
            <Check size={14} className="factory-restore__check" aria-hidden />{back}
          </span>}
        </li>;
      })}
    </ul>}
  </section>;
}
