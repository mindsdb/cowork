/*
 * The Agents list: every Factory agent on this Mac, the coordinators pinned
 * on top, the rest grouped by state with Ended folded, filtered by work item
 * and harness, with Show cost and Stop all. The view reads the window's one
 * snapshot, the InboxLoad that useFactoryInbox builds from the ask stream
 * (useFactoryAsks), and never opens a stream of its own. Its filters and Show
 * cost are the user's saved view, and its header names this Mac's memory
 * pressure from desktop main's reading. The filters, Show cost and Stop all,
 * which opens its dialog, sit on the title's line, and each group is a flat
 * list of rows with a divider under each. A row's
 * Delete records… that fails after its confirm closed shows its failure above
 * the list, with Try again, or with Dismiss when the sidecar couldn't find the
 * agent.
 */
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { CollectionState, PageHeader } from '../../components/collection';
import Ico from '../../components/Icons';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import Switch from '../../components/ui/Switch';
import type { MemoryLevel } from '../../../../shared/factory-contract';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { AGENT_GROUPS, type AgentGroup, type InboxAgent, type SessionCost } from '../inbox/inboxModel';
import { hoursAndMinutes } from '../inbox/inboxLabels';
import { sharedTitles } from '../library/pages';
import { staleLine } from '../inbox/InboxLoadState';
import type { InboxLoad } from '../inbox/useFactoryInbox';
import { useNow } from '../inbox/useNow';
import { StaleBar } from '../StaleBar';
import { useFactoryMemorySample } from '../useFactoryMemorySample';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { useMindsHubAccess } from '../agent/MindsHubAccess';
import { AgentRow, CoordinatorRow, opensTerminal } from './AgentRow';
import {
  AGENT_HARNESSES, agentsList, costsBySession, countActiveAgents, isAgentHarness, totalsAreToday, workItemOptions,
  workItemTitles,
} from './agentsModel';
import { agentTitle, dollars, harnessLabel, workItemLabel } from './agentsLabels';
import { DeleteRecordsConfirm, deleteRecordsFailureLine, useRecordsDeletes, type RecordsDeletes } from './DeleteRecordsConfirm';
import { EndAgentConfirm } from './EndAgentConfirm';
import { StopAllDialog } from './StopAllDialog';
import { useAgentsPreferences } from './useAgentsPreferences';

