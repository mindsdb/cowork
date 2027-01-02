/*
 * One agent in the Agents list, as one 44px line on one set of columns: its
 * kind's name, its state's chip with one time (StateChip, and the date once a
 * day has passed), its step and its line, its harness label, its cost with
 * Show cost on, its one button and its "⋯" menu. The row's work item is its
 * group's bar, so the row doesn't name it.
 *
 * The line says what the agent asks, what its state waits on or why it
 * rests (rowLine). "Working on your notes, from the tray · 3 min" stands in a
 * plain line's place while a tray send to the agent is `read`
 * (trayReadingSince), and an Anton agent that works or idles names the latest
 * Library page its session wrote, "Wrote a page: Retry limits in our other
 * jobs · Open", which Open shows in the Library.
 *
 * The button is the one thing the state calls for (agentButton): Answer,
 * Pause, Stop while the agent pauses, Resume, or none. Answer opens the
 * Project's trust question, the prompt in the agent's terminal, its ask on
 * the work item's page or the agent's own page, the first that applies. The
 * menu holds everything else: Open, Open Terminal, Pause, Stop, End agent and
 * Delete records…, which stays off while the agent runs. Pause and Stop say
 * on hover what each does, and keyboard and screen-reader users get the same
 * words as their description.
 *
 * The row grows a second line only for a warning or what no column holds:
 * what Cowork can't see of the agent, what it started without, the Live
 * Artifacts an Anton agent's chat made, the cost's notes, a request that
 * failed, its mail and what waits to be typed into its tab.
 *
 * A step that ran more than once has one row, for its newest agent, and a
 * link at the end of its line, "2 earlier attempts". Open, it lists each
 * earlier attempt under the row, newest first, as a nested row: "Attempt 2",
 * its state and time, why it was replaced with a Send back's note, its cost
 * and Open. An attempt has no harness label and no menu.
 *
 * The name opens the agent's page, and so does a press on the row outside its
 * controls.
 *
 * The coordinator's row sits on the same columns, with its project where a
 * step would read. It shows no Pause of its own, since a paused coordinator
 * leaves every agent unwatched: Pause and Stop are in its menu, and its button
 * shows Answer, Stop while it pauses, or Resume.
 */
import { useId, useState, type CSSProperties, type MouseEvent, type ReactNode, type Ref } from 'react';
import { useTranslation } from '../../../lib/i18n';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { displayTitle } from '../../components/artifacts/ArtifactIcon';
import Button from '../../components/ui/Button';
import { MoreMenu, type MoreMenuItem } from '../../components/ui/MoreMenu';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../lib/cn';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { MindsHubAccessNotice, type MindsHubAccess } from '../agent/MindsHubAccess';
import { ClaudeTrustWaitQuestion } from '../projects/ClaudeTrustWait';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { useAgentResume } from '../resume/AgentResume';
import { SkillRefusal } from '../launch/LaunchChecks';
import { resumeFailedLine } from '../agent/resumeFailedLine';
import { useRelaunch } from '../agent/useRelaunch';
import type { AgentLatestPage, ClaudeTrustWaitFolder } from '../../../../shared/factory-contract';
import { isWaitingChangeCard } from '../../../../shared/factory-notifications';
import type { FactoryAsk } from '../asks/types';
import { NestLines } from '../subSessions/NestLines';
import { askForReportLabel, reportBlock, reportFailureLine, reportOnItsWay } from '../subSessions/sessionReport';
import type { NestPlace } from '../subSessions/sessionTree';
import { useAskForReport } from '../subSessions/useAskForReport';
import type { InboxAgent, SessionCost } from '../inbox/inboxModel';
import { agentWork, workDot, type AgentWork } from '../inbox/stageState';
import { AgentMailBadge, hasMailStatus } from '../agent/AgentMailBadge';
import { duration } from '../inbox/inboxLabels';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { Chip, DenseRow, type DotState } from '../parts';
import { StateChip } from '../parts/StateChip';
import { PauseStopButton } from '../PauseStopButton';
import { trayReadingSince, useOpenTraySends } from '../library/openTraySends';
import { queueOf, useSendQueue } from '../queue/sendQueueStore';
import { SendQueueList } from '../queue/SendQueueList';
import { StopNowResult, useStopRequests, type StopRequests } from '../useStopNow';
import { agentButton, offersPause, offersResume, offersStop, STOP_LINES, stopOptions, type AgentButton, type AgentChipState } from '../inbox/agentControl';
import {
  agentTitle, costCell, harnessModel, lineTone, pickHover, rowLabel, rowLine, rowStateTime, stepText, toolsLine,
  terminalPromptLine, watchLine, writtenPage, type CostCell, type LineTone, type StateTime,
} from './agentsLabels';
import { canDeleteRecords, coordinatorOf, askBySession, type AgentsAttempt, type RowStep } from './agentsModel';
import { terminalPromptText, trustAnswerLabel, trustWaitAnswer } from './terminalPromptText';
import type { AttemptEnd } from './attemptReasons';
import './agents-list.css';

