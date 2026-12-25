/*
 * When a work item page offers its controls, with no drawing: the Start
 * card ("Build is done. Review is next.", or "Review ended without a
 * hand-off." when it starts that agent again), sign-off by hand in the More
 * menu, and a Draft's "No agent yet." frame. The snapshot offers Close
 * alongside Start at a signed-off Plan or Build hand-off.
 * After the flow's last agent, Close takes the Start card's place.
 * The Start card, the final Close card and sign-off by hand also read the
 * work item's history (useWorkItemHistory)
 * for the user's sign-off and Start, for a draft PR due after the sign-off,
 * and for an end without a hand-off. Plan's Sign off,
 * and the Linear ticket it leaves due, come from the snapshot's work item
 * instead (start_sign_off), since a Plan that runs again goes on with an
 * earlier Plan's Sign off. While the ticket is due, a line takes the Start
 * card's place. None of them shows on a closed, dropped or combined work
 * item. WorkItemControls draws them.
 */
import {
  LINE_HARNESSES, type CloseHandoff, type ContinueLine, type DeniedDraftPr, type FlowAgent, type StartSignOff, type WorkItemEvent,
} from '../../../../shared/factory-contract';
import { newestAgentOfStep } from '../../../../shared/factory-worktree';
import { answeredSkillStops } from '../agentSteps';
import { flowFor } from '../flow';
import type { FactoryAsk } from '../asks/types';
import { agentBusy, agentRuns, type InboxAgent, type InboxEntry, type InboxWorkItem } from './inboxModel';
import { openedHandoff } from './handoffEvents';

type ControlEntry = Pick<InboxEntry, 'item' | 'agents' | 'asks'>;

/* The agents whose flow has a sign-off step, which a sign-off by hand opens:
   _check_sign_off in cowork-server's cowork/factory/handoffs.py, and the
   step lists of FactoryAgentTab. Answer has none, and the gate refuses it. */
const SIGN_OFF_AGENTS: ReadonlySet<string> = new Set<FlowAgent>(['start_work', 'build', 'debug', 'review', 'pr_review']);

/** The work item's current agent: the newest agent of its flow step that
    builds no part (newestAgentOfStep). */
export function currentAgent(entry: Pick<ControlEntry, 'item' | 'agents'>): InboxAgent | undefined {
  return newestAgentOfStep(entry.item, entry.agents);
}

/* The event with the highest seq, or undefined for none. */
function newestOf(events: readonly WorkItemEvent[]): WorkItemEvent | undefined {
  return events.reduce<WorkItemEvent | undefined>((last, event) => (!last || event.seq > last.seq ? event : last), undefined);
}

/* The ids of the asks of `kind` that `sessionId` opened, by the history's
   ask.opened events. */
function askIdsOf(events: readonly WorkItemEvent[], sessionId: string, kind: string): Set<unknown> {
  return new Set(events.filter(event => event.kind === 'ask.opened' && event.session_id === sessionId && event.data.kind === kind)
    .map(event => event.data.ask_id));
}

/* The events that open, answer or close an ask. A launch that fails opens
   its go's ask again, as a fresh ask.opened. */
const ASK_STEPS: ReadonlySet<string> = new Set(['ask.opened', 'ask.answered', 'ask.withdrawn', 'ask.expired']);

/* An agent's sign-off that the user answered Sign off: the ask.opened event
   that opened it, and the ask.answered event that answered it. */
interface SignOffAnswer {
  opened: WorkItemEvent;
  answered: WorkItemEvent;
}

/* `sessionId`'s newest sign-off ask, when the user answered it Sign off, or
   undefined. It reads the ask as latest_sign_off in cowork-server's
   cowork/factory/handoffs.py does: the newest sign-off ask the agent opened,
   whose own newest step is an answer of Sign off. A newer sign-off ask that
   still waits, or that closed with no answer, leaves the agent not signed
   off, whatever an older one's answer was. */
