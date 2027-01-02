import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { diagnostic } from '../../shared/diagnostics';
import {
  COWORK_SESSION_FOLDER_ENV, isWorktreesFolderUnavailable,
  AUTO_DECLINED, CLAUDE_EFFORT_LEVELS, CLAUDE_TRUST_WAIT_MARKER, CODEX_START_LINE_SHELL, proposesFirstAgent, type FlowAgent, type ServiceHarness,
  type ClaudeTrust, type ClaudeTrustWaitFolder,
  type GoCheckAnswer,
  type HostedHarness,
  type HostedTabSpawned,
  type HostedTabExit,
  type HostedTraySendAnswer,
  WRAP_UP_TEXT,
  type CoworkTools,
  type LaunchFailedReason,
  type PermissionModeFlag,
  type PlanRestart,
  type PluginSkill,
  type RefusedSkill,
  type RelaunchIntent,
  type SessionCloseEnd,
  type TelemetryChoice,
  type TrayRetryNote,
} from '../../shared/factory-contract';
import { makesBranch, type BranchCheckAnswer, type BranchTarget } from '../../shared/factory-branch';
import { codexFolderSetting, codexRecommendation, effectiveClaudeMode, permissionAgent, type CodexSetting, type PermissionAgent } from '../../shared/factory-permission';
import type {
  CodexCheckout, EndAgentResult, HeldBranch, HeldSetup, HostedAgentInfo, HostedAgentStatus, LaunchOptions, LaunchRefusal, LaunchResult,
  LibraryFolderOverlap, MindsHubNotice, RestoreStopNotice, ResumeFailure, ResumeResult, SetupAction, StartAgainIntent, StartAgainRow, StoppedLaunch,
  TerminalChunk,
  TerminalPage,
  TerminalSize,
} from '../../shared/factory-launch';
import type { LaunchCheck, LaunchCheckContext } from '../../shared/factory-launch-checks';
import {
  WORKTREE_UNREACHABLE, refusedPortName, writesCode, type WorktreeAuthority, type WorktreeCall, type WorktreeCallRefused, type WorktreeOpening,
  type WorktreePreview, type WorktreeTarget,
} from '../../shared/factory-worktree';
import type { PtyHostForeground } from '../../shared/user-terminal';
import { normalizeLocale, type SupportedLocale } from '../../shared/i18n/locales';
import type { ClaudeProcess } from './agent-list';
import type { ProcessRow } from '../server-os';
import type { AgentProcesses } from './agent-processes';
import { STOP_PROMPT_NOT_TYPED, typeStopPrompt, type CleanupHolder, type StoppedCoordinator, type StoppedProcessEnd, type StopTerminal } from './agent-stop';
import { RESUME_INPUTS } from '../../shared/factory-resume';
import { terminalHold } from './terminal-hold';
import { claudeAsks, gateHolds } from './ask-rules';
import type { FactoryBranch } from './branch';
import type { LaunchPreflight, ShellRead } from './launch-checks';
import { MindsHubLaunchError, mindsHubConfigEnvironment, type TerminalToken } from '../coding-anthropic';
import { mindshubConfigDir } from '../coding-resume';
import { TERMINAL_ENV, withWorktreePorts } from './launch-env';
import {
  relaunchNoReason, sidecarTakesConfigDir, type CallResult, type GoCheckNo, type LaunchClient, type QueuedGoAnswer, type ReopenResult,
  type TokenHashes,
} from './launch-client';
import { parseTraySendAnswer } from './tray-send';
import {
  claudeAddDirs, claudeTrustReadings, findTrustRoots, trustedFolders, trustedRoots, trustWaitFolders, trustWaitOrder,
  type FoundRoot, type GitRoots, type LaunchWorktree, type TrustedRoots, type TrustWaitInput, type TrustWrite,
} from './claude-trust';
import { ARGS_REFUSAL_REASONS, buildClaudeArgs, claudeBypassAvailable, type ClaudeArgsInput, type UltracodeCarrier } from './launch-args';
import {
  buildCodexArgs, buildCodexResumeArgs, codexAskFirstArgs, codexPermissionsCommand, codexTrustArgs, type CodexArgsResult, type CodexSessionInput,
} from './codex-args';
import {
  codexCheckoutChecks, codexCheckoutConfigChecks, codexConfigChecks, type CodexFolderTrust, type CodexLaunchConfig, type CodexRefFolder,
  type CodexTabFolder,
} from './codex-config';
import type { CodexRulesRequest, CodexRulesWrite } from './codex-rules';
import type { CodexHookTrust, CodexHookTrustRequest } from './codex-hook-trust';
import {
  autoModeDisabled, claudeConfigLocations, factoryPluginDisabled, isLinearOrGitHubServer, launchHooksMayBeOff, scopedDefaultModes,
  withClaudeConfigDir, type ClaudePermissionKeys, type ConfigFiles, type LaunchHookSources,
} from './permission-keys';
import {
  buildMcpConfig,
  buildPluginManifest,
  buildTokensFile,
  capabilityTokenHashes,
  sessionFilePaths,
  sessionFolderPath,
  type CapabilityTokens,
  type SessionFilePaths,
  type SessionFolderContents,
  type SessionFolderRewrite,
  type SessionFolderWrite,
} from './session-files';
import { buildRelaunchArgs } from './resume-args';
import type { AgentRestart, HeldGoStart } from './plan-restart';
import type { TranscriptMode } from './transcript-mode';
import { readFooterMode, screenOf, type ScreenRead, type ScreenSnapshot, type ScreenUnread } from './claude-screen';
import {
  NO_AGENT_FOLDERS, agentConfigCheck, buildSessionSettings, launchEditRules, memoryFolderReachesConfig, refusedEditRules, type AgentFolders,
  type SessionTelemetry,
} from './session-settings';
import { TerminalBuffer } from './terminal-buffer';
import { mayTakeBack, type EditorMode, type PendingTools, type PromptInput, type RedirectCounter, type SendContext, type TakeBackKey } from './redirects';
import { RESTORE_WATCHES_MAX, type RestoreArm, type RestoreReportKind } from './restore-watch';
import type { ClaudeHookSeen } from './cowork-hook';
import { ENTER_WRITE_WINDOW_MS } from './hook-relay';
import type { TerminalWriteReceipt, TypingClock, TypingHarness, TypingTarget } from './terminal-typing';
import type { PrepareRequest, PrepareResult, ReleaseResult, WorktreesFailure, WorktreesResult, WorktreesSuccess } from './worktrees';
import { coworkToolsFor, type SideloadDelivery, type SweepLaunch } from './worktree-sideload';

/*
 * The Claude Code launch on a go. For a writing hand-off, the window supplies
 * the exact approval to record with the branch. Every launch reads its pick
 * and start line from the resulting sidecar record. In order, a launch
 * runs the checks, makes the work item's branch at the first start of an
 * agent that writes code, asks the sidecar whether the go is recorded and unused
 * (a yes marks it used and writes session.launching), registers the session's
 * token hashes, prepares its worktrees, writes its folder and spawns `claude`
 * in the pty host, then records the tab-to-session row. A step that fails
 * after the yes undoes what ran and tells the sidecar, which ends the launch
 * and reopens the ask, so one go starts at most one process.
 *
 * Each chunk the user types into a running agent's Terminal also goes to the
 * redirect counter (redirects.ts), which forgets the session's input when its
 * process starts and when it exits. The start line goes in as an argument.
 * Cowork writes into the pty in two places, each write with the host's
 * receipt, one at a time in a queue per tab: typingTerminal for a tray send
 * the user clicked, and stopTerminal's stop keys. A tray send's words and its
 * Enter reach the counter as Cowork's own as they go to the host, in order
 * with the user's keys, so they never count as the user's redirect. When the
 * host answers that the pty never took the Enter, or no receipt came, the
 * counter reads Cowork's words as still in the prompt until a prompt the
 * writer reports shows otherwise (coworkEnterRefused). A stop key reaches
 * the counter as a key Cowork pressed for the user when it joins the queue,
 * so a tray send typing ahead of it stops. Typing reaches a running agent
 * whose tab the user closed, since closing the tab leaves its process
 * running.
 *
 * At the process's exit the launcher revokes the tokens at once and clears
 * the row's pid. A process that a signal or a non-zero code ends without
 * Cowork asking keeps its worktrees, and its page offers Resume, which
 * relaunches the conversation in the same Terminal; End agent releases them.
 * A clean exit 0, as `/exit` makes, releases them as a stop Cowork asks for
 * does, since the sidecar reads it as the agent's end. A stop Cowork asks for
 * releases them, unless Cowork quits, signs out or switches accounts, which
 * keep the row open for the next start. Closing the agent's tab calls nothing here:
 * the process keeps running, and its output stays in a bounded buffer the page
 * replays when it mounts again.
 *
 * A relaunch (restore.ts after Cowork closed, Resume after the process's own
 * exit, or a reopen after End) asks the sidecar for a new launch of the same
 * session, registers new tokens, rewrites the session folder in place and
 * starts `claude --resume` with no start line, so no turn starts until the
 * user types. A relaunch that fails after the sidecar's answer closes that
 * launch with an exit receipt and keeps the folder and the worktrees. One
 * whose answer was lost leaves alone the newer launch the sidecar may have
 * written: the next start's restore pass lists and relaunches it, and a
 * relaunch the sidecar refuses for naming an older launch asks once more,
 * naming the newest launch the refusal names. A restore, which opens no page,
 * tells the window once its row is confirmed, so a page already open reads
 * the agent again.
 *
 * End agent stops nothing until the sidecar records the end. Then a running
 * `claude` gets a hang-up and up to CLAUDE_EXIT_WAIT_MS to exit, since its
 * SessionEnd hooks can still write into the worktree, then SIGKILL to its
 * process group, and only then are its worktrees released. A quit during that
 * wait waits for it too, as it waits for an End still on its way to the
 * sidecar. releaseFactoryWorktrees (worktrees.ts) sends no release while
 * Cowork quits, so the quit saves the release for the next run. A tab that
 * stopped for the quit kept its worktrees for a restore; once the sidecar
 * holds its end, from End or from a launch_ended answer to its row, they go
 * the same way. A launch the user ends before its tab is confirmed stops at
 * its next step and undoes what ran without telling the sidecar the launch
 * failed, since the sidecar already holds the end. End also drops a launch
 * failure still queued for the agent, which the sidecar refuses once the end
 * closed the launch. Once the sidecar holds the end, a release that no running
 * tab sends names no launch, and the sidecar resolves the launch the end
 * closed.
 */

/* A message from the pty host (coding-pty-host.ts). */
export type PtyHostMessage =
  | { readonly type: 'started'; readonly pid: number }
  /* `size`: the pty's size when claude wrote the data; an older host omits it. */
  | { readonly type: 'data'; readonly data: string; readonly size?: TerminalSize }
  /* `signal`: the signal that ended claude, when one did; node-pty then
     reports exitCode 0. */
  | { readonly type: 'exit'; readonly exitCode: number; readonly signal?: number }
  | { readonly type: 'error'; readonly reason: string; readonly where: string }
  /* A receipted write's answer: when the key reached the pty, false when it
     didn't, or null when a failed write may have reached it. */
  | { readonly type: 'write-receipt'; readonly receiptId: string; readonly writtenAt: string | false | null }
  /* A terminal tab's close check answer. */
  | { readonly type: 'process'; readonly requestId: string; readonly foreground: PtyHostForeground }
  /* A screen read's answer: the mirror's rows, or null with why: the host
     has no mirror, its mirror went, or its answer wasn't well formed, which
     reads as no mirror. */
  | {
    readonly type: 'screen'; readonly requestId: string; readonly screen: ScreenSnapshot | null;
    readonly unread: Exclude<ScreenUnread, 'timeout' | 'host_gone'> | null;
  }
  /* The restore watch saw the input box hold a send's message again, or
     Claude Code's "Operation stopped by hook" row under its entry
     (restore-watch.ts): the watch's id, what it saw, and when the mirror got
     the chunk that drew it, in epoch milliseconds. */
  | { readonly type: 'restored'; readonly id: string; readonly kind: RestoreReportKind; readonly at: number };

/* Desktop main's word on the host's restore watches: the sidecar closed a
   send for good (`unwatch`), or a UserPromptSubmit hook of the writer's started at
   `startedAt` (epoch milliseconds) for a prompt whose first line's letters
   and digits are `head` (`hook`). */
export type RestoreWatchUpdate =
  | { readonly kind: 'unwatch'; readonly id: string }
  | { readonly kind: 'hook'; readonly startedAt: number; readonly head: string };

/* The program the pty runs: an agent's claude or codex, or a terminal tab's
   shell. */
export interface PtyStartRequest {
  /* An agent tab's harness, whose screen reader checks Cowork's Enter
     (pty-host-screen.ts). The user's own shell names none. */
  readonly harness?: HostedHarness;
  readonly cliPath: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly cols: number;
  readonly rows: number;
}

/* A request to the pty host (coding-pty-host.ts). */
export type PtyHostRequest =
  /* `screen` asks the host to mirror the screen (claude-screen.ts). Only an
     agent's start asks, never a terminal tab's. */
  | ({ readonly type: 'start'; readonly screen?: HostedHarness } & PtyStartRequest)
  | { readonly type: 'write'; readonly data: string }
  /* `restore` arms the restore watch of the message this write starts
     typing, once the pty took it (restore-watch.ts). `enter` marks Cowork's
     Enter, which the host refuses while its mirror shows a dialog
     (pty-host-screen.ts). The host writes nothing at or after `expiresAt`. */
  | {
    readonly type: 'write'; readonly data: string; readonly receiptId: string; readonly expiresAt: number; readonly restore?: RestoreArm;
    readonly enter?: true;
  }
  | { readonly type: 'resize'; readonly cols: number; readonly rows: number }
  | { readonly type: 'process'; readonly requestId: string }
  | { readonly type: 'screen'; readonly requestId: string }
  | { readonly type: 'restore-unwatch'; readonly id: string }
  | { readonly type: 'restore-hook'; readonly startedAt: number; readonly head: string }
  | { readonly type: 'kill' };

/* One pty host process, which runs one `claude`. */
export interface PtyHost {
  start(request: PtyStartRequest): void;
  /* The user's keys from the window, with no receipt. */
  write(data: string): void;
  /* Cowork's own write, such as a stop key or a tray send's parts, which the
     host answers with a receipt. `restore` arms the host's restore watch for
     the message a tray send's write starts typing (restore-watch.ts).
     `enterBy` marks a tray send's Enter, which the host answers false
     without writing while its mirror shows a dialog, since a lone Enter
     there would answer it, and gives the time, in milliseconds since the
     epoch, from which the host refuses it the same way. */
  writeWithReceipt(data: string, restore?: RestoreArm, enterBy?: number): Promise<TerminalWriteReceipt>;
  /* The screen as the host's headless mirror renders it once every chunk the
     host got so far is parsed and no frame Claude Code draws is open
     (pty-host-screen.ts), or why there is none (claude-screen.ts). */
  readScreen(): Promise<ScreenRead>;
  /* Updates the host's restore watches. */
  updateRestoreWatch(update: RestoreWatchUpdate): void;
  resize(cols: number, rows: number): void;
  /* Stops the pty, so `claude` gets SIGHUP, and keeps the host process, so
     claude's exit message can still arrive. */
  hangUp(): void;
  /* Stops the pty, so `claude` gets SIGHUP, then the host process. */
  stop(): void;
  onMessage(listener: (message: PtyHostMessage) => void): void;
  /* The host process ended, with or without an exit message before. */
  onGone(listener: () => void): void;
}

export interface PermissionKeysRequest {
  readonly workingFolder: string;
  readonly mainCheckoutRoot: string | null;
  readonly env: Readonly<Record<string, string>>;
}

/* Where Claude Code reads a tab's editor mode: the permission keys' folders
   and env, and the settings file Cowork passes `claude` with --settings. */
export interface EditorModeRequest extends PermissionKeysRequest {
  readonly flagSettingsFile: string;
}

export type LauncherEvent =
  | { readonly type: 'status'; readonly sessionId: string }
  | { readonly type: 'opened'; readonly agent: HostedAgentInfo }
  /* A relaunch that opens no page, as a restore at the start, has its row
     confirmed, so a page already open for the agent reads it again. */
  | { readonly type: 'relaunched'; readonly sessionId: string }
  | { readonly type: 'data'; readonly sessionId: string; readonly chunk: TerminalChunk }
  /* `resumable`: a signal or a non-zero code ended the process without
     Cowork asking, so the page offers Resume. */
  | { readonly type: 'exit'; readonly sessionId: string; readonly exitCode: number | null; readonly resumable: boolean }
  /* One of the Project's extra folders, or the Library folder check,
     stopped a restore, and the agent stays restorable. Only the window hears
     the folders. */
  | { readonly type: 'extra_folder_unavailable'; readonly notice: RestoreStopNotice };

// An orderly quit can happen while another account owns the sidecar. Keep
// only the sidecar operations required to finish that account's cleanup.
// These records contain neither credentials nor terminal output.
export interface LaunchRecovery {
  readonly scope: string;
  readonly sessionId: string;
  readonly operation:
    | { kind: 'revoke'; seq: number }
    | { kind: 'release'; seq?: number; codexWorktree?: string }
    | { kind: 'failure'; reason: LaunchFailedReason; askId?: string; expectedOpenedSeq?: number; folder?: string }
    | { kind: 'unconfirmed'; askId: string; openedSeq: number; seq?: number }
    | { kind: 'row'; seq?: number; spawn: HostedTabSpawned | null; visible: boolean | null; exit: HostedTabExit | null };
}

/* What a Codex tab's launch reads and writes besides a Claude Code tab's. */
export interface CodexLaunchDeps {
  /* readCodexLaunchConfig() in codex-config.ts: Codex's system file and the
     user's config.toml, with the folder's trust and its project file when
     `folder` names the tab's folder or the worktree the go will make at a
     ref, or null when a file can't be read. */
  readonly config: (env: Readonly<Record<string, string>>, folder: CodexTabFolder | CodexRefFolder | null) => Promise<CodexLaunchConfig | null>;
  /* readCodexCheckoutTrust() in codex-config.ts: Codex's trust for each
     main checkout root, or null when the system file or config.toml can't
     be read. */
  readonly checkoutTrust: (env: Readonly<Record<string, string>>, roots: readonly string[]) => Promise<readonly CodexFolderTrust[] | null>;
  /* readCodexHookTrust() in codex-hook-trust.ts: whether the tab's Codex
     trusts Cowork's hooks, as Codex answers it. */
  readonly hookTrust: (request: CodexHookTrustRequest) => Promise<CodexHookTrust>;
  /* Installs <cowork home>/bin/cowork-otel-headers (hook-shim.ts). */
  readonly installHeadersHelper: (accountHome: string) => void;
  /* Installs <cowork home>/bin/cowork-codex-shell, the shell check's
     helper (installCodexShellHelper() in hook-shim.ts). */
  readonly installShellHelper: (accountHome: string) => void;
  /* writeCodexRules() in codex-rules.ts. */
  readonly writeRules: (request: CodexRulesRequest) => Promise<CodexRulesWrite>;
}

export interface FactoryLauncherDeps {
  readonly recovery?: { load(): LaunchRecovery[]; save(records: LaunchRecovery[]): boolean | void };
  /* A Claude Code relaunch whose answer carries a held approval of the
     agent's plan started its process: the go's line types once its hooks
     are ready (plan-restart.ts). */
  readonly heldPlanGo?: (start: HeldGoStart) => void;
  readonly client: LaunchClient;
  readonly currentScope: () => string | null;
  readonly generation: () => string | null;
  /* The launch checks for `harness`'s CLI, Claude Code when absent; with a
     context, those that depend on the start's project and agent too. With
     `fresh`, the login shell is read again rather than taken from the
     cached read (runLaunchPreflight() in launch-checks.ts). */
  readonly preflight: (harness?: HostedHarness, context?: LaunchCheckContext, shellRead?: ShellRead) => Promise<LaunchPreflight>;
  /* The checks that depend on the start's project and agent alone. */
  readonly projectChecks: (context: LaunchCheckContext) => Promise<readonly LaunchCheck[]>;
  /* Installs <cowork home>/bin/cowork-send-gate, which a Claude Code tab runs
     before each SendMessage (installSendGateHelper() in hook-shim.ts). */
  readonly installSendGate: (accountHome: string) => void;
  /* Absent, a Codex go fails before anything is written. */
  readonly codex?: CodexLaunchDeps;
  /* The account data root of the running sidecar, or null. */
  readonly accountHome: () => string | null;
  /* The running sidecar's port, for the telemetry endpoint. */
  readonly sidecarPort: () => number | null;
  /* The work item branch routes (branch.ts). */
  readonly branch: FactoryBranch;
  /* An older approval without a bound branch operation cannot start a writer by default. */
  readonly launchable?: (agent: FlowAgent) => boolean;
  readonly prepareWorktrees: (request: PrepareRequest) => Promise<PrepareResult>;
  readonly releaseWorktrees: (sessionId: string, launchSeq?: number) => Promise<ReleaseResult>;
  readonly mainCheckoutRoot: (workingFolder: string, env: Readonly<Record<string, string>>) => Promise<string | null>;
  /* Claude Code folder trust (claude-trust.ts): what git says of a folder,
     the write of trust into a Claude Code config file, and the files the
     read after the write opens, the disk's when absent. */
  readonly claudeTrust: {
    readonly gitRoots: (folder: string, env: Readonly<Record<string, string>>) => Promise<GitRoots | null>;
    /* The realpath trust roots compare and key by (TrustRootDeps.realpath):
       the native one, which answers the disk's own spelling, as Claude Code
       keys a folder. */
    readonly realpath: (path: string) => Promise<string>;
    readonly record: (configFile: string, roots: readonly string[]) => Promise<TrustWrite>;
    readonly files?: ConfigFiles;
    /* The platform `record` writes on, process.platform when absent. */
    readonly platform?: NodeJS.Platform;
  };
  readonly readPermissionKeys: (request: PermissionKeysRequest) => Promise<ClaudePermissionKeys>;
  readonly telemetryChoice: (env: Readonly<Record<string, string>>, hostedProjectId?: string) => Promise<TelemetryChoice>;
  /* Without a local settings check, a missing terminal's cause is unknown. */
  readonly settingsPredateStart?: (accountHome: string, sessionId: string) => Promise<boolean>;
  readonly writeFolder: (paths: SessionFilePaths, contents: SessionFolderContents) => Promise<SessionFolderWrite>;
  /* Rewrites a relaunched agent's existing folder in place, or makes it
     when it is missing (rewriteSessionFolder in session-files.ts). */
  readonly rewriteFolder: (paths: SessionFilePaths, contents: SessionFolderContents) => Promise<SessionFolderRewrite>;
  readonly removeFolder: (folder: string) => Promise<void>;
  /* Cowork's skills and MCP entry in the folder the sidecar made for the
     agent, under disableSideloadFlags (worktree-sideload.ts). */
  readonly sideload: SideloadDelivery;
  /* Puts a relaunched agent's missing worktrees back at their recorded paths
     (restoreFactoryWorktrees in worktrees.ts). `signal` aborts the call when
     a quit or a sign-out stops the relaunch. */
  readonly restoreWorktrees: (sessionId: string, maySend: () => boolean, signal?: AbortSignal) => Promise<WorktreesResult>;
  /* Whether a directory is at `path`. It rejects when the path can't be
     read, which is not an answer that the folder is gone. */
  readonly folderExists: (path: string) => Promise<boolean>;
  /* `path` with every link resolved, keeping each component's spelling as
     the sidecar's Path.resolve() does, so a case-insensitive disk's other
     spelling of a name reads the same. It rejects when a component is
     missing or can't be read. */
  readonly realpath: (path: string) => Promise<string>;
  /* The newest permission mode the conversation's transcript records
     (lastPermissionMode in transcript-mode.ts). */
  readonly transcriptPermissionMode: (harnessSessionId: string, env: Readonly<Record<string, string>>) => Promise<TranscriptMode>;
  readonly mintTokens: () => CapabilityTokens;
  readonly inferenceIdentityReady?: () => boolean;
  readonly prepareHostedClaude?: (request: {
    sessionId: string; cwd: string; env: Readonly<Record<string, string>>;
  }) => Promise<{ lease: TerminalToken; env: Readonly<Record<string, string>>; telemetryChoice: TelemetryChoice }>;
  /* Whether Claude Code's first-run setup is still to come in the shared
     MindsHub config folder (hostedClaudeSetupUnfinished in coding-resume.ts). */
  readonly hostedSetupUnfinished?: () => Promise<boolean>;
  readonly importHostedTranscript?: (input: {
    cwd: string; harnessSessionId: string; env: Readonly<Record<string, string>>; stopped: () => boolean;
  }) => Promise<void>;
  readonly newUuid: () => string;
  readonly forkPtyHost: () => PtyHost;
  /* SIGSTOP or SIGCONT to a writer's process group and to the groups of the
     commands it runs, and whether they were sent. */
  readonly signalWriter: (pid: number, signal: 'SIGSTOP' | 'SIGCONT') => boolean | Promise<boolean>;
  readonly writerGroupStopped: (pid: number) => Promise<boolean | null>;
  /* SIGKILL to the process group `pid` leads. The pty host starts `claude` as
     its own session's leader, so the group holds claude and what it started. */
  readonly killProcessGroup: (pid: number) => void;
  /* `pid` and every process descended from it, `pid` first, or null when
     they can't be read (server-os.ts's processTree). Claude Code starts each
     Bash command in a session of its own, which the group kill misses. */
  readonly processTree?: (pid: number) => Promise<readonly ProcessRow[] | null>;
  /* Ends a tree processTree read: SIGTERM, then SIGKILL past `graceMs`, or
     SIGKILL at once without one (server-os.ts's endProcesses). */
  readonly endProcesses?: (tree: readonly ProcessRow[], graceMs?: number) => Promise<void>;
  /* The record of the CLIs this app starts, and the start's sweep of the
     ones the last run left, which every spawn waits for. */
  readonly agentProcesses?: Pick<AgentProcesses, 'sweep' | 'started' | 'exited'>;
  readonly redirects: Pick<RedirectCounter,
    'input' | 'forget' | 'pause' | 'promptInput' | 'keyAgeMs' | 'inputMark' | 'keysSince' | 'stopKeysSince' | 'userKeysSince' | 'coworkEnterRefused'
    | 'coworkWordsPressedOut' | 'watchTakeBack' | 'resize' | 'submitHeld' | 'toolPending' | 'pendingTools' | 'hooksSeen' | 'coworkEnterSent'>;
  /* The editor mode Claude Code's settings set for a tab (editor-mode.ts). */
  readonly readEditorMode: (request: EditorModeRequest) => Promise<EditorMode>;
  readonly quitting: () => boolean;
  readonly emit: (event: LauncherEvent) => void;
  /* Called when the session's current tab ended outside a quit or a stop
     that keeps its row, with `comesBack` as comesBack() reads the tab, and
     when End agent ended the agent, with false, once the sidecar recorded
     the end. While the agent comes back, as a trust step's Start or Resume
     brings it back, its send queue (send-queue.ts) keeps its items and the
     Chat keeps its unsent text (chat-drafts.ts). Otherwise the queue drains
     and the text goes. A call may repeat for one end. */
  readonly agentEnded?: (sessionId: string, comesBack: boolean) => void;
  /* Called when a `claude` spawns or exits, so the agent-list poll
     (agent-list.ts) starts and stops with them. */
  readonly claudeProcessesChanged?: () => void;
  readonly startTimeoutMs?: number;
  readonly claudeExitWaitMs?: number;
  /* The first wait before a writer's held keys ask for its folder again. */
  readonly inputRetryMs?: number;
  readonly now?: () => number;
  /* The wall clock, in ms since the epoch, that a quitting exit receipt's
     `hung_up_at` reads; Date.now() when absent. `now` is monotonic, so it
     can't stamp a time the sidecar compares with its own. */
  readonly wallNow?: () => number;
}

/* A running agent's terminal, for Cowork's own typing. */
export interface TypingTerminal extends TypingTarget {
  /* The harness the tab runs, as StopTerminal names it. tray-send.ts keys
     its screen and agent-list checks on it, and types nothing when the
     sidecar's answer names another. */
  readonly harness: TypingHarness;
  /* What the user's prompt holds (redirects.ts). The terminal adds its
     launch's permission mode to the send's context. */
  promptInput(context: SendContext): PromptInput;
  /* How long ago the last thing came in this tab that Send now's screen
     answer waits KEY_ECHO_MS after (redirects.ts's keyAgeMs), in
     milliseconds on the monotonic clock. */
  keyAgeMs(): number;
  /* HostedTab.planGo, or null: the command a plan's approval types first. */
  planGoCommand(): string | null;
  /* Cowork submitted that command, so a later approval types none. */
  planGoTyped(): void;
  /* HostedTab.readFolders. */
  readFolders(): readonly string[];
  /* Calls `onKey` with each key in this tab from Cowork's next Enter on,
     its time, kind and, for a key that may take Cowork's message back into
     the input, the screen right before it (redirects.ts's watchTakeBack).
     Returns the unwatch. */
  watchTakeBack(onKey: (key: TakeBackKey) => void): () => void;
  /* Whether the window may still hold an Enter of the user's in this tab
     while it attests the line (redirects.ts's submitHeld). */
  submitHeld(): boolean;
  /* The editor mode Claude Code's config sets for this tab. */
  editorMode(): Promise<EditorMode>;
  /* The tab's rendered screen, for the screen check (claude-screen.ts), or
     why it can't be read. */
  screen(): Promise<ScreenRead>;
  /* Whether Cowork's stop key (agent-stop.ts) went to this tab after
     `mark` (redirects.ts's stopKeysSince). */
  stoppedSince(mark: number): boolean;
  /* Whether the user pressed a key in this tab after `mark`, not counting
     Cowork's stop key or a dialog's open or close, which typedSince counts
     (redirects.ts's userKeysSince). */
  userKeysSince(mark: number): boolean;
  /* The tool calls toolPending reads pending now (redirects.ts's
     pendingTools). */
  pendingTools(): PendingTools;
  /* Whether a hook of this tab's reached desktop main since its launch
     (redirects.ts's hooksSeen). */
  hooksSeen(): boolean;
  /* Cowork's own Ctrl+U presses emptied this tab's box of its words, as the
     screen read after a press showed (tray-send.ts's pressOutCoworkWords),
     so the prompt log drops them (redirects.ts's coworkWordsPressedOut). */
  coworkWordsPressedOut(): void;
  /* The terminal's process still runs under the same launch and store. */
  running(): boolean;
  /* Why factory-m0 holds the writer's input, so Cowork types nothing, or
     null: `writer_paused` while its tab is frozen as another agent's Start
     takes its branch's folder (withHolderStopped) or its folder moves to
     that Start (transferring), or for a writer that writes code, while the
     sidecar doesn't answer that it holds its folder under the generation
     this app launched it with; `keys_waiting` while keys the user typed
     wait for the folder's authority (pendingInput) and must reach the pty
     before Cowork's words. A write while the input is held writes nothing. */
  inputHold(): Promise<InputHold | null>;
  /* Arms the pty host's restore watch with the next write, for the message
     this terminal's writes from then on type and its next Enter submits
     (restore-watch.ts), and calls `onReport` with what the host's mirror
     drew and when: each restore of the message, and each "Operation stopped
     by hook" row under its entry. The watch lives until the answered stop
     runs, the tab's process ends, or the tab arms RESTORE_WATCHES_MAX newer
     watches. */
  watchRestore(arm: RestoreArm, onReport: (at: Date, kind: RestoreReportKind) => void): () => void;
}

/* Why factory-m0 holds a writer's input (TypingTerminal.inputHold). */
export type InputHold = 'writer_paused' | 'keys_waiting';

