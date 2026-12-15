/*
 * When a work item page offers its controls, with no drawing: the Start
 * card ("Build is done. Review is next.", or "Review ended without a
 * hand-off." when it starts that agent again), sign-off by hand in the More
 * menu, and a Draft's "No agent yet." frame. Each reads the Inbox's entry,
 * and the Start card and sign-off by hand also read the work item's history
 * (useWorkItemHistory) for the user's sign-off and Start, for a draft PR
 * due after the sign-off, and for an end without a hand-off. None of them
 * shows on a closed, dropped or combined work item. WorkItemControls draws
 * them.
 */
import { type FlowAgent, type WorkItemEvent } from '../../../../shared/factory-contract';
import { newestAgentOfStep } from '../../../../shared/factory-worktree';
import { flowFor } from '../flow';
import type { FactoryAsk } from '../asks/types';
import { agentRuns, type AgentHarness, type InboxAgent, type InboxEntry } from './inboxModel';
import { openedHandoff } from './workItemView';

type ControlEntry = Pick<InboxEntry, 'item' | 'agents' | 'asks'>;

/* The agents whose flow has a sign-off step, which a sign-off by hand opens:
   _check_sign_off in cowork-server's cowork/factory/handoffs.py, and the
   step lists of FactoryAgentTab. Answer has none, and the gate refuses it. */
const SIGN_OFF_AGENTS: ReadonlySet<string> = new Set<FlowAgent>(['start_work', 'build', 'debug', 'review', 'pr_review']);

/** The work item's current agent: the newest agent of its flow step
    (newestAgentOfStep). */
