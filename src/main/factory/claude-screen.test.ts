import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ASK_OVER_TEXT_WORDS, SCREEN_MANIFEST, SUGGESTION_DRAFT, SUGGESTION_SIZES, SUGGESTION_TEXT, askOverTextScreen, fixtureScreen, fixtureScreens,
  inputScreen, renderScreen, suggestionScreen, tallBoxScreen, transcriptScreen,
} from '../../../tests/helpers/claudeScreens';
import {
  DIALOG_MARKERS,
  HOOKLESS_DIALOGS,
  boxStartOf,
  dialogHoldsSend,
  dialogOverTextShows,
  dialogShows,
  findInputBox,
  historyKeyRecalls,
  readBoxMessage,
  readBoxWords,
  readBoxWritten,
  readInputArea,
  readScreenTurn,
  readTakeBackScreen,
  readScreenVerdict,
  screenClear,
  screenMessage,
  screenReadyForEnter,
  screenTypable,
  stoppedEntries,
  stoppedEntryIs,
  toolMayAsk,
  type ScreenBlocker,
  type ScreenMessage,
  type ScreenMessagePart,
  type ScreenSnapshot,
} from './claude-screen';
import { skeletonOf } from './screen-skeleton';

/*
 * The screen check against Claude Code 2.1.337's own output: the recorded
 * launches and round 6's captured text that tests/helpers/claudeScreens.ts
 * replays, and a few drawn screens for the edges the recordings don't reach.
 * The drawn screens for DIALOG_MARKERS use rows the recordings show.
 */

const REPLAYED = fixtureScreens();

/* The recorded launches' folder, for the narrow ones claude-screens.json
   leaves out. */
const SCREENS_DIR = join(__dirname, '__fixtures__', 'claude-screens');

