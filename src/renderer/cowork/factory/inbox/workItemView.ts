/*
 * What a work item's page shows, worked out from the Inbox's entry, the
 * snapshot's costs, the Library's pages on the work item, the description's
 * versions and the work item's history (useWorkItemHistory), with no
 * drawing: the agents grouped by state with each one's state words, the
 * Findings card's pages,
 * the Steps card's rows, the Time and cost card's sums and shares, the
 * Activity timeline with its filters, and the labels over the description's
 * blocks that agents added. WorkItemPage draws it.
 */
import {
  LAUNCH_FAILED_REASONS, isOneOf, type FlowAgent, type TraySendRow, type WorkItemComment, type WorkItemEvent,
} from '../../../../shared/factory-contract';
import { isEndedCard, type FactoryAsk } from '../asks/types';
import { GROUP_ORDER } from '../agents/agentsModel';
import type { PageSummary, PageVersion } from '../library/pages';
import { writerOpenAsk } from '../library/trayModel';
import type { WorkItem } from '../workItems';
import { dotState, type DotState } from '../parts/StateDot';
import type { PartTimeKind } from '../parts/PartTime';
import {
  AGENT_GROUPS, BLOCKING_ASK_KINDS, INACTIVE_SESSION_STATES, isAgentHarness, type AgentGroup, type InboxAgent, type InboxEntry,
  type InboxSnapshot, type SessionCost,
} from './inboxModel';
import { waitsElsewhere } from './inboxLabels';
import type { SegmentState } from './progress';
import { openedHandoff } from './handoffEvents';
import { signedOffAt } from './workItemControlView';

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

/* What an agent's row reads in its state column (WI-Linear-a6), first match
   first: `waiting` ("Waiting on you") while the agent waits on the user,
   `waiting_elsewhere` ("Waiting") while it waits outside Cowork or at a
   usage limit, `working` while a turn runs, then `failed` and `stopped`,
   then `signed_off` ("Signed off 2:16 PM") once the user signed it off, and
   otherwise `done` or `idle`. Before the work item's history has loaded,
   whether the user signed the agent off is not known, so a row that would
   read Done, Idle or Signed off reads `unknown`, with no words. */
export type AgentRowState =
  | { kind: 'waiting' | 'waiting_elsewhere' | 'working' | 'failed' | 'stopped' | 'done' | 'idle' | 'unknown' }
  | { kind: 'signed_off'; at: string };

