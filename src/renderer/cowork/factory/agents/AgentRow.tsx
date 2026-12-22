/*
 * One agent in the Agents list, as Factory's dense row on one set of columns:
 * its state dot and its kind's name, its state in a word with one time
 * ("Waiting on you · 34 min", and the date once a day has passed), its step,
 * then its chips (the harness and model, the effort meter, Ultracode, a Codex
 * agent's access mode and its open asks), Open Terminal while it waits on a
 * prompt in its terminal, Resume, its cost with Show cost on, and its "⋮"
 * menu. The row's work item is its group's bar, so the row doesn't name it.
 * The row grows a second line only for what the columns can't say: what
 * Cowork can't see of the agent, what it started without, its state's own
 * line with Stop now or Force stop beside it, or with Answer while a Claude
 * Code agent waits to trust folders the Project's trust question answers one
 * of (ClaudeTrustWaitQuestion), or "Working on your notes,
 * from the tray · 3 min" in a plain line's place while a tray send to the
 * agent is `read` (trayReadingSince), its records line, the cost's notes, a
 * stop request's answer and what waits to be typed into its tab.
 *
 * A step that ran more than once has one row, for its newest agent, and a
 * small button after its step, "2 earlier attempts". Open, it lists each
 * earlier attempt under the row, newest first, as a nested row: "Attempt 2",
 * its state and time, why it was replaced with a Send back's note, Open and
 * its cost. An attempt has no chips and no menu.
 *
 * An Anton agent that works or idles names the latest Library page its
 * session wrote in place of its state's line, "Wrote a page: Retry limits in
 * our other jobs · Open", in the progress tone, and Open shows the page in
 * the Library. Under it, its own line lists a link to each Live Artifact its
 * chat made, "Artifacts: Sync dashboard", and a link opens that artifact in
 * Cowork's Artifacts view.
 *
 * The name opens the agent's page, and so does a press on the row outside its
 * buttons. The menu offers Open, Stop, Stop now, End agent and Delete
 * records…, which stays off while the agent runs. Stop's item says on hover
 * that the agent writes a note on where it is, then stops, and keyboard and
 * screen-reader users get the same words as its description. A row that
 * already took Stop offers no second one.
 *
 * The coordinator's row is one line in the coordinator's group on the same
 * columns: "Coordinator", its state and time, its project where a step
 * would read, its harness and model, its effort meter and Open, which shows
 * its page and sits at the row's end, since the row has no cost and no menu.
 * A stopped coordinator says how it stopped on a second line, and one whose
 * stop hasn't finished shows the stop's line there, with Stop now or Force
 * stop beside it and the request's answer under it. One that waits to trust
 * a folder names it there, with Answer as an agent's row offers it. Its dot
 * shows its state, and it draws no box.
 */
import { useId, useState, type MouseEvent, type ReactNode, type Ref } from 'react';
import { ChevronDown, ChevronRight, Terminal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { cn } from '../../lib/cn';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { displayTitle } from '../../components/artifacts/ArtifactIcon';
import type { StatusTone } from '../../components/collection/StatusDot';
import { OverflowMenu } from '../../components/OverflowMenu';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Tooltip } from '../../components/ui/Tooltip';
import type { MenuItem } from '../../components/ui/Menu';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { MindsHubAccessNotice, type MindsHubAccess } from '../agent/MindsHubAccess';
import { ClaudeTrustWaitQuestion } from '../projects/ClaudeTrustWait';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { useAgentResume } from '../resume/AgentResume';
import { SkillRefusal } from '../launch/LaunchChecks';
import { resumeFailedLine } from '../agent/resumeFailedLine';
import { useRelaunch } from '../agent/useRelaunch';
import type { AgentLatestPage } from '../../../../shared/factory-contract';
import { isWaitingChangeCard } from '../../../../shared/factory-notifications';
import type { FactoryAsk } from '../asks/types';
import type { AgentGroup, InboxAgent, SessionCost } from '../inbox/inboxModel';
import { AgentMailBadge, hasMailStatus } from '../agent/AgentMailBadge';
import { duration } from '../inbox/inboxLabels';
import type { OpenLibraryTab } from '../library/LibraryPage';
import { AccessChip, AttentionChip, DenseRow, EffortChip, PropertyChip, UltracodeChip, type DotState, type RowChips } from '../parts';
import { trayReadingSince, useOpenTraySends } from '../library/openTraySends';
import { queueOf, useSendQueue } from '../queue/sendQueueStore';
import { SendQueueList } from '../queue/SendQueueList';
import { StopNowResult, useStopRequests, type StopNowOptions, type StopNowState } from '../useStopNow';
import {
  agentTitle, costAlone, costCell, harnessModel, lineTone, offersStop, offersStopNow, recordsLine, rowLabel, rowStateTime, stateLine,
  stateWord, stepText, STOP_LINES, stopLineAction, toolsLine, trustWaitFolder, watchLine, writtenPage, type CostCell, type LineTone, type StateTime,
  type StopLineAction,
} from './agentsLabels';
import { canDeleteRecords, coordinatorOf, type AgentsAttempt, type RowStep } from './agentsModel';
import { terminalPromptText, trustAnswerLabel, trustWaitAnswer } from './terminalPromptText';
import type { AttemptEnd } from './attemptReasons';
import './agents-list.css';

