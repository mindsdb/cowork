import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { HOSTED_HARNESSES, isOneOf } from '../../../../shared/factory-contract';
import type { FactoryAgentInfo, HostedAgentInfo } from '../../../../shared/factory-launch';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch } from '../../../platform/host';
import { StatusDot } from '../../components/collection/StatusDot';
import Ico from '../../components/Icons';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Tab, TabList, TabPanel, Tabs } from '../../components/ui/Tabs';
import { GROUP_TONES } from '../agents/AgentRow';
import { EndAgentAction } from '../agents/EndAgentConfirm';
import { agentTitle, trustWaitFolder } from '../agents/agentsLabels';
import { terminalPromptText } from '../agents/terminalPromptText';
import { answersTrustWait } from '../projects/ClaudeTrustWait';
import { planRestartingLine } from './agentPage';
import { agentStep, workItemAgents, writesCode } from '../../../../shared/factory-worktree';
import { shownStep, stepsFor } from '../agentSteps';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { ReturnedPlanInputs } from '../asks/PlanAsk';
import { AnswerHistoryList } from '../asks/AnswerHistory';
import { useAnswerHistory } from '../asks/useAnswerHistory';
import { isAntonAsk } from '../asks/types';
import { flowFor } from '../flow';
import { matchesNotificationOpening } from '../inbox/NotificationAsk';
import { agentPageAsks, compareAsks, stoppedStartAgain } from '../inbox/inboxModel';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { SendQueueList } from '../queue/SendQueueList';
import { SendRecordList } from '../queue/SendRecordList';
import { useLaunchOutcome } from '../start/HostedStartComposer';
import { useWorktreeAuthority } from '../start/WorktreeCheck';
import type { StartCatalog } from '../start/StartPicks';
import { SkillRefusal } from '../launch/LaunchChecks';
import { PinnedAgentSkills } from '../skills/PinnedAgentSkills';
import { NoteResumeButton, offersNoteResume } from '../resume/NoteResumeButton';
import { HostedAgentLine, HostedAgentTerminal, TrustStep } from './HostedAgentTerminal';
import { MindsHubAccessNotice, useMindsHubAccess } from './MindsHubAccess';
import { useKeptTerminal } from './keptTerminals';
import { resumeFailedLine } from './resumeFailedLine';
import { useRelaunch } from './useRelaunch';
import { AgentMessages } from './AgentMessages';
import { AntonAgentChat } from './AntonAgentChat';
import { AgentSteps, useAgentSignOff } from './AgentSteps';
import { ContinueCard } from './ContinueCard';
import { EngineAgentChat, EngineAgentRecordsDeleted } from './EngineAgentChat';
import { HostedAgentChat } from './HostedAgentChat';
import { HostedAgentComposer } from './HostedAgentComposer';

type Section = 'chat' | 'terminal' | 'messages' | 'history';
type Outcome = 'ready' | 'error' | 'missing';

interface Props extends StartCatalog {
  sessionId: string;
  section?: Section;
  navigation?: object;
  /* The ask notification this visit came from: its card shows first. */
  notification?: FactoryNotificationTarget;
  active: boolean;
  focused?: boolean;
  receipt?: FactoryAgentInfo | null;
  inbox: Pick<FactoryInbox, 'load' | 'latest' | 'asks' | 'answer'> & Partial<Pick<FactoryInbox, 'showItem'>>;
  onStarted?: (workItemId: string, agent: FactoryAgentInfo) => void;
  /** Back in the pane, from an agent that couldn't load. */
  onBack: () => void;
  onOutcome: (outcome: Outcome, title?: string) => void;
  /* Opens a page question's Library page at its item. */
  onOpenPage?: OpenLibraryTab;
  /* The coordinator's page shows the agent's Terminal alone, under its own
     title row and pills: no title, state or section tabs here. */
  terminalAlone?: boolean;
}

/* The same session may be visible inside a work item and in its own tab.
   Keep desktop main informed until its last visible reader leaves. */
