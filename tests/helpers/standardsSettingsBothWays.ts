/* Claude Code's memory folder in a session's settings.json, both ways: a
   Claude Code launch, its Resume and its restore, and a Codex tab's launch
   and restore, through the real launcher and the real preflight, with the
   login shell, the CLIs and the sidecar faked. Each runs once with a memory
   folder in effect and once with none, and records each settings object
   desktop main handed to the session folder's write
   (buildSessionSettings in src/main/factory/session-settings.ts for Claude
   Code), with the run's own folder written as <root>.

   The faked sidecar answers go through the commit's own parsers
   (parseGoCheckAnswer and parseRelaunchAnswer). Each carries
   auto_memory_directory, the folder or null, which a commit from before
   that field drops.

   This module imports at run time only what e45d2fda7 had, apart from
   types, which no run loads. src/main/factory/standards-settings-both-ways.test.ts
   runs it at the head, and the same module, copied into an export of
   e45d2fda7 (git archive), captures the base column in
   src/main/factory/__fixtures__/standards-settings-e45d2fda7.json. */
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { StartHarness } from '../../src/shared/factory-contract';
import type { LaunchResult, ResumeResult } from '../../src/shared/factory-launch';
import type { CodexPermissionReading } from '../../src/shared/factory-permission';
import type { CodexLaunchConfig } from '../../src/main/factory/codex-config';
import type { LaunchClient } from '../../src/main/factory/launch-client';
import type { ScreenRead } from '../../src/main/factory/claude-screen';
import type { SessionFolderContents } from '../../src/main/factory/session-files';
import type { TerminalWriteReceipt } from '../../src/main/factory/terminal-typing';
import { parseGoCheckAnswer, parseRelaunchAnswer } from '../../src/main/factory/launch-client';
import { runLaunchPreflight } from '../../src/main/factory/launch-checks';
import {
  createFactoryLauncher, type CodexLaunchDeps, type FactoryLauncherDeps, type PtyHost, type PtyHostMessage, type PtyStartRequest,
} from '../../src/main/factory/launcher';
import { claudeConfigLocations, readClaudePermissionKeys } from '../../src/main/factory/permission-keys';

/* The launches.
   - claude_launch: a Claude Code Start work agent's first go, in one
     repository's worktree.
   - claude_resume: its Resume after the process exited (--resume).
   - claude_restore: its restore after Cowork closed (--resume).
   - codex_launch: a Codex tab's first go, with Cowork's hooks trusted.
   - codex_restore: a Codex tab's restore after Cowork closed (codex resume). */
export const SETTINGS_SHAPES = ['claude_launch', 'claude_resume', 'claude_restore', 'codex_launch', 'codex_restore'] as const;
export type SettingsShape = (typeof SETTINGS_SHAPES)[number];

/* The memory folder the sidecar's go and relaunch answers name: `none`
   sends auto_memory_directory null, and `folder` sends MEMORY_FOLDER. */
export const MEMORY_FOLDER_STATES = ['none', 'folder'] as const;
export type MemoryFolderState = (typeof MEMORY_FOLDER_STATES)[number];

/* The folder a `folder` answer names, as the capture writes it: a notes
   folder with a space in its name. Cowork never reads or writes inside it,
   so the run never makes it. */
export const MEMORY_FOLDER = '<root>/Claude Memory';

/* One write of the session folder: `write` for a launch's new folder
   (writeFolder), `rewrite` for a relaunch's folder (rewriteFolder). */
export interface CapturedFolderWrite {
  readonly kind: 'write' | 'rewrite';
  /* settings.json's object, with the run's own folder written as <root>. */
  readonly settings: SessionFolderContents['settings'];
}

/* One launch at a commit. */
export interface SettingsCase {
  readonly shape: SettingsShape;
  readonly memoryFolder: MemoryFolderState;
  readonly result: string;
  readonly writes: readonly CapturedFolderWrite[];
}

