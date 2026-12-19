/*
 * A session's text sends after their typing, as Chat and the coordinator's
 * panel show them: the sidecar's send records list (SendRecordList), read
 * with the desktop's bearer, oldest first. The contract types the list's
 * rows (SendRecordRow) but parses none, so this file holds the parser: a
 * row the contract doesn't allow throws, so a sidecar that drifts from the
 * contract shows no record rather than one the box can't draw.
 */
import {
  FACTORY_SEND_RECORDS_PATH,
  SEND_BOXES,
  SEND_RECORD_ID_PATTERN,
  SEND_RECORD_REASONS,
  SEND_RECORD_STATES,
  type SendRecordRow,
} from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { factoryRouteUrl } from '../factoryRead';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import { LibraryHttpError } from '../library/pages';

const TIMEOUT_MS = 10_000;

function nullOr<T>(parse: (value: unknown) => T, value: unknown): T | null {
  return value === null ? null : parse(value);
}

/* A record's text, which may hold any words but the empty string. */
function words(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new MalformedBody();
  return value;
}

export function sendRecordOf(value: unknown): SendRecordRow {
  const row = record(value);
  const recordId = text(row.record_id);
  if (!SEND_RECORD_ID_PATTERN.test(recordId)) throw new MalformedBody();
  return {
    record_id: recordId,
    session_id: text(row.session_id),
    agent_name: text(row.agent_name),
    box: oneOf(SEND_BOXES, row.box),
    state: oneOf(SEND_RECORD_STATES, row.state),
    reason: nullOr(reason => oneOf(SEND_RECORD_REASONS, reason), row.reason),
    text: nullOr(words, row.text),
    created_at: text(row.created_at),
    updated_at: text(row.updated_at),
    written_at: nullOr(text, row.written_at),
    taken_at: nullOr(text, row.taken_at),
    read_at: nullOr(text, row.read_at),
    answered_at: nullOr(text, row.answered_at),
    resolved_at: nullOr(text, row.resolved_at),
  };
}

/* The session's records after their typing (SEND_RECORD_AFTER_STATES),
   oldest first. */
export async function listSendRecords(sessionId: string, signal: AbortSignal): Promise<SendRecordRow[]> {
  const url = factoryRouteUrl(FACTORY_SEND_RECORDS_PATH);
  url.search = new URLSearchParams({ session_id: sessionId }).toString();
  const response = await authFetch(url.href, { signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) });
  if (!response.ok) throw new LibraryHttpError(response.status);
  const body = record(await response.json());
  if (!Array.isArray(body.records)) throw new MalformedBody();
  return body.records.map(sendRecordOf).filter(row => row.session_id === sessionId);
}