describe('the screen check on Claude Code 2.1.337 fixtures', () => {
  it('covers the states the live facts list', async () => {
    const labels = (await REPLAYED).map((replayed) => replayed.label);
    expect(SCREEN_MANIFEST.claude_code).toBe('2.1.337');
    expect(labels).toEqual(expect.arrayContaining([
      'idle-empty', 'draft', 'multiline-draft', 'queued-under-turn', 'running-empty', 'bash-dialog', 'ask-dialog',
      'auto-teach-dialog', 'shell-mode', 'vim-insert-empty', 'vim-normal-empty', 'rewind-list', 'shortcuts-help',
      'esc-again-hint', 'slash-menu', 'interrupted', 'pasted-placeholder', 'teammate-dialog', 'trust-dialog',
      'agents-view', 'agents-view-draft', 'auto-teach-dialog-drawing', 'history-search', 'at-menu', 'at-menu-closed',
      'wrap-draft', 'wrap-cu1', 'wrap-cu4', 'running-120', 'sl1-running-draft', 'sl2-running-draft', 'light-draft',
      'dark-draft', 'team-listed-draft', 'team-focused', 'tall-120x32-3-before-enter', 'tall-120x32-5-before-enter',
      'tall-100x24-3-before-enter', 'tall-100x24-5-before-enter', 'sn-stream-draft-2', 'sv-stream-insert-2',
      'sn-finished-draft', 'sn-history-nomatch', 'tb-fresh-before-esc', 'tb-text-before-esc', 'tb-tool-before-esc',
      'tb-queued-before-up', 'tb-slowhook-before-esc', 'tbq-queued-before-esc', 'tbq-drained-before-esc',
    ]));
  });

  it('reads each state as the table says: clear before typing, ready before Enter', async () => {
    const wrong = (await REPLAYED)
      .map((replayed) => ({
        label: replayed.label,
        read: {
          clear: screenClear(replayed.screen, replayed.editorMode),
          ready: screenReadyForEnter(replayed.screen, replayed.editorMode),
        },
        check: { clear: replayed.check.clear, ready: replayed.check.ready },
      }))
      .filter((reading) => reading.read.clear !== reading.check.clear || reading.read.ready !== reading.check.ready);
    expect(wrong).toEqual([]);
  });

  it('measures both ways: no false clear, no false ready and no false hold in 214 states', async () => {
    const replayed = (await REPLAYED).map((r) => ({
      label: r.label, truth: r.truth, clear: screenClear(r.screen, r.editorMode), ready: screenReadyForEnter(r.screen, r.editorMode),
    }));
    const falseClears = replayed.filter((r) => r.clear && !r.truth.clear).map((r) => r.label);
    const falseReady = replayed.filter((r) => r.ready && !r.truth.ready).map((r) => r.label);
    const falseHolds = replayed
      .filter((r) => (r.truth.clear && !r.clear) || (r.truth.ready && !r.ready))
      .map((r) => r.label);
    expect(replayed).toHaveLength(214);
    expect({ falseClears, falseReady, falseHolds }).toEqual({ falseClears: [], falseReady: [], falseHolds: [] });
  });

  it.each<[string, ScreenBlocker]>([
    ['auto-teach-dialog', 'dialog'],
    ['auto-teach-dialog-drawing', 'dialog'],
    ['bash-dialog', 'unrecognized'],
    ['ask-dialog', 'unrecognized'],
    ['dialog-over-typed', 'unrecognized'],
    ['teammate-dialog', 'unrecognized'],
    ['trust-dialog', 'unrecognized'],
    ['rewind-list', 'unrecognized'],
    ['shortcuts-help', 'menu'],
    ['slash-menu', 'menu'],
    ['agents-view', 'menu'],
    ['agents-view-draft', 'menu'],
    ['history-search', 'menu'],
    ['sn-history-search', 'menu'],
    ['sn-history-nomatch', 'menu'],
    ['at-menu', 'menu'],
    ['team-focused', 'menu'],
    ['team-focused-2', 'menu'],
    ['tall-120x32-5-tall-at-menu', 'menu'],
    ['tall-100x24-5-tall-at-menu', 'menu'],
    ['shell-mode', 'mode'],
    ['vim-normal-empty', 'insert_unseen'],
    ['vim-normal-draft', 'insert_unseen'],
    ['esc-again-hint', 'esc_hint'],
    ['tall-100x24-5-tall-esc-hint', 'esc_hint'],
  ])('blocks %s with %s', async (label, blocker) => {
    const replayed = await fixtureScreen(label);
    expect(readScreenVerdict(replayed.screen, replayed.editorMode)).toEqual({ kind: 'blocked', blocker });
  });

  it('reads the dim placeholder and the dim queue hint as an empty input', async () => {
    expect(readInputArea((await fixtureScreen('idle-empty')).screen)).toMatchObject({ glyph: '❯', text: '' });
    expect(readInputArea((await fixtureScreen('queued-under-turn')).screen)).toMatchObject({ glyph: '❯', text: '' });
  });

  it('reads a paste placeholder and every row of a multi-line input as text', async () => {
    expect(readInputArea((await fixtureScreen('pasted-placeholder')).screen)?.text)
      .toBe('Notes from the Library page: [Pasted text #1 +19 lines]');
    expect(readInputArea((await fixtureScreen('multiline-draft')).screen)?.text).toBe('draft alphaline one\nline two\nline three');
  });

  /* A later Claude Code may draw a paste's placeholder in another form. The
     box then holds words the screen check can't place, so it names the
     screen as one it doesn't recognize rather than as other words. */
  it('reads a paste placeholder of a form Claude Code 2.1.337 never draws as an unrecognized screen', () => {
    for (const input of ['Notes on the intro\n[Pasted #1 · 3 lines]', '[Pasted text #1 (3 lines)]', 'my draft [Pasted]']) {
      expect(readScreenVerdict(inputScreen(input, 80), 'normal'), input).toEqual({ kind: 'blocked', blocker: 'unrecognized' });
      expect(screenReadyForEnter(inputScreen(input, 80), 'normal'), input).toBe(false);
    }
    for (const input of ['Notes on the intro\n[Pasted text #1 +3 lines]', '[Pasted text #2]', 'a [Paste] of words', '[pasted text]']) {
      expect(readScreenVerdict(inputScreen(input, 80), 'normal'), input).toEqual({ kind: 'text', glyphShown: true });
    }
  });

  it('reads a box with a draft under a running turn as text, which is not clear (B4)', async () => {
    const replayed = await fixtureScreen('running-esc-esc-draft');
    expect(readScreenVerdict(replayed.screen, replayed.editorMode)).toEqual({ kind: 'text', glyphShown: true });
  });

  it('lets Send anyway type after a draft but never into a dialog, a menu or a mode', async () => {
    expect(screenTypable((await fixtureScreen('draft')).screen, 'normal')).toBe(true);
    expect(screenTypable((await fixtureScreen('idle-empty')).screen, 'normal')).toBe(true);
    for (const label of ['auto-teach-dialog', 'bash-dialog', 'slash-menu', 'shell-mode', 'esc-again-hint', 'agents-view-draft']) {
      const replayed = await fixtureScreen(label);
      expect(screenTypable(replayed.screen, replayed.editorMode), label).toBe(false);
    }
  });

  it('asks a vim launch for insert mode, and only a vim launch', async () => {
    const insert = await fixtureScreen('vim-insert-empty');
    expect(screenClear(insert.screen, 'vim')).toBe(true);
    const normal = await fixtureScreen('vim-normal-empty');
    expect(readScreenVerdict(normal.screen, 'vim')).toEqual({ kind: 'blocked', blocker: 'insert_unseen' });
    expect(screenClear(normal.screen, 'normal')).toBe(true);
    /* editor-mode.ts says unknown when it couldn't read the config, which
       may set vim, so the screen must show insert mode, and the blocker
       names the marker it didn't see. */
    expect(readScreenVerdict(normal.screen, 'unknown')).toEqual({ kind: 'blocked', blocker: 'insert_unseen' });
    expect(screenClear(insert.screen, 'unknown')).toBe(true);
    /* A box that hides the INSERT marker reads the same. */
    const hidden = { ...insert.screen, rows: insert.screen.rows.map((row) => row.map((run) => ({ ...run, text: run.text.replace('-- INSERT --', '            ') }))) };
    expect(readScreenVerdict(hidden, 'vim')).toEqual({ kind: 'blocked', blocker: 'insert_unseen' });
    expect(readScreenVerdict(hidden, 'unknown')).toEqual({ kind: 'blocked', blocker: 'insert_unseen' });
  });

  /* The agents view's box looks like the input box, but its Enter starts a
     new session, so each of its marks alone reads as a menu. */
  it("reads the agents view by its box's placeholder, the notice or header over it, or its footer's hints", async () => {
    const rule = '─'.repeat(40);
    const box = (input: string, above: string[] = [], below: string[] = ['  ⏸ manual mode on']) => renderScreen(
      40, 12, [...above, rule, `❯ ${input}`, rule, ...below].join('\r\n'),
    );
    expect(readScreenVerdict(await box(''), 'normal')).toEqual({ kind: 'clear' });
    for (const screen of [
      await box('describe a task for a new session'),
      await box('', ['  Your session moved to the background · esc returns to it']),
      await box('', ['▝▜██████▀  New sessions: Opus 5.5']),
      await box('draft', [], ['  enter to create · esc×2 to clear']),
      await box('', [], ['  enter to return · ? for shortcuts']),
      await box('', [], ['  space to reply']),
      await box('', [], ['  ctrl+x to remove']),
    ]) expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'blocked', blocker: 'menu' });
    const dimPlaceholder = await renderScreen(40, 6, [rule, '❯ \x1b[2mdescribe a task for a new session\x1b[22m', rule].join('\r\n'));
    expect(readInputArea(dimPlaceholder)).toMatchObject({ text: '', drawn: 'describe a task for a new session' });
    expect(readScreenVerdict(dimPlaceholder, 'normal')).toEqual({ kind: 'blocked', blocker: 'menu' });
  });

  it('reads no screen, and an empty one, as unrecognized', async () => {
    expect(readScreenVerdict(null, 'normal')).toEqual({ kind: 'blocked', blocker: 'unrecognized' });
    expect(readScreenVerdict(await renderScreen(100, 30, ''), 'normal')).toEqual({ kind: 'blocked', blocker: 'unrecognized' });
  });

  it('takes the lowest box, so a past box drawn into the transcript never counts', async () => {
    const rule = '─'.repeat(40);
    const screen = await renderScreen(40, 12, [
      rule, '❯ old words', rule, 'reply text', '', rule, '❯ ', rule, '  ⏸ manual mode on',
    ].join('\r\n'));
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
  });

  it('reads a rule under half the width, or a row of the box that is not indented, as no box', async () => {
    const short = '─'.repeat(19);
    expect(readInputArea(await renderScreen(40, 6, [short, '❯ ', short].join('\r\n')))).toBeNull();
    const rule = '─'.repeat(40);
    expect(readInputArea(await renderScreen(40, 6, [rule, '❯ one', 'two', rule].join('\r\n')))).toBeNull();
  });

  /* Claude Code 2.1.337's own launches, idle under the session name
     "coord-general" and under a name of 43 characters, and its trust prompt,
     each recorded through a pty of 30 rows into a headless terminal made as
     the pty host makes it, with the scratch folder's path and the plan's
     name replaced by text of the same length. Claude Code draws the labeled
     top rule across the full width, so at 29 columns "coord-general" leaves
     14 `─`, and the long name loses its end and every `─` before it. These
     launches stay out of claude-screens.json, whose states the release
     gate's base capture (fixtures/release-gate-base-f8d1bb394.json) lists
     one for one. */
  it.each<[string, number, string]>([
    ['narrow-29', 29, 'coord-general'],
    ['narrow-40', 40, 'coord-general'],
    ['narrow-80', 80, 'coord-general'],
    ['long-name-29', 29, 'coord-quarterly-planning-…'],
    ['long-name-80', 80, 'coord-quarterly-planning-notes-for-the-team'],
  ])('reads the idle box under a labeled top rule at the width Claude Code draws it (%s)', async (file, cols, label) => {
    const screen = await renderScreen(cols, 30, readFileSync(join(SCREENS_DIR, `${file}.ansi`)));
    expect(readInputArea(screen)).toMatchObject({ glyph: '❯', text: '', label });
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
    expect(dialogShows(screen)).toBe(false);
  });

  it('reads the trust prompt at 29 columns as no input box', async () => {
    const screen = await renderScreen(29, 30, readFileSync(join(SCREENS_DIR, 'trust-29.ansi')));
    expect(readInputArea(screen)).toBeNull();
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'blocked', blocker: 'unrecognized' });
    expect(dialogShows(screen)).toBe(true);
    expect(screenTypable(screen, 'normal')).toBe(false);
  });

  it('reads a labeled row with `─` under half the width as the top rule only across the full width, and never a row of the box', async () => {
    const rule = '─'.repeat(29);
    /* Up's recalled prompt at 29 columns holds nothing of Cowork's. */
    const recalled = await renderScreen(29, 6, [`─── History 28/28 ${'─'.repeat(11)}`, '❯ fix the test', rule, '  ⏸ manual mode on'].join('\r\n'));
    expect(readInputArea(recalled)?.label).toBe('History 28/28');
    expect(readBoxMessage(recalled, typedMessage('fix the test'))).toBe('not_held');
    expect(readInputArea(await renderScreen(29, 6, ['─── coord-general ─', '❯ ', rule].join('\r\n')))).toBeNull();
    /* A row of the box that ends in a blank and `─` at the last column. */
    const draft = await renderScreen(29, 6, [`${'─'.repeat(13)} coord-general ─`, '❯ words', `  ${'x'.repeat(25)} ─`, rule].join('\r\n'));
    expect(readScreenVerdict(draft, 'normal')).toEqual({ kind: 'text', glyphShown: true });
  });

  it("reads a dialog's padded row that ends in ` ─` as no rule, so a dialog taller than the screen shows no box while it draws", async () => {
    /* A Bash dialog taller than the screen, read before its question and
       choices draw: its top rule and title scrolled off, and a line of the
       command, which the dialog pads with one blank, ends in " ─" at the
       last column or holds `─` across half the row. */
    for (const line of [` ${'a'.repeat(37)} ─`, ` x ${'─'.repeat(30)}`]) {
      const screen = await renderScreen(40, 8, ['   echo one', '   echo two', line].join('\r\n'));
      expect(readInputArea(screen)).toBeNull();
      expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'blocked', blocker: 'unrecognized' });
      expect(screenReadyForEnter(screen, 'normal')).toBe(false);
      expect(dialogShows(screen)).toBe(true);
    }
  });

  it("reads a dialog's first rows under the transcript's indented rows as no box, so the dialog never reads as a tall box's footer while it draws", async () => {
    /* A Bash dialog's frame that redraws the whole screen, read between two
       of its chunks: the tool line's "Waiting…" row is the top row, the
       dialog's top rule and padded title and description show under it, and
       nothing shows under them yet, so no footer shows. A padded row among
       footer rows under the rule reads as a dialog's too. */
    const rule = '─'.repeat(60);
    for (const rows of [
      ['  ⎿  Waiting…', '', rule, ' Bash command', ' Create empty file q4-ran.txt'],
      ['  ⎿  Waiting…', '', rule, ' Bash command'],
      ['  ⎿  Waiting…', '', rule],
      ['      echo one', '      echo two)', '  ⎿  Waiting…', '', rule, ' Bash command', '', '  ⏸ manual mode on'],
    ]) {
      const screen = await renderScreen(60, 8, rows.join('\r\n'));
      expect(readInputArea(screen)).toBeNull();
      expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'blocked', blocker: 'unrecognized' });
      expect(screenReadyForEnter(screen, 'normal')).toBe(false);
      expect(dialogShows(screen)).toBe(true);
    }
    /* The same rows over the footer alone read as a box taller than the
       screen. */
    const tall = await renderScreen(60, 8, ['  ⎿  Waiting…', '', rule, '  ⏸ manual mode on'].join('\r\n'));
    expect(readInputArea(tall)?.glyph).toBeNull();
    expect(dialogShows(tall)).toBe(false);
  });

  it('counts the footer rows, so a fourth row of text under the box reads as a menu', async () => {
    const rule = '─'.repeat(40);
    const rows = [rule, '❯ ', rule, '  one', '  two', '  three'];
    expect(readScreenVerdict(await renderScreen(40, 10, rows.join('\r\n')), 'normal')).toEqual({ kind: 'clear' });
    expect(readScreenVerdict(await renderScreen(40, 10, [...rows, '  four'].join('\r\n')), 'normal'))
      .toEqual({ kind: 'blocked', blocker: 'menu' });
  });

  it("reads the rule the teach dialog draws under the footer as a dialog before the dialog's rows show (B1)", async () => {
    const drawing = await fixtureScreen('auto-teach-dialog-drawing');
    const below = readInputArea(drawing.screen)?.below ?? [];
    expect(below.some((row) => DIALOG_MARKERS.some((marker) => marker.test(row)))).toBe(false);
    expect(readScreenVerdict(drawing.screen, 'normal')).toEqual({ kind: 'blocked', blocker: 'dialog' });
  });

  /* Each marker on a row the recordings show (bash-dialog, ask-dialog,
     rewind-list, trust-dialog, teammate-dialog), drawn as the one row under
     a box. On the recorded screens these rows show with the box gone, or
     beside another marker, so the drawn screen is the test that fails
     without its marker. "-- VISUAL --" is Claude Code 2.1.337's footer
     indicator for vim's visual mode, from its strings. */
  it.each<[string, string]>([
    ['❯ 1. Yes', '/^\\s*❯\\s*\\d+\\.\\s/u'],
    ['Do you want to proceed?', '/Do you want to/iu'],
    ['Esc to cancel · Tab to amend', '/Esc to cancel/iu'],
    ['Enter to confirm', '/Enter to confirm/iu'],
    ['Enter to select', '/Enter to select/iu'],
    ['↑/↓ to navigate', '/to navigate/iu'],
    ['Bash command · from the worker3 agent', '/from the \\S+ agent/iu'],
    ['-- VISUAL --', '/-- VISUAL --/u'],
  ])('reads %s under the box as a dialog, by its marker alone', async (row, marker) => {
    expect(DIALOG_MARKERS.filter((each) => each.test(row)).map(String)).toEqual([marker]);
    const rule = '─'.repeat(40);
    const screen = await renderScreen(40, 8, [rule, '❯ ', rule, `  ${row}`].join('\r\n'));
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'blocked', blocker: 'dialog' });
  });

  it('reads a box taller than the screen as text for later writes and Enter, with no glyph row (D5)', async () => {
    for (const session of ['tall-120x32-3', 'tall-120x32-5', 'tall-100x24-3', 'tall-100x24-5']) {
      const before = await fixtureScreen(`${session}-before-enter`);
      expect(screenReadyForEnter(before.screen, 'normal'), session).toBe(true);
      expect(screenClear(before.screen, 'normal'), session).toBe(false);
    }
    const tall = await fixtureScreen('tall-100x24-5-before-enter');
    expect(readInputArea(tall.screen)?.glyph).toBeNull();
    expect(readScreenVerdict(tall.screen, 'normal')).toEqual({ kind: 'text', glyphShown: false });
    /* Send anyway never starts typing into a box whose glyph it can't see. */
    expect(screenTypable(tall.screen, 'normal')).toBe(false);
    expect(readScreenVerdict((await fixtureScreen('tall-120x32-3-before-enter')).screen, 'normal'))
      .toEqual({ kind: 'text', glyphShown: true });
  });

  it('reads an empty box taller than the screen, or indented rows with no text over a rule, as no input', async () => {
    const rule = '─'.repeat(40);
    expect(readScreenVerdict(await renderScreen(40, 4, ['', '', rule, '  ⏸ manual mode on'].join('\r\n')), 'normal'))
      .toEqual({ kind: 'blocked', blocker: 'unrecognized' });
    expect(readInputArea(await renderScreen(40, 4, ['not indented', '  two', rule, '  footer'].join('\r\n')))).toBeNull();
    expect(readInputArea(await renderScreen(40, 4, ['  one', '  two', rule].join('\r\n')))).toBeNull();
  });

  /* A wrong read is a turn the screen read against the recording's truth. A
     state with no positive sign reads null, which the send carries as no
     screen read; the list pins them. */
  it('reads the turn each recording shows only on a positive sign: 58 right, 16 unread, none wrong in 74', async () => {
    const replayed = (await REPLAYED).filter((r) => r.turn !== undefined && r.turn !== null);
    const reads = replayed.map((r) => ({ label: r.label, read: readScreenTurn(r.screen, r.editorMode), turn: r.turn }));
    expect(reads).toHaveLength(74);
    expect(reads.filter((r) => r.read !== null && r.read !== r.turn)).toEqual([]);
    expect(reads.filter((r) => r.read === null).map((r) => r.label)).toEqual([
      'sl1-idle-empty', 'sl1-draft', 'sl2-idle-empty', 'sl2-draft', 'light-draft', 'dark-draft', 'team-done',
      'sn-stream-draft-2', 'sn-stream-draft-3', 'sv-idle-insert', 'sv-stream-insert-2', 'sv-stream-insert-3',
      'tb-fresh-after-esc', 'tb-queued2-after-up', 'tb-slowhook-after-esc', 'tb-ctrlc-after',
    ]);
  });

  /* While a reply's text streams, Claude Code 2.1.337 drops its status row:
     under a draft the footer shows no hint, and vim's insert mode shows only
     -- INSERT --, so neither screen says the turn runs. Neither reads idle. */
  it('reads no turn for a streamed reply under a draft or in vim insert mode', async () => {
    for (const label of ['sn-stream-draft-2', 'sn-stream-draft-3', 'sv-stream-insert-2', 'sv-stream-insert-3']) {
      const replayed = await fixtureScreen(label);
      expect(readScreenTurn(replayed.screen, replayed.editorMode), label).toBeNull();
    }
  });

  it('reads working from the footer alone while a reply streams over an empty input', async () => {
    const replayed = await fixtureScreen('sn-stream-empty-3');
    expect(readInputArea(replayed.screen)?.above.some((row) => /…/u.test(row) && /^\S /u.test(row))).toBe(false);
    expect(readScreenTurn(replayed.screen, 'normal')).toBe('working');
  });

  it("reads idle from the finished turn's row over the box, with a draft, in vim and with a shell still running", async () => {
    for (const label of ['sn-finished-draft', 'sv-finished-normal', 'sv-finished-normal-2', 'tbq-after-esc']) {
      const replayed = await fixtureScreen(label);
      expect(readScreenTurn(replayed.screen, replayed.editorMode), label).toBe('idle');
    }
    const rule = '─'.repeat(60);
    const shell = await renderScreen(60, 8, [
      '✻ Brewed for 5s · done 1:24 AM · 1 shell still running', '', rule, '❯ ', rule, '  ⏸ manual mode on · 1 shell · ↓ to manage',
    ].join('\r\n'));
    expect(readScreenTurn(shell, 'normal')).toBe('idle');
    const long = await renderScreen(60, 8, ['✻ Worked for 1m 5s · done 4:49 AM', '', rule, '❯ draft', rule].join('\r\n'));
    expect(readScreenTurn(long, 'normal')).toBe('idle');
    /* A finished turn's row with the next prompt under it is history. */
    const next = await renderScreen(60, 8, ['✻ Worked for 9s · done 4:49 AM', '', '❯ next', '', rule, '❯ draft', rule].join('\r\n'));
    expect(readScreenTurn(next, 'normal')).toBeNull();
  });

  it('reads idle from "? for shortcuts" only outside vim and only under an empty input nothing blocks', async () => {
    const rule = '─'.repeat(40);
    const idle = await renderScreen(40, 6, [rule, '❯ ', rule, '  ⏸ manual mode on · ? for shortcuts'].join('\r\n'));
    expect(readScreenTurn(idle, 'normal')).toBe('idle');
    expect(readScreenTurn(idle, 'vim')).toBeNull();
    expect(readScreenTurn(idle, 'unknown')).toBeNull();
    const draft = await renderScreen(40, 6, [rule, '❯ words', rule, '  ⏸ manual mode on · ? for shortcuts'].join('\r\n'));
    expect(readScreenTurn(draft, 'normal')).toBeNull();
  });

  it("can't tell the turn with no box, a box taller than the screen, or a blocked screen with no sign", async () => {
    expect(readScreenTurn(null, 'normal')).toBeNull();
    expect(readScreenTurn((await fixtureScreen('slash-menu')).screen, 'normal')).toBeNull();
    expect(readScreenTurn((await fixtureScreen('bash-dialog')).screen, 'normal')).toBeNull();
    expect(readScreenTurn((await fixtureScreen('tall-100x24-5-before-enter')).screen, 'normal')).toBeNull();
    /* The history search blocks typing, but the finished turn's row over it still says the turn ended. */
    expect(readScreenTurn((await fixtureScreen('history-search')).screen, 'normal')).toBe('idle');
    const rule = '─'.repeat(40);
    const running = await renderScreen(40, 8, ['✶ Tinkering… (9s · ↓ 81 tokens)', '', rule, '❯ ', rule].join('\r\n'));
    expect(readScreenTurn(running, 'normal')).toBe('working');
    const done = await renderScreen(40, 8, ['✻ Churned for 9s', '', rule, '❯ ', rule].join('\r\n'));
    expect(readScreenTurn(done, 'normal')).toBe('idle');
  });

  it("keeps an unfocused teammate list's rows out of the footer, with or without a draft, and counts a focused one", async () => {
    expect(readScreenVerdict((await fixtureScreen('team-listed-draft')).screen, 'normal')).toEqual({ kind: 'text', glyphShown: true });
    const rule = '─'.repeat(40);
    const list = ['  ⏺ main', '  ◯ alpha  sleep', '  ◯ beta   sleep'];
    const draft = (rows: string[]) => renderScreen(40, 12, [rule, '❯ draft', rule, '  ⏸ manual mode on', '', ...rows].join('\r\n'));
    expect(readScreenVerdict(await draft(list), 'normal')).toEqual({ kind: 'text', glyphShown: true });
    /* The same rows with no lead row are no teammate list. */
    expect(readScreenVerdict(await draft(list.slice(1)), 'normal')).toEqual({ kind: 'text', glyphShown: true });
    expect(readScreenVerdict(await draft([...list.slice(1), '  ◯ gamma  sleep']), 'normal'))
      .toEqual({ kind: 'blocked', blocker: 'menu' });
    expect(readScreenVerdict(await draft(['❯ ⏺ main', ...list.slice(1)]), 'normal')).toEqual({ kind: 'blocked', blocker: 'menu' });
  });

  /* team-focused with its second teammate's row taken out: a focused list
     of one fits in the footer's rows, so the row count alone reads clear. */
  it('reads a focused teammate list of one teammate as a menu', async () => {
    for (const label of ['team-focused', 'team-focused-2']) {
      const { screen } = await fixtureScreen(label);
      const rows = screen.rows.filter((row) => !row.map((run) => run.text).join('').includes('◯ beta'));
      const one = { cols: screen.cols, rows: [[{ text: '', dim: false }], ...rows] };
      expect(readInputArea(one)?.below.filter((row) => row !== '')).toHaveLength(3);
      expect(readScreenVerdict(one, 'normal'), label).toEqual({ kind: 'blocked', blocker: 'menu' });
    }
  });

  /* Rows of the hookless dialogs as Claude Code 2.1.337's strings word them:
     under the box, and in the box's place under a rule, a dialog; in the
     transcript over the box, or in Cowork's typed words in the box, the
     words alone, which a passage or a note may quote. */
  it.each<[string, string]>([
    ['❯ Apply (all models)', '/Apply \\(all models\\)/u'],
    ['Sends when this closes: fix the failing test', '/Sends when this closes:/u'],
    ['Waiting in the prompt: fix the failing test', '/Waiting in the prompt:/u'],
    ['Enter to confirm · Esc close · Closes in 9s', '/Closes in \\d+s/u'],
    ['High effort uses more tokens per task than medium.', '/effort uses more tokens per task than|the estimated cost of .* \\(the default\\)/u'],
    ['Make auto mode your default permission mode?', '/Make auto mode your default permission mode\\?/u'],
    ['Auto mode can learn your environment: set it up?', '/Auto mode can learn your environment: set it up\\?/u'],
    ['Switch to bypass permissions?', '/Switch to bypass permissions\\?/u'],
    ['Your message waits until you choose, and Esc takes you back to it.', '/Your message waits until you choose/u'],
    ['Choose your Life Sciences use case', '/Choose (?:your Life Sciences use case|a use case)/u'],
    ['Would you like to install it?', '/Would you like to install it\\?/u'],
  ])('reads %s as a dialog only on the rows a dialog draws', async (row, marker) => {
    expect(HOOKLESS_DIALOGS.filter((each) => each.test(row)).map(String)).toEqual([marker]);
    const rule = '─'.repeat(80);
    for (const rows of [[rule, '❯ ', rule, `  ${row}`], ['', rule, `  ${row}`, '', '  1. Yes']]) {
      const screen = await renderScreen(80, 8, rows.join('\r\n'));
      expect(readScreenVerdict(screen, 'normal'), rows.join('|')).toEqual({ kind: 'blocked', blocker: 'dialog' });
    }
    const quoted = await renderScreen(80, 8, [`  ${row}`, '', rule, '❯ ', rule].join('\r\n'));
    expect(readScreenVerdict(quoted, 'normal')).toEqual({ kind: 'clear' });
    const typed = await renderScreen(80, 8, ['', rule, '❯ my note:', `  ${row}`, rule].join('\r\n'));
    expect(readScreenVerdict(typed, 'normal')).toEqual({ kind: 'text', glyphShown: true });
    /* With no box and no rule, the screen reads as nothing it knows. */
    const bare = await renderScreen(80, 8, ['', `  ${row}`, '', '  1. Yes'].join('\r\n'));
    expect(readScreenVerdict(bare, 'normal')).toEqual({ kind: 'blocked', blocker: 'unrecognized' });
  });

  /* Responsive mode's hint shows only for a draft under a working turn,
     where Enter stops the writer's turn to send it. */
  it("blocks Responsive mode's interrupting Enter before Enter with its own blocker", async () => {
    const rule = '─'.repeat(80);
    const hint = '  enter to interrupt and send · ctrl+x then enter to queue';
    const screen = await renderScreen(80, 8, ['✶ Tinkering… (9s)', '', rule, '❯ notes', rule, hint].join('\r\n'));
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'blocked', blocker: 'interrupting_enter' });
    expect(screenReadyForEnter(screen, 'normal')).toBe(false);
    expect(screenTypable(screen, 'normal')).toBe(false);
  });
});

