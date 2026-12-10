import type { Terminal } from '@xterm/headless';
import {
  boxFrameOf, findInputBox, historyKeyRecalls, historyKeyTakesQueued, promptHooksRowOver, rowsOverBox, rowText, showings, showsMessage, stoppedEntries, stoppedEntryIs,
  type BoxFrame, type InputBoxRows, type ScreenMessage, type StoppedEntry,
} from './claude-screen';
import { PROMPT_HEAD_MAX_CHARS } from './screen-skeleton';

/*
 * The restore watch: the pty host's (coding-pty-host.ts) watch on a Claude
 * Code writer's input box for Cowork's typed tray messages, after every
 * output chunk its screen mirror parses.
 *
 * Claude Code 2.1.337 puts a submitted message back in the input box in more
 * ways than any key shows: an Esc or Ctrl+C before the turn shows anything,
 * a user's UserPromptSubmit hook that blocks the prompt (exit 2 or decision
 * "block", with no key at all), a rewind pick, Up or Ctrl+P on a queued
 * message. Each is the same event, which the watch sees on the screen: the
 * box holds the message again. The tray then returns the send, so clearing
 * the box can't lose its notes.
 *
 * A send's watch starts with Cowork's first write of the message, which the
 * host writes with the watch's message (arm), and ends when desktop main says
 * the sidecar closed the send for good (disarm). A returned send stays
 * watched, since the user can submit the message the box holds again, and a
 * hook can block it again. While Cowork types the message, until the host
 * writes its Enter (enter), the watch owns a box that holds the message, so
 * an older send whose note lines the new message shares can't read Cowork's
 * typing as its own restore, and it reports nothing. From its Enter on, a
 * frame whose box holds the message reports it restored in two cases:
 * - The box read out first, for at least OUT_SETTLE_MS: empty, text with
 *   none of the message's marks, a prompt recalled under a "History" label,
 *   or Ctrl+R's search and the match it accepted. Claude Code redraws the
 *   screen in several chunks, so a box that reads out for less, as in the
 *   middle of a redraw while a turn streams, never read out.
 * - The message's own UserPromptSubmit hook started (promptHook) before a
 *   chunk that changed a cell of the box (BoxFrame.rows) and left it holding
 *   the message, and a read at least RESTORE_SETTLE_MS later still holds it:
 *   Claude Code then took the Enter, Cowork's or the user's on a restored
 *   message, and a box that still holds the message is one it put back, as
 *   when a fast blocking hook ends before Claude Code draws the empty box.
 *   A chunk that changed no cell of the box, as a title or progress update
 *   or a spinner row over it, counts for nothing. Claude Code redraws the
 *   old box in 1 KB pieces for up to about 100 ms after the Enter before it
 *   empties it, and the native hook client stamps its start from 14 to 55
 *   ms after the Enter, so the read RESTORE_SETTLE_MS later, the host's own
 *   when no chunk comes first (settleAt), is what tells a box put back from
 *   one still redrawn, and a frame that reads out first drops it.
 * The report's time is when the mirror got the first chunk that drew the
 * restore. After a report, the same send reports again only once the box
 * reads out again or another prompt hook of the message starts after an
 * Enter went to the tab, so a message a hook blocks twice reports twice,
 * and the late stamp of the hook that blocked it once opens nothing. A frame with no input box, as
 * when a dialog takes its place,
 * changes nothing. Nothing closes a watch but its disarm, so a row of output
 * (the turn's text, a hook's systemMessage, an "@path" Read row) never ends
 * it.
 *
 * The box holds a message when it shows the message's first line, which
 * holds the send id, or, when the box's top rule is out of sight
 * (BoxFrame.tall), its last line together with one more of its marks
 * (claude-screen.ts's showsMessage). Its other marks, a passage line and a
 * note's file line or words, never hold it alone, since the user's own
 * prompt can hold any of them, as it can the link line that is the
 * message's last; they only tell apart the watches one box could hold. A
 * box that shows some of the message's marks but doesn't hold it, as while
 * the user deletes a restored message from its end or types a prompt that
 * holds one of its note lines, neither holds it nor reads out: it ends the
 * run of frames that read out, and a box that already read out for
 * OUT_SETTLE_MS stays read out. A paste's placeholder never counts, since
 * the user's own paste of the same line count shows the same. A prompt
 * recalled from history holds nothing (key):
 * - Up's or Ctrl+P's: one whose top rule shows its "History" label, and a
 *   box whose top rule is out of sight (BoxFrame.tall) when the user's last
 *   key before it filled was a history key (Up, Down, Ctrl+P, Ctrl+N) on an
 *   empty box with nothing queued. Any key but a history key ends it.
 * - Ctrl+R's, whatever the box held: every frame from Ctrl+R on, through
 *   the search's typed query, Backspace (which leaves the search open even
 *   on an empty query) and further Ctrl+R presses, the Tab or Esc that
 *   accepts its match into the box, and on until the first key after the
 *   accept that edits the box (a printable character, Backspace, Delete, a
 *   key that cuts, yanks or clears, or a paste) or an Enter. Claude Code
 *   2.1.337 draws the accepted match as plain text under a top rule with no
 *   "History" label, and its "search prompts:" footer is gone within about
 *   105 ms of the accept, so only the keys tell that box from the message
 *   put back. An Esc on a query that matches nothing closes the search with
 *   the box as it was, which reads as an accept of that box. An Esc after
 *   the accept leaves the match in the box, under "esc again to clear" at an
 *   idle writer, and at a working one it stops the turn and Claude Code
 *   sends a queued message as the next turn, so the recall goes on. A
 *   Ctrl+C in the search ends the recall: Claude Code closes the search and
 *   puts back what the box held before while a working turn runs on, so a
 *   message that Up then takes back from the queue reports. A history key
 *   after the accept recalls from history, under a "History" label whatever
 *   the box held, and goes on as Up's or Ctrl+P's recall, unless the screen
 *   shows Claude Code queues a message (a "Queued" row over the box, or its
 *   hint in the box): then Claude Code puts the queued message back over the
 *   match, and the recall ends.
 * The frames a history key's recall or an accepted match drew, from the
 * first after the key to RESTORE_SETTLE_MS after it, set a base: the most
 * showings of each mark those frames showed. A later frame shows a send
 * only through the showings of its marks past the base, as when a blocking
 * hook of the user's ends after the Up and Claude Code puts the message
 * back after the recalled prompt. The search's own frames show nothing.
 * Each key of a recall sets the base again, and any write of Cowork's ends
 * the recall.
 *
 * When the box could hold the messages of several watches of the tab, as
 * after one Up takes two queued messages back, or a tall box whose first
 * lines scrolled off shows lines two sends share, each watch claims, in
 * turn, one showing of each of its marks the box has left: first the
 * watches whose first line shows, then the others, newest first. A watch
 * whose claimed showings hold its message by the rule above reports; one
 * whose message the box holds but whose showings a newer one took reports
 * nothing, and nothing later reports it until the box reads out again. So
 * each send whose own text shows reports, and an older send whose lines a
 * newer one's message shares stays quiet. A send desktop main disarmed
 * takes no part, so an older open send whose lines match a closed one's
 * restored message reports it, which errs toward returning notes twice.
 *
 * A watch past its Enter also reports `stopped` once per submit of the
 * message (its Enter, and each later prompt hook of it): when a frame shows
 * more of the message's prompt entries ended by Claude Code's "Operation
 * stopped by hook" row (claude-screen.ts's stoppedEntries) than the frames
 * showed at that submit. A UserPromptSubmit hook of the user's answered
 * `{"continue": false}`, and the box stays empty. An entry counts as the
 * message's only by its own prompt's stop row: one whose prompt row shows
 * and starts the message's first line, or one whose prompt row scrolled off
 * and that ends with the message's last line, which a later message of the
 * same page's notes can end with too, so it counts only while the
 * message's submit is the tab's newest (`newest`): until another Enter
 * goes to the tab, the user's or Cowork's, or another prompt's hook
 * starts. A stop row that scrolls off while a turn streams and comes back
 * when the transcript redraws is the same stop, and reports nothing. So
 * does a later submit's stop row when the earlier one showed at that
 * submit's hook and is out of sight once the new one draws, since the
 * count doesn't grow.
 *
 * While the message's submit is the tab's newest, the watch reports
 * `hooks_running` at the first frame after it whose status row over the box
 * says Claude Code runs a prompt's UserPromptSubmit hooks (BoxFrame
 * .hooksRunning), and `hooks_done` once the row is gone: at the first frame
 * with no such row, once a read RESTORE_SETTLE_MS later still shows none,
 * or at once with the restore or stop the hooks ended in. In round 13's
 * recordings, Claude Code 2.1.337 drew the row from 14 to 59 ms after the
 * Enter, at an idle writer and for a message queued at a working one, and
 * cleared it 18 to 42 ms after the last of the prompt's hooks ended. The
 * row gives way for less than that: for one frame in the middle of a
 * redraw, and for 34 ms to a "running PostToolUse hook" row of the working
 * turn. A message queued at a working writer runs its hooks at its Enter,
 * and when the working turn ends first, the next turn's spinner row takes
 * the hooks row's place before the hooks end, so `hooks_done` comes early
 * there.
 */

