/*
 * The widget dock (the owner's "put lots of love into this"): a floating widget minimized with its − button folds
 * into a teal dot, the dot flies into the bear orb (the "Talk to your Mac" widget), and its window hides; it keeps
 * running and updating. The orb shows how many are minimized; hovering it unfurls their list. Main keeps the list
 * (voice-widgets.ts) and sends it to the orb's window; restoring flies the dot back out and the window expands.
 */

/** How a minimized widget stands, as its title's suffix says it ("// COMPILING"). */
export type DockStatus = 'compiling' | 'updating' | 'ready' | 'failed';

export interface DockItem {
  id: number;
  title: string;
  status: DockStatus;
  /** Steps its task has streamed so far (a generating one's mini bar). */
  steps: number;
}

/** What the orb's window asks of a minimized widget: where to fly it back to, show it, or close it. */
export type DockOp = 'restore' | 'show' | 'close';

/** How full a generating widget's bar is after `n` steps: it fills toward the end and never claims done. */
export const progressShare = (n: number): number => Math.min(0.92, 1 - 0.85 ** (n + 1));

/** A title without its status suffix ("ACME · 2-WEEK // COMPILING" → "ACME · 2-WEEK"). */
export const dockTitle = (title: string): string => String(title || '').replace(/\s*\/\/\s*(?:COMPILING|UPDATING|FAILED)\s*$/i, '').trim();

/** The dock list as main sent it, checked. */
export function dockItemsOf(value: unknown): DockItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((v) => {
    const x = v as Partial<DockItem> | null;
    if (!x || typeof x.id !== 'number' || !Number.isFinite(x.id)) return [];
    const status: DockStatus = x.status === 'compiling' || x.status === 'updating' || x.status === 'failed' ? x.status : 'ready';
    return [{ id: x.id, title: String(x.title ?? '').slice(0, 200), status, steps: typeof x.steps === 'number' && x.steps >= 0 ? Math.floor(x.steps) : 0 }];
  }).slice(0, 20);
}