/* A message of Cowork's typed words alone. */
function typedMessage(text: string): ScreenMessage {
  return screenMessage([{ kind: 'typed', text }])!;
}

/* What the screen showed at each recorded take-back key, before the key
   reached Claude Code, against what the key did: `fresh` put the prompt
   back in the input, `shown` stopped a turn that showed something and left
   the input empty, and `queued` was a message still queued, which Up takes
   back and Esc or Ctrl+C sends at once. */
describe('the screen at a take-back key', () => {
  it('reads every recorded key as what it did, by the message it met', async () => {
    const keys = (await REPLAYED).filter((r) => r.takeBack !== undefined);
    expect(keys.map((r) => r.label)).toEqual([
      'tb-fresh-before-esc', 'tb-text-before-esc', 'tb-tool-before-esc', 'tb-queued-before-up', 'tb-queued2-before-up',
      'tb-slowhook-before-esc', 'tb-ctrlc-before', 'tbq-queued-before-esc', 'tbq-drained-before-esc',
    ]);
    const reads = keys.map((r) => ({ label: r.label, truth: r.takeBack, read: readTakeBackScreen(r.screen, screenMessage(r.message!)) }));
    const wrong = reads.filter(({ truth, read }) => (truth === 'queued' ? !read.queued
      : read.queued || read.after !== (truth === 'fresh' ? 'nothing' : 'output')));
    expect(wrong).toEqual([]);
  });

  it("reads nothing of a prompt that doesn't start with the send's first line", async () => {
    const fresh = await fixtureScreen('tbq-drained-before-esc');
    expect(readTakeBackScreen(fresh.screen, typedMessage('snd_other: notes from the Library tray on page.md.'))).toEqual({ queued: false, after: null });
    expect(readTakeBackScreen(fresh.screen, null)).toEqual({ queued: false, after: 'nothing' });
    const queued = await fixtureScreen('tb-queued2-before-up');
    expect(readTakeBackScreen(queued.screen, typedMessage('queued note alpha')).queued).toBe(false);
    expect(readTakeBackScreen(queued.screen, null).queued).toBe(true);
  });

  it('reads the start of a wrapped first line as the line, and nothing from no box or no prompt row', async () => {
    const rule = '─'.repeat(40);
    const lead = typedMessage('snd_1: notes from the Library tray on a page whose name is long.md.');
    const wrapped = await renderScreen(40, 10, [
      '❯ snd_1: notes from the Library tray on', '  a page whose name is long.md.', '', '✻ Whirlpooling…', '', rule, '❯ ', rule,
    ].join('\r\n'));
    expect(readTakeBackScreen(wrapped, lead)).toEqual({ queued: false, after: 'nothing' });
    expect(readTakeBackScreen(null, lead)).toEqual({ queued: false, after: null });
    const none = await renderScreen(40, 6, ['  more of a tall prompt', '', '✻ Whirlpooling…', '', rule, '❯ ', rule].join('\r\n'));
    expect(readTakeBackScreen(none, lead).after).toBeNull();
    /* A row of no known kind after the prompt leaves the read unknown. */
    const odd = await renderScreen(40, 8, ['❯ snd_1: notes', '', '∴ Thinking', '', rule, '❯ ', rule].join('\r\n'));
    expect(readTakeBackScreen(odd, typedMessage('snd_1: notes')).after).toBeNull();
  });

  /* A turn's rows can push its prompt row off the top of the screen. */
  it("reads output for any prompt from an output row once no prompt row shows, and never reads nothing then", async () => {
    const rule = '─'.repeat(40);
    const scrolled = await renderScreen(40, 8, ['     README.md', '⏺ Bash(ls docs)', '  ⎿  intro.md', '', rule, '❯ ', rule].join('\r\n'));
    expect(readTakeBackScreen(scrolled, null)).toEqual({ queued: false, after: 'output' });
    expect(readTakeBackScreen(scrolled, typedMessage('snd_1: notes')).after).toBeNull();
    const spinner = await renderScreen(40, 8, ['  more of a tall prompt', '', '✻ Whirlpooling…', '', rule, '❯ ', rule].join('\r\n'));
    expect(readTakeBackScreen(spinner, null).after).toBeNull();
  });
});

