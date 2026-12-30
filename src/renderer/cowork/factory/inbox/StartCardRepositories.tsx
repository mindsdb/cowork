/*
 * The first agent's Start card's Repositories row (PreparedStartCard), as the
 * board draws it: the label in the card's first column, then a chip per work
 * item repository in the work item's order, each with a "Suggested" tag where
 * the coordinator picked it and the user didn't add it here, and its Remove
 * button, then a quiet "+ Add".
 * Chips wrap under the first chip. Under them, a count line says how many of
 * the Project's repositories the work item takes, as "1 of 17". Fix my PR
 * works in its PR's repository, so its chips show with no button (`fixed`).
 *
 * "+ Add" opens a 300px list in the Inbox filter menu's box, 6px under the
 * count line at the chips' left edge: a search field, then the Project's
 * other repositories in name order, five of them and "+ N more repositories"
 * until the user clicks it or types. A check adds the chip at once and keeps
 * the list open, and an uncheck removes it. Under a rule, "Add repository…"
 * opens Project settings, and once that closes, each repository added there
 * joins the work item. Escape or a press outside closes the list. After a
 * failed read of the Project, "+ Add" reads it again and opens on its answer.
 *
 * Each change saves the work item's repositories, which reopens the card's
 * ask with the new ones (`repositories_changed`). The card stays through that
 * reopen, and a Start clicked meanwhile waits for it (`settled`). A refused
 * save, as once a launch prepares the work item's folders, shows why and
 * puts the work item's own repositories back. The coordinator's pick reopens
 * the ask too, so a Start puts the repositories it showed back first
 * (`holding`).
 *
 * A to-do has no ask before its Start, so a change on it stays on the card,
 * and Start saves the chips only where they differ from the to-do's own
 * (`unsaved`). Its Start leaves out a repository the Project no longer
 * offers, so the row does too.
 */
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Check, Plus, Search, X } from 'lucide-react';
import { isEditReopenReason } from '../../../../shared/factory-contract';
import { hasRemoteIdentity } from '../../../../shared/factory-worktree';
import { useTranslation } from '../../../lib/i18n';
import type { RepositoryResource } from '../../code/api';
import Button from '../../components/ui/Button';
import { focusAfterPopup } from '../../components/ui/focusAfterPopup';
import { Icon } from '../../components/ui/Icon';
import { repositoryName } from '../asks/repositoryName';
import type { FactoryAsk } from '../asks/types';
import { moveFocus, PressOutside } from '../parts/FilterMenu';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { StartRequestError } from '../start/startRequest';
import { patchWorkItem, WorkItemRequestError, type WorkItemPatch } from '../workItems';
import type { InboxWorkItem } from './inboxModel';
import { holdsRepositories, REOPEN_WAIT_MS, reopenedSince, sameRepositories, type AwaitedReopen } from './startCardReopen';
import { readProjectRepositories, useProjectRepositories, type ProjectRepositoriesRead } from './useProjectRepositories';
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

/* The Project's repositories a work item can take: those with a remote
   identity, as cowork-server's has_remote_identity requires. */
export function takeableRepositories(project: ProjectRepositoriesRead): readonly RepositoryResource[] {
  return project.status === 'ready' ? project.repositories.filter(hasRemoteIdentity) : [];
}

/* Whether a chip stands on the coordinator's pick, `suggested` by resource
   id. A repository the user added on the card, which has no base branch yet,
   is the user's own pick, even where the coordinator suggested it too. */
export function isSuggestedRepository(repository: ChosenRepository, suggested: readonly string[]): boolean {
  return repository.base_branch !== null && suggested.includes(repository.resource_id);
}

/* A repository's whole name: the Project's name for it, which can hold its
   owner ("mindsdb/anton"), else its `owner/name`, else its id. The row
   shows each by the shortest tail that tells it apart (repositoryName). */
