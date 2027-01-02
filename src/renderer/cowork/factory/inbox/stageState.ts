/*
 * What a stage and an agent read, on every screen that names one: the side
 * bar's bar, a work item page's stage row, its Stages card, its agents' rows
 * and its Chat header, the Agents list, the agent's own page and search.
 *
 * A stage reads one word, the first that applies:
 * - Done: the work item is done.
 * - Sent back: the user sent the stage's work back, and its redo waits on
 *   Start. Review can send Build's work back, so this can be a stage the work
 *   item had moved past.
 * - Done: the work item has moved past the stage.
 * - Not started: the work item hasn't reached the stage.
 * - Needs you: an agent of the stage needs the user (needsUser), or waits
 *   for a reply (`reply_wait`), when the stage's words are "Waiting for your
 *   reply" (waitsForReply) while the agent itself reads Idle. The offer to
 *   start the next stage is no such wait, so a stage the user signed off
 *   doesn't read Needs you while its hand-off waits.
 * - Stopped: its agent ended without a hand-off, and the ended card waits.
 * - Finishing: the user signed the stage off, and the agent they signed off
 *   still runs its turn, or its next one is on its way.
 * - Done: the user signed the stage off, as the sidecar says
 *   (InboxWorkItem.done_stage_session). A background task its agent left
 *   running doesn't hold the word.
 * - Working: an agent of the stage works, or its hand-off is under way.
 * - Idle: its newest agent is between turns, and can take another.
 * - Stopped: anything else, such as an agent that stopped or failed partway.
 *
 * An agent reads Needs you, Working, Done, Idle or Stopped. One that doesn't
 * run a turn is Done once its stage or its part is. Before that it is Idle
 * between turns, since it can take another, and Stopped once it ended, so
 * finished work and stuck work never read the same. An earlier attempt whose
 * work a later one did again is never Done: its own work was never accepted. A
 * session has no stage: between turns it is Done once its report arrived, and
 * Needs you until then, since only the user's next message or press moves it.
 */
import { HOSTED_HARNESSES, isOneOf, type FlowAgent } from '../../../../shared/factory-contract';
import type { StatusTone } from '../../components/collection/StatusDot';
import { agentPart, buildsAPart, newestAgentOfStep, workItemAgents } from '../../../../shared/factory-worktree';
import { holdsAgent, isEndedCard, type AskKind, type FactoryAsk } from '../asks/types';
import { flowFor } from '../flow';
import type { DotState } from '../parts/StateDot';
import { agentRuns, agentWorks, replyingAgents, type InboxAgent, type InboxEntry, type InboxSnapshot } from './inboxModel';

type AgentIds = Pick<InboxAgent, 'session_id' | 'project_id'>;

/* An agent's work item with that work item's agents, in their order, which
   say whether a later attempt replaced it. */
export type AgentPlace = Pick<InboxEntry, 'item' | 'agents'>;

/* `idle` is between turns with work left: an agent, the stage it runs, and the
   coordinator, which runs no stage. */
export type AgentWork = 'needs_you' | 'working' | 'stopped' | 'done' | 'idle';
/* `finishing` is a stage's alone: its agent reads Working meanwhile. */
export type StageState = AgentWork | 'finishing' | 'sent_back' | 'not_started';

/* Whether the user's sign-off is behind the stage, so nothing names a step it
   is at: it is done, or its signed-off agent still finishes its turn. */
export function stageSignedOff(state: StageState): boolean {
  return state === 'done' || state === 'finishing';
}

/* The word for each state: a key of the `factoryInbox` catalog. */
export function workWordKey(state: AgentWork | StageState): string {
  return 'workStates.' + state;
}

/* The word a stage shows: its state's, but "Waiting for your reply" while it
   needs the user for a reply alone (waitsForReply). */
export function stageWordKey(state: StageState, reply: boolean): string {
  return reply ? 'row.waitingForReply' : workWordKey(state);
}

