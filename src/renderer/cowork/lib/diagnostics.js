// The diagnostics a user copies off a failed turn, and the scrub every
// consumer of the sidecar log tail runs first.
//
// The tail is raw sidecar stdout+stderr (main/server-process.ts caps it at
// 32KB). Nothing between the sidecar and here redacts anything, and the same
// text is rendered in the backend settings panel and the offline help modal,
// so all three call the scrub here. Its patterns are shared
// (src/shared/secret-scrub.ts): main masks a terminal's lines with them too.

import { scrubSecrets } from '../../../shared/secret-scrub';

export const LOG_TAIL_LINES = 200;

const DASH = '—';

/**
 * Redact secret-shaped values from a sidecar log tail.
 *
 * Redacts only. The panels that render this show the whole tail, and dropping
 * their earlier lines would take the startup records that explain a config or
 * port failure. The clipboard applies its own cap in diagnosticsText.
 *
 * @param {string|undefined|null} text Raw `recentLog` from server diagnostics.
 * @returns {string} The same text with secret-shaped values replaced. Never null.
 */
export function scrubLog(text) {
  return scrubSecrets(text);
}

/**
 * Build the clipboard payload for a failed turn.
 *
 * Contains only what `server:get-diagnostics` and the version readout already
 * expose. Deliberately no traceback, no request body, no credential.
 *
 * @param {object} args
 * @param {[string, string][]} args.rows Version rows from versionRows().
 * @param {string} args.requestId The turn's server-side correlation id.
 * @param {string} args.code The failure's wire code.
 * @param {string} [args.log] Raw recentLog; scrubbed here, omitted when empty.
 * @param {{ at: number, exitCode: number|null, exitSignal: string|null, log: string }|null} [args.crash]
 *   The last backend that exited unasked after it was healthy. Main's automatic
 *   restarts empty the tail, so its exit and output go beside it, scrubbed and
 *   capped the same way.
 * @returns {string} Plain text ready for the clipboard.
 */
export function diagnosticsText({ rows, requestId, code, log, crash }) {
  const parts = (rows || []).map(([k, v]) => `${k}: ${v}`);
  parts.push(`Reference: ${requestId}`);
  // A failure can carry an id and no code; printing "null" helps nobody.
  parts.push(`Error code: ${code || DASH}`);
  // A dash comes from an earlier /health snapshot that lacked the version, or
  // from no snapshot at all, so it says nothing about the server at copy time.
  const backendMissing = (rows || []).some(([k, v]) => (k === 'Server' || k === 'Agent') && v === DASH);
  if (backendMissing) parts.push(`Note: ${DASH} means the server did not report that version.`);
  const scrubbed = logTail(log);
  if (scrubbed) parts.push('', 'Recent server log:', scrubbed);
  if (crash) {
    const exit = crash.exitSignal ? `, signal ${crash.exitSignal}`
      : crash.exitCode != null ? `, exit code ${crash.exitCode}`
      : '';
    parts.push('', `Last crash: ${new Date(crash.at).toISOString()}${exit}`);
    const crashLog = logTail(crash.log);
    if (crashLog.trim()) parts.push('Last crash log:', crashLog);
  }
  return parts.join('\n');
}

function logTail(text) {
  return scrubLog(text).split('\n').slice(-LOG_TAIL_LINES).join('\n');
}
