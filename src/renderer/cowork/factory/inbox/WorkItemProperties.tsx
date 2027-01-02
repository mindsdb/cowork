/*
 * The right panel's Properties card: Priority and Due, which edit the work
 * item with the same write the selection bar's Priority menu and due form
 * use, then Kind, which changes the kind while an agent's pick can still
 * change, then Mode, Branch, Repositories, PR, Ticket and Created. The Priority
 * menu takes a level's digit while it is open: 1 to 4 for Urgent to Low, 0
 * for No priority. Due opens the month calendar (DueCalendar) in a popover
 * under its button, and each pick saves at once. P and D open the two
 * editors from the keyboard: the page takes the keys, shows the card, and
 * asks for the editor (`request`).
 *
 * The two editors (usePropertyEditor, PriorityEditor and DueEditor) and a
 * failed write's line (PropertyEditorFailure) also draw the Priority and Due
 * chips under a to-do's title.
 */
import { Fragment, useEffect, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Menu from '../../components/ui/Menu';
import { OutsidePressLayer } from '../../components/ui/OutsidePressLayer';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { CalendarGlyph } from '../parts/glyphs';
import { DueCalendar } from '../parts/DueCalendar';
import { Icon } from '../../components/ui/Icon';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { patchWorkItem, retryable, type WorkItem, type WorkItemRepository, type WorkItemWithoutRepositories } from '../workItems';
import { PRIORITIES } from '../keys/workItemActions';
import { agentTitle } from '../agents/agentsLabels';
import { repositoryName } from '../asks/repositoryName';
import type { InboxAgent, InboxWorkItem } from './inboxModel';
import { useProjectRepositories } from './useProjectRepositories';
import { ticketSource } from './workItemView';
import { WorkItemKind } from './WorkItemKind';
import { PriorityMark } from './PriorityMark';
import { dateTitle, dayLabel, dueDayLabel, priorityLabel } from './inboxLabels';
import { useNow } from './useNow';

type Patch = { priority: WorkItem['priority'] } | { due: string | null } | { mode: WorkItem['mode'] };

/* The failed write's line names the field it changed. */
function patchField(patch: Patch): string {
  return 'priority' in patch ? 'selection.priority' : 'due' in patch ? 'selection.due' : 'fields.mode';
}

/* An editor the page asks the card to open, for P or D. */
export type PropertyRequest = 'priority' | 'due';

/* A write that failed, and whether a later try can succeed. */
interface FailedPatch {
  patch: Patch;
  retry: boolean;
}

/* The Priority and Due editors' state for one item. */
export interface PropertyEditor {
  item: WorkItemWithoutRepositories;
  /* A write is on its way, so neither editor opens. */
  busy: boolean;
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  /* The Due calendar is open. */
  dateOpen: boolean;
  setDateOpen: (open: boolean) => void;
  failed: FailedPatch | null;
  /* True once the sidecar stored the write; false when it failed or another write was on its way. */
  apply: (patch: Patch) => Promise<boolean>;
  /* Opens the editor P or D asks for, unless a write is on its way. */
  open: (request: PropertyRequest) => void;
}

export function usePropertyEditor(item: WorkItemWithoutRepositories): PropertyEditor {
  const [dateOpen, setDateOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failed, setFailed] = useState<FailedPatch | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  function open(request: PropertyRequest) {
    if (busy) return;
    if (request === 'priority') setMenuOpen(true);
    else setDateOpen(true);
  }

  async function apply(patch: Patch): Promise<boolean> {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setDateOpen(false);
    try {
      await patchWorkItem(item.id, patch);
      setFailed(null);
      return true;
    } catch (cause) {
      setFailed({ patch, retry: retryable(cause) });
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const level = PRIORITIES.find(candidate => String(candidate) === event.key);
      if (level === undefined) return;
      event.preventDefault();
      setMenuOpen(false);
      void apply({ priority: level });
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });

  return { item, busy, menuOpen, setMenuOpen, dateOpen, setDateOpen, failed, apply, open };
}

/* The Priority menu on its button, which shows the level's mark and name. */
export function PriorityEditor({ editor, className }: { editor: PropertyEditor; className: string }) {
  const { t } = useTranslation('factoryInbox');
  const { item, busy, menuOpen, setMenuOpen, apply } = editor;
  const priority = priorityLabel(t, item.priority) ?? t('selection.noPriority');
  return <Menu ariaLabel={t('selection.priority')} align="start" open={menuOpen} onOpenChange={setMenuOpen}
    trigger={<button type="button" className={className} disabled={busy}
      title={t('selection.setPriority') + ' (P)'} aria-keyshortcuts="P" aria-label={t('fields.priority') + ': ' + priority}>
      <PriorityMark priority={item.priority} />{priority}
    </button>}
    items={PRIORITIES.map(level => ({
      id: String(level),
      icon: <PriorityMark priority={level} />,
      label: level === 0 ? t('selection.noPriority') : t('priority.' + level),
      hint: String(level),
      aria: { role: 'menuitemradio', 'aria-checked': level === item.priority },
      onClick: () => { void apply({ priority: level }); },
    }))} />;
}

/* The Due button, which opens and closes the month calendar (DueCalendar)
   in Cowork's Popover, under the button from its left edge as the Priority
   menu opens. A pick saves at once. The layer under it takes a press
   anywhere else, which Electron's drag region would swallow. `label` is the
   button's words, such as "Fri" or "Set due date"; `ariaLabel` names it
   where the words alone don't say it is the due date. A chip draws no icon. */
export function DueEditor({ editor, className, label, ariaLabel, icon = true }: {
  editor: PropertyEditor; className: string; label: string; ariaLabel?: string; icon?: boolean;
}) {
  const { t } = useTranslation('factoryInbox');
  const now = useNow();
  const { item, busy, dateOpen, setDateOpen, apply } = editor;
  /* The calendar's focused day, which the popover focuses when it opens. */
  const calendarDay = useRef<HTMLButtonElement>(null);
  return <>
    {dateOpen && <OutsidePressLayer data-testid="factory-due-outside" onPress={() => setDateOpen(false)} zIndex={89} />}
    <Popover.Root open={dateOpen} onOpenChange={setDateOpen}>
      <Popover.Trigger disabled={busy} className="data-[popup-open]:!bg-surface-2 data-[popup-open]:!text-ink"
        render={<button type="button" className={className} title={t('selection.setDue') + ' (D)'}
          aria-keyshortcuts="D" aria-label={ariaLabel}>
          {icon && <Icon of={CalendarGlyph} size={14} className="factory-wi-props__icon" />}{label}
        </button>} />
      <Popover.Portal>
        <Popover.Positioner side="bottom" align="start" sideOffset={6} style={{ zIndex: 90 }}>
          <Popover.Popup aria-label={t('fields.due')} initialFocus={calendarDay}
            className="bg-surface rounded-[14px] shadow-sh-popup overflow-hidden outline-none font-body [-webkit-app-region:no-drag]">
            <DueCalendar value={item.due} now={now} dayRef={calendarDay}
              onPick={pick => { void apply({ due: pick }); }} onCancel={() => setDateOpen(false)} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  </>;
}

/* A failed write's line, with Retry when a later try can succeed. */
export function PropertyEditorFailure({ editor }: { editor: PropertyEditor }) {
  const { t } = useTranslation('factoryInbox');
  const { item, busy, failed, apply } = editor;
  return failed && <div role="alert" className="factory-wi-props__form text-sm">
    {t(patchField(failed.patch))} · {t('selection.failed', { titles: item.title })}
    {failed.retry && <Button size="sm" disabled={busy} onClick={() => { void apply(failed.patch); }}>{t('selection.retry')}</Button>}
  </div>;
}

/* A base is where the work starts. The work item's branch can already
   exist in one repository while another still has only its base. */
function RepositoryBranches({ item }: { item: InboxWorkItem }) {
  const { t } = useTranslation('factoryInbox');
  const { repositories } = item;
  if (!repositories?.length) return null;
  const names = repositories.map(row => row.repo);
  const on = t('workItemPage.properties.on');
  return <>
    <dt>{t('fields.repositories')}</dt>
    <dd className="factory-wi-props__list">
      {repositories.map(row => {
        const branch = row.branch_created_at && item.branch;
        return <Fragment key={row.resource_id}>
          <span className="factory-wi-props__line">
            <span>{repositoryName(row.repo, names)}</span>{' '}
            <span className="factory-wi-props__ref">
              <span>{branch ? on : t('workItemPage.properties.from')}</span>{' '}<code>{branch || row.base_branch}</code>
            </span>
          </span>
          {item.parts.map(part => part.branch && part.repository_ids?.includes(row.resource_id) &&
            <span className="factory-wi-props__line factory-wi-props__part" key={part.label}>
              <span>{t('workItemPage.properties.part', { label: part.label })}</span>{' '}
              <span className="factory-wi-props__ref"><span>{on}</span>{' '}<code>{part.branch}</code></span>
            </span>)}
        </Fragment>;
      })}
    </dd>
  </>;
}

/* An invalid slug mustn't send a click to a different GitHub path. */
function pullRequestUrl({ repo, number }: WorkItem['prs'][number]): string | null {
  if (number < 1 || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo) || /\/\.{1,2}$/.test(repo)) return null;
  return `https://github.com/${repo}/pull/${number}`;
}

