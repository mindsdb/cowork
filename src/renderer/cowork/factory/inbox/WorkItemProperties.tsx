/*
 * The right panel's Properties card: Priority and Due, which edit the work
 * item with the same write the selection bar's Priority menu and due form
 * use, then Kind, which changes the kind while an agent's pick can still
 * change, then Mode, Branch, PR, Ticket and Created as text. The Priority
 * menu takes a level's digit while it is open: 1 to 4 for Urgent to Low, 0
 * for No priority. P and D open the two editors from the keyboard: the page
 * takes the keys, shows the card, and asks for the editor (`request`).
 *
 * The two editors (usePropertyEditor, PriorityEditor, DueEditor and
 * PropertyEditorForms) also draw a to-do page's Priority and Due pills.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import Menu from '../../components/ui/Menu';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { CalendarGlyph } from '../parts/glyphs';
import { Icon } from '../../components/ui/Icon';
import { patchWorkItem, WorkItemRequestError, type WorkItem } from '../workItems';
import { PRIORITIES } from '../keys/workItemActions';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent } from './inboxModel';
import { ticketSource } from './workItemView';
import { WorkItemKind } from './WorkItemKind';
import { PriorityMark } from './PriorityMark';
import { dayLabel, dueDayLabel, priorityLabel } from './inboxLabels';
import { useNow } from './useNow';

type Patch = { priority: WorkItem['priority'] } | { due: string | null };

const LINK_CLASS = 'factory-wi-link';

/* Statuses a later try can get past: a timeout and a throttle. Any other
   refusal, such as a 404 or a 409, answers a resend the same way, while a
   request that got no answer and a server error are worth another try. */
const RETRYABLE_REFUSALS: ReadonlySet<number> = new Set([408, 429]);

/* Whether a later try of a failed work item request can succeed, so its line offers Retry. */
export function retryable(cause: unknown): boolean {
  return !(cause instanceof WorkItemRequestError) || cause.status >= 500 || RETRYABLE_REFUSALS.has(cause.status);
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
  item: WorkItem;
  /* A write is on its way, so neither editor opens. */
  busy: boolean;
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  dateOpen: boolean;
  /* Opens or closes the due date form, filled with the item's due date. */
  openDate: (open: boolean) => void;
  date: string;
  setDate: (date: string) => void;
  failed: FailedPatch | null;
  apply: (patch: Patch) => Promise<void>;
  /* Opens the editor P or D asks for, unless a write is on its way. */
  open: (request: PropertyRequest) => void;
}

export function usePropertyEditor(item: WorkItem): PropertyEditor {
  const [dateOpen, setDateOpen] = useState(false);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failed, setFailed] = useState<FailedPatch | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  function openDate(open: boolean) {
    setDate(item.due ?? '');
    setDateOpen(open);
  }
  function open(request: PropertyRequest) {
    if (busy) return;
    if (request === 'priority') setMenuOpen(true);
    else openDate(true);
  }

  async function apply(patch: Patch) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setDateOpen(false);
    try {
      await patchWorkItem(item.id, patch);
      setFailed(null);
    } catch (cause) {
      setFailed({ patch, retry: retryable(cause) });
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

  return { item, busy, menuOpen, setMenuOpen, dateOpen, openDate, date, setDate, failed, apply, open };
}

