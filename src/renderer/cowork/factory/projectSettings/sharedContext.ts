import { authFetch, BASE } from '../../api';
import { FACTORY_PROJECT_SHARED_CONTEXT_PATH, type ProjectSharedContext } from '../../../../shared/factory-contract';
import { MalformedBody, record, text } from '../health/parseHelpers';

/* A Project's Shared context setting, read and saved through the sidecar's
   shared-context route, with each answer checked against the contract in
   src/shared/factory-contract.ts rather than trusted. Desktop main adds the
   window proof and the signed-in assertion that the PATCH needs. */

function routeUrl(projectId: string): string {
  const path = FACTORY_PROJECT_SHARED_CONTEXT_PATH.replace('{project_id}', encodeURIComponent(projectId));
  return new URL(path, new URL(BASE, window.location.href)).href;
}

export function parseSharedContext(body: unknown): ProjectSharedContext {
  const fields = record(body);
  if (typeof fields.enabled !== 'boolean') throw new MalformedBody();
  return { project_id: text(fields.project_id), enabled: fields.enabled };
}

/* Why a read or a save failed, for the row's one line. `gone` is the route's
   404 for a Project that no longer exists. `access` is a 401 or 403, which a
   window that isn't the signed-in Cowork window gets. `failed` is everything
   else: another status, a body the contract doesn't name, a network failure. */
export type SharedContextFailure = 'gone' | 'access' | 'failed';

/* A failed call, with the failure the row shows. */
export class SharedContextError extends Error {
  constructor(readonly failure: SharedContextFailure) {
    super(failure);
  }
}

async function failureOf(response: Response): Promise<SharedContextFailure> {
  if (response.status === 401 || response.status === 403) return 'access';
  if (response.status !== 404) return 'failed';
  try {
    return record(await response.json()).detail === 'project_not_found' ? 'gone' : 'failed';
  } catch {
    return 'failed';
  }
}

async function call(projectId: string, init: RequestInit): Promise<ProjectSharedContext> {
  let response: Response;
  try {
    response = await authFetch(routeUrl(projectId), init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new SharedContextError('failed');
  }
  if (!response.ok) throw new SharedContextError(await failureOf(response));
  try {
    return parseSharedContext(await response.json());
  } catch {
    throw new SharedContextError('failed');
  }
}

export function readSharedContext({ projectId, signal }: { projectId: string; signal: AbortSignal }): Promise<ProjectSharedContext> {
  return call(projectId, { method: 'GET', signal });
}

export function saveSharedContext({ projectId, enabled }: { projectId: string; enabled: boolean }): Promise<ProjectSharedContext> {
  return call(projectId, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
  });
}

export function sharedContextFailure(error: unknown): SharedContextFailure {
  return error instanceof SharedContextError ? error.failure : 'failed';
}
