/*
 * The records deletes this window sends: one agent's, from its row in Agents
 * (deleteRecords in agents/agentsRequests.ts), and Delete all, from
 * Settings › Factory › Records (FactoryRecordsPane.tsx). A delete publishes
 * only a factory-state-changed frame, and a running agent's row keeps
 * records_deleted false, so a hosted agent's Chat (agent/useSessionEvents.ts)
 * hears of the delete here, drops the history it holds and reads it again
 * from seq 0, whatever the delete answered.
 *
 * `committed` says the sidecar deleted the records: desktop main then
 * dropped the unsent Chat text of the agents the delete covers, so their
 * Chat boxes empty too (agent/chatDrafts.ts). A delete that was refused or
 * got no answer leaves the text.
 */

export type RecordsDelete = { kind: 'agent'; sessionId: string; committed: boolean } | { kind: 'all'; committed: boolean };

type Listener = (scope: RecordsDelete) => void;

const listeners = new Set<Listener>();

/** Tells every listener that this window's delete of `scope` answered. */
export function announceRecordsDelete(scope: RecordsDelete): void {
  for (const listener of [...listeners]) listener(scope);
}

/** Calls `listener` after each delete this window sends; returns the unsubscribe. */
export function onRecordsDelete(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Whether `scope` deleted `sessionId`'s records. */
export function deletesSession(scope: RecordsDelete, sessionId: string): boolean {
  return scope.kind === 'all' || scope.sessionId === sessionId;
}
