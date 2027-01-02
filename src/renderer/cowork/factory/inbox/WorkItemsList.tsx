/*
 * Every work item, in the main area, in Linear's layout. The Open, Done,
 * Dropped or combined, and All pills carry their counts, and the funnel at
 * the row's end adds filter chips, which the filter bar under the pills
 * shows while one is set. The picked pill's work items show in groups by
 * where they stand, in "Priority, then due" order, each under a bar that
 * folds it and counts its rows, or "shown / total" while the chips hide some
 * of them. A row is the dense row: the priority, the state dot, the title,
 * its rule count, its chips (kind and mode, step, asks, PRs), the due day
 * and the time. Under the groups, a footer counts the work items the chips
 * hide. Clicking Inbox in the side bar opens the list on Open. `notice`
 * shows above the pills, as the card after an unexpected close does. On
 * Open and All, the coordinators' requests (`requests`) are rows of the
 * Needs you group under its work items, which hold with them, count in its
 * bar, and take J and K as its rows do (CoordinatorRequests).
 */
import { useId, type MouseEvent, type ReactNode } from 'react';
import {
  CalendarX, Check, CircleAlert, Folder, GitPullRequest, ListChecks, ScrollText, Shapes, SignalHigh, X,
} from 'lucide-react';
import { useWorkItemActions, WorkItemBulkBar } from '../keys/workItemActions';
import { WorkItemSelectAll, useWorkItemListKeys, type WorkItemListKeys } from './useWorkItemListKeys';
import { formatList, useTranslation } from '../../../lib/i18n';
import { CollectionState } from '../../components/collection';
import { Checkbox } from '../../components/ui/Checkbox';
import { Icon } from '../../components/ui/Icon';
import './WorkItemsList.css';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Tabs, TabPanel } from '../../components/ui/Tabs';
import Ico from '../../components/Icons';
import {
  Chip, ChipIcon, DenseRow, FilterBar, FilterMenu, GroupBar, PartTime, PillsRow, ViewPill, WorkKindChip, WorkModeChip, AttentionChip,
  WORK_KIND_ICONS, standingDot, useFilterMenu, useGroupFolds, type FilterProperty as FilterPart, type FilterSet,
} from '../parts';
import { CalendarGlyph } from '../parts/glyphs';
import type { RequestRows } from './CoordinatorRequests';
import { everyAsk, WORK_ITEMS_TABS, waitingAsks, type EntryStanding, type InboxEntry, type InboxWorkItem, type WorkItemsTab } from './inboxModel';
import { calendarDate, closedLabel, dateTitle, dayLabel, dueDayLabel, duration, priorityLabel, reviewCountLabel, type Translate } from './inboxLabels';
import { LIST_STALE, staleLine } from './InboxLoadState';
import { StaleBar } from '../StaleBar';
import { ProgressLine, showsProgress } from './ProgressLine';
import { useNow } from './useNow';
import { useHoldHandlers, type FactoryInbox } from './useFactoryInbox';
import { PriorityMark } from './PriorityMark';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import { useInboxSync } from './InboxSync';
import { addedByCoordinator, CoordinatorChip } from './CoordinatorMark';
import { NewDot, NewLineText, useNewLineText } from './NewMark';
import type { WorkKind } from '../workItems';
import {
  FILTER_PROPERTIES, clearChips, pillCounts, removeChip, setFlagChip, toggleChipValue, valueCounts, workItemsList,
  type ChipValue, type DueWindow, type FilterProperty, type StepValue,
} from './workItemFilters';

const TAB_KEYS: Record<WorkItemsTab, string> = {
  open: 'tabs.open', done: 'tabs.done', dropped: 'tabs.dropped', all: 'tabs.all',
};

const GROUP_NAMES: Readonly<Record<EntryStanding, string>> = {
  needs_you: 'groups.needsYou', in_progress: 'groups.inProgress', idle: 'groups.idle', todos: 'groups.todos',
  done: 'groups.done', dropped: 'groups.dropped', combined: 'groups.combined',
};

const PROPERTY_ICONS = {
  kind: Shapes, step: ListChecks, project: Folder, priority: SignalHigh, due: CalendarGlyph, hasPr: GitPullRequest, rules: ScrollText,
} as const;

const DUE_ICONS: Readonly<Record<DueWindow, typeof CalendarGlyph>> = {
  overdue: CircleAlert, today: CalendarGlyph, thisWeek: CalendarGlyph, none: CalendarX,
};

