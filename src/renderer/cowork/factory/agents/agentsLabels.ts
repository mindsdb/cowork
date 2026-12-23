/*
 * The words an Agents row shows: its title, its picks, its state as a word
 * with one time, its step, its state's own line, what Cowork can't see of
 * it, what it started without, whether its records were deleted, and its
 * cost. `t` is
 * the `factoryAgents` translator and `inbox` the `factoryInbox` one, whose
 * time units, harness names and Ultracode tag the Inbox already shows.
 */
import { PERMISSION_LABELS, isPermissionMode } from '../../code/permissions';
import { effortLabel } from '../../code/reasoning';
import { formatResetTime, formatUsd } from '../../lib/usageWarnings';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { modelName } from '../agent/agentPage';
import type { AgentLatestPage, ClaudeTrustWaitFolder, SessionState } from '../../../../shared/factory-contract';
import { host } from '../../../platform/host';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { TEXT_SLOT } from '../../lib/textSlot';
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import type { InboxAgent, LineCode, SessionCost, WatchCode } from '../inbox/inboxModel';
import { dateTitle, dayLabel, duration, hoursAndMinutes, pickParts, stepWords, waitsElsewhere, type Translate } from '../inbox/inboxLabels';
import { harnessName } from '../harness/harnessName';
import type { StopNowOptions } from '../useStopNow';
import type { RowStep, WorkItemOption } from './agentsModel';

const MICRO_USD = 1_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/* "$3.10" for 3_100_000 micro-USD. */
export function dollars(microUsd: number): string {
  return formatUsd(microUsd / MICRO_USD);
}

/*
 * The name a row and End agent's confirm give an agent: its kind's label from
 * the Inbox's `agents.<flow_agent>` map, such as "Plan". The handle
 * (SessionRow.name, such as start-work-3f9a1c2e) stays where the design keeps
 * it, as in "start-work-3f9a1c2e is mid-turn.". No handle carries a part's
 * letter today: _launch_names in cowork-server's cowork/factory/launches.py
 * names a launch after the work item's short ID, its first 8 hex characters:
 * start-work-3f9a1c2e, then start-work-3f9a1c2e-b to start-work-3f9a1c2e-z
 * and start-work-3f9a1c2e-27 for another open launch of the same agent on
 * the same work item, so a letter after the short ID is a duplicate's
 * suffix, and the title leaves it out. A kind this build doesn't name keeps
 * the handle. `t` may belong to any namespace.
 */
export function agentTitle(t: Translate, agent: { name: string; flow_agent: string }): string {
  return t('agents.' + agent.flow_agent, { ns: 'factoryInbox', defaultValue: agent.name });
}

/* The work item filter's name for a work item: its title, with " · " and its
   short ID after a title another option shares ("Fix login · 3f9a1c2e"), or,
   with no title, whose it is and its short ID. The snapshot lists only this account's work
   items, so once it has loaded, a work item it doesn't list is another
   account's on this Mac, whose agent the list still shows but whose title the
   snapshot doesn't carry: "Another account's work item · 3f9a1c2e". A short
   ID reads the same on every account, so it matches what that account's
   pages and branch names show, and it tells two such work items apart.
   Before the snapshot loads, nothing says whose it is, so the saved filter's
   work item reads "Saved work item · 3f9a1c2e". */
export function workItemLabel(t: Translate, option: WorkItemOption, loaded: boolean, titleShared: boolean): string {
  if (option.title !== null) return titleShared ? option.title + ' · ' + shortWorkItemId(option.id) : option.title;
  const whose = loaded ? t('filters.otherAccountWorkItem') : t('filters.savedWorkItem');
  return whose + ' · ' + shortWorkItemId(option.id);
}

/* The harness's name where the Agents list counts or filters by harness and
   not by Claude path: "Claude" for Claude Code on either path, "Codex ·
   MindsHub", "Codex · your sign-in" or "Anton" (harnessName). A harness
   this build doesn't name keeps its id. `t` may belong to any namespace. */
export function harnessLabel(t: Translate, harness: string): string {
  return harnessName(t, harness) ?? harness;
}

/* The name of the harness an agent runs on, as the harness menu names it:
   "Claude · MindsHub" for a Claude Code agent on MindsHub. */
