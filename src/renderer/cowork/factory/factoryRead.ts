/*
 * One bounded GET of a sidecar factory route, shared by Factory health
 * (health/useFactoryHealth.ts and the usage summary export,
 * health/usageSummary.ts), the ask cards (asks/useFactoryAsks.ts) and the
 * Library's work item picker (library/sourcePages.ts).
 * The request is aborted when the caller's signal aborts or once its timeout
 * passes (FACTORY_READ_TIMEOUT_MS unless the caller names another), whichever
 * comes first, and the bound covers reading the body too.
 */
import { FACTORY_SIGNED_IN_ACCOUNT_REQUIRED } from '../../../shared/factory-contract';
import { authFetch, BASE } from '../api';
import { readRefusalObject } from '../lib/httpRefusal';

export const FACTORY_READ_TIMEOUT_MS = 10_000;

/* The URL of a sidecar route that factory-contract.ts names by its full
   path, such as `/api/v1/factory/library/tray/notes`. A relative API base,
   as a same-origin development proxy uses, resolves against the window. */
export function factoryRouteUrl(path: string): URL {
  return new URL(path, new URL(BASE, window.location.href));
}

/* A status other than 200 or 404. A refused read carries its status and
   its body's string detail, such as `signed_in_account_required`, or null
   when the body names none. */
export class FactoryReadFailed extends Error {
  constructor(message: string, readonly status: number | null = null, readonly detail: string | null = null, readonly headers: Headers | null = null) {
    super(message);
  }
}

/* The sidecar's refusal while no account is signed in: a 401 whose detail
   is `signed_in_account_required`. Only signing in changes its answer. */
export function isSignedOutRefusal(error: unknown): boolean {
  return error instanceof FactoryReadFailed && error.status === 401 && error.detail === FACTORY_SIGNED_IN_ACCOUNT_REQUIRED;
}

/* A refused answer's string detail, or null for a body that names none or
   can't be read. */
async function refusalDetail(response: Response): Promise<string | null> {
  try {
    const detail = readRefusalObject(await response.text())?.detail;
    return typeof detail === 'string' ? detail : null;
  } catch {
    return null;
  }
}

/* `body` for a 200, with what the read made of it (its parsed JSON unless
   the caller reads it another way); `missing` for a 404, where the sidecar
   has no such route. */
export type FactoryRead<T = unknown> = { kind: 'body'; body: T } | { kind: 'missing' };

export interface FactoryReadOptions<T> {
  /* How long the whole read may take, the body included. */
  timeoutMs?: number;
  /* Reads a 200's body. The default parses it as JSON. */
  read?: (response: Response) => Promise<T>;
}

/**
 * GET `path` (relative to BASE). Any other status throws FactoryReadFailed
 * with the refusal's detail; a network failure, a 200 body that `read`
 * refuses (one that isn't JSON, by default) or an abort rejects as fetch does.
 */
export async function readFactoryRoute<T = unknown>(
  path: string,
  signal: AbortSignal,
  { timeoutMs = FACTORY_READ_TIMEOUT_MS, read = (response) => response.json() as Promise<T> }: FactoryReadOptions<T> = {},
): Promise<FactoryRead<T>> {
  const request = new AbortController();
  const abort = () => request.abort();
  signal.addEventListener('abort', abort, { once: true });
  /* A signal that aborted before this call never fires its event. */
  if (signal.aborted) abort();
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await authFetch(BASE + path, { signal: request.signal });
    if (response.status === 404) return { kind: 'missing' };
    if (response.status !== 200) {
      throw new FactoryReadFailed(String(response.status), response.status, await refusalDetail(response), response.headers);
    }
    return { kind: 'body', body: await read(response) };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
