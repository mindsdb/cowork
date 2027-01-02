import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Terminal } from '@xterm/headless';
import {
  SCREEN_TERMINAL_OPTIONS, findInputBox, snapshotOf, type ScreenMessagePart, type ScreenSnapshot,
} from '../../src/main/factory/claude-screen';
import type { EditorMode } from '../../src/main/factory/redirects';
import type { TrayScreenTurn } from '../../src/shared/factory-contract';

/*
 * Claude Code's screens for the screen check's tests
 * (src/main/factory/claude-screen.ts), from two sets of recordings, each
 * with its own manifest in src/main/factory/__fixtures__/ and its fixtures
 * in __fixtures__/claude-screens/.
 *
 * claude-screens.json (SCREEN_MANIFEST) pins Claude Code 2.1.337: 208
 * states in 21 recorded launches, one of them Claude Code 2.1.349's pickers
 * (below), 6 screens of captured text, and 54 take-back keys in 6 launches.
 * Each of its .ansi fixtures but pickers-2.1.349.ansi is the raw pty output
 * of one launch of the installed claude, recorded through tmux's pipe-pane
 * in a private tmux server (--setting-sources project,local,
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
 * The *-2.1.355-<cols>x<rows>.ansi recordings hold Claude Code 2.1.355's
 * dialogs that block the agent and the panels that don't (DialogRecording,
 * dialogScreen), for the agent-list poll's screen read (readScreenDialog).
 *
 * The .txt fixtures are tmux's captured text from round 6's live runs, for
 * layouts the recording didn't reach in its time: a teammate's dialog, a
 * labeled top rule, a recalled prompt, a question's review, vim's normal mode
 * after a submit, and teammates listed under the footer. They have no cell
 * attributes. A state's `check` gives the screen check's answer where it
 * differs from the truth, so a test can count the check's wrong answers both
 * ways.
 *
 * claude-screens-2.1.348.json (SCREEN_MANIFEST_348) pins Claude Code
 * 2.1.348: 3 launches with 50 states and 37 key draws, recorded on 16 Dec
 * 2026 through a Python pty that answered the terminal's queries as
 * xterm.js 5.5 does, with the hosted tab's added variables (its `how` gives
 * the flags), each launch in a fresh scratch project, cut after its last
 * kept state, with the scratch folder's path replaced by one of the same
 * length. Each offset is the end of a frame Claude Code drew.
 * c348-trust-keys-100x30.ansi (auto mode) and c348-trust-keys-120x32.ansi
 * (manual mode) answer the folder trust dialog with Down then Enter, press
 * Down, Up, Ctrl+R and Ctrl+_ on the empty box with no panel under it, run
 * a turn that leaves a background shell running, and press Down on the
 * empty box, which moves focus to the footer's pill for the shell, then a
 * typed key, Enter, Up, a second Down and Esc there.
 * c348-pill-focus-100x30.ansi recalls the prompt with Up under a running
 * turn, and with the pill focused tries a typed chunk, a bracketed paste,
 * Up, a second Down and Ctrl+R. The manifest gives each state as
 * claude-screens.json does, with each launch's --permission-mode, and its
 * `key_draws` give each Down, Up, Ctrl+R and Ctrl+_, which the key log
 * (redirects.ts) records as a `recalled` dirty key: the frame end right
 * before the key, and each frame end after it that changed the screen,
 * with its time since the key.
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

/* A fixture file in claude-screens/ and the terminal it was recorded in:
   its size and the launch's editor mode. */
interface RecordedTerminal {
  readonly file: string;
  readonly cols: number;
  readonly rows: number;
  readonly editor_mode: EditorMode;
}

interface FixtureSession extends RecordedTerminal {
  readonly states: readonly FixtureState[];
}