/* A state line's ink by its tone. The boards draw the start and stop lines in
   a light cyan that no token holds, so it mixes the accent toward the ink: it
   follows a custom accent, and in the light theme it darkens with the ink. */
export const TONE_INK: Record<LineTone, string> = {
  plain: 'text-ink-2',
  prompt: 'text-warning-text',
  progress: 'text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]',
  failure: 'text-danger',
};

/* What a coordinator reads: Needs you while its change card waits on the
   user, else as any agent does (agentWork). Its row, its group bar and its
   own page all read it here. */
export function coordinatorWork(agent: InboxAgent, changeWaits: boolean, asks: readonly FactoryAsk[]): AgentWork {
  return changeWaits ? 'needs_you' : agentWork(agent, null, asks);
}

/* The coordinators whose change card waits on the user, by session: each
   project's coordinator (coordinatorOf), the live one or else the last to
   end, since the card stays after its coordinator ends. The card blocks no
   agent, so the sidecar's own state for the coordinator never reads needs
   you for it. */
export function changeCardCoordinators(rows: readonly InboxAgent[], asks: readonly FactoryAsk[]): ReadonlySet<string> {
  const lit = new Set<string>();
  for (const ask of asks) {
    const coordinator = isWaitingChangeCard(ask) ? coordinatorOf(rows, ask.project_id) : undefined;
    if (coordinator) lit.add(coordinator.session_id);
  }
  return lit;
}

/* The Coordinator group bar's dot, from its coordinators: needs you when any
   needs the user, else working when any works, else the first one's. So a
   second project's coordinator that waits on the user shows on the bar. */
export function coordinatorsDot(coordinators: readonly InboxAgent[], changeWaits: ReadonlySet<string> = new Set(),
  asks: readonly FactoryAsk[] = []): DotState {
  const dots = coordinators.map(agent => workDot(coordinatorWork(agent, changeWaits.has(agent.session_id), asks), agent));
  return dots.includes('needs_you') ? 'needs_you' : dots.includes('working') ? 'working' : dots[0];
}

/* Whether the agent waits on a prompt in its terminal, which Answer then opens. */
export function opensTerminal(agent: InboxAgent): boolean {
  return agent.watch_action_code === 'open_terminal' || agent.action_code === 'open_terminal';
}

/* Whether the agent has a terminal, so its menu offers Open Terminal: a
   hosted Claude Code or Codex agent that hasn't ended. */
function hasTerminal(agent: InboxAgent): boolean {
  return opensTerminal(agent) || (agent.group !== 'ended' && (agent.harness === 'claude_code' || agent.harness === 'codex_tab'));
}

/* A press on the row opens the agent, unless it landed on one of the row's
   own controls: a button, a chip with a tip, the queue or a menu, whose
   dividers and edges run no item. */
function fromControl(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement;
  return target.closest('button, a, input, textarea, [role="menu"], [tabindex="0"], .factory-send-queue') !== null;
}

/* The cost's notes on the second line with Show cost on: its conversations,
   the models that served it and its unpriced requests. The cost itself, or
   "unavailable", sits in its column. */
function CostNotes({ cell }: { cell: CostCell }) {
  const { t, i18n } = useTranslation('factoryAgents');
  if (!costNotesShow(cell)) return null;
  const models = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(cell.servedBy);
  return <>
    {cell.conversations !== null && <span className="factory-agents__note">{t('cost.conversations', { count: cell.conversations })}</span>}
    {cell.servedBy.length > 0 && <span className="factory-agents__note">{t('cost.servedBy', { models })}</span>}
    {cell.unpriced > 0 && <span className="factory-agents__note">{t('cost.unpriced', { count: cell.unpriced })}</span>}
  </>;
}

function costNotesShow(cell: CostCell): cell is Extract<CostCell, { kind: 'cost' }> {
  return cell.kind === 'cost' && (cell.conversations !== null || cell.servedBy.length > 0 || cell.unpriced > 0);
}

/* The cost column with Show cost on: the cost, "unavailable" where Cowork
   can't count it, or nothing. */
