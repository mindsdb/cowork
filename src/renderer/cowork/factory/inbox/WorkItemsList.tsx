/*
 * Every work item, in the main area: the Open, Done, Dropped or combined, and
 * All tabs, each with its count, in "Priority, then due" order. Clicking
 * Inbox in the side bar opens it on Open. `notice` shows above the tabs, as
 * the card after an unexpected close does.
 */
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { useWorkItemActions, WorkItemBulkBar } from '../keys/workItemActions';
import { WorkItemSelectAll, useWorkItemListKeys, type WorkItemListKeys } from './useWorkItemListKeys';
import { useTranslation } from '../../../lib/i18n';
import { CollectionState, StatusDot } from '../../components/collection';
import { Checkbox } from '../../components/ui/Checkbox';
import './WorkItemsList.css';
import { Tab, TabList, TabPanel, Tabs } from '../../components/ui/Tabs';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import Ico from '../../components/Icons';
import { matchesRulesFilter, workItemsTabs, WORK_ITEMS_TABS, type InboxEntry, type WorkItemsTab } from './inboxModel';
import { calendarDate, dueDayLabel, kindLabel, priorityLabel, stateLabel } from './inboxLabels';
import { staleLine, type StaleKeys } from './InboxLoadState';
import { StaleBar } from '../StaleBar';
import { ProgressLine } from './ProgressLine';
import { useNow } from './useNow';
import { useHoldHandlers, type FactoryInbox } from './useFactoryInbox';
import { PriorityMark } from './PriorityMark';

/* The amber dot of a row that waits on the user, named for screen readers. */
function WaitingDot() {
  const { t } = useTranslation('factoryInbox');
  return <StatusDot tone="warning"><span className="sr-only">{t('row.waitsOnYou')}</span></StatusDot>;
}

/* The list's own stale words, as W-Conn writes them. */
const LIST_STALE: StaleKeys = { asOf: 'load.listStaleAsOf', lastLoaded: 'load.listStale' };

const TAB_KEYS: Record<WorkItemsTab, string> = {
  open: 'tabs.open', done: 'tabs.done', dropped: 'tabs.dropped', all: 'tabs.all',
};

function Row({ entry, now, onOpen, keys, selecting, showReopen }: {
  entry: InboxEntry; now: number; onOpen: () => void; keys: WorkItemListKeys; selecting: boolean; showReopen: boolean;
}) {
  const { t, i18n } = useTranslation('factoryInbox');
  const { item } = entry;
  const { reopen } = useWorkItemActions();
  const priority = priorityLabel(t, item.priority) ?? t('selection.noPriority');
  const kind = kindLabel(t, entry);
  const selected = keys.isSelected(item.id);
  const canReopen = showReopen && item.item_type === 'work_item' && reopen;
  const state = stateLabel(t, entry, now, i18n.language);
  return <li className="factory-work-row" data-work-item-id={item.id} data-selected={selected || undefined} tabIndex={-1}
    onClickCapture={event => keys.onRowClick(event, item.id)}>
    {selecting && <Checkbox size="sm" checked={selected} onCheckedChange={() => keys.toggle(item.id)}
      aria-label={t('selection.row', { title: item.title })} />}
    <PriorityMark priority={item.priority} label={priority} />
    <div className="factory-work-title-group flex min-w-0 items-center gap-2">
      <button type="button" className="factory-work-title" aria-label={item.title} title={item.title} onClick={onOpen}>
        {entry.standing === 'needs_you' ? <WaitingDot /> : <span className="w-[7px] shrink-0" />}
        <span className="truncate">{item.title}</span>
      </button>
      {entry.ruleCount > 0 && <button type="button" className="factory-rule-count shrink-0" onClick={onOpen}>
        {t('rules.count', { count: entry.ruleCount })}
      </button>}
    </div>
    <span className="factory-work-kind" title={kind ?? undefined}>{kind}</span>
    {/* A row in To-dos has no agent at work yet: its progress reads "To-do", and its state the day it was added. */}
    <span className="factory-work-step">{canReopen
      ? <span className="inline-flex items-center gap-2"><Check aria-hidden size={13} className="text-success" />{state}</span>
      : entry.standing === 'todos' ? t('state.todo') : <ProgressLine entry={entry} />}</span>
    <span className="factory-work-due" data-today={item.due === calendarDate(now) || undefined}>
      {item.due && dueDayLabel(t, item.due, now, i18n.language)}
    </span>
    <span className="factory-work-state" data-running={entry.standing === 'in_progress' || undefined}>
      {canReopen
        ? <Button size="sm" onClick={() => reopen(item.id)}>{t('lifecycle.reopen')}</Button>
        : state}
    </span>
  </li>;
}

