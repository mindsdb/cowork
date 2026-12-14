import { useEffect, useState } from 'react';
import { FACTORY_NEW_WORK_COORDINATOR_PATH } from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';

/*
 * "Use a coordinator for new work", from the sidecar's user settings through
 * the Factory route (cowork-server's new_work_coordinator.py). On until the
 * user turns it off: with it on, the Start box starts the Cowork project's
 * coordinator, or resumes a Stopped one, before Start work.
 */
/* Read at request time, as the other Factory requests do. */
const url = () => new URL(FACTORY_NEW_WORK_COORDINATOR_PATH, new URL(BASE, window.location.href)).href;

/* absent: a sidecar that predates the route answered 404. */
export type NewWorkCoordinatorRead =
  | { readonly kind: 'setting'; readonly useCoordinator: boolean }
  | { readonly kind: 'absent' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* Throws on any answer but the setting or a 404. */
export async function readNewWorkCoordinator(signal?: AbortSignal): Promise<NewWorkCoordinatorRead> {
  const response = await authFetch(url(), { signal });
  if (response.status === 404) return { kind: 'absent' };
  if (!response.ok) throw new Error(String(response.status));
  const body: unknown = await response.json();
  if (!isRecord(body) || typeof body.use_coordinator !== 'boolean') throw new Error('unreadable');
  return { kind: 'setting', useCoordinator: body.use_coordinator };
}

const changes = new EventTarget();

/* Calls `listener` after each save the sidecar stored, so a Start box that
   stays open reads the setting again. */
export function newWorkCoordinatorChanges(listener: () => void): () => void {
  changes.addEventListener('change', listener);
  return () => changes.removeEventListener('change', listener);
}

/* The stored value, or null when the save failed. The window's proof rides on
   the request, as on every Factory write from the main window
   (server-token-listener.ts in desktop main adds it). */
export async function saveNewWorkCoordinator(useCoordinator: boolean): Promise<boolean | null> {
  let stored: boolean | null;
  try {
    const response = await authFetch(url(), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ use_coordinator: useCoordinator }),
    });
    const body: unknown = await response.json().catch(() => null);
    stored = response.ok && isRecord(body) && typeof body.use_coordinator === 'boolean' ? body.use_coordinator : null;
  } catch {
    return null;
  }
  if (stored !== null) changes.dispatchEvent(new Event('change'));
  return stored;
}

/* loading: the first read runs. absent: the sidecar predates the route.
   failed: the read failed, and `retry` reads again. */
export type NewWorkCoordinatorState =
  | { readonly status: 'loading' }
  | { readonly status: 'absent' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly useCoordinator: boolean };

export function useNewWorkCoordinator(): { state: NewWorkCoordinatorState; retry: () => void } {
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<{ revision: number; state: NewWorkCoordinatorState } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readNewWorkCoordinator(controller.signal)
      .then(answer => {
        if (!controller.signal.aborted) {
          setRead({ revision, state: answer.kind === 'absent' ? { status: 'absent' } : { status: 'ready', useCoordinator: answer.useCoordinator } });
        }
      })
      .catch(() => { if (!controller.signal.aborted) setRead({ revision, state: { status: 'failed' } }); });
    return () => controller.abort();
  }, [revision]);
  return {
    state: read?.revision === revision ? read.state : { status: 'loading' },
    retry: () => setRevision(value => value + 1),
  };
}