function fullRepositoryName(repository: ChosenRepository, resource: RepositoryResource | undefined): string {
  return resource?.name || repository.repo || repository.resource_id;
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
  readonly readProjectAgain: () => Promise<readonly RepositoryResource[]>;
  readonly chosen: readonly ChosenRepository[];
  /* The ask's repositories that the Project still holds, which the launch
     checks read. Undefined with no ask, or for one that names none. */
  readonly asked: NonNullable<FactoryAsk['proposal']>['repositories'] | undefined;
  /* No chip is left of a Project that offers repositories, so Start stays
     off, on a to-do as on a work item: the sidecar would give a to-do with
     none every repository of the Project, which the card doesn't show. */
  readonly blocksStart: boolean;
  /* The store's read left the work item's repositories out. They come with
     its next read, since the page follows them. Until then the row draws
     nothing and Start stays off, so no change saves a list without them. */
  readonly unread: boolean;
  /* Why the last change didn't save, with no Start waiting on it. */
  readonly error: string | null;
  readonly change: (next: readonly ChosenRepository[]) => void;
  /* A to-do's chips where they aren't its own repositories, for its Start to save; else null. */
  readonly unsaved: NonNullable<WorkItemPatch['repositories']> | null;
  /* The chips, as a save names them. */
  readonly shown: NonNullable<WorkItemPatch['repositories']>;
  /* The ask once the pending change reopened it, or the ask the card last drew, `ask` at the least, with none pending. */
  readonly settled: (ask: FactoryAsk, signal: AbortSignal) => Promise<FactoryAsk>;
  /* `ask` while it holds the chips this render shows, else the ask once it
     reopened with them: the coordinator's pick can reopen it between the
     user's Start and the go. */
  readonly holding: (ask: FactoryAsk, signal: AbortSignal) => Promise<FactoryAsk>;
}

const selection = (repositories: readonly ChosenRepository[]): NonNullable<WorkItemPatch['repositories']> =>
  repositories.map(({ resource_id, base_branch }) => ({ resource_id, base_branch }));

const awaitedFor = (before: FactoryAsk): AwaitedReopen => ({ ask: before, kind: before.proposal?.work_kind ?? null });

