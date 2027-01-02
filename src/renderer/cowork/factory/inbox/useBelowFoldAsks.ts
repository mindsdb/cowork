import { useCallback, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { waitsInQueue } from '../../../../shared/factory-queued-start';
import { askProjectionKey } from '../asks/types';
import { everyAsk, type InboxEntry } from './inboxModel';
import type { FactoryInbox } from './useFactoryInbox';

/* An ask whose queued Start waits by itself is no opening, so it counts as new
   again once it needs the user. */
const openingKeys = (entry: InboxEntry) => everyAsk(entry).filter(ask => !waitsInQueue(ask)).map(askProjectionKey);

/** The controller stays mounted while the sidebar is collapsed or the drawer is closed. */
export function useBelowFoldAsks(store: string, epoch: number | undefined, entries: InboxEntry[]) {
  /* A reminded work item keeps its asks among the openings, so one the user
     saw before the reminder (WorkItemRemindHost marks them seen) doesn't
     count as new when the item comes back. It is off the side bar meanwhile,
     so its asks don't count as new until then. A session's ask counts wherever
     its work item stands, since the session has a Needs you row of its own. */
  const needsYou = useMemo(() => entries.filter(entry => entry.standing === 'needs_you' || entry.sessions.some(session => session.asks.length > 0)), [entries]);
  const openings = useMemo(() => new Set(needsYou.flatMap(openingKeys)), [needsYou]);
  const away = useMemo(() => new Set(needsYou.filter(entry => entry.remindedUntil).flatMap(openingKeys)), [needsYou]);
  const [tracked, setTracked] = useState<{ store: string; epoch: number; openings: Set<string>; pending: Set<string> }>();
  /* The openings follow the entries during render, React's pattern for state
     that follows a prop. An opening that is new in this store and epoch stays
     pending until markAsksSeen. The check compares the openings' keys, not the
     set: the compiled hook builds a new set on every render, and a check by
     identity would set state on every render until React gives up (#301). */
  if (epoch !== undefined && (tracked?.store !== store || tracked.epoch !== epoch || !sameKeys(tracked.openings, openings))) {
    const pending = new Set<string>();
    if (tracked?.store === store && tracked.epoch === epoch) {
      for (const key of openings) if (tracked.pending.has(key) || !tracked.openings.has(key)) pending.add(key);
    }
    setTracked({ store, epoch, openings, pending });
  }
  const markAsksSeen = useCallback((keys: string[]) => {
    setTracked(current => {
      if (current?.store !== store || current.epoch !== epoch || !keys.some(key => current.pending.has(key))) return current;
      const pending = new Set(current.pending);
      for (const key of keys) pending.delete(key);
      return { ...current, pending };
    });
  }, [store, epoch]);
  const newAskCount = tracked?.store === store && tracked.epoch === epoch
    ? [...tracked.pending].filter(key => !away.has(key)).length : 0;
  return { newAskCount, markAsksSeen };
}

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

function visibleInList(row: HTMLElement): boolean {
  const rect = row.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  let left = 0;
  let right = window.innerWidth;
  for (let parent = row.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    const clip = parent.getBoundingClientRect();
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      top = Math.max(top, clip.top);
      bottom = Math.min(bottom, clip.bottom);
    }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      left = Math.max(left, clip.left);
      right = Math.min(right, clip.right);
    }
  }
  return Math.min(rect.bottom, bottom) > Math.max(rect.top, top) && Math.min(rect.right, right) > Math.max(rect.left, left);
}

export function useVisibleAsks(list: RefObject<HTMLElement | null>, inbox: FactoryInbox, expanded: boolean) {
  const { entries, newAskCount, markAsksSeen } = inbox;
  useLayoutEffect(() => {
    if (!newAskCount || !expanded || !list.current) return;
    function measure() {
      if (!list.current || document.hidden || !document.hasFocus() || list.current.closest('[inert], [aria-hidden="true"]')) return;
      const visible = new Set(Array.from(list.current.querySelectorAll<HTMLElement>('[data-needs-you-item]'))
        .filter(visibleInList).map(row => row.dataset.needsYouItem));
      // A visible held row can still be showing an older opening of this item.
      markAsksSeen(entries.flatMap(entry => [
        ...(visible.has(entry.item.id) ? entry.asks : []),
        ...entry.sessions.filter(session => visible.has(session.agent.session_id)).flatMap(session => session.asks),
      ]).map(askProjectionKey));
    }
    // A modal can uncover the sidebar without scrolling, resizing or moving focus.
    const overlay = new MutationObserver(measure);
    for (let parent: HTMLElement | null = list.current; parent; parent = parent.parentElement) {
      overlay.observe(parent, { attributes: true, attributeFilter: ['inert', 'aria-hidden'] });
    }
    measure();
    window.addEventListener('focus', measure, true);
    window.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    window.addEventListener('transitionend', measure);
    document.addEventListener('visibilitychange', measure);
    return () => {
      overlay.disconnect();
      window.removeEventListener('focus', measure, true);
      window.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
      window.removeEventListener('transitionend', measure);
      document.removeEventListener('visibilitychange', measure);
    };
  }, [list, entries, newAskCount, markAsksSeen, expanded]);
}
