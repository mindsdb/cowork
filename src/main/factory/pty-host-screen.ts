/*
 * The pty host's screen (coding-pty-host.ts): the headless terminal that
 * mirrors an agent's screen for the tray send's screen check
 * (claude-screen.ts), the restore watch on the mirror's input box for each
 * tray message Cowork typed (restore-watch.ts), and the order of the writes
 * to the pty around Cowork's Enter. The host runs in a utilityProcess and
 * makes one call here for each message type it gets, so the host's own file
 * keeps one-line hooks. It hands in the one function that writes to the pty
 * and answers a Cowork write's receipt (PtyHostScreenDeps.write). Only an
 * agent's start asks for the mirror. Without it, a screen read answers null,
 * a write goes straight to the pty, and every other call does nothing.
 *
 * A screen read and the Enter's check below read the mirror only at the end
 * of a frame. Claude Code 2.1.337 opens each frame it draws with
 * synchronized output's start (CSI ? 2026 h) and closes it with its end
 * (CSI ? 2026 l) because the tab's environment tells it to
 * (launch-env.ts's CLAUDE_CODE_FORCE_SYNC_OUTPUT). On its own it frames
 * its draws only for a terminal it knows by a variable or by an answer to
 * XTVERSION, and a tab gives it neither. A frame can come in more than one
 * chunk: macOS hands the host at most 1024 bytes of a pty's output per
 * read, and the frame that draws a permission dialog is larger. That frame
 * draws the dialog from its top rule down over the rows the screen showed,
 * so between two of its chunks the mirror shows the dialog's first rows
 * with no question and no choices: over the input box the dialog replaces,
 * which still reads as the box, or, when Claude Code redraws the whole
 * screen, with nothing under them yet. A read that comes while a frame is
 * open waits until the mirror parsed the chunk that closes it. Output that
 * never opens a frame, as from a launch whose environment holds TMUX, is
 * read after any chunk.
 *
 * Cowork's Enter (a write with `enter: true`) goes to the pty only once the
 * mirror has parsed every chunk so far, no frame is open, and the screen
 * takes it, by the reader of the harness the start names: for Claude Code,
 * the mirror shows no dialog (claude-screen.ts's dialogShows), since a lone
 * Enter there would answer it; for Codex, Codex blocks on nothing and its
 * composer, with nothing over it, holds text (codex-screen.ts's
 * codexReadyForEnter). Codex 0.178.0 frames its draws with synchronized
 * output on its own. The mirror follows the cursor's DECTCEM mode and
 * Codex's own status records for that reader, and every snapshot gives
 * both. The host refuses it, with nothing written, when the mirror
 * shows one, when the mirror went before the check or goes while it waits,
 * or when the Enter's receipt expires first, at the deadline the launcher
 * gave it. A tab that never had a mirror writes it at once: its screen check
 * held the send before the Enter. The writes that reach the host while the
 * check waits, the user's keys and Cowork's alike, wait behind the Enter in
 * the order they came and go once it was written or refused, so no key
 * passes it; a second Enter among them waits for its own check there.
 */
import type { Terminal } from '@xterm/headless';

import type { HostedHarness } from '../../shared/factory-contract';
import { SCREEN_TERMINAL_OPTIONS, dialogShows, snapshotOf, type BoxFrame, type ScreenMarks, type ScreenSnapshot } from './claude-screen';
import { codexReadyForEnter, followScreenMarks } from './codex-screen';
import type { PtyHostMessage } from './launcher';
import { createRestoreWatch, liveBoxReader, liveQueuedReader, liveRecallReader, readRestoreArm, type RestoreReport } from './restore-watch';

/* What the screen posts to desktop main: a screen read's answer, or a
   restore watch's report. */
export type PtyHostScreenMessage = Extract<PtyHostMessage, { readonly type: 'screen' | 'restored' }>;

/* A 'write' as the screen reads it: the user's keys, with no receipt, or
   Cowork's write, which the host answers with a receipt, and `enter` for
   Cowork's Enter. */
export type PtyHostWrite =
  | { readonly kind: 'user'; readonly data: string }
  | {
    readonly kind: 'cowork'; readonly data: string; readonly receiptId: string; readonly expiresAt: number; readonly restore: unknown;
    readonly enter: boolean;
  };