function agentHarnessName(t: Translate, agent: Pick<InboxAgent, 'harness' | 'pick'>): string | null {
  return harnessName(t, agent.harness, agent.pick?.launch_mode);
}

/* "Claude · MindsHub · Opus 5.5 · High", or "Codex · MindsHub · GPT-6.1 Sol ·
   High · Full access" for a Codex agent, which also names its permission mode. An Anton
   agent's line names its model alone, "Anton · Sonnet 5.5", as the Agents
   board draws it, even when its chat picked an effort, and names the model as
   Cowork's composer does (pickParts, from `models`, the composer's catalog). */
export function pickLine(t: Translate, agent: InboxAgent, models: readonly ModelPickerSource[] | undefined): string {
  const mode = agent.harness === 'codex_engine' && agent.permission_mode && isPermissionMode(agent.permission_mode)
    ? PERMISSION_LABELS[agent.permission_mode] : null;
  return [
    ...pickParts({
      harness: agent.harness,
      model: agent.pick?.model,
      harnessName: agentHarnessName(t, agent),
      effortName: agent.pick?.effort ? effortLabel(agent.pick.effort) : null,
    }, models),
    mode,
  ].filter(Boolean).join(' · ');
}

/* The harness chip's words: "Claude · MindsHub · Opus 5.5", the harness and the
   model with no effort, which its own chip shows. An Anton agent's reads
   "Anton · Sonnet 5.5" (pickParts). */
export function harnessModel(t: Translate, agent: InboxAgent, models: readonly ModelPickerSource[] | undefined): string {
  return pickParts({
    harness: agent.harness,
    model: agent.pick?.model,
    harnessName: agentHarnessName(t, agent),
    effortName: null,
  }, models).filter(Boolean).join(' · ');
}

/*
 * The state's own line from SessionRow.line_code and line_args, or null where
 * the group already says it all (working, needs you, idle, stopped, ended).
 * `inbox` formats the time a wait may still last. A usage limit's line names
 * its reset on the user's clock, as the allowance's refill reads: "11:30 PM",
 * or "Dec 8, 11:30 PM" on another local day. A reset the sidecar doesn't
 * know, or one already past, leaves the line without a time. An agent that
 * wrote its note at Stop names when it stopped, its state_since, as a clock
 * time in `locale`, as dayLabel writes it: "Stopped today, 9:41 PM · wrote its note". A wrap-up that
 * didn't finish names what kept it, from line_args.cause. A transcript that
 * is gone reads as a new start where the row offers one (action `resume`),
 * and on an Ended row that offers none, as after a tray Reopen found it gone,
 * says only that the agent can't reopen.
 */
export function stateLine(t: Translate, inbox: Translate, agent: InboxAgent, now: number, locale: string): string | null {
  const args = agent.line_args;
  switch (agent.line_code) {
    case 'starting': return t('line.starting');
    case 'model_request_failed': return t('line.codexMayRetry');
    case 'ended_by_user': return t('line.endedByUser');
    case 'waiting_on_trust':
    case 'waiting_on_setup':
    case 'waiting_on_approval': return terminalPromptLine(t, agent);
    case 'waiting_outside': {
      if (!args.reason) return null;
      const left = args.until ? (Date.parse(args.until) - now) / 1000 : 0;
      return left >= 60
        ? t('line.waitingOutsideUntil', { reason: args.reason, time: hoursAndMinutes(inbox, left) })
        : t('line.waitingOutside', { reason: args.reason });
    }
    case 'background_tasks': return t('line.backgroundTasks', { count: args.background_tasks });
    case 'recurring_crons': return t('line.recurringCrons', { count: args.recurring_crons });
    case 'wait_ended': return args.reason ? t('line.waitEnded', { reason: args.reason }) : t('line.waitEndedNoReason');
    case 'limit_reached': {
      const reset = formatResetTime(args.until, new Date(now));
      return reset ? t('line.limitReachedAt', { time: reset }) : t('line.limitReached');
    }
    case 'stopping_now': case 'stop_no_row': case 'stop_dialog': case 'stop_force_offered': case 'stop_unconfirmed':
    case 'stop_pending_ask': case 'stop_pending_limit': case 'stopped_then_sent': case 'stopped_then_peer_message': case 'stop_codex_unconfirmed':
    case 'stopping_wrap_up': case 'stop_wrap_up_waits_ask': case 'stop_wrap_up_waits_limit': case 'stopped_no_note':
    case 'stop_wrap_up_waits_draft': case 'stop_wrap_up_typed_not_sent': case 'stop_wrap_up_waits_outside':
      return t('stop.lines.' + agent.line_code, { ns: 'factory' });
    case 'stop_wrap_up_unfinished':
      return args.cause
        ? t('stop.wrapUpCauses.' + args.cause, { ns: 'factory' })
        : t('stop.lines.stop_wrap_up_unfinished', { ns: 'factory' });
    case 'stopped_wrote_note':
      return t('stop.lines.stopped_wrote_note', { ns: 'factory', time: dayLabel(agent.state_since, now, locale) });
    case 'transcript_missing':
      return agent.state === 'done' && agent.action_code === null
        ? t('resumeNote.endedTranscriptGone', { agent: agentTitle(t, agent) })
        : t('resumeNote.replacement');
    case 'interrupted': return t('line.interrupted');
    /* A restored agent whose quit cut its step reads Idle, and its line asks to continue. */
    case 'interrupted_step': return agent.state === 'idle' ? t('line.interruptedIdle') : t('line.interrupted');
    case 'turn_cut': return t('line.turnCut');
    case 'failed': return t('line.failed');
    case 'failed_exit': return args.exit_code === null ? t('line.failed') : t('line.failedExit', { code: args.exit_code });
    case 'trust_not_accepted': return t('line.trustNotAccepted');
    case 'managed_settings_rejected': return t('line.managedSettingsRejected');
    case 'task_deleted': return t('line.taskDeleted');
    case 'chat_deleted': return t('line.chatDeleted');
    case 'archived': return t('line.archived');
    default: return null;
  }
}

