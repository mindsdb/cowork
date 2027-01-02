/*
 * The window's tray routes: a page's notes and sends, a new note, Remove,
 * Resolve and Back to tray. Desktop main adds the window's proof to each
 * write, and the sidecar finds the user and the Cowork project from the
 * page. A send itself goes through desktop main (platform/host's
 * factoryTray), never from here.
 */
import { authFetch } from '../../api';
import {
  FACTORY_TRAY_NOTES_PATH,
  FACTORY_TRAY_SENDS_PATH,
  TRAY_REASONS,
  TRAY_REOPEN_GOS,
  TRAY_REOPEN_OFFS,
  SESSION_STATES,
  FACTORY_TRAY_PREVIEW_PATH,
  TRAY_SEND_STATES,
  TRAY_WRITER_HARNESSES,
  trayNotePath,
  trayResolvePath,
  trayTakeBackPath,
  type TrayAnchor,
  type TrayNote,
  type TrayNoteCreate,
  type TrayNoteList,
  type TrayReopen,
  type TrayReturned,
  type TraySendRow,
  type TraySendRowNote,
  type TraySentPassage,
  type TrayWriter,
} from '../../../../shared/factory-contract';
import { factoryRouteUrl } from '../factoryRead';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import { count } from '../inbox/inboxModel';
import { LibraryHttpError } from './pages';

const TIMEOUT_MS = 10_000;

function within(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
}

function pageQuery(path: string, query: Record<string, string>): string {
  const url = factoryRouteUrl(path);
  url.search = new URLSearchParams(query).toString();
  return url.href;
}

function writerOf(value: unknown): TrayWriter | null {
  if (value === null) return null;
  const row = record(value);
  if (row.closed_item_reopen !== undefined && typeof row.closed_item_reopen !== 'boolean') throw new MalformedBody();
  return {
    closed_item_reopen: row.closed_item_reopen ?? false,
    session_id: text(row.session_id),
    agent_name: text(row.agent_name),
    harness: oneOf(TRAY_WRITER_HARNESSES, row.harness),
    ...(row.state !== undefined && { state: nullOr(value => oneOf(SESSION_STATES, value), row.state) }),
  };
}

/* Any string, the empty one included, as a quote's context can be. */
function anyText(value: unknown): string {
  if (typeof value !== 'string') throw new MalformedBody();
  return value;
}

function nullOr<T>(parse: (value: unknown) => T, value: unknown): T | null {
  return value === null ? null : parse(value);
}

/* A note's anchor. `block_id` is always null, so the parsed anchor leaves
   it out. */
export function anchorOf(value: unknown): TrayAnchor {
  const row = record(value);
  if (row.block_id !== undefined && row.block_id !== null) throw new MalformedBody();
  return {
    page_id: text(row.page_id),
    version: count(row.version),
    block_line: count(row.block_line),
    quote: anyText(row.quote),
    end_quote: nullOr(anyText, row.end_quote),
    prefix: anyText(row.prefix),
    suffix: anyText(row.suffix),
  };
}

function noteOf(value: unknown): TrayNote {
  const row = record(value);
  return {
    note_id: text(row.note_id),
    page_id: text(row.page_id),
    project_id: text(row.project_id),
    anchor: anchorOf(row.anchor),
    note: nullOr(anyText, row.note),
    created_at: text(row.created_at),
  };
}

/* One note of a send: a queued send's note, which the sidecar lists only
   while the send is `queued`, or a note any send carried. */
function sendNoteOf(value: unknown): TraySendRowNote {
  const row = record(value);
  return {
    note_id: text(row.note_id),
    anchor: anchorOf(row.anchor),
    note: nullOr(anyText, row.note),
    line: count(row.line),
  };
}

function sentPassage(value: unknown, pageId: string): TraySentPassage {
  const row = record(value);
  const anchor = anchorOf(row.anchor);
  const line = count(row.line);
  const version = count(row.resolved_version);
  const number = count(row.number);
  if (anchor.page_id !== pageId || !line || !version || !number) throw new MalformedBody();
  return { note_id: text(row.note_id), anchor, line, resolved_version: version, number };
}