/* A tray-shaped message: the send's lead, a passage pasted as data whose
   rows look like Claude Code's own, and a note. */
const TRAY_PARTS: readonly ScreenMessagePart[] = [
  { kind: 'typed', text: 'snd_1: notes from the Library tray on page.md.\n\nPassage 1 at page.md:7.\n' },
  { kind: 'pasted', text: '```page-text\n⏺ A row that starts like a reply.\n\n  ⎿  Running…\n```' },
  { kind: 'typed', text: '\nMy note: reply with the single word ok.\n[page.md:7](library:pg_1#L7)' },
];
const TRAY_MESSAGE = screenMessage(TRAY_PARTS)!;
/* The message as Claude Code 2.1.337 draws its prompt entry: the fence's
   info string dim and its closing fence dropped. */
const TRAY_ENTRY = [
  '❯ snd_1: notes from the Library tray on page.md.', '', '  Passage 1 at page.md:7.', '  page-text', '  ⏺ A row that starts like a reply.', '',
  '    ⎿  Running…', '', '  My note: reply with the single word ok.', '  [page.md:7](library:pg_1#L7)',
];

/* Round 13's recordings (restore-watch-replay.test.ts's header): the
   screen `afterMs` after a mark of a session, and the parts of one of its
   sends. recordings-r13-splice.json adds two that only this file replays,
   recorded the same way at 120x32 (c-smsplice) and 100x24 (vd-qsplice):
   the user's "?!", which the user's UserPromptSubmit hook blocks, comes
   back into the box between Cowork's paste and its note while Cowork
   types. Their marks name each of Cowork's writes (`w0` to `w2`) and its
   Enter, and their files hold no hooks. */
