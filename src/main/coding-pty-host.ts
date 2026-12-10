// Runs as a separate Electron `utilityProcess` — deliberately NOT inline in the
// main process. node-pty's native spawn (forkpty/fork+exec under the hood)
// reliably crashed the whole app (a heap-corruption SIGTRAP inside PtyFork's
// argv/env cleanup) when called from Electron's main process, but never in an
// isolated repro — the main process is heavily multithreaded (GPU/network/
// libuv workers, an already-spawned cowork-server child, Cocoa's main runloop)
// and fork() is fundamentally unsafe under that kind of load. A utility
// process is a lean, separate OS process with none of that surrounding
// activity, which is exactly why VS Code and other Electron terminal apps run
// their pty host out-of-process instead of inline. This file only ever runs
// inside that child process — never imported by the main process directly.
// One host runs one pty: an agent's claude, or a terminal tab's login shell
// (factory/user-terminal.ts), which 'start' spawns the same way. Only an
// agent's start asks for the screen mirror below.
import { execFile } from 'child_process';
import { basename } from 'path';
import type { Terminal } from '@xterm/headless';

import type { PtyHostForeground } from '../shared/user-terminal';
import { SCREEN_TERMINAL_OPTIONS, snapshotOf, type BoxFrame, type ScreenSnapshot } from './factory/claude-screen';
import { receiptWhenDrained } from './factory/pty-write-drain';
import { createRestoreWatch, liveBoxReader, liveRecallReader, readRestoreArm, type RestoreReport } from './factory/restore-watch';

type ParentPort = {
  on(event: 'message', listener: (e: { data: any }) => void): void;
  postMessage(message: any): void;
};

const parentPort: ParentPort = (process as unknown as { parentPort: ParentPort }).parentPort;

interface PtyProcess {
  readonly pid: number;
  /* The name of the pty's foreground process: the shell at its prompt, or
     the program it runs. A login shell can report its name with a leading
     "-". */
  readonly process: string;
  onData(cb: (data: string) => void): { dispose(): void };
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

/* How long the close check's two ps reads may take together, so the host
   answers well inside the wait forkShellHost (user-terminal-wiring.ts) gives
   it. */
const FOREGROUND_CHECK_TIMEOUT_MS = 1_000;
/* The longest command line the close check names, in characters. */
const COMMAND_MAX_CHARS = 40;

let proc: PtyProcess | null = null;
// The pty's size, sent with each output chunk, so a replay draws the chunk at
// the size the program drew it for. It changes once the pty took a resize.
let size: { cols: number; rows: number } | null = null;
// The headless terminal that mirrors the pty's screen for the tray send's
// screen check (factory/claude-screen.ts), kept when the start asks for it
// with `screen`. It gets every output chunk right after main is sent it, and
// the pty's size. Null without that ask, when @xterm/headless couldn't load,
// or once a write to it failed and it may have missed a chunk, so a screen
// read answers null and the screen check holds the send. `mirrorDropped`
// says the last of these, which the read names.
let screen: Terminal | null = null;
let mirrorDropped = false;
// The restore watch (factory/restore-watch.ts) on the mirror's input box for
// each tray message Cowork typed with its Enter here, the reader of the
// mirror's box it uses, and the reader that says whether a history key on
// the box as it stands recalls from history. With no watch armed, a chunk
// or a key costs it nothing. `settle` is the timer that reads the box again
// when a restore waits for a later frame and no chunk may come.
const restores = createRestoreWatch();
let readBox: (() => BoxFrame | null) | null = null;
let readRecall: (() => boolean) | null = null;
let settle: ReturnType<typeof setTimeout> | null = null;
// Set by a 'kill'. A kill that lands while 'start' still loads node-pty
// means no claude is spawned at all.
let killed = false;
let exited = false;

function reportError(err: unknown, where: string) {
  const e = err as any;
  parentPort.postMessage({
    type: 'error',
    reason: e?.message || String(e),
    where,
    stack: e?.stack || null,
  });
}

// Diagnostic-only: a mistyped `msg.args`/`msg.env` entry could throw
// asynchronously (outside the per-message try/catch below) — surface it
// instead of silently dying with no signal to the main process.
process.on('uncaughtException', (err) => reportError(err, 'uncaughtException'));
process.on('unhandledRejection', (err) => reportError(err, 'unhandledRejection'));

/* The screen's mirror, or null when @xterm/headless can't load. A missing
   mirror only holds tray sends, so it never fails the start. */
async function screenMirror(cols: number, rows: number): Promise<Terminal | null> {
  try {
    const headless = await import('@xterm/headless');
    return new headless.Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols, rows });
  } catch {
    return null;
  }
}

/* Writes to the mirror, which throws once its unparsed input passes its
   limit. A mirror that missed a chunk shows a screen Claude Code never drew,
   so it goes, and every later read answers null. Main's copy of the output
   never depends on the mirror. */
