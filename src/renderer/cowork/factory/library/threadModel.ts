import {
  passageWriterPath, TRAY_NOTE_MAX_CHARS, TRAY_REASONS, type PassageWriter, type TrayAnchor, type TrayReason, type TrayRecipientKind, type TraySendRow,
} from '../../../../shared/factory-contract';
import { libraryThreadsPath } from '../../../../shared/library-threads';
import { authFetch } from '../../api';
import { factoryRouteUrl } from '../factoryRead';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import { codePointsAfter, type Anchor } from './anchorResolver';
import { anchorOf } from './trayRequests';
import { LibraryHttpError } from './pages';

export const THREAD_CHANGED = 'cowork:library-thread-changed';

export interface LibraryThread {
  thread_id: string;
  page_id: string;
  anchor: Anchor;
  matched_version?: number;
  matched_line?: number;
  state: 'open' | 'orphaned' | 'resolved';
  revision: number;
  to: TrayRecipientKind;
  entries: { author: string; text: string; created_at: string; send_id: string | null }[];
  send_ids: string[];
  returned?: { send_id: string; request_id: string | null; reason: TrayReason; agent_name: string }[];
  resolve_wait: 'sending' | 'queued' | null;
}
export type ThreadChange = 'resolve' | 'reopen' | 'reanchor' | 'orphan';

export type ThreadWriteResult = 'accepted' | 'rejected' | 'unknown';
/* A reply to a coordinator that isn't running sent nothing: its start
   didn't go (`not_started`), the started coordinator didn't show in time
   (`starting`), or a Replace card past its offer holds sends to it
   (`replacing`). `page_clash`, `page_newer` and `page_unsaved`: an open edit
   of the page kept the reply back, since its words aren't in a stored
   version. */
export type ReplyResult = ThreadWriteResult | 'page_clash' | 'page_newer' | 'page_unsaved' | 'returned' | 'not_started' | 'starting' | 'replacing';

export function limitThreadText(value: string): string {
  return value.slice(0, codePointsAfter(value, 0, TRAY_NOTE_MAX_CHARS));
}

export interface ReaderThreads {
  rows: readonly LibraryThread[];
  writerName: string | null;
  coordinatorName: string | null;
  /* The project's coordinator isn't running: a reply to it starts it first. */
  coordinatorOff: boolean;
  /* The coordinator's Replace card is past its offer: a reply to it waits
     until the user finishes the card on the coordinator's page. */
  coordinatorReplacing: boolean;
  /* A send from this page is starting the coordinator. */
  startingCoordinator: boolean;
  create(anchor: Anchor, text: string, requestId: string): Promise<ThreadWriteResult>;
  change(thread: LibraryThread, action: ThreadChange, version: number, anchor?: Anchor): Promise<boolean>;
  move(thread: LibraryThread, version: number, line: number): Promise<boolean>;
  reply(thread: LibraryThread, to: TrayRecipientKind, text: string, version: number, line: number, requestId: string, explicit: boolean): Promise<ReplyResult>;
  canTransfer?(send: TraySendRow): boolean;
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
  const matchedVersion = row.matched_version ?? anchor.version;
  const matchedLine = row.matched_line ?? anchor.block_line;
  if (typeof matchedVersion !== 'number' || !Number.isSafeInteger(matchedVersion) || matchedVersion < 1 ||
    typeof matchedLine !== 'number' || !Number.isSafeInteger(matchedLine) || matchedLine < 1) throw new MalformedBody();
  return {
    matched_version: matchedVersion, matched_line: matchedLine,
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

export function parsePassageWriter(value: unknown): PassageWriter {
  const { session_id } = record(value);
  return { session_id: session_id === null ? null : text(session_id) };
}

/* The agent that wrote the anchored words, or null when no single agent did. */
export async function readPassageWriter(anchor: TrayAnchor, signal: AbortSignal): Promise<string | null> {
  const response = await authFetch(factoryRouteUrl(passageWriterPath(anchor.page_id)).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(anchor), signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new LibraryHttpError(response.status);
  return parsePassageWriter(await response.json()).session_id;
}

export async function writeThread(pageId: string, threadId: string | undefined, body: object): Promise<void> {
  const response = await authFetch(factoryRouteUrl(libraryThreadsPath(pageId, threadId)).href, {
    method: threadId === undefined ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new LibraryHttpError(response.status);
  parseThread(await response.json(), pageId);
}
