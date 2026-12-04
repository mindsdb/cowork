// What the person typed, carried across the Cowork | Compare | Code switch
// (ENG-5106). Cowork and Compare share New task's box (draftStore's 'new');
// Code's new-task box keeps its own, so switching hands the words over:
// into Code's box when it opens, and back into New task's when Code is left
// (unless New task already holds words of its own). In memory only: it lives
// for the switch, not across reloads.

let toCode = '';
let codeText = '';

/** Hand New task's words to Code's box, which takes them when it opens. */
export function carryToCode(text: unknown): void {
  toCode = typeof text === 'string' ? text : '';
}

/** What Code's box opens with, once: the words carried to it, if any. */
export function takeCarriedToCode(): string {
  const text = toCode;
  toCode = '';
  return text;
}

/** Code's box reports what it holds, so leaving Code can carry it back. */
export function noteCodeDraft(text: unknown): void {
  codeText = typeof text === 'string' ? text : '';
}

/** What Code's box holds, to carry back into New task. */
export function codeDraftText(): string {
  return codeText;
}
