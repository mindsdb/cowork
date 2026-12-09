/*
 * Adding source material to the Library as a page of kind `source`. A
 * Markdown or text file becomes a page whose body is the file's exact text.
 * Any other file is kept as a project file, and its page links to it. Pasted
 * text becomes a quoted page, which the sidecar builds.
 */
import { authFetch } from '../../api';
import { parseRefusalBody } from '../../lib/httpRefusal';
import { FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH, FACTORY_LIBRARY_ATTACHMENT_PATH, FACTORY_LIBRARY_PAGES_PATH, LIBRARY_MAX_BODY_BYTES } from '../../../../shared/factory-contract';
import { FactoryReadFailed, factoryRouteUrl, readFactoryRoute } from '../factoryRead';
import { MalformedBody, record, text } from '../health/parseHelpers';
import { FACTORY_STATE_PATH } from '../health/snapshot';
import type { WorkItem } from '../workItems';


export type SourceInput =
  | { type: 'text'; markdown: string }
  | { type: 'thread'; text: string }
  | { type: 'attachment'; file: File };

export interface CreateSourcePageBody {
  project_id: string;
  title: string;
  work_item_id: string | null;
  source: SourceInput;
}

/* `too_large` is the route's 413, with the body's UTF-8 size and the limit in
   bytes. Every other refusal keeps its status and the body's detail, such as
   `window_proof_required` or `project_file_not_found`. */
export type CreateRefusal =
  | { kind: 'too_large'; size: number; limit: number }
  | { kind: 'refused'; status: number; detail: string | null };

export class LibraryCreateError extends Error {
  constructor(readonly refusal: CreateRefusal) {
    super(refusal.kind === 'too_large'
      ? `Library page is ${refusal.size} bytes, over ${refusal.limit}`
      : `Library page create returned HTTP ${refusal.status}${refusal.detail ? `: ${refusal.detail}` : ''}`);
    this.name = 'LibraryCreateError';
  }
}

interface TooLargeDetail {
  error: 'too_large';
  size: number;
  limit: number;
}

function isTooLarge(value: unknown): value is TooLargeDetail {
  if (!value || typeof value !== 'object') return false;
  const { error, size, limit } = value as Record<string, unknown>;
  return error === 'too_large' && Number.isSafeInteger(size) && Number.isSafeInteger(limit);
}

function createRefusal(status: number, bodyText: string): CreateRefusal {
  const { body, message } = parseRefusalBody(bodyText);
  if (status === 413 && body && typeof body === 'object' && 'detail' in body && isTooLarge(body.detail)) {
    return { kind: 'too_large', size: body.detail.size, limit: body.detail.limit };
  }
  return { kind: 'refused', status, detail: message || null };
}

// A retry after a lost reply must use the same request ID, including after the
// dialog reopens or the document reloads. Only a digest and UUID are stored in
// the window. The sidecar verifies the actual uploaded bytes on a replay.
async function receiptKey({ project_id, title, work_item_id, source }: CreateSourcePageBody): Promise<string> {
  const identity = source.type === 'attachment'
    ? [source.type, source.file.name, source.file.size, source.file.lastModified]
    : source;
  const bytes = new TextEncoder().encode(JSON.stringify([project_id, title, work_item_id, identity]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'factory.library.create.' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** A confirmed collision can still be this window's unacknowledged save. */
export async function isPendingSourcePage(input: CreateSourcePageBody): Promise<boolean> {
  return sessionStorage.getItem(await receiptKey(input)) !== null;
}

export async function attachmentNameAvailable(projectId: string, name: string, signal: AbortSignal): Promise<boolean> {
  const url = factoryRouteUrl(FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH);
  url.search = new URLSearchParams({ project_id: projectId, name }).toString();
  const response = await authFetch(url.href, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  if (!response.ok) throw new FactoryReadFailed('attachment availability');
  const body = record(await response.json());
  if (typeof body.available !== 'boolean') throw new MalformedBody();
  return body.available;
}

/** Create the attachment and its page together, or send a text or thread page.
 * A confirmed success releases the request ID so a fresh Add creates a new page. */
export async function createLibrarySourcePage(input: CreateSourcePageBody, callerSignal: AbortSignal): Promise<void> {
  const { source, project_id, title, work_item_id } = input;
  const key = await receiptKey(input);
  callerSignal.throwIfAborted();
  const requestId = sessionStorage.getItem(key) ?? crypto.randomUUID();
  sessionStorage.setItem(key, requestId);
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(60_000)]);
  let path = FACTORY_LIBRARY_PAGES_PATH;
  let request: RequestInit;
  if (source.type === 'attachment') {
    path = FACTORY_LIBRARY_ATTACHMENT_PATH;
    const form = new FormData();
    form.append('file', source.file, source.file.name);
    form.append('project_id', project_id);
    form.append('title', title);
    form.append('request_id', requestId);
    if (work_item_id !== null) form.append('work_item_id', work_item_id);
    request = { body: form };
  } else {
    request = {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id, title, work_item_id, source, request_id: requestId }),
    };
  }
  const response = await authFetch(factoryRouteUrl(path).href, { ...request, method: 'POST', signal });
  if (response.ok) {
    sessionStorage.removeItem(key);
    return;
  }
  const refusal = createRefusal(response.status, await response.text());
  // A client refusal has a definite outcome. Repeatable server failures and
  // ambiguous connection failures keep the ID for the next attempt.
  if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
    sessionStorage.removeItem(key);
  }
  throw new LibraryCreateError(refusal);
}

