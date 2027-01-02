/*
 * A work item's progress line: one bar segment per agent its kind of work
 * runs, and the label's agent, step and parts count. Everything here comes
 * from one snapshot's work item, its open asks and its agents, so the line
 * reads the same on first load, after a restart and after each event.
 */
import type { FlowAgent } from '../../../../shared/factory-contract';
import { newestAgentOfStep } from '../../../../shared/factory-worktree';
import { declaredLabel, shownStep } from '../agentSteps';
import { flowFor } from '../flow';
import { startWaits, type HandoffStart } from '../start/handoffStart';
import type { InboxEntry, InboxWorkItem } from './inboxModel';
import { stageState, stepAnswered, waitsForReply, type StageState } from './stageState';

export interface ProgressSegment {
  agent: FlowAgent;
  state: StageState;
  /* Set while the stage needs the user for a reply alone (waitsForReply). */
  reply?: true;
}

/* Build's parts: done counts parts done or merged, total counts every part,
   a dropped one included. */
export interface PartsCount {
  done: number;
  failed: number;
  total: number;
}

export interface ProgressLine {
  /* One per agent of the kind's flow; empty when the row shows no bar. */
  segments: ProgressSegment[];
  agent: FlowAgent | null;
  step: string | null;
  label?: string;
  /* Set only while Build, or Debug, is the current agent and the work item
     has parts. */
  parts: PartsCount | null;
}

const PARTS_AGENTS: ReadonlySet<FlowAgent> = new Set(['build', 'debug']);

/* The bar follows the kind's flow, one segment per stage in its state
   (stageState). A work item started with no kind is on Plan, which
   picks the kind as it hands off, so its bar is Plan alone until then.
   A to-do, a draft that hasn't started, a work item with no kind past Plan,
   or a step outside its kind's flow shows no bar. */
function segmentsOf(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>): ProgressSegment[] {
  const { item } = entry;
  if (item.item_type !== 'work_item' || item.state === 'draft' || !item.flow_step) return [];
  const flow = flowFor(item.work_kind);
  return flow.includes(item.flow_step) ? flow.map(agent => {
    const state = stageState(entry, agent);
    return { agent, state, ...(waitsForReply(entry, agent, state) && { reply: true as const }) };
  }) : [];
}

function partsOf(item: InboxWorkItem): PartsCount | null {
  if (!item.flow_step || !PARTS_AGENTS.has(item.flow_step) || item.parts.length === 0) return null;
  return {
    done: item.parts.filter(part => part.state === 'done' || part.state === 'merged').length,
    failed: item.parts.filter(part => part.state === 'failed').length,
    total: item.parts.length,
  };
}

/* The label's agent. The sidecar creates every draft work item on Start
   work, so a draft names its kind's first agent instead: PR review for a PR
   review. A to-do runs no agent, whatever its kind. */
export function progressAgent(item: Pick<InboxWorkItem, 'item_type' | 'state' | 'work_kind' | 'flow_step'>): FlowAgent | null {
  if (item.item_type === 'work_item' && item.state === 'draft' && item.work_kind) return flowFor(item.work_kind)[0];
  return item.flow_step;
}

/* The line while a start of the next agent runs, or once it ended without
   the agent. The sidecar moves the work item to that agent's stage only with
   its go, so until then the start says which stage is next and how it
   stands. */
function startLine(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>, { agent, end }: HandoffStart): ProgressLine {
  const line = progressOf({ ...entry, item: { ...entry.item, flow_step: agent, agent_step: null, done_stage_session: null } });
  return { ...line, segments: line.segments.map(segment => (segment.agent === agent ? { agent, state: !end ? 'working' : startWaits(end) ? 'not_started' : 'needs_you' } : segment)) };
}

/** `asks` are the work item's open blocking asks; `agents` every agent on
 * it, in the order they joined; `start` the start of its next agent. */
export function progressOf(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>, start?: HandoffStart): ProgressLine {
  if (start) return startLine(entry, start);
  const { item } = entry;
  const agent = progressAgent(item);
  const step = stepAnswered(entry) ? null : shownStep(agent, item.work_kind, item.agent_step);
  const label = step && declaredLabel(newestAgentOfStep(item, entry.agents)?.stage_steps, step);
  return {
    segments: segmentsOf(entry),
    agent,
    step,
    ...(label && { label }),
    parts: partsOf(item),
  };
}
