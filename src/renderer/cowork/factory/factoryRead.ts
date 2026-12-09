/*
 * One bounded GET of a sidecar factory route, shared by Factory health
 * (health/useFactoryHealth.ts), the ask cards (asks/useFactoryAsks.ts) and
 * the Library's work item picker (library/sourcePages.ts).
 * The request is aborted when the caller's signal aborts or once
 * FACTORY_READ_TIMEOUT_MS passes, whichever comes first, and the bound covers
 * reading the body too.
 */
import { authFetch, BASE } from '../api';

export const FACTORY_READ_TIMEOUT_MS = 10_000;

/* The URL of a sidecar route that factory-contract.ts names by its full
   path, such as `/api/v1/factory/library/tray/notes`. A relative API base,
   as a same-origin development proxy uses, resolves against the window. */
export function factoryRouteUrl(path: string): URL {
  return new URL(path, new URL(BASE, window.location.href));
}

/* A status other than 200 or 404. */
export class FactoryReadFailed extends Error {}

/* `body` for a 200, with its parsed JSON; `missing` for a 404, where the
   sidecar has no such route. */
export type FactoryRead = { kind: 'body'; body: unknown } | { kind: 'missing' };

/**
 * GET `path` (relative to BASE). Any other status throws FactoryReadFailed;
 * a network failure, a body that isn't JSON or an abort rejects as fetch does.
 */
export async function readFactoryRoute(path: string, signal: AbortSignal): Promise<FactoryRead> {
  const request = new AbortController();
  const abort = () => request.abort();
  signal.addEventListener('abort', abort, { once: true });
  /* A signal that aborted before this call never fires its event. */
  if (signal.aborted) abort();
  const timer = setTimeout(abort, FACTORY_READ_TIMEOUT_MS);
  try {
    const response = await authFetch(BASE + path, { signal: request.signal });
    if (response.status === 404) return { kind: 'missing' };
    if (response.status !== 200) throw new FactoryReadFailed(String(response.status));
    return { kind: 'body', body: await response.json() };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
