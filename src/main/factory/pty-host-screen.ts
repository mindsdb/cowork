/*
 * The pty host's screen (coding-pty-host.ts): the headless terminal that
 * mirrors an agent's screen for the tray send's screen check
 * (claude-screen.ts), and the restore watch on the mirror's input box for
 * each tray message Cowork typed (restore-watch.ts). The host runs in a
 * utilityProcess and makes one call here for each message type it gets, so
 * the host's own file keeps one-line hooks. Only an agent's start asks for
 * the mirror. Without it, a screen read answers null and every other call
 * does nothing.
 */
import type { Terminal } from '@xterm/headless';

import { SCREEN_TERMINAL_OPTIONS, snapshotOf, type BoxFrame, type ScreenSnapshot } from './claude-screen';
import type { PtyHostMessage } from './launcher';
import { createRestoreWatch, liveBoxReader, liveRecallReader, readRestoreArm, type RestoreReport } from './restore-watch';

/* What the screen posts to desktop main: a screen read's answer, or a
   restore watch's report. */
export type PtyHostScreenMessage = Extract<PtyHostMessage, { readonly type: 'screen' | 'restored' }>;

export interface PtyHostScreenDeps {
  /* Posts a message to desktop main. */
  readonly post: (message: PtyHostScreenMessage) => void;
  /* Reports a mirror that failed and went, as the host reports its own
     errors. */
  readonly reportError: (err: unknown, where: 'screen') => void;
}

/* The host's calls, one for each message type. Each takes the message's
   fields as they came from desktop main and checks their types itself. */
export interface PtyHostScreen {
  /* 'start': makes the mirror at the pty's size when the start asks for it
     with `screen: true`. */
  start(screen: unknown, cols: number, rows: number): Promise<void>;
  /* An output chunk of the pty, right after the host passed it to main. */
  output(data: string): void;
  /* 'write' with no receipt: the user's keys. */
  userWrite(data: unknown): void;
  /* 'write' with a receipt, which the pty took or may have: Cowork's own
     write, whose `restore` arms the watch of the tray message it starts
     typing. */
  coworkWrite(data: unknown, restore: unknown): void;
  /* 'resize', once the running pty took the size. */
  resize(cols: number, rows: number): void;
  /* 'screen': answers with the mirror's visible rows. */
  read(requestId: string): void;
  /* 'restore-unwatch': the sidecar closed a send for good. */
  unwatch(id: unknown): void;
  /* 'restore-hook': a UserPromptSubmit hook of the writer's started. */
  promptHook(startedAt: unknown, head: unknown): void;
}

/* The mirror of `@xterm/headless`, or null when it can't load. A missing
   mirror only holds tray sends, so it never fails the start. */
async function screenMirror(cols: number, rows: number): Promise<Terminal | null> {
  try {
    const headless = await import('@xterm/headless');
    return new headless.Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols, rows });
  } catch {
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
  // The restore watch on the mirror's input box for each tray message Cowork
  // typed with its Enter here, the reader of the mirror's box it uses, and
  // the reader that says whether a history key on the box as it stands
  // recalls from history. With no watch armed, a chunk or a key costs it
  // nothing. `settle` is the timer that reads the box again when a restore
  // waits for a later frame and no chunk may come.
  const restores = createRestoreWatch();
  let readBox: (() => BoxFrame | null) | null = null;
  let readRecall: (() => boolean) | null = null;
  let settle: ReturnType<typeof setTimeout> | null = null;

  /* Drops a mirror that failed, so every later read answers null. */
  function dropMirror(mirror: Terminal, err: unknown): void {
    screen = null;
    mirrorDropped = true;
    mirror.dispose();
    deps.reportError(err, 'screen');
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
    if (screen && recall) restores.key(data, recall);
  }

  /* Reads the mirror's input box for the restore watch once it parsed a
     chunk that came at `at`. A mirror that went watches nothing. */
  function watchChunk(mirror: Terminal, at: number): void {
    if (screen !== mirror || !readBox) return;
    postRestores(restores.frame(readBox, at));
    settleLater();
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
      if (ask !== true) return;
      screen = await screenMirror(cols, rows);
      if (!screen) return;
      readBox = liveBoxReader(screen);
      readRecall = liveRecallReader(screen);
    },

    output(data) {
      const mirror = screen;
      const at = Date.now();
      writeMirror(data, mirror && restores.size() > 0 ? () => watchChunk(mirror, at) : undefined);
    },

    userWrite(data) {
      if (typeof data === 'string') watchKey(data);
    },

    /* Cowork's first write of a tray message carries its restore watch,
       armed once the pty took it, or may have, and Cowork's Enter submits
       the message of each watch still typing. */
    coworkWrite(data, restore) {
      if (!screen || typeof data !== 'string') return;
      const arm = readRestoreArm(restore);
      if (arm) restores.arm(arm);
      watchKey(data);
      if (data.includes('\r')) restores.enter(Date.now());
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
       since a write's callback runs after the chunks before it. Without a
       mirror it answers null, and so it does when the mirror went while the
       read waited, with `unread` naming why: the mirror dropped after a
       write it couldn't take, or there never was one. */
    read(requestId) {
      const reply = (snapshot: ScreenSnapshot | null) => deps.post({
        type: 'screen', requestId, screen: snapshot,
        unread: snapshot ? null : mirrorDropped ? 'mirror_dropped' : 'no_mirror',
      });
      const mirror = screen;
      if (!mirror || !writeMirror('', () => reply(screen === mirror ? snapshotOf(mirror) : null))) reply(null);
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
