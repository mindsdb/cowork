/*
 * The names screens give agents an answer names only by session: a close
 * check, a search result, a message or a Library send. The Inbox snapshot
 * lists every session with its kind, ended ones included, so the session's
 * row says it is a Build. An agent the snapshot doesn't list, or whose kind
 * this build doesn't name, keeps its session name.
 */
import { shortWorkItemId } from '../../../../shared/factory-worktree';
import type { InboxAgent, InboxWorkItem } from '../inbox/inboxModel';
import type { Translate } from '../inbox/inboxLabels';
import { agentTitle } from './agentsLabels';

export type NamedSession = Pick<InboxAgent, 'session_id' | 'project_id' | 'work_item_id' | 'name' | 'flow_agent' | 'launched_at'>;
export type NamedSnapshot = { sessions: readonly NamedSession[]; work_items: readonly Pick<InboxWorkItem, 'id' | 'title'>[] };

export interface AgentRef {
  /* The agent's session, when the answer carries it. */
  sessionId?: string | null;
  /* Its session name, such as build-3f9a1c2e-b. */
  name: string;
  /* Its project, which a lookup by name stays in. */
  projectId?: string | null;
  /* Its kind, when the answer carries it. */
  flowAgent?: string | null;
}

/* What names an agent: its row, else its ref with the kind the answer gave. A
   name alone still finds the kind, since _launch_names in cowork-server's
   cowork/factory/launches.py starts each name with it. */
function resolve(sessions: readonly NamedSession[], ref: AgentRef) {
  const own = ref.sessionId ? sessions.find(session => session.session_id === ref.sessionId) : undefined;
  const named = own || !ref.name ? []
    : sessions.filter(session => session.name === ref.name && (!ref.projectId || session.project_id === ref.projectId));
  const row = own ?? named[0];
  return {
    /* The one row it is. Two agents can share a name, and then the name alone
       doesn't say which of them it is. */
    row: named.length > 1 ? undefined : row,
    name: ref.name || row?.name || '',
    flow_agent: ref.flowAgent || row?.flow_agent || '',
    work_item_id: row?.work_item_id ?? null,
    key: ref.sessionId || ref.name,
  };
}

/* One agent's name, such as "Build". */
export function agentNameOf(t: Translate, sessions: readonly NamedSession[], ref: AgentRef): string {
  return titleOf(t, resolve(sessions, ref));
}

function titleOf(t: Translate, agent: { name: string; flow_agent: string }): string {
  return agent.flow_agent ? agentTitle(t, agent) : agent.name;
}

/* The names of the agents that hold a branch's folder, which the sidecar
   joins with ", " (held_by in cowork-server's
   cowork/factory/branch_worktrees.py). */
export function holderNames(t: Translate, snapshot: NamedSnapshot | null, heldBy: string): string {
  return agentNamesTogether(t, snapshot, [...new Set(heldBy.split(', '))].map(name => ({ name }))).join(', ');
}

/* Which of the agents open at once on its work item a session name says it
   is: 1 for build-3f9a1c2e, 2 for build-3f9a1c2e-b and 27 for
   build-3f9a1c2e-27. Null for a name of another shape, such as a
   coordinator's. */
export function agentNumber(name: string): number | null {
  const match = /-[0-9a-f]{8}(?:-(?:([b-z])|(\d+)))?$/.exec(name);
  if (!match) return null;
  if (match[2]) return Number(match[2]);
  return match[1] ? match[1].charCodeAt(0) - 'a'.charCodeAt(0) + 1 : 1;
}

/* Which agent of its kind on its work item a session is, by when each one
   started. unique_launch_name in cowork-server's cowork/factory/launches.py
   gives a name out again once its launch ends, so a later Build can carry the
   first one's name. Starting an agent again makes it the latest. */
function startNumber(sessions: readonly NamedSession[], row: NamedSession): number {
  const started = (session: NamedSession) => session.launched_at ? Date.parse(session.launched_at) : Infinity;
  const before = (other: NamedSession) => {
    const [theirs, own] = [started(other), started(row)];
    if (theirs !== own) return theirs < own;
    const [theirNumber, ownNumber] = [agentNumber(other.name) ?? 0, agentNumber(row.name) ?? 0];
    return theirNumber !== ownNumber ? theirNumber < ownNumber : other.session_id < row.session_id;
  };
  return 1 + sessions.filter(other => other.session_id !== row.session_id && other.flow_agent === row.flow_agent
    && other.project_id === row.project_id && other.work_item_id === row.work_item_id && before(other)).length;
}

/*
 * The names of agents one list or dialog shows together, in order. An agent
 * reads "Build" alone. Two Builds on one work item read "Build" and "Build
 * 2", in the order they started, and Builds on two work items add each one's
 * title, "Build · Fix login", or its short ID when the titles match too.
 */
export function agentNamesTogether(t: Translate, snapshot: NamedSnapshot | null, refs: readonly AgentRef[]): string[] {
  const sessions = snapshot?.sessions ?? [];
  const agents = refs.map(ref => {
    const agent = resolve(sessions, ref);
    const title = titleOf(t, agent);
    const number = agent.row ? startNumber(sessions, agent.row) : agentNumber(agent.name);
    /* A session's own title carries its number already. */
    const numbered = agent.flow_agent !== 'sub_session' && title !== agent.name && number !== null && number > 1 ? `${title} ${number}` : title;
    const item = agent.work_item_id;
    const itemTitle = item && snapshot?.work_items.find(row => row.id === item)?.title;
    return {
      key: agent.key,
      names: [title, numbered, itemTitle ? `${numbered} · ${itemTitle}` : numbered, item ? `${numbered} · ${shortWorkItemId(item)}` : numbered],
    };
  });
  return agents.map(agent => {
    const alone = agent.names.findIndex((name, level) =>
      agents.every(other => other.key === agent.key || other.names[level] !== name));
    return agent.names[alone === -1 ? 1 : alone];
  });
}
