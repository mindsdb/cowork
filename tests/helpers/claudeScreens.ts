import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Terminal } from '@xterm/headless';
import {
  SCREEN_TERMINAL_OPTIONS, snapshotOf, type ScreenMessagePart, type ScreenSnapshot,
} from '../../src/main/factory/claude-screen';
import type { EditorMode } from '../../src/main/factory/redirects';
import type { TrayScreenTurn } from '../../src/shared/factory-contract';

/*
 * Claude Code 2.1.337's screens for the screen check's tests
 * (src/main/factory/claude-screen.ts).
 *
 * Each fixture in src/main/factory/__fixtures__/claude-screens/ is the raw pty
 * output of one launch of the installed claude, recorded through tmux's
 * pipe-pane in a private tmux server (--setting-sources project,local,
 * --strict-mcp-config, Haiku, a scratch project), cut after its last kept
 * state, with the scratch folder's path replaced by one of the same length.
 * claude-screens.json gives each state's byte offset and its truth: `clear`
 * when Cowork may start typing into it, and `ready` when it shows an input
 * that holds text and nothing that changes what Enter does. A state may also
 * give `turn`, what its screen showed of the turn (readScreenTurn's answer
 * when it reads right). A state replays
 * the bytes up to its offset into a headless terminal made as the pty host
 * makes it. tmux's own capture of each state matched the replay row for row
 * when it was recorded, except where the turn's spinner moved between the two
 * reads. Round 8 added launches at 120x32, 100x24 and 140x40: a message of 3
 * and of 5 notes typed and pasted in parts until its box outgrows the screen,
 * a draft that wraps and the Ctrl+U presses that clear it, Ctrl+R's history
 * search, the @ file list, a running Bash step, a one-row and a two-row
 * status line, the light and dark themes, and a teammate list unfocused,
 * under a draft and focused. Round 9 added streamed replies at 120x32 in a
 * normal launch over an empty input and under a draft and in a vim launch
 * in both modes, each with its finished turn's row, Ctrl+R's search with no
 * match, and the screen right before each take-back key (a lone Esc and
 * Ctrl+C on a fresh prompt, an Esc after text and after a tool step, Up on
 * a queued message of one and two lines, an Esc during a slow
 * UserPromptSubmit hook, an Esc on a queued message and an Esc on the turn
 * its queue drained into), each with what the key did and the message it
 * met.
 *
 * Round 10 recorded take-back keys on messages shaped as the tray types
 * them, of 1, 3 and 5 notes at 120x32 and 100x24, under a machine load of
 * about 170 (take_back_keys): a lone Esc, Esc Esc and Ctrl+C 250 ms after
 * Cowork's Enter, an Esc during a slow UserPromptSubmit hook, Up and Ctrl+P
 * on the message queued under a slow Stop hook, an Esc once the reply's text
 * showed and Up after the turn ended. Each key gives the screen right before
 * it and every 100 ms after it for 2 s, and its truth: whether the input box
 * held the message again 2.5 s after the key, by tmux's capture, or null
 * where a second key came too soon to tell what the first did.
 *
 * ask-over-text-2.1.348.ansi holds Claude Code 2.1.348's permission dialog
 * over a box that holds text, which 2.1.337 never drew (askOverTextScreen).
 *
 * pickers-2.1.349.ansi holds Claude Code 2.1.349's pickers that no hook
 * reports, recorded at 120x32 through a Python pty: /model's picker, /config's
 * dialog before and after the Esc that only leaves its search, the rewind
 * list, each open and closed with Esc, and Ctrl+R's history search over a
 * draft and on an empty line, closed with Ctrl+C and with Esc. Its query went
 * in one chunk, so no other history entry matched on the way.
 *
 * suggestion-2.1.350-100x30.ansi and suggestion-2.1.350-120x32.ansi hold
 * Claude Code 2.1.350's prompt suggestion, the dim text it draws in an empty
 * box after a turn (suggestionScreen).
 *
 * The .txt fixtures are tmux's captured text from round 6's live runs, for
 * layouts the recording didn't reach in its time: a teammate's dialog, a
 * labeled top rule, a recalled prompt, a question's review, vim's normal mode
 * after a submit, and teammates listed under the footer. They have no cell
 * attributes. A state's `check` gives the screen check's answer where it
 * differs from the truth, so a test can count the check's wrong answers both
 * ways.
 */

