/*
 * The Start card's Repositories row (PreparedStartCard), as the round's
 * boards draw it: the label, inline as Kind's is, then a chip per work item
 * repository in the work item's order, each with its Remove button, then a
 * quiet "+ Add". Chips wrap under the first chip, never under the label.
 * Under the chips, a count line says how many of the Project's repositories
 * the work item takes, and who picked them: "2 of 17 · picked by the
 * coordinator from the ticket", or "3 of 17 · 2 picked by the coordinator
 * from the ticket, 1 by you".
 *
 * "+ Add" opens a 300px list in the Inbox filter menu's box, 6px under the
 * count line at the chips' left edge: a search field, then the Project's
 * other repositories in name order, five of them and "+ N more repositories"
 * until the user clicks it or types. A check adds the chip at once and keeps
 * the list open, and an uncheck removes it. Escape or a press outside closes
 * the list.
 *
 * Each change saves the work item's repositories, which reopens the card's
 * ask with the new ones (`repositories_changed`). The card stays through that
 * reopen, and a Start clicked meanwhile waits for it (`settled`). A refused
 * save, as once a launch prepares the work item's folders, shows why and
 * puts the work item's own repositories back.
 */
import { useEffect, useEffectEvent, useId, useRef, useState, type RefObject } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Check, Plus, Search, X } from 'lucide-react';
import { isEditReopenReason, type RepositoriesFrom, type WorkItemSuggestion } from '../../../../shared/factory-contract';
import { hasRemoteIdentity } from '../../../../shared/factory-worktree';
import { useTranslation } from '../../../lib/i18n';
import type { RepositoryResource } from '../../code/api';
import { Icon } from '../../components/ui/Icon';
import { repositoryName } from '../asks/repositoryName';
import type { FactoryAsk } from '../asks/types';
import { moveFocus, PressOutside } from '../parts/FilterMenu';
import { StartRequestError } from '../start/startRequest';
import { patchWorkItem, WorkItemRequestError, type WorkItemPatch } from '../workItems';
import type { InboxWorkItem } from './inboxModel';
import { REOPEN_WAIT_MS, reopenedSince, type AwaitedReopen } from './startCardReopen';
import { useProjectRepositories, type ProjectRepositoriesRead } from './useProjectRepositories';
import './start-card-repositories.css';

/* cowork-server's 409 to a change of a work item's repositories once a
   launch prepares their folders (RepositoriesFixed in
   cowork/factory/work_items.py). */
const REPOSITORIES_FIXED = 'repositories_fixed';
/* The rows the list shows before "+ N more repositories". */
const LISTED_ROWS = 5;

/* A repository the row shows: the work item's, with its base branch and
   `owner/name`, or one the user added, which takes the Project's default
   branch (a null base branch). */
export interface ChosenRepository {
  readonly resource_id: string;
  readonly base_branch: string | null;
  readonly repo: string | null;
}

/* What the count line says after "<n> of <total>": nothing, the
   coordinator's pick and its source, or how many of the chips are the
   coordinator's and how many the user's. */
export type RepositoryCountLine =
  | { readonly kind: 'count' }
  | { readonly kind: 'picked'; readonly from: RepositoriesFrom }
  | { readonly kind: 'mixed'; readonly from: RepositoriesFrom; readonly picked: number; readonly yours: number };

/* The count line for the chips `chosen` (resource ids) under the
   coordinator's `suggestion`. With no coordinator pick, or none of its
   picks left among the chips, it says only the count. */
export function repositoryCountLine(chosen: readonly string[], suggestion: Pick<WorkItemSuggestion, 'repositories' | 'repositories_from'> | null): RepositoryCountLine {
  const picks = suggestion?.repositories ?? [];
  const from = suggestion?.repositories_from ?? null;
  if (picks.length === 0 || from === null) return { kind: 'count' };
  const picked = chosen.filter(id => picks.includes(id)).length;
  const yours = chosen.length - picked;
  if (picked === 0) return { kind: 'count' };
  return yours === 0 ? { kind: 'picked', from } : { kind: 'mixed', from, picked, yours };
}

/* The Project's repositories a work item can take: those with a remote
   identity, as cowork-server's has_remote_identity requires. */
export function takeableRepositories(project: ProjectRepositoriesRead): readonly RepositoryResource[] {
  return project.status === 'ready' ? project.repositories.filter(hasRemoteIdentity) : [];
}

