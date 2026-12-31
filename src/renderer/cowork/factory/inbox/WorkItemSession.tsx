/*
 * The session window of a work item's page: the one session the work item
 * runs now, its current agent's, under one info line. The page shows it on
 * its Terminal and Chat tabs at full width and on Overview's left half, and
 * passes the view each place shows.
 *
 * The info line names the harness, the model, the effort and the agent's
 * folder with its branch, as plain text. A Claude Code agent's line is the
 * agent page's own (HostedAgentLine), with its model and effort as the
 * control that saves a pick (AgentPicks), the version and the info button. The
 * line stays over both views, so the Chat's composer shows no second control.
 *
 * Under it is one box, the window, whose content the view picks:
 * - Terminal: the agent's terminal, exactly as the harness draws it, with
 *   nothing of Cowork's inside it or over it. The Cowork parts a terminal
 *   needs sit under the box: the send queue, and, only while they apply, a
 *   Codex tab's trust step, the line that says where a Claude Code agent's
 *   picks or its restart stand (PicksNote), a plan's go that Cowork didn't
 *   type, a Codex picker's start line and a writer's folder check. A stopped
 *   agent's terminal ends where it stopped, and words sent meanwhile wait in
 *   the queue until it resumes.
 * - Chat: the same session as a chat (HostedAgentChat), its items in runs by
 *   step, with the agent's composer at its foot.
 * An agent with no terminal, an engine agent (Codex · MindsHub) or an Anton
 * agent, shows its chat in the box in both views.
 *
 * The window keeps both contents mounted once shown, so a switch between
 * the views draws neither again: the terminal stays mounted while it showed
 * last within the kept limit (useKeptTerminal), and the chat always. The
 * page keeps one window per page and moves it by layout, so the terminal
 * survives the page's own tab switches too. With no agent yet, the window
 * renders nothing, and the page shows its Start card.
 */
import { useEffect, useMemo, type JSX } from 'react';
import type { EngineAgentInfo, HostedAgentInfo } from '../../../../shared/factory-launch';
import { writesCode } from '../../../../shared/factory-worktree';
import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch, homeDir } from '../../../platform/host';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { agentTitle, pickLine } from '../agents/agentsLabels';
import { terminalPromptText, trustWaitAnswer } from '../agents/terminalPromptText';
import { AgentTerminal } from '../agent/AgentTerminal';
import { AntonAgentChat } from '../agent/AntonAgentChat';
import { agentFolderLine, openFactoryAgentPage, openFactoryAgentTerminal, restartingLine } from '../agent/agentPage';
import { EngineAgentChat, EngineAgentRecordsDeleted } from '../agent/EngineAgentChat';
import { HostedAgentChat } from '../agent/HostedAgentChat';
import { HostedAgentComposer } from '../agent/HostedAgentComposer';
import { ChatSelection } from '../subSessions/ChatSelection';
import { HostedAgentLine, TrustStep } from '../agent/HostedAgentTerminal';
import { useKeptTerminal } from '../agent/keptTerminals';
import { agentExit } from '../agent/agentExit';
import { PicksNote } from '../agent/PicksNote';
import { lineShowsPicks, useRunningPicks, type RunningPicks } from '../agent/useRunningPicks';
import { tookHeldGo } from '../agent/sessionEvents';
import { showSession, useHostedAgent } from '../agent/useHostedAgent';
import { StartingTerminal, TerminalStatus } from '../agent/TerminalStatus';
import { missingTerminalOutput } from '../agent/terminalState';
import type { TerminalKeyboard } from '../agent/terminalKeyboard';
import { useRelaunch } from '../agent/useRelaunch';
import { useSessionEvents } from '../agent/useSessionEvents';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { SendQueueList } from '../queue/SendQueueList';
import { StartLine } from '../start/StartLine';
import type { StartCatalog } from '../start/StartPicks';
import { ReclaimWorktree, useWorktreeAuthority } from '../start/WorktreeCheck';
import { stoppedStartAgain, type InboxAgent, type InboxEntry } from './inboxModel';
import { agentChip, agentChipKey, type AgentChipState } from './agentControl';
import { agentPlace, agentWork } from './stageState';
import type { FactoryInbox } from './useFactoryInbox';
import type { WorkItemPageProps } from './WorkItemPage';
import './work-item-session.css';