export interface ScreenAnswer {
  readonly clear: boolean;
  readonly ready: boolean;
}

/* What a take-back key did, by the screen after it: `fresh` put the prompt
   back in the input, `shown` stopped a turn that showed something, and
   `queued` met a message Claude Code still queued. */
export type TakeBackTruth = 'fresh' | 'shown' | 'queued';

interface FixtureState extends ScreenAnswer {
  readonly label: string;
  readonly offset: number;
  readonly note: string;
  readonly turn?: TrayScreenTurn | null;
  readonly check?: ScreenAnswer;
  /* A state recorded right before a take-back key: the key, what it did, and
     the message it met, as Cowork's parts. */
  readonly key?: 'esc' | 'ctrl_c' | 'up';
  readonly take_back?: TakeBackTruth;
  readonly message?: readonly ScreenMessagePart[];
}

interface FixtureSession {
  readonly file: string;
  readonly cols: number;
  readonly rows: number;
  readonly editor_mode: EditorMode;
  readonly states: readonly FixtureState[];
}

interface CapturedText extends ScreenAnswer {
  readonly file: string;
  readonly cols: number;
  readonly rows: number;
  readonly editor_mode: EditorMode;
  readonly label: string;
  readonly check?: ScreenAnswer;
}

/* A take-back key round 10 recorded: the byte offsets of the screen right
   before it and of the screen every 100 ms after it, the message's parts,
   and its truth. */
interface FixtureTakeBackKey {
  readonly label: string;
  readonly key: TakeBackKeyName;
  readonly offset: number;
  readonly after: readonly number[];
  readonly truth: 'restored' | 'not_restored' | null;
  readonly note: string;
  readonly message: readonly ScreenMessagePart[];
}

interface TakeBackKeySession {
  readonly file: string;
  readonly cols: number;
  readonly rows: number;
  readonly editor_mode: EditorMode;
  readonly keys: readonly FixtureTakeBackKey[];
}

interface Manifest {
  readonly claude_code: string;
  readonly sessions: readonly FixtureSession[];
  readonly captured_text: readonly CapturedText[];
  readonly take_back_keys: readonly TakeBackKeySession[];
}

export type TakeBackKeyName = 'esc' | 'ctrl_c' | 'up' | 'ctrl_p';

/* One recorded state, replayed. */
export interface FixtureScreen {
  readonly label: string;
  readonly editorMode: EditorMode;
  readonly screen: ScreenSnapshot;
  readonly truth: ScreenAnswer;
  /* What the screen showed of the turn, when the recording says. */
  readonly turn?: TrayScreenTurn | null;
  /* For a state right before a take-back key: the key, what it did, and the
     message it met. */
  readonly key?: 'esc' | 'ctrl_c' | 'up';
  readonly takeBack?: TakeBackTruth;
  readonly message?: readonly ScreenMessagePart[];
  /* The screen check's answer as the manifest states it: the truth unless
     the state names a known wrong answer. */
  readonly check: ScreenAnswer;
}

const DIR = join(__dirname, '..', '..', 'src', 'main', 'factory', '__fixtures__');

export const SCREEN_MANIFEST = JSON.parse(readFileSync(join(DIR, 'claude-screens.json'), 'utf8')) as Manifest;

/* The screen a headless terminal of the pty host's options shows after `data`. */
export function renderScreen(cols: number, rows: number, data: Uint8Array | string): Promise<ScreenSnapshot> {
  const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols, rows });
  return new Promise((resolve) => {
    terminal.write(data, () => {
      resolve(snapshotOf(terminal));
      terminal.dispose();
    });
  });
}

