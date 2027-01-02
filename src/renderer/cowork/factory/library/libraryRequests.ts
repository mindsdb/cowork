import { useLayoutEffect, useMemo } from 'react';
import { PageActionQueue } from './pageActionQueue';
import { libraryPreferences, markLibraryPage, type PageDetail, type LibraryPreferences } from './pages';

export interface PageMark {
  pageId: string;
  projectId: string;
  title: string;
  version: number | null;
}

interface MarkState {
  busy: Set<string>;
  failed: Map<string, PageMark>;
}

export class LibraryRequests {
  readonly actions = new PageActionQueue();
  private store = new AbortController();
  private marks = new AbortController();
  private epoch?: number;
  private preferencesTail = Promise.resolve();
  private readonly markTails = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private state: MarkState = { busy: new Set(), failed: new Map() };

  /** Only the exact navigation that resolved the link can use its detail. */
  private seeds = new WeakMap<object, { epoch: number; page: PageDetail }>();
  readingPositions = new WeakMap<object, number>();

  seedPage(visit: object, page: PageDetail, epoch?: number) {
    if (epoch !== undefined) this.seeds.set(visit, { epoch, page });
  }

  pageSeed(visit: object | undefined, id: string, epoch?: number) {
    const seed = visit && this.seeds.get(visit);
    return seed && seed.epoch === epoch && seed.page.page_id === id ? seed.page : undefined;
  }

  forgetSeed(visit: object | undefined) {
    if (visit) this.seeds.delete(visit);
  }

  get signal() {
    return AbortSignal.any([this.store.signal, this.marks.signal]);
  }

  connect() {
    if (this.store.signal.aborted) this.store = new AbortController();
  }

  close() {
    this.store.abort();
    this.actions.reset();
    this.seeds = new WeakMap();
    this.readingPositions = new WeakMap();
    this.epoch = undefined;
    this.preferencesTail = Promise.resolve();
    this.resetMarks();
  }

  private resetMarks() {
    this.marks.abort();
    this.marks = new AbortController();
    this.markTails.clear();
    this.updateMarks(new Map());
  }

  observeEpoch(epoch?: number) {
    if (epoch === undefined || this.epoch === epoch) return;
    if (this.epoch !== undefined) {
      this.actions.reset();
      this.resetMarks();
      this.seeds = new WeakMap();
      this.readingPositions = new WeakMap();
    }
    this.epoch = epoch;
  }

  preferences = (project: string, changes?: Partial<LibraryPreferences>) => {
    const { signal } = this.store;
    const request = this.preferencesTail.then(() => {
      signal.throwIfAborted();
      return libraryPreferences(project, signal, changes);
    });
    this.preferencesTail = request.then(() => {}, () => {});
    return request;
  };

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.state;

  private updateMarks(failed = this.state.failed) {
    this.state = { busy: new Set(this.markTails.keys()), failed };
    this.listeners.forEach(listener => listener());
  }

  mark = (action: PageMark): Promise<void> => {
    const { pageId, version } = action;
    const signal = AbortSignal.any([this.store.signal, this.marks.signal]);
    const previous = this.markTails.get(pageId) ?? Promise.resolve();
    const request = previous.then(() => {
      signal.throwIfAborted();
      return markLibraryPage(pageId, version, signal);
    });
    const settled = request.then(() => finish(true), () => finish(false));
    const finish = (success: boolean) => {
      if (signal.aborted || this.markTails.get(pageId) !== settled) return;
      this.markTails.delete(pageId);
      const failed = new Map(this.state.failed);
      if (success) failed.delete(pageId);
      else failed.set(pageId, action);
      this.updateMarks(failed);
    };
    this.markTails.set(pageId, settled);
    this.updateMarks();
    return request;
  };
}

/* The app owns the queue for the active account and organization. A standalone
 * Library follows the lifetime of its own store when no queue is supplied. */
export function useLibraryRequests(storeKey: string, supplied?: LibraryRequests) {
  const requests = useMemo(() => supplied ?? new LibraryRequests(), [supplied]);
  useLayoutEffect(() => {
    if (supplied) return;
    requests.connect();
    return () => requests.close();
  }, [requests, supplied, storeKey]);
  return requests;
}