/* A repository's whole name: the Project's name for it, which can hold its
   owner ("mindsdb/anton"), else its `owner/name`, else its id. The row
   shows each by the shortest tail that tells it apart (repositoryName). */
function fullRepositoryName(repository: ChosenRepository, resource: RepositoryResource | undefined): string {
  return resource?.name || repository.repo || repository.resource_id;
}

function sameRepositories(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every(id => b.includes(id));
}

/* A burst of changes the card waits to see reopen its ask: `before` is the
   ask as the first change found it, `ids` the last change's repositories. */
interface PendingChange {
  readonly before: FactoryAsk;
  ids: readonly string[];
  /* The burst's saves still under way. */
  saving: number;
  /* A Start waits for the reopen, so a refusal shows as the Start's. */
  waited: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  readonly done: Promise<FactoryAsk>;
  readonly resolve: (ask: FactoryAsk) => void;
  readonly reject: (cause: unknown) => void;
}

function pendingChange(before: FactoryAsk, ids: readonly string[]): PendingChange {
  let resolve: (ask: FactoryAsk) => void = () => {};
  let reject: (cause: unknown) => void = () => {};
  const done = new Promise<FactoryAsk>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  /* A burst no Start waits on ends unawaited. */
  void done.catch(() => undefined);
  return { before, ids, saving: 0, waited: false, timer: undefined, done, resolve, reject };
}

export interface StartCardRepositoryEdits {
  readonly project: ProjectRepositoriesRead;
  readonly chosen: readonly ChosenRepository[];
  /* The row draws, unless the Project offers no repository and the work item has none. */
  readonly shown: boolean;
  /* No chip is left of a Project that offers repositories, so Start stays off. */
  readonly blocksStart: boolean;
  /* The store's read left the work item's repositories out. They come with
     its next read, since the page follows them. Until then the row draws
     nothing and Start stays off, so no change saves a list without them. */
  readonly unread: boolean;
  /* Why the last change didn't save, with no Start waiting on it. */
  readonly error: string | null;
  readonly change: (next: readonly ChosenRepository[]) => void;
  /* The ask once the pending change reopened it, or the card's ask with none pending. */
  readonly settled: (signal: AbortSignal) => Promise<FactoryAsk>;
}

const awaitedFor = (before: FactoryAsk): AwaitedReopen => ({ ask: before, kind: before.proposal?.work_kind ?? null });

