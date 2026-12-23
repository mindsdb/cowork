/* The permission line's both-ways cells for "Claude · your sign-in" and
   "Codex · your sign-in": each cell's files laid out on disk, and the launch
   a Claude Code cell gets through the real launcher and the real settings
   reader. Each cell also says what the harness itself does with its files,
   from the harness's own rules, so the table checks a warning against the
   harness and never against Cowork's reader.

   This module imports only what b01853b9 had, apart from types, which no
   run loads, so the table in src/main/factory/permission-reading.test.ts
   runs it at the head, and the same module ran once in an export of
   b01853b9 to capture the base column (captureBase below). What only one of
   the two commits has is looked up at run time: settingsStopStart, which
   b01853b9 lacks (startOffFor below), and readingSkipsAsks, which the head
   lacks (skipsAsksFor below). */
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { START_HARNESSES, type GoCheckAnswer, type PermissionModeFlag } from '../../src/shared/factory-contract';
import type { LaunchResult } from '../../src/shared/factory-launch';
import type { PermissionReading } from '../../src/shared/factory-permission';
import { parseGoCheckAnswer, type LaunchClient } from '../../src/main/factory/launch-client';
import type { ScreenRead } from '../../src/main/factory/claude-screen';
import {
  createFactoryLauncher, type FactoryLauncherDeps, type PtyHost, type PtyHostMessage, type PtyStartRequest,
} from '../../src/main/factory/launcher';
import { claudeConfigLocations, readClaudePermissionKeys } from '../../src/main/factory/permission-keys';
import { readPermissionReading, type PermissionReadingSources } from '../../src/main/factory/permission-reading';
import { factoryLaunchBridge } from '../../src/main/factory/preload-bridge';
import type { TerminalWriteReceipt } from '../../src/main/factory/terminal-typing';

export const CLAUDE_AGENTS = ['start_work', 'build'] as const;
export const CODEX_AGENTS = ['answer', 'build'] as const;
export type ClaudeAgent = (typeof CLAUDE_AGENTS)[number];

/* The Claude Code version the preflight reads, unless a cell sets one. */
export const CLAUDE_CODE_VERSION = '2.1.337';
/* The ref an ask names when the agent's worktree is made at a base branch. */
export const BASE_REF = 'main';

/* Where the agent works, as the ask names it: a folder as it is now, a
   checkout and the base ref its worktree will be made at, or no folder, so
   the window reads the user's files alone while the launcher still starts
   the agent in a worktree. */
export type CellFolder = 'as_is' | 'base_ref' | 'none';

export interface ClaudeCell {
  readonly name: string;
  /* ~/.claude/settings.json, and whether dotfiles link it, or the whole
     ~/.claude folder, into place. */
  readonly user?: string;
  readonly userLinked?: boolean;
  readonly configLinked?: boolean;
  /* ~/.claude/settings.json is there with no read permission for its owner
     (mode 000), or is a link to a file that isn't there. */
  readonly userFile?: 'unreadable' | 'dangling_link';
  /* .claude/settings.json in the folder the agent starts in. For a base-ref
     cell, the base branch's committed file, which the worktree holds. */
  readonly project?: string;
  /* A base-ref cell's checkout's own .claude/settings.json, uncommitted. */
  readonly checkout?: string;
  /* .claude/settings.local.json at the repository root. */
  readonly local?: string;
  /* .mcp.json in the folder the agent starts in. */
  readonly mcpJson?: string;
  /* managed-settings.json in the managed settings folder. */
  readonly managed?: string;
  readonly folder: CellFolder;
  /* The base ref a base-ref cell's ask names, where it isn't BASE_REF. */
  readonly baseRef?: string;
  readonly version?: string;
  /* The mode Claude Code starts in on these files with no --permission-mode
     flag, by its own rules; null for its built-in mode (auto from 2.1.283). */
  readonly claudeCode: PermissionModeFlag | null;
  /* Claude Code rejects one of the files (not JSON, or its schema refuses
     it): it skips that file and stops at its Settings Error dialog. */
  readonly rejectsFile?: boolean;
  /* The launcher refuses a file that Claude Code itself still starts on. */
  readonly launcherRefuses?: boolean;
  /* The card keeps Start off before the go: the reading names one of the
     user's own settings files as unusable, which the launch would refuse. */
  readonly stopsStart?: boolean;
}

/* Whether Codex, started on a config.toml, runs with no asks: 'asks' also
   covers a file Codex won't start on, and 'unverified' a setting whose
   behavior nobody has checked against Codex yet. */
export type CodexAsks = 'skips_asks' | 'asks' | 'unverified';

export interface CodexCell {
  readonly name: string;
  /* ~/.codex/config.toml. */
  readonly config?: string;
  readonly codex: CodexAsks;
  /* Why the head's launch refuses the file before Codex starts, or missing
     where it launches. */
  readonly launchRefuses?: 'codex_config_retired_setting' | 'codex_config_invalid_setting' | 'config_unreadable';
}

const settings = (defaultMode: unknown): string => JSON.stringify({ permissions: { defaultMode } });
const READ_ONLY_RULES = JSON.stringify({ permissions: { allow: ['Read'] } });
const NOT_JSON = '{"permissions": ';

