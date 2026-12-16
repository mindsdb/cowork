/*
 * The requests each page of the in-app browser's profile has in flight, so
 * the wait after an agent step can tell a page that is still fetching what
 * the step asked for from one that settled.
 *
 * Only documents and fetch/XHR count (Electron reports fetch as xhr). Pings
 * (sendBeacon), sockets, media and subresources never do. The profile's
 * onBeforeRequest is its request filter (browser-profile.ts); this reads
 * only the passive events, which take no answer.
 */

import type { Session } from 'electron';

const COUNTED_TYPES = new Set(['mainFrame', 'subFrame', 'xhr']);

interface InFlight {
  contents: number;
  startedAt: number;
}

export class PageRequests {
  private readonly inFlight = new Map<number, InFlight>();
  private readonly watchers = new Map<number, Set<() => void>>();

  constructor(ses: Session, private readonly now: () => number = () => Date.now()) {
    ses.webRequest.onSendHeaders((details) => {
      // A redirect sends the same request again: it keeps its start.
      if (details.webContentsId === undefined || !COUNTED_TYPES.has(details.resourceType) || this.inFlight.has(details.id)) return;
      this.inFlight.set(details.id, { contents: details.webContentsId, startedAt: this.now() });
    });
    const ended = (details: { id: number }) => {
      const request = this.inFlight.get(details.id);
      if (!request) return;
      this.inFlight.delete(details.id);
      for (const watcher of this.watchers.get(request.contents) ?? []) watcher();
    };
    ses.webRequest.onCompleted(ended);
    ses.webRequest.onErrorOccurred(ended);
  }

  /** How many of the page's requests that started from `from` to `until` are
      still in flight, leaving out those in flight for `maxAgeMs` or longer. */
  pending(contents: number, from: number, until: number, maxAgeMs: number): number {
    const now = this.now();
    let count = 0;
    for (const request of this.inFlight.values()) {
      if (request.contents === contents && request.startedAt >= from && request.startedAt <= until && now - request.startedAt < maxAgeMs) count += 1;
    }
    return count;
  }

  /** Calls `changed` each time one of the page's requests ends, until the returned stop is called. */
  watch(contents: number, changed: () => void): () => void {
    const watchers = this.watchers.get(contents) ?? new Set<() => void>();
    watchers.add(changed);
    this.watchers.set(contents, watchers);
    return () => {
      watchers.delete(changed);
      if (!watchers.size) this.watchers.delete(contents);
    };
  }
}
