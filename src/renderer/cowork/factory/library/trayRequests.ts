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
  TRAY_WRITER_HARNESSES,
  trayNotePath,
  trayResolvePath,
  trayTakeBackPath,
  type TrayNote,
  type TrayNoteCreate,
  type TrayNoteList,
  type TrayReturned,
  type TraySendList,
  type TraySendRow,
  type TrayWriter,
} from '../../../../shared/factory-contract';
import { factoryRouteUrl } from '../factoryRead';
import { oneOf, record, text } from '../health/parseHelpers';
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
  return {
    session_id: text(row.session_id),
    agent_name: text(row.agent_name),
    harness: oneOf(TRAY_WRITER_HARNESSES, row.harness),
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
  };
}

/* The page's notes in the tray, oldest first, as the sidecar numbers them,
   with the page's writer and the reason its latest send came back, if it did.
   A body without `writer` or `returned` throws, so a sidecar that drifts from
   the contract shows a load error, never a page with no writer. */
export async function listTrayNotes(pageId: string, signal: AbortSignal): Promise<TrayNoteList> {
  const response = await authFetch(pageQuery(FACTORY_TRAY_NOTES_PATH, { page_id: pageId }), { signal: within(signal) });
  if (!response.ok) throw new LibraryHttpError(response.status);
  const body = record(await response.json());
  const notes = body.notes as TrayNote[];
  if (!Array.isArray(notes)) throw new Error('Invalid tray notes');
  return {
    notes: notes.filter(note => note.page_id === pageId),
    writer: writerOf(body.writer),
    returned: returnedOf(body.returned),
  };
}

/* Every send the Sent tab lists from the page: the open ones, the Resolved
   ones and the ones the user took back with Back to tray. The sidecar lists
   only the sends that may still change unless `open` is false. */
export async function listTraySends(pageId: string, signal: AbortSignal): Promise<TraySendRow[]> {
  const response = await authFetch(pageQuery(FACTORY_TRAY_SENDS_PATH, { page_id: pageId, open: 'false' }), { signal: within(signal) });
  if (!response.ok) throw new LibraryHttpError(response.status);
  const { sends }: TraySendList = await response.json();
  if (!Array.isArray(sends)) throw new Error('Invalid tray sends');
  return sends.filter(send => send.page_id === pageId);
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
