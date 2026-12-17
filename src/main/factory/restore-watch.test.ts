import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import { SCREEN_TERMINAL_OPTIONS, screenMessage, type BoxFrame, type ScreenMessage, type StoppedEntry } from './claude-screen';
import {
  createRestoreWatch, liveBoxReader, OUT_SETTLE_MS, readRestoreArm, RESTORE_SETTLE_MS, RESTORE_WATCHES_MAX, type RestoreWatch,
} from './restore-watch';
import { PROMPT_HEAD_MAX_CHARS, promptHead } from './screen-skeleton';

/* A tray-shaped message of one note, whose note line and link line the
   page's other sends share. */
function message(sendId: string, pasted = 'The page reads one line.\nAnd a second.'): ScreenMessage {
  return screenMessage([
    { kind: 'typed', text: `${sendId}: notes from the Library tray on page.md.\n\nPassage 1 at page.md:7. The page's text.\n` },
    { kind: 'pasted', text: pasted },
    { kind: 'typed', text: '\nMy note: reply with the single word ok.\n[page.md:7](library:pg_1#L7)' },
  ])!;
}

const skeleton = (text: string) => text.normalize('NFC').replace(/[^\p{L}\p{N}]/gu, '');

interface BoxOptions {
  readonly tall?: boolean;
  readonly recalled?: boolean;
  readonly stopped?: readonly StoppedEntry[];
  /* Which drawing of the box's cells this is: two frames of the same text
     and drawing changed no cell of the box (BoxFrame.rows). */
  readonly draw?: number;
  readonly hooks?: boolean;
}

/* A box frame that shows `text` in a box of the screen's height, or one
   taller than the screen, or under a recalled prompt's label, with the
   stopped entries and the hooks row over it. */
function box(text: string, options: BoxOptions = {}): () => BoxFrame {
  const frame: BoxFrame = {
    skeleton: skeleton(text), tall: options.tall ?? false, recalled: options.recalled ?? false, stopped: options.stopped ?? [],
    rows: `${options.draw ?? 0}:${text}`, hooksRunning: options.hooks ?? false,
  };
  return () => frame;
}

/* A's box as Claude Code draws it again after the Enter, its cells changed. */
const redrawn = (draw: number) => box(A_TEXT, { draw });

const EMPTY = box('');
const NO_BOX = () => null;
const A = message('snd_a');
const B = message('snd_b');
const A_TEXT = 'snd_a: notes from the Library tray on page.md. Passage 1 at page.md:7. The page\'s text. [Pasted text #1 +1 lines] My note: reply with the single word ok. [page.md:7](library:pg_1#L7)';
const B_TEXT = 'snd_b: notes from the Library tray on page.md. Passage 1 at page.md:7. The page\'s text. [Pasted text #2 +1 lines] My note: reply with the single word ok. [page.md:7](library:pg_1#L7)';
const A_BOX = box(A_TEXT);
const B_BOX = box(B_TEXT);
/* The end of a tall box both messages fill: their shared note and link
   lines, and a placeholder of the same line count. */
const SHARED_TAIL = box('[Pasted text #3 +1 lines] My note: reply with the single word ok. [page.md:7](library:pg_1#L7)', { tall: true });
/* The rows over the box: A's prompt entry, ended by the stop row. */
const A_STOPPED: StoppedEntry = { head: skeleton('snd_a: notes from the Library tray on page.md.'), skeleton: skeleton(A_TEXT) };
const UP = '\x1b[A';
const CTRL_R = '\x12';
const A_HEAD = promptHead('snd_a: notes from the Library tray on page.md.\n\nmore');

/* A watch armed and entered for `id`, typed at 0 and entered at 100. */
function entered(watch: RestoreWatch, id: string, held: ScreenMessage, at = 100): RestoreWatch {
  watch.arm({ id, message: held });
  watch.frame(id === 'a' ? A_BOX : B_BOX, at - 50);
  watch.enter(at);
  return watch;
}