/* The states in which the sidecar takes a new Stop or Stop now, as
   `_ELIGIBLE` in cowork-server's cowork/factory/stop_commands.py lists them,
   and the lines of a stop still under way, Stop's wrap-up included, which
   takes no second one. A stop that waits on a tool, and a wrap-up that is
   writing its note, waits on an ask or on the user's unsent text, or typed
   its text and waits for Enter, shows its own Stop now beside its line
   instead. A coordinator takes them as any agent does. */
const STOP_STATES: ReadonlySet<SessionState> = new Set(['working', 'needs_you', 'limit_reached', 'waiting_outside', 'idle']);
const STOP_UNDER_WAY_LINES: ReadonlySet<LineCode> = new Set([
  'stopping_now', 'stop_force_offered', 'stop_pending_ask', 'stop_pending_limit', 'stop_codex_unconfirmed',
  'stopping_wrap_up', 'stop_wrap_up_waits_ask', 'stop_wrap_up_waits_limit', 'stop_wrap_up_waits_draft',
  'stop_wrap_up_typed_not_sent',
]);
/* The lines of a row that already took Stop, whose menu offers no second
   one: every stop under way, and a wrap-up that waits for the agent's wait
   outside Cowork to end or left work outside before its note, whose menu
   still offers Stop now. */
const STOP_TAKEN_LINES: ReadonlySet<LineCode> = new Set([
  ...STOP_UNDER_WAY_LINES, 'stop_wrap_up_unfinished', 'stop_wrap_up_waits_outside',
]);

/* The lines of a stop that hasn't finished, which the coordinator's row and
   its page draw with the action beside them: every line of a row that took
   Stop (STOP_TAKEN_LINES), and the three a Stop now leaves when Cowork can't
   end the turn or see it end, which name the terminal's Esc, its open dialog
   or a stop the agent hasn't confirmed. A line that says how a stop ended
   (stopped_then_sent, stopped_then_peer_message, stopped_wrote_note,
   stopped_no_note) is none of them. */
export const STOP_LINES: ReadonlySet<LineCode> = new Set([
  ...STOP_TAKEN_LINES, 'stop_no_row', 'stop_dialog', 'stop_unconfirmed',
]);

/* The button beside a row's line, by the row's action_code alone: Stop now,
   which also interrupts a stop that waits, or Force stop once the sidecar
   offers it. `labelKey` is a `factory` key. Null for any other action. */
export interface StopLineAction {
  labelKey: string;
  options: StopNowOptions;
}

export function stopLineAction(actionCode: string | null): StopLineAction | null {
  if (actionCode === 'stop_now') return { labelKey: 'stop.actions.stop_now', options: { interruptPending: true } };
  if (actionCode === 'force_stop') return { labelKey: 'stop.actions.force_stop', options: { force: true } };
  return null;
}

