/* A Project's extra folders, both ways: eleven launches of Claude Code and
   Codex tabs through the real launcher and the real preflight, with the login
   shell, the CLIs and the sidecar faked. Each launch records its arguments,
   environment keys, working folder, the hosted tab row desktop main wrote,
   and, for a Codex tab, the request cowork.rules was written for. The run's
   own folder is written as <root>.

   The faked sidecar answers go through the commit's own parsers
   (parseGoCheckAnswer and parseRelaunchAnswer), so an answer with no
   extra_folders field reads at every commit as that commit's desktop main
   reads it. Each answer sends auto_memory_directory as null, which
   e60f7004e's parsers drop and the head's launcher writes nowhere, so the
   field changes no launch at either commit. A Codex answer asks first, as
   every Codex go does, and the base column's asked nothing, since it was
   captured before they did.

   This module imports at run time only what e60f7004e had, apart from types,
   which no run loads, so src/main/factory/extra-folders-both-ways.test.ts
   runs it at the head, and the same module ran once in an export of e60f7004e
   (git archive, with this file copied in) to capture the base column in
   src/main/factory/__fixtures__/extra-folders-launches-e60f7004e.json. */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { HostedTabSpawned, StartHarness } from '../../src/shared/factory-contract';
import type { LaunchResult, ResumeResult } from '../../src/shared/factory-launch';
import type { CodexPermissionReading } from '../../src/shared/factory-permission';
import type { CodexLaunchConfig } from '../../src/main/factory/codex-config';
import type { CodexRulesRequest } from '../../src/main/factory/codex-rules';
import type { LaunchClient } from '../../src/main/factory/launch-client';
import type { ScreenRead } from '../../src/main/factory/claude-screen';
import type { PreparedWorktree } from '../../src/main/factory/worktrees';
import type { TerminalWriteReceipt } from '../../src/main/factory/terminal-typing';
import { parseGoCheckAnswer, parseRelaunchAnswer } from '../../src/main/factory/launch-client';
import { runLaunchPreflight } from '../../src/main/factory/launch-checks';
import {
  createFactoryLauncher, type CodexLaunchDeps, type FactoryLauncherDeps, type PtyHost, type PtyHostMessage, type PtyStartRequest,
} from '../../src/main/factory/launcher';
import { claudeConfigLocations, readClaudePermissionKeys } from '../../src/main/factory/permission-keys';

/* The launches. Desktop main never makes an agent's folders: the sidecar's
   prepare answer names them, so each go shape is the answer the sidecar
   gives for that Project.
   - work_item_one_repository: a Build on its work item's branch, in one
     repository's worktree.
   - work_item_two_repositories: Start work, in the first repository's
     worktree, with the second's as an added folder.
   - plain_folder: Start work in a Project with no repository, in the
     Project's own folder, which has no worktree id.
   - coordinator_remotes: the coordinator in a worktree per repository.
   - coordinator_no_remotes: the coordinator in a Project whose checkout has
     no remote, which runs in place: the Project's own folder, then the
     checkout, neither with a worktree id.
   - fresh_relaunch: Resume after the process exited, on a conversation with
     nothing to resume, which starts a new one (--session-id).
   - resumed_relaunch: a restore after Cowork closed (--resume).
   - codex_launch: a Codex tab's first go, past its trust step.
   - codex_trust_step: a Codex tab's first go while Cowork's hooks are
     untrusted, which opens the trust step.
   - codex_restore: a Codex tab's restore after Cowork closed (codex resume).
   - codex_start_again: Start again after a Codex trust step, which starts
     fresh with the go's start line. */
export const EXTRA_FOLDER_SHAPES = [
  'work_item_one_repository', 'work_item_two_repositories', 'plain_folder', 'coordinator_remotes', 'coordinator_no_remotes',
  'fresh_relaunch', 'resumed_relaunch', 'codex_launch', 'codex_trust_step', 'codex_restore', 'codex_start_again',
] as const;
export type ExtraFolderShape = (typeof EXTRA_FOLDER_SHAPES)[number];