function signOffAnswer(events: readonly WorkItemEvent[], sessionId: string): SignOffAnswer | undefined {
  const opened = newestOf(events.filter(event => event.kind === 'ask.opened' && event.session_id === sessionId
    && event.data.kind === 'sign_off'));
  if (!opened) return undefined;
  const answered = newestOf(events.filter(event => ASK_STEPS.has(event.kind) && event.data.ask_id === opened.data.ask_id));
  return answered?.kind === 'ask.answered' && answered.data.decision === 'sign_off' ? { opened, answered } : undefined;
}

/** Whether the user signed `sessionId` off: the newest sign-off ask of that
    agent that the history holds was answered Sign off (signOffAnswer). The
    sidecar reads the same ask to refuse a second sign-off (`signed_off`).
    The next-agent route reads Plan's Sign off as handOffSignedOff does. */
export function signedOff(events: readonly WorkItemEvent[], sessionId: string): boolean {
  return signOffAnswer(events, sessionId) !== undefined;
}

/** The agent whose hand-off the page reads: its session and its flow agent. */
export type HandOffAgent = Pick<InboxAgent, 'session_id' | 'flow_agent'>;

/* The snapshot's Sign off of the work item's current Plan (start_sign_off)
   when it counts for `agent`, or null. It names the session it counts for,
   so a Plan the sidecar doesn't count as current yet, and any other agent,
   get none. */
function planSignOff(item: Pick<InboxWorkItem, 'start_sign_off'>, agent: HandOffAgent): StartSignOff | null {
  const signOff = item.start_sign_off;
  return agent.flow_agent === 'start_work' && signOff?.session_id === agent.session_id ? signOff : null;
}

/** Whether the next-agent route counts `agent`, the work item's current
    agent, as signed off. For Plan, the snapshot's start_sign_off says so, as
    approved_start_draft in cowork-server's cowork/factory/handoffs.py reads
    it before it refuses Build as `sign_off_required`: Plan's own Sign off,
    or, for a Plan that runs again, the one an earlier Plan's draft left it,
    which no event of the running Plan carries. For any other agent, its own
    newest sign-off ask (signedOff). */
export function handOffSignedOff(item: Pick<InboxWorkItem, 'start_sign_off'>, events: readonly WorkItemEvent[],
  agent: HandOffAgent): boolean {
  return agent.flow_agent === 'start_work' ? planSignOff(item, agent) !== null : signedOff(events, agent.session_id);
}

/** When the user signed `sessionId` off: the time of the answer that
    signedOff reads, or null while the agent isn't signed off. */
export function signedOffAt(events: readonly WorkItemEvent[], sessionId: string): string | null {
  return signOffAnswer(events, sessionId)?.answered.at ?? null;
}

/** The agent Continue reads: its session, harness and state. */
export type ContinueAgent = Pick<InboxAgent, 'session_id' | 'harness' | 'state'>;

/**
 * The answered sign-off ask whose line Continue on the agent's page sends,
 * by what the window holds, or null. It needs the user's Sign off on the
 * agent's newest sign-off ask (signOffAnswer), an answer the sidecar marked
 * `continue_line` because the agent's own work goes on after it, a harness
 * Cowork has a sender of the line for (LINE_HARNESSES), no open sign-off
 * ask of the agent, the agent still at its Sign-off step, and the agent
 * idle with no turn running. A Plan whose Linear ticket is due stands at
 * Create the ticket instead, since the Sign off itself moves it there. Its
 * answer carries `continue_line` for the ticket alone, so Continue needs
 * the ticket to be possible still (`takesTicket`, the work item's
 * takes_linear_ticket). The sidecar's continue route
 * (SESSION_CONTINUE_PATH) then decides whether a turn of the agent started
 * since the answer, which the work item's history doesn't carry. Continue
 * never answers an ask: it shows only after the answer is on record.
 */