function CostColumn({ cell }: { cell: CostCell }) {
  const { t } = useTranslation('factoryAgents');
  if (cell.kind === 'unavailable') return <span className="factory-agents__cost text-ink-3" title={t('cost.none')}>{t('cost.none')}</span>;
  return <span className="factory-agents__cost">{cell.kind === 'cost' ? cell.line : null}</span>;
}

interface PageLineProps {
  page: AgentLatestPage;
  projectId: string;
  onOpenPage: OpenLibraryTab;
}

/* An Anton row's line for the latest Library page its session wrote: "Wrote a
   page: Retry limits in our other jobs · Open". Open opens the page in its
   work item's tab, and a long title gives way before it. */
function PageLine({ page, projectId, onOpenPage }: PageLineProps) {
  const { t } = useTranslation('factoryAgents');
  const words = t('line.wrotePage', { title: page.title });
  return <>
    <span className="factory-agents__line" title={words}>{words}</span>
    <Button variant="link" className="flex-none" aria-label={t('row.openPage', { title: page.title })}
      onClick={() => onOpenPage({ id: page.page_id, title: page.title, projectId })}>
      {t('row.open')}
    </Button>
  </>;
}

interface ArtifactLinksProps {
  artifacts: readonly ArtifactViewerArtifact[];
  onOpenArtifact: (artifact: ArtifactViewerArtifact) => void;
}

/* An Anton row's links to the Live Artifacts its chat made, on a line of
   their own so the state's line keeps its shape: "Artifacts: Sync dashboard ·
   Retry report". The links are one named list, and a screen reader skips the
   separators between them. A link opens its artifact in Cowork's Artifacts
   view. */
function ArtifactLinks({ artifacts, onOpenArtifact }: ArtifactLinksProps) {
  const { t } = useTranslation('factoryAgents');
  return <span className="factory-agents__note">
    {t('row.artifacts')}{' '}
    <span role="list" aria-label={t('row.artifacts')}>
      {artifacts.map((artifact, index) => <span role="listitem" key={artifact.path ?? index}>
        {index > 0 && <span aria-hidden="true">{t('row.separator')}</span>}
        <Button variant="link" onClick={() => onOpenArtifact(artifact)}>{displayTitle(artifact)}</Button>
      </span>)}
    </span>
  </span>;
}

/* The state column: the state's chip, then the one time, with the full date
   and time on hover. A narrow list hides the time and the step
   (agents-list.css), so the chip's hover holds both. */
function StateCell({ state, step }: { state: StateTime; step?: string | null }) {
  return <span className="factory-agents__state">
    <span className="flex-none" title={[state.time, step].filter(Boolean).join(' · ')}><StateChip state={state.chip} dot={state.dot}>{state.word}</StateChip></span>
    <span className="factory-agents__time" title={state.title}>{state.time}</span>
  </span>;
}

/* The row's own line, whose hover holds it whole. */
function RowLine({ words, children }: { words: string; children?: ReactNode }) {
  return <span className="factory-agents__line" title={words}>{children ?? words}</span>;
}

/* "Claude · your sign-in · Opus 5.5", with the effort, Ultracode and a Codex
   agent's access on its hover. */
function HarnessLabel({ picks, hover }: { picks: string; hover: string | null }) {
  return <Chip title={hover ?? undefined}>{picks}</Chip>;
}

/* The states a coordinator, and any agent a pause, a Stop or a quit ended,
   resumes from with its note first. */
function resumesFromNote(agent: InboxAgent): boolean {
  return agent.state === 'stopped' || agent.state === 'interrupted'
    || agent.line_code === 'interrupted_step' || agent.line_code === 'transcript_missing';
}

interface RowButtonProps {
  agent: InboxAgent;
  title: string;
  button: AgentButton | null;
  requests: StopRequests;
  /* The first folder Answer's trust question would answer, which names the button. */
  trust: ClaudeTrustWaitFolder | null;
  onAnswer: () => void;
  onResume: (anchor: HTMLElement) => void;
  resuming: boolean;
}

