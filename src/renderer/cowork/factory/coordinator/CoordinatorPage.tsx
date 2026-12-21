/*
 * A project's coordinator as a page (R6-Coordinator-Load): the title row
 * with "Coordinator" and its state once, then its section pills and the right panel's toggle. While a stop of the
 * coordinator hasn't finished, Stop now or Force stop follows the state, and the stop's line shows whole on a row of its own under the title
 * row. While the coordinator waits on Claude Code's folder-trust prompt, that row names the folder as its Agents row does, with Answer
 * while the Project's trust question answers a folder it waits on, and Open Terminal. Chat is the coordinator's
 * chat (CoordinatorPanel). Terminal is the coordinator's own Terminal, which
 * the agent page keeps mounted once it showed, so this page is the one place
 * it draws: every open of the coordinator's agent lands here
 * (coordinatorRoute). Before a start, Terminal shows with one line that says
 * when it fills. The right panel holds the Load card and Properties.
 */
import { useState, type ComponentProps } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { Info } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { cn } from '../../lib/cn';
import Button from '../../components/ui/Button';
import { AgentMessages } from '../agent/AgentMessages';
import { FactoryAgentTab } from '../agent/FactoryAgentTab';
import { isWaitingChangeCard } from '../../../../shared/factory-notifications';
import { coordinatorOf } from '../agents/agentsModel';
import { agentTitle, harnessModel, lineTone, stateLine, STOP_LINES, stopLineAction, trustWaitFolder } from '../agents/agentsLabels';
import { terminalPromptText, trustAnswerLabel, trustWaitAnswer } from '../agents/terminalPromptText';
import { ClaudeTrustWaitQuestion } from '../projects/ClaudeTrustWait';
import type { AgentGroup, AgentHarness, InboxAgent } from '../inbox/inboxModel';
import { hoursAndMinutes } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { EffortChip, PillsRow, StateDot, ViewPill, type DotState } from '../parts';
import { agentDot, StopLineButton, TONE_INK } from '../agents/AgentRow';
import { useFactoryMemorySample } from '../useFactoryMemorySample';
import { StopNowResult, useStopRequests } from '../useStopNow';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { CoordinatorChat, type CoordinatorPanelProps } from './CoordinatorPanel';
import { useCoordinator } from './useCoordinator';
import Ico from '../../components/Icons';
import { NoteResumeButton, offersNoteResume } from '../resume/NoteResumeButton';
import { FoldCard, LoadCard } from './LoadCard';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import '../start/start-box.css';
import './coordinator-page.css';

type Section = NonNullable<WorkspaceRoute['section']>;
type AgentTabProps = ComponentProps<typeof FactoryAgentTab>;

/** The page for a route that names no project Cowork can run: the title row,
    and a line that points to the side bar's project switcher, never a blank pane. */
export function CoordinatorNoProject() {
  const { t } = useTranslation('factory');
  return <section className="factory-coordinator-page" aria-label={t('workspace.coordinator')}>
    <div className="factory-coordinator-page__main">
      <header className="factory-coordinator-page__title">
        <h1>{t('workspace.coordinator')}</h1>
      </header>
      <p role="status" className="factory-coordinator-page__empty">{t('coordinatorPage.pickProject')}</p>
    </div>
  </section>;
}

export interface CoordinatorPageProps extends Omit<CoordinatorPanelProps, 'projectName' | 'openedFor'> {
  /* The route this visit came from: a new open with a section picks its pill. */
  route: WorkspaceRoute;
  projectName?: string;
  /* The window's Inbox, whose asks store the chat reads (windowAsks). */
  inbox: AgentTabProps['inbox'] & Pick<FactoryInbox, 'windowAsks'>;
  /* The pane shows this page, and its keys reach it. */
  active: boolean;
  focused: boolean;
  /* Opens the Agents list with its Harness filter set. */
  onOpenHarness: (harness: AgentHarness) => void;
  onBack: () => void;
  onOutcome: AgentTabProps['onOutcome'];
}