/* The clock Cowork's typing into a terminal runs on (terminal-typing.ts). */
export const TYPING_CLOCK: TypingClock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
};

/* One launch of a queued Start, which desktop main runs with no page behind it
   (queued-start.ts). */
export interface QueuedLaunch {
  /* Ends the launch at its next step: the user canceled the queued Start
     before its go. */
  readonly signal: AbortSignal;
  /* Records the stored click as the ask's go. A start that makes a branch
     never calls it, since the branch route records the go with the branch. */
  readonly answer: () => Promise<QueuedGoAnswer>;
  /* How far the go is, which only the launcher writes: `before` while none was
     sent or the sidecar refused it, `sent` while its answer is out or lost,
     and `recorded` once the sidecar holds it. */
  go: 'before' | 'sent' | 'recorded';
}

export interface FactoryLauncher {
  /* A failed setup can close another launch without replacing the exited
     tab. Its terminal belongs to info.launchSeq and the note to resumeSeq. */
  resumeProcess(sessionId: string): { readonly info: HostedAgentInfo; readonly relaunched: boolean; readonly resumeSeq: number } | null;
  stopTerminal(sessionId: string): StopTerminal | null;
  /** While the exact stopped writer is frozen, let its closed item give up the checkout. False asks for a retry. */
  releaseStoppedWriter(holder: CleanupHolder, release: () => Promise<boolean>): Promise<boolean>;
  /* Ends the process of a coordinator that stopped, and answers once it is
     gone. Its launch, queued sends and conversation stay, and its page offers
     Resume. The user's unsent text in its terminal keeps the process. */
  endStopped(coordinator: Pick<StoppedCoordinator, 'session_id' | 'launch_seq'>): Promise<StoppedProcessEnd>;
  /* The send queue types `text`, a fixed line of Cowork's with no word of the
     user's, into the session's tab next (HostedTab.fixedLine). */
  typesFixedLine(sessionId: string, text: string): void;
  /* A hook the session's Claude Code ran, as the hook relay saw it. A
     UserPromptSubmit goes on to the tab's restore watch. */
  claudeHook(sessionId: string, hook: ClaudeHookSeen): void;
  /* The session's terminal in the current store, whether or not its tab is
     open, or null when it is gone: its process exited, a newer launch took
     the session, or this app run never hosted it. */
  typingTerminal(sessionId: string, confirmationCurrent?: () => boolean): TypingTerminal | null;
  /* The checks for `harness`'s CLI, and those of Codex's config for a Codex
     tab's `checkouts` (LaunchOptions.codexCheckouts), with `~` expanded in
     their paths. */
  preflight(harness?: HostedHarness, checkouts?: readonly CodexCheckout[]): Promise<readonly LaunchCheck[]>;
  /* The checks that depend on the start's project and agent, which the
     window reads per project. */
  projectChecks(context: LaunchCheckContext): Promise<readonly LaunchCheck[]>;
  /* Desktop main may bind a confirmed continuation to the approving document.
     This callback is never a renderer launch option. */
  launch(askId: string, action?: SetupAction, options?: LaunchOptions, confirmationCurrent?: () => boolean): Promise<LaunchResult>;
  /* Launches a queued Start as launch() does, except that it reads the
     folder's holder before its go and records the go itself. */
  launchQueued(askId: string, options: LaunchOptions, queued: QueuedLaunch): Promise<LaunchResult>;
  heldSetup(askId: string): Promise<HeldSetup | HeldBranch | null>;
  /* The asks whose start runs now in the current scope. */
  runningStarts(): readonly string[];
  /* Whether the branch name is free, asked by the next-agent ask. */
  checkBranch(target: BranchTarget): Promise<BranchCheckAnswer>;
  previewWorktree(opening: WorktreeOpening): Promise<WorktreeCall<WorktreePreview>>;
  worktreeAuthority(sessionId: string): Promise<WorktreeCall<WorktreeAuthority>>;
  reacquireWorktree(sessionId: string, expectedHolder: string | null): Promise<WorktreeCall<true>>;
  agents(): HostedAgentInfo[];
  agentStatus(sessionId: string, launchSeq?: number | null): Promise<HostedAgentStatus>;
  /* Whether the current scope's tab of the session exited and its agent
     doesn't come back (comesBack): no restore, Resume or trust step's Start
     again waits for it. False while this run holds no such tab. */
  endedForGood(sessionId: string): boolean;
  /* Whether the session's agent comes to a tab that gives no terminal to
     type into (typingTerminal), so its messages wait in the send queue: the
     tab exited and offers Resume, or it is at Codex's trust step, which
     runs or waits for its Start or Resume. */
  comesBack(sessionId: string): boolean;
  /* Whether the session's tab runs Codex's trust step now. */
  runsTrustStep(sessionId: string): boolean;
  setVisible(sessionId: string, visible: boolean): Promise<void>;
  /* Ends the agent for good after the user's confirm: the sidecar records the
     end first, then a hosted agent's process stops and its worktrees go.
     `askIds` are the asks the confirm named, or null after a failed check.
     `close` ends it the same way for its work item's close, as the Stop
     poll's ending_agents names it, with `askIds` null. */
  end(sessionId: string, askIds: readonly string[] | null, close?: SessionCloseEnd): Promise<EndAgentResult>;
  page(sessionId: string, after: number): TerminalPage | null;
  /* Drops the Terminal output desktop main keeps for `sessionId`'s exited
     tabs in the current scope once the sidecar deleted that agent's records.
     A tab whose `claude` still runs keeps its output. */
  forgetExitedTerminals(sessionId: string): void;
  /* Drops the kept Terminal output of every exited tab in each scope
     `inScope` accepts, after Delete all, which deletes the records of every
     store of the account: the served one's at once, and each other one's at
     its next start. A tab whose `claude` still runs keeps its output. */
  forgetAllExitedTerminals(inScope: (scope: string) => boolean): void;
  write(sessionId: string, data: string, launchSeq?: number): void;
  resize(sessionId: string, cols: number, rows: number): void;
  /* The current scope's running `claude` processes whose row the sidecar
     confirmed, open tab or closed, oldest launch first, each with its spawn
     time and the path and environment it started with. The environment holds
     the user's credentials and stays in desktop main. */
  claudeProcesses(): ClaudeProcess[];
  /* Whether a CLI this launcher started, `claude` or `codex`, still runs, in
     any scope. */
  cliRunning(): boolean;
  /* Registers every running agent's token hashes with a sidecar that just
     started, since the sidecar keeps its registry in memory. */
  reregisterTokens(beforeCredentialHandoff?: boolean): Promise<void>;
  reregisterInference(): Promise<void>;
  revokeInferenceAccess(): Promise<void>;
  mindsHubNotices(): MindsHubNotice[];
  resumeMindsHub(sessionId: string, mode: 'own_login' | 'mindshub'): Promise<ResumeResult>;
  /* Ends the running Claude Code process of this store's agent with no
     ended card, as the MindsHub resume does, and resumes its conversation,
     with no page opened. A held approval of the agent's plan starts it again
     this way (plan-restart.ts), on `picks`, which the agent's page shows as
     its restart line from before the end (HostedAgentInfo.planRestart), and
     the relaunch carries over while its answer holds the plan's go. Only
     while the agent's tab runs the launch `launchSeq`: any other answers
     not_found and ends nothing. A relaunch that starts no process takes the
     restart line off and leaves the tab as one whose process exited alone,
     so its page offers Resume. The answer says whether it ended the
     process, and it throws only once it began to end it. */
  restartAgent(sessionId: string, launchSeq: number, picks: PlanRestart): Promise<AgentRestart>;
  /* As restartAgent, for the picks the window saved (picks-restart.ts): the
     relaunch says so, and its answer carries the picks. */
  restartForPicks(sessionId: string, launchSeq: number): Promise<AgentRestart>;
  /* Takes the restart line off the agent's page once the plan's go typed
     into the launch `launchSeq`. */
  planGoTyped(sessionId: string, launchSeq: number): void;
  /* Shows `text` on the agent's page as the plan's go that Cowork didn't
     type into the launch `launchSeq` (HostedAgentInfo.untypedPlanGo), in
     place of the restart line, while that launch runs. */
  planGoUntyped(sessionId: string, launchSeq: number, text: string): void;
  /* Starts the session's agent again from its row in the session's newest
     launch, `seq`. Refused while the session has a live process or a start
     under way, and while Cowork quits or stops its agents. */
  relaunch(sessionId: string, options: RelaunchOptions): Promise<HostedRelaunchResult>;
  /* The launch and config folders of the current scope's Claude Code or
     Codex tab of the session that exited, or null when this run holds
     none, as after a restart. */
  heldConversation(sessionId: string): HeldConversation | null;
  /* A Codex tab's trust step's Start or Resume: once Codex trusts Cowork's
     hooks, stops the trust process, keeping its worktrees, and starts the
     agent with its start line, or resumes it (HostedTab.afterTrust). When
     this run holds no tab of the agent, as after a restart, `row` names the
     newest launch its agent row names (SessionRow.launch_seq) and the intent
     that row needs (StartAgainRow), and the sidecar refuses that intent on a
     launch that doesn't take it. A Claude Code tab's Start again, while its
     agent waits on Claude Code's folder-trust prompt, stops it, keeping its
     worktrees, and starts it again (startClaudeAgain); with no tab, `row`
     serves Codex alone. */
  startAgain(sessionId: string, row?: StartAgainRow): Promise<ResumeResult>;
  /* Resumes an agent on its own conversation, in its newest launch
     (StoppedLaunch), whether or not this run holds a tab of it. A tab of this
     run that names another launch or harness answers not_found, and one that
     still runs answers running. It doesn't check that the agent is Stopped or
     is a coordinator, which the window read: the sidecar's resume intent
     decides the rest, and refuses a launch that doesn't take a resume. */
  resumeStopped(sessionId: string, launch: StoppedLaunch): Promise<ResumeResult>;
  /* The current scope's restores that one of the Project's extra folders or
     the Library folder check stopped, newest per agent. Each stays until the
     agent starts again, ends, or the window dismisses it, so a window that
     opens after a restore still shows it. */
  extraFoldersUnavailable(): RestoreStopNotice[];
  dismissExtraFolderUnavailable(sessionId: string): void;
  /* Whether this run holds a live process, or a start under way, for the
     session. */
  holdsSession(sessionId: string): boolean;
  /* Show a listed restore as starting until it opens or the pass releases it.
     This does not claim the session for holdsSession. */
  queueRestore(sessionId: string): () => void;
  /* Whether a tab of this run holds the session's live process, with no
     start under way counted. */
  liveTab(sessionId: string): boolean;
  /* Stops every running agent, as Cowork quits. `keepRows` stops them as a
     quit does while Cowork keeps running (a sign-out, or an account or
     organization switch): the exit receipts say quitting, the worktrees stay,
     and the writes are saved, so the account's next start brings them back. */
  stopAll(options?: { readonly keepRows?: boolean }): Promise<void>;
  /* How many stops (stopAll) have begun in this run. A restore pass that
     sees it change stops relaunching, so no agent starts after a sign-out or
     a switch stopped them. */
  stopCount(): number;
}

/* A confirmed note may open only the Codex terminal this attempt spawned,
   even when its process exited before the registration write finished. */
type HostedRelaunchResult = ResumeResult & {
  readonly codexLaunchSeq?: number;
  /* Set for a Resume whose prompt would follow (RelaunchOptions.promptFollows):
     the launch takes the go of an approved plan, whose line `heldPlanGo` types. */
  readonly heldGo?: boolean;
};

export interface RelaunchOptions {
  /** Project profile of a previous Claude · MindsHub launch. */
  readonly hostedProjectId?: string;
  /* An explicit note confirmation authorizes only its observed launch, while
     the window still owns the connection it confirmed with. */
  readonly confirmationCurrent?: () => boolean;
  readonly launchMode?: 'own_login' | 'mindshub';
  /* A confirmed Resume types its prompt once the process is ready
     (RelaunchRequest.prompt_follows). Absent on a relaunch that types none. */
  readonly promptFollows?: boolean;
  /* `restore` after Cowork closed, `resume` after the process exited alone,
     `reopen` after End agent, `start_again` after a Codex tab's trust step
     or a Claude Code tab's folder-trust prompt. */
  readonly intent: RelaunchIntent;
  /* The harness the session's newest launch ran, whose CLI the checks look
     for. Claude Code when absent. */
  readonly harness?: HostedHarness;
  /* Whether the window opens the agent's page once the sidecar confirms the
     row. A restore at the start opens none, so it never takes over the view. */
  readonly announce: boolean;
  /* The session's newest launch, which the sidecar requires. */
  readonly seq: number;
  /* The user's Reopen of an ended writer with a Proposed tray send's notes
     (intent `reopen`): the relaunch posts HOSTED_TAB_REOPEN_PATH with the
     send's id and the notes the reader found again in place of the
     relaunch route. The writer starts with the send's message as its
     prompt, after `--` for Claude Code and behind the conversation's id for
     `codex resume`. */
  readonly reopen?: ReopenWith;
  /* The restore pass this relaunch belongs to (restore.ts), which reads the
     login shell again at most once (launchPreflight). */
  readonly restorePass?: RestorePass;
  /* A plan's restart (restartAgent): its picks, which the new launch shows
     as its restart line while the answer carries the plan's go. */
  readonly planRestart?: PlanRestart;
  /* The process was ended to start again on the picks the window saved
     (RelaunchRequest.for_picks). */
  readonly forPicks?: boolean;
}

/* One restore pass, which relaunches its agents one at a time. The first of
   them whose earlier launch the Library folder check stopped reads the login
   shell again, fresh, and sets `shellRead`, so the pass's later relaunches
   take that read and never wait on the shell again. */
export interface RestorePass {
  shellRead: boolean;
}

export interface ReopenWith {
  readonly sendId: string;
  /* The send's notes the reader found again at the user's Reopen
     (TrayReopenRequest.notes). */
  readonly notes: readonly TrayRetryNote[];
}

/* Where this run's exited tab of a Claude Code or Codex tab session kept
   its conversation, for the transcript check before a reopen: the launch,
   the Claude profile the sidecar recorded for a Claude Code tab, and the
   Codex home of a Codex tab (HostedTabSpawned.codex_home). The check takes
   the conversation id from the sidecar's resume preview, since the tab's
   own id is the one it started with, which a `/clear` changes. */
export interface HeldConversation {
  readonly launchSeq: number;
  readonly claudeConfigDir: string | null;
  readonly codexHome: string | null;
}

/* The prompt a reopened writer of `harness` starts with: the message of the
   send it reopens for, still `proposed`, or null when the answer names
   another send or harness, or carries no message. */
function reopenPrompt(send: HostedTraySendAnswer | null, sendId: string, harness: 'claude_code' | 'codex_tab'): string | null {
  if (!send || send.send_id !== sendId || send.harness !== harness || send.delivered !== 'proposed' || !send.parts.length) return null;
  return send.parts.map((part) => part.text).join('');
}

const LOGGER = 'main.factory.launch';
const START_TIMEOUT_MS = 15_000;
/* How long End waits for `claude` to exit after the hang-up before it kills
   claude's process group. Claude Code runs its SessionEnd hooks as it exits,
   for 1.5 s by default. */
const CLAUDE_EXIT_WAIT_MS = 5_000;
/* How long a command the stopped CLI left running gets for SIGTERM before SIGKILL. */
const COMMAND_EXIT_WAIT_MS = 2_000;
/* How long a recovered Anton start reads its opening for the saved first
   question, and how often. */
const ANTON_RECOVERY_MS = 60_000;
const ANTON_RECOVERY_POLL_MS = 750;
/* What a launch the user ended answers: the start reads as canceled, and the
   sidecar is told nothing more. */
const LAUNCH_ENDED: LaunchResult = { ok: false, refusal: { code: 'go_refused', go: 'go_cancelled' } };
/* A screen read of a terminal that no longer runs. */
const HOST_GONE: ScreenRead = { kind: 'unread', reason: 'host_gone' };
/* What a trust step's Start or Resume answers while Codex doesn't trust
   Cowork's hooks. */
const START_AGAIN_REFUSALS = {
  untrusted: 'hooks_untrusted',
  not_listed: 'hooks_not_listed',
  unread: 'hooks_unread',
} as const satisfies Record<Exclude<CodexHookTrust, 'trusted'>, ResumeFailure>;
/* What a Start answers when the agent it would take the branch's folder from
   is working: nothing ran, so Start can try again when the agent is idle. */
const WORKTREE_BUSY: LaunchResult = { ok: false, refusal: { code: 'worktree_busy' } };
const INITIAL_COLS = 120;
const INITIAL_ROWS = 32;
/* An Enter this recent, typed after the holder last went idle, may have
   started a turn the sidecar hasn't heard of yet. */
const ENTER_SETTLE_MS = 10_000;
/* The longest wait between a writer's held keys' asks for its folder. */
const INPUT_RETRY_MAX_MS = 5_000;

/* Shift+Tab as a terminal sends it, which moves Claude Code to its next
   permission mode. */
const SHIFT_TAB = '\x1b[Z';

/* The waits before each read of the footer after a Shift+Tab. */
const MODE_READ_WAITS_MS = [150, 350, 1_000] as const;
/* The most key batches a writer holds while its folder can't be checked. */
const HELD_INPUT_LIMIT = 1_000;
/* Keys that stop the agent: they reach a tab that isn't frozen at once, and
   drop the keys held before them. */
const INTERRUPT_KEYS: ReadonlySet<string> = new Set(['\x03', '\x1b']);
const HOLDER_BUSY: WorktreeCallRefused = { kind: 'refused', status: 409, error: 'holder_changed', detail: null };

interface HostedTab {
  readonly scope: string;
  readonly hostedProjectId?: string;
  /* null for a relaunch, which no ask started. */
  readonly askId: string | null;
  frozen?: boolean;
  pendingInput?: string[];
  /* When the user's last Enter reached the pty, by deps.now. */
  lastEnterAt?: number;
  /* The newest Shift+Tab's reads of the footer (readModeAfterKey), until one
     names the mode. */
  modeRead?: object;
  readonly openedSeq?: number;
  info: HostedAgentInfo;
  readonly buffer: TerminalBuffer;
  host: PtyHost | null;
  /* Settles at the CLI's exit message. */
  readonly cliExited: Promise<void>;
  readonly launchSeq: number;
  rowState: 'pending' | 'confirmed' | 'superseded';
  /* The sidecar refused the row with launch_ended: the user ended the launch,
     so neither the row nor its visibility can land. Its exit's receipt still
     does. */
  launchEnded: boolean;
  visible: boolean;
  savedVisible: boolean;
  exit: HostedTabExit | null;
  exitSaved: boolean;
  /* A Codex trust step that exited alone, whose worktrees wait for its
     Start or Resume; End releases them. */
  keptForStartAgain?: boolean;
  /* What a Codex trust step's Start or Resume relaunches with: `start_again`
     (Start) for a trust step that still owes the go's start line, `resume`
     (Resume) for one a relaunch opened in place of `codex resume` because
     Codex didn't trust Cowork's hooks. Unset on a Claude Code tab, whose
     Start again asks the sidecar for `start_again` and resumes when the
     sidecar says the launch owes no start line (startClaudeAgain). */
  afterTrust?: StartAgainIntent;
  /* The Project's resource of each of a Claude Code tab's worktrees, by
     path, which a relaunch of the agent reads for Claude Code folder trust
     when its answer names no resource, as an older sidecar's does. */
  readonly resources?: ReadonlyMap<string, string>;
  row: HostedTabSpawned;
  /* Where `claude` reads its editor mode, or null for a Codex tab, which
     Cowork never types into. */
  readonly editorModeRequest: EditorModeRequest | null;
  /* Cowork's last write to this tab, which the next one waits for. */
  coworkWrites: Promise<unknown>;
  /* Each armed restore watch's listener, by its id (watchRestore). */
  readonly restores: Map<string, (at: Date, kind: RestoreReportKind) => void>;
  /* The CLI the tab started, claude or codex, and its environment, for the
     agent-list poll, without MindsHub's address and token when the tab runs
     on MindsHub. The environment holds the user's credentials and stays in
     desktop main's memory until the process exits, when the tab drops it. */
  readonly cliPath: string;
  env: Readonly<Record<string, string>>;
  /* When the pty host reported claude's pid, in epoch ms. */
  readonly spawnedAt: number;
  /* Whether the window opens the agent's page once the row is confirmed. */
  readonly announce: boolean;
  /* For a Codex tab that started in its agent's ask-first setting, the
     command that moves it to the setting the agent gets once the user
     approves its plan (codexPermissionsCommand), until Cowork types it
     before the approval's line. Unset for every other tab. */
  planGo?: string;
  /* The start line the launch gave Claude Code as its first prompt, which
     endStopped tells from the user's words. */
  readonly startLine?: string;
  /* The last fixed line of Cowork's that the send queue typed into the tab,
     which endStopped tells from the user's words too. */
  fixedLine?: string;
  /* The folders the go's or the relaunch's answer names for the agent to
     read and never write (GoCheckPick.read_folders): the project's Library
     `images/`. A Chat send types an image's quoted path in one of them as a
     paste (TypingTerminal.readFolders). Empty for a Codex tab, which takes
     each send as one paste whole (terminal-typing.ts). */
  readonly readFolders: readonly string[];
}

/* Why a tab's process ends. `alone`: it exited, or its host went, without
   Cowork asking. `asked`: End agent, a quit, or a launch the sidecar ended.
   `kept`: a sign-out or an account or organization switch, which stops it as
   a quit does while Cowork keeps running. `relaunch`: a stop for a relaunch
   of the same session, as a plan's restart or a Claude Code tab's Start
   again, whose receipt says quitting and which waits for the CLI's exit
   before the relaunch starts; the worktrees stay. */
type EndCause = 'alone' | 'asked' | 'kept' | 'relaunch';

/* What a launch and a relaunch hand the shared spawn half. */
interface TabSpawn {
  readonly scope: string;
  /* null for a relaunch, which no ask started. */
  readonly askId: string | null;
  readonly openedSeq?: number;
  readonly launchSeq: number;
  readonly registration: Registration;
  readonly telemetry: SessionTelemetry;
  readonly cliPath: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /* The page's header; the spawn adds running and exitCode. */
  readonly info: Omit<HostedAgentInfo, 'running' | 'exitCode'>;
  /* The tab row; the spawn adds claude's pid. */
  readonly row: Omit<HostedTabSpawned, 'pid'>;
  readonly visible: boolean;
  readonly announce: boolean;
  /* Where the new `claude` reads its editor mode, or null for Codex. */
  readonly editorModeRequest: EditorModeRequest | null;
  readonly assertActive: () => void;
  /* Hands the caller the forked host, so a failure before the tab exists
     stops it. */
  readonly forked: (host: PtyHost) => void;
  /* HostedTab.afterTrust, which only a Codex tab sets. */
  readonly afterTrust?: StartAgainIntent;
  /* HostedTab.resources. */
  readonly resources?: ReadonlyMap<string, string>;
  /* HostedTab.planGo. */
  readonly planGo?: string;
  /* HostedTab.startLine. */
  readonly startLine?: string;
  /* HostedTab.readFolders; none for a Codex tab. */
  readonly readFolders?: readonly string[];
}

/* Whether a Claude Code launch's gates can hold, decided once per spawn, so
   its arguments and its settings.json never differ on it. */
interface LaunchGates {
  readonly hooksMayBeOff: boolean;
  readonly sendGateHolds: boolean;
}

function launchGates(sources: LaunchHookSources, claudeVersion: string | null): LaunchGates {
  const hooksMayBeOff = launchHooksMayBeOff(sources);
  return { hooksMayBeOff, sendGateHolds: gateHolds({ claudeVersion, hooksMayBeOff }) };
}

/* What the session folder's settings.json and files carry for a spawn. */
interface SessionFilesRequest {
  readonly sessionId: string;
  readonly accountHome: string;
  readonly folder: string;
  /* The environment the tab's `claude` runs with. The memory folder check
     reads its HOME, CLAUDE_CONFIG_DIR, CLAUDE_CODE_PLUGIN_CACHE_DIR and
     CODEX_HOME (memoryFolderReachesConfig() in session-settings.ts). */
  readonly env: Readonly<Record<string, string>>;
  /* The one whose CLAUDE_CONFIG_DIR the tab runs with: `env` itself, or on
     MindsHub or in another profile, one with that config folder in it. */
  readonly tabEnv: Readonly<Record<string, string | undefined>>;
  readonly keys: ClaudePermissionKeys;
  readonly gates: LaunchGates;
  readonly tokens: CapabilityTokens;
  readonly telemetryChoice: TelemetryChoice;
  readonly harnessVersion: string | null;
  /* The mode the agent starts in, the go's or the relaunch's, else the
     user's defaultMode, or null for Claude Code's built-in mode
     (startingMode()). Of the modes, only bypassPermissions changes the
     agent's Linear and GitHub asks. */
  readonly startMode: string | null;
  readonly ultracode: UltracodeCarrier;
  readonly memoryMd: string;
  /* Claude Code's memory folder the go or relaunch answer names, or null
     for none. */
  readonly autoMemoryDirectory: string | null;
  /* The folders the agent reads and never writes, as the answer names them. */
  readonly readFolders: readonly string[];
  /* SessionSettingsInput.refusedEdits. */
  readonly refusedEdits: readonly string[];
  readonly pluginSkills: readonly PluginSkill[];
  /* The answer's ask_first. */
  readonly askFirst: boolean;
  /* The worktrees whose edits the user's plan approval allows: the writer's
     working folder when a worktree route made it, and the other worktrees
     its tab gets with --add-dir, never one of a repository the person
     declined for Claude Code, once the answer's plan_approved says the user
     approved its plan. Empty otherwise, and always for a Project's own
     folder, which is the user's checkout. */
  readonly approvedWorktrees: readonly string[];
  /* agentFolders() when mayRunInAutoMode(), else NO_AGENT_FOLDERS.
     launchEditRules() in session-settings.ts gives these folders the asks
     that auto mode would otherwise skip. */
  readonly autoModeFolders: AgentFolders;
}

/* The worktrees a writer edits in (cowork-server's writer_worktrees()): its
   working folder when a worktree route made it, and the worktrees of the
   other repositories it reaches with --add-dir. */
function writerWorktrees(cwd: string, worktree: string | null, extraDirs: readonly string[]): string[] {
  return [...(worktree !== null ? [cwd] : []), ...extraDirs];
}

/* The folders a Claude Code agent edits in, by owner: its working folder
   and the other folders of its own it reaches with --add-dir. A working
   folder with no worktree id is one it works in in place, since only the
   Project's own folders come with no public id (_project_folders in
   cowork-server's cowork/factory/worktrees.py), and its other folders are
   then in place too, since a session's folders are all the Project's own or
   all made by Cowork (_no_repository_rows there). The Project's extra
   folders, which every agent of the Project may write, are in neither. */
function agentFolders(cwd: string, worktree: string | null, extraDirs: readonly string[]): AgentFolders {
  const folders = [cwd, ...extraDirs];
  return worktree === null ? { made: [], inPlace: folders } : { made: folders, inPlace: [] };
}

/* Whether a Claude Code agent may run in auto mode in this process: it
   starts in auto mode (`startMode`: the launch's --permission-mode, else the
   user's defaultMode as startingMode() reads it), or its go picked auto
   (`pick`), which an approval of its plan sends it back to from plan mode
   (go_mode in cowork-server's cowork/factory/claude_permission_asks.py), as
   after a relaunch that passed `plan`. */
function mayRunInAutoMode(startMode: string | null, pick: PermissionModeFlag | null): boolean {
  return startMode === 'auto' || pick === 'auto';
}

/* What a Codex go decides before the go check. The spawn reads
   config.toml again, so its arguments follow the file as it is then. */
interface CodexStart {
  readonly askServers: CodexLaunchConfig['askServers'];
  readonly apps: CodexLaunchConfig['apps'];
  readonly telemetry: TelemetryChoice;
  /* Whether the tab's Codex trusts Cowork's hooks, or null where the
     caller read none. */
  readonly hooks: CodexHookTrust | null;
  /* A go opens the trust step when Codex doesn't trust Cowork's hooks. */
  readonly trustStep: boolean;
}

/* A Codex launch's config read before the go, with the checks it gives. */
interface CodexRead {
  readonly config: CodexLaunchConfig;
  readonly checks: LaunchCheck[];
}

/* What a Codex launch and relaunch hand spawnCodex(), past the shared spawn's. */
interface CodexSpawn extends Omit<TabSpawn, 'telemetry' | 'cliPath' | 'args' | 'editorModeRequest'> {
  readonly skills: readonly PluginSkill[];
  readonly skillWarnings: readonly LaunchCheck[];
  readonly accountHome: string;
  readonly folder: string;
  readonly tokens: CapabilityTokens;
  readonly telemetryChoice: TelemetryChoice;
  readonly codex: CodexStart;
  readonly codexPath: string;
  readonly memoryMd: string;
  /* A relaunch rewrites the folder that is already there. */
  readonly rewrite: boolean;
  /* What a trust step's Start or Resume relaunches with (HostedTab.afterTrust). */
  readonly afterTrust: StartAgainIntent;
  /* The agent whose recommended setting an ask-first agent gets, or null. */
  readonly askFirstAgent: PermissionAgent | null;
  /* Whether the user approved the current plan of the conversation a
     restore or a Resume reopens by id (the relaunch answer's plan_approved,
     which parseRelaunchAnswer takes only for an ask-first agent that writes
     code). It gives the agent's after-approval setting, past a trust step
     only: a trust step passes the starting setting. A go, a reopen and a
     trust step's Start or Resume pass false. */
  readonly planApproved: boolean;
  /* The arguments of a launch past its trust step: the start line of a go
     or of a trust step's Start, or a restore's resume. */
  readonly args: (session: CodexSessionInput) => CodexArgsResult;
  /* The Project's extra folders the launcher checked, which follow the
     worktrees among its writable roots and in cowork.rules' push folders. The
     trust step passes no folder. */
  readonly extraFolders: readonly string[];
  /* Called once the session folder is written, so a failure removes it. */
  readonly written?: (folder: string) => void;
}

interface Registration {
  readonly sessionId: string;
  readonly scope: string;
  readonly launchSeq: number;
  hashes: TokenHashes;
  inference?: TerminalToken;
  hostedProjectId?: string;
  generation: string | null;
  sending?: Promise<boolean>;
}

interface PendingWrite {
  readonly scope: string;
  send(): Promise<boolean>;
  recovery(): LaunchRecovery;
  sending?: Promise<void>;
  revision: number;
}

function staleLaunch(result: CallResult): boolean {
  return !result.ok && (result.status === 412 || result.status === 428);
}

class LaunchStepFailed extends Error {
  /* `git`: what stopped the agent's worktree, as folderProblem reads it. */
  constructor(readonly reason: LaunchFailedReason, readonly git: string | null = null) {
    super(reason);
  }
}

/* What stopped a folder from being made, for the refusals that are about the
   branch or its checkout. Another refusal's text names something else, such
   as a port. */
function folderProblem(result: PrepareResult): string | null {
  if (result.ok || !('git' in result)) return null;
  return result.error === 'checkout_failed' || result.error === 'base_branch_missing' || result.error === 'branch_taken' ? result.git : null;
}

function launchFailed(reason: LaunchFailedReason, git: string | null = null): LaunchRefusal {
  return { code: 'launch_failed', reason, ...(git && { git }) };
}

/* A check the spawn's own config read refused, after the go: nothing
   started, and the window shows the checks with the failure. */
class SpawnChecksRefused extends LaunchStepFailed {
  constructor(readonly checks: readonly LaunchCheck[]) {
    super('spawn_failed');
  }
}

/* A relaunch found a folder it couldn't read, which is not a missing folder
   the restore route can put back. */
