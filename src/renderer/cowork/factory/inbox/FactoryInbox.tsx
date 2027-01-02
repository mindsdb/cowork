/*
 * The Inbox's main area: every work item, or one work item's page. A second
 * click on a row that is already open shows the same page again, since the
 * view holds one work item id, never a stack of copies. A to-do opens on the
 * same page as any work item. The page shows its first agent's card, its
 * agents' questions, the prompts of its Claude Code and Codex tabs, and the
 * agents' requests to end. The list's Needs you group also holds a row for
 * each coordinator request, which belongs to no work item
 * (CoordinatorRequests).
 */
import { useRef } from 'react';
import { useFollowPart } from '../asks/useFactoryAsks';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { ANSWER_SOURCE_INBOX } from '../../../../shared/factory-contract';
import type { FactoryAgentInfo } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import { agentNameOf, agentNamesTogether } from '../agents/agentNames';
import { offersNoteResume } from '../resume/NoteResumeButton';
import { askAgentRow } from '../asks/askHeading';
import { WorkItemChangeReceipts } from '../asks/CoordinatorChangeCard';
import { AskCardsInFull } from '../asks/askCardsInFull';
import { KeptAskCard } from '../asks/KeptAskCard';
import { MemoryChangeCard } from '../asks/MemoryChangeCard';
import { RuleCard } from '../asks/RuleCard';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { askProjectionKey } from '../asks/types';
import type { StartCatalog } from '../start/StartPicks';
import { useLaunchOutcome } from '../start/HostedStartComposer';
import { showsStartRepositories } from '../start/HandoffRepositories';
import type { AnswerAsk } from '../start/ProposalStart';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { matchesNotificationOpening } from './NotificationAsk';
import { coordinatorRequestRows } from './CoordinatorRequests';
import { RestoreCard } from './RestoreCard';
import { reviewCountLabel } from './inboxLabels';
import { TodoSource } from './TodoSource';
import { WorkItemPage, type WorkItemPageProps } from './WorkItemPage';
import { WorkItemsList } from './WorkItemsList';
import type { FactoryInbox } from './useFactoryInbox';
import { InboxLoadLine, PAGE_STALE } from './InboxLoadState';
import { askWorkItemId, inWorkItemsTab, isOpenSlotChange, outsideEditBelongsTo, terminalPrompts } from './inboxModel';
import { useNow } from './useNow';
import { currentAgent } from './workItemControlView';
import { matchesChips } from './workItemFilters';

export { InboxReconnectingLine, InboxSidebarSection } from './InboxSidebarSection';
export { useIgnoredEnvLines } from './EnvNotice';
export { useFactoryInbox } from './useFactoryInbox';

export { WorkItemOpenerProvider } from './workItemOpener';
export { InboxEntriesProvider, InboxSnapshotProvider } from './inboxSnapshot';

