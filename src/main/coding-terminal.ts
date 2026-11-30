import { diagnostic } from '../shared/diagnostics';
/*
 * The embedded Claude Code terminal: runs the user's own `claude` CLI in a
 * real PTY, keyed by task id, so a saved Claude Code task relaunches as its
 * own reconnectable session.
 *
 * A relaunch runs on the user's own sign-in and config folder. Cowork sets no
 * credential, base URL or config folder for it, accepts no trust prompt for
 * it, and writes nothing into the project or the user's Claude config. It
 * starts only when the user picks it in the task view, and it never types the
 * task's first message again. Which conversation it resumes is
 * coding-resume.ts's, and which folder it runs in is coding-workspace.ts's.
 *
 * The PTY itself lives in a separate `utilityProcess` (coding-pty-host.ts),
 * not inline here: node-pty's native spawn crashed the whole app when called
 * directly from Electron's main process. node-pty is an optional dependency,
 * so the host reports a clear error where its native build is missing.
 */
import * as path from 'path';
import { utilityProcess } from 'electron';
import type { UtilityProcess, WebContents } from 'electron';
import { IPC } from '../shared/ipc-channels';
import { sanitizedParentEnv } from './agent-env';
import { detectClaudeCode } from './coding-mode';
import {
  envKey,
  forgetSessionId,
  mindshubConfigDir,
  ownClaudeConfig,
  planRelaunch,
  readSessionIds,
  recordSessionId,
  type RelaunchPlan,
} from './coding-resume';
import { TaskFolderRefused, legacyConfigDir, removeTaskWorktree, taskFolder } from './coding-workspace';
import { coworkHome, ensureAccountDataRoot } from './cowork-home';
import { getEnvPath } from './uv-paths';

const START_TIMEOUT_MS = 15_000;
const SESSIONS_FILE = 'claude-code-sessions.json';

export interface CodingTerminalOptions {
  readonly projectPath: string;
  /* The task's project id, which names the MindsHub-backed mode's config folder. */
  readonly projectId?: string | null;
}

/* What the task view says after a relaunch starts. */
export type RelaunchNotice = 'resumed' | 'new-no-transcript' | 'new-project-folder';

export type StartResult =
  | { readonly ok: true; readonly notice?: RelaunchNotice }
  | { readonly ok: false; readonly reason: string };

interface PreparedRelaunch {
  readonly cwd: string;
  readonly plan: RelaunchPlan;
  readonly env: NodeJS.ProcessEnv;
}

const sessions = new Map<string, UtilityProcess>();

export function isCodingTerminalRunning(taskId: string): boolean {
  return sessions.has(taskId);
}

function hostScriptPath(): string {
  return path.join(__dirname, 'coding-pty-host.js');
}

/* Cowork's record of each task's session id, in the signed-in account's own
   data folder, outside every project. */
function sessionsFile(): string {
  return path.join(ensureAccountDataRoot(), SESSIONS_FILE);
}

/* A transcript saved by the MindsHub-backed mode, or by an earlier build in
   the legacy folder, names a MindsHub model, and a resume keeps the saved
   model unless --model says otherwise. `default` is the account's own default
   model. A transcript in the user's own folder keeps the user's pick. */
function launchArgs(plan: RelaunchPlan): string[] {
  if (plan.kind === 'new') return ['--session-id', plan.sessionId];
  return plan.savedIn === 'own' ? ['--resume', plan.transcript] : ['--resume', plan.transcript, '--model', 'default'];
}

function noticeFor(plan: RelaunchPlan): RelaunchNotice {
  if (plan.kind === 'resume') return 'resumed';
  return plan.reason === 'project-folder' ? 'new-project-folder' : 'new-no-transcript';
}

