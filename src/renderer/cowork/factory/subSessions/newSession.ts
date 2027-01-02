/*
 * Opening the box that starts a session (NewSessionBox): the pages' toolbars
 * and menus read whether an agent takes one here, and open the box beside
 * what the person selected or pressed.
 */
import { createContext, useContext } from 'react';

import { SUB_SESSION_MAX_DEPTH, type SubSessionStartRequest } from '../../../../shared/factory-contract';
import { newestAgentOfStep } from '../../../../shared/factory-worktree';
import { useTranslation } from '../../../lib/i18n';
import type { MoreMenuItem } from '../../components/ui/MoreMenu';
import type { Translate } from '../inbox/inboxLabels';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';
import { isDraftTodo, isOpenWorkItem, type InboxAgent, type InboxSnapshot, type InboxWorkItem } from '../inbox/inboxModel';

export type SessionPassage = NonNullable<SubSessionStartRequest['passage']>;

export interface NewSessionRequest {
  parentId: string;
  /* The selection's box or the pressed button's, in the window. */
  anchor: DOMRect;
  align: 'start' | 'end';
  /* null from a More menu, where nothing is selected. */
  passage: SessionPassage | null;
  /* The selected text on the page, which stays marked while the box is open. */
  range?: Range;
}

type OpenNewSession = (request: NewSessionRequest) => void;

/* Null where no page can show the box. */
const NewSessionContext = createContext<OpenNewSession | null>(null);
export const NewSessionOpenProvider = NewSessionContext.Provider;

export interface NewSessionParent {
  agent: InboxAgent;
  item: InboxWorkItem;
}

/* The agent a session would start from, with its work item, or null where it
   takes none: the coordinator, and an agent on no work item. */
export function newSessionParent(snapshot: InboxSnapshot | null, sessionId: string | null | undefined): NewSessionParent | null {
  if (!sessionId) return null;
  const agent = snapshot?.sessions.find(row => row.session_id === sessionId);
  if (!agent?.work_item_id || agent.flow_agent === 'coordinator') return null;
  const item = snapshot?.work_items.find(row => row.id === agent.work_item_id);
  return item ? { agent, item } : null;
}

function workItemOff(item: InboxWorkItem): 'work_item_closed' | 'work_item_not_started' | null {
  if (!isOpenWorkItem(item)) return 'work_item_closed';
  return item.state === 'draft' || isDraftTodo(item) ? 'work_item_not_started' : null;
}

/* Why the agent can't start one now, by its message's name, as the sidecar
   refuses it (SUB_SESSION_REFUSALS), or null when it can. */
export function newSessionOff({ agent, item }: NewSessionParent): 'too_deep' | 'work_item_closed' | 'work_item_not_started' | null {
  return workItemOff(item) ?? ((agent.sub_session?.numbers.length ?? 0) >= SUB_SESSION_MAX_DEPTH ? 'too_deep' : null);
}

export interface NewSession {
  offReason: string | undefined;
  /* Cowork still reads which agent it starts from. */
  busy?: boolean;
  open: (anchor: DOMRect, passage: SessionPassage | null, place?: { align?: 'start' | 'end'; range?: Range }) => void;
}

function sessionFrom(parent: NewSessionParent, open: OpenNewSession, t: Translate): NewSession {
  const off = newSessionOff(parent);
  return {
    offReason: off ? t('session.start.refused.' + off) : undefined,
    open: (anchor, passage, { align = 'start', range } = {}) => open({ parentId: parent.agent.session_id, anchor, align, passage, range }),
  };
}

/* What New session does for that agent, or null where it isn't offered. */
export function useNewSession(sessionId: string | null | undefined): NewSession | null {
  const { t } = useTranslation('factoryAgents');
  const open = useContext(NewSessionContext);
  const parent = newSessionParent(useInboxSnapshot(), sessionId);
  return open && parent && sessionFrom(parent, open, t);
}

/* New session on a work item's findings, whose words each start one from their
   own writer. */
export interface FindingsSession {
  /* What it does on words that agent wrote. Null for words no one agent wrote. */
  from: (writerId: string | null) => NewSession;
}

/* The agent a session from a work item's findings starts from: the one that
   wrote the words, else the work item's current agent. */
function findingsParent(snapshot: InboxSnapshot | null, item: InboxWorkItem, writerId: string | null): NewSessionParent | null {
  const writer = newSessionParent(snapshot, writerId);
  if (writer?.item.id === item.id) return writer;
  const agents = snapshot?.sessions.filter(row => row.work_item_id === item.id) ?? [];
  return newSessionParent(snapshot, newestAgentOfStep(item, agents)?.session_id);
}

/* New session on that work item's findings, or null where it isn't offered.
   With no agent to start from it shows, off, with its reason. */
export function useFindingsSession(itemId: string | null): FindingsSession | null {
  const { t } = useTranslation('factoryAgents');
  const open = useContext(NewSessionContext);
  const snapshot = useInboxSnapshot();
  const item = itemId === null ? undefined : snapshot?.work_items.find(row => row.id === itemId);
  if (!open || !item) return null;
  return { from: writerId => {
    const parent = findingsParent(snapshot, item, writerId);
    return parent ? sessionFrom(parent, open, t)
      : { offReason: t('session.start.refused.' + (workItemOff(item) ?? 'no_agent')), open: () => {} };
  } };
}

/* New session as a menu's item, or null where it isn't offered. */
export function useNewSessionItem(session: NewSession | null, onClick: () => void): MoreMenuItem | null {
  const { t } = useTranslation('factoryAgents');
  return session && { id: 'new-session', label: t('session.start.new'), disabled: Boolean(session.offReason), busy: session.busy, offReason: session.offReason, onClick };
}