export function FactoryInboxMain({ inbox, projectName, storeKey, onStarted, models, modelMeta, onOpenMemories, onOpenPage, onOpenAgent, onBack, navigationActive, visible, connected,
  workItemTab, onWorkItemTab }: StartCatalog & {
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
  /* The tab a work item's page opens on, from its step, and where the page reports the tab it shows. */
  workItemTab?: WorkItemPageProps['routeTab'];
  onWorkItemTab?: WorkItemPageProps['onTabChange'];
}) {
  const { asks, load } = inbox;
  /* Every card here, on the list and on a work item's page, answers as the
     Inbox: Anton's answer route records an answer sent with this source as
     answered in the Inbox, and any other as answered in the agent's tab. */
  const answer: AnswerAsk = (askId, body, shownChecks, branch, worktree, codexCheckouts, opened) =>
    inbox.answer(askId, body, shownChecks, branch, worktree, codexCheckouts, { ...opened, source: ANSWER_SOURCE_INBOX });
  const rulesRef = useRef<HTMLDivElement>(null);
  const now = useNow();
  const { t } = useTranslation('factoryInbox');
  const onLaunchOutcome = useLaunchOutcome(agent => {
    if (agent.workItemId) onStarted?.(agent.workItemId, agent);
  });
  /* A view the pane shows asks the store for the parts it draws, which the
     state leaves out unless asked (followPart). The Work items list asks for
     the dropped items on its Dropped and All pills. An item's page asks for
     the repositories, which its first agent's card shows, and for the dropped
     items, so a drop from another window or an agent keeps the page on its
     item: a lean read would leave it out, and the page would blank until it
     asked. The list asks for the repositories while a kept Start's card there
     shows them. A kept view that doesn't show asks for nothing (useFollowPart). */
  const { view } = inbox;
  const openAsk = (askId: string) => asks.find(row => row.ask_id === askId && row.state === 'open');
  const openKept = [...inbox.autoStarts?.kept.values() ?? []].flatMap(({ ask }) => openAsk(ask.ask_id) ?? []);
  useFollowPart(load.followPart, 'repositories', view.kind === 'item' || showsStartRepositories(openKept));
  useFollowPart(load.followPart, 'dropped', (view.kind === 'list' && (view.tab === 'dropped' || view.tab === 'all')) || view.kind === 'item');
  if (inbox.view.kind === 'list') {
    const tab = inbox.view.tab;
    const visible = inbox.entries.filter(entry => inWorkItemsTab(entry, tab) && matchesChips(entry, inbox.chips, now));
    /* Auto's kept Starts of this store's work items that the tab shows. One
       whose ask is still open shows once its launch was refused, as that open
       ask's own card, which holds the refusal and its Retry. Until then an
       open ask is its row's alone: a click on the row opens the work item's
       page, whose card starts it by hand. */
    const epoch = load.snapshot?.epoch;
    const autoStarts = inbox.autoStarts && { ...inbox.autoStarts, kept: new Map([...inbox.autoStarts.kept].filter(([, { ask, refusal, failed }]) =>
      ask.storeEpoch === epoch && (refusal || failed || !openAsk(ask.ask_id)) && visible.some(entry => entry.item.id === ask.work_item_id && entry.item.project_id === ask.project_id))) };
    const refusedAsks = [...autoStarts?.kept.values() ?? []].flatMap(({ ask }) => openAsk(ask.ask_id) ?? []);
    const noticeAgent = (sessionId: string) => {
      const agent = load.snapshot?.sessions.find(row => row.session_id === sessionId);
      if (!agent) return undefined;
      const workItem = agent.work_item_id === null ? undefined
        : inbox.latest.find(entry => entry.item.id === agent.work_item_id && entry.item.project_id === agent.project_id);
      return { name: agent.name, flowAgent: agent.flow_agent, workItemTitle: workItem?.item.title ?? null,
        projectLabel: projectName?.(agent.project_id) ?? null, projectId: agent.project_id,
        state: load.live ? agent.state : null, lineCode: agent.line_code, launchSeq: agent.launch_seq,
        canResume: offersNoteResume(agent) };
    };
    const latestItem = (id: string, projectId: string) =>
      inbox.latest.find(entry => entry.item.id === id && entry.item.project_id === projectId)?.item;
    const requests = storeKey !== undefined ? coordinatorRequestRows({ inbox, answer, projectName, onOpenPage }) : undefined;
    return <WorkItemsList inbox={inbox} projectName={projectName} requests={requests}
      notice={storeKey !== undefined && <RestoreCard key={storeKey} noticeAgent={noticeAgent} />}>
      {storeKey !== undefined && <FactoryAskCards key={JSON.stringify([storeKey, load.snapshot?.epoch, tab, inbox.chips])} retainStarts autoStarts={autoStarts} onOpenWorkItem={inbox.showItem} asks={refusedAsks} onAnswer={answer}
        agentName={sessionId => {
          const agent = load.snapshot?.sessions.find(row => row.session_id === sessionId);
          return agent && agentTitle(t, agent);
        }}
        workItemTitle={(id, projectId) => latestItem(id, projectId)?.title} workItemMode={(id, projectId) => latestItem(id, projectId)?.mode}
        models={models} modelMeta={modelMeta} onOutcome={onLaunchOutcome}
        onOpenAgent={openFactoryAgentPage} onOpenTerminal={openFactoryAgentTerminal} />}
    </WorkItemsList>;
  }
  const { id, notification: target, justAdded } = inbox.view;
  /* The page reads the latest entry, held lists or not: a held row keeps its
     place, but the page it opens is current. */
  const entry = inbox.latest.find(candidate => candidate.item.id === id);
  // A card names a repository by as much of its key as tells it from the work item's other repositories.
  const repositoryKeys = (entry?.item.repositories ?? []).flatMap(row => row.tier_key ? [row.tier_key] : []);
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
  /* The notification that opened the page, once the Inbox lists the open ask
     it names on this work item, so the stage row opens its answers on it. */
  const notifiedHere = target?.askId && entry && asks.some(ask => ask.state === 'open' && matchesNotificationOpening(ask, target)
    && ask.project_id === entry.item.project_id && (ask.work_item_id === id || ask.work_item_id === null)) ? target : undefined;
  /* The cards of the open cut-off requests, newest first, which a button on
     the stage row opens, less those of its sessions, whose own pages show
     them. Each names its agent where that isn't the row's own. */
  const rowAgent = entry && currentAgent(entry);
  const ofStages = entry?.cutOff.filter(cut => !entry.sessions.some(({ agent }) => agent.session_id === cut.session_id)) ?? [];
  const cutOffCards = ofStages.flatMap(cut => asks.find(ask => ask.state === 'open' && askProjectionKey(ask) === askProjectionKey(cut)) ?? [])
    .reverse().map(ask => <AskCardsInFull.Provider key={askProjectionKey(ask)} value={ask.session_id === rowAgent?.session_id ? ask : null}>
      <KeptAskCard ask={ask} layout="card" closedLine={null} onAnswer={answer} workItem={undefined}
        agent={ask.session_id ? agentName(ask.session_id) : undefined} />
    </AskCardsInFull.Provider>);
  /* The open asks' cards, which the page's stage row draws on every tab. */
  const askCards = <>
    {/* Undo for a change card's row on this work item, above its asks: the same Undo as the card's in the coordinator's panel. */}
    <WorkItemChangeReceipts cards={load.snapshot?.recent_change_cards ?? []} workItemId={id} />
    {storeKey !== undefined
      ? <WorkItemStartAsks storeKey={storeKey} workItemId={id} workItemTitle={entry?.item.title} workItemMode={entry?.item.mode} projectId={entry?.item.project_id} repositories={entry?.item.repositories} asks={asks} notification={target}
          answer={answer} prompts={prompts} agentName={agentName} closeRequests={closeRequests} agentRow={agentRow} onOpenPage={onOpenPage}
          models={models} modelMeta={modelMeta} onStarted={onStarted} workItem={entry?.item}
          replyAgents={entry?.agents} todoSource={entry?.item.item_type === 'todo' && <TodoSource item={entry.item} agents={load.snapshot?.sessions ?? []} onOpenPage={onOpenPage} onOpenAgent={onOpenAgent} />} live={load.live} agents={entry?.agents} />
      : prompts.length + closeRequests.length > 0 && <FactoryAskCards layout="rows" asks={[...prompts, ...closeRequests]} onAnswer={answer}
          workItemMode={() => entry?.item.mode} agentName={agentName} agentRow={agentRow} onOpenAgent={openFactoryAgentPage} onOpenTerminal={openFactoryAgentTerminal}
          onOpenPage={onOpenPage} />}
  </>;
  return <>
    {target?.kind === 'work-item' && target.changeLine && <p role="status" className="px-8 text-sm text-ink">{target.changeLine}</p>}
    <WorkItemPage key={id} entry={entry} load={load} justAdded={justAdded} projectName={projectName} modelMeta={modelMeta}
      titleOf={other => inbox.latest.find(candidate => candidate.item.id === other)?.item.title}
      onOpenPage={onOpenPage} onOpenAgent={onOpenAgent} onBack={onBack} navigationActive={navigationActive} visible={visible} connected={connected} models={models}
      asks={askCards} cutOffCards={cutOffCards} inbox={inbox} notification={notifiedHere} routeTab={workItemTab} onTabChange={onWorkItemTab}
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