/* A send's watch as desktop main arms it with Cowork's first write of the
   message: the send's id and its message as the screen check finds it
   (claude-screen.ts's screenMessage). */
export interface RestoreArm {
  readonly id: string;
  readonly message: ScreenMessage;
}

/* What a report says: the box holds the message again (`restored`), Claude
   Code drew its "Operation stopped by hook" row under the message's entry
   (`stopped`), or its "running UserPromptSubmit hooks" row showed after the
   message's submit (`hooks_running`) and then cleared (`hooks_done`). */
export const RESTORE_REPORT_KINDS = ['restored', 'stopped', 'hooks_running', 'hooks_done'] as const;
export type RestoreReportKind = (typeof RESTORE_REPORT_KINDS)[number];

/* A report: the watch's id, what it saw, and when the mirror got the chunk
   that drew it, in milliseconds on the host's wall clock. */
export interface RestoreReport {
  readonly id: string;
  readonly kind: RestoreReportKind;
  readonly at: number;
}

interface Watch {
  readonly id: string;
  readonly message: ScreenMessage;
  /* The arm's order among the tab's watches, newest highest. */
  readonly order: number;
  /* When the host wrote Cowork's Enter; Infinity while Cowork types. */
  enteredAt: number;
  /* When the current run of frames that showed the box without the
     message's text began, or null when the last frame with a box showed it. */
  outAt: number | null;
  /* The box read out for OUT_SETTLE_MS since the Enter or the last report,
     so the next frame that holds the message reports it. */
  wasOut: boolean;
  /* When each frame of the current run that changed the box and held the
     message came, since the Enter or the last report, the newest
     HELD_FRAMES_MAX, and when the run's latest read that held it came. */
  heldFrames: number[];
  heldAt: number;
  /* When the message's own UserPromptSubmit hook started, once the host
     heard of it after the Enter or the last report. */
  hookAt: number | null;
  /* The first frame from the hook's start that changed the box and held the
     message, waiting for a read RESTORE_SETTLE_MS later that still holds
     it. */
  candidate: number | null;
  /* When the frame the watch last reported restored came, and whether an
     Enter went to the tab since. A hook that started before it, or with no
     Enter since, is the one for the prompt that restore put back: a fast
     blocking hook can put the message back before the hook client stamps
     its start. */
  reportedAt: number;
  enterSinceReport: boolean;
  /* How many of the message's stopped entries the last frame past its Enter
     showed, with their prompt row and with it scrolled off, how many showed
     at the latest submit, whether that submit may still report `stopped`,
     and when the frame of the last `stopped` report came. */
  stops: StopCount;
  stopBase: StopCount;
  stopOpen: boolean;
  stoppedAt: number;
  /* The message's latest submit is the tab's newest (module header). */
  newest: boolean;
  /* The latest submit may still report `hooks_running`, the watch reported
     `hooks_running` with no `hooks_done` since, and when the run of frames
     with no hooks row since that report began. */
  hooksOpen: boolean;
  hooksShown: boolean;
  hooksGoneAt: number | null;
}

