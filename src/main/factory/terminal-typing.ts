import { submittedText, withLoneSurrogatesReplaced } from '../../shared/claude-submit-text';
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
 * - A typed part goes as sub-writes of at most TYPED_WRITE_MAX_CHARS
 *   characters, cut between code points, never inside a surrogate pair or a
 *   CRLF pair, and never inside or right after a token that opens one of
 *   Claude Code's pickers at the cursor (PICKER_TOKENS: `@`, `:` or `#` at
 *   the part's start or after a blank), where the cut moves to the token's
 *   start, unless the token alone is longer than a write. Claude Code
 *   2.1.337 draws a read of more than 800 typed
 *   characters as a "[Pasted text #N]" placeholder, and the macOS pty hands
 *   a long write over in reads of about 1 KB, or joins writes that come with
 *   no gap. So after each sub-write but the last, the typing waits until
 *   Claude Code has drawn it (the `drawn` step, below) before the next. The
 *   sub-writes count as one typed part: a stop between them names the part
 *   as far as it went in.
 * - A pasted part is page text, written as one bracketed paste: ESC[200~, the
 *   text, ESC[201~. The text keeps Tab and LF. CRLF and CR become LF, and
 *   every other C0 character (ESC included), DEL and C1 are dropped, so no
 *   byte inside the paste can end it early or act as a key.
 * - In a Claude Code tab whose box held nothing before the typing
 *   (BoxBefore), the message's first write starts with a character that is
 *   neither white space nor a control character, or is a paste. Claude Code
 *   2.1.348's Down on an empty box moves focus to its footer's pill for a
 *   background task, where a typed key or a paste goes into the box and
 *   gives it focus back, but Enter opens the task's view (claude-screen.ts's
 *   header, `menu`). That view takes Enter and space, and `x` there stops
 *   the user's background shell. A leading blank or line break that the
 *   pill took as Enter would open the view, and the words after it, as in
 *   " x marks the spot", would go to the view as keys. So over an empty box
 *   the message's leading white space (LEADING_BLANKS) goes nowhere: the
 *   typed parts lose it, with the characters typedKeys drops among it, up to
 *   the first character that isn't white space or the first paste, which
 *   keeps its own, and a typed part it leaves empty is dropped, so a paste
 *   can come first. A typed part keeps no control character but the line
 *   break, so its first key is then neither white space nor a control
 *   character. A format character that typedKeys keeps goes in as a key,
 *   even one that Claude Code drops at submit, such as U+200B or U+00AD.
 *   When one leads the message, the first write starts with it and keeps
 *   the blank after it. No recording shows the pill taking such a key any
 *   other way. The pill takes focus only from a Down at an empty box, so
 *   after the user's draft, where a Send anyway types, the message goes
 *   whole: its leading blanks as typed, and its leading line breaks as
 *   Ctrl+J, which the box takes as a new line.
 * - Both kinds drop the characters that reorder or hide text: the bidi
 *   embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069),
 *   the direction marks (U+200E, U+200F, U+061C), and the tag characters
 *   (U+E0000 to U+E007F). Each lone surrogate becomes U+FFFD before any of
 *   that, as in the prompt Claude Code submits (claude-submit-text.ts's
 *   withLoneSurrogatesReplaced), so a dropped character between a lone high
 *   and a lone low surrogate never joins them into a tag character.
 * - A message whose first non-blank character is `!` or `/` is refused before
 *   anything is written. Claude Code reads either one, typed or pasted, as a
 *   shell line or a command. Only Cowork's own command to a Codex tab
 *   (`ownCommand`, codex-args.ts's codexPermissionsCommand and
 *   CODEX_STOP_COMMAND) gets past it. The check reads the message as Claude Code
 *   submits it (claude-submit-text.ts's submittedText), so a character it
 *   drops at submit, such as U+200B, hides neither. A message that holds
 *   nothing once those are gone is refused as empty.
 * - In a Claude Code tab, a typed part whose words end on a picker token
 *   (ENDS_ON_PICKER_TOKEN) gets a space after it, in the same write: a token
 *   that holds `@`, or, at the part's start or after a blank, a `:` and an
 *   emoji name or a `#` and a channel name. Claude Code 2.1.337 opens its
 *   file list for an `@` token at the cursor, its emoji list for a `:`
 *   token, and its Slack channel list for a `#` token while a Slack MCP
 *   server is connected. The list takes Enter, which
 *   would pick an entry rather than submit the message, while Ctrl+J still
 *   adds a line. The space ends the token and closes the list, so "see #123"
 *   or "at :smile" goes as plain text.
 * - In a Codex tab, the whole message goes as one bracketed paste: each
 *   typed part's keys and each pasted part's text, in order. Codex 0.178.0
 *   reads each typed letter as a key wherever its keys go, so a letter that
 *   reaches an approval can answer it ("y" runs the command, "p" stops its
 *   asking), and ignores a paste there, as in a menu. A paste lands only in
 *   the composer, where it shows as typed text. The paste ends with a space
 *   when its text ends on `\` or on a token that opens one of Codex's lists
 *   at the cursor (ENDS_ON_CODEX_LIST_TOKEN: a token that holds `@`, the
 *   file list, or `$`, the skill list), which would take the Enter; the
 *   space closes the list, as a recording of a paste of "look at @READ "
 *   shows.
 * - Enter (CR) goes as its own write, more than ENTER_GAP_MS after the last
 *   write, past Codex's window for reading a fast Enter as a new line. A space
 *   goes first when the message ends on `\`, which would turn Enter into a
 *   new line.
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
 *   in. A screen that doesn't stops the typing the same way. The step is
 *   `drawn` before a typed part's next sub-write, `write` before any other
 *   write, and `enter` before Enter.
 * - Enter holds while a tool of the writer's is pending (the target's
 *   toolPending: from its PreToolUse until it can no longer ask, under
 *   redirects.ts's rules) or while the screen asks it to (screenAllows'
 *   `hold`, as while a tool line reads "Waiting…"), and checks again every
 *   ENTER_HOLD_POLL_MS, keys and screen included, until holdEnterUntil. A
 *   lone Enter that reaches a permission dialog approves it, and Claude Code
 *   2.1.337 makes the dialog live up to about 36 ms before it draws, after
 *   its PreToolUse hooks returned. So the check of toolPending and the start
 *   of the Enter's write are one synchronous step: either the PreToolUse tap
 *   came first and the Enter holds, or the Enter's write registered first
 *   and the relay answers that PreToolUse only once the pty host took the
 *   Enter (hook-relay.ts), which then reaches the prompt. A hold that
 *   reaches holdEnterUntil stops the typing with no Enter (`enter_held`).
 *   A Claude Code tab whose hooks don't run gives this hold nothing to go
 *   by: 2.1.355 takes keys for the dialog about 16 ms before its first
 *   frame, and draws the tool line's "Waiting…" in the same burst. So a
 *   message waits there for the end of a running turn, but for the user's
 *   Send now (tray-send.ts, step 4).
 * - A write the terminal refused, or whose receipt never came, stops the
 *   typing. Nothing is ever written twice. An Enter the pty host refused
 *   (its mirror showed a dialog, the mirror went, or the Enter's deadline
 *   passed: pty-host-screen.ts) stops it as `enter_refused`, with every part
 *   in the prompt.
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
  /* Writes one chunk as Cowork's own input. A write of Enter registers
     itself as the session's Enter on its way to the pty before it awaits
     anything (launcher.ts). */
  write(data: string): Promise<TerminalWriteReceipt>;
  /* Whether a tool call of the writer's, or of one of its agents, is
     between its PreToolUse and the point where it can no longer ask
     (redirects.ts's toolPending). */
  toolPending(): boolean;
  /* A mark of the user's input so far, for typedSince. */
  inputMark(): number;
  /* Whether a key came to this terminal after `mark`: the user's, or for
     the launcher's terminal also a dialog's open or close, which counts as
     one (redirects.ts's keysSince). */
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
  /* Typing stopped before Enter: a key came (`user_input`, typedSince's), a write failed, the
     screen stopped allowing the next step, Enter held until holdEnterUntil
     (`enter_held`), or the pty host refused Enter (`enter_refused`). `wrote` says whether some of the message
     may be in the terminal's prompt, and `written` holds the parts that went
     in or may have: a write whose receipt never came counts, and one the
     terminal refused doesn't. */
  | {
    readonly kind: 'stopped';
    readonly cause: 'user_input' | 'write_failed' | 'screen' | 'enter_held' | 'enter_refused';
    readonly wrote: boolean;
    readonly written: readonly WrittenPart[];
  };

/* What the input box held before the typing: nothing, or the user's draft,
   after which a Send anyway types (tray-send.ts's boxStartOf). Only over an
   empty box does the message lose its leading white space. A leading
   format character such as U+200B stays even there, as a key (module
   header). */
export type BoxBefore = 'empty' | 'draft';

/* The step the screen is asked about: a typed part's next sub-write, which
   waits until Claude Code drew the last one (`drawn`), any other write after
   the first, or Enter. */
export type TypingStep = 'drawn' | 'write' | 'enter';

/* The screen's answer for a step: true when it allows it, false when it
   stops the typing, and `hold`, before Enter only, while Claude Code may be
   about to open a permission dialog, so Enter waits and asks again. */
export type ScreenAnswer = boolean | 'hold';

/* A part as Cowork wrote it: its kind, and its text as the terminal shows
   it, with no paste markers. The space a message's end or a picker token
   gets is typed text. */
export interface WrittenPart {
  readonly kind: TrayPart['kind'];
  readonly text: string;
}

export interface TypeMessageInput {
  readonly parts: readonly TrayPart[];
  readonly harness: TypingHarness;
  /* What the box held before the typing. */
  readonly boxBefore: BoxBefore;
  readonly target: TypingTarget;
  readonly clock: TypingClock;
  /* Whether the writer's screen still allows the step, given the parts
     written so far (tray-send.ts's screen check, claude-screen.ts). */
  readonly screenAllows: (step: TypingStep, written: readonly WrittenPart[]) => Promise<ScreenAnswer>;
  /* The latest reading of `clock` at which Enter may still hold for a
     pending tool or the screen's `hold`, so that the caller's report still
     lands in time. */
  readonly holdEnterUntil: number;
  /* The input mark the caller took before its own checks; the target's mark
     now when absent. */
  readonly mark?: number;
  /* The wall clock for enteredAt. */
  readonly wallClock?: () => Date;
  /* The message is Cowork's own command to a Codex tab, never the user's
     words, so its leading `/` is not refused. */
  readonly ownCommand?: boolean;
}

/* How long after the last write Enter must wait, at least. */
export const ENTER_GAP_MS = 120;
/* How often a held Enter checks again. */
export const ENTER_HOLD_POLL_MS = 100;
/* The most characters (UTF-16 code units) one write of a typed part
   carries. Two sub-writes the pty joins into one read stay within Claude
   Code 2.1.337's 800. */
export const TYPED_WRITE_MAX_CHARS = 400;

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
/* The text ends on `\`, or on a token for which Codex 0.178.0 shows a list
   of suggestions at the cursor, which takes Enter: a token that holds `@`
   (the file list) or `$` (the skill list). */
const ENDS_ON_CODEX_LIST_TOKEN = /(?:\\|[@$]\S*)$/u;
/* The text ends on a token for which Claude Code 2.1.337 may show a list of
   suggestions at the cursor, which takes Enter, Tab and Esc: a token that
   holds `@` (the file list), or, at the text's start or after a blank, a `:`
   and an emoji name (the emoji list, `(^|\s):([a-z0-9_+-]{2,})$` in Claude
   Code) or a `#` and a channel name (the Slack channel list, while a Slack
   MCP server is connected, `(^|\s)#([a-z0-9][a-z0-9_-]*)$`). The key
   counter reads the prompt with it too (redirects.ts). */