/* What a chosen file becomes. `too_large` is a text file over
   LIBRARY_MAX_BODY_BYTES, which no page can hold. */
export type FileIntake =
  | { kind: 'text'; markdown: string }
  | { kind: 'too_large'; size: number }
  | { kind: 'project_file'; pdf: boolean };

const TEXT_FILE = /\.(md|markdown|txt)$/i;
const PDF_FILE = /\.pdf$/i;

/**
 * A recognized Markdown/plain-text suffix or MIME type with UTF-8 bytes is decoded with
 * its byte order mark kept, so the page body matches the file byte for byte.
 * A text file over the limit is refused before it is read. Any other file,
 * including a .txt that isn't UTF-8, is kept as a project file. A file that
 * can't be read rejects.
 */
export async function readSourceFile(file: File): Promise<FileIntake> {
  const mime = file.type.split(';', 1)[0].trim().toLowerCase();
  if (!TEXT_FILE.test(file.name) && mime !== 'text/plain' && mime !== 'text/markdown') {
    return { kind: 'project_file', pdf: PDF_FILE.test(file.name) || mime === 'application/pdf' };
  }
  if (file.size > LIBRARY_MAX_BODY_BYTES) return { kind: 'too_large', size: file.size };
  const bytes = await file.arrayBuffer();
  try {
    return { kind: 'text', markdown: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch (error) {
    if (error instanceof TypeError) return { kind: 'project_file', pdf: false };
    throw error;
  }
}

/** The file's name without its extension: `set-cookie-notes.md` is `set-cookie-notes`. */
export function defaultTitle(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/* A work item a page can belong to. `number` is null on a snapshot row that
   has none. */
export type WorkItemChoice = Pick<WorkItem, 'id' | 'title' | 'project_id'> & { number: number | null };

function workItemChoice(value: unknown): WorkItemChoice {
  const row = record(value);
  return {
    id: text(row.id),
    title: typeof row.title === 'string' ? row.title : '',
    project_id: text(row.project_id),
    number: typeof row.number === 'number' && Number.isSafeInteger(row.number) ? row.number : null,
  };
}

/** The snapshot's work items. A snapshot with no `work_items` part has none;
 * a part that doesn't match the contract throws. */
export function parseWorkItemChoices(body: unknown): WorkItemChoice[] {
  const items = record(body).work_items;
  if (items === undefined) return [];
  if (!Array.isArray(items)) throw new MalformedBody();
  return items.map(workItemChoice);
}

/** The project's work items from GET /factory/state. */
export async function readProjectWorkItems(projectId: string, signal: AbortSignal): Promise<WorkItemChoice[]> {
  const state = await readFactoryRoute(FACTORY_STATE_PATH, signal);
  if (state.kind !== 'body') throw new FactoryReadFailed('state route missing');
  return parseWorkItemChoices(state.body).filter(item => item.project_id === projectId);
}

/** Megabytes with at most one decimal, in the given locale: 3,400,000 bytes
 * over 1,000,000 is "3.4". */
export function formatMegabytes(bytes: number, bytesPerMegabyte: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / bytesPerMegabyte);
}
