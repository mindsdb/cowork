import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Terminal } from '@xterm/headless';
import type { TrayScreenTurn } from '../../src/shared/factory-contract';
import { SCREEN_TERMINAL_OPTIONS, snapshotOf, type ScreenSnapshot } from '../../src/main/factory/claude-screen';
import { followScreenMarks, readCodexComposer } from '../../src/main/factory/codex-screen';
import { PASTE_END, PASTE_START } from '../../src/main/factory/terminal-typing';

/*
 * Codex 0.178.0's screens for the Codex screen check's tests
 * (src/main/factory/codex-screen.ts).
 *
 * Each fixture in src/main/factory/__fixtures__/codex-screens/ is the raw pty
 * output of one launch of the installed codex, at the size its session names,
 * with the tab's TERM and COLORTERM and `--no-daemon` as a Cowork tab starts
 * it, in an empty CODEX_HOME whose model provider was a local fake Responses
 * API server and whose one MCP server, `notes`, asks before its tool runs.
 * The recorder answered the cursor-position, device-attributes and color
 * queries as a terminal would, and marked a state once the output had been
 * quiet for most of a second with no synchronized-output frame open, or for
 * a running turn, whose spinner never goes quiet, at the end of its last
 * frame. The scratch folder's path is replaced by one of the same length,
 * so each offset holds. A session recorded with another version names it in
 * `codex`. codex-screens.json gives each state's byte offset
 * and its truth: `clear` when a paste of Cowork's lands in an empty
 * composer, `ready` when Enter submits the composer's text as a message, and
 * `turn` where the screen shows it. A state's `check` gives the screen
 * check's answer where it differs from the truth, so a test counts the wrong
 * answers both ways.
 */

export interface CodexScreenAnswer {
  readonly clear: boolean;
  readonly ready: boolean;
}

interface FixtureState extends CodexScreenAnswer {
  readonly label: string;
  readonly offset: number;
  readonly note: string;
  readonly turn?: TrayScreenTurn;
  readonly check?: CodexScreenAnswer;
}

interface FixtureSession {
  readonly file: string;
  /* The version it was recorded with, where the manifest's differs. */
  readonly codex?: string;
  readonly cols: number;
  readonly rows: number;
  readonly states: readonly FixtureState[];
}

interface Manifest {
  readonly codex: string;
  readonly sessions: readonly FixtureSession[];
}

export interface CodexFixtureScreen {
  /* The session's file and the state's label, as `main-120x40.ansi#draft`. */
  readonly label: string;
  readonly screen: ScreenSnapshot;
  readonly truth: CodexScreenAnswer;
  readonly turn?: TrayScreenTurn;
  readonly check: CodexScreenAnswer;
}

const DIR = join(__dirname, '..', '..', 'src', 'main', 'factory', '__fixtures__');

export const CODEX_SCREEN_MANIFEST = JSON.parse(readFileSync(join(DIR, 'codex-screens.json'), 'utf8')) as Manifest;

/* The screen a headless terminal of the pty host's options, following the
   parser's marks as the pty host's mirror does, shows after `data`. */
export function renderCodexScreen(cols: number, rows: number, data: Uint8Array | string): Promise<ScreenSnapshot> {
  const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols, rows });
  const marks = followScreenMarks(terminal);
  return new Promise((resolve) => {
    terminal.write(data, () => {
      resolve(snapshotOf(terminal, marks));
      terminal.dispose();
    });
  });
}

let replayed: Promise<CodexFixtureScreen[]> | null = null;

async function replayAll(): Promise<CodexFixtureScreen[]> {
  const out: CodexFixtureScreen[] = [];
  for (const session of CODEX_SCREEN_MANIFEST.sessions) {
    const raw = readFileSync(join(DIR, 'codex-screens', session.file));
    for (const state of session.states) {
      out.push({
        label: `${session.file}#${state.label}`, truth: state, turn: state.turn, check: state.check ?? state,
        screen: await renderCodexScreen(session.cols, session.rows, raw.subarray(0, state.offset)),
      });
    }
  }
  return out;
}

/* Every recorded state, replayed once per test file. */
export function codexFixtureScreens(): Promise<readonly CodexFixtureScreen[]> {
  replayed ??= replayAll();
  return replayed;
}

export async function codexFixtureScreen(label: string): Promise<CodexFixtureScreen> {
  const found = (await codexFixtureScreens()).find((screen) => screen.label === label);
  if (!found) throw new Error(`no Codex screen fixture ${label}`);
  return found;
}

/* `screen`, a recorded state with an empty composer, with `text` in its
   composer's first row and the cursor after it: what Codex draws once a
   one-line paste of `text` landed there. */
export function codexComposerShowing(screen: ScreenSnapshot, text: string): ScreenSnapshot {
  const composer = readCodexComposer(screen);
  if (!composer || composer.text !== '') throw new Error('the screen shows no empty Codex composer');
  const row = `${composer.glyph} ${text}`;
  const rows = screen.rows.map((cells, y) => (y === composer.top ? [{ text: row.padEnd(screen.cols), dim: false }] : cells));
  return { ...screen, rows, cursor: { x: [...row].length, y: composer.top, shown: true } };
}

/* The text of Cowork's pastes since its last Enter, as a Codex composer
   holds it. */
export function codexPastedText(written: readonly string[]): string {
  return written.slice(written.lastIndexOf('\r') + 1)
    .map((data) => (data.startsWith(PASTE_START) ? data.slice(PASTE_START.length, -PASTE_END.length) : data)).join('');
}