function WorkItemRows({ rows, onOpen, label, now, stale, showReopen }: {
  rows: InboxEntry[]; onOpen: (id: string) => void; label: string; now: number; stale: boolean; showReopen: boolean;
}) {
  const keys = useWorkItemListKeys(rows, onOpen);
  // The checkboxes and the "3 of 8 selected" line show only once a row is selected.
  const selecting = keys.selectedIds.length > 0;
  // The rows' keys bubble to this wrapper, which only catches them.
  return <div role="presentation" data-work-item-list=""
    onFocusCapture={keys.onFocusCapture} onBlurCapture={keys.onBlurCapture} onMouseDownCapture={keys.rememberAnchor} onKeyDown={keys.onKeyDown} className="flex min-w-0 flex-1 flex-col">
    <div className="factory-work-table" data-selecting={selecting || undefined}>
      {selecting && <div className="factory-work-select"><WorkItemSelectAll keys={keys} /></div>}
      {/* W-Conn dims the rows under the stale bar to 60%. The list takes focus only from code;
          Tab goes to each row's own controls, and J or K works from any of them. */}
      <ul className={`factory-work-rows${stale ? ' opacity-60' : ''}`} tabIndex={-1} data-work-item-list-focus="" aria-label={label}>
        {rows.map(entry => <Row key={entry.item.id} entry={entry} keys={keys} selecting={selecting} now={now} showReopen={showReopen}
          onOpen={() => onOpen(entry.item.id)} />)}
      </ul>
    </div>
    <WorkItemBulkBar ids={keys.selectedIds} onClear={keys.clearSelection} titleOf={keys.titleOf} />
  </div>;
}

export function WorkItemsList({ inbox, notice, children }: { inbox: FactoryInbox; notice?: ReactNode; children?: ReactNode }) {
  const { t, i18n } = useTranslation('factoryInbox');
  const now = useNow();
  const hold = useHoldHandlers(inbox, 'work-items');
  const tab = inbox.view.kind === 'list' ? inbox.view.tab : 'open';
  const tabs = workItemsTabs(inbox.entries);
  const { load } = inbox;
  const { rulesOnly, setRulesOnly } = inbox;
  const rows = rulesOnly ? tabs[tab].filter(matchesRulesFilter) : tabs[tab];
  return <div className="factory-work-items flex w-full min-w-0 min-h-0 flex-1 flex-col" data-testid="factory-work-items" {...hold}>
    <h1 className="factory-work-heading" tabIndex={-1} data-work-items-heading="">{t('workItems')}</h1>
    <div className="flex flex-col gap-3 min-h-0 flex-1">
      {notice}
      {load.failed && !load.snapshot
        ? <Alert variant="danger" role="alert"
          actions={<Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>}>{t('load.listError')}</Alert>
        : <Tabs value={tab} onValueChange={value => inbox.showTab(value as WorkItemsTab)} className="flex flex-col min-h-0 flex-1">
          <TabList className="factory-work-tabs" aria-label={t('workItems')}>
            {WORK_ITEMS_TABS.map(key => <Tab key={key} value={key}>
              {t(TAB_KEYS[key])} <span className="tabular-nums text-ink-4">{tabs[key].length}</span>
            </Tab>)}
          </TabList>
          <div><Button size="sm" variant={rulesOnly ? 'tinted' : 'subtle'} aria-pressed={rulesOnly}
            onClick={() => setRulesOnly(!rulesOnly)}>{t('rules.filter')}</Button></div>
          <TabPanel value={tab} className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pt-0">
            {load.stale && <StaleBar size="list">{staleLine(t, load, i18n.language, LIST_STALE)}</StaleBar>}
            {rows.length === 0 && children}
            <CollectionState loading={load.loading} total={tabs.all.length} shown={rows.length} skeleton="group"
              noMatchTitle={rulesOnly ? t('rules.none') : t('load.noneInTab', { tab: t(TAB_KEYS[tab]) })}
              empty={{ icon: Ico.list(20), title: t('load.empty'), description: t('load.emptyDescription') }}>
              <WorkItemRows showReopen={tab === 'done'} key={tab + ':' + load.snapshot?.epoch} rows={rows} onOpen={inbox.showItem} now={now} label={t(TAB_KEYS[tab])}
                stale={load.stale} />
            </CollectionState>
            {rows.length > 0 && children}
          </TabPanel>
        </Tabs>}
    </div>
  </div>;
}
