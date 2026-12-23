/*
 * What a stage and an agent read, on every screen that names one: the side
 * bar's bar, a work item page's stage row, its Stages card, its agents' rows
 * and its Chat header, the Agents list, the agent's own page and search.
 *
 * A stage reads one word, the first that applies:
 * - Done: the work item is done, or it has moved past the stage.
 * - Not started: the work item hasn't reached the stage.
 * - Needs you: an agent of the stage waits on the user, through an ask of
 *   its own or a prompt in its terminal. The offer to start the next stage
 *   is no such wait, so a stage the user signed off doesn't read Needs you
 *   while its hand-off waits.
 * - Sent back: the user sent the work back, and its redo waits on Start.
 * - Stopped: its agent ended without a hand-off, and the ended card waits.
 * - Done: the user signed the stage off, as the sidecar says
 *   (InboxWorkItem.done_stage_session), whatever its agent still finishes.
 * - Working: an agent of the stage works, or its hand-off is under way.
 * - Stopped: anything else, such as an agent whose turn ended partway.
 *
 * An agent reads Needs you, Working, Done or Stopped. An idle agent is Done
 * once its stage or its part is, and Stopped before that, so finished work
 * and stuck work never read the same.
 */
import type { FlowAgent } from '../../../../shared/factory-contract';
import type { StatusTone } from '../../components/collection/StatusDot';
import { agentPart, buildsAPart, newestAgentOfStep } from '../../../../shared/factory-worktree';
import { holdsAgent, isEndedCard, type AskKind, type FactoryAsk } from '../asks/types';
import { flowFor } from '../flow';
import type { DotState } from '../parts/StateDot';
import type { InboxAgent, InboxEntry, InboxWorkItem } from './inboxModel';

type AgentIds = Pick<InboxAgent, 'session_id' | 'project_id'>;
type AgentRowState = Pick<InboxAgent, 'state' | 'group'>;

/* `idle` is the coordinator's alone: it runs no stage, so between turns it
   is neither done nor stopped. */
export type AgentWork = 'needs_you' | 'working' | 'stopped' | 'done' | 'idle';
export type StageState = Exclude<AgentWork, 'idle'> | 'sent_back' | 'not_started';

/* The word for each state: a key of the `factoryInbox` catalog. */
export function workWordKey(state: AgentWork | StageState): string {
  return 'workStates.' + state;
}

const WORK_DOTS: Readonly<Record<AgentWork | StageState, DotState>> = {
  needs_you: 'needs_you', working: 'working', stopped: 'stopped', done: 'done', idle: 'idle', sent_back: 'needs_you', not_started: 'idle',
};

/* A state's dot. A failed agent reads Stopped and keeps Failed's red dot. */
export function workDot(state: AgentWork | StageState, agent?: Pick<InboxAgent, 'state'>): DotState {
  return state === 'stopped' && agent?.state === 'failed' ? 'failed' : WORK_DOTS[state];
}

const WORK_TONES: Readonly<Record<AgentWork, StatusTone>> = {
  needs_you: 'warning', working: 'accent', stopped: 'muted', done: 'success', idle: 'muted',
};

/* A state's tone on an agent's page and its tab, with Failed's red as its dot has. */
export function workTone(work: AgentWork, agent?: Pick<InboxAgent, 'state'>): StatusTone {
  return work === 'stopped' && agent?.state === 'failed' ? 'danger' : WORK_TONES[work];
}

/* An ask of the agent's own, in the agent's own project, as the cards the
   stage row holds filter theirs: a session id alone can name an agent of
   another project. */
export function ownAsk(ask: FactoryAsk, agent: AgentIds): boolean {
  return ask.state === 'open' && ask.session_id === agent.session_id && ask.project_id === agent.project_id;
}

/* The asks the stage row's "asks" line reads, after a question: each waits on
   the user's answer to the agent itself, not on a hand-off. */
const ASKING_KINDS: ReadonlySet<AskKind> = new Set(['permission', 'plan_review', 'reaches_people', 'skill_stop']);

/* The agent's oldest open question that is no hand-off, else its oldest open
   permission, plan or reach-people ask, else its oldest open cut-off request.
   `asks` is oldest first. */
export function agentAsk(asks: readonly FactoryAsk[], agent: AgentIds): FactoryAsk | undefined {
  const own = asks.filter(ask => ownAsk(ask, agent) && !ask.handoff);
  return own.find(ask => ask.kind === 'question') ?? own.find(ask => ASKING_KINDS.has(ask.kind))
    ?? own.find(ask => ask.kind === 'kept_ask');
}

/* The agent's open cut-off requests: the kept cards of the asks a restart,
   a quit or the ten-minute limit cut off (KeptAskCard). */
export function cutOffAsks(asks: readonly FactoryAsk[], agent: AgentIds): FactoryAsk[] {
  return asks.filter(ask => ask.kind === 'kept_ask' && ownAsk(ask, agent));
}

/* The agent's open sign-off ask, which makes the stage row a hand-off, as the
   agent page's Sign-off step finds it (useAgentSignOff). */
export function signOffAsk(asks: readonly FactoryAsk[], agent: AgentIds): FactoryAsk | undefined {
  return asks.find(ask => ask.kind === 'sign_off' && ownAsk(ask, agent));
}

