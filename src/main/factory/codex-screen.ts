import type { Terminal } from '@xterm/headless';
import type { TrayScreenTurn } from '../../shared/factory-contract';
import {
  TYPED_BOX_POLL_MS, TYPED_BOX_WAIT_MS, plain, shown, type ProgramStatus, type ScreenMarks, type ScreenSnapshot, type ScreenVerdict,
} from './claude-screen';
import type { TypingClock } from './terminal-typing';

/*
 * The screen check for a Codex tab: desktop main's reading of the user's own
 * Codex CLI before Cowork pastes a message into it and again before its
 * Enter (tray-send.ts, and the pty host's own check of Cowork's Enter,
 * pty-host-screen.ts). Claude Code's reading (claude-screen.ts) finds no
 * input box on any Codex screen.
 *
 * It reads two facts Codex 0.178.0 gives every terminal, and one row:
 * - Codex's status: Codex writes `OSC 7501 ; state=<state>:app=codex`, with
 *   `:kind=permission`, `question` or `auth` for `blocked`, each time its
 *   state changes: `idle` at its prompt, `working` in a turn, `blocked`
 *   while an approval, a question or a sign-in waits on the user (an
 *   approval Codex holds back while the user types counts too), `done`
 *   once a turn ends, until the next key, and `error`. A record that names a
 *   child with `:id=`, such as the trust prompt's `startup/trust`, is not
 *   the session's own, and `state=clear` takes the status away. The mirror
 *   keeps the last root record (followScreenMarks), since Codex writes it
 *   only on a change. Ordinary menus report no state of their own: the model
 *   list reads `idle`.
 * - The cursor: Codex shows it at the text position while its composer
 *   takes input, and hides it while an approval, a menu or a question with
 *   options holds the keys.
 * - The composer: the row the shown cursor sits on, or the glyph row above
 *   the composer's other rows, starts with `› ` (`» ` at the Ultra effort,
 *   `! ` in shell mode). Its other rows start with two blanks, and a blank
 *   row ends it. The text is the composer's cells from the third column
 *   that aren't dim, so the dim placeholder ("Ask Codex to do anything")
 *   reads as empty, and an attachment ("[Image #1]") or a long paste's
 *   placeholder ("[Pasted Content 1500 chars]") reads as text.
 * - Codex draws a list of suggestions (`/`, `@`, `$`) and the shortcuts
 *   help over the composer, from the left margin down to the row two above
 *   its glyph row. While no list or menu is open, Codex uses that row, its
 *   composer gap, for its own notices. One is the usage warning that a
 *   sign-in near its quota shows, right-aligned, such as "⚠ weekly limit:
 *   19% left". So a row of text there reads as a menu (`overlayShows`),
 *   unless it starts past the left margin with "⚠ ". In every other screen
 *   recorded, from a fresh start through a running and an interrupted turn
 *   to a reconnect, the row is blank. The gap's other notices (a mouse
 *   copy's result for 5 seconds, and "↓ Back to bottom" while the user
 *   reads back) and the shortcuts help, though a paste still lands under
 *   it, read as a menu too. The check holds a send there until they close,
 *   which costs a wait and never a wrong key.
 *
 * Cowork types into a Codex tab only as one bracketed paste
 * (terminal-typing.ts): Codex ignores a paste in an approval or a menu,
 * while each letter typed there can answer one, as "p" for "don't ask
 * again". The paste then waits for this check before its Enter, since
 * Enter would answer an approval that opened since.
 *
 * __fixtures__/codex-screens.json holds Codex 0.178.0's own recorded screens
 * and the truth of each, which codex-screen.test.ts measures both ways.
 */

/* The glyphs that start the composer's first row. */
const COMPOSER_GLYPHS: ReadonlySet<string> = new Set(['›', '»']);
const SHELL_GLYPH = '!';
const CONTINUED = /^ {2}/u;
/* The columns where Codex's lists and the shortcuts help start their rows,
   and the mark that starts its usage warning (overlayShows). */
const OVERLAY_MARGIN = 4;
const USAGE_WARNING = '⚠ ';

const STATES: ReadonlySet<string> = new Set<ProgramStatus['state']>(['idle', 'working', 'blocked', 'done', 'error']);
const KINDS: ReadonlySet<string> = new Set(['permission', 'question', 'auth']);

