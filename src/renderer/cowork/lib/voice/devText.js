// Dev only, for the voice test harness: one row of what the call said, heard
// or decided, with its words, to the recording folder's voice-text.jsonl
// (main writes it only when COWORK_VOICE_RECORD_DIR and
// COWORK_VOICE_RECORD_TEXT=1 are set on an unpackaged run).

/** A flat row for the text log: `event`, then `fields`' strings, numbers, flags and nulls; objects as JSON in `json`. */
export function devTextRow(event, fields = {}, t = Date.now()) {
  const row = { event: String(event), t };
  const rest = {};
  Object.entries(fields && typeof fields === 'object' ? fields : {}).forEach(([key, value]) => {
    if (key === 'event' || key === 't') return;
    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) row[key] = value;
    else if (value !== undefined) rest[key] = value;
  });
  if (Object.keys(rest).length) {
    try { row.json = JSON.stringify(rest).slice(0, 2_000); } catch { /* not JSON */ }
  }
  return row;
}

/** Sends a row through `nav` (host.computerNav); a log never breaks the call. */
export function sendDevText(nav, event, fields) {
  try {
    void Promise.resolve(nav('voice_text', { row: devTextRow(event, fields) })).catch(() => {});
  } catch { /* a log never breaks the call */ }
}
