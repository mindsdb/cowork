/*
 * The input of each approved Claude Code plan that Cowork didn't type into
 * the agent's Terminal, for the whole window. Each view of a Factory store
 * mounts its own useFactoryAsks (the Inbox, and the coordinator's panel
 * beside it), and every copy of the plan's card reads its note here, so an
 * alert that one view's answer sets shows in every copy, and in a card that
 * mounts later. A note belongs to its store's key, the store's epoch and the
 * ask's projection key (askProjectionKey), whichever view answered and
 * whether or not that view is still mounted. A restore may reuse an opening
 * sequence, so a store keeps the notes of one epoch only, and the notes of
 * one restore only.
 */
import { SEND_BOXES } from '../../../../shared/factory-contract';
import { returnedTo, type SendQueueStore } from '../queue/sendQueueStore';
import type { UntypedNote } from './types';

/** The plan ask a note belongs to: its Factory store's key (useFactoryAsks'
    `storeKey`), the store's epoch when the user answered, how many times the
    store's notes had started over by then (`generation`), and the ask's
    projection key. */
export interface PlanNoteTarget {
  readonly storeKey: string | undefined;
  readonly epoch: number;
  readonly generation: number;
  readonly askKey: string;
}

/* One store's notes, for the one epoch it keeps them for. `generation`
   counts the times they started over, so a restore that keeps the epoch
   still tells an answer from before it. */
interface StoreNotes {
  readonly epoch: number;
  readonly generation: number;
  readonly notes: Map<string, UntypedNote>;
}

/* The most notes a store keeps, and the most queued inputs the window
   follows. The oldest go first. */
const MAX_KEPT = 50;

/* Each store's notes, by the store's key. */
const kept = new Map<string | undefined, StoreNotes>();
/* The plan input that desktop main queued, by send record id, until the
   queue gives it back or a Retry or Ask again sends it again
   (unfollowQueuedNote). Input that types comes back only after such a
   send, so past MAX_KEPT the oldest goes. */
const queued = new Map<string, PlanNoteTarget>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of [...listeners]) listener();
}

/* Calls `listener` after each change to any store's notes, until the
   returned unsubscribe. */
export function subscribeUntypedNotes(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* The target of an answer the user gives now to the plan at `askKey`. */
export function planNoteTarget(storeKey: string | undefined, epoch: number, askKey: string): PlanNoteTarget {
  return { storeKey, epoch, generation: kept.get(storeKey)?.generation ?? 0, askKey };
}

/* The store's notes, while they are still the ones `target` was taken for. */
function notesOf(target: PlanNoteTarget): StoreNotes | undefined {
  const store = kept.get(target.storeKey);
  return store?.epoch === target.epoch && store.generation === target.generation ? store : undefined;
}

/* The note of the ask at `askKey`, when the store holds one for `epoch`. */
export function readUntypedNote(storeKey: string | undefined, epoch: number | undefined, askKey: string): UntypedNote | undefined {
  const store = kept.get(storeKey);
  return store && store.epoch === epoch ? store.notes.get(askKey) : undefined;
}

/* The store's notes start over at `epoch`, with the queued inputs the
   window follows for it, since a restore replaced the store and its asks
   may reuse an opening sequence. A view that reads the store first, or
   after another view started its notes over, finds them at `epoch` and
   keeps them. A restore that keeps the epoch and only takes the sequences
   back (`rewound`) leaves nothing to tell the old notes from the new asks',
   so they go then too. */
export function resetUntypedNotes(storeKey: string | undefined, epoch: number, rewound: boolean): void {
  const store = kept.get(storeKey);
  if (store?.epoch === epoch && !rewound) return;
  kept.set(storeKey, { epoch, generation: (store?.generation ?? -1) + 1, notes: new Map() });
  for (const [id, target] of queued) if (target.storeKey === storeKey) queued.delete(id);
  if (store && store.notes.size > 0) changed();
}

/* Keeps the note of the target's ask, and says whether it did. A note
   taken for notes the store no longer keeps belongs to an ask that a
   restore replaced, and goes. */
export function keepUntypedNote(target: PlanNoteTarget, note: UntypedNote): boolean {
  if (!kept.has(target.storeKey)) kept.set(target.storeKey, { epoch: target.epoch, generation: target.generation, notes: new Map() });
  const store = notesOf(target);
  if (!store) return false;
  store.notes.delete(target.askKey);
  store.notes.set(target.askKey, note);
  if (store.notes.size > MAX_KEPT) store.notes.delete(store.notes.keys().next().value!);
  changed();
  return true;
}

/* Drops the note of the target's ask, as when a later answer to the plan
   reached the sidecar. */
export function dropUntypedNote(target: PlanNoteTarget): void {
  if (notesOf(target)?.notes.delete(target.askKey)) changed();
}

/* Follows plan input that desktop main queued under the send record `id`,
   until the queue gives it back (claimReturnedNotes). Input for an ask that
   a restore replaced stays for its box. */
export function followQueuedNote(id: string, target: PlanNoteTarget): void {
  if (kept.has(target.storeKey) && !notesOf(target)) return;
  queued.delete(id);
  queued.set(id, target);
  if (queued.size > MAX_KEPT) queued.delete(queued.keys().next().value!);
}

/* Stops following the plan input under the send record `id`. A Retry or Ask
   again types a typed record's words again under the same id, so words the
   queue gives back after it belong to their box (ReturnedPlanInputs, or the
   coordinator's panel box), not to the plan that sent them first. */
export function unfollowQueuedNote(id: string): void {
  queued.delete(id);
}

/* Takes the queued plan input that the send queue gave back unsent, and
   keeps each as its plan's note with the return's cause. The take drops the
   words from desktop main's returned list and from the sidecar's send
   record, so no box takes them again. Other returned text, and the words
   of a plan that a restore replaced, stay for their box. */
export function claimReturnedNotes(queue: SendQueueStore): void {
  const state = queue.getState();
  for (const text of SEND_BOXES.flatMap(box => returnedTo(state, box))) {
    const target = queued.get(text.id);
    if (!target) continue;
    queued.delete(text.id);
    /* The store marks the text taken before it asks desktop main, and its
       take answers a failure rather than reject. */
    if (keepUntypedNote(target, { note: text.text, outcome: { kind: 'returned', cause: text.cause } })) void queue.take(text.id);
  }
}

/* Forgets every note and every queued input, so each test starts with none. */
export function resetUntypedNotesForTests(): void {
  kept.clear();
  queued.clear();
}
