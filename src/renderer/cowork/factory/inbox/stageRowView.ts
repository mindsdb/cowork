/*
 * What a work item page's stage row shows, with no drawing. The row names
 * the current agent's stage (Plan, Build, Review) and the step it is at, and
 * it takes one of six modes, read in this order:
 *
 * - `handoff`: a sign-off ask of the agent waits. The steps row becomes the
 *   hand-off line: the done steps, then the waiting Sign-off step, with the
 *   host's hand-off controls at its right.
 * - `asks`: the agent waits on an open ask of its own that is no hand-off,
 *   a question first, else a permission, a plan or a reach-people ask, else
 *   its cut-off requests (kept cards). The row reads "Build asks: <question>",
 *   or "Build asks: 3 requests were cut off", with Answer and Stop, over the
 *   steps.
 * - `working`: the agent runs (its group is working). The row reads
 *   "Build · Code · Working" with Stop, and nothing else.
 * - `needs_you`: the agent waits on a prompt in its terminal with no ask
 *   here. The row reads "Build · Code · Needs you" with Stop, over the steps.
 * - `stopped`: the agent stopped, and the row offers Resume over the steps.
 * - `resting`: the agent is idle or ended, over the steps.
 *
 * A work item with no current agent has no row. The steps come from the
 * agent's own step list (stepsFor) and the step it stands at (agentStep,
 * shownStep), and the Sign-off step reads the user's sign-off from the work
 * item's events (signedOffAt), as the agent page's step row reads them
 * (AgentSteps).
 */
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { agentStep } from '../../../../shared/factory-worktree';
import { shownStep, stepsFor } from '../agentSteps';
import type { AskKind, FactoryAsk } from '../asks/types';
import type { InboxAgent, InboxEntry } from './inboxModel';
import { signedOffAt } from './workItemControlView';

/* How one step chip reads. `done` and `signed_off` are behind the agent;
   `waiting` is the Sign-off step while its ask waits; `needs_you`,
   `stopped` and `current` are the step the agent stands at, in the row's
   mode; `todo` is ahead of it. */
export type StepMark = 'done' | 'signed_off' | 'waiting' | 'needs_you' | 'stopped' | 'current' | 'todo';

export interface StageStep {
  /* The step's key in the `factoryInbox` catalog's `steps`, such as `code`. */
  readonly name: string;
  readonly mark: StepMark;
  /* When the user signed the agent off, on a `signed_off` step; else null. */
  readonly at: string | null;
}

interface StageBase {
  readonly agent: InboxAgent;
  /* The step the agent stands at, or null when nothing names one. */
  readonly step: string | null;
}

export type StageRowView =
  | StageBase & { readonly mode: 'working' }
  | StageBase & {
    readonly mode: 'asks'; readonly ask: FactoryAsk; readonly steps: readonly StageStep[];
    /* How many open cut-off requests the line reads, when `ask` is one of
       them; else 0. */
    readonly cutOff: number;
  }
  | StageBase & { readonly mode: 'handoff'; readonly ask: FactoryAsk; readonly steps: readonly StageStep[] }
  | StageBase & { readonly mode: 'needs_you' | 'stopped' | 'resting'; readonly steps: readonly StageStep[] };

/* The asks the row's "asks" line reads, after a question: each waits on the
   user's answer to the agent itself, not on a hand-off. */
const ASKING_KINDS: ReadonlySet<AskKind> = new Set(['permission', 'plan_review', 'reaches_people']);

/* The agent's oldest open question that is no hand-off, else its oldest open
   permission, plan or reach-people ask, else its oldest open cut-off request.
   `asks` is oldest first. */
export function agentAsk(asks: readonly FactoryAsk[], agent: Pick<InboxAgent, 'session_id' | 'project_id'>): FactoryAsk | undefined {
  const own = asks.filter(ask => ask.state === 'open' && ownAsk(ask, agent) && !ask.handoff);
  return own.find(ask => ask.kind === 'question') ?? own.find(ask => ASKING_KINDS.has(ask.kind))
    ?? own.find(ask => ask.kind === 'kept_ask');
}

/* The agent's open cut-off requests: the kept cards of the asks a restart,
   a quit or the ten-minute limit cut off (KeptAskCard). */
function cutOffAsks(asks: readonly FactoryAsk[], agent: Pick<InboxAgent, 'session_id' | 'project_id'>): FactoryAsk[] {
  return asks.filter(ask => ask.state === 'open' && ask.kind === 'kept_ask' && ownAsk(ask, agent));
}

