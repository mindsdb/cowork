/*
 * The passage and the note inside a session's first message, for the chats
 * that hold only the message's text (Codex · MindsHub and Anton). A hosted
 * agent's Chat reads both from the event's spans.
 */

/* Mirrored from first_prompt in cowork-server's cowork/factory/sub_sessions.py,
   which quotes the passage in a fence longer than any inside it and puts the
   note last. src/shared/factory-contract.test.ts reads one back. */
const PASSAGE = /\n\nText the user selected in [^\n]*\n(`{3,})selected-text\n([\s\S]*?)\n\1(?:\n\nMy note: |$)/;
const NOTE = '\n\nMy note: ';

export interface SessionStartText {
  passage: string | null;
  note: string | null;
}

export function sessionStartText(message: string): SessionStartText {
  const quoted = PASSAGE.exec(message);
  /* With a passage, the note starts where its match ends, so a "My note:"
     inside the passage is never read as the person's. */
  const at = quoted ? (quoted[0].endsWith(NOTE) ? quoted.index + quoted[0].length : -1) : message.indexOf(NOTE);
  const start = quoted || at === -1 ? at : at + NOTE.length;
  return { passage: quoted?.[2] ?? null, note: start === -1 ? null : message.slice(start).trim() || null };
}
