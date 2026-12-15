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
// agent's start asks for the screen mirror (factory/pty-host-screen.ts).
import { execFile } from 'child_process';
import { basename } from 'path';

import type { PtyHostForeground } from '../shared/user-terminal';
import type { PtyHostRequest } from './factory/launcher';
import { createPtyHostScreen, type PtyHostWrite } from './factory/pty-host-screen';
import { receiptWhenDrained } from './factory/pty-write-drain';

type ParentPort = {
  on(event: 'message', listener: (e: { data: PtyHostRequest | undefined }) => void): void;
  postMessage(message: unknown): void;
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
// Set by a 'kill'. A kill that lands while 'start' still loads node-pty
// means no claude is spawned at all.
let killed = false;
let exited = false;

function reportError(err: unknown, where: string) {
  const e = err as { readonly message?: string; readonly stack?: string } | null | undefined;
  parentPort.postMessage({
    type: 'error',
    reason: e?.message || String(err),
    where,
    stack: e?.stack || null,
  });
}

// Diagnostic-only: a mistyped `msg.args`/`msg.env` entry could throw
// asynchronously (outside the per-message try/catch below) — surface it
// instead of silently dying with no signal to the main process.
process.on('uncaughtException', (err) => reportError(err, 'uncaughtException'));
process.on('unhandledRejection', (err) => reportError(err, 'unhandledRejection'));

/* The one write to the pty, which the screen calls in the order its rule
   keeps (pty-host-screen.ts): the user's keys as they come, and Cowork's
   write only while the pty runs, its receipt hasn't expired and the screen
   `allowed` it, with the drained receipt once node-pty's queue is empty
   (pty-write-drain.ts). Answers whether the data went to the pty, or may
   have. */
function writePty(write: PtyHostWrite, allowed: boolean): boolean {
  if (write.kind === 'user') {
    try {
      proc?.write(write.data);
    } catch (err) {
      reportError(err, 'write');
    }
    return true;
  }
  let writtenAt: string | false | null = false;
  if (allowed && proc && !exited && !killed && Date.now() < write.expiresAt) {
    try {
      proc.write(write.data);
      writtenAt = new Date().toISOString();
    } catch {
      /* A failed write can have reached the PTY. */
      writtenAt = null;
    }
  }
  receiptWhenDrained(proc, writtenAt, write.expiresAt, (at) => parentPort.postMessage({ type: 'write-receipt', receiptId: write.receiptId, writtenAt: at }));
  return writtenAt !== false;
}

// The tray send's screen mirror, restore watch and the order of the writes
// around Cowork's Enter, one call per message type.
const screen = createPtyHostScreen({ post: (message) => parentPort.postMessage(message), reportError, write: writePty });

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
        await screen.start(msg.screen, msg.cols, msg.rows);
        if (killed) return;
        proc = pty.spawn(msg.cliPath, [...msg.args], {
          name: 'xterm-256color',
          cols: msg.cols,
          rows: msg.rows,
          cwd: msg.cwd,
          env: msg.env,
        });
        size = { cols: msg.cols, rows: msg.rows };
        proc.onData((data) => {
          parentPort.postMessage(size ? { type: 'data', data, cols: size.cols, rows: size.rows } : { type: 'data', data });
          screen.output(data);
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
    case 'write':
      screen.write(msg);
      break;
    // Desktop main's word on the restore watch: a send left the open states
    // (unwatch), or a UserPromptSubmit hook of the writer's started (hook).
    case 'restore-unwatch':
      screen.unwatch(msg.id);
      break;
    case 'restore-hook':
      screen.promptHook(msg.startedAt, msg.head);
      break;
    // A resize that lands while the pty closes throws (EBADF) before the exit
    // arrives. It goes out as a 'resize' error, which leaves the run to that
    // exit, rather than as an unhandled rejection.
    // The mirror takes the pty's size, so it resizes only once the running
    // pty took it.
    case 'resize':
      if (proc && !exited) {
        try {
          proc.resize(msg.cols, msg.rows);
        } catch (err) {
          reportError(err, 'resize');
          break;
        }
        size = { cols: msg.cols, rows: msg.rows };
        screen.resize(msg.cols, msg.rows);
      }
      break;
    // Answers with the mirror's visible rows, or null with why.
    case 'screen':
      screen.read(msg.requestId);
      break;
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
