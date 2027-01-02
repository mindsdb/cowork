/*
 * What a work item page's stage row shows, with no drawing. The row names
 * the current agent's stage (Plan, Build, Review) and the step it is at, and
 * it takes one of nine modes, read in this order:
 *
 * - `handoff`: a sign-off ask of the agent waits. The steps row becomes the
 *   hand-off line: the done steps, then the waiting Sign-off step, with the
 *   host's hand-off controls at its right.
 * - `ended`: the agent ended without a hand-off, and its ended card waits
 *   (isEndedCard). The row reads "Review · Fix plan · Stopped" with Run
 *   again, over the steps, its current step marked stopped.
 * - `asks`: the agent waits on an open ask of its own that is no hand-off,
 *   a question first, else a permission, a plan or a reach-people ask. The
 *   row reads "Build asks: <question>", with Answer and Pause, over the steps.
 * - `sent_back`: the user sent the agent's work back, and its redo waits
 *   on the user's Start (`handoff.sent_back` `waits`), as when a launch
 *   check held it. The row reads "Build · Code · Sent back" over the steps,
 *   its current step marked stopped, with no action: the redo's row in the
 *   page's strip holds Start.
 * - `reply`: an agent of the stage waits for a reply to a question it only
 *   wrote in its own (`reply_wait`). The row reads "Build · Waiting for your
 *   reply" with Pause and no steps, and the page's strip holds the question
 *   and the box that answers it (ReplyRow).
 * - `working`: the agent runs (its group is working). The row reads
 *   "Build · Code · Working" with Pause, and nothing else. Once the user
 *   signed the stage off, it reads "Build · Finishing" until the agent works no more (stageState).
 * - `needs_you`: the agent waits on a prompt in its terminal with no ask
 *   here. The row reads "Build · Code · Needs you" with Pause, over the steps.
 * - `stopped`: the agent stopped, and the row offers Resume over the steps.
 * - `resting`: the agent is idle or ended, over the steps. The row reads
 *   "Build · Done" once the stage is done, with every step through Sign-off
 *   done, "Build · Finishing" over the same steps while a signed-off agent
 *   waits on a background task, and "Build · Code · Stopped" before that.
 *
 * A cut-off request (a kept card) takes no mode: in each of them the row
 * holds a button that opens the work item's (InboxEntry.cutOff).
 *
 * A work item with no current agent has no row. The steps come from the
 * agent's own step list (stepsFor) and the step it stands at (agentStep,
 * shownStep). Each done step reads when it finished from the work item's
 * events (stepDoneTimes), and the Sign-off step reads the user's sign-off
 * (signedOffAt), as the agent page's step row reads them (AgentSteps).
 *
 * A stop the agent's skill declares is done only once the user approves it.
 * From the approval to the agent's next report the row names no step, in
 * every mode (stopApproved). A stop the user hasn't approved stays the step
 * the agent stands at, also after the agent stops and resumes there.
 */
import type { FlowAgent, WorkItemEvent } from '../../../../shared/factory-contract';
import { agentStep } from '../../../../shared/factory-worktree';
import { answeredSkillStops, declaredLabel, shownStep, stepsFor } from '../agentSteps';
import type { FactoryAsk } from '../asks/types';
import type { InboxAgent, InboxEntry } from './inboxModel';
import {
  agentAsk, endedAsk, isDeclaredStop, ownAsk, sentBackAsk, signOffAsk, stageSignedOff, stageState, stopApproved, waitsForReply, type StageState,
} from './stageState';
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
  /* What the stage reads (stageState), which its bar and the Stages card read too. */
  readonly state: StageState;
  /* The stage needs the user for a reply alone, so its words say so. */
  readonly reply: boolean;
  /* The step the agent stands at, or null when nothing names one, as after
     the user approved a stop its skill declares. */
  readonly step: string | null;
}

export type StageRowView =
  | StageBase & { readonly mode: 'working'; readonly expandedSteps?: readonly StageStep[] }
  | StageBase & { readonly mode: 'reply' }
  | StageBase & { readonly mode: 'asks' | 'handoff' | 'ended' | 'sent_back'; readonly ask: FactoryAsk; readonly steps: readonly StageStep[] }
  | StageBase & { readonly mode: 'needs_you' | 'stopped' | 'resting'; readonly steps: readonly StageStep[] };

/* What the step the agent stands at reads in each state of its stage. A done
   or finishing stage has no such step: every step through Sign-off is behind
   the agent. Where no turn runs, the step is marked stopped and takes its
   stage's word, such as Idle. */
const CURRENT_MARKS: Readonly<Record<StageState, StepMark>> = {
  needs_you: 'needs_you', sent_back: 'stopped', stopped: 'stopped', idle: 'stopped', working: 'current', finishing: 'current', done: 'current', not_started: 'todo',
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
  /* The stage is signed off (stageSignedOff), so every step through Sign-off is done,
     or every step where the stage has no Sign-off, and so is the step its
     agent ended at. */
  readonly stageDone?: boolean;
  /* When the agent ended, which is when the last step of a done stage
     finished, for a step with no time of its own; null while it runs. */
  readonly endedAt?: string | null;
}

