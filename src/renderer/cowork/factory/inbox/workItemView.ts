/*
 * What a work item's page shows, worked out from the Inbox's entry, the
 * snapshot's costs, the Library's pages on the work item, the description's
 * versions and the work item's history (useWorkItemHistory), with no
 * drawing: the agents grouped by state with each one's state words, the
 * Findings card's pages,
 * the Stages card's rows, the Time and cost card's sums and shares, the
 * Activity timeline with its filters, and the labels over the description's
 * blocks that agents added. WorkItemPage draws it.
 */
import {
  LAUNCH_FAILED_REASONS, PROPOSAL_LAUNCH_MODES, REPORT_WRITTEN_KIND, isOneOf,
  type FlowAgent, type TraySendRow, type WorkItemComment, type WorkItemEvent,
} from '../../../../shared/factory-contract';
import { normalizeLineBreaks } from '../../components/markdown/markdownEditorText';
import { isEndedCard, type FactoryAsk } from '../asks/types';
import { GROUP_ORDER } from '../agents/agentsModel';
import type { PageSummary, PageVersion } from '../library/pages';
import type { WorkItem, WorkItemPart } from '../workItems';
import { agentPart, buildsAPart } from '../../../../shared/factory-worktree';
import type { DotState } from '../parts/StateDot';
import type { PartTimeKind } from '../parts/PartTime';
import {
  BLOCKING_ASK_KINDS, everyAsk, isAgentHarness, type AgentGroup, type InboxAgent, type InboxEntry,
  type InboxSnapshot, type SessionCost,
} from './inboxModel';
import { sessionsByParent, sessionsUnder } from '../subSessions/sessionTree';
import type { PartsCount } from './progress';
import { openedHandoff } from './handoffEvents';
import { agentChip, agentDot, type AgentChipState } from './agentControl';
import { agentWork, wasSentBack, workDot, type AgentPlace, type AgentWork, type StageState } from './stageState';
import { signedOffAt } from './workItemControlView';

/* The time each state's rows show, with its icon: how long a Needs you agent
   has waited, how long a Working one has run, the day a Stopped one stopped,
   and when a Done one finished. */
const STATE_TIMES: Readonly<Record<AgentRowGroup, PartTimeKind>> = {
  needs_you: 'waiting', working: 'running', stopped: 'stopped', done: 'done',
};

/* The groups of a work item's agents: the four states an agent reads
   (agentWork), in the page's order. A pausing agent lists under Working and a
   paused one under Stopped (ROW_GROUPS). Its coordinator joins no work item. */
export const AGENT_ROW_GROUPS = ['needs_you', 'working', 'stopped', 'done'] as const satisfies readonly AgentWork[];
export type AgentRowGroup = (typeof AGENT_ROW_GROUPS)[number];

/* How the rows of each group sort: as the Agents list sorts the group. */
const ROW_ORDER: Readonly<Record<AgentRowGroup, AgentGroup>> = {
  needs_you: 'needs_you', working: 'working', stopped: 'stopped', done: 'ended',
};

/* What an agent's row reads in its state column (WI-Linear-a6): its state in
   one word (agentChip), `sent_back` while a stopped agent's redo waits on the
   user's Start, or, on a done agent the user signed off, `signed_off`
   ("Signed off 2:16 PM"). Before the work item's history has loaded, whether
   the user signed the agent off is not known, so a done row reads `unknown`,
   with no words. */
export type AgentRowState =
  | { kind: AgentRowGroup | 'pausing' | 'paused' | 'sent_back' | 'unknown' }
  | { kind: 'signed_off'; at: string };

/* The group each state lists under. A redo waits on the user's Start, so Sent
   back lists under Needs you, as WI-SentBack-Strip draws it. */
const ROW_GROUPS: Readonly<Record<AgentRowState['kind'], AgentRowGroup>> = {
  needs_you: 'needs_you', sent_back: 'needs_you', working: 'working', pausing: 'working', stopped: 'stopped', paused: 'stopped',
  done: 'done', signed_off: 'done', unknown: 'done',
};

