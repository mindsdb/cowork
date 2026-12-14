/*
 * The right panel's Properties card: Priority and Due, which edit the work
 * item with the same write the selection bar's Priority menu and due form
 * use, then Kind, Mode, Branch, PR, Ticket and Created as text. The Priority
 * menu takes a level's digit while it is open: 1 to 4 for Urgent to Low, 0
 * for No priority. Due opens the month calendar (DueCalendar) in a popover
 * under its row, and each pick saves at once. P and D open the two editors
 * from the keyboard: the page takes the keys, shows the card, and asks for
 * the editor (`request`).
 */
import { useEffect, useRef, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Menu from '../../components/ui/Menu';
import { OutsidePressLayer } from '../../components/ui/OutsidePressLayer';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { WORK_KIND_ICONS } from '../parts/kindIcons';
import { CalendarGlyph } from '../parts/glyphs';
import { DueCalendar } from '../parts/DueCalendar';
import { Icon } from '../../components/ui/Icon';
import { patchWorkItem, type WorkItem } from '../workItems';
import { PRIORITIES } from '../keys/workItemActions';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent } from './inboxModel';
import { ticketSource } from './workItemView';
import { PriorityMark } from './PriorityMark';
import { dayLabel, dueDayLabel, priorityLabel } from './inboxLabels';
import { useNow } from './useNow';

type Patch = { priority: WorkItem['priority'] } | { due: string | null };

const LINK_CLASS = 'factory-wi-link';

/* An editor the page asks the card to open, for P or D. */
export type PropertyRequest = 'priority' | 'due';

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
  const [dateOpen, setDateOpen] = useState(false);
  /* The calendar's focused day, which the popover focuses when it opens. */
  const calendarDay = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [failed, setFailed] = useState<Patch | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  /* Each request opens its editor once, however often the card renders
     before the page clears it. */
  const [opened, setOpened] = useState<PropertyRequest | null>(null);
  if (request && request !== opened) {
    setOpened(request);
    if (!busy) {
      if (request === 'priority') setMenuOpen(true);
      else setDateOpen(true);
    }
  }
  if (!request && opened) setOpened(null);
  useEffect(() => {
    if (request) onRequestHandled?.();
  }, [request, onRequestHandled]);

  async function apply(patch: Patch) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setDateOpen(false);
    try {
      await patchWorkItem(item.id, patch);
      setFailed(null);
    } catch {
      setFailed(patch);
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

  const priority = priorityLabel(t, item.priority) ?? t('selection.noPriority');
  const due = item.due ? dueDayLabel(t, item.due, now, locale) : t('selection.setDue');
  const kind = [item.work_kind ? t('workKinds.' + item.work_kind) : null, projectName ?? item.project_id].filter(Boolean).join(' · ');
  const ticket = ticketSource(item);
  const day = dayLabel(item.created_at, now, locale);
  return <>
    <dl className="factory-wi-props">
      <dt>{t('fields.priority')}</dt>
      <dd>
        <Menu ariaLabel={t('selection.priority')} align="start" open={menuOpen} onOpenChange={setMenuOpen}
          trigger={<button type="button" className="factory-wi-props__edit" disabled={busy}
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
          }))} />
      </dd>
      <dt>{t('workItemPage.properties.due')}</dt>
      <dd>
        {/* Cowork's Popover, opened under the row from its left edge as the
            Priority menu opens. The layer under it takes a press anywhere
            else, which Electron's drag region would swallow. */}
        {dateOpen && <OutsidePressLayer data-testid="factory-due-outside" onPress={() => setDateOpen(false)} zIndex={89} />}
        <Popover.Root open={dateOpen} onOpenChange={setDateOpen}>
          <Popover.Trigger disabled={busy} className="data-[popup-open]:!bg-surface-2 data-[popup-open]:!text-ink"
            render={<button type="button" className="factory-wi-props__edit" title={t('selection.setDue') + ' (D)'}
              aria-keyshortcuts="D" aria-label={t('selection.due') + ': ' + due}>
              <Icon of={CalendarGlyph} size={14} className="factory-wi-props__icon" />{due}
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
      </dd>
      <dt>{t('fields.kind')}</dt>
      <dd>{item.work_kind && <Icon of={WORK_KIND_ICONS[item.work_kind]} size={14} className="factory-wi-props__icon" />}<span className="factory-wi-props__text">{kind}</span></dd>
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
    {failed && <div role="alert" className="factory-wi-props__form text-sm">
      {t('priority' in failed ? 'selection.priority' : 'selection.due')} · {t('selection.failed', { titles: item.title })}
      <Button size="sm" disabled={busy} onClick={() => { void apply(failed); }}>{t('selection.retry')}</Button>
    </div>}
  </>;
}
