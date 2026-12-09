/*
 * The Inbox's groups in the side bar: the .env notice, the updates line, and
 * the four groups of open work items, each with its count and a fold. The
 * side bar's own Inbox row, above them, opens every work item in the main
 * area.
 */
import { useWorkItemListKeys, type WorkItemListKeys } from './useWorkItemListKeys';
import { useEffect, useRef, useState } from 'react';
import { factoryNotifications } from '../../../platform/host';
import { useVisibleAsks } from './useBelowFoldAsks';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import Ico from '../../components/Icons';
import { StatusDot } from '../../components/collection';
import { EnvNotice, type IgnoredEnvLine } from './EnvNotice';
import { sideBarGroups, SIDE_BAR_GROUPS, type InboxEntry, type SideBarGroup } from './inboxModel';
import { sideBarTime } from './inboxLabels';
import { InboxLoadLine } from './InboxLoadState';
import { ProgressLine, showsProgress } from './ProgressLine';
import { useNow } from './useNow';
import { useHoldHandlers, type FactoryInbox } from './useFactoryInbox';

const GROUP_KEYS: Record<SideBarGroup, string> = {
  needs_you: 'groups.needsYou', in_progress: 'groups.inProgress', idle: 'groups.idle', todos: 'groups.todos',
};

/* The amber dot of a row that waits on the user, named for screen readers. */
export function WaitingDot() {
  const { t } = useTranslation('factoryInbox');
  return <StatusDot tone="warning"><span className="sr-only">{t('row.waitsOnYou')}</span></StatusDot>;
}

function Row({ entry, now, active, onOpen, keys }: { entry: InboxEntry; now: number; active: boolean; onOpen: () => void; keys?: WorkItemListKeys }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const time = sideBarTime(t, entry, now, i18n.language);
  const progress = showsProgress(t, entry);
  const id = entry.item.id;
  return <li data-work-item-id={id} data-needs-you-item={entry.standing === 'needs_you' ? id : undefined}
    tabIndex={keys ? -1 : undefined} onClickCapture={keys ? event => keys.onRowClick(event, id) : undefined}
    className="flex items-center gap-1 rounded-sm focus:outline-2 focus:outline-solid focus:outline-accent">
    <button type="button" className={`nav-item h-auto !py-1.5 min-w-0 flex-1 text-left${active ? ' active' : ''}`} onClick={onOpen}
      aria-current={active ? 'page' : undefined}>
      <span className="flex min-w-0 flex-1 flex-col gap-[5px]">
        <span className="flex min-w-0 items-center gap-2">
          {entry.standing === 'needs_you' ? <WaitingDot /> : <span className="w-[7px] shrink-0" />}
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{entry.item.title}</span>
        </span>
        {(progress || time) && <span className="flex min-w-0 items-center gap-2 pl-[15px] text-xs text-ink-3">
          <ProgressLine entry={entry} wrap />
          {time && <span className={`shrink-0 whitespace-nowrap text-[11.5px]${progress ? ' ml-auto' : ''}`}>{time}</span>}
        </span>}
      </span>
    </button>
  </li>;
}

interface InboxSidebarSectionProps {
  inbox: FactoryInbox;
  /* The Inbox is the main area's view. */
  active: boolean;
  visible?: boolean;
  envLines: IgnoredEnvLine[];
  keysActive?: boolean;
  notificationsUnavailable?: boolean;
  /* Capture's hook: until it is given, "Capture a to-do (C)" shows disabled. */
  onCapture?: () => void;
  /* Start work's shortcut, once the Start box is on the build: the empty line then says how to start one. */
  startShortcut?: string;
}

export function InboxSidebarSection(props: InboxSidebarSectionProps) {
  const keysActive = props.keysActive ?? props.active;
  return <InboxSidebarGroups key={props.inbox.load.snapshot?.epoch} {...props} keysActive={keysActive} />;
}

