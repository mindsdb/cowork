/*
 * The Claude Code launcher (launcher.ts) built from desktop main's real parts,
 * and the window's IPC to it. app.ts registers the IPC in setupIPC, registers
 * the running agents' tokens again from the server-started hook, and stops the
 * agents when the main window closes. The agent-list poll (agent-list.ts)
 * follows the launcher's running `claude` processes and answers the agent
 * stops' Claude Code reads.
 *
 * Every call answers only the main window's top-level frame. The sidecar is
 * asked only while it is `protected` and its child runs, so a go check never
 * reaches a server this app didn't start.
 *
 * Once the tokens are registered again, the restore (restore.ts) brings back
 * the store's hosted agents a quit, a crash or a sign-out stopped, and saves
 * the restore card after an unexpected close.
 */

import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import { constants as fsConstants, mkdirSync, readFileSync, realpath, renameSync, unlinkSync, writeFileSync } from 'fs';
import { open, realpath as nativeRealpath, rm, stat, type FileHandle } from 'fs/promises';
import { homedir } from 'os';
import * as path from 'path';
import {
  WORK_ITEM_ID_PATTERN, WORKTREE_INVALID_REQUEST, WORKTREE_UNREACHABLE, validPartLabel, writesCode, type WorktreeOpening, type WorktreeTarget,
} from '../../shared/factory-worktree';
import { app, ipcMain, utilityProcess, type BrowserWindow } from 'electron';

import { diagnostic } from '../../shared/diagnostics';
import {
  ASK_ID_MAX_CHARS, CLAUDE_TRUST_ANSWERS_MAX, CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS, CODEX_CONVERSATION_ID_PATTERN, COWORK_TOOLS, EXTRA_FOLDER_MAX_CHARS, EXTRA_FOLDERS_MAX, FLOW_AGENTS, HOSTED_HARNESSES, isOneOf, isServiceHarness, LAUNCH_FAILED_REASONS,
  parsePlanRestart, PERMISSION_MODE_FLAGS, SESSION_ID_PATTERN, type HostedHarness, type KeptOnQuit, type RestorableTab, type SendRecordState,
} from '../../shared/factory-contract';
import type { BranchCheckAnswer } from '../../shared/factory-branch';
import type { ChatDraftRead } from '../../shared/factory-chat-drafts';
import type { NotificationSession } from '../../shared/factory-notifications';
import {
  CODEX_CHECKOUTS_MAX, hostedAgentsRun, isCheckoutPath, parseCoordinatorBringLog, START_AGAIN_INTENTS, type CodexCheckout, type EndAgentResult,
  type ClaudeTrustReading, type ExtraFolderCheck, type LaunchOptions, type LaunchResult, type LibraryFolderConfigRefusal, type PicksRestartOutcome, type PicksRestartRequest, type PlanRestartOutcome, type PlanRestartRequest, type QuitAskAgent,
  type QuitAskAgents, type RestoreCard, type RestoreStopNotice,
  type ResumeResult, type StartAgainRow, type StoppedLaunch,
} from '../../shared/factory-launch';
import { QUEUED_START_MARKER, type CancelQueuedStartResult, type QueuedStartChange, type ReadyQueuedStart } from '../../shared/factory-queued-start';
import { readSendQueueAction, readSendTypeRequest, type SendQueueSnapshot } from '../../shared/factory-send-queue';
import type { TrayReopenCheckOutcome } from '../../shared/factory-tray';
import { LAUNCH_CHECK_CODES, type LaunchCheckContext } from '../../shared/factory-launch-checks';
import type { PermissionReading, PermissionReadRequest } from '../../shared/factory-permission';
import { IPC } from '../../shared/ipc-channels';
import type { PtyHostForeground } from '../../shared/user-terminal';
import { sanitizedParentEnv } from '../agent-env';
import { appSecretGeneration, appSecretHeader, serverTrust } from '../app-secret';
import { anthropicTerminalClient, applyMindsHubEnvironment, MindsHubLaunchError } from '../coding-anthropic';
import { claudeLoginPinned } from '../coding-managed-login';
import { getAccessToken } from '../token-store';
import { desktopIdentityFromToken } from '../jwt';
import { factoryInferenceIdentityReady } from '../minds-credential';
import {
  hostedClaudeConfigDir, hostedClaudeSetupUnfinished, importHostedClaudeTranscript, managedSettingsDir, mindshubConfigDir, prepareMindsHubConfig,
} from '../coding-resume';
import { accountDataRoot } from '../cowork-home';
import { authHeader } from '../server-auth';
import {
  descendantsStopped, endProcesses, isAlive, processIdentity, processStartedAt, processTree, signalGroup, signalWriterTree, writerGroupStopped,
} from '../server-os';
import { createAgentProcesses, type AgentProcesses } from './agent-processes';
import {
  activeAccountDataRoot, canEditFactoryStore, factoryEditScope, getServerOrigin, isServerRunning, runningFactoryStore, runningServerPort,
  type FactoryEditScope,
} from '../server-process';
import { createFactoryBranch, parseBranchTarget } from './branch';
import { ChatDraftStore, dropStoreChatDrafts } from './chat-drafts';
import { readCodexCheckoutTrust, readCodexLaunchConfig } from './codex-config';
import { writeCodexRules } from './codex-rules';
import { readCodexHookTrust } from './codex-hook-trust';
import { GIT_TIMEOUT_MS, includedByCheckout, readGitBlob } from './git-read';
import { PACKAGED_HOOK_SWITCH } from '../../shared/factory-launch-checks';
import { reinstallHookShim } from './hook-relay';
import { factoryRunEnabled } from './run-mode';
import { installCodexShellHelper, installOtelHeadersHelper, installSendGateHelper } from './hook-shim';
import { projectLaunchChecks, runLaunchPreflight, type LaunchPreflight, type LaunchPreflightDeps, type ShellRead } from './launch-checks';
import { readScreenSnapshot, type ScreenRead } from './claude-screen';
import { RESTORE_REPORT_KINDS, type RestoreReportKind } from './restore-watch';
import { dismissRestoreCard, previousUnexpectedClose, readRestoreCard, saveRestoreCard } from './close-marker';
import {
  createLaunchClient, createQueuedStartClient, reportMissingTranscript, sidecarTakesConfigDir, type LaunchClient, type RestorableTabsResult,
  type SidecarTarget,
} from './launch-client';
import { buildTabEnv } from './launch-env';
import { createFactoryLauncher, TYPING_CLOCK, type FactoryLauncher, type LauncherEvent, type LaunchRecovery, type PtyHost, type PtyHostMessage, type PtyHostRequest, type PtyStartRequest } from './launcher';
import { readFactoryMemory } from './memory-reading';
import { readClaudeEditorMode } from './editor-mode';
import { claudeConfigLocations, factoryPluginDisabled, readClaudePermissionKeys } from './permission-keys';
import { parsePermissionReadRequest, readAskClaudeKeys, readPermissionReading } from './permission-reading';
import { terminalInputCounter } from './redirects';
import { listenToClaudeHooks } from './hook-taps';
import { runClaudeAgents, wireAgentList, type AgentList } from './agent-list';
import { createAgentResume } from './agent-resume';
import { createPicksRestart, type PicksRestartService } from './picks-restart';
import { createPlanRestart, HELD_GO_HOOK_WAIT_MS, type PlanRestartService } from './plan-restart';
import { deliverNonterminalResume, launchNoteContinuation } from './resume-delivery';
import { isCoordinatorReplacement, isResumeEdits, type ContinueResult, type ResumePreview } from '../../shared/factory-resume';
import { validStopSessionId, type AgentStops, type ClaudeAgentRead, type StopConnection } from './agent-stop';
import { fromMainWindowTopFrame } from './sender-frame';
import { createFactoryRestore, stopPreviousAgent, type FactoryRestore } from './restore';
import { coworkMcpPath, mintCapabilityTokens, rewriteSessionFolder, settingsPredateStart, writeSessionFolder } from './session-files';
import { checkExtraFolders, folderReachesAgentConfig, type AgentConfigReach } from './session-settings';
import { hostedTelemetryEnvironment, readTelemetryChoice, TELEMETRY_WHEN_UNREADABLE } from './telemetry-choice';
import { lastPermissionMode, missingClaudeTranscript, missingCodexRollout } from './transcript-mode';
import { factoryAgentEnv, readLoginShellEnv } from './login-shell-env';
import type { TerminalWriteReceipt } from './terminal-typing';
import {
  createTrayTyping, createTypingTurns, isRecord, readTrayReopenSendRequest, readTrayTransferRequest, readTrayRetryRequest, readTraySendRequest,
  type TrayRetrier, type TraySender, type TrayTyping,
} from './tray-send';
import { createTrayReopen, readTrayReopenCheckRequest, readTrayReopenRequest, type TrayReopenCalls } from './tray-reopen';
import { createQueuedStarter, queuedLaunchOptions, type QueuedStarter } from './queued-start';
import { createSendQueue, createSendQueueSidecar, newReleaseAttemptId, newSendRecordId, type SendQueue, type SendQueueClock } from './send-queue';
import { factoryQuitting, postToSidecar, prepareFactoryWorktrees, releaseFactoryWorktrees, restoreFactoryWorktrees } from './worktrees';
import { diskTrustWrites, readClaudeTrustFolders, recordClaudeTrust, type GitRoots } from './claude-trust';
import { createSideloadDelivery, runClaude, trackedSkillFolders } from './worktree-sideload';

/* The sidecar this app started and handed its app secret, or null. */
export function launchSidecarTarget(): SidecarTarget | null {
  const generation = appSecretGeneration();
  const scope = factoryEditScope();
  if (!scope || !canEditFactoryStore(scope) || serverTrust() !== 'protected' || !isServerRunning() || generation === null) return null;
  return { origin: getServerOrigin(), headers: { ...authHeader(), ...appSecretHeader() }, generation };
}

/* The sidecar this app started and handed its app secret, while it serves
   the store a launcher scope (factoryLauncherScope) names, whatever the
   account record names now, or null. A drain at a sign-out or a switch runs
   after the record names the next account, and reaches the store its items
   belong to through it. */
export function storeSidecarTarget(scope: string | null): SidecarTarget | null {
  const generation = appSecretGeneration();
  const running = runningFactoryStore();
  if (scope === null || !running || serverTrust() !== 'protected' || generation === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(scope);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed[0] !== running.owner || parsed[2] !== running.storeRoot) return null;
  return { origin: getServerOrigin(), headers: { ...authHeader(), ...appSecretHeader() }, generation };
}

/* The main checkout's root when `workingFolder` is a linked worktree, else
   null. Claude Code reads a worktree's local settings from the main
   checkout's .claude folder. It reads what gitRoots reads, so the settings
   reads and folder trust take one answer from git. */
export async function mainCheckoutRoot(workingFolder: string, env: Readonly<Record<string, string>>): Promise<string | null> {
  const roots = await gitRoots(workingFolder, env);
  if (roots?.kind !== 'repository' || path.basename(roots.commonDir) !== '.git') return null;
  const root = path.dirname(roots.commonDir);
  return path.resolve(root) === path.resolve(workingFolder) ? null : root;
}

/* The variables that point git at another git folder, work tree, index or
   object store than the folder's own repository's, which a login shell can
   export. */
const GIT_REDIRECTS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
] as const;

/* `env` for a git read of a folder's own repository: each of GIT_REDIRECTS
   left out, so an exported GIT_DIR can't answer for every folder, and git's
   messages in English (LC_ALL=C, with LANGUAGE empty), since gitRoots tells
   a folder outside any repository by git's message. */
export function gitReadEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const read: Record<string, string> = { ...env, LC_ALL: 'C', LANGUAGE: '' };
  for (const name of GIT_REDIRECTS) delete read[name];
  return read;
}

/* The longest `gitdir` file of a linked worktree's record read. */
const GITDIR_FILE_MAX_BYTES = 64 * 1024;

/* The `.git` file git's record of a linked worktree names: the path in
   `<gitDir>/gitdir`, resolved against gitDir as git resolves a relative one.
   null when that isn't a regular file of at most GITDIR_FILE_MAX_BYTES that
   names a path, or couldn't be read. */