export interface PtyHostScreenDeps {
  /* Posts a message to desktop main. */
  readonly post: (message: PtyHostScreenMessage) => void;
  /* Reports a mirror that failed and went, as the host reports its own
     errors. */
  readonly reportError: (err: unknown, where: 'screen') => void;
  /* Writes a write's data to the pty: the user's keys as they come, and
     Cowork's write, whose receipt it answers, only while the pty runs, the
     receipt hasn't expired and `allowed`. Answers whether the data went to
     the pty, or may have. */
  readonly write: (write: PtyHostWrite, allowed: boolean) => boolean;
}

/* The host's calls, one for each message type. Each takes the message's
   fields as they came from desktop main and checks their types itself. */
export interface PtyHostScreen {
  /* 'start': makes the mirror at the pty's size when the start asks for it
     with `screen` naming the tab's harness, whose reader then checks
     Cowork's Enter. */
  start(screen: unknown, cols: number, rows: number): Promise<void>;
  /* An output chunk of the pty, right after the host passed it to main. */
  output(data: string): void;
  /* 'write': the user's keys, or Cowork's write with its receipt, to the pty
     through deps.write, in the order they came and behind any Enter of
     Cowork's that waits for its check (module header). Cowork's first write
     of a tray message carries the `restore` that arms its watch. */
  write(message: unknown): void;
  /* 'resize', once the running pty took the size. */
  resize(cols: number, rows: number): void;
  /* 'screen': answers with the mirror's visible rows. */
  read(requestId: string): void;
  /* 'restore-unwatch': the sidecar closed a send for good. */
  unwatch(id: unknown): void;
  /* 'restore-hook': a UserPromptSubmit hook of the writer's started. */
  promptHook(startedAt: unknown, head: unknown): void;
}

/* A 'write' message as the screen reads it, or null for keys that aren't a
   string. A Cowork write with no deadline gets one already past, so the host
   refuses it and answers its receipt. */
function readWrite(message: unknown): PtyHostWrite | null {
  const msg = (message ?? {}) as { data?: unknown; receiptId?: unknown; expiresAt?: unknown; restore?: unknown; enter?: unknown };
  if (typeof msg.data !== 'string') return null;
  if (typeof msg.receiptId !== 'string') return { kind: 'user', data: msg.data };
  return {
    kind: 'cowork', data: msg.data, receiptId: msg.receiptId, restore: msg.restore, enter: msg.enter === true,
    expiresAt: typeof msg.expiresAt === 'number' && Number.isFinite(msg.expiresAt) ? msg.expiresAt : 0,
  };
}

/* Synchronized output's mode number (DEC mode 2026), whose start and end
   open and close a frame of Claude Code's (module header). */
const SYNCHRONIZED_OUTPUT = 2026;

/* The harnesses whose screen the mirror reads, each with the check of
   Cowork's Enter (module header). */
const ENTER_CHECKS: Readonly<Record<HostedHarness, (screen: ScreenSnapshot) => boolean>> = {
  claude_code: (screen) => !dialogShows(screen),
  codex_tab: codexReadyForEnter,
};

function isHarness(value: unknown): value is HostedHarness {
  return typeof value === 'string' && Object.hasOwn(ENTER_CHECKS, value);
}

/* The mirror of `@xterm/headless`, which tells `onFrame` each time a frame
   opens or closes, with the parser's marks it follows, or null when it
   can't load or can't follow frames. A missing mirror only holds tray
   sends, so it never fails the start. The mirror's own handling of each
   mode still runs. */
async function screenMirror(
  cols: number, rows: number, onFrame: (open: boolean) => void,
): Promise<{ readonly mirror: Terminal; readonly marks: ScreenMarks } | null> {
  let mirror: Terminal | null = null;
  try {
    const headless = await import('@xterm/headless');
    mirror = new headless.Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols, rows });
    const mark = (open: boolean) => (params: readonly (number | number[])[]) => {
      if (params.includes(SYNCHRONIZED_OUTPUT)) onFrame(open);
      return false;
    };
    mirror.parser.registerCsiHandler({ prefix: '?', final: 'h' }, mark(true));
    mirror.parser.registerCsiHandler({ prefix: '?', final: 'l' }, mark(false));
    return { mirror, marks: followScreenMarks(mirror) };
  } catch {
    mirror?.dispose();
    return null;
  }
}

