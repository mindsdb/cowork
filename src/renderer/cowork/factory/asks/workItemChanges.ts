/*
 * How many of the stream's frames named each work item, which the Inbox's
 * stream (useFactoryAsks) counts and a work item's page reads, so the page
 * reads its own history again with no stream of its own. A frame names its
 * work item, or its session does when the last snapshot puts that session
 * on one. The counts live in a small store, so a frame rerenders only the
 * pages whose work item it names (useWorkItemFrameCounts).
 */
import { useSyncExternalStore } from 'react';
import { isOneOf, WORK_ITEM_EVENTS_LEFT_OUT } from '../../../../shared/factory-contract';

export interface WorkItemFrameCounts {
  /* The frames that named the work item, its tray sends' included, but no
     model request's telemetry (`usage.request`), which changes nothing a
     page shows. */
  readonly events: number;
  /* Of those, the `tray_send.changed` frames. */
  readonly sends: number;
  /* Of those, the frames of a chat kind the work item's events route leaves
     out (WORK_ITEM_EVENTS_LEFT_OUT), so a read of its events after them
     finds nothing new. */
  readonly chat: number;
  /* Of those, the `work_item.comment_added` frames: a comment on the work
     item, which its comments route (workItemComments) serves. */
  readonly comments: number;
}

const UNCHANGED: WorkItemFrameCounts = { events: 0, sends: 0, chat: 0, comments: 0 };

export class WorkItemFrameCounter {
  private readonly counts = new Map<string, WorkItemFrameCounts>();
  private readonly listeners = new Set<() => void>();

  /* Counts one frame of `kind` that named `workItemId`. */
  count(workItemId: string, kind: string): void {
    if (kind === 'usage.request') return;
    const { events, sends, chat, comments } = this.of(workItemId);
    this.counts.set(workItemId, {
      events: events + 1,
      sends: kind === 'tray_send.changed' ? sends + 1 : sends,
      chat: isOneOf(WORK_ITEM_EVENTS_LEFT_OUT, kind) ? chat + 1 : chat,
      comments: kind === 'work_item.comment_added' ? comments + 1 : comments,
    });
    for (const listener of [...this.listeners]) listener();
  }

  /* The counts for `workItemId`, the same object until a frame names it again. */
  of(workItemId: string): WorkItemFrameCounts {
    return this.counts.get(workItemId) ?? UNCHANGED;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
}

const NO_SUBSCRIPTION = () => () => {};

/* The counts for one work item, which rerender the caller only when a frame
   names that work item. Without a store, as on a load a test or a fixture
   builds, nothing ever counts. */
export function useWorkItemFrameCounts(changes: WorkItemFrameCounter | undefined, workItemId: string): WorkItemFrameCounts {
  return useSyncExternalStore(changes?.subscribe ?? NO_SUBSCRIPTION, () => changes?.of(workItemId) ?? UNCHANGED);
}