async function worktreeBackLink(gitDir: string): Promise<string | null> {
  let handle: FileHandle | null = null;
  try {
    handle = await open(path.join(gitDir, 'gitdir'), fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOCTTY);
    if (!(await handle.stat()).isFile()) return null;
    const bytes = Buffer.alloc(GITDIR_FILE_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const named = bytes.subarray(0, bytesRead).toString('utf8').trimEnd();
    if (bytesRead > GITDIR_FILE_MAX_BYTES || named === '' || named.includes('\0')) return null;
    return path.resolve(gitDir, named);
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/* What git says of `folder` for Claude Code folder trust (claude-trust.ts):
   its checkout's root, the repository's shared git folder and the checkout's
   own, with the `.git` file a linked worktree's record names, or that it is
   in no repository. null when git couldn't say, as when it is missing, timed
   out or refused the folder for another reason, such as an owner it
   distrusts. git runs with gitReadEnv(env). */
export async function gitRoots(folder: string, env: Readonly<Record<string, string>>): Promise<GitRoots | null> {
  const answer = await new Promise<string[] | 'not_repository' | null>((resolve) => {
    execFile(
      'git',
      ['-C', folder, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--absolute-git-dir'],
      { env: gitReadEnv(env), timeout: GIT_TIMEOUT_MS },
      (error, stdout, stderr) => {
        if (!error) return resolve(String(stdout).split('\n'));
        const notRepository = error.code === 128 && /not a git repository/i.test(String(stderr));
        resolve(notRepository ? 'not_repository' : null);
      },
    );
  });
  if (answer === null) return null;
  if (answer === 'not_repository') return { kind: 'not_repository' };
  const [topLevel, commonDir, gitDir] = answer;
  if (!topLevel || !commonDir || !gitDir || !path.isAbsolute(topLevel) || !path.isAbsolute(commonDir) || !path.isAbsolute(gitDir)) return null;
  const backLink = gitDir === commonDir ? null : await worktreeBackLink(gitDir);
  return { kind: 'repository', topLevel, commonDir, gitDir, backLink };
}

/* The next-agent ask's read of the user's own permission setting, from the
   settings files and the tab environment a launch reads
   (permission-reading.ts), or null where hosted agents don't run. The answer
   holds only the line's reading, never the user's rules. */
export async function readAskPermission(request: PermissionReadRequest): Promise<PermissionReading | null> {
  if (!hostedAgentsRun(process.platform, process.arch)) return null;
  const sources = await askPermissionSources(request.launchMode === 'mindshub');
  return sources ? readPermissionReading(request, sources) : null;
}

async function askPermissionSources(hosted: boolean) {
  let env = buildTabEnv(await readLoginShellEnv()).env;
  if (hosted) {
    const home = activeAccountDataRoot();
    try {
      const dir = home && hostedClaudeConfigDir(home);
      if (!dir) return null;
      env = { ...env, CLAUDE_CONFIG_DIR: dir };
    } catch {
      return null;
    }
  }
  return { env, homeDir: homedir(), managedDir: managedSettingsDir(), mainCheckoutRoot, readGitBlob };
}

/* The answer a pty host gives a terminal tab's close check. */
function readForeground(raw: unknown): PtyHostForeground | null {
  if (!record(raw)) return null;
  if (raw.kind === 'idle') return { kind: 'idle' };
  if (raw.kind === 'unknown') return { kind: 'unknown' };
  if (raw.kind === 'program' && typeof raw.name === 'string' && raw.name !== '') return { kind: 'program', name: raw.name };
  if (raw.kind === 'leader' && typeof raw.name === 'string' && raw.name !== '' && typeof raw.command === 'string') {
    return { kind: 'leader', name: raw.name, command: raw.command };
  }
  return null;
}

/* A message from the pty host, read field by field. */
export function readPtyHostMessage(raw: unknown): PtyHostMessage | null {
  if (!record(raw)) return null;
  const message = raw;
  switch (message.type) {
    case 'started':
      return typeof message.pid === 'number' ? { type: 'started', pid: message.pid } : null;
    case 'data': {
      if (typeof message.data !== 'string') return null;
      const { cols, rows } = message;
      const sized = typeof cols === 'number' && typeof rows === 'number' && Number.isSafeInteger(cols) && Number.isSafeInteger(rows)
        && cols >= 1 && rows >= 1 && cols <= 1000 && rows <= 1000;
      return sized ? { type: 'data', data: message.data, size: { cols, rows } } : { type: 'data', data: message.data };
    }
    case 'exit': {
      if (typeof message.exitCode !== 'number') return null;
      const { signal } = message;
      return typeof signal === 'number' && Number.isSafeInteger(signal) && signal > 0
        ? { type: 'exit', exitCode: message.exitCode, signal }
        : { type: 'exit', exitCode: message.exitCode };
    }
    case 'error':
      return {
        type: 'error',
        reason: typeof message.reason === 'string' ? message.reason : 'unknown',
        where: typeof message.where === 'string' ? message.where : 'unknown',
      };
    case 'write-receipt': {
      if (typeof message.receiptId !== 'string' || !('writtenAt' in message)) return null;
      const writtenAt = typeof message.writtenAt === 'string' ? message.writtenAt : message.writtenAt === false ? false : null;
      return { type: 'write-receipt', receiptId: message.receiptId, writtenAt };
    }
    case 'process': {
      const foreground = readForeground(message.foreground);
      return typeof message.requestId === 'string' && foreground ? { type: 'process', requestId: message.requestId, foreground } : null;
    }
    /* A screen read's answer. A screen that isn't well formed reads as null
       with no mirror, the answer the host gives without one. */
    case 'screen': {
      if (typeof message.requestId !== 'string' || !('screen' in message)) return null;
      const screen = readScreenSnapshot(message.screen);
      const unread = screen ? null : message.unread === 'mirror_dropped' ? 'mirror_dropped' : 'no_mirror';
      return { type: 'screen', requestId: message.requestId, screen, unread };
    }
    case 'restored':
      return typeof message.id === 'string' && typeof message.at === 'number' && Number.isFinite(message.at)
        && (RESTORE_REPORT_KINDS as readonly unknown[]).includes(message.kind)
        ? { type: 'restored', id: message.id, kind: message.kind as RestoreReportKind, at: message.at }
        : null;
    default:
      return null;
  }
}

/* tsc builds this file to dist/main/main/factory/, one folder below
   coding-pty-host.js. */
export function ptyHostScript(): string {
  return path.join(__dirname, '..', 'coding-pty-host.js');
}

/* How long a write waits for its receipt, and a screen read for its answer. */
const WRITE_RECEIPT_TIMEOUT_MS = 10_000;
const SCREEN_READ_TIMEOUT_MS = 2_000;

/* One pty host process (coding-pty-host.ts), with the calls an agent's host
   and a terminal tab's host both make. Each listener call returns the call
   that removes the listener. */
export interface PtyChild {
  /* False when the host process is gone; onGone reports it. */
  send(message: PtyHostRequest): boolean;
  /* Starts the program with no screen mirror: only an agent's host asks for
     one (forkFactoryPtyHost). */
  start(request: PtyStartRequest): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  /* The host's 'kill' hangs the pty's program up and leaves the host
     running, so it can still post the program's exit. */
  hangUp(): void;
  /* Hangs the pty's program up, then ends the host process. */
  stop(): void;
  onMessage(listener: (message: PtyHostMessage) => void): () => void;
  /* The host process ended, with or without an exit message before. */
  onGone(listener: () => void): () => void;
}

/* Forks a pty host with Cowork's variables kept out of its environment. */
export function forkPtyChild(): PtyChild {
  const child = utilityProcess.fork(ptyHostScript(), [], {
    stdio: 'ignore',
    env: sanitizedParentEnv(process.env, { forClaudeCode: true }),
  });
  const send = (message: PtyHostRequest) => {
    try {
      child.postMessage(message);
      return true;
    } catch {
      /* The host process is gone; onGone reports it. */
      return false;
    }
  };
  return {
    send,
    start: (request) => { send({ type: 'start', ...request, args: [...request.args] }); },
    write: (data) => { send({ type: 'write', data }); },
    resize: (cols, rows) => { send({ type: 'resize', cols, rows }); },
    hangUp: () => { send({ type: 'kill' }); },
    stop: () => {
      send({ type: 'kill' });
      try {
        /* A host that hasn't spawned yet has no pid and ignores kill(), so it
           ends as soon as it spawns. */
        if (child.pid === undefined) child.once('spawn', () => child.kill());
        else child.kill();
      } catch {
        /* Already gone. */
      }
    },
    onMessage: (listener) => {
      const received = (raw: unknown) => {
        const message = readPtyHostMessage(raw);
        if (message) listener(message);
      };
      child.on('message', received);
      return () => { child.removeListener('message', received); };
    },
    onGone: (listener) => {
      const gone = () => listener();
      child.once('exit', gone);
      return () => { child.removeListener('exit', gone); };
    },
  };
}

/* One question to the pty host and its answer, matched by a new id. `read`
   gives the answer from a host message, or undefined for a message that isn't
   the answer to `id`. The host's exit gives `gone`, the timeout `timedOut`,
   and a question that couldn't be posted gives `unsent`. Every listener goes
   once the question settles. */
interface HostQuestion<T> {
  readonly message: (id: string) => PtyHostRequest;
  readonly read: (message: PtyHostMessage, id: string) => T | undefined;
  readonly timeoutMs: number;
  readonly gone: T;
  readonly timedOut: T;
  readonly unsent: T;
}

function askPtyHost<T>(pty: PtyChild, question: HostQuestion<T>): Promise<T> {
  return new Promise<T>((resolve) => {
    const id = randomUUID();
    const timer = setTimeout(() => finish(question.timedOut), question.timeoutMs);
    timer.unref();
    const stopAnswers = pty.onMessage((message) => {
      const result = question.read(message, id);
      if (result !== undefined) finish(result);
    });
    const stopGone = pty.onGone(() => finish(question.gone));
    function finish(result: T) {
      clearTimeout(timer);
      stopAnswers();
      stopGone();
      resolve(result);
    }
    if (!pty.send(question.message(id))) finish(question.unsent);
  });
}

/* The same pty host Code mode's Terminal runs, one per agent. Each start asks
   it to mirror the screen for the tray send's screen check, naming the
   harness whose reader checks Cowork's Enter; a terminal tab's start
   (forkPtyChild) never does. */
export function forkFactoryPtyHost(): PtyHost {
  const pty = forkPtyChild();
  return {
    start: (request) => { pty.send({ type: 'start', ...request, args: [...request.args], screen: request.harness }); },
    write: pty.write,
    /* The host writes only while its process runs and the receipt hasn't
       expired, and answers when it wrote, false, or null for a write that
       threw and may have reached the pty. It refuses Cowork's Enter while
       its mirror shows a dialog, and from the Enter's own `enterBy` on. */
    writeWithReceipt: (data, restore, enterBy) => askPtyHost<TerminalWriteReceipt>(pty, {
      message: (receiptId) => ({
        type: 'write', data, receiptId, expiresAt: enterBy ?? Date.now() + WRITE_RECEIPT_TIMEOUT_MS, ...(restore && { restore }),
        ...(enterBy !== undefined && { enter: true as const }),
      }),
      read: (message, receiptId) => {
        if (message.type !== 'write-receipt' || message.receiptId !== receiptId) return undefined;
        if (typeof message.writtenAt === 'string' && Number.isFinite(Date.parse(message.writtenAt))) return { writtenAt: message.writtenAt };
        return message.writtenAt === false ? false : 'unknown';
      },
      timeoutMs: WRITE_RECEIPT_TIMEOUT_MS,
      gone: 'unknown',
      timedOut: 'unknown',
      unsent: false,
    }),
    /* The host answers with the mirror's rows once it has parsed every chunk
       it got so far and no frame is open, or null with why. No answer within
       SCREEN_READ_TIMEOUT_MS reads as a timeout, a host that is gone or
       took no question as gone, and an answer it can't read as no mirror;
       each holds the send. */
    readScreen: () => askPtyHost<ScreenRead>(pty, {
      message: (requestId) => ({ type: 'screen', requestId }),
      read: (message, requestId) => {
        if (message.type !== 'screen' || message.requestId !== requestId) return undefined;
        return message.screen ? { kind: 'read', screen: message.screen } : { kind: 'unread', reason: message.unread ?? 'no_mirror' };
      },
      timeoutMs: SCREEN_READ_TIMEOUT_MS,
      gone: { kind: 'unread', reason: 'host_gone' },
      timedOut: { kind: 'unread', reason: 'timeout' },
      unsent: { kind: 'unread', reason: 'host_gone' },
    }),
    updateRestoreWatch: (update) => {
      pty.send(update.kind === 'unwatch'
        ? { type: 'restore-unwatch', id: update.id }
        : { type: 'restore-hook', startedAt: update.startedAt, head: update.head });
    },
    resize: pty.resize,
    hangUp: pty.hangUp,
    stop: pty.stop,
    onMessage: pty.onMessage,
    onGone: pty.onGone,
  };
}

async function checkFactoryPlugin(context: LaunchCheckContext): Promise<boolean> {
  const sources = await askPermissionSources(context.launchMode === 'mindshub');
  if (!sources) return false;
  const [checkout] = expandCheckouts(context.checkouts ?? [], homedir());
  const { keys } = await readAskClaudeKeys({ workingFolder: checkout?.path ?? null, baseRef: checkout?.baseRef ?? null }, sources);
  return factoryPluginDisabled(keys.settings);
}

function preflight(
  repairMcpShim: NonNullable<LaunchPreflightDeps['repairMcpShim']>, sideload: LaunchPreflightDeps['sideload'], harness: HostedHarness = 'claude_code',
  context?: LaunchCheckContext, shellRead?: ShellRead,
): Promise<LaunchPreflight> {
  const accountHome = activeAccountDataRoot();
  if (!accountHome) return Promise.resolve({ checks: [{ code: 'sidecar_waiting', level: 'wait' }], harnessVersion: null, launch: null });
  return runLaunchPreflight({
    coworkHome: accountHome, repairMcpShim, sideload, pluginDisabled: checkFactoryPlugin,
    sidecarHealthy: () => launchSidecarTarget() !== null,
    reinstallHookShim: (home) => {
      if (app.isPackaged && !factoryRunEnabled()) return;
      reinstallHookShim(home, app.isPackaged ? PACKAGED_HOOK_SWITCH : undefined);
    },
  }, harness, context, shellRead);
}

/* The launcher's events, sent to the main window while its document belongs
   to the current store. */
export function emitTo(mainWindow: () => BrowserWindow | null): (event: LauncherEvent) => void {
  return (event) => {
    const window = mainWindow();
    if (!window || window.isDestroyed() || !documentCanAccess(window)) return;
    try {
      if (event.type === 'opened') window.webContents.send(IPC.FACTORY_AGENT_OPENED, event.agent);
      else if (event.type === 'status') window.webContents.send(IPC.FACTORY_AGENT_STATUS_CHANGED, event.sessionId);
      else if (event.type === 'relaunched') window.webContents.send(IPC.FACTORY_AGENT_RELAUNCHED, event.sessionId);
      else if (event.type === 'data') window.webContents.send(IPC.FACTORY_TERMINAL_DATA, event.sessionId, event.chunk);
      else if (event.type === 'extra_folder_unavailable') window.webContents.send(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE, event.notice);
      else window.webContents.send(IPC.FACTORY_TERMINAL_EXIT, event.sessionId, event.exitCode, event.resumable);
    } catch (error) {
      diagnostic('main.factory.launch', 'WARNING', 'factory_launch_emit_failed', 'Could not send a hosted agent event to the window', error);
    }
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The longest project id the window's checks may name. */
const PROJECT_ID_MAX_CHARS = 255;

function validProjectId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= PROJECT_ID_MAX_CHARS;
}

/* An ask id the sidecar takes: a non-empty string within ASK_ID_MAX_CHARS. */
function isAskId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= ASK_ID_MAX_CHARS;
}

/* End agent's ask ids: null, or a list of ask ids. */
function isEndAskIds(value: unknown): value is readonly string[] | null {
  return value === null || (Array.isArray(value) && value.every(isAskId));
}

/* A writer's Start target from the window, or null when it is malformed. */
export function parseWorktreeTarget(value: unknown): WorktreeTarget | null {
  if (!record(value) || typeof value.workItemId !== 'string' || !WORK_ITEM_ID_PATTERN.test(value.workItemId)
    || typeof value.flowAgent !== 'string' || !writesCode(value.flowAgent)
    || (value.expectedHolder !== null && !validStopSessionId(value.expectedHolder))
    || (value.partLabel !== undefined && !validPartLabel(value.partLabel))
    || (value.takeBackground !== undefined && value.takeBackground !== true)) return null;
  return { workItemId: value.workItemId, flowAgent: value.flowAgent, expectedHolder: value.expectedHolder,
    ...(value.partLabel !== undefined && { partLabel: value.partLabel }), ...(value.takeBackground === true && { takeBackground: true }) };
}

/* A writer's opening from the window, or null when it is malformed. */
export function parseWorktreeOpening(value: unknown): WorktreeOpening | null {
  if (!record(value) || !isAskId(value.ask_id) || !positive(value.opened_seq)
    || typeof value.work_item_id !== 'string' || !WORK_ITEM_ID_PATTERN.test(value.work_item_id)
    || typeof value.flow_agent !== 'string' || !writesCode(value.flow_agent)
    || (value.part_label !== undefined && !validPartLabel(value.part_label))
    || (value.take_background !== undefined && value.take_background !== true)) return null;
  return { ask_id: value.ask_id, opened_seq: value.opened_seq, work_item_id: value.work_item_id, flow_agent: value.flow_agent,
    ...(value.part_label !== undefined && { part_label: value.part_label }), ...(value.take_background === true && { take_background: true }) };
}

/* The coordinator proposal a hand-off's Start names: its ask id and the opening its card shows. */
function isCoordinatorProposalLink(value: unknown): boolean {
  return record(value) && isAskId(value.ask_id) && typeof value.opened_seq === 'number'
    && Number.isSafeInteger(value.opened_seq) && value.opened_seq > 0;
}

/* Whether the window's list of a Codex tab's checkouts is one a launch and a
   preflight take: each a path (isCheckoutPath), a base ref that is null or
   text, and whether the go copies the included files. The read refuses a
   ref Git wouldn't take as a ref name before it runs Git
   (readCodexLaunchConfig()), as the permission read does. */
function validCheckouts(value: unknown): value is readonly CodexCheckout[] {
  return Array.isArray(value) && value.length <= CODEX_CHECKOUTS_MAX && value.every((checkout) => record(checkout) && isCheckoutPath(checkout.path)
    && (checkout.baseRef === null || typeof checkout.baseRef === 'string') && typeof checkout.includeCopy === 'boolean');
}

/* The checkouts with `~` expanded to the home folder in their paths, as the
   sidecar's expanduser() expands a checkout before it makes a worktree
   there. */
function expandCheckouts(checkouts: readonly CodexCheckout[], home: string): CodexCheckout[] {
  return checkouts.map(({ path: checkout, baseRef, includeCopy }) => ({
    path: checkout === '~' ? home : checkout.startsWith('~/') ? path.join(home, checkout.slice(2)) : checkout,
    baseRef,
    includeCopy,
  }));
}

/* The project and agent the window's checks run for, or null when either is
   malformed. */
export function parseLaunchCheckContext(value: unknown): LaunchCheckContext | null {
  if (!record(value) || !validProjectId(value.projectId)) return null;
  if (!isOneOf(FLOW_AGENTS, value.flowAgent)) return null;
  if (value.harness !== undefined && !isOneOf(HOSTED_HARNESSES, value.harness)) return null;
  if (value.checkouts !== undefined && !validCheckouts(value.checkouts)) return null;
  if (value.skillDependencies !== undefined && value.skillDependencies !== true) return null;
  if (value.hasSkillRepository !== undefined && typeof value.hasSkillRepository !== 'boolean') return null;
  if (value.launchMode !== undefined && value.launchMode !== 'mindshub' && value.launchMode !== 'own_login') return null;
  return {
    projectId: value.projectId, flowAgent: value.flowAgent,
    ...(isOneOf(HOSTED_HARNESSES, value.harness) && { harness: value.harness }),
    ...(validCheckouts(value.checkouts) && { checkouts: value.checkouts }),
    ...(value.skillDependencies === true && { skillDependencies: true }),
    ...(typeof value.hasSkillRepository === 'boolean' && { hasSkillRepository: value.hasSkillRepository }),
    ...((value.launchMode === 'mindshub' || value.launchMode === 'own_login') && { launchMode: value.launchMode }),
  };
}

function isLaunchOptions(value: unknown): value is LaunchOptions {
  if (!record(value)) return false;
  const { expectedOpenedSeq, acknowledgedWarnings, engineWorkItemId, antonWorkItemId, branch, branchApproval } = value;
  if (engineWorkItemId !== undefined && antonWorkItemId !== undefined) return false;
  const serviceItem = antonWorkItemId !== undefined ? antonWorkItemId : engineWorkItemId;
  const serviceHarness = antonWorkItemId !== undefined ? 'anton' : 'codex_engine';
  const target = parseBranchTarget(branch);
  return (value.harness === undefined || (isOneOf(HOSTED_HARNESSES, value.harness) && serviceItem === undefined))
    && (value.codexCheckouts === undefined || (value.harness === 'codex_tab' && validCheckouts(value.codexCheckouts)))
    && (value.worktree === undefined || parseWorktreeTarget(value.worktree) !== null)
    && (value.hostedProjectId === undefined || validProjectId(value.hostedProjectId))
    && (value.checkContext === undefined || parseLaunchCheckContext(value.checkContext) !== null)
    && (value.skillWarningRevision === undefined || (typeof value.skillWarningRevision === 'string' && /^[0-9a-f]{64}$/.test(value.skillWarningRevision)))
    && (value.uiLocale === undefined || typeof value.uiLocale === 'string')
    && (branch === undefined || target !== null)
    && (branchApproval === undefined || (target !== null && expectedOpenedSeq !== undefined
      && (serviceItem === undefined || serviceItem === target.workItemId)
      && (branchApproval === 'approved' || (record(branchApproval) && branchApproval.decision === 'start'
        && branchApproval.opened_seq === expectedOpenedSeq && record(branchApproval.pick)
        && (serviceItem === undefined ? !isServiceHarness(branchApproval.pick.harness) : branchApproval.pick.harness === serviceHarness)
        && (branchApproval.start_line === undefined || typeof branchApproval.start_line === 'string')
        && (branchApproval.coordinator_proposal === undefined || isCoordinatorProposalLink(branchApproval.coordinator_proposal))
        && (branchApproval.by_auto === undefined || branchApproval.by_auto === true)))))
    && (expectedOpenedSeq === undefined || (typeof expectedOpenedSeq === 'number' && Number.isSafeInteger(expectedOpenedSeq) && expectedOpenedSeq > 0))
    && (serviceItem === undefined || (typeof serviceItem === 'string' && WORK_ITEM_ID_PATTERN.test(serviceItem) && expectedOpenedSeq !== undefined))
    && (acknowledgedWarnings === undefined || (Array.isArray(acknowledgedWarnings) && acknowledgedWarnings.length <= LAUNCH_CHECK_CODES.length
      && acknowledgedWarnings.every(warning => record(warning) && warning.level === 'warning' && (LAUNCH_CHECK_CODES as readonly unknown[]).includes(warning.code))));
}

/* A Codex tab's checkouts go to the launcher with `~` expanded. */
function withExpandedCheckouts(options: LaunchOptions): LaunchOptions {
  return options.codexCheckouts === undefined ? options
    : { ...options, codexCheckouts: expandCheckouts(options.codexCheckouts, homedir()) };
}

/* A queued Start's launch options, which pass the check of the window's own,
   since the sidecar keeps the click's checks and checkouts as the window sent
   them. Null when they don't. */
export function readQueuedStartOptions(row: ReadyQueuedStart): LaunchOptions | null {
  const options: unknown = queuedLaunchOptions(row);
  return isLaunchOptions(options) ? withExpandedCheckouts(options) : null;
}

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

/* The window's StartAgainRow: a launch seq and one of the intents Start
   again sends. */
function isStartAgainRow(value: unknown): value is StartAgainRow {
  return record(value) && positive(value.launchSeq) && isOneOf(START_AGAIN_INTENTS, value.intent);
}

/* The window's StoppedLaunch: a launch seq and a hosted harness. */
function isStoppedLaunch(value: unknown): value is StoppedLaunch {
  return record(value) && positive(value.launchSeq) && isOneOf(HOSTED_HARNESSES, value.harness)
    && (value.hostedProjectId === undefined || (value.harness === 'claude_code' && validProjectId(value.hostedProjectId)));
}

/* An optional private config directory as the sidecar's HostedTabSpawned takes it:
   absent, or one sidecarTakesConfigDir() passes. */
function isConfigDir(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && sidecarTakesConfigDir(value));
}

function recoveryRecord(value: unknown): value is LaunchRecovery {
  if (!record(value) || typeof value.scope !== 'string' || typeof value.sessionId !== 'string' ||
      !SESSION_ID_PATTERN.test(value.sessionId) || !record(value.operation)) return false;
  const op = value.operation;

  const nullableText = (s: unknown) => s === null || typeof s === 'string';
  switch (op.kind) {
    case 'unconfirmed': return isAskId(op.askId) && positive(op.openedSeq) && (op.seq === undefined || positive(op.seq));
    case 'release': return (op.seq === undefined || positive(op.seq)) && isConfigDir(op.codexWorktree);
    case 'revoke': return positive(op.seq);
    case 'failure': return (LAUNCH_FAILED_REASONS as readonly unknown[]).includes(op.reason) &&
      (op.expectedOpenedSeq === undefined || positive(op.expectedOpenedSeq)) &&
      (op.askId === undefined || isAskId(op.askId)) &&
      (op.folder === undefined || (op.reason === 'extra_folder_unavailable' && typeof op.folder === 'string' && op.folder.length > 0));
    case 'row': {
      const spawn = op.spawn;
      const exit = op.exit;
      /* A spawn row takes what HostedTabSpawned takes: a Codex tab's has no
         conversation id until one reaches Cowork, or a Codex id of any UUID
         version, and the sidecar refuses a Claude Code row without a v4 id.
         A row with a Codex home the sidecar refuses is dropped here rather
         than replayed into a 422. trust_step, when the row carries it, is a
         boolean, which the sidecar takes strictly. An exit's hung_up_at, when
         the row carries it, is a time on a quitting receipt only, and so is
         a true relaunching, as the sidecar's HostedTabExit takes them. */
      return (op.seq === undefined || positive(op.seq)) && (op.visible === null || typeof op.visible === 'boolean') &&
        (exit === null || (record(exit) && typeof exit.quitting === 'boolean' &&
          (exit.exit_code === null || Number.isSafeInteger(exit.exit_code)) && (exit.pid === undefined || positive(exit.pid)) &&
          (exit.hung_up_at == null || (exit.quitting && typeof exit.hung_up_at === 'string' && Number.isFinite(Date.parse(exit.hung_up_at)))) &&
          (exit.relaunching === undefined || (typeof exit.relaunching === 'boolean' && (exit.quitting || !exit.relaunching))))) &&
        (spawn === null || (record(spawn) && (spawn.harness_session_id === null || (typeof spawn.harness_session_id === 'string' &&
          CODEX_CONVERSATION_ID_PATTERN.test(spawn.harness_session_id))) && positive(spawn.pid) && typeof spawn.cwd === 'string' &&
          nullableText(spawn.worktree) && Array.isArray(spawn.extra_dirs) && spawn.extra_dirs.every(dir => typeof dir === 'string') &&
          nullableText(spawn.resume_effort) && (spawn.permission_pick === null || (PERMISSION_MODE_FLAGS as readonly unknown[]).includes(spawn.permission_pick)) &&
          (spawn.project_skills_off === undefined || spawn.project_skills_off === true) &&
          isOneOf(COWORK_TOOLS, spawn.cowork_tools) && isConfigDir(spawn.codex_home) && isConfigDir(spawn.claude_config_dir ?? undefined) &&
          (spawn.bypass_available == null || typeof spawn.bypass_available === 'boolean') &&
          (spawn.trust_step === undefined || typeof spawn.trust_step === 'boolean')));
    }
    default: return false;
  }
}

/** Store only the acknowledgements still owed at quit, replacing the file atomically. */
export function launchRecoveryStore(dir: string) {
  const file = path.join(dir, 'factory-launch-cleanup.json');
  return {
    load(): LaunchRecovery[] {
      try {
        const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
        if (!Array.isArray(raw)) throw new Error('Expected a cleanup record list');
        const records = raw.filter(recoveryRecord);
        if (records.length !== raw.length) diagnostic('main.factory.launch', 'WARNING', 'invalid_factory_cleanup_record');
        return records;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') diagnostic('main.factory.launch', 'WARNING', 'factory_cleanup_read_failed', error);
        return [];
      }
    },
    save(records: LaunchRecovery[]) {
      let temp: string | undefined;
      try {
        if (records.length === 0) {
          try { unlinkSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          return true;
        }
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        temp = file + '.' + randomUUID();
        writeFileSync(temp, JSON.stringify(records), { mode: 0o600, flag: 'wx' });
        renameSync(temp, file);
        return true;
      } catch (error) {
        diagnostic('main.factory.launch', 'ERROR', 'factory_cleanup_write_failed', error);
        if (temp) {
          try { unlinkSync(temp); } catch { /* Creation may already have failed. */ }
        }
        return false;
      }
    },
  };
}

/* The launcher's scope for a Factory edit scope: its owner, organization and
   store as one key. Launch recovery records and restore cards keep it on
   disk, so its form stays. */
export function factoryLauncherScope(scope: FactoryEditScope): string {
  return JSON.stringify([scope.owner, scope.orgId, scope.storeRoot]);
}

/* Whether a launcher scope (factoryLauncherScope) is one of `owner`'s
   stores. */
export function isOwnersLauncherScope(scope: string, owner: string): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(scope);
  } catch {
    return false;
  }
  return Array.isArray(parsed) && parsed[0] === owner;
}

/* The Factory store the launcher keys its tabs and writes by, and the restore
   card store keys its cards by, or null when no account is signed in. */
export function factoryScopeKey(): string | null {
  const scope = factoryEditScope();
  return scope ? factoryLauncherScope(scope) : null;
}

/* The running sidecar's account data root, which holds the session folders,
   or null. */
function runningAccountHome(): string | null {
  return isServerRunning() ? activeAccountDataRoot() : null;
}

function appLaunchClient(): LaunchClient {
  return createLaunchClient({ fetch: (input, init) => fetch(input, init), sidecar: launchSidecarTarget });
}

/* `folder` with every link resolved by the JavaScript realpath, which keeps
   each other component as spelled, as Python's Path.resolve() does on the
   sidecar. The native one (fs.promises.realpath) answers the disk's own
   spelling, so an extra folder the sidecar stored as the user typed it on a
   case-insensitive disk would read as moved. It rejects as lstat does, as
   with ENOENT, EACCES or EIO. */
export function spelledRealpath(folder: string): Promise<string> {
  return new Promise((resolve, reject) => {
    realpath(folder, (error, resolved) => {
      if (error) reject(error);
      else resolve(resolved);
    });
  });
}

/* Whether `configFile` sits in Cowork's own Claude Code config folder, the
   signed-in account's MindsHub one (mindshubConfigDir), which only Cowork's
   tabs use and the account's first MindsHub launch finds without a config
   file. Trust for that launch makes the file (recordClaudeTrust's
   createMissing); a person's own config folder is left to Claude Code. */
export function inCoworkClaudeConfig(configFile: string, home: string | null = activeAccountDataRoot()): boolean {
  return home !== null && path.dirname(configFile) === mindshubConfigDir(home);
}

/* Whether a directory is at `folder`. Only a path that is not there
   (ENOENT, or ENOTDIR for a file in the way above it) answers false, as a
   file at the path does. Any other failure, such as EACCES or EIO, rejects:
   it says the folder couldn't be read, not that it is gone. */
export async function folderExists(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/* The hook helper a signed preview runs: the app's own switch. Undefined in a
   checkout, whose helpers run its compiled cowork-hook.js. */
function packagedHelper(): string | undefined {
  return app.isPackaged && factoryRunEnabled() ? PACKAGED_HOOK_SWITCH : undefined;
}

export function createAppFactoryLauncher(
  mainWindow: () => BrowserWindow | null, claudeProcessesChanged?: () => void, client: LaunchClient = appLaunchClient(),
): FactoryLauncher {
  const currentScope = factoryScopeKey;
  const hosted = anthropicTerminalClient(runningServerPort, () => launchSidecarTarget()?.headers ?? {}, () => desktopIdentityFromToken(getAccessToken()));
  /* The sidecar's sideload answer for a project, while the store `scope` names is the current one. */
  const sideloadFor = (scope: string | null) => async (projectId: string) =>
    (scope !== null && currentScope() === scope ? client.sideload(projectId) : null);
  agentProcesses = createAgentProcesses({
    file: path.join(app.getPath('userData'), 'factory-agent-processes.json'), startedAt: processStartedAt, processTree, endProcesses,
  });
  /* At start, before any spawn, whether or not one comes. */
  void agentProcesses.sweep();
  return createFactoryLauncher({
    client,
    recovery: launchRecoveryStore(app.getPath('userData')),
    heldPlanGo: (start) => { void planRestart?.heldGoStarted(start); },
    currentScope,
    generation: () => launchSidecarTarget()?.generation ?? null,
    preflight: (harness, context, shellRead) => {
      const scope = currentScope();
      return preflight(
        async (helper) => scope !== null && currentScope() === scope && (await client.repairMcpShim(helper)).ok, sideloadFor(scope), harness, context, shellRead,
      );
    },
    installSendGate: (accountHome) => installSendGateHelper(accountHome, process.execPath, packagedHelper()),
    codex: {
      config: (env, folder) => readCodexLaunchConfig(env, homedir(), folder, undefined, undefined, readGitBlob, includedByCheckout),
      checkoutTrust: (env, roots) => readCodexCheckoutTrust(env, homedir(), roots),
      hookTrust: (request) => readCodexHookTrust(request),
      installHeadersHelper: installOtelHeadersHelper,
      installShellHelper: (accountHome) => installCodexShellHelper(accountHome, process.execPath, packagedHelper()),
      writeRules: writeCodexRules,
    },
    projectChecks: (context) => projectLaunchChecks({ sideload: sideloadFor(currentScope()), pluginDisabled: checkFactoryPlugin }, context),
    accountHome: runningAccountHome,
    sidecarPort: runningServerPort,
    branch: createFactoryBranch({ sidecar: launchSidecarTarget, send: (post) => postToSidecar(post), agentEnv: () => factoryAgentEnv() }),
    prepareWorktrees: prepareFactoryWorktrees,
    releaseWorktrees: (sessionId, launchSeq) => {
      const scope = currentScope();
      return releaseFactoryWorktrees(sessionId, () => scope !== null && scope === currentScope() && launchSidecarTarget() !== null, launchSeq);
    },
    mainCheckoutRoot,
    claudeTrust: {
      gitRoots,
      realpath: nativeRealpath,
      record: (configFile, roots) => recordClaudeTrust(configFile, roots, diskTrustWrites, { createMissing: inCoworkClaudeConfig(configFile) }),
    },
    sideload: createSideloadDelivery({
      coworkMcp: () => {
        const home = runningAccountHome();
        return home ? coworkMcpPath(home) : null;
      },
      runClaude, trackedSkillFolders, mainCheckoutRoot,
    }),
    readPermissionKeys: ({ workingFolder, mainCheckoutRoot: root, env }) => readClaudePermissionKeys({
      ...claudeConfigLocations(env, homedir()),
      workingFolder,
      mainCheckoutRoot: root,
      managedDir: managedSettingsDir(),
    }),
    telemetryChoice: async (env, projectId) => {
      const sources = { tabEnv: env, configDir: claudeConfigLocations(env, homedir()).configDir, managedDir: managedSettingsDir() };
      if (projectId) {
        try {
          const home = activeAccountDataRoot();
          const dir = home && hostedClaudeConfigDir(home);
          return dir ? (await hostedTelemetryEnvironment(sources, dir)).choice : TELEMETRY_WHEN_UNREADABLE;
        } catch {
          return TELEMETRY_WHEN_UNREADABLE;
        }
      }
      const read = await readTelemetryChoice(sources);
      return read.ok ? read.choice : TELEMETRY_WHEN_UNREADABLE;
    },
    settingsPredateStart,
    writeFolder: writeSessionFolder,
    rewriteFolder: rewriteSessionFolder,
    removeFolder: (folder) => rm(folder, { recursive: true, force: true }),
    restoreWorktrees: (sessionId, maySend, signal) => restoreFactoryWorktrees(sessionId, maySend, signal),
    folderExists,
    realpath: spelledRealpath,
    transcriptPermissionMode: (harnessSessionId, env) => lastPermissionMode({
      harnessSessionId, configDir: claudeConfigLocations(env, homedir()).configDir,
    }),
    mintTokens: () => mintCapabilityTokens(),
    hostedSetupUnfinished: async () => {
      const home = activeAccountDataRoot();
      return home !== null && await hostedClaudeSetupUnfinished(home);
    },
    importHostedTranscript: async ({ cwd, harnessSessionId, env, stopped }) => {
      const home = activeAccountDataRoot();
      try {
        if (!home) throw new Error();
        await importHostedClaudeTranscript(home, cwd, harnessSessionId, claudeConfigLocations(env, homedir()).configDir, stopped);
      } catch {
        throw new MindsHubLaunchError('The saved Claude Code conversation could not be opened on your sign-in.');
      }
    },
    inferenceIdentityReady: factoryInferenceIdentityReady,
    prepareHostedClaude: async ({ sessionId, cwd, env }) => {
      const home = activeAccountDataRoot();
      if (!home) throw new MindsHubLaunchError('Your Cowork account folder is unavailable.');
      const proxyPort = hosted.proxyPort();
      if (await claudeLoginPinned({ projectDir: cwd, proxyPort })) throw new MindsHubLaunchError('Claude Code settings require a specific sign-in or provider.');
      const personalDir = claudeConfigLocations(env, homedir()).configDir;
      const configDir = await prepareMindsHubConfig(home, cwd, personalDir, proxyPort);
      const { env: hostedEnv, choice: telemetryChoice } = await hostedTelemetryEnvironment({
        tabEnv: env, configDir: personalDir, managedDir: managedSettingsDir(),
      }, configDir);
      const lease = await hosted.mint(sessionId, sessionId, proxyPort);
      applyMindsHubEnvironment(hostedEnv, lease, configDir, true);
      return { lease, env: hostedEnv, telemetryChoice };
    },
    newUuid: randomUUID,
    forkPtyHost: forkFactoryPtyHost,
    /* The pty session's members, then the commands claude started in
       sessions of their own, since either could keep writing in the folder. */
    writerGroupStopped: async pid => {
      const session = await writerGroupStopped(pid, process.platform,
        app.isPackaged ? path.join(process.resourcesPath, 'factory', 'writer-session') : undefined);
      return session === true ? descendantsStopped(pid) : session;
    },
    /* The groups only, unlike signalGroup: a freeze that reached claude but
       not what it started would let a tool keep writing in the folder after
       the transfer, so a failed group signal fails the takeover. */
    signalWriter: signalWriterTree,
    killProcessGroup: (pid) => signalGroup(pid, 'SIGKILL'),
    processTree,
    endProcesses,
    agentProcesses,
    redirects: terminalInputCounter(),
    readEditorMode: ({ env, workingFolder, mainCheckoutRoot: root, flagSettingsFile }) => readClaudeEditorMode({
      ...claudeConfigLocations(env, homedir()),
      workingFolder,
      mainCheckoutRoot: root,
      managedDir: managedSettingsDir(),
      flagSettingsFile,
    }),
    quitting: factoryQuitting,
    emit: emitTo(mainWindow),
    agentEnded: (sessionId, comesBack) => {
      void sendQueue?.agentEnded(sessionId, comesBack);
      if (!comesBack) dropFactoryChatDraft(sessionId);
    },
    claudeProcessesChanged,
  });
}

const documents = new WeakMap<BrowserWindow, { scope: ReturnType<typeof factoryEditScope> }>();

/** Terminal calls and pushed events belong to the store that supplied the current document. */
export function bindFactoryLaunchDocument(window: BrowserWindow): void {
  const bind = () => {
    documents.set(window, { scope: factoryEditScope() });
    void agentStops?.ready();
  };
  bind();
  /* A new window can follow a closed one, whose close stopped the queued
     Starts. A page that loads again only reads their list. */
  void queuedStarts?.start();
  window.webContents.on('did-navigate', () => {
    bind();
    void queuedStarts?.ready();
  });
}

function documentCanAccess(window: BrowserWindow): boolean {
  const document = documents.get(window);
  const current = factoryEditScope();
  if (!document || !current) return false;
  document.scope ??= current;
  return document.scope.owner === current.owner && document.scope.orgId === current.orgId && document.scope.storeRoot === current.storeRoot;
}

/** Desktop main owns the tab layout even while the sidecar is stopped. */
export function factoryWorkspaceAccount(window: BrowserWindow | null) {
  const scope = window && !window.isDestroyed() && documentCanAccess(window) ? documents.get(window)?.scope : null;
  return scope ? { root: accountDataRoot({ kind: 'signed-in', accountId: scope.owner }), orgId: scope.orgId } : null;
}

/** A queued Start belongs to the document and store that showed the picks. */
export function captureFactoryLaunchDocument(window: BrowserWindow): (() => boolean) | null {
  if (window.isDestroyed() || !documentCanAccess(window)) return null;
  const origin = documents.get(window);
  return () => !window.isDestroyed() && documents.get(window) === origin && documentCanAccess(window);
}

/* Whether a call came from the main window's top frame, on a document that
   still matches the running store. */
function trustedCaller(mainWindow: () => BrowserWindow | null, canAccess: (window: BrowserWindow) => boolean) {
  return (event: Electron.IpcMainInvokeEvent) => {
    const window = mainWindow();
    return window !== null && fromMainWindowTopFrame(event, window) && canAccess(window);
  };
}

/* A guarded handler's answer to a caller it refuses: `not_main_frame` for
   one that may not ask, `unavailable` for a request that doesn't read. */
interface MainFrameRefusal {
  readonly kind: 'failed';
  readonly failure: 'not_main_frame' | 'unavailable';
}

function mainFrameRefused(failure: MainFrameRefusal['failure']): MainFrameRefusal {
  return { kind: 'failed', failure };
}

/* Registers `channel` for the main window's top frame alone, on a document
   that still matches the running store (`trusted`). Any other caller gets
   `refused('not_main_frame')` and runs nothing, a request `read` can't
   read gets `refused('unavailable')`, and a document that changed while
   `run` ran gets `refused('not_main_frame')` in place of its outcome.
   `refused` answers in the channel's own outcome type, so each channel's
   outcome must hold both refusals. */
function handleFromMainFrame<Request, Outcome>(
  trusted: (event: Electron.IpcMainInvokeEvent) => boolean, mainWindow: () => BrowserWindow | null, channel: string,
  read: (request: unknown) => Request | null, run: (request: Request) => Promise<Outcome>,
  refused: (failure: MainFrameRefusal['failure']) => Outcome,
): void {
  ipcMain.handle(channel, async (event, request: unknown): Promise<Outcome> => {
    if (!trusted(event)) return refused('not_main_frame');
    const readRequest = read(request);
    if (!readRequest) return refused('unavailable');
    const window = mainWindow()!;
    const origin = documents.get(window);
    const outcome = await run(readRequest);
    return trusted(event) && documents.get(window) === origin ? outcome : refused('not_main_frame');
  });
}

/* The restore cards the window reads and dismisses, per store
   (close-marker.ts). */
export interface RestoreCards {
  read(scope: string): RestoreCard | null;
  dismiss(scope: string): void;
}

const APP_RESTORE_CARDS: RestoreCards = { read: readRestoreCard, dismiss: (scope) => { dismissRestoreCard(scope); } };

/* Tells the window the store's card changed: null hides it. */
function pushRestoreCard(window: BrowserWindow | null, card: RestoreCard | null, canAccess = documentCanAccess): void {
  if (!window || window.isDestroyed() || !canAccess(window)) return;
  try {
    window.webContents.send(IPC.FACTORY_RESTORE_CARD_CHANGED, card);
  } catch (error) {
    diagnostic('main.factory.launch', 'WARNING', 'factory_restore_card_push_failed', error);
  }
}

/* The environment a launch's tab gets (LaunchPreflight's tabEnv): the login
   shell's, or desktop main's own when the read fails (buildTabEnv() in
   launch-env.ts). A Save's check reads fresh, never the cached read: a Save
   is rare and the user's own click, and after a refusal the user moves the
   config folder in the shell's startup file and saves again, which no
   launch would read until Cowork restarts. A fresh read that succeeds also
   becomes the cached one, so the next launch sees the same folders. A read
   that runs on every Project open, as the trust question's, asks for the
   cached read with `fresh: false`. */
async function launchTabEnv(options: { readonly fresh?: boolean } = {}): Promise<Readonly<Record<string, string>>> {
  return buildTabEnv(await readLoginShellEnv({ fresh: options.fresh ?? true })).env;
}

/* The Library folder Save's refusal for each agent config folder a picked
   folder overlaps, as the sidecar answers it (LIBRARY_FOLDER_REFUSALS). */
const LIBRARY_FOLDER_CONFIG_REFUSALS: Readonly<Record<AgentConfigReach, LibraryFolderConfigRefusal>> = {
  claude_config: 'library_folder_memory_folder',
  agent_config: 'library_folder_agent_config',
};

/* The folders an Extra folders check may ask about: 1 to EXTRA_FOLDERS_MAX
   absolute paths, each NUL-free and at most EXTRA_FOLDER_MAX_CHARS long, as
   the sidecar's Save takes them. */
function extraFoldersToCheck(folders: unknown): folders is string[] {
  return Array.isArray(folders) && folders.length > 0 && folders.length <= EXTRA_FOLDERS_MAX
    && folders.every((folder) => typeof folder === 'string' && folder.length <= EXTRA_FOLDER_MAX_CHARS
      && !folder.includes('\0') && path.isAbsolute(folder));
}

/* The folders a Claude Code trust read may ask about: 1 to
   CLAUDE_TRUST_ANSWERS_MAX absolute paths, each NUL-free and at most
   CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS long, a Project folder path's bound,
   since a repository's folder is read as well as each target's. */
function claudeTrustFoldersToRead(folders: unknown): folders is string[] {
  return Array.isArray(folders) && folders.length > 0 && folders.length <= CLAUDE_TRUST_ANSWERS_MAX
    && folders.every((folder) => typeof folder === 'string' && folder.length <= CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS
      && !folder.includes('\0') && path.isAbsolute(folder));
}

/* The stops, whose Stop all and its Stop now first end every Resume that
   hasn't typed its prompt (agent-resume.ts's cancelForStopAll). */
export function stopsEndingResumes(stops: AgentStops, cancelResumes: () => void): AgentStops {
  return {
    ...stops,
    stopAll: () => { cancelResumes(); return stops.stopAll(); },
    stopAllNow: () => { cancelResumes(); return stops.stopAllNow(); },
  };
}

/* The window's calls. A call from anywhere but the main window's top frame
   gets the empty answer, and launches nothing. */
export function registerFactoryLaunchHandlers(
  launcher: FactoryLauncher,
  mainWindow: () => BrowserWindow | null,
  canAccess = documentCanAccess,
  stops?: AgentStops,
  readPermission: (request: PermissionReadRequest) => Promise<PermissionReading | null> = readAskPermission,
  cards: RestoreCards = APP_RESTORE_CARDS,
  restoreAgain: () => Promise<void> = restoreFactoryAgentsAgain,
  tabEnv: (options?: { readonly fresh?: boolean }) => Promise<Readonly<Record<string, string>>> = launchTabEnv,
): void {
  const trusted = trustedCaller(mainWindow, canAccess);
  const notMainFrame: LaunchResult = { ok: false, refusal: { code: 'not_main_frame' } };

  ipcMain.handle(IPC.FACTORY_MEMORY_READ, async (event) => {
    if (!trusted(event)) return null;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const reading = await readFactoryMemory();
    return trusted(event) && documents.get(window) === origin ? reading : null;
  });
  ipcMain.handle(IPC.FACTORY_PERMISSION_READ, async (event, request: unknown) => {
    const parsed = parsePermissionReadRequest(request);
    if (!trusted(event) || !parsed) return null;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const reading = await readPermission(parsed);
    return trusted(event) && documents.get(window) === origin ? reading : null;
  });
  /* The Project's Library folder row asks before its Save: the sidecar
     compares a picked folder with the agent config folders its own
     environment names, which it inherits from desktop main, while every tab
     runs with the login shell's, which can move them. So desktop main checks
     the folder against the tab environment's folders and answers the
     sidecar's own refusal for them, and the row sends no Save. A call from
     anywhere but the main window's top frame, or for anything but an
     absolute, NUL-free path, gets null, and the sidecar's check still runs
     at the Save. */
  ipcMain.handle(IPC.FACTORY_LIBRARY_FOLDER_CHECK, async (event, folder: unknown): Promise<LibraryFolderConfigRefusal | null> => {
    if (!trusted(event) || typeof folder !== 'string' || !path.isAbsolute(folder) || folder.includes('\0')) return null;
    const overlap = await folderReachesAgentConfig(folder, await tabEnv(), homedir());
    return overlap === null ? null : LIBRARY_FOLDER_CONFIG_REFUSALS[overlap.reach];
  });
  /* The Project's Extra folders row asks before it adds a picked folder,
     and again for the saved list when it reads it: desktop main checks each
     folder against the agent config folders the login shell names, and
     against what the links inside them point to (checkExtraFolders() in
     session-settings.ts), neither of which the sidecar's Save can see. A
     call from anywhere but the main window's top frame, or with folders
     extraFoldersToCheck() refuses, gets null. */
  ipcMain.handle(IPC.FACTORY_EXTRA_FOLDERS_CHECK, async (event, folders: unknown): Promise<ExtraFolderCheck[] | null> => {
    if (!trusted(event) || !extraFoldersToCheck(folders)) return null;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const checks = await checkExtraFolders(folders, await tabEnv(), homedir());
    return trusted(event) && documents.get(window) === origin ? checks : null;
  });
  /* The Project's question about Claude Code folder trust reads which
     folders Claude Code already trusts, in the config file the login shell's
     environment names, so it can say so beside each one, and the root a
     linked worktree's trust keys on. It runs on every Project open and
     after every save, once per reader, so it takes the cached login shell
     read: a stale one at worst shows a wrong note, and each launch reads its
     own environment again. Paths compare by the native realpath, as Claude
     Code keys them. A call from anywhere but the main window's top frame, or
     with folders claudeTrustFoldersToRead() refuses, gets null. */
  ipcMain.handle(IPC.FACTORY_CLAUDE_TRUST_READ, async (event, folders: unknown): Promise<ClaudeTrustReading[] | null> => {
    if (!trusted(event) || !claudeTrustFoldersToRead(folders)) return null;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const env = await tabEnv({ fresh: false });
    const { home, globalConfigFile } = claudeConfigLocations(env, homedir());
    const readings = await readClaudeTrustFolders(folders, globalConfigFile, {
      gitRoots: (folder) => gitRoots(folder, env), realpath: nativeRealpath, home,
    }).catch((error: unknown) => {
      diagnostic('main.factory.launch', 'WARNING', 'factory_claude_trust_read_failed', error);
      return null;
    });
    return trusted(event) && documents.get(window) === origin ? readings : null;
  });
  /* A Codex tab's checkouts come only with its harness. */
  ipcMain.handle(IPC.FACTORY_LAUNCH_PREFLIGHT, async (event, harness?: unknown, checkouts?: unknown) => {
    if (!trusted(event) || (harness !== undefined && !isOneOf(HOSTED_HARNESSES, harness))
      || (checkouts !== undefined && (harness !== 'codex_tab' || !validCheckouts(checkouts)))) return [];
    const window = mainWindow()!;
    const origin = documents.get(window);
    const result = await (checkouts === undefined ? launcher.preflight(harness) : launcher.preflight(harness, expandCheckouts(checkouts, homedir())));
    return trusted(event) && documents.get(window) === origin ? result : [];
  });
  ipcMain.handle(IPC.FACTORY_LAUNCH_PROJECT_CHECKS, async (event, context: unknown) => {
    const parsed = parseLaunchCheckContext(context);
    if (!trusted(event) || !parsed) return [];
    const window = mainWindow()!;
    const origin = documents.get(window);
    const result = await launcher.projectChecks(parsed);
    return trusted(event) && documents.get(window) === origin ? result : [];
  });
  ipcMain.handle(IPC.FACTORY_HELD_SETUP, async (event, askId: unknown) => {
    if (!trusted(event) || !isAskId(askId)) return null;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const result = await launcher.heldSetup(askId);
    return trusted(event) && documents.get(window) === origin ? result : null;
  });
  ipcMain.handle(IPC.FACTORY_RUNNING_STARTS, (event) => (trusted(event) ? launcher.runningStarts() : []));
  /* A subframe or another window gets unreachable; a malformed request gets
     WORKTREE_INVALID_REQUEST, so the window stops asking. */
  ipcMain.handle(IPC.FACTORY_WORKTREE_PREVIEW, async (event, raw: unknown) => {
    if (!trusted(event)) return WORKTREE_UNREACHABLE;
    const opening = parseWorktreeOpening(raw);
    if (!opening) return WORKTREE_INVALID_REQUEST;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const preview = await launcher.previewWorktree(opening);
    return trusted(event) && documents.get(window) === origin ? preview : WORKTREE_UNREACHABLE;
  });
  ipcMain.handle(IPC.FACTORY_WORKTREE_AUTHORITY, async (event, id: unknown) => {
    if (!trusted(event)) return WORKTREE_UNREACHABLE;
    if (!validStopSessionId(id)) return WORKTREE_INVALID_REQUEST;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const state = await launcher.worktreeAuthority(id);
    return trusted(event) && documents.get(window) === origin ? state : WORKTREE_UNREACHABLE;
  });
  ipcMain.handle(IPC.FACTORY_WORKTREE_REACQUIRE, (event, id: unknown, holder: unknown) => {
    if (!trusted(event)) return WORKTREE_UNREACHABLE;
    if (!validStopSessionId(id) || (holder !== null && !validStopSessionId(holder))) return WORKTREE_INVALID_REQUEST;
    return launcher.reacquireWorktree(id, holder);
  });
  ipcMain.handle(IPC.FACTORY_BRANCH_CHECK, async (event, target: unknown): Promise<BranchCheckAnswer> => {
    const unavailable: BranchCheckAnswer = { ok: false, error: 'unavailable' };
    const parsed = parseBranchTarget(target);
    if (!trusted(event) || !parsed) return unavailable;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const result = await launcher.checkBranch(parsed);
    return trusted(event) && documents.get(window) === origin ? result : unavailable;
  });
  ipcMain.handle(IPC.FACTORY_LAUNCH, (event, askId: unknown, setupAction?: unknown, options?: unknown): LaunchResult | Promise<LaunchResult> => {
    if (!trusted(event)) return notMainFrame;
    if (!isAskId(askId)) return { ok: false, refusal: { code: 'go_refused', go: 'go_not_found' } };
    if (options !== undefined && !isLaunchOptions(options)) return notMainFrame;
    if (setupAction !== undefined && setupAction !== 'retry' && setupAction !== 'start_anyway') return notMainFrame;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const result = launcher.launch(askId, setupAction, options && withExpandedCheckouts(options));
    return result.then((answer) => trusted(event) && documents.get(window) === origin ? answer : notMainFrame);
  });
  ipcMain.handle(IPC.FACTORY_TERMINAL_VISIBILITY, (event, sessionId: unknown, visible: unknown) => {
    if (trusted(event) && typeof sessionId === 'string' && typeof visible === 'boolean') return launcher.setVisible(sessionId, visible);
  });
  ipcMain.handle(IPC.FACTORY_STOP_NOW, (event, sessionId: unknown, force: unknown = false, interruptPending: unknown = false, launchSeq?: unknown, closeWorkItemId?: unknown, closeOperationId?: unknown) => {
    if (!trusted(event) || !validStopSessionId(sessionId) || typeof force !== 'boolean' || typeof interruptPending !== 'boolean') return false;
    if (launchSeq !== undefined && !positive(launchSeq)) return false;
    if (closeOperationId !== undefined && (!validStopSessionId(closeOperationId) || closeWorkItemId === undefined)) return false;
    if (closeWorkItemId !== undefined) {
      if (!validStopSessionId(closeWorkItemId) || !positive(launchSeq)) return false;
      return stops?.stopNow(sessionId, force, interruptPending, launchSeq, closeWorkItemId, closeOperationId) ?? false;
    }
    return stops?.stopNow(sessionId, force, interruptPending, ...(launchSeq === undefined ? [] : [launchSeq])) ?? false;
  });
  ipcMain.handle(IPC.FACTORY_STOP_ALL_NOW, (event) => trusted(event) && (stops?.stopAllNow() ?? false));
  ipcMain.handle(IPC.FACTORY_STOP, (event, sessionId: unknown, launchSeq?: unknown, closeWorkItemId?: unknown, closeOperationId?: unknown) => {
    if (!trusted(event) || !validStopSessionId(sessionId) || (launchSeq !== undefined && !positive(launchSeq))) return false;
    if (closeOperationId !== undefined && (!validStopSessionId(closeOperationId) || closeWorkItemId === undefined)) return false;
    if (closeWorkItemId !== undefined) {
      if (!validStopSessionId(closeWorkItemId) || !positive(launchSeq)) return false;
      return stops?.stop(sessionId, launchSeq, closeWorkItemId, closeOperationId) ?? false;
    }
    return stops?.stop(sessionId, ...(launchSeq === undefined ? [] : [launchSeq])) ?? false;
  });
  ipcMain.handle(IPC.FACTORY_COORDINATOR_LIFECYCLE, (event, value: unknown) => {
    if (!trusted(event) || !isRecord(value) || !validStopSessionId(value.session_id) || !validStopSessionId(value.ask_id)
      || !validStopSessionId(value.project_id) || (value.action !== 'replace' && value.action !== 'cancel')) return false;
    return stops?.coordinatorLifecycle({ project_id: value.project_id, session_id: value.session_id, ask_id: value.ask_id, action: value.action }) ?? false;
  });
  ipcMain.handle(IPC.FACTORY_STOP_ALL, (event) => trusted(event) && (stops?.stopAll() ?? false));
  ipcMain.handle(IPC.FACTORY_AGENTS, (event) => (trusted(event) ? launcher.agents() : []));
  ipcMain.handle(IPC.FACTORY_AGENT_STATUS, async (event, sessionId: unknown, launchSeq?: unknown) => {
    const missing = { hosted: null, starting: false, restarted: false };
    if (!trusted(event) || typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return missing;
    if (launchSeq !== undefined && launchSeq !== null && !positive(launchSeq)) return missing;
    const window = mainWindow()!;
    const origin = documents.get(window);
    const status = await launcher.agentStatus(sessionId, launchSeq);
    return trusted(event) && documents.get(window) === origin ? status : missing;
  });
  ipcMain.handle(IPC.FACTORY_END_AGENT, (event, sessionId: unknown, askIds: unknown): Promise<EndAgentResult> | EndAgentResult => {
    if (!trusted(event)) return { ok: false, reason: 'failed' };
    if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return { ok: false, reason: 'not_found' };
    if (!isEndAskIds(askIds)) return { ok: false, reason: 'failed' };
    return launcher.end(sessionId, askIds);
  });
  ipcMain.handle(IPC.FACTORY_TERMINAL_PAGE, (event, sessionId: unknown, after: unknown) => {
    if (!trusted(event) || typeof sessionId !== 'string') return null;
    return launcher.page(sessionId, typeof after === 'number' && Number.isSafeInteger(after) && after > 0 ? after : 0);
  });
  ipcMain.handle(IPC.FACTORY_TERMINAL_INPUT, (event, sessionId: unknown, data: unknown, launchSeq?: unknown) => {
    if (!trusted(event) || typeof sessionId !== 'string' || typeof data !== 'string') return;
    if (launchSeq === undefined) launcher.write(sessionId, data);
    else if (typeof launchSeq === 'number' && Number.isSafeInteger(launchSeq)) launcher.write(sessionId, data, launchSeq);
  });
  ipcMain.handle(IPC.FACTORY_TERMINAL_RESIZE, (event, sessionId: unknown, cols: unknown, rows: unknown) => {
    if (trusted(event) && typeof sessionId === 'string' && typeof cols === 'number' && typeof rows === 'number') {
      launcher.resize(sessionId, cols, rows);
    }
  });
  /* Resume relaunches an agent of this store whose process exited, in its
     newest launch, only when main read the exit as one that offers Resume
     (HostedAgentInfo.resumable). End agent, a clean exit 0 and a stop Cowork
     asked for are refused here, and the sidecar refuses one End ruled out. */
  ipcMain.handle(IPC.FACTORY_MINDSHUB_NOTICES, (event) => trusted(event) ? launcher.mindsHubNotices() : []);
  ipcMain.handle(IPC.FACTORY_RESUME_AGENT, async (event, sessionId: unknown, mode?: unknown): Promise<ResumeResult> => {
    const notMain: ResumeResult = { ok: false, reason: 'not_main_frame' };
    if (!trusted(event)) return notMain;
    if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return { ok: false, reason: 'not_found' };
    if (mode !== undefined) {
      if (mode !== 'mindshub' && mode !== 'own_login') return { ok: false, reason: 'not_resumable' };
      const window = mainWindow()!;
      const origin = documents.get(window);
      const result = await launcher.resumeMindsHub(sessionId, mode);
      return trusted(event) && documents.get(window) === origin ? result : notMain;
    }
    const agent = launcher.agents().find((entry) => entry.sessionId === sessionId);
    if (!agent || agent.launchSeq === undefined) return { ok: false, reason: 'not_found' };
    if (agent.running) return { ok: false, reason: 'running' };
    if (agent.resumable !== true) return { ok: false, reason: 'not_resumable' };
    const window = mainWindow()!;
    const origin = documents.get(window);
    const result = await launcher.relaunch(sessionId, { intent: 'resume', harness: agent.harness, announce: true, seq: agent.launchSeq });
    return trusted(event) && documents.get(window) === origin ? result : notMain;
  });
  /* `row` is the agent row's newest launch and the intent that row needs
     (StartAgainRow), which the trust step's Start or Resume names when this
     run holds no tab of the agent; the sidecar refuses a launch that isn't
     the newest, or an intent that launch doesn't take. */
  ipcMain.handle(IPC.FACTORY_START_AGAIN, async (event, sessionId: unknown, row?: unknown): Promise<ResumeResult> => {
    const notMain: ResumeResult = { ok: false, reason: 'not_main_frame' };
    if (!trusted(event)) return notMain;
    if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return { ok: false, reason: 'not_found' };
    if (row !== undefined && !isStartAgainRow(row)) return { ok: false, reason: 'not_found' };
    const window = mainWindow()!;
    const origin = documents.get(window);
    const result = await launcher.startAgain(sessionId, row && { launchSeq: row.launchSeq, intent: row.intent });
    return trusted(event) && documents.get(window) === origin ? result : notMain;
  });
  /* `launch` is the agent's newest launch and its harness, which the window
     reads off the agent row (StoppedLaunch). Unlike Resume, this checks no
     exit of this run: a bring (coordinatorOnStart.ts) sends it for the
     project's coordinator that its read found Stopped, and desktop main holds
     no flow agent for a session without a tab. The launcher answers running
     while this run's tab of the agent runs, and the sidecar refuses a launch
     that doesn't take a resume, as one the user ended. */
  ipcMain.handle(IPC.FACTORY_RESUME_STOPPED, async (event, sessionId: unknown, launch: unknown): Promise<ResumeResult> => {
    const notMain: ResumeResult = { ok: false, reason: 'not_main_frame' };
    if (!trusted(event)) return notMain;
    if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return { ok: false, reason: 'not_found' };
    if (!isStoppedLaunch(launch)) return { ok: false, reason: 'not_found' };
    const window = mainWindow()!;
    const origin = documents.get(window);
    const result = await launcher.resumeStopped(sessionId, {
      launchSeq: launch.launchSeq, harness: launch.harness, ...(launch.hostedProjectId && { hostedProjectId: launch.hostedProjectId }),
    });
    return trusted(event) && documents.get(window) === origin ? result : notMain;
  });
  /* One line per bring of a project's coordinator with no click, from the
     main window's top frame alone, and only a line of the fixed shape. */
  ipcMain.handle(IPC.FACTORY_COORDINATOR_BRING_LOG, (event, value: unknown): void => {
    const line = parseCoordinatorBringLog(value);
    if (!trusted(event) || line === null) return;
    diagnostic('main.factory.launch', 'INFO', 'factory_coordinator_bring', { bring_trigger: line.trigger, project_id: line.projectId, bring: line.bring });
  });
  ipcMain.handle(IPC.FACTORY_RESTORE_CARD, (event): RestoreCard | null => {
    const scope = factoryScopeKey();
    return trusted(event) && scope !== null ? cards.read(scope) : null;
  });
  ipcMain.handle(IPC.FACTORY_RESTORE_CARD_DISMISS, (event): void => {
    const scope = factoryScopeKey();
    if (!trusted(event) || scope === null) return;
    cards.dismiss(scope);
    pushRestoreCard(mainWindow(), null, canAccess);
  });
  /* The restores one of the Project's extra folders or the Library folder
     check stopped, which a window that opens after the restore pass reads
     here. */
  ipcMain.handle(IPC.FACTORY_EXTRA_FOLDERS_UNAVAILABLE, (event): RestoreStopNotice[] => (
    trusted(event) ? launcher.extraFoldersUnavailable() : []
  ));
  ipcMain.handle(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE_DISMISS, (event, sessionId: unknown): void => {
    if (trusted(event) && typeof sessionId === 'string') launcher.dismissExtraFolderUnavailable(sessionId);
  });
  /* The notice's Retry, once the user put the folder back, took it off the
     list, or moved a config folder out of a Library folder: the restore pass
     runs again and never rejects. */
  ipcMain.handle(IPC.FACTORY_EXTRA_FOLDERS_RETRY, async (event): Promise<void> => {
    if (trusted(event)) await restoreAgain();
  });
}

/* The window's request to start an agent again for its plan's held
   approval: the agent, the launch its row named and the picks the row's
   plan_restart named, or null for one out of shape. */
export function parsePlanRestartRequest(value: unknown): PlanRestartRequest | null {
  if (!record(value) || typeof value.sessionId !== 'string' || !SESSION_ID_PATTERN.test(value.sessionId)
    || !positive(value.launchSeq)) return null;
  const picks = parsePlanRestart(value);
  return picks ? { sessionId: value.sessionId, launchSeq: value.launchSeq, effort: picks.effort, ultracode: picks.ultracode } : null;
}

/* Only the main window's top frame, on a document that can reach the
   store, asks for a plan's restart. */
export function registerFactoryPlanRestartHandler(
  restart: PlanRestartService, mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess,
): void {
  const trusted = trustedCaller(mainWindow, canAccess);
  ipcMain.handle(IPC.FACTORY_PLAN_RESTART, (event, value: unknown): Promise<PlanRestartOutcome> | PlanRestartOutcome => {
    const request = trusted(event) ? parsePlanRestartRequest(value) : null;
    return request ? restart.request(request) : { kind: 'refused' };
  });
}

/* The window's request to start a running agent again on its saved picks, or
   null for one out of shape. */
export function parsePicksRestartRequest(value: unknown): PicksRestartRequest | null {
  if (!record(value) || typeof value.sessionId !== 'string' || !SESSION_ID_PATTERN.test(value.sessionId)
    || !positive(value.launchSeq) || typeof value.now !== 'boolean') return null;
  return { sessionId: value.sessionId, launchSeq: value.launchSeq, now: value.now };
}

/* Only the main window's top frame, on a document that can reach the
   store, starts an agent again on its saved picks. */
export function registerFactoryPicksRestartHandler(
  restart: PicksRestartService, mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess,
): void {
  const trusted = trustedCaller(mainWindow, canAccess);
  ipcMain.handle(IPC.FACTORY_PICKS_RESTART, (event, value: unknown): Promise<PicksRestartOutcome> | PicksRestartOutcome => {
    const request = trusted(event) ? parsePicksRestartRequest(value) : null;
    return request ? restart.request(request) : { kind: 'refused' };
  });
}

/* Both calls are restricted to the window that showed the stopped agent.
   The preview has no typing side effects. The action reuses its bound store
   connection through each asynchronous step, including each PTY write. */
export function registerFactoryResumeHandlers(
  resume: ReturnType<typeof createAgentResume>,
  mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess,
): void {
  const trusted = trustedCaller(mainWindow, canAccess);
  ipcMain.handle(IPC.FACTORY_RESUME_PREVIEW, (event, sessionId: unknown): Promise<ResumePreview | null> | null =>
    trusted(event) && validStopSessionId(sessionId) ? resume.previewStoppedAgent(sessionId) : null);
  ipcMain.handle(IPC.FACTORY_COORDINATOR_PROMPT, (event, id: unknown, revision: unknown, prompt: unknown): Promise<ContinueResult> | ContinueResult => {
    if (!trusted(event)) return { ok: false, reason: 'not_main_frame' };
    if (!validStopSessionId(id) || typeof revision !== 'string' || typeof prompt !== 'string') return { ok: false, reason: 'stale' };
    return resume.continueStoppedAgent(id, revision, [], prompt);
  });
  ipcMain.handle(IPC.FACTORY_COORDINATOR_REPLACE, (event, id: unknown, revision: unknown, edits: unknown, replacement: unknown): Promise<ContinueResult> | ContinueResult => {
    if (!trusted(event)) return { ok: false, reason: 'not_main_frame' };
    if (!validStopSessionId(id) || typeof revision !== 'string' || !isResumeEdits(edits) || !isCoordinatorReplacement(replacement)
      || (replacement.launch !== undefined && !isLaunchOptions(replacement.launch))) return { ok: false, reason: 'stale' };
    const launch = replacement.launch;
    return resume.replaceCoordinator(id, revision, edits, !launch?.codexCheckouts ? replacement
      : { ...replacement, launch: { ...launch, codexCheckouts: expandCheckouts(launch.codexCheckouts, homedir()) } });
  });
  ipcMain.handle(IPC.FACTORY_RESUME_CONTINUE, (event, sessionId: unknown, revision: unknown, edits: unknown, reviewed: unknown = false): Promise<ContinueResult> | ContinueResult => {
    if (!trusted(event)) return { ok: false, reason: 'not_main_frame' };
    if (!validStopSessionId(sessionId) || typeof revision !== 'string' || !isResumeEdits(edits)) return { ok: false, reason: 'stale' };
    if (typeof reviewed !== 'boolean') return { ok: false, reason: 'stale' };
    return resume.continueStoppedAgent(sessionId, revision, edits, undefined, reviewed);
  });
}

/* The window's tray send. Only the main window's top frame, on a document
   that still matches the running store, may ask, and a document that changed
   while the send ran gets no outcome. */
export function registerFactoryTrayHandler(send: TraySender, mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess): void {
  handleFromMainFrame(trustedCaller(mainWindow, canAccess), mainWindow, IPC.FACTORY_TRAY_SEND, readTraySendRequest, send, mainFrameRefused);
}

/* A Sent row's Retry or Ask again, under the tray send's rules: only the
   main window's top frame, on a document that still matches the running
   store, may ask, and a document that changed while the retry ran gets no
   outcome. */
export function registerFactoryTrayRetryHandler(retry: TrayRetrier, mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess): void {
  handleFromMainFrame(trustedCaller(mainWindow, canAccess), mainWindow, IPC.FACTORY_TRAY_RETRY, readTrayRetryRequest, retry, mainFrameRefused);
}

/* A Proposed send's Reopen of a Claude Code or Codex tab writer, the check
   of its conversation before the go, and the send of its notes from a
   Codex · MindsHub or Anton writer's Chat composer, under the tray send's
   rules: only the main window's top frame, on a document that still
   matches the running store, may ask, and a document that changed while
   one ran gets no outcome. A check that may not run answers
   `not_reopened`, so the window records no go. */
export function registerFactoryTrayReopenHandlers(
  { check, reopen }: TrayReopenCalls, reopenSend: TrayTyping['reopenSend'], mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess,
): void {
  const trusted = trustedCaller(mainWindow, canAccess);
  handleFromMainFrame(trusted, mainWindow, IPC.FACTORY_TRAY_REOPEN, readTrayReopenRequest, reopen, mainFrameRefused);
  handleFromMainFrame(trusted, mainWindow, IPC.FACTORY_TRAY_REOPEN_SEND, readTrayReopenSendRequest, reopenSend, mainFrameRefused);
  handleFromMainFrame(trusted, mainWindow, IPC.FACTORY_TRAY_REOPEN_CHECK, readTrayReopenCheckRequest, check,
    (): TrayReopenCheckOutcome => ({ kind: 'not_reopened', reason: 'unavailable' }));
}

/* The window's send queue calls (send-queue.ts): its text send, its
   action on a queued item and its snapshot read. Only the main window's top
   frame, on a document that still matches the running store, may ask: any
   other caller gets `not_main_frame` and an empty snapshot, and types
   nothing. A request that doesn't read answers `unavailable`. These are the
   only way to start a text send: no sidecar route, stream event or preview
   frame reaches the queue's type. */
export function registerFactorySendQueueHandlers(
  queue: Pick<SendQueue, 'type' | 'act' | 'snapshot'>, mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess,
): void {
  const trusted = trustedCaller(mainWindow, canAccess);
  handleFromMainFrame(trusted, mainWindow, IPC.FACTORY_SEND_TYPE, readSendTypeRequest, (read) => queue.type(read), mainFrameRefused);
  handleFromMainFrame(trusted, mainWindow, IPC.FACTORY_SEND_QUEUE_ACT, readSendQueueAction, (read) => queue.act(read), mainFrameRefused);
  ipcMain.handle(IPC.FACTORY_SEND_QUEUE_SNAPSHOT, (event): SendQueueSnapshot => (
    trusted(event) ? queue.snapshot() : { queues: [], returned: [] }
  ));
}

/* A hosted agent's unsent Chat text (chat-drafts.ts), read and written only
   by the main window's top frame, on a document that still matches the
   running store. A read that fails, or a caller that may not ask, answers
   `failed`, and the window then writes nothing over the file. A write keeps
   nothing for an agent this run saw end for good (`endedForGood`, the
   launcher's): its text went with its end, and a write the window sent
   before it heard of the end must not bring it back. */
export function registerFactoryChatDraftHandlers(
  store: Pick<ChatDraftStore, 'read' | 'write'>, mainWindow: () => BrowserWindow | null,
  endedForGood: (sessionId: string) => boolean, canAccess = documentCanAccess,
): void {
  const trusted = trustedCaller(mainWindow, canAccess);
  const failed = { kind: 'failed' } as const;
  ipcMain.handle(IPC.FACTORY_CHAT_DRAFT_READ, (event, sessionId: unknown): ChatDraftRead => {
    if (!trusted(event) || typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId)) return failed;
    try {
      return { kind: 'read', text: store.read(sessionId) };
    } catch (error) {
      diagnostic('main.factory.chat_drafts', 'WARNING', 'factory_chat_draft_read_failed', error);
      return failed;
    }
  });
  ipcMain.handle(IPC.FACTORY_CHAT_DRAFT_WRITE, (event, sessionId: unknown, text: unknown): boolean => {
    if (!trusted(event) || typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId) || typeof text !== 'string') return false;
    if (endedForGood(sessionId)) return false;
    try {
      store.write(sessionId, text);
      return true;
    } catch (error) {
      diagnostic('main.factory.chat_drafts', 'WARNING', 'factory_chat_draft_write_failed', error);
      return false;
    }
  });
}

/* The send queue's snapshot, pushed to the main window while its document
   belongs to the current store. */
export function pushSendQueue(mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess): (snapshot: SendQueueSnapshot) => void {
  return (snapshot) => {
    const window = mainWindow();
    if (!window || window.isDestroyed() || !canAccess(window)) return;
    try {
      window.webContents.send(IPC.FACTORY_SEND_QUEUE_CHANGED, snapshot);
    } catch (error) {
      diagnostic('main.factory.send-queue', 'WARNING', 'factory_send_queue_push_failed', error);
    }
  };
}

/* A queued Start that began or ended, pushed to the main window while its
   document belongs to the current store. */
export function pushQueuedStart(mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess): (change: QueuedStartChange) => void {
  return (change) => {
    const window = mainWindow();
    if (!window || window.isDestroyed() || !canAccess(window)) return;
    try {
      window.webContents.send(IPC.FACTORY_QUEUED_START_CHANGED, change);
    } catch (error) {
      diagnostic('main.factory.queued-start', 'WARNING', 'factory_queued_start_push_failed', error);
    }
  };
}

/* The longest queued_at a Cancel may name, past any ISO 8601 time's length. */
const QUEUED_AT_MAX_CHARS = 64;

/* A queued_at the sidecar wrote: an ISO 8601 time. */
function isQueuedAt(value: unknown): value is string {
  return typeof value === 'string' && value.length <= QUEUED_AT_MAX_CHARS && Number.isFinite(Date.parse(value));
}

/* The window's Cancel of a queued Start, for the main window's top frame
   alone. A caller or a request this refuses cancels nothing. */
export function registerFactoryQueuedStartHandler(
  starter: Pick<QueuedStarter, 'cancel'>, mainWindow: () => BrowserWindow | null, canAccess = documentCanAccess,
): void {
  const trusted = trustedCaller(mainWindow, canAccess);
  ipcMain.handle(IPC.FACTORY_QUEUED_START_CANCEL, async (event, askId: unknown, queuedAt: unknown): Promise<CancelQueuedStartResult> => {
    if (!trusted(event) || !isAskId(askId) || !isQueuedAt(queuedAt)) return { ok: false, reason: 'failed' };
    return starter.cancel(askId, queuedAt);
  });
}

const SEND_QUEUE_CLOCK: SendQueueClock = {
  now: () => performance.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => { clearTimeout(timer); };
  },
  wall: () => new Date(),
};

let launcher: FactoryLauncher | null = null;
let launchClient: LaunchClient | null = null;
let restore: FactoryRestore | undefined;
let agentStops: AgentStops | undefined;
/* The CLIs this app starts, and the start's sweep of the ones the last run left. */
let agentProcesses: AgentProcesses | undefined;
let agentList: AgentList | undefined;
let sendQueue: SendQueue | undefined;
let queuedStarts: QueuedStarter | undefined;
/* The start again of a writer whose plan's approval the sidecar holds. */
let planRestart: PlanRestartService | undefined;
/* The signed-in store's unsent Chat text. */
const chatDrafts = new ChatDraftStore(() => factoryEditScope()?.storeRoot ?? null);

/* The protected sidecar, for the store whose document the main window shows.
   The connection stops being current when the window, its document, the store
   or the sidecar's secret changes. */
function connectFactorySidecar(mainWindow: () => BrowserWindow | null): StopConnection | null {
  const window = mainWindow();
  if (!window || window.isDestroyed() || !documentCanAccess(window)) return null;
  const document = documents.get(window);
  if (!document?.scope) return null;
  const target = launchSidecarTarget();
  if (!target) return null;
  return {
    ...target,
    storeKey: JSON.stringify([document.scope.owner, document.scope.orgId, document.scope.storeRoot]),
    current: () => mainWindow() === window && !window.isDestroyed() && documents.get(window) === document
      && documentCanAccess(window) && launchSidecarTarget()?.generation === target.generation,
  };
}

function createAppFactoryRestore(running: FactoryLauncher, client: LaunchClient, mainWindow: () => BrowserWindow | null): FactoryRestore {
  return createFactoryRestore({
    generation: () => launchSidecarTarget()?.generation ?? null,
    currentScope: factoryScopeKey,
    restorableTabs: () => client.restorableTabs(true),
    missingTranscript: missingClaudeTranscript,
    reportMissingTranscript: row => reportMissingTranscript({ fetch, sidecar: launchSidecarTarget }, row),
    holdsSession: (sessionId) => running.holdsSession(sessionId),
    queueRestore: (sessionId) => running.queueRestore(sessionId),
    relaunch: (sessionId, options) => running.relaunch(sessionId, options),
    stops: () => running.stopCount(),
    accountHome: runningAccountHome,
    commandLine: async (pid) => (await processIdentity(pid))?.commandLine ?? null,
    signalGroup,
    isAlive,
    swept: () => agentProcesses?.sweep() ?? Promise.resolve(),
    unexpectedClose: previousUnexpectedClose,
    saveCard: (scope, card) => {
      if (saveRestoreCard(scope, card) && factoryScopeKey() === scope) pushRestoreCard(mainWindow(), readRestoreCard(scope));
    },
  });
}

/* setupIPC's hook. */
export function registerFactoryLaunchIpc(mainWindow: () => BrowserWindow | null): void {
  launchClient ??= appLaunchClient();
  if (!launcher) {
    const created = createAppFactoryLauncher(mainWindow, () => agentList?.update(), launchClient);
    listenToClaudeHooks((sessionId, hook) => created.claudeHook(sessionId, hook));
    launcher = created;
  }
  const currentLauncher = launcher;
  restore ??= createAppFactoryRestore(currentLauncher, launchClient, mainWindow);
  /* Tray sends and the stops' wrap-ups type into a terminal one at a time. */
  const typingTurns = createTypingTurns();
  const wired = wireAgentList(launcher, {
    run: runClaudeAgents,
    connect: () => connectFactorySidecar(mainWindow),
    fetch: (url, init) => fetch(url, init),
    typingTurns,
  });
  agentList = wired.list;
  agentStops = wired.stops;
  const resume = createAgentResume({
    launcher: currentLauncher,
    connect: () => connectFactorySidecar(mainWindow),
    fetch: (url, init) => fetch(url, init),
    turns: typingTurns,
    missingTranscript: missingClaudeTranscript,
    stopPrevious: async (target, harness, current) => {
      await agentProcesses?.sweep();
      return stopPreviousAgent({ ...target, harness }, {
        accountHome: runningAccountHome, commandLine: async pid => (await processIdentity(pid))?.commandLine ?? null, signalGroup, isAlive,
      }, current);
    },
    deliverNonterminal: deliverNonterminalResume,
    launchContinuation: (connection, target, preview, startLine, replacement) =>
      launchNoteContinuation(connection, target, currentLauncher, preview, startLine, fetch, replacement),
  });
  registerFactoryLaunchHandlers(launcher, mainWindow, documentCanAccess, stopsEndingResumes(wired.stops, resume.cancelForStopAll));
  registerFactoryResumeHandlers(resume, mainWindow);
  planRestart = createPlanRestart({
    restart: (request) => currentLauncher.restartAgent(request.sessionId, request.launchSeq, { effort: request.effort, ultracode: request.ultracode }),
    typeWhenReady: (sessionId, launchSeq, text) => resume.typeWhenReady(sessionId, launchSeq, text, HELD_GO_HOOK_WAIT_MS),
    typed: (sessionId, launchSeq) => currentLauncher.planGoTyped(sessionId, launchSeq),
    untyped: (sessionId, launchSeq, text) => currentLauncher.planGoUntyped(sessionId, launchSeq, text),
  });
  registerFactoryPlanRestartHandler(planRestart, mainWindow);
  /* The launches belong to the account's store and not to the page, so a
     reload ends none: each step asks the launcher's own scope and no
     document. */
  const servedBy = launchClient;
  queuedStarts ??= createQueuedStarter({
    client: createQueuedStartClient({ fetch: (url, init) => fetch(url, init), sidecar: launchSidecarTarget }),
    servesMarker: () => servedBy.servesMarker(QUEUED_START_MARKER),
    launcher: currentLauncher,
    scope: () => (factoryQuitting() ? null : factoryScopeKey()),
    options: readQueuedStartOptions,
    push: pushQueuedStart(mainWindow),
  });
  registerFactoryQueuedStartHandler(queuedStarts, mainWindow);
  registerFactoryPicksRestartHandler(createPicksRestart({
    restart: (sessionId, launchSeq) => currentLauncher.restartForPicks(sessionId, launchSeq),
    terminal: (sessionId) => currentLauncher.typingTerminal(sessionId),
    typingTurns,
  }), mainWindow);
  const typing = createTrayTyping({
    fetch: (url, init) => fetch(url, init),
    sidecar: launchSidecarTarget,
    terminal: (sessionId) => currentLauncher.typingTerminal(sessionId),
    trustStep: (sessionId) => currentLauncher.runsTrustStep(sessionId),
    readAgent: (sessionId, fresh) => wired.list.read(sessionId, fresh),
    typingTurns,
    clock: TYPING_CLOCK,
    queue: {
      waiting: (sessionId) => queue.waiting(sessionId),
      fence: () => queue.fence(),
      join: (send, fence) => { queue.join(send, fence); },
    },
    quitting: factoryQuitting,
  });
  const queue = createSendQueue({
    sidecar: createSendQueueSidecar({ fetch: (url, init) => fetch(url, init), sidecar: launchSidecarTarget }),
    storeSidecar: (scope) => createSendQueueSidecar({ fetch: (url, init) => fetch(url, init), sidecar: () => storeSidecarTarget(scope) }),
    typing,
    terminal: (sessionId) => currentLauncher.typingTerminal(sessionId),
    typesFixedLine: (sessionId, text) => currentLauncher.typesFixedLine(sessionId, text),
    comesBack: (sessionId) => currentLauncher.comesBack(sessionId),
    trustStep: (sessionId) => currentLauncher.runsTrustStep(sessionId),
    readAgent: (sessionId) => wired.list.read(sessionId, false),
    clock: SEND_QUEUE_CLOCK,
    scope: factoryScopeKey,
    newRecordId: newSendRecordId,
    newAttemptId: newReleaseAttemptId,
    push: pushSendQueue(mainWindow),
  });
  sendQueue = queue;
  registerFactoryTrayHandler(typing.send, mainWindow);
  registerFactoryTrayRetryHandler(typing.retry, mainWindow);
  registerFactoryTrayReopenHandlers(createTrayReopen({
    launcher: currentLauncher, tray: typing,
    missingTranscript: missingClaudeTranscript,
    missingRollout: missingCodexRollout,
    reportMissingTranscript: evidence => reportMissingTranscript({ fetch, sidecar: launchSidecarTarget }, evidence),
    readReopenTarget: sessionId => resume.reopenTarget(sessionId),
  }), typing.reopenSend, mainWindow);
  const trayCaller = trustedCaller(mainWindow, documentCanAccess);
  handleFromMainFrame(trayCaller, mainWindow, IPC.FACTORY_TRAY_TRANSFER, readTrayTransferRequest, (read) => typing.transfer(read), mainFrameRefused);
  ipcMain.handle(IPC.FACTORY_TRAY_ANTON_RECEIPT, async (event, receipt: unknown) => {
    if (!trayCaller(event) || !isRecord(receipt) || typeof receipt.sendId !== 'string'
      || typeof receipt.sessionId !== 'string' || typeof receipt.attemptId !== 'string' || (receipt.result !== 'written' && receipt.result !== 'not_delivered')) return;
    await typing.antonReceipt({ attemptId: receipt.attemptId, sendId: receipt.sendId, sessionId: receipt.sessionId, result: receipt.result });
  });
  registerFactorySendQueueHandlers(queue, mainWindow);
  registerFactoryChatDraftHandlers(chatDrafts, mainWindow, (sessionId) => currentLauncher.endedForGood(sessionId));
}

/* A send record's new state, from the `send_record.changed` event: the send
   queue drops the text it kept for the record's Retry once the record is
   `answered` or `resolved` (send-queue.ts's recordChanged). */
export function factorySendRecordChanged(recordId: string, state: SendRecordState): void {
  sendQueue?.recordChanged(recordId, state);
}

/* A work item closed, in this window or in the sidecar alone after its PR
   merged: the Stop poll learns which of its agents' ends fall due, and when. */
export function factoryWorkItemClosed(): void {
  void agentStops?.ready();
}

/* A coordinator stopped. A pause whose text was typed leaves the Stop poll
   nothing to wait for, so the poll starts again here and learns whose process
   to end. */
export function factoryCoordinatorStopped(): void {
  void agentStops?.ready();
}

/* The notifier stream read a new snapshot, as it does at Cowork's start and
   once a project was deleted: the Stop poll learns which deleted projects'
   coordinators it still has to end, and the queued Starts read which folders
   are free. */
export function factorySnapshotRead(): void {
  void agentStops?.ready();
  void queuedStarts?.ready();
}

/* The notifier stream read an event that can free a folder or end a queue,
   which is every kind but the ones its quietEvents names. */
export function factoryEventRead(): void {
  void queuedStarts?.ready();
}

/* The newest agent-list read of a Claude Code agent this app launched, or
   null. A fresh read starts a poll and waits for the first poll after the call
   that reads the agent's config folder. */
export function readClaudeAgent(sessionId: string, fresh = false): Promise<ClaudeAgentRead | null> {
  return agentList?.read(sessionId, fresh) ?? Promise.resolve(null);
}

/* The server-started hook's first step: the sidecar keeps its token registry
   in memory, and the running agents' hooks answer 401 until their tokens
   are back. */
export async function revokeFactoryInferenceAccess(): Promise<void> {
  await launcher?.revokeInferenceAccess();
}

export async function reregisterFactoryAgentTokens(): Promise<void> {
  await launcher?.reregisterTokens(true);
}

export async function reregisterFactoryInference(): Promise<void> {
  await launcher?.reregisterInference();
}

/* The server-started hook's step after the credential hand-off, which boot
   waits on and so waits on nothing here: the restore brings back the agents
   a quit, a crash or a sign-out stopped, the agent list posts to the new
   sidecar at once rather than at its next tick, and the send queue returns
   the sends a quit, a crash or a switch left queued, at the first ready of
   each store in this app run (send-queue.ts's startRead). The queued Starts
   read their list at once, and again once the restore settled, since an agent
   it brought back can hold a folder. The hook waits for none of them:
   run() and kick() log their own failures and never reject. */
export async function restoreFactoryAgents(): Promise<void> {
  void queuedStarts?.start();
  void restore?.run().then(() => queuedStarts?.ready());
  void agentList?.kick();
  void sendQueue?.startRead().catch(() => diagnostic('main.factory.send-queue', 'WARNING', 'factory_send_queue_start_read_failed'));
  await agentStops?.ready();
}

/* Drops the kept Terminal output of one agent's exited Claude Code tab in
   the current store once the sidecar deleted its records, after a row's
   Delete records… (FactoryLauncher's forgetExitedTerminals). */
export function forgetExitedFactoryTerminals(sessionId: string): void {
  launcher?.forgetExitedTerminals(sessionId);
}

/* Drops one agent's unsent Chat text in the current store: when it ended for
   good, and once the sidecar deleted its records. A failure leaves the
   text, with a diagnostic. */
export function dropFactoryChatDraft(sessionId: string): void {
  try {
    chatDrafts.drop(sessionId);
  } catch (error) {
    diagnostic('main.factory.chat_drafts', 'WARNING', 'factory_chat_draft_drop_failed', error);
  }
}

/* The stores whose Done agents' unsent Chat text this run dropped. */
const doneChatDraftsDropped = new Set<string>();

/* Drops the unsent Chat text of each agent whose row is Done in the store at
   `storeRoot`, at the store's first snapshot in this run, since an agent can
   reach Done without this run seeing it end, as when a restore gives up or
   the agent ended in an earlier run. A failure leaves the text, with a
   diagnostic, and the store's next snapshot tries again. */
export function dropDoneFactoryChatDrafts(storeRoot: string, sessions: readonly NotificationSession[]): void {
  if (doneChatDraftsDropped.has(storeRoot)) return;
  try {
    dropStoreChatDrafts(storeRoot, new Set(sessions.filter((session) => session.state === 'done').map((session) => session.session_id)));
    doneChatDraftsDropped.add(storeRoot);
  } catch (error) {
    diagnostic('main.factory.chat_drafts', 'WARNING', 'factory_chat_drafts_done_drop_failed', error);
  }
}

/* Drops the kept Terminal output of each of `owner`'s exited Claude Code tabs
   in every store, after a Delete all, which covers every store of the
   account (FactoryLauncher's forgetAllExitedTerminals). */
export function forgetOwnersExitedFactoryTerminals(owner: string): void {
  launcher?.forgetAllExitedTerminals((scope) => isOwnersLauncherScope(scope, owner));
}

/* The main window's closed hook. */
export async function stopFactoryAgents(): Promise<void> {
  /* A quit types nothing more and reports nothing: the sidecar's quit
     receipt returns each queued tray send. */
  sendQueue?.stop();
  queuedStarts?.stop();
  agentStops?.clear();
  agentList?.stop();
  await launcher?.stopAll();
}

/* Sign-out's and the account and organization switches' step: every hosted
   agent stops as a quit stops it and keeps its row, so the account's next
   start brings it back. */
export async function stopFactoryAgentsKeepingRows(): Promise<void> {
  /* An agent that stops can free a folder, and no queued Start takes it for
     an account that is leaving. */
  queuedStarts?.stop();
  /* Each queue drains first, while the sidecar still serves the account
     whose sends they are: the drain reaches that store through the running
     sidecar, even when the account record already names the next account. */
  await sendQueue?.drainForSwitch();
  await launcher?.stopAll({ keepRows: true });
}

/* The organization switch's step when the switch fails after its agents
   stopped: the sidecar kept running, so a new restore pass brings them back.
   It leaves alone every agent still running, and never rejects. The drain
   before the stop left each queued text's words to its store's next start
   read, which no sidecar ready runs now, so the send queue runs it here and
   the words come back to their box in this run. */
export function restoreFactoryAgentsAgain(): Promise<void> {
  void sendQueue?.startRead().catch(() => diagnostic('main.factory.send-queue', 'WARNING', 'factory_send_queue_start_read_failed'));
  void queuedStarts?.start();
  return (restore?.again() ?? Promise.resolve()).then(() => { void queuedStarts?.ready(); });
}

/* Whether a hosted agent's CLI this app started, `claude` or `codex`, still
   runs, in any scope. */
export function factoryAgentsRunning(): boolean {
  return launcher?.cliRunning() ?? false;
}

/* How long the quit dialog waits for the restorable list's titles. The quit
   shows no dialog until the list is in, and a sidecar that holds the read
   would hold it for the read's whole CALL_TIMEOUT_MS. */
export const QUIT_LIST_WAIT_MS = 2_000;

/* The quit dialog's list: the current store's running hosted agents that
   the restorable list holds, so they come back at the next open, each with
   its work item's title or the coordinator's project label, and a count of
   the running agents the list leaves out, as a Stopped agent. Without the
   list within QUIT_LIST_WAIT_MS, nothing tells the two apart, so every
   running agent shows, with neither title nor label. The named agents'
   rows also count the asks that wait as kept cards after the quit
   (sumKeptOnQuit). */
export function factoryQuitAskAgents(): Promise<QuitAskAgents> {
  return quitAskAgents(launcher, launchClient);
}

/* The restorable list, or no list once QUIT_LIST_WAIT_MS passes. */
async function restorableWithin(client: Pick<LaunchClient, 'restorableTabs'>): Promise<RestorableTabsResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<RestorableTabsResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, status: null }), QUIT_LIST_WAIT_MS);
  });
  try {
    return await Promise.race([client.restorableTabs(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/* The kept-card counts of `rows` summed, or null when no row carries one or
   every count is 0, so the dialog shows no line. */
export function sumKeptOnQuit(rows: readonly Pick<RestorableTab, 'kept_on_quit'>[]): KeptOnQuit | null {
  const counted = rows.flatMap((row) => (row.kept_on_quit ? [row.kept_on_quit] : []));
  const kept = counted.reduce((sum, count) => ({
    plans: sum.plans + count.plans, questions: sum.questions + count.questions, requests: sum.requests + count.requests,
  }), { plans: 0, questions: 0, requests: 0 });
  return kept.plans + kept.questions + kept.requests > 0 ? kept : null;
}

export async function quitAskAgents(running: Pick<FactoryLauncher, 'agents'> | null, client: Pick<LaunchClient, 'restorableTabs'> | null): Promise<QuitAskAgents> {
  const agents = (running?.agents() ?? []).filter((agent) => agent.running);
  if (agents.length === 0) return { agents: [], stoppedCount: 0, kept: null };
  const listed = client ? await restorableWithin(client) : null;
  const rows = listed?.ok ? new Map(listed.tabs.map((row) => [row.session_id, row])) : null;
  const named: QuitAskAgent[] = [];
  const namedRows: RestorableTab[] = [];
  let stoppedCount = 0;
  for (const agent of agents) {
    const row = rows?.get(agent.sessionId);
    if (rows !== null && row === undefined) {
      stoppedCount += 1;
      continue;
    }
    const { flowAgent } = agent;
    if (!isOneOf(FLOW_AGENTS, flowAgent)) continue;
    named.push({ flowAgent, name: agent.name, workItemTitle: row?.work_item_title ?? null, projectLabel: row?.project_label ?? null });
    if (row) namedRows.push(row);
  }
  return { agents: named, stoppedCount, kept: sumKeptOnQuit(namedRows) };
}
