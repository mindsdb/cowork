/*
 * What a work item's page shows, worked out from the Inbox's entry, the
 * snapshot's costs, the Library's pages on the work item and the description's
 * versions, with no drawing: the agents grouped by state with each finding
 * under its writer, the Steps card's rows, the Time and cost card's sums and
 * shares, and the Activity timeline with its filters. WorkItemPage draws it.
 */
import type { FlowAgent } from '../../../../shared/factory-contract';
import type { FactoryAsk } from '../asks/types';
import type { PageSummary, PageVersion } from '../library/pages';
import type { WorkItem } from '../workItems';
import { dotState, type DotState } from '../parts/StateDot';
import type { PartTimeKind } from '../parts/PartTime';
import { AGENT_GROUPS, BLOCKING_ASK_KINDS, type AgentGroup, type InboxAgent, type InboxEntry, type SessionCost } from './inboxModel';
import type { SegmentState } from './progress';

/* The dot each group's bar shows. The sidecar files only `done` under
   `ended` (state_group in cowork-server's cowork/factory/session_state.py),
   so that bar reads Done. */
const GROUP_DOTS: Readonly<Record<AgentGroup, DotState>> = {
  needs_you: 'needs_you', working: 'working', idle: 'idle', stopped: 'stopped', ended: 'done',
};

/* The time each group's rows show, with its icon: how long a Needs you agent
   has waited, how long a Working one has run, how long an Idle one has sat,
   the day a Stopped one stopped, and when a Done one finished. */
const GROUP_TIMES: Readonly<Record<AgentGroup, PartTimeKind>> = {
  needs_you: 'waiting', working: 'running', idle: 'idle', stopped: 'stopped', ended: 'done',
};

export interface AgentRowView {
  agent: InboxAgent;
  dot: DotState;
  /* The agent's current step, such as `plan`, or null. */
  step: string | null;
  /* Its open asks that wait on the user. */
  asks: number;
  time: PartTimeKind;
  /* The Library pages it wrote on this work item, newest first. */
  findings: PageSummary[];
}

export interface AgentGroupView {
  group: AgentGroup;
  dot: DotState;
  rows: AgentRowView[];
}

/* The work item's findings: its Library pages but its own description,
   newest first. */
export function workItemFindings(entry: Pick<InboxEntry, 'item'>, pages: readonly PageSummary[]): PageSummary[] {
  const { item } = entry;
  return pages
    .filter(page => page.work_item_id === item.id && page.page_id !== item.notes_page_id && !page.trashed_at)
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}

type StepAgent = Pick<InboxAgent, 'session_id' | 'flow_agent'>;

/* An agent's current step, on its row here and on its own page: its part's
   step, else the work item's step while the agent is the newest one of the
   work item's current flow agent. `agents` is the work item's agents in
   its order (workItemAgents). */
export function agentStep(item: Pick<WorkItem, 'parts' | 'flow_step' | 'agent_step'>, agents: readonly StepAgent[],
  agent: StepAgent): string | null {
  const part = item.parts.find(candidate => candidate.session_id === agent.session_id);
  if (part?.agent_step) return part.agent_step;
  if (agent.flow_agent !== item.flow_step) return null;
  const newest = agents.filter(candidate => candidate.flow_agent === agent.flow_agent).at(-1);
  return newest?.session_id === agent.session_id ? item.agent_step : null;
}

/* The work item's ticket: its first Linear source, else its first GitHub
   issue. A pull request is never the ticket, since the PR row shows it. */
export function ticketSource(item: Pick<WorkItem, 'sources'>): WorkItem['sources'][number] | undefined {
  return item.sources.find(source => source.provider === 'linear')
    ?? item.sources.find(source => source.provider === 'github' && /\/issues\/\d+/.test(source.url));
}

/* The agent that captured the work item, when its origin names a session
   the snapshot holds; undefined when the user created it. */
export function creatorAgent(item: Pick<WorkItem, 'origin'>, sessions: readonly InboxAgent[]): InboxAgent | undefined {
  const sessionId = item.origin?.session_id;
  return sessionId ? sessions.find(agent => agent.session_id === sessionId) : undefined;
}

/* The open asks of `agent` that wait on the user, from every open ask the
   snapshot holds. */
export function agentAskCount(asks: readonly FactoryAsk[], agent: InboxAgent): number {
  return asks.filter(ask => ask.session_id === agent.session_id && ask.state === 'open' && BLOCKING_ASK_KINDS.has(ask.kind)).length;
}

/* One group per state that has agents, in the Agents list's order, each
   agent with the findings it wrote nested under it. */