/* An OSC 7501 record's meaning for the session's status: `{ status }` for
   the session's own record (null for `state=clear` or a state this reader
   doesn't know, which reads as no status), or null for a record to leave
   aside: a child's, or another program's. */
export function readProgramStatus(data: string): { readonly status: ProgramStatus | null } | null {
  const fields = new Map<string, string>();
  for (const field of data.split(':')) {
    const at = field.indexOf('=');
    if (at > 0) fields.set(field.slice(0, at), field.slice(at + 1));
  }
  if (fields.has('id')) return null;
  const state = fields.get('state');
  if (state === 'clear') return { status: null };
  if (fields.get('app') !== 'codex') return null;
  if (!state || !STATES.has(state)) return { status: null };
  const kind = fields.get('kind');
  return { status: { state: state as ProgramStatus['state'], kind: kind && KINDS.has(kind) ? kind as ProgramStatus['kind'] : null } };
}

/* OSC 7501, the code Codex writes its status with. */
const PROGRAM_STATUS_OSC = 7501;
/* The DEC private mode that shows and hides the cursor. */
const CURSOR_SHOWN_MODE = 25;

/* Follows the parser's marks a snapshot gives (claude-screen.ts's
   ScreenMarks) on a headless terminal: the cursor's DECTCEM mode and Codex's
   last root status. The terminal's own handling of each sequence still runs. */
export function followScreenMarks(terminal: Pick<Terminal, 'parser'>): ScreenMarks {
  const marks = { cursorShown: true, status: null as ProgramStatus | null };
  const cursor = (shownNow: boolean) => (params: readonly (number | number[])[]) => {
    if (params.includes(CURSOR_SHOWN_MODE)) marks.cursorShown = shownNow;
    return false;
  };
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'h' }, cursor(true));
  terminal.parser.registerCsiHandler({ prefix: '?', final: 'l' }, cursor(false));
  terminal.parser.registerOscHandler(PROGRAM_STATUS_OSC, (data) => {
    const read = readProgramStatus(data);
    if (read) marks.status = read.status;
    return true;
  });
  return marks;
}

/* Codex's composer on the screen: its first row's glyph and its text, or
   null when the cursor is hidden or sits on no composer row. */
export interface CodexComposer {
  readonly glyph: string;
  readonly text: string;
  /* The row of its glyph. */
  readonly top: number;
}

export function readCodexComposer(screen: ScreenSnapshot): CodexComposer | null {
  const cursor = screen.cursor;
  if (!cursor?.shown || cursor.x < 2 || cursor.y >= screen.rows.length) return null;
  const texts = screen.rows.map(plain);
  let top = cursor.y;
  while (!isGlyphRow(texts[top])) {
    if (top === 0 || !CONTINUED.test(texts[top])) return null;
    top -= 1;
  }
  let bottom = top;
  while (bottom + 1 < texts.length && texts[bottom + 1] !== '' && CONTINUED.test(texts[bottom + 1])) bottom += 1;
  if (cursor.y > bottom) return null;
  const text = screen.rows.slice(top, bottom + 1).map((row) => shown(row, 2)).join('\n').trim();
  return { glyph: [...texts[top]][0], text, top };
}

/* Whether the composer holds `command` and nothing else. */
export function codexComposerHolds(screen: ScreenSnapshot | null, command: string): boolean {
  return screen !== null && readCodexComposer(screen)?.text === command.trim();
}

function isGlyphRow(text: string): boolean {
  const chars = [...text];
  return (COMPOSER_GLYPHS.has(chars[0]) || chars[0] === SHELL_GLYPH) && (chars.length === 1 || chars[1] === ' ');
}

/* Whether a list or the shortcuts help shows over the composer: a row of
   text two rows over its glyph row that isn't Codex's usage warning
   (module header). */
function overlayShows(screen: ScreenSnapshot, composer: CodexComposer): boolean {
  const row = screen.rows[composer.top - 2];
  if (row === undefined) return false;
  const text = plain(row);
  return text !== '' && !isUsageWarning(text);
}

/* Whether a composer-gap row is Codex's usage warning: its text starts with
   "⚠ " past the left margin. Codex's lists and help start their rows in that
   margin, the selected row's `›` at the first column and the others at the
   third. */
function isUsageWarning(text: string): boolean {
  const notice = text.trimStart();
  return text.length - notice.length >= OVERLAY_MARGIN && notice.startsWith(USAGE_WARNING);
}