/* The ICU number format shows up to three decimal places. Keep a positive
   duration below half the smallest displayed unit distinguishable from zero. */
function measuredHours(t: Translate, hours: number): string {
  const smallestDisplayedHour = 0.001;
  if (hours > 0 && hours < smallestDisplayedHour / 2) {
    return t('time.lessThanHours', { count: smallestDisplayedHour });
  }
  return t('time.hours', { count: hours });
}

/* The time column shows a closed work item's working hours and first estimate
   when available. Older items use their finish date or last update. */
function RowTime({ entry, now }: { entry: InboxEntry; now: number }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const day = (at: string) => dayLabel(at, now, i18n.language);
  /* The full date and time, on the time's hover. */
  const title = (at: string) => dateTitle(at, i18n.language);
  /* A reminded work item shows on All alone, and says why it left Open. */
  if (entry.remindedUntil && entry.standing !== 'done') return <span className="factory-time">{t('search.reminded', { ns: 'factory' })}</span>;
  switch (entry.standing) {
    case 'needs_you': return <PartTime kind="waiting" value={duration(t, entry.since, now)} title={title(entry.since)} />;
    case 'in_progress': return <PartTime kind="running" value={duration(t, entry.since, now)} title={title(entry.since)} />;
    case 'idle': return <PartTime kind="idle" value={day(entry.since)} title={title(entry.since)} />;
    case 'todos': return <span className="factory-time factory-time--words" title={title(entry.since)}>{t('row.added', { day: day(entry.since) })}</span>;
    case 'done': {
      const { item_type, took_hours, first_estimate_high_hours } = entry.item;
      const finishedAt = entry.item.finished_at ?? entry.item.updated_at;
      const finish = day(finishedAt);
      if (item_type === 'todo' || took_hours == null) return <PartTime kind="done" value={finish} title={title(finishedAt)} />;
      const took = measuredHours(t, took_hours);
      const label = first_estimate_high_hours == null
        ? t('row.took', { took })
        : t('row.tookWithEstimate', { took, estimate: measuredHours(t, first_estimate_high_hours) });
      return <span className="factory-time factory-work-took" title={label + ' · ' + title(finishedAt)}>
        <Icon of={Check} size={12} className="factory-time__icon" /><span>{label}</span>
      </span>;
    }
    case 'dropped': return <PartTime kind="dropped" value={day(entry.item.updated_at)} title={title(entry.item.updated_at)} />;
    case 'combined': return <PartTime kind="combined" value={day(entry.item.updated_at)} title={title(entry.item.updated_at)} />;
  }
}

/* "PR #812", or "2 PRs" with every number for a screen reader. */
function PrChip({ prs }: { prs: InboxWorkItem['prs'] }) {
  const { t } = useTranslation('factoryInbox');
  const numbers = formatList(prs.map(pr => '#' + pr.number));
  return <Chip className="factory-work-pr" lead={<ChipIcon icon={GitPullRequest} />}>
    <span aria-hidden="true">{prs.length === 1 ? t('row.pr', { number: prs[0].number }) : t('row.prs', { count: prs.length })}</span>
    <span className="sr-only">{t('row.prsLabel', { count: prs.length, numbers })}</span>
  </Chip>;
}

const ROW_CONTROL = 'button, a, input, select, textarea, [contenteditable], [role="button"], [role="link"], [role="checkbox"], [role="menu"], [role="menuitem"]';