interface StopCount {
  readonly headed: number;
  readonly bare: number;
}

const NO_STOPS: StopCount = { headed: 0, bare: 0 };

export interface RestoreWatch {
  /* Starts a watch as Cowork starts typing its message. A second arm of the
     same id replaces the first. */
  arm(arm: RestoreArm): void;
  /* The host wrote Cowork's Enter at `at`, which submits the message of each
     watch still `typing`. */
  enter(at: number): void;
  disarm(id: string): void;
  /* A UserPromptSubmit hook of the writer's started at `startedAt`, for a
     prompt whose first line's letters and digits are `head`. Answers the
     restores it shows, from frames already seen. */
  promptHook(startedAt: number, head: string): RestoreReport[];
  /* A chunk the mirror parsed, which came at `at`; `read` reads its input
     box. Answers the reports it drew. The host calls it again
     RESTORE_SETTLE_MS after a frame that leaves a report pending. */
  frame(read: () => BoxFrame | null, at: number): RestoreReport[];
  /* When the host should read the box again for a restore or a hooks row's
     end that waits for a later read (module header), or null when none
     waits. */
  settleAt(): number | null;
  /* A write to the pty, the user's keys or Cowork's: `recalls` says whether
     a history key on the box as it stands recalls from history
     (liveRecallReader), and `takesQueued` whether it takes a queued message
     back into the box, whatever the box holds (liveQueuedReader). */
  key(data: string, recalls: () => boolean, takesQueued: () => boolean): void;
  /* How many watches run. */
  size(): number;
}

