import { submittedText } from '../../shared/claude-submit-text';
import type { TrayPart } from '../../shared/factory-contract';

/*
 * Cowork's own typing into an agent's terminal, as the user's input. This
 * module imports nothing from Electron: the caller hands it the parts to
 * type, the agent's harness, a target that writes one chunk and answers its
 * receipt, and a clock.
 *
 * How it types:
 * - A typed part is the user's own words, written as keystrokes. Each line
 *   break (CRLF, CR or LF) goes as Ctrl+J (LF), which adds a line without
 *   submitting. Every other control character is dropped: C0 other than LF
 *   (Tab and ESC included), DEL and C1.
 * - A pasted part is page text, written as one bracketed paste: ESC[200~, the
 *   text, ESC[201~. The text keeps Tab and LF. CRLF and CR become LF, and
 *   every other C0 character (ESC included), DEL and C1 are dropped, so no
 *   byte inside the paste can end it early or act as a key.
 * - Both kinds drop the characters that reorder or hide text: the bidi
 *   embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069),
 *   the direction marks (U+200E, U+200F, U+061C), and the tag characters
 *   (U+E0000 to U+E007F).
 * - A message whose first non-blank character is `!` or `/` is refused before
 *   anything is written. Claude Code reads either one, typed or pasted, as a
 *   shell line or a command. The check reads the message as Claude Code
 *   submits it (claude-submit-text.ts's submittedText), so a character it
 *   drops at submit, such as U+200B, hides neither. A message that holds
 *   nothing once those are gone is refused as empty.
 * - In a Claude Code tab, a typed part whose words end on an `@` token gets a
 *   space after it, in the same write. Claude Code 2.1.337 opens its file
 *   list for the token at the cursor. The list takes Enter, which would pick
 *   a file rather than submit the message, while Ctrl+J still adds a line.
 *   The space ends the token and closes the list.
 * - Enter (CR) goes as its own write, more than ENTER_GAP_MS after the last
 *   write, past Codex's window for reading a fast Enter as a new line. A space
 *   goes first when the message ends on `\`, which would turn Enter into a
 *   new line. For a Codex tab whose typed words end on a `$` token, a space
 *   goes first too, since Codex's skill picker would otherwise take the Enter.
 * - Before each write, and again before Enter, it asks the target whether the
 *   user pressed a key in the terminal since the caller's mark, taken before
 *   the caller's own checks, or since typing began. If so, it writes nothing
 *   more and never presses Enter, so no key of the user's is submitted with
 *   the message.
 * - A submitted message carries `enteredAt`, the wall time just before Enter
 *   went to the target. A key the counter logs after Cowork's Enter came at
 *   that time or later.
 * - Before each write after the first, and before Enter, it asks the caller
 *   whether the screen still allows the step (screenAllows), with the parts
 *   written so far, and asks about the user's keys again once the answer is
 *   in. A screen that doesn't stops the typing the same way.
 * - A write the terminal refused, or whose receipt never came, stops the
 *   typing. Nothing is ever written twice.
 * - A typing that stops names the parts that went in, or may have, so the
 *   caller can read the box against them.
 */

export type TypingHarness = 'claude_code' | 'codex_tab';

/* What the terminal answered for one write: when the pty took the bytes,
   false when it took none (its process had exited, or the host refused the
   write), or 'unknown' when the bytes may have reached it but no receipt came
   back. */
export type TerminalWriteReceipt = { readonly writtenAt: string } | false | 'unknown';

export interface TypingTarget {
  /* Writes one chunk as Cowork's own input. */
  write(data: string): Promise<TerminalWriteReceipt>;
  /* A mark of the user's input so far, for typedSince. */
  inputMark(): number;
  /* Whether the user pressed a key in this terminal after `mark`. */
  typedSince(mark: number): boolean;
}

