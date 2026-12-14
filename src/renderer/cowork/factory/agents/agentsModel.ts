/*
 * The Agents list's rules over the window's one snapshot (parseInboxSnapshot
 * in inbox/inboxModel.ts reads every part it needs): the coordinators in
 * their own group, every other agent in one of five groups by its row's
 * `group`, the Open, Ended and All views with their counts, the work item
 * and harness filters, each agent's open asks, the count the Load card and
 * the side bar show, and whose records Delete records… takes. Everything
 * here is pure, so the views and their tests share one source of each rule.
 */
import type { FactoryAsk } from '../asks/types';
import {
  AGENT_GROUPS, agentRuns, type AgentGroup, type AgentHarness, type InboxAgent, type InboxSnapshot, type SessionCost,
  type TodayTotals,
} from '../inbox/inboxModel';

/* The harness filter's choices and the saved view's harness are
   SessionRow.harness's values. */
export { AGENT_HARNESSES, isAgentHarness, type AgentHarness } from '../inbox/inboxModel';

/* The saved view: `GET` and `PATCH /api/v1/factory/agents/preferences` in
   cowork-server. null filters mean All work items and All harnesses. */
export interface AgentsPreferences {
  work_item_id: string | null;
  harness: AgentHarness | null;
  show_cost: boolean;
}

export const defaultAgentsPreferences: AgentsPreferences = { work_item_id: null, harness: null, show_cost: false };

export type AgentsFilters = Pick<AgentsPreferences, 'work_item_id' | 'harness'>;

/* The project's coordinator: the one that runs, or the newest one. */
export function coordinatorOf(sessions: readonly InboxAgent[], projectId: string): InboxAgent | undefined {
  return [...sessions].filter(row => row.flow_agent === 'coordinator' && row.project_id === projectId)
    .sort((a, b) => Number(a.group === 'ended') - Number(b.group === 'ended')
      || Date.parse(b.launched_at ?? b.state_since ?? '') - Date.parse(a.launched_at ?? a.state_since ?? ''))[0];
}

export function isCoordinator(agent: InboxAgent): boolean {
  return agent.flow_agent === 'coordinator';
}

/**
 * The agents working or waiting on the user, which the Load card's headline
 * and the side bar's Agents count show. A coordinator doesn't count, and neither does
 * an idle, stopped or ended agent.
 */
export function countActiveAgents(rows: readonly InboxAgent[]): number {
  return rows.filter(row => !isCoordinator(row) && agentRuns(row)).length;
}

/**
 * Delete records… deletes only a stopped or ended agent's records, by its
 * row's group as the design's running count reads it: an idle agent runs,
 * though countActiveAgents leaves it out. The sidecar refuses a running agent
 * on its own as well.
 */
export function canDeleteRecords(agent: InboxAgent): boolean {
  return agent.group === 'stopped' || agent.group === 'ended';
}

function matches(row: InboxAgent, filters: AgentsFilters): boolean {
  return (filters.work_item_id === null || row.work_item_id === filters.work_item_id)
    && (filters.harness === null || row.harness === filters.harness);
}

function oldestFirst(a: InboxAgent, b: InboxAgent): number {
  return Date.parse(a.state_since) - Date.parse(b.state_since) || a.session_id.localeCompare(b.session_id);
}

/* Each group lists the agent that entered it first on top, so the longest
   wait leads Needs you; Ended lists the latest end first. */
const GROUP_ORDER: Record<AgentGroup, (a: InboxAgent, b: InboxAgent) => number> = {
  needs_you: oldestFirst,
  working: oldestFirst,
  idle: oldestFirst,
  stopped: oldestFirst,
  ended: (a, b) => oldestFirst(b, a),
};

export interface AgentsList {
  /* Pinned on top, out of the groups and the filters. */
  coordinators: InboxAgent[];
  /* The agents other than coordinators, before the filters. */
  total: number;
  /* The filtered agents by group, each in its group's order. */
  groups: Record<AgentGroup, InboxAgent[]>;
  /* The agents the filters let through. */
  shown: number;
}

export function agentsList(rows: readonly InboxAgent[], filters: AgentsFilters, revealId?: string): AgentsList {
  const groups: Record<AgentGroup, InboxAgent[]> = { needs_you: [], working: [], idle: [], stopped: [], ended: [] };
  const coordinators: InboxAgent[] = [];
  let total = 0;
  for (const row of rows) {
    if (isCoordinator(row)) {
      coordinators.push(row);
      continue;
    }
    total++;
    if ((matches(row, filters) || row.session_id === revealId) && row.group in groups) groups[row.group].push(row);
  }
  for (const group of AGENT_GROUPS) groups[group].sort(GROUP_ORDER[group]);
  const shown = AGENT_GROUPS.reduce((sum, group) => sum + groups[group].length, 0);
  return { coordinators: coordinators.sort(oldestFirst), total, groups, shown };
}