export interface StandardsSettingsCapture {
  readonly commit: string;
  readonly cases: readonly SettingsCase[];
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

function isCodex(shape: SettingsShape): boolean {
  return shape.startsWith('codex_');
}

/* The sidecar's go answer, as JSON, for the go check's request. */
function goBody(shape: SettingsShape, sessionId: string, memoryFolder: string | null): Record<string, unknown> {
  const codex = isCodex(shape);
  return {
    session_id: sessionId, launch_seq: 41, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
    harness: codex ? 'codex_tab' : 'claude_code', launch_mode: codex ? null : 'own_login',
    model: codex ? 'gpt-6-astra' : 'claude-sonnet-5-5', effort: 'high', ultracode: false, mode: 'manual', permission_mode: null,
    start_line: 'Start work item 12.', memory_md: '# Rules\n', auto_memory_directory: memoryFolder,
    plugin_skills: codex ? [] : [{ name: 'findings-format', markdown: '# Save your findings\n' }], sideload_locked: false, hooks_locked: false,
    extra_folders: [], library_folders: [], read_folders: [],
  };
}

/* The sidecar's relaunch answer, as JSON. */
function relaunchBody(shape: SettingsShape, sessionId: string, worktree: string, memoryFolder: string | null): Record<string, unknown> {
  const common = {
    session_id: sessionId, launch_seq: 42, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
    cwd: worktree, worktree: 'wt_1', extra_dirs: [], extra_folders: [], library_folders: [], read_folders: [], effort: 'high', resume_effort: 'high', ultracode: false,
    resume_model: null, permission_pick: null, permission_mode: null, conversation_empty: false, memory_md: '# Rules\n',
    auto_memory_directory: memoryFolder, tab_open: true, ports: {}, sideload_locked: false, hooks_locked: false,
    start_line: null, trust_step: false, ask_first: false, pick_hint: null,
  };
  if (isCodex(shape)) {
    return { ...common, harness: 'codex_tab', harness_session_id: CODEX_CONVERSATION, model: 'gpt-6-astra', plugin_skills: [] };
  }
  return {
    ...common, harness: 'claude_code', harness_session_id: CLAUDE_SESSION, model: 'claude-sonnet-5-5',
    plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n' }],
  };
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
async function captureOne(shape: SettingsShape, memoryFolder: MemoryFolderState, parent: string): Promise<SettingsCase> {
  const root = await realpath(await mkdtemp(join(parent, 'launch-')));
  const worktree = join(root, 'worktree');
  await mkdir(worktree, { recursive: true });
  const folder = memoryFolder === 'folder' ? join(root, 'Claude Memory') : null;
  const account = join(root, 'account');
  const env = { HOME: join(root, 'home'), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' };
  const hosts: StartedHost[] = [];
  const writes: CapturedFolderWrite[] = [];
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
      const answer = parseGoCheckAnswer(goBody(shape, request.session_id, folder), request.session_id, request.harness);
      if (!answer) throw new Error(`the ${shape} go answer did not parse`);
      return { ok: true as const, answer, target: { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'g' } };
    },
    relaunch: async (sessionId: string) => {
      const answer = parseRelaunchAnswer(relaunchBody(shape, sessionId, worktree, folder), sessionId);
      if (!answer) throw new Error(`the ${shape} relaunch answer did not parse`);
      return { ok: true as const, answer };
    },
    putHostedTab: ok, registerTokens: ok, revokeTokens: ok, launchFailed: ok, repairMcpShim: ok, setVisible: ok, hostedTabExit: ok, endSession: ok,
  };
  const codex: CodexLaunchDeps = {
    config: async (_env, named) => codexConfig(named !== null),
    checkoutTrust: async (_env, roots) => roots.map(() => 'trusted' as const),
    hookTrust: async () => 'trusted',
    installHeadersHelper: () => {},
    installShellHelper: () => {},
    writeRules: async () => ({ ok: true, written: true }),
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
    prepareWorktrees: async () => ({
      ok: true, shellFallback: null,
      answer: { setup: null, worktrees: [{ worktreeId: 'wt_1', resourceId: 'res_wt_1', path: worktree, commit: 'abc1234', sourceDirty: false, reused: false }] },
    }),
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
    writeFolder: async (_paths, contents) => {
      writes.push({ kind: 'write', settings: contents.settings });
      return { ok: true };
    },
    rewriteFolder: async (_paths, contents) => {
      writes.push({ kind: 'rewrite', settings: contents.settings });
      return { ok: true };
    },
    removeFolder: async () => {},
    /* The lock is off in every case here, so a Claude Code launch passes both flags and never delivers. */
    sideload: { codexSkills: async () => true, deliver: async () => 'local_entry', clear: async () => {}, reclaim: async () => {}, end: async () => {}, sweep: async () => {} },
    restoreWorktrees: async () => { throw new Error('every folder is in place'); },
    folderExists: async () => true,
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
    case 'claude_launch':
      result = await launcher.launch('ask_1');
      break;
    case 'claude_resume':
      result = await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 });
      break;
    case 'claude_restore':
      result = await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 });
      break;
    case 'codex_launch':
      result = await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
      break;
    case 'codex_restore':
      result = await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 });
      break;
  }
  const atRoot = (value: string) => value.split(root).join('<root>');
  try {
    if (trustCalls.length > 0) throw new Error(`the ${shape} launch read or recorded Claude Code folder trust: ${trustCalls.join('; ')}`);
    return {
      shape,
      memoryFolder,
      result: resultText(result),
      writes: writes.map(({ kind, settings }) => ({
        kind, settings: JSON.parse(atRoot(JSON.stringify(settings))) as SessionFolderContents['settings'],
      })),
    };
  } finally {
    for (const host of hosts) host.hangUp();
  }
}

/* Every shape's launch at the commit this module runs in, with a memory
   folder in effect and with none, in SETTINGS_SHAPES' order and `none`
   first. */
export async function captureStandardsSettings(commit: string): Promise<StandardsSettingsCapture> {
  const parent = await mkdtemp(join(tmpdir(), 'standards-settings-'));
  try {
    const cases: SettingsCase[] = [];
    for (const shape of SETTINGS_SHAPES) {
      for (const memoryFolder of MEMORY_FOLDER_STATES) cases.push(await captureOne(shape, memoryFolder, parent));
    }
    return { commit, cases };
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}