function Row({ entry, now, onOpen, keys, selecting, showReopen }: {
  entry: InboxEntry; now: number; onOpen: () => void; keys: WorkItemListKeys; selecting: boolean; showReopen: boolean;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { item } = entry;
  const { reopen, drop } = useWorkItemActions();
  const synced = entry.standing === 'todos' &&
    (item.origin?.added_by === 'linear_sync' || item.origin?.added_by === 'github_sync');
  const source = synced && item.sources[0];
  /* Reopen returns a done work item or a done to-do to where it was. */
  const canReopen = showReopen && reopen;
  const closed = closedLabel(t, entry);
  const selected = keys.isSelected(item.id);
  const newLine = useNewLineText(entry);
  const asks = waitingAsks({ asks: everyAsk(entry), start: entry.start }).length;
  const review = reviewCountLabel(t, entry);
  /* A dropped or combined work item stopped short of its flow, so its row draws no step chip. A to-do, which has
     no asks or PRs, draws To-do there. A work item the coordinator added draws the Coordinator chip after it. */
  const progress = entry.standing === 'todos' ? <Chip>{t('state.todo')}</Chip>
    : entry.standing !== 'dropped' && entry.standing !== 'combined' && showsProgress(t, entry) ? <Chip className="factory-work-step"><ProgressLine entry={entry} /></Chip> : null;
  const step = addedByCoordinator(item) ? <>{progress}<CoordinatorChip /></> : progress;

  function openFromClick(event: MouseEvent<HTMLElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.altKey) return;
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest(ROW_CONTROL);
    if (control && control !== event.currentTarget) return;
    /* A keyboard or assistive activation has no click count and can open
       the button even while some of its text is still selected. */
    if (event.detail > 0) {
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(event.currentTarget)) return;
    }
    onOpen();
  }

  return <DenseRow role="listitem" className="factory-work-row" data-work-item-id={item.id} data-selected={selected || undefined}
    data-new={entry.newLine ? '' : undefined}
    tabIndex={-1} onClickCapture={event => keys.onRowClick(event, item.id)}
    onClick={openFromClick}
    lead={<>
      {selecting && <Checkbox size="sm" checked={selected} onCheckedChange={() => keys.toggle(item.id)}
        aria-label={t('selection.row', { title: item.title })} />}
      <PriorityMark priority={item.priority} label={priorityLabel(t, item.priority) ?? t('selection.noPriority')} />
    </>}
    state={standingDot(entry.standing)}
    name={<button type="button" className="factory-work-title" title={item.title} onClick={openFromClick}>{item.title}</button>}
    context={<>
      {entry.newLine && <span className="factory-work-new"><NewDot />{newLine && <NewLineText text={newLine} />}</span>}
      {source && <SafeCodeExternalLink value={source.url} className="btn-link factory-sync-source">{source.ref}</SafeCodeExternalLink>}
      {closed}
      {review && <button type="button" className="factory-work-rules" onClick={openFromClick}>{review}</button>}
    </>}
    detail={synced && item.sync_status && <div className="factory-sync-reason">
      <span>{t('sync.' + item.sync_status)}</span>
      {drop && <Button size="sm" variant="subtle" onClick={() => drop([item.id])}>{t('keys.drop')}</Button>}
    </div>}
    chips={[
      /* The kind and the mode share the first slot, as the step and the Coordinator chip share theirs. */
      <>{item.work_kind && <WorkKindChip kind={item.work_kind} />}<WorkModeChip mode={item.mode} /></>,
      step,
      asks > 0 && <AttentionChip count={asks} />,
      item.prs.length > 0 && <PrChip prs={item.prs} />,
    ]}
    due={item.due ? <PartTime kind={item.due === calendarDate(now) ? 'dueToday' : 'due'} value={dueDayLabel(t, item.due, now, i18n.language)} /> : null}
    time={<span className="factory-work-row-time inline-flex items-center gap-2"><RowTime entry={entry} now={now} />
      {canReopen && <Button size="sm" onClick={() => reopen(item.id)}>{t('lifecycle.reopen')}</Button>}
    </span>}
  />;
}