/* The row's one button, 84px wide on every row. */
function RowButton({ agent, title, button, requests, trust, onAnswer, onResume, resuming }: RowButtonProps) {
  const { t } = useTranslation('factoryAgents');
  const { t: factoryT } = useTranslation('factory');
  if (button === null) return null;
  switch (button.kind) {
    case 'answer':
      return <Button size="sm" variant="primary" aria-label={trust ? trustAnswerLabel(factoryT, trust, title) : t('row.answerLabel', { agent: title })}
        onClick={onAnswer}>{t('row.answer')}</Button>;
    case 'resume': {
      const replacement = agent.line_code === 'transcript_missing';
      return <Button size="sm" disabled={resuming} aria-label={replacement ? t('resumeNote.startAgent') : factoryT('agent.resumeAgent', { agent: title })}
        onClick={event => onResume(event.currentTarget)}>{replacement ? t('row.startNew') : factoryT('agent.resume')}</Button>;
    }
    default: return <PauseStopButton button={button} name={title} requests={requests} />;
  }
}

interface RowActionsProps extends RowButtonProps {
  items: readonly MoreMenuItem[];
  /* Whether the row's agent can resume, which the menu offers while the
     button is Answer. */
  resumable: boolean;
  /* End agent and Delete records…, the menu's last group. */
  onEnd: (agent: InboxAgent) => void;
  onDeleteRecords: (agent: InboxAgent) => void;
}

/* The row's button and its menu, on fixed columns. A button that is Answer
   leaves Resume to the menu. The menu's Pause and Stop
   show their hint in Cowork's tooltip bubble left of the menu, and a screen
   reader hears it as the item's description, from the row's hidden copies. */
function RowActions({ items, resumable, onEnd, onDeleteRecords, ...button }: RowActionsProps) {
  const { t } = useTranslation('factoryAgents');
  const { t: factoryT } = useTranslation('factory');
  const { agent, title, requests, onResume, resuming } = button;
  const hintId = useId();
  /* Where Resume's box opens from the menu. */
  const [menu, setMenu] = useState<HTMLSpanElement | null>(null);
  const control = (verb: 'pause' | 'stop', onClick: () => void): MoreMenuItem => ({
    id: verb, label: <Tooltip content={t(`row.${verb}Hint`)} side="left" sideOffset={20}><span className="block">{t('row.' + verb)}</span></Tooltip>,
    aria: { 'aria-label': t('row.' + verb), 'aria-describedby': `${hintId}-${verb}` }, onClick,
  });
  const controls = [
    resumable && button.button?.kind === 'answer' && {
      id: 'resume', label: agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resume'), disabled: resuming, offReason: undefined,
      onClick: () => { if (menu) onResume(menu); },
    },
    offersPause(agent) && control('pause', () => { void requests.pause(); }),
    offersStop(agent) && control('stop', () => { void requests.stop(stopOptions(agent)); }),
  ].filter(item => item !== false);
  const after: MoreMenuItem[] = [
    ...(agent.group !== 'ended' ? [{ id: 'end', label: t('end.confirm'), danger: true, onClick: () => onEnd(agent) }] : []),
    canDeleteRecords(agent)
      ? { id: 'delete-records', label: t('row.deleteRecords'), danger: true, onClick: () => onDeleteRecords(agent) }
      : { id: 'delete-records', label: t('row.deleteRecordsOnceStopped'), disabled: true, offReason: undefined },
  ];
  const divided = [items, controls, after].filter(group => group.length > 0)
    .flatMap((group, at) => at === 0 ? group : [{ id: `divider-${at}`, divider: true }, ...group]);
  return <>
    <span className="factory-agents__act">
      <RowButton {...button} />
      {requests.state === 'accepted' && <StopNowResult state={requests.state} verb={requests.verb} quiet />}
    </span>
    <span ref={setMenu} className="factory-agents__menu">
      <MoreMenu quiet items={divided} label={t('row.menu', { agent: title })} />
      <span id={`${hintId}-pause`} hidden>{t('row.pauseHint')}</span>
      <span id={`${hintId}-stop`} hidden>{t('row.stopHint')}</span>
    </span>
  </>;
}

/* The ids an earlier attempt's row and a head row's button share, so the
   button names the rows it shows. */
export function attemptRowId(listId: string, sessionId: string): string {
  return `${listId}-attempt-${sessionId}`;
}

/* The chips whose own line no tray line replaces. */
const OWN_LINE_CHIPS: ReadonlySet<AgentChipState> = new Set(['needs_you', 'pausing', 'paused']);

