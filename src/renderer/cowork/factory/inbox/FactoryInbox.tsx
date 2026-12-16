/*
 * The Inbox's main area: every work item, or one work item's page. A second
 * click on a row that is already open shows the same page again, since the
 * view holds one work item id, never a stack of copies. A work item's page
 * shows its first agent's proposal, its agents' questions, the prompts of
 * its Claude Code and Codex tabs, and the agents' requests to end. The list
 * shows the coordinator's questions, plans and requests to end, which belong
 * to no work item.
 */
import { useRef, type ReactNode } from 'react';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { isActionableCoordinatorAsk } from '../../../../shared/factory-notifications';
import Button from '../../components/ui/Button';
import { ANSWER_SOURCE_INBOX } from '../../../../shared/factory-contract';
import type { FactoryAgentInfo } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import { agentNameOf, agentNamesTogether } from '../agents/agentNames';
import { askAgentRow, askCardHeading } from '../asks/askHeading';
import { WorkItemChangeReceipts } from '../asks/CoordinatorChangeCard';
import { MemoryChangeCard } from '../asks/MemoryChangeCard';
import { RuleCard } from '../asks/RuleCard';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { askProjectionKey, coordinatorAskTarget, isAgentQuestion, isHookPlan, isHookQuestion, isPageQuestion, type FactoryAsk } from '../asks/types';
import type { StartCatalog } from '../start/StartPicks';
import { useLaunchOutcome } from '../start/HostedStartComposer';
import type { AnswerAsk } from '../start/ProposalStart';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { RestoreCard } from './RestoreCard';
import { reviewCountLabel } from './inboxLabels';
import { TodoPage } from './TodoPage';
import { WorkItemPage, type WorkItemPageProps } from './WorkItemPage';
import { WorkItemsList } from './WorkItemsList';
import type { FactoryInbox } from './useFactoryInbox';
import { InboxLoadLine, PAGE_STALE } from './InboxLoadState';
import { askWorkItemId, inWorkItemsTab, isOpenSlotChange, outsideEditBelongsTo, terminalPrompts } from './inboxModel';
import { useNow } from './useNow';
import { matchesChips, showsProjectQuestions } from './workItemFilters';

export { InboxSidebarSection } from './InboxSidebarSection';
export { useIgnoredEnvLines } from './EnvNotice';
export { useFactoryInbox } from './useFactoryInbox';

export { WorkItemOpenerProvider } from './workItemOpener';
export { InboxEntriesProvider, InboxSnapshotProvider } from './inboxSnapshot';