async function replayAll(): Promise<FixtureScreen[]> {
  const out: FixtureScreen[] = [];
  for (const session of SCREEN_MANIFEST.sessions) {
    const raw = readFileSync(join(DIR, 'claude-screens', session.file));
    for (const state of session.states) {
      out.push({
        label: state.label, editorMode: session.editor_mode, truth: state, turn: state.turn, check: state.check ?? state,
        key: state.key, takeBack: state.take_back, message: state.message,
        screen: await renderScreen(session.cols, session.rows, raw.subarray(0, state.offset)),
      });
    }
  }
  for (const captured of SCREEN_MANIFEST.captured_text) {
    const text = readFileSync(join(DIR, 'claude-screens', captured.file), 'utf8').replace(/\n$/, '');
    out.push({
      label: captured.label, editorMode: captured.editor_mode, truth: captured, check: captured.check ?? captured,
      screen: await renderScreen(captured.cols, captured.rows, text.split('\n').join('\r\n')),
    });
  }
  return out;
}

let replayed: Promise<FixtureScreen[]> | null = null;

/* Every recorded state, replayed once per test file. */
export function fixtureScreens(): Promise<readonly FixtureScreen[]> {
  replayed ??= replayAll();
  return replayed;
}

export async function fixtureScreen(label: string): Promise<FixtureScreen> {
  const found = (await fixtureScreens()).find((screen) => screen.label === label);
  if (!found) throw new Error(`no Claude Code screen fixture ${label}`);
  return found;
}

/* Claude Code 2.1.348's permission dialog over a box that holds text
   (askOverTextScreen), from one launch recorded at 120x32 through a Python
   pty, in a default permission mode launch with the same flags: `words`, the
   user's ASK_OVER_TEXT_WORDS typed while a Bash call was on its way to its
   ask, and `cleared`, the screen after one Ctrl+U, where the dialog took
   the box's place. ask-over-text-2.1.348.ansi is cut after `cleared`. */
export const ASK_OVER_TEXT_WORDS = 'Reply with the single word QUEUED.';
const ASK_OVER_TEXT_OFFSETS = { words: 6953, cleared: 7641 } as const;

export function askOverTextScreen(state: keyof typeof ASK_OVER_TEXT_OFFSETS): Promise<ScreenSnapshot> {
  const raw = readFileSync(join(DIR, 'claude-screens', 'ask-over-text-2.1.348.ansi'));
  return renderScreen(120, 32, raw.subarray(0, ASK_OVER_TEXT_OFFSETS[state]));
}

/* Claude Code 2.1.350's prompt suggestion (suggestionScreen), from one launch
   at each size, recorded through a Python pty with
   CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1 in a folder of five one-word files.
   Claude Code drew no suggestion after the first turns, and drew
   SUGGESTION_TEXT dim after the fourth: `suggestion`. Then Tab took it into
   the box (`tab_accepted`), Ctrl+U cleared the box and the suggestion showed
   again (`tab_cleared`), `@` opened the file list (`at_menu`), Ctrl+U
   closed it (`at_cleared`), and the user typed SUGGESTION_DRAFT (`draft`).
   Each file is cut after `draft`. */
export const SUGGESTION_TEXT = 'show me how to create one on a new branch';
export const SUGGESTION_DRAFT = 'fix the';
const SUGGESTION_OFFSETS = {
  '100x30': { suggestion: 43355, tab_accepted: 43485, tab_cleared: 43654, at_menu: 45019, at_cleared: 45446, draft: 45847 },
  '120x32': { suggestion: 45808, tab_accepted: 45938, tab_cleared: 46107, at_menu: 47475, at_cleared: 47918, draft: 48319 },
} as const;
export type SuggestionSize = keyof typeof SUGGESTION_OFFSETS;
export type SuggestionState = keyof (typeof SUGGESTION_OFFSETS)['100x30'];
export const SUGGESTION_SIZES = Object.keys(SUGGESTION_OFFSETS) as SuggestionSize[];

