/*
 * One agent in the Agents list: its state dot, its kind's name over its work
 * item's title, what Cowork can't see of it, and its state's own line, then
 * "harness · model · effort" with the Ultracode tag in a column before its
 * time in its state. With Show cost on, its cost
 * and the time the agent worked for it sit beside its time in state, and the
 * cost's notes sit under its lines. Once the user deleted its records, a line
 * says so under its others, and "records deleted" stands once in place of its
 * time and cost. The row opens the agent's page; its menu offers Open, Stop,
 * Stop now, End agent and Delete records…, which stays off while the agent
 * runs. Stop's item says on hover that the agent writes a note on where it is,
 * then stops, and keyboard and screen-reader users get the same words as its
 * description. An Anton agent's menu offers Stop now but not Stop, and a row
 * that already took Stop offers no second one. A stop that waits on a tool, or a wrap-up writing its note,
 * shows Stop now beside its line, and one Esc didn't stop shows Force stop. The coordinator's row sits pinned above the groups, in
 * the warning tone while it needs the user, with the same records line.
 * Under either row, "Queued for {agent}:" lists what waits to be typed into
 * the agent's tab, oldest first, with each item's actions.
 */
import { useId, type Ref } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { ItemActions, ListItem } from '../../components/collection';
import { cn } from '../../lib/cn';
import StatusDot, { type StatusTone } from '../../components/collection/StatusDot';
import { OverflowMenu } from '../../components/OverflowMenu';
import Badge from '../../components/ui/Badge';
import Button from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import type { MenuItem } from '../../components/ui/Menu';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { MindsHubAccessNotice, type MindsHubAccess } from '../agent/MindsHubAccess';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import type { AgentGroup, InboxAgent, LineCode, SessionCost } from '../inbox/inboxModel';
import { hoursAndMinutes, pickParts } from '../inbox/inboxLabels';
import { AgentMailBadge } from '../agent/AgentMailBadge';
import { SendQueueList } from '../queue/SendQueueList';
import { StopNowResult, useStopRequests, type StopNowOptions } from '../useStopNow';
import {
  agentTitle, costCell, harnessLabel, lineTone, offersStop, offersStopNow, pickLine, recordsLine, stateLine, timeInState, toolsLine,
  watchLine, type CostCell, type LineTone,
} from './agentsLabels';
import { canDeleteRecords } from './agentsModel';

export const GROUP_TONES: Record<AgentGroup, StatusTone> = {
  needs_you: 'warning', working: 'accent', idle: 'muted', stopped: 'muted', ended: 'muted',
};

const DETAIL = 'truncate font-body text-sm text-ink-3';
/* A row's own lines wrap, so the narrower title column never cuts what
   Cowork can't see, or a state, short. */
const LINE = 'min-w-0 font-body text-sm [overflow-wrap:anywhere]';
/* A state line's ink by its tone. The boards draw the start and stop lines in
   a light cyan that no token holds, so it mixes the accent toward the ink: it
   follows a custom accent, and in the light theme it darkens with the ink. */
const TONE_INK: Record<LineTone, string> = {
  plain: 'text-ink-2',
  prompt: 'text-warning-text',
  progress: 'text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]',
  failure: 'text-danger',
};
/* D-Delete draws "Records deleted · its findings and PRs stay" in the picks'
   ink, as a plain state line, whatever tone the state line above it takes. */
const RECORDS_LINE = cn(LINE, 'text-ink-2');
/* The agent's queue sits above the row's activator, so its buttons and
   boxes take the pointer. */
const QUEUE = 'relative z-10 mt-1';
/* The row's columns: the picks, then one cell, right-aligned against the
   menu, with the time in state, the cost with Show cost on, and Open
   Terminal. The cell's floor fits a time, plus a cost with Show cost on, plus
   the button when any row in the list shows it, so every row puts its picks
   at the same place; a longer text in another language widens only its own
   row instead of overlapping. On a narrow list the cells wrap under the
   title. */
const PICKS = 'inline-flex w-64 min-w-0 max-w-full shrink-0 items-center gap-1.5 text-ink-2';
const WHEN = 'flex shrink-0 items-center justify-end gap-2 whitespace-nowrap';
const COST = 'min-w-32 text-right tabular-nums text-ink-2';

function whenFloor(showCost: boolean, terminalColumn: boolean): string {
  if (showCost && terminalColumn) return 'min-w-[24.5rem]';
  if (showCost) return 'min-w-[17.5rem]';
  return terminalColumn ? 'min-w-64' : 'min-w-36';
}

/* A row whose agent waits on a prompt in its terminal offers Open Terminal. */
export function opensTerminal(agent: InboxAgent): boolean {
  return agent.watch_action_code === 'open_terminal' || agent.action_code === 'open_terminal';
}

