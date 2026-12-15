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

/* One blank line or more, which may hold spaces, between two paragraphs. */
const BLANK_LINES = /\n\s*\n/;

/* The body's paragraphs, each with its own line breaks. The board sets
   paragraphs apart by its paragraph gap, not by a drawn blank line, and
   GitHub's Markdown also reads any run of blank lines as one break. */
export function bodyParagraphs(body: string): string[] {
  return body.split(BLANK_LINES).filter(paragraph => paragraph.trim() !== '');
}

export function DraftPrLines({ draft }: { draft: DraftPr }) {
  const { t } = useTranslation('factory');
  const agent = t('writers.' + draft.agent, { ns: 'factoryLibrary' });
  const mergesAfter = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(draft.merge_after);
  const paragraphs = bodyParagraphs(publishedBody(draft));
  return <>
    <p className="factory-ask__pr-title">{draft.title}</p>
    {paragraphs.length > 0 && <div className="factory-ask__pr-body">
      {paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
    </div>}
    {draft.merge_after.length > 0 && <p className="factory-ask__quiet">{t('asks.draftPr.mergesAfter', { prs: mergesAfter })}</p>}
    <p className="factory-ask__quiet">{t('asks.draftPr.agentLine', { agent })}</p>
  </>;
}
