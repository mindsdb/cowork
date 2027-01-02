/*
 * Which sessions came to rest from a pause, for the screens whose own data
 * names a stop but not how it ended: Resume's note and the coordinator's
 * Restart. A session's row in the Inbox snapshot says so. An ask the agent
 * left changes what its row reads, never how it came to rest, so the row is
 * read as one that waits on no one. A session with no row reads as stopped.
 */
import { agentChip } from '../inbox/agentControl';
import type { InboxSnapshot } from '../inbox/inboxModel';
import { useInboxSnapshot } from '../inbox/inboxSnapshot';

export function pausedSessions(snapshot: InboxSnapshot | null): ReadonlySet<string> {
  const paused = (snapshot?.sessions ?? []).filter(row => agentChip(row, 'stopped') === 'paused');
  return new Set(paused.map(row => row.session_id));
}

export function usePausedAgent(sessionId: string | null): boolean {
  const snapshot = useInboxSnapshot();
  return sessionId !== null && pausedSessions(snapshot).has(sessionId);
}