export function useStartCardRepositories({ item, ask, agent, onAwaitReopen }: {
  item: Pick<InboxWorkItem, 'id' | 'project_id' | 'repositories'>;
  ask: FactoryAsk;
  agent: string;
  onAwaitReopen: (awaited: AwaitedReopen | null) => void;
}): StartCardRepositoryEdits {
  const { t } = useTranslation('factoryInbox');
  const project = useProjectRepositories(item.project_id);
  /* The user's own list since the card opened; the work item's until then,
     and again after a refused save. */
  const [edited, setEdited] = useState<readonly ChosenRepository[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingChange | null>(null);
  /* The ask as the card last drew it, which a Start that waits on no change
     goes to, even when the ask reopened since the Start's click. */
  const latest = useRef(ask);
  /* Saves go one at a time, so the sidecar keeps the last change. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const unread = edited === null && item.repositories === null;
  const chosen = edited ?? (item.repositories ?? []).map(({ resource_id, base_branch, repo }) => ({ resource_id, base_branch, repo }));
  const takeable = takeableRepositories(project).length;

  function end(waiting: PendingChange, next: AwaitedReopen | null) {
    clearTimeout(waiting.timer);
    pending.current = null;
    onAwaitReopen(next);
  }

  function saved(waiting: PendingChange) {
    waiting.saving -= 1;
    if (pending.current !== waiting || waiting.saving > 0) return;
    waiting.timer = setTimeout(() => {
      if (pending.current !== waiting) return;
      end(waiting, null);
      waiting.reject(new StartRequestError(t('workItemPage.startCard.repositories.noReopen')));
    }, REOPEN_WAIT_MS);
  }

  /* A later change's save decides, so only the last change's refusal shows. */
  function refused(waiting: PendingChange, ids: readonly string[], cause: unknown) {
    waiting.saving -= 1;
    if (pending.current !== waiting || waiting.ids !== ids) return;
    end(waiting, null);
    setEdited(null);
    const message = cause instanceof WorkItemRequestError && cause.code === REPOSITORIES_FIXED
      ? t('workItemPage.startCard.repositories.fixed', { agent }) : t('workItemPage.startCard.repositories.failed');
    if (!waiting.waited) setError(message);
    waiting.reject(new StartRequestError(message));
  }

  function change(next: readonly ChosenRepository[]) {
    setEdited(next);
    setError(null);
    const ids = next.map(repository => repository.resource_id);
    let waiting = pending.current;
    if (waiting) {
      clearTimeout(waiting.timer);
      waiting.ids = ids;
    } else {
      waiting = pendingChange(ask, ids);
      pending.current = waiting;
      onAwaitReopen(awaitedFor(ask));
    }
    const burst = waiting;
    burst.saving += 1;
    const patch: WorkItemPatch = { repositories: next.map(({ resource_id, base_branch }) => ({ resource_id, base_branch })) };
    queue.current = queue.current.then(() => patchWorkItem(item.id, patch)).then(() => saved(burst), cause => refused(burst, ids, cause));
  }

  function settled(signal: AbortSignal): Promise<FactoryAsk> {
    const waiting = pending.current;
    if (!waiting) return Promise.resolve(latest.current);
    waiting.waited = true;
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      void waiting.done.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }

  /* The ask reopened with the last change's repositories: the burst ends,
     and a Start that waits on it goes to the reopened ask. */
  const settle = useEffectEvent((current: FactoryAsk) => {
    latest.current = current;
    const waiting = pending.current;
    if (!waiting || !reopenedSince(current, waiting.before) || !isEditReopenReason(current.launch_failure_reason)
      || !sameRepositories((current.proposal?.repositories ?? []).map(repository => repository.resource_id), waiting.ids)) return;
    end(waiting, { ...awaitedFor(waiting.before), arrived: true });
    waiting.resolve(current);
  });
  useEffect(() => { settle(ask); }, [ask]);
  const stopWaiting = useEffectEvent(() => clearTimeout(pending.current?.timer));
  useEffect(() => () => stopWaiting(), []);

  return {
    project, chosen, error, change, settled, unread,
    shown: !unread && !(project.status === 'ready' && takeable === 0 && chosen.length === 0),
    blocksStart: !unread && chosen.length === 0 && takeable > 0,
  };
}

interface RepositoryOption {
  readonly id: string;
  /* The whole name, which the search matches. */
  readonly name: string;
  /* The shortest tail of `name` that tells it apart, which the row shows. */
  readonly label: string;
  readonly repo: string | null;
}

export function StartCardRepositories({ edits, suggestion, disabled }: {
  edits: StartCardRepositoryEdits;
  suggestion: WorkItemSuggestion | null;
  /* While Start's go is under way. */
  disabled: boolean;
}) {
  const { t } = useTranslation('factoryInbox');
  const { project, chosen, change } = edits;
  /* The repositories the open list offers, fixed at its open, so a check
     keeps its row; null while the list is closed. */
  const [listed, setListed] = useState<readonly RepositoryOption[] | null>(null);
  const field = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const takeable = takeableRepositories(project);
  const resources = new Map((project.status === 'ready' ? project.repositories : []).map(resource => [resource.id, resource]));
  const ids = chosen.map(repository => repository.resource_id);
  const fullName = (repository: ChosenRepository) => fullRepositoryName(repository, resources.get(repository.resource_id));
  /* Every name the row or its list can show, so a chip and a row that share
     a last part each keep enough of their path to tell them apart. */
  const allNames = [...new Set([...takeable.map(resource => resource.name), ...chosen.map(fullName)])];
  const shortName = (name: string) => repositoryName(name, allNames);
  const line = repositoryCountLine(ids, suggestion);
  const count = { count: chosen.length, total: takeable.length };
  const countText = line.kind === 'count' ? t('workItemPage.startCard.repositories.count', count)
    : line.kind === 'picked' ? t('workItemPage.startCard.repositories.picked', { ...count, from: line.from })
      : t('workItemPage.startCard.repositories.mixed', { ...count, from: line.from, picked: line.picked, yours: line.yours });

  function open() {
    setListed(takeable.filter(resource => !ids.includes(resource.id))
      .map(resource => ({ id: resource.id, name: resource.name, label: shortName(resource.name), repo: resource.repository ?? null }))
      .sort((a, b) => a.label.localeCompare(b.label)));
  }

  function toggle(option: RepositoryOption) {
    change(ids.includes(option.id) ? chosen.filter(repository => repository.resource_id !== option.id)
      : [...chosen, { resource_id: option.id, base_branch: null, repo: option.repo }]);
  }

  return <div className="factory-wi-repos" role="group" aria-label={t('workItemPage.startCard.repositories.label')}>
    <span className="factory-wi-prepared__label factory-wi-repos__label" aria-hidden>{t('workItemPage.startCard.repositories.label')}</span>
    <div ref={field} className="factory-wi-repos__field">
      <div className="factory-wi-repos__chips">
        <ul className="factory-wi-repos__list" aria-label={t('workItemPage.startCard.repositories.chips')}>
          {chosen.map(repository => {
            const whole = fullName(repository);
            const name = shortName(whole);
            return <li key={repository.resource_id} className="factory-wi-repos__chip">
              <span className="factory-wi-repos__name" title={whole}>{name}</span>
              <button type="button" className="factory-wi-repos__remove" disabled={disabled}
                aria-label={t('workItemPage.startCard.repositories.remove', { name })}
                onClick={() => change(chosen.filter(kept => kept.resource_id !== repository.resource_id))}>
                <Icon of={X} size={12} />
              </button>
            </li>;
          })}
        </ul>
        <button ref={addButton} type="button" className="factory-wi-repos__add" aria-haspopup="dialog" aria-expanded={listed !== null}
          disabled={disabled || project.status !== 'ready'} onClick={open}>
          <Icon of={Plus} size={12} />{t('workItemPage.startCard.repositories.add')}
        </button>
      </div>
      {project.status === 'ready' && <p className="factory-wi-repos__count">{countText}</p>}
    </div>
    {listed !== null && <PressOutside onPress={() => setListed(null)} />}
    <Popover.Root open={listed !== null} onOpenChange={next => { if (!next) setListed(null); }}>
      <Popover.Portal>
        <Popover.Positioner anchor={field} side="bottom" align="start" sideOffset={6} style={{ zIndex: 90 }}>
          <Popover.Popup className="factory-popup factory-filter-popup factory-wi-repos__menu" aria-label={t('workItemPage.startCard.repositories.others')}
            onKeyDown={moveFocus} initialFocus={search} finalFocus={addButton}>
            {listed !== null && <RepositoryList options={listed} checked={ids} search={search} disabled={disabled} onToggle={toggle} />}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </div>;
}

function RepositoryList({ options, checked, search, disabled, onToggle }: {
  options: readonly RepositoryOption[];
  checked: readonly string[];
  search: RefObject<HTMLInputElement | null>;
  disabled: boolean;
  onToggle: (option: RepositoryOption) => void;
}) {
  const { t } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const id = useId();
  const [query, setQuery] = useState('');
  const [all, setAll] = useState(false);
  const needle = query.trim().toLocaleLowerCase();
  const matches = options.filter(option => option.name.toLocaleLowerCase().includes(needle));
  const shown = all || needle ? matches : matches.slice(0, LISTED_ROWS);
  const more = matches.length - shown.length;
  const placeholder = t('workItemPage.startCard.repositories.search');
  return <div className="factory-filter-menu">
    <label className="factory-wi-repos__search">
      <Icon of={Search} size={12} />
      <input ref={search} type="text" data-filter-row value={query} placeholder={placeholder} aria-label={placeholder} aria-controls={id}
        autoComplete="off" spellCheck={false} onChange={event => setQuery(event.target.value)} />
    </label>
    <div id={id} role="group" aria-label={t('workItemPage.startCard.repositories.others')} className="factory-filter-menu__options">
      {shown.map(option => {
        const on = checked.includes(option.id);
        return <button key={option.id} type="button" role="checkbox" aria-checked={on} className="factory-filter-menu__row" data-filter-row
          disabled={disabled} onClick={() => onToggle(option)}>
          <span className="factory-filter-menu__check" aria-hidden="true">{on && <Icon of={Check} size={12} />}</span>
          <span className="factory-filter-menu__label">{option.label}</span>
        </button>;
      })}
      {more > 0 && <button type="button" className="factory-filter-menu__row factory-wi-repos__more" data-filter-row onClick={() => setAll(true)}>
        {t('workItemPage.startCard.repositories.more', { count: more })}
      </button>}
      {matches.length === 0 && <p className="factory-filter-menu__empty">{factory('parts.filter.noValues')}</p>}
    </div>
  </div>;
}
