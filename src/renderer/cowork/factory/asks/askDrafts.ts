/*
 * What the user sets on each open ask's card before answering, for the
 * whole window: a Claude Code plan's input and its Effort and Ultracode
 * rows, a hand-off's send-back note, or the text of a Linear ticket. The
 * work item page draws its asks in Overview, which stays mounted, and again
 * in Activity (WorkItemPage, ActivityList), so every copy of a card reads
 * and writes its draft here, and Approve plan on one copy sends what another
 * copy holds. A draft belongs to its ask's project, its store's epoch and
 * its projection key (askProjectionKey), and lives while a copy of its card
 * is mounted, as a card's own state would.
 *
 * A ticket's draft outlives its card and every answer to it. The ask can
 * close while the user still writes, as when the agent's tool call runs out
 * of time, and the agent then asks again under a new opening. Linear can
 * still refuse a create the sidecar accepted, and a card that changed under
 * the user (linear_changed) can be dismissed for a new card. A Plan that
 * runs again proposes its ticket from a session of its own. So the draft
 * belongs to its work item, which has one ticket, and its card's title
 * (ticketKey), and the next card with that title opens on it, whichever
 * session asks. The card's description follows the User story while
 * the card is open, and the draft holds on to the text it started from, so a
 * change under the user's words shows on the card (ticketEditOn). The draft
 * lives until the user goes back to the User story's text or the sidecar
 * takes Create on a card with another title (dropOlderTicketDrafts), and
 * otherwise until the window closes or reloads.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { PlanRows } from './planRestart';
import { askProjectionKey, type FactoryAsk, type LinearTicketDraft, type QuestionReply } from './types';

/* One kind of draft, by its ask's key, with the mounted copies' listeners.
   `outlivesCards` keeps a draft after its last copy unmounts. */
class DraftStore<T> {
  readonly values = new Map<string, T>();
  readonly listeners = new Map<string, Set<() => void>>();
  constructor(readonly outlivesCards = false) {}
}

/** The user's text for a Linear ticket, and the User story's text on the card
 * that the edit started from. */
export interface TicketEdit extends LinearTicketDraft {
  from: string;
  fromVersion?: number;
}

/** A ticket's edit as a card draws it. `behind` says that the User story
 * changed since the edit started, and that the edited text lacks the change. */
export interface TicketEditShown extends LinearTicketDraft {
  behind: boolean;
}

/** `edit` on a card whose description now reads `story`. A description the
 * user hasn't changed follows the card's, and one that holds the card's text
 * already has every change. The user's own words stay as they are. */
export function ticketEditOn(edit: TicketEdit, story: string, version?: number): TicketEditShown {
  const own = edit.description !== edit.from && edit.description !== story;
  return { title: edit.title, description: own ? edit.description : story, behind: own && (edit.from !== story || edit.fromVersion !== version) };
}

const ticketDrafts = new DraftStore<TicketEdit>(true);
const keptReplies = new DraftStore<QuestionReply[]>(true);
const notes = new DraftStore<string>();
const planRows = new DraftStore<PlanRows>();

function draftKey(ask: Pick<FactoryAsk, 'project_id' | 'storeEpoch' | 'ask_id' | 'opened_seq'>): string {
  return JSON.stringify([ask.project_id, ask.storeEpoch ?? null, askProjectionKey(ask)]);
}

/* The sidecar's models count Unicode code points. */
export function overLimit(text: string, max: number): boolean {
  return text.length > max && Array.from(text).length > max;
}

/* What a ticket's draft belongs to, through every opening of the same
   proposal. The priority and the description stay out, since the sidecar
   changes them on an open card when the work item and its User story change,
   and so does the session, since a Plan that runs again proposes the same
   ticket. */
function ticketKey(ask: FactoryAsk): string {
  const ticket = ask.linear_write?.kind === 'ticket' ? ask.linear_write : null;
  return ticketOwner(ask) + JSON.stringify(ticket?.title ?? null);
}

/* The work item whose ticket a draft is for, which starts the draft's key. */
function ticketOwner(ask: FactoryAsk): string {
  return JSON.stringify([ask.project_id, ask.storeEpoch ?? null, ask.work_item_id]);
}

/** Drops the work item's other ticket drafts once the sidecar takes Create. If
 * Linear then fails, the next card opens with the title of that Create, which
 * can be the title that an older draft is kept under. */
export function dropOlderTicketDrafts(ask: FactoryAsk): void {
  for (const key of [...ticketDrafts.values.keys()]) {
    if (key.startsWith(ticketOwner(ask)) && key !== ticketKey(ask)) ticketDrafts.values.delete(key);
  }
}

/* The draft under `key` in `store`, undefined until a copy sets one, and the
   setter every mounted copy of its card shares. The draft goes once the last
   copy unmounts, unless its store's drafts outlive their cards. */
function useDraft<T>(store: DraftStore<T>, key: string): readonly [T | undefined, (value: T | undefined) => void] {
  const subscribe = useCallback((listener: () => void) => {
    const copies = store.listeners.get(key) ?? new Set<() => void>();
    store.listeners.set(key, copies);
    copies.add(listener);
    return () => {
      copies.delete(listener);
      if (copies.size > 0) return;
      store.listeners.delete(key);
      if (!store.outlivesCards) store.values.delete(key);
    };
  }, [store, key]);
  const value = useSyncExternalStore(subscribe, () => store.values.get(key));
  const setValue = useCallback((next: T | undefined) => {
    if (next === undefined) store.values.delete(key);
    else store.values.set(key, next);
    for (const listener of [...(store.listeners.get(key) ?? [])]) listener();
  }, [store, key]);
  return [value, setValue];
}

/** The user's text for a Linear ticket, undefined while the card shows its
 * own title and the User story's text, and the setter every copy of the
 * card shares. Undefined drops it. */
export function useLinearTicketDraft(ask: FactoryAsk): readonly [TicketEdit | undefined, (edit: TicketEdit | undefined) => void] {
  return useDraft(ticketDrafts, ticketKey(ask));
}

/* Resume may open a terminal and unmount the card. Keep a refused answer
   for this opening until the user sends or dismisses it. */
export function useKeptReplyDraft(ask: FactoryAsk) {
  return useDraft(keptReplies, draftKey(ask));
}

/* The ask's note, and the setter every mounted copy of its card shares. */
export function useAskDraft(ask: FactoryAsk): readonly [string, (text: string) => void] {
  const [note, setDraft] = useDraft(notes, draftKey(ask));
  const setNote = useCallback((text: string) => setDraft(text || undefined), [setDraft]);
  return [note ?? '', setNote];
}

/* What a Claude Code plan's Effort and Ultracode rows hold once a copy of its
   card changed them, undefined while they still hold what the card opened
   them on (openingPlanRows), and the setter every copy shares. */
export function usePlanRowsDraft(ask: FactoryAsk): readonly [PlanRows | undefined, (rows: PlanRows) => void] {
  return useDraft(planRows, draftKey(ask));
}