export function continueAsk(events: readonly WorkItemEvent[], agent: ContinueAgent, step: string | null,
  openAsks: readonly Pick<FactoryAsk, 'session_id' | 'state' | 'kind'>[], takesTicket: boolean): string | null {
  if (!agent.harness || !LINE_HARNESSES.has(agent.harness) || agent.state !== 'idle') return null;
  if (openAsks.some(ask => ask.session_id === agent.session_id && ask.state === 'open' && ask.kind === 'sign_off')) return null;
  const answer = signOffAnswer(events, agent.session_id)?.answered.data;
  if (answer?.continue_line !== true || typeof answer.ask_id !== 'string') return null;
  const forTicket = answer.linear_ticket_due === true;
  if (forTicket && !takesTicket) return null;
  return step === 'sign_off' || forTicket && step === 'create_ticket' ? answer.ask_id : null;
}

/** The line Continue sends: the answered ask, which of its lines, and when
    the user answered. */
export interface ContinueLineAnswer {
  readonly askId: string;
  readonly line: ContinueLine;
  readonly at: string;
}

/* The session's newest plan approval or skill stop, when the user's answer to it carries a line
   that the sidecar marked `continue_line`, as it marks a Codex tab writer's
   Approve build plan and Keep planning: the answer's ask.answered event, or
   undefined. A newer plan that still waits, or that closed with no answer,
   leaves none, since the line of an older plan is never due
   (`_line_due` in cowork-server's cowork/factory/plan_line.py). */
function latestLineAnswer(events: readonly WorkItemEvent[], sessionId: string, step: string | null): WorkItemEvent | undefined {
  const opened = newestOf(events.filter(event => event.kind === 'ask.opened' && event.session_id === sessionId
    && (event.data.kind === 'plan_review' || event.data.kind === 'skill_stop')));
  if (!opened) return undefined;
  if (opened.data.kind === 'skill_stop' && (opened.data.skill_step_id !== step || events.some(event =>
    event.kind === 'ask.opened' && event.session_id === sessionId && event.data.kind === 'sign_off' && event.seq > opened.seq))) return undefined;
  const answered = newestOf(events.filter(event => ASK_STEPS.has(event.kind) && event.data.ask_id === opened.data.ask_id));
  return answered?.kind === 'ask.answered' && answered.data.continue_line === true ? answered : undefined;
}

/**
 * The line Continue sends, by what the window holds, or null: the Sign off's
 * (continueAsk), or else the line of the user's answer to the agent's newest
 * plan (latestLineAnswer), with no plan or skill stop of the agent open and the agent idle,
 * as the sidecar counts them in that order. A plan's line needs no step:
 * the sidecar's continue route decides whether it is still due.
 */
export function continueLine(events: readonly WorkItemEvent[], agent: ContinueAgent, step: string | null,
  openAsks: readonly Pick<FactoryAsk, 'session_id' | 'state' | 'kind'>[], takesTicket: boolean): ContinueLineAnswer | null {
  const signOffId = continueAsk(events, agent, step, openAsks, takesTicket);
  const signedAt = signedOffAt(events, agent.session_id);
  if (signOffId !== null && signedAt !== null) return { askId: signOffId, line: 'sign_off', at: signedAt };
  if (!agent.harness || !LINE_HARNESSES.has(agent.harness) || agent.state !== 'idle') return null;
  if (openAsks.some(ask => ask.session_id === agent.session_id && ask.state === 'open' && (ask.kind === 'plan_review' || ask.kind === 'skill_stop'))) return null;
  const answered = latestLineAnswer(events, agent.session_id, step);
  if (!answered || typeof answered.data.ask_id !== 'string') return null;
  if (answered.data.decision === 'continue_step') {
    if (openAsks.some(ask => ask.session_id === agent.session_id && ask.state === 'open' && ask.kind === 'sign_off')) return null;
    return { askId: answered.data.ask_id, line: 'skill_stop', at: answered.at };
  }
  return { askId: answered.data.ask_id, line: answered.data.decision === 'send_back' ? 'keep_planning' : 'plan_approved', at: answered.at };
}

/* The hand-off kinds that hand an agent's work on: the agent after it, a
   run again included, or the flow's end. */
const HANDS_ON: ReadonlySet<string> = new Set(['next', 'final']);

/** The write outside Cowork that an agent's Sign off left for it to make:
    the work item's Linear ticket, or its draft PR. */
export type ExternalWrite = 'ticket' | 'draft_pr';

