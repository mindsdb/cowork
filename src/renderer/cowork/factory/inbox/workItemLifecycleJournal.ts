import type { CloseHandoff } from '../../../../shared/factory-contract';
import { readCloseHandoff } from './inboxModel';
import { record, text } from '../health/parseHelpers';
import type { CloseAction } from './workItemLifecycle';

export type PendingCheck = { reason: 'merge' | 'cleanup'; changed_seq: number };
export interface SelectedStop {
  session_id: string;
  work_item_id: string;
  name: string;
  harness: string;
  launch_seq: number;
  choice: 'stop';
}
export interface LifecycleOperation {
  operation_id: string;
  action: CloseAction;
  ids: readonly string[];
  pending?: PendingCheck;
  close_handoff?: CloseHandoff;
  confirmation_token: string | null;
  /* What a confirming request sends as keep_branches: false only once the
     user chose Delete in the close dialog. */
  keep_branches: boolean;
  stops: SelectedStop[];
}

function readOperation(raw: string, id: string): LifecycleOperation {
  const row = record(JSON.parse(raw));
  if (row.operation_id !== id || (row.action !== 'done' && row.action !== 'drop') ||
    !Array.isArray(row.ids) || !row.ids.length || !row.ids.every(value => typeof value === 'string') ||
    !Array.isArray(row.stops)) throw new Error('Invalid lifecycle operation');
  /* An operation a window saved before keep_branches existed replays with
     the sidecar's own default, which keeps the branches. */
  const keepBranches = row.keep_branches === undefined ? true : row.keep_branches;
  if (typeof keepBranches !== 'boolean') throw new Error('Invalid lifecycle operation');
  let pending: PendingCheck | undefined;
  if (row.pending != null) {
    const value = record(row.pending);
    if ((value.reason !== 'merge' && value.reason !== 'cleanup') || typeof value.changed_seq !== 'number' ||
      !Number.isSafeInteger(value.changed_seq)) throw new Error('Invalid pending check');
    pending = { reason: value.reason, changed_seq: value.changed_seq };
  }
  const handoff = row.close_handoff === undefined ? undefined : readCloseHandoff(row.close_handoff);
  if (handoff && (row.action !== 'done' || row.ids.length !== 1 || pending)) throw new Error('Invalid hand-off close');
  const stops = row.stops.map((value): SelectedStop => {
    const stop = record(value);
    if (stop.choice !== 'stop' || typeof stop.launch_seq !== 'number' ||
      !Number.isSafeInteger(stop.launch_seq) || stop.launch_seq <= 0) throw new Error('Invalid selected Stop');
    return { choice: stop.choice, launch_seq: stop.launch_seq, session_id: text(stop.session_id),
      work_item_id: text(stop.work_item_id), name: text(stop.name), harness: text(stop.harness) };
  });
  return { operation_id: id, action: row.action, ids: row.ids, pending, ...(handoff && { close_handoff: handoff }), stops, keep_branches: keepBranches,
    confirmation_token: row.confirmation_token === null ? null : text(row.confirmation_token) };
}

/** A key per operation prevents two Factory windows from overwriting each other's receipts.
 * The caller supplies the account and snapshot epoch which authorized the original request. */
export function lifecycleJournal(storeKey: string) {
  const prefix = 'factory.workItemLifecycle.' + storeKey + '.';
  return {
    async exclusively(id: string, recover: boolean, work: () => Promise<void>, held: () => void) {
      const key = prefix + id;
      async function guarded() {
        if (!recover || localStorage.getItem(key) !== null) await work();
      }
      if (!navigator.locks) return guarded();
      // A second window may see the journal while the first window is still committing.
      // Only recover abandoned operations. A crashed window releases its browser lock.
      await navigator.locks.request(key, { ifAvailable: recover }, async lock => {
        if (lock) await guarded();
        else held();
      });
    },
    listen(wake: () => void) {
      const changed = (event: StorageEvent) => { if (event.key?.startsWith(prefix)) wake(); };
      window.addEventListener('storage', changed);
      return () => window.removeEventListener('storage', changed);
    },
    save(operation: LifecycleOperation) {
      localStorage.setItem(prefix + operation.operation_id, JSON.stringify(operation));
    },
    finish(id: string) { localStorage.removeItem(prefix + id); },
    next(delayed: (id: string) => boolean): LifecycleOperation | undefined {
      // A window with storage blocked can still inspect pending checks. save() reports
      // the failure before issuing any request that might commit.
      let storage: Storage | undefined;
      try { storage = window.localStorage; } catch { return; }
      if (!storage) return;
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (!key?.startsWith(prefix) || delayed(key.slice(prefix.length))) continue;
        const raw = storage.getItem(key);
        if (!raw) continue;
        try { return readOperation(raw, key.slice(prefix.length)); }
        catch { storage.removeItem(key); i--; }
      }
    },
  };
}