function WorkItemGroups({ list, onOpen, now, stale, showReopen, requests }: {
  list: ReturnType<typeof workItemsList>; onOpen: (id: string) => void; now: number; stale: boolean;
  showReopen: boolean; requests?: RequestRows;
}) {
  const { t } = useTranslation('factoryInbox');
  const folds = useGroupFolds<EntryStanding>();
  const ids = useId();
  const requestRows = requests?.shown ?? [];
  /* The coordinators' requests wait on the user, so they make a Needs you group when no work item does. */
  const groups = requestRows.length && !list.groups.some(group => group.key === 'needs_you')
    ? [{ key: 'needs_you' as const, total: 0, rows: [] }, ...list.groups] : list.groups;
  const requestsOf = (key: EntryStanding) => (key === 'needs_you' ? requestRows : []);
  // J and K move through the rows on screen, so a folded group's rows drop out.
  const rows = groups.flatMap(group => (folds.isFolded(group.key) ? [] : group.rows));
  const stops = groups.flatMap(group => (folds.isFolded(group.key) ? []
    : [...group.rows.map(entry => entry.item.id), ...requestsOf(group.key).map(request => requests!.stop(request))]));
  const keys = useWorkItemListKeys(rows, onOpen, { stops });
  // The checkboxes and the "3 of 8 selected" line show only once a row is selected.
  const selecting = keys.selectedIds.length > 0;
  // The rows' keys bubble to this wrapper, which only catches them.
  return <div role="presentation" data-work-item-list=""
    onFocusCapture={keys.onFocusCapture} onBlurCapture={keys.onBlurCapture} onMouseDownCapture={keys.rememberAnchor} onKeyDown={keys.onKeyDown}
    className="flex min-w-0 flex-col">
    {selecting && <div className="factory-work-select"><WorkItemSelectAll keys={keys} /></div>}
    {/* W-Conn dims the rows under the stale bar to 60%. The list takes focus only from code;
        Tab goes to each row's own controls, and J or K works from any of them. */}
    <div className={stale ? 'opacity-60' : undefined} tabIndex={-1} data-work-item-list-focus="" data-selecting={selecting || undefined}>
      {groups.map(group => {
        const folded = folds.isFolded(group.key);
        const region = `${ids}-${group.key}`;
        const name = t(GROUP_NAMES[group.key]);
        const groupRequests = requestsOf(group.key);
        /* The group's count holds its requests too, so it matches its rows. */
        const requestTotal = group.key === 'needs_you' ? requests?.total ?? 0 : 0;
        return <section key={group.key} aria-label={name}>
          <GroupBar state={standingDot(group.key)} name={name} shown={group.rows.length + groupRequests.length} total={group.total + requestTotal}
            folded={folded} onToggle={() => folds.toggle(group.key)} controls={region} />
          <div id={region} role="list" hidden={folded}>
            {!folded && group.rows.map(entry => <Row key={entry.item.id} entry={entry} keys={keys} selecting={selecting} now={now} showReopen={showReopen}
              onOpen={() => onOpen(entry.item.id)} />)}
            {!folded && groupRequests.map(request => requests!.row(request, selecting))}
          </div>
        </section>;
      })}
    </div>
    <WorkItemBulkBar blockedTitles={keys.blockedTitles} ids={keys.selectedIds} onClear={keys.clearSelection} titleOf={keys.titleOf}
      todos={keys.selectedIds.length > 0 && keys.selectedIds.every(id => keys.itemTypeOf(id) === 'todo')} />
  </div>;
}

/* The menu's words for one value of a property. */
function valueLabel(t: Translate, pick: ChipValue, projectName: (id: string) => string | undefined): string {
  switch (pick.property) {
    case 'kind': return t('workKinds.' + pick.value);
    case 'step': return t('agents.' + pick.value);
    case 'project': return projectName(pick.value) ?? pick.value;
    case 'priority': return priorityLabel(t, pick.value) ?? t('selection.noPriority');
    case 'due': return t('filters.due.' + pick.value);
  }
}

function valueIcon(pick: ChipValue): ReactNode {
  if (pick.property === 'kind') return <Icon of={WORK_KIND_ICONS[pick.value]} size={12} />;
  if (pick.property === 'priority') return <PriorityMark priority={pick.value} />;
  if (pick.property === 'due') return <Icon of={DUE_ICONS[pick.value]} size={12} />;
  return undefined;
}

/* The pick a menu's string value names, back in its property's type. */
function pickOf(property: Exclude<FilterProperty, 'hasPr' | 'rules'>, value: string): ChipValue {
  switch (property) {
    case 'kind': return { property, value: value as WorkKind };
    case 'step': return { property, value: value as StepValue };
    case 'project': return { property, value };
    case 'priority': return { property, value: Number(value) as InboxWorkItem['priority'] };
    case 'due': return { property, value: value as DueWindow };
  }
}

/* The filter parts' properties, built from the chips and the pill's counts. */
function filterSet(t: Translate, inbox: FactoryInbox, tab: WorkItemsTab, now: number,
  projectName: (id: string) => string | undefined): FilterSet {
  const { chips, setChips } = inbox;
  const properties = FILTER_PROPERTIES.map((property): FilterPart => {
    const label = t('filters.' + property + '.label');
    if (property === 'hasPr' || property === 'rules') {
      return { id: property, label, icon: PROPERTY_ICONS[property], kind: 'flag', set: chips.some(chip => chip.property === property) };
    }
    const chip = chips.find(held => held.property === property);
    return {
      id: property, label, icon: PROPERTY_ICONS[property], kind: 'values',
      selected: chip && 'values' in chip ? chip.values.map(String) : [],
      options: valueCounts(inbox.entries, tab, chips, property, now).map(({ pick, count }) => ({
        value: String(pick.value), label: valueLabel(t, pick, projectName), icon: valueIcon(pick), count,
      })),
    };
  });
  return {
    properties,
    onToggleValue: (id, value) => setChips(toggleChipValue(chips, pickOf(id as Exclude<FilterProperty, 'hasPr' | 'rules'>, value))),
    onSetFlag: id => setChips(setFlagChip(chips, id as 'hasPr' | 'rules')),
    onRemove: id => setChips(removeChip(chips, id as FilterProperty)),
    onClear: () => setChips(clearChips()),
  };
}