function GroupDot({ group }: { group: AgentGroup }) {
  const { t } = useTranslation('factoryAgents');
  return <StatusDot tone={GROUP_TONES[group]}><span className="sr-only">{t('groups.' + group)}</span></StatusDot>;
}

/* The line under the row's lines with Show cost on: "cost unavailable", or the
   cost's notes (its conversations, the models that served it, its unpriced
   requests). The cost itself sits beside the time in state. */
function CostNotes({ cell }: { cell: CostCell }) {
  const { t, i18n } = useTranslation('factoryAgents');
  if (cell.kind === 'none') return null;
  if (cell.kind === 'unavailable') return <div className={DETAIL}>{t('cost.unavailable')}</div>;
  const models = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(cell.servedBy);
  const text = [
    cell.servedBy.length > 0 ? t('cost.servedBy', { models }) : null,
    cell.unpriced > 0 ? t('cost.unpriced', { count: cell.unpriced }) : null,
  ].filter(Boolean).join(' · ');
  if (!text && cell.conversations === null) return null;
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-body text-sm text-ink-3">
    {cell.conversations !== null && <Badge size="sm" variant="muted">{t('cost.conversations', { count: cell.conversations })}</Badge>}
    {text && <span>{text}</span>}
  </div>;
}

export interface AgentRowProps {
  mindsHubAccess?: MindsHubAccess;
  rowRef?: Ref<HTMLElement>;
  agent: InboxAgent;
  workItemTitle: string | null;
  cost: SessionCost | undefined;
  showCost: boolean;
  /* Some row in the list shows Open Terminal, so this row keeps room for it. */
  terminalColumn?: boolean;
  now: number;
  /* Cowork's composer catalog, which names an Anton agent's model
     (pickParts), or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  onOpenAgent?: (id: string, terminalOnly?: boolean) => void;
  onEnd: (agent: InboxAgent) => void;
  onDeleteRecords: (agent: InboxAgent) => void;
}

export function AgentRow({
  rowRef, agent, mindsHubAccess, workItemTitle, cost, showCost, terminalColumn = false, now, models, onEnd, onDeleteRecords, onOpenAgent,
}: AgentRowProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const title = agentTitle(t, agent);
  const line = stateLine(t, inbox, agent, now, i18n.language);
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
  return <ListItem
    ref={rowRef} tabIndex={rowRef ? -1 : undefined}
    data-session-id={agent.session_id}
    leading={<GroupDot group={agent.group} />}
    title={title}
    activateLabel={[title, workItemTitle].filter(Boolean).join(' · ')}
    onActivate={open}
    description={workItemTitle ?? undefined}
    meta={<>
      <span className={PICKS}>
        <span className="min-w-0 truncate">{pickLine(t, agent, models)}</span>
        {agent.pick?.ultracode && <Badge size="sm" variant="accent">{inbox('fields.ultracode')}</Badge>}
      </span>
      <span className={cn(WHEN, whenFloor(showCost, terminalColumn))}>
        {/* D-Delete draws "records deleted" once, in place of the time and
            the cost, and no Resume. The cell keeps its floor, so with Show
            cost on the phrase stands where the cost would. */}
        <span>{agent.records_deleted ? t('time.recordsDeleted') : timeInState(t, inbox, agent, now, i18n.language)}</span>
        {showCost && !agent.records_deleted && <span className={COST}>{cell.kind === 'cost' ? cell.line : null}</span>}
        {terminal && <ItemActions>
          <Button size="xs" onClick={terminalAction}>{factoryT('asks.openTerminal')}</Button>
        </ItemActions>}
      </span>
    </>}
    actions={<>
      <OverflowMenu items={items} label={t('row.menu', { agent: title })} ariaLabel={t('row.actions')} />
      {stoppable && <span id={stopHintId} hidden>{t('row.stopHint')}</span>}
    </>}>
    {watch && <div className={cn(LINE, 'text-ink-2')}>{watch}</div>}
    {mindsHubAccess && <MindsHubAccessNotice sessionId={agent.session_id} access={mindsHubAccess} />}
    {tools && <div className={cn(LINE, 'text-ink-2')}>{tools}</div>}
    {line && <div className="flex min-w-0 items-center gap-2">
      <span className={cn(LINE, TONE_INK[lineTone(agent.line_code)])}>{line}</span>
      {lineAction && <ItemActions>
        {/* The boards draw Stop now and Force stop beside the line as outlined buttons. */}
        <Button size="xs" disabled={stopState === 'sending'}
          onClick={() => { void stopNow(lineAction.options); }}>{lineAction.label}</Button>
      </ItemActions>}
    </div>}
    {records && <div className={RECORDS_LINE}>{records}</div>}
    <CostNotes cell={cell} />
    <StopNowResult state={stopState} className={cn(LINE, 'text-ink-3')} />
    <AgentMailBadge agent={agent} />
    <SendQueueList sessionId={agent.session_id} session={agent} className={QUEUE} />
  </ListItem>;
}