class FolderUnreadable extends Error {
  readonly reason = 'folder_unreadable' as const;
}

/* foldersBack's answer. `back`: every folder is there, and `restored` is the
   restore route's answer when it put any back. `refused`: the route refused
   (`failure`), or it answered and a folder is still missing (null).
   `unreachable`: the route's call got no answer, as when the sidecar stopped
   or the deadline passed. */
type FoldersCheck =
  | { readonly kind: 'back'; readonly restored: WorktreesSuccess | null }
  | { readonly kind: 'refused'; readonly failure: WorktreesFailure | null }
  | { readonly kind: 'unreachable'; readonly failure: WorktreesFailure };

/* Why a relaunch launched nothing, as relaunchAgent's `no` answers it:
   every reason but the two whose answer carries more than a folder or a
   skill. */
type RelaunchFailure = Exclude<ResumeFailure, 'mindshub_unavailable' | 'library_folder_overlaps_config'>;

/* A relaunch's folders are not back. The reason names the restore route's
   error, as `restore_<error>`. */
class FoldersNotBack extends Error {
  readonly reason: RelaunchFailure;
  constructor(readonly check: Exclude<FoldersCheck, { readonly kind: 'back' }>) {
    const reason: RelaunchFailure = check.failure ? `restore_${check.failure.error}` : 'worktree_failed';
    super(reason);
    this.reason = reason;
  }
}

/* How closeRelaunch ends a relaunch that started no process. `ended`: the
   user ended the agent meanwhile. `kept`: a stop, a store change or a new
   sidecar cut it, or the restore route got no answer, so the agent stays
   restorable. `down`: any other failure. */
type RelaunchEnd = 'ended' | 'kept' | 'down';

/* One of the Project's extra folders is missing, can't be read, or resolves
   somewhere other than the answer's path. Only the window hears `folder`. */
class ExtraFolderUnavailableError extends LaunchStepFailed {
  constructor(readonly folder: string) {
    super('extra_folder_unavailable');
  }
}

/* One of the tab's agent config folders is, holds or sits inside a
   Project's Library folder, and `overlap` names both (checkLibraryFolders).
   Nothing started. The sidecar hears spawn_failed, as for
   SpawnChecksRefused, and reopens a go's ask, and the window hears
   library_folder_overlaps_config with the folders. A relaunch it stops
   leaves the agent restorable, as a missing extra folder does, and a
   restore it stops keeps a notice, as one does (restoreStopped). */
class LibraryFolderOverlapsConfig extends LaunchStepFailed {
  constructor(readonly overlap: LibraryFolderOverlap) {
    super('spawn_failed');
  }
}

/* The first Project Library folder from this build's readable stores that
   overlaps a config folder the tab loads, paired with that config folder,
   or null when none does. agentConfigCheck() in session-settings.ts uses
   the tab's environment (`env`) to find Claude Code's config folder and its
   plugins folder for a Claude Code tab, or Codex's home and ~/.agents for a
   Codex tab. The sidecar refuses such a Library folder as
   its own environment names those folders, and the tab's login shell can
   move them. The agent writes its own files in the folders it loads with no
   ask, and a Library folder that holds them would lose them to page edits
   and list them as pages. A folder beside them is fine. */
async function libraryFolderOverlap(
  libraryFolders: readonly string[], env: Readonly<Record<string, string>>, harness: HostedHarness,
): Promise<LibraryFolderOverlap | null> {
  const reaches = agentConfigCheck(env, homedir(), harness);
  for (const libraryFolder of new Set(libraryFolders)) {
    const reached = await reaches(libraryFolder);
    if (reached !== null) return { libraryFolder, configFolder: reached.configFolder };
  }
  return null;
}

/* The key of a launch in the Library folder check's stops: a go's ask, or a
   relaunch's agent. */
function stopKey(kind: 'go' | 'relaunch', id: string): string {
  return JSON.stringify([kind, id]);
}

/* The window's refusal for the go check's. A refused extra folder names
   the folder, and a refused skill names the skill, when the sidecar's
   headers held one desktop main could read. */
function goRefusal(no: Extract<GoCheckNo, { readonly kind: 'refused' }>): LaunchRefusal {
  if (no.code === 'anton_too_old') return no.refusal;
  if (no.code === 'anton_port_name_not_supported' && no.port) return { code: no.code, port: no.port };
  if (no.code === 'extra_folder_unavailable' && no.folder !== null) return { code: 'extra_folder_unavailable', folder: no.folder };
  if (no.code === 'skill_unavailable' && no.skill !== null) return { code: 'skill_unavailable', skill: no.skill };
  if (no.code === 'skill_missing' || no.code === 'skill_cycle') return { code: 'go_refused', go: no.code, slug: no.slug, chain: no.chain };
  return { code: 'go_refused', go: no.code };
}

/* What the window hears for a go check's no that isn't the sidecar's own
   refusal: sidecar_outdated for a yes from a sidecar older than this desktop
   (version_mismatch), which only an update ends, and go_unanswered for any
   other. */
function goUnansweredRefusal(no: GoCheckNo): LaunchRefusal {
  return no.kind === 'unanswered' && no.reason === 'version_mismatch' ? { code: 'sidecar_outdated' } : { code: 'go_unanswered' };
}

/* The agent Start would take the branch's folder from is no longer the idle
   one the card showed. */
class WorktreeBusy extends LaunchStepFailed {
  constructor() {
    super('worktree_failed');
  }
}

/* The tab's environment. The shared `cowork` entry has no argument, so its
   cowork-mcp finds the session folder here, whichever way the agent got
   Cowork's tools: an agent started with --mcp-config in a repository whose
   entry an earlier locked launch added may still load the entry. */
function withSessionFolder(env: Readonly<Record<string, string>>, folder: string): Readonly<Record<string, string>> {
  return { ...env, [COWORK_SESSION_FOLDER_ENV]: folder };
}

function needsReview(checks: readonly LaunchCheck[], acknowledged: readonly LaunchCheck[]): boolean {
  return checks.some(check => check.level !== 'warning' || !acknowledged.some(seen => isDeepStrictEqual(seen, check)));
}

/* The mode a claude started with no --permission-mode runs in: the user's
   own defaultMode, as this Claude Code version applies the settings scopes. */
function startingMode(keys: ClaudePermissionKeys, harnessVersion: string | null): string | null {
  return effectiveClaudeMode(scopedDefaultModes(keys.settings), {
    version: harnessVersion, autoModeDisabled: autoModeDisabled(keys.settings),
  }).defaultMode;
}

function linearOrGitHubToolServers(keys: ClaudePermissionKeys): string[] {
  return keys.mcpServers.filter(isLinearOrGitHubServer).map((server) => server.toolServer);
}