/**
 * Each step's chip. The steps before the current one are done, or, while no
 * step is marked and the user signed the agent off, the steps before
 * Sign-off, as AgentSteps counts them. A done stage has every step through
 * Sign-off done, wherever its agent stands, and the step its agent ended at.
 * A waiting sign-off ask marks the Sign-off step `waiting`, and the user's sign-off marks it `signed_off`.
 */
export function stageSteps(steps: readonly string[], facts: StepFacts): StageStep[] {
  const { current, currentMark, signedAt = null, waiting = false, doneAt, stageDone = false, endedAt = null } = facts;
  const at = current ? steps.indexOf(current) : -1;
  const signOff = steps.indexOf('sign_off');
  const doneEnd = stageDone ? Math.max(signOff < 0 ? steps.length : signOff + 1, endedAt ? at + 1 : 0) : 0;
  const doneBefore = Math.max(doneEnd, at >= 0 ? at : signedAt && !waiting ? signOff : 0);
  return steps.map((name, index) => {
    if (name === 'sign_off' && waiting) return { name, mark: 'waiting', at: null };
    if (name === 'sign_off' && signedAt) return { name, mark: 'signed_off', at: signedAt };
    if (index < doneBefore) return { name, mark: 'done', at: doneAt?.get(name) ?? (index === doneEnd - 1 ? endedAt : null) };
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
  const reported = shownStep(agent.flow_agent, item.work_kind, agentStep(item, entry.agents, agent));
  const steps = stepsFor(agent.flow_agent, item.work_kind, agent.stage_steps);
  const approvedStops = answeredSkillStops(events, agent.session_id, [...entry.asks, ...windowSkillStops], agent.approved_stops);
  const answered = (ask: FactoryAsk) => ask.kind === 'skill_stop' && approvedStops.has(ask.skill_step_id ?? '');
  const asks = entry.asks.filter(ask => !answered(ask));
  /* The user's answer can arrive while the snapshot still lists that very
     stop as the agent's reason for waiting. */
  const settledWait = agent.state === 'needs_you' && entry.asks.some(ask => answered(ask) && ask.skill_step_id === reported && ownAsk(ask, agent));
  const state = settledWait ? 'working' : stageState({ ...entry, asks }, agent.flow_agent as FlowAgent);
  const approved = stopApproved(agent, reported, approvedStops);
  const reply = waitsForReply({ ...entry, asks }, agent.flow_agent as FlowAgent, state);
  const base = { agent, state, reply, step: approved ? null : reported };
  function chips(facts: StepFacts): StageStep[] {
    return stageSteps(steps, facts).map(chip => {
      const label = declaredLabel(agent?.stage_steps, chip.name);
      if (!label) return chip;
      return approvedStops.has(chip.name) ? { ...chip, label, mark: 'done', at: approvedStops.get(chip.name) ?? null } : { ...chip, label };
    });
  }
  const signOff = steps.includes('sign_off') ? signOffAsk(asks, agent) : undefined;
  const doneAt = stepDoneTimes(events, agent, steps);
  if (signOff) {
    return { ...base, mode: 'handoff', ask: signOff,
      steps: handOffSteps(chips({ current: reported, currentMark: 'current', waiting: true, doneAt }), doneAt) };
  }
  /* Closing a work item approves no stop, so its stage isn't done past one
     the user never approved. The sidecar takes no report past such a stop
     (owed in cowork-server's skill_stops.py), so the stops to check start at
     the step the agent reported last. A signed-off stage is done whatever
     its newest agent reported, as when Plan runs again on a signed draft. */
  const stopLeft = state === 'done' && item.done_stage_session === null
    && steps.slice(Math.max(steps.indexOf(reported ?? ''), 0)).some(name => isDeclaredStop(agent, name) && !approvedStops.has(name));
  const facts: StepFacts = {
    current: reported, currentMark: approved ? 'todo' : stopLeft ? 'stopped' : CURRENT_MARKS[state], doneAt,
    stageDone: stageSignedOff(state) && !stopLeft,
    signedAt: steps.includes('sign_off') ? signedOffAt(events, agent.session_id) : null,
    endedAt: agent.state === 'done' ? agent.state_since : null,
  };
  /* The approved stop itself reads done from approvedStops. */
  const shown = chips(facts);
  const ended = endedAsk(asks, agent);
  if (ended) return { ...base, mode: 'ended', ask: ended, steps: shown };
  const ask = agentAsk(asks, agent);
  if (ask) return { ...base, mode: 'asks', ask, steps: shown };
  const redo = sentBackAsk(asks, agent);
  if (redo && agent.group !== 'working') return { ...base, mode: 'sent_back', ask: redo, steps: shown };
  if (reply && agent.group !== 'working') return { ...base, mode: 'reply' };
  if (agent.group === 'working' || settledWait) {
    const declares = agent.stage_steps?.some(definition => definition.label !== null);
    return { ...base, mode: 'working', ...(declares && { expandedSteps: shown }) };
  }
  const mode = agent.group === 'needs_you' ? 'needs_you' : agent.group === 'stopped' ? 'stopped' : 'resting';
  return { ...base, mode, steps: shown };
}
