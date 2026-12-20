/*
 * The Swift helper behind "Talk to your Mac" (native/computer-helper): spawn,
 * supervise and talk to it.
 *
 * The helper speaks newline-delimited JSON over stdin/stdout: requests
 * `{id, method, params}`, responses `{id, ok, result | error, message}`, and
 * unsolicited events `{event, ...}` (ready, talk_down, talk_up, stopped,
 * escape_key). It exits when its stdin closes, so it never outlives main.
 *
 * A helper that exits on its own is started again after a backoff (1 s,
 * doubling to 30 s). Five crashes within two minutes leave it `crashed` until
 * the feature is turned off and on again. A missing binary (a build without
 * it, or a platform other than macOS) reads as `missing`.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ChildProcess } from 'child_process';
import { diagnostic } from '../shared/diagnostics';
import { ComputerError, type ComputerErrorCode, type HelperStatus } from '../shared/computer-contract';

export const HELPER_BINARY_NAME = 'CoworkComputerHelper';
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_BACKOFF_MS = 30_000;
const CRASH_WINDOW_MS = 120_000;
const MAX_CRASHES = 5;
/* A line longer than this is not a message the helper sends; it is dropped. */
const MAX_LINE_BYTES = 32 * 1024 * 1024;

/** Where the helper binary is: Contents/Resources/computer-helper in a
    packaged app, the SwiftPM build folder in a run from the repository. Null
    when there is none. */
export function helperBinaryPath(opts: {
  platform: NodeJS.Platform;
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  exists?: (file: string) => boolean;
}): string | null {
  if (opts.platform !== 'darwin') return null;
  const exists = opts.exists ?? ((file: string) => fs.existsSync(file));
  if (opts.packaged) {
    const file = path.join(opts.resourcesPath, 'computer-helper', HELPER_BINARY_NAME);
    return exists(file) ? file : null;
  }
  /* A run from the repository: `electron dist/main/main/index.js` makes
     app.getAppPath() that script's folder, not the repository, so look up
     from it for the folder holding package.json. The SwiftPM outputs come
     first: `build/computer-helper` is the packaging step's copy and goes
     stale as soon as the helper is rebuilt. */
  const root = repositoryRoot(opts.appPath, exists);
  const candidates = [
    path.join(root, 'native', 'computer-helper', '.build', 'release', HELPER_BINARY_NAME),
    path.join(root, 'native', 'computer-helper', '.build', 'debug', HELPER_BINARY_NAME),
    path.join(root, 'build', 'computer-helper', HELPER_BINARY_NAME),
  ];
  return candidates.find((file) => exists(file)) ?? null;
}

/** The nearest folder at or above `from` that holds a package.json, or `from`. */
function repositoryRoot(from: string, exists: (file: string) => boolean): string {
  let dir = path.resolve(from);
  for (;;) {
    if (exists(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(from);
    dir = parent;
  }
}

/** The backoff before the `n`th restart (n from 1). */
export function restartDelay(n: number): number {
  return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, n - 1));
}

export type HelperEvent = { event: string } & Record<string, unknown>;

export interface HelperDeps {
  binaryPath(): string | null;
  spawn(file: string, args: string[]): ChildProcess;
  /** The pids whose windows are Cowork's own: never captured, clicked or typed into. */
  ownerPids(): number[];
  shortcut(): string;
  onEvent(event: HelperEvent): void;
  onStatus(status: HelperStatus): void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => NodeJS.Timeout;
}

