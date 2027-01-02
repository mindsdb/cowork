import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ASK_OVER_TEXT_WORDS, BLOCK_CURSOR_RECORDINGS, CONFIG_DIR_WORDS, DEV_RUN_FOLDER, DIALOG_OFFSETS, RECAP_MODES, RELEASE_FOLDER, SCREEN_MANIFEST,
  SCREEN_MANIFEST_348, SUGGESTION_DRAFT, SUGGESTION_SIZES, SUGGESTION_TEXT, askOverTextScreen, blockCursorScreen, configDirWarning, dialogFrameScreens,
  dialogRecording, dialogScreen, fixtureScreen, fixtureScreen348, fixtureScreens, fixtureScreens348, inputScreen, keyDrawScreens, recapScreen, renderScreen,
  suggestionScreen, tallBoxScreen, transcriptScreen, warningRows, withRowsUnderBox, type DialogRecording, type DialogSize,
} from '../../../tests/helpers/claudeScreens';
import { mindshubConfigDir } from '../coding-resume';
import {
  DIALOG_MARKERS,
  HOOKLESS_DIALOGS,
  boxStartOf,
  coveringViewShows,
  dialogHoldsSend,
  dialogOverTextShows,
  dialogShows,
  findInputBox,
  historyKeyRecalls,
  promptHooksShow,
  readBoxMessage,
  readBoxWords,
  readBoxWritten,
  readDialogShape,
  readInputArea,
  readScreenDialog,
  readScreenSnapshot,
  readScreenTurn,
  readTakeBackScreen,
  readScreenVerdict,
  rewindListShows,
  readFooterMode,
  sameDialogShape,
  screenClear,
  screenMessage,
  screenReadyForEnter,
  screenTypable,
  stoppedEntries,
  stoppedEntryIs,
  toolMayAsk,
  waitingCalls,
  type ScreenBlocker,
  type ScreenDialog,
  type ScreenMessage,
  type ScreenMessagePart,
  type ScreenSnapshot,
} from './claude-screen';
import type { EditorMode } from './redirects';
import { skeletonOf } from './screen-skeleton';

