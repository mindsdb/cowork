/*
 * Settings' calls to the sidecar's standards and memory-folder routes
 * (cowork-server's cowork/factory/standards_routes.py). Reads go through
 * readFactoryRoute's bound. Each write is a main-window fetch, so desktop
 * main adds the window proof and the signed-in assertion the sidecar's
 * start_owner checks (server-token-listener.ts).
 */
import { authFetch, BASE } from '../../api';
import {
  FACTORY_MEMORY_FOLDER_PATH, FACTORY_STANDARDS_PATH, MEMORY_FOLDER_REFUSALS, STANDARD_KINDS, STANDARD_SOURCES,
  STANDARDS_FOLDER_UNUSABLE, factoryStandardPath,
  type MemoryFolderRefusal, type MemoryFolders, type MemoryFolderWrite, type Standard, type StandardKind,
  type StandardTooLargeDetail, type StandardWrite,
} from '../../../../shared/factory-contract';
import { underBase } from '../contractRoute';
import { FACTORY_READ_TIMEOUT_MS, readFactoryRoute } from '../factoryRead';
import { MalformedBody, oneOf, record } from '../health/parseHelpers';

export type { MemoryFolders, MemoryFolderWrite, Standard, StandardKind, StandardWrite };

/* The sidecar refused a request. `detail` is its body's string detail, such
   as `invalid_argument`, `project_not_found`, `memory_publication_pending`,
   `memory_publication_failed`, `standards_folder_unusable` or
   `window_proof_required`, or null when the body names none. A read the
   sidecar has no route for refuses with 404. */
export class StandardsRequestRefused extends Error {
  constructor(readonly status: number, readonly detail: string | null) {
    super(String(status));
  }
}

/* A save's outcome: the standard as agents now get it, or the 413 that
   refuses text over the sidecar's bound, with the text's UTF-8 bytes and the
   bound. */
export type StandardSaveResult =
  | { readonly kind: 'saved'; readonly standard: Standard }
  | { readonly kind: 'too_large'; readonly bytes: number; readonly limit: number };

/* Python's str.isspace() characters, which the sidecar's strip() drops
   before an agent loads a standard (launch_standards in cowork-server's
   cowork/factory/standards.py). JavaScript's trim() differs: it drops U+FEFF
   and keeps U+001C to U+001F and U+0085. */
const SIDECAR_WHITESPACE: ReadonlySet<string> = new Set(
  '\t\n\v\f\r\x1c\x1d\x1e\x1f \x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a'
  + '\u2028\u2029\u202f\u205f\u3000',
);

/* Whether agents load anything from this text: it holds more than the
   whitespace the sidecar strips. */
