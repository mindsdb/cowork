/* Six Claude Code launches, both ways: each launch's arguments, environment
   keys and launch checks, through the real launcher and the real preflight,
   with the login shell, the CLI and the sidecar faked. A Codex tab's changes
   to the launch paths must leave all three as they were.

   This module imports only what 3cb4130c had, apart from types, which no
   run loads, so src/main/factory/claude-launch-both-ways.test.ts runs it at
   the head, and the same module ran once in an export of 3cb4130c (git
   archive, with this file copied in) to capture the base column in
   src/main/factory/__fixtures__/claude-launches-3cb4130c.json. */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ClaudeRelaunchAnswer, GoCheckAnswer } from '../../src/shared/factory-contract';
import type { LaunchCheck } from '../../src/shared/factory-launch-checks';
import type { LaunchResult, ResumeResult } from '../../src/shared/factory-launch';
import type { LaunchClient } from '../../src/main/factory/launch-client';
import type { ScreenRead } from '../../src/main/factory/claude-screen';
import { runLaunchPreflight } from '../../src/main/factory/launch-checks';
import {
  createFactoryLauncher, type FactoryLauncherDeps, type PtyHost, type PtyHostMessage, type PtyStartRequest,
} from '../../src/main/factory/launcher';
import { claudeConfigLocations, readClaudePermissionKeys } from '../../src/main/factory/permission-keys';
import type { TerminalWriteReceipt } from '../../src/main/factory/terminal-typing';

/* The launches: a first Start work launch, a Build launch on its branch, a
   go with "Ask in the Inbox for this agent" on and the Ask permission pick
   (`ask_first`, which a Codex tab reads and 3cb4130c's parse drops), a
   Claude Code below the versions the launch checks accept, and a relaunch
   after the process exited (`resume`) and after Cowork closed (`restore`). */
export const CLAUDE_LAUNCH_SHAPES = ['start_work', 'build', 'ask_first', 'old_claude_code', 'resume', 'restore'] as const;
export type ClaudeLaunchShape = (typeof CLAUDE_LAUNCH_SHAPES)[number];

/* One launch at a commit: how it ended, the launch checks the preflight
   gave, and the spawned `claude`'s arguments and environment keys, with
   the run's own folder written as <root>. */
export interface ClaudeLaunchCapture {
  readonly shape: ClaudeLaunchShape;
  readonly result: string;
  readonly checks: readonly LaunchCheck[];
  readonly args: readonly string[] | null;
  readonly envKeys: readonly string[] | null;
}

export interface ClaudeLaunchesCapture {
  readonly commit: string;
  readonly launches: readonly ClaudeLaunchCapture[];
}

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const HARNESS_SESSION = '6f1c1a52-0b7e-4d2a-9c33-0d8f1c2e7a44';
const VERSION = '2.1.337';
const OLD_VERSION = '2.1.250';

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

function goAnswer(shape: ClaudeLaunchShape): GoCheckAnswer {
  const build = shape === 'build';
  return {
    session_id: SESSION, launch_seq: 41, name: build ? 'build-12' : 'start-work-12', flow_agent: build ? 'build' : 'start_work',
    work_item_id: '00000012-0000-4000-8000-000000000012', harness: 'claude_code', launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'high',
    ultracode: false, mode: 'manual', permission_mode: shape === 'ask_first' ? 'default' : null, start_line: 'Start work item 12.',
    memory_md: '# Rules\n', auto_memory_directory: null, plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }], sideload_locked: false, hooks_locked: false,
    extra_folders: [], claude_trust: { trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [] }, library_folders: [], read_folders: [], ...(shape === 'ask_first' && { ask_first: true }),
  };
}

function relaunchAnswer(worktree: string, otherWorktree: string): ClaudeRelaunchAnswer {
  return {
    session_id: SESSION, launch_seq: 42, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
    harness: 'claude_code', harness_session_id: HARNESS_SESSION, cwd: worktree, worktree: 'wt_1', extra_dirs: [otherWorktree],
    model: 'claude-sonnet-5-5', effort: 'high', ultracode: false, resume_effort: 'high', resume_model: null, permission_pick: null,
    permission_mode: null, conversation_empty: false, memory_md: '# Rules\n', auto_memory_directory: null,
    plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }], tab_open: true, ports: {}, sideload_locked: false, hooks_locked: false,
    start_line: null, trust_step: false, ask_first: false, plan_approved: false, pick_hint: null, extra_folders: [], claude_trust: { trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [] }, library_folders: [], read_folders: [],
  };
}

