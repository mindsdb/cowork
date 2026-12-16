/*
 * The requests each page of the in-app browser's profile has in flight, so
 * the wait after an agent step can tell a page that is still fetching what
 * the step asked for from one that settled.
 *
 * Only documents and fetch/XHR count (Electron reports fetch as xhr). Pings
 * (sendBeacon), sockets, media and subresources never do, nor do requests
 * that only report on the page (background). The profile's
 * onBeforeRequest is its request filter (browser-profile.ts); this reads
 * only the passive events, which take no answer.
 */

import type { Session } from 'electron';

const COUNTED_TYPES = new Set(['mainFrame', 'subFrame', 'xhr']);
/* Last path parts of telemetry and tracing endpoints: background from the
   start. The wait learns the rest (learnBackground). */
const BACKGROUND_PATH_ENDS = new Set(['sink', 'traces', 'telemetry', 'beacon', 'collect']);

interface InFlight {
  contents: number;
  startedAt: number;
  host: string;
  /** Host and path, no query: what learnBackground remembers. */
  endpoint: string;
}

function addressOf(url: string | undefined): { host: string; endpoint: string; pathEnd: string } {
  let parsed: URL;
  try {
    parsed = new URL(url ?? '');
  } catch {
    return { host: '', endpoint: '', pathEnd: '' };
  }
  const pathEnd = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
  return { host: parsed.hostname, endpoint: parsed.hostname + parsed.pathname, pathEnd: pathEnd.toLowerCase() };
}

export class PageRequests {
  private readonly inFlight = new Map<number, InFlight>();
  private readonly watchers = new Map<number, Set<() => void>>();
  private readonly background = new Set<string>();

  constructor(ses: Session, private readonly now: () => number = () => Date.now()) {
    ses.webRequest.onSendHeaders((details) => {
      // A redirect sends the same request again: it keeps its start.
      if (details.webContentsId === undefined || !COUNTED_TYPES.has(details.resourceType) || this.inFlight.has(details.id)) return;
      const { host, endpoint, pathEnd } = addressOf(details.url);
      if (BACKGROUND_PATH_ENDS.has(pathEnd)) return;
      this.inFlight.set(details.id, { contents: details.webContentsId, startedAt: this.now(), host, endpoint });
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
      still in flight, leaving out those in flight for `maxAgeMs` or longer
      and background ones. */
  pending(contents: number, from: number, until: number, maxAgeMs: number): number {
    const now = this.now();
    let count = 0;
    for (const request of this.inFlight.values()) {
      if (this.counts(request, contents, from, until) && now - request.startedAt < maxAgeMs) count += 1;
    }
    return count;
  }

  /** The endpoints of the page's counted requests that started from `from`
      to `until`, are still in flight at `maxAgeMs` or older, and go to a host
      other than `pageHost`. A request to the page's own host may be the
      results the step asked for, so it is never one of them. */
  agedOut(contents: number, from: number, until: number, maxAgeMs: number, pageHost: string | null): string[] {
    if (!pageHost) return [];
    const now = this.now();
    const endpoints = new Set<string>();
    for (const request of this.inFlight.values()) {
      if (this.counts(request, contents, from, until) && now - request.startedAt >= maxAgeMs && request.host && request.host !== pageHost) {
        endpoints.add(request.endpoint);
      }
    }
    return [...endpoints];
  }

  /** From now on, for the life of the profile, no request to these endpoints counts. */
  learnBackground(endpoints: string[]): void {
    for (const endpoint of endpoints) this.background.add(endpoint);
  }

  private counts(request: InFlight, contents: number, from: number, until: number): boolean {
    return request.contents === contents && request.startedAt >= from && request.startedAt <= until && !this.background.has(request.endpoint);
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
