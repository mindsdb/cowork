/*
 * What a work item page's stage row shows, with no drawing. The row names
 * the current agent's stage (Plan, Build, Review) and the step it is at, and
 * it takes one of eight modes, read in this order:
 *
 * - `handoff`: a sign-off ask of the agent waits. The steps row becomes the
 *   hand-off line: the done steps, then the waiting Sign-off step, with the
 *   host's hand-off controls at its right.
 * - `ended`: the agent ended without a hand-off, and its ended card waits
 *   (isEndedCard). The row reads "Review · Fix plan · Stopped" with Run
 *   again, over the steps, its current step marked stopped.
 * - `asks`: the agent waits on an open ask of its own that is no hand-off,
 *   a question first, else a permission, a plan or a reach-people ask, else
 *   its cut-off requests (kept cards). The row reads "Build asks: <question>",
 *   or "Build asks: 3 requests were cut off", with Answer and Stop, over the
 *   steps.
 * - `sent_back`: the user sent the agent's work back, and its redo waits
 *   on the user's Start (`handoff.sent_back` `waits`), as when a launch
 *   check held it. The row reads "Build · Code · Sent back" over the steps,
 *   its current step marked stopped, with no action: the redo's row in the
 *   page's strip holds Start.
 * - `working`: the agent runs (its group is working). The row reads
 *   "Build · Code · Working" with Stop, and nothing else.
 * - `needs_you`: the agent waits on a prompt in its terminal with no ask
 *   here. The row reads "Build · Code · Needs you" with Stop, over the steps.
 * - `stopped`: the agent stopped, and the row offers Resume over the steps.
 * - `resting`: the agent is idle or ended, over the steps. An agent that
 *   ended (state `done`) reads every step up to its current one done.
 *
 * A work item with no current agent has no row. The steps come from the
 * agent's own step list (stepsFor) and the step it stands at (agentStep,
 * shownStep). Each done step reads when it finished from the work item's
 * events (stepDoneTimes), and the Sign-off step reads the user's sign-off
 * (signedOffAt), as the agent page's step row reads them (AgentSteps).
 */
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { agentStep } from '../../../../shared/factory-worktree';
import { answeredSkillStops, declaredLabel, shownStep, stepsFor } from '../agentSteps';
import { isEndedCard, type AskKind, type FactoryAsk } from '../asks/types';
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
  readonly label?: string;
  readonly mark: StepMark;
  /* When the step finished, on a `done` step whose time the history holds,
     or when the user signed the agent off, on a `signed_off` step; else null. */
  readonly at: string | null;
}

interface StageBase {
  readonly agent: InboxAgent;
  /* The step the agent stands at, or null when nothing names one. */
  readonly step: string | null;
}

export type StageRowView =
  | StageBase & { readonly mode: 'working'; readonly expandedSteps?: readonly StageStep[] }
  | StageBase & {
    readonly mode: 'asks'; readonly ask: FactoryAsk; readonly steps: readonly StageStep[];
    /* How many open cut-off requests the line reads, when `ask` is one of
       them; else 0. */
    readonly cutOff: number;
  }
  | StageBase & { readonly mode: 'handoff' | 'ended' | 'sent_back'; readonly ask: FactoryAsk; readonly steps: readonly StageStep[] }
  | StageBase & { readonly mode: 'needs_you' | 'stopped' | 'resting'; readonly steps: readonly StageStep[] };

/* The asks the row's "asks" line reads, after a question: each waits on the
   user's answer to the agent itself, not on a hand-off. */
const ASKING_KINDS: ReadonlySet<AskKind> = new Set(['permission', 'plan_review', 'reaches_people', 'skill_stop']);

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

/* The agent's open ended card: the agent ended without a hand-off, and the
   card offers Run again (agent_ended in cowork-server's handoffs.py opens it
   for the agent's own session). */
export function endedAsk(asks: readonly FactoryAsk[], agent: Pick<InboxAgent, 'session_id' | 'project_id'>): FactoryAsk | undefined {
  return asks.find(ask => ask.state === 'open' && isEndedCard(ask) && ownAsk(ask, agent));
}

/* The agent's open redo from a Send back that waits on the user's Start. */
export function sentBackAsk(asks: readonly FactoryAsk[], agent: Pick<InboxAgent, 'session_id' | 'project_id'>): FactoryAsk | undefined {
  return asks.find(ask => ask.state === 'open' && ask.kind === 'next_agent' && ask.handoff?.sent_back === 'waits' && ownAsk(ask, agent));
}

