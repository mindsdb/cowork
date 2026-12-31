/*
 * The Agents list's rules over the window's one snapshot (parseInboxSnapshot
 * in inbox/inboxModel.ts reads every part it needs): the coordinators in
 * their own group, every other agent under its work item with one row per
 * step of the work item's kind (workItemGroups), the Open, Ended and All
 * views with their counts, which still count each agent by its row's `group`
 * (agentsList), the work item and harness filters, each agent's open asks,
 * the count the Load card and the side bar show, and whose records Delete
 * records… takes. Everything here is pure, so the views and their tests
 * share one source of each rule.
 */
import { agentStep } from '../../../../shared/factory-worktree';
import { declaredLabel, shownStep, skippedTicketAt } from '../agentSteps';
import { askWaitingSince, holdsAgent, type FactoryAsk } from '../asks/types';
import { flowFor } from '../flow';
import {
  AGENT_GROUPS, agentBusy, SIDE_BAR_GROUPS, sideBarGroups, type AgentGroup, type AgentHarness, type InboxAgent, type InboxEntry,
  type InboxSnapshot, type SessionCost, type TodayTotals,
} from '../inbox/inboxModel';
import { stopApproved, wasSentBack } from '../inbox/stageState';
import { MAX_INDENT, nestPlaces, sessionsByParent, sessionsUnder, type NestPlace } from '../subSessions/sessionTree';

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
  return rows.filter(row => !isCoordinator(row) && agentBusy(row)).length;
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
export const GROUP_ORDER: Record<AgentGroup, (a: InboxAgent, b: InboxAgent) => number> = {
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

/* What a row's step column says: the agent's own step, "Signed off" for a
   step before the work item's current one, "Sent back" for a step after it,
   or nothing. */
export type RowStep = { kind: 'step'; step: string; label?: string } | { kind: 'signed_off' } | { kind: 'sent_back' } | null;

/* An ended session of a step whose row shows another session of it. */
export interface AgentsAttempt {
  agent: InboxAgent;
  /* Its place among its step's sessions in the order they joined, from 1. */
  number: number;
}

export interface AgentsRow {
  agent: InboxAgent;
  step: RowStep;
  /* The step's ended sessions other than this row's, newest first. Empty for
     a row that is not a step's head. */
  attempts: AgentsAttempt[];
  /* An ended agent in the All view, whose row has no harness label, no button
     and no Open Terminal. */
  quiet: boolean;
  /* An ended agent the view leaves out, which keeps a muted row because a
     session started from its work is in the view. The view's count leaves it out. */
  kept?: boolean;
  /* A session's place under the row it nests under (NestLines). */
  place?: NestPlace;
  /* The agent a session was started from, and whether its row must name it:
     past the last indent, or with no row of that agent over it. */
  parent?: InboxAgent;
  namesParent?: boolean;
}

export interface WorkItemGroup {
  /* null for the agents with no work item. */
  workItemId: string | null;
  /* The Inbox's entry; null with no work item, and for a work item the
     snapshot does not list. */
  entry: InboxEntry | null;
  rows: AgentsRow[];
}

/* The agents a work item's kind runs, in order. A work item with no kind yet
   is on Plan, which picks the kind as it hands off. */
function flowOf(entry: InboxEntry): readonly string[] {
  return entry.item.work_kind ? flowFor(entry.item.work_kind) : ['start_work'];
}

/* The step column of `agent` on its work item: its own step where agentStep
   names one, "Signed off" for an agent of a step the work item has left
   behind, or of any step once the work item is done, and "Sent back" for an
   agent whose work a Send back's redo starts again, or of a step after the
   current one. Only a Send back moves a work item back past a step that has an
   agent, as Review's does when it sends Build back, and that agent keeps its
   row until its step runs again. A stored step that no agent runs any more
   reads as shownStep says. An agent past a stop the user approved names no
   step until its next report, as on the work item's stage row
   (stopApproved). */
function rowStep(entry: InboxEntry, flow: readonly string[], agent: InboxAgent): RowStep {
  const step = shownStep(agent.flow_agent, entry.item.work_kind, agentStep(entry.item, entry.agents, agent));
  if (step !== null) {
    if (agent.flow_agent === 'start_work' && step === 'create_ticket' && skippedTicketAt(entry.item)) return { kind: 'signed_off' };
    if (stopApproved(agent, step)) return null;
    const label = declaredLabel(agent.stage_steps, step);
    return { kind: 'step', step, ...(label && { label }) };
  }
  const at = flow.indexOf(agent.flow_agent);
  if (at < 0) return null;
  if (entry.item.state === 'done') return { kind: 'signed_off' };
  const current = entry.item.flow_step ? flow.indexOf(entry.item.flow_step) : -1;
  if (wasSentBack(agent, entry, entry.asks)) return { kind: 'sent_back' };
  if (at < current) return { kind: 'signed_off' };
  return current >= 0 && at > current ? { kind: 'sent_back' } : null;
}

function firstLaunched(a: InboxAgent, b: InboxAgent): number {
  return Date.parse(a.launched_at ?? a.state_since) - Date.parse(b.launched_at ?? b.state_since)
    || a.session_id.localeCompare(b.session_id);
}

/* One work item's rows. `agents` are the agents that name the work item, the
   filtered-out ones included, and `passes` is the filters' answer for each.
   They take the order they joined the work item in (entry.agents). Each step
   of the kind's flow gives one head row, for its newest session the view
   holds. An older session of the step that the view holds and that has not
   ended keeps a full row above the head, so an agent that runs or waits on
   the user never sits under the head's attempts. Every ended session of the
   step but the head is one of the head's attempts, in every view. A step with
   no session in the view gives no row. A session the work item lists as one
   of a step's parts, such as Build's part a, is a row of its own in the view
   and is never an attempt, nor the head that holds them: parts run side by
   side, so a finished part replaced nothing. A step's rows keep the order
   they joined in. The agents outside the flow follow, in the order they
   joined. A session nests under the agent it was started from (withSessions).
   An ended agent with a session in the view keeps a row of its own over it,
   an earlier attempt too, whether or not the view holds the agent. */
function entryRows(entry: InboxEntry, agents: readonly InboxAgent[], passes: (agent: InboxAgent) => boolean,
  inView: (agent: InboxAgent) => boolean, quiet: (agent: InboxAgent) => boolean): AgentsRow[] {
  const place = new Map(entry.agents.map((agent, index) => [agent.session_id, index]));
  const joined = [...agents].sort((a, b) =>
    (place.get(a.session_id) ?? Number.POSITIVE_INFINITY) - (place.get(b.session_id) ?? Number.POSITIVE_INFINITY) || firstLaunched(a, b));
  const parts = new Set(entry.item.parts.flatMap(part => part.session_id ?? []));
  const flow = flowOf(entry);
  const holds = agentsWithSessions(joined, agent => passes(agent) && inView(agent), passes);
  const kept = (agent: InboxAgent) => holds.has(agent.session_id) && !inView(agent);
  const rowOf = (agent: InboxAgent, step: RowStep, attempts: AgentsAttempt[] = []): AgentsRow => ({
    agent, step, attempts, quiet: quiet(agent) || kept(agent), ...(kept(agent) && { kept: true }),
  });
  const rows: AgentsRow[] = [];
  for (const flowAgent of flow) {
    const every = joined.filter(agent => agent.flow_agent === flowAgent && !parts.has(agent.session_id));
    const sessions = every.filter(passes);
    const head = sessions.filter(inView).at(-1);
    const stepRows: AgentsRow[] = joined
      .filter(agent => agent.flow_agent === flowAgent && parts.has(agent.session_id) && passes(agent) && (inView(agent) || kept(agent)))
      .map(agent => rowOf(agent, rowStep(entry, flow, agent)));
    for (const agent of sessions) {
      if (agent !== head && (holds.has(agent.session_id) || agent.group !== 'ended' && inView(agent))) stepRows.push(rowOf(agent, rowStep(entry, flow, agent)));
    }
    if (head) {
      const attempts = sessions.filter(agent => agent !== head && agent.group === 'ended' && !holds.has(agent.session_id))
        .map((agent): AgentsAttempt => ({ agent, number: every.indexOf(agent) + 1 })).reverse();
      stepRows.push(rowOf(head, rowStep(entry, flow, head), attempts));
    }
    rows.push(...stepRows.sort((a, b) => joined.indexOf(a.agent) - joined.indexOf(b.agent)));
  }
  for (const agent of joined) {
    if (!flow.includes(agent.flow_agent) && !agent.sub_session && passes(agent) && (inView(agent) || kept(agent))) rows.push(rowOf(agent, null));
  }
  return withSessions(rows, joined, agent => passes(agent) && inView(agent) || holds.has(agent.session_id), agent => rowOf(agent, null));
}

/* The ended agents with a session in the view under them, however deep: the
   ones over each such session, up to the first that hasn't ended or that the
   filters leave out. */
function agentsWithSessions(agents: readonly InboxAgent[], shown: (agent: InboxAgent) => boolean, passes: (agent: InboxAgent) => boolean): ReadonlySet<string> {
  const byId = new Map(agents.map(agent => [agent.session_id, agent]));
  const holds = new Set<string>();
  for (const agent of agents) {
    if (!agent.sub_session || !shown(agent)) continue;
    let over = byId.get(agent.sub_session.parent_session_id);
    while (over && over.group === 'ended' && passes(over) && !holds.has(over.session_id)) {
      holds.add(over.session_id);
      over = over.sub_session && byId.get(over.sub_session.parent_session_id);
    }
  }
  return holds;
}

/* The rows with each session under the agent it was started from. A session
   whose agent has no row follows the others, and names that agent. */
function withSessions(rows: readonly AgentsRow[], agents: readonly InboxAgent[], shown: (agent: InboxAgent) => boolean,
  rowOf: (agent: InboxAgent) => AgentsRow): AgentsRow[] {
  const sessions = agents.filter(agent => agent.sub_session && shown(agent));
  if (sessions.length === 0) return [...rows];
  const children = sessionsByParent(sessions);
  const listed = new Set([...rows.map(row => row.agent.session_id), ...sessions.map(agent => agent.session_id)]);
  const alone = sessions.filter(agent => agent.sub_session && !listed.has(agent.sub_session.parent_session_id)).map((agent): AgentsRow => {
    const parent = agents.find(other => other.session_id === agent.sub_session?.parent_session_id);
    return { ...rowOf(agent), ...(parent && { parent, namesParent: true }) };
  });
  return [...rows, ...alone].flatMap(row => {
    const nested = sessionsUnder(row.agent, children);
    const places = nestPlaces(nested.map(({ depth }) => depth));
    return [row, ...nested.map(({ agent, parent, depth }, index): AgentsRow => ({
      ...rowOf(agent), place: places[index], parent, namesParent: depth > MAX_INDENT,
    }))];
  });
}

/* Most recently changed first, then by ID. */
function compareChanged(a: InboxEntry, b: InboxEntry): number {
  return b.item.changed_seq - a.item.changed_seq || a.item.id.localeCompare(b.item.id);
}

/*
 * The list under the coordinators: one group per work item that has a row in
 * `view`, then the agents with no work item. The work items come in the side
 * bar's order (sideBarGroups: Needs you by longest wait, In progress, Idle,
 * To-dos), then the ones the side bar leaves out, reminded or closed, most
 * recently changed first, then the ones the snapshot doesn't list, by ID. An
 * agent passes the filters as in agentsList, and `revealId` passes whatever
 * they say. A coordinator is in no group. A row here, but a kept one, plus an
 * attempt whose agent the view holds is one agent of the view's count
 * (viewCounts).
 */
export function workItemGroups(rows: readonly InboxAgent[], entries: readonly InboxEntry[], filters: AgentsFilters, view: AgentsView,
  revealId?: string): WorkItemGroup[] {
  const groupsInView: readonly AgentGroup[] = VIEW_GROUPS[view];
  const inView = (agent: InboxAgent) => groupsInView.includes(agent.group);
  const quiet = (agent: InboxAgent) => view === 'all' && agent.group === 'ended';
  const passes = (agent: InboxAgent) => matches(agent, filters) || agent.session_id === revealId;
  const byItem = new Map<string | null, InboxAgent[]>();
  for (const row of rows) {
    if (isCoordinator(row)) continue;
    const agents = byItem.get(row.work_item_id);
    if (agents) agents.push(row);
    else byItem.set(row.work_item_id, [row]);
  }
  const sideBar = sideBarGroups([...entries]);
  const listed = SIDE_BAR_GROUPS.flatMap(group => sideBar[group]);
  const inSideBar = new Set(listed);
  const ordered = [...listed, ...entries.filter(entry => !inSideBar.has(entry)).sort(compareChanged)];
  const groups: WorkItemGroup[] = ordered.map(entry => ({
    workItemId: entry.item.id, entry, rows: entryRows(entry, byItem.get(entry.item.id) ?? [], passes, inView, quiet),
  }));
  const known = new Set(entries.map(entry => entry.item.id));
  const plainRows = (agents: readonly InboxAgent[]): AgentsRow[] => agents.filter(agent => passes(agent) && inView(agent))
    .sort(firstLaunched).map(agent => ({ agent, step: null, attempts: [], quiet: quiet(agent) }));
  const unlisted = [...byItem.keys()].filter((id): id is string => id !== null && !known.has(id)).sort();
  for (const id of unlisted) groups.push({ workItemId: id, entry: null, rows: plainRows(byItem.get(id) ?? []) });
  groups.push({ workItemId: null, entry: null, rows: plainRows(byItem.get(null) ?? []) });
  return groups.filter(group => group.rows.length > 0);
}

/* Whether the coordinators' group shows on a view: on Open and All, since a
   coordinator never sits among the ended agents. */
export function viewShowsCoordinators(view: AgentsView): boolean {
  return view !== 'ended';
}

/* Each agent's ask that its row's line names and Answer opens, by the ask's
   `session_id`: the one it has waited on longest, and one that holds the
   agent (holdsAgent) before one that doesn't, such as a Library page's
   question. */
export function askBySession(asks: readonly FactoryAsk[]): Map<string, FactoryAsk> {
  const first = new Map<string, FactoryAsk>();
  const holds = (ask: FactoryAsk) => ask.session_id !== null && holdsAgent(ask, ask.session_id);
  for (const ask of asks) {
    if (ask.state !== 'open' || !ask.session_id) continue;
    const known = first.get(ask.session_id);
    if (!known || (holds(ask) === holds(known) ? Date.parse(askWaitingSince(ask)) < Date.parse(askWaitingSince(known)) : holds(ask))) {
      first.set(ask.session_id, ask);
    }
  }
  return first;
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
  const active = rows.filter(row => !isCoordinator(row) && agentBusy(row));
  const harnesses = LOAD_HARNESSES.map(harness => {
    const mine = active.filter(row => row.harness === harness);
    return { harness, running: mine.length, waiting: mine.filter(row => row.group === 'needs_you').length };
  }).filter(line => ALWAYS_LISTED.has(line.harness) || line.running > 0);
  return { running: active.length, waiting: active.filter(row => row.group === 'needs_you').length, harnesses };
}