/* The most held frames a watch remembers. */
const HELD_FRAMES_MAX = 256;
/* How long the box must read out before the message coming back counts as
   a restore. In round 11's and 12's recordings, a box that read out in the
   middle of a redraw read held again within the same millisecond, and the
   shortest true out, a /bin/sh hook that blocks at once, lasted 18 ms. */
export const OUT_SETTLE_MS = 10;
/* How long after a frame that leaves a restore or a hooks row's end
   pending the pty host reads the box again, when no chunk came since. */
export const RESTORE_SETTLE_MS = 50;
/* The most watches one tab keeps: arming one more drops the oldest.
   tray-send.ts keeps a tab's watches under it, open sends, returned ones a
   resubmit may still read and turn-only ones together, and holds a send
   past it with `open_sends_limit`. restore-watch-replay.test.ts's cost
   measurement, which runs only with RESTORE_COST set to a file it appends
   its numbers to, over 1,790 parsed writes while turns stream, put the
   median added cost per write at about 0.05 ms with 20 watches, 0.05 ms
   with 50 and 0.06 to 0.07 ms with 100, and the 95th percentile at 0.14,
   0.20 and 0.31 ms. 50 keeps the 95th percentile at 0.2 ms. Every run of
   that file also counts the watch's mark scans at this many watches, which
   no repeat frame may add to. */
export const RESTORE_WATCHES_MAX = 50;
/* The keys that move through history on an empty box: Up and Down (CSI and
   SS3 forms), Ctrl+P and Ctrl+N. */
const HISTORY_KEYS: ReadonlySet<string> = new Set(['\x1b[A', '\x1b[B', '\x1bOA', '\x1bOB', '\x10', '\x0e']);
/* Ctrl+R, which opens Claude Code's history search, the keys that accept
   its match into the box, Tab and Esc, and Ctrl+C, which closes the search
   and puts back what the box held before it. */
const SEARCH_KEY = '\x12';
const SEARCH_ACCEPT_KEYS: ReadonlySet<string> = new Set(['\t', '\x1b']);
const SEARCH_CANCEL_KEY = '\x03';
/* Writes that change nothing in the box: the terminal's focus reports and
   the cursor's Left and Right. */
const NEUTRAL_KEYS: ReadonlySet<string> = new Set(['\x1b[I', '\x1b[O', '\x1b[C', '\x1b[D', '\x1bOC', '\x1bOD']);
/* Keys that edit the box with no printable character: Backspace, Delete,
   and Ctrl+U, Ctrl+W, Ctrl+K, Ctrl+Y and Ctrl+C, which cut, yank or clear. */
const EDIT_KEYS: ReadonlySet<string> = new Set(['\x7f', '\b', '\x1b[3~', '\x15', '\x17', '\x0b', '\x19', '\x03']);
const PASTE_START = '\x1b[200~';

/* What recalled the box's prompt from history (module header): a history
   key on an empty box, Ctrl+R's search, or the match its Tab or Esc
   accepted. */
type Recall = 'history' | 'search' | 'accepted';

/* Whether a write edits the box: one of EDIT_KEYS, a paste, or a printable
   character outside an escape sequence. */
function editsBox(data: string): boolean {
  return EDIT_KEYS.has(data) || data.startsWith(PASTE_START) || (!data.startsWith('\x1b') && [...data].some((char) => char >= ' ' && char !== '\x7f'));
}

/* The recall a write to the pty leaves, from the one before it (module
   header). An Enter ends any recall, a Ctrl+C ends the search's, and a
   history key that takes a queued message back ends an accepted match's. */