export function agentGroups(entry: Pick<InboxEntry, 'item' | 'agents'>, asks: readonly FactoryAsk[], findings: readonly PageSummary[]): AgentGroupView[] {
  return AGENT_GROUPS.flatMap(group => {
    const rows = entry.agents.filter(agent => agent.group === group).map((agent): AgentRowView => ({
      agent,
      dot: agent.state ? dotState(agent.state) : GROUP_DOTS[group],
      step: agentStep(entry.item, entry.agents, agent),
      asks: agentAskCount(asks, agent),
      time: agent.state === 'failed' ? 'failed' : GROUP_TIMES[group],
      findings: findings.filter(page => page.writer_session_id === agent.session_id),
    }));
    return rows.length ? [{ group, dot: GROUP_DOTS[group], rows }] : [];
  });
}

/* The Steps card's state for one agent of the kind's flow. */
export type StepState = 'done' | 'waiting' | 'current' | 'not_started';

export interface StepRow {
  agent: FlowAgent;
  state: StepState;
  /* The current agent's step, such as `plan`, on its row only. */
  step: string | null;
}

const STEP_STATES: Readonly<Record<SegmentState, StepState>> = {
  done: 'done', waiting: 'waiting', running: 'current', idle: 'current', next: 'not_started',
};

/* One row per agent of the kind's flow, in the progress line's states. */
export function stepRows(entry: Pick<InboxEntry, 'progress'>): StepRow[] {
  const { segments, agent, step } = entry.progress;
  return segments.map(segment => {
    const state = STEP_STATES[segment.state];
    return { agent: segment.agent, state, step: (state === 'waiting' || state === 'current') && segment.agent === agent ? step : null };
  });
}

export interface CostRow {
  agent: InboxAgent;
  /* Micro-USD in whole cents, or null when Cowork can't see the agent's
     cost. */
  usd: number | null;
  /* Its whole-percent share of the work item's priced cost, or null. */
  share: number | null;
}

export interface CostSummary {
  workSeconds: number;
  /* Micro-USD in whole cents, priced costs only: the rows' sum. */
  usd: number;
  rows: CostRow[];
}

/* Whole numbers that add up to `total`, by largest remainder: each value
   rounds down, and the largest remainders take the units left over. */
function roundToTotal(exact: readonly number[], total: number): number[] {
  const whole = exact.map(Math.floor);
  const left = total - whole.reduce((sum, value) => sum + value, 0);
  exact.map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index)
    .slice(0, left)
    .forEach(({ index }) => { whole[index] += 1; });
  return whole;
}

/* Whole percents that add up to 100, for amounts whose total is above zero. */
export function wholeShares(amounts: readonly number[]): number[] {
  const total = amounts.reduce((sum, amount) => sum + amount, 0);
  if (total <= 0) return amounts.map(() => 0);
  return roundToTotal(amounts.map(amount => amount * 100 / total), 100);
}

const MICRO_USD_PER_CENT = 10_000;

/* Micro-USD amounts rounded to whole cents that add up to their total's
   cents, so the rows a card shows add up to its head line. */
export function wholeCents(amounts: readonly number[]): number[] {
  const total = Math.round(amounts.reduce((sum, amount) => sum + amount, 0) / MICRO_USD_PER_CENT);
  return roundToTotal(amounts.map(amount => amount / MICRO_USD_PER_CENT), total).map(cents => cents * MICRO_USD_PER_CENT);
}

/* The Time and cost card: the agents' working time, their priced cost, and
   each agent's cost and share. The costs are whole cents that add up to
   the head line. An agent with no cost record, or one Cowork can't price,
   shows no cost and no share and adds nothing to the head. */
export function costSummary(agents: readonly InboxAgent[], costs: readonly SessionCost[]): CostSummary {
  const bySession = new Map(costs.map(cost => [cost.session_id, cost]));
  /* The costliest agent first, and an agent with no price last. */
  const priced = agents.map(agent => {
    const cost = bySession.get(agent.session_id);
    return { agent, cost, usd: cost && !cost.cost_unavailable && !agent.records_deleted ? cost.usd_priced : null };
  }).sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
  const amounts = wholeCents(priced.map(row => row.usd ?? 0));
  const usd = amounts.reduce((sum, amount) => sum + amount, 0);
  const shares = wholeShares(amounts);
  return {
    workSeconds: priced.reduce((sum, row) => sum + (row.cost?.working_seconds ?? 0), 0),
    usd,
    rows: priced.map((row, index) => ({ agent: row.agent, usd: row.usd === null ? null : amounts[index],
      share: row.usd === null || usd <= 0 ? null : shares[index] })),
  };
}