export interface TypingClock {
  /* Milliseconds on a clock that never steps back. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

export type TypingResult =
  /* Every part went in, then Enter. `confirmed` is false when Enter's
     receipt never came back; the message still counts as submitted, since
     it is never typed again. `enteredAt` is the ISO wall time just before
     Enter's write. */
  | { readonly kind: 'submitted'; readonly confirmed: boolean; readonly enteredAt: string }
  /* Nothing was written. */
  | { readonly kind: 'refused'; readonly reason: 'empty' | 'command' }
  /* Typing stopped before Enter: the user's key came, a write failed, or the
     screen stopped allowing the next step. `wrote` says whether some of the
     message may be in the terminal's prompt, and `written` holds the parts
     that went in or may have: a write whose receipt never came counts, and
     one the terminal refused doesn't. */
  | {
    readonly kind: 'stopped';
    readonly cause: 'user_input' | 'write_failed' | 'screen';
    readonly wrote: boolean;
    readonly written: readonly WrittenPart[];
  };

/* The step the screen is asked about: a write after the first, or Enter. */
export type TypingStep = 'write' | 'enter';

/* A part as Cowork wrote it: its kind, and its text as the terminal shows
   it, with no paste markers. The space a message's end or an `@` token gets
   is typed text. */
export interface WrittenPart {
  readonly kind: TrayPart['kind'];
  readonly text: string;
}

export interface TypeMessageInput {
  readonly parts: readonly TrayPart[];
  readonly harness: TypingHarness;
  readonly target: TypingTarget;
  readonly clock: TypingClock;
  /* Whether the writer's screen still allows the step, given the parts
     written so far (tray-send.ts's screen check, claude-screen.ts). */
  readonly screenAllows: (step: TypingStep, written: readonly WrittenPart[]) => Promise<boolean>;
  /* The input mark the caller took before its own checks; the target's mark
     now when absent. */
  readonly mark?: number;
  /* The wall clock for enteredAt. */
  readonly wallClock?: () => Date;
}

/* How long after the last write Enter must wait, at least. */
export const ENTER_GAP_MS = 120;

export const PASTE_START = '\x1b[200~';
export const PASTE_END = '\x1b[201~';
const ENTER = '\r';
const CTRL_J = '\n';

const LINE_BREAKS = /\r\n?/g;
/* The control characters each kind of part keeps; it drops every other C0
   character, DEL and C1. */
const TYPED_KEPT: ReadonlySet<string> = new Set([CTRL_J]);
const PASTED_KEPT: ReadonlySet<string> = new Set([CTRL_J, '\t']);
const LEADING_BLANKS = /^\s+/u;
/* The text after the last `$` holds no blank, so the cursor sits on a `$`
   token. */
const ENDS_ON_DOLLAR_TOKEN = /\$\S*$/u;
/* The cursor sits on a token that holds `@`. */
const ENDS_ON_AT_TOKEN = /@\S*$/u;

/* The characters that reorder or hide text, which both kinds drop. */
function isHidingCharacter(code: number): boolean {
  return (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
    || code === 0x200e || code === 0x200f || code === 0x061c || (code >= 0xe0000 && code <= 0xe007f);
}

function withoutControls(text: string, kept: ReadonlySet<string>): string {
  let out = '';
  for (const ch of text.replace(LINE_BREAKS, CTRL_J)) {
    const code = ch.codePointAt(0)!;
    if (isHidingCharacter(code)) continue;
    if (kept.has(ch) || !(code < 0x20 || (code >= 0x7f && code <= 0x9f))) out += ch;
  }
  return out;
}

/* The user's words as the keys desktop main writes. */
export function typedKeys(text: string): string {
  return withoutControls(text, TYPED_KEPT);
}

/* Page text as the inside of one bracketed paste. */
export function pastedText(text: string): string {
  return withoutControls(text, PASTED_KEPT);
}

interface Chunk extends WrittenPart {
  readonly data: string;
}

function chunksOf(parts: readonly TrayPart[], harness: TypingHarness): Chunk[] {
  const chunks: Chunk[] = [];
  for (const part of parts) {
    if (part.kind === 'typed') {
      const keys = typedKeys(part.text);
      const text = harness === 'claude_code' && ENDS_ON_AT_TOKEN.test(keys) ? `${keys} ` : keys;
      if (text) chunks.push({ kind: 'typed', text, data: text });
    } else {
      const text = pastedText(part.text);
      if (text) chunks.push({ kind: 'pasted', text, data: PASTE_START + text + PASTE_END });
    }
  }
  return chunks;
}

/* Why a message can't be typed, or null when it can. The message is read as
   Claude Code submits it (submittedText), since it drops characters such as
   U+200B at submit, which would otherwise hide a `/` or `!` behind them. */
function refusal(chunks: readonly Chunk[]): 'empty' | 'command' | null {
  const start = submittedText(chunks.map((chunk) => chunk.text).join('')).replace(LEADING_BLANKS, '');
  if (!start) return 'empty';
  return start[0] === '!' || start[0] === '/' ? 'command' : null;
}

/* A space before Enter when the message ends on `\`, or for a Codex tab when
   it ends on typed words whose last token starts at a `$`. */
function spaceBeforeEnter(harness: TypingHarness, chunks: readonly Chunk[]): boolean {
  const last = chunks.at(-1);
  if (last?.text.endsWith('\\')) return true;
  return harness === 'codex_tab' && last?.kind === 'typed' && ENDS_ON_DOLLAR_TOKEN.test(last.text);
}

async function waitPast(clock: TypingClock, since: number): Promise<void> {
  for (let elapsed = clock.now() - since; elapsed <= ENTER_GAP_MS; elapsed = clock.now() - since) {
    await clock.sleep(ENTER_GAP_MS + 1 - elapsed);
  }
}

/* Types the message's parts into the target, then Enter, under the rules in
   this module's header. */
export async function typeMessage({
  parts, harness, target, clock, screenAllows, mark = target.inputMark(), wallClock = () => new Date(),
}: TypeMessageInput): Promise<TypingResult> {
  const chunks = chunksOf(parts, harness);
  const refused = refusal(chunks);
  if (refused) return { kind: 'refused', reason: refused };
  const writes: Chunk[] = [...chunks];
  if (spaceBeforeEnter(harness, chunks)) writes.push({ kind: 'typed', text: ' ', data: ' ' });
  const written = (count: number): WrittenPart[] => writes.slice(0, count).map(({ kind, text }) => ({ kind, text }));

  /* How many writes went in, or may have. */
  let went = 0;
  const stopped = (cause: 'user_input' | 'write_failed' | 'screen'): TypingResult => (
    { kind: 'stopped', cause, wrote: went > 0, written: written(went) }
  );
  for (const [index, { data }] of writes.entries()) {
    if (target.typedSince(mark)) return stopped('user_input');
    if (index > 0) {
      if (!(await screenAllows('write', written(index)))) return stopped('screen');
      if (target.typedSince(mark)) return stopped('user_input');
    }
    const receipt = await target.write(data);
    if (receipt !== false) went += 1;
    if (receipt === false || receipt === 'unknown') return stopped('write_failed');
  }
  await waitPast(clock, clock.now());
  if (target.typedSince(mark)) return stopped('user_input');
  if (!(await screenAllows('enter', written(writes.length)))) return stopped('screen');
  if (target.typedSince(mark)) return stopped('user_input');
  const enteredAt = wallClock().toISOString();
  const enter = await target.write(ENTER);
  if (enter === false) return stopped('write_failed');
  return { kind: 'submitted', confirmed: enter !== 'unknown', enteredAt };
}