interface Pending {
  resolve(value: Record<string, unknown>): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class ComputerHelper {
  private child: ChildProcess | null = null;
  private status: HelperStatus = 'starting';
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private buffer = '';
  private crashes: number[] = [];
  private restartTimer: NodeJS.Timeout | null = null;
  private wanted = false;

  constructor(private readonly deps: HelperDeps) {}

  get state(): HelperStatus {
    return this.status;
  }

  private setStatus(next: HelperStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.deps.onStatus(next);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  start(): void {
    this.wanted = true;
    this.crashes = [];
    this.spawn();
  }

  private spawn(): void {
    if (!this.wanted || this.child) return;
    const file = this.deps.binaryPath();
    if (!file) {
      this.setStatus('missing');
      return;
    }
    this.setStatus('starting');
    const args = [...this.deps.ownerPids().flatMap((pid) => ['--owner-pid', String(pid)]), '--shortcut', this.deps.shortcut()];
    let child: ChildProcess;
    try {
      child = this.deps.spawn(file, args);
    } catch (error) {
      diagnostic('main.computer-helper', 'ERROR', 'computer_helper_spawn_failed', error);
      this.crashed();
      return;
    }
    this.child = child;
    this.buffer = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => this.read(chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) if (line.trim()) diagnostic('main.computer-helper', 'INFO', 'computer_helper_log', line.slice(0, 500));
    });
    child.stdin?.on('error', () => { /* the exit handler below takes over */ });
    child.on('error', (error) => diagnostic('main.computer-helper', 'WARNING', 'computer_helper_process_error', error));
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      this.failPending('the helper exited');
      if (!this.wanted) return;
      diagnostic('main.computer-helper', 'WARNING', 'computer_helper_exited', { code, signal });
      this.crashed();
    });
  }

  private crashed(): void {
    const now = this.now();
    this.crashes = [...this.crashes.filter((t) => now - t < CRASH_WINDOW_MS), now];
    if (this.crashes.length >= MAX_CRASHES) {
      this.setStatus('crashed');
      return;
    }
    this.setStatus('starting');
    const delay = restartDelay(this.crashes.length);
    this.restartTimer = (this.deps.setTimer ?? setTimeout)(() => {
      this.restartTimer = null;
      this.spawn();
    }, delay);
    this.restartTimer.unref?.();
  }

  /** Stops the helper by closing its stdin, then kills it if it lingers. */
  stop(): void {
    this.wanted = false;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    this.child = null;
    this.failPending('the helper stopped');
    if (child) {
      child.stdin?.end();
      const kill = setTimeout(() => { if (child.exitCode === null) child.kill('SIGKILL'); }, 2000);
      kill.unref?.();
    }
    this.setStatus('starting');
  }

  private failPending(message: string): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new ComputerError('helper_unavailable', message));
    }
    this.pending.clear();
  }

  private read(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE_BYTES && !this.buffer.includes('\n')) {
      this.buffer = '';
      return;
    }
    let at: number;
    while ((at = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      if (line.trim()) this.message(line);
    }
  }

  private message(line: string): void {
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      diagnostic('main.computer-helper', 'WARNING', 'computer_helper_sent_a_line_that_is_not_json');
      return;
    }
    if (typeof msg !== 'object' || msg === null) return;
    const m = msg as Record<string, unknown>;
    if (typeof m.event === 'string') {
      if (m.event === 'ready') this.setStatus('ready');
      this.deps.onEvent(m as HelperEvent);
      return;
    }
    if (typeof m.id !== 'number') return;
    const pending = this.pending.get(m.id);
    if (!pending) return;
    this.pending.delete(m.id);
    clearTimeout(pending.timer);
    if (m.ok === true) {
      pending.resolve((m.result as Record<string, unknown>) ?? {});
    } else {
      const code = typeof m.error === 'string' ? m.error : 'internal';
      const passed: ComputerErrorCode[] = ['permission_missing', 'helper_unavailable', 'timeout', 'bad_command'];
      const known = passed.find((c) => c === code) ?? 'internal';
      pending.reject(new ComputerError(known, typeof m.message === 'string' ? m.message : 'the helper refused'));
    }
  }

  /** Sends one request; resolves with its result. Rejects with helper_unavailable when there is no helper. */
  request(method: string, params: Record<string, unknown> = {}, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS): Promise<Record<string, unknown>> {
    const child = this.child;
    if (!child || !child.stdin || this.status !== 'ready') {
      return Promise.reject(new ComputerError('helper_unavailable', `the helper is ${this.status}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new ComputerError('timeout', `the helper did not answer ${method} in time`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      child.stdin!.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }
}
