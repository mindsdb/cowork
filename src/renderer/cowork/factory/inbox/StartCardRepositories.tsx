/*
 * A Start card's Repositories row, on the first agent's card
 * (PreparedStartCard) and on each later agent's that makes the work item's
 * branch (HandoffRepositories): the label in the card's first column, then a
 * chip per work item repository in the work item's order, each with a
 * "Suggested" tag where the coordinator picked it and the user didn't add it
 * here, and its Remove button, then a quiet "+ Add".
 * Chips wrap under the first chip. Under them, a count line says how many of
 * the Project's repositories the work item takes, as "1 of 17". Fix my PR
 * works in its PR's repository, so its chips show with no button (`fixed`).
 * Once one repository has the work item's branch, "+ Add" is gone, and the
 * ones with no branch can still leave (canTakeOffRepository).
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
 * Each save of the work item's repositories reopens the card's ask with the
 * new ones (`repositories_changed`), and Auto can start its agent at each
 * reopen. So the picks in the open list save together as it closes (`draft`
 * and `save`), and a Remove saves alone. The card stays through the reopen. A
 * Start clicked meanwhile on the first agent's card waits for it (`settled`),
 * and a later agent's Start is off until the work item holds the list the row
 * shows (`unsettled`). A refused save, as once a launch prepares the work
 * item's folders, shows why and puts the work item's own repositories back.
 * The coordinator's pick reopens the ask too, so a Start puts the
 * repositories it showed back first (`holding`). Once a save landed, the row
 * follows the work item again, so a change on another copy of the card shows.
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
import { Icon } from '../../components/ui/Icon';
import { KEEPS_CLICK_FOCUS } from '../../lib/clickFocus';
import { repositoryName } from '../asks/repositoryName';
import type { FactoryAsk } from '../asks/types';
import { moveFocus, PressOutside } from '../parts/FilterMenu';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { useBranchRunServed } from '../start/branchRun';
import { StartRequestError } from '../start/startRequest';
import { patchWorkItem, type WorkItemPatch } from '../workItems';
import type { InboxWorkItem } from './inboxModel';
import { canTakeOffRepository, repositoriesRefusal } from './workItemRepositories';
import { holdsRepositories, REOPEN_WAIT_MS, reopenedSince, sameRepositories, type AwaitedReopen } from './startCardReopen';
import { readProjectRepositories, useProjectRepositories, type ProjectRepositoriesRead } from './useProjectRepositories';
import './start-card-repositories.css';
import { popupPadding } from '../../components/ui/popupPadding';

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

/* Whether a start that makes the branch of a work item with no repository
   needs one picked first: its Project has several a branch can go in. The
   sidecar takes the only one by itself. */