/* What the sidecar's go and relaunch answers carry: `absent` has no
   extra_folders field, which the head reads as no folders; `none` an empty
   list; `two` the two folders below. Every answer carries each other field
   the commit's parser requires, auto_memory_directory included. So `absent`
   stands for e60f7004e's answers only in its folders: the head names a real
   answer from that sidecar a version mismatch, since it has no memory
   folder field. */
export const SIDECAR_FOLDERS = ['absent', 'none', 'two'] as const;
export type SidecarFolders = (typeof SIDECAR_FOLDERS)[number];

/* The two folders a `two` answer lists, as the capture writes them: one a
   notes folder, and one with a space in its name. */
export const EXTRA_FOLDERS = ['<root>/factory-notes', '<root>/Prompts Folder'] as const;

/* The request cowork.rules was written for, without its environment. */
export interface CapturedRules {
  readonly folder: string;
  readonly sidecarMade: boolean;
  readonly extraDirs: readonly string[];
}

/* One launch at a commit, with the run's own folder written as <root>. */
export interface ExtraFolderLaunch {
  readonly shape: ExtraFolderShape;
  readonly result: string;
  readonly cwd: string | null;
  readonly args: readonly string[] | null;
  readonly envKeys: readonly string[] | null;
  /* The row of the first putHostedTab, or null when none was written. */
  readonly row: HostedTabSpawned | null;
  /* null for Claude Code, which writes no cowork.rules. */
  readonly rules: CapturedRules | null;
}

export interface ExtraFolderLaunches {
  readonly commit: string;
  readonly sidecar: SidecarFolders;
  readonly launches: readonly ExtraFolderLaunch[];
}

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const CLAUDE_SESSION = '6f1c1a52-0b7e-4d2a-9c33-0d8f1c2e7a44';
const CODEX_CONVERSATION = '0199c0de-7a1e-7c2d-8e3f-000000000042';
const CLAUDE_VERSION = '2.1.337';
const CODEX_VERSION = '0.174.0';

class StartedHost implements PtyHost {
  readonly started: PtyStartRequest[] = [];
  private readonly listeners: ((message: PtyHostMessage) => void)[] = [];

  start(request: PtyStartRequest): void {
    this.started.push(request);
    for (const listener of this.listeners) listener({ type: 'started', pid: 4242 });
  }
  write(): void {}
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

/* The folders one launch works in, under its root. */
interface Folders {
  readonly worktree: string;
  readonly other: string;
  readonly project: string;
  readonly checkout: string;
  readonly extra: readonly string[];
}

function isCodex(shape: ExtraFolderShape): boolean {
  return shape.startsWith('codex_');
}

function folderField(sidecar: SidecarFolders, folders: Folders): { extra_folders?: readonly string[] } {
  if (sidecar === 'absent') return {};
  return { extra_folders: sidecar === 'two' ? folders.extra : [] };
}

/* The sidecar's go answer, as JSON, for the go check's request. */
function goBody(shape: ExtraFolderShape, sessionId: string, folders: Folders, sidecar: SidecarFolders): Record<string, unknown> {
  const codex = isCodex(shape);
  const coordinator = shape === 'coordinator_remotes' || shape === 'coordinator_no_remotes';
  const build = shape === 'work_item_one_repository';
  return {
    session_id: sessionId, launch_seq: 41, name: coordinator ? 'coordinator' : build ? 'build-12' : 'start-work-12',
    flow_agent: coordinator ? 'coordinator' : build ? 'build' : 'start_work', work_item_id: coordinator ? null : '00000012-0000-4000-8000-000000000012',
    harness: codex ? 'codex_tab' : 'claude_code', launch_mode: codex ? null : 'own_login',
    model: codex ? 'gpt-6-astra' : 'claude-sonnet-5-5', effort: 'high', ultracode: false, mode: 'manual', permission_mode: null,
    start_line: build ? 'Build.' : 'Start work item 12.', memory_md: '# Rules\n', auto_memory_directory: null,
    plugin_skills: codex ? [] : [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }], sideload_locked: false, hooks_locked: false,
    library_folders: [], read_folders: [], ...(codex && { ask_first: true }), ...folderField(sidecar, folders),
  };
}