export type SessionView = 'terminal' | 'chat';

/* What an engine agent's chat reads of the Inbox: its asks, and the answer that sends one. */
export type SessionInbox = Pick<FactoryInbox, 'asks' | 'answer' | 'latest'> & Partial<Pick<FactoryInbox, 'showItem'>>;

export interface WorkItemSessionProps {
  /* The work item, whose branch the info line names. */
  item: InboxEntry['item'];
  /* The one session that runs: currentAgent(entry). */
  agent: InboxAgent | undefined;
  /* Which content the window shows. An agent with no terminal shows its chat in both. */
  view: SessionView;
  /* The Start in this window covers the gap before the first registry read. */
  launching?: boolean;
  /* The stage above the window offers Resume for this agent. */
  canResume?: boolean;
  /* The declared stops the person approved, by step (answeredSkillStops). */
  approvedStops?: ReadonlyMap<string, string | null>;
  /* The page shows the window on a visible tab. */
  active: boolean;
  /* The page's pane holds the user's focus, so the terminal sizes the agent's
     process and answers Cmd+F. In a split, the other pane's view of the same
     agent does that. True when absent. */
  focused?: boolean;
  /* The page's, whose Terminal pill gives the terminal the keyboard. */
  keyboard?: TerminalKeyboard;
  load: WorkItemPageProps['load'];
  models: readonly ModelPickerSource[] | undefined;
  modelMeta?: StartCatalog['modelMeta'];
  onOpenPage?: OpenLibraryTab;
  /* The Inbox, for an engine agent's questions and approvals in its chat;
     without it, they show only where the page shows them. */
  inbox?: SessionInbox;
  /* Shows the page's view of the window, for a chat note's Open Terminal.
     Absent: the note opens the agent's own page on its Terminal. */
  onViewChange?: (view: SessionView) => void;
  /* Takes the end of a hosted agent's chat transcript, above its composer,
     where the stage row's asked card sits while the Chat tab shows
     (StageAnswer). */
  chatEnd?: (node: HTMLDivElement | null) => void;
}

export function WorkItemSession(props: WorkItemSessionProps): JSX.Element | null {
  const { agent } = props;
  if (!agent) return null;
  /* A new agent is a new session: nothing of the last one's window stays. */
  return <SessionWindow key={agent.session_id} {...props} agent={agent} />;
}

/* "Claude · MindsHub · Opus 5.5 · High · ~/.cowork/worktrees/add-retry
   (feat/add-retry)": the row's harness, model and effort (pickLine), then
   the folder the registry names, or the branch alone while it names none,
   as for an engine agent, whose folder the sidecar keeps. A Claude Code
   agent in the registry, or one that takes a pick for its next resume with no
   tab there (`resumable`), shows the agent page's own line. */
function SessionInfoLine({ agent, title, hosted, resumable, picks, branch, models, catalog, modelMeta }: {
  catalog: StartCatalog['models']; modelMeta: StartCatalog['modelMeta']; title: string; resumable: boolean; picks: RunningPicks;
  agent: InboxAgent; hosted: HostedAgentInfo | null; branch: string | null; models: readonly ModelPickerSource[] | undefined;
}) {
  const { t } = useTranslation('factoryAgents');
  if (agent.harness === 'claude_code' && (hosted ? hosted.harness !== 'codex_tab' : resumable)) return <HostedAgentLine agent={hosted} agentName={title} flowAgent={agent.flow_agent}
    branch={branch} row={agent} picks={picks} models={catalog} modelMeta={modelMeta} />;
  const writer = writesCode(agent.flow_agent);
  const folder = hosted ? agentFolderLine(hosted, homeDir, writer ? branch : null) : writer ? branch : null;
  const line = [pickLine(t, agent, models), folder].filter(Boolean).join(' · ');
  return <p className="factory-agent__line">
    <span className="factory-agent__line-text" title={line}>{line}</span>
  </p>;
}

