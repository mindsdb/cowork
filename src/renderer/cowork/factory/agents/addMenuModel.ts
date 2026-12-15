/*
 * The "+" on an open work item's bar in the Agents list, with no drawing: the
 * two agents it can start on the work item. One is the step after the
 * current one, such as "Start Review", which is on once the work item's page
 * would offer it. The other runs the current step again, such as "Run Build
 * again". Each goes through the next-agent route, as the work item page's
 * Start does (startNextAgent), and the route opens that agent's Start ask:
 * nothing here launches an agent. The "+" starts no other kind of agent, so
 * a kind of work's agents stay the ones its flow names (flowFor).
 */
import type { FlowAgent, WorkItemEvent } from '../../../../shared/factory-contract';
import { flowFor } from '../flow';
import type { FactoryAsk } from '../asks/types';
import type { InboxAgent, InboxEntry } from '../inbox/inboxModel';
import { currentAgent, startCard } from '../inbox/workItemControlView';

type AddEntrySource = Pick<InboxEntry, 'item' | 'agents' | 'asks'>;

/* Whether the next step's entry can start now: `on`, `off` until the
   current step is signed off, or `checking` while the work item's history
   is read. */
export type NextState = 'on' | 'off' | 'checking';

/* Each entry names the work item's current agent, `current`, which a
   refusal's words can name. */
export type AddEntry =
  /* The step after the current one. */
  | { kind: 'next'; agent: FlowAgent; current: InboxAgent; state: NextState }
  /* The current step again. `ends` is the current agent while it hasn't
     ended: the route runs a step again only once its agent has ended, so
     the entry ends it first, behind End agent's confirm. */
  | { kind: 'again'; agent: FlowAgent; current: InboxAgent; ends: InboxAgent | null };

/** Whether the work item's bar offers the "+": a work item in progress on a
    step of its kind's flow, with an agent on that step. A Draft starts from
    its own Start, and a done, dropped or combined work item starts nothing. */
export function offersAdd(entry: AddEntrySource): boolean {
  const { item } = entry;
  if (item.item_type !== 'work_item' || item.state !== 'in_progress' || !item.flow_step) return false;
  return flowFor(item.work_kind).includes(item.flow_step) && currentAgent(entry) !== undefined;
}

/* An open hand-off ask of `current` that already proposes `next`: Build's
   "Review is next" card, or its ended card with Start. The route answers
   with that ask, so the entry is on. */
function waitingStart(asks: readonly FactoryAsk[], current: InboxAgent, next: FlowAgent): boolean {
  return asks.some(ask => ask.state === 'open' && ask.handoff && ask.session_id === current.session_id
    && ask.kind === 'next_agent' && ask.proposal?.flow_agent === next);
}

/* The work item's events, or where their read stands. */
export type AddHistory = readonly WorkItemEvent[] | 'loading' | 'failed';

/**
 * The "+" menu's entries, in the board's order: the next step, when the
 * kind's flow has one after the current step, then the current step again.
 * `history` is the work item's events, or where their read stands. The
 * next step is on where the work item page's Start card offers it
 * (startCard), or where a hand-off ask of the current agent already
 * proposes it. When the read failed, it is on, and the route's refusal
 * says why it can't start.
 */
export function addEntries(entry: AddEntrySource, history: AddHistory): AddEntry[] {
  const current = currentAgent(entry);
  const step = entry.item.flow_step;
  if (!offersAdd(entry) || !current || !step) return [];
  const flow = flowFor(entry.item.work_kind);
  const next = flow[flow.indexOf(step) + 1];
  const entries: AddEntry[] = [];
  if (next) {
    let state: NextState;
    if (waitingStart(entry.asks, current, next)) state = 'on';
    else if (history === 'loading') state = 'checking';
    else if (history === 'failed') state = 'on';
    else {
      const card = startCard(entry, history);
      state = card?.kind === 'next' && card.start === next ? 'on' : 'off';
    }
    entries.push({ kind: 'next', agent: next, current, state });
  }
  entries.push({ kind: 'again', agent: step, current, ends: current.group === 'ended' ? null : current });
  return entries;
}