/* The sidecar's relaunch answer, as JSON. */
function relaunchBody(shape: ExtraFolderShape, sessionId: string, folders: Folders, sidecar: SidecarFolders): Record<string, unknown> {
  const common = {
    session_id: sessionId, launch_seq: 42, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
    cwd: folders.worktree, worktree: 'wt_1', extra_dirs: [folders.other], effort: 'high', resume_effort: 'high', ultracode: false,
    resume_model: null, permission_pick: null, permission_mode: null, memory_md: '# Rules\n', auto_memory_directory: null, tab_open: true, ports: {},
    sideload_locked: false, hooks_locked: false, trust_step: false, ask_first: isCodex(shape), pick_hint: null, library_folders: [], read_folders: [], ...folderField(sidecar, folders),
  };
  if (!isCodex(shape)) {
    return {
      ...common, harness: 'claude_code', harness_session_id: CLAUDE_SESSION, model: 'claude-sonnet-5-5',
      conversation_empty: shape === 'fresh_relaunch', start_line: null,
      plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }],
    };
  }
  const startAgain = shape === 'codex_start_again';
  return {
    ...common, harness: 'codex_tab', harness_session_id: startAgain ? null : CODEX_CONVERSATION, model: 'gpt-6-astra',
    conversation_empty: startAgain, start_line: startAgain ? 'Start work item 12.' : null, plugin_skills: [],
  };
}

/* The sidecar's prepare answer: the first entry is the working folder, and
   the rest are the agent's added folders. */
function preparedFolders(shape: ExtraFolderShape, folders: Folders): PreparedWorktree[] {
  const worktree = (worktreeId: string, path: string): PreparedWorktree => ({
    worktreeId, resourceId: `res_${worktreeId}`, path, commit: 'abc1234', sourceDirty: false, reused: false,
  });
  const inPlace = (resourceId: string | null, path: string): PreparedWorktree => ({
    worktreeId: null, resourceId, path, commit: null, sourceDirty: false, reused: false,
  });
  switch (shape) {
    case 'work_item_one_repository': return [worktree('wt_1', folders.worktree)];
    case 'plain_folder': return [inPlace(null, folders.project)];
    case 'coordinator_no_remotes': return [inPlace(null, folders.project), inPlace('res_checkout', folders.checkout)];
    default: return [worktree('wt_1', folders.worktree), worktree('wt_2', folders.other)];
  }
}

/* Codex's config with no server, app or setting of the user's own, and
   Cowork's folder trusted wherever the read names one. */
function codexConfig(folderNamed: boolean): CodexLaunchConfig {
  const reading: CodexPermissionReading = {
    harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, unknown: null, adminFile: null,
    managed: null, configFile: '/nonexistent/.codex/config.toml', codexHomeFromEnv: false,
  };
  return {
    userExporter: false, askServers: [], apps: [], folderTrust: folderNamed ? 'trusted' : null, unloadedServer: null,
    privateUrlServer: null, reservedServers: [], managedSkipsAsks: null, retiredSetting: null, invalidSetting: null, reading, writableRoots: [], folderProfile: null,
  };
}

function resultText(result: LaunchResult | ResumeResult): string {
  if (result.ok) return 'launched';
  if ('refusal' in result) {
    const refusal = result.refusal as { code: string; reason?: string };
    return refusal.reason ? `${refusal.code}: ${refusal.reason}` : refusal.code;
  }
  return `refused: ${result.reason}`;
}

