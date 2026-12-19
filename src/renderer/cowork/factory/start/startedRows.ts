import type { StartedRows } from '../inbox/inboxModel';

/* The window's snapshot stores (useFactoryAsks) take each Start's new row
   from the Start box's answer here, before their next read of the state. */
const listeners = new Set<(rows: StartedRows) => void>();

export function subscribeStartedRows(listener: (rows: StartedRows) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function showStartedRows(rows: StartedRows): void {
  for (const listener of listeners) listener(rows);
}