/* A Proposed send's reopen: the go's ask, whether the go is open,
   recorded or used, why Reopen is off, if it is, and who holds the
   writer's branch while that keeps it off. */
function reopenOf(value: unknown): TrayReopen {
  const row = record(value);
  const openedSeq = count(row.opened_seq);
  if (!openedSeq) throw new MalformedBody();
  return {
    ask_id: text(row.ask_id), opened_seq: openedSeq, go: oneOf(TRAY_REOPEN_GOS, row.go),
    ...(row.off != null && { off: oneOf(TRAY_REOPEN_OFFS, row.off) }),
    ...(row.held_by != null && { held_by: text(row.held_by) }),
  };
}

function sendOf(value: unknown): TraySendRow {
  const row = record(value);
  if (typeof row.closed !== 'boolean' || !Array.isArray(row.notes) || !Array.isArray(row.sent_notes)
    || (row.passages !== undefined && !Array.isArray(row.passages))) throw new MalformedBody();
  /* The sidecar sets `reopen` and `reopen_message` only while the send is
     `proposed`. */
  if ((row.reopen != null || row.reopen_message != null) && row.state !== 'proposed') throw new MalformedBody();
  const pageId = text(row.page_id);
  return {
    send_id: text(row.send_id),
    ...(row.thread_id != null && { thread_id: text(row.thread_id) }),
    ...(row.harness != null && { harness: oneOf(TRAY_WRITER_HARNESSES, row.harness) }),
    to: row.to === undefined ? 'writer' : oneOf(['writer', 'coordinator'] as const, row.to),
    intent: row.intent === undefined ? 'discuss' : oneOf(['discuss', 'start_line'] as const, row.intent),
    page_id: pageId,
    passages: row.passages?.map(passage => sentPassage(passage, pageId)),
    project_id: text(row.project_id),
    session_id: text(row.session_id),
    agent_name: text(row.agent_name),
    state: oneOf(TRAY_SEND_STATES, row.state),
    reason: nullOr(reason => oneOf(TRAY_REASONS, reason), row.reason),
    note_count: count(row.note_count),
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
    read_at: nullOr(text, row.read_at),
    answered_at: nullOr(text, row.answered_at),
    resolved_at: nullOr(text, row.resolved_at),
    reply: nullOr(anyText, row.reply),
    answered_version: nullOr(count, row.answered_version),
    closed: row.closed,
    notes: row.notes.map(sendNoteOf),
    work_item_id: nullOr(text, row.work_item_id),
    sent_notes: row.sent_notes.map(sendNoteOf),
    sent_message: nullOr(text, row.sent_message),
    ...(row.reopen != null && { reopen: reopenOf(row.reopen) }),
    ...(row.reopen_message != null && { reopen_message: anyText(row.reopen_message) }),
  };
}

function returnedOf(value: unknown): TrayReturned | null {
  if (value === null) return null;
  const row = record(value);
  return {
    send_id: text(row.send_id),
    agent_name: text(row.agent_name),
    reason: oneOf(TRAY_REASONS, row.reason),
    returned_at: text(row.returned_at),
    note_count: count(row.note_count),
  };
}

/* The page's notes in the tray, oldest first, as the sidecar numbers them,
   with the page's writer and the reason its latest send came back, if it did.
   A body without `writer` or `returned`, or with a row the contract doesn't
   allow, throws, so a sidecar that drifts from the contract shows a load
   error, never a page with no writer or a row the tray can't draw. */
export async function listTrayNotes(pageId: string, signal: AbortSignal): Promise<TrayNoteList> {
  const response = await authFetch(pageQuery(FACTORY_TRAY_NOTES_PATH, { page_id: pageId }), { signal: within(signal) });
  if (!response.ok) throw new LibraryHttpError(response.status);
  const body = record(await response.json());
  if (!Array.isArray(body.notes)) throw new Error('Invalid tray notes');
  return {
    notes: body.notes.map(noteOf).filter(note => note.page_id === pageId),
    writer: writerOf(body.writer),
    coordinator: body.coordinator == null ? null : writerOf(body.coordinator),
    returned: returnedOf(body.returned),
  };
}

/* The sends route's queries: one page's or one work item's sends, open or
   closed, or the open sends of every page, which the sidecar answers only
   with `open` true. The sidecar lists only the sends that may still change
   unless `open` is false. */