/* Whether the row's menu offers Stop now. */
export function offersStopNow(agent: InboxAgent): boolean {
  return agent.state !== null && STOP_STATES.has(agent.state)
    && !(agent.line_code !== null && STOP_UNDER_WAY_LINES.has(agent.line_code));
}

/* Whether the row's menu offers Stop, which has the agent write its note,
   then stop. Every harness writes one: the sidecar sends an Anton agent's
   wrap-up into its chat itself (deliver_anton_wrap_ups in cowork-server's
   cowork/factory/anton_wrap_up.py), as it queues an engine agent's, and
   desktop main types a terminal agent's (wrapUp in src/main/factory/agent-stop.ts). */
export function offersStop(agent: InboxAgent): boolean {
  return offersStopNow(agent) && !(agent.line_code !== null && STOP_TAKEN_LINES.has(agent.line_code));
}

/* The lines an Anton row's "Wrote a page" line stands in for: a working or
   an idle agent's, which say nothing the group doesn't. Every other line
   keeps its place: one that needs the user, a start, a wait, a stop or its
   wrap-up, a failure, an interruption or an end. */
const PAGE_LINE_CODES: ReadonlySet<LineCode> = new Set(['working', 'idle']);

/* The Library page an Anton row names in place of its state's line, "Wrote a
   page: Retry limits in our other jobs · Open": the latest page its session
   wrote, while the agent works or idles. Any other row, and an Anton row
   whose session wrote no page, names none. */
export function writtenPage(agent: InboxAgent): AgentLatestPage | null {
  return agent.harness === 'anton' && agent.line_code !== null && PAGE_LINE_CODES.has(agent.line_code)
    ? agent.latest_page : null;
}

/* The lines that send the user to a prompt in the agent's terminal. */
const TERMINAL_PROMPT_LINES: ReadonlySet<LineCode> = new Set(['waiting_on_trust', 'waiting_on_setup', 'waiting_on_approval']);

/* What a terminal prompt's line reads of an agent's row. */
export type PromptRow = Pick<InboxAgent, 'harness' | 'line_code' | 'line_args'>;

/* The first folder a Claude Code agent waits to trust at Claude Code's
   folder-trust prompt (line_args.trust_folder), or null for any other row,
   a Codex row's trust step and a Claude Code row whose spawn named no folder
   among them. */
export function trustWaitFolder(row: PromptRow | null): ClaudeTrustWaitFolder | null {
  return row !== null && row.harness === 'claude_code' && row.line_code === 'waiting_on_trust' ? row.line_args.trust_folder : null;
}

/* A trust wait's line, with TEXT_SLOT where the folder goes: "Waiting to
   trust mindsdb/anton", or "… and 2 more folders". A folder the Project's
   trust question can't answer reads as its path (`path`), since its name is
   only the path's last part, and one inside a repository adds the name the
   sidecar gives that repository (ClaudeTrustWaitFolder.inside_name), never
   its checkout's path (`inside`): "Waiting to trust ~/code/cowork/docs,
   inside mindsdb/cowork". */
export interface TrustWaitLine {
  readonly words: string;
  readonly folder: string;
  readonly path: boolean;
}

/* The line of a Claude Code agent at its folder-trust prompt whose spawn
   named the folder (trustWaitFolder), or null for any other row. */
export function trustWaitLine(t: Translate, row: PromptRow | null): TrustWaitLine | null {
  const folder = trustWaitFolder(row);
  if (row === null || folder === null) return null;
  const more = row.line_args.more_folders;
  const keys = folder.inside_name === undefined
    ? { one: 'line.waitingToTrust', more: 'line.waitingToTrustMore' }
    : { one: 'line.waitingToTrustInside', more: 'line.waitingToTrustInsideMore' };
  return {
    words: t(more > 0 ? keys.more : keys.one, { folder: TEXT_SLOT, count: more, repository: folder.inside_name }),
    folder: folder.answerable ? folder.name : displayFolder(folder.folder, host.homeDir),
    path: !folder.answerable,
  };
}

