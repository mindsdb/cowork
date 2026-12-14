/*
 * When a work item page offers its controls, with no drawing: the Start
 * card ("Build is done. Review is next."), sign-off by hand in the More
 * menu, and a Draft's "No agent yet." frame. Each reads the Inbox's entry,
 * and the Start card and sign-off by hand also read the work item's history
 * (useWorkItemHistory) for the user's sign-off and Start. None of them shows
 * on a closed, dropped or combined work item. WorkItemControls draws them.
 */
import { type FlowAgent, type WorkItemEvent } from '../../../../shared/factory-contract';
import { flowFor } from '../flow';
import { agentRuns, type InboxAgent, type InboxEntry } from './inboxModel';

type ControlEntry = Pick<InboxEntry, 'item' | 'agents' | 'asks'>;

/* The agents whose flow has a sign-off step, which a sign-off by hand opens:
   _check_sign_off in cowork-server's cowork/factory/handoffs.py, and the
   step lists of FactoryAgentTab. Answer has none, and the gate refuses it. */
const SIGN_OFF_AGENTS: ReadonlySet<string> = new Set<FlowAgent>(['start_work', 'build', 'debug', 'review', 'pr_review']);

/** An item that is still open: not done, dropped or combined. Remind me
    later, Combine and the account line act only on an open one. */
export function isOpenItem(item: Pick<ControlEntry['item'], 'state'>): boolean {
  return item.state === 'draft' || item.state === 'in_progress';
}

/** The work item's current agent: the newest agent of its flow step, as
    agentStep (workItemView.ts) reads the step's agent. */
export function currentAgent(entry: Pick<ControlEntry, 'item' | 'agents'>): InboxAgent | undefined {
  const step = entry.item.flow_step;
  return step ? entry.agents.filter(agent => agent.flow_agent === step).at(-1) : undefined;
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

/** Whether the user signed `sessionId` off: the newest sign-off ask of that
    agent that the history holds was answered Sign off. */
export function signedOff(events: readonly WorkItemEvent[], sessionId: string): boolean {
  const signOffs = askIdsOf(events, sessionId, 'sign_off');
  return newestOf(events.filter(event => event.kind === 'ask.answered' && signOffs.has(event.data.ask_id)))?.data.decision === 'sign_off';
}

/* The events that open, answer or close an ask. A launch that fails opens
   its go's ask again, as a fresh ask.opened. */
const ASK_STEPS: ReadonlySet<string> = new Set(['ask.opened', 'ask.answered', 'ask.withdrawn', 'ask.expired']);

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

export interface StartCardView {
  /* The current agent, signed off and not running, or done. */
  current: InboxAgent;
  /* The agent after it in the kind's flow, which Start starts. */
  next: FlowAgent;
  signedOff: boolean;
  /* The number of a PR the current agent opened, or null. */
  pr: number | null;
}

/**
 * The Start card's view, or null when the page offers no next agent. It
 * shows on a work item in progress whose current agent the user signed off
 * and that doesn't run (idle, stopped or ended), or that is done, while the
 * agent after it in the kind's flow hasn't started. A hand-off ask of the
 * current agent that waits, such as the next agent's ask or the card of an
 * agent that ended without a hand-off, offers the next agent itself, so the
 * card waits for it. So does a Start the user gave that waits for its
 * agent's launch (goPending), whose saved Start row the page shows.
 */
export function startCard(entry: ControlEntry, events: readonly WorkItemEvent[]): StartCardView | null {
  const { item } = entry;
  if (item.item_type !== 'work_item' || item.state !== 'in_progress' || !item.work_kind || !item.flow_step) return null;
  const flow = flowFor(item.work_kind);
  const step = flow.indexOf(item.flow_step);
  const next = step < 0 ? undefined : flow[step + 1];
  const current = currentAgent(entry);
  if (!next || !current) return null;
  if (entry.agents.slice(entry.agents.indexOf(current) + 1).some(agent => agent.flow_agent === next)) return null;
  if (entry.asks.some(ask => ask.state === 'open' && ask.handoff && ask.session_id === current.session_id)) return null;
  if (goPending(events, current.session_id)) return null;
  const signed = signedOff(events, current.session_id);
  if (current.state !== 'done' && !(signed && !agentRuns(current))) return null;
  const pr = item.prs.find(candidate => candidate.session_id === current.session_id)?.number ?? null;
  return { current, next, signedOff: signed, pr };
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