/* The Project can shorten a name, but only the PR's own repository
   identifies the link, even after the repository leaves the Project. */
function PullRequests({ item }: { item: InboxWorkItem }) {
  const { t } = useTranslation('factoryInbox');
  const { project } = useProjectRepositories(item.project_id, []);
  const names = project.status === 'ready'
    ? project.repositories.flatMap(row => row.repository ? [row.repository.toLowerCase()] : []) : [];
  return item.prs.map(pr => {
    const repo = pr.repo.toLowerCase();
    const short = names.includes(repo) && repositoryName(repo, names) !== repo;
    const name = short ? pr.repo.split('/').at(-1) : pr.repo;
    return <span className="factory-wi-props__line" key={`${pr.repo}#${pr.number}`}>
      <SafeCodeExternalLink value={pullRequestUrl(pr)} className="btn-link">{name}#{pr.number}</SafeCodeExternalLink>{' '}
      <span className="factory-wi-props__state">{t('workItemPage.properties.prLine', {
        state: t('prStates.' + pr.state), ci: t('ciStates.' + pr.ci),
      })}</span>
    </span>;
  });
}

/* One line for each repository whose PR Factory can't read, with the link
   that opens the Project's settings on that repository's picker. */
function UnreadRepositories({ projectId, repositories }: { projectId: string; repositories: readonly WorkItemRepository[] }) {
  const { t } = useTranslation('factoryInbox');
  const openProjectSettings = useOpenFactoryProjectSettings();
  return repositories.map(repository => <span className="factory-wi-props__line factory-wi-props__unread" key={repository.resource_id}>
    <span className="factory-wi-props__state">{t('workItemPage.account.line', { repo: repository.repo })}</span>{' '}
    <Button variant="link" onClick={() => openProjectSettings(projectId, { repositoryId: repository.resource_id })}>
      {t('workItemPage.account.pick')}
    </Button>
  </span>);
}

