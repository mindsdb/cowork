import { TRAY_REASONS, type TrayReason, type TrayRecipientKind } from '../../../../shared/factory-contract';
import { libraryThreadsPath } from '../../../../shared/library-threads';
import { authFetch } from '../../api';
import { factoryRouteUrl } from '../factoryRead';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import type { Anchor } from './anchorResolver';
import { anchorOf } from './trayRequests';
import { LibraryHttpError } from './pages';

export interface LibraryThread {
  thread_id: string;
  page_id: string;
  anchor: Anchor;
  state: 'open' | 'orphaned' | 'resolved';
  revision: number;
  to: TrayRecipientKind;
  entries: { author: string; text: string; created_at: string; send_id: string | null }[];
  send_ids: string[];
  returned?: { send_id: string; request_id: string | null; reason: TrayReason; agent_name: string }[];
  resolve_wait: 'sending' | 'queued' | null;
}
export type ThreadChange = 'resolve' | 'reopen' | 'reanchor' | 'orphan';

export interface ReaderThreads {
  rows: readonly LibraryThread[];
  writerName: string | null;
  coordinatorName: string | null;
  create(anchor: Anchor, text: string, requestId: string): Promise<boolean>;
  change(thread: LibraryThread, action: ThreadChange, version: number, anchor?: Anchor): Promise<boolean>;
  reply(thread: LibraryThread, to: TrayRecipientKind, text: string, version: number, line: number, requestId: string): Promise<boolean>;
  transfer(sendId: string): Promise<boolean>;
  reopenWriter(sendId: string): Promise<boolean>;
}

export function parseThread(value: unknown, pageId: string): LibraryThread {
  const row = record(value);
  const anchor = anchorOf(row.anchor);
  if (row.page_id !== pageId || anchor.page_id !== pageId || !Number.isSafeInteger(row.revision) || typeof row.revision !== 'number'
    || row.revision < 1 || !Array.isArray(row.entries) || !Array.isArray(row.send_ids)) throw new MalformedBody();
  const returns = row.returned ?? [];
  if (!Array.isArray(returns)) throw new MalformedBody();
  return {
    returned: returns.map(value => {
      const entry = record(value);
      return { send_id: text(entry.send_id), request_id: entry.request_id === null ? null : text(entry.request_id),
        agent_name: text(entry.agent_name), reason: oneOf(TRAY_REASONS, entry.reason) };
    }),
    page_id: pageId, thread_id: text(row.thread_id), anchor, revision: row.revision,
    to: oneOf(['writer', 'coordinator'] as const, row.to),
    state: oneOf(['open', 'orphaned', 'resolved'] as const, row.state),
    resolve_wait: row.resolve_wait === null ? null : oneOf(['queued', 'sending'] as const, row.resolve_wait),
    send_ids: row.send_ids.map(id => text(id)),
    entries: row.entries.map(value => {
      const entry = record(value);
      return { author: text(entry.author), text: text(entry.text), created_at: text(entry.created_at),
        send_id: entry.send_id === null ? null : text(entry.send_id) };
    }),
  };
}

export async function listThreads(pageId: string, signal: AbortSignal): Promise<LibraryThread[]> {
  const response = await authFetch(factoryRouteUrl(libraryThreadsPath(pageId)).href,
    { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  if (!response.ok) throw new LibraryHttpError(response.status);
  const body: unknown = await response.json();
  if (!Array.isArray(body)) throw new MalformedBody();
  return body.map(row => parseThread(row, pageId));
}

export async function writeThread(pageId: string, threadId: string | undefined, body: object, signal: AbortSignal): Promise<void> {
  const response = await authFetch(factoryRouteUrl(libraryThreadsPath(pageId, threadId)).href, {
    method: threadId === undefined ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new LibraryHttpError(response.status);
  parseThread(await response.json(), pageId);
}