export function createFactoryLauncher(deps: FactoryLauncherDeps): FactoryLauncher {
  const tabs = new Map<string, HostedTab>();
  /* A hosted launch can have a sidecar session before it has a tab. Once
     installed, the tab's pending row carries the wait through any retries. */
  const opening = new Map<string, string>();
  const queuedRestores = new Map<string, { scope: string; generation: string }>();
  const launching = new Map<string, { readonly scope: string; readonly askId: string; readonly result: Promise<LaunchResult> }>();
  const heldSetups = new Map<string, {
    sessionId: string;
    refusal: HeldSetup;
    openedSeq?: number;
    resume(action: SetupAction, skillWarningRevision?: string): Promise<LaunchResult>;
    cancel(): Promise<void>;
  }>();
  /* The last branch refusal of each ask's start, with the opening it
     refused, so a card that remounts after the answer, or after the window
     reloads, still shows it and offers Start. The next launch of the ask
     replaces it. */
  const heldBranches = new Map<string, HeldBranch>();
  const registrations = new Map<string, Registration>();
  const writes = new Map<string, PendingWrite>();
  const preparing = new Map<string, AbortController>();
  /* The agents the user ended in this run, or whose row the sidecar refused
     with launch_ended. A launch of one stops at its next step. */
  const endedSessions = new Set<string>();
  /* The stops still waiting for claude to exit before they release. A quit
     waits for them, so it saves a release it couldn't send for the next run. */
  const stopsUnderway = new Set<Promise<void>>();
  /* The same stops per session. A relaunch of the session waits for its
     stop, so a new claude never runs beside one that is still exiting. */
  const stopsBySession = new Map<string, Promise<void>>();
  /* The Ends under way, from the post to the sidecar to the release. A quit
     waits for them too, so the release of a tab the quit stopped lands in the
     quit's own save. */
  const endsUnderway = new Map<Promise<EndAgentResult>, { scope: string | null; sessionId: string }>();
  const startTimeoutMs = deps.startTimeoutMs ?? START_TIMEOUT_MS;
  const claudeExitWaitMs = deps.claudeExitWaitMs ?? CLAUDE_EXIT_WAIT_MS;
  const recent: HostedTab[] = [];
  // Replayed only after a main-process restart. Reconciliation in this
  // process must never cancel setup that is still waiting for the user.
  const starting = new Map<string, LaunchRecovery>();
  const savedWrites = new Set<string>();
  /* The relaunches under way, per session. A quit waits for them too. */
  const relaunches = new Map<string, Promise<ResumeResult>>();
  /* The launch a failed relaunch closed, per session, which is then the
     session's newest: the next relaunch names it (newestSeq). */
  const closedRelaunchSeqs = new Map<string, { readonly scope: string; readonly seq: number }>();
  /* The restores one of the Project's extra folders or the Library folder
     check stopped, per session, with the store each belongs to. Memory only:
     the folders never go to disk or a log. */
  const restoreStopNotices = new Map<string, { readonly scope: string; readonly notice: RestoreStopNotice }>();
  const mindsHubNotices = new Map<string, MindsHubNotice & { scope: string; intent: RelaunchIntent; hostedProjectId?: string }>();
  let inferenceEpoch = 0;
  let awaitingCredentialHandoff = false;
  let stopping = false;
  /* Whether the stop under way keeps the rows (stopAll's keepRows). */
  let keepingRows = false;
  /* How many stops have begun (stopCount). */
  let stopEpoch = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  /* The launches the Library folder check stopped (checkLibraryFolders), by
     stopKey(). The check reads the tab's config folders from the login
     shell's read, which desktop main caches, and the user moves a config
     folder out of a Library folder in the shell's startup file. So the next
     go on a stopped go's ask, and the next relaunch of a stopped agent, read
     the shell again, fresh (launchPreflight), and see the change with no
     restart. A launch the check lets through drops its own key, and leaves
     every other launch's. */
  const libraryFolderStops = new Set<string>();

  function scheduleRetry(): void {
    if (retryTimer || deps.quitting()) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void reconcile();
    }, 2000);
    retryTimer.unref?.();
  }

  function sendWrite(key: string, job: PendingWrite): Promise<void> {
    if (job.sending) return job.sending;
    if (deps.currentScope() !== job.scope || !deps.generation()) return Promise.resolve();
    const revision = job.revision;
    job.sending = job.send().then((ok) => {
      if (ok && revision === job.revision && writes.get(key) === job) {
        writes.delete(key);
        if (key.startsWith('recovery/') || savedWrites.has(key)) checkpoint();
      }
    }).catch(() => {}).finally(() => {
      job.sending = undefined;
      if (writes.has(key)) scheduleRetry();
    });
    return job.sending;
  }

  function write(key: string, scope: string, send: PendingWrite['send'], recovery: PendingWrite['recovery']): Promise<void> {
    const job = writes.get(key) ?? { scope, send, recovery, revision: 0 };
    job.revision++;
    writes.set(key, job);
    return sendWrite(key, job);
  }

  function ensureTokens(r: Registration): Promise<boolean> {
    if (registrations.get(r.sessionId) !== r || deps.currentScope() !== r.scope) return Promise.resolve(false);
    if (r.sending) return r.sending;
    const generation = deps.generation();
    if (!generation) return Promise.resolve(false);
    if (generation === r.generation) return Promise.resolve(true);
    // Hooks must work while a restarted sidecar is still getting its organization credential.
    const { inference, ...ordinary } = r.hashes;
    const pendingChange = Boolean(inference && deps.inferenceIdentityReady?.() === false);
    const hashes = inference && (awaitingCredentialHandoff || pendingChange) ? ordinary : r.hashes;
    r.sending = deps.client.registerTokens(r.sessionId, r.launchSeq, hashes).then((result) => {
      if (!result.ok || generation !== deps.generation() || deps.currentScope() !== r.scope) return false;
      if (pendingChange) return false;
      r.generation = generation;
      return true;
    }).finally(() => { r.sending = undefined; });
    return r.sending;
  }

  async function hostedEnvironment(
    r: Registration, projectId: string | null | undefined, cwd: string, env: Readonly<Record<string, string>>, epoch: number, telemetry: TelemetryChoice,
  ): Promise<Readonly<Record<string, string>>> {
    if (epoch !== inferenceEpoch || !projectId || !deps.prepareHostedClaude) throw new MindsHubLaunchError('MindsHub access is unavailable.');
    if (awaitingCredentialHandoff || deps.inferenceIdentityReady?.() === false) throw new MindsHubLaunchError('MindsHub is not connected.');
    try {
      const { lease, env: hostedEnv, telemetryChoice } = await deps.prepareHostedClaude({ sessionId: r.sessionId, cwd, env });
      if (epoch !== inferenceEpoch || awaitingCredentialHandoff || deps.inferenceIdentityReady?.() === false
          || deps.currentScope() !== r.scope || registrations.get(r.sessionId) !== r) {
        await lease.revoke();
        throw new MindsHubLaunchError('MindsHub access ended: your sign-in or organization changed.');
      }
      // A changed profile must not send Cowork's token to another collector
      // or leave the launch receipt claiming a different telemetry route.
      if ((deps.sidecarPort() === null ? 'user_exporter' : telemetryChoice) !== telemetry) {
        await lease.revoke();
        throw new MindsHubLaunchError('The telemetry settings changed during launch. Retry to use the current settings.');
      }
      r.hostedProjectId = projectId;
      r.inference = lease;
      if (r.sending) await r.sending;
      if (epoch !== inferenceEpoch || r.inference !== lease) throw new MindsHubLaunchError('MindsHub access ended: your sign-in or organization changed.');
      r.hashes = { ...r.hashes, inference: createHash('sha256').update(lease.token).digest('hex') };
      r.generation = null;
      if (!await ensureTokens(r) || epoch !== inferenceEpoch) throw new MindsHubLaunchError('Could not register the MindsHub session token.');
      return hostedEnv;
    } catch (error) {
      if (error instanceof MindsHubLaunchError) throw error;
      throw new MindsHubLaunchError('Could not prepare the MindsHub session.');
    }
  }

  function revoke(sessionId: string, r: Registration): Promise<void> {
    if (registrations.get(sessionId) === r) registrations.delete(sessionId);
    const inference = r.inference;
    delete r.inference;
    return write('tokens/' + JSON.stringify([r.scope, sessionId, r.launchSeq]), r.scope, async () => {
      if (r.sending) await r.sending;
      await inference?.revoke();
      if (deps.currentScope() !== r.scope) return false;
      const result = await deps.client.revokeTokens(sessionId, r.launchSeq);
      return result.ok || staleLaunch(result);
    }, () => ({ scope: r.scope, sessionId, operation: { kind: 'revoke', seq: r.launchSeq } }));
  }

  async function sendRelease(sessionId: string, seq?: number): Promise<boolean> {
    const result = await deps.releaseWorktrees(sessionId, seq);
    return !result.skipped && (result.error === null || result.error === 'unknown_session' || result.error === 'launch_precondition_failed');
  }

  /* Every end of an agent releases its worktrees here. The release is
     queued at once, so a quit's records keep it, and its send waits for the
     agent's skills and its share of the MCP entry to go while the folder is
     still its: the sidecar deletes a private folder, under which its entry
     is filed. A cold End records the worktree until its cleanup succeeds, so
     a retry or an app restart can finish it before the sidecar retains it. */
  function release(sessionId: string, scope: string, seq?: number, sweepFirst = false, recoveredCodexWorktree?: string): Promise<void> {
    const tab = tabs.get(sessionId);
    const codexWorktree = recoveredCodexWorktree ?? (tab?.info.harness === 'codex_tab' && tab.row.worktree ? tab.info.cwd : undefined);
    let cleaned = false;
    const clean = () => {
      const work = sweepFirst ? sweepThenEnd(sessionId, codexWorktree) : deps.sideload.end(sessionId);
      return work.then(() => { cleaned = true; return true; }, () => false);
    };
    const first = clean();
    let attempt: Promise<boolean> | undefined = first;
    const sent = write('release/' + JSON.stringify([scope, sessionId, seq]), scope, async () => {
      attempt ??= clean();
      if (!await attempt) {
        attempt = undefined;
        return false;
      }
      return sendRelease(sessionId, seq);
    }, () => ({ scope, sessionId, operation: { kind: 'release', seq, ...(!cleaned && codexWorktree && { codexWorktree }) } }));
    if (codexWorktree) checkpoint();
    return Promise.all([first, sent]).then(() => {});
  }

  /* The claude and the tab environment a launch would use, for a sweep
     before any launch of this run. */
  async function sweepLaunch(): Promise<SweepLaunch | null> {
    const launch = (await deps.preflight()).launch;
    return launch && { claudePath: launch.cliPath, env: { ...launch.tabEnv.env, ...TERMINAL_ENV } };
  }

  /* The entries no agent of this run uses go before a release this run
     didn't start, such as one a quit saved, so a private folder's entry goes
     before the sidecar deletes the folder it is filed under. It never
     rejects: a preflight that fails leaves the entries for the next sweep. */
  function sweepBeforeRelease(): Promise<void> {
    return deps.sideload.sweep(sweepLaunch).catch(() => {});
  }

  /* An End for an agent this run never started, as after a quit or a crash. */
  async function sweepThenEnd(sessionId: string, recoveredCodexWorktree?: string): Promise<void> {
    await sweepBeforeRelease();
    if (recoveredCodexWorktree) await deps.sideload.end(sessionId, recoveredCodexWorktree);
    else await deps.sideload.end(sessionId);
  }

  /* The folder goes only with a failure that names one. */
  function sendFailure(sessionId: string, reason: LaunchFailedReason, askId?: string, expectedOpenedSeq?: number, folder?: string) {
    return folder === undefined ? deps.client.launchFailed(sessionId, reason, askId, expectedOpenedSeq)
      : deps.client.launchFailed(sessionId, reason, askId, expectedOpenedSeq, folder);
  }

  function reportFailure(scope: string, sessionId: string, reason: LaunchFailedReason, askId?: string, expectedOpenedSeq?: number,
    folder?: string): Promise<void> {
    return write('failed/' + sessionId, scope, async () => {
      const result = await sendFailure(sessionId, reason, askId, expectedOpenedSeq, folder);
      return result.ok;
    }, () => ({ scope, sessionId, operation: { kind: 'failure', reason, askId, expectedOpenedSeq, ...(folder !== undefined && { folder }) } }));
  }

  async function replay(record: LaunchRecovery): Promise<boolean> {
    const { scope, sessionId, operation: op } = record;
    const stillCurrent = () => deps.currentScope() === scope && deps.generation() !== null;
    if (!stillCurrent()) return false;
    switch (op.kind) {
      case 'revoke': {
        const result = await deps.client.revokeTokens(sessionId, op.seq);
        return result.ok || staleLaunch(result);
      }
      case 'failure': return (await sendFailure(sessionId, op.reason, op.askId, op.expectedOpenedSeq, op.folder)).ok;
      case 'unconfirmed': {
        const result = await deps.client.launchFailed(sessionId, 'go_check_unanswered', op.askId, op.openedSeq);
        if (!result.ok) return staleLaunch(result);
        if (op.seq !== undefined) {
          const revoked = await deps.client.revokeTokens(sessionId, op.seq);
          if (!revoked.ok && !staleLaunch(revoked)) return false;
        }
        await sweepBeforeRelease();
        return sendRelease(sessionId, op.seq);
      }
      case 'release':
        if (op.codexWorktree) await sweepThenEnd(sessionId, op.codexWorktree);
        else await sweepBeforeRelease();
        return sendRelease(sessionId, op.seq);
      case 'row': {
        let launchEnded = false;
        if (op.spawn) {
          const put = await deps.client.putHostedTab(sessionId, op.exit ? { ...op.spawn, knownExit: op.exit } : op.spawn, op.seq);
          if (!put.ok && !put.launchEnded) return staleLaunch(put);
          if (put.ok && put.replacedSession) {
            if (!stillCurrent()) return false;
            await finishEnded(put.replacedSession, scope);
          }
          launchEnded = !put.ok;
          // A quit, a resumable exit or a trust step may have kept the
          // worktrees. A permanently ended launch cannot use them again.
          if (launchEnded && op.exit && (op.exit.quitting || op.exit.exit_code !== 0 || op.spawn.trust_step)) {
            await release(sessionId, scope, op.seq, true);
          }
        }
        // A launch the user ended has no row for its visibility, but the
        // sidecar still keeps its exit's receipt.
        if (!launchEnded && op.visible !== null) {
          if (!stillCurrent()) return false;
          const result = await deps.client.setVisible(sessionId, op.visible, op.seq);
          if (!result.ok) return staleLaunch(result);
        }
        if (!op.exit) return true;
        if (!stillCurrent()) return false;
        const result = await deps.client.hostedTabExit(sessionId, op.exit, op.seq);
        return result.ok || staleLaunch(result);
      }
    }
  }

  for (const record of deps.recovery?.load() ?? []) {
    const op = record.operation;
    const key = [record.scope, record.sessionId, op.kind, 'seq' in op ? op.seq : null];
    writes.set('recovery/' + JSON.stringify(key), {
      scope: record.scope, revision: 0, send: () => replay(record), recovery: () => record,
    });
  }

  function checkpoint(): boolean {
    savedWrites.clear();
    for (const key of writes.keys()) savedWrites.add(key);
    return deps.recovery?.save([...starting.values(), ...[...writes.values()].map(job => job.recovery())]) !== false;
  }

  function forgetStarting(sessionId: string) {
    if (starting.delete(sessionId)) checkpoint();
  }

  function retireInference(r: Registration): Promise<void> {
    const lease = r.inference;
    if (!lease) return Promise.resolve();
    delete r.inference;
    const remaining = { ...r.hashes };
    delete remaining.inference;
    r.hashes = remaining;
    const tab = tabs.get(r.sessionId);
    if (tab?.launchSeq === r.launchSeq && tab.scope === r.scope) {
      tab.info = { ...tab.info, mindsHubAccessEnded: true };
      if (deps.currentScope() === r.scope) deps.emit({ type: 'relaunched', sessionId: r.sessionId });
    }
    /* Let a PUT dispatched before the change finish before deleting the
       same digest. Later registrations carry only the remaining hashes. */
    return Promise.resolve(r.sending).then(() => lease.revoke(), () => lease.revoke());
  }

  async function reconcile(): Promise<void> {
    const scope = deps.currentScope();
    const all = [...registrations.values()];
    const active = all.filter((r) => r.scope === scope);
    await Promise.allSettled([
      ...all.filter(r => r.scope !== scope).map(retireInference),
      ...active.map(async (r) => { if (!await ensureTokens(r)) scheduleRetry(); }),
      ...[...writes].map(([key, job]) => sendWrite(key, job)),
    ]);
  }

  function statusChanged(scope: string, sessionId: string): void {
    if (deps.currentScope() === scope) deps.emit({ type: 'status', sessionId });
  }

  function queueRestore(sessionId: string): () => void {
    const scope = deps.currentScope();
    const generation = deps.generation();
    if (!scope || generation === null || stopping || deps.quitting() || holds(sessionId) || endedSessions.has(sessionId)) {
      return () => {};
    }
    const queued = { scope, generation };
    queuedRestores.set(sessionId, queued);
    statusChanged(scope, sessionId);
    return () => {
      // Another pass may already have listed this session under a new sidecar or store.
      if (queuedRestores.get(sessionId) !== queued) return;
      queuedRestores.delete(sessionId);
      statusChanged(scope, sessionId);
    };
  }

  function cancelOpening(scope: string, sessionId: string): void {
    if (opening.get(sessionId) !== scope) return;
    opening.delete(sessionId);
    statusChanged(scope, sessionId);
  }

  async function trackOpening<T>(scope: string, sessionId: string, start: () => Promise<T>): Promise<T> {
    if (queuedRestores.get(sessionId)?.scope === scope) queuedRestores.delete(sessionId);
    opening.set(sessionId, scope);
    statusChanged(scope, sessionId);
    try {
      return await start();
    } finally {
      cancelOpening(scope, sessionId);
    }
  }

  function finishHistory(tab: HostedTab): void {
    if (recent.includes(tab)) return;
    recent.push(tab);
    while (recent.length > 16) {
      const oldest = recent.shift()!;
      oldest.buffer.clear();
      const { sessionId } = oldest.info;
      if (tabs.get(sessionId) === oldest) {
        tabs.delete(sessionId);
        statusChanged(oldest.scope, sessionId);
      }
    }
  }

  /* The spawn, the last view choice, and the exit share one ordered writer.
     A delayed response can never reopen or republish a running tab. A row the
     sidecar refuses with launch_ended is final: the write never sends the row
     again, stops the process and releases its worktrees once it settles, and
     still sends the exit's receipt. */
  function persist(tab: HostedTab): Promise<void> {
    const sessionId = tab.info.sessionId;
    const { launchSeq, scope } = tab;
    function retireIfStale(result: CallResult): boolean {
      if (!staleLaunch(result)) return false;
      tab.rowState = 'superseded';
      if (tabs.get(sessionId) === tab) statusChanged(scope, sessionId);
      const registration = registrations.get(sessionId);
      if (registration?.launchSeq === launchSeq && registration.scope === scope) registrations.delete(sessionId);
      // Retire this PTY only. The newer launch owns the session's files and worktrees.
      tab.host?.stop();
      tab.host = null;
      tab.env = {};
      deps.claudeProcessesChanged?.();
      if (tabs.get(sessionId) === tab) finishHistory(tab);
      return true;
    }
    return write('row/' + JSON.stringify([scope, sessionId, launchSeq]), scope, async () => {
      if (tab.rowState === 'superseded') return true;
      if (tab.rowState === 'pending' && !tab.launchEnded) {
        const put = await deps.client.putHostedTab(sessionId, tab.exit ? { ...tab.row, knownExit: tab.exit } : tab.row, launchSeq);
        if (!put.ok && !put.launchEnded) return retireIfStale(put);
        if (put.ok) {
          if (put.replacedSession) {
            if (deps.currentScope() !== scope) return false;
            await finishEnded(put.replacedSession, scope);
          }
          tab.rowState = 'confirmed';
          if (tabs.get(sessionId) === tab && deps.currentScope() === scope && !deps.quitting()) {
            /* End can beat the reply that confirms a retained exit.
               Let an existing reader find it without opening a page. */
            if (endedSessions.has(sessionId)) statusChanged(scope, sessionId);
            else if (tab.announce) {
              deps.emit({ type: 'opened', agent: tab.info });
              // An early exit has no separate exit event. Opened carries only the tab metadata.
              if (tab.exit && !tab.buffer.hasOutput) statusChanged(scope, sessionId);
            } else deps.emit({ type: 'relaunched', sessionId });
          }
        } else {
          tab.launchEnded = true;
          const wasEnded = endedSessions.has(sessionId);
          endedSessions.add(sessionId);
          if (!wasEnded && tabs.get(sessionId) === tab) statusChanged(scope, sessionId);
          /* ended() releases nothing for a tab the quit stops, or stopped, or
             whose process exited alone, since its agent could come back. This
             one can't. */
          const kept = tab.exit ? tab.exit.quitting || tab.info.resumable === true || tab.keptForStartAgain : deps.quitting();
          if (tab.info.resumable) tab.info = { ...tab.info, resumable: false };
          if (kept) await release(sessionId, scope, launchSeq);
        }
      }
      // A launch the user ended has no row for its visibility to land on. The
      // sidecar still keeps the exit's receipt, which closes a row that
      // registered before the end.
      while (!tab.launchEnded && tab.savedVisible !== tab.visible) {
        if (deps.currentScope() !== scope) return false;
        const next = tab.visible;
        const result = await deps.client.setVisible(sessionId, next, launchSeq);
        if (!result.ok) return retireIfStale(result);
        tab.savedVisible = next;
      }
      if (tab.exit && !tab.exitSaved) {
        if (deps.currentScope() !== scope) return false;
        const result = await deps.client.hostedTabExit(sessionId, tab.exit, launchSeq);
        if (!result.ok) return retireIfStale(result);
        tab.exitSaved = true;
      }
      return true;
    }, () => ({ scope, sessionId, operation: {
      kind: 'row', seq: launchSeq, spawn: tab.rowState === 'pending' && !tab.launchEnded ? tab.row : null,
      visible: tab.launchEnded || tab.savedVisible === tab.visible ? null : tab.visible, exit: tab.exitSaved ? null : tab.exit,
    } })).then(() => (tab.launchEnded ? ended(tab, null) : undefined));
  }

  function launchResult(tab: HostedTab): LaunchResult {
    if (tab.scope !== deps.currentScope()) return { ok: false, refusal: { code: 'go_unanswered' } };
    if (tab.rowState === 'superseded') return { ok: false, refusal: { code: 'go_refused', go: 'go_changed' } };
    if (tab.rowState === 'pending') return { ok: false, refusal: { code: 'row_pending', sessionId: tab.info.sessionId } };
    return { ok: true, agent: tab.info };
  }

  /* Checks the Project's extra folders a launch or a relaunch passes,
     right before the spawn. Each must still be a folder at the
     very path the sidecar checked. One that is missing, can't be read
     (EACCES, EIO or any other failure, which says only that the folder
     can't be used), or now resolves somewhere else, as when a link replaced
     one of its components, throws ExtraFolderUnavailableError naming it. */
  async function checkExtraFolders(sessionId: string, extraFolders: readonly string[]): Promise<void> {
    for (const folder of extraFolders) {
      let available: boolean;
      try {
        available = await deps.realpath(folder) === folder && await deps.folderExists(folder);
      } catch (error) {
        /* The error's type and frames only: its message names the folder. */
        diagnostic(LOGGER, 'WARNING', 'factory_extra_folder_unreadable', { session_id: sessionId }, error);
        available = false;
      }
      if (!available) throw new ExtraFolderUnavailableError(folder);
    }
  }

  /* The trust roots a launch needs (findTrustRoots), read once each and all
     at once with the tab's own environment: each folder it passes, in Claude
     Code's order, when the sidecar takes the wait list (`waits`), else each
     folder the person trusted (`trusted`); and, when any folder is trusted,
     the checkouts of the repositories the person declined
     (claude_trust.declined_checkouts), whose roots no trusted linked
     worktree may trust. */
  function launchTrustRoots(
    input: TrustWaitInput, trusted: readonly string[], declinedRepositories: readonly string[], waits: boolean,
    env: Readonly<Record<string, string>>,
  ): Promise<ReadonlyMap<string, FoundRoot>> {
    const folders = waits ? trustWaitOrder(input) : trusted;
    return findTrustRoots([...folders, ...(trusted.length > 0 ? declinedRepositories : [])], {
      gitRoots: (folder) => deps.claudeTrust.gitRoots(folder, env), realpath: deps.claudeTrust.realpath, home: claudeConfigLocations(env, homedir()).home,
    });
  }

  /* Records Claude Code's lasting trust for the roots of the folders the
     person trusted (trustedRoots), in the config file the tab's own
     environment names (`env`, whose CLAUDE_CONFIG_DIR a hosted or
     own-profile tab moves), so its claude starts with no "Adding a new
     directory" prompt for them. A folder with no root Claude Code keys trust
     on, or a write that can't happen, is logged and leaves the tab to ask for
     that folder as it does today. */
  async function recordTrust(sessionId: string, planned: TrustedRoots, env: Readonly<Record<string, string>>): Promise<void> {
    for (const { refused, error } of planned.refused) {
      if (refused === 'unreadable') diagnostic(LOGGER, 'WARNING', 'factory_claude_trust_root_unreadable', error, { session_id: sessionId });
      else diagnostic(LOGGER, 'INFO', `factory_claude_trust_refused_${refused}`, { session_id: sessionId });
    }
    const { roots } = planned;
    if (roots.length === 0) return;
    const { globalConfigFile } = claudeConfigLocations(env, homedir());
    const written = await deps.claudeTrust.record(globalConfigFile, roots);
    if (written.kind === 'skipped') {
      diagnostic(LOGGER, 'WARNING', `factory_claude_trust_skipped_${written.reason}`, { session_id: sessionId, count: roots.length });
    } else if (written.kind === 'readback_failed') {
      diagnostic(LOGGER, 'WARNING', 'factory_claude_trust_readback_failed', { session_id: sessionId, count: roots.length });
    } else if (written.kind === 'recorded') {
      diagnostic(LOGGER, 'INFO', 'factory_claude_trust_recorded', { session_id: sessionId, count: written.roots.length });
    }
  }

  /* The folders this launch's Claude Code process will ask to trust
     (trustWaitFolders), from the launch's trust roots (`found`), read after
     recordTrust in the config file the tab's own environment names.
     `trust` is the launch answer's claude_trust, so a folder the person
     declined is one the Project's question doesn't answer. Undefined when
     the sidecar doesn't serve CLAUDE_TRUST_WAIT_MARKER (`waits` false), and
     when the read fails, which is logged: the spawn then sends no list
     rather than a wrong one. While the sidecar's markers can't be read, the
     list is made anyway, and the spawn's write reads them again before it
     sends it (putHostedTab in launch-client.ts). */
  async function trustWait(
    sessionId: string, input: TrustWaitInput & { readonly trust: ClaudeTrust }, found: ReadonlyMap<string, FoundRoot>, waits: boolean,
    env: Readonly<Record<string, string>>,
  ): Promise<ClaudeTrustWaitFolder[] | undefined> {
    if (!waits) return undefined;
    const { globalConfigFile } = claudeConfigLocations(env, homedir());
    try {
      const readings = await claudeTrustReadings(trustWaitOrder(input), found, globalConfigFile, deps.claudeTrust.files);
      const waiting = readings && trustWaitFolders({ ...input, readings, platform: deps.claudeTrust.platform ?? process.platform });
      if (waiting) return waiting;
      diagnostic(LOGGER, 'WARNING', 'factory_claude_trust_wait_unread', { session_id: sessionId });
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_claude_trust_wait_unread', error, { session_id: sessionId });
    }
    return undefined;
  }

  /* The checked extra folders a launch passes after the worktrees.
     A folder that is the agent's working folder or one of its worktrees, by
     realpath, or one the list names twice, goes only once. */
  async function extraFoldersBeside(extraFolders: readonly string[], worktrees: readonly string[]): Promise<string[]> {
    if (extraFolders.length === 0) return [];
    const taken = new Set(await Promise.all(worktrees.map((worktree) => deps.realpath(worktree))));
    const added: string[] = [];
    for (const folder of extraFolders) {
      if (taken.has(folder)) continue;
      taken.add(folder);
      added.push(folder);
    }
    return added;
  }

  /* Keeps the notice of a restore that an extra folder or the Library
     folder check stopped, replacing the agent's older one, and tells the
     window while the store is current. */
  function restoreStopped(scope: string, notice: RestoreStopNotice): void {
    restoreStopNotices.set(notice.sessionId, { scope, notice });
    if (deps.currentScope() === scope) deps.emit({ type: 'extra_folder_unavailable', notice });
  }

  /* How this launch gives the agent Cowork's tools. Under the lock, the
     folder the sidecar made for it, a worktree or a private folder, gets the
     skills and the shared entry, or the agent goes without them when that
     fails; without it, the folder loses the Cowork skills it still holds.
     `worktree` is null for a Project's own folder. */
  async function sideloadTools(
    sessionId: string, planned: CoworkTools, worktree: string | null, skills: readonly PluginSkill[], claudePath: string,
    env: Readonly<Record<string, string>>,
  ): Promise<CoworkTools> {
    if (worktree === null) return planned;
    if (planned === 'local_entry') return deps.sideload.deliver({ sessionId, worktree, skills, claudePath, env });
    if (planned === 'flags') await deps.sideload.clear({ sessionId, worktree, claudePath, env });
    return planned;
  }

  function argsInput(
    answer: GoCheckAnswer, harnessSessionId: string, folder: string, extraDirs: readonly string[], coworkTools: CoworkTools,
    denied: Pick<ClaudeArgsInput, 'sendGateHolds' | 'refusedEdits'>,
  ): ClaudeArgsInput {
    return {
      name: answer.name,
      harnessSessionId,
      forkOf: answer.sub_session?.fork_of,
      sessionFolder: folder,
      model: answer.model,
      effort: answer.effort,
      ultracode: answer.ultracode,
      permissionMode: answer.permission_mode,
      extraDirs,
      coworkTools,
      ...denied,
      startLine: answer.start_line,
    };
  }

  function waitForStart(host: PtyHost): Promise<number> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new LaunchStepFailed('spawn_failed')), startTimeoutMs);
      host.onMessage((message) => {
        if (message.type === 'started' && Number.isSafeInteger(message.pid) && message.pid > 0) {
          clearTimeout(timer);
          resolve(message.pid);
        } else if (message.type === 'error' || message.type === 'exit') {
          clearTimeout(timer);
          reject(new LaunchStepFailed('spawn_failed'));
        }
      });
      host.onGone(() => {
        clearTimeout(timer);
        reject(new LaunchStepFailed('spawn_failed'));
      });
    });
  }

  /* `cause` says why the process ends (EndCause). A quit, and a stop that
     keeps the row, leave the worktrees and the row open for the next start.
     A process that a signal or a non-zero code ends alone keeps its worktrees
     for Resume, and its exit receipt closes the row. A clean exit 0 alone,
     as `/exit` makes, is the agent's end: the sidecar reads it as done, and
     the page offers no Resume. It, and every other stop, releases the
     worktrees once claude is gone. A Codex trust step that exits alone, as
     the user quits Codex after trusting its hooks, keeps its worktrees for
     its Start or Resume, and offers no other Resume. Its receipt says what
     happened, as any other's does: the sidecar reads the exit of a process
     whose spawn record said trust_step as the trust step's, whatever its
     code, and leaves the agent Stopped with its folders
     (session_launches.runs_the_trust_step in cowork-server), and a quit
     leaves its launch open for the next start's restore. */
  function ended(tab: HostedTab, exitCode: number | null, cause: EndCause = 'asked'): Promise<void> {
    if (tab.exit || tab.rowState === 'superseded') return Promise.resolve();
    const { sessionId } = tab.info;
    const quitting = deps.quitting() || cause === 'kept' || cause === 'relaunch';
    /* A quitting receipt says when Cowork hung up the process, before the
       hang-up below, so the sidecar keeps the asks the dying process closed
       from then on as kept cards. A relaunch's says so, so the sidecar keeps
       the tab's queued sends for the process that follows. */
    tab.exit = {
      quitting, exit_code: exitCode, pid: tab.row.pid,
      ...(quitting && { hung_up_at: new Date(deps.wallNow?.() ?? Date.now()).toISOString() }),
      ...(cause === 'relaunch' && !deps.quitting() && { relaunching: true }),
    };
    tab.buffer.finish(exitCode);
    const current = tabs.get(sessionId) === tab;
    if (current) finishHistory(tab);
    const trustStep = tab.info.trustStep === true;
    const resumable = !trustStep && cause === 'alone' && current && !quitting && exitCode !== 0;
    tab.keptForStartAgain = trustStep && cause === 'alone' && current && !quitting;
    /* The launch a plan's restart ends keeps its restart line until the
       relaunch carries it on; any other end, as the resumed launch's exit
       before its go, takes it off. The page hears that before the exit. */
    if (cause !== 'relaunch') endRestartMarks(tab);
    tab.info = { ...tab.info, running: false, exitCode, resumable };
    if (current && tab.rowState === 'confirmed' && deps.currentScope() === tab.scope) {
      deps.emit({ type: 'exit', sessionId, exitCode, resumable });
      if (!tab.buffer.hasOutput) statusChanged(tab.scope, sessionId);
    }
    if (current && !quitting) deps.agentEnded?.(sessionId, comesBack(tab));
    const host = tab.host;
    tab.host = null;
    tab.env = {};
    deps.claudeProcessesChanged?.();
    /* A frozen holder can't take the hang-up, so a quit, or an end Cowork
       asked for, kills it and the commands the freeze stopped with it. */
    const killing = tab.frozen && (quitting || cause === 'asked') ? killFrozen(tab.row.pid) : null;
    /* A tab a newer launch superseded stops at once: the newer launch owns
       the session's worktrees, so nothing waits to release them. */
    if ((quitting && cause !== 'relaunch') || !current) host?.stop();
    if (current) deps.redirects.forget(sessionId);
    const r = registrations.get(sessionId);
    return Promise.allSettled([
      killing,
      r?.launchSeq === tab.launchSeq && r.scope === tab.scope && revoke(sessionId, r),
      current && (!quitting || cause === 'relaunch') &&
        trackStop(sessionId, stopThenRelease(tab, host, exitCode !== null, !quitting && !resumable && !tab.keptForStartAgain, killing)),
      persist(tab),
    ]).then(() => {});
  }

  /* SIGKILL to a frozen CLI and every process descended from it, which acts
     on no other signal and must not run again. The tree is read first, since
     a command in a session of its own loses the CLI as its parent when it
     dies. */
  async function killFrozen(pid: number): Promise<void> {
    const tree = await deps.processTree?.(pid) ?? null;
    deps.killProcessGroup(pid);
    if (tree) await deps.endProcesses?.(tree);
  }

  /* Whether an exited tab's agent comes back: a tab that stopped for a quit,
     a stop that keeps its row or a relaunch comes back with the next start,
     one whose process exited alone offers Resume, and a trust step that
     exited alone offers its Start or Resume. */
  function comesBack(tab: HostedTab): boolean {
    return tab.exit?.quitting === true || tab.info.resumable === true || tab.keptForStartAgain === true;
  }

  function trackStop(sessionId: string, stop: Promise<void>): Promise<void> {
    stopsUnderway.add(stop);
    stopsBySession.set(sessionId, stop);
    return stop.finally(() => {
      stopsUnderway.delete(stop);
      if (stopsBySession.get(sessionId) === stop) stopsBySession.delete(sessionId);
    });
  }

  /* Whether claude's exit message arrives within `ms`. */
  function exitWithin(exited: Promise<void>, ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
    return Promise.race([exited.then(() => true), late]).finally(() => clearTimeout(timer));
  }

  /* Stops the host, then releases the worktrees when `releaseAfter`. claude
     runs its SessionEnd hooks as it exits, and they can still write into the
     worktree, so a CLI that hasn't exited, claude or codex, gets the hang-up
     and up to claudeExitWaitMs to exit, then SIGKILL to its process group,
     before anything is released. A host that is gone can't report the exit,
     so its CLI gets the whole wait, since the closed pty hung it up. A process
     that exited alone keeps its worktrees, and its CLI still gets the wait; a
     relaunch of the session waits for this stop (stopsBySession), so a Resume
     never runs beside it. The commands the CLI started in sessions of their
     own outlive the hang-up and the group kill, so the tree read before the
     hang-up ends what is left of them once the CLI is gone. A frozen CLI
     dies at once (`killing`). */
  async function stopThenRelease(
    tab: HostedTab, host: PtyHost | null, exited: boolean, releaseAfter: boolean, killing: Promise<void> | null,
  ): Promise<void> {
    if (host && !exited && killing) {
      await killing;
    } else if (host && !exited) {
      const tree = await deps.processTree?.(tab.row.pid) ?? null;
      host.hangUp();
      if (!await exitWithin(tab.cliExited, claudeExitWaitMs)) deps.killProcessGroup(tab.row.pid);
      if (tree) await deps.endProcesses?.(tree.slice(1), COMMAND_EXIT_WAIT_MS);
    }
    host?.stop();
    if (releaseAfter) await release(tab.info.sessionId, tab.scope, tab.launchSeq);
  }

  /* Whether a Claude · MindsHub launch, `hosted`, opens on Claude Code's
     first-run setup, which the go or relaunch body says as
     first_run_setup, so the row names the setup in place of the trust wait. */
  async function opensOnSetup(hosted: boolean): Promise<boolean> {
    return hosted && deps.hostedSetupUnfinished !== undefined && await deps.hostedSetupUnfinished();
  }

  async function launchTelemetry(env: Readonly<Record<string, string>>, hostedProjectId?: string): Promise<TelemetryChoice> {
    const read = await deps.telemetryChoice(env, hostedProjectId);
    return read === 'cowork' && deps.sidecarPort() !== null ? 'cowork' : 'user_exporter';
  }

  /* A spawn's telemetry block. Cowork's names the running sidecar's port,
     which setup may have outlived. */
  function sessionTelemetry(choice: TelemetryChoice, tokens: CapabilityTokens): SessionTelemetry {
    if (choice !== 'cowork') return { choice: 'user_exporter' };
    const port = deps.sidecarPort();
    if (port === null || deps.generation() === null) throw new LaunchStepFailed('tokens_failed');
    return { choice: 'cowork', sidecarPort: port, token: tokens.telemetry };
  }

  /* Stops a launch when one of the config folders its tab's harness loads,
     as the environment `env` its process gets names them, is, holds or sits
     inside one of `libraryFolders` (libraryFolderOverlap()), and records the
     stop under the launch's `stop` key (libraryFolderStops). It runs as soon
     as the go or relaunch answer names the folders, ahead of the launch's
     tokens, worktrees, sideload and session files, so before the spawn
     writes. The warning names no path; only the window hears the folders. */
  async function checkLibraryFolders(check: {
    readonly stop: string;
    readonly sessionId: string;
    readonly libraryFolders: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly harness: HostedHarness;
  }): Promise<void> {
    const overlap = await libraryFolderOverlap(check.libraryFolders, check.env, check.harness);
    if (overlap === null) {
      libraryFolderStops.delete(check.stop);
      return;
    }
    libraryFolderStops.add(check.stop);
    diagnostic(LOGGER, 'WARNING', 'factory_library_folder_overlaps_config', { session_id: check.sessionId });
    throw new LibraryFolderOverlapsConfig(overlap);
  }

  /* The environment a Claude Code tab's process reads its config folders
     from, out of `env`, the login shell's with an own-login profile's
     CLAUDE_CONFIG_DIR where the launch recorded one: `env` itself on the
     user's own sign-in, and on MindsHub the variables applyMindsHubEnvironment
     keeps, with the account's shared config folder under the account home
     (mindshubConfigDir in coding-resume.ts), which prepareMindsHubConfig
     makes. null for a MindsHub tab with no account home, which
     hostedEnvironment() refuses before any spawn. */
  function claudeTabConfigEnv(
    launchMode: 'own_login' | 'mindshub' | null | undefined, env: Readonly<Record<string, string>>,
  ): Readonly<Record<string, string>> | null {
    if (launchMode !== 'mindshub') return env;
    const accountHome = deps.accountHome();
    return accountHome ? mindsHubConfigEnvironment(env, mindshubConfigDir(accountHome)) : null;
  }

  /* A go's or a relaunch's checks and tab environment. The login shell is
     read again, fresh, when the Library folder check stopped the launch's
     own `stop` key (libraryFolderStops), but only once per restore pass
     (`pass`). The context goes only when set, as the window's own read
     sends it. */
  function launchPreflight(stop: string, pass: RestorePass | undefined, harness: HostedHarness, context?: LaunchCheckContext): Promise<LaunchPreflight> {
    if (libraryFolderStops.has(stop) && !pass?.shellRead) {
      if (pass) pass.shellRead = true;
      return deps.preflight(harness, context, { fresh: true });
    }
    return context ? deps.preflight(harness, context) : deps.preflight(harness);
  }

  /* The settings and files a spawn writes into its session folder, for a go
     and every relaunch alike. The sidecar checks the memory folder against
     the config folders its own environment names, and the tab's environment
     may name others, so a folder that reaches the tab's agent config goes
     from settings.json here, with a warning that names no path. */
  async function sessionFiles(request: SessionFilesRequest): Promise<{ telemetry: SessionTelemetry; contents: SessionFolderContents }> {
    const telemetry = sessionTelemetry(request.telemetryChoice, request.tokens);
    const memoryFolder = request.autoMemoryDirectory;
    const reachesConfig = memoryFolder !== null && await memoryFolderReachesConfig(memoryFolder, request.env, homedir());
    if (reachesConfig) diagnostic(LOGGER, 'WARNING', 'factory_memory_folder_dropped', { session_id: request.sessionId });
    /* Every checkout of a Cowork home shares the send gate's helper, so it is
       written again for this spawn, and the one the tab runs is this build's. */
    try {
      deps.installSendGate(request.accountHome);
    } catch {
      throw new LaunchStepFailed('files_failed');
    }
    const settings = buildSessionSettings({
      accountHome: request.accountHome,
      sessionFolder: request.folder,
      claudeVersion: request.harnessVersion,
      sendGateHolds: request.gates.sendGateHolds,
      configFolders: {
        tab: claudeConfigLocations(request.tabEnv, homedir()).configDir, personal: claudeConfigLocations(request.env, homedir()).configDir,
      },
      asks: claudeAsks(linearOrGitHubToolServers(request.keys), {
        mode: request.startMode, claudeVersion: request.harnessVersion, hooksMayBeOff: request.gates.hooksMayBeOff,
      }),
      telemetry,
      ultracodeInSettings: request.ultracode === 'settings',
      autoMemoryDirectory: reachesConfig ? null : memoryFolder,
      askFirst: request.askFirst,
      editRules: await launchEditRules({ approvedWorktrees: request.approvedWorktrees, autoMode: request.autoModeFolders }),
      readFolders: request.readFolders,
      refusedEdits: request.refusedEdits,
    });
    return {
      telemetry,
      contents: {
        settings,
        mcpConfig: buildMcpConfig(request.accountHome, request.folder),
        pluginManifest: buildPluginManifest(),
        memoryMd: request.memoryMd,
        tokens: buildTokensFile(request.tokens),
        pluginSkills: request.pluginSkills,
      },
    };
  }

  /* A first launch's config read before the go, with its checks. With the
     one checkout a window names, it reads what the spawn will read
     (codexCheckoutConfigChecks()):
     - With a base ref, the go makes a new worktree at that ref. It has no
       trust entry of its own, so Codex takes the main checkout root's, and
       its .codex/config.toml is the one the ref holds, which the read takes
       through Git and never from the checkout's working copy, or, when the
       ref holds none, the checkout's ignored one that the go copies in.
     - With none, the tab starts in the checkout itself, as an in-place
       writer's branch folder or a main checkout, and the read names it and
       its main checkout root, as spawnCodex() will.
     With several, it reads Codex's files with no folder and the trust of
     each checkout's main checkout root alone. null when a file can't be
     read. */
  async function codexFirstRead(codex: CodexLaunchDeps, env: Readonly<Record<string, string>>, checkouts: readonly CodexCheckout[]): Promise<CodexRead | null> {
    if (checkouts.length === 1) {
      const [{ path, baseRef, includeCopy }] = checkouts;
      const root = await deps.mainCheckoutRoot(path, env);
      const config = await codex.config(env, baseRef === null
        ? { cwd: path, mainCheckoutRoot: root }
        : { checkout: path, mainCheckoutRoot: root ?? path, ref: baseRef, includeCopy });
      return config === null ? null : { config, checks: codexCheckoutConfigChecks(config) };
    }
    const roots = await Promise.all(checkouts.map(async ({ path }) => (await deps.mainCheckoutRoot(path, env)) ?? path));
    const config = await codex.config(env, null);
    const trust = roots.length === 0 ? [] : await codex.checkoutTrust(env, roots);
    if (config === null || trust === null) return null;
    return { config, checks: [...codexConfigChecks(config), ...codexCheckoutChecks(trust)] };
  }

  /* A Codex launch's config read, telemetry choice and trust decision. A
     config file Cowork can't read stops it before the go: Codex wouldn't
     start on it, and its Linear and GitHub servers would go unasked. So
     does codexConfigChecks()'s refusal: a name the launch can't make ask
     first, a server named as Cowork's own, or, where `cwd` names the tab's
     folder, a folder Codex doesn't trust, a Linear or GitHub server only
     its project file defines while it has no trust entry, or one only a
     trusted folder's file defines at a url that may hold a secret. A
     first launch learns its folder only from the go, so it reads the
     `checkouts` the window names instead (codexFirstRead()): a refusal
     there stops it, and a warning goes on only once the window showed it
     (`acknowledged`), as the preflight's do. The spawn reads the folder
     itself again. With `codexPath`, it also asks that codex whether it
     trusts Cowork's hooks (codex-hook-trust.ts), and anything short of
     trusted opens the trust step. */
  async function codexStart(env: Readonly<Record<string, string>>, request: {
    readonly cwd: string | null;
    readonly checkouts: readonly CodexCheckout[];
    readonly acknowledged: readonly LaunchCheck[];
    readonly codexPath: string | null;
  }): Promise<
    { readonly ok: true; readonly start: CodexStart } | { readonly ok: false; readonly refusal: Extract<LaunchResult, { ok: false }>['refusal'] }
  > {
    const { cwd, codexPath } = request;
    const accountHome = deps.accountHome();
    if (!deps.codex || !accountHome) return { ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } };
    let read: CodexRead | null;
    if (cwd === null) read = await codexFirstRead(deps.codex, env, request.checkouts);
    else {
      const config = await deps.codex.config(env, { cwd, mainCheckoutRoot: await deps.mainCheckoutRoot(cwd, env) });
      read = config === null ? null : { config, checks: codexConfigChecks(config) };
    }
    if (!read) return { ok: false, refusal: { code: 'launch_failed', reason: 'config_unreadable' } };
    const { config, checks } = read;
    if (needsReview(checks, request.acknowledged)) return { ok: false, refusal: { code: 'checks', checks } };
    const hooks = codexPath === null ? null : await deps.codex.hookTrust({ codexPath, env, accountHome });
    return { ok: true, start: {
      askServers: config.askServers,
      apps: config.apps,
      telemetry: !config.userExporter && deps.sidecarPort() !== null ? 'cowork' : 'user_exporter',
      hooks,
      trustStep: hooks !== null && hooks !== 'trusted',
    } };
  }

  /* A go's arguments for the start line, the model and the effort its pick names. */
  function codexGoArgs(answer: Pick<GoCheckAnswer, 'model' | 'effort' | 'start_line'>): (session: CodexSessionInput) => CodexArgsResult {
    return (session) => buildCodexArgs({ ...session, model: answer.model, effort: answer.effort, startLine: answer.start_line });
  }

  /* A Codex tab's session folder. Codex reads none of it: the bridge reads
     tokens.json, as a Claude Code tab's does, and the rest keeps the folder
     in the one shape a relaunch rewrites. */
  function codexFiles(request: Pick<SessionFilesRequest, 'accountHome' | 'folder' | 'tokens' | 'telemetryChoice' | 'memoryMd'>):
    { telemetry: SessionTelemetry; contents: SessionFolderContents } {
    const telemetry = sessionTelemetry(request.telemetryChoice, request.tokens);
    return {
      telemetry,
      contents: {
        settings: {},
        mcpConfig: buildMcpConfig(request.accountHome, request.folder),
        pluginManifest: buildPluginManifest(),
        memoryMd: request.memoryMd,
        tokens: buildTokensFile(request.tokens),
        pluginSkills: [],
      },
    };
  }

  /* The spawn half of a Codex tab's launch and relaunch: the rules in its
     worktree, the session folder for the bridge, the headers helper, the
     arguments, and the tokens in Codex's environment, which the commands
     Codex runs see blank. The trust step writes the rules and the folder
     too, so its Start or Resume finds them. */
  async function spawnCodex(spawn: CodexSpawn): Promise<{ tab: HostedTab; registrationWrite: Promise<void> }> {
    const codexDeps = deps.codex;
    if (!codexDeps) throw new LaunchStepFailed('spawn_failed');
    const { accountHome, folder, tokens, codex } = spawn;
    /* The spawn reads Codex's config files once, here, for the launch's
       arguments and its ask-first flags. The folder exists now, so the same
       read checks Codex's trust for it and its project file before anything
       is written, the trust step's too: Codex loads no cowork.rules in an
       untrusted folder. This is the backstop for the read before the go. */
    const cwd = spawn.info.cwd;
    const config = await codexDeps.config(spawn.env, { cwd, mainCheckoutRoot: await deps.mainCheckoutRoot(cwd, spawn.env) });
    spawn.assertActive();
    if (!config) throw new LaunchStepFailed('config_unreadable');
    const checks = codexConfigChecks(config);
    if (checks.length > 0) throw new SpawnChecksRefused(checks);
    let skillsDelivered = false;
    if (spawn.skills.length > 0) {
      skillsDelivered = spawn.row.worktree !== null && await deps.sideload.codexSkills({
        sessionId: spawn.info.sessionId, worktree: cwd, env: spawn.env, skills: spawn.skills,
      });
      if (!skillsDelivered) {
        const level = writesCode(spawn.info.flowAgent) ? 'refusal' : 'warning';
        const check = { code: 'codex_skills_no_repository', level } as const;
        if (needsReview([check], spawn.skillWarnings)) throw new SpawnChecksRefused([check]);
      }
      spawn.assertActive();
    }
    const rules = await codexDeps.writeRules({
      folder: spawn.info.cwd, sidecarMade: spawn.row.worktree !== null, extraDirs: [...spawn.row.extra_dirs, ...spawn.extraFolders],
      env: spawn.env,
    });
    if (!rules.ok) {
      diagnostic(LOGGER, 'WARNING', `factory_codex_rules_${rules.cause}`, { session_id: spawn.info.sessionId }, rules.error);
      throw new LaunchStepFailed('files_failed');
    }
    spawn.assertActive();
    const files = codexFiles({ accountHome, folder, tokens, telemetryChoice: spawn.telemetryChoice, memoryMd: spawn.memoryMd });
    const written = await (spawn.rewrite ? deps.rewriteFolder : deps.writeFolder)(sessionFilePaths(folder), files.contents);
    if (!written.ok) throw new LaunchStepFailed('files_failed');
    spawn.written?.(folder);
    if (files.telemetry.choice === 'cowork') {
      try {
        codexDeps.installHeadersHelper(accountHome);
      } catch {
        throw new LaunchStepFailed('files_failed');
      }
    }
    /* The shell check's helper, written again for this spawn, the trust
       step's too, since Codex runs the agent there once the user trusts
       the hooks. Every checkout of a Cowork home shares the file, so the
       one Codex runs is this build's. */
    try {
      codexDeps.installShellHelper(accountHome);
    } catch {
      throw new LaunchStepFailed('files_failed');
    }
    /* The trust step uses the starting permissions. A working writer can resume
       with the permissions granted by approval of its current plan. */
    const recommendation = spawn.askFirstAgent === null ? null : codexRecommendation(spawn.askFirstAgent, config.reading);
    const recommended = (spawn.planApproved && !codex.trustStep ? recommendation?.afterPlanGo : recommendation?.start) ?? null;
    const addsFolders = !codex.trustStep && spawn.row.extra_dirs.length + spawn.extraFolders.length > 0;
    const withFolders = (chosen: CodexSetting) => addsFolders ? codexFolderSetting(chosen, config.reading, config.folderProfile) : chosen;
    const setting = recommended && withFolders(recommended);
    const askFirst = spawn.askFirstAgent === null ? [] : codexAskFirstArgs(setting);
    /* Codex applies the user's writable_roots only under a sandbox, so a
       profile that goes as one brings none of them. */
    const ownRoots = setting?.kind !== 'sandbox' ? null : recommended?.kind === 'sandbox' ? config.writableRoots : [];
    /* A launch past its trust step that starts in the ask-first setting
       moves to the after-approval one when the user approves the plan. */
    const goSetting = recommendation?.afterPlanGo && !spawn.planApproved && !codex.trustStep ? withFolders(recommendation.afterPlanGo) : null;
    const planGo = goSetting === null ? undefined : codexPermissionsCommand(goSetting);
    const folderProfile = [setting, goSetting].some((chosen) => chosen?.kind === 'own_profile') ? config.folderProfile : null;
    let args: readonly string[];
    let env = spawn.env;
    if (codex.trustStep) {
      args = codexTrustArgs({ accountHome, askServers: config.askServers, apps: config.apps, askFirst });
    } else {
      const built = spawn.args({
        accountHome, sessionFolder: folder, askServers: config.askServers, apps: config.apps, telemetry: files.telemetry,
        extraDirs: spawn.row.extra_dirs, extraFolders: spawn.extraFolders, ownRoots, folderProfile, askFirst,
      });
      if (!built.ok) throw new LaunchStepFailed(ARGS_REFUSAL_REASONS[built.refused]);
      args = built.args;
      env = { ...env, COWORK_SESSION_TOKEN: tokens.mcp, COWORK_HOOK_TOKEN: tokens.hooks, COWORK_TELEMETRY_TOKEN: tokens.telemetry };
    }
    /* The Codex home the process runs with, where Codex writes the
       conversation's rollout: the folder of the config.toml the spawn's
       read names (codexLocations() in permission-reading.ts, from the tab's
       login-shell environment). The sidecar's own environment may name
       another, so the row carries it for the reader of a usage limit's
       reset time. A home the sidecar would refuse goes unsent, and the
       sidecar falls back to its own. The row also says when the process
       runs Codex's trust step, a go's or one opened in place of a resume,
       since the sidecar's trust watcher counts its ten seconds from it and
       a relaunch's answer may not say so. */
    const codexHome = dirname(config.reading.configFile);
    const row: TabSpawn['row'] = {
      ...spawn.row,
      ...(!skillsDelivered && { project_skills_off: true }),
      ...(sidecarTakesConfigDir(codexHome) && { codex_home: codexHome }),
      ...(codex.trustStep && { trust_step: true }),
    };
    return spawnTab({
      ...spawn, row, info: rules.written ? spawn.info : { ...spawn.info, noWriteAsks: true },
      telemetry: files.telemetry, cliPath: spawn.codexPath, args, env, editorModeRequest: null,
      ...(codex.trustStep && { afterTrust: spawn.afterTrust }),
      ...(planGo !== undefined && { planGo }),
    });
  }

  /* The spawn half a launch and a relaunch share: the last token and port
     check, the fork and its listeners, claude's start, and the tab's install.
     It returns once the tab is installed, with the row write, or the end of a
     process that is already gone, under way. */
  async function spawnTab(spawn: TabSpawn): Promise<{ tab: HostedTab; registrationWrite: Promise<void> }> {
    const { scope, registration, telemetry } = spawn;
    const { sessionId } = spawn.info;
    spawn.assertActive();
    if (!await ensureTokens(registration)) throw new LaunchStepFailed('tokens_failed');
    spawn.assertActive();
    if (registration.generation !== deps.generation() ||
        (telemetry.choice === 'cowork' && telemetry.sidecarPort !== deps.sidecarPort())) {
      throw new LaunchStepFailed('tokens_failed');
    }
    if (registration.hostedProjectId && !registration.inference) throw new MindsHubLaunchError('MindsHub access ended: your sign-in or organization changed.');
    /* No CLI starts before the start's sweep ended the ones the last run left. */
    await deps.agentProcesses?.sweep();
    spawn.assertActive();
    const host = deps.forkPtyHost();
    spawn.forked(host);
    const buffer = new TerminalBuffer();
    let ownedTab: HostedTab | null = null;
    let earlyExit: { code: number | null } | undefined;
    let cliGone!: () => void;
    const cliExited = new Promise<void>((resolve) => { cliGone = resolve; });
    const onExit = (code: number | null) => {
      if (ownedTab) void ended(ownedTab, code, 'alone');
      else earlyExit ??= { code };
    };
    host.onMessage((message) => {
      if (message.type === 'exit') {
        cliGone();
        if (ownedTab) deps.agentProcesses?.exited(ownedTab.row.pid);
        // A shell reports a process a signal ended as 128 plus the signal.
        onExit(message.signal ? 128 + message.signal : message.exitCode);
      }
      if (message.type === 'data') {
        const chunk = buffer.append(message.data, message.size);
        if (chunk && ownedTab?.rowState === 'confirmed' && tabs.get(sessionId) === ownedTab && deps.currentScope() === scope) deps.emit({ type: 'data', sessionId, chunk });
      }
      if (message.type === 'restored') ownedTab?.restores.get(message.id)?.(new Date(message.at), message.kind);
    });
    host.onGone(() => onExit(null));
    const started = waitForStart(host);
    host.start({
      harness: spawn.info.harness ?? 'claude_code', cliPath: spawn.cliPath, args: spawn.args, cwd: spawn.info.cwd, env: spawn.env,
      cols: INITIAL_COLS, rows: INITIAL_ROWS,
    });
    const pid = await started;
    /* A saved key may change between fork and the child's started receipt. */
    if (registration.hostedProjectId && !registration.inference) {
      throw new MindsHubLaunchError('MindsHub access ended: your sign-in or organization changed.');
    }
    const spawnedAt = Date.now();
    // Use the environment passed to this PTY, including MindsHub's profile override on both launch and resume.
    const claudeConfigDir = spawn.info.harness === 'codex_tab' ? null : claudeConfigLocations(spawn.env, homedir()).configDir;
    const processEnv = { ...spawn.env };
    if (registration.hostedProjectId) {
      /* The state check calls no model, so it needs no token. The address
         goes with the token: Claude Code given an address alone still uses a
         saved sign-in, and would send it there. */
      delete processEnv.ANTHROPIC_AUTH_TOKEN;
      delete processEnv.ANTHROPIC_BASE_URL;
    }
    const tab: HostedTab = {
      scope, askId: spawn.askId, openedSeq: spawn.openedSeq, info: { ...spawn.info, running: true, exitCode: null }, host, buffer,
      cliExited, launchSeq: spawn.launchSeq, rowState: 'pending', launchEnded: false, visible: spawn.visible,
      savedVisible: spawn.visible, exit: null, exitSaved: false, hostedProjectId: registration.hostedProjectId,
      row: { ...spawn.row, pid, ...(claudeConfigDir && sidecarTakesConfigDir(claudeConfigDir) && { claude_config_dir: claudeConfigDir }) },
      editorModeRequest: spawn.editorModeRequest, coworkWrites: Promise.resolve(), restores: new Map(),
      cliPath: spawn.cliPath, env: processEnv, spawnedAt, announce: spawn.announce, afterTrust: spawn.afterTrust,
      ...(spawn.resources !== undefined && { resources: spawn.resources }),
      ...(spawn.planGo !== undefined && { planGo: spawn.planGo }),
      ...(spawn.startLine !== undefined && { startLine: spawn.startLine }),
      readFolders: spawn.readFolders ?? [],
    };
    deps.redirects.forget(sessionId, spawn.info.cliVersion);
    deps.redirects.resize(sessionId, INITIAL_COLS);
    ownedTab = tab;
    void deps.agentProcesses?.started(pid, sessionId);
    tabs.set(sessionId, tab);
    opening.delete(sessionId);
    deps.claudeProcessesChanged?.();
    /* An end that lands while claude starts stops it here, past the last
       check. The durable obligation changes from cancelling setup to
       registering the spawned PTY. persist/ended enqueues the row before its
       first await. A stop that keeps the rows (a sign-out, or an account or
       organization switch) stops it as it stops a running tab, unless the
       user ended the agent. */
    const asked = stopping || deps.quitting() || endedSessions.has(sessionId);
    const kept = stopping && keepingRows && !endedSessions.has(sessionId);
    const registrationWrite = earlyExit || asked
      ? ended(tab, earlyExit?.code ?? null, kept ? 'kept' : asked ? 'asked' : 'alone') : persist(tab);
    return { tab, registrationWrite };
  }

  const now = deps.now ?? Date.now;

  /* Whether the user pressed Enter in the holder's tab after the holder last
     went idle, recently enough that the turn it started may not have reached
     the sidecar yet. */
  function enteredSince(tab: HostedTab, since: string | null): boolean {
    if (tab.lastEnterAt === undefined || since === null) return false;
    return tab.lastEnterAt > Date.parse(since) && now() - tab.lastEnterAt < ENTER_SETTLE_MS;
  }

  /* All hosted writes pass through the pty or the commands claude runs.
     Freeze the pty's process group and each command's own group before the
     sidecar checks and transfers the branch. This also holds already-buffered
     terminal input until a deliberate reacquisition.
     `since` is when the sidecar last saw the holder go idle: an Enter the
     user pressed after it thaws the holder and leaves its folder alone. */
  const transferring = new Set<string>();
  async function withHolderStopped<T>(holder: string | null, since: string | null, run: () => Promise<T>): Promise<T> {
    const tab = holder && currentTab(holder);
    if (!tab || !tab.host) return run();
    if (transferring.has(tab.info.sessionId)) throw new LaunchStepFailed('worktree_failed');
    transferring.add(tab.info.sessionId);
    try {
      if (!tab.frozen) {
        if (!await deps.signalWriter(tab.row.pid, 'SIGSTOP')) throw new LaunchStepFailed('worktree_failed');
        if (enteredSince(tab, since)) {
          if (!await deps.signalWriter(tab.row.pid, 'SIGCONT')) tab.frozen = true;
          throw new WorktreeBusy();
        }
      }
      tab.frozen = true;
      tab.pendingInput = undefined;
      /* The writer's claude and its input box outlive the freeze, so the
         counter reads its input as unknown until a confirmed submit rather
         than as clear. */
      deps.redirects.pause(tab.info.sessionId);
      try {
        return await run();
      } finally {
        const state = await deps.client.worktreeAuthority(tab.info.sessionId);
        if (state.kind === 'ok' && state.value.authorized && currentTab(tab.info.sessionId) === tab && tab.host
          && await deps.signalWriter(tab.row.pid, 'SIGCONT')) {
          tab.frozen = false;
        }
      }
    } finally {
      transferring.delete(tab.info.sessionId);
    }
  }

  /* Gives the branch's folder back to the agent a failed Start may have taken
     it from, and lets that agent run again. A hosted holder that still runs
     kept its folder. The sidecar refuses while anyone else holds the folder;
     the agent then stays frozen and its page offers Resume. */
  async function giveBack(holder: string): Promise<void> {
    const before = currentTab(holder);
    if (deps.quitting() || transferring.has(holder) || (before && !before.frozen)) return;
    const call = await deps.client.reacquireWorktree(holder, null);
    if (call.kind === 'ok') await deps.sideload.reclaim(holder);
    const tab = currentTab(holder);
    if (call.kind === 'ok' && tab?.frozen && tab.host && await deps.signalWriter(tab.row.pid, 'SIGCONT')) tab.frozen = false;
  }

  function sendTerminalInput(tab: HostedTab, data: string) {
    /* Asked before the write, so the read shows the screen before the key
       reached Claude Code. */
    const keyScreen = tab.host && mayTakeBack(data) ? tab.host.readScreen().then(screenOf) : undefined;
    tab.host?.write(data);
    if (data.includes('\r')) tab.lastEnterAt = now();
    if ((data.includes(SHIFT_TAB) || tab.modeRead) && (tab.info.harness ?? 'claude_code') === 'claude_code') void readModeAfterKey(tab);
    void deps.redirects.input(tab.info.sessionId, data, {
      typedByCowork: false, keyScreen, mayPost: () => !tab.frozen && deps.currentScope() === tab.scope && deps.generation() !== null,
    });
  }

  function writerInputLive(tab: HostedTab, queued: string[]): boolean {
    return tab.pendingInput === queued && currentTab(tab.info.sessionId) === tab && !tab.frozen && Boolean(tab.host)
      && deps.currentScope() === tab.scope;
  }

  /* A sidecar restart or transfer invalidates pending keystrokes. Authorize a
     batch against the current owner and keep the pty's input in arrival order.
     While the sidecar can't answer, the batch waits and asks again; the
     agent's page says Cowork is reconnecting. A refusal drops the batch. */
  async function flushWriterInput(tab: HostedTab, queued: string[]) {
    let wait = deps.inputRetryMs ?? 500;
    while (writerInputLive(tab, queued)) {
      const generation = deps.generation();
      let state: WorktreeCall<WorktreeAuthority> = WORKTREE_UNREACHABLE;
      if (generation) {
        try { state = await deps.client.worktreeAuthority(tab.info.sessionId); } catch { /* Asked again below. */ }
      }
      if (!writerInputLive(tab, queued)) return;
      if (state.kind === 'refused' || (state.kind === 'ok' && generation === deps.generation())) {
        tab.pendingInput = undefined;
        if (state.kind === 'ok' && state.value.authorized) for (const data of queued) sendTerminalInput(tab, data);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, INPUT_RETRY_MAX_MS);
    }
  }

  function openingOf(askId: string, openedSeq: number, target: WorktreeTarget): WorktreeOpening {
    return { work_item_id: target.workItemId, ask_id: askId, opened_seq: openedSeq, flow_agent: target.flowAgent,
      ...(target.partLabel && { part_label: target.partLabel }), ...(target.takeBackground && { take_background: true }) };
  }

  /* The preview, when the holder Start would take the folder from is still
     the idle one the card showed, with no Enter typed since it went idle. */
  async function idleHolder(askId: string, openedSeq: number, target: WorktreeTarget): Promise<WorktreePreview | null> {
    const check = await deps.client.previewWorktree(openingOf(askId, openedSeq, target));
    if (check.kind !== 'ok' || check.value.holder_busy || check.value.holder_session_id !== target.expectedHolder) return null;
    const tab = target.expectedHolder ? currentTab(target.expectedHolder) : undefined;
    return tab && !tab.frozen && enteredSince(tab, check.value.holder_state_since) ? null : check.value;
  }

  /* `resuming`: the user chose Retry or Start anyway on this launch's held
     setup, so it already took the folder, and the preview no longer names
     the holder it took it from. That holder is checked again only when it
     runs unfrozen, after the user gave it the folder back. */
  async function prepare(request: PrepareRequest, askId: string, openedSeq: number | undefined, target: WorktreeTarget | undefined,
    resuming: boolean) {
    if (request.flowAgent === 'sub_session') {
      /* The start fixed the commit its folder takes, on the ask that names it. */
      if (!openedSeq) throw new LaunchStepFailed('worktree_failed');
      return deps.prepareWorktrees({ ...request, opening: { ask_id: askId, opened_seq: openedSeq, expected_holder_session_id: null } });
    }
    if (!writesCode(request.flowAgent)) return deps.prepareWorktrees(request);
    if (!openedSeq || !request.workItemId
      || (target && (target.workItemId !== request.workItemId || target.flowAgent !== request.flowAgent))) {
      throw new LaunchStepFailed('worktree_failed');
    }
    const expected = target?.expectedHolder ?? null;
    const holderTab = expected ? currentTab(expected) : undefined;
    let since: string | null = null;
    /* The sidecar compares this opening's holder under the same lock as the
       checkout. An older card that showed no holder cannot stop an unseen one. */
    if (target && expected && !(resuming && (!holderTab || holderTab.frozen))) {
      const idle = await idleHolder(askId, openedSeq, target);
      if (!idle || !request.maySend?.()) throw new WorktreeBusy();
      since = idle.holder_state_since;
    }
    return withHolderStopped(expected, since, () => deps.prepareWorktrees({ ...request, opening: {
      ask_id: askId, opened_seq: openedSeq, expected_holder_session_id: expected,
      ...(target?.partLabel && { part_label: target.partLabel }), ...(target?.takeBackground && { take_background: true }),
    } }));
  }

  async function launchAfterYes(
    scope: string, askId: string, key: string, answer: GoCheckAnswer, preflight: LaunchPreflight,
    shellEnv: Readonly<Record<string, string>>, effectiveEffort: string | null, telemetryChoice: TelemetryChoice, openedSeq: number | undefined,
    branched: BranchTarget | undefined, target: WorktreeTarget | undefined, codex: CodexStart | undefined, acknowledged: readonly LaunchCheck[],
    confirmationCurrent: () => boolean,
  ): Promise<LaunchResult> {
    const sessionId = answer.session_id;
    const epoch = inferenceEpoch;
    const accountHome = deps.accountHome();
    const launch = preflight.launch;
    /* A sub-session copies its parent's conversation from the Claude Code
       config folder the parent's process recorded, so it runs in that one. */
    const forkConfigDir = answer.launch_mode === 'own_login' ? answer.sub_session?.fork_config_dir ?? null : null;
    const env = forkConfigDir === null ? shellEnv : withClaudeConfigDir(shellEnv, forkConfigDir, homedir());
    const abort = new AbortController();
    let registration: Registration | undefined;
    let mayHaveTokens = false;
    let releaseNeeded = false;
    let writtenFolder: string | undefined;
    let pendingHost: PtyHost | undefined;
    let prepared: Extract<WorktreesResult, { ok: true }> | undefined;
    /* The holder a prepare may have taken the branch's folder from. */
    let tookFrom: string | null = null;
    let tokens!: CapabilityTokens;
    let folder!: string;
    /* Claude Code's new conversation id; a Codex tab's first id reaches Cowork later. */
    let harnessSessionId: string | null = null;

    function assertActive(): void {
      if (answer.launch_mode === 'mindshub' && epoch !== inferenceEpoch) throw new MindsHubLaunchError('MindsHub access ended: your sign-in or organization changed.');
      if (!confirmationCurrent() || deps.currentScope() !== scope || stopping || deps.quitting() || abort.signal.aborted || endedSessions.has(sessionId)) {
        throw new LaunchStepFailed('spawn_failed');
      }
    }

    /* `refusal` is what the window hears, and the sidecar hears only `reason`. */
    async function fail(reason: LaunchFailedReason, refusal: LaunchRefusal = { code: 'launch_failed', reason }): Promise<LaunchResult> {
      heldSetups.delete(key);
      if (!mayHaveTokens) registrations.delete(sessionId);
      pendingHost?.stop();
      await Promise.allSettled([
        registration && mayHaveTokens && revoke(sessionId, registration),
        releaseNeeded && release(sessionId, scope, answer.launch_seq),
        writtenFolder && deps.removeFolder(writtenFolder),
      ]);
      if (tookFrom) await giveBack(tookFrom);
      // The sidecar already holds the user's end, and a launch failure would
      // move the agent's Ended row to Failed.
      if (endedSessions.has(sessionId)) {
        forgetStarting(sessionId);
        return LAUNCH_ENDED;
      }
      await reportFailure(scope, sessionId, reason, undefined, undefined,
        refusal.code === 'extra_folder_unavailable' ? refusal.folder : undefined);
      forgetStarting(sessionId);
      return { ok: false, refusal };
    }

    async function proceed(action?: SetupAction): Promise<LaunchResult> {
      preparing.set(sessionId, abort);
      try {
        assertActive();
        if (!accountHome || !launch) throw new LaunchStepFailed('spawn_failed');
        const flowAgent = answer.flow_agent;
        // The coordinator works for its whole project, on no work item: its
        // worktrees sit one per repository of its Cowork project, so it starts
        // in the first and gets the others as added folders, as any agent does.
        // A coordinator go that names a work item starts nothing. Work-item
        // agents obtain the working folders the sidecar prepares for their role.
        if (flowAgent === 'coordinator' && answer.work_item_id !== null) throw new LaunchStepFailed('agent_writes_code');
        /* The go's own work item and agent decide whether this start needed
           the branch, never the window's target alone: a Build or Debug go
           whose branch step didn't run for that work item starts nothing. The
           go names no kind of work, so a Review's comes from the target; a
           Fix my PR Review go with no branch step is refused by the go check
           itself (_checkouts_ready in cowork-server's
           cowork/factory/launches.py). */
        if (makesBranch(flowAgent, branched?.workKind) && (branched?.workItemId !== answer.work_item_id || branched.flowAgent !== flowAgent)) {
          throw new LaunchStepFailed('branch_missing');
        }
        /* The go answers for the harness its pick names, which the go check
           compared with the one these checks looked for. */
        if (answer.harness !== (codex ? 'codex_tab' : 'claude_code')) throw new LaunchStepFailed('spawn_failed');
        /* The Library folder check runs as soon as the answer names the
           folders, ahead of the go's tokens, worktrees, setup, sideload and
           session files, so before the spawn writes. A held setup's Start
           anyway or Retry checks again. */
        const configEnv = codex ? env : claudeTabConfigEnv(answer.launch_mode, env);
        if (configEnv !== null) {
          await checkLibraryFolders({
            stop: stopKey('go', askId), sessionId, libraryFolders: answer.library_folders, env: configEnv, harness: answer.harness,
          });
          assertActive();
        }
        if (!registration) {
          folder = sessionFolderPath(accountHome, sessionId);
          if (codex) {
            /* The full launch's arguments, the trust step's too, so a start
               line the trust step's Start would refuse fails here. */
            const check = codexGoArgs(answer)({
              accountHome, sessionFolder: folder, askServers: codex.askServers, apps: codex.apps, telemetry: { choice: 'user_exporter' },
              extraDirs: [], extraFolders: [], ownRoots: null, folderProfile: null, askFirst: [],
            });
            if (!check.ok) throw new LaunchStepFailed(ARGS_REFUSAL_REASONS[check.refused]);
          } else {
            harnessSessionId = deps.newUuid();
            /* Only the picks and the start line are checked here. The spawn
               builds its own list, once it knows whether the gate holds. */
            const check = buildClaudeArgs(argsInput(answer, harnessSessionId, folder, [], 'flags', { sendGateHolds: false, refusedEdits: [] }));
            if (!check.ok) throw new LaunchStepFailed(ARGS_REFUSAL_REASONS[check.refused]);
          }
          tokens = deps.mintTokens();
          registration = { scope, sessionId, launchSeq: answer.launch_seq, hashes: capabilityTokenHashes(tokens), generation: null };
          registrations.set(sessionId, registration);
          mayHaveTokens = true;
          if (!await ensureTokens(registration)) throw new LaunchStepFailed('tokens_failed');
        }
        assertActive();
        if (!prepared || action === 'retry') {
          const request: PrepareRequest = {
            sessionId, workItemId: answer.work_item_id, flowAgent,
            maySend: () => confirmationCurrent() && deps.currentScope() === scope && deps.generation() !== null, signal: abort.signal, retrySetup: action === 'retry',
          };
          tookFrom = writesCode(flowAgent) ? target?.expectedHolder ?? null : null;
          const result = await prepare(request, askId, openedSeq, target, action !== undefined);
          if (!result.ok) {
            releaseNeeded ||= result.status === 0 || result.status >= 500 || result.error === 'unexpected_answer';
            const reason = isWorktreesFolderUnavailable(result.error) || result.error === 'agent_writes_code' ? result.error : 'worktree_failed';
            throw new LaunchStepFailed(reason, folderProblem(result));
          }
          releaseNeeded = true;
          prepared = result;
        }
        assertActive();
        const setup = prepared.answer.setup;
        if (setup && !setup.ok && action !== 'start_anyway') {
          const refusal: HeldSetup = { code: 'setup_failed', output: setup.output, timedOut: setup.timedOut };
          heldSetups.set(key, {
            sessionId, refusal, openedSeq,
            resume: (action) => trackOpening(scope, sessionId, () => proceed(action)),
            cancel: async () => { await fail('worktree_failed'); },
          });
          return { ok: false, refusal };
        }
        heldSetups.delete(key);
        const withPorts = withWorktreePorts(env, prepared.answer.ports ?? {});
        if (!withPorts.ok) throw new LaunchStepFailed('port_name_reserved');
        const agentEnv = withPorts.env;
        const [working, ...others] = prepared.answer.worktrees;
        if (!working) throw new LaunchStepFailed('worktree_failed');
        const extraDirs = others.map((entry) => entry.path);
        if (codex) {
          /* A Codex tab takes the Project's extra folders as Claude Code
             does: checked right before the spawn, after the worktrees, and
             never in the row's extra_dirs. */
          await checkExtraFolders(sessionId, answer.extra_folders);
          const extraFolders = await extraFoldersBeside(answer.extra_folders, [working.path, ...extraDirs]);
          assertActive();
          const spawned = await spawnCodex({
            skills: answer.plugin_skills, skillWarnings: acknowledged,
            scope, askId, openedSeq, launchSeq: answer.launch_seq, registration, accountHome, folder, tokens, env: agentEnv,
            telemetryChoice, codex, codexPath: launch.cliPath, memoryMd: answer.memory_md, rewrite: false, afterTrust: 'start_again',
            /* A Build part starts only from a coordinator's proposal, which
               cowork-server starts on Claude Code alone (start_box.py's
               _record_click and handoff_answers.py's _routed_proposal), so a
               Codex tab's ask-first agent is its flow agent, at the go as at
               every relaunch. */
            askFirstAgent: answer.ask_first ? permissionAgent(answer) : null, planApproved: false,
            args: codexGoArgs(answer), extraFolders, visible: true, announce: true, assertActive,
            forked: (host) => { pendingHost = host; },
            written: (path) => { writtenFolder = path; },
            info: {
              harness: 'codex_tab', trustStep: codex.trustStep, ...(codex.hooks === 'not_listed' && { hooksNotListed: true }),
              sessionId, launchSeq: answer.launch_seq, name: answer.name,
              flowAgent: answer.flow_agent, workItemId: answer.work_item_id, cliVersion: preflight.harnessVersion, model: answer.model,
              effort: answer.effort, ultracode: false, permissionMode: null, cwd: working.path, commit: working.commit,
              ...(setup?.ok && setup.output ? { setupOutput: setup.output } : {}),
            },
            /* A Codex tab gets Cowork's tools through its own launch config,
               never through Claude Code's sideload flags, so the lock never
               takes them. */
            row: { harness_session_id: null, cwd: working.path, worktree: working.worktreeId, extra_dirs: extraDirs,
              resume_effort: answer.effort, permission_pick: null, cowork_tools: 'flags' },
          });
          pendingHost = undefined;
          forgetStarting(sessionId);
          await spawned.registrationWrite;
          if (endedSessions.has(sessionId)) return LAUNCH_ENDED;
          return launchResult(spawned.tab);
        }
        const tabEnv = answer.launch_mode === 'mindshub'
          ? await hostedEnvironment(registration, answer.project_id, working.path, agentEnv, epoch, telemetryChoice) : agentEnv;
        const settingsEnv = answer.launch_mode === 'mindshub' ? { ...env, CLAUDE_CONFIG_DIR: tabEnv.CLAUDE_CONFIG_DIR } : env;
        const permissionKeysRequest: PermissionKeysRequest = {
          workingFolder: working.path,
          mainCheckoutRoot: await deps.mainCheckoutRoot(working.path, env),
          env: settingsEnv,
        };
        const keys = await deps.readPermissionKeys(permissionKeysRequest);
        assertActive();
        /* Any file that can't be read stops the launch: the MCP servers a
           file names get ask-first rules, and Claude Code 2.1.337 skips a
           settings file that isn't JSON or that its schema rejects (its
           parseSettingsContent returns no settings once the schema's
           safeParse fails, and its Settings Error dialog says "Files with
           errors are skipped entirely, not just the invalid settings"), then
           waits at that dialog in the tab, which no ask reaches. */
        if (keys.unreadable.length > 0) throw new LaunchStepFailed('config_unreadable');
        if (harnessSessionId === null) throw new LaunchStepFailed('spawn_failed');
        /* An agent in its Project's own folder starts without Cowork's tools
           under the lock only after the user saw the check that says so. */
        const pluginDisabled = factoryPluginDisabled(keys.settings, answer.factory_plugin_enabled);
        if (pluginDisabled && !acknowledged.some(check => check.code === 'factory_plugin_disabled')) {
          throw new SpawnChecksRefused([{ code: 'factory_plugin_disabled', level: 'warning' }]);
        }
        const pluginSkills = pluginDisabled ? [] : answer.plugin_skills;
        const planned = coworkToolsFor(answer.sideload_locked, working.worktreeId);
        if (planned === 'none' && !acknowledged.some((check) => check.code === 'sideload_no_worktree')) {
          throw new LaunchStepFailed('sideload_unconfirmed');
        }
        const coworkTools = await sideloadTools(sessionId, planned, working.worktreeId === null ? null : working.path,
          pluginSkills, launch.cliPath, env);
        /* A Claude Code tab goes without each folder the person declined
           for Claude Code: the worktree of a declined repository, which the
           row's extra_dirs leaves out too, so a relaunch goes without it, and
           a declined extra folder. */
        const kept = claudeAddDirs({ others, extraFolders: answer.extra_folders, trust: answer.claude_trust });
        const claudeDirs = kept.others.map((entry) => entry.path);
        /* The Project's extra folders follow the worktrees on the --add-dir
           line, and only there: the row's extra_dirs stays worktrees only.
           A held setup's Retry or Start anyway checks them again. */
        await checkExtraFolders(sessionId, kept.extraFolders);
        const extraFolders = await extraFoldersBeside(kept.extraFolders, [working.path, ...claudeDirs]);
        assertActive();
        const trustInput = { worktrees: [working, ...kept.others] as const, extraFolders, libraryFolders: answer.library_folders, trust: answer.claude_trust };
        const trusted = trustedFolders(trustInput);
        const declined = answer.claude_trust.declined_checkouts ?? [];
        const waits = await deps.client.servesMarker(CLAUDE_TRUST_WAIT_MARKER) !== 'not_served';
        const found = await launchTrustRoots(trustInput, trusted, declined, waits, tabEnv);
        await recordTrust(sessionId, trustedRoots(trusted, declined, found), tabEnv);
        assertActive();
        const trustFolders = await trustWait(sessionId, trustInput, found, waits, tabEnv);
        assertActive();
        const projectSkillsOff = pluginDisabled || coworkTools === 'none';
        const gates = launchGates({ keys, hooksLocked: answer.hooks_locked, tabEnv }, preflight.harnessVersion);
        const startLine = projectSkillsOff ? answer.start_line_without_plugin ?? answer.start_line : answer.start_line;
        const refusedEdits = await refusedEditRules(answer.sub_session?.parent_folders ?? []);
        const args = buildClaudeArgs({
          ...argsInput(answer, harnessSessionId, folder, [...claudeDirs, ...extraFolders], coworkTools, { sendGateHolds: gates.sendGateHolds, refusedEdits }),
          startLine, pluginDisabled,
        });
        if (!args.ok) throw new LaunchStepFailed(ARGS_REFUSAL_REASONS[args.refused]);
        const permissionMode = answer.permission_mode ?? startingMode(keys, preflight.harnessVersion);
        const files = await sessionFiles({
          sessionId, accountHome, folder, env: agentEnv, tabEnv, keys, gates, tokens, telemetryChoice, harnessVersion: preflight.harnessVersion,
          startMode: permissionMode, ultracode: args.ultracode, memoryMd: projectSkillsOff ? answer.memory_without_plugin ?? answer.memory_md : answer.memory_md,
          autoMemoryDirectory: answer.auto_memory_directory,
          readFolders: answer.read_folders,
          refusedEdits,
          pluginSkills,
          askFirst: answer.ask_first === true,
          /* The plan approval allows edits only in the worktrees the tab
             gets: a declined repository's worktree, which stays on disk, gets
             no allow rule. Auto mode's asks still name every worktree. */
          approvedWorktrees: answer.plan_approved === true ? writerWorktrees(working.path, working.worktreeId, claudeDirs) : [],
          autoModeFolders: mayRunInAutoMode(permissionMode, answer.permission_mode)
            ? agentFolders(working.path, working.worktreeId, extraDirs) : NO_AGENT_FOLDERS,
        });
        const paths = sessionFilePaths(folder);
        const written = await deps.writeFolder(paths, files.contents);
        if (!written.ok) throw new LaunchStepFailed('files_failed');
        writtenFolder = folder;
        const spawned = await spawnTab({
          scope, askId, openedSeq, launchSeq: answer.launch_seq, registration, telemetry: files.telemetry,
          cliPath: launch.cliPath, args: args.args, env: withSessionFolder(tabEnv, folder), visible: true, announce: true,
          assertActive, editorModeRequest: { ...permissionKeysRequest, flagSettingsFile: paths.settings },
          resources: new Map(prepared.answer.worktrees.flatMap((entry) => (entry.resourceId === null ? [] : [[entry.path, entry.resourceId] as const]))),
          forked: (host) => { pendingHost = host; }, readFolders: answer.read_folders, startLine,
          info: {
            sessionId, launchSeq: answer.launch_seq, name: answer.name, flowAgent: answer.flow_agent, workItemId: answer.work_item_id,
            ...(answer.launch_mode && { launchMode: answer.launch_mode }), cliVersion: preflight.harnessVersion, model: answer.model,
            effort: effectiveEffort, ultracode: answer.ultracode,
            permissionMode, cwd: working.path, commit: working.commit, ...(pluginDisabled && { projectSkillsOff: true }),
            ...(setup?.ok && setup.output ? { setupOutput: setup.output } : {}),
          },
          row: { harness_session_id: harnessSessionId, bypass_available: claudeBypassAvailable(args.args, permissionMode), cwd: working.path, worktree: working.worktreeId,
            extra_dirs: claudeDirs, resume_effort: answer.effort, permission_pick: answer.permission_mode, cowork_tools: coworkTools,
            ...((pluginDisabled || coworkTools === 'none') && { project_skills_off: true }), ...(trustFolders && { trust_folders: trustFolders }) },
        });
        pendingHost = undefined;
        forgetStarting(sessionId);
        await spawned.registrationWrite;
        if (endedSessions.has(sessionId)) return LAUNCH_ENDED;
        return launchResult(spawned.tab);
      } catch (error) {
        if (error instanceof ExtraFolderUnavailableError) return await fail(error.reason, { code: 'extra_folder_unavailable', folder: error.folder });
        if (error instanceof LibraryFolderOverlapsConfig) {
          return await fail(error.reason, { code: 'library_folder_overlaps_config', overlap: error.overlap });
        }
        if (error instanceof MindsHubLaunchError) return await fail('tokens_failed', { code: 'mindshub_unavailable', reason: error.message });
        const failed = error instanceof LaunchStepFailed
          ? await fail(error.reason, launchFailed(error.reason, error.git)) : await fail('spawn_failed');
        /* The sidecar reopened the ask, so its next Start makes a new go. */
        return error instanceof SpawnChecksRefused && !failed.ok && failed.refusal.code === 'launch_failed'
          ? { ok: false, refusal: { code: 'spawn_checks', checks: error.checks } } : failed;
      } finally {
        preparing.delete(sessionId);
      }
    }
    return proceed();
  }

  async function launchService(harness: ServiceHarness, scope: string, askId: string, key: string, workItemId: string, openedSeq: number,
    uiLocale: SupportedLocale | null, confirmationCurrent: () => boolean, initialSkillWarningRevision?: string,
    branched?: BranchTarget, target?: WorktreeTarget): Promise<LaunchResult> {
    /* A retry after a lost reply or a desktop restart must address the same
       prepared worktree. The opening is unique within its store. The worktree
       API accepts UUIDv4-shaped session IDs. */
    const hash = createHash('sha256').update(JSON.stringify([scope, askId, openedSeq])).digest('hex');
    const sessionId = [hash.slice(0, 8), hash.slice(8, 12), '4' + hash.slice(13, 16),
      ((parseInt(hash[16], 16) & 3) | 8).toString(16) + hash.slice(17, 20), hash.slice(20, 32)].join('-');
    const abort = new AbortController();
    const unavailable: LaunchResult = { ok: false, refusal: { code: 'go_unanswered' } };
    const unconfirmed: LaunchResult = { ok: false, refusal: { code: 'anton_start_unconfirmed' } };
    const changed: LaunchResult = { ok: false, refusal: { code: 'go_refused', go: 'go_changed' } };
    /* The holder a prepare may have taken the branch's folder from. */
    let tookFrom: string | null = null;
    async function releaseAndGiveBack(): Promise<void> {
      await release(sessionId, scope);
      if (tookFrom) await giveBack(tookFrom);
    }
    async function proceed(action?: SetupAction, skillWarningRevision?: string): Promise<LaunchResult> {
      const generation = deps.generation();
      const active = () => confirmationCurrent() && generation !== null && deps.generation() === generation && deps.currentScope() === scope
        && !stopping && !deps.quitting() && !abort.signal.aborted;
      async function recoverAnton(): Promise<LaunchResult> {
        /* This fence and the go serialize under the same sidecar write lock.
           A committed turn can still save and end before the fence arrives.
           A first turn that hasn't saved its question by the deadline leaves
           Retry, which reads the same opening again. */
        const deadline = now() + ANTON_RECOVERY_MS;
        try {
          const fence = await deps.client.launchFailed(sessionId, 'go_check_unanswered', askId, openedSeq);
          while (active() && now() < deadline) {
            const saved = await deps.client.engineOpening(workItemId, askId, openedSeq, 'anton');
            if (!active()) break;
            if (saved?.sessionId) return { ok: true, agent: { harness: 'anton', workItemId, flowAgent: saved.flowAgent, sessionId: saved.sessionId } };
            if (!fence.ok) break;
            if (!saved) {
              await releaseAndGiveBack();
              return { ok: false, refusal: { code: 'go_refused', go: 'anton_start_failed' } };
            }
            await new Promise(resolve => setTimeout(resolve, ANTON_RECOVERY_POLL_MS));
          }
        } catch {
          // Retry reads the same opening after the service returns.
        }
        return unconfirmed;
      }
      preparing.set(sessionId, abort);
      try {
        const opening = await deps.client.engineOpening(workItemId, askId, openedSeq, harness);
        if (!active()) return unavailable;
        if (!opening) return changed;
        const info = { harness, workItemId, flowAgent: opening.flowAgent };
        if (opening.sessionId) return { ok: true, agent: { ...info, sessionId: opening.sessionId } };
        if (makesBranch(opening.flowAgent, branched?.workKind) && (branched?.workItemId !== workItemId || branched.flowAgent !== opening.flowAgent)) {
          return { ok: false, refusal: { code: 'launch_failed', reason: 'branch_missing' } };
        }
        // A failed release can remain queued across desktop restarts. Finish
        // it before reusing this reservation so it cannot remove the new turn's folders.
        for (const [cleanupKey, cleanup] of writes) {
          if (cleanup.scope !== scope) continue;
          const record = cleanup.recovery();
          if (record.sessionId !== sessionId || record.operation.kind !== 'release') continue;
          await sendWrite(cleanupKey, cleanup);
          if (writes.has(cleanupKey) || !active()) return unavailable;
        }
        tookFrom = writesCode(opening.flowAgent) ? target?.expectedHolder ?? null : null;
        /* A service agent's prepare names its opening, readers' included, so
           the sidecar refuses an opening whose go picked an Anton it can't run
           before it makes a worktree or runs setup. A writer's prepare sends
           its own opening, with the holder it expects. */
        const prepared = await prepare({
          sessionId, workItemId, flowAgent: opening.flowAgent, retrySetup: action === 'retry', maySend: active, signal: abort.signal,
          opening: { ask_id: askId, opened_seq: openedSeq, expected_holder_session_id: null },
        }, askId, openedSeq, target, action !== undefined);
        /* A retry of a committed handoff can find the next flow agent already
           assigned before its first question is visible in the opening. Only
           an opening that still reads approved or used can hold that go, and
           an unreadable read may hide one, so both fence and follow it. A
           confirmed missing, superseded or cancelled opening releases with no
           fence, which would reopen an ask no go used. */
        if (active() && harness === 'anton' && !prepared.ok && prepared.status === 409 && prepared.error === 'opening_changed') {
          const latest = await deps.client.engineOpening(workItemId, askId, openedSeq, 'anton').catch(() => undefined);
          if (latest !== null) return await recoverAnton();
          await releaseAndGiveBack();
          return changed;
        }
        if (!active() || !prepared.ok) {
          await releaseAndGiveBack();
          if (active() && harness === 'anton' && !prepared.ok && prepared.error === 'anton_too_old') {
            return { ok: false, refusal: prepared.refusal };
          }
          if (active() && harness === 'anton' && !prepared.ok && prepared.status === 422) {
            if (prepared.error === 'anton_git_source_unwritable') {
              return { ok: false, refusal: { code: 'go_refused', go: prepared.error } };
            }
            if (prepared.error === 'anton_port_name_not_supported') {
              return { ok: false, refusal: goRefusal({ kind: 'refused', code: prepared.error, port: refusedPortName(prepared.git) }) };
            }
          }
          const reason = active() && !prepared.ok && isWorktreesFolderUnavailable(prepared.error) ? prepared.error : 'worktree_failed';
          return { ok: false, refusal: launchFailed(reason, folderProblem(prepared)) };
        }
        const setup = prepared.answer.setup;
        if (setup && !setup.ok && action !== 'start_anyway') {
          const refusal: HeldSetup = { code: 'setup_failed', output: setup.output, timedOut: setup.timedOut };
          heldSetups.set(key, { sessionId, openedSeq, refusal, resume: proceed, cancel: releaseAndGiveBack });
          return { ok: false, refusal };
        }
        heldSetups.delete(key);
        const go = await deps.client.goCheck({
          ask_id: askId, expected_opened_seq: openedSeq, session_id: sessionId,
          harness, harness_version: null, telemetry: 'cowork',
          ...(skillWarningRevision && { skill_warning_revision: skillWarningRevision }),
          ...(setup && !setup.ok && action === 'start_anyway' && { allow_failed_setup: true }),
        }, uiLocale);
        if (!active()) return harness === 'anton' ? unconfirmed : unavailable;
        if (go.ok) return { ok: true, agent: { ...info, sessionId, name: go.answer.name } };
        if (go.no.kind === 'anton_start_unconfirmed') return unconfirmed;
        if (go.no.kind === 'unanswered' || (go.no.kind === 'refused' && go.no.code === 'go_used')) {
          if (harness === 'anton') return await recoverAnton();
          const latest = await deps.client.engineOpening(workItemId, askId, openedSeq, harness);
          if (active() && latest?.sessionId) return { ok: true, agent: { ...info, sessionId: latest.sessionId } };
          /* An in-flight commit can still win. Keep its worktree for a retry. */
          return { ok: false, refusal: goUnansweredRefusal(go.no) };
        }
        if (go.no.kind !== 'refused') return unavailable;
        await releaseAndGiveBack();
        return { ok: false, refusal: goRefusal(go.no) };
      } catch (error) {
        return error instanceof WorktreeBusy ? WORKTREE_BUSY : unavailable;
      } finally {
        preparing.delete(sessionId);
      }
    }
    return proceed(undefined, initialSkillWarningRevision);
  }

  async function run(scope: string, askId: string, key: string, action: SetupAction | undefined, options: LaunchOptions,
    confirmationCurrent: () => boolean, queued?: QueuedLaunch): Promise<LaunchResult> {
    const active = () => confirmationCurrent() && deps.currentScope() === scope && !stopping && !deps.quitting();
    const expected = options.expectedOpenedSeq;
    heldBranches.delete(key);
    const held = heldSetups.get(key);
    if (held) {
      if (expected !== undefined && expected !== held.openedSeq) return { ok: false, refusal: { code: 'go_refused', go: 'go_changed' } };
      return action ? held.resume(action, options.skillWarningRevision) : { ok: false, refusal: held.refusal };
    }
    if (action) return { ok: false, refusal: { code: 'go_refused', go: 'go_not_found' } };
    // A confirmed receipt belongs to one approval. A later opening on the
    // same ask must be checked against the sidecar before it can launch.
    const existing = [...tabs.values()].find(tab => tab.scope === scope && tab.askId === askId
      && (tab.rowState === 'pending' || (expected !== undefined && tab.openedSeq === expected)));
    if (existing) {
      if (expected !== undefined && expected !== existing.openedSeq) return { ok: false, refusal: { code: 'go_refused', go: 'go_changed' } };
      if (existing.rowState === 'pending') await persist(existing);
      if (existing.scope === deps.currentScope() && endedSessions.has(existing.info.sessionId)) return LAUNCH_ENDED;
      return launchResult(existing);
    }
    const branch = options.branch && makesBranch(options.branch.flowAgent, options.branch.workKind) ? options.branch : undefined;
    /* Refused before the checks, the branch and the go, so a start desktop
       can't launch spends nothing and leaves nothing behind. A first agent
       that takes a branch, Fix my PR's Review, needs no approval here: the
       sidecar's branch route binds its branch to the click its first start
       recorded (_start_answers in cowork-server's
       cowork/factory/work_item_branch.py). */
    if (branch && !options.branchApproval && !proposesFirstAgent(branch.flowAgent, branch.workKind)
      && !deps.launchable?.(branch.flowAgent)) return { ok: false, refusal: { code: 'launch_failed', reason: 'agent_writes_code' } };
    async function prepareBranch(branch: BranchTarget): Promise<LaunchResult | null> {
      const approval = options.branchApproval === 'approved' ? options.expectedOpenedSeq : options.branchApproval;
      if (!active()) return { ok: false, refusal: { code: 'go_unanswered' } };
      if (queued) queued.go = 'sent';
      const made = approval === undefined ? await deps.branch.create(branch, askId, active)
        : queued ? await deps.branch.create(branch, askId, active, approval, queued.signal)
          : await deps.branch.create(branch, askId, active, approval);
      /* The sidecar records the go with the last branch, so each refusal it
         names recorded none. An unavailable answer names nothing. */
      if (queued) queued.go = made.ok ? 'recorded' : made.refusal.error === 'unavailable' ? 'sent' : 'before';
      if (!active()) return { ok: false, refusal: { code: 'go_unanswered' } };
      if (made.ok) return null;
      if (made.refusal.error === 'queue_waits') return WORKTREE_BUSY;
      /* The branch route refused the Start's answer, so nothing holds a go
         for it: the card says the go changed, and Auto keeps nothing. */
      if (made.refusal.error === 'ask_changed' || made.refusal.error === AUTO_DECLINED) {
        return { ok: false, refusal: { code: 'start_answer_refused', reason: made.refusal.error } };
      }
      if (made.refusal.error === 'code_worktree_unavailable') return { ok: false, refusal: { code: 'launch_failed', reason: 'agent_writes_code' } };
      /* The sidecar refused the hand-off's Codex start line before the go,
         as the window refuses it first. */
      if (made.refusal.error === CODEX_START_LINE_SHELL) return { ok: false, refusal: { code: 'launch_failed', reason: 'start_line_refused' } };
      const refusal: HeldBranch = { code: 'branch_refused', refusal: made.refusal };
      const click = typeof options.branchApproval === 'object' ? options.branchApproval : undefined;
      const openedSeq = expected ?? click?.opened_seq;
      heldBranches.set(key, { ...refusal, ...(openedSeq !== undefined && { openedSeq }), ...(click && { pick: click.pick }) });
      return { ok: false, refusal };
    }
    /* A holder that turned busy since the card drew leaves Start off rather
       than spend the go on a launch the sidecar would refuse. */
    async function holderRefusal(): Promise<LaunchResult | null> {
      if (!options.worktree?.expectedHolder || expected === undefined) return null;
      const idle = await idleHolder(askId, expected, options.worktree);
      if (!active()) return { ok: false, refusal: { code: 'go_unanswered' } };
      return idle ? null : WORKTREE_BUSY;
    }
    /* A queued Start records its go here, after the holder read, so a folder
       that is busy again spends none and the queue stands. */
    async function queuedGo(queued: QueuedLaunch): Promise<LaunchResult | null> {
      const busy = await holderRefusal();
      if (busy) return busy;
      if (branch) return prepareBranch(branch);
      if (!active()) return { ok: false, refusal: { code: 'go_unanswered' } };
      queued.go = 'sent';
      const answered = await queued.answer();
      if (answered.kind === 'refused') {
        queued.go = 'before';
        return { ok: false, refusal: answered.refusal };
      }
      if (answered.kind === 'recorded') queued.go = 'recorded';
      return active() ? null : { ok: false, refusal: { code: 'go_unanswered' } };
    }
    const uiLocale = normalizeLocale(options.uiLocale);
    const serviceItem = options.antonWorkItemId ?? options.engineWorkItemId;
    if (serviceItem && expected !== undefined) {
      const refused = queued ? await queuedGo(queued) : branch ? await prepareBranch(branch) : null;
      if (refused) return refused;
      return launchService(options.antonWorkItemId ? 'anton' : 'codex_engine', scope, askId, key, serviceItem, expected, uiLocale,
        confirmationCurrent, options.skillWarningRevision, branch, options.worktree);
    }
    const harness = options.harness ?? 'claude_code';
    const preflight = await launchPreflight(stopKey('go', askId), undefined, harness, options.checkContext);
    if (needsReview(preflight.checks, options.acknowledgedWarnings ?? []) || !preflight.launch) {
      return { ok: false, refusal: { code: 'checks', checks: preflight.checks } };
    }
    const env: Readonly<Record<string, string>> = { ...preflight.launch.tabEnv.env, ...TERMINAL_ENV };
    const exportedEffort = harness === 'claude_code' ? env.CLAUDE_CODE_EFFORT_LEVEL?.trim() : undefined;
    const shellEffortOverride = CLAUDE_EFFORT_LEVELS.find(level => level === exportedEffort);
    let codex: CodexStart | undefined;
    if (harness === 'codex_tab') {
      const start = await codexStart(env, {
        cwd: null, checkouts: options.codexCheckouts ?? [], acknowledged: options.acknowledgedWarnings ?? [], codexPath: preflight.launch.cliPath,
      });
      if (!start.ok) {
        return { ok: false, refusal: start.refusal.code === 'checks' ? { code: 'checks', checks: [...preflight.checks, ...start.refusal.checks] } : start.refusal };
      }
      codex = start.start;
    }
    const telemetry = codex ? codex.telemetry : await launchTelemetry(env, options.hostedProjectId);
    if (!active()) return { ok: false, refusal: { code: 'go_unanswered' } };
    const refused = queued ? await queuedGo(queued) : (branch ? await prepareBranch(branch) : null) ?? await holderRefusal();
    if (refused) return refused;
    const sessionId = deps.newUuid();
    if (expected !== undefined) {
      starting.set(sessionId, { scope, sessionId, operation: { kind: 'unconfirmed', askId, openedSeq: expected } });
      if (!checkpoint()) {
        starting.delete(sessionId);
        return { ok: false, refusal: { code: 'go_unanswered' } };
      }
    }
    return trackOpening<LaunchResult>(scope, sessionId, async () => {
      const setup = harness === 'claude_code' && await opensOnSetup(options.hostedProjectId !== undefined);
      const go = await deps.client.goCheck({
        ask_id: askId, session_id: sessionId, telemetry, harness_version: preflight.harnessVersion,
        ...(setup && { first_run_setup: true }),
        ...(options.skillWarningRevision && { skill_warning_revision: options.skillWarningRevision }),
        ...(harness !== 'claude_code' && { harness }),
        ...(codex?.trustStep && { trust_step: true }),
        ...(shellEffortOverride && { shell_effort_override: shellEffortOverride }),
        ...(expected !== undefined && { expected_opened_seq: expected }),
      }, uiLocale);
      if (!go.ok) {
        // A launch the user ended while the check waited keeps its end. A
        // version_mismatch reports go_check_unanswered too, since the older
        // sidecar takes only its own reasons and must still reopen the ask.
        if (go.no.kind === 'unanswered' && !endedSessions.has(sessionId)) {
          await reportFailure(scope, sessionId, 'go_check_unanswered', askId, expected);
        }
        forgetStarting(sessionId);
        return { ok: false, refusal: go.no.kind === 'refused' ? goRefusal(go.no) : goUnansweredRefusal(go.no) };
      }
      if (expected !== undefined) {
        starting.set(sessionId, { scope, sessionId, operation: { kind: 'unconfirmed', askId, openedSeq: expected, seq: go.answer.launch_seq } });
        checkpoint();
      }
      return launchAfterYes(scope, askId, key, go.answer, preflight, env, shellEffortOverride ?? go.answer.effort, telemetry, expected, branch,
        options.worktree, codex, options.acknowledgedWarnings ?? [], confirmationCurrent);
    });
  }

  async function launchOnce(askId: string, action: SetupAction | undefined, options: LaunchOptions, confirmationCurrent: () => boolean,
    queued?: QueuedLaunch): Promise<LaunchResult> {
    const scope = deps.currentScope();
    if (!confirmationCurrent() || !scope || stopping || deps.quitting()) return { ok: false, refusal: { code: 'go_unanswered' } };
    const key = JSON.stringify([scope, askId]);
    if (launching.has(key)) return { ok: false, refusal: { code: 'launch_running' } };
    const attempt = run(scope, askId, key, action, options, confirmationCurrent, queued);
    launching.set(key, { scope, askId, result: attempt });
    try { return await attempt; } finally { launching.delete(key); }
  }

  async function endAgent(
    sessionId: string, askIds: readonly string[] | null, scope: string | null, close?: SessionCloseEnd,
  ): Promise<EndAgentResult> {
    if (!scope) return { ok: false, reason: 'failed' };
    /* The sidecar cleans the session's recorded worktree on End. Earlier
       sidecars need a local cleanup too when their restore list has the path. */
    let recoveredCodexWorktree: string | undefined;
    if (!tabs.has(sessionId) && !preparing.has(sessionId)) {
      const result = await deps.client.restorableTabs(true).catch(() => null);
      if (deps.currentScope() !== scope) return { ok: false, reason: 'failed' };
      const row = result?.ok && result.tabs.find(tab => tab.session_id === sessionId && tab.harness === 'codex_tab');
      if (row && row.worktree && row.cwd) recoveredCodexWorktree = row.cwd;
    }
    let recorded = await deps.client.endSession(sessionId, askIds, close);
    // A post with no answer or a 5xx may still have ended the agent. A
    // second end writes nothing and answers 204, so asking again is safe.
    if (!recorded.ok && (recorded.status === null || recorded.status >= 500)) recorded = await deps.client.endSession(sessionId, askIds, close);
    if (!recorded.ok) return { ok: false, reason: recorded.reason };
    await finishEnded(sessionId, scope, recoveredCodexWorktree);
    return { ok: true };
  }

  async function finishEnded(sessionId: string, scope: string, recoveredCodexWorktree?: string) {
    endedSessions.add(sessionId);
    if (queuedRestores.get(sessionId)?.scope === scope) {
      queuedRestores.delete(sessionId);
      statusChanged(scope, sessionId);
    }
    cancelOpening(scope, sessionId);
    /* The agent can't come back, so its send queue drains before its
       process stops, whatever state its tab is in. */
    deps.agentEnded?.(sessionId, false);
    restoreStopNotices.delete(sessionId);
    mindsHubNotices.delete(sessionId);
    // The end closed the launch, so the sidecar answers a launch failure still
    // queued for it with 404 at every retry and every later start. It goes,
    // and so does its saved copy.
    const droppedReport = writes.delete('failed/' + sessionId);
    const droppedRecord = writes.delete('recovery/' + JSON.stringify([scope, sessionId, 'failure', null]));
    if (droppedReport || droppedRecord) checkpoint();
    const tab = tabs.get(sessionId);
    if (tab?.scope === scope && tab.rowState === 'pending') statusChanged(scope, sessionId);
    const launch = preparing.get(sessionId);
    const held = [...heldSetups.values()].find((entry) => entry.sessionId === sessionId);
    if (launch && relaunches.has(sessionId) && !(tab?.host && !tab.exit)) {
      /* A relaunch that has no live tab yet stops at its next step, and
         releases the worktrees itself. The tab a Resume came from loses its
         Resume now, as below. */
      if (tab?.info.resumable) clearResume(tab);
      launch.abort();
    } else if (tab?.scope === scope) {
      await ended(tab, null);
      /* A tab that stopped for the quit kept its worktrees for a restore, one
         whose process exited alone kept them for a Resume, and a trust step
         that exited alone kept them for its Start or Resume. The end rules
         all three out, so they go. The release names no launch: a relaunch
         whose answer was lost may have written a newer one than this run
         knows, and the sidecar resolves the launch the end closed. */
      if (comesBack(tab)) {
        tab.keptForStartAgain = false;
        clearResume(tab);
        await release(sessionId, tab.scope);
      }
    } else if (launch) {
      // The launch stops at its next step, and undoes and releases what it ran.
      launch.abort();
    } else if (held) {
      await held.cancel();
    } else {
      /* Nothing of this run holds the agent, as after a quit, a crash or a
         relaunch that failed. The release names no launch, and the sidecar
         resolves the launch the end closed. An engine agent's release
         answers unknown_session, which counts as done. */
      await release(sessionId, scope, undefined, true, recoveredCodexWorktree);
    }
    // An End that settles after the quit saved its records saves them again,
    // so the release the quit can't send reaches the next run.
    if (deps.quitting()) checkpoint();
  }

  /* Takes the tab's Resume away and sends its exit event again with none, so
     an End from the Agents list or an Inbox card clears an open page's
     Resume and End agent at once. */
  function clearResume(tab: HostedTab): void {
    const { sessionId } = tab.info;
    tab.info = { ...tab.info, resumable: false };
    if (tabs.get(sessionId) === tab && tab.rowState === 'confirmed' && deps.currentScope() === tab.scope) {
      deps.emit({ type: 'exit', sessionId, exitCode: tab.info.exitCode, resumable: false });
    }
  }

  /* The session's newest launch this run knows of: `seq`, or a later one a
     failed relaunch closed. A relaunch names it. */
  function newestSeq(sessionId: string, seq: number): number {
    const closed = closedRelaunchSeqs.get(sessionId);
    return closed && closed.scope === deps.currentScope() ? Math.max(seq, closed.seq) : seq;
  }

  /* Whether a tab of this run holds the session's live process. */
  function liveTab(sessionId: string): boolean {
    const tab = tabs.get(sessionId);
    return Boolean(tab?.host && !tab.exit);
  }

  /* Whether a live process or a start under way holds the session. */
  function holds(sessionId: string): boolean {
    return liveTab(sessionId) || preparing.has(sessionId) || relaunches.has(sessionId);
  }

  /* Sends the session's queued releases, recovery records and row writes
     before a relaunch, so a saved release can't remove the folders the new
     process runs in, and the sidecar holds the last launch's exit receipt.
     False while one stays queued. */
  async function flushSessionWrites(scope: string, sessionId: string): Promise<boolean> {
    for (const [key, job] of [...writes]) {
      if (job.scope !== scope || job.recovery().sessionId !== sessionId) continue;
      if (!key.startsWith('release/') && !key.startsWith('recovery/') && !key.startsWith('row/')) continue;
      await sendWrite(key, job);
      if (writes.has(key)) return false;
    }
    return true;
  }

  /* Whether the working folder and every extra folder are there, after the
     sidecar's restore route put back any that were missing. The route,
     restore_worktrees in cowork-server's cowork/factory/worktrees.py,
     re-adds a worktree at its recorded commit, so a folder it puts back holds
     the commit the agent last ran on. A folder that can't be read throws
     FolderUnreadable. */
  async function foldersBack(sessionId: string, folders: readonly string[], maySend: () => boolean, signal: AbortSignal): Promise<FoldersCheck> {
    const missing = async () => {
      try {
        return (await Promise.all(folders.map((folder) => deps.folderExists(folder)))).includes(false);
      } catch (error) {
        diagnostic(LOGGER, 'WARNING', 'factory_relaunch_folder_unreadable', { session_id: sessionId }, error);
        throw new FolderUnreadable();
      }
    };
    if (!await missing()) return { kind: 'back', restored: null };
    const restored = await deps.restoreWorktrees(sessionId, maySend, signal);
    if (!restored.ok) return restored.status === 0 ? { kind: 'unreachable', failure: restored } : { kind: 'refused', failure: restored };
    return await missing() ? { kind: 'refused', failure: null } : { kind: 'back', restored };
  }

  /* Closes a relaunch that started no process. The new launch's tokens go.
     A `down` relaunch sends an exit receipt with no exit code, which closes
     the launch, and the sidecar's restore gate then refuses the agent at
     later starts. A tab this run holds for it, as the page a Resume came
     from, still offers Resume; a startup restore holds none. The folder and
     the worktrees stay. A `kept` one sends a quitting receipt instead, so the
     store's next start restores the agent. An `ended` one, which the user
     ended meanwhile, gets its worktrees released, since End found no tab to
     release them from. */
  function closeRelaunch(scope: string, sessionId: string, launchSeq: number, registration: Registration | undefined, end: RelaunchEnd): Promise<void> {
    const steps: Array<Promise<void>> = [];
    if (registration) steps.push(revoke(sessionId, registration));
    if (end === 'ended') {
      steps.push(release(sessionId, scope, launchSeq));
    } else {
      closedRelaunchSeqs.set(sessionId, { scope, seq: launchSeq });
      const kept = end === 'kept';
      const exit: HostedTabExit = { quitting: kept, exit_code: null, ...(kept && !stopping && !deps.quitting() && { relaunching: true }) };
      steps.push(write('row/' + JSON.stringify([scope, sessionId, launchSeq]), scope, async () => {
        if (deps.currentScope() !== scope) return false;
        const result = await deps.client.hostedTabExit(sessionId, exit, launchSeq);
        return result.ok || staleLaunch(result);
      }, () => ({ scope, sessionId, operation: { kind: 'row', seq: launchSeq, spawn: null, visible: null, exit } })));
    }
    return Promise.allSettled(steps).then(() => {});
  }

  async function relaunchAgent(scope: string, sessionId: string, options: RelaunchOptions, abort: AbortController): Promise<HostedRelaunchResult> {
    /* Logs why nothing relaunched. `status` is the restore route's, when
       its answer is the reason. */
    const logNo = (reason: Exclude<ResumeFailure, 'mindshub_unavailable'>, status: number | null): void => {
      diagnostic(LOGGER, 'WARNING', 'factory_relaunch_failed', { session_id: sessionId, intent: options.intent, relaunch_reason: reason, status });
    };
    /* `folder` is the extra folder that stopped the relaunch, and `skill`
       the skill the sidecar refused, which only the window hears, each null
       when the sidecar's refusal named none. `staleNoteIds` are the notes a
       reopen's stale_passage named. Only a restore keeps a folder notice: a
       Resume or a reopen answers the agent's page, which shows the refusal
       itself. */
    const no = (
      reason: RelaunchFailure, status: number | null = null, folder: string | null = null,
      skill: RefusedSkill | null = null, dependency?: { readonly slug?: string | null; readonly chain?: readonly string[] },
      staleNoteIds: readonly string[] = [],
    ): ResumeResult => {
      logNo(reason, status);
      if (reason === 'skill_unavailable') return { ok: false, reason, skill };
      if (reason === 'skill_missing' || reason === 'skill_cycle') return { ok: false, reason, ...dependency };
      if (reason === 'stale_passage') return { ok: false, reason, staleNoteIds };
      if (reason !== 'extra_folder_unavailable') return { ok: false, reason };
      if (folder !== null && options.intent === 'restore') restoreStopped(scope, { sessionId, folder });
      return { ok: false, reason, folder };
    };
    const epoch = inferenceEpoch;
    const endedNow = () => abort.signal.aborted && endedSessions.has(sessionId);
    const active = () => (options.confirmationCurrent?.() ?? true) && deps.currentScope() === scope && !stopping && !deps.quitting() && !abort.signal.aborted && !endedSessions.has(sessionId);
    /* Before the sidecar answers, an End that lands releases the worktrees
       here: End found a start under way, which owns them. The launch may
       have moved, so the release names none. */
    const refused = async (reason: RelaunchFailure): Promise<ResumeResult> => {
      if (endedNow()) await release(sessionId, scope);
      return no(endedNow() ? 'ended' : reason);
    };
    /* A claude of the session that is still exiting gets its whole wait
       first. The stop's own outcome is ended()'s to settle. */
    await Promise.allSettled([stopsBySession.get(sessionId)]);
    if (!await flushSessionWrites(scope, sessionId)) return refused('cleanup_pending');
    if (!active()) return refused('unavailable');
    const harness = options.harness ?? 'claude_code';
    const preflight = await launchPreflight(stopKey('relaunch', sessionId), options.restorePass, harness);
    const launch = preflight.launch;
    if (!launch || preflight.checks.some((check) => check.level !== 'warning')) return refused('checks');
    const env: Readonly<Record<string, string>> = { ...launch.tabEnv.env, ...TERMINAL_ENV };
    const exportedEffort = harness === 'claude_code' ? env.CLAUDE_CODE_EFFORT_LEVEL?.trim() : undefined;
    const shellEffortOverride = CLAUDE_EFFORT_LEVELS.find((level) => level === exportedEffort);
    let codexRead: CodexStart | undefined;
    /* The folder of this run's tab for the session. A restore after Cowork
       restarted holds none. */
    const heldCwd = tabs.get(sessionId)?.info.cwd ?? null;
    if (harness === 'codex_tab') {
      /* A trust step's Start or Resume, or any other Resume, of this run's
         tab knows its folder before the relaunch, so a folder Codex doesn't
         trust refuses it there and the agent keeps its launch. Every
         relaunch asks whether Codex trusts Cowork's hooks. */
      const start = await codexStart(env, { cwd: heldCwd, checkouts: [], acknowledged: [], codexPath: launch.cliPath });
      if (!start.ok) {
        return refused(start.refusal.code === 'launch_failed' ? start.refusal.reason : start.refusal.code === 'checks' ? 'checks' : 'unavailable');
      }
      codexRead = start.start;
      /* A tray send's reopen while Codex doesn't trust Cowork's hooks would
         open the trust step, whose Codex never gets the send's message as
         its prompt. It stops here, before the reopen route uses the go, so
         the user can trust the hooks and Reopen again. */
      const hooks = codexRead.hooks ?? 'unread';
      if (options.reopen && hooks !== 'trusted') return refused(START_AGAIN_REFUSALS[hooks]);
    }
    /* A trust step's Start (`start_again`) waits for Codex to trust Cowork's
       hooks. Until then it asks for a resume, which the sidecar answers for
       a trust step with the trust step again, so the go's start line stays
       owed. */
    const intent = options.intent === 'start_again' && codexRead !== undefined && codexRead.hooks !== 'trusted' ? 'resume' : options.intent;
    const hostedProjectId = options.launchMode === 'own_login' ? undefined : options.hostedProjectId ?? currentTab(sessionId)?.hostedProjectId;
    const telemetryChoice = codexRead ? codexRead.telemetry : await launchTelemetry(env, hostedProjectId);
    const setup = codexRead === undefined && await opensOnSetup(hostedProjectId !== undefined);
    if (!active()) return refused('unavailable');
    const { reopen } = options;
    const ask = async (seq: number): Promise<ReopenResult> => (reopen
      ? deps.client.reopen(sessionId, {
        send_id: reopen.sendId, harness_version: preflight.harnessVersion, telemetry: telemetryChoice,
        ...(setup && { first_run_setup: true }),
        ...(shellEffortOverride && { shell_effort_override: shellEffortOverride }), notes: reopen.notes,
      }, seq)
      : deps.client.relaunch(sessionId, {
        intent, harness_version: preflight.harnessVersion, telemetry: telemetryChoice,
        ...(setup && { first_run_setup: true }),
        ...(options.launchMode && { launch_mode: options.launchMode }),
        ...(shellEffortOverride && { shell_effort_override: shellEffortOverride }),
        ...(options.promptFollows && { prompt_follows: true }),
        ...(options.forPicks && { for_picks: true }),
      }, seq).then(result => (result.ok ? { ...result, send: undefined } : result)));
    let seq = options.seq;
    let relaunched = await ask(seq);
    /* A reopen whose answer was lost may have used the go, and the window
       offers no Reopen on a used go. Asking once more at the same launch
       meets the newer launch the lost write made, if it made one, and the
       ask below names that launch, where the sidecar resumes the reopen. */
    if (reopen && !relaunched.ok && relaunched.no.kind === 'unanswered' && active()) relaunched = await ask(seq);
    /* A relaunch whose answer was lost may have written a newer launch,
       which this run never closes: the next start's restore pass lists it.
       A later relaunch names the older launch, and the sidecar's refusal
       names the newest. Unless a live tab of this run holds the session, it
       asks once more, naming that launch, and only once. */
    if (!options.confirmationCurrent && !relaunched.ok && relaunched.no.kind === 'stale_launch' && relaunched.no.newestSeq !== null
      && relaunched.no.newestSeq > options.seq && !liveTab(sessionId)) {
      if (!active()) return refused('unavailable');
      seq = relaunched.no.newestSeq;
      relaunched = await ask(seq);
    }
    /* The sidecar refuses an extra folder before it writes anything, so the
       agent stays as restorable as it was, and no receipt is due. */
    if (!relaunched.ok && relaunched.no.kind === 'refused' && (relaunched.no.code === 'skill_missing' || relaunched.no.code === 'skill_cycle') && !endedNow()) {
      const { code, slug, chain, status } = relaunched.no;
      return no(code, status, null, null, { slug, chain });
    }
    if (!relaunched.ok && relaunched.no.kind === 'refused' && relaunched.no.code === 'extra_folder_unavailable' && !endedNow()) {
      return no(relaunched.no.code, null, relaunched.no.folder);
    }
    /* The sidecar refuses a skill it can't bundle inside the relaunch's
       write, so it records nothing either, and the agent's page names the
       skill. */
    if (!relaunched.ok && relaunched.no.kind === 'refused' && relaunched.no.code === 'skill_unavailable' && !endedNow()) {
      return no(relaunched.no.code, null, null, relaunched.no.skill);
    }
    /* The reopen route returned the send to the tray for a note still on an
       older version than the page's head, and used no go. The send's row
       marks the notes its body named. */
    if (!relaunched.ok && relaunched.no.kind === 'refused' && relaunched.no.code === 'stale_passage' && !endedNow()) {
      return no(relaunched.no.code, relaunched.no.status, null, null, undefined, relaunched.no.staleNoteIds);
    }
    if (!relaunched.ok) {
      if (relaunched.no.kind === 'refused' && relaunched.no.code === 'mindshub_cost_records_pending' && !endedNow()) {
        const reason = relaunched.no.code;
        mindsHubNotices.set(sessionId, { sessionId, scope, launchSeq: seq, launchMode: 'mindshub', intent, reason, hostedProjectId });
        if (deps.currentScope() === scope) deps.emit({ type: 'relaunched', sessionId });
        return { ok: false, reason: 'mindshub_unavailable', detail: reason };
      }
      return refused(relaunchNoReason(relaunched.no));
    }
    const { answer } = relaunched;
    /* A reopen's send stays `proposed` for either harness, and its message
       is the writer's prompt. */
    const reopenSend = reopen ? parseTraySendAnswer(relaunched.send) : null;
    closedRelaunchSeqs.delete(sessionId);
    /* A relaunch with no tab in this run, as a restore after Cowork
       restarted, learns the agent's folder from the answer alone. A folder
       Codex doesn't trust, or a refusal of its project file's names, ends it
       here, before its worktrees come back or any token or file is made, and
       the launch closes as a quit closes it, so the agent stays restorable,
       as a refusal before the relaunch leaves it. The spawn reads the
       folder's config again. */
    if (codexRead && heldCwd === null) {
      const recheck = await codexStart(env, { cwd: answer.cwd, checkouts: [], acknowledged: [], codexPath: null });
      if (!recheck.ok && recheck.refusal.code === 'checks') {
        const end: RelaunchEnd = endedNow() ? 'ended' : 'kept';
        await closeRelaunch(scope, sessionId, answer.launch_seq, undefined, end);
        return no(end === 'ended' ? 'ended' : 'checks');
      }
    }
    /* The sidecar that answered. Another one later means this one stopped
       under the relaunch. */
    const generation = deps.generation();
    let registration: Registration | undefined;
    let pendingHost: PtyHost | undefined;
    const assertActive = () => {
      if (answer.harness === 'claude_code' && answer.launch_mode === 'mindshub' && epoch !== inferenceEpoch) {
        throw new MindsHubLaunchError('MindsHub access ended: your sign-in or organization changed.');
      }
      if (!active()) throw new LaunchStepFailed('spawn_failed');
    };
    try {
      /* A writer's process gets the ports its go reserved, as the go's
         process did. A name it can't take fails before any other step. */
      const withPorts = withWorktreePorts(env, answer.ports);
      if (!withPorts.ok) throw new LaunchStepFailed('port_name_reserved');
      /* An own-login resume runs in the Claude profile its launch recorded,
         which holds its conversation and which the sidecar reads its mail
         wake receipts from (feedback_origin in cowork-server's
         cowork/factory/claude_hook_adapter.py). The settings reads, the
         sideload and the Library folder check take the same profile. */
      const profile = answer.harness === 'claude_code' && answer.launch_mode === 'own_login' ? answer.claude_config_dir : undefined;
      const profileEnv = profile ? withClaudeConfigDir(env, profile, homedir()) : env;
      /* The Library folder check runs as soon as the answer names the
         folders, ahead of the relaunch's tokens, restored worktrees,
         imported conversation, sideload and session files, so before the
         spawn writes. */
      const configEnv = answer.harness === 'codex_tab' ? env : claudeTabConfigEnv(answer.launch_mode, profileEnv);
      if (configEnv !== null) {
        await checkLibraryFolders({
          stop: stopKey('relaunch', sessionId), sessionId, libraryFolders: answer.library_folders, env: configEnv, harness: answer.harness,
        });
      }
      /* A Claude Code tab goes without each extra folder the person declined
         for Claude Code. Its worktrees are the row's, which the go already
         left a declined repository's worktree out of. */
      const answerFolders = answer.harness === 'claude_code'
        ? claudeAddDirs({ others: [], extraFolders: answer.extra_folders, trust: answer.claude_trust }).extraFolders
        : answer.extra_folders;
      /* The Project's extra folders are the user's own, which the restore
         route never puts back: one that is missing stops the relaunch here,
         before any token. The worktrees' realpaths come after foldersBack. */
      await checkExtraFolders(sessionId, answerFolders);
      /* A later failure can leave Codex Stopped with Resume. A folder that
         passed both checks no longer needs Retry on the restore card. */
      if (answer.harness === 'codex_tab' && restoreStopNotices.get(sessionId)?.scope === scope) restoreStopNotices.delete(sessionId);
      const accountHome = deps.accountHome();
      if (!accountHome) throw new LaunchStepFailed('spawn_failed');
      assertActive();
      const folder = sessionFolderPath(accountHome, sessionId);
      const tokens = deps.mintTokens();
      registration = { scope, sessionId, launchSeq: answer.launch_seq, hashes: capabilityTokenHashes(tokens), generation: null };
      registrations.set(sessionId, registration);
      if (!await ensureTokens(registration)) throw new LaunchStepFailed('tokens_failed');
      assertActive();
      const maySend = () => deps.currentScope() === scope && deps.generation() !== null;
      const folders = await foldersBack(sessionId, [answer.cwd, ...answer.extra_dirs], maySend, abort.signal);
      if (folders.kind !== 'back') throw new FoldersNotBack(folders);
      /* A setup that failed still leaves the folders back. A relaunch has
         nobody to ask for Start anyway, as a first launch does, so the agent
         launches in them and the failure is logged. */
      const setup = folders.restored?.answer.setup ?? null;
      if (setup && !setup.ok) diagnostic(LOGGER, 'WARNING', 'factory_relaunch_setup_failed', { session_id: sessionId, intent: options.intent });
      const extraFolders = await extraFoldersBeside(answerFolders, [answer.cwd, ...answer.extra_dirs]);
      assertActive();
      /* The restore route names the commit of a worktree it put back. A
         folder that was there keeps the commit this run's tab showed. */
      const commit = folders.restored?.answer.worktrees.find((worktree) => worktree.path === answer.cwd)?.commit
        ?? tabs.get(sessionId)?.info.commit ?? null;
      if (answer.harness !== harness) throw new LaunchStepFailed('spawn_failed');
      if (answer.harness === 'codex_tab') {
        /* The checks above read the user's Codex config for a Codex tab. */
        if (!codexRead) throw new LaunchStepFailed('spawn_failed');
        /* A relaunched trust step opens the trust step again; the trust
           step's Start starts fresh with the go's start line; any other
           relaunch resumes. While Codex doesn't trust Cowork's hooks, a
           resume opens the trust step instead, with no picker and so no pick
           hint, and its Resume resumes. No start line waits behind a trust
           step opened here: until Codex trusts the hooks, the trust step's
           Start asks for a resume (`intent` above), which the sidecar
           answers with trust_step for a launch that still owes its start
           line. */
        const trustStep = answer.trust_step || codexRead.hooks !== 'trusted';
        const startLine = answer.start_line;
        /* A reopen's prompt is the send's message, which the sidecar answered
           with its stored parts. */
        const reopenMessage = reopen ? reopenPrompt(reopenSend, reopen.sendId, 'codex_tab') : null;
        if (reopen && reopenMessage === null) throw new LaunchStepFailed('spawn_failed');
        const spawned = await spawnCodex({
          skills: answer.plugin_skills, skillWarnings: [{ code: 'codex_skills_no_repository', level: 'warning' }],
          scope, askId: null, launchSeq: answer.launch_seq, registration, accountHome, folder, tokens, env: withPorts.env,
          telemetryChoice, codex: { ...codexRead, trustStep }, codexPath: launch.cliPath, memoryMd: answer.memory_md, rewrite: true,
          afterTrust: answer.trust_step ? 'start_again' : 'resume',
          /* A sidecar predating ask_first can return false or omit it.
             Always choose a sandbox or profile on resume. Otherwise Codex
             can restore a writable folder the Project no longer lists.
             Only a verified current plan can start a writer approved. */
          askFirstAgent: permissionAgent(answer),
          planApproved: answer.plan_approved && (intent === 'restore' || intent === 'resume'),
          args: startLine !== null
            ? codexGoArgs({ model: answer.model, effort: answer.effort, start_line: startLine })
            : (session) => buildCodexResumeArgs({
              ...session, harnessSessionId: answer.harness_session_id, resumeEffort: answer.resume_effort, model: answer.model,
              ...(reopenMessage !== null && { cwd: answer.cwd, prompt: reopenMessage }),
            }),
          extraFolders, visible: answer.tab_open, announce: options.announce, assertActive,
          forked: (host) => { pendingHost = host; },
          info: {
            harness: 'codex_tab', trustStep, ...(codexRead.hooks === 'not_listed' && { hooksNotListed: true }),
            ...(trustStep && !answer.trust_step && { resumesConversation: true }),
            pickHint: trustStep ? null : answer.pick_hint, sessionId, launchSeq: answer.launch_seq, name: answer.name,
            flowAgent: answer.flow_agent, workItemId: answer.work_item_id, cliVersion: preflight.harnessVersion, model: answer.model,
            effort: startLine !== null ? answer.effort : answer.resume_effort, ultracode: false, permissionMode: null, cwd: answer.cwd, commit,
          },
          row: { harness_session_id: answer.harness_session_id, cwd: answer.cwd, worktree: answer.worktree, extra_dirs: answer.extra_dirs,
            resume_effort: startLine !== null ? answer.effort : answer.resume_effort, permission_pick: null, cowork_tools: 'flags' },
        });
        pendingHost = undefined;
        await spawned.registrationWrite;
        if (spawned.tab.rowState === 'superseded') return no('superseded');
        if (endedSessions.has(sessionId)) return no('ended');
        const result: ResumeResult = spawned.tab.exit ? no('exited') : { ok: true };
        return options.confirmationCurrent ? { ...result, codexLaunchSeq: answer.launch_seq } : result;
      }
      const tabEnv = answer.launch_mode === 'mindshub'
        ? await hostedEnvironment(registration, answer.project_id, answer.cwd, withPorts.env, epoch, telemetryChoice)
        : profile ? withClaudeConfigDir(withPorts.env, profile, homedir()) : withPorts.env;
      const settingsEnv = answer.launch_mode === 'mindshub' ? { ...env, CLAUDE_CONFIG_DIR: tabEnv.CLAUDE_CONFIG_DIR } : profileEnv;
      /* The answer names each worktree's resource, so a restore with no tab
         of the agent, as after Cowork restarted, knows them too. An older
         sidecar's answer names none: the resources are then the ones this
         run's tab of the agent knew and the ones the restore route put back,
         and a worktree with neither gets no trust written. */
      const named = answer.worktree_resources;
      const resources = new Map(named ? named.map((entry) => [entry.path, entry.resource_id] as const) : currentTab(sessionId)?.resources);
      for (const entry of named ? [] : folders.restored?.answer.worktrees ?? []) {
        if (entry.resourceId !== null) resources.set(entry.path, entry.resourceId);
      }
      const worktreeAt = (path: string): LaunchWorktree => ({ path, resourceId: resources.get(path) ?? null });
      const worktrees: TrustWaitInput['worktrees'] = [worktreeAt(answer.cwd), ...answer.extra_dirs.map(worktreeAt)];
      const trustInput = { worktrees, extraFolders, libraryFolders: answer.library_folders, trust: answer.claude_trust };
      const trusted = trustedFolders(trustInput);
      const declined = answer.claude_trust.declined_checkouts ?? [];
      const waits = await deps.client.servesMarker(CLAUDE_TRUST_WAIT_MARKER) !== 'not_served';
      const found = await launchTrustRoots(trustInput, trusted, declined, waits, tabEnv);
      await recordTrust(sessionId, trustedRoots(trusted, declined, found), tabEnv);
      assertActive();
      const trustFolders = await trustWait(sessionId, trustInput, found, waits, tabEnv);
      assertActive();
      // Only the first personal process after an explicit switch receives the source project.
      // The server repeats it until that process has a registered row, including on a retry.
      if (answer.launch_mode === 'own_login' && answer.project_id && !answer.conversation_empty) {
        if (!deps.importHostedTranscript) throw new MindsHubLaunchError('The saved Claude Code conversation is unavailable.');
        await deps.importHostedTranscript({ cwd: answer.cwd,
          harnessSessionId: answer.harness_session_id, env, stopped: () => !active() });
      }
      const transcriptMode = await deps.transcriptPermissionMode(answer.harness_session_id, settingsEnv);
      const permissionKeysRequest: PermissionKeysRequest = {
        workingFolder: answer.cwd,
        mainCheckoutRoot: await deps.mainCheckoutRoot(answer.cwd, env),
        env: settingsEnv,
      };
      const keys = await deps.readPermissionKeys(permissionKeysRequest);
      assertActive();
      if (keys.unreadable.length) throw new LaunchStepFailed('config_unreadable');
      const pluginDisabled = factoryPluginDisabled(keys.settings, answer.factory_plugin_enabled);
      const pluginSkills = pluginDisabled ? [] : answer.plugin_skills;
      const coworkTools = await sideloadTools(sessionId, coworkToolsFor(answer.sideload_locked, answer.worktree),
        answer.worktree === null ? null : answer.cwd, pluginSkills, launch.cliPath, profileEnv);
      assertActive();
      const projectSkillsOff = pluginDisabled || coworkTools === 'none';
      /* A reopen's prompt is the send's message, which the sidecar answered
         with its stored parts. Start again's is the go's start line, on the
         fresh session its empty conversation starts: its line for an agent
         without Cowork's skills when this process runs without them, as the
         go picks it. */
      const startLine = projectSkillsOff ? answer.start_line_without_plugin ?? answer.start_line : answer.start_line;
      const prompt = reopen ? reopenPrompt(reopenSend, reopen.sendId, 'claude_code') : startLine ?? undefined;
      if (prompt === null) throw new LaunchStepFailed('spawn_failed');
      const gates = launchGates({ keys, hooksLocked: answer.hooks_locked, tabEnv }, preflight.harnessVersion);
      const refusedEdits = await refusedEditRules(answer.sub_session?.parent_folders ?? []);
      const built = buildRelaunchArgs({
        answer, extraFolders, sessionFolder: folder, transcriptMode, currentMode: tabs.get(sessionId)?.info.currentMode ?? null, newHarnessSessionId: deps.newUuid(), coworkTools, pluginDisabled,
        sendGateHolds: gates.sendGateHolds, refusedEdits,
        ...(prompt !== undefined && { prompt }),
      });
      if (!built.ok) throw new LaunchStepFailed(ARGS_REFUSAL_REASONS[built.refused]);
      const permissionMode = built.permissionMode ?? startingMode(keys, preflight.harnessVersion);
      const files = await sessionFiles({
        sessionId, accountHome, folder, env: withPorts.env, tabEnv, keys, gates, tokens, telemetryChoice, harnessVersion: preflight.harnessVersion,
        startMode: permissionMode, ultracode: built.ultracode, memoryMd: projectSkillsOff ? answer.memory_without_plugin ?? answer.memory_md : answer.memory_md,
        autoMemoryDirectory: answer.auto_memory_directory,
        readFolders: answer.read_folders,
        refusedEdits,
        pluginSkills,
        askFirst: answer.ask_first,
        /* Start again relaunches the same launch, so the approval that gave
           its go edit rules gives them again. A reopen is a new start. */
        approvedWorktrees: answer.plan_approved && (intent === 'restore' || intent === 'resume' || intent === 'start_again')
          ? writerWorktrees(answer.cwd, answer.worktree, answer.extra_dirs) : [],
        autoModeFolders: mayRunInAutoMode(permissionMode, answer.permission_pick)
          ? agentFolders(answer.cwd, answer.worktree, answer.extra_dirs) : NO_AGENT_FOLDERS,
      });
      const paths = sessionFilePaths(folder);
      const rewritten = await deps.rewriteFolder(paths, files.contents);
      if (!rewritten.ok) throw new LaunchStepFailed('files_failed');
      /* A resume and a fresh session both pass effort only while
         resume_effort is set (resume-args.ts), and the new row records it. An
         exported effort wins over it on the page. */
      const resumeEffort = answer.resume_effort;
      const effort = shellEffortOverride ?? resumeEffort;
      const spawned = await spawnTab({
        scope, askId: null, launchSeq: answer.launch_seq, registration, telemetry: files.telemetry,
        cliPath: launch.cliPath,
        args: built.args,
        env: withSessionFolder(tabEnv, folder), visible: answer.tab_open,
        announce: options.announce, assertActive, editorModeRequest: { ...permissionKeysRequest, flagSettingsFile: paths.settings },
        resources,
        forked: (host) => { pendingHost = host; }, readFolders: answer.read_folders,
        ...(!reopen && startLine !== null && { startLine }),
        info: {
          sessionId, launchSeq: answer.launch_seq, name: answer.name, flowAgent: answer.flow_agent, workItemId: answer.work_item_id,
          launchMode: answer.launch_mode, cliVersion: preflight.harnessVersion, model: answer.model, effort, ultracode: answer.ultracode,
          permissionMode, cwd: answer.cwd, commit, untypedPlanGo: null,
          /* A plan's restart carries its line onto the launch that takes the go. */
          planRestart: answer.held_plan_go && options.planRestart ? options.planRestart : null,
          ...(pluginDisabled && { projectSkillsOff: true }),
        },
        row: { harness_session_id: built.harnessSessionId, bypass_available: claudeBypassAvailable(built.args, permissionMode), cwd: answer.cwd, worktree: answer.worktree,
          extra_dirs: answer.extra_dirs, resume_effort: resumeEffort, permission_pick: answer.permission_pick, cowork_tools: coworkTools,
          ...((pluginDisabled || coworkTools === 'none') && { project_skills_off: true }), ...(trustFolders && { trust_folders: trustFolders }) },
      });
      pendingHost = undefined;
      await spawned.registrationWrite;
      if (spawned.tab.rowState === 'superseded') return no('superseded');
      if (endedSessions.has(sessionId)) return no('ended');
      /* claude exited at once, as for a conversation it can't open. Its exit
         receipt closed the launch, and its page offers Resume again. */
      if (spawned.tab.exit) return no('exited');
      restoreStopNotices.delete(sessionId);
      mindsHubNotices.delete(sessionId);
      if (answer.held_plan_go) {
        deps.heldPlanGo?.({ sessionId, launchSeq: answer.launch_seq, go: answer.held_plan_go });
        if (options.promptFollows) return { ok: true, heldGo: true };
      }
      return { ok: true };
    } catch (error) {
      pendingHost?.stop();
      const reason = error instanceof SpawnChecksRefused ? 'checks'
        : error instanceof LaunchStepFailed || error instanceof FolderUnreadable || error instanceof FoldersNotBack ? error.reason : 'spawn_failed';
      const notBack = error instanceof FoldersNotBack ? error.check : null;
      /* A new sidecar's started hook sends this receipt before its restore
         pass reads the list, so a sidecar that stopped under the relaunch,
         or a restore route that got no answer, keeps the agent restorable. */
      const cut = stopping || deps.quitting() || deps.currentScope() !== scope || deps.generation() !== generation
        || notBack?.kind === 'unreachable'
        /* Stop all ended this Resume before its process started. The agent
           stays Stopped with Resume, as before the click. */
        || (options.promptFollows === true && options.confirmationCurrent?.() === false);
      /* A missing extra folder is the user's to put back or take off the
         list, and a Library folder over the tab's config folders is the
         user's to change, so the agent stays restorable too. */
      const unavailable = error instanceof ExtraFolderUnavailableError ? error.folder : null;
      const userFixes = unavailable !== null || error instanceof LibraryFolderOverlapsConfig;
      const end: RelaunchEnd = endedNow() ? 'ended' : cut || userFixes || error instanceof MindsHubLaunchError ? 'kept' : 'down';
      await closeRelaunch(scope, sessionId, answer.launch_seq, registration, end);
      if (end !== 'ended' && error instanceof MindsHubLaunchError) {
        mindsHubNotices.set(sessionId, {
          scope, sessionId, launchSeq: answer.launch_seq, intent, hostedProjectId: answer.harness === 'claude_code' ? answer.project_id : undefined,
          launchMode: answer.harness === 'claude_code' && answer.launch_mode === 'own_login' ? 'own_login' : 'mindshub', reason: error.message,
        });
        if (deps.currentScope() === scope) deps.emit({ type: 'relaunched', sessionId });
        return { ok: false, reason: 'mindshub_unavailable', detail: error.message };
      }
      /* The agent's page names both folders beside Resume or Start. A
         restore, which opens no page, keeps a notice that the restore card
         shows, as a missing extra folder's does. */
      if (end !== 'ended' && error instanceof LibraryFolderOverlapsConfig) {
        logNo('library_folder_overlaps_config', null);
        if (options.intent === 'restore') restoreStopped(scope, { sessionId, overlap: error.overlap });
        return { ok: false, reason: 'library_folder_overlaps_config', overlap: error.overlap };
      }
      return end === 'ended' ? no('ended') : no(reason, notBack?.failure?.status ?? null, unavailable);
    }
  }

  /* Start again on a Claude Code tab whose agent waits on Claude Code's
     folder-trust prompt, once the person answered the Project's trust
     question: the tab stops as a relaunch's stop does (EndCause
     `relaunch`): its receipt says quitting, Cowork waits for claude's exit,
     and its row and worktrees stay. Then a relaunch writes the new trust and
     starts the agent again. The agent's state is read from the sidecar at the call, never
     taken from the window, so a Start again never stops an agent that got
     past the prompt: one that no longer waits, or waits on another launch,
     answers not_found, and a read that got no answer answers unavailable. A
     relaunch or a start under way answers running, before anything is read
     or stopped. Once the tab stopped, an unavailable relaunch answers
     unavailable_after_stop: the agent no longer waits there, so a Retry
     would find nothing to start again. */
  async function startClaudeAgain(scope: string, tab: HostedTab): Promise<ResumeResult> {
    const { sessionId } = tab.info;
    if (relaunches.has(sessionId) || preparing.has(sessionId)) return { ok: false, reason: 'running' };
    const signal = await deps.client.resumeSignal(sessionId);
    if (signal === null) return { ok: false, reason: 'unavailable' };
    if (signal.launch_seq !== tab.launchSeq || signal.state !== 'waiting_on_trust') return { ok: false, reason: 'not_found' };
    /* A quit or another store since the read stops nothing, and neither
       does a relaunch or a start that began meanwhile. */
    if (deps.quitting() || deps.currentScope() !== scope) return { ok: false, reason: 'unavailable' };
    if (currentTab(sessionId) !== tab || relaunches.has(sessionId) || preparing.has(sessionId)) return { ok: false, reason: 'running' };
    /* The stop hangs claude up and waits for its exit, as a relaunch's stop
       does, so the config save Claude Code makes as it exits lands before
       the relaunch writes the new trust into the same file. Its receipt
       says quitting, and the worktrees stay. No plan's restart rides on it,
       so a restart line the tab showed goes, as at any other stop. */
    markPlanRestart(tab, null);
    await ended(tab, null, 'relaunch');
    if (deps.quitting() || deps.currentScope() !== scope) return { ok: false, reason: 'unavailable_after_stop' };
    /* The sidecar decides whether the agent still owes its go's start line:
       a go, or a Start again, that no process carried past the prompt owes
       it, through any restore or Resume since. It refuses start_again on a
       launch that owes nothing, before it writes anything, and that agent
       resumes its own conversation instead. */
    const options = { harness: 'claude_code', announce: true, seq: tab.launchSeq } as const;
    const started = await relaunch(sessionId, { ...options, intent: 'start_again' });
    const result = orLeftToComeBack(tab, started.ok || started.reason !== 'not_startable_again'
      ? started : await relaunch(sessionId, { ...options, intent: 'resume' }));
    return !result.ok && result.reason === 'unavailable' ? { ok: false, reason: 'unavailable_after_stop' } : result;
  }

  async function relaunch(sessionId: string, options: RelaunchOptions): Promise<HostedRelaunchResult> {
    const scope = deps.currentScope();
    if (!scope || stopping || deps.quitting()) return { ok: false, reason: 'unavailable' };
    // A second window may see the sidecar's End before its reply reaches this process.
    // Finish stopping and releasing that generation before reopening the same session.
    const pendingEnds = [...endsUnderway].filter(([, owner]) => owner.scope === scope && owner.sessionId === sessionId);
    if (pendingEnds.length) {
      await Promise.allSettled(pendingEnds.map(([end]) => end));
      if (deps.currentScope() !== scope) return { ok: false, reason: 'unavailable' };
      return relaunch(sessionId, options);
    }
    if (holds(sessionId)) return { ok: false, reason: 'running' };
    const seq = newestSeq(sessionId, options.seq);
    if (options.confirmationCurrent && seq !== options.seq) return { ok: false, reason: 'stale_launch' };
    /* End agent marks the session for this run. A Resume or a reopen asks
       the sidecar again, which refuses an agent End rules out. */
    if (options.intent !== 'restore') endedSessions.delete(sessionId);
    const abort = new AbortController();
    preparing.set(sessionId, abort);
    const attempt = trackOpening(scope, sessionId, () => relaunchAgent(scope, sessionId, { ...options, seq }, abort));
    relaunches.set(sessionId, attempt);
    try {
      return await attempt;
    } finally {
      relaunches.delete(sessionId);
      if (preparing.get(sessionId) === abort) preparing.delete(sessionId);
    }
  }

  /* Ends a running tab's process for a relaunch: no ended card, and the
     worktrees stay. False when the store changed under the end. */
  async function endForRelaunch(tab: HostedTab, scope: string): Promise<boolean> {
    if (tab.host && !tab.exit) await ended(tab, null, 'relaunch');
    return deps.currentScope() === scope;
  }

  /* Changes what a tab's page shows, and tells a page that shows the tab to
     read it again. */
  function showInfo(tab: HostedTab, info: HostedAgentInfo): void {
    tab.info = info;
    const { sessionId } = info;
    if (tabs.get(sessionId) === tab && tab.rowState === 'confirmed' && deps.currentScope() === tab.scope) deps.emit({ type: 'relaunched', sessionId });
  }

  /* Sets or takes off a tab's restart line (HostedAgentInfo.planRestart). */
  function markPlanRestart(tab: HostedTab, picks: PlanRestart | null): void {
    if ((tab.info.planRestart ?? null) !== picks) showInfo(tab, { ...tab.info, planRestart: picks });
  }

  /* Takes off a tab whatever says it is starting again. */
  function endRestartMarks(tab: HostedTab): void {
    markPlanRestart(tab, null);
    if (!tab.info.picksRestart) return;
    const { picksRestart: _, ...info } = tab.info;
    showInfo(tab, info);
  }

  /* Keeps the mode the agent is in now (HostedAgentInfo.currentMode). */
  function sawMode(tab: HostedTab, mode: string | null): void {
    if (mode !== null && tab.host && mode !== tab.info.currentMode) showInfo(tab, { ...tab.info, currentMode: mode });
  }

  /* Reads the mode off the footer after the user's Shift+Tab. Claude Code
     draws the new footer a moment after the key, and later while it works, so
     it reads a few times. A later Shift+Tab starts the reads again, and so
     does any key while none has named the mode, as after a dialog closed. */
  async function readModeAfterKey(tab: HostedTab): Promise<void> {
    const read = {};
    let named = false;
    tab.modeRead = read;
    for (const wait of MODE_READ_WAITS_MS) {
      await new Promise((resolve) => { setTimeout(resolve, wait); });
      const host = tab.host;
      if (!host || tab.modeRead !== read) return;
      const mode = readFooterMode(screenOf(await host.readScreen()));
      if (tab.modeRead !== read || tab.host !== host) return;
      if (mode !== null) named = true;
      sawMode(tab, mode);
    }
    if (named) tab.modeRead = undefined;
  }

  /* Ends the running process of the agent's launch and resumes its
     conversation, with `mark` on its page until it runs again. */
  async function startAgain(
    sessionId: string, launchSeq: number, mark: (tab: HostedTab) => void, options: Pick<RelaunchOptions, 'planRestart' | 'forPicks'>,
  ): Promise<AgentRestart> {
    const scope = deps.currentScope();
    if (!scope || stopping || deps.quitting()) return { ended: false, result: { ok: false, reason: 'unavailable' } };
    const tab = currentTab(sessionId);
    /* The check and the end run in one turn, so a second call for the
       same launch finds its process ended and ends nothing. */
    if (!tab || tab.launchSeq !== launchSeq || !tab.host || tab.exit || (tab.info.harness ?? 'claude_code') !== 'claude_code') {
      return { ended: false, result: { ok: false, reason: 'not_found' } };
    }
    /* The page reads Restarting from here, so the end never reads Ended. */
    mark(tab);
    let result: ResumeResult;
    try {
      result = await endForRelaunch(tab, scope) ? await relaunch(sessionId, {
        intent: 'resume', harness: 'claude_code', announce: false, seq: tab.launchSeq, hostedProjectId: tab.hostedProjectId, ...options,
      }) : { ok: false, reason: 'unavailable' };
    } catch (error) {
      endPlanRestart(tab);
      offerResume(tab);
      throw error;
    }
    if (!result.ok) {
      endPlanRestart(tab);
      offerResume(tab);
    }
    return { ended: true, result };
  }

  /* Takes the restart line off the tab a plan's restart ended and off the
     session's current tab, once the restart started nothing that takes the
     go. */
  function endPlanRestart(tab: HostedTab): void {
    endRestartMarks(tab);
    const current = tabs.get(tab.info.sessionId);
    if (current && current !== tab) endRestartMarks(current);
  }

  /* Whether a tab whose process ended for a relaunch that started none is
     still its agent's: no newer launch replaced it, the user didn't end the
     agent, and Cowork isn't quitting. */
  function leftWithNoProcess(tab: HostedTab): boolean {
    const { sessionId } = tab.info;
    return tabs.get(sessionId) === tab && tab.rowState === 'confirmed' && tab.exit !== null && !endedSessions.has(sessionId)
      && !stopping && !deps.quitting();
  }

  /* The result of a Start again, or of a Resume after MindsHub access
     ended. The stop before it told nobody, since a start follows it. With none, the tab's queued sends wait for the next Start or
     Resume, and no longer for what the ended process showed. */
  function orLeftToComeBack(tab: HostedTab, result: ResumeResult): ResumeResult {
    if (!result.ok && leftWithNoProcess(tab)) deps.agentEnded?.(tab.info.sessionId, comesBack(tab));
    return result;
  }

  /* Leaves a tab that endForRelaunch ended, and whose relaunch started no
     process, as one whose process exited alone: its page offers Resume, and
     its queued sends wait for it (agentEnded). The sidecar takes that Resume,
     since the ended launch left its exit receipt. Not for a tab a newer
     launch replaced, an agent the user ended, or a quit. */
  function offerResume(tab: HostedTab): void {
    const { sessionId } = tab.info;
    if (!leftWithNoProcess(tab)) return;
    tab.info = { ...tab.info, resumable: true };
    if (deps.currentScope() === tab.scope) deps.emit({ type: 'exit', sessionId, exitCode: tab.info.exitCode, resumable: true });
    deps.agentEnded?.(sessionId, true);
  }

  function currentTab(sessionId: string): HostedTab | undefined {
    const tab = tabs.get(sessionId);
    return tab?.rowState === 'confirmed' && tab.scope === deps.currentScope() ? tab : undefined;
  }

  async function agentStatus(sessionId: string, launchSeq?: number | null): Promise<HostedAgentStatus> {
    const scope = deps.currentScope();
    const missing = { hosted: null, starting: false, restarted: false };
    if (!scope) return missing;
    function local(): HostedAgentStatus | null {
      const tab = tabs.get(sessionId);
      const preparingScope = opening.get(sessionId);
      const queued = queuedRestores.get(sessionId);
      const restoring = queued?.scope === scope && queued.generation === deps.generation();
      if (!tab && !preparingScope && !restoring && closedRelaunchSeqs.get(sessionId)?.scope !== scope) return null;
      const starting = restoring || preparingScope === scope
        || (tab?.scope === scope && tab.rowState === 'pending' && !tab.launchEnded && !endedSessions.has(sessionId));
      const retained = currentTab(sessionId);
      return {
        hosted: retained?.info ?? null, starting, restarted: false,
        ...(retained && !retained.info.running && !retained.buffer.hasOutput && { hasOutput: false }),
      };
    }
    const known = local();
    if (known) return known;
    if (!launchSeq || !deps.settingsPredateStart) return missing;
    const generation = deps.generation();
    const home = deps.accountHome();
    if (!home || generation === null) return missing;
    const active = () => scope === deps.currentScope() && generation === deps.generation() && home === deps.accountHome();
    /* Only a hook or turn from this launch proves the CLI ran. A failed
       start can leave the session files and the previous conversation id. */
    try {
      const prior = await deps.settingsPredateStart(home, sessionId);
      if (!active()) return missing;
      const changed = local();
      if (changed || !prior) return changed ?? missing;
      const signal = await deps.client.resumeSignal(sessionId, 1_000);
      if (!active()) return missing;
      const restarted = signal?.launch_seq === launchSeq && (signal.hook_ready || signal.turn_seq > launchSeq);
      return local() ?? { ...missing, restarted };
    } catch {
      return active() ? local() ?? missing : missing;
    }
  }

  /* Runs one of Cowork's writes to a tab after the ones before it settle. */
  function writeInTurn(tab: HostedTab, write: () => Promise<TerminalWriteReceipt>): Promise<TerminalWriteReceipt> {
    const turn = tab.coworkWrites.then(write);
    tab.coworkWrites = turn.catch(() => undefined);
    return turn;
  }

  /* Clears the kept output of each exited tab `chosen` accepts, open or among
     the recent ones. */
  function forgetExited(chosen: (tab: HostedTab) => boolean): void {
    for (const tab of new Set([...tabs.values(), ...recent])) {
      if (tab.exit !== null && chosen(tab)) tab.buffer.clear();
    }
  }

  const launcher: FactoryLauncher = {
    /* A Codex tab's checkouts add the first launch's checks before the go
       (codexFirstRead()), so the window keeps Start off for a checkout
       Codex doesn't trust or whose config the launch refuses, and shows the
       warning for one with no trust entry, before the click. A config file
       that can't be read adds nothing here: the click's launch refuses it
       before the go. */
    async preflight(harness, checkouts = []) {
      const preflight = await deps.preflight(harness);
      if (harness !== 'codex_tab' || !preflight.launch || checkouts.length === 0 || !deps.codex) return preflight.checks;
      const read = await codexFirstRead(deps.codex, { ...preflight.launch.tabEnv.env, ...TERMINAL_ENV }, checkouts);
      return [...preflight.checks, ...read?.checks ?? []];
    },
    projectChecks: (context) => deps.projectChecks(context),
    async heldSetup(askId) {
      const scope = deps.currentScope();
      if (!scope) return null;
      const key = JSON.stringify([scope, askId]);
      // A view can remount before worktree setup finishes. Its read must
      // include the eventual failure of the start already in progress.
      await launching.get(key)?.result;
      return deps.currentScope() === scope ? heldSetups.get(key)?.refusal ?? heldBranches.get(key) ?? null : null;
    },
    runningStarts() {
      const scope = deps.currentScope();
      return [...launching].filter(([, start]) => start.scope === scope).map(([, start]) => start.askId);
    },
    launch: (askId, action, options = {}, confirmationCurrent = () => true) => launchOnce(askId, action, options, confirmationCurrent),
    async launchQueued(askId, options, queued) {
      const result = await launchOnce(askId, undefined, options, () => !queued.signal.aborted, queued);
      if (queued.go !== 'sent') return result;
      /* The go's answer was lost, so the launch's next step tells whether the
         sidecar holds it. A step that got no answer either leaves it open. */
      const refusal = result.ok ? null : result.refusal;
      if (refusal?.code === 'go_unanswered' || refusal?.code === 'branch_refused') return result;
      if (refusal?.code === 'go_refused' && (refusal.go === 'go_not_found' || refusal.go === 'go_changed')) {
        queued.go = 'before';
        return { ok: false, refusal: { code: 'go_unanswered' } };
      }
      queued.go = 'recorded';
      return result;
    },
    async checkBranch(target) {
      const scope = deps.currentScope();
      if (!scope) return { ok: false, error: 'unavailable' };
      const answer = await deps.branch.check(target, () => deps.currentScope() === scope && !stopping && !deps.quitting());
      return deps.currentScope() === scope ? answer : { ok: false, error: 'unavailable' };
    },
    async previewWorktree(opening) {
      const scope = deps.currentScope();
      const generation = deps.generation();
      if (!scope || !generation) return WORKTREE_UNREACHABLE;
      const preview = await deps.client.previewWorktree(opening);
      return scope === deps.currentScope() && generation === deps.generation() ? preview : WORKTREE_UNREACHABLE;
    },
    async releaseStoppedWriter(holder, release) {
      const tab = currentTab(holder.session_id);
      if (!tab?.host || tab.launchSeq !== holder.launch_seq
        || tab.info.workItemId !== holder.work_item_id || (tab.info.harness ?? 'claude_code') !== holder.harness
        || !writesCode(tab.info.flowAgent) || deps.quitting()) return true;
      // An Enter in this launch supersedes this specific stop even if the sidecar has missed its hook.
      if (tab.lastEnterAt !== undefined && tab.lastEnterAt >= Date.parse(holder.stopped_since)) return true;
      if (transferring.has(holder.session_id)) return false;
      const host = tab.host;
      try {
        return await withHolderStopped(holder.session_id, holder.stopped_since, async () => {
          const stopped = await deps.writerGroupStopped(tab.row.pid);
          if (stopped === null || currentTab(holder.session_id) !== tab || tab.host !== host || deps.quitting()) return true;
          if (!tab.frozen || !stopped) return false;
          return release();
        });
      } catch (error) {
        // Enter supersedes this Stop. An inconclusive freeze or authority read needs a fresh grant.
        return error instanceof WorktreeBusy || (error instanceof LaunchStepFailed &&
          process.platform !== 'darwin' && process.platform !== 'linux');
      }
    },
    async endStopped({ session_id: sessionId, launch_seq: launchSeq }) {
      const scope = deps.currentScope();
      const tab = currentTab(sessionId);
      if (!scope || stopping || deps.quitting()) return 'later';
      if (!tab?.host || tab.exit || tab.launchSeq !== launchSeq) {
        /* An exit under way, as after a Restart, still counts as running. */
        await stopsBySession.get(sessionId);
        return 'gone';
      }
      /* An Enter may start a turn the sidecar hasn't heard of, whether it came
         before the stop or after it. */
      const maySubmit = () => deps.redirects.submitHeld(sessionId)
        || (tab.lastEnterAt !== undefined && now() - tab.lastEnterAt < ENTER_SETTLE_MS);
      if (maySubmit()) return 'later';
      const signal = await deps.client.resumeSignal(sessionId);
      if (signal?.launch_seq !== launchSeq || signal.state !== 'stopped') return 'later';
      const terminal = launcher.typingTerminal(sessionId);
      const ownTexts = [...RESUME_INPUTS, WRAP_UP_TEXT, tab.startLine, tab.fixedLine].filter(text => text !== undefined);
      const hold = terminal && await terminalHold(terminal, ownTexts);
      if (hold) return hold === 'unsent_text' ? 'kept' : 'later';
      /* No await between these checks and the end, so nothing the user does
         in between is cut. */
      if (currentTab(sessionId) !== tab || !tab.host || tab.exit || maySubmit() || relaunches.has(sessionId) || preparing.has(sessionId)
        || stopping || deps.quitting() || deps.currentScope() !== scope) return 'later';
      markPlanRestart(tab, null);
      await ended(tab, null, 'relaunch');
      offerResume(tab);
      return 'ended';
    },
    typesFixedLine(sessionId, text) {
      const tab = currentTab(sessionId);
      if (tab?.host) tab.fixedLine = text;
    },
    async worktreeAuthority(sessionId) {
      const scope = deps.currentScope();
      const generation = deps.generation();
      if (!scope || !generation) return WORKTREE_UNREACHABLE;
      const state = await deps.client.worktreeAuthority(sessionId);
      if (scope !== deps.currentScope() || generation !== deps.generation()) return WORKTREE_UNREACHABLE;
      return state.kind === 'ok' && currentTab(sessionId)?.frozen ? { kind: 'ok', value: { ...state.value, authorized: false } } : state;
    },
    async reacquireWorktree(sessionId, expectedHolder) {
      const scope = deps.currentScope();
      const generation = deps.generation();
      const active = () => scope !== null && generation !== null && deps.currentScope() === scope && deps.generation() === generation && !deps.quitting();
      if (!active() || transferring.has(sessionId)) return WORKTREE_UNREACHABLE;
      const state = await deps.client.worktreeAuthority(sessionId);
      if (!active()) return WORKTREE_UNREACHABLE;
      if (state.kind !== 'ok') return state;
      if (state.value.holder_busy || state.value.holder_session_id !== expectedHolder) return HOLDER_BUSY;
      const resume = async (): Promise<WorktreeCall<true>> => {
        const call = await deps.client.reacquireWorktree(sessionId, expectedHolder);
        if (call.kind !== 'ok') return call;
        await deps.sideload.reclaim(sessionId);
        if (!active()) return WORKTREE_UNREACHABLE;
        const tab = currentTab(sessionId);
        if (tab?.frozen && tab.host) {
          if (!await deps.signalWriter(tab.row.pid, 'SIGCONT')) return WORKTREE_UNREACHABLE;
          tab.frozen = false;
        }
        return call;
      };
      try { return await withHolderStopped(expectedHolder === sessionId ? null : expectedHolder, state.value.holder_state_since, resume); }
      catch (error) { return error instanceof WorktreeBusy ? HOLDER_BUSY : WORKTREE_UNREACHABLE; }
    },
    agentStatus,
    agents() { return [...tabs.values()].filter((tab) => tab.rowState === 'confirmed' && tab.scope === deps.currentScope()).map((tab) => tab.info); },
    endedForGood(sessionId) {
      const tab = currentTab(sessionId);
      return tab !== undefined && !tab.info.running && !comesBack(tab);
    },
    comesBack(sessionId) {
      const tab = currentTab(sessionId);
      if (!tab) return false;
      return tab.info.resumable === true || (tab.info.trustStep === true && tab.info.running) || (leftWithNoProcess(tab) && comesBack(tab));
    },
    runsTrustStep(sessionId) {
      const tab = currentTab(sessionId);
      return tab?.info.trustStep === true && tab.info.running;
    },
    page(sessionId, after) { return currentTab(sessionId)?.buffer.page(after) ?? null; },
    forgetExitedTerminals(sessionId) {
      const scope = deps.currentScope();
      forgetExited((tab) => tab.scope === scope && tab.info.sessionId === sessionId);
    },
    forgetAllExitedTerminals(inScope) {
      forgetExited((tab) => inScope(tab.scope));
    },
    end(sessionId, askIds, close) {
      const scope = deps.currentScope();
      const ending = endAgent(sessionId, askIds, scope, close);
      endsUnderway.set(ending, { scope, sessionId });
      return ending.finally(() => { endsUnderway.delete(ending); });
    },
    async setVisible(sessionId, visible) {
      const tab = currentTab(sessionId);
      if (!tab || tab.visible === visible) return;
      tab.visible = visible;
      await persist(tab);
    },
    claudeHook(sessionId, hook) {
      const agent = hook.agentId === null ? tabs.get(sessionId) : undefined;
      if (agent) sawMode(agent, hook.permissionMode);
      /* Only the main thread's prompt is one Cowork typed. */
      if (hook.event !== 'UserPromptSubmit' || hook.promptHead === null || hook.agentId !== null) return;
      const tab = tabs.get(sessionId);
      if (!tab?.host || tab.restores.size === 0) return;
      tab.host.updateRestoreWatch({ kind: 'hook', startedAt: hook.startedAt, head: hook.promptHead });
    },
    resumeProcess(sessionId) {
      const tab = currentTab(sessionId);
      if (!tab) return null;
      const resumeSeq = tab.exit ? newestSeq(sessionId, tab.launchSeq) : tab.launchSeq;
      return { info: tab.info, relaunched: tab.askId === null, resumeSeq };
    },
    stopTerminal(sessionId) {
      const tab = currentTab(sessionId);
      const host = tab?.host;
      if (!tab || !host) return null;
      /* A frozen writer takes no key; one whose keys wait for its folder's
         authority takes Cowork's stop key as it takes the user's own Esc or
         Ctrl+C (INTERRUPT_KEYS): the key drops the waiting keys and goes. */
      const current = () => currentTab(sessionId) === tab && tab.host === host && !tab.frozen;
      const harness = tab.info.harness ?? 'claude_code';
      return {
        harness,
        /* Types through this tab's typing terminal, as a tray send does. */
        typePrompt(text, prompt) {
          const typing = current() ? launcher.typingTerminal(sessionId) : null;
          return typing ? typeStopPrompt(typing, harness, text, TYPING_CLOCK, prompt) : Promise.resolve(STOP_PROMPT_NOT_TYPED);
        },
        writeKey(key) {
          if (!current()) return false;
          tab.pendingInput = undefined;
          const data = key === 'escape' ? '\x1b' : '\x03';
          /* The counter takes the key now, so a send's typing stops before its
             next write, and the screen read waits for the key's own turn. */
          let readKeyScreen: (screen: Promise<ScreenSnapshot | null>) => void = () => undefined;
          const keyScreen = new Promise<ScreenSnapshot | null>((resolve) => {
            let asked = false;
            readKeyScreen = (screen) => {
              if (asked) return;
              asked = true;
              screen.then(resolve, () => resolve(null));
            };
          });
          void deps.redirects.input(sessionId, data, { typedByCowork: true, asKey: true, keyScreen });
          const written = writeInTurn(tab, async () => {
            if (!current()) return false;
            tab.pendingInput = undefined;
            readKeyScreen(host.readScreen().then(screenOf));
            return host.writeWithReceipt(data);
          });
          /* A key never written has no screen. */
          const noScreen = () => readKeyScreen(Promise.resolve(null));
          written.then(noScreen, noScreen);
          return written;
        },
      };
    },
    typingTerminal(sessionId, confirmationCurrent = () => true) {
      const tab = tabs.get(sessionId);
      const host = tab?.host;
      /* A Codex trust step runs a setup Codex with no task, which only asks
         the user to trust Cowork's hooks: nothing Cowork types belongs there. */
      if (!tab || !host || tab.info.trustStep === true) return null;
      const running = () => confirmationCurrent() && tabs.get(sessionId) === tab && tab.host === host && !tab.exit
        && tab.rowState !== 'superseded' && tab.scope === deps.currentScope();
      if (!running()) return null;
      /* factory-m0 paused the writer: its tab is frozen, or its folder moves
         to another agent's Start. */
      const frozen = () => Boolean(tab.frozen) || transferring.has(sessionId);
      /* Cowork writes nothing while paused, or while keys the user typed wait
         for the folder's authority and must reach the pty first. */
      const paused = () => frozen() || tab.pendingInput !== undefined;
      /* The restore watch the next write this terminal writes arms. */
      let nextArm: RestoreArm | undefined;
      return {
        harness: tab.info.harness ?? 'claude_code',
        running,
        async inputHold() {
          const held = (): InputHold | null => (frozen() ? 'writer_paused' : tab.pendingInput !== undefined ? 'keys_waiting' : null);
          if (held()) return held();
          if (!writesCode(tab.info.flowAgent)) return null;
          const generation = deps.generation();
          if (!generation) return 'writer_paused';
          let state: WorktreeCall<WorktreeAuthority> = WORKTREE_UNREACHABLE;
          try { state = await deps.client.worktreeAuthority(sessionId); } catch { /* Holds below. */ }
          if (state.kind !== 'ok' || !state.value.authorized || generation !== deps.generation()) return 'writer_paused';
          return held();
        },
        watchRestore(arm, onReport) {
          tab.restores.delete(arm.id);
          tab.restores.set(arm.id, onReport);
          while (tab.restores.size > RESTORE_WATCHES_MAX) tab.restores.delete(tab.restores.keys().next().value!);
          nextArm = arm;
          return () => {
            if (nextArm === arm) nextArm = undefined;
            if (tab.restores.get(arm.id) !== onReport) return;
            tab.restores.delete(arm.id);
            host.updateRestoreWatch({ kind: 'unwatch', id: arm.id });
          };
        },
        planGoCommand: () => tab.planGo ?? null,
        planGoTyped() { delete tab.planGo; },
        readFolders: () => tab.readFolders,
        promptInput: (context) => deps.redirects.promptInput(sessionId, { ...context, permissionMode: tab.info.permissionMode }),
        keyAgeMs: () => deps.redirects.keyAgeMs(sessionId),
        watchTakeBack: (onKey) => deps.redirects.watchTakeBack(sessionId, onKey),
        submitHeld: () => deps.redirects.submitHeld(sessionId),
        editorMode: () => (tab.editorModeRequest ? deps.readEditorMode(tab.editorModeRequest) : Promise.resolve('unknown')),
        screen: () => (running() ? host.readScreen() : Promise.resolve(HOST_GONE)),
        stoppedSince: (mark) => deps.redirects.stopKeysSince(sessionId, mark),
        userKeysSince: (mark) => deps.redirects.userKeysSince(sessionId, mark),
        coworkWordsPressedOut: () => deps.redirects.coworkWordsPressedOut(sessionId),
        inputMark: () => deps.redirects.inputMark(),
        typedSince: (mark) => deps.redirects.keysSince(sessionId, mark),
        toolPending: () => deps.redirects.toolPending(sessionId),
        pendingTools: () => deps.redirects.pendingTools(sessionId),
        hooksSeen: () => deps.redirects.hooksSeen(sessionId),
        write(data) {
          if (!running() || paused()) return Promise.resolve(false);
          const enter = data.includes('\r');
          /* The relay holds a PreToolUse for this Enter's receipt for at most
             ENTER_RECEIPT_WAIT_MS from its tap, so the host refuses the Enter
             ENTER_WRITE_WINDOW_MS after it registers here, even when it waits
             behind an earlier write. */
          const enterBy = enter ? now() + ENTER_WRITE_WINDOW_MS : undefined;
          const written = writeInTurn(tab, async () => {
            if (!running() || paused()) return false;
            const arm = nextArm;
            nextArm = undefined;
            /* No await between the two, so the counter reads Cowork's data
               in the pty's order among the user's keys. */
            void deps.redirects.input(sessionId, data, { typedByCowork: true });
            const receipt = await host.writeWithReceipt(data, arm, enterBy);
            /* An Enter that may have gone in starts a turn the sidecar may
               not have heard of yet, as the user's own does. */
            if (enter && receipt !== false) tab.lastEnterAt = now();
            if (receipt === false || receipt === 'unknown') {
              if (enter) deps.redirects.coworkEnterRefused(sessionId);
            }
            return receipt;
          });
          /* The Enter is on its way from its write's start, in the same step
             as typing's last check of toolPending, so a PreToolUse the relay
             taps from here on answers once this receipt came (redirects.ts). */
          if (enter) deps.redirects.coworkEnterSent(sessionId, written);
          return written;
        },
      };
    },
    write(sessionId, data, launchSeq) {
      const tab = currentTab(sessionId);
      if (!tab?.host || tab.frozen || (launchSeq !== undefined && tab.launchSeq !== launchSeq)) return;
      if (!writesCode(tab.info.flowAgent)) return sendTerminalInput(tab, data);
      if (INTERRUPT_KEYS.has(data)) {
        tab.pendingInput = undefined;
        return sendTerminalInput(tab, data);
      }
      if (tab.pendingInput) {
        if (tab.pendingInput.length < HELD_INPUT_LIMIT) tab.pendingInput.push(data);
        return;
      }
      tab.pendingInput = [data];
      void flushWriterInput(tab, tab.pendingInput);
    },
    resize(sessionId, cols, rows) {
      const tab = currentTab(sessionId);
      if (!tab?.host || !Number.isSafeInteger(cols) || !Number.isSafeInteger(rows) || cols < 1 || rows < 1) return;
      tab.host.resize(Math.min(cols, 1000), Math.min(rows, 1000));
      deps.redirects.resize(sessionId, Math.min(cols, 1000));
    },
    /* Claude Code tabs only: the agent-list poll runs `claude agents`, and a
       Codex tab's environment holds its tokens. Each process reads its own
       tab's screen while that tab's host still runs it. */
    claudeProcesses() {
      return [...tabs.values()].flatMap((tab): ClaudeProcess[] => {
        const host = tab.host;
        if ((tab.info.harness ?? 'claude_code') !== 'claude_code' || host === null || tab.exit !== null
          || tab.rowState !== 'confirmed' || tab.scope !== deps.currentScope()) return [];
        const running = () => tabs.get(tab.info.sessionId) === tab && tab.host === host && tab.exit === null;
        return [{
          sessionId: tab.info.sessionId, launchSeq: tab.launchSeq, pid: tab.row.pid, spawnedAt: tab.spawnedAt,
          claudePath: tab.cliPath, env: tab.env,
          readScreen: () => (running() ? host.readScreen() : Promise.resolve(HOST_GONE)),
        }];
      });
    },
    cliRunning() {
      return [...tabs.values()].some(tab => tab.host !== null && tab.exit === null);
    },
    async revokeInferenceAccess() {
      inferenceEpoch++;
      await Promise.allSettled([...registrations.values()].map(retireInference));
    },
    mindsHubNotices() {
      const current = deps.currentScope();
      return [...mindsHubNotices.values()].filter(n => n.scope === current).map(({ sessionId, reason, launchSeq, launchMode }) => ({ sessionId, reason, launchSeq, launchMode }));
    },
    async resumeMindsHub(sessionId, mode) {
      const scope = deps.currentScope();
      if (!scope) return { ok: false, reason: 'unavailable' };
      const tab = currentTab(sessionId);
      const notice = mindsHubNotices.get(sessionId);
      const currentNotice = notice?.scope === scope ? notice : undefined;
      const seq = currentNotice?.launchSeq ?? (tab?.info.mindsHubAccessEnded ? tab.launchSeq : undefined);
      if (!seq) return { ok: false, reason: 'not_resumable' };
      if (tab?.info.mindsHubAccessEnded && !await endForRelaunch(tab, scope)) return { ok: false, reason: 'unavailable' };
      const result = await relaunch(sessionId, {
        intent: currentNotice?.intent ?? 'resume', harness: 'claude_code', announce: true, seq, launchMode: mode,
        hostedProjectId: currentNotice?.hostedProjectId ?? tab?.hostedProjectId,
      });
      return tab ? orLeftToComeBack(tab, result) : result;
    },
    restartAgent(sessionId, launchSeq, picks) {
      const planRestart = { effort: picks.effort, ultracode: picks.ultracode };
      return startAgain(sessionId, launchSeq, (tab) => { markPlanRestart(tab, planRestart); }, { planRestart });
    },
    restartForPicks(sessionId, launchSeq) {
      return startAgain(sessionId, launchSeq, (tab) => { showInfo(tab, { ...tab.info, picksRestart: true }); }, { forPicks: true });
    },
    planGoTyped(sessionId, launchSeq) {
      const tab = currentTab(sessionId);
      if (tab?.launchSeq === launchSeq) markPlanRestart(tab, null);
    },
    planGoUntyped(sessionId, launchSeq, text) {
      const tab = currentTab(sessionId);
      if (!tab || tab.launchSeq !== launchSeq || !tab.host || tab.exit) return;
      tab.info = { ...tab.info, untypedPlanGo: text, planRestart: null };
      deps.emit({ type: 'relaunched', sessionId });
    },
    async reregisterTokens(beforeCredentialHandoff = false) {
      awaitingCredentialHandoff = beforeCredentialHandoff;
      for (const r of registrations.values()) r.generation = null;
      await reconcile();
    },
    async reregisterInference() {
      awaitingCredentialHandoff = false;
      const hosted = [...registrations.values()].filter(r => r.inference);
      await Promise.allSettled(hosted.map(r => r.sending));
      for (const r of hosted) r.generation = null;
      await reconcile();
    },
    holdsSession: holds,
    queueRestore,
    liveTab,
    relaunch,
    heldConversation(sessionId) {
      const tab = tabs.get(sessionId);
      if (!tab || tab.scope !== deps.currentScope() || tab.exit === null) return null;
      return { launchSeq: tab.launchSeq, claudeConfigDir: tab.row.claude_config_dir ?? null, codexHome: tab.row.codex_home ?? null };
    },
    async startAgain(sessionId, row) {
      const scope = deps.currentScope();
      if (!scope || stopping || deps.quitting()) return { ok: false, reason: 'unavailable' };
      const tab = currentTab(sessionId);
      if (!tab) {
        /* No tab of this run holds the agent, as after a restart that left
           its trust step stopped: its Start or Resume names the launch the
           row read, with the intent the row needs. The sidecar refuses
           `start_again` on a launch that owes no start line. While Codex
           doesn't trust Cowork's hooks, either intent opens the trust step
           again, as a relaunch does. */
        if (row === undefined) return { ok: false, reason: 'not_found' };
        return relaunch(sessionId, { intent: row.intent, harness: 'codex_tab', announce: true, seq: row.launchSeq });
      }
      if ((tab.info.harness ?? 'claude_code') === 'claude_code') return startClaudeAgain(scope, tab);
      if (tab.info.trustStep !== true || tab.info.harness !== 'codex_tab') return { ok: false, reason: 'not_found' };
      if (relaunches.has(sessionId) || preparing.has(sessionId)) return { ok: false, reason: 'running' };
      if (tab.host && tab.exit === null) {
        /* A trust step whose Codex runs stays open until Codex trusts
           Cowork's hooks, so the user can trust them there. A relaunch asks
           again before it starts anything. */
        const accountHome = deps.accountHome();
        const hooks = accountHome === null ? 'unread'
          : await deps.codex?.hookTrust({ codexPath: tab.cliPath, env: tab.env, accountHome }) ?? 'unread';
        if (hooks !== 'trusted') return { ok: false, reason: START_AGAIN_REFUSALS[hooks] };
        if (stopping || deps.quitting() || deps.currentScope() !== scope) return { ok: false, reason: 'unavailable' };
        if (currentTab(sessionId) !== tab || relaunches.has(sessionId) || preparing.has(sessionId)) return { ok: false, reason: 'running' };
        /* Stopped as a quit stops it: the receipt says quitting, and the
           worktrees stay for the start that follows. */
        if (tab.host && tab.exit === null) await ended(tab, null, 'kept');
      }
      return orLeftToComeBack(tab, await relaunch(sessionId, {
        intent: tab.afterTrust ?? 'start_again', harness: 'codex_tab', announce: true, seq: tab.launchSeq,
      }));
    },
    /* relaunch() holds the guards: a quit, a stop or another store answers
       unavailable, and a tab that runs or a start under way answers running.
       A relaunch that failed after the sidecar answered closed a newer
       launch than this run's tab ran (newestSeq), which the agent row then
       names, so the tab and the window agree when both lead to that one. */
    async resumeStopped(sessionId, launch) {
      const tab = currentTab(sessionId);
      if (tab && ((tab.info.harness ?? 'claude_code') !== launch.harness
        || newestSeq(sessionId, tab.launchSeq) !== newestSeq(sessionId, launch.launchSeq))) {
        return { ok: false, reason: 'not_found' };
      }
      return relaunch(sessionId, { intent: 'resume', harness: launch.harness, announce: true, seq: launch.launchSeq,
        hostedProjectId: launch.hostedProjectId });
    },
    extraFoldersUnavailable() {
      const scope = deps.currentScope();
      return [...restoreStopNotices.values()].filter((kept) => kept.scope === scope).map((kept) => kept.notice);
    },
    dismissExtraFolderUnavailable(sessionId) {
      if (restoreStopNotices.get(sessionId)?.scope === deps.currentScope()) restoreStopNotices.delete(sessionId);
    },
    async stopAll(options = {}) {
      const keepRows = options.keepRows === true;
      stopEpoch += 1;
      stopping = true;
      keepingRows = keepRows;
      heldBranches.clear();
      for (const [sessionId, { scope }] of queuedRestores) {
        queuedRestores.delete(sessionId);
        statusChanged(scope, sessionId);
      }
      for (const [sessionId, scope] of opening) cancelOpening(scope, sessionId);
      for (const abort of preparing.values()) abort.abort();
      const closed = [...tabs.values()].map((tab) => ended(tab, null, keepRows ? 'kept' : 'asked'));
      await Promise.allSettled([
        ...closed, ...stopsUnderway, ...endsUnderway.keys(), ...[...launching.values()].map((start) => start.result), ...relaunches.values(),
        ...[...heldSetups.values()].map((held) => held.cancel()),
      ]);
      await reconcile();
      if (deps.quitting() || keepRows) checkpoint();
      stopping = false;
      keepingRows = false;
    },
    stopCount: () => stopEpoch,
  };
  return launcher;
}
