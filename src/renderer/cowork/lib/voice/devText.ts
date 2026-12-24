// Dev builds: one row of what the call said, heard or decided, with its
// words, to this call's log under the home (memory/voice_calls, always), and
// to the recording folder's voice-text.jsonl for the voice test harness (when
// COWORK_VOICE_RECORD_DIR and COWORK_VOICE_RECORD_TEXT=1 are set). What was
// typed is never kept (redactTyped).

/** A flat row for the text log: `event`, then `fields`' strings, numbers, flags and nulls; objects as JSON in `json`. */
export function devTextRow(event: string, fields: Record<string, unknown> = {}, t = Date.now()) {
  const row: Record<string, unknown> = { event: String(event), t };
  const rest: Record<string, unknown> = {};
  Object.entries(fields && typeof fields === 'object' ? fields : {}).forEach(([key, value]) => {
    if (key === 'event' || key === 't') return;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) row[key] = value;
    else if (value !== undefined) rest[key] = value;
  });
  if (Object.keys(rest).length) {
    try { row.json = JSON.stringify(redactTyped(rest)).slice(0, 2_000); } catch { /* not JSON */ }
  }
  return row;
}

// Keys whose values were typed, or could be: never kept in a log.
const TYPED = new Set(['value', 'values', 'text', 'typed', 'inputs', 'password', 'secret', 'body', 'message', 'content']);

/** `value` with what was typed in it replaced (TYPED keys, at any depth). */
export function redactTyped(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redactTyped(v, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, TYPED.has(key.toLowerCase()) && v !== '' && v != null ? '[redacted]' : redactTyped(v, depth + 1)]));
}

/** An operator call for the log: its name, its arguments redacted, and its answer, short. */
export function operatorCallRow({ round, name, args, result }: {
  round: number;
  name: string;
  args: unknown;
  result: { text?: unknown; error?: unknown; image?: unknown } | string | null;
}) {
  const answer = result && typeof result === 'object' ? (result.text ?? result.error ?? (result.image ? '[image]' : JSON.stringify(redactTyped(result)))) : result;
  return { round, name: String(name || ''), args: redactTyped(args), result: String(answer ?? '').slice(0, 300) };
}

/** Sends a row through `nav` (host.computerNav); a log never breaks the call. */
export function sendDevText(
  nav: (action: 'voice_text', payload: { row: Record<string, unknown> }) => unknown,
  event: string,
  fields?: Record<string, unknown>,
) {
  try {
    void Promise.resolve(nav('voice_text', { row: devTextRow(event, fields) })).catch(() => {});
  } catch { /* a log never breaks the call */ }
}