/* One shape's launch in a new folder under `parent`. */
async function captureOne(shape: ExtraFolderShape, sidecar: SidecarFolders, parent: string): Promise<ExtraFolderLaunch> {
  const root = await realpath(await mkdtemp(join(parent, 'launch-')));
  const folders: Folders = {
    worktree: join(root, 'worktree'), other: join(root, 'other'), project: join(root, 'project'), checkout: join(root, 'checkout'),
    extra: [join(root, 'factory-notes'), join(root, 'Prompts Folder')],
  };
  /* The head checks each extra folder, and resolves each worktree beside
     them, right before the spawn, so every folder exists. */
  for (const folder of [folders.worktree, folders.other, folders.project, folders.checkout, ...folders.extra]) {
    await mkdir(folder, { recursive: true });
  }
  const account = join(root, 'account');
  const env = { HOME: join(root, 'home'), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' };
  const hosts: StartedHost[] = [];
  const rows: HostedTabSpawned[] = [];
  const rulesRequests: CodexRulesRequest[] = [];
  /* No answer reaches these launches, so none reads or records Claude Code
     folder trust. The launcher catches a failed read of a folder's root and
     at most logs it, so a throw alone would pass unseen: each call also goes
     into trustCalls, and the capture throws when the list isn't empty. */
  const trustCalls: string[] = [];
  const noTrust = (call: string): never => {
    trustCalls.push(call);
    throw new Error('no folder trust in this run');
  };
  let uuid = 0;
  const ok = async () => ({ ok: true as const });
  const client = {
    servesMarker: async () => 'not_served' as const,
    goCheck: async (request: { readonly session_id: string; readonly harness?: StartHarness }) => {
      const answer = parseGoCheckAnswer(goBody(shape, request.session_id, folders, sidecar), request.session_id, request.harness);
      if (!answer) throw new Error(`the ${shape} go answer did not parse`);
      return { ok: true as const, answer, target: { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'g' } };
    },
    relaunch: async (sessionId: string) => {
      const answer = parseRelaunchAnswer(relaunchBody(shape, sessionId, folders, sidecar), sessionId);
      if (!answer) throw new Error(`the ${shape} relaunch answer did not parse`);
      return { ok: true as const, answer };
    },
    putHostedTab: async (_sessionId: string, spawn: HostedTabSpawned) => {
      rows.push(spawn);
      return { ok: true as const };
    },
    registerTokens: ok, revokeTokens: ok, launchFailed: ok, repairMcpShim: ok, setVisible: ok, hostedTabExit: ok, endSession: ok,
  };
  const codex: CodexLaunchDeps = {
    config: async (_env, folder) => codexConfig(folder !== null),
    checkoutTrust: async (_env, roots) => roots.map(() => 'trusted' as const),
    hookTrust: async () => (shape === 'codex_trust_step' ? 'untrusted' : 'trusted'),
    installHeadersHelper: () => {},
    installShellHelper: () => {},
    writeRules: async (request) => {
      rulesRequests.push(request);
      return { ok: true, written: true };
    },
  };
  const deps: FactoryLauncherDeps = {
    installSendGate: () => {},
    client: client as unknown as LaunchClient,
    projectChecks: async () => [],
    preflight: async (harness) => runLaunchPreflight({
      coworkHome: account, sidecarHealthy: () => true,
      readShell: async () => ({ ok: true, shell: '/bin/zsh', env }),
      findClaude: () => '/nonexistent/claude',
      readVersion: async () => ({ ok: true, version: CLAUDE_VERSION }),
      findCodex: () => '/nonexistent/codex',
      readCodexVersion: async () => ({ ok: true, version: CODEX_VERSION }),
      helperInstalled: () => true, repairMcpShim: async () => true, reinstallHookShim: () => {},
    }, harness),
    codex,
    currentScope: () => 'account:org',
    generation: () => 'g',
    accountHome: () => account,
    sidecarPort: () => 47311,
    branch: {
      check: async () => ({ ok: false as const, error: 'unavailable' as const }),
      create: async (target) => ({ ok: true as const, result: { branch: target.name, repositories: [] } }),
    },
    prepareWorktrees: async () => ({ ok: true, shellFallback: null, answer: { setup: null, worktrees: preparedFolders(shape, folders) } }),
    releaseWorktrees: async () => ({ skipped: null, removed: [], error: null }),
    mainCheckoutRoot: async () => null,
    /* None may be called here (trustCalls above). */
    claudeTrust: {
      gitRoots: async (folder) => noTrust(`gitRoots ${folder}`),
      realpath: async (path) => noTrust(`realpath ${path}`),
      record: async (configFile) => noTrust(`record ${configFile}`),
    },
    readPermissionKeys: ({ workingFolder, mainCheckoutRoot, env: keysEnv }) => readClaudePermissionKeys({
      ...claudeConfigLocations(keysEnv, '/nonexistent-home'), workingFolder, mainCheckoutRoot, managedDir: join(root, 'managed'),
      preferencesDir: join(root, 'preferences'),
    }),
    telemetryChoice: async () => 'cowork',
    writeFolder: async () => ({ ok: true }),
    rewriteFolder: async () => ({ ok: true }),
    removeFolder: async () => {},
    /* The lock is off in every cell here, so a Claude Code launch passes both flags and never delivers. */
    sideload: { codexSkills: async () => true, deliver: async () => 'local_entry', clear: async () => {}, reclaim: async () => {}, end: async () => {}, sweep: async () => {} },
    restoreWorktrees: async () => { throw new Error('every folder is in place'); },
    folderExists: async () => true,
    /* The head's; e60f7004e's launcher has no such dependency and never calls it. */
    realpath: (path) => realpath(path),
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
  let result: LaunchResult | ResumeResult;
  switch (shape) {
    case 'work_item_one_repository':
      result = await launcher.launch('ask_1', undefined, {
        expectedOpenedSeq: 7, branch: { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-fix-the-flaky-login-test' },
        branchApproval: {
          decision: 'start', opened_seq: 7, start_line: 'Build.', pick: { harness: 'claude_code', model: null, effort: null, ultracode: false },
          memory_level: null,
        },
      });
      break;
    case 'fresh_relaunch':
      result = await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 });
      break;
    case 'resumed_relaunch':
      result = await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 });
      break;
    case 'codex_launch':
    case 'codex_trust_step':
      result = await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
      break;
    case 'codex_restore':
      result = await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 });
      break;
    case 'codex_start_again':
      result = await launcher.startAgain(SESSION, { launchSeq: 41, intent: 'start_again' });
      break;
    default:
      result = await launcher.launch('ask_1');
  }
  const start = hosts[0]?.started[0];
  const atRoot = (value: string) => value.split(root).join('<root>');
  const rules = rulesRequests[0];
  try {
    if (trustCalls.length > 0) throw new Error(`the ${shape} launch read or recorded Claude Code folder trust: ${trustCalls.join('; ')}`);
    return {
      shape,
      result: resultText(result),
      cwd: start ? atRoot(start.cwd) : null,
      args: start ? start.args.map(atRoot) : null,
      envKeys: start ? Object.keys(start.env).sort() : null,
      row: rows[0] ? JSON.parse(atRoot(JSON.stringify(rows[0]))) as HostedTabSpawned : null,
      rules: rules ? { folder: atRoot(rules.folder), sidecarMade: rules.sidecarMade, extraDirs: rules.extraDirs.map(atRoot) } : null,
    };
  } finally {
    for (const host of hosts) host.hangUp();
  }
}

/* Every shape's launch at the commit this module runs in, with the sidecar
   answering `sidecar`'s folders. */
export async function captureExtraFolderLaunches(commit: string, sidecar: SidecarFolders): Promise<ExtraFolderLaunches> {
  const parent = await mkdtemp(join(tmpdir(), 'extra-folder-launches-'));
  try {
    const launches: ExtraFolderLaunch[] = [];
    for (const shape of EXTRA_FOLDER_SHAPES) launches.push(await captureOne(shape, sidecar, parent));
    return { commit, sidecar, launches };
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}