/* The state line of an agent that waits on a prompt in its terminal that
   opens no ask, as plain text; null for any other line. A Claude Code agent
   at its folder-trust prompt names the folder (trustWaitLine), which the
   Agents row and the agent's Chat set in code type where it is a path
   (TerminalPromptText). `t` is the `factoryAgents` translator. */
export function terminalPromptLine(t: Translate, row: PromptRow | null): string | null {
  if (row === null) return null;
  switch (row.line_code) {
    case 'waiting_on_trust': {
      const wait = trustWaitLine(t, row);
      return wait ? wait.words.split(TEXT_SLOT).join(wait.folder) : t('line.waitingOnTrust');
    }
    case 'waiting_on_setup': return t('line.waitingOnSetup');
    case 'waiting_on_approval': return t('line.waitingOnApproval');
    default: return null;
  }
}

/* The lines of an agent that can't run until something changes. */
const FAILURE_LINES: ReadonlySet<LineCode> = new Set([
  'failed', 'failed_exit', 'trust_not_accepted', 'managed_settings_rejected',
]);

/*
 * How a row's state line reads, as the Agents boards color it: `prompt`
 * (amber) for a prompt waiting in the agent's terminal, `progress` (cyan) for
 * a start or a stop still under way, `failure` (red) for an agent that can't
 * run, and `plain` (light) for every other line.
 */
export type LineTone = 'plain' | 'prompt' | 'progress' | 'failure';

export function lineTone(lineCode: LineCode | null): LineTone {
  if (lineCode === null) return 'plain';
  if (TERMINAL_PROMPT_LINES.has(lineCode)) return 'prompt';
  if (lineCode === 'starting' || STOP_UNDER_WAY_LINES.has(lineCode)) return 'progress';
  if (FAILURE_LINES.has(lineCode)) return 'failure';
  return 'plain';
}

/* The watch codes a row names. A row waiting on a prompt in its terminal
   names none: its own line already sends the user there, and the sidecar
   sees no hook from it before the prompt is answered. */
function shownWatchCodes(agent: InboxAgent): ReadonlySet<WatchCode> {
  return new Set(agent.line_code !== null && TERMINAL_PROMPT_LINES.has(agent.line_code) ? [] : agent.watch_codes);
}

/* What Cowork can't see of an agent below full watch, from its watch_codes
   and watch_cause: "Asks show in its terminal: managed settings block
   Cowork's hooks · chat view unavailable". With no cause, the asks
   clause names none. An ended agent asks nothing, so its row leaves the asks
   clause out. A Codex tab's `no_hooks` means Codex hasn't trusted Cowork's
   hooks, since the sidecar sets that cause on a Codex tab only at watch level
   `telemetry`, so its clause says to trust them in /hooks. */