const R13_DIR = join(__dirname, '__fixtures__', 'restore-watch');
interface R13Session {
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
  readonly sends: ReadonlyArray<{ readonly scenario: string; readonly parts: ReadonlyArray<readonly ['typed' | 'pasted', string]> }>;
  readonly marks: ReadonlyArray<{ readonly label: string; readonly t_ms: number }>;
}
const R13 = ['recordings-r13.json', 'recordings-r13-splice.json']
  .flatMap((file) => (JSON.parse(readFileSync(join(R13_DIR, file), 'utf8')) as { sessions: R13Session[] }).sessions);

async function recordedScreen(name: string, mark: string, afterMs: number): Promise<ScreenSnapshot> {
  const session = R13.find((recorded) => recorded.name === name)!;
  const until = session.marks.find((recorded) => recorded.label === mark)!.t_ms + afterMs;
  const raw = gunzipSync(readFileSync(join(R13_DIR, `${name}.bin.gz`)));
  const bytes: Uint8Array[] = [];
  for (let i = 0; i + 12 <= raw.length;) {
    const length = raw.readUInt32LE(i + 8);
    if (Number(raw.readBigUInt64LE(i)) / 1_000 > until) break;
    bytes.push(raw.subarray(i + 12, i + 12 + length));
    i += 12 + length;
  }
  return renderScreen(session.cols, session.rows, Buffer.concat(bytes));
}

function recordedParts(name: string, scenario: string): ScreenMessagePart[] {
  return R13.find((recorded) => recorded.name === name)!.sends.find((send) => send.scenario === scenario)!.parts.map(([kind, text]) => ({ kind, text }));
}