export interface WorkItemPropertiesProps {
  item: InboxWorkItem;
  /* The work item's repositories with no GitHub connection (useAccountLine),
     whose PRs Factory can't read. Empty until the page has read the
     Project's connections. */
  unconnected?: readonly WorkItemRepository[];
  projectName?: string;
  /* The agent that captured the work item; absent when the user created it. */
  creator?: InboxAgent;
  request?: PropertyRequest | null;
  /* Called once the card has opened the requested editor. */
  onRequestHandled?: () => void;
}

export function WorkItemProperties({ item, unconnected = [], projectName, creator, request, onRequestHandled }: WorkItemPropertiesProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const locale = i18n.language;
  const editor = usePropertyEditor(item);
  /* Each request opens its editor once, however often the card renders
     before the page clears it. */
  const [opened, setOpened] = useState<PropertyRequest | null>(null);
  if (request && request !== opened) {
    setOpened(request);
    editor.open(request);
  }
  if (!request && opened) setOpened(null);
  useEffect(() => {
    if (request) onRequestHandled?.();
  }, [request, onRequestHandled]);

  const due = item.due ? dueDayLabel(t, item.due, now, locale) : t('selection.setDue');
  const ticket = ticketSource(item);
  const day = dayLabel(item.created_at, now, locale);
  /* A repository without the work item's branch has no PR to read. */
  const unread = unconnected.filter(repository => repository.branch_created_at);
  const hasPullRequestLine = item.prs.length > 0 || unread.length > 0;
  return <>
    <dl className="factory-wi-props">
      <dt>{t('fields.priority')}</dt>
      <dd><PriorityEditor editor={editor} className="factory-wi-props__edit" /></dd>
      <dt>{t('workItemPage.properties.due')}</dt>
      <dd><DueEditor editor={editor} className="factory-wi-props__edit" label={due} ariaLabel={t('selection.due') + ': ' + due} /></dd>
      <dt>{t('fields.kind')}</dt>
      <dd><WorkItemKind item={item} project={projectName ?? item.project_id} /></dd>
      <dt>{t('fields.mode')}</dt>
      <dd>{t('modes.' + item.mode)}</dd>
      <dt>{t('fields.branch')}</dt>
      <dd className={item.branch ? undefined : 'factory-wi-props__none'}>
        {item.branch ? <code className="factory-wi-props__text">{item.branch}</code> : t('workItemPage.properties.noneYet')}
      </dd>
      <RepositoryBranches item={item} />
      <dt>{t('workItemPage.properties.pr')}</dt>
      <dd className={hasPullRequestLine ? 'factory-wi-props__list' : 'factory-wi-props__none'}>
        {hasPullRequestLine ? <>
          {item.prs.length > 0 && <PullRequests item={item} />}
          {unread.length > 0 && <UnreadRepositories projectId={item.project_id} repositories={unread} />}
        </> : t('workItemPage.properties.noneYet')}
      </dd>
      <dt>{t('workItemPage.properties.ticket')}</dt>
      <dd className={ticket ? undefined : 'factory-wi-props__none'}>
        {ticket ? <SafeCodeExternalLink value={ticket.url} className="btn-link">{ticket.ref}</SafeCodeExternalLink> : t('workItemPage.properties.noneYet')}
      </dd>
      <dt>{t('workItemPage.properties.created')}</dt>
      <dd>
        <span className="factory-wi-props__text" title={dateTitle(item.created_at, locale)}>{creator
          ? t('workItemPage.properties.createdByAgent', { day, agent: agentTitle(t, creator) })
          : t('workItemPage.properties.createdBy', { day })}</span>
        {item.origin?.url && <span className="factory-wi-props__text">
          {t('fields.capturedFrom')}{' '}<SafeCodeExternalLink value={item.origin.url} className="btn-link">{item.origin.url}</SafeCodeExternalLink>
        </span>}
      </dd>
    </dl>
    <PropertyEditorFailure editor={editor} />
  </>;
}
