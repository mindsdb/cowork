import {
  applyPageAction, LibraryHttpError, undoPageAction, type PageAction, type PageActionRequest, type PageSummary,
} from './pages';

/* The sidecar keeps each receipt available for replay and Undo for one day. */
export const PAGE_ACTION_RETRY_MS = 24 * 60 * 60 * 1000;

export type PageOperation = {
  id: string;
  project: string;
  sourceProject: string;
  expiresAt: number;
} & ({ body: PageActionRequest; pages: readonly PageSummary[] } | { body?: undefined });

/* Assign a receipt ID and start its retry window when the user submits the selection. */
export function createPageOperation(
  action: PageAction, pages: readonly PageSummary[], sourceProject: string | null, until?: Date,
): PageOperation {
  const id = crypto.randomUUID();
  const project = pages[0].project_id;
  return {
    id, project, sourceProject: sourceProject ?? project, pages, expiresAt: Date.now() + PAGE_ACTION_RETRY_MS,
    body: {
      request_id: id, project_id: project, action,
      pages: pages.map(({ page_id, head_version }) => ({ page_id, head_version })),
      ...(until && { until: until.toISOString() }),
    },
  };
}

type FailureReason = 'retry' | 'expired' | 'chooseTime' | 'chooseTimeLoadFailed' | 'selection' | 'refused';
export interface ActionFailure {
  operation: PageOperation;
  reason: FailureReason;
}

type ChangeListener = (project: string, undone?: string[]) => void;

function failureReason(operation: PageOperation, error: unknown): FailureReason {
  if (Date.now() >= operation.expiresAt) return 'expired';
  if (!(error instanceof LibraryHttpError)) return 'retry';
  if (error.status === 410) return 'expired';
  if (operation.body?.action === 'remind' && error.code === 'reminder_in_past') return 'chooseTime';
  if (error.status === 404) return 'selection';
  if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) return 'refused';
  return 'retry';
}

/* The account and organization own the queue. A project switch only changes
   its observers. Closing the store or changing the stream epoch aborts all
   operations, queued retries, and Undo buttons belonging to the old scope. */
export class PageActionQueue {
  private controller = new AbortController();
  private tail = Promise.resolve();
  private pending = new Set<PageOperation>();
  private listeners = new Set<() => void>();
  private changes = new Set<ChangeListener>();
  private state: { busy: boolean; failures: ActionFailure[] } = { busy: false, failures: [] };

  get signal() { return this.controller.signal; }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  onChange(listener: ChangeListener) {
    this.changes.add(listener);
    return () => { this.changes.delete(listener); };
  }

  private update(failures: ActionFailure[]) {
    this.state = { busy: this.pending.size > 0, failures };
    this.listeners.forEach(listener => listener());
  }

  setFailure(operation: PageOperation, reason?: FailureReason) {
    const others = this.state.failures.filter(entry => entry.operation !== operation);
    this.update(reason ? [...others, { operation, reason }] : others);
  }

  reset() {
    this.controller.abort();
    this.controller = new AbortController();
    this.tail = Promise.resolve();
    this.pending.clear();
    this.update([]);
  }

  execute(operation: PageOperation) {
    if (this.pending.has(operation)) return Promise.resolve(null);
    const signal = this.signal;
    this.pending.add(operation);
    this.setFailure(operation);
    const result = this.tail.then(async () => {
      if (signal.aborted) return null;
      try {
        if (Date.now() >= operation.expiresAt) {
          this.setFailure(operation, 'expired');
          return null;
        }
        const receipt = operation.body
          ? await applyPageAction(operation.body, signal)
          : await undoPageAction(operation.id, operation.project, signal);
        if (signal.aborted) return null;
        this.changes.forEach(listener => listener(operation.project, operation.body ? undefined : receipt.changed_page_ids));
        return receipt;
      } catch (error) {
        if (!signal.aborted) {
          this.setFailure(operation, failureReason(operation, error));
          this.changes.forEach(listener => listener(operation.project));
        }
        return null;
      } finally {
        if (!signal.aborted) {
          this.pending.delete(operation);
          this.update(this.state.failures);
        }
      }
    });
    this.tail = result.then(() => {}, () => {});
    return result;
  }
}