/**
 * The write that `agent`'s Sign off left due, which the agent after it
 * waits for, or null. The next-agent route in cowork-server refuses the
 * agent after it on the same facts (cowork/factory/handoff_answers.py).
 *
 * `ticket`, refused as `linear_ticket_due`: Plan's Sign off that counts for
 * it (the snapshot's start_sign_off) left the work item's Linear ticket due,
 * and the ticket can still be created (linear_ticket_pending). Once the
 * ticket is recorded, or the work item can't have one, nothing is due, and
 * the `continue_line` on Plan's answer, which is for the ticket alone,
 * counts for nothing either.
 *
 * `draft_pr`, refused as `draft_pr_due`: the user answered the agent's
 * newest sign-off ask Sign off (signOffAnswer), and that answer's
 * ask.answered event carries `continue_line`, which the sidecar marks when
 * the agent's own work goes on after its Sign off, as a code-first writer's
 * draft PR does (`_decide` in cowork/factory/handoff_answers.py), and no
 * next-agent or final ask of the agent opened after that sign-off ask
 * (hand_off_due_after_sign_off).
 */
export function externalWriteDue(item: Pick<InboxWorkItem, 'start_sign_off'>, events: readonly WorkItemEvent[],
  agent: HandOffAgent): ExternalWrite | null {
  if (agent.flow_agent === 'start_work') return planSignOff(item, agent)?.linear_ticket_due ? 'ticket' : null;
  const signOff = signOffAnswer(events, agent.session_id);
  if (signOff?.answered.data.continue_line !== true) return null;
  const handedOn = events.some(event => {
    const handoff = openedHandoff(event);
    return handoff?.session === agent.session_id && event.seq > signOff.opened.seq && HANDS_ON.has(handoff.kind);
  });
  return handedOn ? null : 'draft_pr';
}

/**
 * Whether a Start the user gave on one of `sessionId`'s next-agent asks
 * still waits for its agent's launch, which the sidecar counts as holding
 * the hand-off (outstanding_handoff in cowork-server's
 * cowork/factory/handoffs.py) and refuses a second Start for as
 * `go_pending`. It holds while the newest event of those asks is an answer
 * of Start that recorded a go, which carries the go's pick, and no other
 * session has launched since. An ended card's own Start and Run again
 * record no go: each opens a next-agent ask instead.
 */
export function goPending(events: readonly WorkItemEvent[], sessionId: string): boolean {
  const nextAsks = askIdsOf(events, sessionId, 'next_agent');
  const newest = newestOf(events.filter(event => ASK_STEPS.has(event.kind) && nextAsks.has(event.data.ask_id)));
  if (newest?.kind !== 'ask.answered' || newest.data.decision !== 'start' || !newest.data.pick) return false;
  return !events.some(event => event.kind === 'session.launching' && event.session_id !== sessionId && event.seq > newest.seq);
}

/**
 * Whether `sessionId` ended without a hand-off, by the sidecar's own word,
 * and nothing handed off since: the history holds the card the sidecar
 * opened when the session's latest launch ended with no hand-off (agent_ended
 * in cowork-server's cowork/factory/handoffs.py, which also leaves out a
 * launch that started no agent), and no hand-off ask of the session opened
 * after that card but a run again's next-agent ask (`redo_of`). The card's
 * Start, and a Start on the next agent, open a next-agent ask with no
 * `redo_of`, which hands off.
 */
export function endedWithoutHandoff(events: readonly WorkItemEvent[], sessionId: string): boolean {
  const launch = newestOf(events.filter(event => event.kind === 'session.launching' && event.session_id === sessionId))?.seq ?? 0;
  const handoffs = events.flatMap(event => {
    const handoff = openedHandoff(event);
    return handoff?.session === sessionId && event.seq > launch ? [{ seq: event.seq, ...handoff }] : [];
  });
  const cards = handoffs.filter(handoff => handoff.kind === 'ended').map(handoff => handoff.seq);
  if (cards.length === 0) return false;
  const card = Math.max(...cards);
  return !handoffs.some(handoff => handoff.seq > card && handoff.kind !== 'ended' && handoff.redoOf === null);
}