export function watchLine(t: Translate, agent: InboxAgent): string | null {
  const codes = shownWatchCodes(agent);
  const chat = codes.has('chat_unavailable');
  const cost = codes.has('cost_unavailable');
  let unavailable: string | null = null;
  if (chat && cost) unavailable = t('watch.chatAndCost');
  else if (chat) unavailable = t('watch.chat');
  else if (cost) unavailable = t('cost.unavailable');
  let asks: string | null = null;
  if (codes.has('asks_in_terminal') && agent.group !== 'ended') {
    let cause: string | null = null;
    if (agent.harness === 'codex_tab' && agent.watch_cause === 'no_hooks') cause = t('watch.trustCodexHooks');
    else if (agent.watch_cause) cause = t('watch.causes.' + agent.watch_cause);
    asks = cause ? t('watch.asksInTerminalCause', { cause }) : t('watch.asksInTerminal');
  }
  const parts = [asks, unavailable].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/* "Started without Cowork's sideload flags, so Cowork sees its terminal
   only", from the row's tools_cause. Its own line beside any watch line: the
   agent's hooks still reach Cowork, so its state reads as usual. Null for a
   row that started with them. */
export function toolsLine(t: Translate, agent: InboxAgent): string | null {
  return agent.tools_cause ? t('tools.causes.' + agent.tools_cause) : null;
}

/* "Records deleted · its findings and PRs stay" once the user deleted the
   agent's records, under any line the row has, so a Failed or Interrupted
   row still says how it ended. Null for any other row. */
export function recordsLine(t: Translate, agent: InboxAgent): string | null {
  return agent.records_deleted ? t('line.recordsDeleted') : null;
}

/* A row's state as one word: "Waiting on you", "Working", "Idle", "Stopped"
   or "Ended". A failed agent reads "Failed" in whichever group the sidecar
   files it, and one that waits on something other than the user reads
   "Waiting" (waitsElsewhere). */
export function stateWord(t: Translate, agent: Pick<InboxAgent, 'state' | 'group'>): string {
  if (agent.state === 'failed') return t('state.failed');
  if (waitsElsewhere(agent)) return t('state.waiting');
  return t('state.' + agent.group);
}

/* A row's state and its one time, "Waiting on you · 34 min": the word, how
   long the agent has been in that state, and the full date and time the
   state began, which the time shows on hover. */
export interface StateTime {
  word: string;
  time: string;
  title: string;
}

/* The time means the same on every row: how long the agent has been in its
   state, "just now" under a minute, "34 min" or "3 h" under a day, and from
   24 hours on the day the state began (dayLabel). Two rows say something
   else in its place: one whose records the user deleted reads "records
   deleted", and an agent at a usage limit that sent nothing for an hour says
   when it last did, "no news since today, 9:40 PM", and hovers that time. */
export function rowStateTime(t: Translate, inbox: Translate, agent: InboxAgent, now: number, locale: string): StateTime {
  const since = agent.state_since;
  const word = stateWord(t, agent);
  const elapsed = now - Date.parse(since);
  const lastNews = agent.last_signal_at ?? since;
  if (agent.line_code === 'limit_reached' && !agent.records_deleted && now - Date.parse(lastNews) >= HOUR) {
    return { word, time: t('time.noNewsSince', { day: dayLabel(lastNews, now, locale) }), title: dateTitle(lastNews, locale) };
  }
  let time: string;
  if (agent.records_deleted) time = t('time.recordsDeleted');
  else if (elapsed < MINUTE) time = inbox('common.justNow', { ns: 'app' });
  else time = elapsed < DAY ? duration(inbox, since, now) : dayLabel(since, now, locale);
  return { word, time, title: dateTitle(since, locale) };
}

/* The step column's words: the agent's step, such as "Fix plan", in the
   Inbox's step words, "Signed off" for a step the work item has moved past,
   or "Sent back" for a step the work item went back before. Null for an
   agent that names no step. */
export function stepText(t: Translate, step: RowStep): string | null {
  if (step === null) return null;
  if (step.kind === 'signed_off') return t('row.signedOff');
  if (step.kind === 'sent_back') return t('row.sentBack');
  return step.label ?? t('steps.' + step.step, { ns: 'factoryInbox', defaultValue: stepWords(step.step) });
}

/* A row's name for a screen reader: the agent, its state and time, its step
   and its picks, such as "Review · Waiting on you · 34 min · Fix plan ·
   Claude Code · Opus 5.5". */
export function rowLabel(parts: { title: string; state: StateTime; step: string | null; picks: string | null }): string {
  return [parts.title, parts.state.word, parts.state.time, parts.step, parts.picks].filter(Boolean).join(' · ');
}

/* "$1.33": an agent's cost alone, as the cost column shows it, so a row has
   one time. */
export function costAlone(cost: Pick<SessionCost, 'usd_priced'>): string {
  return dollars(cost.usd_priced);
}

/* What a row's cost shows with Show cost on. `line` ("$3.10") is the cost
   alone, in its own column (costAlone). The rest are notes under the row's
   lines. A row with no cost entry shows none. A cost Cowork can't count says
   so once: in the watch line when that line names it, else on its own line. A
   row whose records the user deleted shows none either, even the empty
   record the sidecar starts again for a live agent: its cell reads "records
   deleted" in place of its time and cost. */
export type CostCell =
  | { kind: 'none' }
  | { kind: 'unavailable' }
  | { kind: 'cost'; line: string; conversations: number | null; servedBy: string[]; unpriced: number };

export function costCell(agent: InboxAgent, cost: SessionCost | undefined): CostCell {
  if (!cost || agent.records_deleted || shownWatchCodes(agent).has('cost_unavailable')) {
    return { kind: 'none' };
  }
  if (cost.cost_unavailable) return { kind: 'unavailable' };
  return {
    kind: 'cost',
    line: costAlone(cost),
    conversations: agent.conversation_count >= 2 ? agent.conversation_count : null,
    servedBy: cost.served_by.map(modelName),
    unpriced: cost.unpriced_requests,
  };
}