export interface AgentRowProps {
  mindsHubAccess?: MindsHubAccess;
  rowRef?: Ref<HTMLDivElement>;
  agent: InboxAgent;
  /* What the agent reads (agentWork). */
  work: AgentWork;
  /* What the step column says (workItemGroups). */
  step: RowStep;
  /* The step's earlier attempts, which the row's button counts. */
  attempts: readonly AgentsAttempt[];
  /* An ended agent in the All view, with no harness label and no button
     (workItemGroups). */
  quiet?: boolean;
  /* An ended agent kept over its sessions, whose name is muted. */
  kept?: boolean;
  /* A session's place under the row it nests under, the agent it was started
     from, and whether its line names that agent (workItemGroups). */
  place?: NestPlace;
  parent?: InboxAgent;
  namesParent?: boolean;
  /* Whether the attempts show under the row. */
  attemptsOpen: boolean;
  onToggleAttempts: () => void;
  /* The id of the list the row and its attempts sit in. */
  listId: string;
  cost: SessionCost | undefined;
  showCost: boolean;
  /* The agent's ask its line names and Answer opens (askBySession). */
  ask: FactoryAsk | undefined;
  now: number;
  /* Cowork's composer catalog, which names an Anton agent's model
     (pickParts), or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* The Live Artifacts the agent's own chat made (agentArtifacts), which an
     Anton row links to. */
  artifacts: readonly ArtifactViewerArtifact[];
  onOpenAgent?: (id: string, terminalOnly?: boolean) => void;
  /* Shows a work item's page with an ask in view, for Answer. */
  onOpenWorkItem?: (workItemId: string, askId?: string) => void;
  /* Shows a Library page, for an Anton row's "Wrote a page" line. */
  onOpenPage: OpenLibraryTab;
  /* Opens an artifact in Cowork's Artifacts view. */
  onOpenArtifact: (artifact: ArtifactViewerArtifact) => void;
  onEnd: (agent: InboxAgent) => void;
  onDeleteRecords: (agent: InboxAgent) => void;
}