export function createPtyHostScreen(deps: PtyHostScreenDeps): PtyHostScreen {
  // The headless terminal that mirrors the pty's screen, kept when the start
  // asks for it. It gets every output chunk right after main is sent it, and
  // the pty's size. Null without that ask, when @xterm/headless couldn't
  // load, or once a write to it failed and it may have missed a chunk, so a
  // screen read answers null and the screen check holds the send.
  // `mirrorDropped` says the last of these, which the read names.
  let screen: Terminal | null = null;
  let mirrorDropped = false;
  // The parser's marks the mirror follows, and the check of Cowork's Enter
  // for the harness the start named.
  let marks: ScreenMarks | undefined;
  let enterAllowed: (screen: ScreenSnapshot) => boolean = ENTER_CHECKS.claude_code;
  // The restore watch on the mirror's input box for each tray message Cowork
  // typed with its Enter here, the reader of the mirror's box it uses, and
  // the readers that say whether a history key on the box as it stands
  // recalls from history and whether it takes a queued message back into
  // the box. With no watch armed, a chunk or a key costs it
  // nothing. `settle` is the timer that reads the box again when a restore
  // waits for a later frame and no chunk may come.
  const restores = createRestoreWatch();
  let readBox: (() => BoxFrame | null) | null = null;
  let readRecall: (() => boolean) | null = null;
  let readQueued: (() => boolean) | null = null;
  let settle: ReturnType<typeof setTimeout> | null = null;
  // The writes that came while Cowork's Enter waits for the mirror's check,
  // in the order they came, or null while no Enter waits, and that Enter's
  // answer, which a mirror that goes meanwhile gives at once.
  let afterEnter: PtyHostWrite[] | null = null;
  let enterWaits: ((allowed: boolean) => void) | null = null;
  // Whether the mirror parsed a frame's start and not yet its end (module
  // header), and the screen reads and Enter checks that wait for that end.
  let frameOpen = false;
  let frameWaits: Array<() => void> = [];

  /* Drops a mirror that failed, so every later read answers null, and
     refuses the Enter that waits for its check. A read that waits for a
     frame's end answers now, with no screen. */
  function dropMirror(mirror: Terminal, err: unknown): void {
    screen = null;
    mirrorDropped = true;
    mirror.dispose();
    deps.reportError(err, 'screen');
    enterWaits?.(false);
    endFrameWaits();
  }

  /* Runs `read` once the mirror parsed every chunk written so far and no
     frame is open, or answers false when the mirror can't take the write
     that waits for the chunks. */
  function atFrameEnd(mirror: Terminal, read: () => void): boolean {
    return writeMirror('', () => {
      if (screen === mirror && frameOpen) frameWaits.push(read);
      else read();
    });
  }

  /* Runs the reads that waited for a frame's end. */
  function endFrameWaits(): void {
    const waits = frameWaits;
    frameWaits = [];
    for (const read of waits) read();
  }

  /* Writes to the mirror, which throws once its unparsed input passes its
     limit. A mirror that missed a chunk shows a screen Claude Code never
     drew, so it goes. Main's copy of the output never depends on the
     mirror. */
  function writeMirror(data: string, parsed?: () => void): boolean {
    const mirror = screen;
    if (!mirror) return false;
    try {
      mirror.write(data, parsed);
      return true;
    } catch (err) {
      dropMirror(mirror, err);
      return false;
    }
  }

  /* Posts each report the watch made: the watch's id, what it saw (a
     restore, or Claude Code's "Operation stopped by hook" row) and when the
     mirror got the chunk that drew it, in epoch milliseconds. */
  function postRestores(reports: readonly RestoreReport[]): void {
    for (const report of reports) deps.post({ type: 'restored', id: report.id, kind: report.kind, at: report.at });
  }

  /* Hands the restore watch a write to the pty, with the mirror as it
     stands, so a history key on an empty box reads as a recall. */
  function watchKey(data: string): void {
    const recall = readRecall;
    const queued = readQueued;
    if (screen && recall && queued) restores.key(data, recall, queued);
  }

  /* Reads the mirror's input box for the restore watch once it parsed a
     chunk that came at `at`. A mirror that went watches nothing. */
  function watchChunk(mirror: Terminal, at: number): void {
    if (screen !== mirror || !readBox) return;
    postRestores(restores.frame(readBox, at));
    settleLater();
  }

  /* Writes a write now, or after the Enter that waits for its check. */
  function inOrder(write: PtyHostWrite): void {
    if (afterEnter) afterEnter.push(write);
    else if (write.kind === 'cowork' && write.enter) coworkEnter(write);
    else writePty(write, true);
  }

  /* Hands a write to the pty, then to the restore watch: the user's keys
     always, and Cowork's write once the pty took it, or may have. Cowork's
     first write of a tray message arms its watch, and Cowork's Enter submits
     the message of each watch still typing. */
  function writePty(write: PtyHostWrite, allowed: boolean): void {
    const wrote = deps.write(write, allowed);
    if (write.kind === 'cowork') {
      if (!wrote || !screen) return;
      const arm = readRestoreArm(write.restore);
      if (arm) restores.arm(arm);
    }
    watchKey(write.data);
    if (write.kind === 'cowork' && write.data.includes('\r')) restores.enter(Date.now());
  }

  /* Cowork's Enter: written once the mirror parsed every chunk so far, no
     frame is open, and it shows no dialog, and refused when it shows one,
     when it goes first, or when the Enter's receipt expires first. A tab
     that never had a mirror writes it at once. The writes that came
     meanwhile go after it, in order, and the next Enter among them waits for
     its own check. */
  function coworkEnter(enter: PtyHostWrite & { readonly kind: 'cowork' }): void {
    afterEnter = [];
    let answered = false;
    const answer = (allowed: boolean) => {
      if (answered) return;
      answered = true;
      clearTimeout(expiry);
      enterWaits = null;
      writePty(enter, allowed);
      const waiting = afterEnter ?? [];
      afterEnter = null;
      for (const write of waiting) inOrder(write);
    };
    const expiry = setTimeout(() => answer(false), Math.max(0, enter.expiresAt - Date.now()));
    expiry.unref?.();
    const mirror = screen;
    if (!mirror) {
      answer(!mirrorDropped);
      return;
    }
    enterWaits = answer;
    if (!atFrameEnd(mirror, () => answer(screen === mirror && enterAllowed(snapshotOf(mirror, marks))))) answer(false);
  }

  /* Reads the box once more when a restore that waits for a later read is
     due (restore-watch.ts's settleAt), since a box Claude Code put back
     draws no more chunks until the user types. A read that leaves one
     waiting later, as for a newer candidate, sets the next. A box a dialog
     hides leaves the same read due, since the watch reads no frame without a
     box, so it waits for the next chunk rather than reading again at once. */
  function settleLater(): void {
    const due = restores.settleAt();
    if (settle || due === null) return;
    settle = setTimeout(() => {
      settle = null;
      if (!screen || !readBox) return;
      postRestores(restores.frame(readBox, Date.now()));
      const next = restores.settleAt();
      if (next !== null && next > due) settleLater();
    }, Math.max(0, due - Date.now()));
    settle.unref?.();
  }

  return {
    async start(ask, cols, rows) {
      if (!isHarness(ask)) return;
      enterAllowed = ENTER_CHECKS[ask];
      const made = await screenMirror(cols, rows, (open) => { frameOpen = open; });
      if (!made) return;
      screen = made.mirror;
      marks = made.marks;
      readBox = liveBoxReader(screen);
      readRecall = liveRecallReader(screen);
      readQueued = liveQueuedReader(screen);
    },

    /* Once the mirror parsed the chunk, the restore watch reads the box if
       it was armed when the chunk came, and the reads that wait for a
       frame's end run if the chunk closed it. */
    output(data) {
      const mirror = screen;
      const at = Date.now();
      const watching = restores.size() > 0;
      writeMirror(data, mirror ? () => {
        if (watching) watchChunk(mirror, at);
        if (!frameOpen) endFrameWaits();
      } : undefined);
    },

    write(message) {
      const write = readWrite(message);
      if (write) inOrder(write);
    },

    /* The mirror takes the pty's size, and a mirror that can't resize goes
       as one that can't take a write does, since its rows no longer match
       the pty's. */
    resize(cols, rows) {
      const mirror = screen;
      if (!mirror) return;
      try {
        mirror.resize(cols, rows);
      } catch (err) {
        dropMirror(mirror, err);
      }
    },

    /* Answers once the mirror has parsed every chunk written to it so far,
       since a write's callback runs after the chunks before it, and no
       frame is open. Without a mirror it answers null, and so it does when
       the mirror went while the read waited, with `unread` naming why: the
       mirror dropped after a write it couldn't take, or there never was
       one. */
    read(requestId) {
      const reply = (snapshot: ScreenSnapshot | null) => deps.post({
        type: 'screen', requestId, screen: snapshot,
        unread: snapshot ? null : mirrorDropped ? 'mirror_dropped' : 'no_mirror',
      });
      const mirror = screen;
      if (!mirror || !atFrameEnd(mirror, () => reply(screen === mirror ? snapshotOf(mirror, marks) : null))) reply(null);
    },

    unwatch(id) {
      if (typeof id === 'string') restores.disarm(id);
    },

    promptHook(startedAt, head) {
      if (typeof startedAt !== 'number' || !Number.isFinite(startedAt) || typeof head !== 'string') return;
      postRestores(restores.promptHook(startedAt, head));
      settleLater();
    },
  };
}
