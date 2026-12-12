import { authFetch, BASE } from '../../api';
import {
  DEFAULT_PICK_FAMILIES, FACTORY_DEFAULT_PICKS_PATH, FACTORY_KIND_OF_WORK_PATH, WORK_KINDS,
  type DefaultFamily, type DefaultPickFields, type DefaultPickRow, type KindPickFields, type KindPickRow, type WorkKind,
} from '../../../../shared/factory-contract';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

export type { DefaultFamily, DefaultPickFields, DefaultPickRow, KindPickFields, KindPickRow };

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function pickFields(body: Record<string, unknown>): DefaultPickFields {
  if (typeof body.ultracode !== 'boolean') throw new MalformedBody();
  return { model: nullableText(body.model), effort: nullableText(body.effort), ultracode: body.ultracode };
}

function kindRow(value: unknown): KindPickRow {
  const body = record(value);
  return {
    ...pickFields(body),
    id: text(body.id), owner_user_id: text(body.owner_user_id), project_id: nullableText(body.project_id),
    work_kind: oneOf(WORK_KINDS, body.work_kind),
    harness: oneOf(['claude_code', 'codex_tab', 'codex_engine', 'anton'] as const, body.harness),
    launch_mode: body.launch_mode === null ? null : oneOf(['own_login', 'mindshub'] as const, body.launch_mode),
    mode: oneOf(['manual', 'auto'] as const, body.mode),
  };
}

function defaultRow(value: unknown): DefaultPickRow {
  const body = record(value);
  return { ...pickFields(body), harness: oneOf(DEFAULT_PICK_FAMILIES, body.harness) };
}

function url(path: string, projectId?: string | null): string {
  const target = new URL(path, new URL(BASE, window.location.href));
  if (projectId) target.searchParams.set('project_id', projectId);
  return target.href;
}

async function request(path: string, method: string, body?: DefaultPickFields, signal?: AbortSignal) {
  const response = await authFetch(path, {
    method, signal, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response;
}

export async function listKindPicks(projectId: string | null, signal?: AbortSignal): Promise<KindPickRow[]> {
  const response = await request(url(FACTORY_KIND_OF_WORK_PATH, projectId), 'GET', undefined, signal);
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new MalformedBody();
  return rows.map(kindRow);
}

export async function saveKindPick(kind: WorkKind, projectId: string | null, pick: KindPickFields): Promise<KindPickRow> {
  const response = await request(url(`${FACTORY_KIND_OF_WORK_PATH}/${kind}`, projectId), 'PUT', pick);
  return kindRow(await response.json());
}

export async function resetKindPick(kind: WorkKind, projectId: string | null): Promise<KindPickRow> {
  const response = await request(url(`${FACTORY_KIND_OF_WORK_PATH}/${kind}/reset`, projectId), 'POST');
  return kindRow(await response.json());
}

export async function removeKindPick(kind: WorkKind, projectId: string | null): Promise<void> {
  await request(url(`${FACTORY_KIND_OF_WORK_PATH}/${kind}`, projectId), 'DELETE');
}

export async function listDefaultPicks(signal?: AbortSignal): Promise<DefaultPickRow[]> {
  const response = await request(url(FACTORY_DEFAULT_PICKS_PATH), 'GET', undefined, signal);
  const rows: unknown = await response.json();
  if (!Array.isArray(rows)) throw new MalformedBody();
  return rows.map(defaultRow);
}

export async function saveDefaultPick(harness: DefaultFamily, pick: DefaultPickFields): Promise<DefaultPickRow> {
  const response = await request(url(`${FACTORY_DEFAULT_PICKS_PATH}/${harness}`), 'PUT', pick);
  return defaultRow(await response.json());
}

export async function removeDefaultPick(harness: DefaultFamily): Promise<void> {
  await request(url(`${FACTORY_DEFAULT_PICKS_PATH}/${harness}`), 'DELETE');
}

/** Count kinds whose project pick differs from the user's own row, including its starting mode. */
export function countKindOverrides(rows: readonly KindPickRow[], projectId: string): number {
  const own = new Map(rows.filter(row => row.project_id === null).map(row => [row.work_kind, row]));
  return rows.filter(row => {
    if (row.project_id !== projectId) return false;
    const inherited = own.get(row.work_kind);
    return !inherited || row.harness !== inherited.harness || row.launch_mode !== inherited.launch_mode
      || row.model !== inherited.model || row.effort !== inherited.effort
      || row.ultracode !== inherited.ultracode || row.mode !== inherited.mode;
  }).length;
}