describe('the restore watch', () => {
  it('reports a box that holds the message again after a frame showed it out, at that frame, with no key first', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.frame(A_BOX, 120)).toEqual([]);
    expect(watch.frame(EMPTY, 150)).toEqual([]);
    expect(watch.frame(A_BOX, 400)).toEqual([{ id: 'a', kind: 'restored', at: 400 }]);
  });

  it('reports once per restore: the box must read out before the same send reports again', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    expect(watch.frame(A_BOX, 400)).toEqual([{ id: 'a', kind: 'restored', at: 400 }]);
    expect(watch.frame(A_BOX, 450)).toEqual([]);
    expect(watch.frame(NO_BOX, 500)).toEqual([]);
    expect(watch.frame(A_BOX, 550)).toEqual([]);
    watch.frame(EMPTY, 600);
    expect(watch.frame(A_BOX, 700)).toEqual([{ id: 'a', kind: 'restored', at: 700 }]);
  });

  it('never reads Cowork typing, or a frame from before its Enter, as a restore', () => {
    const watch = createRestoreWatch();
    watch.arm({ id: 'a', message: A });
    watch.frame(EMPTY, 10);
    expect(watch.frame(A_BOX, 20)).toEqual([]);
    watch.enter(100);
    expect(watch.frame(EMPTY, 90)).toEqual([]);
    expect(watch.frame(A_BOX, 95)).toEqual([]);
    expect(watch.frame(A_BOX, 120)).toEqual([]);
  });

  it('keeps an older send from reading the newer message Cowork types as its own restore', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    watch.arm({ id: 'b', message: B });
    expect(watch.frame(B_BOX, 300)).toEqual([]);
    /* Its first line scrolled off: the newest, still typing, owns the box. */
    expect(watch.frame(SHARED_TAIL, 310)).toEqual([]);
    watch.enter(400);
    watch.frame(EMPTY, 450);
    expect(watch.frame(B_BOX, 600)).toEqual([{ id: 'b', kind: 'restored', at: 600 }]);
  });

  it('lets only the newest report a tall box whose placeholder and note lines two open sends share', () => {
    const watch = entered(entered(createRestoreWatch(), 'a', A, 100), 'b', B, 300);
    watch.frame(EMPTY, 350);
    expect(watch.frame(SHARED_TAIL, 500)).toEqual([{ id: 'b', kind: 'restored', at: 500 }]);
    /* The older one found its lines claimed, so the same box never reports it. */
    watch.disarm('b');
    expect(watch.frame(SHARED_TAIL, 550)).toEqual([]);
  });

  it('gives the box to the send whose first line shows, however new the other', () => {
    const watch = entered(entered(createRestoreWatch(), 'a', A, 100), 'b', B, 300);
    watch.frame(EMPTY, 350);
    expect(watch.frame(A_BOX, 500)).toEqual([{ id: 'a', kind: 'restored', at: 500 }]);
  });

  it('never reports a prompt recalled under a History label, and reports it once an edit drops the label', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    const recalled = box('snd_a: notes from the Library tray on page.md. My note: reply with the single word ok.', { recalled: true });
    expect(watch.frame(recalled, 400)).toEqual([]);
    expect(watch.frame(A_BOX, 500)).toEqual([{ id: 'a', kind: 'restored', at: 500 }]);
  });

  it("reports a box that never drew empty once the message's own prompt hook started, at the first frame from the hook's start", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.frame(redrawn(1), 110)).toEqual([]);
    expect(watch.frame(redrawn(2), 140)).toEqual([]);
    expect(watch.frame(redrawn(3), 195)).toEqual([]);
    /* The hook started at 130 and came at 200: the frame at 140 drew the box
       Claude Code put back, and the read at 195 still held it. */
    expect(watch.promptHook(130, A_HEAD)).toEqual([{ id: 'a', kind: 'restored', at: 140 }]);
    expect(watch.settleAt()).toBeNull();
    expect(watch.frame(redrawn(4), 210)).toEqual([]);
  });

  it(`waits for a read ${RESTORE_SETTLE_MS} ms after the first frame from the hook's start, a chunk's or the host's, before it reports it`, () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.frame(redrawn(1), 140)).toEqual([]);
    expect(watch.frame(redrawn(2), 150)).toEqual([]);
    /* The hook came 20 ms after the frame from its start, as the native
       client's stamp and the relay deliver it. */
    expect(watch.promptHook(130, A_HEAD)).toEqual([]);
    expect(watch.settleAt()).toBe(140 + RESTORE_SETTLE_MS);
    expect(watch.frame(redrawn(2), 140 + RESTORE_SETTLE_MS - 1)).toEqual([]);
    expect(watch.frame(redrawn(2), 140 + RESTORE_SETTLE_MS)).toEqual([{ id: 'a', kind: 'restored', at: 140 }]);
    expect(watch.settleAt()).toBeNull();
  });

  it("drops a frame from the hook's start that the next frame shows out, as in the middle of the redraw that empties the box", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.promptHook(115, A_HEAD)).toEqual([]);
    expect(watch.frame(box(A_TEXT, { tall: true, draw: 1 }), 120)).toEqual([]);
    expect(watch.settleAt()).toBe(120 + RESTORE_SETTLE_MS);
    expect(watch.frame(EMPTY, 121)).toEqual([]);
    expect(watch.settleAt()).toBeNull();
    expect(watch.frame(EMPTY, 400)).toEqual([]);
  });

  it("never counts a chunk that changed no cell of the box, as a title or spinner update while Claude Code still shows the typed box", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    /* The box Cowork typed, unchanged, through the hook's start and long after. */
    expect(watch.promptHook(115, A_HEAD)).toEqual([]);
    for (const at of [120, 180, 260, 400]) expect(watch.frame(A_BOX, at)).toEqual([]);
    expect(watch.settleAt()).toBeNull();
    /* Claude Code draws the empty box: no restore came. */
    expect(watch.frame(EMPTY, 420)).toEqual([]);
  });

  it('reports a later frame once the prompt hook came first, and never for a hook of another prompt', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.promptHook(105, promptHead('snd_b: notes from the Library tray on page.md.'))).toEqual([]);
    expect(watch.frame(redrawn(1), 110)).toEqual([]);
    expect(watch.frame(redrawn(2), 112)).toEqual([]);
    expect(watch.promptHook(115, promptHead('snd_a: notes from the Library tray on page.md.'))).toEqual([]);
    expect(watch.frame(redrawn(3), 120)).toEqual([]);
    expect(watch.frame(redrawn(4), 125)).toEqual([]);
    expect(watch.frame(redrawn(4), 170)).toEqual([{ id: 'a', kind: 'restored', at: 120 }]);
  });

  it('matches a long first line by the head a hook carries', () => {
    const long = screenMessage([{ kind: 'typed', text: `snd_c ${'x'.repeat(PROMPT_HEAD_MAX_CHARS + 50)}\nend of it` }])!;
    const watch = createRestoreWatch();
    watch.arm({ id: 'c', message: long });
    watch.enter(100);
    expect(watch.promptHook(105, promptHead(`snd_c ${'x'.repeat(PROMPT_HEAD_MAX_CHARS + 50)}\nend of it`))).toEqual([]);
    const held = box(`snd_c ${'x'.repeat(PROMPT_HEAD_MAX_CHARS + 50)} end of it`, { draw: 1 });
    expect(watch.frame(held, 110)).toEqual([]);
    expect(watch.frame(held, 160)).toEqual([{ id: 'c', kind: 'restored', at: 110 }]);
  });

  it(`never reads a box out for less than ${OUT_SETTLE_MS} ms, as in the middle of a redraw while a turn streams`, () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    expect(watch.frame(A_BOX, 150 + OUT_SETTLE_MS - 1)).toEqual([]);
    expect(watch.frame(A_BOX, 400)).toEqual([]);
    watch.frame(EMPTY, 500);
    expect(watch.frame(A_BOX, 500 + OUT_SETTLE_MS)).toEqual([{ id: 'a', kind: 'restored', at: 500 + OUT_SETTLE_MS }]);
  });

  it("changes no phase on a frame with no input box, as when a dialog takes the box's place", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    expect(watch.frame(NO_BOX, 200)).toEqual([]);
    expect(watch.frame(A_BOX, 300)).toEqual([{ id: 'a', kind: 'restored', at: 300 }]);
  });

  it('reads no box at all while no watch is armed', () => {
    const watch = createRestoreWatch();
    let reads = 0;
    expect(watch.frame(() => { reads += 1; return EMPTY(); }, 10)).toEqual([]);
    expect(reads).toBe(0);
  });

  it(`keeps the newest ${RESTORE_WATCHES_MAX} watches of a tab`, () => {
    const watch = createRestoreWatch();
    for (let i = 0; i <= RESTORE_WATCHES_MAX; i += 1) watch.arm({ id: `s${i}`, message: message(`snd_${i}`) });
    expect(watch.size()).toBe(RESTORE_WATCHES_MAX);
    watch.enter(100);
    watch.frame(EMPTY, 150);
    expect(watch.frame(box('snd_0: notes from the Library tray on page.md.'), 200)).toEqual([]);
    expect(watch.frame(box('snd_1: notes from the Library tray on page.md.'), 300)).toEqual([{ id: 's1', kind: 'restored', at: 300 }]);
  });

  it("keeps watching a send after its report, and reports the box a later prompt hook of the message put back", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    expect(watch.frame(A_BOX, 400)).toEqual([{ id: 'a', kind: 'restored', at: 400 }]);
    /* The user presses Enter on the restored message, and a hook blocks it
       again before Claude Code draws the box empty: the box never reads out. */
    watch.key('\r', () => false, () => false);
    expect(watch.frame(redrawn(1), 520)).toEqual([]);
    expect(watch.promptHook(500, promptHead('snd_a: notes from the Library tray on page.md.'))).toEqual([]);
    expect(watch.frame(redrawn(1), 570)).toEqual([{ id: 'a', kind: 'restored', at: 520 }]);
    expect(watch.frame(redrawn(2), 600)).toEqual([]);
  });

  it('never reads the late stamp of the hook that blocked the message, with no Enter since its restore, as a new prompt of it', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.frame(EMPTY, 126)).toEqual([]);
    expect(watch.frame(redrawn(1), 144)).toEqual([{ id: 'a', kind: 'restored', at: 144 }]);
    /* The hook client stamped its start after the fast hook put the message back. */
    expect(watch.promptHook(149, A_HEAD)).toEqual([]);
    /* The user's Ctrl+U deletes a line: the box still holds the message. */
    expect(watch.frame(redrawn(2), 4400)).toEqual([]);
    expect(watch.settleAt()).toBeNull();
    expect(watch.frame(redrawn(2), 4500)).toEqual([]);
  });

  it('never reads a hook that started before its last report as a new prompt of the message', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    expect(watch.frame(A_BOX, 400)).toEqual([{ id: 'a', kind: 'restored', at: 400 }]);
    expect(watch.frame(A_BOX, 450)).toEqual([]);
    /* The hook of the prompt that the restore at 400 put back came late. */
    expect(watch.promptHook(380, promptHead('snd_a: notes from the Library tray on page.md.'))).toEqual([]);
    expect(watch.frame(A_BOX, 500)).toEqual([]);
  });

  it('reports each open send whose own text the box shows, as one Up takes two queued messages back', () => {
    const watch = entered(entered(createRestoreWatch(), 'a', A, 100), 'b', B, 300);
    watch.frame(EMPTY, 350);
    expect(watch.frame(box(`${A_TEXT}\n${B_TEXT}`), 500)).toEqual([
      { id: 'a', kind: 'restored', at: 500 }, { id: 'b', kind: 'restored', at: 500 },
    ]);
  });

  it("lets an older send report a box that shows its own lines twice, once the newer one claimed one showing", () => {
    const watch = entered(entered(createRestoreWatch(), 'a', A, 100), 'b', B, 300);
    watch.frame(EMPTY, 350);
    const tails = '[Pasted text #1 +1 lines] My note: reply with the single word ok. [page.md:7](library:pg_1#L7)';
    expect(watch.frame(box(`${tails}\n${tails}`, { tall: true }), 500)).toEqual([
      { id: 'a', kind: 'restored', at: 500 }, { id: 'b', kind: 'restored', at: 500 },
    ]);
  });

  it("never reports a prompt of the user's that holds a note line, a passage line or the link line, after the box read out", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    expect(watch.frame(box('My note: reply with the single word ok. Then do the same for the intro.'), 400)).toEqual([]);
    expect(watch.frame(box("Passage 1 at page.md:7. The page's text. Is that still right?"), 450)).toEqual([]);
    expect(watch.frame(box('Open [page.md:7](library:pg_1#L7) and quote it'), 500)).toEqual([]);
    /* A box taller than the screen shows its last line with no other mark,
       or a note line with no last line. */
    expect(watch.frame(box('[page.md:7](library:pg_1#L7)', { tall: true }), 550)).toEqual([]);
    expect(watch.frame(box('My note: reply with the single word ok.', { tall: true }), 600)).toEqual([]);
    /* The message itself still reports. */
    expect(watch.frame(A_BOX, 700)).toEqual([{ id: 'a', kind: 'restored', at: 700 }]);
  });

  it("never reads a prompt of the user's that holds a note line, after the message's prompt hook, as the box Claude Code put back", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.promptHook(115, A_HEAD)).toEqual([]);
    const typed = box('My note: reply with the single word ok. And the intro too?', { draw: 1 });
    expect(watch.frame(typed, 140)).toEqual([]);
    expect(watch.settleAt()).toBeNull();
    expect(watch.frame(typed, 140 + RESTORE_SETTLE_MS)).toEqual([]);
  });

  it('reads a restored message the user deletes from its end, its last line gone first, as neither held nor out', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    expect(watch.frame(box(A_TEXT, { tall: true }), 400)).toEqual([{ id: 'a', kind: 'restored', at: 400 }]);
    expect(watch.frame(box("Passage 1 at page.md:7. The page's text. [Pasted text #1 +1 lines] My note: reply with the single word ok.", { tall: true }), 500)).toEqual([]);
    expect(watch.frame(box("Passage 1 at page.md:7. The page's text.", { tall: true }), 600)).toEqual([]);
    expect(watch.frame(box("snd_a: notes from the Library tray on page.md. Passage 1 at page.md:7. The page's text."), 700)).toEqual([]);
    expect(watch.frame(box('snd_a: notes from the Library tray on page.md.'), 800)).toEqual([]);
    expect(watch.frame(EMPTY, 900)).toEqual([]);
  });

  it('lets a send whose note line alone is left once a newer send took the shared last line report nothing', () => {
    const own = (sendId: string, note: string) => screenMessage([
      { kind: 'typed', text: `${sendId}: notes from the Library tray on page.md.\n` },
      { kind: 'pasted', text: 'The page reads one line.\nAnd a second.' },
      { kind: 'typed', text: `\nMy note: ${note}\n[page.md:7](library:pg_1#L7)` },
    ])!;
    const watch = createRestoreWatch();
    watch.arm({ id: 'a', message: own('snd_a', 'check the older paragraph first.') });
    watch.arm({ id: 'b', message: own('snd_b', 'reply with the single word ok.') });
    watch.enter(100);
    watch.frame(EMPTY, 150);
    const tail = 'My note: check the older paragraph first. My note: reply with the single word ok. [page.md:7](library:pg_1#L7)';
    expect(watch.frame(box(tail, { tall: true }), 400)).toEqual([{ id: 'b', kind: 'restored', at: 400 }]);
  });

  it('never reports a box that shows only a paste placeholder of the same line count', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    expect(watch.frame(box('[Pasted text #4 +1 lines]'), 400)).toEqual([]);
    expect(watch.frame(box('[Pasted text #4 +1 lines] my own words'), 450)).toEqual([]);
  });

  it('reads a tall box as a recall after a history key on an empty box, until any other key', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    const tall = box('[Pasted text #1 +1 lines] My note: reply with the single word ok. [page.md:7](library:pg_1#L7)', { tall: true });
    watch.key(UP, () => true, () => false);
    expect(watch.frame(tall, 400)).toEqual([]);
    /* A focus report or a cursor key changes nothing in the box. */
    watch.key('\x1b[I', () => false, () => false);
    watch.key('\x1b[D', () => false, () => false);
    expect(watch.frame(tall, 450)).toEqual([]);
    watch.key('x', () => true, () => false);
    expect(watch.frame(tall, 500)).toEqual([{ id: 'a', kind: 'restored', at: 500 }]);
  });

  it('reads a tall box after a history key as restored when the key took a queued message back', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    const tall = box('[Pasted text #1 +1 lines] My note: reply with the single word ok. [page.md:7](library:pg_1#L7)', { tall: true });
    let asked = 0;
    watch.key(UP, () => { asked += 1; return false; }, () => false);
    expect(asked).toBe(1);
    expect(watch.frame(tall, 400)).toEqual([{ id: 'a', kind: 'restored', at: 400 }]);
    /* An Up once the box is empty again recalls from history. */
    watch.key(UP, () => true, () => false);
    watch.frame(EMPTY, 450);
    expect(watch.frame(tall, 500)).toEqual([]);
  });

  it("reads the box past a recall's own showings, so a message a blocking hook puts back after the recalled prompt reports", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    /* The user's Up while the hook runs recalls an earlier message of the
       page, whose note and link lines A shares, under its History label. */
    watch.key(UP, () => true, () => false);
    const earlier = 'snd_old: notes from the Library tray on page.md. My note: reply with the single word ok. [page.md:7](library:pg_1#L7)';
    expect(watch.frame(box(earlier, { recalled: true, draw: 1 }), 400)).toEqual([]);
    expect(watch.frame(box(earlier, { recalled: true, draw: 2 }), 440)).toEqual([]);
    expect(watch.frame(box(earlier, { tall: true, draw: 3 }), 900)).toEqual([]);
    /* The hook blocks A, and Claude Code puts it back after the recalled
       prompt, in a box now taller than the screen. */
    expect(watch.frame(box(`${earlier} ${A_TEXT}`, { tall: true, draw: 4 }), 3100)).toEqual([{ id: 'a', kind: 'restored', at: 3100 }]);
  });

  it("reads a Ctrl+R match accepted with Tab or Esc as a recall, with no label, until a key after the accept edits the box", () => {
    for (const accept of ['\t', '\x1b']) {
      const watch = entered(createRestoreWatch(), 'a', A);
      watch.frame(EMPTY, 150);
      /* The search's query, a Backspace and a second Ctrl+R. */
      for (const key of [CTRL_R, 's', 'n', '\x7f', CTRL_R]) watch.key(key, () => false, () => false);
      expect(watch.frame(box(A_TEXT, { recalled: true, draw: 1 }), 400)).toEqual([]);
      watch.key(accept, () => false, () => false);
      /* Claude Code 2.1.337 draws the accepted match with no "History"
         label and no search footer. */
      expect(watch.frame(box(A_TEXT, { draw: 2 }), 500)).toEqual([]);
      /* A focus report and Shift+Tab's mode cycle edit nothing. */
      watch.key('\x1b[I', () => false, () => false);
      watch.key('\x1b[Z', () => false, () => false);
      expect(watch.frame(box(A_TEXT, { draw: 3 }), 900)).toEqual([]);
      watch.key('x', () => false, () => false);
      expect(watch.frame(box(`${A_TEXT}x`, { draw: 4 }), 1000), accept).toEqual([{ id: 'a', kind: 'restored', at: 1000 }]);
    }
  });

  it('reads Ctrl+R as a recall whatever the box held, until an Enter', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    watch.frame(box('my own draft'), 200);
    watch.key(CTRL_R, () => false, () => false);
    expect(watch.frame(box(A_TEXT, { recalled: true, draw: 1 }), 400)).toEqual([]);
    watch.key('\t', () => false, () => false);
    expect(watch.frame(box(A_TEXT, { draw: 2 }), 450)).toEqual([]);
    /* The user's Enter submits the match, and a blocking hook puts it back
       at once, within RESTORE_SETTLE_MS of the box drawn empty. */
    watch.key('\r', () => false, () => false);
    watch.frame(EMPTY, 1000);
    expect(watch.frame(box(A_TEXT, { draw: 3 }), 1020)).toEqual([{ id: 'a', kind: 'restored', at: 1020 }]);
  });

  it("reads the box past an accepted Ctrl+R match's own showings, so a message a blocking hook puts back after it reports", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    /* The user searches while A's blocking hook runs, and accepts an
       earlier message of the page, whose note and link lines A shares. */
    watch.key(CTRL_R, () => false, () => false);
    const earlier = 'snd_old: notes from the Library tray on page.md. My note: reply with the single word ok. [page.md:7](library:pg_1#L7)';
    expect(watch.frame(box(earlier, { recalled: true, draw: 1 }), 400)).toEqual([]);
    watch.key('\t', () => false, () => false);
    expect(watch.frame(box(earlier, { draw: 2 }), 450)).toEqual([]);
    expect(watch.frame(box(earlier, { draw: 3 }), 900)).toEqual([]);
    /* The hook blocks A, and Claude Code puts it back after the match. */
    expect(watch.frame(box(`${earlier} ${A_TEXT}`, { draw: 4 }), 3100)).toEqual([{ id: 'a', kind: 'restored', at: 3100 }]);
  });

  it("ends Ctrl+R's search at the Ctrl+C that closes it, so a message Up then takes back from the queue reports, tall or not", () => {
    for (const restored of [A_BOX, SHARED_TAIL]) {
      const watch = entered(createRestoreWatch(), 'a', A);
      /* A waits in the queue under the running turn, and the box shows only
         its dim hint. */
      watch.frame(EMPTY, 150);
      for (const key of [CTRL_R, 'z', 'z']) watch.key(key, () => false, () => false);
      expect(watch.frame(box('an earlier prompt', { recalled: true, draw: 1 }), 400)).toEqual([]);
      /* Claude Code 2.1.337 closes the search at a Ctrl+C and puts back the
         box as it was, while the turn runs on. */
      watch.key('\x03', () => false, () => false);
      expect(watch.frame(EMPTY, 440)).toEqual([]);
      /* Up on the queued message, which is no recall from history. */
      watch.key(UP, () => false, () => false);
      expect(watch.frame(restored, 800)).toEqual([{ id: 'a', kind: 'restored', at: 800 }]);
    }
  });

  it("ends an accepted Ctrl+R match's recall at Up while a message waits in the queue, so the tall box Up puts it back in reports", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    /* A waits in the queue under the running turn. */
    watch.frame(EMPTY, 150);
    watch.key(CTRL_R, () => false, () => true);
    expect(watch.frame(box('an earlier prompt', { recalled: true, draw: 1 }), 400)).toEqual([]);
    watch.key('\t', () => false, () => true);
    expect(watch.frame(box('an earlier prompt', { draw: 2 }), 450)).toEqual([]);
    /* The "Queued" row over the box says Up takes A back: Claude Code puts
       it over the match, in a box whose top rule is out of sight. */
    watch.key(UP, () => false, () => true);
    const tall = box('[Pasted text #1 +1 lines] My note: reply with the single word ok. [page.md:7](library:pg_1#L7) an earlier prompt', { tall: true });
    expect(watch.frame(tall, 800)).toEqual([{ id: 'a', kind: 'restored', at: 800 }]);
  });

  it('keeps Up after an accepted Ctrl+R match a recall from history when nothing waits in the queue, though the box is no empty one', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    watch.key(CTRL_R, () => false, () => false);
    expect(watch.frame(box(A_TEXT, { recalled: true, draw: 1 }), 400)).toEqual([]);
    watch.key('\t', () => false, () => false);
    expect(watch.frame(box(A_TEXT, { draw: 2 }), 450)).toEqual([]);
    /* Up recalls A's message from history in a box whose "History" label
       is out of sight. */
    watch.key(UP, () => false, () => false);
    expect(watch.frame(SHARED_TAIL, 800)).toEqual([]);
    expect(watch.frame(SHARED_TAIL, 1200)).toEqual([]);
  });

  it('keeps an accepted Ctrl+R match a recall through an Esc, which leaves the match in the box', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(EMPTY, 150);
    watch.key(CTRL_R, () => false, () => false);
    expect(watch.frame(box(A_TEXT, { recalled: true, draw: 1 }), 400)).toEqual([]);
    watch.key('\t', () => false, () => false);
    expect(watch.frame(box(A_TEXT, { draw: 2 }), 500)).toEqual([]);
    /* At an idle writer the Esc shows "esc again to clear" under the match;
       at a working one it stops the turn and Claude Code sends a queued
       message as the next turn. Neither puts a message in the box. */
    watch.key('\x1b', () => false, () => false);
    expect(watch.frame(box(A_TEXT, { draw: 3 }), 535)).toEqual([]);
    expect(watch.frame(box(A_TEXT, { draw: 3 }), 1600)).toEqual([]);
  });

  it('reads no recall from a history key while no watch runs, and a new arm ends one', () => {
    const watch = createRestoreWatch();
    let asked = 0;
    watch.key(UP, () => { asked += 1; return true; }, () => false);
    expect(asked).toBe(0);
    entered(watch, 'a', A);
    watch.key(UP, () => true, () => false);
    entered(watch, 'b', B, 300);
    watch.frame(EMPTY, 350);
    expect(watch.frame(SHARED_TAIL, 400)).toEqual([{ id: 'b', kind: 'restored', at: 400 }]);
  });

  it('reports stopped once per submit of the message, never before its Enter, and still reports a restore after', () => {
    const watch = createRestoreWatch();
    watch.arm({ id: 'a', message: A });
    expect(watch.frame(box('', { stopped: [A_STOPPED] }), 50)).toEqual([]);
    watch.enter(100);
    expect(watch.frame(box('', { stopped: [A_STOPPED, A_STOPPED] }), 150)).toEqual([{ id: 'a', kind: 'stopped', at: 150 }]);
    expect(watch.frame(box('', { stopped: [A_STOPPED] }), 200)).toEqual([]);
    /* The user submits the message again, and the hook stops it again. */
    expect(watch.promptHook(250, A_HEAD)).toEqual([]);
    expect(watch.frame(box('', { stopped: [A_STOPPED] }), 260)).toEqual([]);
    expect(watch.frame(box('', { stopped: [A_STOPPED, A_STOPPED] }), 300)).toEqual([{ id: 'a', kind: 'stopped', at: 300 }]);
    expect(watch.frame(A_BOX, 400)).toEqual([{ id: 'a', kind: 'restored', at: 400 }]);
  });

  it('reads a stop row that scrolls off and comes back as the same stop', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.frame(box('', { stopped: [A_STOPPED] }), 150)).toEqual([{ id: 'a', kind: 'stopped', at: 150 }]);
    expect(watch.frame(box(''), 2000)).toEqual([]);
    expect(watch.frame(box('', { stopped: [A_STOPPED] }), 3700)).toEqual([]);
    /* A hook of the same submit, heard late, opens no new one. */
    expect(watch.promptHook(120, A_HEAD)).toEqual([]);
    expect(watch.frame(box('', { stopped: [A_STOPPED, A_STOPPED] }), 3800)).toEqual([]);
  });

  it("never reports another prompt's stop row, or one whose entry another row cut", () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    const other: StoppedEntry = { head: skeleton('snd_b: notes from the Library tray on page.md.'), skeleton: skeleton(B_TEXT) };
    const cutHead: StoppedEntry = { head: null, skeleton: skeleton('My note: reply with the single word ok.') };
    expect(watch.frame(box('', { stopped: [other, cutHead] }), 150)).toEqual([]);
    expect(watch.frame(box('', { stopped: [{ head: null, skeleton: skeleton(A_TEXT) }] }), 200)).toEqual([{ id: 'a', kind: 'stopped', at: 200 }]);
  });

  it("counts a stop row whose prompt row scrolled off only while the message's submit is the tab's newest", () => {
    const bare: StoppedEntry = { head: null, skeleton: skeleton(A_TEXT) };
    /* The user's own Enter went in after A's: a later stop row that ends
       with A's last line is the user's prompt's. */
    const userEnter = entered(createRestoreWatch(), 'a', A);
    userEnter.key('\r', () => false, () => false);
    expect(userEnter.frame(box('', { stopped: [bare] }), 300)).toEqual([]);
    expect(userEnter.frame(box('', { stopped: [bare, A_STOPPED] }), 400)).toEqual([{ id: 'a', kind: 'stopped', at: 400 }]);
    /* Another prompt's hook started after A's Enter. */
    const otherHook = entered(createRestoreWatch(), 'a', A);
    otherHook.promptHook(150, promptHead('snd_b: notes from the Library tray on page.md.'));
    expect(otherHook.frame(box('', { stopped: [bare] }), 300)).toEqual([]);
    /* A's own submit is still the newest. */
    const own = entered(createRestoreWatch(), 'a', A);
    own.promptHook(120, A_HEAD);
    expect(own.frame(box('', { stopped: [bare] }), 300)).toEqual([{ id: 'a', kind: 'stopped', at: 300 }]);
  });

  it(`reports hooks_running at the hooks row's first frame after the Enter, and hooks_done once a read ${RESTORE_SETTLE_MS} ms after the row went still shows none`, () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    expect(watch.frame(box('', { hooks: true, draw: 1 }), 150)).toEqual([{ id: 'a', kind: 'hooks_running', at: 150 }]);
    expect(watch.frame(box('', { hooks: true, draw: 2 }), 400)).toEqual([]);
    /* The row gives way for one frame in the middle of a redraw, and for 34
       ms to the working turn's PostToolUse row. */
    expect(watch.frame(box('', { draw: 3 }), 500)).toEqual([]);
    expect(watch.frame(box('', { hooks: true, draw: 4 }), 500)).toEqual([]);
    expect(watch.frame(box('', { draw: 5 }), 800)).toEqual([]);
    expect(watch.frame(box('', { hooks: true, draw: 6 }), 834)).toEqual([]);
    expect(watch.frame(box('', { draw: 7 }), 1600)).toEqual([]);
    expect(watch.settleAt()).toBe(1600 + RESTORE_SETTLE_MS);
    expect(watch.frame(box('', { draw: 7 }), 1600 + RESTORE_SETTLE_MS)).toEqual([{ id: 'a', kind: 'hooks_done', at: 1600 }]);
    expect(watch.settleAt()).toBeNull();
    /* The same submit reports its row once. */
    expect(watch.frame(box('', { hooks: true, draw: 8 }), 1700)).toEqual([]);
  });

  it('reports hooks_done with the restore the hooks ended in, and no hooks row of a submit that is not the newest', () => {
    const watch = entered(createRestoreWatch(), 'a', A);
    watch.frame(box('', { hooks: true, draw: 1 }), 150);
    expect(watch.frame(box(A_TEXT, { draw: 2 }), 1600)).toEqual([
      { id: 'a', kind: 'hooks_done', at: 1600 }, { id: 'a', kind: 'restored', at: 1600 },
    ]);
    const later = entered(createRestoreWatch(), 'a', A);
    later.key('\r', () => false, () => false);
    expect(later.frame(box('', { hooks: true, draw: 1 }), 150)).toEqual([]);
  });

  it('arms nothing from a malformed arm', () => {
    expect(readRestoreArm({ id: 'a', message: A })).toEqual({ id: 'a', message: A });
    for (const bad of [null, 'a', { id: '', message: A }, { id: 'a' }, { id: 'a', message: { ...A, first: '' } },
      { id: 'a', message: { ...A, marks: [1] } }, { id: 'a', message: { ...A, marks: [''] } }, { id: 'a', message: { ...A, last: '' } }]) {
      expect(readRestoreArm(bad)).toBeNull();
    }
  });
});