function writeMirror(data: string, parsed?: () => void): boolean {
  const mirror = screen;
  if (!mirror) return false;
  try {
    mirror.write(data, parsed);
    return true;
  } catch (err) {
    screen = null;
    mirrorDropped = true;
    mirror.dispose();
    reportError(err, 'screen');
    return false;
  }
}

/* Resizes the mirror, and drops it when it can't resize. */
function resizeMirror(cols: number, rows: number): void {
  const mirror = screen;
  if (!mirror) return;
  try {
    mirror.resize(cols, rows);
  } catch (err) {
    screen = null;
    mirrorDropped = true;
    mirror.dispose();
    reportError(err, 'screen');
  }
}

/* Posts each report the watch made: the watch's id, what it saw (a restore,
   or Claude Code's "Operation stopped by hook" row) and when the mirror got
   the chunk that drew it, in epoch milliseconds. */
function postRestores(reports: readonly RestoreReport[]): void {
  for (const report of reports) parentPort.postMessage({ type: 'restored', id: report.id, kind: report.kind, at: report.at });
}

/* Hands the restore watch a write to the pty, with the mirror as it stands,
   so a history key on an empty box reads as a recall. */
function watchKey(data: string): void {
  const recall = readRecall;
  if (screen && recall) restores.key(data, recall);
}

/* Reads the mirror's input box for the restore watch once it parsed a chunk
   that came at `at`. A mirror that went watches nothing. */
function watchChunk(mirror: Terminal, at: number): void {
  if (screen !== mirror || !readBox) return;
  postRestores(restores.frame(readBox, at));
  settleLater();
}

/* Reads the box once more when a restore that waits for a later read is
   due (restore-watch.ts's settleAt), since a box Claude Code put back draws
   no more chunks until the user types. A read that leaves one waiting
   later, as for a newer candidate, sets the next. A box a dialog hides
   leaves the same read due, since the watch reads no frame without a box,
   so it waits for the next chunk rather than reading again at once. */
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

/* ps's output, trimmed, or null when ps fails or runs past `timeoutMs`. */
function readPs(args: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('/bin/ps', args, { timeout: timeoutMs }, (error, stdout) => {
      resolve(error ? null : String(stdout).trim());
    });
  });
}

/* A command line as the close check names it. Each word that is an absolute
   path keeps only its last part, so an interpreter's install path, as in
   `node /Users/me/.nvm/versions/node/v22.12.0/bin/pnpm dev`, doesn't fill the
   cut. The line is then cut to COMMAND_MAX_CHARS code points, the last one an
   ellipsis when the line was longer, so the cut never splits an emoji. */
function commandLabel(command: string): string {
  const short = command.split(' ').map((word) => (word.startsWith('/') ? basename(word) || word : word)).join(' ');
  const chars = Array.from(short);
  return chars.length > COMMAND_MAX_CHARS ? chars.slice(0, COMMAND_MAX_CHARS - 1).join('') + '…' : short;
}

/* What runs in the pty's foreground. The shell leads its own process group,
   so the pty's foreground group (ps's tpgid) is the shell's pid while the
   shell holds the pty, and also after the shell `exec`ed into a program such
   as ssh, which keeps the pid. That answer is 'leader' with the pty's process
   name, and desktop main tells a shell from such a program by that name. A
   job the shell runs gets a group of its own, even one with the shell's own
   name, such as `zsh ./script.sh`. Each answer carries the group's command
   line, or the process name when ps can't read it before the check's
   deadline. */
async function foregroundOf(pty: PtyProcess): Promise<PtyHostForeground> {
  const deadline = Date.now() + FOREGROUND_CHECK_TIMEOUT_MS;
  const tpgid = await readPs(['-o', 'tpgid=', '-p', String(pty.pid)], FOREGROUND_CHECK_TIMEOUT_MS);
  const group = tpgid === null ? NaN : Number(tpgid);
  if (!Number.isSafeInteger(group) || group <= 0) return { kind: 'unknown' };
  let name = '';
  try { name = pty.process.replace(/^-/, ''); } catch { /* The pty is closing. */ }
  /* execFile reads a timeout of 0 as none, so a spent deadline skips the read. */
  const left = deadline - Date.now();
  const args = left > 0 ? await readPs(['-o', 'args=', '-p', String(group)], left) : null;
  const command = commandLabel(args || name);
  if (group === pty.pid) return name ? { kind: 'leader', name, command } : { kind: 'unknown' };
  return command ? { kind: 'program', name: command } : { kind: 'unknown' };
}