/* An ask of the agent's own, in the agent's own project, as the cards the
   row holds filter theirs: a session id alone can name an agent of another
   project. */
function ownAsk(ask: FactoryAsk, agent: Pick<InboxAgent, 'session_id' | 'project_id'>): boolean {
  return ask.session_id === agent.session_id && ask.project_id === agent.project_id;
}

/* What the step the agent stands at reads in each mode with a steps row. */
const CURRENT_MARKS: Readonly<Record<'asks' | 'ended' | 'sent_back' | 'needs_you' | 'stopped' | 'resting', StepMark>> = {
  asks: 'needs_you', ended: 'stopped', sent_back: 'stopped', needs_you: 'needs_you', stopped: 'stopped', resting: 'current',
};

/* What stageSteps reads besides the step list. */
export interface StepFacts {
  /* The step the agent stands at, or null when nothing names one. */
  readonly current: string | null;
  /* What the current step reads in the row's mode. */
  readonly currentMark: StepMark;
  /* When the user signed the agent off, or null. */
  readonly signedAt?: string | null;
  /* A sign-off ask of the agent waits. */
  readonly waiting?: boolean;
  /* When each step finished (stepDoneTimes). */
  readonly doneAt?: ReadonlyMap<string, string>;
  /* When the agent ended, once its state is `done`: its current step is then
     done too, finished at that time. */
  readonly endedAt?: string | null;
}

/**
 * Each step's chip. The steps before the current one are done, or, while no
 * step is marked and the user signed the agent off, the steps before
 * Sign-off, as AgentSteps counts them. An agent that ended has its current
 * step done as well. A waiting sign-off ask marks the Sign-off step
 * `waiting`, and the user's sign-off marks it `signed_off`.
 */
export function stageSteps(steps: readonly string[], facts: StepFacts): StageStep[] {
  const { current, currentMark, signedAt = null, waiting = false, doneAt, endedAt = null } = facts;
  const at = current ? steps.indexOf(current) : -1;
  const doneBefore = at >= 0 ? (endedAt ? at + 1 : at) : signedAt && !waiting ? steps.indexOf('sign_off') : -1;
  return steps.map((name, index) => {
    if (name === 'sign_off' && waiting) return { name, mark: 'waiting', at: null };
    if (name === 'sign_off' && signedAt) return { name, mark: 'signed_off', at: signedAt };
    if (index < doneBefore) return { name, mark: 'done', at: (endedAt && index === at ? endedAt : doneAt?.get(name)) ?? null };
    return { name, mark: name === current ? currentMark : 'todo', at: null };
  });
}

/* A `work_item.changed` event's move of the work item's step, as
   cowork-server's work_items.py writes each change: `{old, new}`. */
function stepMove(event: WorkItemEvent): { old: string } | null {
  if (event.kind !== 'work_item.changed' || 'flow_step' in event.data) return null;
  const move = event.data.agent_step;
  if (typeof move !== 'object' || move === null || !('old' in move) || typeof move.old !== 'string') return null;
  return { old: move.old };
}

/**
 * When each of the agent's steps finished: the time of the newest
 * `work_item.changed` event that moved the work item off that step, since
 * the agent's first launch. Each step report the agent makes writes one
 * (report_agent_step in cowork-server's work_items.py). Build and Review
 * reuse step names across runs, so an event from before the agent launched
 * belongs to an earlier agent, and a change that also moves the stage
 * (`flow_step`) belongs to the stage hand-over. `events` are oldest first.
 */
export function stepDoneTimes(events: readonly WorkItemEvent[], agent: Pick<InboxAgent, 'session_id' | 'launched_at'>,
  steps: readonly string[]): ReadonlyMap<string, string> {
  const launch = events.find(event => event.kind === 'session.launching' && event.session_id === agent.session_id);
  const since = (event: WorkItemEvent) => (launch ? event.seq > launch.seq : !agent.launched_at || event.at >= agent.launched_at);
  const times = new Map<string, string>();
  for (const event of events) {
    const move = since(event) ? stepMove(event) : null;
    if (move && steps.includes(move.old)) times.set(move.old, event.at);
  }
  return times;
}

/* The hand-off line's steps: the done steps, each with when it finished,
   then the waiting Sign-off step, with no step after it. */
function handOffSteps(steps: readonly StageStep[], doneAt: ReadonlyMap<string, string>): StageStep[] {
  const waiting = steps.findIndex(step => step.mark === 'waiting');
  return steps.slice(0, waiting + 1).map(step => (step.mark === 'waiting' ? step
    : { ...step, mark: 'done', at: step.at ?? doneAt.get(step.name) ?? null }));
}