export function useStartCardRepositories({ item, ask, agent, fixed = false, onAwaitReopen }: {
  item: Pick<InboxWorkItem, 'id' | 'project_id' | 'repositories'>;
  /* Null on a to-do, which has none before its Start. */
  ask: FactoryAsk | null;
  agent: string;
  /* Fix my PR works in its PR's repository, whatever the Project holds. */
  fixed?: boolean;
  onAwaitReopen: (awaited: AwaitedReopen | null) => void;
}): StartCardRepositoryEdits {
  const { t } = useTranslation('factoryInbox');
  /* The user's own list since the card opened; the work item's until then,
     and again after a refused save. */
  const [edited, setEdited] = useState<readonly ChosenRepository[] | null>(null);
  const { project, readAgain: readProjectAgain } = useProjectRepositories(item.project_id,
    [...new Set([...(edited ?? []), ...(item.repositories ?? []), ...(ask?.proposal?.repositories ?? [])].map(({ resource_id }) => resource_id))]);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingChange | null>(null);
  /* The ask as the card last drew it, which a Start that waits on no change
     goes to, even when the ask reopened since the Start's click. */
  const latest = useRef<FactoryAsk | null>(ask);
  /* Saves go one at a time, so the sidecar keeps the last change. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  const unread = edited === null && item.repositories === null;
  const takeable = takeableRepositories(project);
  /* Leaves out the repositories the Project no longer holds, which no launch
     can take: the holding step saves a work item's list without them at its
     Start. A to-do's Create also leaves out one with no remote
     (start_todo_in_transaction in cowork-server). */
  const offered = ask === null ? takeable : project.status === 'ready' ? project.repositories : [];
  const kept = <Repository extends { readonly resource_id: string }>(repositories: readonly Repository[]) => (project.status === 'ready' && !fixed
    ? repositories.filter(({ resource_id }) => offered.some(resource => resource.id === resource_id)) : repositories);
  const own = kept((item.repositories ?? []).map(({ resource_id, base_branch, repo }) => ({ resource_id, base_branch, repo })));
  const chosen = edited ? kept(edited) : own;
  const chosenIds = chosen.map(repository => repository.resource_id);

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
    if (latest.current === null) return;
    const ids = next.map(repository => repository.resource_id);
    let waiting = pending.current;
    if (waiting) {
      clearTimeout(waiting.timer);
      waiting.ids = ids;
    } else {
      waiting = pendingChange(latest.current, ids);
      pending.current = waiting;
      onAwaitReopen(awaitedFor(waiting.before));
    }
    const burst = waiting;
    burst.saving += 1;
    const patch: WorkItemPatch = { repositories: selection(next) };
    queue.current = queue.current.then(() => patchWorkItem(item.id, patch)).then(() => saved(burst), cause => refused(burst, ids, cause));
  }

  function settled(drawn: FactoryAsk, signal: AbortSignal): Promise<FactoryAsk> {
    const waiting = pending.current;
    if (!waiting) return Promise.resolve(latest.current ?? drawn);
    waiting.waited = true;
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      void waiting.done.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  }

  function holding(current: FactoryAsk, signal: AbortSignal): Promise<FactoryAsk> {
    if (unread || holdsRepositories(current, chosenIds)) return Promise.resolve(current);
    change(chosen);
    return settled(current, signal);
  }

  /* The ask reopened with the last change's repositories: the burst ends,
     and a Start that waits on it goes to the reopened ask. */
  const settle = useEffectEvent((current: FactoryAsk | null) => {
    if (current === null) return;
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
    project, readProjectAgain, chosen, asked: ask?.proposal?.repositories && kept(ask.proposal.repositories), error, change, settled, holding, unread, shown: selection(chosen),
    unsaved: ask === null && !unread && !sameRepositories(chosenIds, own.map(repository => repository.resource_id))
      ? selection(chosen) : null,
    blocksStart: !unread && chosen.length === 0 && takeable.length > 0,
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

export function StartCardRepositories({ projectId, edits, suggested, fixed = false, disabled }: {
  projectId: string;
  edits: StartCardRepositoryEdits;
  /* The repositories the coordinator picked, by resource id, whose chips take the tag (isSuggestedRepository). */
  suggested: readonly string[];
  /* The work item's repositories can't change, as on Fix my PR. */
  fixed?: boolean;
  /* While Start's go is under way. */
  disabled: boolean;
}) {
  const { t } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const openProjectSettings = useOpenFactoryProjectSettings();
  const { project, readProjectAgain, chosen, change } = edits;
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

  /* Project settings closes after the card drew again, so the repositories
     added there join the chips the card shows by then, while it still shows. */
  const join = useRef<((added: readonly RepositoryResource[]) => void) | null>(null);
  useLayoutEffect(() => {
    join.current = added => {
      const joining = added.filter(resource => !ids.includes(resource.id));
      if (joining.length > 0) change([...chosen, ...joining.map(resource => ({ resource_id: resource.id, base_branch: null, repo: resource.repository ?? null }))]);
    };
    return () => { join.current = null; };
  });
  function addRepository() {
    setListed(null);
    /* The Project as the settings open on it, since the row's own list can
       be older. With either read failed, nothing says what was added there,
       so nothing joins. */
    const opened = readProjectRepositories(projectId);
    void opened.catch(() => undefined);
    openProjectSettings(projectId, {
      onClose: () => {
        Promise.all([opened, readProjectRepositories(projectId)]).then(([before, after]) => {
          const held = new Set(before.map(resource => resource.id));
          join.current?.(after.filter(resource => !held.has(resource.id) && hasRemoteIdentity(resource)));
        }, () => undefined);
      },
    });
  }

  /* The failed read's own card in the notes says why, so a read that fails
     again leaves the button for the next click. */
  function openAfterFailure() {
    readProjectAgain().then(repositories => open(repositories.filter(hasRemoteIdentity)), () => undefined);
  }
  function open(offered: readonly RepositoryResource[]) {
    setListed(offered.filter(resource => !ids.includes(resource.id))
      .map(resource => ({ id: resource.id, name: resource.name, label: shortName(resource.name), repo: resource.repository ?? null }))
      .sort((a, b) => a.label.localeCompare(b.label)));
  }

  /* The focus moves off the chip before it goes, so it stays inside the card,
     where the card's key works: to the chip after it, else the one before it,
     else + Add. */
  function remove(id: string) {
    const at = ids.indexOf(id);
    const buttons = field.current?.querySelectorAll<HTMLButtonElement>('.factory-wi-repos__remove');
    (buttons?.[at + 1] ?? buttons?.[at - 1] ?? addButton.current)?.focus();
    change(chosen.filter(repository => repository.resource_id !== id));
  }

  function toggle(option: RepositoryOption) {
    change(ids.includes(option.id) ? chosen.filter(repository => repository.resource_id !== option.id)
      : [...chosen, { resource_id: option.id, base_branch: null, repo: option.repo }]);
  }

  return <div className="factory-wi-repos" role="group" aria-label={t('workItemPage.startCard.repositories.label')}>
    <div ref={field} className="factory-wi-repos__field">
      <div className="factory-wi-repos__chips">
        <ul className="factory-wi-repos__list" aria-label={t('workItemPage.startCard.repositories.chips')}>
          {chosen.map(repository => {
            const whole = fullName(repository);
            const name = shortName(whole);
            return <li key={repository.resource_id} className="factory-wi-repos__chip">
              <span className="factory-wi-repos__name" title={whole}>{name}</span>
              {isSuggestedRepository(repository, suggested) && <span className="factory-start__suggested">{factory('startBox.suggested')}</span>}
              {!fixed && <button type="button" className="factory-wi-repos__remove" disabled={disabled}
                aria-label={t('workItemPage.startCard.repositories.remove', { name })}
                onClick={() => remove(repository.resource_id)}>
                <Icon of={X} size={12} />
              </button>}
            </li>;
          })}
        </ul>
        {!fixed && <Button ref={addButton} variant="subtle" size="sm" toggle className="factory-wi-repos__add" aria-haspopup="dialog" aria-expanded={listed !== null}
          disabled={disabled || project.status === 'loading'} onClick={() => { if (project.status === 'failed') openAfterFailure(); else open(takeable); }}>
          <Icon of={Plus} size={12} />{t('workItemPage.startCard.repositories.add')}
        </Button>}
      </div>
      {!fixed && takeable.length > 0 && <p className="factory-wi-repos__count">
        {t('workItemPage.startCard.repositories.count', { count: chosen.length, total: takeable.length })}</p>}
    </div>
    {listed !== null && <PressOutside onPress={() => setListed(null)} />}
    <Popover.Root open={listed !== null} onOpenChange={next => { if (!next) setListed(null); }}>
      <Popover.Portal>
        <Popover.Positioner anchor={field} side="bottom" align="start" sideOffset={6} style={{ zIndex: 90 }}>
          <Popover.Popup className="factory-popup factory-filter-popup factory-wi-repos__menu" aria-label={t('workItemPage.startCard.repositories.others')}
            onKeyDown={moveFocus} initialFocus={search} finalFocus={() => focusAfterPopup(addButton.current)}>
            {listed !== null && <RepositoryList options={listed} checked={ids} search={search} disabled={disabled}
              onToggle={toggle} onAddRepository={addRepository} />}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </div>;
}

function RepositoryList({ options, checked, search, disabled, onToggle, onAddRepository }: {
  options: readonly RepositoryOption[];
  checked: readonly string[];
  search: RefObject<HTMLInputElement | null>;
  disabled: boolean;
  onToggle: (option: RepositoryOption) => void;
  onAddRepository: () => void;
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
    {options.length > 0 && <label className="factory-wi-repos__search">
      <Icon of={Search} size={12} />
      <input ref={search} type="text" data-filter-row value={query} placeholder={placeholder} aria-label={placeholder} aria-controls={id}
        autoComplete="off" spellCheck={false} onChange={event => setQuery(event.target.value)} />
    </label>}
    {options.length > 0 && <div id={id} role="group" aria-label={t('workItemPage.startCard.repositories.others')} className="factory-filter-menu__options">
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
    </div>}
    <button type="button" className="factory-filter-menu__row factory-wi-repos__new" data-filter-row disabled={disabled} onClick={onAddRepository}>
      <Icon of={Plus} size={12} />{t('workItemPage.startCard.repositories.addToProject')}
    </button>
  </div>;
}