describe("the live mirror's box reader", () => {
  async function terminal(cols: number, rows: number, data: string): Promise<Terminal> {
    const term = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols, rows });
    await new Promise<void>((resolve) => term.write(data, resolve));
    return term;
  }
  const RULE = '─'.repeat(40);

  it('reads the box as a snapshot reads it, dim placeholder cells left out, and a History label as recalled', async () => {
    const term = await terminal(40, 8, `text above\r\n${RULE}\r\n❯ snd_a: notes\r\n  \x1b[2mdim hint\x1b[22m [Pasted text #1 +4 lines]\r\n${RULE}\r\n  footer`);
    const read = liveBoxReader(term);
    expect(read()).toEqual({
      skeleton: 'sndanotesPastedtext14lines', tall: false, recalled: false, stopped: [], hooksRunning: false,
      rows: `${RULE}\n❯ snd_a: notes\n  dim hint [Pasted text #1 +4 lines]\n${RULE}`,
    });
    await new Promise<void>((resolve) => term.write(`\x1b[2;1H─── History 2/3 ${'─'.repeat(23)}`, resolve));
    expect(read()).toMatchObject({ recalled: true });
  });

  it('reuses the last frame while the rows from the top rule down read the same', async () => {
    const term = await terminal(40, 8, `streamed one\r\n${RULE}\r\n❯ snd_a\r\n${RULE}\r\n  footer`);
    const read = liveBoxReader(term);
    const first = read();
    await new Promise<void>((resolve) => term.write('\x1b[1;1Hstreamed two', resolve));
    expect(read()).toBe(first);
    await new Promise<void>((resolve) => term.write('\x1b[3;3Hsnd_b', resolve));
    expect(read()).not.toBe(first);
    expect(read()?.skeleton).toBe('sndb');
  });

  it('reads the box again when its cells change only between dim and plain', async () => {
    const term = await terminal(40, 6, `${RULE}\r\n❯ \x1b[2mPlease add a test for this\x1b[22m\r\n${RULE}\r\n  footer`);
    const read = liveBoxReader(term);
    expect(read()?.skeleton).toBe('');
    await new Promise<void>((resolve) => term.write(`\x1b[2;3HPlease add a test for this`, resolve));
    expect(read()?.skeleton).toBe('Pleaseaddatestforthis');
    await new Promise<void>((resolve) => term.write(`\x1b[2;3H\x1b[2mPlease add a test for this\x1b[22m`, resolve));
    expect(read()?.skeleton).toBe('');
  });

  it("reads the box as empty under Claude Code's block cursor on a dim suggestion's first character, and a typed character under it as text", async () => {
    const term = await terminal(40, 6, `${RULE}\r\n❯ \x1b[7mP\x1b[27m\x1b[2mlease add a test\x1b[22m\r\n${RULE}\r\n  footer`);
    const read = liveBoxReader(term);
    expect(read()?.skeleton).toBe('');
    await new Promise<void>((resolve) => term.write(`\x1b[2;3HP`, resolve));
    expect(read()?.skeleton).toBe('P');
    await new Promise<void>((resolve) => term.write(`\x1b[2;3H\x1b[7mP\x1b[27m\x1b[K`, resolve));
    expect(read()?.skeleton).toBe('P');
  });

  it('reads null with no input box on the screen', async () => {
    expect(liveBoxReader(await terminal(40, 4, 'only output\r\nmore'))()).toBeNull();
  });
});