function SessionWindow({ item, agent, view, launching, canResume = false, active, focused = true, keyboard, load, models, modelMeta, onOpenPage, inbox, onViewChange, chatEnd, approvedStops }: WorkItemSessionProps & { agent: InboxAgent }) {
  const { t } = useTranslation('factory');
  const { t: translateInbox } = useTranslation('factoryInbox');
  const { t: translateAgents } = useTranslation('factoryAgents');
  const sessionId = agent.session_id;
  const title = agentTitle(t, agent);
  const hostedHarness = agent.harness === 'claude_code' || agent.harness === 'codex_tab' ? agent.harness : null;
  const shown: SessionView = hostedHarness ? view : 'chat';
  const terminalShows = active && shown === 'terminal';
  const status = useHostedAgent(
    hostedHarness ? sessionId : null, terminalShows, null, hostedHarness ? agent.launch_seq : null, undefined, agent.state === 'starting',
  );
  const { hosted, registry, retry, restarted } = status;
  /* The info line, the note under the window and the Chat's composer show these picks. */
  const picks = useRunningPicks({ sessionId, harness: hostedHarness, row: agent, hosted });
  /* A shell that only lists confirmed tabs cannot rule out the Start
     this window is still waiting for. */
  const starting = status.starting || (!hosted && !!launching && !factoryLaunch.agentStatus);
  const missingOutput = missingTerminalOutput(agent, { ...status, starting });
  const hostedPresent = hosted !== null;
  useEffect(() => {
    if (active && hostedPresent) return showSession(sessionId);
  }, [active, hostedPresent, sessionId]);
  const terminalKept = useKeptTerminal(terminalShows && hostedPresent, hostedPresent && !missingOutput);

  /* The agent runs or can come back, as its own page reads it: it takes
     sends and keeps its unsent text. A Codex tab's trust step opened Codex
     with no start line, so its foot offers the step's button, running or
     exited, and never the agent's own Resume. A Codex tab whose trust step's
     process ended before Cowork restarted holds no tab in this run, so its
     foot offers Start or Resume on the launch the row names. */
  const { ends, trustStep, exitedAlone } = agentExit(hosted, agent, false);
  const live = (!ends || exitedAlone) && agent.group !== 'ended';
  const stoppedTrustStep = !hosted && !starting && registry === 'loaded' ? stoppedStartAgain(agent) : null;
  const startAgain = useRelaunch(sessionId, hosted?.launchSeq, 'startAgain', stoppedTrustStep);

  /* A writer's terminal turns read-only while another agent holds its
     branch's folder, and an engine writer's composer waits; one read of the
     folder's holder serves both. */
  const writer = writesCode(agent.flow_agent);
  const hostedWriter = Boolean(hosted?.running) && writer;
  const engineWriter = agent.harness === 'codex_engine' && writer;
  const authority = useWorktreeAuthority(hostedWriter || (active && engineWriter) ? sessionId : null);
  const readOnly = hostedWriter && authority.call?.kind !== 'unreachable' && !(authority.call?.kind === 'ok' && authority.call.value.authorized);
  /* While desktop main starts the agent again for its plan, its terminal
     takes none of the user's keys (HostedAgentInfo.planRestart). */
  const restarting = restartingLine(t, title, hosted) !== null;
  /* During Resume the previous launch can still have readable output. */
  const progress = !restarting && hosted && starting ? t('agent.terminalStarting', { agent: title }) : null;
  /* A plan's go that main didn't type waits, with Copy, while the launch it
     was for runs and until that launch's first prompt from the user or
     Cowork (tookHeldGo). */
  const untypedGo = hosted?.running && hosted.untypedPlanGo ? hosted.untypedPlanGo : null;
  const launchSeq = hosted?.launchSeq;
  const goEvents = useSessionEvents(sessionId, { active: untypedGo !== null && launchSeq !== undefined, recordsDeleted: null, store: null });
  const prompted = launchSeq !== undefined && tookHeldGo(goEvents.events, launchSeq);
  const pickHint = hosted?.harness === 'codex_tab' && hosted.running && hosted.pickHint ? hosted.pickHint : null;

  /* The pickers' catalog, as the chats' props take it. */
  const catalog = useMemo(() => models && [...models], [models]);
  const openTerminal = () => (onViewChange ? onViewChange('terminal') : openFactoryAgentTerminal(sessionId));
  const openChat = () => (onViewChange ? onViewChange('chat') : openFactoryAgentPage(sessionId));
  const chatShows = active && shown === 'chat';
  /* A deleted engine or Anton agent's records took its chat with them. */
  const serviceDeleted = (agent.harness === 'codex_engine' || agent.harness === 'anton') && agent.records_deleted;
  const engine: EngineAgentInfo | null = agent.harness === 'codex_engine'
    ? { harness: 'codex_engine', sessionId, workItemId: agent.work_item_id, name: agent.name, flowAgent: agent.flow_agent } : null;
  /* The folder the agent's Chat offers Answer for (HostedAgentChat). */
  const waitFolder = trustWaitAnswer(agent);
  const trustWait = waitFolder ? { projectId: agent.project_id, folder: waitFolder } : null;
  /* An agent that ended, or whose work item closed, is done with its work,
     but not with a stop nobody approved, as the stage row reads it. */
  const chip = agentChip(agent, agentWork(agent, agentPlace(load?.snapshot, agent), load?.snapshot?.open_asks ?? []));
  const chipWord = (word: AgentChipState) => (agent.state ? translateInbox(agentChipKey(word)) : null);
  let chat: JSX.Element;
  if (serviceDeleted) {
    chat = <EngineAgentRecordsDeleted />;
  } else if (engine) {
    chat = <EngineAgentChat agent={engine} active={chatShows} announce={chatShows} models={catalog} modelMeta={modelMeta} inbox={inbox}
      authority={authority} onOpenPage={onOpenPage} />;
  } else if (hostedHarness) {
    chat = <HostedAgentChat definitions={agent.stage_steps} approvedStops={approvedStops} sessionId={sessionId} harness={hostedHarness} agentName={title} watchLevel={agent.watch_level}
      watchCause={agent.watch_cause} terminalPrompt={terminalPromptText(translateAgents, agent)} trustWait={trustWait} recordsDeleted={agent.records_deleted}
      store={load?.snapshot ?? null} active={chatShows} onOpenTerminal={openTerminal} terminalMissing={missingOutput} outlineRail={false} draftSlot={chatEnd}
      stepState={chipWord(chip)} stopState={chipWord(chip === 'done' ? 'stopped' : chip)}
      footer={<HostedAgentComposer sessionId={sessionId} harness={hostedHarness} agentName={title} live={live} projectId={agent.project_id}
        picks={picks} picksOnLine row={agent} models={catalog} modelMeta={modelMeta} />} />;
  } else if (agent.harness === 'anton') {
    chat = <AntonAgentChat sessionId={sessionId} projectId={agent.project_id} flowAgent={agent.flow_agent} projectedQuestionIds={[]}
      ended={agent.group === 'ended'} stopped={agent.group === 'stopped'} active={chatShows} name={title} models={catalog} modelMeta={modelMeta} />;
  } else {
    chat = <p className="factory-agent-tab__empty">{t('workspace.rowNotOnBuild', { label: t('agent.chat') })}</p>;
  }

  /* A records delete clears an ended agent's output in desktop main, so its
     terminal then mounts again over the cleared buffer. */
  const recordsCleared = ends && agent.records_deleted;
  let terminal: JSX.Element | null = null;
  if (hostedHarness) {
    if (terminalKept && hosted) {
      terminal = <AgentTerminal key={`${recordsCleared ? 'cleared' : 'kept'}-${hosted.launchSeq}`} sessionId={sessionId} launchSeq={hosted.launchSeq}
        focused={terminalShows && focused} keyboard={keyboard} projectId={agent.project_id} running={hosted.running} findable={(hosted.harness ?? 'claude_code') === 'claude_code'}
        readOnly={readOnly} keysOff={restarting} />;
    } else if (registry === 'failed') {
      terminal = <Alert role="alert" variant="danger" className="m-3"
        actions={<Button size="sm" onClick={retry}>{t('launch.retry')}</Button>}>{t('load.error', { ns: 'factoryAgents' })}</Alert>;
    } else if (!hosted && registry === 'loading') {
      terminal = launching ? <StartingTerminal agent={title} />
        : <p role="status" className="factory-agent-tab__empty">{t('loading', { ns: 'factoryLibrary' })}</p>;
    } else if (missingOutput || (!hosted && starting)) {
      terminal = <TerminalStatus agent={title} starting={starting} restarted={restarted} canResume={canResume} onOpenChat={openChat} />;
    } else if (!hosted && stoppedTrustStep === null) {
      terminal = <p role="status" className="factory-agent-tab__empty">{t('agent.terminalUnavailable')}</p>;
    }
  }

  const opening = shown === 'terminal' && !hosted && (registry === 'loading' ? launching : registry === 'loaded' && starting);
  return <section className="factory-wi-session" aria-label={translateInbox('session.label', { agent: title })}>
    {!opening && <SessionInfoLine agent={agent} title={title} hosted={hosted} picks={picks} branch={item.branch}
      resumable={registry !== 'loading' && !starting && lineShowsPicks(picks.control, agent.flow_agent)} models={models} catalog={catalog} modelMeta={modelMeta} />}
    <div className="factory-wi-session__window" data-view={shown} data-starting={opening || undefined}>
      {hostedHarness && <div className="factory-wi-session__pane factory-wi-session__terminal" hidden={shown !== 'terminal'}>{terminal}</div>}
      <div className="factory-wi-session__pane factory-wi-session__chat" hidden={shown !== 'chat'}>
        <ChatSelection sessionId={sessionId} agentName={title} active={chatShows}>{chat}</ChatSelection>
      </div>
    </div>
    {/* The Cowork parts a terminal needs, under its box, never over it. The
        queue comes first, so no other part pushes a held item's reason under
        the foot's edge (work-item-session.css). A chat's composer holds its
        own queue. */}
    {hostedHarness && shown === 'terminal' && <div className="factory-wi-session__foot">
      <SendQueueList sessionId={sessionId} session={agent} className="factory-send-queue--terminal" />
      {hosted?.harness === 'codex_tab' && trustStep && <TrustStep startAgain={startAgain} hooksNotListed={hosted.hooksNotListed === true}
        noWriteAsks={hosted.noWriteAsks === true} resumes={hosted.resumesConversation === true} />}
      {stoppedTrustStep !== null && <TrustStep startAgain={startAgain} resumes={stoppedTrustStep.intent === 'resume'} />}
      {pickHint !== null && <div className="factory-agent__pick-hint">
        <p className="factory-agent__note">{t('agent.pickHint')}</p>
        <StartLine text={pickHint} />
      </div>}
      {progress !== null && <p className="factory-agent__note" role="status">{progress}</p>}
      {agent.harness === 'claude_code' && <PicksNote agentName={title} note={picks.note} />}
      {untypedGo !== null && !prompted && <div className="factory-agent__pick-hint">
        <p className="factory-agent__note" role="status">{t('agent.planGoNotTyped', { agent: title })}</p>
        <StartLine text={untypedGo} />
      </div>}
      {hostedWriter && <ReclaimWorktree sessionId={sessionId} name={title} call={authority.call} refresh={authority.refresh} />}
    </div>}
  </section>;
}