/* Work item id to title, from the same snapshot. */
export function workItemTitles(snapshot: InboxSnapshot | null): Map<string, string> {
  return new Map((snapshot?.work_items ?? []).map(item => [item.id, item.title]));
}

export interface WorkItemOption {
  id: string;
  /* null for a work item the snapshot doesn't list. */
  title: string | null;
}

/* The work item filter's choices: each work item that has an agent, the
   titled ones first by title, then the ones the snapshot doesn't list by ID.
   The saved choice stays among them when its agents are gone, so the filter
   still names what it holds. */
export function workItemOptions(rows: readonly InboxAgent[], titles: Map<string, string>, saved: string | null): WorkItemOption[] {
  const ids = new Set(rows.filter(row => !isCoordinator(row)).flatMap(row => row.work_item_id ?? []));
  if (saved !== null) ids.add(saved);
  return [...ids].map(id => ({ id, title: titles.get(id) ?? null }))
    .sort((a, b) => Number(a.title === null) - Number(b.title === null) || (a.title ?? a.id).localeCompare(b.title ?? b.id));
}

export function costsBySession(costs: readonly SessionCost[]): Map<string, SessionCost> {
  return new Map(costs.map(cost => [cost.session_id, cost]));
}

/* Today's totals count from the sidecar's local midnight (TodayTotals.since).
   Once this Mac's midnight passes they are yesterday's until the next read,
   so they hold for today only while `since` is today's midnight. */
export function totalsAreToday(today: TodayTotals, now: number): boolean {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  return Date.parse(today.since) === midnight.getTime();
}

/* The list's views: Open holds every agent that hasn't ended, Ended the
   ended ones, and All both. */
export const AGENTS_VIEWS = ['open', 'ended', 'all'] as const;
export type AgentsView = typeof AGENTS_VIEWS[number];

export const VIEW_GROUPS: Readonly<Record<AgentsView, readonly AgentGroup[]>> = {
  open: ['needs_you', 'working', 'idle', 'stopped'],
  ended: ['ended'],
  all: AGENT_GROUPS,
};

/* Each view's count: the rows it shows under the filters, folded groups
   included, so a pill and its rows never disagree. */
export function viewCounts(list: AgentsList): Record<AgentsView, number> {
  const count = (view: AgentsView) => VIEW_GROUPS[view].reduce((sum, group) => sum + list.groups[group].length, 0);
  return { open: count('open'), ended: count('ended'), all: count('all') };
}

/* Whether the coordinators' group shows on a view: on Open and All, since a
   coordinator never sits among the ended agents. */
export function viewShowsCoordinators(view: AgentsView): boolean {
  return view !== 'ended';
}

/* Each agent's open asks, by the ask's `session_id`. */
export function openAsksBySession(asks: readonly FactoryAsk[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const ask of asks) {
    if (ask.state !== 'open' || !ask.session_id) continue;
    counts.set(ask.session_id, (counts.get(ask.session_id) ?? 0) + 1);
  }
  return counts;
}

/* One harness's line on the Load card. */
export interface HarnessLoad {
  harness: AgentHarness;
  running: number;
  waiting: number;
}

/* The Load card: the agents running and those waiting on the user, both by
   countActiveAgents's rule, then a line per harness. Claude Code, Codex and
   Anton always get a line, as R6-Coordinator-Load draws them; a user's own
   Codex sign-in gets one while it runs an agent. So the lines add up to the
   headline. */
export interface AgentsLoad {
  running: number;
  waiting: number;
  harnesses: HarnessLoad[];
}

const LOAD_HARNESSES: readonly AgentHarness[] = ['claude_code', 'codex_engine', 'codex_tab', 'anton'];
const ALWAYS_LISTED: ReadonlySet<AgentHarness> = new Set(['claude_code', 'codex_engine', 'anton']);

export function agentsLoad(rows: readonly InboxAgent[]): AgentsLoad {
  const active = rows.filter(row => !isCoordinator(row) && agentRuns(row));
  const harnesses = LOAD_HARNESSES.map(harness => {
    const mine = active.filter(row => row.harness === harness);
    return { harness, running: mine.length, waiting: mine.filter(row => row.group === 'needs_you').length };
  }).filter(line => ALWAYS_LISTED.has(line.harness) || line.running > 0);
  return { running: active.length, waiting: active.filter(row => row.group === 'needs_you').length, harnesses };
}