describe('the box against what Cowork wrote, before each later write and its Enter', () => {
  const typed = (text: string): ScreenMessagePart => ({ kind: 'typed', text });
  const pasted = (text: string): ScreenMessagePart => ({ kind: 'pasted', text });

  it("reads the box as all of Cowork's parts so far or a start of them, each paste as its placeholder or its text, the last perhaps not drawn yet", () => {
    const written = [typed('Notes on the intro\n'), pasted('line one\nline two'), typed('\nMy note: ok.')];
    expect(readBoxWritten(inputScreen('Notes on the intro\n[Pasted text #1 +1 lines]\nMy note: ok.', 80), '', written)).toBe('whole');
    expect(readBoxWritten(inputScreen('Notes on the intro\nline one\nline two\nMy note: ok.', 80), '', written)).toBe('whole');
    expect(readBoxWritten(inputScreen('Notes on the intro\nline one\nline two\nMy note', 80), '', written)).toBe('part');
    expect(readBoxWritten(inputScreen('Notes on the intro\n[Pasted text #1 +1 lines]', 80), '', written)).toBe('part');
    expect(readBoxWritten(inputScreen('Notes on the intro\n[Pasted text #1 +1 lines]', 80), '', written.slice(0, 2))).toBe('whole');
    expect(readBoxWritten(inputScreen('Notes on the intro', 80), '', written.slice(0, 2))).toBe('part');
    expect(readBoxWritten(inputScreen('', 80), '', written)).toBe('part');
    expect(readBoxWritten(inputScreen('', 80), '', [])).toBe('whole');
    /* The space before Enter for a message that ends on `\` shows nothing. */
    expect(readBoxWritten(inputScreen('Notes on the intro\n[Pasted text #1 +1 lines]\nMy note: ok.', 80), '', [...written, typed(' ')])).toBe('whole');
    /* A placeholder of another line count is another paste. */
    expect(readBoxWritten(inputScreen('Notes on the intro\n[Pasted text #1 +3 lines]', 80), '', written)).toBe('other');
  });

  /* Claude Code 2.1.337 took a 4,000-character typed note written at once
     as four pastes and drew this row. */
  it('never reads a paste placeholder as a typed part, however long the part', () => {
    const note = 'a'.repeat(3_997).replace(/a{999}/gu, (run) => `${run}\n`);
    const placeholders = inputScreen('[Pasted text #2][Pasted text #3][Pasted text #4][Pasted text #5]', 120);
    expect(readBoxWritten(placeholders, '', [typed(note)])).toBe('other');
    expect(readBoxWritten(inputScreen('[Pasted text #2 +3 lines]', 120), '', [typed(note)])).toBe('other');
    expect(readBoxWritten(inputScreen(note.slice(0, 1_200), 120), '', [typed(note)])).toBe('part');
  });

  it("reads the user's own prompt, put back after Cowork's words when the user's hook blocks it, as words Cowork didn't write", () => {
    const written = [typed('Notes on the intro\n'), pasted('line one\nline two')];
    expect(readBoxWritten(inputScreen('Notes on the intro\n[Pasted text #1 +1 lines]run the tests again', 80), '', written)).toBe('other');
    expect(readBoxWritten(inputScreen('run the tests againNotes on the intro', 80), '', written)).toBe('other');
  });

  it("reads a prompt of the user's with no letter or digit, put back mid-typing, as words Cowork didn't write", () => {
    const written = [typed('Notes on the intro\n'), pasted('line one\nline two'), typed('\nMy note: ok?! See [page.md:7](library:pg_1#L7) 👍')];
    expect(readBoxWritten(inputScreen('Notes on the intro\n[Pasted text #1 +1 lines]\nMy note: ok?! See [page.md:7](library:pg_1#L7) 👍', 80), '', written)).toBe('whole');
    for (const prompt of ['?!', '...', '👍']) {
      expect(readBoxWritten(inputScreen(`Notes on the intro\n[Pasted text #1 +1 lines]\n${prompt}`, 80), '', written.slice(0, 2))).toBe('other');
      expect(readBoxWritten(inputScreen(`Notes on the intro\n[Pasted text #1 +1 lines]\n${prompt}\nMy note: ok?! See [page.md:7](library:pg_1#L7) 👍`, 80), '', written)).toBe('other');
      expect(readBoxWritten(tallBoxScreen(['[Pasted text #1 +1 lines]', prompt, 'My note: ok?! See [page.md:7](library:pg_1#L7) 👍'], 80), '', written)).toBe('other');
    }
  });

  it("reads a Send anyway's draft as the box's start, and a tall box's last rows as a run of Cowork's parts that ends at their end or before it", () => {
    const start = boxStartOf(inputScreen('my draft', 80));
    expect(start).toBe('mydraft');
    expect(readBoxWritten(inputScreen('my draft Notes on the intro', 80), start, [typed(' Notes on the intro')])).toBe('whole');
    expect(readBoxWritten(inputScreen('my draft Notes on', 80), start, [typed(' Notes on the intro')])).toBe('part');
    expect(readBoxWritten(inputScreen('my draft', 80), start, [typed(' Notes on the intro')])).toBe('part');
    expect(readBoxWritten(inputScreen('my draft Notes on the intro more', 80), start, [typed(' Notes on the intro')])).toBe('other');
    expect(readBoxWritten(inputScreen('Notes on the intro', 80), start, [typed(' Notes on the intro')])).toBe('other');
    /* A draft's own marks are part of its start, and only they are. */
    const asked = boxStartOf(inputScreen('my draft?!', 80));
    expect(asked).toBe('mydraft?!');
    expect(readBoxWritten(inputScreen('my draft?! Notes on the intro', 80), asked, [typed(' Notes on the intro')])).toBe('whole');
    expect(readBoxWritten(inputScreen('my draft Notes on the intro ?!', 80), start, [typed(' Notes on the intro')])).toBe('other');
    const lines = [typed('Notes on the intro\nPassage one\nPassage two\nMy note: ok.')];
    expect(readBoxWritten(tallBoxScreen(['Passage two', 'My note: ok.'], 80), '', lines)).toBe('whole');
    expect(readBoxWritten(tallBoxScreen(['Passage one', 'Passage two'], 80), '', lines)).toBe('part');
    expect(readBoxWritten(tallBoxScreen(['My note: ok.', 'run the tests again'], 80), '', lines)).toBe('other');
  });

  it("reads Cowork's next message as its own until the user's blocking hook puts the last one back after it (c-blocktyping1, c-blocktypingenter1)", async () => {
    const typing = recordedParts('r13-c-blocktyping1-120x32', 'tB');
    /* 1,050 ms into the typing, the five parts are in, the box shows the
       first four, and the hook still runs. */
    const before = await recordedScreen('r13-c-blocktyping1-120x32', 'tB-arm', 1050);
    expect(readScreenVerdict(before, 'normal')).toEqual({ kind: 'blocked', blocker: 'prompt_hooks' });
    expect(readBoxWritten(before, '', typing)).toBe('part');
    expect(readBoxWritten(before, '', typing.slice(0, 4))).toBe('whole');
    const after = await recordedScreen('r13-c-blocktyping1-120x32', 'tB-after', 0);
    expect(readInputArea(after)?.text).toContain('snd_crit12tA');
    expect(readBoxWritten(after, '', typing)).toBe('other');
    const entering = recordedParts('r13-c-blocktypingenter1-120x32', 'eB');
    const drawing = await recordedScreen('r13-c-blocktypingenter1-120x32', 'eB-arm', 1050);
    expect(readBoxWritten(drawing, '', entering)).toBe('part');
    expect(readBoxWritten(drawing, '', entering.slice(0, 4))).toBe('whole');
    /* Right before Cowork's Enter, which submitted both messages. */
    const enter = await recordedScreen('r13-c-blocktypingenter1-120x32', 'eB-enter', -1);
    expect(readScreenVerdict(enter, 'normal').kind).toBe('text');
    expect(readBoxWritten(enter, '', entering)).toBe('other');
  });

  it.each([
    ['r13-c-smsplice-120x32', 'smsplice'],
    ['r13-vd-qsplice-100x24', 'qsplice'],
  ])("reads the user's \"?!\" that Claude Code put back after Cowork's paste as words Cowork didn't write, before its note and its Enter (%s)", async (name, scenario) => {
    const parts = recordedParts(name, scenario);
    /* Right before each write and the Enter: the box held Cowork's first
       part alone, then "?!" after the paste. */
    const first = await recordedScreen(name, `${scenario}-w1`, -1);
    expect(readBoxWritten(first, '', parts.slice(0, 1))).toBe('whole');
    const note = await recordedScreen(name, `${scenario}-w2`, -1);
    expect(readInputArea(note)?.text).toMatch(/\[Pasted text #\d+ \+4 lines\]\n\?!$/u);
    expect(readBoxWritten(note, '', parts.slice(0, 2))).toBe('other');
    const enter = await recordedScreen(name, `${scenario}-enter`, -1);
    expect(readScreenVerdict(enter, 'normal').kind).toBe('text');
    expect(readBoxWritten(enter, '', parts)).toBe('other');
  });
});

describe("Cowork's message on the screen", () => {
  it('reads a message by the letters and digits of its first and last lines and its long typed lines', () => {
    expect(skeletonOf('Café [page.md:7](x) ⏺')).toBe('Cafépagemd7x');
    expect(TRAY_MESSAGE).toEqual({
      first: 'snd1notesfromtheLibrarytrayonpagemd',
      last: 'pagemd7librarypg1L7',
      marks: ['snd1notesfromtheLibrarytrayonpagemd', 'pagemd7librarypg1L7', 'Passage1atpagemd7', 'Mynotereplywiththesinglewordok'],
    });
    expect(screenMessage([{ kind: 'pasted', text: '```\n```' }])).toBeNull();
  });

  /* The entry ends where the message's last line does, so neither its
     blank rows nor its rows that look like a reply end it early. */
  it("reads the message's whole entry, and what its turn showed after it", () => {
    const fresh = transcriptScreen([...TRAY_ENTRY, '', '✻ Whirlpooling…', '  ⎿  Tip: Use /btw to ask a side question'], '', 60);
    expect(readTakeBackScreen(fresh, TRAY_MESSAGE)).toEqual({ queued: false, after: 'nothing' });
    const replied = transcriptScreen([...TRAY_ENTRY, '', '⏺ ok'], '', 60);
    expect(readTakeBackScreen(replied, TRAY_MESSAGE)).toEqual({ queued: false, after: 'output' });
    /* Read by the first blank row alone, the passage's reply-like row reads
       as the turn's output. */
    expect(readTakeBackScreen(fresh, null)).toEqual({ queued: false, after: 'output' });
    /* An entry whose prompt row scrolled off still reads from the top. */
    const scrolled = transcriptScreen([...TRAY_ENTRY.slice(3), '', '✻ Whirlpooling…'], '', 60);
    expect(readTakeBackScreen(scrolled, TRAY_MESSAGE)).toEqual({ queued: false, after: 'nothing' });
  });

  /* Claude Code 2.1.337 draws a long queued prompt cut short over its
     Queued row, as round 10's recordings show. */
  it('reads the message queued in full and cut short, and the queue under its turn as the queue', () => {
    const queued = transcriptScreen(['❯ go on', '', '⏺ Bash(ls)', '', ...TRAY_ENTRY, '  ⎿  Queued · ctrl+x ctrl+s to send now'], '', 60);
    expect(readTakeBackScreen(queued, TRAY_MESSAGE)).toEqual({ queued: true, after: null });
    const cut = transcriptScreen(['❯ go on', '', ...TRAY_ENTRY.slice(0, 3), '     … +17 lines', '  ⎿  Queued · ctrl+x ctrl+s to send now'], '', 60);
    expect(readTakeBackScreen(cut, TRAY_MESSAGE)).toEqual({ queued: true, after: null });
    const under = transcriptScreen([...TRAY_ENTRY, '', '✻ Whirlpooling…', '', '❯ also this', '  ⎿  Queued · ctrl+x ctrl+s to send now'], '', 60);
    expect(readTakeBackScreen(under, TRAY_MESSAGE)).toEqual({ queued: false, after: 'nothing' });
  });

  it("reads the box as holding the message by its first line, or a tall box's by its last line and one more of its lines", () => {
    const read = (screen: Parameters<typeof readBoxMessage>[0]) => readBoxMessage(screen, TRAY_MESSAGE);
    expect(read(transcriptScreen([], 'snd_1: notes from the Library tray on page.md.', 60))).toBe('held');
    expect(read(tallBoxScreen(['snd_1: notes from the Library tray on page.md.', 'Passage 1 at page.md:7.'], 60))).toBe('held_tall');
    expect(read(tallBoxScreen(['My note: reply with the single word ok.', '[page.md:7](library:pg_1#L7)'], 60))).toBe('held_tall');
    expect(read(tallBoxScreen(['Passage 1 at page.md:7.', '[Pasted text #1 +4 lines]', '[page.md:7](library:pg_1#L7)'], 60))).toBe('held_tall');
    /* The user's own prompt can hold a note line, a passage line or the
       link line, and the user's own paste of the same line count shows the
       same placeholder. */
    expect(read(transcriptScreen([], 'Passage 1 at page.md:7.\n[Pasted text #1 +4 lines]', 60))).toBe('not_held');
    expect(read(transcriptScreen([], 'My note: reply with the single word ok. And the intro too?', 60))).toBe('not_held');
    expect(read(transcriptScreen([], 'Open [page.md:7](library:pg_1#L7) and quote it', 60))).toBe('not_held');
    expect(read(transcriptScreen([], 'My note: reply with the single word ok.\n[page.md:7](library:pg_1#L7)', 60))).toBe('not_held');
    expect(read(tallBoxScreen(['[page.md:7](library:pg_1#L7)'], 60))).toBe('not_held');
    expect(read(tallBoxScreen(['My note: reply with the single word ok.', 'Passage 1 at page.md:7.'], 60))).toBe('not_held');
    expect(read(transcriptScreen([], '[Pasted text #1 +4 lines]', 60))).toBe('not_held');
    expect(read(transcriptScreen([], '[Pasted text #2 +9 lines]', 60))).toBe('not_held');
    expect(read(transcriptScreen([], 'snd_1: notes', 60))).toBe('not_held');
    expect(read(transcriptScreen([], '', 60))).toBe('not_held');
    expect(read(null)).toBe('unknown');
    expect(read({ cols: 60, rows: [[{ text: 'no box', dim: false }]] })).toBe('unknown');
  });

  it('reads a tall box by its last line only with one more showing of it, for a message that holds the line twice', () => {
    const twice = screenMessage([
      { kind: 'typed', text: 'snd_2: notes from the Library tray on page.md.\n[page.md:7](library:pg_1#L7)\n' },
      { kind: 'pasted', text: 'one\ntwo' },
      { kind: 'typed', text: '\n[page.md:7](library:pg_1#L7)' },
    ])!;
    expect(twice.marks).toEqual([twice.first, twice.last, twice.last]);
    expect(readBoxMessage(tallBoxScreen(['[page.md:7](library:pg_1#L7)'], 60), twice)).toBe('not_held');
    expect(readBoxMessage(tallBoxScreen(['[page.md:7](library:pg_1#L7)', '[Pasted text #1 +1 lines]', '[page.md:7](library:pg_1#L7)'], 60), twice))
      .toBe('held_tall');
  });

  /* Up after the turn recalls the prompt from history, which took nothing
     back, and Ctrl+R's search shows a match it took nothing back for. */
  it('reads a prompt Up recalls from history, and a history search match, as not holding the message', () => {
    expect(readBoxMessage(transcriptScreen([], 'snd_1: notes from the Library tray on page.md.', 60, 'History 2/2'), TRAY_MESSAGE)).toBe('not_held');
    const search = transcriptScreen([], 'snd_1: notes from the Library tray on page.md.', 60);
    const searching = { ...search, rows: [...search.rows, [{ text: '  search prompts: snd', dim: false }]] };
    expect(readBoxMessage(searching, TRAY_MESSAGE)).toBe('not_held');
  });

  /* What Cowork's Ctrl+U presses leave, read before each: only the start of
     what it wrote, as the presses delete from the end. The parts are those
     Cowork wrote before its Stop, as the send passes them. */
  it("reads the box as Cowork's words only while it holds a start of what Cowork wrote", () => {
    const written = TRAY_PARTS.slice(0, 2);
    const words = (input: string) => readBoxWords(transcriptScreen([], input, 60), written);
    expect(words('')).toBe('empty');
    expect(words('snd_1: notes from the Library tray on page.md.\n\nPassage 1 at page.md:7.\n[Pasted text #1 +4 lines]')).toBe('cowork');
    expect(words('snd_1: notes from the Library tray on page.md.\n\nPassage 1 at')).toBe('cowork');
    expect(words('snd_1: notes from the Library tray on page.md.\n\nPassage 1 at page.md:7.\n```page-text\n⏺ A row that')).toBe('cowork');
    expect(words('snd_1: notes')).toBe('cowork');
    expect(words('my own draft')).toBe('other');
    expect(words('snd_1: notes from the Library tray on page.md. and mine')).toBe('other');
    expect(words('[Pasted text #1 +4 lines] [Pasted text #2 +4 lines]')).toBe('other');
    /* A prompt of the user's that holds a paste or no letter or digit, as a
       draft Cowork typed after or a prompt Claude Code put back in front of
       Cowork's words, is the user's, even with a placeholder of the line
       count Cowork's own paste shows. */
    for (const input of ['[Pasted text #1 +4 lines]snd_1: notes from the Library', '[Pasted text #1 +4 lines] snd_1: notes', '[Pasted text #1 +4 lines]',
      '...', '...snd_1: notes from the Library', '👍', '👍 snd_1: notes from the Library']) {
      expect(words(input), input).toBe('other');
    }
    expect(readBoxWords(transcriptScreen([], '[Pasted text #1 +4 lines]', 60), TRAY_PARTS)).toBe('other');
    expect(readBoxWords(tallBoxScreen(['snd_1: notes from the Library tray on page.md.'], 60), written)).toBe('other');
    expect(readBoxWords(null, written)).toBe('other');
    const shell = transcriptScreen([], '', 60);
    const shellMode = { ...shell, rows: shell.rows.map((row) => row.map((run) => ({ ...run, text: run.text.replace(/^❯ /u, '! ') }))) };
    expect(readBoxWords(shellMode, written)).toBe('other');
  });

  /* A restored box that fills the screen exactly scrolls its top rule off and
     leaves its glyph row on the first row. */
  it('reads a box whose glyph row is the first row, with no rule over it, as a tall box that holds the message', async () => {
    const rule = '─'.repeat(60);
    const rows = ['❯ snd_1: notes from the Library tray on page.md.', '', '  Passage 1 at page.md:7.', '  [Pasted text #1 +4 lines]',
      '  My note: reply with the single word ok.', '  [page.md:7](library:pg_1#L7)', rule, '  ? for shortcuts'];
    const screen = await renderScreen(60, rows.length, rows.join('\r\n'));
    expect(readInputArea(screen)).toMatchObject({ glyph: null });
    expect(readBoxMessage(screen, TRAY_MESSAGE)).toBe('held_tall');
    expect(findInputBox(rows.map((row) => row.trimEnd()), 60)).toEqual({ first: 0, bottom: 6, glyph: null });
    /* A shell-mode glyph reads the same; an output row there is no box. */
    expect(findInputBox(['! ls', '  more', rule, '  footer'], 60)).toEqual({ first: 0, bottom: 2, glyph: null });
    expect(findInputBox(['⏺ a reply', '  more', rule, '  footer'], 60)).toBeNull();
    expect(findInputBox(['❯snd', '  more', rule, '  footer'], 60)).toBeNull();
    /* A prompt entry over a dialog Claude Code drew in the box's place is the transcript's. */
    expect(findInputBox(['❯ go on', '  more', rule, '  Sends when this closes: snd_1: notes', '  ❯ Apply (all models)'], 60)).toBeNull();
    expect(findInputBox(['❯ go on', '  more', rule, '  one', '  two', '  three', '  four'], 60)).toBeNull();
  });

  it("reads each prompt entry Claude Code's stop row ends, with its head, or none once it scrolled off", () => {
    const stop = '∷ Operation stopped by hook: Stopped by a user hook.';
    const [whole] = stoppedEntries([...TRAY_ENTRY, '', stop]);
    expect(whole.head).toBe(TRAY_MESSAGE.first);
    expect(stoppedEntryIs(whole, TRAY_MESSAGE)).toBe(true);
    const [scrolled] = stoppedEntries([...TRAY_ENTRY.slice(2), '', '∷ Operation stopped by hook']);
    expect(scrolled.head).toBeNull();
    expect(stoppedEntryIs(scrolled, TRAY_MESSAGE)).toBe(true);
    expect(stoppedEntries([...TRAY_ENTRY, '', stop, '', ...TRAY_ENTRY, '', stop])).toHaveLength(2);
    /* A reply's row cuts the entry, so the stop row is no prompt's. */
    expect(stoppedEntries(['⏺ Done.', '  more', '', stop])).toEqual([]);
    expect(stoppedEntries([...TRAY_ENTRY, '', '  Operation stopped by hook'])).toEqual([]);
    const other = stoppedEntries(['❯ snd_2: notes from the Library tray on page.md.', '  [page.md:7](library:pg_1#L7)', '', stop]);
    expect(stoppedEntryIs(other[0], TRAY_MESSAGE)).toBe(false);
    const [otherEnd] = stoppedEntries(['❯ snd_1: notes from the Library tray on page.md.', '  something else', '', stop]);
    expect(stoppedEntryIs(otherEnd, TRAY_MESSAGE)).toBe(false);
  });

  it('reads a history key as a recall only on an empty box that shows its glyph with nothing queued', () => {
    const text = (box: { first: number; bottom: number }, rows: readonly string[]) => rows.slice(box.first, box.bottom).join('\n').replace(/^❯ ?/u, '').trim();
    const rule = '─'.repeat(40);
    const recalls = (rows: readonly string[]) => historyKeyRecalls(rows, 40, (box) => text(box, rows));
    expect(recalls(['❯ done', '', '⏺ Done.', rule, '❯ ', rule, '  ? for shortcuts'])).toBe(true);
    expect(recalls(['⏺ Working', rule, '❯ draft', rule, '  footer'])).toBe(false);
    expect(recalls(['❯ queued one', '  ⎿  Queued', rule, '❯ ', rule, '  footer'])).toBe(false);
    /* Claude Code can draw the queue's placeholder before its "Queued" row. */
    expect(recalls(['❯ queued one', '  … +36 lines', rule, '❯ Press up to edit queued messages', rule, '  footer'])).toBe(false);
    expect(recalls(['  tall rows', '  more', rule, '  footer'])).toBe(false);
    expect(recalls(['no box'])).toBe(false);
  });

  /* The effort nudge holds a submitted message until the user chooses, with
     no hook, so no prompt takes it. */
  it('reads the message waiting in a hookless dialog only while no entry of it shows', () => {
    const rule = '─'.repeat(60);
    const dialog = (above: readonly string[]) => ({
      cols: 60,
      rows: [...above, rule, '  High effort uses more tokens per task than medium.', '  Sends when this closes: snd_1: notes', '  ❯ Apply (all models)']
        .map((text) => [{ text, dim: false }]),
    });
    expect(dialogHoldsSend(dialog(['❯ go on', '', '⏺ Done.']), TRAY_MESSAGE)).toBe(true);
    expect(dialogHoldsSend(dialog([...TRAY_ENTRY, '']), TRAY_MESSAGE)).toBe(false);
    expect(dialogHoldsSend(transcriptScreen(['❯ go on'], '', 60), TRAY_MESSAGE)).toBe(false);
    expect(dialogHoldsSend(null, TRAY_MESSAGE)).toBe(false);
  });
});

/* Rows Claude Code 2.1.337 drew around a Bash call that asks for permission:
   its tool line while the PreToolUse hook runs, the dialog's first chunk,
   which already takes the box's place, and the whole dialog. */
describe('the screen around a tool call that may ask', () => {
  const COLS = 120;
  const prompt = '❯ Run exactly this shell command with the Bash tool: touch q4-ran.txt   Do nothing else and do not explain.';
  const rule = '─'.repeat(COLS);
  const dashes = '╌'.repeat(COLS);
  const rows = (texts: readonly string[]): ScreenSnapshot => ({ cols: COLS, rows: texts.map((text) => [{ text, dim: false }]) });
  const toolLine = transcriptScreen([prompt, '', '⏺ Bash(touch q4-ran.txt)', '  ⎿  Waiting…', '', '✻ Baking… (running PreToolUse hook · 1s)', ''], '', COLS);
  const firstDraw = rows([prompt, '', '⏺ Bash(touch q4-ran.txt)', '  ⎿  Waiting…', '', rule, ' Bash command', ' Create empty file q4-ran.txt', '',
    dashes, ' touch q4-ran.txt', '╌'.repeat(27)]);
  const dialog = rows([prompt, '', '⏺ Bash(touch q4-ran.txt)', '  ⎿  Waiting…', '', rule, ' Bash command', ' Create empty file q4-ran.txt', '',
    dashes, ' touch q4-ran.txt', dashes, '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. Yes, and always allow access to', '   4. No', '',
    ' Esc to cancel · Tab to amend · ctrl+x r to report unwanted prompt']);
  const running = transcriptScreen([prompt, '', '⏺ Bash(touch q4-ran.txt)', '  ⎿  Running…', '', '✻ Baking… (1s)', ''], '', COLS);
  const done = transcriptScreen([prompt, '', '⏺ Bash(touch q4-ran.txt)', '  ⎿  Done', '', '⏺ Created q4-ran.txt.', '', '✻ Cooked for 4s · done 1:14 AM', ''], '', COLS);

  it("holds Cowork's Enter while the latest tool line waits or the PreToolUse hooks run", () => {
    expect(readScreenVerdict(toolLine, 'normal')).toEqual({ kind: 'clear' });
    expect(toolMayAsk(toolLine)).toBe(true);
    const hooksOnly = transcriptScreen([prompt, '', '⏺ Bash(touch q4-ran.txt)', '', '✻ Baking… (running PreToolUse hooks… 1/2 · 2s)', ''], 'fix it', COLS);
    expect(toolMayAsk(hooksOnly)).toBe(true);
    const waitingOnly = transcriptScreen([prompt, '', '⏺ Bash(touch q4-ran.txt)', '  ⎿  Waiting…', '', '  ⎿  Tip: press ? for shortcuts', ''], 'fix it', COLS);
    expect(toolMayAsk(waitingOnly)).toBe(true);
    expect(toolMayAsk(running)).toBe(false);
    expect(toolMayAsk(done)).toBe(false);
    expect(toolMayAsk(inputScreen('fix it', COLS))).toBe(false);
    expect(toolMayAsk(null)).toBe(false);
  });

  it('reads a dialog from its first chunk, which takes the place of the box, and no dialog on a box nothing blocks', () => {
    expect(dialogShows(firstDraw)).toBe(true);
    expect(dialogShows(dialog)).toBe(true);
    expect(dialogShows(toolLine)).toBe(false);
    expect(dialogShows(done)).toBe(false);
    expect(dialogShows(inputScreen('fix it', COLS))).toBe(false);
  });

  it("reads a dialog under the box, the hookless ones included, as the screen check's dialog blocker reads it", () => {
    const marked = transcriptScreen([prompt], 'fix it', COLS);
    const below = (row: string): ScreenSnapshot => ({ ...marked, rows: [...marked.rows, [{ text: row, dim: false }]] });
    expect(dialogShows(below(' Auto mode can learn your environment: set it up?'))).toBe(true);
    expect(dialogShows(below(' ❯ 1. Yes'))).toBe(true);
    expect(dialogShows(below(rule))).toBe(true);
    expect(dialogShows(below('  ⏸ manual mode on · ? for shortcuts · ← for agents'))).toBe(false);
  });
});


/* Claude Code 2.1.348 draws a permission dialog over a box that holds text,
   which takes no answer until the box is sent or cleared, and takes the
   box's place once the box is empty. */
describe("Claude Code 2.1.348's permission dialog over a box that holds text", () => {
  const OVER_TEXT = '  Send or clear your message to answer · ctrl+s to stash';

  it('reads the dialog over the words as a dialog, with the words in the box', async () => {
    const screen = await askOverTextScreen('words');
    expect(readInputArea(screen)?.text).toBe(ASK_OVER_TEXT_WORDS);
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'blocked', blocker: 'dialog' });
    expect(dialogShows(screen)).toBe(true);
    expect(dialogOverTextShows(screen)).toBe(true);
    expect(readBoxWords(screen, [{ kind: 'typed', text: ASK_OVER_TEXT_WORDS }])).toBe('cowork');
  });

  it("reads the dialog that took the box's place after one Ctrl+U as a dialog with no box", async () => {
    const screen = await askOverTextScreen('cleared');
    expect(readScreenVerdict(screen, 'normal').kind).toBe('blocked');
    expect(dialogShows(screen)).toBe(true);
    expect(dialogOverTextShows(screen)).toBe(false);
    expect(readBoxWords(screen, [{ kind: 'typed', text: ASK_OVER_TEXT_WORDS }])).toBe('other');
  });

  it('reads the row only as the last row over a box that holds text', () => {
    const empty = transcriptScreen([OVER_TEXT, ''], '', 120);
    expect(readScreenVerdict(empty, 'normal')).toEqual({ kind: 'clear' });
    expect(dialogOverTextShows(empty)).toBe(false);
    const quoted = transcriptScreen([OVER_TEXT, '⏺ Done.', ''], 'my draft', 120);
    expect(readScreenVerdict(quoted, 'normal')).toEqual({ kind: 'text', glyphShown: true });
    expect(dialogOverTextShows(quoted)).toBe(false);
    expect(dialogShows(quoted)).toBe(false);
    const drawn = transcriptScreen([OVER_TEXT, ''], 'my draft', 120);
    expect(dialogOverTextShows(drawn)).toBe(true);
    expect(dialogShows(drawn)).toBe(true);
  });
});

