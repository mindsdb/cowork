import { authFetch, BASE } from '../../api';

/*
 * The user's branch prefix, from the sidecar's user settings through the
 * Factory route (cowork-server's branch prefix route). null: never filled,
 * which the first read fills once from the GitHub connection's login when it
 * can. "": the user cleared it, and Cowork never fills it again.
 */
/* Read at request time, as the other Factory requests do. */
const path = () => BASE + '/factory/branch-prefix';

/* absent: a sidecar that predates the route answered 404. */
export type BranchPrefixRead =
  | { readonly kind: 'prefix'; readonly prefix: string | null }
  | { readonly kind: 'absent' };

export type BranchPrefixSave =
  | { readonly ok: true; readonly prefix: string }
  | { readonly ok: false; readonly error: 'invalid_branch_prefix' | 'failed' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* Throws on any answer but the prefix or a 404. */
export async function readBranchPrefix(signal?: AbortSignal): Promise<BranchPrefixRead> {
  const response = await authFetch(path(), { signal });
  if (response.status === 404) return { kind: 'absent' };
  if (!response.ok) throw new Error(String(response.status));
  const body: unknown = await response.json();
  if (!isRecord(body) || (body.branch_prefix !== null && typeof body.branch_prefix !== 'string')) throw new Error('unreadable');
  return { kind: 'prefix', prefix: body.branch_prefix };
}

/* The window's proof rides on the request, as on every Factory write from the
   main window (server-token-listener.ts in desktop main adds it). */
export async function saveBranchPrefix(prefix: string): Promise<BranchPrefixSave> {
  let response: Response;
  try {
    response = await authFetch(path(), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch_prefix: prefix }),
    });
  } catch {
    return { ok: false, error: 'failed' };
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.status === 422 && isRecord(body) && body.error === 'invalid_branch_prefix') return { ok: false, error: 'invalid_branch_prefix' };
  if (!response.ok || !isRecord(body) || typeof body.branch_prefix !== 'string') return { ok: false, error: 'failed' };
  return { ok: true, prefix: body.branch_prefix };
}
