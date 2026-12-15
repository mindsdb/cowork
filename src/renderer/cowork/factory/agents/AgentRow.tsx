/*
 * One agent in the Agents list, as Factory's dense row: its state dot, its
 * kind's name and its work item's title on the left, then its chips (the
 * harness and model, the effort meter, Ultracode, a Codex agent's access mode
 * and its open asks), Open Terminal while it waits on a prompt in its
 * terminal, its time as an icon and a value, its cost with Show cost on, and
 * its "⋮" menu. The row grows a second line only for what the chips can't
 * say: what Cowork can't see of the agent, what it started without, its
 * state's own line with Stop now or Force stop beside it, or "Working on
 * your notes, from the tray · 3 min" in a plain line's place while a tray
 * send to the agent is `read` (trayReadingSince), its records line,
 * the cost's notes, a stop request's answer and what waits to be typed into
 * its tab. Once the user deleted its records, "records deleted" stands in
 * place of its time and cost.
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
 * The coordinator's row is one line in the coordinator's group: "Coordinator",
 * its project, its harness and model, its effort meter, "open 2 h 40 min" in
 * words, its state and Open, which shows its page. Its dot shows its state,
 * and it draws no box, as R9-Agents-Linear-v5 draws it.
 */
import { useId, type MouseEvent, type ReactNode, type Ref } from 'react';
import { Terminal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { cn } from '../../lib/cn';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { displayTitle } from '../../components/artifacts/ArtifactIcon';
import type { StatusTone } from '../../components/collection/StatusDot';
import { OverflowMenu } from '../../components/OverflowMenu';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import type { MenuItem } from '../../components/ui/Menu';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { MindsHubAccessNotice, type MindsHubAccess } from '../agent/MindsHubAccess';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { useAgentResume } from '../resume/AgentResume';
import { useRelaunch } from '../agent/useRelaunch';
import type { AgentLatestPage } from '../../../../shared/factory-contract';
import { isWaitingChangeCard } from '../../../../shared/factory-notifications';
import type { FactoryAsk } from '../asks/types';
import type { AgentGroup, InboxAgent, LineCode, SessionCost } from '../inbox/inboxModel';
import { AgentMailBadge, hasMailStatus } from '../agent/AgentMailBadge';
import { duration, hoursAndMinutes } from '../inbox/inboxLabels';
import type { OpenLibraryTab } from '../library/LibraryPage';
import {
  AccessChip, AttentionChip, DenseRow, EffortChip, PartTime, PropertyChip, UltracodeChip, type DotState, type RowChips,
} from '../parts';
import { trayReadingSince, useOpenTraySends } from '../library/openTraySends';
import { queueOf, useSendQueue } from '../queue/sendQueueStore';
import { SendQueueList } from '../queue/SendQueueList';
import { StopNowResult, useStopRequests, type StopNowOptions } from '../useStopNow';
import {
  agentTitle, costCell, harnessModel, lineTone, offersStop, offersStopNow, recordsLine, rowTime, stateLine, timeInState, toolsLine,
  watchLine, writtenPage, type CostCell, type LineTone,
} from './agentsLabels';
import { canDeleteRecords, coordinatorOf } from './agentsModel';
import './agents-list.css';

export const GROUP_TONES: Record<AgentGroup, StatusTone> = {
  needs_you: 'warning', working: 'accent', idle: 'muted', stopped: 'muted', ended: 'muted',
};

/* A state line's ink by its tone. The boards draw the start and stop lines in
   a light cyan that no token holds, so it mixes the accent toward the ink: it
   follows a custom accent, and in the light theme it darkens with the ink. */
const TONE_INK: Record<LineTone, string> = {
  plain: 'text-ink-2',
  prompt: 'text-warning-text',
  progress: 'text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]',
  failure: 'text-danger',
};

/* Each group's dot, as its group bar shows it. */
export const GROUP_DOTS: Record<AgentGroup, DotState> = {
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

export interface AgentRowProps {
  mindsHubAccess?: MindsHubAccess;
  rowRef?: Ref<HTMLDivElement>;
  agent: InboxAgent;
  workItemTitle: string | null;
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
  rowRef, agent, mindsHubAccess, workItemTitle, cost, showCost, asks, now, models, artifacts, onEnd, onDeleteRecords, onOpenAgent,
  onOpenPage, onOpenArtifact,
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
  const line = readingSince ? t('line.trayWorking', { time: duration(inbox, readingSince, now) })
    : stateLine(t, inbox, agent, now, i18n.language);
  const tone: LineTone = readingSince ? 'progress' : lineTone(agent.line_code);
  /* The tray line, about the user's own send, wins over the page an Anton
     agent wrote last. */
  const page = readingSince ? null : writtenPage(agent);
  const records = recordsLine(t, agent);
  const cell: CostCell = showCost ? costCell(t, inbox, agent, cost) : { kind: 'none' };
  const watch = watchLine(t, agent);
  const tools = toolsLine(t, agent);
  const terminal = opensTerminal(agent);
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
  const lineAction: { label: string; options: StopNowOptions } | null =
    agent.action_code === 'stop_now' ? { label: factoryT('stop.actions.stop_now'), options: { interruptPending: true } }
      : agent.action_code === 'force_stop' ? { label: factoryT('stop.actions.force_stop'), options: { force: true } }
        : null;

  const time = rowTime(t, inbox, agent, now, i18n.language);
  const chips = [
    <NarrowDrops key="harness" step={3}>
      <PropertyChip icon={Terminal}>{harnessModel(t, agent, models)}</PropertyChip>
    </NarrowDrops>,
    <NarrowDrops key="effort" step={2}><EffortChip harness={agent.harness} level={agent.pick?.effort} /></NarrowDrops>,
    <NarrowDrops key="mode" step={1}>{agent.harness === 'codex_engine'
      ? <AccessChip harness={agent.harness} mode={agent.permission_mode} />
      : <UltracodeChip harness={agent.harness} on={agent.pick?.ultracode === true} />}</NarrowDrops>,
    <AttentionChip key="asks" count={asks} />,
  ] as const satisfies RowChips;

  const resumable = agent.action_code === 'resume' && !agent.records_deleted;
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
    {agent.codex_telemetry_missing && <span className="factory-agents__line text-warning-text">{factoryT('health.telemetry.codex_not_arriving')}</span>}
    {watch && <span className="factory-agents__line text-ink-2">{watch}</span>}
    {mindsHubAccess && <MindsHubAccessNotice sessionId={agent.session_id} access={mindsHubAccess} />}
    {tools && <span className="factory-agents__line text-ink-2">{tools}</span>}
    {page ? <PageLine page={page} projectId={agent.project_id} onOpenPage={onOpenPage} />
      : line && <span className="inline-flex min-w-0 max-w-full items-center gap-2">
        <span className={cn('factory-agents__line', TONE_INK[tone])} data-tray-reading={readingSince ? '' : undefined}>{line}</span>
        {lineAction && <Button size="xs" disabled={stopState === 'sending'}
          onClick={() => { void stopNow(lineAction.options); }}>{lineAction.label}</Button>}
      </span>}
    {artifacts.length > 0 && <ArtifactLinks artifacts={artifacts} onOpenArtifact={onOpenArtifact} />}
    {resumeFailed && <span className="factory-agents__line text-danger" role="alert">{factoryT('agent.resumeFailed')}</span>}
    {records && <span className="factory-agents__line text-ink-2">{records}</span>}
    <CostNotes cell={cell} />
    <StopNowResult state={stopState} className="factory-agents__line text-ink-3" />
    <AgentMailBadge agent={agent} />
    <SendQueueList sessionId={agent.session_id} session={agent} className="factory-agents__queue" />
  </> : undefined;

  return <><DenseRow
    ref={rowRef} role="listitem" tabIndex={rowRef ? -1 : undefined}
    className="factory-agents__row"
    data-session-id={agent.session_id}
    onClick={event => { if (!fromControl(event)) open(); }}
    state={agentDot(agent)}
    name={<button type="button" data-item-activator className="factory-agents__name" onClick={open}
      aria-label={[title, workItemTitle].filter(Boolean).join(' · ')}>{title}</button>}
    context={workItemTitle ?? undefined}
    chips={chips}
    action={terminal ? <Button size="xs" onClick={terminalAction}>{factoryT('asks.openTerminal')}</Button> : undefined}
    time={agent.records_deleted
      ? <span className="factory-agents__time-text">{t('time.recordsDeleted')}</span>
      : time.kind === null ? <span className="factory-agents__time-text">{time.text}</span> : <PartTime kind={time.kind} value={time.value} />}
    trailing={<>
      {showCost && <span className="factory-agents__cost">{!agent.records_deleted && cell.kind === 'cost' ? cell.line : null}</span>}
      <span className="factory-agents__menu">
        {resumable && <Button size="xs" disabled={noteResume ? resume.pending : exitResume.pending}
          aria-label={agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resumeAgent', { agent: title })}
          onClick={event => {
            event.stopPropagation();
            if (noteResume) void resume.requestResume(agent.session_id, { origin: 'agents', anchor: event.currentTarget });
            else void exitResume.relaunch();
          }}>{agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resume')}</Button>}
        <OverflowMenu items={items} label={t('row.menu', { agent: title })} ariaLabel={t('row.actions')} />
        {stoppable && <span id={stopHintId} hidden>{t('row.stopHint')}</span>}
      </span>
    </>}
    detail={detail} />{resume.popover}</>;
}

/* A chip the row gives up in a narrow list (agents-list.css): step 1, the
   access or Ultracode chip, goes first, then step 2, effort, then step 3,
   the harness and model. The open asks' chip always stays. The wrapper
   draws no box of its own. */
function NarrowDrops({ step, children }: { step: 1 | 2 | 3; children: ReactNode }) {
  return <span className="factory-agents__drops" data-drop={step}>{children}</span>;
}

export interface CoordinatorRowProps {
  mindsHubAccess?: MindsHubAccess;
  rowRef?: Ref<HTMLDivElement>;
  agent: InboxAgent;
  /* Its change card waits on the user, so the row reads Needs you (changeCardCoordinators). */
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

/* The lines of a coordinator that stopped through Stop. */
const WRAP_UP_STOPPED: ReadonlySet<LineCode> = new Set(['stopped_wrote_note', 'stopped_no_note']);

/* What stands in the coordinator's time place. Its time open counts only
   while it runs: a stopped coordinator shows its state's own line, or when it
   stopped, instead. An ended coordinator, or one never launched, says
   neither. Once the user deleted its records, as Delete all does, "records
   deleted" stands in place of its time. */
function coordinatorStanding(t: (key: string, vars?: Record<string, unknown>) => string,
  inbox: (key: string, vars?: Record<string, unknown>) => string, agent: InboxAgent, now: number, locale: string): string | null {
  const deleted = agent.records_deleted ? t('time.recordsDeleted') : null;
  if (agent.group === 'stopped') {
    const line = stateLine(t, inbox, agent, now, locale);
    /* A stop's own line reads beside "open 2 h 40 min" and "stopped 11:40",
       so it starts in lower case as they do. */
    const quiet = line && agent.line_code !== null && WRAP_UP_STOPPED.has(agent.line_code)
      ? line.charAt(0).toLocaleLowerCase(locale) + line.slice(1) : line;
    return quiet ?? deleted ?? timeInState(t, inbox, agent, now, locale);
  }
  if (agent.launched_at && agent.group !== 'ended') {
    return deleted ?? t('coordinator.open', { time: hoursAndMinutes(inbox, (now - Date.parse(agent.launched_at)) / 1000) });
  }
  return null;
}

export function CoordinatorRow({ rowRef, agent, changeWaits = false, mindsHubAccess, projectName, now, models, onOpen, onOpenAgent }: CoordinatorRowProps) {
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
  const standing = coordinatorStanding(t, inbox, agent, now, i18n.language);
  const records = recordsLine(t, agent);
  const project = projectName?.(agent.project_id);
  const picks = harnessModel(t, agent, models);
  const group = t('groups.' + (changeWaits ? 'needs_you' : agent.group));
  const second = Boolean(agent.codex_telemetry_missing || watch || mindsHubAccess || records || hasMailStatus(agent) || queueOf(queues, agent.session_id) !== null);
  return <><DenseRow
    ref={rowRef} role="listitem" tabIndex={rowRef ? -1 : undefined}
    className="factory-agents__row factory-agents__coordinator"
    data-session-id={agent.session_id}
    onClick={event => { if (onOpen && !fromControl(event)) onOpen(agent.session_id); }}
    state={coordinatorDot(agent, changeWaits)}
    name={onOpen
      ? <button type="button" data-item-activator className="factory-agents__name" onClick={() => onOpen(agent.session_id)}
        aria-label={t('coordinator.openLabel', { details: [project ? t('coordinator.project', { name: project }) : null, picks].filter(Boolean).join(' · ') || agent.name })}>
        {inbox('agents.coordinator')}
      </button>
      : <span data-item-activator tabIndex={-1}>{inbox('agents.coordinator')}</span>}
    context={project ? t('coordinator.project', { name: project }) : undefined}
    chips={[
      <NarrowDrops key="harness" step={3}><PropertyChip icon={Terminal}>{picks}</PropertyChip></NarrowDrops>,
      <NarrowDrops key="effort" step={2}><EffortChip harness={agent.harness} level={agent.pick?.effort} /></NarrowDrops>,
    ]}
    due={<>
      {standing && <span className="factory-agents__standing">{standing}</span>}
      {/* The dot shows the state; a screen reader hears its word. */}
      <span className="sr-only">{group}</span>
    </>}
    action={terminal ? <Button size="xs" onClick={terminalAction}>{factoryT('asks.openTerminal')}</Button> : undefined}
    time={null}
    trailing={(onOpen || resumable) && <span className="factory-agents__menu">
      {resumable && <Button size="xs" disabled={resume.pending}
        aria-label={agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resumeAgent', { agent: inbox('agents.coordinator') })}
        onClick={event => { event.stopPropagation(); void resume.requestResume(agent.session_id, { origin: 'agents', anchor: event.currentTarget }); }}>
        {agent.line_code === 'transcript_missing' ? t('resumeNote.startAgent') : factoryT('agent.resume')}
      </Button>}
      {onOpen && <Button size="xs" onClick={() => onOpen(agent.session_id)}>{t('row.open')}</Button>}
    </span>}
    detail={second ? <>
      {agent.codex_telemetry_missing && <span className="factory-agents__line text-warning-text">{factoryT('health.telemetry.codex_not_arriving')}</span>}
      {watch && <span className="factory-agents__line text-ink-2">{watch}</span>}
      {mindsHubAccess && <MindsHubAccessNotice sessionId={agent.session_id} access={mindsHubAccess} />}
      {records && <span className="factory-agents__line text-ink-2">{records}</span>}
      <AgentMailBadge agent={agent} />
      <SendQueueList sessionId={agent.session_id} session={agent} className="factory-agents__queue" />
    </> : undefined} />{resume.popover}</>;
}
