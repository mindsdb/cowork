/*
 * The Agents list, in Linear's layout at full width: the pills row with the
 * Open, Ended and All views and their counts, then Pause all, the filter
 * button and the display options at its right end. With a filter set, the
 * filter bar sits under it, and with Show cost on, the day's total. Under
 * them, the coordinators' group, then one group per work item that has an
 * agent in the view, in the side bar's order, then the agents with no work
 * item. A work item's bar shows its state dot, its title, which opens the
 * work item, where it stands in words ("Needs you"), and at its right end a
 * mark per step of its kind with its current step in words. Under it, its
 * agents are one-line rows in the order of its kind's steps, one row per step,
 * and a step that ran more than once lists its earlier attempts under its
 * row once the user opens them (workItemGroups). In All, an ended agent
 * keeps its step's place, and a finished work item is a group of its
 * own after the open ones. An open work item's bar ends in a "+" whose menu
 * starts the next step or runs the current one again (AddMenu); a finished
 * one's has none. Every bar folds, and a fold lasts until the list closes. A
 * group with no rows in the view shows no bar.
 *
 * Up and Down move the focus from one row to the next across the groups,
 * and Enter on a row's name opens the agent.
 *
 * The view reads the window's one snapshot, the InboxLoad that
 * useFactoryInbox builds from the ask stream (useFactoryAsks), and never
 * opens a stream of its own. Its filters and Show cost are the user's saved
 * view. For its Anton agents' artifact links, it reads the artifact list of
 * each project an Anton agent works in (useProjectArtifacts). Why an earlier
 * attempt was replaced comes from its work item's closed asks, which the
 * view reads once the user opens the attempts (useAnswerHistory). The load
 * of the machine, which the line under the title showed, is on the
 * coordinator's page now (LoadCard). A row's Delete records… that
 * fails after its confirm closed shows its failure above the groups, with
 * Try again, or with Dismiss when the sidecar couldn't find the agent.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ListTodo, Pause, SlidersHorizontal, SquareTerminal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { cn } from '../../lib/cn';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { CollectionState } from '../../components/collection';
import Ico from '../../components/Icons';
import { OverflowMenu } from '../../components/OverflowMenu';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Tabs } from '../../components/ui/Tabs';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import type { FactoryAsk } from '../asks/types';
import { useAnswerHistory } from '../asks/useAnswerHistory';
import { useFollowPart } from '../asks/useFactoryAsks';
import {
  AGENT_HARNESSES, isAgentHarness, namesDroppedItem, type InboxAgent, type InboxEntry, type SessionCost,
} from '../inbox/inboxModel';
import { hoursAndMinutes } from '../inbox/inboxLabels';
import { ProgressLine, showsProgress } from '../inbox/ProgressLine';
import { staleLine } from '../inbox/InboxLoadState';
import { movedEntries, type InboxLoad, type PendingMoveView } from '../inbox/useFactoryInbox';
import { useNow } from '../inbox/useNow';
import { GroupBar, PillsRow, standingDot, standingWordsKey, useGroupFolds, ViewPill, type GroupBarProps } from '../parts';
import { FilterBar } from '../parts/FilterBar';
import { anyFilterSet, FilterMenu, useFilterMenu, type FilterSet } from '../parts/FilterMenu';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { sharedTitles } from '../library/pages';
import { StaleBar } from '../StaleBar';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { useMindsHubAccess } from '../agent/MindsHubAccess';
import { agentArtifacts, useProjectArtifacts } from './agentArtifacts';
import { agentWork, type AgentWork } from '../inbox/stageState';
import { AgentRow, AttemptRow, changeCardCoordinators, CoordinatorRow, coordinatorsDot } from './AgentRow';
import {
  agentsList, AGENTS_VIEWS, costsBySession, isCoordinator, askBySession, totalsAreToday, viewCounts, viewShowsCoordinators,
  workItemGroups, workItemOptions, workItemTitles, type AgentsAttempt, type AgentsPreferences, type AgentsRow, type AgentsView,
  type WorkItemGroup,
} from './agentsModel';
import { attemptEnd, reasonsNeedMore } from './attemptReasons';
import { agentTitle, dollars, harnessLabel, workItemLabel } from './agentsLabels';
import { DeleteRecordsConfirm, deleteRecordsFailureLine, useRecordsDeletes, type RecordsDeletes } from './DeleteRecordsConfirm';
import { EndAgentConfirm } from './EndAgentConfirm';
import { AddMenu, useAgentStarts } from './AddMenu';
import { offersAdd } from './addMenuModel';
import { StopAllDialog } from './StopAllDialog';
import { useAgentsPreferences } from './useAgentsPreferences';
import './agents-list.css';

export interface FactoryAgentsViewProps {
  revealAgent?: WorkspaceRoute['revealAgent'];
  /* A visit from the Load card's harness line, which sets the Harness filter once. */
  harnessFilter?: WorkspaceRoute['harnessFilter'];
  /* The window's snapshot read, shared with the Inbox. */
  load: InboxLoad;
  /* The window's moves and Stops from a Close, Drop, Reopen or Undo the
     snapshot doesn't carry yet, so each work item's bar shows where it stands
     from the click, as the Inbox's lists do. */
  pendingMoves: PendingMoveView;
  /* The window's store, the key useFactoryInbox reads under: the saved view
     is read again when it changes. */
  storeKey: string;
  /* Cowork's service answers: the saved view loads and saves only then. */
  serverOnline: boolean;
  onOpenAgent?: (sessionId: string, terminalOnly?: boolean) => void;
  /* Shows a Library page, from an Anton row's "Wrote a page" line. */
  onOpenPage: OpenLibraryTab;
  /* Opens an artifact in Cowork's Artifacts view, from an Anton row's link. */
  onOpenArtifact: (artifact: ArtifactViewerArtifact) => void;
  /* Shows a work item's page, from its group's bar, or with an ask in view
     after the bar's "+" opened it; without it the bar's title is no link and
     the bar has no "+". */
  onOpenWorkItem?: (workItemId: string, askId?: string) => void;
  /* Shows the coordinator's page when its project is available. */
  onOpenCoordinator?: (sessionId: string) => void;
  /* Whether a coordinator's project can show its page. A row it refuses offers no Open. */
  canOpenCoordinator?: (projectId: string) => boolean;
  projectName?: (projectId: string) => string | undefined;
  /* Cowork's composer catalog, which names an Anton agent's model as the
     composer's picker does, or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
}

/* Health can report a disconnect before the next stream read. Keep the cached
   state and its timestamp, but the running Codex process has no watch now.
   The codes and the action mirror what cowork-server's SessionRow.watch_codes
   and SessionRow.watch_action_code (cowork/factory/session_state.py) give a
   hosted row at watch level `none`, so change them together. */