function recallAfter(recall: Recall | null, data: string, recalls: () => boolean, takesQueued: () => boolean): Recall | null {
  if (data.includes('\r')) return null;
  if (data === SEARCH_KEY) return 'search';
  if (recall === 'search') {
    if (data === SEARCH_CANCEL_KEY) return null;
    return SEARCH_ACCEPT_KEYS.has(data) ? 'accepted' : 'search';
  }
  if (HISTORY_KEYS.has(data)) {
    if (recall === 'history') return 'history';
    if (recall === 'accepted') return takesQueued() ? null : 'history';
    return recalls() ? 'history' : null;
  }
  if (recall === 'accepted' && !editsBox(data)) return 'accepted';
  return null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/* An arm desktop main posted to the host, only when every field has its
   type; a malformed one arms nothing. */
export function readRestoreArm(value: unknown): RestoreArm | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, message } = value as { id?: unknown; message?: unknown };
  if (typeof id !== 'string' || id === '' || typeof message !== 'object' || message === null) return null;
  const { first, last, marks } = message as Record<string, unknown>;
  if (typeof first !== 'string' || first === '' || typeof last !== 'string' || last === '' || !isStringArray(marks)
    || marks.some((mark) => mark === '')) {
    return null;
  }
  return { id, message: { first, last, marks: [...marks] } };
}

/* Whether a hook's head names the message's first line. A long first line
   arrives cut at PROMPT_HEAD_MAX_CHARS. */
function headMatches(head: string, message: ScreenMessage): boolean {
  return head !== '' && (head === message.first || (head.length === PROMPT_HEAD_MAX_CHARS && message.first.startsWith(head)));
}

/* What a box's skeleton shows of the watches: those any of whose marks
   show, those whose message it holds, and those whose claim of the box's
   text holds it, under the module header's rules, those whose first line
   shows first, then the newest. A recall's base (module header) takes its
   showings of each mark first. */
interface BoxRead {
  readonly showing: ReadonlySet<Watch>;
  readonly holding: ReadonlySet<Watch>;
  readonly claimed: ReadonlySet<Watch>;
}

type RecallBase = ReadonlyMap<string, number>;
const NO_BASE: RecallBase = new Map();

function readBox(skeleton: string, tall: boolean, watches: Iterable<Watch>, base: RecallBase = NO_BASE): BoxRead {
  const left = new Map<string, number>();
  const shownPast = (mark: string) => {
    let shown = left.get(mark);
    if (shown === undefined) {
      shown = Math.max(0, showings(skeleton, mark) - (base.get(mark) ?? 0));
      left.set(mark, shown);
    }
    return shown;
  };
  const showing = new Set<Watch>();
  const holding = new Set<Watch>();
  for (const watch of watches) {
    if (!watch.message.marks.some((mark) => shownPast(mark) > 0)) continue;
    showing.add(watch);
    if (showsMessage(watch.message, tall, shownPast)) holding.add(watch);
  }
  const order = [...holding].map((watch) => ({ watch, first: shownPast(watch.message.first) > 0 }))
    .sort((a, b) => Number(b.first) - Number(a.first) || b.watch.order - a.watch.order);
  const claimed = new Set<Watch>();
  for (const { watch } of order) {
    const taken = new Map<string, number>();
    for (const mark of watch.message.marks) {
      const shown = shownPast(mark);
      if (shown === 0) continue;
      left.set(mark, shown - 1);
      taken.set(mark, (taken.get(mark) ?? 0) + 1);
    }
    if (showsMessage(watch.message, tall, (mark) => taken.get(mark) ?? 0)) claimed.add(watch);
  }
  return { showing, holding, claimed };
}

const NOTHING_SHOWS: BoxRead = { showing: new Set(), holding: new Set(), claimed: new Set() };

/* How many of the frame's stopped entries are the message's, with their
   prompt row and with it scrolled off. */
function stopsOf(stopped: readonly StoppedEntry[], message: ScreenMessage): StopCount {
  let headed = 0;
  let bare = 0;
  for (const entry of stopped) {
    if (!stoppedEntryIs(entry, message)) continue;
    if (entry.head === null) bare += 1;
    else headed += 1;
  }
  return headed === 0 && bare === 0 ? NO_STOPS : { headed, bare };
}

/* The stopped entries that count for a watch: those with their prompt row,
   and those without it only while its submit is the tab's newest. */
function countedStops(count: StopCount, newest: boolean): number {
  return count.headed + (newest ? count.bare : 0);
}

/* `max` is the most watches the tab keeps, RESTORE_WATCHES_MAX but for the
   cost measurement past it. */