/* Whether `agent`'s skill declares a stop that no person has approved yet,
   reported or not, as skill_stops.owed in cowork-server reads it. The route
   refuses the agent after it as `skill_stop_due` until then. A Plan that runs
   again on an earlier Plan's signed draft keeps the approvals given on the
   way to that draft, so a `signed` agent counts those of the stage's other
   `agents` too. */
function owesStop(agent: InboxAgent, agents: readonly InboxAgent[], events: readonly WorkItemEvent[], asks: readonly FactoryAsk[], signed: boolean): boolean {
  if (asks.some(ask => ask.state === 'open' && ask.kind === 'skill_stop' && ask.session_id === agent.session_id)) return true;
  const stops = agent.stage_steps?.filter(step => step.label !== null && step.kind === 'stop') ?? [];
  if (stops.length === 0) return false;
  const counted = signed ? agents.filter(other => other.flow_agent === agent.flow_agent) : [agent];
  const approved = new Set(counted.flatMap(other => [...answeredSkillStops(events, other.session_id, asks, other.approved_stops).keys()]));
  return stops.some(step => !approved.has(step.id));
}

/*
 * The Start card's states. `next`: the current agent is signed off and
 * not running, or done, and Start starts the agent after it in the kind's
 * flow. `again`: the current agent offers no agent after it, since it ended
 * without a hand-off or is done with a declared stop still to approve
 * (`stepDue`), and Start starts it again. `start` is the agent Start posts
 * to the next-agent route. After a denied push, the person can ask for
 * Review without a PR or send the writer back with a note.
 */
export type StartCardView =
  | { kind: 'denied'; current: InboxAgent; writer: 'build' | 'debug'; start: 'review'; denial: DeniedDraftPr }
  | {
    kind: 'next';
    current: InboxAgent;
    start: FlowAgent;
    signedOff: boolean;
    /* The number of a PR the current agent opened, or null. */
    pr: number | null;
  }
  | { kind: 'again'; current: InboxAgent; start: FlowAgent; stepDue?: true };

/* Where a work item in progress stands in its kind's flow while the agent
   after the current one hasn't started: the current agent, and that next
   agent, which the flow's last agent has none of. Null anywhere else. */
function flowPlace({ item, agents }: ControlEntry): { current: InboxAgent; step: FlowAgent; next: FlowAgent | undefined } | null {
  if (item.item_type !== 'work_item' || item.state !== 'in_progress' || !item.flow_step) return null;
  const flow = flowFor(item.work_kind);
  const at = flow.indexOf(item.flow_step);
  const current = currentAgent({ item, agents });
  if (at < 0 || !current) return null;
  const next = flow[at + 1];
  if (next && agents.slice(agents.indexOf(current) + 1).some(agent => agent.flow_agent === next)) return null;
  return { current, step: item.flow_step, next };
}

/**
 * The agent that waits for the work item's Linear ticket, which the page's
 * line names in the Start card's place, or null. The Sign off that counts
 * for Plan left the ticket due (externalWriteDue), whether it is Plan's own
 * or an earlier Plan's that a Plan running again goes on with, and Plan
 * doesn't run, as after a Not now on the ticket's card. An open ticket card
 * says what waits by itself, and so does the saved Start of a Plan that runs
 * again (goPending).
 */
export function waitsForTicket(entry: ControlEntry, events: readonly WorkItemEvent[]): FlowAgent | null {
  const place = flowPlace(entry);
  if (!place?.next || agentRuns(place.current) || goPending(events, place.current.session_id)) return null;
  if (entry.asks.some(ask => ask.state === 'open' && ask.linear_write?.kind === 'ticket')) return null;
  return externalWriteDue(entry.item, events, place.current) === 'ticket' ? place.next : null;
}