export interface FactoryAgentsViewProps {
  revealAgent?: WorkspaceRoute['revealAgent'];
  /* The window's snapshot read, shared with the Inbox. */
  load: InboxLoad;
  /* The window's store, the key useFactoryInbox reads under: the saved view
     is read again when it changes. */
  storeKey: string;
  /* Cowork's service answers: the saved view loads and saves only then. */
  serverOnline: boolean;
  onOpenAgent?: (sessionId: string, terminalOnly?: boolean) => void;
  /* Opens the coordinator's panel when its project is available. */
  onOpenCoordinator?: (sessionId: string) => void;
  /* Whether a coordinator's project can open its panel. A row it refuses offers no Open. */
  canOpenCoordinator?: (projectId: string) => boolean;
  projectName?: (projectId: string) => string | undefined;
  /* Cowork's composer catalog, which names an Anton agent's model as the
     composer's picker does, or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
}

const ALL = '__all__';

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

/* The day's total in the line under the title, with the cost in white at
   weight 500 as D-Cost draws it. The cost goes in as a mark that no price
   contains, so each locale keeps its own word order around the cost. */
const COST_MARK = '\u0000';
export function todayTotal(t: (key: string, vars?: Record<string, unknown>) => string, cost: string, time: string): ReactNode {
  const parts = t('header.today', { cost: COST_MARK, time }).split(COST_MARK);
  if (parts.length !== 2) return t('header.today', { cost, time });
  return <>{parts[0]}<span className="font-medium text-ink">{cost}</span>{parts[1]}</>;
}

/* Preflight is off, so each divider sets its own style and zeroes the other
   sides. */
const FLAT_ROWS = 'grid min-w-0 grid-cols-1 [&>*]:border-x-0 [&>*]:border-t-0 [&>*]:border-b [&>*]:border-solid [&>*]:border-line';

interface GroupProps {
  group: AgentGroup;
  rows: InboxAgent[];
  open: boolean;
  /* Only Ended folds. */
  onToggle?: () => void;
  row: (agent: InboxAgent) => React.ReactNode;
}

function AgentsGroup({ group, rows, open, onToggle, row }: GroupProps) {
  const { t } = useTranslation('factoryAgents');
  const label = t('groups.' + group);
  const heading = <>
    {onToggle && <span aria-hidden className="inline-flex">{open ? Ico.chevDown(12) : Ico.chevRight(12)}</span>}
    <span>{label}</span>
    <span className="tabular-nums text-ink-4">{rows.length}</span>
  </>;
  return <div className="grid gap-1">
    <h2 className="m-0 px-1 font-body text-xs font-semibold text-ink-3">
      {onToggle
        ? <button type="button" aria-expanded={open} onClick={onToggle}
          className="inline-flex items-center gap-1.5 border-0 bg-transparent p-0 [font:inherit] [color:inherit] cursor-pointer">
          {heading}
        </button>
        : <span className="inline-flex items-center gap-1.5">{heading}</span>}
    </h2>
    {open && <section aria-label={label} className={FLAT_ROWS}>{rows.map(row)}</section>}
  </div>;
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

export function FactoryAgentsView({ load, storeKey, serverOnline, onOpenAgent, onOpenCoordinator, canOpenCoordinator, projectName, revealAgent, models }: FactoryAgentsViewProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const now = useNow();
  const memory: MemoryLevel | null = useFactoryMemorySample()?.level ?? null;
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
  const [expanded, setExpanded] = useState(false);
  const endedOpen = expanded || Boolean(reveal);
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
  const titles = workItemTitles(snapshot);
  const costs = costsBySession(snapshot?.session_costs ?? []);
  const disableFilters = !serverOnline || !prefs.ready;

  const header: ReactNode[] = [t('header.active', { count: countActiveAgents(rows) })];
  if (memory) header.push(t('header.memoryPressure', { level: t('memoryPressure.' + memory) }));
  const today = snapshot?.today;
  if (showCost && today && totalsAreToday(today, now)) {
    header.push(todayTotal(t, dollars(today.usd_priced), hoursAndMinutes(inbox, today.working_seconds)));
    if (today.unpriced_requests > 0) header.push(t('cost.unpriced', { count: today.unpriced_requests }));
  }

  const itemOptions = workItemOptions(rows, titles, workItem);
  const shared = sharedTitles(itemOptions.map(option => option.title));
  const workItems = [{ value: ALL, label: t('filters.allWorkItems') },
    ...itemOptions.map(option => ({
      value: option.id, label: workItemLabel(t, option, snapshot !== null, option.title !== null && shared.has(option.title)),
    }))];
  const harnesses = [{ value: ALL, label: t('filters.allHarnesses') },
    ...AGENT_HARNESSES.map(value => ({ value, label: harnessLabel(t, value) }))];

  /* One shown row with Open Terminal makes every row keep room for it, so
     the columns line up across the groups. */
  const terminalColumn = AGENT_GROUPS.some(group => (group !== 'ended' || endedOpen)
    && list.groups[group].some(opensTerminal));

  function row(agent: InboxAgent) {
    const title = agent.work_item_id ? titles.get(agent.work_item_id) ?? null : null;
    const cost: SessionCost | undefined = costs.get(agent.session_id);
    return <AgentRow key={agent.session_id} mindsHubAccess={mindsHubAccess.get(agent.session_id)} rowRef={agent.session_id === reveal?.id ? focusRow : undefined} agent={agent} workItemTitle={title}
      cost={cost} showCost={showCost} terminalColumn={terminalColumn} now={now} models={models} onEnd={setEnding} onDeleteRecords={setDeleting}
      onOpenAgent={onOpenAgent} />;
  }

  function changeFilter(next: Parameters<typeof prefs.change>[0]) {
    setDismissed(revealAgent);
    prefs.change(next);
  }

  return <section aria-label={t('title')} className="w-full min-w-0 max-w-6xl mx-auto pb-9 overflow-y-auto">
    <PageHeader title={t('title')}
      actions={<div className="flex flex-wrap items-center gap-2.5">
        <Select ariaLabel={t('filters.workItem')} size="sm" width="auto" disabled={disableFilters} value={workItem ?? ALL}
          options={workItems} onValueChange={value => changeFilter({ work_item_id: value === ALL ? null : value })} />
        <Select ariaLabel={t('filters.harness')} size="sm" width="auto" disabled={disableFilters} value={harness ?? ALL}
          options={harnesses} onValueChange={value => changeFilter({ harness: isAgentHarness(value) ? value : null })} />
        <span className="inline-flex items-center gap-2 font-body text-sm text-ink-2">
          <span aria-hidden>{t('filters.showCost')}</span>
          <Switch size="sm" checked={showCost} disabled={disableFilters} aria-label={t('filters.showCost')}
            onCheckedChange={checked => prefs.change({ show_cost: checked })} />
        </span>
        <Button size="sm" onClick={() => setStoppingAll(true)}>{t('stopAll.action')}</Button>
      </div>} />
    {/* The line under the title runs the page's width under the title's
        line, so the filters never squeeze it. Its -18px top margin takes back
        18 of PageHeader's 24px bottom padding (pb-6), leaving 6px under the
        title and filters' row; its type matches PageHeader's subtitle. */}
    {snapshot && <p className="m-0 -mt-[18px] mb-6 px-8 text-[13.5px] leading-[1.5] text-ink-3">
      {header.map((part, i) => <Fragment key={i}>{i > 0 && ' · '}{part}</Fragment>)}</p>}
    <div className="px-8 grid gap-4">
      {prefs.error && <Alert variant="danger" role="alert"
        actions={serverOnline && <Button size="sm" variant="subtle" onClick={prefs.retry}>{t('load.retry')}</Button>}>
        {t('preferences.error')}
      </Alert>}
      <DeleteFailures deletes={deletes} rows={rows} open={deleting} onTryAgain={setDeleting} />
      {load.stale && <div className="grid gap-1.5">
        <StaleBar>{staleLine(t, load, i18n.language)}</StaleBar>
        <p className="m-0 font-body text-[12px] text-ink-3">{t('load.staleRows')}</p>
      </div>}
      {load.failed && !load.snapshot
        ? <Alert variant="danger" role="alert"
          actions={<Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>}>{t('load.error')}</Alert>
        : <>
          {list.coordinators.length > 0 && <section aria-label={t('coordinator.region')} className="grid min-w-0 grid-cols-1 gap-2">
            {list.coordinators.map(agent => <CoordinatorRow key={agent.session_id} mindsHubAccess={mindsHubAccess.get(agent.session_id)} rowRef={agent.session_id === reveal?.id ? focusRow : undefined} agent={agent} projectName={projectName}
              now={now} models={models} onOpen={onOpenCoordinator && canOpenCoordinator?.(agent.project_id) !== false ? onOpenCoordinator : undefined}
              onOpenAgent={onOpenAgent} />)}
          </section>}
          <CollectionState loading={load.loading || prefs.loading} total={list.total} shown={list.shown} skeleton="group"
            noMatchTitle={t('load.noMatch')} clearLabel={t('load.clearFilters')}
            onClear={disableFilters ? undefined : () => prefs.change({ work_item_id: null, harness: null })}
            empty={{ icon: Ico.robot(20), title: t('load.empty'), description: t('load.emptyDescription') }}>
            {AGENT_GROUPS.map(group => list.groups[group].length > 0 && <AgentsGroup key={group} group={group}
              rows={list.groups[group]} row={row} open={group !== 'ended' || endedOpen}
              onToggle={group === 'ended' ? () => { setDismissed(revealAgent); setExpanded(!endedOpen); } : undefined} />)}
          </CollectionState>
        </>}
    </div>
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