interface CapturedText extends RecordedTerminal, ScreenAnswer {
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

interface TakeBackKeySession extends RecordedTerminal {
  readonly keys: readonly FixtureTakeBackKey[];
}

interface Manifest {
  readonly claude_code: string;
  readonly sessions: readonly FixtureSession[];
  readonly captured_text: readonly CapturedText[];
  readonly take_back_keys: readonly TakeBackKeySession[];
}

/* A Claude Code 2.1.348 launch: its states, and its --permission-mode,
   where `default` is manual mode. */
interface FixtureSession348 extends FixtureSession {
  readonly permission_mode: 'auto' | 'default';
}

/* A frame end after a recorded key, and its time since the key's write to
   the pty. */
interface KeyFrame {
  readonly ms: number;
  readonly offset: number;
}

/* A key the key log records as a `recalled` dirty key, recorded on Claude
   Code 2.1.348: the frame end right before it, and each frame end after it
   that changed the screen. */
interface KeyDraw {
  readonly label: string;
  readonly key: 'down' | 'up' | 'ctrl_r' | 'ctrl_underscore';
  readonly before: number;
  readonly after: readonly KeyFrame[];
}

interface KeyDrawSession extends RecordedTerminal {
  readonly keys: readonly KeyDraw[];
}

interface Manifest348 {
  readonly claude_code: string;
  readonly sessions: readonly FixtureSession348[];
  readonly key_draws: readonly KeyDrawSession[];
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
export const SCREEN_MANIFEST_348 = JSON.parse(readFileSync(join(DIR, 'claude-screens-2.1.348.json'), 'utf8')) as Manifest348;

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

/* One launch's states, each replayed from the launch's start. */
async function replaySession(session: FixtureSession): Promise<FixtureScreen[]> {
  const out: FixtureScreen[] = [];
  const raw = readFileSync(join(DIR, 'claude-screens', session.file));
  for (const state of session.states) {
    out.push({
      label: state.label, editorMode: session.editor_mode, truth: state, turn: state.turn, check: state.check ?? state,
      key: state.key, takeBack: state.take_back, message: state.message,
      screen: await renderScreen(session.cols, session.rows, raw.subarray(0, state.offset)),
    });
  }
  return out;
}

async function replayAll(): Promise<FixtureScreen[]> {
  const out: FixtureScreen[] = [];
  for (const session of SCREEN_MANIFEST.sessions) out.push(...await replaySession(session));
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

/* Every state claude-screens.json gives, replayed once per test file. */
export function fixtureScreens(): Promise<readonly FixtureScreen[]> {
  replayed ??= replayAll();
  return replayed;
}

export async function fixtureScreen(label: string): Promise<FixtureScreen> {
  const found = (await fixtureScreens()).find((screen) => screen.label === label);
  if (!found) throw new Error(`no Claude Code screen fixture ${label}`);
  return found;
}

async function replay348(): Promise<FixtureScreen[]> {
  const out: FixtureScreen[] = [];
  for (const session of SCREEN_MANIFEST_348.sessions) out.push(...await replaySession(session));
  return out;
}

let replayed348: Promise<FixtureScreen[]> | null = null;

/* Every Claude Code 2.1.348 state, replayed once per test file. */
export function fixtureScreens348(): Promise<readonly FixtureScreen[]> {
  replayed348 ??= replay348();
  return replayed348;
}

export async function fixtureScreen348(label: string): Promise<FixtureScreen> {
  const found = (await fixtureScreens348()).find((screen) => screen.label === label);
  if (!found) throw new Error(`no Claude Code 2.1.348 screen fixture ${label}`);
  return found;
}

/* A recorded Claude Code 2.1.348 key, replayed: the screen right before it,
   and at each frame end after it that changed the screen (`after[0]` the
   first). */
export interface KeyDrawScreens {
  readonly label: string;
  readonly editorMode: EditorMode;
  readonly before: ScreenSnapshot;
  readonly after: readonly ScreenSnapshot[];
}

export async function keyDrawScreens(label: string): Promise<KeyDrawScreens> {
  for (const session of SCREEN_MANIFEST_348.key_draws) {
    const key = session.keys.find((each) => each.label === label);
    if (!key) continue;
    const screens = await screensAt(session, [key.before, ...key.after.map((frame) => frame.offset)]);
    return {
      label, editorMode: session.editor_mode,
      before: screens.get(key.before)!, after: key.after.map((frame) => screens.get(frame.offset)!),
    };
  }
  throw new Error(`no Claude Code 2.1.348 key draw ${label}`);
}

/* Claude Code 2.1.348's permission dialog over a box that holds text
   (askOverTextScreen), from one launch recorded at 120x32 through a Python
   pty, in a default permission mode launch with the same flags: `words`, the
   user's ASK_OVER_TEXT_WORDS typed while a Bash call was on its way to its
   ask; `emptied`, the frame right after one Ctrl+U, where the dialog still
   sat over the emptied box with "You can answer in a moment" under it; and
   `cleared`, the next frame, where the dialog took the box's place.
   ask-over-text-2.1.348.ansi is cut after `cleared`. */
export const ASK_OVER_TEXT_WORDS = 'Reply with the single word QUEUED.';
const ASK_OVER_TEXT_OFFSETS = { words: 6953, emptied: 7194, cleared: 7641 } as const;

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

/* Claude Code 2.1.355's dialogs that block the agent (dialogScreen): each
   file is the raw pty output of one launch, from its spawn to the frame end
   that drew the last dialog it holds, recorded on 22 Dec 2026 through a
   Python pty (TERM=xterm-256color, answering the cursor position and device
   attributes queries) in a scratch project outside any repository, with
   Haiku and hooks that only log, and with the scratch folder's path
   replaced by one of the same length. Each is at 120x32 unless its name
   gives 100x24 or 60x24 (DialogSize). `mcp-permission-held` is the permission dialog
   of a claude.ai connector's read tool (Claude Docs' guide) while a
   PermissionRequest hook held it; `mcp-permission-write` the dialog of the
   same connector's write tool (Claude Docs' create); `mcp-permission-rui`
   the dialog of a stdio MCP tool marked requiresUserInteraction, which
   offers no lasting allow; `bash-permission` a Bash command's dialog; and
   `elicitation` an MCP server's request for input.

   The both-ways measurement's recordings of 22 Dec 2026, each cut at the
   frame end of its last case (DIALOG_OFFSETS gives each case's frame end):
   `askuserquestion-proceed` AskUserQuestion asking "Do you want to
   proceed?", one question and then two; `unknown-headers` WebSearch's
   dialog under "Tool use", NotebookEdit's under "Edit notebook", Read's
   under "Read file" for a file outside the project, and a background
   agent's Bash dialog, whose header row ends in a key hint;
   `tall-write-edit` a Write and an Edit dialog taller than the screen, at
   both sizes, with the Edit dialog's one frame that still drew its header;
   `tall-bash` a Bash dialog of 40 command rows, at both sizes; and
   `slash-panels-idle` and `slash-panels-busy` the panels /mcp,
   /permissions, /hooks, /resume, /memory, /config (/status), /plugin and
   /export open over an idle agent, and /permissions, /hooks, /resume,
   /memory and /config over one that runs `sleep`.

   The both-ways critic's recordings of 23 Dec 2026, cut the same way:
   `overwrite` Write over a file that exists, its " Overwrite file" dialog
   over a 3-line file with the header on the screen and over a 60-line file
   with the header pushed off the top at 120x32, and over the 60-line file
   at 100x24; and `mcp-panel-views` the views /mcp opens from its server
   list, each server's detail view (a claude.ai connector, a plugin's
   server signed in and one not signed in, a failed stdio server, a
   connected HTTP server, a disabled server, a failed HTTP server and a
   connected stdio server) and the claude.ai connector's tool list and the
   detail view of one of its tools.

   The both-ways critic's third recording of 23 Dec 2026, cut at the frame
   end of its Write dialog: `narrow-wrap` at 60x24, an Edit and then a Write
   of files whose long names wrap each dialog's question onto a second row,
   cut mid-name where the row ends, as " Do you want to make this edit to
   a_quite_long_file_name_fo" over " r_the_wrapped_question_probe_number_one.
   txt?".

   The both-ways critic's fourth recordings of 23 Dec 2026, cut at the frame
   end of their last case: `narrow-long-names` at 29x30 and 40x30, an Edit,
   a Write that creates and a Write that overwrites, each of a file whose
   name of 100 characters or more wraps the question onto five or six rows,
   and then an MCP tool's dialog, whose " <server> — <tool> Tool: (MCP)" row
   the window cuts with "…"; `teammate` at 29x30 and 40x30, a teammate's Edit
   and Bash dialogs, whose header 29 columns draw in two columns, " Edit
   · from the worker3" over " file    agent"; and `tall-bash-emdash` at
   100x24, Bash dialogs taller than the screen whose rules quote " — " in
   single quotes, " … touch 'tall — 1.txt', … commands in", and offer
   Claude Code 2.1.355's newer words, " Yes, and don’t ask again for: git
   commit *".

   The both-ways measurement's recording r01-transcript-prose of 22 Dec
   2026, cut at the frame end where the input box shows again:
   `transcript-view`, Ctrl+O's transcript view over a turn that runs `sleep
   8` and then answers, its banner under its rule, "  working · Showing
   detailed transcript · ctrl+o to toggle · ctrl+e to show all", and once
   the turn ended "  Showing detailed transcript · ctrl+o to toggle · ctrl+e
   to show all" with "verbose" at the row's end. */
export type DialogRecording = 'mcp-permission-held' | 'mcp-permission-write' | 'mcp-permission-rui' | 'bash-permission' | 'elicitation'
  | 'askuserquestion-proceed' | 'unknown-headers' | 'tall-write-edit' | 'tall-bash' | 'slash-panels-idle' | 'slash-panels-busy'
  | 'overwrite' | 'mcp-panel-views' | 'narrow-wrap' | 'narrow-long-names' | 'teammate' | 'tall-bash-emdash' | 'transcript-view';
export type DialogSize = '120x32' | '100x24' | '60x24' | '40x30' | '29x30';

/* Each case's frame end in its recording, at each size it was recorded at. */
export const DIALOG_OFFSETS = {
  askuserquestion: { one: 10710, two: 22621 },
  unknownHeaders: { webSearch: 18452, notebookEdit: 35727, read: 48655, backgroundBash: 89219 },
  tallWriteEdit: {
    '120x32': { write: 12401, editHeader: 33941, edit: 48883 },
    '100x24': { write: 13187, editHeader: 33205, edit: 46492 },
  },
  slashPanelsIdle: { mcp: 11820, permissions: 22137, hooks: 43977, resume: 54507, memory: 64517, config: 75584, plugin: 95909, export: 108518 },
  slashPanelsBusy: { permissions: 36402, hooks: 58483, resume: 69014, memory: 78891 },
  overwrite: {
    '120x32': { header: 19492, headerOff: 61724 },
    '100x24': { headerOff: 38731 },
  },
  mcpPanelViews: {
    claudeAi: 9228, toolList: 9891, toolDetail: 10196, pluginSignedIn: 14009, pluginNotSignedIn: 15781, failedStdio: 17691,
    connectedHttp: 19491, disabled: 21084, failedHttp: 22893, connectedStdio: 24533,
  },
  /* The Edit dialog's first frame and the frame that drew its diff, and the
     Write dialog's frame. */
  narrowWrap: { edit: 22350, editDiff: 23694, write: 41098 },
  /* Each dialog's first frame, the Edit dialog's next frame, and the MCP
     dialog's first and last frames. */
  narrowLongNames: {
    '29x30': { edit: 18430, editNext: 19378, create: 36496, overwrite: 59672, mcp: 71986, mcpLast: 72403 },
    '40x30': { edit: 21681, editNext: 22668, create: 40503, overwrite: 69374, mcp: 82574, mcpLast: 82974 },
  },
  /* The teammate's Edit dialog, at 29 columns also the frame that drew its
     diff, and its Bash dialog. */
  teammate: {
    '29x30': { edit: 20025, editDiff: 20893, bash: 24033 },
    '40x30': { edit: 22639, bash: 26866 },
  },
  /* The rule that quotes " — ", and the rule in the newer words. */
  tallBashEmdash: { quoted: 18066, newerWords: 39075 },
  /* The running turn's last frame before Ctrl+O, the view's first frame
     over the running turn, and its last frame once the turn ended (r01
     frames 290, 291 and 313). */
  transcriptView: { before: 16904, working: 17577, done: 21226 },
} as const;

/* A dialog recording's bytes, and its screen at the end or at `offset`. */
export function dialogRecording(recording: DialogRecording, size: DialogSize = '120x32'): Buffer {
  return readFileSync(join(DIR, 'claude-screens', `${recording}-2.1.355-${size}.ansi`));
}

export function dialogScreen(recording: DialogRecording, offset?: number, size: DialogSize = '120x32'): Promise<ScreenSnapshot> {
  const raw = dialogRecording(recording, size);
  const [cols, rows] = size.split('x').map(Number);
  return renderScreen(cols, rows, offset === undefined ? raw : raw.subarray(0, offset));
}

/* A dialog recording's screen at each synchronized-output end
   (ESC [ ? 2026 l), with that frame end's offset, written to one terminal
   in order. */
export async function dialogFrameScreens(recording: DialogRecording, size: DialogSize = '120x32'): Promise<readonly { end: number; screen: ScreenSnapshot }[]> {
  const raw = dialogRecording(recording, size);
  const [cols, rows] = size.split('x').map(Number);
  const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols, rows });
  const frameEnd = '\x1b[?2026l';
  const frames: { end: number; screen: ScreenSnapshot }[] = [];
  let from = 0;
  for (let at = raw.indexOf(frameEnd); at !== -1; at = raw.indexOf(frameEnd, at + 1)) {
    const end = at + frameEnd.length;
    await new Promise<void>((done) => { terminal.write(raw.subarray(from, end), done); });
    from = end;
    frames.push({ end, screen: snapshotOf(terminal) });
  }
  terminal.dispose();
  return frames;
}

/* Claude Code 2.1.355's own recap under a finished turn, one launch each in
   manual mode, in auto mode and with vim keys, recorded through a Python pty
   at 100x30 with focus reported, and with the scratch folder's path and the
   user's name replaced by ones of the same length. After three turns the
   terminal reported focus out, and about three minutes later Claude Code drew
   the recap with no key pressed, over a box that held a dim prompt suggestion
   in auto mode and in vim. Each file ends on that screen. A typed /recap
   draws no such row: it shows an ordinary prompt and its answer. */
export const RECAP_MODES = ['manual', 'auto', 'vim'] as const;
export type RecapMode = (typeof RECAP_MODES)[number];

export function recapScreen(mode: RecapMode): Promise<ScreenSnapshot> {
  return renderScreen(100, 30, readFileSync(join(DIR, 'claude-screens', `recap-${mode}-2.1.355.ansi`)));
}

/* Claude Code's prompt suggestion under its own block cursor
   (blockCursorScreen). Claude Code draws that cursor, one inverse cell that
   isn't dim, when it doesn't use the terminal's, as in a config folder that
   isn't signed in to Anthropic (a Claude · MindsHub agent's): over a
   placeholder or a suggestion, the cell holds the dim text's first
   character. Each recording is one launch through node-pty with an xterm.js
   headless terminal answering its queries, focus reported, and
   CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1 and
   CLAUDE_CODE_DISABLE_FEATURE_FLAGS=1, in a folder of five one-word files.
   `placeholder` is the launch's "Try ..." box and `empty` the box after the
   first turn. After a later turn, the third to the sixth, Claude Code drew
   `suggestion`. Then the
   tab lost focus, which takes the cursor cell away (`focus_out`), and got
   it back (`focus_in`); the user typed the suggestion's first character
   (`typed_first`), pressed Ctrl+A, which puts the cursor on it
   (`home_first`), and cut it with Ctrl+K (`cleared_first`); Tab took the
   suggestion into the box (`tab_accepted`), Ctrl+A put the cursor on its
   first character (`tab_home`) and Ctrl+K cut it (`tab_cleared`); `@`
   opened the file list (`at_menu`), Ctrl+U closed it (`at_cleared`), and
   the user typed SUGGESTION_DRAFT (`draft`). Each file is cut after
   `draft`. */
export type BlockCursorState =
  | 'placeholder' | 'empty' | 'suggestion' | 'focus_out' | 'focus_in' | 'typed_first' | 'home_first' | 'cleared_first'
  | 'tab_accepted' | 'tab_home' | 'tab_cleared' | 'at_menu' | 'at_cleared' | 'draft';

export interface BlockCursorRecording {
  readonly name: string;
  readonly file: string;
  readonly cols: number;
  readonly rows: number;
  readonly suggestion: string;
  readonly offsets: Readonly<Record<BlockCursorState, number>>;
}

export const BLOCK_CURSOR_RECORDINGS: readonly BlockCursorRecording[] = [
  {
    name: '2.1.350 at 100x30', file: 'suggestion-block-2.1.350-100x30.ansi', cols: 100, rows: 30, suggestion: 'And how do I lock one?',
    offsets: {
      placeholder: 1428, empty: 9591, suggestion: 45523, focus_out: 45577, focus_in: 45619, typed_first: 45665, home_first: 45710,
      cleared_first: 45772, tab_accepted: 45837, tab_home: 45888, tab_cleared: 45950, at_menu: 47091, at_cleared: 47480, draft: 47784,
    },
  },
  {
    name: '2.1.350 at 120x32', file: 'suggestion-block-2.1.350-120x32.ansi', cols: 120, rows: 32, suggestion: 'now show how to create one',
    offsets: {
      placeholder: 1552, empty: 8765, suggestion: 35235, focus_out: 35289, focus_in: 35331, typed_first: 35377, home_first: 35422,
      cleared_first: 35488, tab_accepted: 35557, tab_home: 35608, tab_cleared: 35674, at_menu: 36818, at_cleared: 37227, draft: 37531,
    },
  },
  {
    name: '2.1.351 at 100x30', file: 'suggestion-block-2.1.351-100x30.ansi', cols: 100, rows: 30, suggestion: 'show the command to create one',
    offsets: {
      placeholder: 1439, empty: 9456, suggestion: 25737, focus_out: 25791, focus_in: 25833, typed_first: 25879, home_first: 25924,
      cleared_first: 25994, tab_accepted: 26067, tab_home: 26118, tab_cleared: 26188, at_menu: 27329, at_cleared: 27726, draft: 28030,
    },
  },
  {
    name: '2.1.351 at 120x32', file: 'suggestion-block-2.1.351-120x32.ansi', cols: 120, rows: 32, suggestion: 'Now show the command to add one',
    offsets: {
      placeholder: 1538, empty: 10031, suggestion: 28083, focus_out: 28137, focus_in: 28179, typed_first: 28225, home_first: 28270,
      cleared_first: 28341, tab_accepted: 28415, tab_home: 28466, tab_cleared: 28537, at_menu: 29681, at_cleared: 33488, draft: 33792,
    },
  },
];

export function blockCursorScreen(recording: BlockCursorRecording, state: BlockCursorState): Promise<ScreenSnapshot> {
  const raw = readFileSync(join(DIR, 'claude-screens', recording.file));
  return renderScreen(recording.cols, recording.rows, raw.subarray(0, recording.offsets[state]));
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
async function screensAt(session: RecordedTerminal, offsets: readonly number[]): Promise<Map<number, ScreenSnapshot>> {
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

/* Claude Code 2.1.348's warning that CLAUDE_CONFIG_DIR is set, up to the
   config folder's path. A MindsHub tab sets CLAUDE_CONFIG_DIR, and so can
   the user for a tab outside MindsHub, so its footer shows the warning over
   the mode line. */
export const CONFIG_DIR_WORDS = '⚠ ~/.claude/CLAUDE.md and ~/.claude/rules no longer load here because CLAUDE_CONFIG_DIR is set · to keep using CLAUDE.md, add @~/.claude/CLAUDE.md to';
/* Config folders Cowork launches a MindsHub tab with, as Claude Code prints
   them under the home folder: a MindsHub project's folder in a named dev
   run's Cowork home and in a release's. */
export const DEV_RUN_FOLDER = '~/.cowork-factory-test/claude-mindshub/00000000-0000-4000-8000-000000000000';
export const RELEASE_FOLDER = '~/.cowork/claude-mindshub/00000000-0000-4000-8000-000000000000';

export function configDirWarning(folder: string, words = CONFIG_DIR_WORDS): string {
  return `${words} ${folder}/CLAUDE.md`;
}

/* The warning's rows as Claude Code 2.1.348 wraps them at `cols` columns,
   which reproduces the rows a named dev run's MindsHub tab drew
   (claude-screen.test.ts's CONFIG_DIR_WARNING_DRAWN): wrap-ansi's word wrap
   with hard cuts and no trim, four columns under the width, then each row
   indented two blanks with its edge blanks dropped. A word after a full
   row starts its row after a blank, so a word longer than a row cut there
   fills one column less of it. A word longer than a row starts on the row
   it follows unless starting on the next row saves a cut. */
export function warningRows(text: string, cols: number): string[] {
  const width = cols - 4;
  const rows: string[] = [];
  let row = '';
  for (const [index, word] of text.split(' ').entries()) {
    if (index > 0) {
      if (row.length >= width) {
        rows.push(row);
        row = '';
      }
      row += ' ';
    }
    if (word.length > width) {
      const cutsFromHere = 1 + Math.floor((word.length - (width - row.length) - 1) / width);
      const cutsFromNext = Math.floor((word.length - 1) / width);
      if (cutsFromNext < cutsFromHere) {
        rows.push(row);
        row = '';
      }
      let rest = word;
      while (row.length + rest.length > width) {
        const cut = width - row.length;
        rows.push(row + rest.slice(0, cut));
        rest = rest.slice(cut);
        row = '';
      }
      row += rest;
    } else {
      if (row.length + word.length > width) {
        rows.push(row);
        row = '';
      }
      row += word;
    }
  }
  rows.push(row);
  return rows.map((each) => `  ${each.trim()}`);
}

/* A recorded screen with `rows` drawn under the box: right under its
   bottom rule, over the rows there, or after the last row of text. */
export function withRowsUnderBox(screen: ScreenSnapshot, rows: readonly string[], at: 'over' | 'after'): ScreenSnapshot {
  const texts = screen.rows.map((row) => row.map((run) => run.text).join('').trimEnd());
  const { bottom } = findInputBox(texts, screen.cols)!;
  let last = texts.length - 1;
  while (last > bottom && texts[last] === '') last -= 1;
  const y = at === 'over' ? bottom + 1 : last + 1;
  return { cols: screen.cols, rows: [...screen.rows.slice(0, y), ...rows.map((text) => [{ text, dim: false }]), ...screen.rows.slice(y)] };
}