export { coordinatorOf } from '../agents/agentsModel';

/* The header's state: the coordinator's group, its dot and its word. */
interface HeaderState {
  group: AgentGroup;
  dot: DotState;
  text: string;
}

/* A stop of the coordinator that hasn't finished, after the state's word:
   Stop now or Force stop where its Agents row offers one, and the answer to
   the request the button sent. Each is a part of the title row itself, so
   the row sizes them with its own (coordinator-page.css). The page shows
   this only while the coordinator's line is a stop's (STOP_LINES), and keys
   it by the coordinator's session, so another project's coordinator or a
   replacement starts with no request of its own. */
function CoordinatorStopAction({ coordinator }: { coordinator: InboxAgent }) {
  const { state, stopNow } = useStopRequests(coordinator.session_id);
  const action = stopLineAction(coordinator.action_code);
  return <>
    {action && <StopLineButton action={action} state={state} onStop={options => { void stopNow(options); }} />}
    <StopNowResult state={state} className="factory-coordinator-page__stop-result" hover />
  </>;
}

/* That stop's line, in the ink its Agents row gives it, on a row of its own
   under the title row: the title row has no room for what keeps a wrap-up,
   and the line says it whole, on as many lines as the pane needs. */
function CoordinatorStopLine({ coordinator, now }: { coordinator: InboxAgent; now: number }) {
  const { t: agents, i18n } = useTranslation('factoryAgents');
  const { t: inboxT } = useTranslation('factoryInbox');
  const line = stateLine(agents, inboxT, coordinator, now, i18n.language);
  return line ? <p className={cn('factory-coordinator-page__stop-line', TONE_INK[lineTone(coordinator.line_code)])}>{line}</p> : null;
}

/* The coordinator's line while it waits on Claude Code's folder-trust
   prompt and its spawn named the folder, on a row of its own under the title
   row, as its Agents row says it (terminalPromptText): Answer, while the
   Project's trust question answers a folder it waits on (trustWaitAnswer),
   and Open Terminal, which the Terminal pill doesn't need. */
function CoordinatorTrustWait({ coordinator, onAnswer, onOpenTerminal }: {
  coordinator: InboxAgent;
  onAnswer: () => void;
  onOpenTerminal: (() => void) | null;
}) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const answerFolder = trustWaitAnswer(coordinator);
  return <p role="status" className="factory-coordinator-page__prompt-line">
    <span className={TONE_INK[lineTone(coordinator.line_code)]}>{terminalPromptText(agents, coordinator)}</span>
    {answerFolder && <Button size="xs" aria-label={trustAnswerLabel(t, answerFolder, agentTitle(t, coordinator))}
      onClick={onAnswer}>{t('claudeTrust.row.answer')}</Button>}
    {onOpenTerminal && <Button size="xs" onClick={onOpenTerminal}>{t('asks.openTerminal')}</Button>}
  </p>;
}

