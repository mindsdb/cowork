import { X } from 'lucide-react';
import { useContext } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { AskCardsInFull } from './askCardsInFull';
import { askProjectionKey, type FactoryAsk } from './types';
import './ask-cards.css';

/** What an open ask says once an answer came from outside the window and
 * Cowork refused it (`refused_at`), or null. */
function useRefusal(ask: FactoryAsk): string | null {
  const { t } = useTranslation('factory');
  const stageAsk = useContext(AskCardsInFull);
  if (stageAsk?.refused_at && !stageAsk.sent_at && stageAsk.ask_id === ask.ask_id
    && stageAsk.project_id === ask.project_id && askProjectionKey(stageAsk) === askProjectionKey(ask)) return null;
  return ask.state === 'open' && !ask.sent_at && ask.refused_at
    ? t(ask.kind === 'plan_review' ? 'asks.planRefused' : 'asks.refused') : null;
}

/** The refusal as a line of its ask's card or Details. */
export function AskRefusal({ ask }: { ask: FactoryAsk }) {
  const refusal = useRefusal(ask);
  return refusal && <p role="note" className="factory-ask__refusal">{refusal}</p>;
}

/** The refusal under its ask's row or one-line plan. The row's Details shows
 * it in this line's place while it is open, so it reads once. */
export function AskRowRefusal({ ask }: { ask: FactoryAsk }) {
  const refusal = useRefusal(ask);
  return refusal && <p role="note" className="factory-ask-refused">
    <X aria-hidden="true" size={14} strokeWidth={1.8} /><span>{refusal}</span></p>;
}