export function createRestoreWatch(max: number = RESTORE_WATCHES_MAX): RestoreWatch {
  const watches = new Map<string, Watch>();
  let armed = 0;
  /* The recall the user's keys left, as the module header says, and the
     recall's base: the most showings of each watch's marks in the frames it
     drew, from `from`, the first of them, to RESTORE_SETTLE_MS after it. */
  let recall: Recall | null = null;
  let base = new Map<string, number>();
  let baseFrom: number | null = null;
  /* The last frame's read, kept while the frame, its recall and the
     watches stay the same, as while a turn streams over an unchanged box.
     `version` counts changes to the watches and to the recall's base. */
  let version = 0;
  let seen: { readonly frame: BoxFrame; readonly recalled: boolean; readonly version: number; readonly read: BoxRead } | null = null;
  /* The box's rows in the last frame that showed a box. */
  let lastRows: string | null = null;

  function report(watch: Watch, at: number): RestoreReport {
    watch.wasOut = false;
    watch.heldFrames = [];
    watch.hookAt = null;
    watch.candidate = null;
    watch.reportedAt = at;
    watch.enterSinceReport = false;
    return { id: watch.id, kind: 'restored', at };
  }

  /* A new submit of the message: its Enter, or a prompt hook of it. */
  function submitted(watch: Watch): void {
    watch.stopOpen = true;
    watch.stopBase = watch.stops;
    watch.newest = true;
  }

  /* The message's stop rows in this frame, against those at its latest submit. */
  function stopsIn(watch: Watch, frame: BoxFrame, at: number): RestoreReport | null {
    const stops = stopsOf(frame.stopped, watch.message);
    watch.stops = stops;
    if (!watch.stopOpen || countedStops(stops, watch.newest) <= countedStops(watch.stopBase, watch.newest)) return null;
    watch.stopOpen = false;
    watch.stoppedAt = at;
    return { id: watch.id, kind: 'stopped', at };
  }

  /* The hooks row's reports for a watch past its Enter, with whether a
     restore or stop resolves the hooks in the same frame. */
  function hooksIn(watch: Watch, frame: BoxFrame, at: number, resolved: boolean): RestoreReport | null {
    if (watch.hooksShown) {
      if (frame.hooksRunning && !resolved) {
        watch.hooksGoneAt = null;
        return null;
      }
      const goneAt = watch.hooksGoneAt ?? at;
      watch.hooksGoneAt = goneAt;
      if (!resolved && at - goneAt < RESTORE_SETTLE_MS) return null;
      watch.hooksShown = false;
      watch.hooksGoneAt = null;
      return { id: watch.id, kind: 'hooks_done', at: goneAt };
    }
    if (!watch.hooksOpen || !watch.newest || !frame.hooksRunning || resolved) return null;
    watch.hooksOpen = false;
    watch.hooksShown = true;
    return { id: watch.id, kind: 'hooks_running', at };
  }

  /* What the frame shows of the watches. A frame a history key's recall or
     an accepted search match drew adds to the recall's base until
     RESTORE_SETTLE_MS after the first of them, and shows only what passes
     the base; a frame of Ctrl+R's search, or a recalled one with no recall,
     shows nothing. The search and its accepted match draw no "History"
     label, so the keys alone say a frame is theirs. */
  function readFrame(frame: BoxFrame, at: number): BoxRead {
    const recalled = frame.recalled || (recall !== null && (frame.tall || recall !== 'history'));
    const based = recalled && (recall === 'history' || recall === 'accepted');
    if (based && (baseFrom === null || at - baseFrom <= RESTORE_SETTLE_MS)) {
      baseFrom ??= at;
      for (const watch of watches.values()) {
        for (const mark of watch.message.marks) base.set(mark, Math.max(base.get(mark) ?? 0, showings(frame.skeleton, mark)));
      }
      version += 1;
    }
    if (!seen || seen.frame !== frame || seen.recalled !== recalled || seen.version !== version) {
      const read = !recalled ? readBox(frame.skeleton, frame.tall, watches.values())
        : based ? readBox(frame.skeleton, frame.tall, watches.values(), base) : NOTHING_SHOWS;
      seen = { frame, recalled, version, read };
    }
    return seen.read;
  }

  return {
    arm({ id, message }) {
      watches.delete(id);
      armed += 1;
      version += 1;
      recall = null;
      watches.set(id, {
        id, message, order: armed, enteredAt: Infinity, outAt: null, wasOut: false, heldFrames: [], heldAt: -Infinity, hookAt: null,
        candidate: null, reportedAt: -Infinity, enterSinceReport: false, stops: NO_STOPS, stopBase: NO_STOPS, stopOpen: false, stoppedAt: -Infinity, newest: false,
        hooksOpen: false, hooksShown: false, hooksGoneAt: null,
      });
      while (watches.size > max) watches.delete(watches.keys().next().value!);
    },
    enter(at) {
      for (const watch of watches.values()) {
        if (watch.enteredAt !== Infinity) {
          watch.newest = false;
          continue;
        }
        watch.enteredAt = at;
        watch.hooksOpen = true;
        submitted(watch);
      }
    },
    disarm(id) {
      if (watches.delete(id)) version += 1;
    },
    promptHook(startedAt, head) {
      const out: RestoreReport[] = [];
      for (const watch of watches.values()) {
        if (watch.enteredAt === Infinity) continue;
        if (!headMatches(head, watch.message)) {
          /* Another prompt's hook started after the message's Enter. */
          if (startedAt > watch.enteredAt) watch.newest = false;
          continue;
        }
        /* A submit of the message, Cowork's or the user's again, may be
           stopped. */
        if (startedAt > watch.stoppedAt) submitted(watch);
        const reported = watch.reportedAt !== -Infinity;
        if (watch.hookAt !== null || startedAt <= watch.reportedAt || (reported && !watch.enterSinceReport)) continue;
        /* The user's submit of the message the box held again, whose hooks
           row reports. The hook of Cowork's own Enter may come after its row
           drew. */
        if (reported && !watch.hooksShown) watch.hooksOpen = true;
        watch.hookAt = startedAt;
        const drawn = watch.heldFrames.find((at) => at >= startedAt);
        if (drawn === undefined) continue;
        if (watch.heldAt - drawn >= RESTORE_SETTLE_MS) out.push(report(watch, drawn));
        else watch.candidate = drawn;
      }
      return out;
    },
    frame(read, at) {
      if (watches.size === 0) return [];
      const frame = read();
      if (!frame) return [];
      const changed = frame.rows !== lastRows;
      lastRows = frame.rows;
      const { showing, holding, claimed } = readFrame(frame, at);
      const out: RestoreReport[] = [];
      for (const watch of watches.values()) {
        /* Cowork's typing, and a chunk that came before its Enter was
           written, show the box before Claude Code could take the message. */
        if (at < watch.enteredAt) continue;
        const stopped = stopsIn(watch, frame, at);
        if (watch.outAt !== null && at - watch.outAt >= OUT_SETTLE_MS) watch.wasOut = true;
        const restored = claimed.has(watch) ? restoredAt(watch, at) : null;
        const hooks = hooksIn(watch, frame, at, stopped !== null || restored !== null);
        if (hooks) out.push(hooks);
        if (stopped) out.push(stopped);
        if (restored !== null) out.push(report(watch, restored));
        if (!showing.has(watch)) {
          watch.outAt ??= at;
          watch.heldFrames = [];
          watch.candidate = null;
          continue;
        }
        watch.outAt = null;
        /* Some of its marks show but not its message: neither held nor out. */
        if (!holding.has(watch)) continue;
        if (!claimed.has(watch)) {
          /* A newer send took the showings that hold this one's message:
             this one reports nothing until the box reads out again. */
          watch.wasOut = false;
          watch.candidate = null;
          continue;
        }
        if (restored !== null) continue;
        watch.heldAt = at;
        if (!changed || watch.candidate !== null) continue;
        /* A chunk that changed the box and holds the message. */
        if (watch.hookAt !== null && at >= watch.hookAt) {
          watch.candidate = at;
        } else {
          watch.heldFrames.push(at);
          if (watch.heldFrames.length > HELD_FRAMES_MAX) watch.heldFrames.shift();
        }
      }
      return out;
    },
    settleAt() {
      let due: number | null = null;
      for (const watch of watches.values()) {
        for (const from of [watch.candidate, watch.hooksShown ? watch.hooksGoneAt : null]) {
          if (from !== null) due = Math.min(due ?? Infinity, from + RESTORE_SETTLE_MS);
        }
      }
      return due;
    },
    key(data, recalls, takesQueued) {
      if (watches.size === 0 || NEUTRAL_KEYS.has(data)) return;
      /* An Enter, the user's or Cowork's, submits what the box holds. */
      if (data.includes('\r')) {
        for (const watch of watches.values()) {
          watch.newest = false;
          watch.enterSinceReport = true;
        }
      }
      const next = recallAfter(recall, data, recalls, takesQueued);
      if (next !== null || recall !== null) {
        base = new Map();
        baseFrom = null;
        version += 1;
      }
      recall = next;
    },
    size() {
      return watches.size;
    },
  };
}

