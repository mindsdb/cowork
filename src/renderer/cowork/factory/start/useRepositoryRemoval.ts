import { useEffect, useId } from 'react';
import { useTranslation } from '../../../lib/i18n';
import type { FactoryAsk } from '../asks/types';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import {
  canTakeOffRepository, forgetSettledRepositories, leavingRepositories, repositoriesRefusal, repositoriesSaving, takeOffRepository, useRepositoryRemovals, withoutLeaving,
} from '../inbox/workItemRepositories';
import { useBranchRunServed } from './branchRun';
import { useStartRecord } from './startRecord';

export interface RepositoryRemoval {
  /* Whether the line of a repository has Remove: the work item can go on
     without it, or it is on its way off. */
  readonly offers: (resourceId: string) => boolean;
  /* The repositories on their way off, whichever copy's Remove took them. Start is off until they are gone. */
  readonly leaving: readonly string[];
  /* Why Remove is off, or undefined while it is on. */
  readonly offReason: string | undefined;
  /* Why the last removal changed nothing, which every copy shows. */
  readonly error: string | null;
  /* The click on that Remove was on this copy, which alone says the error aloud. */
  readonly saysError: boolean;
  readonly remove: (resourceId: string) => void;
  /* Puts the focus on the row or the card that shows the failures. */
  readonly focusCard: () => void;
}

/**
 * Takes a repository off the work item of `ask`, for a start that failed in
 * it (takeOffRepository). The save starts nothing: the sidecar opens the ask
 * again on the repositories left, and Start waits for a click. Which ones can
 * leave comes from the window's Inbox snapshot, so a view that draws this
 * follows its repositories (showsStartRepositories). Null while that snapshot
 * lacks the work item. `card` reads the element that focusCard focuses.
 */
export function useRepositoryRemoval(ask: FactoryAsk | null | undefined, card: () => HTMLElement | null): RepositoryRemoval | null {
  const { t: factory } = useTranslation('factory');
  const { t } = useTranslation('factoryInbox');
  const removals = useRepositoryRemovals(ask?.work_item_id);
  const { refused } = removals;
  const copy = useId();
  const end = useStartRecord(ask ?? null)?.state ?? null;
  const branchRunServed = useBranchRunServed();
  const item = useInboxSnapshot()?.work_items.find(row => row.id === ask?.work_item_id);
  useEffect(() => { if (item) forgetSettledRepositories(item); }, [item]);
  const proposal = ask?.proposal;
  if (!item || !proposal) return null;
  const holder = { id: item.id, work_kind: proposal.work_kind ?? item.work_kind, repositories: item.repositories };
  const agent = factory('writers.' + proposal.flow_agent, { ns: 'factoryLibrary' });
  const leaving = leavingRepositories(holder, removals);
  return {
    offers: resourceId => leaving.includes(resourceId) || canTakeOffRepository(withoutLeaving(holder, removals), resourceId, branchRunServed),
    leaving, saysError: refused?.copy === copy,
    error: refused && refused.end === end ? repositoriesRefusal(refused.cause, agent, t) : null,
    offReason: end?.kind === 'running' ? factory('agentStart.offWhile', { agent })
      : repositoriesSaving(holder, removals) ? t('workItemPage.startCard.repositories.saving') : undefined,
    /* The window keeps why a save was refused. */
    remove: resourceId => { void takeOffRepository(holder, resourceId, { copy, end }).catch(() => undefined); },
    focusCard: () => card()?.focus(),
  };
}
