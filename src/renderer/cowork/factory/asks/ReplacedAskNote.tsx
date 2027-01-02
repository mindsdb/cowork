import type { ReactElement } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { replacementOf, useReplacedAsks } from './replacedAsks';
import { askProjectionKey, type FactoryAsk } from './types';
import './ask-cards.css';

/** A note, the ask it is about, and the one it sends the user to, which a list
 * draws it above. */
export interface ReplacedAskNote {
  note: ReactElement;
  ask: FactoryAsk;
  replacement: FactoryAsk | null;
}

/** The notes of the asks that closed before the user's answer arrived, for
 * the list that `stood` says held them: "This ask was replaced. Answer the
 * one below." while `asks` holds the one that took its place, and else that
 * the ask closed first. An ask that `asks` still holds open shows none unless
 * the sidecar said that it closed. */
export function useReplacedAskNotes(stood: ((ask: FactoryAsk) => boolean) | undefined, asks: readonly FactoryAsk[]): ReplacedAskNote[] {
  const { t } = useTranslation('factory');
  const records = useReplacedAsks();
  if (!stood) return [];
  return records.filter(({ ask, closed }) => stood(ask)
    && (closed || !asks.some(other => other.state === 'open' && askProjectionKey(other) === askProjectionKey(ask)))).map(({ ask }) => {
    const replacement = replacementOf(ask, asks);
    return { ask, replacement, note: <p key={'replaced-' + ask.ask_id} role="status" className="factory-ask-replaced" data-replaced-ask={ask.ask_id}>
      <RefreshCw aria-hidden size={14} /><span>{t(replacement ? 'asks.replaced' : 'asks.closedFirst')}</span>
    </p> };
  });
}

/** The same notes, for a place that holds one ask's card or whose list leaves
 * with its last card. */
export function ReplacedAskNotes({ stood, asks }: { stood: (ask: FactoryAsk) => boolean; asks: readonly FactoryAsk[] }) {
  return useReplacedAskNotes(stood, asks).map(({ note }) => note);
}
