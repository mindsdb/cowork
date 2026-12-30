/* What a refused request (a non-2xx answer) says about itself: the sentence to
   show, the code to branch on, and when to try again. */
import i18n from '../../lib/i18n';
import { ERROR_CODE_HEADER, ERROR_FOLDER_HEADER } from '../../../shared/factory-contract';

type RefusalBody = { message: string; code: string | null };
type RetryHint = { retry_after: number | null; retry_at: string | null };

const NO_HINT = Object.freeze({ retry_after: null, retry_at: null });

function firstText(...values: unknown[]) {
  return values.find((value): value is string => typeof value === 'string' && !!value.trim()) ?? '';
}

/**
 * The code on an error raised when a request relayed by the main process
 * never reached the local server, so there was no answer and no status.
 */
export const NO_SERVER_ANSWER_CODE = 'no_server_answer';

/**
 * Reads a refused request's body text.
 *
 * The sentence comes from, in order: a string `detail` (FastAPI's HTTPException
 * and RFC 9457 problem details), an object detail's `message` (cowork-server's
 * permission refusals), FastAPI's validation list, RFC 9457's `title`, a
 * top-level `message`, then an OpenAI-style `error.message`. A body that isn't
 * JSON is the server's own text, unless it is markup: an HTML error page from a
 * proxy is noise to a reader, so it names no sentence and refusalMessage picks
 * what shows instead.
 *
 * @param {string} text
 * @returns {RefusalBody}
 */
export function readRefusalBody(text: unknown): RefusalBody {
  const { message, code } = parseRefusalBody(text);
  return { message, code };
}

/** Read the display message and machine code while retaining the server's response body. */
export function parseRefusalBody(text: unknown): RefusalBody & { body: unknown } {
  const raw = typeof text === 'string' ? text.trim() : '';
  let data: {
    detail?: string | { message?: unknown; code?: unknown } | { msg?: string }[];
    title?: unknown;
    message?: unknown;
    code?: unknown;
    error?: { message?: unknown };
  };
  try {
    data = JSON.parse(raw);
  } catch {
    return { body: text || null, message: raw.startsWith('<') ? '' : raw, code: null };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { body: data, message: '', code: null };
  }
  const { detail } = data;
  const detailObject = detail && typeof detail === 'object' && !Array.isArray(detail) ? detail : null;
  const validationErrors = Array.isArray(detail)
    ? detail.map((e) => e?.msg || JSON.stringify(e)).join(', ')
    : null;
  return {
    body: data,
    message: firstText(
      detail,
      detailObject?.message,
      validationErrors,
      data.title,
      data.message,
      data.error?.message,
    ),
    code: firstText(data.code, detailObject?.code) || null,
  };
}

/**
 * Preserve the server's sentence. For an unexplained 413, give advice for
 * the request in the current UI language. Each proxy sets its own limit.
 *
 * @param {object} refusal
 * @param {number} refusal.status The response's HTTP status.
 * @param {string} refusal.message The body's sentence (readRefusalBody), or ''.
 * @param {string} refusal.fallback The caller's sentence for any other refusal.
 * @param {boolean} [refusal.fileUpload] Whether the user can reduce a file selection.
 * @returns {string}
 */
export function refusalMessage({ status, message, fallback, fileUpload = false }: {
  status: number;
  message: string;
  fallback: string;
  fileUpload?: boolean;
}) {
  if (message) return message;
  if (status !== 413) return fallback;
  const key = fileUpload ? 'messages.httpRefusal.uploadTooLarge' : 'messages.httpRefusal.requestTooLarge';
  return i18n.t(key, { ns: 'projects' });
}

/**
 * A refused request's body as a JSON object, for a caller that reads a field
 * of its own beside the sentence and the code (the malformed `emails` of a
 * people lookup). Null when the body is not a JSON object.
 *
 * @param {string} text
 * @returns {Record<string, unknown> | null}
 */
export function readRefusalObject(text: unknown): Record<string, unknown> | null {
  try {
    const data = JSON.parse(typeof text === 'string' ? text.trim() : '');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/**
 * The code and the folder a refused request names in its headers:
 * X-MindsHub-Error-Code, and X-MindsHub-Error-Folder, which the server
 * percent-encodes because a header carries only Latin-1. Each is null when the
 * header is missing, and the folder is null when it doesn't decode.
 *
 * @param {Headers|null|undefined} headers
 * @returns {{code: string|null, folder: string|null}}
 */
export function readErrorHeaders(headers: Headers | null | undefined): { code: string | null; folder: string | null } {
  const code = headers?.get?.(ERROR_CODE_HEADER) || null;
  const encoded = headers?.get?.(ERROR_FOLDER_HEADER);
  let folder = null;
  if (encoded) {
    try {
      folder = decodeURIComponent(encoded);
    } catch {
      folder = null;
    }
  }
  return { code, folder };
}

/* RFC 9110's three HTTP-date forms (section 5.6.7), which a recipient must
   all accept. IMF-fixdate and the obsolete RFC 850 form name GMT. asctime
   names no zone but means GMT too, so it gets one before Date.parse, which
   would otherwise read it in the viewer's own time zone. */
const IMF_FIXDATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const RFC850_DATE = /^[A-Z][a-z]+, \d{2}-[A-Z][a-z]{2}-\d{2} \d{2}:\d{2}:\d{2} GMT$/;
const ASCTIME_DATE = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/;

function parseHttpDate(raw: string) {
  if (IMF_FIXDATE.test(raw) || RFC850_DATE.test(raw)) return Date.parse(raw);
  if (ASCTIME_DATE.test(raw)) return Date.parse(`${raw} GMT`);
  return NaN;
}

function hintAt(retryAfter: number, atMs: number) {
  const at = new Date(atMs);
  return Number.isNaN(at.getTime())
    ? NO_HINT
    : { retry_after: retryAfter, retry_at: at.toISOString() };
}

/**
 * Reads a Retry-After header, which is either delay-seconds or an HTTP-date
 * (RFC 9110, section 10.2.3). Both become the seconds left and the absolute
 * instant the wait ends, which is what ChatView's Retry gate counts down to.
 * A date already past means no wait. Anything else is no hint: Date.parse
 * alone would read "-1" as a day in 2001 and "soon 3000" as the year 3000.
 *
 * @param {string|null|undefined} value
 * @param {number} [nowMs]
 * @returns {RetryHint}
 */
export function readRetryAfter(value?: string | null, nowMs = Date.now()): RetryHint {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    return hintAt(seconds, nowMs + seconds * 1000);
  }
  const atMs = parseHttpDate(raw);
  if (Number.isNaN(atMs)) return NO_HINT;
  return hintAt(Math.max(0, Math.ceil((atMs - nowMs) / 1000)), atMs);
}