export function CoordinatorPage({ route, projectId, projectName, inbox, active, focused, onOpenHarness, onBack, onOutcome,
  ...chat }: CoordinatorPageProps) {
  const { t } = useTranslation('factory');
  const { t: agents } = useTranslation('factoryAgents');
  const { t: inboxT } = useTranslation('factoryInbox');
  const now = useNow();
  const [picked, setPicked] = useState<Section>(route.section ?? 'chat');
  const [seen, setSeen] = useState(route);
  if (seen !== route) {
    setSeen(route);
    if (route.section) setPicked(route.section);
  }
  /* An open for a request: the Inbox's, which picks Chat, or a
     notification's that picks no other section. */
  const openedFor = route.section === 'chat' || (route.notification && !route.section) ? route : null;
  const [details, setDetails] = useState(true);
  const memory = useFactoryMemorySample(active && details)?.level ?? null;
  const rows = inbox.load.snapshot?.sessions ?? [];
  const view = useCoordinator(chat.storeKey, projectId);
  const owner = view.load.status === 'loaded' ? view.load.coordinator.coordinator : null;
  const coordinator = owner ? rows.find(row => row.session_id === owner.session_id && row.project_id === projectId)
    : view.load.status === 'loaded' ? coordinatorOf(rows.filter(row => row.group === 'ended'), projectId) : undefined;
  const hasTerminal = coordinator?.harness === 'claude_code' || coordinator?.harness === 'codex_tab';
  /* The project has no coordinator, and none that ended left a Terminal. */
  const terminalWaits = view.load.status === 'loaded' && !owner && !hasTerminal;
  const section: Section = (picked === 'terminal' && !hasTerminal && !terminalWaits) || (picked === 'messages' && !coordinator) ? 'chat' : picked;
  const project = projectName ?? projectId;
  /* A change card waits on the user without blocking the coordinator, so the
     sidecar's state for it reads on; the header reads Needs you meanwhile,
     after the coordinator ends too. */
  const changeWaits = inbox.load.snapshot?.open_asks.some(ask => ask.project_id === projectId && isWaitingChangeCard(ask)) ?? false;
  const header: HeaderState | null = changeWaits ? { group: 'needs_you', dot: 'needs_you', text: agents('groups.needs_you') }
    : coordinator && coordinator.group !== 'ended' ? {
      group: coordinator.group, dot: agentDot(coordinator),
      text: coordinator.state ? inboxT('agentStates.' + coordinator.state) : agents('groups.' + coordinator.group),
    } : null;
  /* The coordinator's note Resume shows on every pill, but on Chat only
     while its Restart card, which restarts it from its note, isn't there
     (CoordinatorPanel). */
  const restartCard = view.load.status === 'loaded' && owner !== null && view.load.coordinator.lifecycle?.kind === 'coordinator_restart';
  const stopUnderWay = coordinator && coordinator.line_code !== null && STOP_LINES.has(coordinator.line_code) ? coordinator : null;
  const trustWait = coordinator && trustWaitFolder(coordinator) !== null ? coordinator : null;
  /* The coordinator whose Project's trust question Answer opened, which
     stays open whatever the coordinator's line does meanwhile. */
  const [answering, setAnswering] = useState<{ projectId: string; sessionId: string } | null>(null);
  const noteResume = offersNoteResume(coordinator) && !(section === 'chat' && restartCard);
  const openFor = coordinator?.launched_at && coordinator.group !== 'ended' && coordinator.group !== 'stopped'
    ? hoursAndMinutes(inboxT, (now - Date.parse(coordinator.launched_at)) / 1000) : null;

  return <section className="factory-coordinator-page" aria-label={t('workspace.coordinator')}>
    <div className="factory-coordinator-page__main">
      <header className="factory-coordinator-page__title">
        <h1>{t('workspace.coordinator')}</h1>
        {/* The page's project, beside its title, so a Send's start reads as this project's. */}
        <span className="factory-coordinator-page__project" title={project}>{project}</span>
        {header && <span role="status" className="factory-coordinator-page__state" data-group={header.group}>
          <StateDot state={header.dot} />{header.text}
        </span>}
        {stopUnderWay && <CoordinatorStopAction key={stopUnderWay.session_id} coordinator={stopUnderWay} />}
        {noteResume && <NoteResumeButton agent={coordinator} name={t('workspace.coordinator')} variant="subtle" icon={Ico.refresh(12)} className="ml-auto flex-none" />}
      </header>
      {stopUnderWay && <CoordinatorStopLine coordinator={stopUnderWay} now={now} />}
      {trustWait && <CoordinatorTrustWait coordinator={trustWait}
        onAnswer={() => setAnswering({ projectId: trustWait.project_id, sessionId: trustWait.session_id })}
        onOpenTerminal={hasTerminal && section !== 'terminal' ? () => setPicked('terminal') : null} />}
      <BaseTabs.Root value={section} onValueChange={value => setPicked(value as Section)} className="factory-coordinator-page__tabs">
        <PillsRow label={t('coordinatorPage.views')} actions={<button type="button" className="factory-coordinator-page__toggle"
          aria-pressed={details} aria-label={t('coordinatorPage.details')} title={t('coordinatorPage.details')}
          onClick={() => setDetails(open => !open)}>
          <Info aria-hidden="true" size={15} />
        </button>}>
          <ViewPill value="chat">{t('agent.chat')}</ViewPill>
          {(hasTerminal || terminalWaits) && <ViewPill value="terminal">{t('agent.terminal')}</ViewPill>}
          {coordinator && <ViewPill value="messages" count={coordinator.unread_mail || undefined}>{t('agent.messages')}</ViewPill>}
        </PillsRow>
        <BaseTabs.Panel value="chat" keepMounted className="factory-coordinator-page__panel">
          <CoordinatorChat key={JSON.stringify([chat.storeKey, projectId])} view={view} windowAsks={inbox.windowAsks} projectId={projectId}
            projectName={project} {...chat} active={active && section === 'chat'} openedFor={openedFor} />
        </BaseTabs.Panel>
        {hasTerminal && coordinator && <BaseTabs.Panel value="terminal" keepMounted className="factory-coordinator-page__panel">
          <FactoryAgentTab terminalAlone sessionId={coordinator.session_id} section="terminal" navigation={route}
            notification={route.notification} active={active && section === 'terminal'} focused={focused && section === 'terminal'}
            inbox={inbox} models={chat.models} modelMeta={chat.modelMeta} onOpenPage={chat.onOpenPage} onBack={onBack} onOutcome={onOutcome} />
        </BaseTabs.Panel>}
        {terminalWaits && <BaseTabs.Panel value="terminal" className="factory-coordinator-page__panel">
          <p role="status" className="factory-coordinator-page__empty">{t('coordinator.terminalWaits')}</p>
        </BaseTabs.Panel>}
        {coordinator && <BaseTabs.Panel value="messages" className="factory-coordinator-page__panel factory-mail-panel">
          <AgentMessages key={JSON.stringify([chat.storeKey, projectId, inbox.load.snapshot?.epoch, coordinator.session_id])}
            sessionId={coordinator.session_id} name={agentTitle(t, coordinator)} agent={coordinator}
            active={active && section === 'messages'} openConversation={() => setPicked('chat')} />
        </BaseTabs.Panel>}
      </BaseTabs.Root>
    </div>
    {details && <aside className="factory-coordinator-page__details" aria-label={t('coordinatorPage.details')}>
      <LoadCard rows={rows} memory={memory} onOpenHarness={onOpenHarness} />
      {coordinator && <FoldCard title={t('coordinatorPage.properties.title')}>
        <dl className="factory-properties">
          <dt>{t('coordinatorPage.properties.project')}</dt><dd title={project}>{project}</dd>
          <dt>{t('coordinatorPage.properties.harness')}</dt><dd className="factory-properties__wraps">{harnessModel(agents, coordinator, chat.models)}</dd>
          {coordinator.harness !== 'anton' && coordinator.pick?.effort && <>
            <dt>{t('coordinatorPage.properties.effort')}</dt><dd><EffortChip harness={coordinator.harness} level={coordinator.pick.effort} /></dd>
          </>}
          {openFor && <><dt>{t('coordinatorPage.properties.openFor')}</dt><dd>{openFor}</dd></>}
        </dl>
      </FoldCard>}
    </aside>}
    {answering && <ClaudeTrustWaitQuestion projectId={answering.projectId} sessionId={answering.sessionId} agentName={t('workspace.coordinator')}
      onClose={() => setAnswering(null)} />}
  </section>;
}