/*
 * The screen check against Claude Code 2.1.337's own output: the recorded
 * launches and round 6's captured text that tests/helpers/claudeScreens.ts
 * replays, and a few drawn screens for the edges the recordings don't reach.
 * Claude Code 2.1.348's recordings, which the helper replays too, have their
 * own section below.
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

  it('reads the permission mode off the footer, and none where another line takes its place or no box shows', async () => {
    const modes = new Map((await REPLAYED).map((replayed) => [replayed.label, readFooterMode(replayed.screen)]));
    expect(Object.fromEntries([
      'idle-empty', 'running-draft', 'vim-insert-empty', 'vim-normal-empty', 'team-listed-draft', 'auto-idle-empty', 'auto-teach-dialog',
      'trust-dialog', 'bash-dialog', 'shell-mode', 'pasted-placeholder', 'shortcuts-help',
    ].map((label) => [label, modes.get(label)]))).toEqual({
      'idle-empty': 'default', 'running-draft': 'default', 'vim-insert-empty': 'default', 'vim-normal-empty': 'default',
      'team-listed-draft': 'default', 'auto-idle-empty': 'auto', 'auto-teach-dialog': 'auto',
      'trust-dialog': null, 'bash-dialog': null, 'shell-mode': null, 'pasted-placeholder': null, 'shortcuts-help': null,
    });
    /* No recording shows a mode it wasn't in. */
    expect([...modes].filter(([label, mode]) => mode === 'auto' && !label.startsWith('auto-')).map(([label]) => label)).toEqual([]);
    expect(readFooterMode(null)).toBeNull();
  });

  it.each([['⏸ plan mode on', 'plan'], ['⏵⏵ accept edits on', 'acceptEdits'], ['⏵⏵ bypass permissions on', 'bypassPermissions']] as const)(
    'reads the footer "%s" as %s', async (footer, mode) => {
      const idle = (await REPLAYED).find((replayed) => replayed.label === 'auto-idle-empty')!.screen;
      const rows = idle.rows.map((row) => row.map((run) => ({ ...run, text: run.text.replace('⏵⏵ auto mode on', footer) })));
      expect(readFooterMode({ ...idle, rows })).toBe(mode);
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

  /* Claude Code's recap under a finished turn's row, as it drew it on its
     own once the user was away (recapScreen). Auto mode's footer and a vim
     launch show no idle sign, so only the finished turn's row past the recap
     reads the turn idle there. Manual mode's "? for shortcuts" reads idle by
     itself outside vim, so that screen is read with vim's keys too, where it
     doesn't count. */
  it.each(RECAP_MODES)('reads a finished turn under Claude Code’s own recap as idle (%s)', async mode => {
    const screen = await recapScreen(mode);
    const editorMode: EditorMode = mode === 'vim' ? 'vim' : 'normal';
    expect(readInputArea(screen)?.above.some(row => row.startsWith('※ recap: '))).toBe(true);
    expect(readScreenTurn(screen, 'vim')).toBe('idle');
    expect(readScreenTurn(screen, editorMode)).toBe('idle');
    expect(readScreenVerdict(screen, editorMode)).toEqual({ kind: 'clear' });
    expect(dialogShows(screen)).toBe(false);
  });

  /* A hosted tab's own screen in auto mode, 136 columns wide, as text. The
     dim prompt suggestion in its box is left out, since plain text can't
     draw it dim. */
  it('reads a finished turn under a recap in a hosted tab’s copied screen as idle', async () => {
    const text = readFileSync(join(SCREENS_DIR, 'recap-auto-hosted.txt'), 'utf8').replace(/\n$/, '');
    const screen = await renderScreen(136, 30, text.split('\n').join('\r\n'));
    expect(readScreenTurn(screen, 'normal')).toBe('idle');
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
    expect(dialogShows(screen)).toBe(false);
  });

  it('reads a finished turn under a recap whose first word wraps, which leaves no blank after the colon', async () => {
    const rule = '─'.repeat(29);
    const recap = ['✻ Worked for 9s · done 4:49 AM', '', '※ recap:', '  Internationalization is done', '  (turn off recaps in /config)', ''];
    const screen = await renderScreen(31, 12, [...recap, `${rule}──`, '❯ ', `${rule}──`, '  ⏵⏵ auto mode on'].join('\r\n'));
    expect(readScreenTurn(screen, 'normal')).toBe('idle');
    /* Words that run on from the colon are no recap's row. */
    const other = await renderScreen(31, 12, ['✻ Worked for 9s · done 4:49 AM', '', '※ recap:x', '', `${rule}──`, '❯ ', `${rule}──`, '  ⏵⏵ auto mode on'].join('\r\n'));
    expect(readScreenTurn(other, 'normal')).toBeNull();
  });

  it('reads a recap as history once a prompt or a running turn shows under it', async () => {
    const rule = '─'.repeat(60);
    const recap = ['✻ Worked for 9s · done 4:49 AM', '', '※ recap: Goal: retry the sync job. Next I run its', '  tests. (turn off recaps in /config)', ''];
    const next = await renderScreen(60, 12, [...recap, '❯ next', '', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\r\n'));
    expect(readScreenTurn(next, 'normal')).toBeNull();
    const running = await renderScreen(60, 12, [...recap, '✶ Garnishing… (2s)', '', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\r\n'));
    expect(readScreenTurn(running, 'normal')).toBe('working');
    /* An indented row with no recap over it is the row's own. */
    const tool = await renderScreen(60, 12, ['✻ Worked for 9s · done 4:49 AM', '', '⏺ Bash(ls)', '  ⎿  a.txt', '', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\r\n'));
    expect(readScreenTurn(tool, 'normal')).toBeNull();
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

/* Config folders of the user's own, which coding-resume.ts's
   ownClaudeConfig keeps for a tab outside MindsHub, with blanks in their
   paths: one under the home folder, which Claude Code prints from `~`, and
   one outside it. A MindsHub tab's folders, the warning's words and its
   rows come from tests/helpers/claudeScreens.ts. */
const USER_FOLDER = '~/Library/Application Support/Claude Code/my settings';
const USER_FOLDER_OUTSIDE = '/Volumes/Work Drive/team claude config';

/* The warning's rows as a named dev run's MindsHub tab showed them at 83,
   128 and 187 columns, with the run's name and the folder's id replaced by
   text of the same length. At 83 columns the path is longer than a row, so
   Claude Code cuts it where the row ends. */
const CONFIG_DIR_WARNING_DRAWN: ReadonlyArray<readonly [number, readonly string[]]> = [
  [83, [
    '  ⚠ ~/.claude/CLAUDE.md and ~/.claude/rules no longer load here because',
    '  CLAUDE_CONFIG_DIR is set · to keep using CLAUDE.md, add @~/.claude/CLAUDE.md to',
    '  ~/.cowork-factory-test/claude-mindshub/00000000-0000-4000-8000-000000000000/CL',
    '  AUDE.md',
  ]],
  [128, [
    '  ⚠ ~/.claude/CLAUDE.md and ~/.claude/rules no longer load here because CLAUDE_CONFIG_DIR is set · to keep using CLAUDE.md,',
    '  add @~/.claude/CLAUDE.md to ~/.cowork-factory-test/claude-mindshub/00000000-0000-4000-8000-000000000000/CLAUDE.md',
  ]],
  [187, [
    '  ⚠ ~/.claude/CLAUDE.md and ~/.claude/rules no longer load here because CLAUDE_CONFIG_DIR is set · to keep using CLAUDE.md, add @~/.claude/CLAUDE.md to',
    '  ~/.cowork-factory-test/claude-mindshub/00000000-0000-4000-8000-000000000000/CLAUDE.md',
  ]],
];

/* The mode line the MindsHub tab showed under the warning, and a manual
   mode line short enough for a row at 29 columns. */
const AUTO_MODE_LINE = '  ⏵⏵ auto mode on (shift+tab to cycle)';
const MANUAL_MODE_LINE = '  ⏸ manual mode on';

/* A finished turn over an empty box, with `rows` under the box over the
   mode line, as the MindsHub tab showed the warning. */
function warnedScreen(cols: number, rows: readonly string[], modeLine = AUTO_MODE_LINE): Promise<ScreenSnapshot> {
  const rule = '─'.repeat(cols);
  return renderScreen(cols, 30, ['✻ Cooked for 34s · done 9:18 AM', '', rule, '❯ ', rule, ...rows, modeLine].join('\r\n'));
}

describe("Claude Code 2.1.348's CLAUDE_CONFIG_DIR warning under the box", () => {
  it.each(CONFIG_DIR_WARNING_DRAWN)('wraps the warning as the tab drew it at %i columns', (cols, drawn) => {
    expect(warningRows(configDirWarning(DEV_RUN_FOLDER), cols)).toEqual(drawn);
  });

  /* The warning's rows and the mode line pass FOOTER_ROWS_MAX wherever the
     warning takes three rows or more. */
  it.each<[number, string, string, number]>([
    [83, 'dev run', DEV_RUN_FOLDER, 4], [100, 'dev run', DEV_RUN_FOLDER, 3], [120, 'dev run', DEV_RUN_FOLDER, 3],
    [187, 'dev run', DEV_RUN_FOLDER, 2], [83, 'release', RELEASE_FOLDER, 3], [100, 'release', RELEASE_FOLDER, 3],
    [120, 'release', RELEASE_FOLDER, 2], [187, 'release', RELEASE_FOLDER, 2],
  ])('reads the warning over the mode line as clear at %i columns (%s)', async (cols, _name, folder, count) => {
    const rows = warningRows(configDirWarning(folder), cols);
    expect(rows).toHaveLength(count);
    const screen = await warnedScreen(cols, rows);
    expect(readInputArea(screen)?.below).toEqual([...rows, AUTO_MODE_LINE]);
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
    expect(screenClear(screen, 'normal')).toBe(true);
  });

  /* The rows are left out by their structure, for any POSIX config folder,
     so a tab whose user set CLAUDE_CONFIG_DIR reads its empty box clear at
     any width. Each path wraps at its blanks, and the warning takes three
     rows or more under 112 and 103 columns. */
  it.each<[string, string, number]>([
    ['under the home folder', USER_FOLDER, 83], ['outside the home folder', USER_FOLDER_OUTSIDE, 74],
  ])("reads the warning for a config folder of the user's own %s, with blanks in its path, as clear at every width from 29 to 260", async (_where, folder, tall) => {
    const misread: number[] = [];
    let threeRowsOrMore = 0;
    for (let cols = 29; cols <= 260; cols += 1) {
      const rows = warningRows(configDirWarning(folder), cols);
      if (rows.length >= 3) threeRowsOrMore += 1;
      const screen = await warnedScreen(cols, rows, MANUAL_MODE_LINE);
      const below = readInputArea(screen)?.below;
      if (JSON.stringify(below) !== JSON.stringify([...rows, MANUAL_MODE_LINE]) || !screenClear(screen, 'normal')) misread.push(cols);
    }
    expect(threeRowsOrMore).toBe(tall);
    expect(misread).toEqual([]);
  }, 30_000);

  /* At 29 columns, the narrowest coordinator, the recorded launch
     narrow-29 cuts its mode line short and draws the effort on a row of its
     own. The dev run's path is cut across four rows, and the user's folder
     wraps at its blanks. */
  it.each<[string, string, number]>([
    ['dev run', DEV_RUN_FOLDER, 11], ["the user's own folder", USER_FOLDER, 10],
  ])("reads the warning over the recorded 29-column launch's footer as clear (%s)", async (_name, folder, count) => {
    const launch = await renderScreen(29, 30, readFileSync(join(SCREENS_DIR, 'narrow-29.ansi')));
    const rows = warningRows(configDirWarning(folder), 29);
    expect(rows).toHaveLength(count);
    const screen = withRowsUnderBox(launch, rows, 'over');
    expect(readInputArea(screen)?.below).toEqual([...rows, '  ⏸ manual mode on · ? for…', '         ◐ medium · /effort']);
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
  });

  /* Cowork's MindsHub config folders as its own function names them
     (coding-resume.ts's mindshubConfigDir): in an account's data root under
     the home folder, and in a second account's root outside it, where
     Claude Code prints the path whole. At 83 columns each warning takes
     three rows or more, so a miss would read as a menu. */
  it.each<[string, string]>([
    ["a release's account, under the home folder", mindshubConfigDir('~/.cowork')],
    ["a second account's root, outside the home folder", mindshubConfigDir('/Volumes/Work/.cowork/accounts/acct-2')],
  ])("reads the warning for Cowork's config folder of %s as clear", async (_name, folder) => {
    const rows = warningRows(configDirWarning(folder), 83);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(readScreenVerdict(await warnedScreen(83, rows), 'normal')).toEqual({ kind: 'clear' });
  });

  /* Another notice can start as the warning does. */
  it("leaves out the warning's rows under another notice that starts as it does", async () => {
    const notice = '  ⚠ ~/.claude/settings.json could not be read';
    const screen = await warnedScreen(83, [notice, ...warningRows(configDirWarning(DEV_RUN_FOLDER), 83)]);
    expect(readInputArea(screen)?.below[0]).toBe(notice);
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
  });

  /* The status line's rows as sl2-idle-empty shows them. The rows after the
     warning's last row still count. */
  it("leaves out only the warning's rows, wherever they start among the footer's rows", async () => {
    const statusLine = ['  model haiku | dir proj', '  ctx 12 pct | cost 0.01'];
    const screen = await warnedScreen(83, [...statusLine, ...warningRows(configDirWarning(DEV_RUN_FOLDER), 83)]);
    expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
    const twoStatusLines = await warnedScreen(83, [...statusLine, ...warningRows(configDirWarning(DEV_RUN_FOLDER), 83), ...statusLine]);
    expect(readScreenVerdict(twoStatusLines, 'normal')).toEqual({ kind: 'blocked', blocker: 'menu' });
  });

  it.each(['shortcuts-help', 'slash-menu', 'at-menu', 'team-focused'])('reads the warning with %s still as a menu', async (label) => {
    const { screen, editorMode } = await fixtureScreen(label);
    const rows = warningRows(configDirWarning(DEV_RUN_FOLDER), screen.cols);
    for (const at of ['over', 'after'] as const) {
      expect(readScreenVerdict(withRowsUnderBox(screen, rows, at), editorMode), at).toEqual({ kind: 'blocked', blocker: 'menu' });
    }
  });

  /* Every recorded state whose box shows something that blocks typing: the
     menus, the @ file list, the history search, the 2.1.349 pickers' search
     over the box, a dialog under the box, shell mode and the footer's
     hints. Each reads the same, and reads the turn the same, with the
     warning for the user's own folder under the box's rule, over the rows
     there, or after the footer's last row, at every width from 29 to 260.
     A dialog or a picker that takes the box's place draws no footer, so no
     warning shows with it. */
  it('reads every recorded menu, @ list, search and dialog under a box the same with the warning, at every width from 29 to 260', async () => {
    const blocked = [...await REPLAYED, ...await fixtureScreens348()]
      .filter(({ screen, editorMode }) => readInputArea(screen) !== null && readScreenVerdict(screen, editorMode).kind === 'blocked')
      .map(({ label, screen, editorMode }) => ({ label, screen, editorMode, word: verdictWord(screen, editorMode), turn: readScreenTurn(screen, editorMode) }));
    expect(blocked).toHaveLength(34);
    const changed: string[] = [];
    for (let cols = 29; cols <= 260; cols += 1) {
      const rows = warningRows(configDirWarning(USER_FOLDER), cols);
      for (const { label, screen, editorMode, word, turn } of blocked) {
        for (const at of ['over', 'after'] as const) {
          const warned = withRowsUnderBox(screen, rows, at);
          if (verdictWord(warned, editorMode) !== word || readScreenTurn(warned, editorMode) !== turn) changed.push(`${label} ${at} ${cols}`);
        }
      }
    }
    expect(changed).toEqual([]);
  }, 30_000);

  /* Rows that don't read as the warning's whole text count every row: a
     near miss of its words, its words without ~/.claude/rules (Claude
     Code's strings word it so too, but no recording shows it drawn),
     another file at the path's end, a relative path, a Windows path, whose
     form the rule doesn't read (no recording shows the warning on Windows),
     a row indented other than two blanks, and a warning read before its
     last row drew, alone or with a row of the @ file list after it, four
     blanks in as the recordings draw it or two blanks in, even one that
     names the CLAUDE.md in a folder of the shape of Cowork's. A row
     indented otherwise or an @ row ends the run with no last row rather
     than being skipped, so the warning's last row drawn after such rows
     counts too. Text after the path counts as its own rows, and the
     warning's rows through the path drop out only when the path ends a
     row; at 83 columns it doesn't, so the run reaches the @ row and every
     row counts. */
  const cut = warningRows(configDirWarning(DEV_RUN_FOLDER), 83).slice(0, -1);
  it.each<[string, readonly string[]]>([
    ['one word changed', warningRows(configDirWarning(DEV_RUN_FOLDER).replace('load here', 'load there'), 83)],
    ['another config variable', warningRows(configDirWarning(DEV_RUN_FOLDER).replace('CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_CONFIG_DIR'), 83)],
    ['its words without ~/.claude/rules', warningRows(configDirWarning(DEV_RUN_FOLDER, CONFIG_DIR_WORDS.replace('and ~/.claude/rules no longer load', 'no longer loads')), 83)],
    ["another file at the path's end", warningRows(configDirWarning(DEV_RUN_FOLDER).replace(/CLAUDE\.md$/u, 'AGENTS.md'), 83)],
    ['a relative path', warningRows(configDirWarning('work/report/claude config'), 83)],
    ['a Windows path', warningRows(`${CONFIG_DIR_WORDS} C:\\Users\\me\\AppData\\Roaming\\claude config\\CLAUDE.md`, 83)],
    ['a Windows path under the home folder', warningRows(`${CONFIG_DIR_WORDS} ~\\.cowork\\claude-mindshub\\project-1\\CLAUDE.md`, 83)],
    ['its last row drawn four blanks in', [...cut, '    AUDE.md']],
    ['its last row not drawn yet', cut],
    ['its last row drawn after rows of the @ file list four blanks in', [
      ...cut, '    + notes.txt', '    + .claude/', '    * Explore (agent)             Fast read-only search agent', '  AUDE.md',
    ]],
    ['its last row drawn after an @ row two blanks in', [...cut, '  + notes.txt', '  AUDE.md']],
    ['its last row not drawn yet, then an @ row', [...cut, '    + docs/CLAUDE.md']],
    ['its last row not drawn yet, then an @ row two blanks in', [...cut, '  + docs/CLAUDE.md']],
    ["its last row not drawn yet, then an @ row for the CLAUDE.md in a folder of Cowork's shape", [...cut, '    + vendor/claude-mindshub/project-1/CLAUDE.md']],
    ["its last row not drawn yet, then an @ row two blanks in for the CLAUDE.md in a folder of Cowork's shape", [...cut, '  + vendor/claude-mindshub/project-1/CLAUDE.md']],
    ['text after its path, then an @ row two blanks in', [...warningRows(`${configDirWarning(DEV_RUN_FOLDER)} (see /memory)`, 83), '  + docs/CLAUDE.md']],
  ])('counts the rows of a warning with %s, so it reads as a menu at 83 columns', async (_case, rows) => {
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(readScreenVerdict(await warnedScreen(83, rows), 'normal')).toEqual({ kind: 'blocked', blocker: 'menu' });
  });

  /* The @ file list's "+ " ends the run wherever a row starts with it, so
     the warning for a config folder of the user's own whose path holds a
     " + " word counts every row at a width that wraps that word to a row's
     start (CONFIG_DIR_WARNING's one known cost). At 41 and 42 columns the
     warning then takes six rows, so the screen reads as a menu and holds
     the send. At 167 and 168 columns the word starts the second of two
     rows, which with the mode line stay within FOOTER_ROWS_MAX. */
  it("counts every row of the warning for a user's folder whose path wraps a \" + \" word to a row's start", async () => {
    const folder = '~/work/Claude + Codex/config';
    expect(warningRows(configDirWarning(folder), 41).slice(-2)).toEqual(['  @~/.claude/CLAUDE.md to ~/work/Claude', '  + Codex/config/CLAUDE.md']);
    const plusFirst: number[] = [];
    const notClear: string[] = [];
    for (let cols = 29; cols <= 260; cols += 1) {
      const rows = warningRows(configDirWarning(folder), cols);
      if (rows.some((row) => row.startsWith('  + '))) plusFirst.push(cols);
      const word = verdictWord(await warnedScreen(cols, rows, MANUAL_MODE_LINE), 'normal');
      if (word !== 'clear') notClear.push(`${cols} ${word}`);
    }
    expect(plusFirst).toEqual([41, 42, 167, 168]);
    expect(notClear).toEqual(['41 menu', '42 menu']);
  }, 30_000);

  /* At 90 columns the path ends its row, so the rows through it drop out,
     and the text after it and the @ row count with the mode line: three
     rows, and a fourth reads as a menu. */
  it('drops the rows through the path when the path ends a row, and counts the text after it as its own rows', async () => {
    const rows = [...warningRows(`${configDirWarning(DEV_RUN_FOLDER)} (see /memory)`, 90), '  + docs/CLAUDE.md'];
    expect(rows.slice(2)).toEqual([`  ${DEV_RUN_FOLDER}/CLAUDE.md`, '  (see /memory)', '  + docs/CLAUDE.md']);
    expect(readScreenVerdict(await warnedScreen(90, rows), 'normal')).toEqual({ kind: 'clear' });
    expect(readScreenVerdict(await warnedScreen(90, [...rows, '  + docs/README.md']), 'normal')).toEqual({ kind: 'blocked', blocker: 'menu' });
  });
});

/* Off macOS, Claude Code draws a reply's bullet, a tool call's and the lead's
   in a teammate list as ● where macOS draws ⏺. */
describe('the bullet Claude Code draws off macOS', () => {
  const redrawn = (screen: ScreenSnapshot): ScreenSnapshot => ({
    ...screen, rows: screen.rows.map((row) => row.map((run) => ({ ...run, text: run.text.replaceAll('⏺', '●') }))),
  });

  it('gives every recorded state the reads its macOS bullet gives', async () => {
    const states = [...await REPLAYED, ...await REPLAYED_348].filter(({ screen }) => screen.rows.some((row) => row.some((run) => run.text.includes('⏺'))));
    expect(states.length).toBeGreaterThan(50);
    const reads = (screen: ScreenSnapshot, mode: EditorMode) => ({
      verdict: readScreenVerdict(screen, mode), ready: screenReadyForEnter(screen, mode), turn: readScreenTurn(screen, mode),
      dialog: readScreenDialog(screen), asks: toolMayAsk(screen), calls: waitingCalls(screen),
    });
    for (const { label, screen, editorMode } of states) expect(reads(redrawn(screen), editorMode), label).toEqual(reads(screen, editorMode));
  });

  it('leaves a list whose teammates all run out of the footer', async () => {
    const { screen } = await fixtureScreen('team-listed-draft');
    const running = redrawn({ ...screen, rows: screen.rows.map((row) => row.map((run) => ({ ...run, text: run.text.replace('◯', '●') }))) });
    expect(readScreenVerdict(running, 'normal')).toEqual({ kind: 'text', glyphShown: true });
  });

  it('names a waiting tool call without its bullet', async () => {
    const { screen } = await fixtureScreen('running-empty');
    const rows = screen.rows.map((row) => row.map((run) => run.text).join(''));
    const box = rows.findIndex((row) => /^─{10,}/u.test(row));
    const above = ['● Bash(npm test)', '  ⎿  Waiting…', ...Array.from({ length: box - 2 }, () => '')].map((text) => (text ? [{ text, dim: false }] : []));
    expect(waitingCalls({ ...screen, rows: [...above, ...screen.rows.slice(box)] })).toEqual(['Bash(npm test)']);
  });
});

/* With Claude Code's Reduce motion setting on, a running turn's status row
   keeps a still ● in the spinner's place, on every system. */
describe('the status row Claude Code draws with Reduce motion on', () => {
  const STATUS = /^[^\s\p{L}\p{N}❯⏺●!>](?= \p{L}[^…]*…(?: \(.*\))?$)/u;
  const redraw = (screen: ScreenSnapshot, bullet: string): ScreenSnapshot => ({
    ...screen,
    rows: screen.rows.map((row) => {
      const still = STATUS.test(row.map((run) => run.text).join('').trimEnd());
      return row.map((run, at) => ({ ...run, text: (still && at === 0 ? run.text.replace(/^./u, '●') : run.text).replaceAll('⏺', bullet) }));
    }),
  });
  /* The screen with `rows` over its input box in place of what it shows there. */
  const over = async (...rows: string[]): Promise<ScreenSnapshot> => {
    const { screen } = (await REPLAYED).find(({ label }) => label === 'running-empty')!;
    const box = screen.rows.findIndex((row) => /^─{10,}/u.test(row.map((run) => run.text).join('')));
    expect(box).toBeGreaterThan(rows.length);
    const above = [...rows, ...Array.from({ length: box }, () => '')].slice(0, box).map((text) => (text ? [{ text, dim: false }] : []));
    return { ...screen, rows: [...above, ...screen.rows.slice(box)] };
  };

  it.each([['macOS', '⏺'], ['Linux', '●']])('gives every recorded state the reads its spinner gives, with the bullet of %s', async (_system, bullet) => {
    const states = [...await REPLAYED, ...await REPLAYED_348].filter(({ screen }) => screen.rows.some((row) => STATUS.test(row.map((run) => run.text).join('').trimEnd())));
    expect(states.length).toBeGreaterThan(30);
    const reads = (screen: ScreenSnapshot, mode: EditorMode) => ({
      verdict: readScreenVerdict(screen, mode), ready: screenReadyForEnter(screen, mode), turn: readScreenTurn(screen, mode),
      dialog: readScreenDialog(screen), asks: toolMayAsk(screen), calls: waitingCalls(screen), hooks: promptHooksShow(screen),
    });
    for (const { label, screen, editorMode } of states) expect(reads(redraw(screen, bullet), editorMode), label).toEqual(reads(screen, editorMode));
  });

  /* A stopped turn leaves no finished row, and neither does the lead's reply
     while its teammates run. */
  it.each([['tb-text-after-esc', 'idle'], ['team-listed', null]])('reads no running turn from a reply that starts “Let me think…” on %s', async (state, turn) => {
    const { screen, editorMode } = [...await REPLAYED, ...await REPLAYED_348].find(({ label }) => label === state)!;
    const linux = redraw(screen, '●');
    const box = linux.rows.findIndex((row) => /^─{10,}/u.test(row.map((run) => run.text).join('')));
    const last = linux.rows.slice(0, box).reduce((found, row, y) => (row[0]?.text.startsWith('●') ? y : found), -1);
    expect(last).toBeGreaterThan(-1);
    const thinks = { ...linux, rows: linux.rows.map((row, y) => (y === last ? [{ text: '● Let me think about this…', dim: false }] : row)) };
    expect(readScreenTurn(screen, editorMode)).toBe('idle');
    expect(readScreenTurn(thinks, editorMode)).toBe(turn);
  });

  /* Claude Code can leave the idle footer up for a frame while a turn runs (r10-100x24-3-escesc-second-esc). */
  it('reads a running turn from a status row with its time over an idle footer', async () => {
    const { screen } = (await REPLAYED).find(({ label }) => label === 'idle-empty')!;
    const box = screen.rows.findIndex((row) => /^─{10,}/u.test(row.map((run) => run.text).join('')));
    const still = { ...screen, rows: screen.rows.map((row, y) => (y < box - 1 ? [] : y === box - 1 ? [{ text: '● Composing… (12s · ↓ 290 tokens)', dim: false }] : row)) };
    expect(readScreenTurn(still, 'normal')).toBe('working');
  });

  /* Rows Claude Code 2.1.358 drew with the setting on. */
  it('reads the prompt hooks row', async () => {
    expect(promptHooksShow(await over('❯ Say hello in one word.', '', '● Ebbing… (running UserPromptSubmit hooks… 0/2 · 0s)'))).toBe(true);
  });

  it.each([
    ['the status row alone', ['● Bunning…'], 'nothing'],
    ['a reply over the status row', ['● Let me look…', '', '● Bunning…'], 'output'],
    ['a reply over a spinner', ['● Let me look…', '', '✻ Bunning…'], 'output'],
    ['a finished reply that ends in an ellipsis', ['● And so on…', '', '✻ Worked for 3s'], 'output'],
    ['a tool’s line', ['● Reading 1 file… (ctrl+o to expand)'], 'output'],
    ['a status row caught half drawn', ['● Fermenting… (0s · ↓ 25 tok'], null],
    ['a status row a narrow terminal wraps', ['● Swooping… (running PostToolUse hook ·', '0s · ↓ 25 tokens)', '  ⎿  Tip: Use /btw to ask'], null],
    ['one wrapped after a dot', ['● Drizzling… (4s · ↓ 555 tokens', ' · thinking)'], null],
    ['a wrapped reply', ['● Wait… (as the file', '  says)'], 'output'],
    ['a reply with a second paragraph', ['● Wait… (as the file', '', '  The file says so)'], 'output'],
  ])('tells %s from what the turn showed', async (_name, rows, after) => {
    const message = screenMessage([{ kind: 'typed', text: 'Say hello in one word.' }]);
    expect(readTakeBackScreen(await over('❯ Say hello in one word.', '', ...rows), message).after).toBe(after);
  });
});

/*
 * The screen check against Claude Code 2.1.348's recordings
 * (claude-screens-2.1.348.json), which tests/helpers/claudeScreens.ts
 * replays as it replays 2.1.337's: the folder trust dialog, the keys the
 * key log records as `recalled` on an empty box, a background shell's
 * footer pill, and what a typed key, a typed chunk, a paste and other keys
 * do while the pill has focus.
 */

const REPLAYED_348 = fixtureScreens348();

/* The verdict's kind, or the blocker of a blocked one. */
function verdictWord(screen: ScreenSnapshot, editorMode: EditorMode): string {
  const verdict = readScreenVerdict(screen, editorMode);
  return verdict.kind === 'blocked' ? verdict.blocker : verdict.kind;
}

/* The states where Down moved focus from the empty box to the footer's
   pill for the background shell. */
const PILL_FOCUSED = [
  'v348-pill-focused', 'v348-pill-focused-2', 'v348-pill-focused-3', 'v348m-pill-focused', 'v348m-pill-focused-3',
  'v348p-pill-focused',
];

/* Whether the footer under the box shows the pill's focus. */
function pillFocused(screen: ScreenSnapshot): boolean {
  return readInputArea(screen)?.below.some((row) => row.includes('enter to view tasks')) ?? false;
}

describe("the screen check on Claude Code 2.1.348's recordings", () => {
  it('covers the trust dialog, the keys on an empty box and the focused task pill', async () => {
    expect(SCREEN_MANIFEST_348.claude_code).toBe('2.1.348');
    const labels = (await REPLAYED_348).map((replayed) => replayed.label);
    expect(labels).toHaveLength(50);
    expect(new Set(labels).size).toBe(50);
    expect(labels).toEqual(expect.arrayContaining([
      'v348-trust-dialog', 'v348-trust-yes', 'v348-idle-after-trust', 'v348-down-no-panel', 'v348m-idle-after-trust',
      'v348m-down-no-panel', 'v348-idle-shell', 'v348-pill-typed', 'v348p-pill-typed-chunk', 'v348p-pill-pasted',
      'v348-task-view', 'v348p-pill-ctrl-r', ...PILL_FOCUSED,
    ]));
  });

  it('measures both ways: no false clear, no false ready and no false hold in 50 states', async () => {
    const replayed = (await REPLAYED_348).map((r) => ({
      label: r.label, truth: r.truth, check: r.check,
      clear: screenClear(r.screen, r.editorMode), ready: screenReadyForEnter(r.screen, r.editorMode),
    }));
    const falseClears = replayed.filter((r) => r.clear && !r.truth.clear).map((r) => r.label);
    const falseReady = replayed.filter((r) => r.ready && !r.truth.ready).map((r) => r.label);
    const falseHolds = replayed.filter((r) => (r.truth.clear && !r.clear) || (r.truth.ready && !r.ready)).map((r) => r.label);
    const offCheck = replayed.filter((r) => r.clear !== r.check.clear || r.ready !== r.check.ready).map((r) => r.label);
    expect({ falseClears, falseReady, falseHolds, offCheck }).toEqual({ falseClears: [], falseReady: [], falseHolds: [], offCheck: [] });
  });

  it('reads the turn each recording shows: 36 right and none wrong', async () => {
    const named = (await REPLAYED_348).filter((r) => r.turn !== undefined);
    const wrong = named.filter((r) => readScreenTurn(r.screen, r.editorMode) !== r.turn).map((r) => r.label);
    expect(named).toHaveLength(36);
    expect(wrong).toEqual([]);
  });

  /* Auto mode's footer shows "(shift+tab to cycle)" where manual mode shows
     "? for shortcuts", and no turn has finished yet, so the empty box right
     after the trust dialog shows no sign of the turn in auto mode. */
  it('reads the empty box right after the trust dialog as clear, with no turn in auto mode and idle in manual mode', async () => {
    for (const [label, turn] of [['v348-idle-after-trust', null], ['v348m-idle-after-trust', 'idle']] as const) {
      const { screen, editorMode } = await fixtureScreen348(label);
      expect(readScreenVerdict(screen, editorMode), label).toEqual({ kind: 'clear' });
      expect(readScreenTurn(screen, editorMode), label).toBe(turn);
    }
  });

  /* The focus on the task pill returns to the box with the first typed
     key, so it reads as the box's (claude-screen.ts's header, `menu`). */
  it.each(PILL_FOCUSED)('reads %s, where Down focused the task pill, as clear', async (label) => {
    const { screen, editorMode } = await fixtureScreen348(label);
    expect(readInputArea(screen)).toMatchObject({ glyph: '❯', text: '' });
    expect(readInputArea(screen)?.below.filter((row) => row.includes('enter to view tasks'))).toHaveLength(1);
    expect(readScreenVerdict(screen, editorMode)).toEqual({ kind: 'clear' });
    expect(screenTypable(screen, editorMode)).toBe(true);
    /* The finished turn's row over the box still says the turn ended. */
    expect(readScreenTurn(screen, editorMode)).toBe('idle');
  });

  /* Each write the recordings tried from the focused pill, after the screen
     right before it: a typed key, a typed chunk of 23 characters, and a
     two-line bracketed paste, which came 2 s after the Down that focused
     the pill again (v348p-k14-down's last frame). Each went into the box
     and took the focus back, so the box shows the write whole, as the
     check before Cowork's Enter asks (checkTypedBox). */
  it.each<[string, () => Promise<ScreenSnapshot>, ScreenMessagePart]>([
    ['v348-pill-typed', async () => (await fixtureScreen348('v348-pill-focused')).screen, { kind: 'typed', text: 'x' }],
    ['v348m-pill-typed', async () => (await fixtureScreen348('v348m-pill-focused')).screen, { kind: 'typed', text: 'x' }],
    ['v348p-pill-typed-chunk', async () => (await fixtureScreen348('v348p-pill-focused')).screen, { kind: 'typed', text: 'hello there from cowork' }],
    ['v348p-pill-pasted', async () => (await keyDrawScreens('v348p-k14-down')).after.at(-1)!, { kind: 'pasted', text: 'pasted line one\npasted line two' }],
  ])('reads the write of %s, from the focused pill, in the box', async (label, focused, part) => {
    expect(pillFocused(await focused())).toBe(true);
    const { screen, editorMode } = await fixtureScreen348(label);
    expect(pillFocused(screen)).toBe(false);
    expect(readScreenVerdict(screen, editorMode)).toEqual({ kind: 'text', glyphShown: true });
    expect(readBoxWritten(screen, '', [part])).toBe('whole');
  });

  /* terminal-typing.test.ts's "typed words" pins what Cowork's first write from the focused pill starts with. */

  /* Each recorded Down, Up, Ctrl+R and Ctrl+_, by what the screen read
     right before it and once it first drew. A key that drew nothing reads
     the same after it. Down on the trust dialog moves its cursor; on the
     empty box with no panel it changes nothing but the footer's effort
     hint; with the footer's pill offering "↓ to manage" it focuses the
     pill, which reads as the box's; and after Up's recall it goes back to
     the empty box. On the focused pill, Up gives the box focus back, a
     second Down opens the task's view, and Ctrl+R opens the history
     search. */
  it.each<[string, string, string]>([
    ['v348-k01-down', 'unrecognized', 'unrecognized'],
    ['v348-k04-down', 'clear', 'clear'],
    ['v348-k05-up', 'clear', 'clear'],
    ['v348-k06-ctrl_r', 'clear', 'menu'],
    ['v348-k08-ctrl_underscore', 'clear', 'clear'],
    ['v348-k12-ctrl_underscore', 'clear', 'text'],
    ['v348-k18-down', 'clear', 'clear'],
    ['v348-k24-down', 'clear', 'clear'],
    ['v348-k28-up', 'clear', 'text'],
    ['v348-k29-down', 'text', 'clear'],
    ['v348-k30-up', 'clear', 'text'],
    ['v348-k31-down', 'text', 'clear'],
    ['v348-k32-down', 'clear', 'clear'],
    ['v348m-k01-down', 'unrecognized', 'unrecognized'],
    ['v348m-k04-down', 'clear', 'clear'],
    ['v348m-k05-up', 'clear', 'clear'],
    ['v348m-k06-ctrl_r', 'clear', 'menu'],
    ['v348m-k08-ctrl_underscore', 'clear', 'clear'],
    ['v348m-k12-ctrl_underscore', 'clear', 'text'],
    ['v348m-k18-down', 'clear', 'clear'],
    ['v348m-k24-down', 'clear', 'clear'],
    ['v348m-k28-up', 'clear', 'text'],
    ['v348m-k29-down', 'text', 'clear'],
    ['v348m-k30-up', 'clear', 'text'],
    ['v348m-k31-down', 'text', 'clear'],
    ['v348m-k32-down', 'clear', 'clear'],
    ['v348p-k01-down', 'unrecognized', 'unrecognized'],
    ['v348p-k07-up', 'clear', 'text'],
    ['v348p-k08-down', 'text', 'clear'],
    ['v348p-k10-down', 'clear', 'clear'],
    ['v348p-k14-down', 'clear', 'clear'],
    ['v348p-k20-down', 'clear', 'clear'],
    ['v348p-k21-up', 'clear', 'clear'],
    ['v348p-k24-down', 'clear', 'clear'],
    ['v348p-k25-down', 'clear', 'unrecognized'],
    ['v348p-k28-down', 'clear', 'clear'],
    ['v348p-k29-ctrl_r', 'clear', 'menu'],
  ])('reads the screen at %s as %s before it and %s once it drew', async (label, before, after) => {
    const draw = await keyDrawScreens(label);
    expect(verdictWord(draw.before, draw.editorMode)).toBe(before);
    expect(verdictWord(draw.after[0] ?? draw.before, draw.editorMode)).toBe(after);
  });

  /* Every key the table above reads: each drew its first change within
     150 ms of its write to the pty, at load averages of 55 to 81. */
  it('draws each recorded Down, Up, Ctrl+R and Ctrl+_ within 150 ms', () => {
    const keys = SCREEN_MANIFEST_348.key_draws.flatMap((session) => session.keys);
    expect(keys).toHaveLength(37);
    expect(keys.filter((key) => key.after.length === 0).map((key) => key.label))
      .toEqual(['v348-k05-up', 'v348-k08-ctrl_underscore', 'v348m-k05-up', 'v348m-k08-ctrl_underscore']);
    expect(Math.max(...keys.flatMap((key) => key.after.slice(0, 1).map((draw) => draw.ms)))).toBeLessThanOrEqual(150);
  });

  /* A MindsHub tab draws the CLAUDE_CONFIG_DIR warning over the mode line,
     which at 100 and 120 columns takes three rows (CONFIG_DIR_WARNING in
     claude-screen.ts). */
  it("reads each recorded state with a box the same with the CLAUDE_CONFIG_DIR warning over its footer", async () => {
    const changed: string[] = [];
    let read = 0;
    for (const { label, screen, editorMode } of await REPLAYED_348) {
      if (!readInputArea(screen)) continue;
      read += 1;
      const warned = withRowsUnderBox(screen, warningRows(configDirWarning(DEV_RUN_FOLDER), screen.cols), 'over');
      if (verdictWord(warned, editorMode) !== verdictWord(screen, editorMode)
        || readScreenTurn(warned, editorMode) !== readScreenTurn(screen, editorMode)) changed.push(label);
    }
    expect(read).toBe(43);
    expect(changed).toEqual([]);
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

  /* Claude Code 2.1.352 drew this box for a Chat send whose image path
     Cowork pasted, which it attached as an image. */
  it("reads a pasted image path as Claude Code's image placeholder or its text, and nothing else", () => {
    const path = "'/Users/me/.cowork/library/p1/images/0b6c.png'";
    const written = [typed('What does this image show? Reply in one line. \n'), pasted(path)];
    expect(readBoxWritten(inputScreen('What does this image show? Reply in one line.\n[Image #3]', 100), '', written)).toBe('whole');
    expect(readBoxWritten(inputScreen(`What does this image show? Reply in one line.\n${path}`, 100), '', written)).toBe('whole');
    expect(readBoxWritten(inputScreen('What does this image show? Reply in one line.', 100), '', written)).toBe('part');
    /* A paste's placeholder is another paste, and an image placeholder never
       stands for a typed path or a pasted text that names no image. */
    expect(readBoxWritten(inputScreen('What does this image show? Reply in one line.\n[Pasted text #1]', 100), '', written)).toBe('other');
    expect(readBoxWritten(inputScreen('What does this image show? Reply in one line.\n[Image #3]', 100), '', [written[0], typed(path)])).toBe('other');
    expect(readBoxWritten(inputScreen('[Image #1]', 100), '', [pasted("'/Users/me/notes.pdf'")])).toBe('other');
    expect(readBoxWritten(inputScreen('[Image #1] [Image #2]', 100), '', [pasted(path)])).toBe('other');
    expect(readBoxWords(inputScreen('What does this image show? Reply in one line.\n[Image #3]', 100), written)).toBe('cowork');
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

  it('names each call that waits by the row over it, whatever its glyph blinks to', () => {
    const waiting = (...rows: string[]) => waitingCalls(transcriptScreen(rows, 'fix it', COLS));
    expect(waiting('⏺ Bash(touch q4-ran.txt)', '  ⎿  Waiting…', '')).toEqual(['Bash(touch q4-ran.txt)']);
    expect(waiting('  Bash(touch q4-ran.txt)', '  ⎿  Waiting…', '')).toEqual(['Bash(touch q4-ran.txt)']);
    expect(waiting('⏺ Bash(ls)', '  ⎿  Running…', '', '⏺ Bash(pwd)', '  ⎿  Waiting…', '')).toEqual(['Bash(pwd)']);
    expect(waiting('⏺ Bash(ls)', '  ⎿  Waiting…', '', '⏺ Bash(pwd)', '  ⎿  Waiting…', '')).toEqual(['Bash(pwd)', 'Bash(ls)']);
    /* The status row names no call of its own, so it takes the row of the
       call it draws under. */
    expect(waiting('⏺ Bash(ls)', '  ⎿  Waiting…', '', '✻ Baking… (running PreToolUse hook · 1s)', '')).toEqual(['Bash(ls)', 'Bash(ls)']);
    expect(waiting('  ⎿  Waiting…', '')).toEqual(['']);
    expect(waiting('⏺ Bash(ls)', '  ⎿  (No output)', '')).toEqual([]);
    expect(waitingCalls(null)).toEqual([]);
  });

  it('reads a dialog from its first chunk, which takes the place of the box, and no dialog on a box nothing blocks', () => {
    expect(dialogShows(firstDraw)).toBe(true);
    expect(dialogShows(dialog)).toBe(true);
    expect(dialogShows(toolLine)).toBe(false);
    expect(dialogShows(done)).toBe(false);
    expect(dialogShows(inputScreen('fix it', COLS))).toBe(false);
  });

  it('tells the rewind list from the permission, question, trust and teammate dialogs that take the box\'s place too', async () => {
    for (const label of ['rewind-list', 'p349-rewind-list']) {
      const { screen } = await fixtureScreen(label);
      expect([label, rewindListShows(screen), dialogShows(screen)]).toEqual([label, true, true]);
    }
    for (const label of ['bash-dialog', 'ask-dialog', 'trust-dialog', 'teammate-dialog', 'ask-review-answers', 'p349-model-picker', 'p349-config-open', 'p349-rewind-closed']) {
      expect([label, rewindListShows((await fixtureScreen(label)).screen)]).toEqual([label, false]);
    }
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

/* Claude Code draws its own block cursor, when it doesn't use the
   terminal's, as one inverse cell that isn't dim. Over a placeholder or a
   prompt suggestion the cell holds the dim text's first character, and the
   box is still empty. Over a character the user typed, no dim text follows
   the cell, and the box holds that character. */
describe.each(BLOCK_CURSOR_RECORDINGS.map((recording) => [recording.name, recording] as const))(
  "Claude Code's block cursor on a prompt suggestion, %s",
  (_name, recording) => {
    it('reads the box that shows only the suggestion as clear', async () => {
      const screen = await blockCursorScreen(recording, 'suggestion');
      expect(readInputArea(screen)).toMatchObject({ text: '', drawn: recording.suggestion });
      expect(readScreenVerdict(screen, 'normal')).toEqual({ kind: 'clear' });
      expect(screenClear(screen, 'normal')).toBe(true);
      expect(dialogShows(screen)).toBe(false);
      expect(readScreenTurn(screen, 'normal')).toBe('idle');
    });

    it('reads the placeholder and the empty box under the cursor as clear', async () => {
      const placeholder = await blockCursorScreen(recording, 'placeholder');
      expect(readInputArea(placeholder)?.text).toBe('');
      expect(readInputArea(placeholder)?.drawn).toMatch(/^Try "/u);
      expect(readScreenVerdict(placeholder, 'normal')).toEqual({ kind: 'clear' });
      const empty = await blockCursorScreen(recording, 'empty');
      expect(readInputArea(empty)).toMatchObject({ text: '', drawn: '' });
      expect(readScreenVerdict(empty, 'normal')).toEqual({ kind: 'clear' });
    });

    it('reads the suggestion as clear with the tab out of focus, back in focus, and again after each cut and after the file list closed', async () => {
      for (const state of ['focus_out', 'focus_in', 'cleared_first', 'tab_cleared', 'at_cleared'] as const) {
        const screen = await blockCursorScreen(recording, state);
        expect(readInputArea(screen), state).toMatchObject({ text: '', drawn: recording.suggestion });
        expect(readScreenVerdict(screen, 'normal'), state).toEqual({ kind: 'clear' });
      }
    });

    it("reads the suggestion's first character, once the user typed it, as text, with the cursor after it and on it", async () => {
      const first = [...recording.suggestion][0];
      for (const state of ['typed_first', 'home_first'] as const) {
        const screen = await blockCursorScreen(recording, state);
        expect(readInputArea(screen), state).toMatchObject({ text: first, drawn: first });
        expect(readScreenVerdict(screen, 'normal'), state).toEqual({ kind: 'text', glyphShown: true });
        expect(screenClear(screen, 'normal'), state).toBe(false);
      }
    });

    it('reads the suggestion Tab took into the box as text, with the cursor after it and on its first character', async () => {
      for (const state of ['tab_accepted', 'tab_home'] as const) {
        const screen = await blockCursorScreen(recording, state);
        expect(readInputArea(screen)?.text, state).toBe(recording.suggestion);
        expect(readScreenVerdict(screen, 'normal'), state).toEqual({ kind: 'text', glyphShown: true });
      }
    });

    it("keeps the cursor cell's inverse mark in the snapshot the pty host posts, and reads no snapshot whose mark has another type", async () => {
      const screen = await blockCursorScreen(recording, 'suggestion');
      const posted: unknown = JSON.parse(JSON.stringify(screen));
      expect(readScreenSnapshot(posted)).toEqual(screen);
      expect(readInputArea(readScreenSnapshot(posted)!)?.text).toBe('');
      expect(readScreenSnapshot({ cols: screen.cols, rows: [[{ text: 'n', dim: false, inverse: 'yes' }]] })).toBeNull();
    });

    it("reads the file list that @ opened as a menu, and the user's draft as text", async () => {
      expect(readScreenVerdict(await blockCursorScreen(recording, 'at_menu'), 'normal')).toEqual({ kind: 'blocked', blocker: 'menu' });
      const draft = await blockCursorScreen(recording, 'draft');
      expect(readInputArea(draft)?.text).toBe(SUGGESTION_DRAFT);
      expect(readScreenVerdict(draft, 'normal')).toEqual({ kind: 'text', glyphShown: true });
    });
  },
);

/*
 * The dialog that blocks the agent (readScreenDialog), which the agent-list
 * poll posts as each session's screen: Claude Code 2.1.355's recordings of a
 * connector tool's permission dialog under a held hook and of its write
 * tool, of a requiresUserInteraction tool, of Bash and of an MCP server's
 * request for input, replayed at each frame end; every state of the 2.1.337
 * and 2.1.348 recordings; and drawn screens for the dialogs the recordings
 * don't reach.
 */
describe('the dialog that blocks the agent, for the agent-list poll', () => {
  const FRAME_END = '\x1b[?2026l';
  const COLS = 120;
  const rule = '─'.repeat(COLS);
  const drawn = (texts: readonly string[]): ScreenSnapshot => ({ cols: COLS, rows: texts.map((text) => [{ text, dim: false }]) });
  const transcript = ['❯ Call the tool once. Do nothing else.', '', '⏺ Calling Claude Docs… (ctrl+o to expand)', ''];

  it.each<[DialogRecording, ScreenDialog]>([
    ['mcp-permission-held', { dialog: 'permission', tool: 'Claude Docs — Guide', agent: null, header_shown: true }],
    ['mcp-permission-write', { dialog: 'permission', tool: 'Claude Docs — Create doc, tab, or comment', agent: null, header_shown: true }],
    ['mcp-permission-rui', { dialog: 'permission', tool: 'probe-srv — Confirm Card', agent: null, header_shown: true }],
    ['bash-permission', { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true }],
    ['elicitation', { dialog: 'unreadable', tool: null, agent: null, header_shown: false }],
  ])('reads the recorded %s screen as its dialog', async (recording, read) => {
    expect(readScreenDialog(await dialogScreen(recording))).toEqual(read);
  });

  /* What the frame ends read in order, each run of equal reads once: no
     dialog through the launch's idle box and the running turn, then the
     dialog from its first frame on. The elicitation recording first asks
     for the ask_user tool's permission, which the probe allowed. */
  const PERMISSION_ONLY = (tool: string): readonly (ScreenDialog | null)[] => [null, { dialog: 'permission', tool, agent: null, header_shown: true }];
  it.each<[DialogRecording, readonly (ScreenDialog | null)[]]>([
    ['mcp-permission-held', PERMISSION_ONLY('Claude Docs — Guide')],
    ['mcp-permission-write', PERMISSION_ONLY('Claude Docs — Create doc, tab, or comment')],
    ['mcp-permission-rui', PERMISSION_ONLY('probe-srv — Confirm Card')],
    ['bash-permission', PERMISSION_ONLY('Bash')],
    ['elicitation', [null, { dialog: 'permission', tool: 'probe-srv — Ask User', agent: null, header_shown: true }, null, { dialog: 'unreadable', tool: null, agent: null, header_shown: false }]],
  ])('reads each frame end of the %s recording, from the idle box to the dialog', async (recording, runs) => {
    const raw = dialogRecording(recording);
    const ends: number[] = [];
    for (let at = raw.indexOf(FRAME_END); at !== -1; at = raw.indexOf(FRAME_END, at + 1)) ends.push(at + FRAME_END.length);
    const reads = await Promise.all(ends.map(async (end) => readScreenDialog(await dialogScreen(recording, end))));
    const seen = reads.reduce<(ScreenDialog | null)[]>((kept, read) => (
      JSON.stringify(kept.at(-1)) === JSON.stringify(read) && kept.length > 0 ? kept : [...kept, read]), []);
    expect(seen).toEqual(runs);
    /* The launch drew its idle box before the prompt went in. */
    const first = reads.findIndex((read) => read !== null);
    const idle = await Promise.all(ends.slice(0, first).map(async (end) => readInputArea(await dialogScreen(recording, end))?.glyph));
    expect(idle).toContain('❯');
  });

  it('reads the dialogs the 2.1.337 and 2.1.348 recordings hold, and no dialog on any other state', async () => {
    const reads = [...await REPLAYED, ...await fixtureScreens348()]
      .map((replayed) => [replayed.label, readScreenDialog(replayed.screen)] as const)
      .filter(([, read]) => read !== null);
    expect(Object.fromEntries(reads)).toEqual({
      'bash-dialog': { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true },
      'dialog-over-typed': { dialog: 'permission', tool: 'Bash', agent: null, header_shown: true },
      'teammate-dialog': { dialog: 'permission', tool: 'Bash', agent: 'worker3', header_shown: true },
      'ask-dialog': { dialog: 'unreadable', tool: null, agent: null, header_shown: false },
      'ask-review-answers': { dialog: 'unreadable', tool: null, agent: null, header_shown: false },
    });
  });

  it('reads the trust prompt, /model, /config and the rewind list, which the user or another path answers, as no dialog', async () => {
    const left = [...await REPLAYED, ...await fixtureScreens348()]
      .filter((replayed) => /trust-dialog|trust-yes|p349-(?:model-picker|config-open|config-esc-once|rewind-list)$/u.test(replayed.label));
    expect(left.map((replayed) => replayed.label).sort()).toEqual([
      'p349-config-esc-once', 'p349-config-open', 'p349-model-picker', 'p349-rewind-list', 'trust-dialog',
      'v348-trust-dialog', 'v348-trust-yes', 'v348m-trust-dialog', 'v348m-trust-yes',
    ]);
    for (const replayed of left) {
      expect(dialogShows(replayed.screen), replayed.label).toBe(true);
      expect(readScreenDialog(replayed.screen), replayed.label).toBeNull();
    }
    expect(readScreenDialog(await renderScreen(29, 30, readFileSync(join(SCREENS_DIR, 'trust-29.ansi'))))).toBeNull();
    const approval = drawn(['', rule, '  New MCP server found in this project: probe-srv', '', '    Use this MCP server',
      '  ❯ Continue without using this MCP server', '', '  enter to confirm · esc to reject']);
    expect(readScreenDialog(approval)).toBeNull();
  });

  it('reads a permission dialog over a box that holds text, before and after the box clears', async () => {
    expect(readScreenDialog(await askOverTextScreen('words'))).toEqual({ dialog: 'permission', tool: 'Bash', agent: null, header_shown: true });
    expect(readScreenDialog(await askOverTextScreen('cleared'))).toEqual({ dialog: 'permission', tool: 'Bash', agent: null, header_shown: true });
    /* Over the box, only a permission dialog reads: tray-send presses its
       own words out from under any other. */
    const other = drawn([...transcript, rule, ' Something new', ' ❯ 1. Go on', '', '  Send or clear your message to answer', rule,
      '❯ fix the test', rule, '  ⏸ manual mode on']);
    expect(dialogOverTextShows(other)).toBe(true);
    expect(readScreenDialog(other)).toBeNull();
  });

  it.each<[string, readonly string[], ScreenDialog | null]>([
    ['a dialog Factory has never seen', [' Something new', ' Pick one', '', ' ❯ 1. Go on', '   2. Stop', '', ' Esc to cancel'],
      { dialog: 'unreadable', tool: null, agent: null, header_shown: false }],
    ['a permission dialog under a header Factory has no tool for', [' Notebook cell', ' x.ipynb', '', ' Do you want to proceed?', ' ❯ 1. Yes',
      '   2. No'], { dialog: 'permission', tool: null, agent: null, header_shown: true }],
    ['a question of its own under a header Factory has no tool for', [' Notebook cell', ' x.ipynb', '', ' Do you want to edit cell 3?',
      ' ❯ 1. Yes', '   2. No'], { dialog: 'unreadable', tool: null, agent: null, header_shown: false }],
    ['a header that names an Object property', [' constructor', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'],
      { dialog: 'permission', tool: null, agent: null, header_shown: true }],
    ['a Tool use dialog of a tool that is not an MCP tool', [' Tool use', ' WebFetch(url: "https://example.test")', '', ' Do you want to proceed?',
      ' ❯ 1. Yes', '   2. No'], { dialog: 'permission', tool: null, agent: null, header_shown: true }],
    ["a teammate's MCP permission dialog", [' Tool use · from the worker3 agent', ' Linear — Save issue Tool: (MCP)', '',
      ' Do you want to proceed?', ' ❯ 1. Yes', '   3. No'], { dialog: 'permission', tool: 'Linear — Save issue', agent: 'worker3', header_shown: true }],
    ['a permission question with no choice under it yet', [' Tool use', ' Claude Docs — Guide Tool: (MCP)', '', ' Do you want to proceed?'],
      { dialog: 'unreadable', tool: null, agent: null, header_shown: false }],
    ['the first rows of a dialog, with no question or keys yet', [' Bash command', ' Create empty file x', '', '╌'.repeat(COLS)], null],
    ['the effort nudge in the box\u2019s place', ['  High effort uses more tokens per task than medium.', '', '  ❯ Apply (all models)',
      '  Enter to confirm · Esc close · Closes in 9s'], null],
    ['the use case chooser', ['  Choose your Life Sciences use case', '  ❯ 1. Research', '  Your message waits until you choose'], null],
  ])('reads %s in the box\u2019s place', (_case, dialog, read) => {
    expect(readScreenDialog(drawn([...transcript, rule, ...dialog]))).toEqual(read);
  });

  /* The built-in file and fetch dialogs as Claude Code 2.1.3xx draws them,
     row for row from the round 2 permission-choice probe's screens (only
     the dashed rows' width and the scratch folder in the Read dialog's rows
     differ), each with its own question. */
  const DASHED = '╌'.repeat(COLS);
  const ACCEPT_EDITS = '   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)';
  it.each<[string, readonly string[], ScreenDialog]>([
    ['Create file', [' Create file', ' new1.txt', '', DASHED, '  1 hi', DASHED, '', ' Do you want to create new1.txt?', ' ❯ 1. Yes',
      ACCEPT_EDITS, '   3. No', '', ' tab to amend · esc to cancel'], { dialog: 'permission', tool: 'Write', agent: null, header_shown: true }],
    ['Edit file', [' Edit file', ' existing.txt', '', DASHED, ' 1 -old', ' 1 +new', DASHED, '', ' Do you want to make this edit to existing.txt?',
      ' ❯ 1. Yes', ACCEPT_EDITS, '   3. No', '', ' tab to amend · esc to cancel'], { dialog: 'permission', tool: 'Edit', agent: null, header_shown: true }],
    ['Fetch', [' Fetch', ' Claude wants to fetch content from example.com', '', DASHED, ' url: https://example.com/', ' prompt: title', DASHED,
      '', ' Do you want to allow Claude to fetch this content?', ' ❯ 1. Yes', "   2. Yes, and don't ask again for example.com",
      '   3. No, and tell Claude what to do differently', '', ' enter to confirm · esc to cancel'], { dialog: 'permission', tool: 'WebFetch', agent: null, header_shown: true }],
    ['Read file', [' Read file', '', DASHED, ' Read(/tmp/p/outside/readme.txt)', DASHED, '', ' Do you want to proceed?', ' ❯ 1. Yes',
      '   2. Yes, allow reading from /tmp/p/outside during this session', '   3. No', '', ' tab to amend · esc to cancel'],
      { dialog: 'permission', tool: 'Read', agent: null, header_shown: true }],
  ])('reads the recorded %s permission dialog, with its own question, as a permission for its tool', (_header, dialog, read) => {
    expect(readScreenDialog(drawn([...transcript, rule, ...dialog]))).toEqual(read);
  });

  it('reads a permission dialog taller than the screen, whose top rule went off, and no dialog on a screen with no box and no dialog row', () => {
    const tall = drawn([' touch a b c', '╌'.repeat(COLS), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel']);
    expect(readScreenDialog(tall)).toEqual({ dialog: 'permission', tool: null, agent: null, header_shown: false });
    const splash = drawn([' ▐▛███▛█   Claude Code v2.1.355', '▝▜██████▀  Haiku 5.5', '', '']);
    expect(dialogShows(splash)).toBe(true);
    expect(readScreenDialog(splash)).toBeNull();
    expect(readScreenDialog(drawn(['', '', '']))).toBeNull();
  });

  it('reads no dialog under a box, a hookless offer or a menu, since a dialog that blocks the agent takes the box\u2019s place', async () => {
    const marked = transcriptScreen(transcript, '', COLS);
    const below = (row: string): ScreenSnapshot => ({ ...marked, rows: [...marked.rows, [{ text: row, dim: false }]] });
    for (const row of [' Auto mode can learn your environment: set it up?', ' ❯ 1. Yes', rule, ' Do you want to proceed?']) {
      expect(dialogShows(below(row)), row).toBe(true);
      expect(readScreenDialog(below(row)), row).toBeNull();
    }
    /* A dialog's words quoted in the transcript over a box nothing blocks. */
    const quoted = transcriptScreen([...transcript, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'], '', COLS);
    expect(dialogShows(quoted)).toBe(false);
    expect(readScreenDialog(quoted)).toBeNull();
    expect(readScreenDialog(await fixtureScreen('auto-teach-dialog').then((replayed) => replayed.screen))).toBeNull();
    expect(readScreenDialog(await fixtureScreen('agents-view').then((replayed) => replayed.screen))).toBeNull();
  });
});

/*
 * The both-ways measurement's Claude Code 2.1.355 recordings for the
 * dialog that blocks the agent (readScreenDialog): AskUserQuestion asking
 * "Do you want to proceed?", the dialogs under headers the first rules had
 * no tool for, dialogs taller than the screen, and the panels slash
 * commands open; and Claude Code 2.1.348's dialog over a box that just
 * emptied.
 */
describe('the dialog that blocks the agent, on the both-ways recordings', () => {
  const COLS = 120;
  const rule = '─'.repeat(COLS);
  const DASHED = '╌'.repeat(COLS);
  const drawn = (texts: readonly string[]): ScreenSnapshot => ({ cols: COLS, rows: texts.map((text) => [{ text, dim: false }]) });
  const PANELS_IDLE = DIALOG_OFFSETS.slashPanelsIdle;
  const PANELS_BUSY = DIALOG_OFFSETS.slashPanelsBusy;

  /* Each frame end's read in order, each run of equal reads once. */
  const runsOf = async (recording: DialogRecording, size: DialogSize = '120x32'): Promise<(ScreenDialog | null)[]> => {
    const reads = (await dialogFrameScreens(recording, size)).map(({ screen }) => readScreenDialog(screen));
    return reads.reduce<(ScreenDialog | null)[]>((kept, read) => (
      kept.length > 0 && JSON.stringify(kept.at(-1)) === JSON.stringify(read) ? kept : [...kept, read]), []);
  };
  const permission = (tool: string | null, agent: string | null = null): ScreenDialog => ({ dialog: 'permission', tool, agent, header_shown: true });
  /* A permission dialog whose header is off the top of the screen. */
  const headerOff = (tool: string | null): ScreenDialog => ({ dialog: 'permission', tool, agent: null, header_shown: false });
  /* A permission dialog whose header shows " · from" but no agent's name
     that reads, which posts as a header off the screen does. */
  const nameUnread = headerOff;
  const unreadable: ScreenDialog = { dialog: 'unreadable', tool: null, agent: null, header_shown: false };

  /* AskUserQuestion draws "  Ask · Proceed" (or "  Ask  Proceed   Target
     Submit") over its question, a row no permission dialog draws. */
  it('reads AskUserQuestion asking "Do you want to proceed?" as unreadable, with one question and with two', async () => {
    expect(readScreenDialog(await dialogScreen('askuserquestion-proceed', DIALOG_OFFSETS.askuserquestion.one))).toEqual(unreadable);
    expect(readScreenDialog(await dialogScreen('askuserquestion-proceed', DIALOG_OFFSETS.askuserquestion.two))).toEqual(unreadable);
    expect(await runsOf('askuserquestion-proceed')).toEqual([null, unreadable, null, unreadable]);
  });

  /* AskUserQuestion and an MCP server's request for input draw their
     question and choices two blanks in, where a permission dialog draws
     its own one blank in. */
  it('reads a two-blank "Do you want to proceed?" as unreadable, with the Ask row off the top or under a rule', () => {
    const options = (label: string) => Array.from({ length: 10 }, (_, i) => `       ${label} ${i} of the migration.`);
    const ask = ['  Do you want to proceed?', '  ❯ 1. Yes', ...options('Proceed with step'), '    2. No', ...options('Stop before step'),
      '    3. Type something else', '', '  ↑/↓ to navigate · enter to select · esc to cancel'];
    /* A tall AskUserQuestion whose rule and "  Ask · Proceed" row went off the top. */
    expect(readScreenDialog(drawn(ask))).toEqual(unreadable);
    /* An MCP server's request for input under its rule. */
    expect(readScreenDialog(drawn([' ▐▛███▛█   Claude Code v2.1.355', '', '  Calling probe-srv…', '', rule, '  MCP server \u201cprobe-srv\u201d requests your input',
      '  Do you want to proceed?', '', '  ❯ 1. Yes', '    2. No', '', '  ↑/↓ to navigate · esc to cancel']))).toEqual(unreadable);
    /* The same tall layout one blank in is a permission dialog. */
    expect(readScreenDialog(drawn([' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel']))).toEqual(headerOff(null));
  });

  it('reads WebSearch, NotebookEdit, Read and a background agent\u2019s Bash with their tools', async () => {
    const at = async (offset: number) => readScreenDialog(await dialogScreen('unknown-headers', offset));
    const { webSearch, notebookEdit, read, backgroundBash } = DIALOG_OFFSETS.unknownHeaders;
    /* "Tool use" with " │ This tool: Web Search" over the question. */
    expect(await at(webSearch)).toEqual(permission('WebSearch'));
    expect(await at(notebookEdit)).toEqual(permission('NotebookEdit'));
    expect(await at(read)).toEqual(permission('Read'));
    /* " Bash command · from the general-purpose agent", then a key hint. */
    expect(await at(backgroundBash)).toEqual(permission('Bash', 'general-purpose'));
    expect(await runsOf('unknown-headers')).toEqual([
      null, permission('WebSearch'), null, permission('NotebookEdit'), null, permission('Read'), null, permission('Bash', 'general-purpose'),
    ]);
  });

  it.each(['120x32', '100x24'] as const)('reads a Write and an Edit dialog taller than the %s screen by their questions', async (size) => {
    const offsets = DIALOG_OFFSETS.tallWriteEdit[size];
    const at = async (offset: number) => readScreenDialog(await dialogScreen('tall-write-edit', offset, size));
    /* " Do you want to create big.md?" under the file's last rows. */
    expect(await at(offsets.write)).toEqual(headerOff('Write'));
    /* The one frame that drew " Edit file" before the header went off. */
    expect(await at(offsets.editHeader)).toEqual(permission('Edit'));
    /* " Do you want to make this edit to long.txt?" */
    expect(await at(offsets.edit)).toEqual(headerOff('Edit'));
    expect(await runsOf('tall-write-edit', size)).toEqual([null, headerOff('Write'), null, permission('Edit'), headerOff('Edit')]);
  });

  /* Write over a file that exists: " Overwrite file" over " Do you want to
     overwrite existing.txt?", or the question alone once a tall diff pushed
     the header off the top. */
  it.each(['120x32', '100x24'] as const)('reads Write over a file that exists as Write at %s, with its header on the screen or off it', async (size) => {
    for (const [state, offset] of Object.entries(DIALOG_OFFSETS.overwrite[size])) {
      expect(readScreenDialog(await dialogScreen('overwrite', offset, size)), state).toEqual(state === 'header' ? permission('Write') : headerOff('Write'));
    }
    expect(await runsOf('overwrite', size)).toEqual(size === '120x32'
      ? [null, permission('Write'), null, headerOff('Write')]
      : [null, headerOff('Write')]);
  });

  /* At 60 columns, a long file name wraps the question onto a second row,
     cut mid-name where the row ends (the both-ways critic's recording K2). */
  it('reads an Edit and a Write whose questions wrap onto a second row at 60x24 with their tools', async () => {
    const at = async (offset: number) => readScreenDialog(await dialogScreen('narrow-wrap', offset, '60x24'));
    const { edit, editDiff, write } = DIALOG_OFFSETS.narrowWrap;
    expect(await at(edit)).toEqual(permission('Edit'));
    expect(await at(editDiff)).toEqual(permission('Edit'));
    expect(await at(write)).toEqual(permission('Write'));
    expect(await runsOf('narrow-wrap', '60x24')).toEqual([null, permission('Edit'), null, permission('Write')]);
  });

  /* A row cut at the row's end joins the next with nothing, and a row that
     broke at a blank joins it with a blank; the question ends at the first
     row that ends with "?", however many rows under its first that takes. */
  it('joins a wrapped question\u2019s rows for every rule that reads the question, with the header off the top', () => {
    const narrow = (texts: readonly string[]): ScreenSnapshot => ({ cols: 60, rows: texts.map((text) => [{ text, dim: false }]) });
    const dashed = '╌'.repeat(60);
    const choices = [' ❯ 1. Yes', '   2. No', '', ' tab to amend · esc to cancel'];
    expect(readScreenDialog(narrow(['  1 hi', dashed, ' Do you want to create another_quite_long_file_name_for_the',
      ' _wrapped_question_probe_two.md?', ...choices]))).toEqual(headerOff('Write'));
    const edit = ' Do you want to make this edit to ';
    const notebook = `${edit}${'n'.repeat(59 - edit.length - 3)}.ip`;
    expect([...notebook]).toHaveLength(59);
    expect(readScreenDialog(narrow([' 1 -a', dashed, notebook, ' ynb?', ...choices]))).toEqual(headerOff('NotebookEdit'));
    expect(readScreenDialog(narrow([' url: https://example.com/', dashed, ' Do you want to allow Claude to fetch this', ' content?', ...choices])))
      .toEqual(headerOff('WebFetch'));
    expect(readScreenDialog(narrow([' 1 -a', dashed, ' Do you want to make this edit to a', ' very', ' long', ' name.txt?', ...choices])))
      .toEqual(headerOff('Edit'));
    expect(readScreenDialog(narrow([' 1 -a', dashed, ' Do you want to make this edit to a', ' very', ' long', ' long', ' name.txt?', ...choices])))
      .toEqual(headerOff('Edit'));
    /* A question that runs into its choices before a row ends it is no
       question. */
    expect(readScreenDialog(narrow([' 1 -a', dashed, ' Do you want to create x', ...choices]))).toEqual(unreadable);
    expect(readScreenDialog(narrow([' 1 -a', dashed, ' Do you want to make this edit to a', ' very', ' long', ...choices]))).toEqual(unreadable);
  });

  /* At 29 and 40 columns a file name of 100 characters or more wraps the
     question onto five or six rows (the both-ways critic's recordings m1
     and m2, frames 203, 204, 381 and 625, and 251, 252, 459 and 732). */
  it.each(['29x30', '40x30'] as const)('reads an Edit and two Writes whose questions wrap onto five rows or more at %s with their tools', async (size) => {
    const offsets = DIALOG_OFFSETS.narrowLongNames[size];
    const at = async (offset: number) => readScreenDialog(await dialogScreen('narrow-long-names', offset, size));
    expect(await at(offsets.edit)).toEqual(permission('Edit'));
    expect(await at(offsets.editNext)).toEqual(permission('Edit'));
    expect(await at(offsets.create)).toEqual(permission('Write'));
    /* The overwrite question at 29 columns is taller than the screen. */
    expect(await at(offsets.overwrite)).toEqual(size === '29x30' ? headerOff('Write') : permission('Write'));
  });

  /* The same questions with the header off the top: each rule that reads
     the question by itself reads it whole. */
  it('reads a question of six rows at 29 columns by its own words, with the header off the top', () => {
    const narrow = (texts: readonly string[]): ScreenSnapshot => ({ cols: 29, rows: texts.map((text) => [{ text, dim: false }]) });
    const question = [' Do you want to create', ' m1_new_a_rather_long_file_n', ' ame_part_a_rather_long_file', ' _name_part_a_rather_long_fi',
      ' le_name_part_a_rather_long_', ' fil.md?'];
    expect(readScreenDialog(narrow(['  1 hi', '╌'.repeat(29), '', ...question, ' ❯ 1. Yes', '   2. No', '', ' tab to ame… · esc to cancel'])))
      .toEqual(headerOff('Write'));
  });

  /* A window too narrow for an MCP tool's row cuts "<server> — <tool>
     Tool:" with "…" before " (MCP)" (m1 frames 709 to 717 and m2 frames 815
     to 824); the label posts as drawn, which the sidecar matches as the
     whole label cut short. */
  it('reads an MCP tool’s label that a narrow window cut with "…" as drawn, at 29 and 40 columns', async () => {
    const read = async (size: '29x30' | '40x30', offset: number) => readScreenDialog(await dialogScreen('narrow-long-names', offset, size));
    const { '29x30': at29, '40x30': at40 } = DIALOG_OFFSETS.narrowLongNames;
    expect(await read('29x30', at29.mcp)).toEqual(permission('rec4-srv — Publish V…'));
    expect(await read('29x30', at29.mcpLast)).toEqual(permission('rec4-srv — Publish V…'));
    expect(await read('40x30', at40.mcp)).toEqual(permission('rec4-srv — Publish Version Draf…'));
    expect(await read('40x30', at40.mcpLast)).toEqual(permission('rec4-srv — Publish Version Draf…'));
    /* A cut inside " Tool:" leaves the start of the whole label. */
    const cutAt = (row: string) => readScreenDialog(drawn(['', rule, ' Tool use', row, '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No']));
    expect(cutAt(' srv — Publish Draft To… (MCP)')).toEqual(permission('srv — Publish Draft…'));
    expect(cutAt(' srv — Publish Draft … (MCP)')).toEqual(permission('srv — Publish Draft…'));
    /* A cut one to four letters into a title that starts like " Tool:"
       keeps those letters, and a cut right after " —" keeps the mark's
       blank, so the label still names an MCP tool and its server. */
    expect(cutAt(' Linear Workspa — T… (MCP)')).toEqual(permission('Linear Workspa — T…'));
    expect(cutAt(' srv — Tool… (MCP)')).toEqual(permission('srv — Tool…'));
    expect(cutAt(' Linear Workspac — … (MCP)')).toEqual(permission('Linear Workspac — …'));
    expect(cutAt(' srv —… (MCP)')).toEqual(permission('srv — …'));
    /* A connector's name cut before " — " (the both-ways critic's C1, in
       m1's layout) posts as drawn: the sidecar's label_can_be reads a cut
       label with no mark as the start of a connector's name, which rules
       out every built-in tool. */
    expect(cutAt(' Acme Engineering Pla… (MCP)')).toEqual(permission('Acme Engineering Pla…'));
  });

  /* Claude Code 2.1.355 names a teammate's or a subagent's dialog in its
     header, on one row at 40 columns and wider, and in two columns at 29
     (m3 frames 278, 279 and 281). */
  it.each<['29x30' | '40x30', readonly (keyof typeof DIALOG_OFFSETS.teammate['29x30'])[]]>([
    ['29x30', ['edit', 'editDiff', 'bash']], ['40x30', ['edit', 'bash']],
  ])('reads a teammate’s Edit and Bash at %s with their tools and the teammate’s name', async (size, cases) => {
    const offsets: Partial<Record<string, number>> = DIALOG_OFFSETS.teammate[size];
    for (const name of cases) {
      const screen = await dialogScreen('teammate', offsets[name], size);
      expect(readScreenDialog(screen), name).toEqual(permission(name === 'bash' ? 'Bash' : 'Edit', 'worker3'));
    }
  });

  it('reads the agent a header names on one row or in two columns, and none for the agent’s own dialog or with the header off', async () => {
    const { backgroundBash } = DIALOG_OFFSETS.unknownHeaders;
    expect(readScreenDialog(await dialogScreen('unknown-headers', backgroundBash))).toEqual(permission('Bash', 'general-purpose'));
    expect(readScreenDialog(await dialogScreen('bash-permission'))).toEqual(permission('Bash'));
    const narrow = (texts: readonly string[]): ScreenSnapshot => ({ cols: 29, rows: texts.map((text) => [{ text, dim: false }]) });
    const tail = ['', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'];
    /* Two columns whose agent's words take three rows, and a teammate's
       MCP dialog, whose label row follows the header's rows. */
    expect(readScreenDialog(narrow(['', '─'.repeat(29), ' Bash      · from the', ' command   general-purpose', '           agent',
      ' Create a.txt', ...tail]))).toEqual(permission('Bash', 'general-purpose'));
    expect(readScreenDialog(narrow(['', '─'.repeat(29), ' Tool    · from the worker3', ' use     agent', ' srv — Ping… (MCP)', ...tail])))
      .toEqual(permission('srv — Ping…', 'worker3'));
    /* A short content row under a two-column header is no title word. */
    expect(readScreenDialog(narrow(['', '─'.repeat(29), ' Edit    · from the worker3', ' file    agent', ' a.md', '',
      ' Do you want to make this', ' edit to a.md?', ' ❯ 1. Yes', '   2. No']))).toEqual(permission('Edit', 'worker3'));
    /* A window a column or two too narrow for the header's row keeps the
       title whole and wraps only the agent's last word under its column. */
    const wide = (cols: number, texts: readonly string[]): ScreenSnapshot => ({ cols, rows: texts.map((text) => [{ text, dim: false }]) });
    expect(readScreenDialog(wide(34, ['', '─'.repeat(34), ' Edit file · from the worker3', '           agent', ' notes.txt', '',
      ' Do you want to make this edit to', ' notes.txt?', ' ❯ 1. Yes', '   2. No']))).toEqual(permission('Edit', 'worker3'));
    expect(readScreenDialog(wide(45, ['', '─'.repeat(45), ' Bash command · from the general-purpose', '              agent',
      ' Create a.txt', ...tail]))).toEqual(permission('Bash', 'general-purpose'));
    /* A first row whose agent's words never end in "agent" still reads as
       a header on one row, whose name doesn't read (the both-ways
       reviewer's round-6 finding 2): header_shown true would tell the
       sidecar the dialog is the agent's own. */
    expect(readScreenDialog(wide(45, ['', '─'.repeat(45), ' Bash command · from the general-purpos…', ' Create a.txt', ...tail])))
      .toEqual(nameUnread(null));
    /* A background subagent's key hint, set off by blanks, is none of the
       agent's words, in two columns or on a first row whose agent wraps. */
    expect(readScreenDialog(wide(40, ['', '─'.repeat(40), ' Bash     · from the         ctrl+x r…', ' command  general-purpose',
      '          agent', ' Create a.txt', ...tail]))).toEqual(permission('Bash', 'general-purpose'));
    expect(readScreenDialog(wide(60, ['', '─'.repeat(60), ' Bash command · from the general-purpose      ctrl+x r to…',
      '              agent', ' Create a.txt', ...tail]))).toEqual(permission('Bash', 'general-purpose'));
    expect(readScreenDialog(wide(40, ['', '─'.repeat(40), ' Bash     · from the', ' command  general-purpose  to report',
      '          agent', ' Create a.txt', ...tail]))).toEqual(permission('Bash', 'general-purpose'));
    /* A tall dialog whose header went off the top names no agent, even
       when a content row reads as one. */
    expect(readScreenDialog(drawn([' echo x · from the worker3 agent', DASHED, ...tail]))).toEqual(headerOff(null));
  });

  /* The both-ways critic's typed cells B2, B6, B8, B9, B10, A8 and A11
     (reconstructions_r5.py, from probes.ts and probes2.ts): a background
     subagent's key hint one blank from the header or the agent's column, a
     title word broken where its column ends, and a hint that wraps onto a
     second row. No recording shows these layouts; c06 at 80 columns sets the
     hint 15 blanks off and cuts it with "…". */
  const typed = (cols: number, texts: readonly string[]): ScreenSnapshot => ({ cols, rows: texts.map((text) => [{ text, dim: false }]) });
  const typedBash = (cols: number, header: readonly string[]) => typed(cols, ['⏺ text', '', '─'.repeat(cols), ...header, ' Create x.txt', '╌'.repeat(cols),
    ' touch x.txt', '╌'.repeat(cols), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' esc to cancel']);

  /* B8 read "ctrl+x general- purpose"; B9, two blanks off, read right. */
  it('never takes a key hint one blank from the agent\u2019s column as part of the agent, at 29 columns', () => {
    expect(readScreenDialog(typedBash(29, [' Bash     · from the ctrl+x', ' command  general-', '          purpose', '          agent'])))
      .toEqual(permission('Bash', 'general- purpose'));
    expect(readScreenDialog(typedBash(29, [' Bash    · from the  ctrl+x', ' command general-', '         purpose', '         agent'])))
      .toEqual(permission('Bash', 'general- purpose'));
  });

  /* The both-ways reviewer's round-6 finding 1: only a key chord, as
     "ctrl+x", starts the hint Claude Code sets beside a header. A bare
     key's name can be an agent's name, and a header-off row that reads as a
     title, one blank and such a name is no header. */
  it('reads a bare key\u2019s name, as esc, tab, enter or \u2191up, as an agent\u2019s name, and only a key chord as a key hint', () => {
    for (const agent of ['esc', 'tab', 'enter', '\u2191up']) {
      expect(readScreenDialog(typedBash(29, [' Bash     · from the', ` command  ${agent}`, '          agent'])), agent).toEqual(permission('Bash', agent));
    }
    expect(readScreenDialog(typedBash(29, [' Bash     · from the', ' command  esc bot', '          agent']))).toEqual(permission('Bash', 'esc bot'));
    expect(readScreenDialog(typedBash(52, [' Bash command · from the tab agent']))).toEqual(permission('Bash', 'tab'));
    /* A chord the row's end cut, as the critic's B6 at 52 columns draws
       " ctrl+" with its "x" on the next row, still starts the hint. */
    expect(readScreenDialog(typedBash(52, [' Bash command · from the general-purpose agent ctrl+', 'x'])))
      .toEqual(permission('Bash', 'general-purpose'));
    expect(readScreenDialog(drawn([' Fetch tab x', DASHED, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No']))).toEqual(headerOff(null));
  });

  /* The both-ways reviewer's round-6 finding 2 and the critic's B3, which
     read unreadable: a two-column header whose title's second word sits on
     a row with nothing in the agent's column reads its whole title, and
     its "agent" word never shows, so it names no agent that reads and
     posts header_shown false, never the writer's own or the description. */
  it('posts header_shown false for a header that shows " · from" but no agent\u2019s name that reads', () => {
    expect(readScreenDialog(typed(29, ['⏺ text', '', '─'.repeat(29), ' Edit    · from the worker3', ' file', '          see notes.txt', '',
      ' Do you want to make this', ' edit to notes.txt?', ' ❯ 1. Yes', '   2. No', '', ' esc to cancel']))).toEqual(nameUnread('Edit'));
    /* A header with no " · from" is the agent's own, and says so. */
    expect(readScreenDialog(typedBash(52, [' Bash command']))).toEqual(permission('Bash'));
  });

  /* B2 posted tool null and agent null: the hint one blank after "agent"
     ran the agent's words on into the dialog's rows. B6 and B10 posted tool
     null: a hint one blank from a one-row header, a subagent's and the
     agent's own. */
  it('reads a header whose key hint sits one blank from it, on one row or after the agent\u2019s last word', () => {
    expect(readScreenDialog(typedBash(29, [' Bash     · from the', ' command  worker3', '          agent ctrl+x r to'])))
      .toEqual(permission('Bash', 'worker3'));
    expect(readScreenDialog(typedBash(52, [' Bash command · from the general-purpose agent ctrl+x']))).toEqual(permission('Bash', 'general-purpose'));
    expect(readScreenDialog(typedBash(52, [' Bash command ctrl+x r to report']))).toEqual(permission('Bash'));
    /* One blank before a word that starts no key hint keeps the word in the
       title, which names no tool. */
    expect(readScreenDialog(typedBash(52, [' Bash command copy']))).toEqual(permission(null));
  });

  /* A8 posted tool null and agent null: "· from" alone on the first row,
     and "command" broken as "comma" over "nd" in a title column five wide. */
  it('reads a two-column header whose agent column starts "· from" alone and whose title word broke where its column ends', () => {
    expect(readScreenDialog(typedBash(29, [' Bash   · from   ctrl+x r', ' comma  the      to report', ' nd     general-', '        purpose', '        agent'])))
      .toEqual(permission('Bash', 'general- purpose'));
    /* A broken title that makes no header Factory knows names no tool. */
    expect(readScreenDialog(typedBash(29, [' Bash   · from', ' comma  the', ' xd     worker3', '        agent']))).toEqual(permission(null, 'worker3'));
  });

  /* A11 posted tool null: the hint's second row was read as the MCP row. */
  it('reads the MCP row under the rows a one-row header\u2019s key hint wraps onto', () => {
    expect(readScreenDialog(typed(60, ['⏺ text', '', '─'.repeat(60), ' Tool use · from the general-purpose agent   ctrl+x r to',
      '                                            report unwanted', ' srv — Ping Tool: (MCP)', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'])))
      .toEqual(permission('srv — Ping', 'general-purpose'));
    /* A dialog's own row under a one-row header with a hint is no hint row. */
    expect(readScreenDialog(typed(60, ['⏺ text', '', '─'.repeat(60), ' Tool use · from the general-purpose agent   ctrl+x r to',
      ' srv — Ping Tool: (MCP)', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No']))).toEqual(permission('srv — Ping', 'general-purpose'));
  });

  /* The round-6 critic's typed cells B1 to B5 (reconstructions_r6.py): a
     teammate's header that a 40-column window under a rule cut with "…".
     B2 to B5 posted header_shown true, which the sidecar reads as the
     writer's own dialog, though a name may follow the cut. No recording
     cuts a header; Claude Code 2.1.355 wraps it at 29 and 40 columns. */
  it('posts header_shown false for a header the window cut with "…" before a whole " · from the <name> agent" could show', () => {
    for (const header of [' Bash command · from the wor…', ' Bash command · fr…', ' Bash command ·…', ' Bash comm…', ' Bash command…']) {
      expect(readScreenDialog(typedBash(40, [header])), header).toEqual(nameUnread(null));
    }
    /* A whole header with no " · from", and one whose key hint alone the
       window cut, are the agent's own and say so. */
    expect(readScreenDialog(typedBash(40, [' Bash command']))).toEqual(permission('Bash'));
    expect(readScreenDialog(typedBash(52, [' Bash command  ctrl+x r to rep…']))).toEqual(permission('Bash'));
  });

  /* The round-6 critic's typed cells C2 (reconstructions_r6.py, in
     m3-teammate-29x30's two-column layout): an agent named like a key chord
     at 29 columns. The name reads as a key hint, so the header names no
     agent that reads, but its agent's words still end at the "agent" row:
     the dialog's own rows under it, as " List the files", never join the
     title, which names Bash as round 5 read it. */
  it('reads the tool of a two-column header whose agent\u2019s name reads as a key hint, and no agent', () => {
    const body = [' List the files', '', '╌'.repeat(29), ' ls -l', '╌'.repeat(29), '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '',
      ' esc to cancel'];
    for (const agent of ['shift+lead', 'ctrl+x']) {
      expect(readScreenDialog(typed(29, ['⏺ text', '', '─'.repeat(29), ' Bash     · from the', ` command  ${agent}`, '          agent', ...body])), agent)
        .toEqual(nameUnread('Bash'));
    }
    expect(readScreenDialog(typed(29, ['⏺ text', '', '─'.repeat(29), ' Bash     · from the', ' command  worker3', '          agent', ...body])))
      .toEqual(permission('Bash', 'worker3'));
  });

  /* The round-7 review's item 3, in m3-teammate-29x30's two-column layout:
     an agent named "agent". No key hint was cut from the name's words, so
     the header runs to its second "agent" row and reads the name whole, and
     a Tool use dialog's MCP row stays the row under the header. */
  it('reads an agent named "agent" in a two-column header, where no key hint was cut', () => {
    const body = ['', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' esc to cancel'];
    expect(readScreenDialog(typed(29, ['⏺ text', '', '─'.repeat(29), ' Bash     · from the', ' command  agent', '          agent',
      ' List the files', ' ls -l', ...body]))).toEqual(permission('Bash', 'agent'));
    expect(readScreenDialog(typed(29, ['⏺ text', '', '─'.repeat(29), ' Tool use · from the', '          agent', '          agent',
      ' srv — Ping Tool: (MCP)', ...body]))).toEqual(permission('srv — Ping', 'agent'));
  });

  /* m3-teammate-40x30 frame 284's teammate Bash dialog with its rule and
     header off the top of a short window (its folder renamed). Its second
     choice offers access to a folder from this project, which in the
     2.1.355 recordings only Bash offers. */
  it('reads a tall Bash dialog as Bash by a choice that offers access to a folder from this project, off Windows only', () => {
    const dashed = '╌'.repeat(40);
    const tail = ['', ' Do you want to proceed?', ' ❯ 1. Yes'];
    expect(readScreenDialog(typed(40, [' Create team3.txt in the working', ' directory', '', dashed, ' touch team3.txt && echo "touch',
      '  succeeded" && ls -l team3.txt', dashed, ...tail, '   2. Yes, and always allow access to', '      /tmp/w/scratchpad/bothways5/deskto',
      '      p/rec4/proj-team from this', '      project', '   3. Yes, and switch to auto mode ·', '      auto mode handles these prompts',
      '      for you', '   4. No', '', ' tab to amend · esc to cancel']))).toEqual(headerOff('Bash'));
    /* On Windows Claude Code 2.1.355's PowerShell tool can offer the same
       choices (the round-7 review's item 1), so neither names Bash there. */
    const access = typed(40, [' │ echo x', dashed, ...tail, '   2. Yes, and always allow access to /tmp/w from this project', '   3. No']);
    const rule = typed(40, [' │ touch a.txt', dashed, ...tail, '   2. Yes, and don’t ask again for: touch *', '   3. No']);
    expect([readScreenDialog(access), readScreenDialog(rule)]).toEqual([headerOff('Bash'), headerOff('Bash')]);
    expect([readScreenDialog(access, 'win32'), readScreenDialog(rule, 'win32')]).toEqual([headerOff(null), headerOff(null)]);
    /* Write offers access for this session, which names no tool here. */
    expect(readScreenDialog(typed(40, [' │ echo x', dashed, ...tail, '   2. Yes, and always allow access to /tmp/w for this session', '   3. No'])))
      .toEqual(headerOff(null));
  });

  /* The both-ways critic's typed sequences T1 to T1e (reconstructions_r5.py,
     from probes3.ts): one Bash dialog of 12 command rows under a teammate's,
     a subagent's or the agent's own header, at 16 rows with its header off
     the top and at 40 rows with it on the screen. With the header off, the
     null agent says only that the header couldn't be read (header_shown). */
  it.each<[string, number, string, string | null]>([
    ['a teammate\u2019s at 60 columns', 60, ' Bash command · from the worker3 agent', 'worker3'],
    ['a subagent\u2019s at 60 columns', 60, ' Bash command · from the general-purpose agent', 'general-purpose'],
    ['a teammate\u2019s at 120 columns', 120, ' Bash command · from the worker3 agent', 'worker3'],
    ['the agent\u2019s own at 60 columns', 60, ' Bash command', null],
  ])('says whether the header of %s tall Bash dialog shows, with the header off the top and on the screen', (_case, cols, header, agent) => {
    const body = ['⏺ text', '', '─'.repeat(cols), header, ' Create many files', '', '╌'.repeat(cols),
      ...Array.from({ length: 12 }, (_, i) => ` touch file-${i}.txt &&`), ' ls', '╌'.repeat(cols), '', ' Do you want to proceed?', ' ❯ 1. Yes',
      "   2. Yes, and don't ask again for touch commands in /tmp/p", '   3. No', '', ' esc to cancel'];
    const sized = (rows: number): ScreenSnapshot => ({
      cols, rows: (body.length >= rows ? body.slice(-rows) : [...Array<string>(rows - body.length).fill(''), ...body]).map((text) => [{ text, dim: false }]),
    });
    expect(readScreenDialog(sized(16))).toEqual(headerOff('Bash'));
    expect(readScreenDialog(sized(40))).toEqual(permission('Bash', agent));
  });

  /* Ctrl+O's transcript view draws the transcript, a rule, and only its
     banner under the rule (the both-ways recording r01-transcript-prose):
     it hides any dialog, so agent-list.ts posts no reading of it. */
  it('reads Ctrl+O\u2019s transcript view as a view over the whole screen, and never a dialog drawn under its banner', async () => {
    const { before, working, done } = DIALOG_OFFSETS.transcriptView;
    const view = async (offset?: number) => coveringViewShows(await dialogScreen('transcript-view', offset));
    expect(await view(before)).toBe(false);
    expect(await view(working)).toBe(true);
    expect(await view(done)).toBe(true);
    expect(await view()).toBe(false);
    expect(readScreenDialog(await dialogScreen('transcript-view', working))).toBeNull();
    const covered = (await dialogFrameScreens('transcript-view')).filter(({ screen }) => coveringViewShows(screen)).map(({ end }) => end);
    expect(covered[0]).toBe(working);
    expect(covered.at(-1)).toBe(done);
    /* The same view over a pending Bash dialog, its rows copied from r01's
       frame 300 with the tool call that waits. */
    const banner = '  working · Showing detailed transcript · ctrl+o to toggle · ctrl+e to show all';
    const transcript = ['❯ Create the file x.', '', '⏺ Bash(touch x)', '  ⎿ \u00a01 PreToolUse hook ran', ''];
    expect(coveringViewShows(drawn([...transcript, rule, banner]))).toBe(true);
    expect(coveringViewShows(drawn([...transcript, rule, `  Showing detailed transcript · ctrl+o to toggle · ctrl+e to show all${' '.repeat(43)}verbose`])))
      .toBe(true);
    /* A dialog drawn under the banner, with or without its own rule, still
       reads, and the banner over it hides nothing. */
    const dialog = [' Bash command', ' touch x', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' esc to cancel'];
    expect(coveringViewShows(drawn([...transcript, rule, banner, ...dialog]))).toBe(false);
    expect(readScreenDialog(drawn([...transcript, rule, banner, ...dialog]))?.dialog).toBe('permission');
    expect(coveringViewShows(drawn([...transcript, rule, banner, rule, ...dialog]))).toBe(false);
    expect(readScreenDialog(drawn([...transcript, rule, banner, rule, ...dialog]))).toEqual(permission('Bash'));
    /* The banner's words with no rule over them, or in the transcript over
       an input box, are no view. */
    expect(coveringViewShows(drawn([...transcript, banner]))).toBe(false);
    expect(coveringViewShows(drawn([...transcript, banner, '', rule, '❯ ', rule, '  ⏸ manual mode on']))).toBe(false);
  });

  /* The both-ways reviewer's round-6 finding 4: a window narrower than the
     banner's row wraps it at its blanks. No recording shows the view at 60,
     40 or 29 columns, so these screens wrap r01 frame 300's banner as Ink
     wraps a row at its blanks, with the rows under the first two blanks in
     (a left padding) or at the left edge (blanks in the text), and the
     hint after Ctrl+E is a typed one. */
  it.each([60, 40, 29])('reads Ctrl+O\u2019s transcript view at %i columns, its banner wrapped onto more rows, and never a dialog under it', (cols) => {
    const wrap = (text: string, rest: string): string[] => text.split(' ').reduce<string[]>((rows, word) => {
      const last = rows.at(-1);
      if (last === undefined) return [`  ${word}`];
      return `${last} ${word}`.length > cols ? [...rows, `${rest}${word}`] : [...rows.slice(0, -1), `${last} ${word}`];
    }, []);
    const rule = '\u2500'.repeat(cols);
    const screen = (texts: readonly string[]): ScreenSnapshot => ({ cols, rows: texts.map((text) => [{ text, dim: false }]) });
    const transcript = ['❯ Create the file x.', '', '⏺ Bash(touch x)', '  ⎿ \u00a01 PreToolUse hook ran', '', rule];
    const banners = ['working · Showing detailed transcript · ctrl+o to toggle · ctrl+e to show all',
      'Showing detailed transcript · ctrl+o to toggle · ctrl+e to show all', 'Showing detailed transcript · ctrl+o to toggle · ctrl+e to collapse'];
    for (const banner of banners) {
      for (const rest of ['  ', '']) {
        const rows = wrap(banner, rest);
        expect(rows.length, banner).toBeGreaterThan(1);
        expect(coveringViewShows(screen([...transcript, ...rows])), `${banner} | ${rest.length}`).toBe(true);
        expect(coveringViewShows(screen([...transcript, `${rows[0]}  verbose`, ...rows.slice(1)])), banner).toBe(true);
        expect(coveringViewShows(screen([...transcript, ...rows.slice(0, -1), `${rows.at(-1)}  verbose`])), banner).toBe(true);
        /* A dialog drawn under the wrapped banner still reads. */
        const dialog = [' Bash command', ' touch x', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' esc to cancel'];
        expect(coveringViewShows(screen([...transcript, ...rows, ...dialog])), banner).toBe(false);
        expect(readScreenDialog(screen([...transcript, ...rows, ...dialog]))?.dialog, banner).toBe('permission');
      }
    }
    /* The banner's first row alone is no view, and neither is a request
       for input drawn under the banner whose rows hold only words, since
       its key row marks a dialog (DIALOG_MARKERS). */
    const rows = wrap(banners[1], '  ');
    expect(coveringViewShows(screen([...transcript, rows[0]]))).toBe(false);
    const input = ['  Please choose a name', '  Esc to cancel'];
    expect(coveringViewShows(screen([...transcript, ...rows, ...input]))).toBe(false);
    expect(readScreenDialog(screen([...transcript, ...rows, ...input]))?.dialog).toBe('unreadable');
  });

  /* The round-6 critic's items 9 and 10 (typed X2 and X3 in
     reconstructions_r6.py): the view's banner under a status other than one
     word, as Claude Code's status line draws one, over r01 frame 300's rule,
     and the idle banner wrapped at 60 columns with "verbose" one blank from
     the hint (k2-narrow-wrap-60x24 frame 190's transcript). The recordings
     show only "working". */
  it('reads Ctrl+O\u2019s transcript view under any status the status line draws, and with "verbose" one blank off', () => {
    const transcript = ['❯ Create the file x.', '', '⏺ Bash(touch x)', '  ⎿ \u00a0Waiting…', ''];
    const dialog = [' Bash command', ' touch x', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' esc to cancel'];
    for (const status of ['waiting for permission', 'thinking…', 'working (12s)', 'Pondering…', '✶ Pondering… (9s · ↓ 81 tokens)']) {
      const banner = `  ${status} · Showing detailed transcript · ctrl+o to toggle · ctrl+e to show all`;
      expect(coveringViewShows(drawn([...transcript, rule, banner])), status).toBe(true);
      /* A dialog under the banner still reads, and the banner's words that
         a reply quotes over the input box, or over a prompt, are no view
         (the critic's item 8). */
      expect(coveringViewShows(drawn([...transcript, rule, banner, ...dialog])), status).toBe(false);
      expect(coveringViewShows(drawn([...transcript, banner, '', rule, '❯ ', rule, '  ⏸ manual mode on'])), status).toBe(false);
      expect(coveringViewShows(drawn([...transcript, rule, banner, '❯ ', rule, '  ? for shortcuts'])), status).toBe(false);
    }
    const narrow = (texts: readonly string[]): ScreenSnapshot => ({ cols: 60, rows: texts.map((text) => [{ text, dim: false }]) });
    const top = ['  Read 1 file (ctrl+o to expand)', '', '⏺ Update(notes.txt)', '', '─'.repeat(60)];
    expect(coveringViewShows(narrow([...top, '  Showing detailed transcript · ctrl+o to toggle · verbose', '  ctrl+e to show all']))).toBe(true);
    /* Only "verbose" may sit one blank off: any other word there is the
       hint's own, and a hint cut short reads as no banner. */
    expect(coveringViewShows(narrow([...top, '  Showing detailed transcript · ctrl+o to toggle · bogus', '  ctrl+e to show all']))).toBe(false);
  });

  /* Claude Code 2.1.355 quotes a command that holds " — " in its rule
     (m5 frame 212), and words a newer rule as " Yes, and don’t ask again
     for: git commit *" (m5 frame 463). */
  it('reads a tall Bash dialog as Bash by a rule that quotes " — " and by a rule in the newer words', async () => {
    const { quoted, newerWords } = DIALOG_OFFSETS.tallBashEmdash;
    expect(readScreenDialog(await dialogScreen('tall-bash-emdash', quoted, '100x24'))).toEqual(headerOff('Bash'));
    expect(readScreenDialog(await dialogScreen('tall-bash-emdash', newerWords, '100x24'))).toEqual(headerOff('Bash'));
    const tail = ['', ' Do you want to proceed?', ' ❯ 1. Yes'];
    const ruled = (rule: string) => readScreenDialog(drawn([' │ echo x', DASHED, ...tail, `   2. ${rule}`, '   3. No']));
    expect(ruled("Yes, and don't ask again for echo 'Build — done' commands in /tmp/w/proj")).toEqual(headerOff('Bash'));
    expect(ruled("Yes, and don't ask again for git commit -m 'fix — typo' commands in /tmp/w/proj")).toEqual(headerOff('Bash'));
    /* " — " outside quotes still names an MCP tool, in either wording. */
    expect(ruled("Yes, and don't ask again for probe — Ping Note commands in /tmp/w/proj")).toEqual(headerOff(null));
    expect(ruled('Yes, and don’t ask again for: probe — Ping Note')).toEqual(headerOff(null));
    expect(ruled("Yes, and don't ask again for echo 'a' — b commands in /tmp/w/proj")).toEqual(headerOff(null));
    /* An apostrophe inside a word opens no quote, so an MCP label that
       holds two stays an MCP tool's, in either wording. */
    expect(ruled("Yes, and don't ask again for Bob's tools — Get user's profile commands in /tmp/w/proj")).toEqual(headerOff(null));
    expect(ruled('Yes, and don’t ask again for: Bob\'s tools — Get user\'s profile')).toEqual(headerOff(null));
    /* A quoted word may end before a comma, as m5 frame 213 draws. */
    expect(ruled("Yes, and don't ask again for touch 'tall — 2.txt', 'b.txt' commands in /tmp/w/proj")).toEqual(headerOff('Bash'));
  });

  /* The both-ways reviewer's typed screen: a tall Claude Code 2.1.348 Bash
     dialog, its header off the top, whose heredoc rows sit one blank in as
     2.1.348 draws a command, and one of them wraps as a Write question. The
     dialog's own question is the asking row nearest its choices. */
  it('reads the question nearest the choices, not a content row that reads as one, with the header off the top', () => {
    const command = [' cat > notes.md <<EOF', ' Do you want to create a new', ' branch.txt?', ' EOF'];
    const tail = ['', ' Do you want to proceed?', ' ❯ 1. Yes', "   2. Yes, and don't ask again for cat commands in /tmp/w/proj", '   3. No'];
    const dialog = [...command, DASHED, ...tail];
    expect(readScreenDialog(drawn(dialog))).toEqual(headerOff('Bash'));
    expect(readScreenDialog(drawn([...dialog, '', '  You can answer in a moment', rule, '❯ ', rule, '  ⏸ manual mode on'])))
      .toEqual(headerOff('Bash'));
    /* The older one-row form of the same misread. */
    expect(readScreenDialog(drawn([' cat > notes.md <<EOF', ' Do you want to create branch.txt?', ' EOF', DASHED, ...tail])))
      .toEqual(headerOff('Bash'));
  });

  /* The overwrite question names its tool only where the header can't
     show: never over a box, whose rows can hold the transcript, and never
     under a rule, whose header row would show. */
  it('never reads an overwrite question alone as Write over an input box or under a rule', () => {
    const question = [' Do you want to overwrite notes.txt?', ' ❯ 1. Yes', '   2. No', ''];
    expect(readScreenDialog(drawn([...question, '  Send or clear your message to answer', rule, '❯ fix the test', rule, '  ⏸ manual mode on'])))
      .toBeNull();
    expect(readScreenDialog(drawn([rule, ' Notebook cell', '', ...question, ' Esc to cancel']))).toEqual(unreadable);
    expect(readScreenDialog(drawn([rule, ' Overwrite file', ' notes.txt', '', ...question, ' Esc to cancel']))).toEqual(permission('Write'));
  });

  /* Its second choice offers a rule for its commands, wrapped onto the next
     rows at 100x24: " … and touch tall-5.txt commands in". */
  it.each(['120x32', '100x24'] as const)('reads a Bash dialog taller than the %s screen as Bash, by the rule its choice offers', async (size) => {
    expect(readScreenDialog(await dialogScreen('tall-bash', undefined, size))).toEqual(headerOff('Bash'));
    expect(await runsOf('tall-bash', size)).toEqual([null, headerOff('Bash')]);
  });

  it('names no tool for a dialog taller than the screen that names none, and no Bash for an MCP tool\u2019s rule', () => {
    const tail = ['', ' Do you want to proceed?', ' ❯ 1. Yes'];
    /* A Bash dialog that offers no rule for its commands. */
    expect(readScreenDialog(drawn([' │ touch tall-39.txt', ' │ touch tall-40.txt', DASHED, ...tail, '   2. No', '', ' Esc to cancel'])))
      .toEqual(headerOff(null));
    /* Claude Code 2.1.3xx offered the same words for an MCP tool, under its
       description. */
    expect(readScreenDialog(drawn([' text: "hello"', DASHED, ' About the probe — Ping Note Tool:', ' │ Test tool. Call it with text.', ...tail,
      "   2. Yes, and don't ask again for probe — Ping Note commands in /tmp/p", '   3. No']))).toEqual(headerOff(null));
    /* The same dialog with a description long enough to take the "About"
       row off the top: the rule's subject names the tool's "<server> —
       <tool>" label, which no Bash rule shows. */
    const description = Array.from({ length: 16 }, (_, i) => ` │ Line ${i + 3} of the tool's long description.`);
    expect(readScreenDialog(drawn([...description, ...tail, "   2. Yes, and don't ask again for probe — Ping Note commands in /tmp/w/proj",
      '   3. No', '', ' tab to amend · esc to cancel']))).toEqual(headerOff(null));
    /* A Bash rule's subject can hold quotes, commas and "and". */
    expect(readScreenDialog(drawn([' │ touch busy3.txt', DASHED, ...tail,
      '   2. Yes, and don\'t ask again for touch busy3.txt and "echo \\"exit=$?\\"" commands in /tmp/w/proj', '   3. No'])))
      .toEqual(headerOff('Bash'));
    /* A compound command's rule quotes a command that holds quotes, so a
       quoted " — " is a Bash command's, not an MCP tool's label. */
    expect(readScreenDialog(drawn([' │ touch a.txt', DASHED, ...tail,
      '   2. Yes, and don\'t ask again for touch a.txt and "echo \\"Build — done\\"" commands in /tmp/w/proj', '   3. No'])))
      .toEqual(headerOff('Bash'));
    /* 2.1.355's MCP dialog names its tool over the question. */
    expect(readScreenDialog(drawn([' items: ["topic.index"]', DASHED, ' (ctrl+o to expand description)', '', ' │ This tool: Claude Docs — Guide',
      ' Do you want to proceed?', ' ❯ 1. Yes', '   3. No']))).toEqual(headerOff('Claude Docs — Guide'));
  });

  /* Over a box that holds text, the rows over it hold the transcript, the
     agent's own words included, so a question there names no dialog by
     itself. Over a box that just emptied, a dialog with no rule over it took
     every row over the box, as Claude Code 2.1.348 draws a dialog taller
     than the screen there. */
  it('reads a question that names its tool as a dialog whose header went off over a box that just emptied, never over text', () => {
    const question = [' Do you want to create big.md?', ' ❯ 1. Yes', '   2. No', ''];
    expect(readScreenDialog(drawn([...question, '  Send or clear your message to answer', rule, '❯ fix the test', rule, '  ⏸ manual mode on'])))
      .toBeNull();
    expect(readScreenDialog(drawn([...question, '  You can answer in a moment', rule, '❯', rule, '  ⏸ manual mode on']))).toEqual(headerOff('Write'));
    expect(readScreenDialog(drawn(question))).toEqual(headerOff('Write'));
    /* Under a rule over the emptied box, the header shows, so the question
       alone names nothing. */
    expect(readScreenDialog(drawn([rule, ' Notebook cell', '', ...question, '  You can answer in a moment', rule, '❯', rule, '  ⏸ manual mode on'])))
      .toBeNull();
  });

  /* The both-ways critic's typed screens C and C2: Claude Code 2.1.348's
     Write and Bash dialogs taller than the screen over a box that just
     emptied, their headers and top rules off the top. */
  it('reads a tall Write and a tall Bash dialog over a box that just emptied with their tools', () => {
    const box = [rule, '❯ ', rule, '  ⏸ manual mode on · esc to interrupt'];
    const write = [...Array.from({ length: 9 }, (_, i) => `  ${i + 4} line ${i + 4}`), DASHED, ' Do you want to create big.md?', ' ❯ 1. Yes',
      '   2. Yes, allow all edits during this session (shift+tab)', '   3. No', '', '  You can answer in a moment', '', ...box];
    expect(readInputArea(drawn(write))?.text).toBe('');
    expect(readScreenDialog(drawn(write))).toEqual(headerOff('Write'));
    const bash = [...Array.from({ length: 9 }, (_, i) => `  echo ${i}`), DASHED, '', ' Do you want to proceed?', ' ❯ 1. Yes',
      "   2. Yes, and don't ask again for echo commands in /tmp/w/proj", '   3. No', '', '  You can answer in a moment', ...box];
    expect(readScreenDialog(drawn(bash))).toEqual(headerOff('Bash'));
  });

  it.each<[string, DialogRecording, number]>([
    ['/mcp', 'slash-panels-idle', PANELS_IDLE.mcp],
    ['/permissions', 'slash-panels-idle', PANELS_IDLE.permissions],
    ['/hooks', 'slash-panels-idle', PANELS_IDLE.hooks],
    ['/resume', 'slash-panels-idle', PANELS_IDLE.resume],
    ['/memory', 'slash-panels-idle', PANELS_IDLE.memory],
    ['/status', 'slash-panels-idle', PANELS_IDLE.config],
    ['/plugin', 'slash-panels-idle', PANELS_IDLE.plugin],
    ['/export', 'slash-panels-idle', PANELS_IDLE.export],
    ['/permissions over a busy agent', 'slash-panels-busy', PANELS_BUSY.permissions],
    ['/hooks over a busy agent', 'slash-panels-busy', PANELS_BUSY.hooks],
    ['/resume over a busy agent', 'slash-panels-busy', PANELS_BUSY.resume],
    ['/memory over a busy agent', 'slash-panels-busy', PANELS_BUSY.memory],
  ])('reads the %s panel as no dialog', async (_panel, recording, offset) => {
    const screen = await dialogScreen(recording, offset);
    expect(readInputArea(screen)).toBeNull();
    expect(dialogShows(screen)).toBe(true);
    expect(readScreenDialog(screen)).toBeNull();
  });

  /* Each panel draws its title first under its rule. A request for input
     draws its message two blanks in too, and one word of it can be a
     panel's title. */
  it.each(['MCP servers', 'Hooks', 'Memory', 'Export conversation'])(
    'reads a request for input whose message row reads "%s" as unreadable', (message) => {
      expect(readScreenDialog(drawn(['', rule, '  MCP server \u201cnotes\u201d requests your input', '', `  ${message}`, '',
        '  ❯ 1. Accept', '    2. Decline', '', '  ↑/↓ to navigate · enter to select · esc to cancel']))).toEqual(unreadable);
    });

  /* A panel's title counts only under its rule: a request for input or
     AskUserQuestion taller than the screen can put a message row that reads
     a panel's title first, with its rule off the top (the both-ways critic's
     typed screens B and B3). */
  it.each(['Memory', 'Hooks', 'MCP servers', 'Export conversation'])(
    'reads a tall request for input and a tall AskUserQuestion whose first row reads "%s", with no rule over it, as unreadable', (title) => {
      const message = Array.from({ length: 13 }, (_, i) => `  Message row ${i} from the server.`);
      expect(readScreenDialog(drawn([`  ${title}`, ...message, '', '  Do you want to proceed?', '', '  ❯ 1. Yes', '    2. No', '',
        '  ↑/↓ to navigate · esc to cancel']))).toEqual(unreadable);
      const question = Array.from({ length: 12 }, (_, i) => `  │ Question line ${i}`);
      expect(readScreenDialog(drawn([`  ${title}`, ...question, '', '  ❯ 1. Option A', '    2. Option B', '    3. Type something else', '',
        '  enter to select · ↑/↓ to navigate · esc to cancel']))).toEqual(unreadable);
    });

  /* The tool list /mcp opens for a server with tools Claude Code turned
     off: the both-ways critic's recording m4b's frame 69 at 100x24, row for
     row. */
  it('reads the /mcp tool list whose count says how many tools Claude Code turned off as no dialog', () => {
    const tools = ['authorize_upload                               open-world', 'Copy files into this artifact                  destructive · open-world',
      'Copy files into this artifact                  destructive · open-world', 'create_from_type                               open-world',
      'db_get                                         read-only', 'db_list                                        read-only',
      'db_profiles                                    read-only', 'db_query                                       read-only',
      'db_rules_get                                   read-only', 'Edit this artifact’s data                      destructive',
      'db_usage                                       read-only'].map((row, i) => (i === 0 ? `  ❯   ${row}` : `      ${row}`));
    const list: ScreenSnapshot = { cols: 100, rows: ['❯ /permissions', '  ⎿  Permissions dialog dismissed', '', '❯ /mcp', '', '─'.repeat(100),
      '  Tools for claude-artifacts', '  41 tools · 2 turned off by Claude Code', '', ...tools, '    ↓ 32 more', '',
      '  ↑/↓ to navigate · enter to view · esc to go back'].map((text) => [{ text, dim: false }]) };
    expect(readInputArea(list)).toBeNull();
    expect(readScreenDialog(list)).toBeNull();
  });

  it.each<DialogRecording>(['slash-panels-idle', 'slash-panels-busy', 'mcp-panel-views'])('reads no dialog on any frame end of the %s recording', async (recording) => {
    expect(await runsOf(recording)).toEqual([null]);
  });

  /* /mcp's server detail view opens on its server's name, "  MCP server"
     and its "  Status:" row, and its tool list on "  Tools for <server>";
     each ends in the panel's key row, which ends "esc to go back". */
  it('reads each server detail view and the tool list /mcp opens from its server list as no dialog', async () => {
    for (const [view, offset] of Object.entries(DIALOG_OFFSETS.mcpPanelViews)) {
      const screen = await dialogScreen('mcp-panel-views', offset);
      expect(readInputArea(screen), view).toBeNull();
      expect(readScreenDialog(screen), view).toBeNull();
    }
  });

  /* A request for input's message and AskUserQuestion's words are the
     server's and the model's own, so they can copy the view's top rows,
     but each ends in a key row of its own that ends "esc to cancel". */
  it.each<[string, readonly string[]]>([
    ['a request for input whose message copies a server detail view', ['  MCP server \u201cnotes\u201d requests your input', '', '  MCP server', '',
      '  Status:           ✔ connected', '', '  ❯ 1. Accept', '    2. Decline', '', '  ↑/↓ to navigate · enter to select · esc to cancel']],
    ['a request for input whose message ends in the panel\u2019s key row', ['  MCP server \u201cnotes\u201d requests your input', '',
      '  Tools for notes', '  2 tools', '  ↑/↓ to navigate · enter to view · esc to go back', '', '  ❯ 1. Accept', '    2. Decline', '',
      '  ↑/↓ to navigate · enter to select · esc to cancel']],
    ['AskUserQuestion whose question copies a server detail view', ['  Ask · Server', '', '  notes', '  MCP server', '', '  Status:  ✔ connected',
      '  ❯ 1. Keep it', '    2. Drop it', '', '  ↑/↓ to navigate · enter to select · esc to cancel']],
  ])('reads %s as unreadable', (_case, dialog) => {
    expect(readScreenDialog(drawn(['', rule, ...dialog]))).toEqual(unreadable);
  });

  /* With no rule over it, the view's top rows could be anything the
     transcript holds. */
  it('reads a server detail view with no rule over it as unreadable', () => {
    expect(readScreenDialog(drawn(['  notes', '  MCP server', '', '  Status:  ✔ connected', '', '  ❯ View tools', '    Back', '',
      '  ↑/↓ to navigate · enter to select · esc to go back']))).toEqual(unreadable);
  });

  /* Claude Code 2.1.355 draws a teammate's message as a transcript row over
     the input box, even right after the teammate's own dialog closed: the
     both-ways recording r09-teammate-busy-leader's frame 477, with the
     scratch folder's path replaced. */
  it('reads the teammate message row that follows a teammate\u2019s dialog as no dialog', () => {
    const message = drawn([' ▐▛███▛█   Claude Code v2.1.355', '▝▜██████▀  Haiku 5.5 with medium effort · Claude Ultra',
      ' ▝▝   ▝▝   /tmp/cowork-fixtures/claude-code-2.1.355/screens/xxxxxxx/proj-team', '', '',
      '❯ Create an agent team. Spawn one teammate named worker3 and tell it to run the Bash command touch busy3.txt in the',
      '  current directory and report back. Right after spawning it, in the same turn, run the Bash command sleep 30 yourself',
      "  in the foreground, then wait for worker3's report.", '', '⏺ Agent(Spawn worker3 teammate)', '', '⏺ Bash(sleep 30)',
      '  ⎿  Running… (21s)', '', '', '› Message from @worker3 (ctrl+o to expand)', '', '⏺ Teammate @worker3 finished',
      '  I sent the team lead a report that `touch busy3.txt` did not run. The permission system denied the Bash call, so I did',
      '  not retry it. busy3.txt was not created, and I did not check whether it exists.', '', '✽ Quantumizing…',
      '  ⎿  Tip: Use /color and /rename to tell your sessions apart', '', rule, '❯', rule,
      '  ⏸ manual mode on · esc to interrupt · ↓ to manage', '', '  ⏺ main',
      '  ◯ worker3  Spawn worker3 teammate                                                                               idle', '']);
    expect(readScreenDialog(message)).toBeNull();
    expect(readDialogShape(message)).toBeNull();
  });

  /* A dialog's shape is its first row and the row over its first choice;
     agent-list.ts posts an `unreadable` redraw under a row that doesn't
     wait only when its shape matches the dialog it last posted. */
  it('gives a dialog the same shape through a redraw, and a different one to another screen', async () => {
    const bash = readDialogShape(await dialogScreen('bash-permission'));
    expect(bash).toEqual({ title: ' Bash command', question: ' Do you want to proceed?' });
    /* The dialog redrawn before its choices show again. */
    const redraw = readDialogShape(drawn(['❯ Run it.', '', rule, ' Bash command', ' Create empty file x', '', ' Do you want to proceed?']));
    expect(redraw).toEqual({ title: ' Bash command', question: null });
    expect(sameDialogShape(bash!, redraw!)).toBe(true);
    /* A tall dialog whose top rows moved keeps its question. */
    const moved = readDialogShape(drawn([' │ touch tall-12.txt', DASHED, '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No']));
    expect(moved).toEqual({ title: ' │ touch tall-12.txt', question: ' Do you want to proceed?' });
    expect(sameDialogShape(bash!, moved!)).toBe(true);
    /* The both-ways critic's typed teammate tip, and a request for input. */
    const tip = readDialogShape(drawn([' ▐▛███▛█   Claude Code v2.1.355', '', rule, ' from the worker2 agent: done', '', ' ❯ 1. Reply']));
    expect(tip).toEqual({ title: ' from the worker2 agent: done', question: ' from the worker2 agent: done' });
    expect(sameDialogShape(bash!, tip!)).toBe(false);
    expect(sameDialogShape(bash!, readDialogShape(await dialogScreen('elicitation'))!)).toBe(false);
    /* A box with no dialog over it has no dialog's shape. */
    expect(readDialogShape(drawn(['❯ Run it.', '', '⏺ Done.', '', rule, '❯ ', rule, '  ⏸ manual mode on']))).toBeNull();
  });

  /* Claude Code 2.1.348 draws "You can answer in a moment" over the box for
     the frame after the box empties, before the dialog takes its place. */
  it('reads the permission dialog over a box that just emptied, and no dialog over the box before the dialog drew', async () => {
    const emptied = await askOverTextScreen('emptied');
    expect(readInputArea(emptied)?.text).toBe('');
    expect(readScreenDialog(emptied)).toEqual(permission('Bash'));
    const raw = readFileSync(join(SCREENS_DIR, 'ask-over-text-2.1.348.ansi'));
    const ends: number[] = [];
    for (let at = raw.indexOf('\x1b[?2026l'); at !== -1; at = raw.indexOf('\x1b[?2026l', at + 1)) ends.push(at + 8);
    const reads = await Promise.all(ends.map(async (end) => readScreenDialog(await renderScreen(120, 32, raw.subarray(0, end)))));
    const first = reads.findIndex((read) => read !== null);
    expect(first).toBeGreaterThan(0);
    expect(reads.slice(first)).toEqual(reads.slice(first).map(() => permission('Bash')));
  });
});