export function needsRepositoryPick(repositories: readonly RepositoryResource[]): boolean {
  return repositories.filter(hasRemoteIdentity).length > 1;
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

/* The user's own list. `draft` while the open list still holds it, `saved`
   once its save went out, and `landed` once the work item held it. `from` is
   the work item's own list as the user changed it. */
interface EditedList {
  readonly list: readonly ChosenRepository[];
  readonly from: readonly string[];
  readonly stage: 'draft' | 'saved' | 'landed';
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
  /* No chip shows and Start needs one, so it stays off. An agent that makes
     the work item's branch needs one as needsRepositoryPick says. A to-do needs
     one where the Project offers any: the sidecar would give a to-do with
     none every repository of the Project, which the card doesn't show. */
  readonly blocksStart: boolean;
  /* No chip shows, once the work item's repositories read. */
  readonly none: boolean;
  /* The store's read left the work item's repositories out. They come with
     its next read, since the page follows them. Until then the row draws
     nothing and Start stays off, so no change saves a list without them. */
  readonly unread: boolean;
  /* Why the last change didn't save, with no Start waiting on it. */
  readonly error: string | null;
  /* Whether the row offers "+ Add" and its count. */
  readonly canAdd: boolean;
  /* Which chips of a list have a Remove button, by resource id. */
  readonly removable: (repositories: readonly ChosenRepository[]) => ReadonlySet<string>;
  /* Shows a list and saves it at once. */
  readonly change: (next: readonly ChosenRepository[]) => void;
  /* Shows a list, which the next `save` saves. */
  readonly draft: (next: readonly ChosenRepository[]) => void;
  readonly save: () => void;
  /* The chips are not the work item's own yet. */
  readonly unsettled: boolean;
  /* A save is on its way, or its reopen is. */
  readonly saving: boolean;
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

const awaitedFor = (before: FactoryAsk): AwaitedReopen => ({ ask: before, kind: before.proposal?.work_kind ?? null });

/* The row's work item. */
export type StartCardRepositoryItem = Pick<InboxWorkItem, 'id' | 'project_id' | 'repositories'>;

export function useStartCardRepositories({ item, ask, agent, fixed = false, needsBranch = false, onAwaitReopen }: {
  /* Null while the card shows no row, and the hook then reads nothing. */
  item: StartCardRepositoryItem | null;
  /* Null on a to-do, which has none before its Start. */
  ask: FactoryAsk | null;
  agent: string;
  /* Fix my PR works in its PR's repository, whatever the Project holds. */
  fixed?: boolean;
  /* The card's Start makes the work item's branch (makesBranch). */
  needsBranch?: boolean;
  onAwaitReopen?: (awaited: AwaitedReopen | null) => void;
}): StartCardRepositoryEdits {
  const { t } = useTranslation('factoryInbox');
  const held = item?.repositories ?? null;
  /* The user's own list; null while the row shows the work item's, and again
     after a refused save. */
  const [edited, setEdited] = useState<EditedList | null>(null);
  const [saving, setSaving] = useState(false);
  const { project, readAgain: readProjectAgain } = useProjectRepositories(item?.project_id ?? null,
    [...new Set([...(edited?.list ?? []), ...(held ?? []), ...(ask?.proposal?.repositories ?? [])].map(({ resource_id }) => resource_id))]);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<PendingChange | null>(null);
  /* The ask as the card last drew it, which a Start that waits on no change
     goes to, even when the ask reopened since the Start's click. */
  const latest = useRef<FactoryAsk | null>(ask);
  /* Saves go one at a time, so the sidecar keeps the last change. */
  const queue = useRef<Promise<void>>(Promise.resolve());
  /* The list the open "+ Add" holds, until `save`. */
  const drafted = useRef<readonly ChosenRepository[] | null>(null);
  const unread = item !== null && edited === null && held === null;
  const takeable = takeableRepositories(project);
  const branched = new Set((held ?? []).flatMap(repository => (repository.branch_created_at === null ? [] : [repository.resource_id])));
  /* A list with a branch in it changes only by what leaves it, so it keeps a
     repository the Project no longer holds, which the save must name. */
  const whole = fixed || branched.size > 0;
  /* Leaves out the repositories the Project no longer holds, which no launch
     can take: the holding step saves a work item's list without them at its
     Start. A to-do's Create also leaves out one with no remote
     (start_todo_in_transaction in cowork-server). */
  const offered = ask === null ? takeable : project.status === 'ready' ? project.repositories : [];
  const kept = <Repository extends { readonly resource_id: string }>(repositories: readonly Repository[]) => (project.status === 'ready' && !whole
    ? repositories.filter(({ resource_id }) => offered.some(resource => resource.id === resource_id)) : repositories);
  const own = kept((held ?? []).map(({ resource_id, base_branch, repo }) => ({ resource_id, base_branch, repo })));
  const ownIds = own.map(repository => repository.resource_id);
  /* The work item answers a saved list, during render, React's pattern for
     state that follows a prop: the row keeps the list while the work item
     holds it, and shows the work item's own once that moved on. A to-do's
     list waits for its Start, whatever the to-do holds meanwhile. */
  const editedIds = edited && kept(edited.list).map(repository => repository.resource_id);
  if (edited && editedIds && ask !== null && edited.stage !== 'draft' && !saving && held !== null) {
    if (sameRepositories(editedIds, ownIds)) {
      if (edited.stage !== 'landed') setEdited({ ...edited, stage: 'landed' });
    } else if (edited.stage === 'landed' || !sameRepositories(edited.from, ownIds)) setEdited(null);
  }
  const chosen = edited ? kept(edited.list) : own;
  const chosenIds = chosen.map(repository => repository.resource_id);
  /* A repository the user added has no base branch on the chip, while the work
     item it joined records one, which a later save must keep. */
  const selection = (repositories: readonly ChosenRepository[]): NonNullable<WorkItemPatch['repositories']> =>
    repositories.map(({ resource_id, base_branch }) => ({ resource_id,
      base_branch: base_branch ?? held?.find(repository => repository.resource_id === resource_id)?.base_branch ?? null }));

  function end(waiting: PendingChange, next: AwaitedReopen | null) {
    clearTimeout(waiting.timer);
    pending.current = null;
    setSaving(false);
    onAwaitReopen?.(next);
  }

  function saved(waiting: PendingChange) {
    waiting.saving -= 1;
    if (pending.current !== waiting || waiting.saving > 0) return;
    waiting.timer = setTimeout(() => {
      if (pending.current !== waiting) return;
      end(waiting, null);
      /* The work item can hold another list by now, as after a change on
         another copy, so the row shows the work item's own again. */
      setEdited(current => (current?.stage === 'saved' ? null : current));
      waiting.reject(new StartRequestError(t('workItemPage.startCard.repositories.noReopen')));
    }, REOPEN_WAIT_MS);
  }

  /* A later change's save decides, so only the last change's refusal shows. */
  function refused(waiting: PendingChange, ids: readonly string[], cause: unknown) {
    waiting.saving -= 1;
    if (pending.current !== waiting || waiting.ids !== ids) return;
    end(waiting, null);
    setEdited(null);
    const message = repositoriesRefusal(cause, agent, t);
    if (!waiting.waited) setError(message);
    waiting.reject(new StartRequestError(message));
  }

  function draft(next: readonly ChosenRepository[]) {
    drafted.current = next;
    setEdited({ list: next, from: ownIds, stage: 'draft' });
    setError(null);
  }

  function save() {
    const next = drafted.current;
    if (next === null) return;
    /* What the user checked and unchecked again saves nothing. */
    const ids = next.map(repository => repository.resource_id);
    if (latest.current !== null && sameRepositories(pending.current?.ids ?? ownIds, ids)) {
      drafted.current = null;
      setEdited({ list: next, from: ownIds, stage: pending.current ? 'saved' : 'landed' });
    } else change(next);
  }

  function change(next: readonly ChosenRepository[]) {
    drafted.current = null;
    setEdited({ list: next, from: ownIds, stage: 'saved' });
    setError(null);
    if (item === null || latest.current === null) return;
    const ids = next.map(repository => repository.resource_id);
    let waiting = pending.current;
    if (waiting) {
      clearTimeout(waiting.timer);
      waiting.ids = ids;
    } else {
      waiting = pendingChange(latest.current, ids);
      pending.current = waiting;
      setSaving(true);
      onAwaitReopen?.(awaitedFor(waiting.before));
    }
    const burst = waiting;
    burst.saving += 1;
    const patch: WorkItemPatch = { repositories: selection(next) };
    queue.current = queue.current.then(() => patchWorkItem(item.id, patch)).then(() => saved(burst), cause => refused(burst, ids, cause));
  }

  function settled(drawn: FactoryAsk, signal: AbortSignal): Promise<FactoryAsk> {
    save();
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
  /* A card that leaves with its list open saves the picks its chips showed. */
  const leave = useEffectEvent(() => {
    save();
    clearTimeout(pending.current?.timer);
  });
  useEffect(() => () => leave(), []);

  const branchRunServed = useBranchRunServed();
  const none = item !== null && !unread && chosen.length === 0;
  function removable(repositories: readonly ChosenRepository[]): ReadonlySet<string> {
    const ids = repositories.map(repository => repository.resource_id);
    if (fixed) return new Set();
    if (!needsBranch) return new Set(ids);
    const holder = { work_kind: null, repositories: ids.map(id => ({ resource_id: id,
      branch_created_at: held?.find(repository => repository.resource_id === id)?.branch_created_at ?? null })) };
    return new Set(ids.filter(id => canTakeOffRepository(holder, id, branchRunServed)));
  }
  return {
    project, readProjectAgain, chosen, asked: ask?.proposal?.repositories && kept(ask.proposal.repositories), error, change, draft, save, settled, holding, unread,
    saving, unsettled: edited !== null && edited.stage !== 'landed', shown: selection(chosen), canAdd: !whole, removable,
    unsaved: ask === null && !unread && !sameRepositories(chosenIds, ownIds) ? selection(chosen) : null,
    none, blocksStart: none && (needsBranch ? needsRepositoryPick(takeable) : ask === null && takeable.length > 0),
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

const NONE_SUGGESTED: readonly string[] = [];

export function StartCardRepositories({ projectId, edits, suggested = NONE_SUGGESTED, disabled, asking, savingLine }: {
  projectId: string;
  edits: StartCardRepositoryEdits;
  /* The repositories the coordinator picked, by resource id, whose chips take the tag (isSuggestedRepository). */
  suggested?: readonly string[];
  /* While Start's go is under way. */
  disabled: boolean;
  /* With no chip, the question in the chips' place and, under the count, why
     Start is off. */
  asking?: { readonly question: string; readonly reason: string };
  /* What the count line says while a save holds Start off. */
  savingLine?: string;
}) {
  const { t } = useTranslation('factoryInbox');
  const { t: factory } = useTranslation('factory');
  const openProjectSettings = useOpenFactoryProjectSettings();
  const askingId = useId();
  const { project, readProjectAgain, chosen, change, draft, save, canAdd } = edits;
  const removable = edits.removable(chosen);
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

  /* The picks in the list save together, as one change of the work item. */
  function closeList() {
    setListed(null);
    save();
  }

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
    closeList();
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
     else + Add, else the row itself. */
  function remove(id: string) {
    const rest = chosen.filter(repository => repository.resource_id !== id);
    /* The change can take the last chip's button too. */
    const left = edits.removable(rest);
    const shown = [...removable];
    const at = shown.indexOf(id);
    const next = [at + 1, at - 1].find(index => left.has(shown[index]));
    const buttons = field.current?.querySelectorAll<HTMLButtonElement>('.factory-wi-repos__remove');
    ((next === undefined ? undefined : buttons?.[next]) ?? addButton.current ?? field.current)?.focus();
    change(rest);
  }

  function toggle(option: RepositoryOption) {
    draft(ids.includes(option.id) ? chosen.filter(repository => repository.resource_id !== option.id)
      : [...chosen, { resource_id: option.id, base_branch: null, repo: option.repo }]);
  }

  return <div className="factory-wi-repos" role="group" aria-label={t('workItemPage.startCard.repositories.label')}>
    <div ref={field} className="factory-wi-repos__field" tabIndex={-1}>
      <div className="factory-wi-repos__chips">
        <ul className="factory-wi-repos__list" aria-label={t('workItemPage.startCard.repositories.chips')}>
          {chosen.map(repository => {
            const whole = fullName(repository);
            const name = shortName(whole);
            return <li key={repository.resource_id} className="factory-wi-repos__chip">
              <span className="factory-wi-repos__name" title={whole}>{name}</span>
              {isSuggestedRepository(repository, suggested) && <span className="factory-start__suggested">{factory('startBox.suggested')}</span>}
              {removable.has(repository.resource_id) && <button type="button" className="factory-wi-repos__remove" disabled={disabled}
                aria-label={t('workItemPage.startCard.repositories.remove', { name })}
                onClick={() => remove(repository.resource_id)}>
                <Icon of={X} size={12} />
              </button>}
            </li>;
          })}
        </ul>
        {asking && <span id={askingId + '-question'} className="factory-wi-repos__question">{asking.question}</span>}
        {canAdd && <Button ref={addButton} variant="subtle" size="sm" toggle className="factory-wi-repos__add" aria-haspopup="dialog" aria-expanded={listed !== null}
          aria-describedby={asking && `${askingId}-question ${askingId}-reason`}
          disabled={disabled || project.status === 'loading'} onClick={() => { if (project.status === 'failed') openAfterFailure(); else open(takeable); }}>
          <Icon of={Plus} size={12} />{t('workItemPage.startCard.repositories.add')}
        </Button>}
      </div>
      {canAdd && takeable.length > 0 && <p className="factory-wi-repos__count">
        {savingLine ?? t('workItemPage.startCard.repositories.count', { count: chosen.length, total: takeable.length })}</p>}
      {asking && <p id={askingId + '-reason'} role="note" className="factory-wi-repos__reason">{asking.reason}</p>}
    </div>
    {listed !== null && <PressOutside onPress={closeList} />}
    {/* A checked row keeps the focus, so the next Escape closes the list and
        not the card's Details behind it. */}
    <Popover.Root open={listed !== null} onOpenChange={next => { if (!next) closeList(); }}>
      <Popover.Portal>
        <Popover.Positioner anchor={field} side="bottom" align="start" sideOffset={6} collisionPadding={popupPadding()} style={{ zIndex: 90 }}>
          <Popover.Popup className="factory-popup factory-filter-popup factory-wi-repos__menu" aria-label={t('workItemPage.startCard.repositories.others')}
            onKeyDown={moveFocus} initialFocus={search} finalFocus={addButton} {...{ [KEEPS_CLICK_FOCUS]: '' }}>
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