export const GROUP_TONES: Record<AgentGroup, StatusTone> = {
  needs_you: 'warning', working: 'accent', idle: 'muted', stopped: 'muted', ended: 'muted',
};

/* A state line's ink by its tone. The boards draw the start and stop lines in
   a light cyan that no token holds, so it mixes the accent toward the ink: it
   follows a custom accent, and in the light theme it darkens with the ink. */
export const TONE_INK: Record<LineTone, string> = {
  plain: 'text-ink-2',
  prompt: 'text-warning-text',
  progress: 'text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]',
  failure: 'text-danger',
};

/* Each group's dot, as its group bar shows it. */
const GROUP_DOTS: Record<AgentGroup, DotState> = {
  needs_you: 'needs_you', working: 'working', idle: 'idle', stopped: 'stopped', ended: 'done',
};

/* A row's dot: its group's, except that a failed agent shows Failed's red
   dot in whichever group the sidecar files it. */
export function agentDot(agent: InboxAgent): DotState {
  return agent.state === 'failed' ? 'failed' : GROUP_DOTS[agent.group];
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

/* A coordinator row's dot: needs you while its change card waits, else its own. */
function coordinatorDot(agent: InboxAgent, changeWaits: boolean): DotState {
  return changeWaits ? 'needs_you' : agentDot(agent);
}

/* The Coordinator group bar's dot, from its coordinators: needs you when any
   needs the user, else working when any works, else the first one's. So a
   second project's coordinator that waits on the user shows on the bar. */
export function coordinatorsDot(coordinators: readonly InboxAgent[], changeWaits: ReadonlySet<string> = new Set()): DotState {
  const dots = coordinators.map(agent => coordinatorDot(agent, changeWaits.has(agent.session_id)));
  return dots.includes('needs_you') ? 'needs_you' : dots.includes('working') ? 'working' : dots[0];
}

/* A row whose agent waits on a prompt in its terminal offers Open Terminal. */
export function opensTerminal(agent: InboxAgent): boolean {
  return agent.watch_action_code === 'open_terminal' || agent.action_code === 'open_terminal';
}

/* A press on the row opens the agent, unless it landed on one of the row's
   own controls: a button, a chip with a tip, the menu or the queue. */
function fromControl(event: MouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement;
  return target.closest('button, a, input, textarea, [role="menuitem"], [tabindex="0"], .factory-send-queue') !== null;
}

/* The cost's notes on the second line with Show cost on: "cost unavailable",
   or its conversations, the models that served it and its unpriced requests.
   The cost itself sits in its column after the time. */
function CostNotes({ cell }: { cell: CostCell }) {
  const { t, i18n } = useTranslation('factoryAgents');
  if (cell.kind === 'unavailable') return <span className="factory-agents__line text-ink-3">{t('cost.unavailable')}</span>;
  if (cell.kind !== 'cost') return null;
  const models = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(cell.servedBy);
  const text = [
    cell.servedBy.length > 0 ? t('cost.servedBy', { models }) : null,
    cell.unpriced > 0 ? t('cost.unpriced', { count: cell.unpriced }) : null,
  ].filter(Boolean).join(' · ');
  if (!text && cell.conversations === null) return null;
  return <span className="factory-agents__line inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-ink-3">
    {cell.conversations !== null && <Badge size="sm" variant="muted">{t('cost.conversations', { count: cell.conversations })}</Badge>}
    {text && <span>{text}</span>}
  </span>;
}

function costNotesShow(cell: CostCell): boolean {
  if (cell.kind === 'unavailable') return true;
  return cell.kind === 'cost' && (cell.conversations !== null || cell.servedBy.length > 0 || cell.unpriced > 0);
}

interface PageLineProps {
  page: AgentLatestPage;
  projectId: string;
  onOpenPage: OpenLibraryTab;
}

/* An Anton row's line for the latest Library page its session wrote, in the
   progress tone: "Wrote a page: Retry limits in our other jobs · Open". Open
   shows the page in the Library, or in the other pane with Cmd or Ctrl held,
   as a finding's link on the work item page does. */
function PageLine({ page, projectId, onOpenPage }: PageLineProps) {
  const { t } = useTranslation('factoryAgents');
  return <span className={cn('factory-agents__line', TONE_INK.progress)}>
    {t('line.wrotePage', { title: page.title })}{t('row.separator')}
    <button type="button" className="factory-agents__link" aria-label={t('row.openPage', { title: page.title })}
      onClick={event => onOpenPage({ id: page.page_id, title: page.title, projectId }, event.metaKey || event.ctrlKey)}>
      {t('row.open')}
    </button>
  </span>;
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
  return <span className="factory-agents__line text-ink-2">
    {t('row.artifacts')}{' '}
    <span role="list" aria-label={t('row.artifacts')}>
      {artifacts.map((artifact, index) => <span role="listitem" key={artifact.path ?? index}>
        {index > 0 && <span aria-hidden="true">{t('row.separator')}</span>}
        <button type="button" className="factory-agents__link" onClick={() => onOpenArtifact(artifact)}>{displayTitle(artifact)}</button>
      </span>)}
    </span>
  </span>;
}

/* A state word's ink: amber while the agent waits on the user, the progress
   ink while it works, red once it failed, and the second ink otherwise. */
function stateInk(agent: InboxAgent, needsYou = agent.group === 'needs_you'): string {
  if (needsYou) return 'text-warning-text';
  if (agent.state === 'failed') return 'text-danger';
  return agent.group === 'working' ? TONE_INK.progress : 'text-ink-2';
}

/* The state column: the state's word, then the one time, with the full date
   and time on hover. The word is a span, since the dark theme draws every
   <b> in the first ink, whatever its class. An agent at a usage limit may say
   when it last sent anything (rowStateTime), so its cell can grow past the
   column (agents-list.css). */
function StateCell({ agent, state, ink }: { agent: InboxAgent; state: StateTime; ink: string }) {
  const { t } = useTranslation('factoryAgents');
  return <span className={cn('factory-agents__state', agent.line_code === 'limit_reached' && 'factory-agents__state--limited')} title={state.title}>
    <span className={cn('factory-agents__word', ink)}>{state.word}</span>{t('row.separator')}{state.time}
  </span>;
}

export interface StopLineButtonProps {
  action: StopLineAction;
  /* The state of the agent's latest stop request (useStopRequests). */
  state: StopNowState;
  onStop: (options: StopNowOptions) => void;
}

/* The button beside a row's line, Stop now or Force stop, which stays off
   while the agent's stop request is out. It keeps its width, so a long line
   beside it wraps or ends in an ellipsis and never squeezes its words. */
export function StopLineButton({ action, state, onStop }: StopLineButtonProps) {
  const { t } = useTranslation('factory');
  return <Button size="xs" className="flex-none" disabled={state === 'sending'} onClick={() => onStop(action.options)}>{t(action.labelKey)}</Button>;
}

/* The ids an earlier attempt's row and a head row's button share, so the
   button names the rows it shows. */
export function attemptRowId(listId: string, sessionId: string): string {
  return `${listId}-attempt-${sessionId}`;
}

export interface AgentRowProps {
  mindsHubAccess?: MindsHubAccess;
  rowRef?: Ref<HTMLDivElement>;
  agent: InboxAgent;
  /* What the step column says (workItemGroups). */
  step: RowStep;
  /* The step's earlier attempts, which the row's button counts. */
  attempts: readonly AgentsAttempt[];
  /* An ended agent in the All view: its name and state in the muted ink,
     with no chips, no Open Terminal and no Resume (workItemGroups). */
  quiet?: boolean;
  /* Whether the attempts show under the row. */
  attemptsOpen: boolean;
  onToggleAttempts: () => void;
  /* The id of the list the row and its attempts sit in. */
  listId: string;
  cost: SessionCost | undefined;
  showCost: boolean;
  /* The agent's open asks (openAsksBySession). */
  asks: number;
  now: number;
  /* Cowork's composer catalog, which names an Anton agent's model
     (pickParts), or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* The Live Artifacts the agent's own chat made (agentArtifacts), which an
     Anton row links to. */
  artifacts: readonly ArtifactViewerArtifact[];
  onOpenAgent?: (id: string, terminalOnly?: boolean) => void;
  /* Shows a Library page, for an Anton row's "Wrote a page" line. */
  onOpenPage: OpenLibraryTab;
  /* Opens an artifact in Cowork's Artifacts view. */
  onOpenArtifact: (artifact: ArtifactViewerArtifact) => void;
  onEnd: (agent: InboxAgent) => void;
  onDeleteRecords: (agent: InboxAgent) => void;
}

export function AgentRow({
  rowRef, agent, mindsHubAccess, step, attempts, quiet = false, attemptsOpen, onToggleAttempts, listId, cost, showCost, asks, now, models,
  artifacts, onEnd, onDeleteRecords, onOpenAgent, onOpenPage, onOpenArtifact,
}: AgentRowProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const { state: queues } = useSendQueue();
  const title = agentTitle(t, agent);
  /* A tray send the agent reads takes a plain state line's place, in the
     progress tone, for as long as the send stays `read`. A prompt in the
     agent's terminal, a stop under way and a failure keep their own line,
     since each asks more of the user than the tray line does. */
  const reading = trayReadingSince(useOpenTraySends(), agent.session_id);
  const readingSince = reading && lineTone(agent.line_code) === 'plain' ? reading : null;
  const state = rowStateTime(t, inbox, agent, now, i18n.language);
  const ownLine = readingSince ? t('line.trayWorking', { time: duration(inbox, readingSince, now) })
    : stateLine(t, inbox, agent, now, i18n.language);
  /* A line that only repeats the state's word, as a plain "Failed" does, adds nothing under it. */
  const line = ownLine === state.word ? null : ownLine;
  /* A prompt's line, which no tray line replaces, sets a trust wait's folder path in code type. */
  const lineText = terminalPromptText(t, agent) ?? line;
  const tone: LineTone = readingSince ? 'progress' : lineTone(agent.line_code);
  /* The tray line, about the user's own send, wins over the page an Anton
     agent wrote last. */
  const page = readingSince ? null : writtenPage(agent);
  const records = recordsLine(t, agent);
  const cell: CostCell = showCost ? costCell(agent, cost) : { kind: 'none' };
  const watch = watchLine(t, agent);
  const tools = toolsLine(t, agent);
  const terminal = !quiet && opensTerminal(agent);
  const open = () => (onOpenAgent ?? openFactoryAgentPage)(agent.session_id);
  const terminalAction = () => onOpenAgent ? onOpenAgent(agent.session_id, true) : openFactoryAgentTerminal(agent.session_id);
  const { state: stopState, stop, stopNow } = useStopRequests(agent.session_id);
  const stopHintId = useId();
  const stoppable = offersStop(agent);
  const items: MenuItem[] = [{ id: 'open', label: t('row.open'), onClick: open }];
  if (stoppable) {
    /* The hint shows in Cowork's tooltip bubble, left of the menu, as the
       board draws it, on hover. Keyboard and screen-reader users hear it as
       the item's description, from the row's hidden copy. */
    items.push({ id: 'stop', label: <Tooltip content={t('row.stopHint')} side="left" sideOffset={20}><span className="block">{t('row.stop')}</span></Tooltip>,
      aria: { 'aria-label': t('row.stop'), 'aria-describedby': stopHintId }, onClick: () => { void stop(); } });
  }
  if (offersStopNow(agent)) items.push({ id: 'stop-now', label: factoryT('stop.actions.stop_now'), onClick: () => { void stopNow(); } });
  if (agent.group !== 'ended') items.push({ id: 'end', label: t('end.confirm'), danger: true, onClick: () => onEnd(agent) });
  items.push({ id: 'records-divider', divider: true }, canDeleteRecords(agent)
    ? { id: 'delete-records', label: t('row.deleteRecords'), danger: true, onClick: () => onDeleteRecords(agent) }
    : { id: 'delete-records', label: t('row.deleteRecordsOnceStopped'), disabled: true });
  const lineAction = stopLineAction(agent.action_code);
  /* Answer, beside the line of a Claude Code agent waiting to trust folders
     the Project's trust question answers one of (trustWaitAnswer). The
     question stays open whatever the line does meanwhile. */
  const answerFolder = quiet ? null : trustWaitAnswer(agent);
  const [answering, setAnswering] = useState(false);

  const stepWords = stepText(t, step);
  const picks = harnessModel(t, agent, models);
  const chips = [
    <NarrowDrops key="harness" step={3}>
      <PropertyChip icon={Terminal}>{picks}</PropertyChip>
    </NarrowDrops>,
    <NarrowDrops key="effort" step={2}><EffortChip harness={agent.harness} level={agent.pick?.effort} /></NarrowDrops>,
    <NarrowDrops key="mode" step={1}>{agent.harness === 'codex_engine'
      ? <AccessChip harness={agent.harness} mode={agent.permission_mode} />
      : <UltracodeChip harness={agent.harness} on={agent.pick?.ultracode === true} />}</NarrowDrops>,
    <AttentionChip key="asks" count={asks} />,
  ] as const satisfies RowChips;

  const resumable = !quiet && agent.action_code === 'resume' && !agent.records_deleted;
  const noteResume = agent.state === 'stopped' || agent.state === 'interrupted'
    || agent.line_code === 'interrupted_step' || agent.line_code === 'transcript_missing';
  const resume = useAgentResume();
  const exitResume = useRelaunch(agent.session_id, agent.launch_seq ?? undefined, 'resumeAgent');
  const resumeFailed = resumable && !noteResume && exitResume.failed;

  const queued = queueOf(queues, agent.session_id) !== null;
  const stopAnswered = stopState === 'accepted' || stopState === 'failed';
  const second = Boolean(agent.codex_telemetry_missing || watch || mindsHubAccess || tools || line || page || artifacts.length > 0 || resumeFailed || records
    || costNotesShow(cell) || stopAnswered || hasMailStatus(agent) || queued);
  const detail = second ? <>
    {agent.codex_telemetry_missing && <CodexTelemetryWarning />}
    {watch && <span className="factory-agents__line text-ink-2">{watch}</span>}
    {mindsHubAccess && <MindsHubAccessNotice sessionId={agent.session_id} access={mindsHubAccess} />}
    {tools && <span className="factory-agents__line text-ink-2">{tools}</span>}
    {page ? <PageLine page={page} projectId={agent.project_id} onOpenPage={onOpenPage} />
      : line && <span className="inline-flex min-w-0 max-w-full items-center gap-2">
        <span className={cn('factory-agents__line', TONE_INK[tone])} data-tray-reading={readingSince ? '' : undefined}>{lineText}</span>
        {answerFolder && <Button size="xs" className="shrink-0" aria-label={trustAnswerLabel(factoryT, answerFolder, title)}
          onClick={() => setAnswering(true)}>{factoryT('claudeTrust.row.answer')}</Button>}
        {lineAction && <StopLineButton action={lineAction} state={stopState} onStop={options => { void stopNow(options); }} />}
      </span>}
    {artifacts.length > 0 && <ArtifactLinks artifacts={artifacts} onOpenArtifact={onOpenArtifact} />}
    {resumeFailed && (exitResume.dependency ? <SkillRefusal {...exitResume.dependency} agent={title} />
      : <span className="factory-agents__line text-danger" role="alert">{resumeFailedLine(exitResume, factoryT)}</span>)}
    {records && <span className="factory-agents__line text-ink-2">{records}</span>}
    <CostNotes cell={cell} />
    <StopNowResult state={stopState} className="factory-agents__line text-ink-3" />
    <AgentMailBadge agent={agent} />
    <SendQueueList sessionId={agent.session_id} session={agent} className="factory-agents__queue" />
  </> : undefined;

  return <><DenseRow
    ref={rowRef} role="listitem" tabIndex={rowRef ? -1 : undefined}
    className={cn('factory-agents__row', quiet && 'factory-agents__row--quiet')}
    data-session-id={agent.session_id}
    onClick={event => { if (!fromControl(event)) open(); }}
    state={agentDot(agent)}
    name={<button type="button" data-item-activator className="factory-agents__name" onClick={open} title={title}
      aria-label={rowLabel({ title, state, step: stepWords, picks })}>{title}</button>}
    context={<>
      <StateCell agent={agent} state={state} ink={quiet ? 'text-ink-3' : stateInk(agent)} />
      <span className="factory-agents__step">
        {stepWords && <span className="factory-agents__step-text">{stepWords}</span>}
        {attempts.length > 0 && <Button size="xs" className="factory-agents__attempts" aria-expanded={attemptsOpen}
          aria-controls={attemptsOpen ? attempts.map(attempt => attemptRowId(listId, attempt.agent.session_id)).join(' ') : undefined}
          onClick={onToggleAttempts}>
          {t('attempts.button', { count: attempts.length })}
          <Icon of={attemptsOpen ? ChevronDown : ChevronRight} size={12} />
        </Button>}
      </span>
    </>}
    chips={quiet ? [] : chips}
    time={null}
    trailing={<>
      <span className="factory-agents__buttons">
        {terminal && <Button size="xs" onClick={terminalAction}>{factoryT('asks.openTerminal')}</Button>}
        {resumable && <Button size="xs" disabled={noteResume ? resume.pending : exitResume.pending}
          aria-label={agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resumeAgent', { agent: title })}
          onClick={event => {
            event.stopPropagation();
            if (noteResume) void resume.requestResume(agent.session_id, { origin: 'agents', anchor: event.currentTarget, agentName: title });
            else void exitResume.relaunch();
          }}>{agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resume')}</Button>}
      </span>
      {showCost && <span className="factory-agents__cost">{!agent.records_deleted && cell.kind === 'cost' ? cell.line : null}</span>}
      <span className="factory-agents__menu">
        <OverflowMenu items={items} label={t('row.menu', { agent: title })} ariaLabel={t('row.actions')} />
        {stoppable && <span id={stopHintId} hidden>{t('row.stopHint')}</span>}
      </span>
    </>}
    detail={detail} />{resume.popover}
    {answering && <ClaudeTrustWaitQuestion projectId={agent.project_id} sessionId={agent.session_id} agentName={title}
      onClose={() => setAnswering(false)} />}</>;
}

/* A chip the row gives up in a narrow list (agents-list.css): step 1, the
   access or Ultracode chip, goes first, then step 2, effort, then step 3,
   the harness and model. The open asks' chip always stays. The wrapper
   draws no box of its own. */
function NarrowDrops({ step, children }: { step: 1 | 2 | 3; children: ReactNode }) {
  return <span className="factory-agents__drops" data-drop={step}>{children}</span>;
}

function CodexTelemetryWarning() {
  const { t } = useTranslation('factory');
  return <span className="factory-agents__line text-warning-text">{t('health.telemetry.codex_not_arriving')}</span>;
}

export interface AttemptRowProps {
  rowRef?: Ref<HTMLDivElement>;
  attempt: AgentsAttempt;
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
   note, Open, which shows the attempt's page, and its cost. */
export function AttemptRow({ rowRef, attempt, stepTitle, end, listId, cost, showCost, now, onOpenAgent }: AttemptRowProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const { agent, number } = attempt;
  const open = () => (onOpenAgent ?? openFactoryAgentPage)(agent.session_id);
  const state = rowStateTime(t, inbox, agent, now, i18n.language);
  const name = t('attempts.name', { number });
  const reason = end ? t('attempts.reasons.' + end.reason) : null;
  const price = showCost && cost && !cost.cost_unavailable && !agent.records_deleted ? costAlone(cost) : null;
  return <DenseRow
    ref={rowRef} id={attemptRowId(listId, agent.session_id)} role="listitem" tabIndex={rowRef ? -1 : undefined}
    className="factory-agents__row factory-agents__attempt"
    data-session-id={agent.session_id}
    onClick={event => { if (!fromControl(event)) open(); }}
    name={<button type="button" data-item-activator className="factory-agents__name" onClick={open}
      aria-label={[stepTitle, rowLabel({ title: name, state, step: reason, picks: null }), price].filter(Boolean).join(' · ')}>{name}</button>}
    context={<>
      <StateCell agent={agent} state={state} ink={stateInk(agent)} />
      <span className="factory-agents__step">
        {reason && <span className="factory-agents__reason">{reason}</span>}
        {end?.note && <span className="factory-agents__step-text">{t('attempts.note', { note: end.note })}</span>}
      </span>
    </>}
    detail={agent.codex_telemetry_missing && <CodexTelemetryWarning />}
    time={null}
    trailing={<>
      <span className="factory-agents__buttons">
        <Button size="xs" aria-label={t('attempts.openLabel', { number, agent: stepTitle })} onClick={open}>{t('attempts.open')}</Button>
      </span>
      {showCost && <span className="factory-agents__cost">{price}</span>}
      <span className="factory-agents__menu" aria-hidden="true" />
    </>} />;
}

export interface CoordinatorRowProps {
  mindsHubAccess?: MindsHubAccess;
  rowRef?: Ref<HTMLDivElement>;
  agent: InboxAgent;
  /* Its change card waits on the user, so the row reads Waiting on you (changeCardCoordinators). */
  changeWaits?: boolean;
  projectName?: (projectId: string) => string | undefined;
  now: number;
  /* Cowork's composer catalog, which names an Anton coordinator's model
     (pickParts), or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* Shows the coordinator's page; without it the row offers no Open. */
  onOpen?: (sessionId: string) => void;
  /* Opens the coordinator's Terminal, for Open Terminal. */
  onOpenAgent?: (id: string, terminalOnly?: boolean) => void;
}

export function CoordinatorRow({
  rowRef, agent, changeWaits = false, mindsHubAccess, projectName, now, models, onOpen, onOpenAgent,
}: CoordinatorRowProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const { state: queues } = useSendQueue();
  const watch = watchLine(t, agent);
  const resume = useAgentResume();
  const resumable = agent.action_code === 'resume' && !agent.records_deleted
    && (agent.state === 'stopped' || agent.state === 'interrupted' || agent.line_code === 'interrupted_step' || agent.line_code === 'transcript_missing');
  const terminal = opensTerminal(agent);
  const terminalAction = () => onOpenAgent ? onOpenAgent(agent.session_id, true) : openFactoryAgentTerminal(agent.session_id);
  /* A coordinator whose change card waits reads as one that waits on the user, as its dot shows. */
  const time = rowStateTime(t, inbox, agent, now, i18n.language);
  const state: StateTime = changeWaits ? { ...time, word: stateWord(t, { state: agent.state, group: 'needs_you' }) } : time;
  /* A stopped coordinator's own line, such as how it was interrupted or that
     it wrote its note, which its state's word alone doesn't say. A restored
     coordinator whose quit cut its step reads Idle and asks to continue. One
     whose stop hasn't finished shows the stop's line in whichever state the
     stop left it, with the row's action beside it, as an agent's row does. */
  const stopLine = agent.line_code !== null && STOP_LINES.has(agent.line_code);
  /* A coordinator at Claude Code's folder-trust prompt whose spawn named the
     folder reads as an agent's row does: the folder, its path in code type
     where it is one (terminalPromptText), with Answer beside it while the
     Project's trust question answers a folder it waits on (trustWaitAnswer). */
  const ownLine = stopLine || agent.group === 'stopped' || agent.line_code === 'interrupted_step';
  const line = trustWaitFolder(agent) !== null ? terminalPromptText(t, agent)
    : ownLine ? stateLine(t, inbox, agent, now, i18n.language) : null;
  const answerFolder = trustWaitAnswer(agent);
  const [answering, setAnswering] = useState(false);
  const lineAction = stopLineAction(agent.action_code);
  const { state: stopState, stopNow } = useStopRequests(agent.session_id);
  const stopAnswered = stopState === 'accepted' || stopState === 'failed';
  const records = recordsLine(t, agent);
  const project = projectName?.(agent.project_id);
  const projectWords = project ? t('coordinator.project', { name: project }) : null;
  const picks = harnessModel(t, agent, models);
  const title = inbox('agents.coordinator');
  const second = Boolean(agent.codex_telemetry_missing || watch || mindsHubAccess || line || records || stopAnswered || hasMailStatus(agent)
    || queueOf(queues, agent.session_id) !== null);
  return <><DenseRow
    ref={rowRef} role="listitem" tabIndex={rowRef ? -1 : undefined}
    className="factory-agents__row factory-agents__coordinator"
    data-session-id={agent.session_id}
    onClick={event => { if (onOpen && !fromControl(event)) onOpen(agent.session_id); }}
    state={coordinatorDot(agent, changeWaits)}
    name={onOpen
      ? <button type="button" data-item-activator className="factory-agents__name" onClick={() => onOpen(agent.session_id)}
        aria-label={t('coordinator.openLabel', { details: [state.word, state.time, projectWords, picks].filter(Boolean).join(' · ') })}>
        {title}
      </button>
      : <span data-item-activator tabIndex={-1}>{title}</span>}
    context={<>
      <StateCell agent={agent} state={state} ink={stateInk(agent, changeWaits || agent.group === 'needs_you')} />
      <span className="factory-agents__step">
        {projectWords && <span className="factory-agents__step-text">{projectWords}</span>}
      </span>
    </>}
    chips={[
      <NarrowDrops key="harness" step={3}><PropertyChip icon={Terminal}>{picks}</PropertyChip></NarrowDrops>,
      <NarrowDrops key="effort" step={2}><EffortChip harness={agent.harness} level={agent.pick?.effort} /></NarrowDrops>,
    ]}
    time={null}
    trailing={<span className="factory-agents__buttons factory-agents__buttons--end">
        {terminal && <Button size="xs" onClick={terminalAction}>{factoryT('asks.openTerminal')}</Button>}
        {resumable && <Button size="xs" disabled={resume.pending}
          aria-label={agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resumeAgent', { agent: title })}
          onClick={event => { event.stopPropagation(); void resume.requestResume(agent.session_id, { origin: 'agents', anchor: event.currentTarget, agentName: title }); }}>
          {agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resume')}
        </Button>}
        {onOpen && <Button size="xs" onClick={() => onOpen(agent.session_id)}>{t('row.open')}</Button>}
      </span>}
    detail={second ? <>
      {agent.codex_telemetry_missing && <CodexTelemetryWarning />}
      {watch && <span className="factory-agents__line text-ink-2">{watch}</span>}
      {mindsHubAccess && <MindsHubAccessNotice sessionId={agent.session_id} access={mindsHubAccess} />}
      {line && <span className="inline-flex min-w-0 max-w-full items-center gap-2">
        <span className={cn('factory-agents__line', TONE_INK[lineTone(agent.line_code)])}>{line}</span>
        {answerFolder && <Button size="xs" className="shrink-0" aria-label={trustAnswerLabel(factoryT, answerFolder, title)}
          onClick={() => setAnswering(true)}>{factoryT('claudeTrust.row.answer')}</Button>}
        {lineAction && <StopLineButton action={lineAction} state={stopState} onStop={options => { void stopNow(options); }} />}
      </span>}
      {records && <span className="factory-agents__line text-ink-2">{records}</span>}
      <StopNowResult state={stopState} className="factory-agents__line text-ink-3" />
      <AgentMailBadge agent={agent} />
      <SendQueueList sessionId={agent.session_id} session={agent} className="factory-agents__queue" />
    </> : undefined} />{resume.popover}
    {answering && <ClaudeTrustWaitQuestion projectId={agent.project_id} sessionId={agent.session_id} agentName={title}
      onClose={() => setAnswering(false)} />}</>;
}
