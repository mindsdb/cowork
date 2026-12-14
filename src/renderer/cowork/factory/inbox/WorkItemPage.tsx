/*
 * A work item's page, opened from a row in the side bar or in Work items, in
 * Linear's layout. A title row names the work item, its ticket, its agent
 * count and its state once. Under it, the Overview, Activity and History view
 * pills, with the right panel's toggle at the row's end, and a stale load's
 * line, which every view shows. Overview's main column
 * shows the open asks first, then the agents under a group bar per state,
 * each with the findings it wrote, then Details, folded, with the fields the
 * panel doesn't show. Activity's main column shows the timeline, with the
 * work item's past events and comments (useWorkItemHistory). The right panel
 * holds Description, with a label over each block an agent added, Properties,
 * Steps, Time and cost, and, on Overview, Activity. P and D open Priority
 * and Due, showing the panel and the Properties card first when either is
 * hidden. Overview stays mounted on Activity, so an answer typed in an ask's
 * card survives the switch. History lists the work item's closed asks and
 * your answers, from every agent, newest first, as the agent page's History
 * tab does.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { PanelRight } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { AnswerHistoryList } from '../asks/AnswerHistory';
import type { FactoryAsk } from '../asks/types';
import { useAnswerHistory } from '../asks/useAnswerHistory';
import { agentTitle } from '../agents/agentsLabels';
import type { StartCatalog } from '../start/StartPicks';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import { PageHeader } from '../../components/collection';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Collapsible } from '../../components/ui/Collapsible';
import { Icon } from '../../components/ui/Icon';
import { copyText } from '../../lib/clipboard';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { usePageAction, useWorkItemActions } from '../keys/workItemActions';
import { useWorkItemChange } from '../asks/workItemChanges';
import { WorkItemDescription, type OpenLibraryTab } from '../library/LibraryPage';
import { PillsRow, StateDot, ViewPill, type DotState } from '../parts';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import type { EntryStanding, InboxAgent, InboxEntry } from './inboxModel';
import { duration, retainedLabel } from './inboxLabels';
import type { InboxLoad } from './useFactoryInbox';
import { WorkItemAgents, type OpenAgent, type OpenFinding } from './WorkItemAgents';
import { ActivityList, ActivityView, agentName } from './WorkItemActivity';
import { CostCard, PanelCard, StepsCard } from './WorkItemPanel';
import { WorkItemProperties, type PropertyRequest } from './WorkItemProperties';
import { WorkItemTitle } from './WorkItemTitle';
import { useNow } from './useNow';
import { useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';
import { useWorkItemHistory } from './useWorkItemHistory';
import {
  activityEntries, agentGroups, costSummary, creatorAgent, stepRows, ticketSource, versionAgent, workItemFindings, type ActivityFilter,
  type BlockLabel, type DescriptionChange,
} from './workItemView';
import { SafeCodeExternalLink } from '../../code/SafeCodeExternalLink';
import './work-item-page.css';

const LINK_FOCUS_CLASS = 'underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm';
const LINK_CLASS = 'text-accent ' + LINK_FOCUS_CLASS;
/* A value that copies itself: the row's own text, with no button frame,
   underlined on hover and focus as the links are, in the code font. */
const COPY_VALUE_CLASS = 'border-0 bg-transparent p-0 cursor-pointer text-start select-text font-mono text-[12px] text-ink-2 ' + LINK_FOCUS_CLASS;

/* How many of the newest Activity entries the panel's card shows. */
export const ACTIVITY_CARD_ENTRIES = 3;

/* The title row's state: the entry's standing, with its dot. */
const STANDING_DOTS: Readonly<Record<EntryStanding, DotState>> = {
  needs_you: 'needs_you', in_progress: 'working', idle: 'idle', todos: 'idle', done: 'done', dropped: 'stopped', combined: 'stopped',
};
const STANDING_WORDS: Readonly<Record<EntryStanding, string>> = {
  needs_you: 'groups.needsYou', in_progress: 'groups.inProgress', idle: 'groups.idle', todos: 'workItemPage.standing.todo',
  done: 'state.done', dropped: 'state.dropped', combined: 'state.combined',
};