export interface AgentRowView {
  agent: InboxAgent;
  /* The group its row lists under. */
  group: AgentRowGroup;
  dot: DotState;
  state: AgentRowState;
  /* Its open asks that wait on the user. */
  asks: number;
  time: PartTimeKind;
  /* The agents that build the parts of its split, nested under its row,
     in their parts' order; empty on every other row. */
  parts: PartRowView[];
  /* The sessions started from its work, and from theirs, nested under its row
     after its parts. */
  sessions: SessionRowView[];
}

/* A session, as a row nested under the agent it was started from. */
export interface SessionRowView extends Omit<AgentRowView, 'parts' | 'sessions'> {
  /* 1 for a session started from the agent or the part whose row leads it. */
  depth: number;
  /* The agent it was started from. */
  parent: InboxAgent;
}

/* A part's agent, as a row nested under the agent that split the work
   (partParents): "Build a", its part's sub-issue and behavior, and why a
   stopped part stopped, with Run again. */
export interface PartRowView extends Omit<AgentRowView, 'parts'> {
  /* The part's label, such as `a`. */
  label: string;
  /* The work item's part, once the work item lists it; until then the row
     knows only its label. */
  part: WorkItemPart | undefined;
  /* Why a stopped part stopped, while its row reads Stopped. */
  failure: string | null;
  /* The row offers Run again, which starts the part's agent afresh on its
     part: while the row reads Stopped. A paused part's agent comes back
     through Resume on its own page. */
  runAgain: boolean;
}