function disconnectedWatch(agent: InboxAgent): InboxAgent {
  if (agent.harness !== 'codex_tab' || agent.group === 'ended' || agent.group === 'stopped') return agent;
  return { ...agent, watch_level: 'none', watch_cause: null, watch_action_code: 'open_terminal',
    watch_codes: ['asks_in_terminal', 'chat_unavailable', 'cost_unavailable'] };
}

/* The day's total under the pills row, with the cost in the ink at weight
   500 as R9-Agents-Linear-v5 draws it. The cost goes in as a mark that no
   price contains, so each locale keeps its own word order around the cost. */
const COST_MARK = '\u0000';
export function todayTotal(t: (key: string, vars?: Record<string, unknown>) => string, cost: string, time: string): ReactNode {
  const parts = t('total.today', { cost: COST_MARK, time }).split(COST_MARK);
  if (parts.length !== 2) return t('total.today', { cost, time });
  return <>{parts[0]}<b>{cost}</b>{parts[1]}</>;
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

const NO_ASKS: readonly FactoryAsk[] = [];

/*
 * The list's filters, Work item and Harness, as the filter menu and the
 * filter bar take them. Each saves one value (the saved view's work_item_id
 * and harness), so checking a value picks it in place of the one checked,
 * and unchecking it clears the filter. A value's count is the agents it
 * holds under the other filter; the coordinator counts in neither.
 */
function agentsFilterSet(t: Translate, rows: readonly InboxAgent[], titles: Map<string, string>, loaded: boolean,
  picks: Pick<AgentsPreferences, 'work_item_id' | 'harness'>, change: (next: Partial<AgentsPreferences>) => void): FilterSet {
  const agents = rows.filter(row => !isCoordinator(row));
  const items = workItemOptions(rows, titles, picks.work_item_id);
  const shared = sharedTitles(items.map(option => option.title));
  const inHarness = agents.filter(row => picks.harness === null || row.harness === picks.harness);
  const inItem = agents.filter(row => picks.work_item_id === null || row.work_item_id === picks.work_item_id);
  return {
    properties: [
      { id: 'work_item_id', label: t('filters.workItem'), icon: ListTodo, kind: 'values',
        selected: picks.work_item_id === null ? [] : [picks.work_item_id],
        options: items.map(option => ({ value: option.id,
          label: workItemLabel(t, option, loaded, option.title !== null && shared.has(option.title)),
          count: inHarness.filter(row => row.work_item_id === option.id).length })) },
      { id: 'harness', label: t('filters.harness'), icon: SquareTerminal, kind: 'values',
        selected: picks.harness === null ? [] : [picks.harness],
        options: AGENT_HARNESSES.map(value => ({ value, label: harnessLabel(t, value),
          count: inItem.filter(row => row.harness === value).length })) },
    ],
    onToggleValue: (id, value) => {
      if (id === 'work_item_id') change({ work_item_id: picks.work_item_id === value ? null : value });
      else if (isAgentHarness(value)) change({ harness: picks.harness === value ? null : value });
    },
    onSetFlag: () => undefined,
    onRemove: id => change(id === 'work_item_id' ? { work_item_id: null } : { harness: null }),
    onClear: () => change({ work_item_id: null, harness: null }),
  };
}

/* A group's key for the folds: the coordinators', a work item's, or the
   one for the agents with no work item. */
const COORDINATOR_GROUP = 'coordinator';
function groupKey(group: WorkItemGroup): string {
  return group.workItemId === null ? 'none' : 'item:' + group.workItemId;
}

/* The step whose earlier attempts show, by its work item and its agent. */
function attemptsKey(row: AgentsRow): string {
  return row.agent.work_item_id + ':' + row.agent.flow_agent;
}

function holdsAgent(group: WorkItemGroup, sessionId: string | undefined): boolean {
  return sessionId !== undefined && group.rows.some(row => row.agent.session_id === sessionId
    || row.attempts.some(attempt => attempt.agent.session_id === sessionId));
}

const SKIPS_ROW_KEYS = 'input, textarea, select, [contenteditable="true"], [aria-haspopup], .factory-send-queue__text';

/* Up and Down move the focus to the row after or before the one that holds
   it, across the groups, onto that row's name. A control that uses the
   arrows itself, such as a text field, a menu's button or a queued
   message's words that scroll, keeps them, and a
   key pressed with a modifier keeps its own meaning. A key from a menu or a
   dialog comes from no row, so it moves nothing. */
function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  if ((event.key !== 'ArrowDown' && event.key !== 'ArrowUp') || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target;
  if (!(target instanceof HTMLElement) || target.closest(SKIPS_ROW_KEYS)) return;
  const from = target.closest<HTMLElement>('.factory-agents__row');
  if (!from) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('.factory-agents__row')];
  const next = rows[rows.indexOf(from) + (event.key === 'ArrowDown' ? 1 : -1)];
  if (!next) return;
  event.preventDefault();
  (next.querySelector<HTMLElement>('[data-item-activator]') ?? next).focus();
}