export function AgentRow({
  rowRef, agent, work, mindsHubAccess, step, attempts, quiet = false, kept = false, place, parent, namesParent = false, attemptsOpen, onToggleAttempts, listId, cost, showCost, ask, now, models,
  artifacts, onEnd, onDeleteRecords, onOpenAgent, onOpenWorkItem, onOpenPage, onOpenArtifact,
}: AgentRowProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const { state: queues } = useSendQueue();
  const title = agentTitle(t, agent);
  const state = rowStateTime(inbox, agent, work, now, i18n.language);
  /* A tray send the agent reads takes a plain line's place for as long as the
     send stays `read`. An ask, a pause, a Stop and a failure keep their own
     line, since each says more of what the user can do. */
  const reading = trayReadingSince(useOpenTraySends(), agent.session_id);
  const ownLine = OWN_LINE_CHIPS.has(state.chip) || (agent.line_code !== null && STOP_LINES.has(agent.line_code)) || lineTone(agent.line_code) !== 'plain';
  const readingSince = ownLine ? null : reading;
  /* The tray line, about the user's own send, wins over the page an Anton
     agent wrote last. */
  const page = readingSince || state.chip === 'needs_you' ? null : writtenPage(agent);
  const line = readingSince ? t('line.trayWorking', { time: duration(inbox, readingSince, now) })
    : rowLine(t, inbox, agent, { chip: state.chip, ask, step, now, locale: i18n.language,
      ...(parent && { parent: { title: agentTitle(t, parent), named: namesParent } }) });
  const cell: CostCell = showCost ? costCell(agent, cost) : { kind: 'none' };
  const watch = watchLine(t, agent);
  const tools = toolsLine(t, agent);
  const requests = useStopRequests(agent.session_id, agent.state);
  const button = quiet ? null : agentButton(agent, work);

  const open = () => (onOpenAgent ?? openFactoryAgentPage)(agent.session_id);
  const openTerminal = () => onOpenAgent ? onOpenAgent(agent.session_id, true) : openFactoryAgentTerminal(agent.session_id);
  /* A Claude Code agent waiting to trust folders the Project's trust question
     answers one of (trustWaitAnswer) opens that question, which stays open
     whatever the row does meanwhile. */
  const trust = trustWaitAnswer(agent);
  const [answering, setAnswering] = useState(false);
  function answer() {
    if (trust) setAnswering(true);
    else if (terminalPromptLine(t, agent) !== null) openTerminal();
    else if (ask?.work_item_id && onOpenWorkItem) onOpenWorkItem(ask.work_item_id, ask.ask_id);
    else if (opensTerminal(agent)) openTerminal();
    else open();
  }

  const report = useAskForReport(agent);
  const noReport = reportBlock(agent);
  const fromNote = resumesFromNote(agent);
  const resume = useAgentResume();
  const exitResume = useRelaunch(agent.session_id, agent.launch_seq ?? undefined, 'resumeAgent');
  const resumable = !quiet && offersResume(agent);
  const resumeFailed = resumable && !fromNote && exitResume.failed;
  function resumeAgent(anchor: HTMLElement) {
    if (fromNote) void resume.requestResume(agent.session_id, { origin: 'agents', anchor, agentName: title });
    else void exitResume.relaunch();
  }

  const stepWords = stepText(t, step);
  const picks = harnessModel(t, agent, models);
  const hover = pickHover(t, agent);
  const lineWords = page ? t('line.wrotePage', { title: page.title }) : line;
  const second = Boolean(agent.codex_telemetry_missing || watch || mindsHubAccess || tools || artifacts.length > 0 || resumeFailed || report.failure !== null
    || costNotesShow(cell) || requests.state === 'failed' || hasMailStatus(agent) || queueOf(queues, agent.session_id) !== null);
  const detail = second ? <>
    {agent.codex_telemetry_missing && <CodexTelemetryWarning />}
    {watch && <span className="factory-agents__note text-warning-text">{watch}</span>}
    {mindsHubAccess && <MindsHubAccessNotice sessionId={agent.session_id} access={mindsHubAccess} />}
    {tools && <span className="factory-agents__note text-warning-text">{tools}</span>}
    {artifacts.length > 0 && <ArtifactLinks artifacts={artifacts} onOpenArtifact={onOpenArtifact} />}
    {resumeFailed && (exitResume.dependency ? <SkillRefusal {...exitResume.dependency} agent={title} />
      : <span className="factory-agents__note text-danger" role="alert">{resumeFailedLine(exitResume, factoryT)}</span>)}
    <CostNotes cell={cell} />
    {report.failure && <span className="factory-agents__note text-danger" role="alert">{reportFailureLine(t, report.failure, agent)}</span>}
    {requests.state === 'failed' && <StopNowResult state={requests.state} verb={requests.verb} className="factory-agents__note text-danger" />}
    <AgentMailBadge agent={agent} inRow />
    <SendQueueList sessionId={agent.session_id} session={agent} className="factory-agents__queue" />
  </> : undefined;

  return <><DenseRow
    ref={rowRef} role="listitem" tabIndex={rowRef ? -1 : undefined}
    className={cn('factory-agents__row', kept && 'factory-agents__kept', place && 'factory-nest factory-agents__nested')}
    style={place && { '--nest-level': place.level } as CSSProperties}
    data-session-id={agent.session_id}
    onClick={event => { if (!fromControl(event)) open(); }}
    name={<>{place && <NestLines place={place} />}<button type="button" data-item-activator className="factory-agents__name" onClick={open} title={title}
      aria-label={rowLabel({ title, state, step: stepWords, line: lineWords, picks: quiet ? null : [picks, hover].filter(Boolean).join(' · ') })}>{title}</button></>}
    context={<>
      <StateCell state={state} step={stepWords} />
      <span className="factory-agents__context">
        {stepWords && <span className="factory-agents__step">{stepWords}</span>}
        {page ? <PageLine page={page} projectId={agent.project_id} onOpenPage={onOpenPage} />
          : line && <RowLine words={line}>{state.chip === 'needs_you' ? terminalPromptText(t, agent) : null}</RowLine>}
        {attempts.length > 0 && <Button variant="link" className="factory-agents__attempts" aria-expanded={attemptsOpen}
          aria-controls={attemptsOpen ? attempts.map(attempt => attemptRowId(listId, attempt.agent.session_id)).join(' ') : undefined}
          onClick={onToggleAttempts}>{t('attempts.button', { count: attempts.length })}</Button>}
      </span>
    </>}
    chips={quiet ? [] : [<HarnessLabel key="harness" picks={picks} hover={hover} />]}
    time={null}
    trailing={<>
      {showCost && <CostColumn cell={cell} />}
      <RowActions agent={agent} title={title} button={button} requests={requests} trust={trust} onAnswer={answer}
        onResume={resumeAgent} resuming={fromNote ? resume.pending : exitResume.pending} resumable={resumable}
        items={[
          { id: 'open', label: t('row.open'), onClick: open },
          ...(!quiet && hasTerminal(agent) ? [{ id: 'open-terminal', label: factoryT('asks.openTerminal'), onClick: openTerminal }] : []),
          ...(parent && agent.group !== 'ended' ? [{ id: 'send-report', label: askForReportLabel(t, parent),
            disabled: noReport !== null || reportOnItsWay(agent) || report.asking,
            offReason: noReport ? t('session.cannotReport.' + noReport) : reportOnItsWay(agent) ? t('session.waitingForReport') : undefined,
            onClick: () => { void report.ask(); } }] : []),
        ]}
        onEnd={onEnd} onDeleteRecords={onDeleteRecords} />
    </>}
    detail={detail} />{resume.popover}
    {answering && <ClaudeTrustWaitQuestion projectId={agent.project_id} sessionId={agent.session_id} agentName={title}
      onClose={() => setAnswering(false)} />}</>;
}