type TraySendsQuery =
  | { page_id: string; open: 'false' }
  | { work_item_id: string; open: 'false' }
  | { open: 'true' };

/* The sends route's rows for one query. A row the contract doesn't allow
   throws, as in listTrayNotes. */
async function listSends(query: TraySendsQuery, signal: AbortSignal): Promise<TraySendRow[]> {
  const response = await authFetch(pageQuery(FACTORY_TRAY_SENDS_PATH, query), { signal: within(signal) });
  if (!response.ok) throw new LibraryHttpError(response.status);
  const body = record(await response.json());
  if (!Array.isArray(body.sends)) throw new Error('Invalid tray sends');
  return body.sends.map(sendOf);
}

/* Every send the Sent tab lists from the page: the open ones, the Resolved
   ones and the ones the user took back with Back to tray. */
export async function listTraySends(pageId: string, signal: AbortSignal): Promise<TraySendRow[]> {
  return (await listSends({ page_id: pageId, open: 'false' }, signal)).filter(send => send.page_id === pageId);
}

/* Every send made from a page on the work item, open or closed, for its
   Activity's comments. */
export async function listWorkItemSends(workItemId: string, signal: AbortSignal): Promise<TraySendRow[]> {
  return (await listSends({ work_item_id: workItemId, open: 'false' }, signal)).filter(send => send.work_item_id === workItemId);
}

/* Every open send the user owns (TRAY_OPEN_STATES), across pages, each with
   its page and its writer's session: the sends list with no `page_id`. */
export function listOpenTraySends(signal: AbortSignal): Promise<TraySendRow[]> {
  return listSends({ open: 'true' }, signal);
}

export async function createTrayNote(body: TrayNoteCreate, signal: AbortSignal): Promise<TrayNote> {
  const response = await authFetch(factoryRouteUrl(FACTORY_TRAY_NOTES_PATH).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: within(signal),
  });
  if (!response.ok) throw new LibraryHttpError(response.status);
  const note: TrayNote = await response.json();
  if (note.page_id !== body.page_id || typeof note.note_id !== 'string') throw new Error('Mismatched tray note');
  return note;
}

export async function removeTrayNote(noteId: string, signal: AbortSignal): Promise<void> {
  const response = await authFetch(factoryRouteUrl(trayNotePath(noteId)).href, { method: 'DELETE', signal: within(signal) });
  if (!response.ok && response.status !== 404) throw new LibraryHttpError(response.status);
}

export async function resolveTraySend(sendId: string, signal: AbortSignal): Promise<void> {
  const response = await authFetch(factoryRouteUrl(trayResolvePath(sendId)).href, { method: 'POST', signal: within(signal) });
  if (!response.ok) throw new LibraryHttpError(response.status);
}

/* Back to tray: the sidecar returns the send's notes to the tray with
   `taken_back_by_user` and closes the send for good. It refuses a send
   still `sending`, and one that is no longer open. */
export async function takeBackTraySend(sendId: string, signal: AbortSignal): Promise<void> {
  const response = await authFetch(factoryRouteUrl(trayTakeBackPath(sendId)).href, { method: 'POST', signal: within(signal) });
  if (!response.ok) throw new LibraryHttpError(response.status);
}

export class StaleTrayPreview extends Error {
  constructor(readonly noteIds: string[]) { super('Stale tray passages'); }
}

/** Measures the exact formatted message on the sidecar before offering Send. */
export async function previewTray(body: string, signal: AbortSignal): Promise<{ length: number; limit: number | null }> {
  const response = await authFetch(factoryRouteUrl(FACTORY_TRAY_PREVIEW_PATH).href, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: within(signal),
  });
  if (response.status === 422 && response.headers.get('X-Cowork-Reason') === 'stale_passage') {
    const stale = record(await response.json());
    if (Array.isArray(stale.notes) && stale.notes.length) throw new StaleTrayPreview(stale.notes.map(text));
  }
  if (!response.ok) throw new LibraryHttpError(response.status);
  const value = record(await response.json());
  return { length: count(value.length), limit: nullOr(count, value.limit) };
}