export function currentAgent(entry: Pick<ControlEntry, 'item' | 'agents'>): InboxAgent | undefined {
  return newestAgentOfStep(entry.agents, entry.item.flow_step);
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
    sidecar reads the same ask to refuse a second sign-off (`signed_off`) and
    Start work's next agent before its draft is signed off
    (`sign_off_required`). */
export function signedOff(events: readonly WorkItemEvent[], sessionId: string): boolean {
  return signOffAnswer(events, sessionId) !== undefined;
}

/** When the user signed `sessionId` off: the time of the answer that
    signedOff reads, or null while the agent isn't signed off. */
export function signedOffAt(events: readonly WorkItemEvent[], sessionId: string): string | null {
  return signOffAnswer(events, sessionId)?.answered.at ?? null;
}

/* The harnesses Cowork has a sender of the Sign off line for: desktop main
   types it into a Claude Code or Codex tab, and the sidecar gives it to a
   Codex engine agent (LINE_HARNESSES in cowork-server's
   cowork/factory/sign_off_line.py). An Anton agent's Sign off offers the
   next agent instead (handoffs.sign_off_successor). */
const LINE_HARNESSES: ReadonlySet<AgentHarness> = new Set<AgentHarness>(['claude_code', 'codex_tab', 'codex_engine']);

/* The agents whose own work always goes on after their Sign off: Review's
   Ask for reviews and PR review's Post. An answer recorded before the
   sidecar marked `continue_line` still continues them. */
const GOES_ON_AFTER_SIGN_OFF: ReadonlySet<string> = new Set<FlowAgent>(['review', 'pr_review']);

/** The agent Continue reads: its session, harness, flow agent and state. */
export type ContinueAgent = Pick<InboxAgent, 'session_id' | 'harness' | 'flow_agent' | 'state'>;

/**
 * Whether the agent's page offers Continue: the user signed the agent off
 * (signOffAnswer), its work goes on after the sign-off (the answer's
 * `continue_line`, or Review and PR review on an answer from before the
 * mark), Cowork has a sender of the line for its harness, no sign-off ask
 * of the agent is open, the agent still stands at its Sign-off step, and
 * it sits idle with no turn running. Continue never answers an ask: it
 * shows only after the answer is on record.
 */
export function continueDue(events: readonly WorkItemEvent[], agent: ContinueAgent, step: string | null,
  openAsks: readonly Pick<FactoryAsk, 'session_id' | 'state' | 'kind'>[]): boolean {
  if (!agent.harness || !LINE_HARNESSES.has(agent.harness) || agent.state !== 'idle' || step !== 'sign_off') return false;
  if (openAsks.some(ask => ask.session_id === agent.session_id && ask.state === 'open' && ask.kind === 'sign_off')) return false;
  const signOff = signOffAnswer(events, agent.session_id);
  if (!signOff) return false;
  return signOff.answered.data.continue_line === true || GOES_ON_AFTER_SIGN_OFF.has(agent.flow_agent);
}

/* The hand-off kinds that hand an agent's work on: the agent after it, a
   run again included, or the flow's end. */
const HANDS_ON: ReadonlySet<string> = new Set(['next', 'final']);

/**
 * Whether `sessionId`'s Sign off left its draft PR due, so the agent after
 * it waits until the agent hands off itself: the user answered the agent's
 * newest sign-off ask Sign off (signOffAnswer), that answer's ask.answered
 * event carries `continue_line`, and no next-agent or final ask of the agent
 * opened after that sign-off ask. The sidecar marks `continue_line` when
 * the agent's own work goes on after its Sign off, as a code-first writer's
 * draft PR does (`_decide` in cowork-server's
 * cowork/factory/handoff_answers.py), and the next-agent route refuses the
 * agent after it as `draft_pr_due` on the same three facts
 * (hand_off_due_after_sign_off in cowork/factory/handoffs.py).
 */
export function draftPrDue(events: readonly WorkItemEvent[], sessionId: string): boolean {
  const signOff = signOffAnswer(events, sessionId);
  if (!signOff || signOff.answered.data.continue_line !== true) return false;
  return !events.some(event => {
    const handoff = openedHandoff(event);
    return handoff?.session === sessionId && event.seq > signOff.opened.seq && HANDS_ON.has(handoff.kind);
  });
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

/*
 * The Start card's two states. `next`: the current agent is signed off and
 * not running, or done, and Start starts the agent after it in the kind's
 * flow. `again`: the current agent ended without a hand-off and offers no
 * agent after it, and Start starts it again. `start` is the agent Start
 * posts to the next-agent route.
 */
export type StartCardView =
  | {
    kind: 'next';
    current: InboxAgent;
    start: FlowAgent;
    signedOff: boolean;
    /* The number of a PR the current agent opened, or null. */
    pr: number | null;
  }
  | { kind: 'again'; current: InboxAgent; start: FlowAgent };

/**
 * The Start card's view, or null when the page offers no Start. It shows on
 * a work item in progress while the agent after the current one in the
 * kind's flow hasn't started. Its `next` state shows once the user signed
 * the current agent off and it doesn't run (idle, stopped or ended), or once
 * it is done, when an agent follows it. A done agent that ended without a
 * hand-off gets it too, since its ended card offers that agent. It waits
 * while the user's Sign off left the agent's draft PR due (draftPrDue): the
 * agent hands off itself once its PR is open, and until then the route
 * refuses the agent after it as `draft_pr_due`. Its `again` state shows
 * once the current agent ended without a hand-off and doesn't run
 * (endedWithoutHandoff), when the card offers no next agent: for the flow's
 * last agent, for Start work on a work item with no kind, for an agent
 * neither done nor signed off, for Start work whose draft the user hasn't
 * signed off, and for an agent whose draft PR is due, which the route lets
 * run again. That Start work's ended card offers Rerun alone (agent_ended in
 * cowork-server's cowork/factory/handoffs.py), and the route refuses its
 * next agent as `sign_off_required`. A hand-off ask of the
 * current agent that waits offers its own Start, so the card waits for it:
 * the next agent's ask, a run again's ask, and the card of an agent that
 * ended without a hand-off, which offers Run again and the next agent
 * itself. The page then keeps that card's Start as its one Start, as the
 * Inbox and its notification show it. So does a Start the user gave that
 * waits for its agent's launch (goPending), whose saved Start row the page
 * shows.
 */
export function startCard(entry: ControlEntry, events: readonly WorkItemEvent[]): StartCardView | null {
  const { item } = entry;
  if (item.item_type !== 'work_item' || item.state !== 'in_progress' || !item.flow_step) return null;
  const flow = flowFor(item.work_kind);
  const step = flow.indexOf(item.flow_step);
  const current = currentAgent(entry);
  if (step < 0 || !current) return null;
  const next = flow[step + 1];
  if (next && entry.agents.slice(entry.agents.indexOf(current) + 1).some(agent => agent.flow_agent === next)) return null;
  if (entry.asks.some(ask => ask.state === 'open' && ask.handoff && ask.session_id === current.session_id)) return null;
  if (goPending(events, current.session_id)) return null;
  const signed = signedOff(events, current.session_id);
  const ended = !agentRuns(current) && endedWithoutHandoff(events, current.session_id);
  const draftUnsigned = ended && current.flow_agent === 'start_work' && !signed;
  const prDue = draftPrDue(events, current.session_id);
  if (next && !draftUnsigned && !prDue && (current.state === 'done' || signed && !agentRuns(current))) {
    const pr = item.prs.find(candidate => candidate.session_id === current.session_id)?.number ?? null;
    return { kind: 'next', current, start: next, signedOff: signed, pr };
  }
  return ended ? { kind: 'again', current, start: item.flow_step } : null;
}

/**
 * The agent whose sign-off the More menu opens by hand, or null. It is the
 * current agent of a work item in progress while that agent runs, on a
 * flow step with a sign-off, until the user signs it off: the gate refuses
 * a second sign-off (`signed_off`). Start work without Cowork's tools gets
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
  return entry.item.item_type === 'work_item' && entry.item.state === 'draft' && entry.agents.length === 0
    && !entry.asks.some(ask => ask.state === 'open' && ask.kind === 'next_agent');
}
