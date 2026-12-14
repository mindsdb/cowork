/*
 * A draft PR ask's PR under its question, as the D-DraftPR board draws it:
 * the title, the body in full with its own line breaks, the PRs that merge
 * first, and the line that names the agent that asks. Allow once pushes and
 * opens exactly this PR, so nothing here is cut or folded.
 */
import { currentLocale, useTranslation } from '../../../lib/i18n';
import type { DraftPr } from './types';

export function DraftPrLines({ draft }: { draft: DraftPr }) {
  const { t } = useTranslation('factory');
  const agent = t('writers.' + draft.agent, { ns: 'factoryLibrary' });
  const mergesAfter = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(draft.merge_after);
  return <>
    <p className="factory-ask__pr-title">{draft.title}</p>
    {draft.body && <p className="factory-ask__pr-body">{draft.body}</p>}
    {draft.merge_after.length > 0 && <p className="factory-ask__quiet">{t('asks.draftPr.mergesAfter', { prs: mergesAfter })}</p>}
    <p className="factory-ask__quiet">{t('asks.draftPr.agentLine', { agent })}</p>
  </>;
}