export const CLAUDE_CELLS: readonly ClaudeCell[] = [
  ...(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'] as const)
    .map((mode): ClaudeCell => ({ name: mode, user: settings(mode), folder: 'as_is', claudeCode: mode })),
  { name: 'no default', folder: 'as_is', claudeCode: null },
  { name: 'a user settings.json that is not JSON', user: NOT_JSON, folder: 'as_is', claudeCode: null, rejectsFile: true, stopsStart: true },
  { name: 'a project settings.json that is not JSON', project: NOT_JSON, folder: 'as_is', claudeCode: null, rejectsFile: true, stopsStart: true },
  { name: 'a local settings file that is not JSON', local: NOT_JSON, folder: 'as_is', claudeCode: null, rejectsFile: true, stopsStart: true },
  // Claude Code 2.1.337 reads a settings file it can't open as a fatal
  // "could not be read" error, as it reads one that isn't JSON.
  {
    name: 'a user settings.json its owner can\'t read', user: settings('dontAsk'), userFile: 'unreadable', folder: 'as_is', claudeCode: null,
    rejectsFile: true, stopsStart: true,
  },
  // A link to no file reads as no file, to Claude Code and to the reading.
  { name: 'a user settings.json that links to no file', userFile: 'dangling_link', folder: 'as_is', claudeCode: null },
  // The window reads no folder's files for an ask that names none, so the
  // worktree's file meets only the launcher's own check.
  {
    name: 'an ask that names no folder, with a project settings.json that is not JSON', project: NOT_JSON,
    folder: 'none', claudeCode: null, rejectsFile: true,
  },
  // A .mcp.json is no settings file, so Claude Code's mode doesn't hang on
  // it. The launcher refuses it, as it can't tell which servers need
  // ask-first rules, and the reading opens no .mcp.json.
  { name: 'a worktree .mcp.json that is not JSON', mcpJson: NOT_JSON, folder: 'as_is', claudeCode: null, launcherRefuses: true },
  // The reading names only the user's own files, so a managed file meets
  // only the launcher's own check.
  { name: 'a managed settings file that is not JSON', managed: NOT_JSON, folder: 'as_is', claudeCode: null, rejectsFile: true },
  // The reading reads the user's files, and the shared file Git can't read
  // stops nothing: the worktree's own copy is fine, so the launch goes.
  {
    name: 'a shared settings file Git can\'t read at the base ref', project: READ_ONLY_RULES, folder: 'base_ref', baseRef: 'no-such-branch',
    claudeCode: null,
  },
  { name: 'a lone project auto', project: settings('auto'), folder: 'as_is', claudeCode: null },
  // From 2.1.257 Claude Code refuses a repository's bypassPermissions and,
  // with no other defaultMode, starts in Manual mode.
  { name: 'a lone project bypassPermissions', project: settings('bypassPermissions'), folder: 'as_is', claudeCode: 'default' },
  {
    name: 'a project bypassPermissions on Claude Code 2.1.250', project: settings('bypassPermissions'), user: settings('plan'),
    folder: 'as_is', version: '2.1.250', claudeCode: 'bypassPermissions',
  },
  { name: 'a user bypassPermissions with a byte-order mark', user: `\uFEFF${settings('bypassPermissions')}`, folder: 'as_is', claudeCode: 'bypassPermissions' },
  {
    name: 'a rejected project mode over a user bypassPermissions', project: settings('Plan'), user: settings('bypassPermissions'),
    folder: 'as_is', claudeCode: 'bypassPermissions', rejectsFile: true, stopsStart: true,
  },
  {
    name: 'a rejected project mode over a user dontAsk', project: settings('Plan'), user: settings('dontAsk'),
    folder: 'as_is', claudeCode: 'dontAsk', rejectsFile: true, stopsStart: true,
  },
  // The sidecar names the folder on an engine proposal's ask too, so a card
  // switched to Claude Code reads it.
  { name: 'an engine proposal switched to Claude Code, with a user dontAsk', user: settings('dontAsk'), folder: 'base_ref', claudeCode: 'dontAsk' },
  { name: 'a user dontAsk that dotfiles link into place', user: settings('dontAsk'), userLinked: true, folder: 'as_is', claudeCode: 'dontAsk' },
  {
    name: 'a user dontAsk in a ~/.claude that dotfiles link into place', user: settings('dontAsk'), configLinked: true,
    folder: 'as_is', claudeCode: 'dontAsk',
  },
  {
    name: 'a checkout without, and a base branch with, dontAsk', project: settings('dontAsk'), checkout: READ_ONLY_RULES,
    folder: 'base_ref', claudeCode: 'dontAsk',
  },
  {
    name: 'a checkout with, and a base branch without, dontAsk', project: READ_ONLY_RULES, checkout: settings('dontAsk'),
    folder: 'base_ref', claudeCode: null,
  },
  { name: 'an empty local settings file', local: '', folder: 'as_is', claudeCode: null },
  { name: 'the manual alias', user: settings('manual'), folder: 'as_is', claudeCode: 'default' },
];

export const CODEX_CELLS: readonly CodexCell[] = [
  { name: 'no config.toml', codex: 'asks' },
  { name: 'on-request', config: 'approval_policy = "on-request"\n', codex: 'asks' },
  { name: 'on-request with workspace-write', config: 'approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n', codex: 'asks' },
  { name: 'untrusted', config: 'approval_policy = "untrusted"\n', codex: 'asks', launchRefuses: 'codex_config_retired_setting' },
  { name: 'never', config: 'approval_policy = "never"\n', codex: 'skips_asks' },
  { name: 'danger-full-access', config: 'sandbox_mode = "danger-full-access"\n', codex: 'skips_asks' },
  { name: 'never with danger-full-access', config: 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n', codex: 'skips_asks' },
  { name: 'default_permissions = ":workspace"', config: 'approval_policy = "on-request"\ndefault_permissions = ":workspace"\n', codex: 'asks' },
  { name: 'never with a custom profile', config: 'approval_policy = "never"\ndefault_permissions = "wide"\n', codex: 'skips_asks', launchRefuses: 'codex_config_invalid_setting' },
  { name: 'untrusted with danger-full-access', config: 'approval_policy = "untrusted"\nsandbox_mode = "danger-full-access"\n', codex: 'unverified',
    launchRefuses: 'codex_config_retired_setting' },
  { name: 'a granular approval table', config: '[approval_policy.granular]\nsandbox_approval = false\n', codex: 'unverified', launchRefuses: 'codex_config_invalid_setting' },
  { name: 'an unparseable config.toml', config: 'approval_policy = \n', codex: 'asks', launchRefuses: 'config_unreadable' },
];

/* Whether Claude Code, started on a cell's files, sends the Inbox no asks. */
export function claudeSkipsAsks(cell: ClaudeCell): boolean {
  return cell.claudeCode === 'bypassPermissions' || cell.claudeCode === 'dontAsk';
}

/* A cell's folders on disk. The ask names `folder`; the agent starts in
   `worktree`, which holds what prepare would put there. */
export interface CellLayout {
  readonly root: string;
  readonly home: string;
  readonly repo: string;
  readonly worktree: string;
  readonly managed: string;
  /* null for an ask that names no folder. */
  readonly folder: { readonly path: string | null; readonly baseRef: string | null };
  readonly env: Readonly<Record<string, string>>;
  /* The repository root of a folder that isn't one, as mainCheckoutRoot()
     in launch-wiring.ts answers it. */
  mainCheckoutRoot(folder: string): Promise<string | null>;
}

const GIT_ENV = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};

const run = promisify(execFile);

function git(folder: string, ...args: string[]): Promise<{ stdout: string }> {
  return run('git', ['-C', folder, ...args], { env: GIT_ENV, encoding: 'utf8' });
}

/* A file at `ref` in a repository, as `git cat-file blob <ref>:<path>`
   reads it, the read the ask's base_ref names. As readGitBlob() in
   launch-wiring.ts fails, a ref that names no commit fails with no errno,
   and a commit with no such file fails with ENOENT. */
export async function gitBlob(folder: string, ref: string, path: string): Promise<string> {
  try {
    await git(folder, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`);
  } catch {
    throw new Error('The base ref names no commit');
  }
  try {
    return (await git(folder, 'cat-file', 'blob', `${ref}:${path}`)).stdout;
  } catch {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  }
}

async function put(path: string, text: string | undefined): Promise<void> {
  if (text === undefined) return;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/* Lays a cell out under a new folder in `parent`. */
export async function layOut(cell: ClaudeCell | CodexCell, parent: string): Promise<CellLayout> {
  const root = await realpath(await mkdtemp(join(parent, 'cell-')));
  const [home, repo, worktree, managed] = ['home', 'repo', 'worktree', 'managed'].map((name) => join(root, name));
  await Promise.all([home, repo, worktree, managed].map((folder) => mkdir(folder)));
  if ('config' in cell) await put(join(home, '.codex', 'config.toml'), cell.config);
  if ('claudeCode' in cell) {
    const user = join(home, '.claude', 'settings.json');
    if (cell.configLinked) {
      await put(join(root, 'dotfiles', 'claude', 'settings.json'), cell.user);
      await mkdir(join(root, 'dotfiles', 'claude', 'plugins'), { recursive: true });
      await symlink(join(root, 'dotfiles', 'claude'), join(home, '.claude'));
    } else if (cell.userLinked && cell.user !== undefined) {
      await put(join(root, 'dotfiles', 'claude-settings.json'), cell.user);
      await mkdir(dirname(user), { recursive: true });
      await symlink(join(root, 'dotfiles', 'claude-settings.json'), user);
    } else if (cell.userFile === 'dangling_link') {
      await mkdir(dirname(user), { recursive: true });
      await symlink(join(root, 'dotfiles', 'claude-settings.json'), user);
    } else {
      await put(user, cell.user);
      if (cell.userFile === 'unreadable') await chmod(user, 0o000);
    }
    await put(join(worktree, '.claude', 'settings.json'), cell.project);
    await put(join(worktree, '.mcp.json'), cell.mcpJson);
    await put(join(managed, 'managed-settings.json'), cell.managed);
    if (cell.folder === 'base_ref') {
      await git(repo, 'init', '-q', '-b', BASE_REF);
      await put(join(repo, '.claude', 'settings.json'), cell.project);
      await put(join(repo, 'README.md'), 'base\n');
      await git(repo, 'add', '.');
      await git(repo, 'commit', '-q', '-m', 'base');
      await put(join(repo, '.claude', 'settings.json'), cell.checkout);
    }
    await put(join(repo, '.claude', 'settings.local.json'), cell.local);
  }
  const claude = 'claudeCode' in cell ? cell : null;
  const folder = claude?.folder === 'base_ref'
    ? { path: repo, baseRef: claude.baseRef ?? BASE_REF }
    : { path: claude?.folder === 'none' ? null : worktree, baseRef: null };
  return {
    root, home, repo, worktree, managed, folder,
    env: { HOME: home, PATH: process.env.PATH ?? '' },
    mainCheckoutRoot: async (path) => (path === worktree ? repo : null),
  };
}

/* What a launch did: the spawned argv's permission flag and the mode the
   agent row shows (null for Claude Code's built-in mode), or why it
   refused. */
export type Launched =
  | { readonly kind: 'launched'; readonly flag: string | null; readonly shown: string | null }
  | { readonly kind: 'refused'; readonly reason: string };

/* The table's text for a launch: the flag, "none", or "refused: <reason>". */
export function launchText(launched: Launched): string {
  if (launched.kind === 'refused') return `refused: ${launched.reason}`;
  return launched.flag ?? 'none';
}

class StartedHost implements PtyHost {
  readonly started: PtyStartRequest[] = [];
  private readonly listeners: ((message: PtyHostMessage) => void)[] = [];

  start(request: PtyStartRequest): void {
    this.started.push(request);
    for (const listener of this.listeners) listener({ type: 'started', pid: 4242 });
  }
  write(): void {}
  /* Cowork's own writes take a receipt; the host has no screen mirror and
     no restore watch, since a launch types nothing. */
  writeWithReceipt(): Promise<TerminalWriteReceipt> { return Promise.resolve({ writtenAt: new Date(0).toISOString() }); }
  readScreen(): Promise<ScreenRead> { return Promise.resolve({ kind: 'unread', reason: 'no_mirror' }); }
  updateRestoreWatch(): void {}
  resize(): void {}
  hangUp(): void {
    for (const listener of this.listeners) listener({ type: 'exit', exitCode: 129 });
  }
  stop(): void {}
  onMessage(listener: (message: PtyHostMessage) => void): void { this.listeners.push(listener); }
  onGone(): void {}
}

const BUILD_BRANCH = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-fix-the-flaky-login-test' } as const;

/* Launches `agent` on a cell's folders through createFactoryLauncher, with
   the go's `permissionMode` (`default` for Ask in the Inbox, else null) and
   the settings reader desktop main wires in (launch-wiring.ts). */
export async function launchCell(layout: CellLayout, agent: ClaudeAgent, permissionMode: string | null, version: string): Promise<Launched> {
  const hosts: StartedHost[] = [];
  /* No answer reaches these launches, so none reads or records Claude Code
     folder trust. The launcher catches a failed read of a folder's root and
     at most logs it, so a throw alone would pass unseen: each call also goes
     into trustCalls, and the cell throws when the list isn't empty. */
  const trustCalls: string[] = [];
  const noTrust = (call: string): never => {
    trustCalls.push(call);
    throw new Error('no folder trust in this run');
  };
  let uuid = 0;
  const ok = async () => ({ ok: true as const });
  const answer = (sessionId: string) => ({
    session_id: sessionId, launch_seq: 41, name: `${agent}-12`, flow_agent: agent, work_item_id: '00000012-0000-4000-8000-000000000012', harness: 'claude_code',
    launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'high', ultracode: false, mode: 'manual',
    permission_mode: permissionMode, start_line: 'Start work item 12.', memory_md: '', auto_memory_directory: null, plugin_skills: [], sideload_locked: false, hooks_locked: false,
    extra_folders: [], library_folders: [], read_folders: [], claude_trust: { trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [] },
  }) as GoCheckAnswer;
  const client = {
    servesMarker: async () => 'not_served' as const,
    goCheck: async ({ session_id }: { session_id: string }) => ({
      ok: true as const, answer: answer(session_id), target: { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'g' },
    }),
    registerTokens: ok, revokeTokens: ok, launchFailed: ok, repairMcpShim: ok, setVisible: ok, putHostedTab: ok, hostedTabExit: ok,
    endSession: ok,
  };
  const deps: FactoryLauncherDeps = {
    installSendGate: () => {},
    client: client as unknown as LaunchClient,
    preflight: async () => ({
      checks: [], harnessVersion: version,
      launch: { cliPath: '/nonexistent/claude', tabEnv: { source: 'login_shell', env: layout.env } },
    }),
    projectChecks: async () => [],
    currentScope: () => 'account:org',
    generation: () => 'g',
    accountHome: () => join(layout.root, 'account'),
    sidecarPort: () => 47311,
    branch: {
      check: async () => ({ ok: false as const, error: 'unavailable' as const }),
      create: async (target) => ({ ok: true as const, result: { branch: target.name, repositories: [] } }),
    },
    prepareWorktrees: async () => ({
      ok: true, shellFallback: null,
      answer: { setup: null, worktrees: [{ worktreeId: 'wt_1', resourceId: 'res_1', path: layout.worktree, commit: 'abc1234', sourceDirty: false, reused: false }] },
    }),
    releaseWorktrees: async () => ({ skipped: null, removed: ['wt_1'], error: null }),
    mainCheckoutRoot: (folder) => layout.mainCheckoutRoot(folder),
    /* None may be called here (trustCalls above). */
    claudeTrust: {
      gitRoots: async (folder) => noTrust(`gitRoots ${folder}`),
      realpath: async (path) => noTrust(`realpath ${path}`),
      record: async (configFile) => noTrust(`record ${configFile}`),
    },
    readPermissionKeys: ({ workingFolder, mainCheckoutRoot, env }) => readClaudePermissionKeys({
      ...claudeConfigLocations(env, '/nonexistent-home'), workingFolder, mainCheckoutRoot, managedDir: layout.managed,
      preferencesDir: join(layout.managed, 'preferences'),
    }),
    telemetryChoice: async () => 'cowork',
    writeFolder: async () => ({ ok: true }),
    rewriteFolder: async () => ({ ok: true }),
    removeFolder: async () => {},
    sideload: { codexSkills: async () => true, deliver: async () => 'local_entry', clear: async () => {}, reclaim: async () => {}, end: async () => {}, sweep: async () => {} },
    /* A first launch never relaunches, so it never restores a worktree. */
    restoreWorktrees: async () => { throw new Error('a first launch restores no worktree'); },
    folderExists: async () => true,
    realpath: async (path) => path,
    transcriptPermissionMode: async () => ({ kind: 'none' }),
    mintTokens: () => ({ hooks: 'h'.repeat(43), mcp: 'm'.repeat(43), telemetry: 't'.repeat(43) }),
    newUuid: () => `3b2f6a9e-1c44-4d5e-9e8a-${String(++uuid).padStart(12, '0')}`,
    redirects: {
      input: async () => [], forget: () => {}, pause: () => {}, promptInput: () => ({ kind: 'clear' }), keyAgeMs: () => Infinity, inputMark: () => 0,
      keysSince: () => false, stopKeysSince: () => false, userKeysSince: () => false, coworkEnterRefused: () => {}, watchTakeBack: () => () => {},
      resize: () => {}, submitHeld: () => false, toolPending: () => false, pendingTools: () => ({ waiting: () => false, writerTurnEnded: () => {} }), hooksSeen: () => false, coworkEnterSent: () => {}, coworkWordsPressedOut: () => {},
    },
    readEditorMode: async () => 'normal',
    forkPtyHost: () => {
      const host = new StartedHost();
      hosts.push(host);
      return host;
    },
    killProcessGroup: () => {},
    signalWriter: () => true,
    writerGroupStopped: async () => false,
    quitting: () => false,
    emit: () => {},
    startTimeoutMs: 1_000,
    claudeExitWaitMs: 20,
  };
  const launcher = createFactoryLauncher(deps);
  const result: LaunchResult = agent === 'build'
    ? await launcher.launch('ask_1', undefined, {
      expectedOpenedSeq: 7, branch: BUILD_BRANCH,
      branchApproval: { decision: 'start', opened_seq: 7, start_line: 'Build.', pick: { harness: 'claude_code', model: null, effort: null, ultracode: false }, memory_level: null },
    })
    : await launcher.launch('ask_1');
  if (trustCalls.length > 0) throw new Error(`the ${agent} launch read or recorded Claude Code folder trust: ${trustCalls.join('; ')}`);
  if (!result.ok) return { kind: 'refused', reason: result.refusal.code === 'launch_failed' ? result.refusal.reason : result.refusal.code };
  if (result.agent.harness === 'codex_engine' || result.agent.harness === 'anton') throw new Error('expected a Claude Code agent');
  const args = hosts[0].started[0].args;
  const at = args.indexOf('--permission-mode');
  return { kind: 'launched', flag: at === -1 ? null : `--permission-mode ${args[at + 1]}`, shown: result.agent.permissionMode };
}

/* Whether the window can read the user's permission setting at all: the
   preload's factoryLaunch bridge offers readPermission. */
export function bridgeReadsPermission(): boolean {
  const ipc = { invoke: async () => null, on: () => {}, removeListener: () => {} };
  return 'readPermission' in factoryLaunchBridge(ipc as never);
}

/* Whether desktop main launches a "Codex · your sign-in" go: it asks the go
   check only for a harness its Start box offers, and takes the answer only
   for the harness it asked for. The go is the sidecar's for a Codex tab,
   which names no launch mode. */
export function codexTabLaunches(): boolean {
  const offered: readonly string[] = START_HARNESSES;
  if (!offered.includes('codex_tab')) return false;
  const sessionId = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
  const go = {
    session_id: sessionId, launch_seq: 41, name: 'answer-12', flow_agent: 'answer', work_item_id: '00000012-0000-4000-8000-000000000012', harness: 'codex_tab',
    launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual', permission_mode: null,
    start_line: 'Answer.', memory_md: '', auto_memory_directory: null, plugin_skills: [], sideload_locked: false, hooks_locked: false,
    library_folders: [], read_folders: [],
  };
  return parseGoCheckAnswer(go, sessionId, 'codex_tab') !== null;
}

/* What the window's permission read is given for a cell's folders, as
   desktop main wires it (launch-wiring.ts). */
export function cellSources(layout: CellLayout, version: string): PermissionReadingSources {
  /* b01853b9's reading asks for the tab's Claude Code version, so the base
     capture needs claudeVersion, while the head's reading reads none. */
  const sources = {
    env: layout.env, homeDir: '/nonexistent-home', managedDir: layout.managed,
    mainCheckoutRoot: (folder: string) => layout.mainCheckoutRoot(folder),
    readGitBlob: (folder: string, ref: string, path: string) => gitBlob(folder, ref, path),
    claudeVersion: async () => version,
    /* Codex's system and managed files inside the cell, so no cell reads the machine's own. */
    codexAdminFiles: { system: join(layout.root, 'etc', 'codex', 'config.toml'), managed: join(layout.root, 'etc', 'codex', 'managed_config.toml') },
  };
  return sources;
}

/* A Claude Code cell's reading, for the folder and base ref its ask names. */
export function claudeCellReading(cell: ClaudeCell, layout: CellLayout): Promise<PermissionReading> {
  return readPermissionReading(
    { harness: 'claude_code', workingFolder: layout.folder.path, baseRef: layout.folder.baseRef },
    cellSources(layout, cell.version ?? CLAUDE_CODE_VERSION),
  );
}

/* A Codex cell's reading. */
export function codexCellReading(layout: CellLayout): Promise<PermissionReading> {
  return readPermissionReading({ harness: 'codex_tab', workingFolder: layout.folder.path }, cellSources(layout, CLAUDE_CODE_VERSION));
}

/* Whether the card keeps Start off before the go for a reading, as the
   commit this module runs in decides it: by settingsStopStart where
   src/shared/factory-permission.ts exports it, and Start on (false) for
   every reading where it doesn't, since the card then took nothing from
   the reading.
   Looked up at run time, so this module runs at a commit without it. */
export async function startOffFor(): Promise<(reading: PermissionReading) => boolean> {
  const permission: object = await import('../../src/shared/factory-permission');
  if (!('settingsStopStart' in permission) || typeof permission.settingsStopStart !== 'function') return () => false;
  return permission.settingsStopStart as (reading: PermissionReading) => boolean;
}

/* Whether the card warns that the agent's asks skip the Inbox, as the commit
   this module runs in decides it: by readingSkipsAsks, which b01853b9 has
   and the head doesn't, since no card warns there. Looked up at run time, so
   this module typechecks at both. */
export async function skipsAsksFor(): Promise<(reading: PermissionReading) => boolean> {
  const permission: object = await import('../../src/shared/factory-permission');
  if (!('readingSkipsAsks' in permission) || typeof permission.readingSkipsAsks !== 'function') throw new Error('readingSkipsAsks is missing');
  return permission.readingSkipsAsks as (reading: PermissionReading) => boolean;
}

/* One Claude Code row at a commit: its launch with no permission pick, and
   the warning and the Start before the go of its reading there. */
export interface ClaudeCapture {
  readonly cell: string;
  readonly agent: ClaudeAgent;
  readonly launched: Launched;
  readonly warns: boolean;
  readonly startOff: boolean;
}

/* One Codex cell's warning at a commit. */
export interface CodexCapture {
  readonly cell: string;
  readonly warns: boolean;
}

/* One commit's column, as the table reads it from a fixture. */
export interface LaunchCapture {
  readonly commit: string;
  readonly readsPermission: boolean;
  readonly codexTabLaunches: boolean;
  readonly claude: readonly ClaudeCapture[];
  readonly codex: readonly CodexCapture[];
}

/* Every cell's reading, and every Claude Code cell's launch with no
   permission pick, at the commit this module runs in. */
export async function captureBase(commit: string): Promise<LaunchCapture> {
  const startOff = await startOffFor();
  const skipsAsks = await skipsAsksFor();
  const parent = await mkdtemp(join(tmpdir(), 'permission-both-ways-'));
  try {
    const claude: ClaudeCapture[] = [];
    for (const cell of CLAUDE_CELLS) {
      const layout = await layOut(cell, parent);
      const reading = await claudeCellReading(cell, layout);
      for (const agent of CLAUDE_AGENTS) {
        claude.push({
          cell: cell.name, agent, launched: await launchCell(layout, agent, null, cell.version ?? CLAUDE_CODE_VERSION),
          warns: skipsAsks(reading), startOff: startOff(reading),
        });
      }
    }
    const codex: CodexCapture[] = [];
    for (const cell of CODEX_CELLS) {
      codex.push({ cell: cell.name, warns: skipsAsks(await codexCellReading(await layOut(cell, parent))) });
    }
    return { commit, readsPermission: bridgeReadsPermission(), codexTabLaunches: codexTabLaunches(), claude, codex };
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}

/* The sideload lock's both-ways cells: a Claude Code agent's start under
   the managed setting disableSideloadFlags and without it, through the real
   launcher and, where the commit has it, the real worktree-sideload.ts, on
   folders laid out on disk as the sidecar makes them. The modules a commit
   from before the lock lacks are looked up at run time, so the same cells
   run there: that commit passes --plugin-dir and --mcp-config to every
   start, and Claude Code exits 1 on them under the lock. */
export const SIDELOAD_FOLDERS = ['repository_worktree', 'project_folder', 'private_default_project', 'private_question'] as const;
export const SIDELOAD_AGENTS = ['start_work', 'build', 'coordinator'] as const;
export const SIDELOAD_STARTS = ['first', 'restore', 'resume'] as const;
export type SideloadFolder = (typeof SIDELOAD_FOLDERS)[number];
export type SideloadAgent = (typeof SIDELOAD_AGENTS)[number];
export type SideloadStart = (typeof SIDELOAD_STARTS)[number];

export interface SideloadCell {
  readonly locked: boolean;
  readonly folder: SideloadFolder;
  readonly agent: SideloadAgent;
  readonly start: SideloadStart;
}

/* What the sidecar does for an agent and a folder kind: a writer needs a
   repository, a question work item's agents are Start work and Answer, and
   the coordinator works on no work item, so it gets a question's folder
   never. */
export function sidecarGives(folder: SideloadFolder, agent: SideloadAgent): 'gives' | 'refuses' | 'never' {
  if (folder === 'repository_worktree') return 'gives';
  if (folder === 'private_question') return agent === 'start_work' ? 'gives' : 'never';
  return agent === 'build' ? 'refuses' : 'gives';
}

export interface SideloadOutcome {
  /* The Start box or the next-agent ask showed sideload_no_worktree. A
     restore or a Resume shows no checks. */
  readonly warned: boolean;
  /* The launch's refusal, or null when it started an agent. */
  readonly refused: string | null;
  /* How the agent got Cowork's tools: the row's cowork_tools, or `flags` at
     a commit from before the field, which passes the flags to every start. */
  readonly tools: 'flags' | 'local_entry' | 'none' | null;
  /* Claude Code exits 1 at the start: the lock is on and the flags passed. */
  readonly exitsAtStart: boolean;
  /* The agent's folder holds its skills and Claude Code files a `cowork`
     entry for the folder it starts in, as the entry's own `claude` reads it. */
  readonly toolsOnDisk: boolean;
}

const SIDELOAD_SKILLS = [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }];

async function exists(path: string): Promise<boolean> {
  try {
    await realpath(path);
    return true;
  } catch {
    return false;
  }
}

/* The folder Claude Code files a local-scope entry under for `cwd`: the
   main checkout of the repository that holds it, or the folder itself. */
async function claudeEntryKey(cwd: string): Promise<string> {
  try {
    const common = (await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')).stdout.trim();
    return await realpath(dirname(common));
  } catch {
    return realpath(cwd);
  }
}

type SideloadModule = {
  createSideloadDelivery: (deps: object) => object;
  trackedSkillFolders: (worktree: string, env: Readonly<Record<string, string>>) => Promise<ReadonlySet<string> | null>;
};
type ProjectChecks = (deps: { sideload?: (projectId: string) => Promise<{ sideload_locked: boolean; project_folder: boolean } | null> },
  context: { projectId: string; flowAgent: string }) => Promise<readonly { code: string }[]>;

/* The modules a commit from before the lock lacks, or null there. */
async function sideloadModules(): Promise<{ sideload: SideloadModule | null; projectChecks: ProjectChecks | null }> {
  /* A path the bundler leaves alone, since the module may not be there. */
  const sideloadPath = ['..', '..', 'src', 'main', 'factory', 'worktree-sideload'].join('/');
  let sideload: SideloadModule | null;
  try {
    sideload = await import(/* @vite-ignore */ sideloadPath) as SideloadModule;
  } catch {
    sideload = null;
  }
  const checks: object = await import('../../src/main/factory/launch-checks');
  const projectChecks = 'projectLaunchChecks' in checks ? checks.projectLaunchChecks as ProjectChecks : null;
  return { sideload, projectChecks };
}

/* Runs one cell's start in a new folder under `parent`. */
export async function sideloadCell(cell: SideloadCell, parent: string): Promise<SideloadOutcome> {
  const modules = await sideloadModules();
  const root = await realpath(await mkdtemp(join(parent, 'sideload-')));
  const [home, repo, worktree, projectFolder, managed, account] = ['home', 'repo', 'worktree', 'project', 'managed', 'account']
    .map((name) => join(root, name));
  await Promise.all([home, repo, projectFolder, managed, account].map((folder) => mkdir(folder)));
  await git(repo, 'init', '-q', '-b', BASE_REF);
  await put(join(repo, 'README.md'), 'base\n');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-q', '-m', 'base');
  await git(repo, 'worktree', 'add', '-q', worktree, '-b', 'wi-12');
  const env = { HOME: home, PATH: process.env.PATH ?? '' };
  const configFile = join(home, '.claude.json');
  const coworkMcp = join(account, 'bin', 'cowork-mcp');
  const privateFolder = (sessionId: string) => join(account, 'factory', 'worktrees', 'workspaces', sessionId, 'private');
  const projectId = cell.folder === 'repository_worktree' || cell.folder === 'private_question' ? 'proj_repo' : 'proj_plain';
  const sidecarAnswer = { sideload_locked: cell.locked, project_folder: cell.folder === 'project_folder' };
  const gives = sidecarGives(cell.folder, cell.agent);

  /* `claude mcp add|add-json|remove --scope local cowork`, filed as Claude Code
     files it. The commits this table compares add the entry either way. */
  async function runClaude(_claude: string, args: readonly string[], cwd: string): Promise<boolean> {
    const key = await claudeEntryKey(cwd);
    const config = JSON.parse(await exists(configFile) ? await readFile(configFile, 'utf8') : '{}');
    const projects = config.projects ?? {};
    const servers = projects[key]?.mcpServers ?? {};
    if (args[1] === 'add') {
      if (servers.cowork) return false;
      servers.cowork = { type: 'stdio', command: args.at(-1), args: [], env: {} };
    } else if (args[1] === 'add-json') {
      if (servers.cowork) return false;
      servers.cowork = JSON.parse(args.at(-1)!);
    } else {
      if (!servers.cowork) return false;
      delete servers.cowork;
    }
    projects[key] = { ...projects[key], mcpServers: servers };
    await writeFile(configFile, JSON.stringify({ ...config, projects }));
    return true;
  }
  async function mainCheckoutRoot(folder: string): Promise<string | null> {
    try {
      const common = (await git(folder, 'rev-parse', '--path-format=absolute', '--git-common-dir')).stdout.trim();
      return dirname(common) === folder ? null : dirname(common);
    } catch {
      return null;
    }
  }
  const sideload = modules.sideload ? modules.sideload.createSideloadDelivery({
    coworkMcp: () => coworkMcp, runClaude, trackedSkillFolders: modules.sideload.trackedSkillFolders,
    mainCheckoutRoot: (folder: string) => mainCheckoutRoot(folder), configFile: () => configFile,
  }) : undefined;
  const projectChecks = async (context: { projectId: string; flowAgent: string }) =>
    modules.projectChecks ? modules.projectChecks({ sideload: async () => sidecarAnswer }, context) : [];

  async function folderFor(sessionId: string): Promise<{ worktreeId: string | null; resourceId: string | null; path: string; commit: string | null }> {
    if (cell.folder === 'repository_worktree') return { worktreeId: 'wt_1', resourceId: 'res_1', path: worktree, commit: 'abc1234' };
    if (cell.folder === 'project_folder') return { worktreeId: null, resourceId: null, path: projectFolder, commit: null };
    await mkdir(privateFolder(sessionId), { recursive: true, mode: 0o700 });
    return { worktreeId: 'wt_private', resourceId: null, path: privateFolder(sessionId), commit: null };
  }

  const hosts: StartedHost[] = [];
  const spawned: { cwd: string; tools: string | undefined }[] = [];
  /* No answer reaches these launches, so none reads or records Claude Code
     folder trust. The launcher catches a failed read of a folder's root and
     at most logs it, so a throw alone would pass unseen: each call also goes
     into trustCalls, and the cell throws when the list isn't empty. */
  const trustCalls: string[] = [];
  const noTrust = (call: string): never => {
    trustCalls.push(call);
    throw new Error('no folder trust in this run');
  };
  const checkNoTrustCalls = () => {
    if (trustCalls.length > 0) throw new Error(`the ${cell.start} start read or recorded Claude Code folder trust: ${trustCalls.join('; ')}`);
  };
  let uuid = 0;
  const ok = async () => ({ ok: true as const });
  const workItemId = cell.agent === 'coordinator' ? null : '00000012-0000-4000-8000-000000000012';
  const answer = (sessionId: string) => ({
    session_id: sessionId, launch_seq: 41, name: `${cell.agent}-12`, flow_agent: cell.agent, work_item_id: workItemId, harness: 'claude_code',
    launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'high', ultracode: false, mode: 'manual', permission_mode: null,
    start_line: 'Start work item 12.', memory_md: '', auto_memory_directory: null, plugin_skills: SIDELOAD_SKILLS, sideload_locked: cell.locked, hooks_locked: false,
    extra_folders: [], library_folders: [], read_folders: [], claude_trust: { trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [] },
  }) as GoCheckAnswer;
  const relaunchAnswer = async (sessionId: string) => {
    const folder = await folderFor(sessionId);
    return {
      session_id: sessionId, launch_seq: 42, name: `${cell.agent}-12`, flow_agent: cell.agent, work_item_id: workItemId, harness: 'claude_code',
      harness_session_id: '9d1c1d64-3a3e-4d5e-9e8a-000000000077', cwd: folder.path, worktree: folder.worktreeId, extra_dirs: [],
      model: 'claude-sonnet-5-5', effort: 'high', ultracode: false, resume_effort: 'high', resume_model: null, permission_pick: null,
      permission_mode: null, conversation_empty: false, memory_md: '', auto_memory_directory: null, plugin_skills: SIDELOAD_SKILLS, sideload_locked: cell.locked, hooks_locked: false,
      tab_open: true, ports: {}, start_line: null, trust_step: false, ask_first: false, plan_approved: false, pick_hint: null, extra_folders: [], library_folders: [], read_folders: [],
      claude_trust: { trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [] },
    };
  };
  const client = {
    servesMarker: async () => 'not_served' as const,
    goCheck: async ({ session_id }: { session_id: string }) => ({
      ok: true as const, answer: answer(session_id), target: { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'g' },
    }),
    relaunch: async (sessionId: string) => ({ ok: true as const, answer: await relaunchAnswer(sessionId) }),
    registerTokens: ok, revokeTokens: ok, launchFailed: ok, repairMcpShim: ok, setVisible: ok, hostedTabExit: ok, endSession: ok,
    putHostedTab: async (_sessionId: string, body: { cwd?: string; cowork_tools?: string }) => {
      if (body.cwd !== undefined) spawned.push({ cwd: body.cwd, tools: body.cowork_tools });
      return { ok: true as const };
    },
    restorableTabs: async () => ({ ok: true as const, tabs: [] }),
    sideload: async () => sidecarAnswer,
  };
  const launchEnv = { cliPath: '/nonexistent/claude', tabEnv: { source: 'login_shell' as const, env } };
  const deps = {
    client: client as unknown as LaunchClient,
    preflight: async (_harness?: string, context?: { projectId: string; flowAgent: string }) => ({
      checks: context ? [...await projectChecks(context)] : [], harnessVersion: CLAUDE_CODE_VERSION, launch: launchEnv,
    }),
    projectChecks,
    currentScope: () => 'account:org',
    generation: () => 'g',
    accountHome: () => account,
    sidecarPort: () => 47311,
    branch: {
      check: async () => ({ ok: false as const, error: 'unavailable' as const }),
      create: async (target: { name: string }) => ({ ok: true as const, result: { branch: target.name, repositories: [] } }),
    },
    prepareWorktrees: async (request: { sessionId: string }) => (gives === 'refuses'
      ? { ok: false, status: 409, error: 'agent_writes_code', git: null, detail: null }
      : { ok: true, shellFallback: null, answer: { setup: null, worktrees: [{ ...await folderFor(request.sessionId), sourceDirty: false, reused: false }] } }),
    installSendGate: () => {},
    releaseWorktrees: async () => ({ skipped: null, removed: [], error: null }),
    restoreWorktrees: async () => { throw new Error('every folder is there'); },
    folderExists: async () => true,
    realpath: (path: string) => realpath(path),
    mainCheckoutRoot: (folder: string) => mainCheckoutRoot(folder),
    /* None may be called here (trustCalls above). */
    claudeTrust: {
      gitRoots: async (folder: string) => noTrust(`gitRoots ${folder}`),
      realpath: async (path: string) => noTrust(`realpath ${path}`),
      record: async (configFile: string) => noTrust(`record ${configFile}`),
    },
    readPermissionKeys: ({ workingFolder, mainCheckoutRoot: checkout, env: tabEnv }: { workingFolder: string; mainCheckoutRoot: string | null; env: Readonly<Record<string, string>> }) =>
      readClaudePermissionKeys({
        ...claudeConfigLocations(tabEnv, home), workingFolder, mainCheckoutRoot: checkout, managedDir: managed, preferencesDir: join(managed, 'preferences'),
      }),
    telemetryChoice: async () => 'cowork',
    writeFolder: async () => ({ ok: true }),
    rewriteFolder: async () => ({ ok: true }),
    removeFolder: async () => {},
    ...(sideload && { sideload }),
    transcriptPermissionMode: async () => ({ kind: 'none' }),
    mintTokens: () => ({ hooks: 'h'.repeat(43), mcp: 'm'.repeat(43), telemetry: 't'.repeat(43) }),
    newUuid: () => `3b2f6a9e-1c44-4d5e-9e8a-${String(++uuid).padStart(12, '0')}`,
    redirects: {
      input: async () => [], forget: () => {}, pause: () => {}, promptInput: () => ({ kind: 'clear' }), keyAgeMs: () => Infinity, inputMark: () => 0,
      keysSince: () => false, stopKeysSince: () => false, userKeysSince: () => false, coworkEnterRefused: () => {}, watchTakeBack: () => () => {},
      resize: () => {}, submitHeld: () => false,
    },
    readEditorMode: async () => 'normal',
    forkPtyHost: () => {
      const host = new StartedHost();
      hosts.push(host);
      return host;
    },
    killProcessGroup: () => {},
    signalWriter: () => true,
    writerGroupStopped: async () => false,
    quitting: () => false,
    emit: () => {},
    startTimeoutMs: 1_000,
    claudeExitWaitMs: 20,
  } as unknown as FactoryLauncherDeps;

  /* The Start box's or the next-agent ask's checks, and Start anyway past a warning. */
  const context = { projectId, flowAgent: cell.agent };
  const warnings = cell.start === 'first' ? await projectChecks(context) : [];
  const shown = { acknowledgedWarnings: warnings, checkContext: context } as never;
  const firstLaunch = (launcher: ReturnType<typeof createFactoryLauncher>) => (cell.agent === 'build'
    ? launcher.launch('ask_1', undefined, {
      ...(shown as object), expectedOpenedSeq: 7, branch: BUILD_BRANCH,
      branchApproval: { decision: 'start', opened_seq: 7, start_line: 'Build.', pick: { harness: 'claude_code', model: null, effort: null, ultracode: false }, memory_level: null },
    })
    : launcher.launch('ask_1', undefined, shown));

  const outcome = (refused: string | null): SideloadOutcome => ({ warned: warnings.length > 0, refused, tools: null, exitsAtStart: false, toolsOnDisk: false });
  try {
    if (gives === 'never') return outcome('never: the sidecar gives this agent no such folder');
    let launcher = createFactoryLauncher(deps);
    const sessionId = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
    let started: string | null = null;
    if (cell.start === 'first') {
      const result: LaunchResult = await firstLaunch(launcher);
      checkNoTrustCalls();
      if (!result.ok) return outcome(result.refusal.code === 'launch_failed' ? result.refusal.reason : result.refusal.code);
    } else {
      if (gives === 'refuses') return outcome('never: the sidecar refused the first start');
      if (cell.start === 'resume') {
        /* The first start of this run, whose claude exited 1, then Resume. */
        const first = await firstLaunch(launcher);
        if (first.ok) {
          hosts.at(-1)?.hangUp();
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        started = first.ok ? null : 'first start refused';
      } else {
        /* A new run, as after Cowork restarted. */
        launcher = createFactoryLauncher(deps);
      }
      const result = await launcher.relaunch(sessionId, { intent: cell.start === 'resume' ? 'resume' : 'restore', announce: false, seq: 41 });
      checkNoTrustCalls();
      if (!result.ok) return outcome(`${started ? `${started}; ` : ''}relaunch: ${result.reason}`);
    }
    const host = hosts.at(-1);
    const args = host?.started.at(-1)?.args ?? [];
    const flagsPassed = args.includes('--plugin-dir') || args.includes('--mcp-config');
    const row = spawned.at(-1);
    const tools = (row?.tools ?? (flagsPassed ? 'flags' : 'none')) as 'flags' | 'local_entry' | 'none';
    const cwd = row?.cwd ?? '';
    let toolsOnDisk = false;
    if (tools === 'local_entry' && cwd) {
      const config = JSON.parse(await exists(configFile) ? await readFile(configFile, 'utf8') : '{}');
      const entry = config.projects?.[await claudeEntryKey(cwd)]?.mcpServers?.cowork;
      toolsOnDisk = entry?.command === coworkMcp && await exists(join(cwd, '.claude', 'skills', 'cowork-3b2f-findings-format', 'SKILL.md'));
    }
    return { warned: warnings.length > 0, refused: null, tools, exitsAtStart: cell.locked && flagsPassed, toolsOnDisk };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/* Every cell the sidecar can make, at the commit this module runs in. */
export async function captureSideload(): Promise<{ cell: SideloadCell; outcome: SideloadOutcome }[]> {
  const parent = await mkdtemp(join(tmpdir(), 'sideload-both-ways-'));
  try {
    const rows: { cell: SideloadCell; outcome: SideloadOutcome }[] = [];
    for (const locked of [false, true]) {
      for (const folder of SIDELOAD_FOLDERS) {
        for (const agent of SIDELOAD_AGENTS) {
          for (const start of SIDELOAD_STARTS) {
            const cell = { locked, folder, agent, start };
            rows.push({ cell, outcome: await sideloadCell(cell, parent) });
          }
        }
      }
    }
    return rows;
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}