export function WorkItemsList({ inbox, notice, projectName = () => undefined, requests, children }: {
  inbox: FactoryInbox; notice?: ReactNode; projectName?: (id: string) => string | undefined; requests?: RequestRows; children?: ReactNode;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const hold = useHoldHandlers(inbox, 'work-items');
  const menu = useFilterMenu();
  const sync = useInboxSync(inbox.releaseList);
  const tab = inbox.view.kind === 'list' ? inbox.view.tab : 'open';
  const { load, chips } = inbox;
  /* The coordinators' requests wait on the user, so Open and All list them and count them. */
  const itemCounts = pillCounts(inbox.entries);
  /* A read that left the dropped items out (followPart) can't count the
     Dropped and All pills, so they show no number until a read sends them. */
  const droppedLeftOut = load.snapshot?.left_out.includes('dropped') ?? false;
  const counts: Record<WorkItemsTab, number | undefined> = { ...itemCounts, open: itemCounts.open + (requests?.total ?? 0),
    all: droppedLeftOut ? undefined : itemCounts.all + (requests?.total ?? 0), ...(droppedLeftOut && { dropped: undefined }) };
  const tabRequests = tab === 'open' || tab === 'all' ? requests : undefined;
  const list = workItemsList(inbox.entries, tab, chips, now);
  /* What the list shows: the work items and the coordinators' requests the chips leave. */
  const shown = list.pillTotal - list.hidden + (tabRequests?.shown.length ?? 0);
  const filters = filterSet(t, inbox, tab, now, projectName);
  // "Clear filters" goes with the chips, so focus moves to the funnel first.
  const clear = () => {
    menu.focusFunnel();
    inbox.setChips(clearChips());
  };
  return <div className="factory-work-items flex w-full min-w-0 min-h-0 flex-1 flex-col" data-testid="factory-work-items" {...hold}>
    {notice}
    {load.failed && !load.snapshot
      ? <Alert variant="danger" role="alert"
        actions={<Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>}>{t('load.listError')}</Alert>
      : <Tabs value={tab} onValueChange={value => inbox.showTab(value as WorkItemsTab)} className="flex flex-col min-h-0 flex-1">
        <PillsRow label={t('workItems')} actions={<>{sync.button}<FilterMenu menu={menu} {...filters} /></>}>
          {WORK_ITEMS_TABS.map(key => <ViewPill key={key} value={key} count={counts[key]}>{t(TAB_KEYS[key])}</ViewPill>)}
        </PillsRow>
        {sync.summary}
        {chips.length > 0 && <FilterBar menu={menu} {...filters} />}
        <TabPanel bare value={tab} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {load.stale && <StaleBar size="list">{staleLine(t, load, i18n.language, LIST_STALE)}</StaleBar>}
          {shown === 0 && children}
          {/* The Dropped and All pills wait for the read with the dropped items, so they neither say "none" nor draw part of the list. */}
          <CollectionState loading={load.loading || (droppedLeftOut && (tab === 'dropped' || tab === 'all'))} total={itemCounts.all + (requests?.total ?? 0)} shown={shown} skeleton="group"
            onClear={chips.length > 0 ? clear : undefined} clearLabel={t('filters.clear')}
            noMatchTitle={chips.length > 0 ? t('filters.noMatch') : t('load.noneInTab', { tab: t(TAB_KEYS[tab]) })}
            empty={{ icon: Ico.list(20), title: t('load.empty'), description: t('load.emptyDescription') }}>
            <WorkItemGroups showReopen={tab === 'done'} key={tab + ':' + load.snapshot?.epoch} list={list} onOpen={inbox.showItem} now={now} stale={load.stale}
              requests={tabRequests} />
            {list.hidden > 0 && <p className="factory-work-hidden">
              {t('filters.hidden', { count: list.hidden })}
              <Button variant="link" className="factory-work-hidden__clear" onClick={clear}>
                {t('filters.clear')}<Icon of={X} size={12} />
              </Button>
            </p>}
          </CollectionState>
          {shown > 0 && children}
        </TabPanel>
      </Tabs>}
  </div>;
}