/* When a watch past its Enter that holds the message in this frame reports
   it restored, or null: at once after the box read out, or at the
   candidate's time once a read RESTORE_SETTLE_MS after it still holds it
   (module header). */
function restoredAt(watch: Watch, at: number): number | null {
  if (watch.wasOut) return at;
  if (watch.candidate !== null && at - watch.candidate >= RESTORE_SETTLE_MS) return watch.candidate;
  return null;
}

/* A terminal's visible rows as claude-screen.ts's `plain` gives each. */
function liveTexts(terminal: Pick<Terminal, 'rows' | 'buffer'>): string[] {
  const buffer = terminal.buffer.active;
  const texts: string[] = [];
  for (let y = 0; y < terminal.rows; y += 1) texts.push(rowText(buffer.getLine(buffer.baseY + y)?.translateToString(true) ?? ''));
  return texts;
}

/* The box's text with dim cells left out, as InputArea.text gives it from a
   snapshot: each row from its third shown cell, a wide character's second
   cell left out. */
function liveBoxText(terminal: Pick<Terminal, 'cols' | 'buffer'>, box: InputBoxRows): string {
  const buffer = terminal.buffer.active;
  const cell = buffer.getNullCell();
  const rows: string[] = [];
  for (let y = box.first; y < box.bottom; y += 1) {
    const line = buffer.getLine(buffer.baseY + y);
    let text = '';
    for (let x = 0, shown = 0; line && x < terminal.cols; x += 1) {
      line.getCell(x, cell);
      if (cell.getWidth() === 0) continue;
      if (shown >= 2 && cell.isDim() === 0) text += cell.getChars() || ' ';
      shown += 1;
    }
    rows.push(rowText(text));
  }
  return rows.join('\n').trim();
}