/* What the screen says for Cowork's typing into a Codex tab, as
   claude-screen.ts's ScreenVerdict: clear for an empty composer nothing
   covers, text for one that holds the user's own, and blocked otherwise.
   A screen with no status from Codex, as before its first frame, at its
   trust prompt or from a Codex that writes none, is unrecognized. */
export function readCodexVerdict(screen: ScreenSnapshot | null): ScreenVerdict {
  const status = screen?.status;
  if (!screen || !status) return { kind: 'blocked', blocker: 'unrecognized' };
  if (status.state === 'blocked') return { kind: 'blocked', blocker: 'dialog' };
  const composer = readCodexComposer(screen);
  if (!composer) return { kind: 'blocked', blocker: screen.cursor?.shown ? 'unrecognized' : 'menu' };
  if (composer.glyph === SHELL_GLYPH) return { kind: 'blocked', blocker: 'mode' };
  if (overlayShows(screen, composer)) return { kind: 'blocked', blocker: 'menu' };
  return composer.text ? { kind: 'text', glyphShown: true } : { kind: 'clear' };
}

/* Whether Cowork may start its paste: the composer is empty and nothing
   covers it. */
export function codexScreenClear(screen: ScreenSnapshot | null): boolean {
  return readCodexVerdict(screen).kind === 'clear';
}

/* Whether Cowork's Enter submits the composer's text as a message: Codex
   blocks on nothing, and the composer, with nothing over it, holds text. */
export function codexReadyForEnter(screen: ScreenSnapshot | null): boolean {
  return readCodexVerdict(screen).kind === 'text';
}

/* The turn Codex's status reports: `working` in a turn, including one an
   approval or a question holds, `idle` at its prompt, after a turn's end
   or after an error, and null with no status. */
export function readCodexTurn(screen: ScreenSnapshot | null): TrayScreenTurn | null {
  const status = screen?.status;
  if (!status) return null;
  return status.state === 'working' || status.state === 'blocked' ? 'working' : 'idle';
}

/* How long Codex may take to show that its turn ended, or that it took a
   command of Cowork's own. */
const COMMAND_SETTLE_MS = 3_000;

/* The first screen that shows no turn running, or null when none does in
   time. Codex's Interrupt hook can run before its screen shows the end of
   the turn, and a turn the user starts after that keeps reading `working`. */
export async function codexIdleScreen(screenNow: () => Promise<ScreenSnapshot | null>, clock: TypingClock): Promise<ScreenSnapshot | null> {
  for (const until = clock.now() + COMMAND_SETTLE_MS;;) {
    const screen = await screenNow();
    if (readCodexTurn(screen) !== 'working') return screen;
    if (clock.now() >= until) return null;
    await clock.sleep(TYPED_BOX_POLL_MS);
  }
}

/* Waits until Codex took the command of its own that Cowork entered
   (terminal-typing.ts's `ownCommand`): the turn reads idle and the composer
   clear, as Codex 0.178.0 draws both once it did. Codex keeps a command it
   refuses in the composer. False when that doesn't show in time. */
export async function codexTookCommand(screenNow: () => Promise<ScreenSnapshot | null>, clock: TypingClock): Promise<boolean> {
  for (const until = clock.now() + COMMAND_SETTLE_MS; clock.now() < until;) {
    await clock.sleep(TYPED_BOX_POLL_MS);
    const screen = await screenNow();
    if (readCodexTurn(screen) === 'idle' && codexScreenClear(screen)) return true;
  }
  return false;
}

/* The check before Cowork's Enter in a Codex tab, after its one paste: the
   composer must show text that nothing covers. It reads again every
   TYPED_BOX_POLL_MS, up to TYPED_BOX_WAIT_MS, while the composer still
   reads empty, as Codex draws the paste a moment after the pty takes it.
   The verdict is the last read's. */
export async function checkCodexComposer(
  verdictNow: () => Promise<ScreenVerdict>, clock: TypingClock,
): Promise<{ readonly answer: boolean; readonly verdict: ScreenVerdict }> {
  const until = clock.now() + TYPED_BOX_WAIT_MS;
  let verdict = await verdictNow();
  while (verdict.kind === 'clear' && clock.now() < until) {
    await clock.sleep(TYPED_BOX_POLL_MS);
    verdict = await verdictNow();
  }
  return { answer: verdict.kind === 'text', verdict };
}
