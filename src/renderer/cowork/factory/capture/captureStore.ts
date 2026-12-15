/*
 * Capture outside React: C, ⇧C, the Library reader's To-do and a tray row's
 * Make a to-do each open the one Capture box the window mounts. The box reads
 * the opening from this store, so a keypress rerenders only the box.
 *
 * The box keeps what the user typed, and the picks they made, in the session's
 * storage as they go. A plain C opens on that kept draft; an opening that
 * brings a quote or a note starts fresh from it, and replaces the kept draft
 * only once the user edits it.
 */
import { useSyncExternalStore } from 'react';
import type { WorkItemOrigin } from '../../../../shared/factory-contract';
import { codePointsAfter } from '../library/anchorResolver';
import type { WorkItem } from '../workItems';

/** `text` cut to at most `max` code points, as the sidecar counts them, so
    the cut never splits an emoji's surrogate pair. */
export function capText(text: string, max: number): string {
  return text.slice(0, codePointsAfter(text, 0, max));
}

/** The origin when it names a source, else null: the sidecar takes exactly
    one of a page, a session and a URL, and no origin at all for none. */
export function originWithSource(origin: WorkItemOrigin | null | undefined): WorkItemOrigin | null {
  return origin && (origin.page_id || origin.session_id || origin.url) ? origin : null;
}

/** What an opening brings to the box. */
export interface CaptureSeed {
  quote?: string;
  note?: string | null;
  origin?: WorkItemOrigin | null;
  /** The line under the quote, such as "From build-12's chat". A Library
      page origin without one gets its words from the page. */
  sourceLabel?: string | null;
}

export interface CaptureOpening {
  /** Names this opening, so a box mounted again for it keeps its draft. */
  readonly id: string;
  readonly seed: CaptureSeed | null;
}

/** The picks the user made in the box's pills. An absent pick follows the
    title's words (parseCaptureTitle), then the box's defaults. */
export interface CapturePicks {
  priority?: WorkItem['priority'];
  /** Null when the user cleared the due date. */
  due?: string | null;
  projectId?: string;
}

/** What the box holds, which the session keeps for the next plain C. */
export interface CaptureDraft {
  /** The opening the draft was typed in. */
  opening: string;
  title: string;
  /** The title the opening's quote or note filled in, which the box sends
      as it is. Only a title the user changed is read for "tomorrow",
      "#<project>" and ticket numbers. Null for a box that opened empty. */
  seedTitle: string | null;
  quote: string | null;
  note: string | null;
  origin: WorkItemOrigin | null;
  sourceLabel: string | null;
  picks: CapturePicks;
}

let current: CaptureOpening | null = null;
const listeners = new Set<() => void>();

function publish(next: CaptureOpening | null) {
  current = next;
  for (const listener of listeners) listener();
}

/** Opens the box: empty or on the kept draft without a seed that brings a
    quote or a note, else fresh from the seed. */
export function openCapture(seed?: CaptureSeed): void {
  publish({ id: crypto.randomUUID(), seed: seed ?? null });
}

/** Closes the box when `opening` is still the one it shows. */
export function closeCapture(opening: CaptureOpening): void {
  if (current === opening) publish(null);
}

/** Closes whatever opening the box shows, as when the box leaves the window. */
export function closeAnyCapture(): void {
  if (current) publish(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCaptureOpening(): CaptureOpening | null {
  return useSyncExternalStore(subscribe, () => current);
}

const draftKey = (storeKey: string) => 'factory.capture.' + storeKey;

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function checkedOrigin(value: unknown): WorkItemOrigin | null {
  if (!value || typeof value !== 'object') return null;
  const { page_id, session_id, url, line } = value as Record<string, unknown>;
  if (!nullableString(page_id) || !nullableString(session_id) || !nullableString(url)) return null;
  if (line !== null && !(Number.isSafeInteger(line) && (line as number) >= 1)) return null;
  return originWithSource({ page_id, session_id, url, line: line as number | null });
}

function checkedPicks(value: unknown): CapturePicks {
  if (!value || typeof value !== 'object') return {};
  const { priority, due, projectId } = value as Record<string, unknown>;
  return {
    ...([0, 1, 2, 3, 4].includes(priority as number) && { priority: priority as WorkItem['priority'] }),
    ...((due === null || (typeof due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(due))) && { due: due as string | null }),
    ...(typeof projectId === 'string' && projectId !== '' && { projectId }),
  };
}

/** The draft the session keeps for `storeKey`, or null. */
export function readCaptureDraft(storeKey: string): CaptureDraft | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(draftKey(storeKey)) || 'null');
    if (!value || typeof value !== 'object') return null;
    const draft = value as Record<string, unknown>;
    if (typeof draft.opening !== 'string' || typeof draft.title !== 'string' || !nullableString(draft.quote)
      || !nullableString(draft.note) || !nullableString(draft.sourceLabel)) return null;
    return {
      opening: draft.opening, title: draft.title, seedTitle: typeof draft.seedTitle === 'string' ? draft.seedTitle : null,
      quote: draft.quote, note: draft.note, origin: checkedOrigin(draft.origin), sourceLabel: draft.sourceLabel,
      picks: checkedPicks(draft.picks),
    };
  } catch {
    // Storage is optional in a restricted renderer, and it can hold any JSON.
    return null;
  }
}

/** Keeps `draft` for the next plain C, or forgets the kept draft for null or
    for a draft that holds nothing. */
export function keepCaptureDraft(storeKey: string, draft: CaptureDraft | null): void {
  try {
    const empty = !draft || (!draft.title.trim() && !draft.quote && !draft.note && Object.keys(draft.picks).length === 0);
    if (empty) sessionStorage.removeItem(draftKey(storeKey));
    else sessionStorage.setItem(draftKey(storeKey), JSON.stringify(draft));
  } catch { /* The box still works without the kept draft. */ }
}
