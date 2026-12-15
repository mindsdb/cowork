/*
 * The Agents list, in Linear's layout at full width: the pills row with the
 * Open, Ended and All views and their counts, then Stop all, the filter
 * button and the display options at its right end. With a filter set, the
 * filter bar sits under it, and with Show cost on, the day's total. Under
 * them, the coordinators' group, then a group bar per state, each over its
 * agents as dense rows. Every bar folds, and a fold lasts until the list
 * closes. A group with no rows under the filters shows no bar.
 *
 * The view reads the window's one snapshot, the InboxLoad that
 * useFactoryInbox builds from the ask stream (useFactoryAsks), and never
 * opens a stream of its own. Its filters and Show cost are the user's saved
 * view. For its Anton agents' artifact links, it reads the artifact list of
 * each project an Anton agent works in (useProjectArtifacts). The load of
 * the machine, which the line under the title showed, is on the
 * coordinator's page now (LoadCard). A row's Delete records… that
 * fails after its confirm closed shows its failure above the groups, with
 * Try again, or with Dismiss when the sidecar couldn't find the agent.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Check, ListTodo, SlidersHorizontal, Square, SquareTerminal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { cn } from '../../lib/cn';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { CollectionState } from '../../components/collection';
import Ico from '../../components/Icons';
import { OverflowMenu } from '../../components/OverflowMenu';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { AGENT_HARNESSES, isAgentHarness, type AgentGroup, type InboxAgent, type SessionCost } from '../inbox/inboxModel';
import { hoursAndMinutes } from '../inbox/inboxLabels';
import { staleLine } from '../inbox/InboxLoadState';
import type { InboxLoad } from '../inbox/useFactoryInbox';
import { useNow } from '../inbox/useNow';
import { GroupBar, PillsRow, useGroupFolds, ViewPill, type DotState } from '../parts';
import { FilterBar } from '../parts/FilterBar';
import { anyFilterSet, FilterMenu, useFilterMenu, type FilterSet } from '../parts/FilterMenu';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { sharedTitles } from '../library/pages';
import { StaleBar } from '../StaleBar';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { useMindsHubAccess } from '../agent/MindsHubAccess';
import { agentArtifacts, useProjectArtifacts } from './agentArtifacts';
import { AgentRow, changeCardCoordinators, CoordinatorRow, coordinatorsDot, GROUP_DOTS } from './AgentRow';
import {
  agentsList, AGENTS_VIEWS, costsBySession, isCoordinator, openAsksBySession, totalsAreToday, viewCounts, viewShowsCoordinators,
  VIEW_GROUPS, workItemOptions, workItemTitles, type AgentsPreferences, type AgentsView,
} from './agentsModel';
import { agentTitle, dollars, harnessLabel, workItemLabel } from './agentsLabels';
import { DeleteRecordsConfirm, deleteRecordsFailureLine, useRecordsDeletes, type RecordsDeletes } from './DeleteRecordsConfirm';
import { EndAgentConfirm } from './EndAgentConfirm';
import { StopAllDialog } from './StopAllDialog';
import { useAgentsPreferences } from './useAgentsPreferences';
import './agents-list.css';

export interface FactoryAgentsViewProps {
  revealAgent?: WorkspaceRoute['revealAgent'];
  /* A visit from the Load card's harness line, which sets the Harness filter once. */
  harnessFilter?: WorkspaceRoute['harnessFilter'];
  /* The window's snapshot read, shared with the Inbox. */
  load: InboxLoad;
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

/* The coordinators' group's key beside the state groups, for the folds. */
type GroupKey = AgentGroup | 'coordinator';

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

interface AgentsGroupProps {
  id: string;
  state: DotState;
  name: string;
  shown: number;
  total: number;
  folded: boolean;
  onToggle: () => void;
  children: ReactNode;
}

function AgentsGroup({ id, state, name, shown, total, folded, onToggle, children }: AgentsGroupProps) {
  return <>
    <GroupBar state={state} name={name} shown={shown} total={total} folded={folded} onToggle={onToggle} controls={id} />
    <div id={id} role="list" aria-label={name} hidden={folded}>{!folded && children}</div>
  </>;
}