export const ENDS_ON_PICKER_TOKEN = /@\S*$|(?<=^|\s)(?::[a-z0-9_+-]{2,}|#[a-z0-9][a-z0-9_-]*)$/u;

/* The characters that reorder or hide text, which both kinds drop. */
function isHidingCharacter(code: number): boolean {
  return (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)
    || code === 0x200e || code === 0x200f || code === 0x061c || (code >= 0xe0000 && code <= 0xe007f);
}

/* `text` without the control characters outside `kept` and without the
   hiding characters, its lone surrogates as U+FFFD first (module header). */
function withoutControls(text: string, kept: ReadonlySet<string>): string {
  let out = '';
  for (const ch of withLoneSurrogatesReplaced(text).replace(LINE_BREAKS, CTRL_J)) {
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

/* `text` from the first character that a typing into an empty box writes:
   without the leading run of characters that typedKeys drops or that are
   white space (module header), and with the rest as it is. That first
   character is neither white space nor a control character, and a format
   character that typedKeys keeps, such as U+200B, can be it. chunksOf
   types a first typed part from here, and send-queue.ts records a text
   send's text from here: the sidecar finds the record by the end of the
   prompt that carried it, so the record matches that prompt whether the
   typing went into an empty box or after the user's draft. The sidecar
   reads both as Claude Code submits them, so a U+200B that leads the
   record drops out of the comparison as it does from the prompt. */
export function fromFirstKey(text: string): string {
  let at = 0;
  for (const ch of text) {
    if (typedKeys(ch).replace(LEADING_BLANKS, '') !== '') return text.slice(at);
    at += ch.length;
  }
  return '';
}

interface Chunk extends WrittenPart {
  readonly data: string;
}

function chunksOf(parts: readonly TrayPart[], harness: TypingHarness, boxBefore: BoxBefore): Chunk[] {
  if (harness === 'codex_tab') return codexPaste(parts);
  const chunks: Chunk[] = [];
  for (const part of parts) {
    if (part.kind === 'typed') {
      /* Over an empty box, until the first write, the keys lose their
         leading white space and the characters typedKeys drops, so the
         first key is neither white space nor a control character, and a
         format character such as U+200B goes in as a key (module
         header). */
      const keys = typedKeys(boxBefore === 'empty' && chunks.length === 0 ? fromFirstKey(part.text) : part.text);
      const text = harness === 'claude_code' && ENDS_ON_PICKER_TOKEN.test(keys) ? `${keys} ` : keys;
      if (text) chunks.push(typedChunk(text));
    } else {
      const text = pastedText(part.text);
      if (text) chunks.push(pastedChunk(text));
    }
  }
  return chunks;
}

/* An absolute path as one single-quoted shell word, as the Chat tab quotes
   an image's path (shellQuoted in terminalImages.ts): quoted runs joined by
   `\'`. Anchored on `'/`, so an apostrophe in the user's words, as in
   "don't", never starts a match that could take a path's opening quote. */
const QUOTED_PATH = /'\/[^']*'(?:\\''[^']*')*/g;

/* `parts` with each quoted path that names a file directly in one of
   `folders` split out of its typed part as a pasted part, so the typing
   writes it as one bracketed paste. The Chat tab puts an image's path in
   the user's text that way (HostedAgentComposer.tsx), and `folders` are the
   tab's read folders, the project's Library `images/`
   (TypingTerminal.readFolders). Claude Code 2.1.351 attaches an absolute
   image path only inside a bracketed paste and leaves one typed as keys as
   text. Any other quoted text stays typed. A pasted part counts as pasted,
   never typed, so a Memory rule never quotes the path as the user's words. */
export function withImagePathsPasted(parts: readonly TrayPart[], folders: readonly string[]): TrayPart[] {
  if (folders.length === 0) return [...parts];
  const result: TrayPart[] = [];
  for (const part of parts) {
    if (part.kind !== 'typed') {
      result.push(part);
      continue;
    }
    let at = 0;
    for (const match of part.text.matchAll(QUOTED_PATH)) {
      const path = match[0].slice(1, -1).replaceAll("'\\''", "'");
      const slash = path.lastIndexOf('/');
      if (slash === path.length - 1 || !folders.includes(path.slice(0, slash))) continue;
      if (match.index > at) result.push({ kind: 'typed', text: part.text.slice(at, match.index) });
      result.push({ kind: 'pasted', text: match[0] });
      at = match.index + match[0].length;
    }
    if (at < part.text.length) result.push({ kind: 'typed', text: part.text.slice(at) });
  }
  return result;
}

/* The parts as typeMessage writes them in a tab of `harness` over a box
   that held `boxBefore` (chunksOf), each with its text as the terminal
   shows it and no paste markers. */
export function writtenParts(parts: readonly TrayPart[], harness: TypingHarness, boxBefore: BoxBefore): WrittenPart[] {
  return chunksOf(parts, harness, boxBefore).map(({ kind, text }) => ({ kind, text }));
}

function typedChunk(text: string): Chunk {
  return { kind: 'typed', text, data: text };
}

function pastedChunk(text: string): Chunk {
  return { kind: 'pasted', text, data: PASTE_START + text + PASTE_END };
}

/* A Codex tab's message as one bracketed paste (module header). */
function codexPaste(parts: readonly TrayPart[]): Chunk[] {
  const joined = parts.map((part) => (part.kind === 'typed' ? typedKeys(part.text) : pastedText(part.text))).join('');
  if (!joined) return [];
  return [pastedChunk(ENDS_ON_CODEX_LIST_TOKEN.test(joined) ? `${joined} ` : joined)];
}

/* Why a message can't be typed, or null when it can. The message is read as
   Claude Code submits it (submittedText), since it drops characters such as
   U+200B at submit, which would otherwise hide a `/` or `!` behind them. */
function refusal(chunks: readonly Chunk[]): 'empty' | 'command' | null {
  return messageRefusal(chunks.map((chunk) => chunk.text).join(''));
}

/* Why a message's text can't be typed, by the rule above: `empty` when it
   holds nothing as Claude Code submits it, and `command` when its first
   non-blank character is `!` or `/`. The send queue (send-queue.ts) refuses
   such a text send before it records it. */
export function messageRefusal(text: string): 'empty' | 'command' | null {
  const start = submittedText(text).replace(LEADING_BLANKS, '');
  if (!start) return 'empty';
  return start[0] === '!' || start[0] === '/' ? 'command' : null;
}

/* A CRLF pair, or else one code point. */
const WRITE_UNITS = /\r\n|[\s\S]/gu;
/* A token Claude Code 2.1.337 opens a picker for while the cursor sits in it
   or right after it: one that starts at an `@` (the file list), a `:` (the
   emoji list, which its emojiCompletionEnabled setting leaves on) or a `#`
   (a Slack channel list, while a Slack MCP server is connected), at the
   part's start or after a blank. */
const PICKER_TOKENS = /(?<=^|\s)[@:#]\S*/gu;

/* A typed part's keys as sub-writes of at most TYPED_WRITE_MAX_CHARS
   characters, cut between code points and never inside a CRLF pair. A cut
   that would land inside a picker token, or right after it, moves to the
   token's start, so no sub-write leaves a picker open for the `drawn` step;
   only a token longer than a whole write is cut between its code points. */
function subWrites(keys: string): string[] {
  const tokens = [...keys.matchAll(PICKER_TOKENS)]
    .map((match) => ({ from: match.index, to: match.index + match[0].length }))
    .filter(({ from, to }) => to - from <= TYPED_WRITE_MAX_CHARS);
  const pieces: string[] = [];
  let start = 0;
  let at = 0;
  for (const unit of keys.match(WRITE_UNITS) ?? []) {
    if (at + unit.length - start > TYPED_WRITE_MAX_CHARS) {
      const token = tokens.find(({ from, to }) => from > start && from < at && at <= to);
      const cut = token ? token.from : at;
      pieces.push(keys.slice(start, cut));
      start = cut;
    }
    at += unit.length;
  }
  if (start < keys.length) pieces.push(keys.slice(start));
  return pieces;
}

/* A space before Enter when the message ends on `\`. A Codex tab's paste
   holds its own (codexPaste). */
function spaceBeforeEnter(harness: TypingHarness, chunks: readonly Chunk[]): boolean {
  return harness === 'claude_code' && chunks.at(-1)?.text.endsWith('\\') === true;
}

async function waitPast(clock: TypingClock, since: number): Promise<void> {
  for (let elapsed = clock.now() - since; elapsed <= ENTER_GAP_MS; elapsed = clock.now() - since) {
    await clock.sleep(ENTER_GAP_MS + 1 - elapsed);
  }
}

/* Types the message's parts into the target, then Enter, under the rules in
   this module's header. */
export async function typeMessage({
  parts, harness, boxBefore, target, clock, screenAllows, holdEnterUntil, mark = target.inputMark(), wallClock = () => new Date(), ownCommand = false,
}: TypeMessageInput): Promise<TypingResult> {
  const chunks = chunksOf(parts, harness, boxBefore);
  const refused = refusal(chunks);
  if (refused && !(refused === 'command' && ownCommand && harness === 'codex_tab')) return { kind: 'refused', reason: refused };
  const writes: Chunk[] = [...chunks];
  if (spaceBeforeEnter(harness, chunks)) writes.push({ kind: 'typed', text: ' ', data: ' ' });

  /* How many writes went in whole, or may have, and the sub-writes of the
     typed part after them that went in, or may have. */
  let went = 0;
  let wentOfPart = '';
  const written = (): WrittenPart[] => {
    const whole = writes.slice(0, went).map(({ kind, text }): WrittenPart => ({ kind, text }));
    return wentOfPart ? [...whole, { kind: 'typed', text: wentOfPart }] : whole;
  };
  const stopped = (cause: Extract<TypingResult, { kind: 'stopped' }>['cause']): TypingResult => (
    { kind: 'stopped', cause, wrote: went > 0 || wentOfPart !== '', written: written() }
  );
  for (const [index, chunk] of writes.entries()) {
    const pieces = chunk.kind === 'typed' ? subWrites(chunk.data) : [chunk.data];
    for (const [piece, data] of pieces.entries()) {
      if (target.typedSince(mark)) return stopped('user_input');
      if (index > 0 || piece > 0) {
        if (!(await screenAllows(piece > 0 ? 'drawn' : 'write', written()))) return stopped('screen');
        if (target.typedSince(mark)) return stopped('user_input');
      }
      const receipt = await target.write(data);
      if (receipt !== false) {
        if (piece < pieces.length - 1) wentOfPart += data;
        else {
          went += 1;
          wentOfPart = '';
        }
      }
      if (receipt === false || receipt === 'unknown') return stopped('write_failed');
    }
  }
  await waitPast(clock, clock.now());
  for (;;) {
    if (target.typedSince(mark)) return stopped('user_input');
    const screen = await screenAllows('enter', written());
    if (screen === false) return stopped('screen');
    if (target.typedSince(mark)) return stopped('user_input');
    /* No await from the tool check to the Enter's write. */
    if (screen === true && !target.toolPending()) {
      const enteredAt = wallClock().toISOString();
      const enter = await target.write(ENTER);
      if (enter === false) return stopped('enter_refused');
      return { kind: 'submitted', confirmed: enter !== 'unknown', enteredAt };
    }
    if (clock.now() >= holdEnterUntil) return stopped('enter_held');
    await clock.sleep(ENTER_HOLD_POLL_MS);
  }
}