/* Where each of the box's rows turns dim or plain, as the column of each
   change, so two boxes of the same characters whose cells differ only
   between dim and plain, as a placeholder and the same words typed, key
   apart. */
function liveBoxDims(terminal: Pick<Terminal, 'cols' | 'buffer'>, box: InputBoxRows): string {
  const buffer = terminal.buffer.active;
  const cell = buffer.getNullCell();
  let dims = '';
  for (let y = box.first; y < box.bottom; y += 1) {
    const line = buffer.getLine(buffer.baseY + y);
    let dim = false;
    for (let x = 0; line && x < terminal.cols; x += 1) {
      line.getCell(x, cell);
      if ((cell.isDim() !== 0) === dim) continue;
      dim = !dim;
      dims += `${x} `;
    }
    dims += '\n';
  }
  return dims;
}

function sameStoppedEntries(a: readonly StoppedEntry[], b: readonly StoppedEntry[]): boolean {
  return a.length === b.length && a.every((entry, i) => entry.head === b[i].head && entry.skeleton === b[i].skeleton);
}

/* Reads the live mirror's input box for the watch, reusing the last frame
   while the box's rows, the rule over it and the rows under it read the
   same, with the same cells of the box dim, the transcript's stopped
   entries are the same and the hooks row over it shows or not as before,
   as while a turn streams over an unchanged box. */
export function liveBoxReader(terminal: Pick<Terminal, 'cols' | 'rows' | 'buffer'>): () => BoxFrame | null {
  let lastKey: string | null = null;
  let last: BoxFrame | null = null;
  return () => {
    const texts = liveTexts(terminal);
    const box = findInputBox(texts, terminal.cols);
    if (!box) {
      lastKey = null;
      last = null;
      return null;
    }
    const key = `${terminal.cols}\n${texts.slice(Math.max(0, box.first - 1)).join('\n')}\n${liveBoxDims(terminal, box)}`;
    if (key !== lastKey || !last) {
      last = boxFrameOf(texts, terminal.cols, (found) => liveBoxText(terminal, found));
      lastKey = key;
    } else {
      const above = rowsOverBox(texts, box);
      const stopped = stoppedEntries(above);
      const hooksRunning = promptHooksRowOver(above);
      if (!sameStoppedEntries(stopped, last.stopped) || hooksRunning !== last.hooksRunning) last = { ...last, stopped, hooksRunning };
    }
    return last;
  };
}

/* Answers, from the live mirror as it stands, whether a history key now
   recalls from history (claude-screen.ts's historyKeyRecalls). */
export function liveRecallReader(terminal: Pick<Terminal, 'cols' | 'rows' | 'buffer'>): () => boolean {
  return () => historyKeyRecalls(liveTexts(terminal), terminal.cols, (box) => liveBoxText(terminal, box));
}

/* Answers, from the live mirror as it stands, whether a history key now
   takes a queued message back into the box (claude-screen.ts's
   historyKeyTakesQueued). */
export function liveQueuedReader(terminal: Pick<Terminal, 'cols' | 'rows' | 'buffer'>): () => boolean {
  return () => historyKeyTakesQueued(liveTexts(terminal), terminal.cols);
}