export function suggestionScreen(size: SuggestionSize, state: SuggestionState): Promise<ScreenSnapshot> {
  const [cols, rows] = size.split('x').map(Number);
  const raw = readFileSync(join(DIR, 'claude-screens', `suggestion-2.1.350-${size}.ansi`));
  return renderScreen(cols, rows, raw.subarray(0, SUGGESTION_OFFSETS[size][state]));
}

/* A take-back key round 10 recorded, replayed: the screen right before it
   and every 100 ms after it for 2 s (`after[0]` at 100 ms). */
export interface TakeBackKeyScreens {
  readonly label: string;
  readonly key: TakeBackKeyName;
  readonly note: string;
  readonly message: readonly ScreenMessagePart[];
  readonly truth: 'restored' | 'not_restored' | null;
  readonly before: ScreenSnapshot;
  readonly after: readonly ScreenSnapshot[];
}

/* Replays one session's output once, in order, and reads the screen at each
   offset asked. */
async function screensAt(session: TakeBackKeySession, offsets: readonly number[]): Promise<Map<number, ScreenSnapshot>> {
  const raw = readFileSync(join(DIR, 'claude-screens', session.file));
  const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
  const screens = new Map<number, ScreenSnapshot>();
  let written = 0;
  for (const offset of [...new Set(offsets)].sort((a, b) => a - b)) {
    await new Promise<void>((resolve) => terminal.write(raw.subarray(written, offset), resolve));
    written = offset;
    screens.set(offset, snapshotOf(terminal));
  }
  terminal.dispose();
  return screens;
}

async function replayKeys(): Promise<TakeBackKeyScreens[]> {
  const out: TakeBackKeyScreens[] = [];
  for (const session of SCREEN_MANIFEST.take_back_keys) {
    const screens = await screensAt(session, session.keys.flatMap((key) => [key.offset, ...key.after]));
    for (const key of session.keys) {
      out.push({
        label: key.label, key: key.key, note: key.note, message: key.message, truth: key.truth,
        before: screens.get(key.offset)!, after: key.after.map((offset) => screens.get(offset)!),
      });
    }
  }
  return out;
}

let replayedKeys: Promise<TakeBackKeyScreens[]> | null = null;

/* Every take-back key round 10 recorded, replayed once per test file. */
export function takeBackKeyScreens(): Promise<readonly TakeBackKeyScreens[]> {
  replayedKeys ??= replayKeys();
  return replayedKeys;
}

/* A plain input box holding `input`, with the footer's dim hint, for a fake
   terminal whose screen only needs to read clear or hold text. */
export function inputScreen(input: string, cols = 40): ScreenSnapshot {
  return transcriptScreen([], input, cols);
}

/* The same box under transcript rows, as a screen at a take-back key shows
   a prompt row and what its turn drew. A box of more than one line holds
   each later line indented, and `label` names its top rule. */
export function transcriptScreen(above: readonly string[], input = '', cols = 40, label?: string): ScreenSnapshot {
  const rule = [{ text: '─'.repeat(cols), dim: false }];
  const top = label === undefined ? rule : [{ text: `── ${label} ${'─'.repeat(Math.max(2, cols - label.length - 4))}`, dim: false }];
  const [first, ...more] = input.split('\n');
  return {
    cols,
    rows: [
      ...above.map((text) => [{ text, dim: false }]),
      top, [{ text: `❯ ${first}`, dim: false }], ...more.map((text) => [{ text: `  ${text}`, dim: false }]),
      rule, [{ text: '  ? for shortcuts', dim: true }],
    ],
  };
}

/* A box taller than the screen, whose top rule and glyph row scrolled off:
   its last lines, indented, then its bottom rule and the footer. */
export function tallBoxScreen(lines: readonly string[], cols = 40): ScreenSnapshot {
  return {
    cols,
    rows: [
      ...lines.map((text) => [{ text: `  ${text}`, dim: false }]),
      [{ text: '─'.repeat(cols), dim: false }], [{ text: '  ? for shortcuts', dim: true }],
    ],
  };
}
