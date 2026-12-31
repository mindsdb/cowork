/*
 * The side bar's rows that are an agent's, not a work item's: a session that
 * asks, and a project's coordinator while it asks or works. Each stands in
 * Needs you or In progress, over the group's work items, so every request the
 * Inbox counts has a row.
 */
import { isCoordinatorRequest } from '../../../../shared/factory-notifications';
import { coordinatorOf, isCoordinator } from '../agents/agentsModel';
import { askWaitingSince, type FactoryAsk } from '../asks/types';
import { agentWorks, compareAsks, sessionAsks, type InboxAgent, type InboxEntry, type InboxSnapshot } from './inboxModel';

export interface SideBarAgent {
  group: 'needs_you' | 'in_progress';
  /* Undefined for a request whose coordinator the snapshot no longer lists. */
  agent: InboxAgent | undefined;
  projectId: string;
  /* A session's work item; absent for a coordinator. */
  entry?: InboxEntry;
  /* Its oldest open ask, or undefined at a prompt in its terminal and while it works. */
  ask: FactoryAsk | undefined;
  since: string;
}

function bySince(a: SideBarAgent, b: SideBarAgent): number {
  return Date.parse(a.since) - Date.parse(b.since);
}

/* The sessions that ask, but for those on a work item reminded later, whose
   asks wait with it. */
function askingSessions(entries: readonly InboxEntry[]): SideBarAgent[] {
  return entries.filter(entry => !entry.remindedUntil).flatMap(entry => entry.sessions.filter(sessionAsks).map(({ agent, asks }): SideBarAgent => ({
    group: 'needs_you', agent, projectId: agent.project_id, entry, ask: asks.at(0), since: asks.length ? askWaitingSince(asks[0]) : agent.state_since,
  })));
}

/* One row per project whose coordinator asks or works. */
function coordinators(snapshot: InboxSnapshot): SideBarAgent[] {
  const requests = snapshot.open_asks.filter(ask => isCoordinatorRequest(ask, snapshot.sessions)).sort(compareAsks);
  const projects = new Set([...requests.map(ask => ask.project_id), ...snapshot.sessions.filter(isCoordinator).map(agent => agent.project_id)]);
  return [...projects].flatMap((projectId): SideBarAgent[] => {
    const agent = coordinatorOf(snapshot.sessions, projectId);
    const ask = requests.find(request => request.project_id === projectId);
    if (ask) return [{ group: 'needs_you', agent, projectId, ask, since: askWaitingSince(ask) }];
    if (agent?.group === 'needs_you') return [{ group: 'needs_you', agent, projectId, ask, since: agent.state_since }];
    return agent && agentWorks(agent) ? [{ group: 'in_progress', agent, projectId, ask, since: agent.state_since }] : [];
  });
}

/* The agents' rows of `snapshot`, the one the lists show, the longest first. */
export function sideBarAgents(snapshot: InboxSnapshot | null, entries: readonly InboxEntry[]): SideBarAgent[] {
  return [...snapshot ? coordinators(snapshot) : [], ...askingSessions(entries)].sort(bySince);
}

/* The sessions that work, each a line under its work item's row. */
export function workingSessions(entry: InboxEntry): InboxAgent[] {
  return entry.sessions.filter(session => !sessionAsks(session) && agentWorks(session.agent)).map(session => session.agent);
}