export function FactoryAgentsView({
  load, storeKey, serverOnline, onOpenAgent, onOpenPage, onOpenArtifact, onOpenCoordinator, canOpenCoordinator, projectName, revealAgent,
  harnessFilter, models,
}: FactoryAgentsViewProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const groupsId = useId();
  const now = useNow();
  const prefs = useAgentsPreferences(storeKey, serverOnline);
  const mindsHubAccess = useMindsHubAccess(storeKey);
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
  const folds = useGroupFolds<GroupKey>();
  const [ending, setEnding] = useState<InboxAgent | null>(null);
  const [deleting, setDeleting] = useState<InboxAgent | null>(null);
  const [stoppingAll, setStoppingAll] = useState(false);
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
  const everyone = agentsList(rows, { work_item_id: null, harness: null });
  const counts = viewCounts(list);
  const titles = workItemTitles(snapshot);
  const costs = costsBySession(snapshot?.session_costs ?? []);
  const asks = openAsksBySession(snapshot?.open_asks ?? []);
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
      today.unpriced_requests > 0 ? t('cost.unpriced', { count: today.unpriced_requests }) : null]
    : null;

  function row(agent: InboxAgent) {
    const title = agent.work_item_id ? titles.get(agent.work_item_id) ?? null : null;
    const cost: SessionCost | undefined = costs.get(agent.session_id);
    return <AgentRow key={agent.session_id} rowRef={agent.session_id === reveal?.id ? focusRow : undefined} agent={agent}
      mindsHubAccess={mindsHubAccess.get(agent.session_id)}
      workItemTitle={title} cost={cost} showCost={showCost} asks={asks.get(agent.session_id) ?? 0} now={now} models={models}
      artifacts={agentArtifacts(artifacts, agent)} onEnd={setEnding} onDeleteRecords={setDeleting} onOpenAgent={onOpenAgent}
      onOpenPage={onOpenPage} onOpenArtifact={onOpenArtifact} />;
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
  const coordinatorsFolded = folds.isFolded('coordinator');

  return <section aria-label={t('title')} className="factory-agents w-full min-w-0 overflow-y-auto pb-9">
    <BaseTabs.Root value={view} onValueChange={value => pick(value as AgentsView)}>
      <PillsRow label={t('views.label')} actions={<>
        <Button size="sm" onClick={() => setStoppingAll(true)}><Icon of={Square} size={12} />{t('stopAll.action')}</Button>
        <FilterMenu menu={menu} disabled={disableFilters} {...filters} />
        {display}
      </>}>
        {/* The counts wait for the saved filters, as the rows do. */}
        {AGENTS_VIEWS.map(name => <ViewPill key={name} value={name} count={countsReady ? counts[name] : undefined}>
          {t('views.' + name)}
        </ViewPill>)}
      </PillsRow>
    </BaseTabs.Root>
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
      {load.stale && <div className="grid gap-1.5">
        <StaleBar>{staleLine(t, load, i18n.language)}</StaleBar>
        <p className="m-0 font-body text-[12px] text-ink-3">{t('load.staleRows')}</p>
      </div>}
      {load.failed && !load.snapshot && <Alert variant="danger" role="alert"
        actions={<Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>}>{t('load.error')}</Alert>}
    </div>
    {!(load.failed && !load.snapshot) && <>
      {coordinators.length > 0 && <AgentsGroup id={`${groupsId}-coordinator`} state={coordinatorsDot(coordinators, changeWaits)}
        name={t('groups.coordinator')} shown={coordinators.length} total={coordinators.length} folded={coordinatorsFolded}
        onToggle={() => folds.toggle('coordinator')}>
        {coordinators.map(agent => <CoordinatorRow key={agent.session_id} rowRef={agent.session_id === reveal?.id ? focusRow : undefined}
          agent={agent} changeWaits={changeWaits.has(agent.session_id)} mindsHubAccess={mindsHubAccess.get(agent.session_id)}
          projectName={projectName} now={now} models={models}
          onOpen={onOpenCoordinator && canOpenCoordinator?.(agent.project_id) !== false ? onOpenCoordinator : undefined}
          onOpenAgent={onOpenAgent} />)}
      </AgentsGroup>}
      <CollectionState loading={load.loading || prefs.loading} total={list.total} shown={list.shown} skeleton="group"
        noMatchTitle={t('load.noMatch')} clearLabel={t('load.clearFilters')}
        onClear={disableFilters ? undefined : () => prefs.change({ work_item_id: null, harness: null })}
        empty={{ icon: Ico.robot(20), title: t('load.empty'), description: t('load.emptyDescription') }}>
        {counts[view] === 0 && <p className="factory-agents__none">{t('views.none.' + view)}</p>}
        {VIEW_GROUPS[view].map(group => list.groups[group].length > 0 && <AgentsGroup key={group} id={`${groupsId}-${group}`}
          state={GROUP_DOTS[group]} name={t('groups.' + group)} shown={list.groups[group].length} total={everyone.groups[group].length}
          folded={folds.isFolded(group) && !list.groups[group].some(agent => agent.session_id === reveal?.id)}
          onToggle={() => { setDismissed(revealAgent); folds.toggle(group); }}>
          {list.groups[group].map(row)}
        </AgentsGroup>)}
      </CollectionState>
    </>}
    {stoppingAll && <StopAllDialog onClose={() => setStoppingAll(false)} />}
    {ending && <EndAgentConfirm key={ending.session_id} sessionId={ending.session_id} name={agentTitle(t, ending)}
      handle={ending.name} onClose={() => setEnding(null)} />}
    {/* Closing the confirm also forgets the failure it showed, so the list
        names only a failure that answered after the confirm closed. */}
    {deleting && <DeleteRecordsConfirm key={deleting.session_id} sessionId={deleting.session_id}
      name={agentTitle(t, deleting)} deletes={deletes} onClose={() => {
        deletes.dismiss(deleting.session_id);
        setDeleting(null);
      }} />}
  </section>;
}
