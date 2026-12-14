/*
 * Undo for each applied row of the coordinator's change cards, kept for the
 * whole window: the card in the coordinator's panel and the line on the work
 * item's page are two copies of one row, so an Undo from either shows in
 * both, and in a copy that mounts later. Each reader subscribes to its own
 * row with useSyncExternalStore.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { WORK_KIND_FIXED } from '../../../../shared/factory-contract';
import { patchRetryable, patchWorkItem, WorkItemPatchError, type WorkItemPatch } from '../workItems';

/* `fixed`: the PATCH's 409, since the kind became fixed after the apply.
   `unanswered`: a later try can fix it, so Undo stays. `refused`: any other
   refusal, which a resend gets again. */
export type ChangeUndoFailure = 'fixed' | 'unanswered' | 'refused';

export type ChangeUndoState =
  | { readonly kind: 'sending' }
  /* `at`: when the Undo went through, for "Undone just now". */
  | { readonly kind: 'undone'; readonly at: number }
  | { readonly kind: 'failed'; readonly failure: ChangeUndoFailure };

const states = new Map<string, ChangeUndoState>();
const listeners = new Set<() => void>();

function rowKey(askId: string, index: number): string {
  return JSON.stringify([askId, index]);
}

function put(key: string, state: ChangeUndoState) {
  states.set(key, state);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function failure(error: unknown): ChangeUndoFailure {
  if (error instanceof WorkItemPatchError && error.status === 409 && error.code === WORK_KIND_FIXED) return 'fixed';
  return patchRetryable(error) ? 'unanswered' : 'refused';
}

/** Sends one row's earlier value back through the work item PATCH, once at a
 * time and never again after it succeeded. */
export async function undoChange(askId: string, index: number, workItemId: string, patch: WorkItemPatch): Promise<void> {
  const key = rowKey(askId, index);
  const current = states.get(key);
  if (current?.kind === 'sending' || current?.kind === 'undone') return;
  put(key, { kind: 'sending' });
  try {
    await patchWorkItem(workItemId, patch);
    put(key, { kind: 'undone', at: Date.now() });
  } catch (error) {
    put(key, { kind: 'failed', failure: failure(error) });
  }
}

/** One row's Undo as every copy of it reads it; undefined before any Undo. */
export function useChangeUndo(askId: string, index: number): ChangeUndoState | undefined {
  const key = rowKey(askId, index);
  const read = useCallback(() => states.get(key), [key]);
  return useSyncExternalStore(subscribe, read);
}

export function resetChangeUndosForTests(): void {
  states.clear();
}