export type ActivityFilter = 'all' | 'asks' | 'agents' | 'findings' | 'description';
export const ACTIVITY_FILTERS: readonly ActivityFilter[] = ['all', 'asks', 'agents', 'findings', 'description'];

export type ActivityEntry =
  | { type: 'ask'; key: string; at: string; ask: FactoryAsk; agent: InboxAgent | undefined }
  | { type: 'launch'; key: string; at: string; agent: InboxAgent }
  | { type: 'finish'; key: string; at: string; agent: InboxAgent }
  | { type: 'finding'; key: string; at: string; page: PageSummary; agent: InboxAgent | undefined }
  | { type: 'description'; key: string; at: string; version: PageVersion; agent: InboxAgent | undefined; added: string | null }
  | { type: 'created'; key: string; at: string; agent: InboxAgent | undefined };

const FILTER_OF: Readonly<Record<ActivityEntry['type'], ActivityFilter | null>> = {
  ask: 'asks', launch: 'agents', finish: 'agents', finding: 'findings', description: 'description', created: null,
};

export function inFilter(entry: ActivityEntry, filter: ActivityFilter): boolean {
  return filter === 'all' || FILTER_OF[entry.type] === filter;
}

/* A description version an agent saved, with the first line it added. */
export interface DescriptionChange {
  version: PageVersion;
  added: string | null;
}

/* The Activity timeline, newest first, from what the window holds today:
   the open asks, each agent's latest launch and a Done agent's finish, each
   finding, each description version an agent saved, and the work item's
   creation, by `creator` when an agent captured it. Entries at the same
   time keep that order. */
export function activityEntries(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>, findings: readonly PageSummary[],
  description: readonly DescriptionChange[], creator?: InboxAgent): ActivityEntry[] {
  const agents = new Map(entry.agents.map(agent => [agent.session_id, agent]));
  const entries: ActivityEntry[] = [
    ...entry.asks.map((ask): ActivityEntry => ({ type: 'ask', key: 'ask:' + ask.ask_id, at: ask.opened_at,
      ask, agent: ask.session_id ? agents.get(ask.session_id) : undefined })),
    ...entry.agents.flatMap((agent): ActivityEntry[] => [
      ...(agent.state === 'done' ? [{ type: 'finish' as const, key: 'finish:' + agent.session_id, at: agent.state_since, agent }] : []),
      ...(agent.launched_at ? [{ type: 'launch' as const, key: 'launch:' + agent.session_id, at: agent.launched_at, agent }] : []),
    ]),
    ...findings.map((page): ActivityEntry => ({ type: 'finding', key: 'finding:' + page.page_id, at: page.updated_at,
      page, agent: page.writer_session_id ? agents.get(page.writer_session_id) : undefined })),
    ...description.map(({ version, added }): ActivityEntry => ({ type: 'description', key: 'description:' + version.version,
      at: version.created_at, version, added, agent: version.actor.id ? agents.get(version.actor.id) : undefined })),
    { type: 'created', key: 'created', at: entry.item.created_at, agent: creator },
  ];
  return entries
    .map((row, index) => ({ row, index }))
    .sort((a, b) => Date.parse(b.row.at) - Date.parse(a.row.at) || a.index - b.index)
    .map(({ row }) => row);
}

/* The first non-blank line of `after` that `before` doesn't hold, trimmed. */
export function firstAddedLine(before: string, after: string): string | null {
  const old = new Set(before.split('\n').map(line => line.trim()));
  const line = after.split('\n').map(text => text.trim()).find(text => text && !old.has(text));
  return line ?? null;
}

/* A Markdown line as its words: no list marker, quote mark or heading
   hashes, no emphasis or code marks, and no bold label such as
   "**Build, 12 min ago:**" that the entry already says. */
export function plainLine(line: string): string {
  return line
    .replace(/^(?:[-*+]|\d+[.)]|>|#{1,6})\s+/, '')
    .replace(/^\*\*[^*]+:\*\*\s*/, '')
    .replace(/(\*\*|__|\*|_|`)(.+?)\1/g, '$2')
    .trim();
}

/* Entries grouped under their local day, newest day first. `day` names
   each group, such as "Today" or "Mon". */
export function byDay<T extends { at: string }>(entries: readonly T[]): { day: string; entries: T[] }[] {
  const groups: { day: string; entries: T[] }[] = [];
  for (const row of entries) {
    const day = new Date(row.at).toDateString();
    const last = groups.at(-1);
    if (last?.day === day) last.entries.push(row);
    else groups.push({ day, entries: [row] });
  }
  return groups;
}
