/*
 * The window's project scope. The side bar's project switcher names one
 * project, and the lists show only its work items, agents and asks: the
 * Inbox's rows and groups, the Agents list and the side bar's counts. Pages
 * that show one thing (a work item, an agent, a Library page) keep reading
 * the whole snapshot, so a link to another project's item still opens it,
 * and the window then switches to that project (App's on-screen follow).
 * Rows of a project Cowork can't run, such as a deleted one's other than its
 * coordinator, show in every scope: no pick in the switcher could reach them
 * otherwise.
 */
import { countOpenFactoryAsks, remindedWorkItemIds } from '../../../../shared/factory-notifications';
import type { FactoryAsk } from '../asks/types';
import { isCoordinator } from '../agents/agentsModel';
import type { InboxAgent, InboxSnapshot } from '../inbox/inboxModel';
import type { FactoryInbox, InboxLoad } from '../inbox/useFactoryInbox';
import { waitingCoordinatorProject } from './counts';

/** Whether the lists show a project's rows. */
export type ProjectScope = (projectId: string) => boolean;

/** The window's scope: its project, and every project Cowork can't run. Null, with no project open, shows every project. */
export function windowScope(projectId: string | null, canRun: (projectId: string) => boolean): ProjectScope | null {
  return projectId ? (id => id === projectId || !canRun(id)) : null;
}

function ofScope(asks: readonly FactoryAsk[] | undefined, shows: ProjectScope): FactoryAsk[] | undefined {
  return asks?.filter(ask => shows(ask.project_id));
}

/** The snapshot's rows of the projects `shows` keeps. */
export function scopeSnapshot(snapshot: InboxSnapshot, shows: ProjectScope): InboxSnapshot {
  const workItems = snapshot.work_items.filter(item => shows(item.project_id));
  const sessions = snapshot.sessions.filter(agent => shows(agent.project_id));
  const itemIds = new Set(workItems.map(item => item.id));
  const sessionIds = new Set(sessions.map(agent => agent.session_id));
  return {
    ...snapshot,
    work_items: workItems,
    sessions,
    unread: snapshot.unread.filter(row => itemIds.has(row.entry_key)),
    session_costs: snapshot.session_costs.filter(cost => sessionIds.has(cost.session_id)),
    open_asks: snapshot.open_asks.filter(ask => shows(ask.project_id)),
    recent_expired_asks: ofScope(snapshot.recent_expired_asks, shows),
    recent_restarted_asks: ofScope(snapshot.recent_restarted_asks, shows),
    recent_rule_saves: ofScope(snapshot.recent_rule_saves, shows),
    recent_change_cards: ofScope(snapshot.recent_change_cards, shows),
  };
}

/**
 * The Inbox without the coordinators of the projects this window just deleted.
 * The sidecar leaves them out of its next state; until that read arrives, the
 * lists would show them with no project's name.
 */
export function withoutCoordinatorsOf(inbox: FactoryInbox, deletedProjectIds: ReadonlySet<string>): FactoryInbox {
  const kept = (snapshot: InboxSnapshot | null) => {
    const gone = (agent: InboxAgent) => isCoordinator(agent) && deletedProjectIds.has(agent.project_id);
    return snapshot?.sessions.some(gone) ? { ...snapshot, sessions: snapshot.sessions.filter(agent => !gone(agent)) } : snapshot;
  };
  const snapshot = kept(inbox.load.snapshot);
  const listSnapshot = kept(inbox.listSnapshot);
  if (snapshot === inbox.load.snapshot && listSnapshot === inbox.listSnapshot) return inbox;
  return { ...inbox, load: { ...inbox.load, snapshot }, listSnapshot };
}

/** The load with its snapshot scoped; a null scope leaves it whole. */
export function scopeLoad(load: InboxLoad, shows: ProjectScope | null): InboxLoad {
  if (!shows || !load.snapshot) return load;
  return { ...load, snapshot: scopeSnapshot(load.snapshot, shows) };
}

/** The open asks that need the user in `snapshot`, as the Inbox counts them. */
function openAsksOf(snapshot: InboxSnapshot, now: number): number {
  return countOpenFactoryAsks(snapshot.open_asks, snapshot.sessions, remindedWorkItemIds(snapshot.work_items, now));
}

/**
 * The open asks that need the user, by project, for the switcher's menu. A
 * project with none is absent. A coordinator that waits with no ask, as at its
 * folder trust prompt, counts as one, because the side bar's Coordinator row
 * marks only the window's project.
 */
export function openAsksByProject(snapshot: InboxSnapshot | null, now: number): Map<string, number> {
  const counts = new Map<string, number>();
  if (!snapshot) return counts;
  const projects = new Set([...snapshot.open_asks.map(ask => ask.project_id), ...snapshot.sessions.map(agent => agent.project_id)]);
  for (const projectId of projects) {
    const scoped = scopeSnapshot(snapshot, id => id === projectId);
    const count = openAsksOf(scoped, now) || (waitingCoordinatorProject(scoped, () => true) ? 1 : 0);
    if (count > 0) counts.set(projectId, count);
  }
  return counts;
}

/**
 * The Inbox as the window's lists show it: the rows, the held snapshot the
 * groups read and the open-ask count, in the scope alone. `latest` and
 * `load` stay whole, for the pages that show one item. Null leaves it whole.
 */
export function scopeInbox(inbox: FactoryInbox, shows: ProjectScope | null, now: number): FactoryInbox {
  if (!shows) return inbox;
  const listSnapshot = inbox.listSnapshot && scopeSnapshot(inbox.listSnapshot, shows);
  const latest = inbox.load.snapshot && scopeSnapshot(inbox.load.snapshot, shows);
  return {
    ...inbox,
    entries: inbox.entries.filter(entry => shows(entry.item.project_id)),
    listSnapshot,
    openAskCount: latest ? openAsksOf(latest, now) : 0,
  };
}