interface DeleteFailuresProps {
  deletes: RecordsDeletes;
  rows: readonly InboxAgent[];
  /* The agent whose Delete records… confirm is open, which shows its own
     agent's failure. */
  open: InboxAgent | null;
  onTryAgain: (agent: InboxAgent) => void;
}

/* Each delete that failed while its confirm was closed: its failure line,
   with Try again, which opens that agent's confirm again. The sidecar holds
   no agent it couldn't find, so its confirm would offer no delete, and that
   failure offers Dismiss instead. */
function DeleteFailures({ deletes, rows, open, onTryAgain }: DeleteFailuresProps) {
  const { t } = useTranslation('factoryAgents');
  return [...deletes.failures].map(([sessionId, reason]) => {
    const agent = rows.find(row => row.session_id === sessionId);
    if (!agent || open?.session_id === sessionId) return null;
    const action = reason === 'unknown_agent'
      ? <Button size="sm" variant="subtle" onClick={() => deletes.dismiss(sessionId)}>{t('deleteRecords.dismiss')}</Button>
      : <Button size="sm" variant="subtle" onClick={() => onTryAgain(agent)}>{t('deleteRecords.tryAgain')}</Button>;
    return <Alert key={sessionId} variant="danger" role="alert" actions={action}>
      {deleteRecordsFailureLine(t, reason, agentTitle(t, agent))}
    </Alert>;
  });
}