const visibleSessions = new Map<string, number>();
function showSession(id: string) {
  const count = visibleSessions.get(id) ?? 0;
  visibleSessions.set(id, count + 1);
  if (!count) void factoryLaunch.setVisible?.(id, true);
  return () => {
    const remaining = (visibleSessions.get(id) ?? 1) - 1;
    if (remaining) visibleSessions.set(id, remaining);
    else {
      visibleSessions.delete(id);
      void factoryLaunch.setVisible?.(id, false);
    }
  };
}

export function FactoryAgentTab(props: Props) {
  return <AgentVisit key={props.sessionId} {...props} />;
}

function AgentVisit({ sessionId, section = 'chat', navigation, notification, receipt, inbox, active, focused = active, onBack, onOutcome, onOpenPage, onStarted, models, modelMeta,
  terminalAlone = false }: Props) {
  const { t } = useTranslation('factory');
  const { t: translateInbox } = useTranslation('factoryInbox');
  const { t: translateAgents } = useTranslation('factoryAgents');
  const { load } = inbox;
  const row = load.snapshot?.sessions.find(candidate => candidate.session_id === sessionId);
  /* History: this agent's closed asks and your answers, read from the
     sidecar, with the ones this window saw close since, and read again after
     each change the store reports. The coordinator page's Terminal alone
     shows no History, so it reads none. */
  const agentAsks = useMemo(() => inbox.asks.filter(ask => ask.session_id === sessionId), [inbox.asks, sessionId]);
  const history = useAnswerHistory(terminalAlone ? null : { sessionId }, agentAsks, load.fileRead);
  const historyCount = history.status === 'ready' ? String(history.answers.length) + (history.more ? '+' : '') : null;
  const mindsHubAccess = useMindsHubAccess(row?.project_id).get(sessionId);
  /* The folder the agent's Chat offers Answer for (HostedAgentChat). */
  const waitFolder = trustWaitFolder(row ?? null);
  const trustWait = row && answersTrustWait(waitFolder) ? { projectId: row.project_id, folder: waitFolder } : null;
  const accepted = receipt?.sessionId === sessionId ? receipt : null;
  const fromReceipt = accepted?.harness === 'codex_engine' || accepted?.harness === 'anton' ? null : accepted;
  const [hosted, setHosted] = useState<HostedAgentInfo | null>(fromReceipt);
  const [previousReceipt, setPreviousReceipt] = useState(fromReceipt);
  if (previousReceipt !== fromReceipt) {
    setPreviousReceipt(fromReceipt);
    if (fromReceipt) setHosted(fromReceipt);
  }
  const [registry, setRegistry] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [requested, setRequested] = useState({ section, navigation });
  const [selected, setSelected] = useState(section);
  /* The ask the Sign-off step opened: its card comes first until the next
     visit, such as a notification's, asks for its own. */
  const [openedAsk, setOpenedAsk] = useState<string | null>(null);
  if (requested.section !== section || requested.navigation !== navigation) {
    setRequested({ section, navigation });
    setSelected(section);
    setOpenedAsk(null);
  }
  const engine = accepted?.harness === 'codex_engine' ? accepted : row?.harness === 'codex_engine' ? {
    harness: row.harness, sessionId, workItemId: row.work_item_id, name: row.name, flowAgent: row.flow_agent,
  } : null;
  /* A receipt from an older shell names no harness, and only Claude Code
     launched those. An Anton receipt names its harness before its row
     arrives. A hosted Claude Code agent's page shows Chat, Terminal
     and Messages, and its card strip adds the agent's terminal prompts and
     questions above every section. */
  const harness = row?.harness ?? accepted?.harness ?? (hosted ? hosted.harness ?? 'claude_code' : null);
  const hostedClaude = !engine && harness === 'claude_code';
  /* A Claude Code or Codex tab agent's Chat reads its session's events. */
  const hostedChat = !engine && (harness === 'claude_code' || harness === 'codex_tab') ? harness : null;
  // A retained tab can outlive the launcher's terminal history.
  const terminalVisible = active && (terminalAlone || selected === 'terminal');
  /* The tab reads the registry again when main changes this agent without a
     push the tab merges. A restore relaunches the agent without an 'opened'
     broadcast, so it never takes over the view at boot. A tab that holds no
     running process reads again once, when main says the restore's row is
     confirmed or, from a shell that predates that push, when this agent's
     output starts. End agent on an agent whose process already exited turns
     its Resume off in main, which pushes nothing for it. */
  const [rereads, setRereads] = useState(0);
  const readAgain = () => setRereads(count => count + 1);
  const running = Boolean(hosted?.running);
  useEffect(() => {
    if (running) return;
    const relaunched = (id: string) => {
      if (id !== sessionId) return;
      stopData();
      stopRelaunched?.();
      setRereads(count => count + 1);
    };
    const stopData = factoryLaunch.onData(relaunched);
    const stopRelaunched = factoryLaunch.onRelaunched?.(relaunched);
    return () => {
      stopData();
      stopRelaunched?.();
    };
  }, [running, sessionId]);
  /* While the agent runs, main says `relaunched` when it changed what the
     page shows of the running launch, such as a plan's restart
     (HostedAgentInfo.planRestart) or a plan's go it didn't type
     (HostedAgentInfo.untypedPlanGo), and the tab reads the registry again. */
  useEffect(() => {
    if (!running) return;
    return factoryLaunch.onRelaunched?.((id) => { if (id === sessionId) setRereads(count => count + 1); });
  }, [running, sessionId]);
  useEffect(() => {
    let live = true;
    let lastExit: { running: false; exitCode: number | null; resumable: boolean } | null = null;
    let openedSinceRead = false;
    /* `resumable`: the process exited without Cowork asking, so the tab
       offers Resume. An older shell omits it. */
    const stop = factoryLaunch.onExit((id, code, resumable) => {
      if (id !== sessionId) return;
      const exit = { running: false as const, exitCode: code, resumable: resumable === true };
      lastExit = exit;
      setHosted(previous => previous && { ...previous, ...exit });
    });
    const stopOpened = factoryLaunch.onOpened(agent => {
      if (agent.sessionId !== sessionId) return;
      openedSinceRead = true;
      lastExit = null;
      setHosted(agent);
    });
    void factoryLaunch.agents().then(rows => {
      if (!live) return;
      const found = rows.find(candidate => candidate.sessionId === sessionId);
      if (!openedSinceRead) {
        setHosted(previous => {
          if (!found) return null;
          if (previous?.launchSeq !== undefined && found.launchSeq !== undefined && previous.launchSeq > found.launchSeq) return previous;
          const merged = { ...previous, ...found };
          return lastExit ? { ...merged, ...lastExit } : merged;
        });
      }
      setRegistry('loaded');
    }).catch(() => { if (live) setRegistry('failed'); });
    return () => { live = false; stop(); stopOpened(); };
  }, [sessionId, fromReceipt, attempt, terminalVisible, rereads]);
  /* An Anton agent runs in the sidecar, so desktop main's registry never
     lists it, and its receipt stands for it until its row arrives. A Claude
     Code or Codex tab receipt stands only while the registry holds the
     agent (`hosted`): with none, its process is gone, and the tab can't open. */
  const currentAgent = (accepted?.harness === 'anton' ? accepted : null) ?? engine ?? hosted;
  const workId = row?.work_item_id ?? currentAgent?.workItemId;
  const item = load.snapshot?.work_items.find(candidate => candidate.id === workId && (!row || candidate.project_id === row.project_id));
  const flowAgent = row?.flow_agent ?? currentAgent?.flowAgent ?? '';
  const agentSteps = stepsFor(flowAgent, item?.work_kind);
  /* Only an agent with a Sign-off step reads its work item's events for it. */
  const signOff = useAgentSignOff({ sessionId, item: terminalAlone || !agentSteps.includes('sign_off') ? undefined : item, load, asks: inbox.asks });
  /* A Codex · MindsHub writer's turn uses its branch's folder, so its Chat's
     composer and Continue wait while another agent holds it. The page reads
     the folder's holder once for both, and its Chat says who holds it. */
  const engineWriter = Boolean(engine) && writesCode(flowAgent);
  const authority = useWorktreeAuthority(active && engineWriter ? sessionId : null);
  const mayWrite = !engineWriter || (authority.call?.kind === 'ok' && authority.call.value.authorized);
  const onLaunchOutcome = useLaunchOutcome(next => {
    if (workId && next.workItemId === workId) onStarted?.(workId, next);
  });
  const projectId = row?.project_id ?? item?.project_id;
  const handle = row?.name || currentAgent?.name || '';
  const title = agentTitle(t, { name: handle, flow_agent: flowAgent });
  const hasTerminal = Boolean(hosted) || row?.harness === 'claude_code' || row?.harness === 'codex_tab';
  const ready = Boolean(row || currentAgent);
  let outcome: Outcome | 'loading' = 'loading';
  if (ready) outcome = 'ready';
  else if (load.stale || load.failed || registry === 'failed') outcome = 'error';
  else if (load.snapshot && registry === 'loaded') outcome = 'missing';
  const report = useRef(onOutcome);
  useLayoutEffect(() => { report.current = onOutcome; });
  useEffect(() => {
    if (outcome !== 'loading') report.current(outcome, outcome === 'ready' ? title : undefined);
  }, [outcome, title]);
  const hostedVisible = active && Boolean(hosted);
  useEffect(() => {
    if (hostedVisible) return showSession(sessionId);
  }, [hostedVisible, sessionId]);
  /* A Codex tab whose newest launch ran or owes a trust step, and whose
     process ended before Cowork restarted: this run holds no tab of it, and
     its row stays in the stopped group, so the Terminal offers Start or
     Resume on the launch the row names, with the intent the row needs
     (stoppedStartAgain()). */
  const stoppedTrustStep = !hosted && registry === 'loaded' && row ? stoppedStartAgain(row) : null;
  const resume = useRelaunch(sessionId, hosted?.launchSeq, 'resumeAgent');
  const startAgain = useRelaunch(sessionId, hosted?.launchSeq, 'startAgain', stoppedTrustStep);
  const terminalKept = useKeptTerminal(terminalVisible && Boolean(hosted), Boolean(hosted));

  const retry = () => {
    load.retry();
    setRegistry('loading');
    setAttempt(previous => previous + 1);
  };
  if (!mindsHubAccess && (outcome === 'error' || outcome === 'missing')) return <Alert role="alert" variant="danger" actions={<>
    <Button size="sm" onClick={retry}>{t('launch.retry')}</Button>
    <Button size="sm" variant="subtle" onClick={onBack}>{t('workspace.back')}</Button>
  </>}>{t('agent.openFailed')}</Alert>;
  const accessNotice = mindsHubAccess && <div className="px-[22px] py-2">
    <MindsHubAccessNotice sessionId={sessionId} access={mindsHubAccess} />
  </div>;
  if (!ready && accessNotice) return accessNotice;
  if (!ready) return <p role="status">{t('loading', { ns: 'factoryLibrary' })}</p>;
  const sequence = item?.work_kind ? flowFor(item.work_kind) : [];
  const planned = sequence.findIndex(value => value === flowAgent);
  const position = planned >= 0 ? planned : item?.session_ids.indexOf(sessionId) ?? -1;
  const total = planned >= 0 ? sequence.length : item?.session_ids.length;
  const sessions = load.snapshot?.sessions ?? [];
  const storedStep = item ? agentStep(item, workItemAgents(item, new Map(sessions.map(agent => [agent.session_id, agent])),
    sessions.filter(agent => agent.work_item_id === item.id)), { session_id: sessionId, flow_agent: flowAgent }) : null;
  const currentStep = shownStep(flowAgent, item?.work_kind, storedStep);
  const ends = hosted && !hosted.running;
  /* A Codex tab's trust step opened Codex with no start line, so its
     Terminal offers the trust step's button, running or exited, and never
     the agent's own Resume. */
  const trustStep = hosted?.trustStep === true && row?.group !== 'ended';
  /* End agent shows while the agent runs, and also after its process exited
     without Cowork asking, or after its trust step's process exited, since
     the agent still holds its worktree. Resume shows beside it unless a
     records delete took the closed launch a Resume relaunches. That delete
     drops the row's `resume` action (`delete_session_records` in
     cowork-server's cowork/factory/records_delete.py), and the sidecar
     answers every Resume with 409 `not_resumable`. A delete while the
     process still ran keeps its launch and the row's `resume`, so a Resume
     after its exit relaunches the kept conversation. */
  const exitedAlone = Boolean(ends && (hosted.resumable || trustStep)) && row?.group !== 'ended';
  const resumable = !mindsHubAccess && exitedAlone && !trustStep && !(row?.records_deleted && row.action_code !== 'resume');
  /* The page shows one Resume. A row the note Resume covers
     (offersNoteResume) opens its note first, away from a trust step, whose
     Terminal offers its own button; the coordinator's page shows that
     Resume in its own title row. The relaunch alone stays for a process
     that exited without Cowork asking on a row the note Resume doesn't cover. */
  const noteResume = !mindsHubAccess && !trustStep && stoppedTrustStep === null && offersNoteResume(row);
  const exitResume = resumable && !noteResume;
  /* The agent runs or can come back: End agent shows, and the Chat's
     composer sends and keeps its unsent text. */
  const live = (!ends || exitedAlone) && row?.group !== 'ended';
  /* While desktop main starts the agent again for its plan, from before it
     ends the process until the new launch's go typed
     (HostedAgentInfo.planRestart), the chip reads Restarting in place of
     Ended, with the restart line as its title. */
  const restarting = hosted?.planRestart ? planRestartingLine(t, title, hosted.planRestart) : null;
  const state = restarting !== null ? t('agent.restarting') : row?.line_code === 'ended_by_user' ? t('agent.ended')
    : ends ? (hosted.exitCode === null ? t('agent.ended') : t('agent.exited', { code: hosted.exitCode }))
    : row?.state === 'needs_you' ? translateAgents('state.needs_you') : row?.state ? translateInbox('agentStates.' + row.state)
      : row ? t('groups.' + row.group, { ns: 'factoryAgents' }) : t('agent.running');
  /* A page that shows only the agent's terminal, as the coordinator's does, has no Chat or Messages. */
  const view = terminalAlone ? 'terminal' : !hasTerminal && selected === 'terminal' ? 'chat' : selected;
  /* This agent's open hand-offs and the questions on the pages it wrote. A
     hosted agent's page, a Claude Code or Codex tab's, also shows its
     terminal prompts, such as a Codex tab's permission while the Inbox holds
     it, and a Claude Code agent's page its own questions, such as its Approve
     or Revise ask. The notification click reads the same rule (agentPageAsks). */
  const { prompts, cards: pageCards } = item ? agentPageAsks(inbox.asks, {
    projectId: item.project_id, workItemId: item.id, epoch: load.snapshot?.epoch, sessionId, agent: row,
    showsPrompts: !engine && isOneOf(HOSTED_HARNESSES, harness), hostedClaude,
  }) : { prompts: [], cards: [] };
  const cards = !engine && hasTerminal && pageCards;
  const notifiedAsk = notification?.kind === 'agent' && notification.sessionId === sessionId
    ? (cards || []).find(ask => ask.state === 'open' && matchesNotificationOpening(ask, notification)) : undefined;
  /* With no notification, the dialog the agent's Terminal shows comes first:
     its oldest open prompt still unanswered, since Claude Code shows the
     oldest request with no answer and moves to the next when one settles. A
     prompt whose answer is sent has left the Terminal, but for one that
     still shows after its Allow (still_asks), which keeps its sent_at and
     waits there again, as stateLabel in ../asks/FactoryAskCard.tsx reads it.
     With every open prompt's answer sent, the oldest comes first. */
  const openPrompts = prompts.filter(ask => ask.state === 'open').sort(compareAsks);
  const livePrompt = openPrompts.find(ask => !ask.sent_at || ask.terminal_reason === 'still_asks') ?? openPrompts[0];
  /* An Anton agent's open questions and write approvals, whose session is
     its chat, show as cards; History keeps the closed ones. The tab's
     answers send no source, so the sidecar records them as answered in the
     agent's tab. Its open hand-offs, the sign-off its Sign-off step opens and
     the next agent's start card after it, show as rows, as a Claude Code
     agent's page shows them, so a row's Details holds Sign off and Send back. */
  const antonQuestions = row?.harness === 'anton'
    ? inbox.asks.filter(isAntonAsk).filter(ask => ask.session_id === sessionId && ask.state === 'open') : [];
  const antonCards = row?.harness === 'anton' ? [...antonQuestions, ...pageCards.filter(ask => ask.linear_write)] : [];
  const antonHandoffs = row?.harness === 'anton' ? pageCards.filter(ask => ask.handoff) : [];
  const stepAsk = openedAsk ? [...(cards || []), ...antonCards, ...antonHandoffs].find(ask => ask.ask_id === openedAsk && ask.state === 'open') : undefined;
  const openTerminal = () => setSelected('terminal');
  /* The cards sit right above a hosted agent's Terminal while it shows, so
     they offer no Open Terminal there. Only a Claude Code card also says the
     Terminal below takes its answer (answerBelow in FactoryAskCard), since a
     Codex tab's Terminal shows no prompt while the Inbox holds its ask. */
  const terminalBelow = view === 'terminal' && (terminalAlone || isOneOf(HOSTED_HARNESSES, harness));
  /* The Terminal stays mounted once it showed, so a switch away and back
     draws nothing again. A records delete clears an ended agent's output in
     desktop main, so its Terminal then mounts again over the cleared buffer. */
  const recordsCleared = Boolean(ends && row?.records_deleted);
  return <section className="factory-agent factory-agent-tab" aria-label={title}>
    <header className="factory-agent-tab__header">
      {!terminalAlone && <h1 className="factory-agent-tab__title">{title}</h1>}
      {!terminalAlone && harness === 'anton' && <span className="factory-agent-tab__harness">{t('harnessMenu.anton')}</span>}
      {!terminalAlone && position >= 0 && <span className="factory-agent-tab__position">{t('agent.position', { position: position + 1, total })}</span>}
      {!terminalAlone && <span role="status" title={restarting ?? undefined}>
        <StatusDot tone={restarting !== null ? 'accent' : ends ? (exitedAlone ? 'warning' : 'muted') : row ? GROUP_TONES[row.group] : 'accent'}>{state}</StatusDot>
      </span>}
      <div className="factory-agent-tab__actions">
        {item && <span className="factory-agent-tab__mode">{translateInbox('modes.' + item.mode)}</span>}
        {exitResume && resume.failed && !resume.dependency && <span className="factory-agent-tab__resume-failed" role="alert">{resumeFailedLine(resume, t)}</span>}
        {exitResume && <Button size="sm" variant="subtle" disabled={resume.pending} onClick={() => void resume.relaunch()}>
          {Ico.refresh(12)} {t('agent.resume')}
        </Button>}
        {noteResume && !terminalAlone && <NoteResumeButton agent={row} name={title} variant="subtle" icon={Ico.refresh(12)} />}
        <EndAgentAction sessionId={sessionId} name={title} handle={handle} coordinator={flowAgent === 'coordinator'}
          offered={live} onEnded={readAgain} />
      </div>
    </header>
    {!terminalAlone && harness === 'anton' && <p className="factory-agent-tab__note">{t('agent.antonNoTerminal')}</p>}
    {accessNotice}
    {exitResume && resume.dependency && <SkillRefusal {...resume.dependency} agent={title} />}
    {/* An engine agent's and an Anton agent's cards sit in their Chat. */}
    {agentSteps.length > 0 && <AgentSteps steps={agentSteps} current={currentStep} signOff={signOff} onOpenAsk={ask => {
      setOpenedAsk(ask.ask_id);
      if (engine || harness === 'anton') setSelected('chat');
    }} />}
    {!terminalAlone && (row || accepted) && !row?.records_deleted && <PinnedAgentSkills sessionId={sessionId} ended={row?.group === 'ended'} launchSeq={hosted?.launchSeq} />}
    {(terminalAlone || selected === 'terminal') && !hasTerminal && <p role="status" className="factory-agent-tab__empty">{t('agent.terminalUnavailable')}</p>}
    <Tabs value={view} onValueChange={value => {
      if (value === 'chat' || value === 'terminal' || value === 'messages' || value === 'history') setSelected(value);
    }} className="flex min-h-0 flex-1 flex-col">
      {!terminalAlone && <TabList className="factory-agent-tab__sections" aria-label={title}>
        <Tab value="chat">{t('agent.chat')}</Tab>
        {hasTerminal && <Tab value="terminal">{t('agent.terminal')}</Tab>}
        <Tab value="messages">{t('agent.messages')}{row && row.unread_mail > 0 && <span className="ml-1 tabular-nums">{row.unread_mail}</span>}</Tab>
        <Tab value="history">{t('history.tab')}{historyCount !== null && <>{' '}<span className="factory-agent-tab__count">{historyCount}</span></>}</Tab>
      </TabList>}
      {hosted && view === 'terminal' && hosted.harness !== 'codex_tab' && <HostedAgentLine agent={hosted} branch={item?.branch} />}
      {/* The cards give way to the Terminal's least height (agent-page.css). */}
      {cards && <div className="factory-agent-tab__cards">
        <FactoryAskCards layout="rows" retainStarts inAgentView asks={cards} revealedAsk={stepAsk ?? notifiedAsk ?? livePrompt} terminalBelow={terminalBelow} agentName={() => title}
          agentRow={() => row && { ...row, step: currentStep }} onAnswer={inbox.answer} onOpenWorkItem={inbox.showItem}
          onOutcome={onLaunchOutcome} onOpenTerminal={openTerminal} onOpenPage={onOpenPage} workItemTitle={() => item?.title} workItemMode={() => item?.mode}
          models={models} modelMeta={modelMeta} announce={focused} />
      </div>}
      {row && <ContinueCard agent={row} name={title} step={currentStep} takesTicket={item?.takes_linear_ticket === true} signOff={signOff}
        running={Boolean(engine) || running} mayWrite={mayWrite} />}
      {!terminalAlone && <TabPanel value="chat" keepMounted={Boolean(engine || hostedChat) || harness === 'anton'} className="flex min-h-0 flex-1 flex-col overflow-auto [&[hidden]]:hidden">
        {/* A deleted engine agent's Code task went with its records, so its Chat says so in place of the chat. */}
        {(engine || harness === 'anton') && row?.records_deleted ? <EngineAgentRecordsDeleted />
          : engine ? <EngineAgentChat agent={engine} active={active && view === 'chat'} models={models} modelMeta={modelMeta} inbox={inbox}
            authority={authority} onOpenTerminal={openTerminal} onOpenPage={onOpenPage} onOutcome={onLaunchOutcome} announce={focused && view === 'chat'} />
          : hostedChat ? <HostedAgentChat sessionId={sessionId} harness={hostedChat} agentName={title} watchLevel={row?.watch_level ?? null}
            watchCause={row?.watch_cause ?? null}
            terminalPrompt={terminalPromptText(translateAgents, row ?? null)} trustWait={trustWait} recordsDeleted={row ? row.records_deleted : null}
            store={load.snapshot ?? null} active={active && view === 'chat'} onOpenTerminal={openTerminal}
            footer={<HostedAgentComposer sessionId={sessionId} harness={hostedChat} agentName={title} live={live} projectId={projectId ?? null}
              picksHeld={flowAgent === 'coordinator' && running} row={row} hosted={hosted} models={models} modelMeta={modelMeta} />} />
          : <>
            {antonHandoffs.length > 0 && <div className="mx-[22px] mb-3">
              <FactoryAskCards layout="rows" retainStarts inAgentView asks={antonHandoffs} revealedAsk={stepAsk} agentName={() => title}
                agentRow={() => row && { ...row, step: currentStep }} onAnswer={inbox.answer} onOpenWorkItem={inbox.showItem}
                onOutcome={onLaunchOutcome} onOpenTerminal={openTerminal} onOpenPage={onOpenPage} workItemTitle={() => item?.title}
                workItemMode={() => item?.mode} models={models} modelMeta={modelMeta} announce={focused && view === 'chat'} />
            </div>}
            {antonCards.length > 0 && <div className="mx-[22px] mb-3">
              <FactoryAskCards asks={antonCards} revealedAsk={stepAsk} onAnswer={inbox.answer} onOpenTerminal={openTerminal} onOpenPage={onOpenPage}
                agentName={() => title} workItemTitle={() => item?.title} workItemMode={() => item?.mode} announce={focused && view === 'chat'} />
            </div>}
            {harness === 'anton' && projectId
              ? <AntonAgentChat key={sessionId} sessionId={sessionId} projectId={projectId} flowAgent={flowAgent}
                projectedQuestionIds={antonQuestions.map(ask => ask.question_id)}
                ended={row?.group === 'ended'} stopped={row?.group === 'stopped'}
                onOpenWorkItem={workId && inbox.showItem ? () => inbox.showItem?.(workId) : undefined} active={active && view === 'chat'} name={title} models={models} modelMeta={modelMeta} />
              : <p className="factory-agent-tab__empty">{harness === 'anton' ? t('loading', { ns: 'factoryLibrary' })
                : t('workspace.rowNotOnBuild', { label: t('agent.chat') })}</p>}
          </>}
      </TabPanel>}
      {hasTerminal && <TabPanel value="terminal" keepMounted={terminalKept} className="factory-agent-tab__terminal-panel flex flex-1 flex-col [&[hidden]]:hidden">
        {terminalKept && hosted && <HostedAgentTerminal key={recordsCleared ? 'cleared' : 'kept'} agent={hosted} startAgain={trustStep ? startAgain : undefined} focused={focused && terminalVisible}
          projectId={projectId ?? null} />}
        {!hosted && registry === 'loading' && <p role="status" className="factory-agent-tab__empty">{t('loading', { ns: 'factoryLibrary' })}</p>}
        {stoppedTrustStep !== null && <TrustStep startAgain={startAgain} resumes={stoppedTrustStep.intent === 'resume'} />}
        {!hosted && registry === 'loaded' && stoppedTrustStep === null && <p role="status" className="factory-agent-tab__empty">{t('agent.terminalUnavailable')}</p>}
        {registry === 'failed' && <Alert role="alert" variant="danger" className="mx-[22px] mt-3"
          actions={<Button size="sm" onClick={retry}>{t('launch.retry')}</Button>}>{t('load.error', { ns: 'factoryAgents' })}</Alert>}
        {/* An approved plan's input that came back unsent, what became of the
            messages Chat typed into the agent's tab, and what waits to be
            typed, at the Terminal's foot. */}
        <ReturnedPlanInputs sessionId={sessionId} agent={title} className="mx-[22px] mt-2" />
        <SendRecordList sessionId={sessionId} box="chat_view" agent={title}
          className="mx-[22px] mt-2 max-h-[30%] shrink-0 overflow-y-auto overscroll-contain" />
        <SendQueueList sessionId={sessionId} session={row} className="factory-send-queue--terminal mx-[22px] mb-2 mt-2" />
      </TabPanel>}
      <TabPanel value="history" className="factory-agent-tab__history flex min-h-0 flex-1 flex-col [&[hidden]]:hidden">
        <AnswerHistoryList history={history} title={t('history.title', { agent: title })} onOpenPage={onOpenPage} models={models} modelMeta={modelMeta} />
      </TabPanel>
      {!terminalAlone && <TabPanel value="messages" className="factory-mail-panel">
        <AgentMessages key={JSON.stringify([row?.project_id, load.snapshot?.epoch, sessionId])} sessionId={sessionId}
          name={title} agent={row} active={active && view === 'messages'}
          openConversation={() => setSelected('chat')} />
      </TabPanel>}
    </Tabs>
  </section>;
}
