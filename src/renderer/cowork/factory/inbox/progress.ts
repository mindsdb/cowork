/*
 * A work item's progress line: one bar segment per agent its kind of work
 * runs, and the label's agent, step and parts count. Everything here comes
 * from one snapshot's work item, its open asks and its agents, so the line
 * reads the same on first load, after a restart and after each event.
 */
import type { FlowAgent } from '../../../../shared/factory-contract';
import type { FactoryAsk } from '../asks/types';
import { newestAgentOfStep } from '../../../../shared/factory-worktree';
import { declaredLabel, shownStep } from '../agentSteps';
import { flowFor } from '../flow';
import type { InboxAgent, InboxWorkItem } from './inboxModel';

/* The board's shared states: done (green), waiting on the user (amber),
   running (cyan), and plain for the current agent while it sits idle and for
   an agent that hasn't started. */
export type SegmentState = 'done' | 'waiting' | 'running' | 'idle' | 'next';

export interface ProgressSegment {
  agent: FlowAgent;
  state: SegmentState;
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

/* The current agent's segment. An open ask on the work item, or an agent of
   this step waiting on a prompt in its terminal, waits on the user. An agent
   of this step that runs is running. The newest agent of this step that has
   ended is done. Anything else is idle. */
function currentState(agent: FlowAgent, asks: readonly FactoryAsk[], agents: readonly InboxAgent[]): SegmentState {
  const own = agents.filter(a => a.flow_agent === agent);
  if (asks.length > 0 || own.some(a => a.group === 'needs_you')) return 'waiting';
  if (own.some(a => a.group === 'working')) return 'running';
  return own.at(-1)?.state === 'done' ? 'done' : 'idle';
}

/* The bar follows the kind's flow: the agents before `flow_step` are done and
   the ones after it are next. A done work item has finished its flow, so all
   of its agents read done, whether or not the snapshot still lists them. A
   work item started with no kind is on Start work, which picks the kind as it
   hands off, so its bar is Start work alone until then. A to-do, a draft that
   hasn't started, a work item with no kind past Start work, or a step outside
   its kind's flow shows no bar. */
function segmentsOf(item: InboxWorkItem, asks: readonly FactoryAsk[], agents: readonly InboxAgent[]): ProgressSegment[] {
  if (item.item_type !== 'work_item' || item.state === 'draft' || !item.flow_step) return [];
  const flow = flowFor(item.work_kind);
  const current = flow.indexOf(item.flow_step);
  if (current < 0) return [];
  return flow.map((agent, index) => ({
    agent,
    state: item.state === 'done' || index < current ? 'done' : index > current ? 'next' : currentState(agent, asks, agents),
  }));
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

/** `asks` are the work item's open blocking asks; `agents` every agent on
 * it, in the order they joined. */
export function progressOf(item: InboxWorkItem, asks: readonly FactoryAsk[], agents: readonly InboxAgent[]): ProgressLine {
  const agent = progressAgent(item);
  const step = shownStep(agent, item.work_kind, item.agent_step);
  const label = step && declaredLabel(newestAgentOfStep(item, agents)?.stage_steps, step);
  return {
    segments: segmentsOf(item, asks, agents),
    agent,
    step,
    ...(label && { label }),
    parts: partsOf(item),
  };
}