interface AgentsGroupProps extends Pick<GroupBarProps, 'state' | 'name' | 'shown' | 'total' | 'folded' | 'onToggle' | 'link' | 'status' | 'action'> {
  id: string;
  /* The list's name for a screen reader, where the bar's name alone doesn't say it. */
  label?: string;
  children: ReactNode;
}

/* A bar with no state dot keeps the dot's room, so its name lines up with
   the names of the bars around it (agents-list.css). */
function AgentsGroup({ id, label, children, ...bar }: AgentsGroupProps) {
  return <>
    <GroupBar {...bar} controls={id} />
    <div id={id} role="list" aria-label={label ?? bar.name} hidden={bar.folded}
      className={cn('factory-agents__list', !bar.state && 'factory-agents__list--no-dot')}>{!bar.folded && children}</div>
  </>;
}

interface AttemptRowsProps {
  workItemId: string;
  /* The step's earlier attempts, newest first. */
  attempts: readonly AgentsAttempt[];
  /* What an attempt's agent reads (agentWork). */
  workOf: (agent: InboxAgent) => AgentWork;
  stepTitle: string;
  listId: string;
  /* The work item's open asks, which the history lays over what it read. */
  openAsks: readonly FactoryAsk[];
  costs: ReadonlyMap<string, SessionCost>;
  showCost: boolean;
  now: number;
  revealId: string | undefined;
  focusRow: ((node: HTMLElement | null) => void) | undefined;
  onOpenAgent?: (id: string) => void;
}

/* A step's earlier attempts, shown once the user opens them. Why each was
   replaced comes from the work item's closed asks, read page by page until
   every attempt has its reason or the history ends. A read that fails says
   so under the attempts, with Try again. */
function AttemptRows({ workItemId, attempts, workOf, stepTitle, listId, openAsks, costs, showCost, now, revealId, focusRow, onOpenAgent }: AttemptRowsProps) {
  const { t } = useTranslation('factoryAgents');
  const history = useAnswerHistory({ workItemId }, openAsks);
  const ready = history.status === 'ready';
  const needsMore = ready && history.more && !history.loadingMore && !history.moreFailed
    && reasonsNeedMore(attempts.map(attempt => attempt.agent.session_id), history.answers);
  const { showMore } = history;
  useEffect(() => { if (needsMore) showMore(); }, [needsMore, showMore]);
  const failed = history.status === 'failed' || history.moreFailed;
  return <>
    {attempts.map(attempt => <AttemptRow key={attempt.agent.session_id} attempt={attempt} work={workOf(attempt.agent)} stepTitle={stepTitle} listId={listId}
      rowRef={attempt.agent.session_id === revealId ? focusRow : undefined}
      end={ready ? attemptEnd(attempt.agent.session_id, history.answers, !history.more) : null}
      cost={costs.get(attempt.agent.session_id)} showCost={showCost} now={now} onOpenAgent={onOpenAgent} />)}
    {failed && <div role="listitem" className="factory-agents__attempts-failed">
      <span role="alert">{t('attempts.loadFailed')}</span>
      <Button size="xs" onClick={history.status === 'failed' ? history.retry : showMore}>{t('load.retry')}</Button>
    </div>}
  </>;
}