function resultText(result: LaunchResult | ResumeResult): string {
  if (result.ok) return 'launched';
  const refusal = (result as { refusal?: { code: string; reason?: string } }).refusal;
  if (refusal) return refusal.reason ? `${refusal.code}: ${refusal.reason}` : refusal.code;
  return `refused: ${JSON.stringify(result)}`;
}

/* One shape's launch in a new folder under `parent`. */
async function captureOne(shape: ClaudeLaunchShape, parent: string): Promise<ClaudeLaunchCapture> {
  const root = await realpath(await mkdtemp(join(parent, 'launch-')));
  const worktree = join(root, 'worktree');
  const otherWorktree = join(root, 'other');
  const account = join(root, 'account');
  const env = { HOME: join(root, 'home'), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' };
  const version = shape === 'old_claude_code' ? OLD_VERSION : VERSION;
  const hosts: StartedHost[] = [];
  const checks: LaunchCheck[][] = [];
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
    goCheck: async () => ({ ok: true as const, answer: goAnswer(shape), target: { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'g' } }),
    relaunch: async () => ({ ok: true as const, answer: relaunchAnswer(worktree, otherWorktree) }),
    registerTokens: ok, revokeTokens: ok, launchFailed: ok, repairMcpShim: ok, setVisible: ok, putHostedTab: ok, hostedTabExit: ok,
    endSession: ok,
  };
  const deps: FactoryLauncherDeps = {
    installSendGate: () => {},
    client: client as unknown as LaunchClient,
    projectChecks: async () => [],
    preflight: async () => {
      const preflight = await runLaunchPreflight({
        coworkHome: account, sidecarHealthy: () => true,
        readShell: async () => ({ ok: true, shell: '/bin/zsh', env }),
        findClaude: () => '/nonexistent/claude',
        readVersion: async () => ({ ok: true, version }),
        helperInstalled: () => true, repairMcpShim: async () => true, reinstallHookShim: () => {},
      });
      checks.push([...preflight.checks]);
      return preflight;
    },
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
      answer: {
        setup: null,
        worktrees: [
          { worktreeId: 'wt_1', resourceId: 'res_1', path: worktree, commit: 'abc1234', sourceDirty: false, reused: false },
          { worktreeId: 'wt_2', resourceId: 'res_2', path: otherWorktree, commit: 'abc1234', sourceDirty: false, reused: false },
        ],
      },
    }),
    releaseWorktrees: async () => ({ skipped: null, removed: ['wt_1', 'wt_2'], error: null }),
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
    /* The lock is off in every cell here, so the launch passes both flags and never delivers. */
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
  if (shape === 'build') {
    result = await launcher.launch('ask_1', undefined, {
      expectedOpenedSeq: 7, branch: { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-fix-the-flaky-login-test' },
      branchApproval: {
        decision: 'start', opened_seq: 7, start_line: 'Build.', pick: { harness: 'claude_code', model: null, effort: null, ultracode: false },
        memory_level: null,
      },
    });
  } else if (shape === 'resume' || shape === 'restore') {
    result = await launcher.relaunch(SESSION, { intent: shape, announce: shape === 'resume', seq: 41 });
  } else {
    result = await launcher.launch('ask_1');
  }
  const start = hosts[0]?.started[0];
  try {
    if (trustCalls.length > 0) throw new Error(`the ${shape} launch read or recorded Claude Code folder trust: ${trustCalls.join('; ')}`);
    return {
      shape,
      result: resultText(result),
      checks: checks.at(-1) ?? [],
      args: start ? start.args.map((arg) => arg.split(root).join('<root>')) : null,
      envKeys: start ? Object.keys(start.env).sort() : null,
    };
  } finally {
    for (const host of hosts) host.hangUp();
  }
}

/* Every shape's launch at the commit this module runs in. */
export async function captureClaudeLaunches(commit: string): Promise<ClaudeLaunchesCapture> {
  const parent = await mkdtemp(join(tmpdir(), 'claude-launches-'));
  try {
    const launches: ClaudeLaunchCapture[] = [];
    for (const shape of CLAUDE_LAUNCH_SHAPES) launches.push(await captureOne(shape, parent));
    return { commit, launches };
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}
