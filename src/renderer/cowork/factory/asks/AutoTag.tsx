/*
 * The tag at the end of an ask card's line in an Auto work item. "Auto
 * answers this" marks an open ask the sidecar gave an answer for Auto
 * (`ask.auto`, parseAutoAnswer), in the Suggested tag's look. "Needs you"
 * marks every other open ask, in the Inbox's amber "you" tag. A Manual work
 * item's card, and a closed ask's, shows no tag. The window never decides
 * which asks Auto answers: the tag reads only the ask the sidecar sent.
 */
import type { ReactNode } from 'react';
import type { WorkItemMode } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import type { FactoryAsk } from './types';

export type AutoTagKind = 'answers' | 'waits';

/** The tag an ask's line ends with, or null where it shows none: in a
 * Manual work item, where the card doesn't know the mode, and on a closed ask.
 * `ownStart`: the person started the ask's agent on a pick of their own, or Git
 * failed its start. Auto sends nothing for either (senderAnswer), so the tag
 * never says that Auto answers. While that start runs, the ask waits on nobody. */
export function autoTagKind(ask: FactoryAsk, mode: WorkItemMode | undefined, ownStart: 'running' | 'ended' | null = null): AutoTagKind | null {
  if (mode !== 'auto' || ask.state !== 'open' || ownStart === 'running') return null;
  return ask.auto && ownStart === null ? 'answers' : 'waits';
}

export function AutoTag({ kind }: { kind: AutoTagKind }) {
  const { t } = useTranslation('factory');
  return kind === 'answers'
    ? <span className="factory-start__suggested factory-ask__auto-tag">{t('asks.autoTag.answers')}</span>
    : <span className="factory-ask__auto-tag factory-ask__auto-tag--you">{t('asks.autoTag.waits')}</span>;
}

/** The line, with its tag at the end where it has one. A tagged line
 * shortens with an ellipsis before the tag gives way. The row stays when the
 * tag comes or goes, as when Auto answers the ask, so the line keeps its focus.
 * It is a block, so it can hold a paragraph line as well as a button. */
export function TaggedLine({ kind, children }: { kind: AutoTagKind | null; children: ReactNode }) {
  return <div className={kind ? 'factory-ask__line-row factory-ask__line-row--tagged' : 'factory-ask__line-row'}>
    {children}{kind && <AutoTag kind={kind} />}
  </div>;
}