/**
 * The Start card's view, or null when the page offers no Start. It shows on
 * a work item in progress while the agent after the current one in the
 * kind's flow hasn't started. Its `next` state shows once the user signed
 * the current agent off and it doesn't run (idle, stopped or ended), or once
 * it is done, when an agent follows it. A done agent that ended without a
 * hand-off gets it too, since its ended card offers that agent. It waits
 * while the user's Sign off left a write due (externalWriteDue): Plan's
 * Linear ticket, until which the route refuses Build as
 * `linear_ticket_due`, or the agent's draft PR. The agent hands off itself
 * once its PR is open, and until then the route refuses the agent after it
 * as `draft_pr_due`. It waits too while a person still has to approve a stop
 * the current agent's skill declares (owesStop), which the route refuses as
 * `skill_stop_due`: a done agent then gets the `again` state, since running
 * again is how it reaches the stop, and one that only stopped resumes from
 * the stage row. The `again` state also shows once the current agent ended
 * without a hand-off and doesn't run (endedWithoutHandoff), when the card
 * offers no next agent: for the flow's last agent that the user didn't sign
 * off, which the Close card follows once signed off, for Plan on a work item
 * with no kind, for an agent neither done nor signed off, for Plan whose
 * draft the user hasn't signed off, and for an agent whose Linear ticket or
 * draft PR is due, which the route lets run again. That unsigned Plan's
 * ended card offers Run again alone (agent_ended in cowork-server's
 * cowork/factory/handoffs.py), and the route refuses its next agent as
 * `sign_off_required`. Plan counts as signed off by the Sign off the route
 * counts for it (handOffSignedOff), which a Plan that runs again on an
 * earlier Plan's draft has with no sign-off ask of its own. A hand-off ask
 * of the current agent that waits offers its own Start, so the card waits
 * for it: the next agent's ask, a run again's ask, and the card of an agent
 * that ended without a hand-off, which offers Run again and the next agent
 * itself. The page then keeps that card's Start as its one Start, as the
 * Inbox and its notification show it. An ended card that proposes no agent
 * offers Run again alone, as Plan's does while its ticket is due: once the
 * agent is signed off and nothing is due, the card shows its `next` state
 * beside it, and the route settles that card through the card's own Start
 * (_settle_ended_card in cowork-server's cowork/factory/handoff_answers.py).
 * A Start the user gave that waits for its agent's launch (goPending) holds
 * the card too, and the page shows its saved Start row.
 */
export function startCard(entry: ControlEntry, events: readonly WorkItemEvent[]): StartCardView | null {
  const { item } = entry;
  const place = flowPlace(entry);
  if (!place) return null;
  const { current, step, next } = place;
  if (goPending(events, current.session_id)) return null;
  const signed = handOffSignedOff(item, events, current);
  const ended = !agentRuns(current) && endedWithoutHandoff(events, current.session_id);
  const draftUnsigned = ended && current.flow_agent === 'start_work' && !signed;
  const writeDue = externalWriteDue(item, events, current);
  const ready = next && !draftUnsigned && writeDue === null && (current.state === 'done' || signed && !agentRuns(current)) ? next : null;
  const stepDue = ready !== null && owesStop(current, entry.agents, events, entry.asks, signed);
  const start = stepDue ? null : ready;
  /* An ended card that proposes no agent offers Run again alone, so it
     holds no Start once the agent after a signed-off agent can start. */
  const holdsStart = (ask: FactoryAsk) => ask.state === 'open' && !!ask.handoff && ask.session_id === current.session_id
    && !(start !== null && signed && ask.handoff.kind === 'ended' && !ask.proposal);
  if (entry.asks.some(holdsStart)) return null;
  /* Only the sidecar can say which denial is settled and still actionable.
     Check its session against this page and wait while another card owns the hand-off. */
  const denial = item.denied_draft_pr;
  if (denial && (step === 'build' || step === 'debug') && next === 'review' && denial.session_id === current.session_id) {
    if (item.pending_close || item.handoff_under_way || agentBusy(current)
      || entry.asks.some(ask => ask.state === 'open' && (ask.draft_pr || ask.handoff || ask.kind === 'skill_stop'))) return null;
    return { kind: 'denied', current, writer: step, start: next, denial };
  }
  if (start) {
    const pr = item.prs.find(candidate => candidate.session_id === current.session_id)?.number ?? null;
    return { kind: 'next', current, start, signedOff: signed, pr };
  }
  if (stepDue && current.state === 'done') return { kind: 'again', current, start: step, stepDue };
  /* The flow's last agent that the user signed off offers Close instead
     (closeCard), even after it ended without a hand-off. */
  return ended && !(next === undefined && lastAgentThrough(item, events, current)) ? { kind: 'again', current, start: step } : null;
}