export function FactoryAgentsView({
  load, pendingMoves, storeKey, serverOnline, onOpenAgent, onOpenPage, onOpenArtifact, onOpenWorkItem, onOpenCoordinator, canOpenCoordinator, projectName,
  revealAgent, harnessFilter, models,
}: FactoryAgentsViewProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const groupsId = useId();
  const now = useNow();
  const prefs = useAgentsPreferences(storeKey, serverOnline);
  const mindsHubAccess = useMindsHubAccess(storeKey);
  /* The list names each agent's work item, a dropped one too. */
  useFollowPart(load.followPart, 'dropped', namesDroppedItem(load.snapshot, load.snapshot?.sessions ?? []));
  const { work_item_id: workItem, harness, show_cost: showCost } = prefs.picks;
  /* With Show cost on, each settled request reads the snapshot again, so the
     costs rise as the agents work. */
  const followUsage = load.followUsage;
  useEffect(() => (showCost && followUsage ? followUsage() : undefined), [showCost, followUsage]);
  const [dismissed, setDismissed] = useState<typeof revealAgent>();
  const reveal = revealAgent !== dismissed ? revealAgent : undefined;
  /* A new search visit may pick the same ID. Focus once on that visit, after the modal closes
     and the row has mounted, even if its snapshot or saved filters arrived later. */
  const focusRow = useMemo(() => reveal && ((node: HTMLElement | null) => {
    if (!node) return;
    const frame = requestAnimationFrame(() => {
      const target = node.querySelector<HTMLElement>('[data-item-activator]') ?? node;
      target.focus();
    });
    return () => cancelAnimationFrame(frame);
  }), [reveal]);
  /* The Load card's harness line sets the Harness filter once per visit, as
     soon as the saved view can take a change. */
  const appliedHarness = useRef<typeof harnessFilter>(undefined);
  useEffect(() => {
    if (!harnessFilter || harnessFilter === appliedHarness.current || !prefs.ready) return;
    appliedHarness.current = harnessFilter;
    if (harness !== harnessFilter.harness) prefs.change({ harness: harnessFilter.harness });
  }, [harnessFilter, prefs, harness]);
  const [picked, setPicked] = useState<AgentsView>('open');
  const menu = useFilterMenu();
  const folds = useGroupFolds<string>();
  /* The steps whose earlier attempts show (attemptsKey). */
  const [openAttempts, setOpenAttempts] = useState<ReadonlySet<string>>(new Set());
  const [ending, setEnding] = useState<InboxAgent | null>(null);
  const [deleting, setDeleting] = useState<InboxAgent | null>(null);
  const [pausingAll, setPausingAll] = useState(false);
  const starts = useAgentStarts(load.live, onOpenWorkItem);
  /* The sidecar asks every stream to read the snapshot again after a delete.
     The list also reads it at once, so the row reads "records deleted"
     without waiting for the stream's coalesced read. The confirm can close
     while its delete runs, so a delete that answers late closes only its own
     agent's confirm, never another one opened since. */
  const deletes = useRecordsDeletes(sessionId => {
    setDeleting(open => (open?.session_id === sessionId ? null : open));
    load.retry();
  });
  const { snapshot } = load;
  /* A healthy server can answer before the stream has read the recovered
     watch level. Keep showing the disconnected coverage for that snapshot. */
  const [lastOffline, setLastOffline] = useState<InboxLoad['snapshot']>(null);
  const offlineSnapshot = !serverOnline || snapshot === lastOffline ? snapshot : null;
  if (lastOffline !== offlineSnapshot) setLastOffline(offlineSnapshot);
  const sessions = snapshot?.sessions ?? [];
  const rows = offlineSnapshot ? sessions.map(disconnectedWatch) : sessions;
  const list = agentsList(rows, { work_item_id: workItem, harness }, reveal?.id);
  const counts = viewCounts(list);
  const entries: InboxEntry[] = useMemo(() => (snapshot ? movedEntries(snapshot, pendingMoves, now) : []), [snapshot, pendingMoves, now]);
  const titles = workItemTitles(snapshot);
  const costs = costsBySession(snapshot?.session_costs ?? []);
  const asks = askBySession(snapshot?.open_asks ?? NO_ASKS);
  const artifacts = useProjectArtifacts(rows, serverOnline);
  const disableFilters = !serverOnline || !prefs.ready;
  const countsReady = !load.loading && !prefs.loading && snapshot !== null;
  const filters = agentsFilterSet(t, rows, titles, snapshot !== null, { work_item_id: workItem, harness },
    next => { if (!disableFilters) prefs.change(next); });
  /* A search visit to an ended agent shows Ended, as the folded group opened for it. */
  const revealed = reveal ? rows.find(row => row.session_id === reveal.id) : undefined;
  const view: AgentsView = revealed?.group === 'ended' ? 'ended' : revealed ? (picked === 'ended' ? 'open' : picked) : picked;

  const today = snapshot?.today;
  const total = showCost && today && totalsAreToday(today, now)
    ? [todayTotal(t, dollars(today.usd_priced), hoursAndMinutes(inbox, today.working_seconds)),
      today.unpriced_requests > 0 ? t('cost.unpriced', { count: today.unpriced_requests }) : null,
      today.agents_without_cost > 0 ? t('cost.noCost', { count: today.agents_without_cost }) : null]
    : null;

  const groups = workItemGroups(rows, entries, { work_item_id: workItem, harness }, view, reveal?.id);
  /* Each group's rows under no filter, for the count of a bar that shows one. */
  const unfiltered = new Map(workItemGroups(rows, entries, { work_item_id: null, harness: null }, view)
    .map(group => [groupKey(group), group.rows.length]));
  const shared = sharedTitles(groups.flatMap(group => group.entry?.item.title ?? []));

  function toggleAttempts(key: string) {
    setOpenAttempts(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function groupRows(group: WorkItemGroup, listId: string) {
    return group.rows.map(row => {
      const { agent, attempts } = row;
      const key = attemptsKey(row);
      /* A search visit to an earlier attempt opens its step's attempts. */
      const workOf = (of: InboxAgent) => agentWork(of, group.entry, snapshot?.open_asks ?? NO_ASKS);
      const attemptsOpen = openAttempts.has(key) || attempts.some(attempt => attempt.agent.session_id === reveal?.id);
      return [
        <AgentRow key={agent.session_id} rowRef={agent.session_id === reveal?.id ? focusRow : undefined} agent={agent} work={workOf(agent)}
          mindsHubAccess={mindsHubAccess.get(agent.session_id)} step={row.step} attempts={attempts} quiet={row.quiet} attemptsOpen={attemptsOpen}
          kept={row.kept} place={row.place} parent={row.parent} namesParent={row.namesParent}
          onToggleAttempts={() => { setDismissed(revealAgent); toggleAttempts(key); }} listId={listId}
          cost={costs.get(agent.session_id)} showCost={showCost} ask={asks.get(agent.session_id)} now={now} models={models}
          artifacts={agentArtifacts(artifacts, agent)} onEnd={setEnding} onDeleteRecords={setDeleting} onOpenAgent={onOpenAgent}
          onOpenWorkItem={onOpenWorkItem} onOpenPage={onOpenPage} onOpenArtifact={onOpenArtifact} />,
        attemptsOpen && group.workItemId !== null && attempts.length > 0 && <AttemptRows
          key={[agent.session_id, ...attempts.map(attempt => attempt.agent.session_id)].join(' ')}
          workItemId={group.workItemId} attempts={attempts} workOf={workOf} stepTitle={agentTitle(t, agent)} listId={listId}
          openAsks={group.entry?.asks ?? NO_ASKS} costs={costs} showCost={showCost} now={now} revealId={reveal?.id} focusRow={focusRow}
          onOpenAgent={onOpenAgent} />,
      ];
    });
  }

  /* A work item's bar: its state dot, its title as the link to its page,
     where it stands in words, and its step marks. A work item the snapshot
     doesn't list, and the agents with no work item, keep a count instead. */
  function groupBar(group: WorkItemGroup): Pick<AgentsGroupProps, 'state' | 'name' | 'link' | 'status' | 'label' | 'shown' | 'total' | 'action'> {
    const count = { shown: group.rows.length, total: unfiltered.get(groupKey(group)) ?? group.rows.length };
    if (group.workItemId === null) return { name: t('groups.none'), ...count };
    const title = group.entry?.item.title ?? null;
    const name = workItemLabel(t, { id: group.workItemId, title }, snapshot !== null, title !== null && shared.has(title));
    if (!group.entry) return { name, ...count };
    const { standing } = group.entry;
    const words = inbox(standingWordsKey(standing));
    const id = group.workItemId;
    /* The bar's right end says where the work item stands, as its side bar row does: a mark per step, then the
       current step in words. */
    const end = showsProgress(inbox, group.entry) ? <ProgressLine entry={group.entry} /> : undefined;
    const action = onOpenWorkItem && offersAdd(group.entry)
      ? <AddMenu entry={group.entry} title={name} epoch={snapshot?.epoch} starts={starts} />
      : undefined;
    return {
      name, ...count, state: standingDot(standing), status: { text: words, attention: standing === 'needs_you', end },
      label: t('groups.barLabel', { title: name, state: words }),
      link: onOpenWorkItem && { onOpen: () => onOpenWorkItem(id), label: t('groups.openWorkItem', { title: name }) },
      action,
    };
  }

  function pick(next: AgentsView) {
    setDismissed(revealAgent);
    setPicked(next);
  }

  const display = <OverflowMenu size="sm" icon={<Icon of={SlidersHorizontal} size={14} />}
    label={showCost ? t('display.labelCostOn') : t('display.label')} disabled={disableFilters}
    items={[{
      id: 'show-cost', keepOpen: true, label: t('filters.showCost'),
      icon: showCost ? <Icon of={Check} size={14} /> : <span aria-hidden className="inline-block size-3.5" />,
      aria: { role: 'menuitemcheckbox', 'aria-checked': showCost },
      onClick: () => prefs.change({ show_cost: !showCost }),
    }]} />;

  const coordinators = viewShowsCoordinators(view) ? list.coordinators : [];
  const changeWaits = changeCardCoordinators(sessions, snapshot?.open_asks ?? []);
  const coordinatorsFolded = folds.isFolded(COORDINATOR_GROUP);

  return <section aria-label={t('title')} className="factory-agents w-full min-w-0 overflow-y-auto pb-9">
    <Tabs value={view} onValueChange={value => pick(value as AgentsView)}>
      <PillsRow label={t('views.label')} actions={<>
        <Button size="sm" onClick={() => setPausingAll(true)}><Icon of={Pause} size={12} fill="currentColor" />{t('stopAll.action')}</Button>
        <FilterMenu menu={menu} disabled={disableFilters} {...filters} />
        {display}
      </>}>
        {/* The counts wait for the saved filters, as the rows do. */}
        {AGENTS_VIEWS.map(name => <ViewPill key={name} value={name} count={countsReady ? counts[name] : undefined}>
          {t('views.' + name)}
        </ViewPill>)}
      </PillsRow>
    </Tabs>
    {/* The saved filters show while they can't change, and take no press. */}
    {anyFilterSet(filters.properties) && <div className={cn(disableFilters && 'factory-agents__filters--off')} inert={disableFilters || undefined}>
      <FilterBar menu={menu} {...filters} />
    </div>}
    {total && <p className="factory-agents__total">{total.filter(Boolean).map((part, i) => <span key={i}>{i > 0 && ' · '}{part}</span>)}</p>}
    <div className="factory-agents__alerts">
      {prefs.error && <Alert variant="danger" role="alert"
        actions={serverOnline && <Button size="sm" variant="subtle" onClick={prefs.retry}>{t('load.retry')}</Button>}>
        {t('preferences.error')}
      </Alert>}
      <DeleteFailures deletes={deletes} rows={rows} open={deleting} onTryAgain={setDeleting} />
      {starts.notice && <Alert variant="danger" role="alert" actions={<>
        {starts.notice.retry && <Button size="sm" variant="subtle" onClick={starts.notice.retry}>{t('deleteRecords.tryAgain')}</Button>}
        <Button size="sm" variant="subtle" onClick={starts.dismiss}>{t('deleteRecords.dismiss')}</Button>
      </>}>{starts.notice.text}</Alert>}
      {starts.confirm}
      {load.stale && <div className="grid gap-1.5">
        <StaleBar>{staleLine(t, load, i18n.language)}</StaleBar>
        <p className="m-0 font-body text-[12px] text-ink-3">{t('load.staleRows')}</p>
      </div>}
      {load.failed && !load.snapshot && <Alert variant="danger" role="alert"
        actions={<Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>}>{t('load.error')}</Alert>}
    </div>
    {!(load.failed && !load.snapshot) && <div role="presentation" onKeyDown={moveBetweenRows}>
      {coordinators.length > 0 && <AgentsGroup id={`${groupsId}-coordinator`} state={coordinatorsDot(coordinators, changeWaits, snapshot?.open_asks)}
        name={t('groups.coordinator')} shown={coordinators.length} total={coordinators.length} folded={coordinatorsFolded}
        onToggle={() => folds.toggle(COORDINATOR_GROUP)}>
        {coordinators.map(agent => <CoordinatorRow key={agent.session_id} rowRef={agent.session_id === reveal?.id ? focusRow : undefined}
          agent={agent} asks={snapshot?.open_asks ?? NO_ASKS} changeWaits={changeWaits.has(agent.session_id)} mindsHubAccess={mindsHubAccess.get(agent.session_id)}
          projectName={projectName} now={now} models={models}
          onOpen={onOpenCoordinator && canOpenCoordinator?.(agent.project_id) !== false ? onOpenCoordinator : undefined}
          onOpenAgent={onOpenAgent} onEnd={setEnding} onDeleteRecords={setDeleting} />)}
      </AgentsGroup>}
      <CollectionState loading={load.loading || prefs.loading} total={list.total} shown={list.shown} skeleton="group"
        noMatchTitle={t('load.noMatch')} clearLabel={t('load.clearFilters')}
        onClear={disableFilters ? undefined : () => prefs.change({ work_item_id: null, harness: null })}
        empty={{ icon: Ico.robot(20), title: t('load.empty'), description: t('load.emptyDescription') }}>
        {counts[view] === 0 && <p className="factory-agents__none">{t('views.none.' + view)}</p>}
        {groups.map(group => {
          const key = groupKey(group);
          const listId = `${groupsId}-${key}`;
          return <AgentsGroup key={key} id={listId} {...groupBar(group)}
            folded={folds.isFolded(key) && !holdsAgent(group, reveal?.id)}
            onToggle={() => { setDismissed(revealAgent); folds.toggle(key); }}>
            {groupRows(group, listId)}
          </AgentsGroup>;
        })}
      </CollectionState>
    </div>}
    {pausingAll && <StopAllDialog onClose={() => setPausingAll(false)} />}
    {ending && <EndAgentConfirm key={ending.session_id} sessionId={ending.session_id} name={agentTitle(t, ending)}
      handle={ending.name} coordinator={isCoordinator(ending)} onClose={() => setEnding(null)} />}
    {/* Closing the confirm also forgets the failure it showed, so the list
        names only a failure that answered after the confirm closed. */}
    {deleting && <DeleteRecordsConfirm key={deleting.session_id} sessionId={deleting.session_id}
      name={agentTitle(t, deleting)} coordinator={isCoordinator(deleting)} deletes={deletes} onClose={() => {
        deletes.dismiss(deleting.session_id);
        setDeleting(null);
      }} />}
  </section>;
}