const WORK_DOTS: Readonly<Record<AgentWork | StageState, DotState>> = {
  needs_you: 'needs_you', working: 'working', finishing: 'working', stopped: 'stopped', done: 'done', idle: 'idle', sent_back: 'needs_you', not_started: 'idle',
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
   permission, plan or reach-people ask. `asks` is oldest first. */
export function agentAsk(asks: readonly FactoryAsk[], agent: AgentIds): FactoryAsk | undefined {
  const own = asks.filter(ask => ownAsk(ask, agent) && !ask.handoff);
  return own.find(ask => ask.kind === 'question') ?? own.find(ask => ASKING_KINDS.has(ask.kind));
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

/* The open redo of a Send back the user gave on the agent's hand-off, which
   waits on the user's Start. The work it sends back can be another agent's
   (sentBackAgent). */
export function sentBackAsk(asks: readonly FactoryAsk[], agent: AgentIds): FactoryAsk | undefined {
  return asks.find(ask => ask.kind === 'next_agent' && ask.handoff?.sent_back === 'waits' && ownAsk(ask, agent));
}

/* The agent whose work an open redo sends back, and that redo: the newest
   agent of the stage the redo starts, such as Build's when the user sent
   Build's work back from Review. None once that agent works. */
function sentBackAgent({ item, agents }: AgentPlace, asks: readonly FactoryAsk[]): InboxAgent | undefined {
  for (const asker of agents) {
    const redo = sentBackAsk(asks, asker);
    if (!redo) continue;
    const stage = redo.proposal?.flow_agent ?? asker.flow_agent;
    const agent = stage === asker.flow_agent ? asker : newestAgentOfStep({ ...item, flow_step: stage }, agents);
    return agent && !agentWorks(agent) ? agent : undefined;
  }
  return undefined;
}

/* Whether the agent needs the user: at a prompt in its terminal, or through
   an ask of its own that holds it (holdsAgent). Once it runs no turn, any ask
   it left counts, such as the draft of a Plan that ended before its Sign-off.
   A question on a page it wrote holds nothing while it works. A reply it
   waits for isn't here: the agent reads Idle, and only its stage and its work
   item need the user. */
function needsUser(agent: InboxAgent, asks: readonly FactoryAsk[]): boolean {
  return agent.group === 'needs_you' || asks.some(ask => holdsAgent(ask, agent.session_id))
    || !agentWorks(agent) && !!(signOffAsk(asks, agent) ?? agentAsk(asks, agent));
}

/* Whether the agent runs a turn now, or the text that starts its next one is
   on its way. A background task or a wakeup of its own alone is neither. */
function runsOn(agent: InboxAgent): boolean {
  return agentRuns(agent) || agent.state === 'idle' && agent.text_on_its_way;
}

/* Whether an agent that runs no turn can take another: it neither ended nor
   stopped partway. */
function betweenTurns(agent: InboxAgent): boolean {
  return agent.group !== 'stopped' && agent.group !== 'ended' && agent.state !== 'failed';
}

/** The state of `stage`, one of the agents of the work item's kind's flow
    (flowFor). `entry.asks` are its open blocking asks, oldest first. */
export function stageState(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>, stage: FlowAgent): StageState {
  const { item, agents, asks } = entry;
  const flow = flowFor(item.work_kind);
  const at = flow.indexOf(stage);
  const current = item.flow_step ? flow.indexOf(item.flow_step) : -1;
  if (item.state === 'done') return 'done';
  /* The stage's parts count too: a part that asks holds its stage. */
  const own = agents.filter(agent => agent.flow_agent === stage);
  const asked = at === current && (own.some(agent => needsUser(agent, asks)) || replyingAgents(own).length > 0);
  if (!asked && sentBackAgent(entry, asks)?.flow_agent === stage) return 'sent_back';
  if (at < current) return 'done';
  if (at > current) return 'not_started';
  if (asked) return 'needs_you';
  const newest = newestAgentOfStep(item, agents);
  if (newest && endedAsk(asks, newest)) return 'stopped';
  if (agents.some(agent => agent.session_id === item.done_stage_session && runsOn(agent))) return 'finishing';
  if (item.done_stage_session !== null) return 'done';
  if (own.some(agentWorks) || item.handoff_under_way) return 'working';
  /* No agent has run the stage yet, and what is open is the user's Start. */
  if (own.length === 0 && asks.length > 0) return 'needs_you';
  return newest && betweenTurns(newest) ? 'idle' : 'stopped';
}

/** Whether `stage`, which reads `state`, needs the user for a reply alone: one
    of its agents waits for one, and none needs the user otherwise. */
export function waitsForReply({ agents, asks }: Pick<InboxEntry, 'agents' | 'asks'>, stage: FlowAgent, state: StageState): boolean {
  const own = agents.filter(agent => agent.flow_agent === stage);
  return state === 'needs_you' && replyingAgents(own).length > 0 && !own.some(agent => needsUser(agent, asks));
}

/* Whether the part or the stage an agent ran is finished, by that agent: an
   earlier attempt of a stage finished nothing. An agent outside its kind's
   flow, such as one that answers a question beside the work, has no stage
   left to finish. */
function finished(agent: InboxAgent, { item, agents }: AgentPlace): boolean {
  if (buildsAPart(item, agent)) {
    const part = agentPart(item, agent);
    return item.state === 'done' || part?.state === 'done' || part?.state === 'merged';
  }
  const flow: readonly string[] = flowFor(item.work_kind);
  const at = flow.indexOf(agent.flow_agent);
  if (at < 0) return true;
  const newest = newestAgentOfStep({ ...item, flow_step: agent.flow_agent }, agents);
  if (newest && newest.session_id !== agent.session_id) return false;
  return item.state === 'done' || at < flow.indexOf(item.flow_step ?? '') || item.done_stage_session === agent.session_id;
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

/** The agent's work item and that work item's agents in `snapshot`, or null
    when the snapshot doesn't list the work item, as for a dropped one. */
export function agentPlace(snapshot: InboxSnapshot | null | undefined, agent: Pick<InboxAgent, 'work_item_id'>): AgentPlace | null {
  const item = snapshot?.work_items.find(entry => entry.id === agent.work_item_id);
  if (!snapshot || !item) return null;
  const byId = new Map(snapshot.sessions.map(row => [row.session_id, row]));
  return { item, agents: workItemAgents(item, byId, snapshot.sessions.filter(row => row.work_item_id === item.id)) };
}

/** What an agent reads. `place` is its work item with that work item's
    agents, or null for one the snapshot doesn't list; `asks` are the
    snapshot's open asks. */
export function agentWork(agent: InboxAgent, place: AgentPlace | null, asks: readonly FactoryAsk[]): AgentWork {
  /* A hosted agent can pause or stop with its sign-off still open. Keep
     that ask on the stage and in the Inbox, but let the agent's row show
     Stop or Resume unless another ask holds it. */
  const stopped = agent.state === 'stopped' && (agent.line_code === 'stopped'
    || agent.line_code === 'stopped_wrote_note' || agent.line_code === 'stopped_no_note');
  const signOff = (agent.state === 'stopping' || stopped) && isOneOf(HOSTED_HARNESSES, agent.harness)
    ? signOffAsk(asks, agent) : undefined;
  if (needsUser(agent, signOff ? asks.filter(ask => ask !== signOff) : asks)) return 'needs_you';
  if (agentWorks(agent)) return 'working';
  /* A signed-off agent that failed or was interrupted later says so on its
     own row. One that a Stop ended reads Done still, since its work is, as
     Pause all ends each idle agent. */
  const stoppedDone = agent.line_code === 'stopped' && place !== null && finished(agent, place);
  if (agent.group === 'stopped' && !stoppedDone || agent.state === 'failed' || endedAsk(asks, agent)) return 'stopped';
  const ended = agent.group === 'ended';
  if (agent.flow_agent === 'coordinator') return ended ? 'done' : 'idle';
  if (agent.flow_agent === 'sub_session') return ended || agent.sub_session_report?.arrived_at ? 'done' : 'needs_you';
  if (!place) return ended ? 'done' : 'idle';
  if (wasSentBack(agent, place, asks)) return 'stopped';
  if (finished(agent, place)) return 'done';
  /* The user's answer is on its way to the stage's newest agent, which starts its next turn. */
  const next = !ended && place.item.handoff_under_way && newestAgentOfStep(place.item, place.agents)?.session_id === agent.session_id;
  if (next) return 'working';
  return ended ? 'stopped' : 'idle';
}

/** Whether the agent's work is what an open redo sends back, so its row says
    Sent back rather than Stopped. */
export function wasSentBack(agent: InboxAgent, place: AgentPlace, asks: readonly FactoryAsk[]): boolean {
  return sentBackAgent(place, asks)?.session_id === agent.session_id;
}
