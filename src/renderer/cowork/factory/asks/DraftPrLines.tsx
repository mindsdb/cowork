/*
 * A draft PR ask's PR under its question, as the D-DraftPR board draws it:
 * the title, the body in full with its own line breaks, the PRs that merge
 * first, and the line that names the agent that asks. The body is the one a
 * PR that Allow once opens gets (publishedBody), with the Depends-On lines
 * the sidecar adds after the agent's body, so nothing here is cut or folded.
 * When the branch already has an open PR, Allow once pushes the branch and
 * that PR keeps its own title and body, which the tool's result tells the
 * agent.
 */
import { publishedBody, type DraftPr } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';

export function DraftPrLines({ draft }: { draft: DraftPr }) {
  const { t } = useTranslation('factory');
  const agent = t('writers.' + draft.agent, { ns: 'factoryLibrary' });
  const mergesAfter = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(draft.merge_after);
  const body = publishedBody(draft);
  return <>
    <p className="factory-ask__pr-title">{draft.title}</p>
    {body && <p className="factory-ask__pr-body">{body}</p>}
    {draft.merge_after.length > 0 && <p className="factory-ask__quiet">{t('asks.draftPr.mergesAfter', { prs: mergesAfter })}</p>}
    <p className="factory-ask__quiet">{t('asks.draftPr.agentLine', { agent })}</p>
  </>;
}