export interface WorkItemPageProps {
  entry: InboxEntry | undefined;
  /* The Inbox's load, for a page opened before the Inbox has loaded, and the
     stream's state that the timeline's reads follow. */
  load?: Pick<InboxLoad, 'loading' | 'failed' | 'snapshot' | 'fileRead' | 'retry'> & Partial<Pick<InboxLoad, 'live' | 'workItemChanges'>>;
  /* Titles of other work items, for Combined from. */
  titleOf: (id: string) => string | undefined;
  projectName?: (id: string) => string | undefined;
  onOpenPage?: OpenLibraryTab;
  /* Opens an agent's page in this pane, or with `otherPane` in the other,
     on its Terminal with `terminal`. Absent: the agent opens in the active
     pane through the workspace's agent event. */
  onOpenAgent?: (sessionId: string, options: { terminal: boolean; otherPane: boolean }) => void;
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
  /* Cowork's composer catalog, which names an Anton agent's model, or
     undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* The open asks' cards, which lead Overview's main column and sit under
     the newest open ask in Activity. */
  asks?: ReactNode;
  /* A line both views show over their main column, such as a stale load's. */
  notice?: ReactNode;
  /* The rest of the cards the Inbox shows on Overview, under the asks. */
  children?: ReactNode;
  /* The work item's asks in this window, open and closed. History lists the
     ones that closed before the sidecar's page has them, and leaves out an
     ask that opened again. */
  windowAsks?: readonly FactoryAsk[];
  /* The model catalog that names a Start's pick in History. */
  modelMeta?: StartCatalog['modelMeta'];
}

const NO_ASKS: readonly FactoryAsk[] = [];
type View = 'overview' | 'activity' | 'history';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="grid grid-cols-[10rem_1fr] gap-3 py-1.5">
    <dt className="text-ink-3">{label}</dt>
    <dd className="m-0 min-w-0 break-words text-ink">{children}</dd>
  </div>;
}

/* A read that failed with nothing to show, and its Retry. */
function FailedRead({ text, retry }: { text: string; retry: () => void }) {
  const { t } = useTranslation('factoryInbox');
  return <p role="alert" className="factory-wi-empty factory-wi-failed">
    {text}<Button size="sm" variant="subtle" onClick={retry}>{t('load.retry')}</Button>
  </p>;
}

function Lines({ items }: { items: ReactNode[] }) {
  return <ul className="m-0 p-0 list-none grid gap-1">{items.map((item, index) => <li key={index}>{item}</li>)}</ul>;
}

/* A value that a click copies, followed by "Copied" or the failure, as a
   hand-off's start line Copy says it. Keyed by its value where it is used,
   so a new value drops the old line. */
function CopyValue({ value }: { value: string }) {
  const { t } = useTranslation('chat');
  const [status, setStatus] = useState<'' | 'copied' | 'copyFailed'>('');
  return <>
    <button type="button" className={COPY_VALUE_CLASS} title={t('turnActions.copy')}
      onClick={async () => setStatus(await copyText(value) ? 'copied' : 'copyFailed')}>{value}</button>
    {status && <span role="status" className="ms-2 text-ink-3">{t('turnActions.' + status)}</span>}
  </>;
}

/* Opens an agent as the page's row does: a Claude Code agent on its
   Terminal, a Codex engine agent on its chat with its receipt, any other
   on its page. */
function openAgentFrom(onOpenAgent: WorkItemPageProps['onOpenAgent']): OpenAgent {
  return (agent: InboxAgent, otherPane: boolean) => {
    const terminal = agent.harness === 'claude_code';
    if (onOpenAgent) {
      onOpenAgent(agent.session_id, { terminal, otherPane });
      return;
    }
    if (terminal) openFactoryAgentTerminal(agent.session_id);
    else openFactoryAgentPage(agent.harness === 'codex_engine' ? {
      harness: 'codex_engine', sessionId: agent.session_id, workItemId: agent.work_item_id,
      name: agent.name, flowAgent: agent.flow_agent,
    } : agent.session_id);
  };
}

export function WorkItemPage({ entry, load, ...rest }: WorkItemPageProps) {
  const { t } = useTranslation('factoryInbox');
  if (!entry) {
    const failed = load?.failed && !load.snapshot;
    const title = load?.loading ? t('load.loading') : failed ? t('workItemPage.loadError') : t('page.missing');
    return <div className="w-full">
      <PageHeader title={title} />
      {failed && <div className="px-8"><Alert variant="danger" role="alert"
        actions={<Button size="sm" variant="subtle" onClick={load.retry}>{t('load.retry')}</Button>}>{t('workItemPage.loadError')}</Alert></div>}
    </div>;
  }
  return <LoadedWorkItemPage entry={entry} load={load} {...rest} />;
}

/* The description card's labels: "Build, 12 min ago:" over each block an
   agent's version added, by that version's agent and its age, which reads
   in minutes, hours or days. It keeps the clock here, so the page doesn't
   render again each time the labels' ages move. */
function LabeledDescription({ changes, agents, ...props }: Parameters<typeof WorkItemDescription>[0] & {
  changes: readonly DescriptionChange[]; agents: readonly InboxAgent[];
}) {
  const { t } = useTranslation('factoryInbox');
  const now = useNow();
  const blockLabels = useMemo(() => {
    const byId = new Map(agents.map(agent => [agent.session_id, agent]));
    return changes.flatMap(({ version, blocks }): BlockLabel[] => {
      const label = t('workItemPage.description.addedBy', {
        agent: agentName(t, versionAgent(version, byId), version.actor_name ?? version.actor.name),
        time: t('workItemPage.activity.ago', { time: duration(t, version.created_at, now) }),
      });
      return blocks.map(line => ({ line, label }));
    });
  }, [changes, agents, t, now]);
  return <WorkItemDescription {...props} blockLabels={blockLabels} />;
}