export function FactoryInboxMain({ inbox, projectName, storeKey, onStarted, models, modelMeta, onOpenMemories, onOpenPage, onOpenAgent, onBack, navigationActive, visible, connected }: StartCatalog & {
  inbox: FactoryInbox;
  storeKey?: string;
  onStarted?: (id: string, agent: FactoryAgentInfo) => void;
  onOpenMemories?: () => void;
  onOpenPage?: OpenLibraryTab;
  onOpenAgent?: WorkItemPageProps['onOpenAgent'];
  onBack?: WorkItemPageProps['onBack'];
  navigationActive?: boolean;
  visible?: boolean;
  connected?: boolean;
  projectName?: (id: string) => string | undefined;
}) {
  const { asks, load } = inbox;
  /* Every card here, on the list and on a work item's page, answers as the
     Inbox: Anton's answer route records an answer sent with this source as
     answered in the Inbox, and any other as answered in the agent's tab. */
  const answer: AnswerAsk = (askId, body, shownChecks, branch, worktree, codexCheckouts) =>
    inbox.answer(askId, body, shownChecks, branch, worktree, codexCheckouts, { source: ANSWER_SOURCE_INBOX });
  const rulesRef = useRef<HTMLDivElement>(null);
  const now = useNow();
  const { t } = useTranslation('factoryInbox');
  const onLaunchOutcome = useLaunchOutcome(agent => {
    if (agent.workItemId) onStarted?.(agent.workItemId, agent);
  });
  if (inbox.view.kind === 'list') {
    /* Only the coordinator can open an agent question, its own Claude Code
       question or plan, a request to end or a page question without a work
       item. With no row to carry it, each one open gets a line under its
       project, which opens the coordinator's Chat, where its card answers. */
    const byProject = new Map<string, FactoryAsk[]>();
    const tab = inbox.view.tab;
    const visible = inbox.entries.filter(entry => inWorkItemsTab(entry, tab) && matchesChips(entry, inbox.chips, now));
    /* Auto's kept Starts of this store's work items that the tab shows, once
       their asks close. An open ask is its row's alone: a click on the row
       opens the work item's page, whose card starts it by hand. */
    const epoch = load.snapshot?.epoch;
    const autoStarts = inbox.autoStarts && { ...inbox.autoStarts, kept: new Map([...inbox.autoStarts.kept].filter(([, { ask }]) =>
      ask.storeEpoch === epoch && !asks.some(row => row.ask_id === ask.ask_id && row.state === 'open') && visible.some(entry => entry.item.id === ask.work_item_id && entry.item.project_id === ask.project_id))) };
    const lifecycleAsks = (load.snapshot?.open_asks ?? []).filter(isActionableCoordinatorAsk);
    for (const ask of lifecycleAsks) byProject.set(ask.project_id, []);
    for (const ask of asks) {
      if (ask.state !== 'open' || ask.work_item_id !== null || !(isPageQuestion(ask) || (ask.session_id
        && (isAgentQuestion(ask) || isHookQuestion(ask) || isHookPlan(ask) || ask.kind === 'session_close' || ask.kind === 'kept_ask')))) continue;
      const group = byProject.get(ask.project_id);
      if (group) group.push(ask);
      else byProject.set(ask.project_id, [ask]);
    }
    const noticeAgent = (sessionId: string) => {
      const agent = load.snapshot?.sessions.find(row => row.session_id === sessionId);
      if (!agent) return undefined;
      const workItem = agent.work_item_id === null ? undefined
        : inbox.latest.find(entry => entry.item.id === agent.work_item_id && entry.item.project_id === agent.project_id);
      return { name: agent.name, flowAgent: agent.flow_agent, workItemTitle: workItem?.item.title ?? null,
        projectLabel: projectName?.(agent.project_id) ?? null, projectId: agent.project_id, state: agent.state,
        lineCode: agent.line_code };
    };
    const latestItem = (id: string, projectId: string) =>
      inbox.latest.find(entry => entry.item.id === id && entry.item.project_id === projectId)?.item;
    const askName = (ask: FactoryAsk) => askCardHeading(ask, load.snapshot?.sessions.find(agent => agent.session_id === ask.session_id),
      (key, options) => t(key, { ns: 'factory', ...options }));
    const projectAsk = (ask: FactoryAsk, name: ReactNode) => <li key={ask.ask_id}>
      <Button size="sm" variant="subtle" title={typeof name === 'string' ? name : ask.summary}
        onClick={() => inbox.showNotification(coordinatorAskTarget(ask, epoch))}><span>{name}</span></Button>
    </li>;
    return <WorkItemsList inbox={inbox} projectName={projectName} notice={storeKey !== undefined && <RestoreCard key={storeKey} noticeAgent={noticeAgent} />}>
      {storeKey !== undefined && <FactoryAskCards key={JSON.stringify([storeKey, load.snapshot?.epoch, tab, inbox.chips])} retainStarts autoStarts={autoStarts} onOpenWorkItem={inbox.showItem} asks={[]} onAnswer={answer}
        agentName={sessionId => {
          const agent = load.snapshot?.sessions.find(row => row.session_id === sessionId);
          return agent && agentTitle(t, agent);
        }}
        workItemTitle={(id, projectId) => latestItem(id, projectId)?.title} workItemMode={(id, projectId) => latestItem(id, projectId)?.mode}
        models={models} modelMeta={modelMeta} onOutcome={onLaunchOutcome}
        onOpenAgent={openFactoryAgentPage} onOpenTerminal={openFactoryAgentTerminal} />}
      {storeKey !== undefined && (tab === 'open' || tab === 'all') && Array.from(byProject)
        .filter(([projectId]) => showsProjectQuestions(inbox.chips, projectId)).map(([projectId, coordinatorAsks]) => {
        const title = projectName?.(projectId) ?? projectId;
        return <section key={projectId} aria-label={title} className="factory-project-asks">
          <h2>{title}</h2>
          <ul>
            {lifecycleAsks.filter(ask => ask.project_id === projectId).map(ask => projectAsk(ask,
              t(ask.kind === 'coordinator_replace' ? 'coordinator.replaceTitle' : 'coordinator.restartTitle', { ns: 'factory' })))}
            {coordinatorAsks.map(ask => projectAsk(ask, askName(ask)))}
          </ul>
        </section>;
      })}
    </WorkItemsList>;
  }
  const { id, notification: target, itemType } = inbox.view;
  /* The page reads the latest entry, held lists or not: a held row keeps its
     place, but the page it opens is current. */
  const entry = inbox.latest.find(candidate => candidate.item.id === id);
  if ((entry?.item.item_type ?? itemType) === 'todo') return <TodoPage key={id} entry={entry} load={load} projectName={projectName}
    onOpenPage={onOpenPage} onOpenAgent={onOpenAgent} onBack={onBack} navigationActive={navigationActive} visible={visible} connected={connected} />;
  // A card names a repository by as much of its key as tells it from the work item's other repositories.
  const repositoryKeys = entry?.item.repositories.flatMap(row => row.tier_key ? [row.tier_key] : []) ?? [];
  const review = entry ? reviewCountLabel(t, entry) : null;
  const agents = new Map(entry?.agents.map(agent => [agent.session_id, agent]));
  const prompts = entry ? terminalPrompts(asks, {
    projectId: entry.item.project_id, workItemId: id, epoch: inbox.load.snapshot?.epoch, agent: session => agents.get(session),
  }) : [];
  /* The cards name each agent by its kind, and tell two of one kind apart.
     Every open agent counts, so a name stays as it is while asks are answered. */
  const namedAgents = entry?.agents.filter(agent => agent.group !== 'ended' || asks.some(ask => ask.session_id === agent.session_id)) ?? [];
  const askingNames = agentNamesTogether(t, load.snapshot, namedAgents.map(agent => ({ sessionId: agent.session_id, name: agent.name })));
  const agentName = (sessionId: string) => {
    const index = namedAgents.findIndex(agent => agent.session_id === sessionId);
    return index === -1 ? undefined : askingNames[index];
  };
  /* An agent's request to end counts toward its work item as buildEntries
     counts it, and its card names the agent by its kind, from its row. */
  const closeRequests = asks.filter(ask => ask.kind === 'session_close'
    && askWorkItemId(ask, ask.session_id ? agents.get(ask.session_id) : undefined) === id);
  /* An agent's row, with the step it is at on this work item, so Review's
     plan at its Fix plan step reads as a fix plan. */
  const agentRow = (sessionId: string) => {
    const agent = agents.get(sessionId);
    return agent && askAgentRow(agent, entry);
  };
  /* The open asks' cards, which the page's right half draws on every view. */
  const askCards = <>
    {/* Undo for a change card's row on this work item, above its asks: the same Undo as the card's in the coordinator's panel. */}
    <WorkItemChangeReceipts cards={load.snapshot?.recent_change_cards ?? []} workItemId={id} />
    {storeKey !== undefined
      ? <WorkItemStartAsks storeKey={storeKey} workItemId={id} workItemTitle={entry?.item.title} workItemMode={entry?.item.mode} projectId={entry?.item.project_id} repositories={entry?.item.repositories} asks={asks} notification={target}
          answer={answer} prompts={prompts} agentName={agentName} closeRequests={closeRequests} agentRow={agentRow} onOpenPage={onOpenPage}
          models={models} modelMeta={modelMeta} onStarted={onStarted} workItem={entry?.item} live={load.live} />
      : prompts.length + closeRequests.length > 0 && <FactoryAskCards layout="rows" asks={[...prompts, ...closeRequests]} onAnswer={answer}
          workItemMode={() => entry?.item.mode} agentName={agentName} agentRow={agentRow} onOpenAgent={openFactoryAgentPage} onOpenTerminal={openFactoryAgentTerminal}
          onOpenPage={onOpenPage} />}
  </>;
  return <>
    {target?.kind === 'work-item' && target.changeLine && <p role="status" className="px-8 text-sm text-ink">{target.changeLine}</p>}
    <WorkItemPage key={id} entry={entry} load={load} projectName={projectName} modelMeta={modelMeta}
      windowAsks={asks.filter(ask => askWorkItemId(ask, ask.session_id ? agents.get(ask.session_id) : undefined) === id)}
      titleOf={other => inbox.latest.find(candidate => candidate.item.id === other)?.item.title}
      onOpenPage={onOpenPage} onOpenAgent={onOpenAgent} onBack={onBack} navigationActive={navigationActive} visible={visible} connected={connected} models={models}
      asks={askCards}
      notice={load.stale && <InboxLoadLine load={load} hasEntries staleKeys={PAGE_STALE} />}>
      {review && <button type="button" className="factory-rule-count"
        onClick={() => rulesRef.current?.querySelector<HTMLElement>('article')?.focus()}>{review}</button>}
      <div ref={rulesRef} className="grid gap-3 empty:hidden">
        {/* A rule card shows while it waits, and after a save while its Undo holds; History keeps the rest. */}
        {entry && asks.filter(ask => ask.kind === 'rule_proposal' && (ask.state === 'open' || ask.undoAvailable)
          && ask.project_id === entry.item.project_id
          && askWorkItemId(ask, ask.session_id ? agents.get(ask.session_id) : undefined) === id
          && ask.storeEpoch === load.snapshot?.epoch).map(ask =>
          <RuleCard key={JSON.stringify([ask.storeEpoch, askProjectionKey(ask)])} ask={ask} onAnswer={answer}
            onUndo={inbox.undoRuleSave} onOpenMemories={onOpenMemories}
            agentName={(ask.session_id && agentName(ask.session_id))
              || agentNameOf(t, load.snapshot?.sessions ?? [], { sessionId: ask.session_id, name: ask.agent_name ?? '', projectId: ask.project_id }) || undefined}
            agentEnded={Boolean(ask.session_id && agents.get(ask.session_id)?.group === 'ended')}
            repositoryKeys={repositoryKeys} />)}
        {entry?.hasOutsideEdit && asks.filter(isOpenSlotChange)
          .filter(ask => outsideEditBelongsTo(ask, entry.item) && ask.storeEpoch === load.snapshot?.epoch)
          .map(ask => <MemoryChangeCard key={JSON.stringify([ask.storeEpoch, askProjectionKey(ask)])}
            ask={ask} onAnswer={answer} refresh={load.retry} repositoryKeys={repositoryKeys} />)}
      </div>
    </WorkItemPage>
  </>;
}