export function holdsText(text: string): boolean {
  for (const char of text) {
    if (!SIDECAR_WHITESPACE.has(char)) return true;
  }
  return false;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/* One standard. A source names an imported file only for an imported
   version, and a standard has a source exactly when it has a version. */
function standard(value: unknown): Standard {
  const body = record(value);
  const {
    text, bytes, source_name: sourceName, version, updated_at: updatedAt, over_cap_on_disk: overCap,
    unreadable_on_disk: unreadable,
  } = body;
  if (typeof text !== 'string' || !isCount(bytes) || !nullableString(sourceName) || !nullableString(updatedAt)) throw new MalformedBody();
  if ((version !== null && !(isCount(version) && version > 0)) || typeof overCap !== 'boolean' || typeof unreadable !== 'boolean') {
    throw new MalformedBody();
  }
  const source = body.source === null ? null : oneOf(STANDARD_SOURCES, body.source);
  if ((source === null) !== (version === null) || (source === 'imported') !== (sourceName !== null)) throw new MalformedBody();
  return {
    kind: oneOf(STANDARD_KINDS, body.kind), text, bytes, source, source_name: sourceName, version, updated_at: updatedAt,
    over_cap_on_disk: overCap, unreadable_on_disk: unreadable,
  };
}

function memoryFolders(value: unknown): MemoryFolders {
  const body = record(value);
  if (!nullableString(body.default) || !nullableString(body.project) || !nullableString(body.effective)) throw new MalformedBody();
  return { default: body.default, project: body.project, effective: body.effective };
}

/* The 413's typed detail, or null when the body isn't the sidecar's too_large. */
function tooLargeDetail(body: unknown): StandardTooLargeDetail | null {
  if (!body || typeof body !== 'object' || !('detail' in body)) return null;
  const detail = body.detail;
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const { error, bytes, limit } = detail as Record<string, unknown>;
  return error === 'too_large' && isCount(bytes) && isCount(limit) ? { error, bytes, limit } : null;
}

function stringDetail(body: unknown): string | null {
  return body && typeof body === 'object' && 'detail' in body && typeof body.detail === 'string' ? body.detail : null;
}

/* Why the sidecar refused a memory folder, when it named one of its 422
   refusals; null for any other failure. */
export function memoryFolderRefusal(error: unknown): MemoryFolderRefusal | null {
  if (!(error instanceof StandardsRequestRefused) || error.status !== 422) return null;
  const { detail } = error;
  return MEMORY_FOLDER_REFUSALS.find(code => code === detail) ?? null;
}

/* Whether a save failed because Cowork's standards folder is a link or not a
   folder, which only the user can fix. */
export function standardsFolderUnusable(error: unknown): boolean {
  return error instanceof StandardsRequestRefused && error.status === 409 && error.detail === STANDARDS_FOLDER_UNUSABLE;
}

async function jsonOrNull(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

const STANDARDS_ROUTE = underBase(FACTORY_STANDARDS_PATH);
const MEMORY_FOLDER_ROUTE = underBase(FACTORY_MEMORY_FOLDER_PATH);

/* The memory-folder route, for one project's folder or with none the default. */
function memoryFolderRoute(projectId: string | null): string {
  return projectId === null ? MEMORY_FOLDER_ROUTE : MEMORY_FOLDER_ROUTE + '?project_id=' + encodeURIComponent(projectId);
}

async function read(route: string, signal: AbortSignal): Promise<unknown> {
  const result = await readFactoryRoute(route, signal);
  if (result.kind === 'missing') throw new StandardsRequestRefused(404, null);
  return result.body;
}

/* One write to a route under BASE, bounded as a read is. The answer's JSON
   body, or for a refusal the body read as JSON, or null when it holds none. */
async function write(route: string, method: 'PUT' | 'DELETE', body?: StandardWrite | MemoryFolderWrite):
  Promise<{ ok: boolean; status: number; body: unknown }> {
  const response = await authFetch(BASE + route, {
    method,
    signal: AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS),
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  return { ok: response.ok, status: response.status, body: await jsonOrNull(response) };
}

function refused(answer: { status: number; body: unknown }): StandardsRequestRefused {
  return new StandardsRequestRefused(answer.status, stringDetail(answer.body));
}

/* The three standards, coding, writing and review, in that order. */
export async function listStandards(signal: AbortSignal): Promise<Standard[]> {
  const rows = await read(STANDARDS_ROUTE, signal);
  if (!Array.isArray(rows)) throw new MalformedBody();
  const standards = rows.map(standard);
  if (standards.map(row => row.kind).join() !== STANDARD_KINDS.join()) throw new MalformedBody();
  return standards;
}

export async function saveStandard(kind: StandardKind, change: StandardWrite): Promise<StandardSaveResult> {
  const answer = await write(underBase(factoryStandardPath(kind)), 'PUT', change);
  if (answer.status === 413) {
    const detail = tooLargeDetail(answer.body);
    if (detail) return { kind: 'too_large', bytes: detail.bytes, limit: detail.limit };
  }
  if (!answer.ok) throw refused(answer);
  return { kind: 'saved', standard: standard(answer.body) };
}

/* Clear saves a new, empty version, so the standard's history keeps what it held. */
export async function clearStandard(kind: StandardKind): Promise<Standard> {
  const answer = await write(underBase(factoryStandardPath(kind)), 'DELETE');
  if (!answer.ok) throw refused(answer);
  return standard(answer.body);
}

/* The user's default folder, and with a project its own and the one its
   launches take. */
export async function readMemoryFolders(projectId: string | null, signal: AbortSignal): Promise<MemoryFolders> {
  return memoryFolders(await read(memoryFolderRoute(projectId), signal));
}

/* Sets the project's own folder, or with no project the user's default. */
export async function setMemoryFolder(change: MemoryFolderWrite): Promise<MemoryFolders> {
  const answer = await write(MEMORY_FOLDER_ROUTE, 'PUT', change);
  if (!answer.ok) throw refused(answer);
  return memoryFolders(answer.body);
}

/* Clears the project's own folder, so it takes the default, or with no
   project the default itself. */
export async function clearMemoryFolder(projectId: string | null): Promise<MemoryFolders> {
  const answer = await write(memoryFolderRoute(projectId), 'DELETE');
  if (!answer.ok) throw refused(answer);
  return memoryFolders(answer.body);
}
