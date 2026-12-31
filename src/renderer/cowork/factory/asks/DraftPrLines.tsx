/*
 * A draft PR ask's PR under its question, as the D-DraftPR boards draw it:
 * the branch and its base, the PR's title, its description as Markdown, and
 * the PRs that merge first. The description is the one a PR that Allow once
 * opens gets (publishedBody), with the Depends-On lines the sidecar adds
 * after the agent's body. The card folds it after its first ten lines, and
 * Details shows it whole. When the branch already has an open PR, Allow once
 * pushes the branch and that PR keeps its own title and description, so a
 * line says so in their place. The agent's test report stands at the foot of
 * an open card, beside its buttons (DraftPrReport). A closed card and History
 * draw it here, with any failure to publish after it, in full.
 */
import { useId } from 'react';
import { publishedBody, type DraftPr, type DraftPrFailure } from '../../../../shared/factory-contract';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { useLineFold } from '../../hooks/useLineFold';
import { AskText } from './AskText';

const DESCRIPTION_LINES = 10;
/* A branch too long for its line is cut in the middle: its start gives way,
   and this many characters of its end always show. */
const BRANCH_END = 14;

/** Why an allow didn't finish: what the user can fix, else the sidecar's
 *  reason, a sentence for the user that can say the push landed or a PR is
 *  open. */
export function DraftPrFailureText({ repo, failure }: { repo: string; failure: DraftPrFailure }) {
  const { t } = useTranslation('factory');
  if (failure.missing === null) return <>{failure.reason}</>;
  return <>{t('asks.draftPr.failed.' + failure.missing, { repo, owner: repo.split('/')[0], page: t('shell:sidebar.nav.connectApps') })}</>;
}

function Description({ text, whole }: { text: string; whole: boolean }) {
  const { t } = useTranslation('factory');
  const id = useId();
  const { ref, height, folded, setOpen } = useLineFold(DESCRIPTION_LINES, text);
  const cut = folded && !whole;
  return <>
    <div ref={ref} id={id} className="factory-ask__pr-body" data-folded={cut || undefined} style={cut ? { maxHeight: height! } : undefined}
      onFocus={event => {
        /* The keyboard reached a link below the fold. */
        if (cut && event.target.getBoundingClientRect().bottom > event.currentTarget.getBoundingClientRect().bottom) setOpen(true);
      }}>
      <AskText text={text} headingShift={3} />
    </div>
    {height !== null && !whole && <Button variant="link" className="factory-ask__pr-more" aria-expanded={!cut} aria-controls={id}
      onClick={() => setOpen(cut)}>{t(cut ? 'asks.draftPr.showWhole' : 'asks.draftPr.showLess')}</Button>}
  </>;
}

/** What Allow once publishes to one repository: the branch and its base, then
 *  the new PR's title and description. `whole` never folds the description. */
export function DraftPrContent({ draft, whole = false }: { draft: DraftPr; whole?: boolean }) {
  const body = publishedBody(draft);
  return <>
    <p className="factory-ask__pr-branch" title={draft.head}>
      <span className="factory-ask__pr-branch-start">{draft.head.slice(0, -BRANCH_END)}</span>
      <span>{draft.head.slice(-BRANCH_END)}</span>
      <span className="factory-ask__pr-base">{' → ' + draft.base}</span>
    </p>
    {draft.open_pr === undefined && <>
      <p className="factory-ask__pr-title">{draft.title}</p>
      {body.trim() !== '' && <Description key={body} text={body} whole={whole} />}
    </>}
  </>;
}

/** The agent's test report, and on an open card that nothing is published yet. */
export function DraftPrReport({ draft, open }: { draft: DraftPr; open: boolean }) {
  const { t } = useTranslation('factory');
  const agent = t('writers.' + draft.agent, { ns: 'factoryLibrary' });
  const tests = draft.test_result;
  return <p className="factory-ask__quiet">
    {tests?.status === 'failed'
      ? <strong className="factory-ask__test-failure">{t('asks.draftPr.tests.failed', { agent, count: tests.failed_count })}</strong>
      : t('asks.draftPr.tests.' + (tests?.status ?? 'unreported'), { agent })}
    {open && <> {t('asks.draftPr.waits')}</>}
  </p>;
}

export function DraftPrLines({ draft, open, whole }: { draft: DraftPr; open: boolean; whole: boolean }) {
  const { t } = useTranslation('factory');
  const mergesAfter = new Intl.ListFormat(currentLocale(), { type: 'conjunction' }).format(draft.merge_after);
  return <>
    <DraftPrContent draft={draft} whole={whole} />
    {draft.open_pr !== undefined && <p className="factory-ask__quiet">{t('asks.draftPr.keepsOwn')}</p>}
    {draft.merge_after.length > 0 && <p className="factory-ask__quiet">{t('asks.draftPr.mergesAfter', { prs: mergesAfter })}</p>}
    {!open && <DraftPrReport draft={draft} open={false} />}
    {draft.failure && <p role="note" className="factory-ask__pr-failure"><DraftPrFailureText repo={draft.repo} failure={draft.failure} /></p>}
  </>;
}