/* The agent's open ended card: the agent ended without a hand-off, and the
   card offers Run again (agent_ended in cowork-server's handoffs.py opens it
   for the agent's own session). */
export function endedAsk(asks: readonly FactoryAsk[], agent: AgentIds): FactoryAsk | undefined {
  return asks.find(ask => isEndedCard(ask) && ownAsk(ask, agent));
}

/* The agent's open redo from a Send back that waits on the user's Start. */
export function sentBackAsk(asks: readonly FactoryAsk[], agent: AgentIds): FactoryAsk | undefined {
  return asks.find(ask => ask.kind === 'next_agent' && ask.handoff?.sent_back === 'waits' && ownAsk(ask, agent));
}

/* The agent works, or waits on something other than the user: outside
   Cowork, or at a usage limit. */
function works(agent: AgentRowState): boolean {
  return agent.group === 'working' || agent.state === 'waiting_outside' || agent.state === 'limit_reached';
}

/** The state of `stage`, one of the agents of the work item's kind's flow
    (flowFor). `entry.asks` are its open blocking asks, oldest first. */
export function stageState(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>, stage: FlowAgent): StageState {
  const { item, agents, asks } = entry;
  const flow = flowFor(item.work_kind);
  const at = flow.indexOf(stage);
  const current = item.flow_step ? flow.indexOf(item.flow_step) : -1;
  if (item.state === 'done' || at < current) return 'done';
  if (at > current) return 'not_started';
  /* The stage's parts count too: a part that asks holds its stage. */
  const own = agents.filter(agent => agent.flow_agent === stage);
  if (own.some(agent => agent.group === 'needs_you' || signOffAsk(asks, agent) || agentAsk(asks, agent))) return 'needs_you';
  const newest = newestAgentOfStep(item, agents);
  if (newest && newest.group !== 'working' && sentBackAsk(asks, newest)) return 'sent_back';
  if (newest && endedAsk(asks, newest)) return 'stopped';
  if (item.done_stage_session !== null) return 'done';
  if (own.some(works) || item.handoff_under_way) return 'working';
  /* No agent has run the stage yet, and what is open is the user's Start. */
  return own.length === 0 && asks.length > 0 ? 'needs_you' : 'stopped';
}

/* Whether the part or the stage an agent ran is finished. An agent outside
   its kind's flow, such as one that answers a question beside the work, has
   no stage left to finish. */
function finished(agent: InboxAgent, item: InboxWorkItem): boolean {
  if (item.state === 'done') return true;
  if (buildsAPart(item, agent)) {
    const part = agentPart(item, agent);
    return part?.state === 'done' || part?.state === 'merged';
  }
  const flow: readonly string[] = flowFor(item.work_kind);
  const at = flow.indexOf(agent.flow_agent);
  return at < 0 || at < flow.indexOf(item.flow_step ?? '') || item.done_stage_session === agent.session_id;
}

/** Whether `step` is a stop that the agent's own skill declares. */
export function isDeclaredStop(agent: Pick<InboxAgent, 'stage_steps'>, step: string | null): boolean {
  return !!agent.stage_steps?.some(def => def.id === step && def.label !== null && def.kind === 'stop');
}

/** Whether the user approved `step`, a stop that `agent`'s own skill declares.
    The stop is then behind the agent, and no screen names it as the step the
    agent is at until the agent reports the next one. `approved` holds the
    stops the work item's history says the user approved (answeredSkillStops).
    A list reads no history and leaves it out, so it takes the snapshot's word
    (InboxAgent.approved_stops). */
export function stopApproved(agent: InboxAgent, step: string | null, approved?: ReadonlyMap<string, string | null>): boolean {
  if (step === null || !isDeclaredStop(agent, step)) return false;
  return approved ? approved.has(step) : agent.approved_stops?.includes(step) === true;
}

/** Whether the user's answer finished the step the work item still names,
    until its agent reports the next one: the Sign-off of a signed-off stage,
    or a declared stop the user approved (stopApproved). */
export function stepAnswered({ item, agents }: Pick<InboxEntry, 'item' | 'agents'>): boolean {
  if (item.agent_step === 'sign_off') return item.done_stage_session !== null;
  const newest = newestAgentOfStep(item, agents);
  return !!newest && stopApproved(newest, item.agent_step);
}

/** What an agent reads. `item` is its work item, or null for one the
    snapshot doesn't list; `asks` are the snapshot's open asks. */
export function agentWork(agent: InboxAgent, item: InboxWorkItem | null, asks: readonly FactoryAsk[]): AgentWork {
  /* An open ask holds no agent that no longer runs, such as a Plan that ended
     with its draft's sign-off still open. */
  const runs = agent.group !== 'stopped' && agent.group !== 'ended' && agent.state !== 'failed';
  if (agent.group === 'needs_you' || (runs && asks.some(ask => holdsAgent(ask, agent.session_id)))) return 'needs_you';
  if (runs && works(agent)) return 'working';
  if (agent.group === 'ended' && agent.state !== 'failed') return endedAsk(asks, agent) ? 'stopped' : 'done';
  if (!runs) return 'stopped';
  if (agent.flow_agent === 'coordinator') return 'idle';
  if (item && finished(agent, item)) return 'done';
  /* The user's answer is on its way to the agent, which starts its next turn. */
  return item?.handoff_under_way && agent.flow_agent === item.flow_step ? 'working' : 'stopped';
}