/* The Priority menu on its button, which shows the level's mark and name. */
/* `trailing`, such as a pill's chevron, follows each editor's words. */
export function PriorityEditor({ editor, className, trailing }: { editor: PropertyEditor; className: string; trailing?: ReactNode }) {
  const { t } = useTranslation('factoryInbox');
  const { item, busy, menuOpen, setMenuOpen, apply } = editor;
  const priority = priorityLabel(t, item.priority) ?? t('selection.noPriority');
  return <Menu ariaLabel={t('selection.priority')} align="start" open={menuOpen} onOpenChange={setMenuOpen}
    trigger={<button type="button" className={className} disabled={busy}
      title={t('selection.setPriority') + ' (P)'} aria-keyshortcuts="P" aria-label={t('fields.priority') + ': ' + priority}>
      <PriorityMark priority={item.priority} />{priority}{trailing}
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

/* The Due button, which opens and closes the due date form. `label` is its
   words, such as "Fri" or "Set due date"; `ariaLabel` names it where the
   words alone don't say it is the due date. */
export function DueEditor({ editor, className, label, ariaLabel, trailing }: {
  editor: PropertyEditor; className: string; label: string; ariaLabel?: string; trailing?: ReactNode;
}) {
  const { t } = useTranslation('factoryInbox');
  const { busy, dateOpen, openDate } = editor;
  return <button type="button" className={className} disabled={busy} title={t('selection.setDue') + ' (D)'}
    aria-keyshortcuts="D" aria-expanded={dateOpen} aria-label={ariaLabel} onClick={() => openDate(!dateOpen)}>
    <Icon of={CalendarGlyph} size={14} className="factory-wi-props__icon" />{label}{trailing}
  </button>;
}

/* The due date form while it is open, and a failed write's line, with Retry
   when a later try can succeed. */
export function PropertyEditorForms({ editor }: { editor: PropertyEditor }) {
  const { t } = useTranslation('factoryInbox');
  const { item, busy, dateOpen, date, setDate, failed, apply } = editor;
  return <>
    {dateOpen && <form className="factory-wi-props__form" onSubmit={event => {
      event.preventDefault();
      if (date) void apply({ due: date });
    }}>
      <Input type="date" size="sm" className="w-44" value={date} onChange={setDate} aria-label={t('selection.due')} />
      <Button type="submit" size="sm" disabled={!date}>{t('selection.apply')}</Button>
      {item.due && <Button size="sm" variant="subtle" onClick={() => { void apply({ due: null }); }}>{t('selection.clearDue')}</Button>}
    </form>}
    {failed && <div role="alert" className="factory-wi-props__form text-sm">
      {t('priority' in failed.patch ? 'selection.priority' : 'selection.due')} · {t('selection.failed', { titles: item.title })}
      {failed.retry && <Button size="sm" disabled={busy} onClick={() => { void apply(failed.patch); }}>{t('selection.retry')}</Button>}
    </div>}
  </>;
}

export interface WorkItemPropertiesProps {
  item: WorkItem;
  projectName?: string;
  /* The agent that captured the work item; absent when the user created it. */
  creator?: InboxAgent;
  request?: PropertyRequest | null;
  /* Called once the card has opened the requested editor. */
  onRequestHandled?: () => void;
}

export function WorkItemProperties({ item, projectName, creator, request, onRequestHandled }: WorkItemPropertiesProps) {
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
      <dt>{t('workItemPage.properties.pr')}</dt>
      <dd className={item.prs.length ? undefined : 'factory-wi-props__none'}>
        {item.prs.length ? <span className="factory-wi-props__text">{item.prs.map(pr => t('workItemPage.properties.prLine', {
          number: pr.number, state: t('prStates.' + pr.state), ci: t('ciStates.' + pr.ci) })).join(', ')}</span>
          : t('workItemPage.properties.noneYet')}
      </dd>
      <dt>{t('workItemPage.properties.ticket')}</dt>
      <dd className={ticket ? undefined : 'factory-wi-props__none'}>
        {ticket ? <SafeCodeExternalLink value={ticket.url} className={LINK_CLASS}>{ticket.ref}</SafeCodeExternalLink> : t('workItemPage.properties.noneYet')}
      </dd>
      <dt>{t('workItemPage.properties.created')}</dt>
      <dd>
        <span className="factory-wi-props__text">{creator
          ? t('workItemPage.properties.createdByAgent', { day, agent: agentTitle(t, creator) })
          : t('workItemPage.properties.createdBy', { day })}</span>
        {item.origin?.url && <span className="factory-wi-props__text">
          {t('fields.capturedFrom')}{' '}<SafeCodeExternalLink value={item.origin.url} className={LINK_CLASS}>{item.origin.url}</SafeCodeExternalLink>
        </span>}
      </dd>
    </dl>
    <PropertyEditorForms editor={editor} />
  </>;
}
