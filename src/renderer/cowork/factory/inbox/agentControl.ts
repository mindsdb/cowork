/*
 * What an agent's stop is doing, and the one control its row shows for it:
 * the Agents list, the coordinator's row and page, a work item's stage row
 * and its row in the side bar, the agent's own page and search all read it
 * here.
 *
 * Pause is the sidecar's stop with a wrap-up: Cowork stops the agent's turn,
 * the agent writes a note on where it is, then it rests. Stop ends it at once
 * and asks for no note, and it sends Ctrl+C once Esc failed (`force_stop`).
 *
 * The chip (agentChip) says what the agent reads (agentWork), with two words
 * of a pause's own: Pausing while the wrap-up runs or waits, and Paused once
 * the agent wrote its note. Every other end of a stop reads Stopped. A Stop
 * under way keeps the word it had, so Pausing always means that a note
 * follows.
 *
 * The control (agentButton) is the first that applies:
 * - Answer: the agent needs the user.
 * - Stop with Ctrl+C: Esc didn't end the turn.
 * - Stop: the agent pauses, or a Stop waits for its tool to finish.
 * - none: a Stop is under way, or the user ends it in the terminal.
 * - Resume: the agent can come back.
 * - Pause: the agent runs a turn.
 */
import type { SessionState } from '../../../../shared/factory-contract';
import type { StopNowOptions } from '../useStopNow';
import { INACTIVE_SESSION_STATES, type InboxAgent, type LineCode } from './inboxModel';
import { workDot, workWordKey, type AgentWork, type StageState } from './stageState';
import type { DotState } from '../parts/StateDot';

export type PauseWord = 'pausing' | 'paused';
export type AgentChipState = AgentWork | PauseWord;
export type StageChipState = StageState | PauseWord;

type StopFields = Pick<InboxAgent, 'state' | 'line_code' | 'action_code' | 'records_deleted'>;

/* The lines of a pause that hasn't finished: its turn stops, its wrap-up
   runs, waits on an ask, a usage limit, the user's unsent text or a wait
   outside its turn, was typed but not sent, or it couldn't finish. */
export const PAUSE_LINES: ReadonlySet<LineCode> = new Set([
  'stopping_turn', 'stopping_wrap_up', 'stop_wrap_up_waits_ask', 'stop_wrap_up_waits_limit', 'stop_wrap_up_waits_draft', 'stop_wrap_up_typed_not_sent',
  'stop_wrap_up_waits_outside', 'stop_wrap_up_unfinished',
]);

/* The lines of a Stop that is under way, which takes no second one. */
const STOP_UNDER_WAY_LINES: ReadonlySet<LineCode> = new Set([
  'stopping_now', 'stop_force_offered', 'stop_pending_ask', 'stop_pending_limit', 'stop_codex_unconfirmed',
]);

/* The lines a Stop leaves when Cowork can't end the turn or see it end: they
   name the terminal's Esc, its open dialog or a stop the agent hasn't
   confirmed. */
export const STOP_LEFT_LINES: ReadonlySet<LineCode> = new Set(['stop_no_row', 'stop_dialog', 'stop_unconfirmed']);

/* Every line of a pause or a Stop that hasn't finished. A line that says how
   one ended (stopped_wrote_note, stopped_no_note, stopped_then_sent,
   stopped_then_peer_message) is none of them. */
export const STOP_LINES: ReadonlySet<LineCode> = new Set([...PAUSE_LINES, ...STOP_UNDER_WAY_LINES, ...STOP_LEFT_LINES]);

/* The states in which the sidecar takes a new Pause or Stop, as `_ELIGIBLE`
   in cowork-server's cowork/factory/stop_commands.py lists them. */
const STOP_STATES: ReadonlySet<SessionState> = new Set(['working', 'needs_you', 'limit_reached', 'waiting_outside', 'idle']);

function lineIn(agent: Pick<InboxAgent, 'line_code'>, lines: ReadonlySet<LineCode>): boolean {
  return agent.line_code !== null && lines.has(agent.line_code);
}

/* Whether the agent's row shows a pause or a Stop that hasn't finished. The
   state can read `working` meanwhile, as while a Stop cuts the turn. */
export function stopUnfinished(agent: Pick<InboxAgent, 'line_code'>): boolean {
  return lineIn(agent, STOP_LINES);
}

/* Whether the agent's wrap-up runs or waits. The sidecar sets the state
   `stopping` for a wrap-up, and with the line `stopping_now` for a stopped
   coordinator whose process Cowork still ends, which takes no other stop. */
function pausing(agent: StopFields): boolean {
  if (agent.state !== null && INACTIVE_SESSION_STATES.has(agent.state)) return false;
  return (agent.state === 'stopping' && agent.line_code !== 'stopping_now') || lineIn(agent, PAUSE_LINES);
}