export interface CoordinatorRowProps {
  mindsHubAccess?: MindsHubAccess;
  rowRef?: Ref<HTMLElement>;
  agent: InboxAgent;
  projectName?: (projectId: string) => string | undefined;
  now: number;
  /* Cowork's composer catalog, which names an Anton coordinator's model
     (pickParts), or undefined when the host has none. */
  models: readonly ModelPickerSource[] | undefined;
  /* Opens the coordinator's panel; without it the row offers no Open. */
  onOpen?: (sessionId: string) => void;
  /* Opens the coordinator's tab on its Terminal, for Open Terminal. */
  onOpenAgent?: (id: string, terminalOnly?: boolean) => void;
}

/* The lines of a coordinator that stopped through Stop, which continue its sentence. */
const WRAP_UP_STOPPED: ReadonlySet<LineCode> = new Set(['stopped_wrote_note', 'stopped_no_note']);

/* "The general project · Claude Code · Opus 5.5 · open 2 h 40 min", its
   state after its dot, and Open. Its time open counts only while it runs: a stopped
   coordinator shows its state's own line, or when it stopped, instead. An
   ended coordinator, or one never launched, says neither. Once the user
   deleted its records, as Delete all does, "records deleted" stands in place
   of its time, and the agents' records line sits under its details. Below
   full watch, as a coordinator in a terminal tab sits until its hooks reach
   Cowork, it says what Cowork can't see, such as "Asks show in its
   terminal", and offers Open Terminal beside Open. */
export function CoordinatorRow({ rowRef, agent, mindsHubAccess, projectName, now, models, onOpen, onOpenAgent }: CoordinatorRowProps) {
  const { t, i18n } = useTranslation('factoryAgents');
  const { t: inbox } = useTranslation('factoryInbox');
  const { t: factoryT } = useTranslation('factory');
  const watch = watchLine(t, agent);
  const terminal = opensTerminal(agent);
  const terminalAction = () => onOpenAgent ? onOpenAgent(agent.session_id, true) : openFactoryAgentTerminal(agent.session_id);
  const deleted = agent.records_deleted ? t('time.recordsDeleted') : null;
  let standing: string | null = null;
  if (agent.group === 'stopped') {
    const line = stateLine(t, inbox, agent, now, i18n.language);
    /* A Stop's line continues the coordinator's sentence: "… · stopped at 9:38 PM · wrote its note". */
    const continues = line && agent.line_code !== null && WRAP_UP_STOPPED.has(agent.line_code)
      ? line.charAt(0).toLocaleLowerCase(i18n.language) + line.slice(1) : line;
    standing = continues ?? deleted ?? timeInState(t, inbox, agent, now, i18n.language);
  } else if (agent.launched_at && agent.group !== 'ended') {
    standing = deleted ?? t('coordinator.open', { time: hoursAndMinutes(inbox, (now - Date.parse(agent.launched_at)) / 1000) });
  }
  const records = recordsLine(t, agent);
  const project = projectName?.(agent.project_id);
  const picks = [
    project ? t('coordinator.project', { name: project }) : null,
    ...pickParts({
      harness: agent.harness,
      model: agent.pick?.model,
      harnessName: agent.harness ? harnessLabel(t, agent.harness) : null,
      effortName: null,
    }, models),
  ].filter(Boolean).join(' · ');
  const details = [picks, standing].filter(Boolean).join(' · ');
  const needsYou = agent.group === 'needs_you';
  const group = t('groups.' + agent.group);
  return <ListItem
    ref={rowRef} tabIndex={rowRef ? -1 : undefined}
    data-session-id={agent.session_id}
    className={cn('rounded-card border border-solid', needsYou
      ? 'border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--warning)_6%,transparent)]'
      : 'border-line bg-surface')}
    leading={<StatusDot tone={GROUP_TONES[agent.group]} />}
    title={inbox('agents.coordinator')}
    description={details || undefined}
    meta={<StatusDot tone={GROUP_TONES[agent.group]}>{group}</StatusDot>}
    actions={(terminal || onOpen) && <>
      {terminal && <Button size="sm" onClick={terminalAction}>{factoryT('asks.openTerminal')}</Button>}
      {onOpen && <Button size="sm" aria-label={t('coordinator.openLabel', { details: picks || agent.name })}
        onClick={() => onOpen(agent.session_id)}>{t('row.open')}</Button>}
    </>}>
    {watch && <div className={cn(LINE, 'text-ink-2')}>{watch}</div>}
    {mindsHubAccess && <MindsHubAccessNotice sessionId={agent.session_id} access={mindsHubAccess} />}
    {records && <div className={RECORDS_LINE}>{records}</div>}
    <AgentMailBadge agent={agent} />
    <SendQueueList sessionId={agent.session_id} session={agent} className={QUEUE} />
  </ListItem>;
}