function InboxSidebarGroups({ inbox, active, visible = true, envLines, notificationsUnavailable, onCapture, keysActive, startShortcut }: InboxSidebarSectionProps) {
  const { t } = useTranslation('factoryInbox');
  const now = useNow();
  const hold = useHoldHandlers(inbox, 'sidebar');
  const [folded, setFolded] = useState<Set<SideBarGroup>>(() => new Set());
  const section = useRef<HTMLElement>(null);
  useVisibleAsks(section, inbox, visible && !folded.has('needs_you'));
  const target = inbox.view.notification;
  const needsYouTarget = target?.kind === 'inbox' && target.needsYou;
  /* A notification for Needs you unfolds that group. It follows the target
     during render, React's pattern for state that follows a prop. */
  const [unfoldedFor, setUnfoldedFor] = useState(target);
  if (unfoldedFor !== target) {
    setUnfoldedFor(target);
    if (needsYouTarget && folded.has('needs_you')) {
      const next = new Set(folded);
      next.delete('needs_you');
      setFolded(next);
    }
  }
  useEffect(() => {
    if (needsYouTarget) section.current?.querySelector('#factory-inbox-group-needs_you')?.scrollIntoView?.({ block: 'nearest' });
  }, [target, needsYouTarget]);
  const groups = sideBarGroups(inbox.entries);
  const hasEntries = inbox.entries.length > 0;
  const visibleEntries = SIDE_BAR_GROUPS.flatMap(group => folded.has(group) ? [] : groups[group]);
  // The side bar moves and opens; a selection starts only in the Work items list.
  const keys = useWorkItemListKeys(keysActive ? visibleEntries : [], inbox.showItem, { select: false });
  const openItem = active && inbox.view.kind === 'item' ? inbox.view.id : null;
  // The Work items list draws its own stale bar, so the side bar leaves its bar out while the list shows.
  const showStale = !(active && inbox.view.kind === 'list');
  const fadeGroups = inbox.load.stale && showStale;
  function toggle(group: SideBarGroup) {
    setFolded(current => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  }
  /* The rows' keys bubble to the wrapper, which only catches them. The section takes
     focus only from code; Tab goes to each row's own controls, and J or K works from any of them. */
  return <div role="presentation" className="contents" data-work-item-list=""
    onFocusCapture={keysActive ? keys.onFocusCapture : undefined} onBlurCapture={keysActive ? keys.onBlurCapture : undefined}
    onMouseDownCapture={keysActive ? keys.rememberAnchor : undefined} onKeyDown={keysActive ? keys.onKeyDown : undefined}>
  <section ref={section} data-factory-inbox-sidebar="" data-work-item-list-focus={keysActive ? '' : undefined}
    tabIndex={keysActive ? -1 : undefined}
    aria-label={t('inbox')} className="flex flex-col gap-1.5" data-testid="factory-inbox-groups" {...hold}>
    {notificationsUnavailable && <div role="status" className="mx-1 mt-1 mb-2 flex flex-col items-start gap-1 rounded-[9px] border border-solid border-line-2 bg-surface-2 px-2.5 py-[9px] text-[12px] leading-[1.45] text-ink-2">
      <span>{t('notifications.unavailable', { ns: 'factory' })}</span>
      <button type="button" className="border-0 bg-transparent p-0 text-left text-accent-2 hover:underline focus-visible:underline dark:text-cyan-300"
        onClick={() => void factoryNotifications?.openSystemSettings()}>
        {t('notifications.systemSettings', { ns: 'factory' })}
      </button>
    </div>}
    <EnvNotice lines={envLines} />
    {inbox.pendingUpdates > 0 && <Button data-work-item-updates="" size="sm" variant="subtle" onClick={inbox.applyUpdates}>
      {inbox.pendingUpdates === 1 ? t('updates.one') : t('updates.many', { count: inbox.pendingUpdates })}
    </Button>}
    <InboxLoadLine load={inbox.load} hasEntries={hasEntries} startShortcut={startShortcut} showStale={showStale} />
    {/* An empty Inbox shows only its empty line: no group headings and no Capture button. */}
    {inbox.load.snapshot && hasEntries && SIDE_BAR_GROUPS.map(group => {
      const rows = groups[group];
      const open = !folded.has(group);
      const headingId = 'factory-inbox-group-' + group;
      const listId = headingId + '-rows';
      return <div key={group} className={`flex flex-col${fadeGroups ? ' opacity-[.55]' : ''}`}>
        {/* The heading's own type, not .section-label: the side bar pads that class for headings
            outside a nav list, which pushed the text below Capture's button. The count follows
            the name, and Capture's negative block margin keeps the heading one text line tall. */}
        <div className="flex items-center gap-1 pt-2 pb-1 pl-1">
          <button type="button" aria-expanded={open} aria-controls={open && rows.length > 0 ? listId : undefined}
            onClick={() => toggle(group)}
            className="flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left text-xs font-medium text-ink-3 cursor-pointer">
            <span aria-hidden className="inline-flex">{open ? Ico.chevDown(12) : Ico.chevRight(12)}</span>
            <span id={headingId}>{t(GROUP_KEYS[group])}</span>
            <span className="tabular-nums">{rows.length}</span>
            {group === 'needs_you' && inbox.newAskCount > 0 && <span className="text-[11px] font-semibold text-accent-2 dark:text-cyan-300" aria-live="polite">
              {t('notifications.newAsks', { ns: 'factory', count: inbox.newAskCount })}
            </span>}
          </button>
          {group === 'todos' && <Button size="xs" icon variant="subtle" className="-my-1" disabled={!onCapture} onClick={onCapture}
            aria-label={t('capture')} title={t('capture')}>{Ico.plus(14)}</Button>}
        </div>
        {open && rows.length > 0 && <ul id={listId} aria-labelledby={headingId} className="m-0 p-0 list-none flex flex-col gap-px">
          {rows.map(entry => <Row key={entry.item.id} entry={entry} now={now} active={openItem === entry.item.id} keys={keysActive ? keys : undefined}
            onOpen={() => inbox.showItem(entry.item.id)} />)}
        </ul>}
      </div>;
    })}
    {/* W-Conn closes the rows with this line while Factory reconnects: a rule above it, 8px by 10px padding. */}
    {inbox.load.stale && <p role="status" data-factory-inbox-reconnecting=""
      className="m-0 mt-1 flex items-center gap-2 border-0 border-t border-solid border-line px-2.5 py-2 text-[12px] text-ink-2">
      <span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-ink-4" />
      {t('asks.reconnecting', { ns: 'factory' })}
    </p>}
  </section>
  </div>;
}