function CodexTelemetryWarning() {
  const { t } = useTranslation('factory');
  return <span className="factory-agents__note text-warning-text">{t('health.telemetry.codex_not_arriving')}</span>;
}

export interface AttemptRowProps {
  rowRef?: Ref<HTMLDivElement>;
  attempt: AgentsAttempt;
  /* What the attempt's agent reads (agentWork). */
  work: AgentWork;
  /* The step's name, such as "Build". */
  stepTitle: string;
  /* Why the attempt was replaced, or null while the history hasn't said. */
  end: AttemptEnd | null;
  listId: string;
  cost: SessionCost | undefined;
  showCost: boolean;
  now: number;
  onOpenAgent?: (id: string) => void;
}

/* One earlier attempt of a step, nested under the step's row on its columns:
   "Attempt 2", its state and time, why it was replaced with a Send back's
   note, its cost, and Open, which shows the attempt's page. */
export function AttemptRow({ rowRef, attempt, work, stepTitle, end, listId, cost, showCost, now, onOpenAgent }: AttemptRowProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const { agent, number } = attempt;
  const open = () => (onOpenAgent ?? openFactoryAgentPage)(agent.session_id);
  const state = rowStateTime(inbox, agent, work, now, i18n.language);
  const name = t('attempts.name', { number });
  const reason = end ? t('attempts.reasons.' + end.reason) : null;
  const why = [reason, end?.note ? t('attempts.note', { note: end.note }) : null].filter(Boolean).join(' ');
  const records = agent.records_deleted ? t('line.recordsDeleted') : null;
  const line = [why, records].filter(Boolean).join(t('row.separator'));
  const cell: CostCell = showCost ? costCell(agent, cost) : { kind: 'none' };
  const price = cell.kind === 'cost' ? cell.line : null;
  return <DenseRow
    ref={rowRef} id={attemptRowId(listId, agent.session_id)} role="listitem" tabIndex={rowRef ? -1 : undefined}
    className="factory-agents__row factory-agents__attempt"
    data-session-id={agent.session_id}
    onClick={event => { if (!fromControl(event)) open(); }}
    name={<button type="button" data-item-activator className="factory-agents__name" onClick={open}
      aria-label={[stepTitle, rowLabel({ title: name, state, step: reason, line: records, picks: null }), price].filter(Boolean).join(' · ')}>{name}</button>}
    context={<>
      <StateCell state={state} />
      <span className="factory-agents__context">
        {line && <RowLine words={line} />}
      </span>
    </>}
    detail={agent.codex_telemetry_missing && <CodexTelemetryWarning />}
    time={null}
    trailing={<>
      {showCost && <CostColumn cell={cell} />}
      <span className="factory-agents__act">
        <Button size="sm" aria-label={t('attempts.openLabel', { number, agent: stepTitle })} onClick={open}>{t('attempts.open')}</Button>
      </span>
      <span className="factory-agents__menu" aria-hidden="true" />
    </>} />;
}

export interface CoordinatorRowProps {
  mindsHubAccess?: MindsHubAccess;
  rowRef?: Ref<HTMLDivElement>;
  agent: InboxAgent;
  /* Its change card waits on the user, so the row reads Needs you (changeCardCoordinators). */
  changeWaits?: boolean;
  /* The snapshot's open asks. */
  asks?: readonly FactoryAsk[];
  projectName?: (projectId: string) => string | undefined;
  now: number;
  /* Cowork's composer catalog, which names an Anton coordinator's model
     (pickParts), or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* Shows the coordinator's page; without it the row offers no Open. */
  onOpen?: (sessionId: string) => void;
  /* Opens the coordinator's Terminal, for Open Terminal. */
  onOpenAgent?: (id: string, terminalOnly?: boolean) => void;
  onEnd: (agent: InboxAgent) => void;
  onDeleteRecords: (agent: InboxAgent) => void;
}