export interface AgentRowView {
  agent: InboxAgent;
  dot: DotState;
  state: AgentRowState;
  /* Its open asks that wait on the user. */
  asks: number;
  time: PartTimeKind;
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
   snapshot holds: the count its chip shows. */
export function agentAskCount(asks: readonly FactoryAsk[], agent: InboxAgent): number {
  return asks.filter(ask => ask.session_id === agent.session_id && ask.state === 'open' && BLOCKING_ASK_KINDS.has(ask.kind)).length;
}

/* A row's state (AgentRowState). `holds`: an open ask holds the agent on
   the user, by the sidecar's own rule (writerOpenAsk), which leaves out a
   hand-off's next-agent card, an ended card, a request to end and a Library
   page's question. As in the sidecar, an open ask holds no agent in an
   inactive state (INACTIVE_SESSION_STATES), such as a Start work that ended
   with its draft's sign-off still open. `events`: the work item's history,
   or null before it has loaded. */
export function agentRowState(agent: Pick<InboxAgent, 'session_id' | 'state' | 'group'>, holds: boolean,
  events: readonly WorkItemEvent[] | null): AgentRowState {
  const held = holds && !(agent.state !== null && INACTIVE_SESSION_STATES.has(agent.state));
  if (held || agent.group === 'needs_you') return { kind: 'waiting' };
  if (waitsElsewhere(agent)) return { kind: 'waiting_elsewhere' };
  if (agent.group === 'working') return { kind: 'working' };
  if (agent.state === 'failed') return { kind: 'failed' };
  if (agent.group === 'stopped') return { kind: 'stopped' };
  if (events === null) return { kind: 'unknown' };
  const at = signedOffAt(events, agent.session_id);
  if (at) return { kind: 'signed_off', at };
  return { kind: agent.group === 'ended' ? 'done' : 'idle' };
}

/* One group per state that has agents, each sorted as the Agents list sorts
   it (GROUP_ORDER), so Done lists the latest end first. The agents' pages
   show once, in the Findings card (workItemFindings), never under an agent.
   `events` is the work item's history, or null before it has loaded. */
export function agentGroups(entry: Pick<InboxEntry, 'agents'>, snapshot: InboxSnapshot | null,
  events: readonly WorkItemEvent[] | null): AgentGroupView[] {
  const asks = snapshot?.open_asks ?? [];
  return AGENT_GROUPS.flatMap(group => {
    const rows = entry.agents.filter(agent => agent.group === group).sort(GROUP_ORDER[group]).map((agent): AgentRowView => {
      const state = agentRowState(agent, writerOpenAsk(snapshot, agent.session_id), events);
      return {
        agent,
        dot: agent.state ? dotState(agent.state) : GROUP_DOTS[group],
        state,
        asks: agentAskCount(asks, agent),
        /* A row that waits elsewhere says how long it has waited, as its
           state word does, whichever group the sidecar files it in. */
        time: agent.state === 'failed' ? 'failed' : state.kind === 'waiting_elsewhere' ? 'waiting' : GROUP_TIMES[group],
      };
    });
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

export type ActivityFilter = 'all' | 'asks' | 'agents' | 'findings' | 'description' | 'comments';
export const ACTIVITY_FILTERS: readonly ActivityFilter[] = ['all', 'asks', 'agents', 'findings', 'description', 'comments'];

/* Who an entry names: the agent's row, or the name and flow agent its launch
   recorded when the snapshot no longer lists it. */
export type EntryAgent = Pick<InboxAgent, 'name' | 'flow_agent'>;

/* What a launch ran, for its chip: the harness and the picks. */
export type LaunchedPick = Pick<InboxAgent, 'harness' | 'pick'>;

/* The page a comment's send was made from, as its heading names it: a page
   the work item lists, by its title; the work item's description; or a
   page the work item no longer lists, such as one in the Trash or one
   moved to another work item. */
export type CommentPage = { on: 'page'; title: string } | { on: 'description' } | { on: 'other' };

export type ActivityEntry =
  | { type: 'ask'; key: string; at: string; ask: FactoryAsk; agent: InboxAgent | undefined }
  | { type: 'launch'; key: string; at: string; agent: EntryAgent; launched: LaunchedPick }
  | { type: 'finish'; key: string; at: string; agent: EntryAgent | undefined }
  /* `byYou`: the window asked for the Stop, as its `stop.requested` event's
     source says. The `stopped` event's own source says only when the Stop
     took: `sidecar` for a Stop the sidecar held until the turn ended (a
     Stop's wrap-up, or a Stop held while the agent waited on an ask or a
     usage limit), whoever asked for it. */
  | { type: 'stop'; key: string; at: string; agent: EntryAgent | undefined; byYou: boolean }
  | { type: 'end'; key: string; at: string; agent: EntryAgent | undefined }
  | { type: 'comment'; key: string; at: string; send: TraySendRow; agent: EntryAgent | undefined; page: CommentPage }
  /* A comment the user wrote on the work item while it was a to-do, which
     names no page and no writer (workItemComments). */
  | { type: 'todoComment'; key: string; at: string; comment: WorkItemComment }
  | { type: 'finding'; key: string; at: string; page: PageSummary; agent: EntryAgent | undefined }
  | { type: 'description'; key: string; at: string; version: PageVersion; agent: EntryAgent | undefined; added: string | null }
  | { type: 'created'; key: string; at: string; agent: InboxAgent | undefined };

const FILTER_OF: Readonly<Record<ActivityEntry['type'], ActivityFilter | null>> = {
  ask: 'asks', launch: 'agents', finish: 'agents', stop: 'agents', end: 'agents', comment: 'comments', todoComment: 'comments',
  finding: 'findings', description: 'description', created: null,
};

export function inFilter(entry: ActivityEntry, filter: ActivityFilter): boolean {
  return filter === 'all' || FILTER_OF[entry.type] === filter;
}

/* A description version an agent saved, with the line of each block it
   added that takes the block's label (addedBlocks). */
export interface DescriptionChange {
  version: PageVersion;
  blocks: string[];
}

/* The work item's history as its page read it (useWorkItemHistory). */
export interface ActivityHistory {
  events: readonly WorkItemEvent[];
  sends: readonly TraySendRow[];
  comments: readonly WorkItemComment[];
}

const NO_HISTORY: ActivityHistory = { events: [], sends: [], comments: [] };

/* A `session.ended` reason that starts a new conversation in the same
   session rather than ending it (`/clear`, `/resume` and a fork). */
const NOT_AN_END = new Set(['clear', 'resume', 'fork']);

function stringField(data: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = data[key];
  return typeof value === 'string' ? value : null;
}

/* The session an event ends, or null for any other event. A launch that
   failed before its agent ran ends with the launcher's LaunchFailedReason,
   which no reader counts as a finish (agent_ended in cowork-server's
   cowork/factory/handoffs.py skips it, and session_state files the agent as
   failed), so it is no end here either. */
function endedSession(event: WorkItemEvent): string | null {
  if (event.kind !== 'session.ended') return null;
  const reason = stringField(event.data, 'reason') ?? '';
  if (NOT_AN_END.has(reason) || (event.source === 'launcher' && isOneOf(LAUNCH_FAILED_REASONS, reason))) return null;
  return event.session_id;
}

/* The session an ended hand-off ask names: the agent that ended without one. */
function endedHandoffSession(event: WorkItemEvent): string | null {
  const handoff = openedHandoff(event);
  return handoff?.kind === 'ended' ? handoff.session : null;
}

/* A Stop's attempt, by its session and the attempt id its `stop.requested`
   and `stopped` events both carry (claim_stop in cowork-server's
   cowork/factory/stop_commands.py). Null for an event that names none. */
function stopAttempt(event: WorkItemEvent): string | null {
  const attempt = stringField(event.data, 'attempt_id');
  return event.session_id && attempt ? event.session_id + '\n' + attempt : null;
}

/* The Stops the window asked for: the attempts of the `stop.requested`
   events whose source is `window`. */
function windowStops(events: readonly WorkItemEvent[]): Set<string> {
  return new Set(events.flatMap(event => (event.kind === 'stop.requested' && event.source === 'window' ? stopAttempt(event) ?? [] : [])));
}

/* The page a comment names: the work item's description, else the page the
   work item lists, among `pages`, the work item's pages but its
   description (workItemFindings). */
function commentPage(item: Pick<WorkItem, 'notes_page_id'>, pages: readonly PageSummary[], pageId: string): CommentPage {
  if (pageId === item.notes_page_id) return { on: 'description' };
  const page = pages.find(candidate => candidate.page_id === pageId);
  return page ? { on: 'page', title: page.title } : { on: 'other' };
}

/* The entries the work item's events add: each launch, each Stop that took,
   the user's when the window asked for it, and each end, one per launch,
   which reads as a finish unless the agent ended without a hand-off (the
   ended hand-off ask that followed it). Then
   one comment per tray send made from the work item's pages, with the page
   `pageOf` names, and one per comment the user wrote on the work item while
   it was a to-do. An entry names the agent's row when the snapshot lists
   the session, else the name and flow agent its launch recorded. */
export function historyEntries(history: ActivityHistory, agents: ReadonlyMap<string, InboxAgent>,
  pageOf: (pageId: string) => CommentPage): ActivityEntry[] {
  const launches = new Map<string, EntryAgent>();
  for (const event of history.events) {
    const name = stringField(event.data, 'name');
    const flowAgent = stringField(event.data, 'flow_agent');
    if (event.kind === 'session.launching' && event.session_id && name && flowAgent) {
      launches.set(event.session_id, { name, flow_agent: flowAgent });
    }
  }
  const agentOf = (sessionId: string | null): EntryAgent | undefined =>
    sessionId === null ? undefined : agents.get(sessionId) ?? launches.get(sessionId);
  const askedStops = windowStops(history.events);
  const entries: ActivityEntry[] = [];
  /* Where each session's end since its latest launch sits in `entries`, so a
     second report of the same end (a hook's and the launcher's) adds
     nothing, and an ended hand-off ask marks it. */
  const ends = new Map<string, number>();
  for (const event of history.events) {
    const session = event.session_id;
    const ended = endedSession(event);
    const unhanded = endedHandoffSession(event);
    if (event.kind === 'session.launching' && session) {
      ends.delete(session);
      const row = agents.get(session);
      const agent = row ?? launches.get(session);
      if (!agent) continue;
      entries.push({ type: 'launch', key: 'launch:' + event.seq, at: event.at, agent, launched: {
        harness: isAgentHarness(event.harness) ? event.harness : row?.harness ?? null,
        pick: { model: stringField(event.data, 'model'), effort: stringField(event.data, 'effort') },
      } });
    } else if (event.kind === 'stopped') {
      const attempt = stopAttempt(event);
      entries.push({ type: 'stop', key: 'stop:' + event.seq, at: event.at, agent: agentOf(session),
        byYou: attempt !== null && askedStops.has(attempt) });
    } else if (ended) {
      if (!ends.has(ended)) ends.set(ended, entries.push({ type: 'finish', key: 'end:' + event.seq, at: event.at, agent: agentOf(ended) }) - 1);
    } else if (unhanded) {
      const index = ends.get(unhanded);
      const end = index === undefined ? undefined : entries[index];
      if (index !== undefined && end?.type === 'finish') entries[index] = { ...end, type: 'end' };
    }
  }
  for (const send of history.sends) {
    entries.push({ type: 'comment', key: 'comment:' + send.send_id, at: send.created_at, send,
      agent: agents.get(send.session_id) ?? launches.get(send.session_id), page: pageOf(send.page_id) });
  }
  for (const comment of history.comments) {
    entries.push({ type: 'todoComment', key: 'todoComment:' + comment.id, at: comment.created_at, comment });
  }
  return entries;
}

/* The agent that saved a version: its row when the snapshot lists the
   session, else the name and flow agent the version recorded, as the
   Library's version labels name it (useVersionLabels). Undefined when the
   version names no flow agent. */
export function versionAgent(version: PageVersion, agents: ReadonlyMap<string, InboxAgent>): EntryAgent | undefined {
  const row = version.actor.id ? agents.get(version.actor.id) : undefined;
  if (row) return row;
  const name = version.actor_name ?? version.actor.name;
  return name && version.actor_flow_agent ? { name, flow_agent: version.actor_flow_agent } : undefined;
}

/* The agent that wrote a page: its row when the snapshot lists the session,
   else the name and flow agent the page recorded. Undefined when the page
   names no flow agent. The Findings card and the Activity line name the
   writer by it, so both name it alike. */
export function pageAgent(page: Pick<PageSummary, 'writer_session_id' | 'writer_name' | 'writer_flow_agent'>,
  agents: ReadonlyMap<string, InboxAgent>): EntryAgent | undefined {
  const row = page.writer_session_id ? agents.get(page.writer_session_id) : undefined;
  if (row) return row;
  const flowAgent = page.writer_flow_agent;
  return flowAgent ? { name: page.writer_name || flowAgent, flow_agent: flowAgent } : undefined;
}

/* Whether a click or a key opens its page in the other pane: with ⌘ or Ctrl. */
export function otherPane(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return event.metaKey || event.ctrlKey;
}

/* The Activity timeline, newest first: the open asks, the agents' launches,
   Stops and ends, the comments, a to-do's included, each finding, each description version an
   agent saved, and the work item's creation, by `creator` when an agent
   captured it. An open ended card stays out, since its agent's end entry
   already says the agent ended without a hand-off. Before the history has
   an agent's launch or end, its latest launch and a Done agent's finish come
   from the snapshot, and so does the end without a hand-off of an agent
   whose ended card is open, whatever its state, at the card's opening.
   Entries at the same time keep that order. */
export function activityEntries(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks'>, findings: readonly PageSummary[],
  description: readonly DescriptionChange[], creator?: InboxAgent, history: ActivityHistory = NO_HISTORY): ActivityEntry[] {
  const agents = new Map(entry.agents.map(agent => [agent.session_id, agent]));
  const past = historyEntries(history, agents, pageId => commentPage(entry.item, findings, pageId));
  const launched = new Set(history.events.flatMap(event => (event.kind === 'session.launching' && event.session_id ? [event.session_id] : [])));
  const ended = new Set(history.events.flatMap(event => endedSession(event) ?? []));
  /* The open ended card of each session that has one. The sidecar opens it
     when the session ends (agent_ended in cowork-server's
     cowork/factory/handoffs.py), whatever the agent's row says, and a
     Failed or Interrupted row stays so at that end (session_state.py). */
  const endedCards = new Map(entry.asks.flatMap(ask => (isEndedCard(ask) && ask.session_id ? [[ask.session_id, ask] as const] : [])));
  const entries: ActivityEntry[] = [
    ...entry.asks.filter(ask => !isEndedCard(ask)).map((ask): ActivityEntry => ({ type: 'ask', key: 'ask:' + ask.ask_id,
      at: ask.opened_at, ask, agent: ask.session_id ? agents.get(ask.session_id) : undefined })),
    ...entry.agents.flatMap((agent): ActivityEntry[] => {
      const card = endedCards.get(agent.session_id);
      return [
        ...((card || agent.state === 'done') && !ended.has(agent.session_id)
          ? [{ type: card ? 'end' as const : 'finish' as const, key: 'finish:' + agent.session_id,
            at: card?.opened_at ?? agent.state_since, agent }] : []),
        ...(agent.launched_at && !launched.has(agent.session_id)
          ? [{ type: 'launch' as const, key: 'launch:' + agent.session_id, at: agent.launched_at, agent, launched: agent }] : []),
      ];
    }),
    ...past,
    ...findings.map((page): ActivityEntry => ({ type: 'finding', key: 'finding:' + page.page_id, at: page.updated_at,
      page, agent: pageAgent(page, agents) })),
    ...description.map(({ version, blocks }): ActivityEntry => ({ type: 'description', key: 'description:' + version.version,
      at: version.created_at, version, added: blocks[0] ?? null, agent: versionAgent(version, agents) })),
    { type: 'created', key: 'created', at: entry.item.created_at, agent: creator },
  ];
  return entries
    .map((row, index) => ({ row, index }))
    .sort((a, b) => Date.parse(b.row.at) - Date.parse(a.row.at) || a.index - b.index)
    .map(({ row }) => row);
}

/* A line's opening markers that a label goes after: indentation, quote
   marks, and a list item's marker. */
const LINE_MARKERS = /^ {0,3}(?:>[ \t]?)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?/;
/* What a label must not go before: a heading's hashes, whose text names the
   heading's address, a table row, HTML, a task's box, and a thematic break. */
const UNLABELED = /^(?:#{1,6}(?:\s|$)|\||<|\[[ xX]\]\s|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/;
/* A line that opens or closes a fenced code or math block. */
const FENCE = /^ {0,3}(`{3,}|~{3,}|\$\$)/;

/* For each line, whether it sits outside every fenced code or math block.
   A fence's own lines count as inside. */
function outsideFences(lines: readonly string[]): boolean[] {
  let fence: string | null = null;
  return lines.map(line => {
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (opener && opener[0] === fence[0] && opener.length >= fence.length) fence = null;
      return false;
    }
    if (opener) {
      fence = opener;
      return false;
    }
    return true;
  });
}

/* Where a label goes in a line outside a fenced block: after its quote and
   list marks. Null for a line that takes none: a blank one, an indented
   code line, or one that starts a heading, a table, HTML, a task box or a
   thematic break. */
function labelOffset(line: string): number | null {
  if (/^( {4}|\t)/.test(line)) return null;
  const at = LINE_MARKERS.exec(line)![0].length;
  const rest = line.slice(at);
  return !rest.trim() || UNLABELED.test(rest) ? null : at;
}

/* For each block of `after` that `before` doesn't hold, the line, trimmed,
   that takes the block's label: its first line outside a fenced block that
   a label can go before, else its first line. A block is a run of lines
   `before` lacks; a blank line neither starts nor ends one, so an append of
   two paragraphs is one block, and a heading's block is labeled on the
   paragraph under it. */
export function addedBlocks(before: string, after: string): string[] {
  const old = new Set(before.split('\n').map(line => line.trim()));
  const lines = after.split('\n');
  const outside = outsideFences(lines);
  const blocks: { first: string; labeled: string | null }[] = [];
  let open = false;
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const added = !old.has(trimmed);
    if (added && !open) blocks.push({ first: trimmed, labeled: null });
    const block = blocks.at(-1);
    if (added && block && block.labeled === null && outside[index] && labelOffset(line) !== null) block.labeled = trimmed;
    open = added;
  });
  return blocks.map(block => block.labeled ?? block.first);
}

/* A label over the block whose labeled line, trimmed, is `line`
   (addedBlocks). */
export interface BlockLabel {
  line: string;
  label: string;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~$&]/g, '\\$&');
}

/* The description's Markdown with each label, in bold, at the start of its
   block's labeled line, after the line's quote and list marks, so the reader
   draws "Build, 12 min ago:" before the words. A label goes on the first
   line outside a fenced block that matches and can take one (labelOffset).
   Every line stays on its own line number, so the reader's line addresses
   still hold. */
export function labelBlocks(body: string, labels: readonly BlockLabel[]): string {
  if (!labels.length) return body;
  const pending = new Map<string, string>();
  for (const { line, label } of labels) if (!pending.has(line)) pending.set(line, label);
  const lines = body.split('\n');
  const outside = outsideFences(lines);
  return lines.map((line, index) => {
    const label = outside[index] ? pending.get(line.trim()) : undefined;
    const at = label === undefined ? null : labelOffset(line);
    if (label === undefined || at === null) return line;
    pending.delete(line.trim());
    return line.slice(0, at) + '**' + escapeMarkdown(label) + '** ' + line.slice(at);
  }).join('\n');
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