/* The agent's open sign-off ask, which makes the row a hand-off, as the
   agent page's Sign-off step finds it (useAgentSignOff). */
export function signOffAsk(asks: readonly FactoryAsk[], agent: Pick<InboxAgent, 'session_id' | 'project_id'>): FactoryAsk | undefined {
  return asks.find(ask => ask.state === 'open' && ask.kind === 'sign_off' && ownAsk(ask, agent));
}

/* An ask of the agent's own, in the agent's own project, as the cards the
   row holds filter theirs: a session id alone can name an agent of another
   project. */
function ownAsk(ask: FactoryAsk, agent: Pick<InboxAgent, 'session_id' | 'project_id'>): boolean {
  return ask.session_id === agent.session_id && ask.project_id === agent.project_id;
}

/* What the step the agent stands at reads in each mode with a steps row. */
const CURRENT_MARKS: Readonly<Record<'asks' | 'needs_you' | 'stopped' | 'resting', StepMark>> = {
  asks: 'needs_you', needs_you: 'needs_you', stopped: 'stopped', resting: 'current',
};

/**
 * Each step's chip. The steps before the current one are done, or, while no
 * step is marked and the user signed the agent off, the steps before
 * Sign-off, as AgentSteps counts them. A waiting sign-off ask marks the
 * Sign-off step `waiting`, and the user's sign-off marks it `signed_off`.
 */
export function stageSteps(steps: readonly string[], current: string | null, signedAt: string | null, waiting: boolean,
  currentMark: StepMark): StageStep[] {
  const doneBefore = current ? steps.indexOf(current) : signedAt && !waiting ? steps.indexOf('sign_off') : -1;
  return steps.map((name, index) => {
    if (name === 'sign_off' && waiting) return { name, mark: 'waiting', at: null };
    if (name === 'sign_off' && signedAt) return { name, mark: 'signed_off', at: signedAt };
    return { name, mark: index < doneBefore ? 'done' : name === current ? currentMark : 'todo', at: null };
  });
}

/* The hand-off line's steps: the done steps, then the waiting Sign-off
   step, with no step after it. */
function handOffSteps(steps: readonly StageStep[]): StageStep[] {
  const waiting = steps.findIndex(step => step.mark === 'waiting');
  return steps.slice(0, waiting + 1).map(step => (step.mark === 'waiting' ? step : { ...step, mark: 'done' }));
}

/* The leading run of steps behind the agent, which fold into one chip when
   the line has no room for every step. */
export function doneRun(steps: readonly StageStep[]): number {
  const open = steps.findIndex(step => step.mark !== 'done' && step.mark !== 'signed_off');
  return open < 0 ? steps.length : open;
}

/** The stage row's view of `agent`, the work item's current agent
    (currentAgent), or null with none. `events` are the work item's history
    events, oldest first, empty until they load. */
export function stageRowView(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>, agent: InboxAgent | undefined,
  events: readonly WorkItemEvent[]): StageRowView | null {
  if (!agent) return null;
  const { item } = entry;
  const step = shownStep(agent.flow_agent, item.work_kind, agentStep(item, entry.agents, agent));
  const steps = stepsFor(agent.flow_agent, item.work_kind);
  const signedAt = steps.includes('sign_off') ? signedOffAt(events, agent.session_id) : null;
  const signOff = steps.includes('sign_off') ? signOffAsk(entry.asks, agent) : undefined;
  if (signOff) {
    return { mode: 'handoff', agent, step, ask: signOff, steps: handOffSteps(stageSteps(steps, step, null, true, 'current')) };
  }
  const ask = agentAsk(entry.asks, agent);
  if (ask) {
    const cutOff = ask.kind === 'kept_ask' ? cutOffAsks(entry.asks, agent).length : 0;
    return { mode: 'asks', agent, step, ask, cutOff, steps: stageSteps(steps, step, signedAt, false, CURRENT_MARKS.asks) };
  }
  if (agent.group === 'working') return { mode: 'working', agent, step };
  const mode = agent.group === 'needs_you' ? 'needs_you' : agent.group === 'stopped' ? 'stopped' : 'resting';
  return { mode, agent, step, steps: stageSteps(steps, step, signedAt, false, CURRENT_MARKS[mode]) };
}