function LoadedWorkItemPage({ entry, load, titleOf, projectName, onOpenPage, onOpenAgent, navigationActive, visible, connected, models, asks,
  notice, children, windowAsks = NO_ASKS, modelMeta }: WorkItemPageProps & { entry: InboxEntry }) {
  const { t } = useTranslation('factoryInbox');
  const lifecycle = useWorkItemActions();
  const [view, setView] = useState<View>('overview');
  const history = useAnswerHistory({ workItemId: entry.item.id }, windowAsks);
  const historyCount = history.status === 'ready' ? String(history.answers.length) + (history.more ? '+' : '') : undefined;
  /* Each History row names the agent that asked, as its row in Agents does,
     or by the ask's own agent name once the agent left the work item's list. */
  const historyAgent = (ask: FactoryAsk) => {
    const agent = entry.agents.find(candidate => candidate.session_id === ask.session_id);
    return agent ? agentTitle(t, agent) : ask.agent_name || undefined;
  };
  const [panel, setPanel] = useState(true);
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [request, setRequest] = useState<PropertyRequest | null>(null);
  const [filter, setFilter] = useState<ActivityFilter>('all');
  const { item } = entry;
  const snapshot = load?.snapshot;
  /* P and D work with the panel or the Properties card hidden: each shows
     both, then asks the card for its editor. */
  const edit = (action: PropertyRequest) => {
    setPanel(true);
    setPropertiesOpen(true);
    setRequest(action);
  };
  usePageAction('priority', item.id, navigationActive, () => edit('priority'));
  usePageAction('due', item.id, navigationActive, () => edit('due'));
  const pages = useWorkItemPages(item.project_id, item.id, load?.fileRead);
  const description = useDescriptionChanges(item.notes_page_id, load?.fileRead);
  const change = useWorkItemChange(load?.workItemChanges, item.id);
  const timeline = useWorkItemHistory(item.id, snapshot?.epoch, load?.live ?? false, change);
  const findings = useMemo(() => workItemFindings(entry, pages.value), [entry, pages.value]);
  const groups = useMemo(() => agentGroups(entry, snapshot?.open_asks ?? [], findings), [entry, snapshot?.open_asks, findings]);
  const costs = useMemo(() => snapshot?.session_costs ?? [], [snapshot?.session_costs]);
  const cost = useMemo(() => costSummary(entry.agents, costs), [entry.agents, costs]);
  const working = (agent: InboxAgent) => costs.find(row => row.session_id === agent.session_id)?.working_seconds ?? 0;
  const creator = useMemo(() => creatorAgent(item, snapshot?.sessions ?? []), [item, snapshot?.sessions]);
  const { events, sends } = timeline;
  const activity = useMemo(() => activityEntries(entry, findings, description.value, creator, { events, sends }),
    [entry, findings, description.value, creator, events, sends]);
  const openAgent = openAgentFrom(onOpenAgent);
  const openFinding: OpenFinding = (page, otherPane) =>
    onOpenPage?.({ id: page.page_id, title: page.title, projectId: page.project_id }, otherPane);
  const ticket = ticketSource(item)?.ref;
  const meta = <>
    <span className="factory-wi-title__meta">{[ticket, t('workItemPage.agentCount', { count: entry.agents.length })].filter(Boolean).join(' · ')}</span>
    <span className="factory-wi-title__state" data-standing={entry.standing}>
      <StateDot state={STANDING_DOTS[entry.standing]} />{retainedLabel(t, entry) ?? t(STANDING_WORDS[entry.standing])}
    </span>
  </>;
  const details: [string, ReactNode][] = [
    [t('fields.id'), <CopyValue key={item.id} value={item.id} />],
    [t('fields.sources'), item.sources.length > 0 && <Lines items={item.sources.map(source =>
      <SafeCodeExternalLink value={source.url} className={LINK_CLASS}>{source.ref}</SafeCodeExternalLink>)} />],
    [t('fields.repositories'), item.repositories.length > 0 && <Lines items={item.repositories.map(repo =>
      t('fields.repoFrom', { repo: repo.repo, branch: repo.base_branch }))} />],
    [t('fields.parts'), item.parts.length > 0 && <>
      <p className="m-0">{t('fields.partsDone', { done: item.parts.filter(part => part.state === 'done' || part.state === 'merged').length, total: item.parts.length })}</p>
      <Lines items={item.parts.map(part => [part.label, part.behavior, t('partStates.' + part.state), part.ticket_ref]
        .filter(Boolean).join(' · '))} />
    </>],
    [t('fields.openAsks'), entry.asks.length > 0 && String(entry.asks.length)],
    [t('fields.combinedFrom'), item.combined_from.length > 0 && <Lines items={item.combined_from.map(id => titleOf(id) ?? shortWorkItemId(id))} />],
  ];
  const panelLabel = t('workItemPage.panelToggle');
  return <article className="factory-wi" aria-label={item.title}>
    <BaseTabs.Root className="factory-wi__col" value={view} onValueChange={value => setView(value as View)}>
      <WorkItemTitle item={item} navigationActive={navigationActive} onSaved={load?.retry} meta={meta} />
      <PillsRow label={t('workItemPage.views')} actions={<button type="button" className="factory-wi-toggle"
        aria-pressed={panel} aria-label={panelLabel} title={panelLabel} onClick={() => setPanel(!panel)}>
        <Icon of={PanelRight} size={16} />
      </button>}>
        <ViewPill value="overview">{t('workItemPage.overview')}</ViewPill>
        <ViewPill value="activity">{t('workItemPage.activity.title')}</ViewPill>
        <ViewPill value="history" count={historyCount}>{t('history.tab', { ns: 'factory' })}</ViewPill>
      </PillsRow>
      {notice}
      <BaseTabs.Panel value="overview" keepMounted className="factory-wi__main select-text">
        {item.pending_close && <div><Button size="sm" onClick={() => lifecycle.inspect?.(item.id)}>{t(item.pending_close === 'merge' ? 'lifecycle.reviewChecks' : 'lifecycle.reviewCleanup')}</Button></div>}
        {asks}
        {children}
        {pages.failed && <FailedRead text={t('workItemPage.findingsFailed')} retry={pages.retry} />}
        <WorkItemAgents groups={groups} models={models} onOpenAgent={openAgent} onOpenFinding={openFinding} />
        <Collapsible title={<>{t('page.details')}<span className="ms-2 text-ink-4">{t('workItemPage.detailsSummary')}</span></>}>
          <dl className="m-0 text-sm">
            {details.filter(([, value]) => value !== null && value !== undefined && value !== false && value !== '')
              .map(([label, value]) => <Field key={label} label={label}>{value}</Field>)}
          </dl>
        </Collapsible>
      </BaseTabs.Panel>
      <BaseTabs.Panel value="activity" className="factory-wi__main select-text">
        {pages.failed && <FailedRead text={t('workItemPage.findingsFailed')} retry={pages.retry} />}
        {description.failed && <FailedRead text={t('workItemPage.descriptionFailed')} retry={description.retry} />}
        {timeline.failed && <FailedRead text={t('workItemPage.activityFailed')} retry={timeline.retry} />}
        <ActivityView entries={activity} filter={filter} onFilter={setFilter} models={models}
          onOpenFinding={openFinding} asks={asks} />
      </BaseTabs.Panel>
      <BaseTabs.Panel value="history" className="factory-wi__main select-text">
        <AnswerHistoryList history={history} title={t('history.titleWorkItem', { ns: 'factory' })} agentName={historyAgent}
          onOpenPage={onOpenPage} models={models && [...models]} modelMeta={modelMeta} />
      </BaseTabs.Panel>
    </BaseTabs.Root>
    {panel && <aside className="factory-wi__panel" aria-label={t('workItemPage.panel')}>
      {item.notes_page_id && <PanelCard title={t('workItemPage.cards.description')}>
        <LabeledDescription notesPageId={item.notes_page_id} fileRead={load?.fileRead} onOpenPage={onOpenPage}
          navigationActive={navigationActive} visible={visible} connected={connected} changes={description.value} agents={entry.agents} />
      </PanelCard>}
      <PanelCard title={t('workItemPage.cards.properties')} open={propertiesOpen} onOpenChange={setPropertiesOpen}>
        <WorkItemProperties item={item} projectName={projectName?.(item.project_id)} creator={creator}
          request={request} onRequestHandled={() => setRequest(null)} />
      </PanelCard>
      <PanelCard title={t('workItemPage.cards.steps')}><StepsCard rows={stepRows(entry)} /></PanelCard>
      <PanelCard title={t('workItemPage.cards.cost')}><CostCard summary={cost} workSeconds={working} /></PanelCard>
      {view === 'overview' && <PanelCard title={t('workItemPage.activity.title')} action={<button type="button" className="factory-wi-card__action"
        onClick={() => setView('activity')}>{t('workItemPage.activity.seeAll')}</button>}>
        <ActivityList entries={activity.slice(0, ACTIVITY_CARD_ENTRIES)} models={models} onOpenFinding={openFinding} />
      </PanelCard>}
    </aside>}
  </article>;
}
