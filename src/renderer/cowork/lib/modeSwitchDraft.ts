// What the person typed, carried across the Cowork | Compare | Code switch
// (ENG-5106). Cowork and Compare share New task's box (draftStore's 'new');
// Code's new-task box keeps its own, so switching hands the words over:
// into Code's box (now if it is open, else when it opens), and back into New
// task's when Code is left (unless New task already holds words of its own).
// In memory only: it lives for the switch, not across reloads.

type Taker = (text: string) => void;

let toCode = '';
let codeText = '';
let taker: Taker | null = null;

/** Hand New task's words to Code's box. Nothing to hand over leaves its own. */
export function carryToCode(text: unknown): void {
  const words = typeof text === 'string' ? text : '';
  if (!words.trim()) return;
  if (taker) taker(words);
  else toCode = words;
}

/** Code's box takes the words carried to it, now and on every later switch.
    Answers the stop. */
export function takeCarriedToCode(take: Taker): () => void {
  taker = take;
  if (toCode) {
    const words = toCode;
    toCode = '';
    take(words);
  }
  return () => { if (taker === take) taker = null; };
}

/** Code's box reports what it holds, so leaving Code can carry it back. */
export function noteCodeDraft(text: unknown): void {
  codeText = typeof text === 'string' ? text : '';
}

/** What Code's box holds, to carry back into New task. */
export function codeDraftText(): string {
  return codeText;
}

/** Tests only: forget everything carried. */
export function __resetModeSwitchDraftForTests(): void {
  toCode = '';
  codeText = '';
  taker = null;
}
