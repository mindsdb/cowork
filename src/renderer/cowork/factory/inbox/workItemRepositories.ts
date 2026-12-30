/*
 * Taking a repository off a work item whose next agent needs a branch. A Start
 * card's Repositories row (StartCardRepositories) and the lines that say where
 * a start failed offer it by the same rule, and it saves the same list.
 *
 * Those lines draw on several copies of one ask, so what each removal is at
 * sits here, by work item. The window's snapshot shows a save only at its next
 * read, so a repository counts as leaving until the snapshot's list lacks it.
 */
import { useSyncExternalStore } from 'react';
import type { WorkKind } from '../../../../shared/factory-contract';
import { patchWorkItem, WorkItemRequestError, type WorkItemRepository } from '../workItems';
import type { InboxWorkItem } from './inboxModel';
import { REOPEN_WAIT_MS } from './startCardReopen';

/* cowork-server's 409 to a change of a work item's repositories once a
   launch prepares their folders (RepositoriesFixed in
   cowork/factory/work_items.py). */
const REPOSITORIES_FIXED = 'repositories_fixed';

/* Why a save of the work item's repositories changed nothing. `t` reads the
   factoryInbox strings, and `agent` is the one the card starts. */
export function repositoriesRefusal(cause: unknown, agent: string, t: (key: string, options?: Record<string, unknown>) => string): string {
  return cause instanceof WorkItemRequestError && cause.code === REPOSITORIES_FIXED
    ? t('workItemPage.startCard.repositories.fixed', { agent }) : t('workItemPage.startCard.repositories.failed');
}

/* What decides whether a repository can leave. `repositories` is null while
   the window's store left them out of its read. */
interface RepositoryHolder {
  readonly work_kind: WorkKind | null;
  readonly repositories: readonly Pick<WorkItemRepository, 'resource_id' | 'branch_created_at'>[] | null;
}

/* Whether the person can take the repository off. One that has the work item's
   branch stays, the last one stays, and Fix my PR works in its PR's repository
   alone, as cowork-server's `_patch` in cowork/factory/work_items.py refuses
   the rest. A sidecar without WORK_ITEM_BRANCH_RUN_MARKER, which `branchRunServed`
   says it has, refuses every removal once one repository has the branch. */
export function canTakeOffRepository({ work_kind, repositories }: RepositoryHolder, resourceId: string, branchRunServed: boolean): boolean {
  return work_kind !== 'pr_fix' && repositories !== null && repositories.length > 1
    && (branchRunServed || repositories.every(repository => repository.branch_created_at === null))
    && repositories.some(repository => repository.resource_id === resourceId && repository.branch_created_at === null);
}

/* The click that asks for a removal: the copy it was on, and what the start
   there had ended on, which a refusal's words are for. */
interface RemovalClick {
  readonly copy: string;
  readonly end: object | null;
}

/* The removals of a work item. */
interface Removals {
  /* Each repository whose save runs, waits its turn or has answered, by resource id. */
  readonly leaving: readonly string[];
  /* Why the last removal changed nothing. */
  readonly refused: RemovalClick & { readonly cause: unknown } | null;
}

const NO_REMOVALS: Removals = { leaving: [], refused: null };
type HeldRepositories = NonNullable<InboxWorkItem['repositories']>;
const removals = new Map<string, Removals>();
/* The list that each work item's last save left. */
const saves = new Map<string, Promise<HeldRepositories>>();
const listeners = new Set<() => void>();

function keep(workItemId: string, next: Removals): void {
  removals.set(workItemId, next);
  listeners.forEach(notify => notify());
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

const removalsOf = (workItemId: string | null | undefined) => (workItemId && removals.get(workItemId)) || NO_REMOVALS;

/* What the work item's removals are at, as every copy of the failures reads it. */
export function useRepositoryRemovals(workItemId: string | null | undefined): Removals {
  return useSyncExternalStore(subscribe, () => removalsOf(workItemId));
}

/* The repositories on their way off `item`, as the window's snapshot has it. */
export function leavingRepositories({ id, repositories }: Pick<InboxWorkItem, 'id' | 'repositories'>): readonly string[] {
  return removalsOf(id).leaving.filter(leaving => repositories?.some(({ resource_id }) => resource_id === leaving) ?? true);
}

/* Forgets each repository that has left `item`, so one the person adds again
   is not on its way off. */
export function forgetLeftRepositories(item: Pick<InboxWorkItem, 'id' | 'repositories'>): void {
  const current = removalsOf(item.id);
  const leaving = leavingRepositories(item);
  if (leaving.length < current.leaving.length) keep(item.id, { ...current, leaving });
}

/* `item` without the repositories on their way off. */
export function withoutLeaving<Item extends Pick<InboxWorkItem, 'id' | 'repositories'>>(item: Item): Item {
  const leaving = leavingRepositories(item);
  return { ...item, repositories: item.repositories?.filter(({ resource_id }) => !leaving.includes(resource_id)) ?? null };
}

/* Saves the work item's repositories without `resourceId`, and starts nothing.
   The rest keep their order and their base branches, which cowork-server
   compares once one of them has its branch. Saves go one at a time, each from
   the list the one before it left, so none brings a repository back. It throws
   patchWorkItem's refusals, such as `repositories_fixed` while a launch
   prepares the folders, and does nothing for a repository that can't leave. */
export async function takeOffRepository(item: Pick<InboxWorkItem, 'id' | 'work_kind' | 'repositories'>, resourceId: string,
  click?: RemovalClick): Promise<void> {
  if (!item.repositories || !canTakeOffRepository(withoutLeaving(item), resourceId, true)) return;
  const leaving = leavingRepositories(item);
  const before = (leaving.length > 0 && saves.get(item.id)) || Promise.resolve(item.repositories);
  const saved = before.then(async held => {
    const rest = held.filter(repository => repository.resource_id !== resourceId);
    await patchWorkItem(item.id, { repositories: rest.map(({ resource_id, base_branch }) => ({ resource_id, base_branch })) });
    return rest;
  });
  saves.set(item.id, saved.catch(() => before));
  keep(item.id, { leaving: [...leaving, resourceId], refused: null });
  const stays = () => removalsOf(item.id).leaving.filter(id => id !== resourceId);
  try {
    await saved;
    /* Another window can add the repository back before this one reads the
       list without it. */
    setTimeout(() => keep(item.id, { ...removalsOf(item.id), leaving: stays() }), REOPEN_WAIT_MS);
  } catch (cause) {
    keep(item.id, { leaving: stays(), refused: click ? { ...click, cause } : null });
    throw cause;
  }
}

/* Forgets every removal, so each test starts with none. */
export function forgetRepositoryRemovals(): void {
  removals.clear();
  saves.clear();
  listeners.forEach(notify => notify());
}