function prepareRelaunch(taskId: string, opts: CodingTerminalOptions): PreparedRelaunch {
  const folder = taskFolder(opts.projectPath, taskId);
  const env = sanitizedParentEnv(process.env, { forClaudeCode: true });
  const own = ownClaudeConfig(env, folder.projectPath);
  const configKey = envKey(env, 'CLAUDE_CONFIG_DIR');
  if (own.dropEnv && configKey) delete env[configKey];

  const cwd = folder.kind === 'worktree' ? folder.path : folder.projectPath;
  const file = sessionsFile();
  const plan = planRelaunch({
    cwd,
    inWorktree: folder.kind === 'worktree',
    folders: {
      legacy: legacyConfigDir(folder.projectPath),
      mindshub: mindshubConfigDir(coworkHome(), opts.projectId),
      own: own.dir,
    },
    recordedSessionId: readSessionIds(file)[taskId] ?? null,
  });
  /* Recorded before the spawn, so the next relaunch finds this session even
     when this one ends before Claude Code writes its first line. */
  recordSessionId(file, taskId, plan.sessionId);
  return {
    cwd,
    plan,
    env: { ...env, PATH: getEnvPath(), TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  };
}

/* Relaunches a saved task's `claude`, or reconnects when it already runs: the
   user left the task view and came back, and the session keeps running. */
export async function startCodingTerminal(
  taskId: string,
  opts: CodingTerminalOptions,
  cols: number,
  rows: number,
  sender: WebContents,
): Promise<StartResult> {
  if (sessions.has(taskId)) return { ok: true };

  const detection = await detectClaudeCode();
  if (!detection.installed || !detection.path) {
    return { ok: false, reason: 'Claude Code CLI not found on PATH.' };
  }

  let launch: PreparedRelaunch;
  try {
    launch = prepareRelaunch(taskId, opts);
  } catch (err: any) {
    if (err instanceof TaskFolderRefused) return { ok: false, reason: err.message };
    diagnostic('main.coding-terminal', 'ERROR', 'coding_terminal_relaunch_not_prepared', '[coding-terminal] could not prepare the relaunch', err?.message || err);
    return { ok: false, reason: `Couldn't prepare the relaunch: ${err?.message || err}` };
  }

  const child = utilityProcess.fork(hostScriptPath(), [], { stdio: 'ignore' });
  const notice = noticeFor(launch.plan);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: StartResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };
    const timeout = setTimeout(() => {
      finish({ ok: false, reason: 'Timed out starting the coding terminal.' });
    }, START_TIMEOUT_MS);

    child.on('message', (msg: any) => {
      switch (msg?.type) {
        case 'started':
          sessions.set(taskId, child);
          finish({ ok: true, notice });
          break;
        case 'data':
          sender.send(IPC.CODING_TERMINAL_DATA, taskId, msg.data);
          break;
        case 'exit':
          sessions.delete(taskId);
          sender.send(IPC.CODING_TERMINAL_EXIT, taskId, msg.exitCode);
          break;
        case 'error':
          diagnostic('main.coding-terminal', 'ERROR', 'coding_terminal_host_process_error', '[coding-terminal] host process error', msg.where, msg.reason, msg.stack);
          finish({ ok: false, reason: msg.reason });
          break;
      }
    });
    child.on('exit', () => {
      sessions.delete(taskId);
      finish({ ok: false, reason: 'Coding terminal process exited unexpectedly.' });
    });

    child.postMessage({
      type: 'start',
      claudePath: detection.path,
      args: launchArgs(launch.plan),
      cwd: launch.cwd,
      cols,
      rows,
      env: launch.env,
    });
  });
}

export function writeToCodingTerminal(taskId: string, data: string): void {
  sessions.get(taskId)?.postMessage({ type: 'write', data });
}

export function resizeCodingTerminal(taskId: string, cols: number, rows: number): void {
  sessions.get(taskId)?.postMessage({ type: 'resize', cols, rows });
}

export function killCodingTerminal(taskId: string): void {
  const child = sessions.get(taskId);
  if (!child) return;
  sessions.delete(taskId);
  try {
    child.postMessage({ type: 'kill' });
    child.kill();
  } catch { /* already gone */ }
}

export function killAllCodingTerminals(): void {
  for (const taskId of Array.from(sessions.keys())) killCodingTerminal(taskId);
}

/* Called once a Claude Code task's conversation is deleted: stops its process,
   removes its worktree and branch, and forgets its session id. */
export async function removeCodingTask(taskId: string, projectPath: string): Promise<void> {
  killCodingTerminal(taskId);
  try {
    await removeTaskWorktree(projectPath, taskId);
  } finally {
    forgetSessionId(sessionsFile(), taskId);
  }
}
