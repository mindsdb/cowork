/*
 * The Repositories row on a Start card whose agent makes the work item's
 * branch, at the top of its "Before <agent> starts" checks. It is the first
 * agent's card's row (StartCardRepositories), read and saved by the same hook,
 * for the hand-off the card's Start answers. A coordinator's proposal starts a
 * hand-off of another card, so `ask` is that hand-off there.
 *
 * The row shows until every repository of the work item has its branch. A work
 * item that names no repository, in a Project with several a branch can go in,
 * has no branch to make: the row asks which repositories the agent needs, and
 * Start stays off until the work item holds one. The card opens on that
 * question after a sign-off whose click could start nothing for it
 * (askForRepositories in signOffStarts.ts). In a Project with one such
 * repository, or none, the row shows nothing: the sidecar takes the only one,
 * and the branch line says what the Project lacks.
 *
 * The work item comes from the window's Inbox snapshot, so each copy of the
 * card shows the same list. A view that draws these cards follows the
 * snapshot's repositories (showsStartRepositories), which a read leaves out
 * otherwise. A saved go, or a start that runs, turns the row off.
 */
import { makesBranch } from '../../../../shared/factory-branch';
import { useTranslation } from '../../../lib/i18n';
import { opensNextAgent } from '../asks/NextAgentChecks';
import type { FactoryAsk } from '../asks/types';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { StartCardRepositories, useStartCardRepositories, type StartCardRepositoryEdits } from '../inbox/StartCardRepositories';
import { CheckRow } from './PermissionLine';

/* Whether a view shows a card that needs the repositories of its work item:
   a Start of an agent that makes a branch, or a sign-off that starts the next
   agent, which checks them first (useNextAgentChecks). */
export function showsStartRepositories(asks: readonly FactoryAsk[]): boolean {
  return asks.some(ask => opensNextAgent(ask) || (ask.state === 'open' && ask.kind === 'next_agent' && ask.proposal != null
    && makesBranch(ask.proposal.flow_agent, ask.proposal.work_kind ?? null)));
}

export interface HandoffRepositoryRow {
  readonly projectId: string;
  readonly edits: StartCardRepositoryEdits;
  /* The row draws. */
  readonly shown: boolean;
  /* The work item names no repository, and the person has to pick one. */
  readonly asking: boolean;
  readonly startOff: boolean;
  /* The branch line shows. It says the same as the question, and until the
     work item holds the first pick, it says what the check found without. */
  readonly namesBranch: boolean;
}

export function useHandoffRepositories({ workItemId, ask, agent, active, refused }: {
  workItemId: string | null | undefined;
  /* The hand-off, or the first agent's ask, that a change of the work item's
     repositories opens again. */
  ask: FactoryAsk | null;
  agent: string;
  /* The card shows a Start of an agent that makes a branch. */
  active: boolean;
  /* The branch check, or the last start, says that the work item names none
     of its Project's repositories. */
  refused: boolean;
}): HandoffRepositoryRow {
  const snapshot = useInboxSnapshot();
  const item = (active && snapshot?.work_items.find(row => row.id === workItemId)) || null;
  const fixed = item?.work_kind === 'pr_fix';
  const edits = useStartCardRepositories({ item, ask, agent, fixed, needsBranch: true });
  const repositories = item?.repositories ?? [];
  const branched = repositories.length > 0 && repositories.every(repository => repository.branch_created_at !== null);
  const asking = !fixed && (edits.blocksStart || (edits.none && refused));
  return {
    projectId: item?.project_id ?? '', edits, asking,
    shown: item !== null && !edits.unread && !branched && (asking || edits.chosen.length > 0),
    startOff: edits.unread || asking || edits.unsettled,
    namesBranch: !asking && !(refused && edits.unsettled),
  };
}

export function HandoffRepositories({ row, agent, signedOff, disabled }: {
  row: HandoffRepositoryRow;
  /* The agent the Start starts, and the one whose sign-off led to it, by
     name, or null for a start no sign-off opened. */
  agent: string;
  signedOff: string | null;
  disabled: boolean;
}) {
  const { t } = useTranslation('factoryInbox');
  const { edits, asking } = row;
  return <>
    {asking && signedOff !== null && <ul className="factory-launch-checks">
      <CheckRow icon="info">{t('workItemPage.startCard.repositories.signedOffNoBranch', { agent: signedOff })}</CheckRow>
    </ul>}
    <div className="factory-wi-repos-row">
      <span className="factory-wi-repos-row__label" aria-hidden>{t('workItemPage.startCard.repositories.label')}</span>
      <StartCardRepositories projectId={row.projectId} edits={edits} disabled={disabled}
        asking={asking ? { question: t('workItemPage.startCard.repositories.question', { agent }), reason: t('workItemPage.startCard.repositories.startOff') } : undefined}
        savingLine={edits.saving ? t('workItemPage.startCard.repositories.saving') : undefined} />
    </div>
    {edits.error && <p role="alert">{edits.error}</p>}
  </>;
}