/* Whether a pause wrote its note and Cowork ends the coordinator's process
   now: the sidecar keeps the pause's line and offers no action, since no turn
   is left that a Stop could end. */
function endsItsProcess(agent: StopFields): boolean {
  return agent.state === 'stopping' && agent.line_code === 'stopping_wrap_up' && agent.action_code === null;
}

/* The word an agent's chip reads, where `work` is what it reads otherwise
   (agentWork, or the coordinator's coordinatorWork), and the word its stage
   reads, where `work` is the stage's own state (stageState). An agent that
   needs the user says so first, whatever its pause does. A stage the user
   signed off reads Done once its agent paused. An agent whose records the
   user deleted can't resume, so it reads Stopped. */
export function agentChip<Work extends AgentWork | StageState>(agent: StopFields, work: Work): Work | PauseWord {
  if (work === 'needs_you') return work;
  if (pausing(agent)) return 'pausing';
  if (work === 'stopped' && agent.state === 'stopped' && agent.line_code === 'stopped_wrote_note' && !agent.records_deleted) return 'paused';
  return work;
}

/* The word for a chip: a key of the `factoryInbox` catalog. A stage's own
   Stopped keeps its key, so a word here changes no stage. */
export function agentChipKey(chip: AgentChipState | StageChipState): string {
  return pauses(chip) ? 'agentStates.' + chip : workWordKey(chip);
}

/* Whether a chip says that the agent pauses or paused. */
export function pauses(chip: AgentChipState | StageChipState): chip is PauseWord {
  return chip === 'pausing' || chip === 'paused';
}

/* The dot or the mark for a chip. A failed agent reads Stopped and keeps
   Failed's red dot, as workDot has it. */
export function agentDot(chip: AgentChipState | StageChipState, agent?: Pick<InboxAgent, 'state'>): DotState {
  return pauses(chip) ? chip : workDot(chip, agent);
}

/* What Stop sends to an agent whose stop state is `agent`. It always
   interrupts a Stop that waits, since a row may hold one that its line no
   longer names. */
export function stopOptions(agent: Pick<InboxAgent, 'action_code'>): StopNowOptions {
  return agent.action_code === 'force_stop' ? { force: true } : { interruptPending: true };
}

/* Whether the agent's menu offers Stop: any state the sidecar takes one in,
   a pause under way, and a Stop whose line offers another. */
export function offersStop(agent: StopFields): boolean {
  if (endsItsProcess(agent)) return false;
  if (pausing(agent) || agent.action_code === 'force_stop' || agent.action_code === 'stop_now') return true;
  return agent.state !== null && STOP_STATES.has(agent.state) && !lineIn(agent, STOP_UNDER_WAY_LINES);
}

/* Whether the agent can pause: it runs a turn or waits in one, and took no
   pause or Stop that is still under way. An idle agent has no turn to end,
   so the sidecar would stop it at once with no note, and it offers Stop
   alone. Every harness writes a note: the sidecar sends an Anton agent's
   wrap-up into its chat itself (deliver_anton_wrap_ups in cowork-server's
   cowork/factory/anton_wrap_up.py), as it queues an engine agent's, and
   desktop main types a terminal agent's (wrapUp in
   src/main/factory/agent-stop.ts). */
export function offersPause(agent: StopFields): boolean {
  return agent.state !== null && agent.state !== 'idle' && STOP_STATES.has(agent.state)
    && !lineIn(agent, PAUSE_LINES) && !lineIn(agent, STOP_UNDER_WAY_LINES);
}

/* Whether the agent can come back, which a row that shows Answer offers in
   its menu. */
export function offersResume(agent: StopFields): boolean {
  return agent.action_code === 'resume' && !agent.records_deleted;
}

export type AgentButton =
  | { readonly kind: 'answer' }
  | { readonly kind: 'pause' }
  | { readonly kind: 'resume' }
  | { readonly kind: 'stop'; readonly options: StopNowOptions };

/* The one button an agent's row shows, or null for none. */
export function agentButton(agent: StopFields, work: AgentWork): AgentButton | null {
  const chip = agentChip(agent, work);
  if (chip === 'needs_you') return { kind: 'answer' };
  if (endsItsProcess(agent)) return null;
  if (chip === 'pausing' || agent.action_code === 'force_stop' || agent.action_code === 'stop_now') {
    return { kind: 'stop', options: stopOptions(agent) };
  }
  if (lineIn(agent, STOP_LINES)) return null;
  if (offersResume(agent)) return { kind: 'resume' };
  return chip === 'working' && offersPause(agent) ? { kind: 'pause' } : null;
}