/** The agent the Close card names. A hand-off reference binds an early Close
    to the signed step the user saw. */
export interface CloseCardView {
  handoff?: CloseHandoff;
  current: InboxAgent;
  signedOff: boolean;
}

/* Whether `current`, the flow's last agent, is through, as the Close card
   reads it: the user signed it off (handOffSignedOff) and it doesn't run,
   or it is done and didn't end without a hand-off, whose Start card runs it
   again instead. A write its Sign off left due (externalWriteDue) holds it,
   as the agent's own work goes on after the Sign off. A work item with no
   kind has no last agent: Plan picks the kind as it hands off. */
function lastAgentThrough(item: Pick<InboxWorkItem, 'work_kind' | 'start_sign_off'>, events: readonly WorkItemEvent[],
  current: InboxAgent): CloseCardView | null {
  if (item.work_kind === null || externalWriteDue(item, events, current) !== null) return null;
  if (handOffSignedOff(item, events, current) && !agentRuns(current)) return { current, signedOff: true };
  return current.state === 'done' && !endedWithoutHandoff(events, current.session_id) ? { current, signedOff: false } : null;
}

/**
 * The sidecar projects an early Close beside the Start it belongs to.
 * Otherwise Close takes the Start card's place once the flow's last
 * agent is through (lastAgentThrough), while no hand-off or next-agent ask
 * of the work item waits, since that ask offers its own Start, and while no
 * Start the user gave waits for its agent's launch (goPending).
 */
export function closeCard(entry: ControlEntry, events: readonly WorkItemEvent[]): CloseCardView | null {
  const place = flowPlace(entry);
  if (!place) return null;
  const handoff = entry.item.close_handoff;
  if (handoff && place.current.session_id === handoff.session_id && place.next === handoff.next_agent) {
    return { current: place.current, signedOff: true, handoff };
  }
  if (place.next !== undefined || goPending(events, place.current.session_id)) return null;
  if (entry.asks.some(ask => ask.state === 'open' && (ask.handoff || ask.kind === 'next_agent'))) return null;
  return lastAgentThrough(entry.item, events, place.current);
}

/**
 * The agent whose sign-off the More menu opens by hand, or null. It is the
 * current agent of a work item in progress while that agent runs, on a
 * flow step with a sign-off, until the user signs it off: the gate refuses
 * a second sign-off (`signed_off`). Plan without Cowork's tools gets
 * none: it can never write the draft a Sign off needs, so its only answer
 * would be Send back.
 */
export function signOffAgent(entry: Pick<ControlEntry, 'item' | 'agents'>, events: readonly WorkItemEvent[]): InboxAgent | null {
  const { item } = entry;
  if (item.item_type !== 'work_item' || item.state !== 'in_progress' || !item.flow_step || !SIGN_OFF_AGENTS.has(item.flow_step)) return null;
  const current = currentAgent(entry);
  if (!current || !agentRuns(current) || signedOff(events, current.session_id)) return null;
  return current.flow_agent === 'start_work' && current.tools_cause !== null ? null : current;
}

/** Whether a Draft's "No agent yet." frame shows: a Draft work item that no
    agent has joined yet, while no next-agent ask on it is open. An open one,
    such as its first-start ask opened again after a failed launch or a
    change of kind, leads Overview with its own Start, so the page keeps one
    Start. */
export function showsDraftFrame(entry: ControlEntry): boolean {
  return entry.item.item_type === 'work_item' && entry.item.state === 'draft' && entry.agents.length === 0 && !awaitsNextAgent(entry);
}

/** Whether an open next-agent ask waits for the user's Start on the work item. */
export function awaitsNextAgent(entry: Pick<ControlEntry, 'asks'>): boolean {
  return entry.asks.some(ask => ask.state === 'open' && ask.kind === 'next_agent');
}