export function CoordinatorRow({
  rowRef, agent, changeWaits = false, asks = [], mindsHubAccess, projectName, now, models, onOpen, onOpenAgent, onEnd, onDeleteRecords,
}: CoordinatorRowProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const { state: queues } = useSendQueue();
  const title = inbox('agents.coordinator');
  const watch = watchLine(t, agent);
  const resume = useAgentResume();
  const requests = useStopRequests(agent.session_id, agent.state);
  const work = coordinatorWork(agent, changeWaits, asks);
  const state = rowStateTime(inbox, agent, work, now, i18n.language);
  const wanted = agentButton(agent, work);
  const button = wanted?.kind === 'pause' || wanted?.kind === 'resume' && !resumesFromNote(agent) ? null : wanted;
  const ask = askBySession(asks).get(agent.session_id)
    ?? (changeWaits ? asks.find(open => isWaitingChangeCard(open) && open.project_id === agent.project_id) : undefined);
  const line = rowLine(t, inbox, agent, { chip: state.chip, ask, step: null, now, locale: i18n.language });
  const openTerminal = () => onOpenAgent ? onOpenAgent(agent.session_id, true) : openFactoryAgentTerminal(agent.session_id);
  const trust = trustWaitAnswer(agent);
  const [answering, setAnswering] = useState(false);
  function answer() {
    if (trust) setAnswering(true);
    /* Its page's Chat alone shows a change card. */
    else if (terminalPromptLine(t, agent) === null && ask && isWaitingChangeCard(ask) && onOpen) onOpen(agent.session_id);
    else if (opensTerminal(agent) || !onOpen) openTerminal();
    else onOpen(agent.session_id);
  }
  const project = projectName?.(agent.project_id);
  const projectWords = project ? t('coordinator.project', { name: project }) : null;
  const picks = harnessModel(t, agent, models);
  const hover = pickHover(t, agent);
  const second = Boolean(agent.codex_telemetry_missing || watch || mindsHubAccess || requests.state === 'failed' || hasMailStatus(agent)
    || queueOf(queues, agent.session_id) !== null);
  return <><DenseRow
    ref={rowRef} role="listitem" tabIndex={rowRef ? -1 : undefined}
    className="factory-agents__row factory-agents__coordinator"
    data-session-id={agent.session_id}
    onClick={event => { if (onOpen && !fromControl(event)) onOpen(agent.session_id); }}
    name={onOpen
      ? <button type="button" data-item-activator className="factory-agents__name" onClick={() => onOpen(agent.session_id)}
        aria-label={t('coordinator.openLabel', { details: [state.word, state.time, projectWords, line, picks, hover].filter(Boolean).join(' · ') })}>
        {title}
      </button>
      : <span data-item-activator tabIndex={-1}>{title}</span>}
    context={<>
      <StateCell state={state} step={projectWords} />
      <span className="factory-agents__context">
        {projectWords && <span className="factory-agents__step">{projectWords}</span>}
        {line && <RowLine words={line}>{state.chip === 'needs_you' ? terminalPromptText(t, agent) : null}</RowLine>}
      </span>
    </>}
    chips={[<HarnessLabel key="harness" picks={picks} hover={hover} />]}
    time={null}
    trailing={<RowActions agent={agent} title={title} button={button} requests={requests} trust={trust} onAnswer={answer}
      onResume={anchor => { void resume.requestResume(agent.session_id, { origin: 'agents', anchor, agentName: title }); }} resuming={resume.pending} resumable={offersResume(agent) && resumesFromNote(agent)}
      items={[
        ...(onOpen ? [{ id: 'open', label: t('row.open'), onClick: () => onOpen(agent.session_id) }] : []),
        ...(hasTerminal(agent) ? [{ id: 'open-terminal', label: factoryT('asks.openTerminal'), onClick: openTerminal }] : []),
      ]}
      onEnd={onEnd} onDeleteRecords={onDeleteRecords} />}
    detail={second ? <>
      {agent.codex_telemetry_missing && <CodexTelemetryWarning />}
      {watch && <span className="factory-agents__note text-warning-text">{watch}</span>}
      {mindsHubAccess && <MindsHubAccessNotice sessionId={agent.session_id} access={mindsHubAccess} />}
      {requests.state === 'failed' && <StopNowResult state={requests.state} verb={requests.verb} className="factory-agents__note text-danger" />}
      <AgentMailBadge agent={agent} inRow />
      <SendQueueList sessionId={agent.session_id} session={agent} className="factory-agents__queue" />
    </> : undefined} />{resume.popover}
    {answering && <ClaudeTrustWaitQuestion projectId={agent.project_id} sessionId={agent.session_id} agentName={title}
      onClose={() => setAnswering(false)} />}</>;
}