export interface AgentGroupView {
  group: AgentRowGroup;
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

/* A row's state (AgentRowState) for its `chip`, but Sent back, which agentRow
   reads first. `events`: the work item's history, or null before it has
   loaded. */
function agentRowState(agent: InboxAgent, chip: AgentChipState, events: readonly WorkItemEvent[] | null): AgentRowState {
  if (chip !== 'done') return { kind: chip === 'idle' ? 'stopped' : chip };
  if (events === null) return { kind: 'unknown' };
  const at = signedOffAt(events, agent.session_id);
  return at ? { kind: 'signed_off', at } : { kind: 'done' };
}

/* Each part's agent on the work item, by its session, with the agent it
   nests under: the newest agent of the same flow agent that builds no part,
   as Build's own agent is for Build's parts. A part's agent with no such
   agent on the work item is left out, so its row stands on its own. */
export function partParents(entry: Pick<InboxEntry, 'item' | 'agents'>): Map<string, InboxAgent> {
  const { item, agents } = entry;
  const parents = new Map<string, InboxAgent>();
  for (const agent of agents) {
    if (!buildsAPart(item, agent)) continue;
    const parent = agents.filter(other => other.flow_agent === agent.flow_agent && !buildsAPart(item, other)).at(-1);
    if (parent) parents.set(agent.session_id, parent);
  }
  return parents;
}

/* An agent's row, before the parts of its split nest under it. A stopped
   or paused agent whose Send back's redo waits on the user's Start reads
   Sent back. */
function agentRow(place: AgentPlace, agent: InboxAgent, snapshot: InboxSnapshot | null,
  events: readonly WorkItemEvent[] | null): Omit<AgentRowView, 'parts' | 'sessions'> {
  const asks = snapshot?.open_asks ?? [];
  const work = agentWork(agent, place, asks);
  const chip = agentChip(agent, work);
  const sentBack = work === 'stopped' && wasSentBack(agent, place, asks);
  const state: AgentRowState = sentBack ? { kind: 'sent_back' } : agentRowState(agent, chip, events);
  const group = ROW_GROUPS[state.kind];
  let time = STATE_TIMES[group];
  if (agent.state === 'failed') time = 'failed';
  else if (state.kind === 'paused') time = 'paused';
  return {
    agent, group, state, time,
    dot: sentBack ? workDot('sent_back') : agentDot(chip, agent),
    asks: agentAskCount(asks, agent),
  };
}

/* A part's agent's row. A part the work item marks failed reads Stopped
   while its agent no longer runs or waits, whatever the agent's own state,
   Paused included, so the row says why the part stopped and offers Run
   again; once Run again starts the agent, the row reads the agent's own state again. */
function partRow(place: AgentPlace, agent: InboxAgent, snapshot: InboxSnapshot | null,
  events: readonly WorkItemEvent[] | null): Omit<PartRowView, 'sessions'> {
  const row = agentRow(place, agent, snapshot, events);
  const part = agentPart(place.item, agent);
  const failed = part?.state === 'failed' && (row.group === 'done' || row.state.kind === 'paused');
  const stopped = failed || row.state.kind === 'stopped';
  return {
    ...row,
    ...(failed && { group: 'stopped', state: { kind: 'stopped' }, dot: 'stopped', time: 'stopped' }),
    label: part?.label ?? agent.part_label ?? '',
    part,
    failure: stopped ? part?.failure ?? null : null,
    runAgain: stopped,
  };
}

/* The parts' rows in their labels' order, and in the order their agents
   joined within one label. */
function byLabel(a: PartRowView, b: PartRowView): number {
  return a.label.localeCompare(b.label);
}

/* One group per state that has agents, each sorted as the Agents list sorts
   it (GROUP_ORDER), so Done lists the latest end first. A part's agent never
   fills a group: its row nests under the agent that split the work
   (partParents), in that agent's group. The agents' pages show once, in the
   Findings card (workItemFindings), never under an agent. A session nests the
   same way under the agent it was started from, whatever its own state, and
   stands on its own only when that agent isn't on the work item. `events` is
   the work item's history, or null before it has loaded. */
export function agentGroups(entry: Pick<InboxEntry, 'item' | 'agents'>, snapshot: InboxSnapshot | null,
  events: readonly WorkItemEvent[] | null): AgentGroupView[] {
  const parents = partParents(entry);
  const children = sessionsByParent(entry.agents);
  const listed = new Set(entry.agents.map(agent => agent.session_id));
  const sessionRows = (root: InboxAgent): SessionRowView[] => sessionsUnder(root, children)
    .map(({ agent, parent, depth }) => ({ ...agentRow(entry, agent, snapshot, events), parent, depth }));
  const nested = new Map<string, PartRowView[]>();
  for (const agent of entry.agents) {
    const parent = parents.get(agent.session_id);
    if (!parent) continue;
    nested.set(parent.session_id, [...nested.get(parent.session_id) ?? [], { ...partRow(entry, agent, snapshot, events), sessions: sessionRows(agent) }]);
  }
  const nests = (agent: InboxAgent) => parents.has(agent.session_id) || agent.sub_session !== undefined && listed.has(agent.sub_session.parent_session_id);
  const rows = entry.agents.filter(agent => !nests(agent)).map((agent): AgentRowView => ({
    ...agentRow(entry, agent, snapshot, events),
    parts: [...nested.get(agent.session_id) ?? []].sort(byLabel),
    sessions: sessionRows(agent),
  }));
  return AGENT_ROW_GROUPS.flatMap(group => {
    const shown = rows.filter(row => row.group === group).sort((a, b) => GROUP_ORDER[ROW_ORDER[group]](a.agent, b.agent));
    return shown.length ? [{ group, dot: workDot(group), rows: shown }] : [];
  });
}

/* One row of the Stages card: a stage of the kind's flow in its state. */
export interface StageCardRow {
  agent: FlowAgent;
  state: StageState;
  /* The current stage's step, such as `plan`, until the stage is done. */
  step: string | null;
  /* The skill's own name for that step, when it declares one. */
  label?: string;
  /* Its parts count, such as 1 of 2 parts done, on the current stage's row
     while the work is split and the stage works; null otherwise. */
  parts: PartsCount | null;
}

/* One row per stage of the kind's flow, in the progress line's states. */
export function stageCardRows(entry: Pick<InboxEntry, 'progress'>): StageCardRow[] {
  const { segments, agent, step, label, parts } = entry.progress;
  return segments.map(segment => {
    const current = segment.agent === agent && segment.state !== 'done';
    return {
      ...segment, ...(current && label && { label }),
      step: current ? step : null, parts: current && segment.state === 'working' ? parts : null,
    };
  });
}

export interface CostRow {
  agent: InboxAgent;
  /* What the agent reads (agentWork). */
  work: AgentWork;
  /* Micro-USD in whole cents, or null when Cowork can't see the agent's
     cost. */
  usd: number | null;
  /* Its whole-percent share of the work item's priced cost, or null. */
  share: number | null;
  /* Its working time, in seconds. */
  workSeconds: number;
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
   shows no cost and no share and adds nothing to the head. A part's agent
   has no row of its own: its time and cost count in the row of the agent it
   nests under (partParents), which shows no cost only when none of them has
   one. */
export function costSummary(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks' | 'sessions'>, costs: readonly SessionCost[]): CostSummary {
  const bySession = new Map(costs.map(cost => [cost.session_id, cost]));
  const parents = partParents(entry);
  const rows = new Map<string, { agent: InboxAgent; usd: number | null; workSeconds: number }>();
  for (const agent of entry.agents) {
    if (!parents.has(agent.session_id)) rows.set(agent.session_id, { agent, usd: null, workSeconds: 0 });
  }
  for (const agent of entry.agents) {
    const row = rows.get(parents.get(agent.session_id)?.session_id ?? agent.session_id);
    const cost = bySession.get(agent.session_id);
    if (!row || !cost) continue;
    row.workSeconds += cost.working_seconds;
    if (!cost.cost_unavailable && !agent.records_deleted) row.usd = (row.usd ?? 0) + cost.usd_priced;
  }
  /* The costliest agent first, and an agent with no price last. */
  const priced = [...rows.values()].sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
  const amounts = wholeCents(priced.map(row => row.usd ?? 0));
  const usd = amounts.reduce((sum, amount) => sum + amount, 0);
  const asks = everyAsk(entry);
  const shares = wholeShares(amounts);
  return {
    workSeconds: priced.reduce((sum, row) => sum + row.workSeconds, 0),
    usd,
    rows: priced.map((row, index) => ({ agent: row.agent, work: agentWork(row.agent, entry, asks), usd: row.usd === null ? null : amounts[index],
      share: row.usd === null || usd <= 0 ? null : shares[index], workSeconds: row.workSeconds })),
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
  /* A pause or a Stop. `byYou`: the reader asked for it. A Stop by anyone
     but the agent's author names them in `stopped_by`; the author's own comes
     from the window, as its `stop.requested` event's source says. The `stopped` event's own source says only when the Stop
     took: `sidecar` for a Stop the sidecar held until the turn ended (a
     pause's wrap-up, or a Stop held while the agent waited on an ask or a
     usage limit), whoever asked for it. `wroteNote`: the agent wrote its
     note first, so the entry reads as a pause. */
  | { type: 'stop'; key: string; at: string; agent: EntryAgent | undefined; byYou: boolean; wroteNote: boolean }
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

/* A description version an agent saved, with each block it added
   (addedBlocks). */
export interface DescriptionChange {
  version: PageVersion;
  blocks: AddedBlock[];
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

/* The entries the work item's events add: each launch, each pause or Stop
   that took, the user's when the window asked for it, and each end, one per launch,
   which reads as a finish unless the agent ended without a hand-off (the
   ended hand-off ask that followed it). Then
   one comment per tray send made from the work item's pages, with the page
   `pageOf` names, and one per comment the user wrote on the work item while
   it was a to-do. An entry names the agent's row when the snapshot lists
   the session, else the name and flow agent its launch recorded. */
export function historyEntries(history: ActivityHistory, agents: ReadonlyMap<string, InboxAgent>,
  pageOf: (pageId: string) => CommentPage, reader: string | null): ActivityEntry[] {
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
      /* The Claude path the launch ran on, as its event records it
         (SessionLaunchingData.launch_mode in cowork-server's
         cowork/factory/events.py), so the chip names who pays: "Claude ·
         your sign-in". An event that records none, or a path this build
         doesn't name, takes the row's. */
      const launchMode = event.data.launch_mode;
      entries.push({ type: 'launch', key: 'launch:' + event.seq, at: event.at, agent, launched: {
        harness: isAgentHarness(event.harness) ? event.harness : row?.harness ?? null,
        pick: { model: stringField(event.data, 'model'), effort: stringField(event.data, 'effort'),
          launch_mode: isOneOf(PROPOSAL_LAUNCH_MODES, launchMode) ? launchMode : row?.pick?.launch_mode ?? null },
      } });
    } else if (event.kind === 'stopped') {
      const attempt = stopAttempt(event);
      const stopper = stringField(event.data, 'stopped_by');
      const asked = attempt !== null && askedStops.has(attempt);
      entries.push({ type: 'stop', key: 'stop:' + event.seq, at: event.at, agent: agentOf(session),
        byYou: stopper === null ? asked && (reader === null || event.user_id === reader) : stopper === reader, wroteNote: event.data.wrote_note === true });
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

/* The Activity timeline, newest first: the open asks, the agents' launches,
   Stops and ends, the comments, a to-do's included, each finding, each description version an
   agent saved, and the work item's creation, by `creator` when an agent
   captured it. An open ended card stays out, since its agent's end entry
   already says the agent ended without a hand-off. Before the history has
   an agent's launch or end, its latest launch and a Done agent's finish come
   from the snapshot, and so does the end without a hand-off of an agent
   whose ended card is open, whatever its state, at the card's opening.
   Entries at the same time keep that order. `reader` is the signed-in
   person's user id in org mode, where a teammate can read the work item, and
   null on the desktop, whose events are all its one person's. */
export function activityEntries(entry: Pick<InboxEntry, 'item' | 'agents' | 'asks' | 'sessions'>, findings: readonly PageSummary[],
  description: readonly DescriptionChange[], creator?: InboxAgent, history: ActivityHistory = NO_HISTORY,
  reader: string | null = null): ActivityEntry[] {
  const agents = new Map(entry.agents.map(agent => [agent.session_id, agent]));
  const past = historyEntries(history, agents, pageId => commentPage(entry.item, findings, pageId), reader);
  const launched = new Set(history.events.flatMap(event => (event.kind === 'session.launching' && event.session_id ? [event.session_id] : [])));
  const ended = new Set(history.events.flatMap(event => endedSession(event) ?? []));
  /* The open ended card of each session that has one. The sidecar opens it
     when the session ends (agent_ended in cowork-server's
     cowork/factory/handoffs.py), whatever the agent's row says, and a
     Failed or Interrupted row stays so at that end (session_state.py). */
  const asks = everyAsk(entry);
  const endedCards = new Map(asks.flatMap(ask => (isEndedCard(ask) && ask.session_id ? [[ask.session_id, ask] as const] : [])));
  const entries: ActivityEntry[] = [
    ...asks.filter(ask => !isEndedCard(ask)).map((ask): ActivityEntry => ({ type: 'ask', key: 'ask:' + ask.ask_id,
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
    ...findings.flatMap((page): ActivityEntry[] => {
      // A personal or Linear edit changes updated_at but keeps the last contributing
      // agent. Anchor their activity to their own report in the item's event history.
      let at = page.updated_at;
      if (page.page_id === entry.item.findings_page_id) {
        if (!page.writer_session_id) return [];
        let saved: string | undefined;
        for (let index = history.events.length - 1; index >= 0; index--) {
          const event = history.events[index];
          if (event.kind === REPORT_WRITTEN_KIND && event.session_id === page.writer_session_id && event.data.page_id === page.page_id) {
            saved = event.at;
            break;
          }
        }
        if (!saved) return [];
        at = saved;
      }
      return [{ type: 'finding', key: 'finding:' + page.page_id, at, page, agent: pageAgent(page, agents) }];
    }),
    ...description.map(({ version, blocks }): ActivityEntry => ({ type: 'description', key: 'description:' + version.version,
      at: version.created_at, version, added: blocks[0]?.quote ?? null, agent: versionAgent(version, agents) })),
    { type: 'created', key: 'created', at: entry.item.created_at, agent: creator },
  ];
  return entries
    .map((row, index) => ({ row, index }))
    .sort((a, b) => Date.parse(b.row.at) - Date.parse(a.row.at) || a.index - b.index)
    .map(({ row }) => row);
}

/* A line's opening markers that a label goes after: indentation, quote
   marks, a list item's marker, and a task's box after that marker. */
const LINE_MARKERS = /^ {0,3}(?:>[ \t]?)*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/;
/* What a label must not go before: a heading's hashes, whose text names the
   heading's address, a table row, HTML, a box with no list marker before
   it, and a thematic break. */
const UNLABELED = /^(?:#{1,6}(?:\s|$)|\||<|\[[ xX]\]\s|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/;
/* A line that opens or closes a fenced code or math block. */
const FENCE = /^ {0,3}(`{3,}|~{3,}|\$\$)/;
/* A line that ends its own block, so a line under it starts a new one: a
   heading, or a thematic break, which `---` also is as a heading's
   underline. */
const ENDS_BLOCK = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/;
/* A line that a paragraph over it takes in: indented code, which can't
   interrupt a paragraph, and a heading's underline, which turns the
   paragraph into a heading. */
const JOINS_ABOVE = /^(?: {4}|\t| {0,3}(?:=+|-+)[ \t]*$)/;
/* A table's delimiter row, after its opening pipe. */
const DELIMITER_CELLS = /^:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/* An opening marker with an info string inside a code sample is content. */
function closesFence(line: string, fence: string): boolean {
  const marker = FENCE.exec(line);
  if (!marker || marker[1][0] !== fence[0] || marker[1].length < fence.length) return false;
  return !line.slice(marker[0].length).trim();
}

/* A fence's own lines count as inside. */
function outsideFences(lines: readonly string[]): boolean[] {
  let fence: string | null = null;
  return lines.map(line => {
    const opener = FENCE.exec(line)?.[1];
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      return false;
    }
    if (opener) {
      fence = opener;
      return false;
    }
    return true;
  });
}

/* For each line, how many lines above it read the same, trimmed, so a label
   finds its own copy of a line the description holds more than once. */
function occurrences(lines: readonly string[]): number[] {
  const counts = new Map<string, number>();
  return lines.map(line => {
    const trimmed = line.trim();
    const count = counts.get(trimmed) ?? 0;
    counts.set(trimmed, count + 1);
    return count;
  });
}

/* Where a label goes in a line outside a fenced block: after its quote,
   list and task marks. Null for a line that takes none: a blank one, an
   indented code line, or one that starts a heading, a table, HTML, a box
   with no list marker or a thematic break. */
function labelOffset(line: string): number | null {
  if (/^( {4}|\t)/.test(line)) return null;
  const at = LINE_MARKERS.exec(line)![0].length;
  const rest = line.slice(at);
  return !rest.trim() || UNLABELED.test(rest) ? null : at;
}

/* Where a label goes in a table row outside a fenced block: in its first
   cell, after the row's opening pipe. Null for a line that is no such row,
   and for a table's delimiter row. */
function cellOffset(line: string): number | null {
  if (/^( {4}|\t)/.test(line)) return null;
  const marks = LINE_MARKERS.exec(line)![0].length;
  const pipe = /^\|[ \t]*/.exec(line.slice(marks));
  if (!pipe) return null;
  const at = marks + pipe[0].length;
  return DELIMITER_CELLS.test(line.slice(at)) ? null : at;
}

/* Whether a label can go on the blank line above line `index` as a
   paragraph of its own that leaves every block where it was: the line above
   that blank line ends its own block, is blank, or is none, and line
   `index` doesn't run on from a paragraph over it. A table, a fence, a
   heading and HTML each start their own block under the label. */
function labelGoesAbove(lines: readonly string[], outside: readonly boolean[], index: number): boolean {
  const blank = index - 1;
  if (blank < 0 || !outside[blank] || lines[blank].trim() || !lines[index].trim() || JOINS_ABOVE.test(lines[index])) return false;
  const above = blank - 1;
  /* A line inside a fence over a blank line outside every fence is the
     fence's closing line. */
  return above < 0 || !lines[above].trim() || !outside[above] || ENDS_BLOCK.test(lines[above]);
}

/* Where a block's label goes: at the start of a line, after its quote, list
   and task marks ('line'); in the first cell of a table row ('cell'); on
   the blank line above a line ('above'); or outside the Markdown, where the
   reader draws it before the block that starts on a line ('block',
   blockLabelLines). */
export type LabelPlace = 'line' | 'cell' | 'above' | 'block';

/* Where a block's label goes in a body: the line, trimmed, that the label
   goes on, or under for a label on the blank line above it; how many lines
   above that line in the body read the same, trimmed; and the label's
   place. An append leaves every line above it where it was, so the spot
   finds the same line in each later version. */
export interface LabelSpot {
  line: string;
  occurrence: number;
  place: LabelPlace;
}

/* A block a version added: the line Activity quotes, and where its label
   goes (labelSpot). */
export interface AddedBlock {
  quote: string;
  spot: LabelSpot;
}

/* Where the label of the block on lines `first` to `last` goes: before its
   first line outside a fenced block that a label can go before, so a
   heading's block is labeled on the paragraph under it. Else, whichever
   comes first in the block: the blank line above a line of it, where the
   label stands as a paragraph of its own (labelGoesAbove), as over a table
   or a code block, or the first cell of a table row. Else, as for a code
   block or a lone heading under a paragraph, before the block's first line,
   outside its Markdown. */
function labelSpot(lines: readonly string[], outside: readonly boolean[], seen: readonly number[], first: number,
  last: number): LabelSpot {
  const spot = (index: number, place: LabelPlace): LabelSpot => ({ line: lines[index].trim(), occurrence: seen[index], place });
  const indexes = Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
  const start = indexes.find(index => outside[index] && labelOffset(lines[index]) !== null);
  if (start !== undefined) return spot(start, 'line');
  const above = indexes.find(index => labelGoesAbove(lines, outside, index)) ?? Infinity;
  const cell = indexes.find(index => outside[index] && cellOffset(lines[index]) !== null) ?? Infinity;
  if (above < Infinity && above <= cell) return spot(above, 'above');
  return cell < Infinity ? spot(cell, 'cell') : spot(first, 'block');
}

/* The first and last lines of each block of `after` that `before` doesn't
   hold. When `after` starts with `before`, as an append leaves it, the
   appended text is one block, whichever lines it repeats. Otherwise, as
   when Sign off replaces an earlier signed draft, the lines between the
   lines both versions start with and the lines both end with are one
   block, from its first line with words to its last. */
function addedRanges(before: string, after: string, lines: readonly string[]): [number, number][] {
  if (after.startsWith(before)) {
    /* The line `before` ends on holds appended text when `before` ends a
       line, or when the appended text goes on on that line. */
    const end = before.split('\n').length - 1;
    const from = before === '' || before.endsWith('\n') || after[before.length] !== '\n' ? end : end + 1;
    const filled = after.length === before.length ? [] : lines.flatMap((line, index) => (index >= from && line.trim() ? [index] : []));
    return filled.length ? [[filled[0], filled[filled.length - 1]]] : [];
  }
  const old = before.split('\n');
  let head = 0;
  while (head < old.length && head < lines.length && old[head] === lines[head]) head += 1;
  let tail = 0;
  while (tail < old.length - head && tail < lines.length - head && old[old.length - 1 - tail] === lines[lines.length - 1 - tail]) tail += 1;
  const filled = lines.flatMap((line, index) => (index >= head && index < lines.length - tail && line.trim() ? [index] : []));
  return filled.length ? [[filled[0], filled[filled.length - 1]]] : [];
}

/* Each block of `after` that `before` doesn't hold (addedRanges), with the
   line Activity quotes and where its label goes (labelSpot). Activity
   quotes the line the label goes before, else the block's first line, or,
   for a block that opens a fence, the fence's first line with words. */
export function addedBlocks(before: string, after: string): AddedBlock[] {
  before = normalizeLineBreaks(before, '\n');
  after = normalizeLineBreaks(after, '\n');
  const lines = after.split('\n');
  const outside = outsideFences(lines);
  const seen = occurrences(lines);
  return addedRanges(before, after, lines).map(([first, last]) => {
    const spot = labelSpot(lines, outside, seen, first, last);
    if (spot.place === 'line') return { quote: spot.line, spot };
    const marker = FENCE.exec(lines[first])?.[1];
    const fenced = marker ? lines.slice(first + 1, last + 1) : [];
    const close = marker ? fenced.findIndex(line => closesFence(line, marker)) : -1;
    const inFence = fenced.slice(0, close < 0 ? undefined : close).find(line => line.trim());
    return { quote: (inFence ?? lines[first]).trim(), spot };
  });
}

/* A label over the block whose spot it names (addedBlocks). */
export interface BlockLabel extends LabelSpot {
  label: string;
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~$&]/g, '\\$&');
}

/* For each line of `body`, the label whose spot is that line, where the
   first label for a spot wins. */
function labelsByLine(body: string, labels: readonly BlockLabel[]): (BlockLabel | undefined)[] {
  const spotKey = (line: string, occurrence: number) => occurrence + '\n' + line;
  const pending = new Map<string, BlockLabel>();
  for (const label of labels) {
    const key = spotKey(label.line, label.occurrence);
    if (!pending.has(key)) pending.set(key, label);
  }
  const lines = normalizeLineBreaks(body, '\n').split('\n');
  const seen = occurrences(lines);
  return lines.map((line, index) => (line.trim() ? pending.get(spotKey(line.trim(), seen[index])) : undefined));
}

/* The description's Markdown with each label, in bold, at its spot: at the
   start of its line after the line's quote, list and task marks, in a table
   row's first cell, or on the blank line above its line, so the reader
   draws "Build, 12 min ago:" before the words. A label goes only where its
   spot still takes one in this body, and the first label for a spot wins.
   A label that goes outside the Markdown waits for blockLabelLines. Every
   line stays on its own line number, so the reader's line addresses still
   hold. */
export function labelBlocks(body: string, labels: readonly BlockLabel[]): string {
  if (!labels.length) return body;
  const lines = normalizeLineBreaks(body, '\n').split('\n');
  const outside = outsideFences(lines);
  const labeled = [...lines];
  labelsByLine(body, labels).forEach((label, index) => {
    if (!label || label.place === 'block') return;
    const line = lines[index];
    const bold = '**' + escapeMarkdown(label.label) + '**';
    if (label.place === 'above') {
      if (labelGoesAbove(lines, outside, index)) labeled[index - 1] = bold;
      return;
    }
    const at = !outside[index] ? null : label.place === 'line' ? labelOffset(line) : cellOffset(line);
    if (at !== null) labeled[index] = line.slice(0, at) + bold + ' ' + line.slice(at);
  });
  return labeled.join('\n');
}

/* The labels that go outside the description's Markdown ('block'), each by
   the number of its line in `body`, counted from 1 as the reader's
   `data-line` counts, for the reader to draw before the block that starts
   on that line (MarkdownContent's lineLabels). labelBlocks moves no line, so
   the numbers hold in its Markdown too. */
export function blockLabelLines(body: string, labels: readonly BlockLabel[]): Map<number, string> {
  const found = new Map<number, string>();
  if (!labels.length) return found;
  labelsByLine(body, labels).forEach((label, index) => {
    if (label?.place === 'block') found.set(index + 1, label.label);
  });
  return found;
}

/* A Markdown line as its words: no list marker, task box, quote mark or
   heading hashes, no emphasis or code marks, and no bold label such as
   "**Build, 12 min ago:**" that the entry already says. */
export function plainLine(line: string): string {
  return line
    .replace(/^(?:[-*+]|\d+[.)]|>|#{1,6})\s+(?:\[[ xX]\]\s+)?/, '')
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