/* Claude Code 2.1.350 draws a prompt suggestion in the empty box after a
   turn, dim, as it draws its "Try ..." placeholder. Tab takes it into the
   box as the user's text. */
describe("Claude Code 2.1.350's prompt suggestion", () => {
  it.each(SUGGESTION_SIZES.map((size) => [size]))('reads the box that shows only the suggestion as clear at %s', async (size) => {
    const screen = await suggestionScreen(size, 'suggestion');
    expect(readInputArea(screen)).toMatchObject({ text: '', drawn: SUGGESTION_TEXT });
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
    expect(screenClear(screen, 'normal')).toBe(true);
    expect(dialogShows(screen)).toBe(false);
    expect(readScreenTurn(screen, 'normal')).toBe('idle');
  });

  it.each(SUGGESTION_SIZES.map((size) => [size]))('reads the suggestion again as clear once Ctrl+U cleared the box or closed the file list at %s', async (size) => {
    for (const state of ['tab_cleared', 'at_cleared'] as const) {
      const screen = await suggestionScreen(size, state);
      expect(readInputArea(screen)).toMatchObject({ text: '', drawn: SUGGESTION_TEXT });
      expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
    }
  });

  it.each(SUGGESTION_SIZES.map((size) => [size]))('reads the suggestion Tab took into the box as text at %s', async (size) => {
    const screen = await suggestionScreen(size, 'tab_accepted');
    expect(readInputArea(screen)?.text).toBe(SUGGESTION_TEXT);
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'text', glyphShown: true });
  });

  it.each(SUGGESTION_SIZES.map((size) => [size]))("reads the file list that @ opened as a menu, and the user's draft as text, at %s", async (size) => {
    expect(readScreenVerdict(await suggestionScreen(size, 'at_menu'), 'normal')).toEqual({ kind: 'blocked', blocker: 'menu' });
    const draft = await suggestionScreen(size, 'draft');
    expect(readInputArea(draft)?.text).toBe(SUGGESTION_DRAFT);
    expect(readScreenVerdict(draft, 'normal')).toEqual({ kind: 'text', glyphShown: true });
  });
});