/* The leading run of steps behind the agent, which fold into one chip at
   two or more. */
export function doneRun(steps: readonly StageStep[]): number {
  const open = steps.findIndex(step => step.mark !== 'done' && step.mark !== 'signed_off');
  return open < 0 ? steps.length : open;
}

/** The stage row's view of `agent`, the work item's current agent
    (currentAgent), or null with none. `events` are the work item's history
    events, oldest first, empty until they load. */
export function stageRowView(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>, agent: InboxAgent | undefined,
  events: readonly WorkItemEvent[], windowSkillStops: readonly FactoryAsk[] = []): StageRowView | null {
  if (!agent) return null;
  const { item } = entry;
  const step = shownStep(agent.flow_agent, item.work_kind, agentStep(item, entry.agents, agent));
  const steps = stepsFor(agent.flow_agent, item.work_kind, agent.stage_steps);
  const approvedStops = answeredSkillStops(events, agent.session_id, [...entry.asks, ...windowSkillStops]);
  function chips(facts: StepFacts): StageStep[] {
    return stageSteps(steps, facts).map(chip => {
      const label = declaredLabel(agent?.stage_steps, chip.name);
      if (!label) return chip;
      return approvedStops.has(chip.name) ? { ...chip, label, mark: 'done', at: approvedStops.get(chip.name) ?? null } : { ...chip, label };
    });
  }
  const signedAt = steps.includes('sign_off') ? signedOffAt(events, agent.session_id) : null;
  const doneAt = stepDoneTimes(events, agent, steps);
  const signOff = steps.includes('sign_off') ? signOffAsk(entry.asks, agent) : undefined;
  if (signOff) {
    return { mode: 'handoff', agent, step, ask: signOff,
      steps: handOffSteps(chips({ current: step, currentMark: 'current', waiting: true, doneAt }), doneAt) };
  }
  const ended = endedAsk(entry.asks, agent);
  if (ended) return { mode: 'ended', agent, step, ask: ended, steps: chips({ current: step, currentMark: CURRENT_MARKS.ended, signedAt, doneAt }) };
  const unanswered = entry.asks.filter(ask => ask.kind !== 'skill_stop' || !approvedStops.has(ask.skill_step_id ?? ''));
  const ask = agentAsk(unanswered, agent);
  if (ask) {
    const cutOff = ask.kind === 'kept_ask' ? cutOffAsks(entry.asks, agent).length : 0;
    return { mode: 'asks', agent, step, ask, cutOff, steps: chips({ current: step, currentMark: CURRENT_MARKS.asks, signedAt, doneAt }) };
  }
  const redo = sentBackAsk(entry.asks, agent);
  if (redo && agent.group !== 'working') {
    return { mode: 'sent_back', agent, step, ask: redo, steps: chips({ current: step, currentMark: CURRENT_MARKS.sent_back, signedAt, doneAt }) };
  }
  // The user's receipt can arrive while the previous snapshot still lists
  // this very stop as the agent's reason for waiting.
  const settledWait = agent.state === 'needs_you' && !!step && approvedStops.has(step) && entry.asks.some(open =>
    ownAsk(open, agent) && open.kind === 'skill_stop' && open.skill_step_id === step && open.state === 'open');
  // A reported custom stop enters with its ask in the same transaction.
  // Once that ask leaves, only a later report identifies new active work.
  const lastWasStop = agent.stage_steps?.some(def => def.id === step && def.label !== null && def.kind === 'stop');
  if (agent.group === 'working' || settledWait) {
    const custom = agent.stage_steps?.some(definition => definition.label !== null);
    if (!custom) return { mode: 'working', agent, step };
    const expandedSteps = chips({ current: step, currentMark: lastWasStop ? 'todo' : 'current', signedAt, doneAt });
    return { mode: 'working', agent, step: lastWasStop ? null : step, expandedSteps };
  }
  const mode = agent.group === 'needs_you' ? 'needs_you' : agent.group === 'stopped' ? 'stopped' : 'resting';
  const endedAt = agent.state === 'done' ? agent.state_since : null;
  const hideStop = lastWasStop && (agent.group === 'idle' || (step !== null && approvedStops.has(step)));
  return { mode, agent, step: hideStop ? null : step,
    steps: chips({ current: step, currentMark: hideStop ? 'todo' : CURRENT_MARKS[mode], signedAt, doneAt, endedAt }) };
}