parentPort.on('message', async (e) => {
  const msg = e.data;
  switch (msg?.type) {
    case 'start': {
      try {
        const pty = await import('node-pty');
        if (killed) return;
        if (msg.screen === true) screen = await screenMirror(msg.cols, msg.rows);
        if (screen) {
          readBox = liveBoxReader(screen);
          readRecall = liveRecallReader(screen);
        }
        if (killed) return;
        proc = pty.spawn(msg.claudePath, msg.args, {
          name: 'xterm-256color',
          cols: msg.cols,
          rows: msg.rows,
          cwd: msg.cwd,
          env: msg.env,
        });
        size = { cols: msg.cols, rows: msg.rows };
        proc.onData((data) => {
          parentPort.postMessage(size ? { type: 'data', data, cols: size.cols, rows: size.rows } : { type: 'data', data });
          const mirror = screen;
          const at = Date.now();
          writeMirror(data, mirror && restores.size() > 0 ? () => watchChunk(mirror, at) : undefined);
        });
        /* node-pty reports exitCode 0 and the signal's number when a signal
           ended claude, and signal 0 otherwise. The message carries `signal`
           only for a signal, so a reader that knows only exitCode reads it
           as before: { type: 'exit', exitCode, signal? }. */
        proc.onExit(({ exitCode, signal }) => {
          exited = true;
          parentPort.postMessage(typeof signal === 'number' && signal > 0
            ? { type: 'exit', exitCode, signal }
            : { type: 'exit', exitCode });
        });
        parentPort.postMessage({ type: 'started', pid: proc.pid });
      } catch (err) {
        reportError(err, 'start');
      }
      break;
    }
    case 'write': {
      if (typeof msg.receiptId !== 'string') {
        proc?.write(msg.data);
        if (typeof msg.data === 'string') watchKey(msg.data);
        break;
      }
      let writtenAt: string | false | null = false;
      if (proc && !exited && !killed && Date.now() < msg.expiresAt) {
        try {
          proc.write(msg.data);
          writtenAt = new Date().toISOString();
        } catch {
          /* A failed write can have reached the PTY. */
          writtenAt = null;
        }
      }
      // Cowork's first write of a tray message carries its restore watch,
      // armed once the pty took it, or may have, and Cowork's Enter submits
      // the message of each watch still typing.
      if (writtenAt !== false && screen) {
        const arm = readRestoreArm(msg.restore);
        if (arm) restores.arm(arm);
        watchKey(msg.data);
        if (msg.data.includes('\r')) restores.enter(Date.now());
      }
      receiptWhenDrained(proc, writtenAt, msg.expiresAt, (at) => parentPort.postMessage({ type: 'write-receipt', receiptId: msg.receiptId, writtenAt: at }));
      break;
    }
    // Desktop main's word on the restore watch: a send left the open states
    // (unwatch), or a UserPromptSubmit hook of the writer's started (hook).
    case 'restore-unwatch':
      if (typeof msg.id === 'string') restores.disarm(msg.id);
      break;
    case 'restore-hook':
      if (typeof msg.startedAt === 'number' && Number.isFinite(msg.startedAt) && typeof msg.head === 'string') {
        postRestores(restores.promptHook(msg.startedAt, msg.head));
        settleLater();
      }
      break;
    // A resize that lands while the pty closes throws (EBADF) before the exit
    // arrives. It goes out as a 'resize' error, which leaves the run to that
    // exit, rather than as an unhandled rejection.
    // The mirror takes the pty's size, so it resizes only once the running
    // pty took it, and a mirror that can't resize goes as one that can't
    // take a write does, since its rows no longer match the pty's.
    case 'resize':
      if (proc && !exited) {
        try {
          proc.resize(msg.cols, msg.rows);
        } catch (err) {
          reportError(err, 'resize');
          break;
        }
        size = { cols: msg.cols, rows: msg.rows };
        resizeMirror(msg.cols, msg.rows);
      }
      break;
    // Answers with the mirror's visible rows once it has parsed every chunk
    // written to it so far, since a write's callback runs after the chunks
    // before it. Without a mirror it answers null, and so it does when the
    // mirror went while the read waited, with `unread` naming why: the
    // mirror dropped after a write it couldn't take, or there never was one.
    case 'screen': {
      const reply = (snapshot: ScreenSnapshot | null) => parentPort.postMessage({
        type: 'screen', requestId: msg.requestId, screen: snapshot,
        unread: snapshot ? null : mirrorDropped ? 'mirror_dropped' : 'no_mirror',
      });
      const mirror = screen;
      if (!mirror || !writeMirror('', () => reply(screen === mirror ? snapshotOf(mirror) : null))) reply(null);
      break;
    }
    // A terminal tab's close check: whether a job holds the pty now. A pty
    // that never started or already ended runs nothing.
    case 'process': {
      const foreground: PtyHostForeground = proc && !exited && !killed ? await foregroundOf(proc) : { kind: 'idle' };
      parentPort.postMessage({ type: 'process', requestId: msg.requestId, foreground });
      break;
    }
    // Stops claude: on macOS and Linux node-pty sends it SIGHUP, which Claude
    // Code answers by running its SessionEnd hooks and then exiting. The
    // onExit above then posts 'exit', and main stops this host once that
    // message arrives, so a delete knows claude itself is gone before it
    // checks the worktree again. The host doesn't exit on its own here, which
    // could cut off that last message.
    case 'kill':
      killed = true;
      try { proc?.kill(); } catch { /* already gone */ }
      break;
  }
});

export {};
