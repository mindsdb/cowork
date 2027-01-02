import type { GitRoots, TrustWrite } from './claude-trust';
import type { ResumeSignal } from '../../shared/factory-resume';
import { inputScreen } from '../../../tests/helpers/claudeScreens';
import type { ClaudeTrust } from '../../shared/factory-contract';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import type { ProcessRow } from '../server-os';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi, type MockInstance } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import type { BranchCheckAnswer, BranchCreateAnswer, BranchTarget } from '../../shared/factory-branch';
import {
  AGENT_VIEW_PATH, CODEX_HOME_MAX_CHARS, CODEX_START_LINE_SHELL, FLOW_AGENTS, NO_CLAUDE_TRUST, STOP_OBSERVATION_PATH, type AgentViewRequest, type FlowAgent, type GoCheckAnswer,
  type GoCheckPick, type HostedTraySendAnswer, type NoCodeFlowAgent, type ClaudeRelaunchAnswer, type CodexRelaunchAnswer, type RelaunchRequest,
  type TrayReopenRequest, type WorktreeResource,
} from '../../shared/factory-contract';
import { WRITE_UNANSWERED_REASONS, type CodexCheckout, type HostedAgentInfo, type LaunchAnswer, type LaunchOptions, type ResumeResult } from '../../shared/factory-launch';
import type { LaunchCheck } from '../../shared/factory-launch-checks';
import type { ClaudePermissionMode, CodexPermissionReading } from '../../shared/factory-permission';
import { CLAUDE_AI_CONNECTOR_RULES, buildAskRules, readGate, writeAskRules } from './ask-rules';
import type { McpServerKey } from './permission-keys';
import { createAgentList, wireAgentList, type AgentListRun } from './agent-list';
import { codexTrustArgs } from './codex-args';
import type { CodexHookTrust } from './codex-hook-trust';
import { readCodexLaunchConfig, type CodexAskServer, type CodexFolderTrust, type CodexLaunchConfig, type CodexRefFolder, type CodexTabFolder } from './codex-config';
import { includedByCheckout, readGitBlob } from './git-read';
import type { BranchCreated, FactoryBranch } from './branch';
import type { ScreenRead, ScreenSnapshot } from './claude-screen';
import type { ClaudeHookSeen } from './cowork-hook';
import { ENTER_RECEIPT_WAIT_MS, ENTER_WRITE_WINDOW_MS } from './hook-relay';
import type { RestoreArm } from './restore-watch';
import type { LaunchPreflight } from './launch-checks';
import { hostedTelemetryEnvironment, readTelemetryChoice } from './telemetry-choice';
import { hostedClaudeConfigDir, mindshubConfigDir, prepareMindsHubConfig } from '../coding-resume';
import { anthropicTerminalClient, applyMindsHubEnvironment, MindsHubLaunchError } from '../coding-anthropic';
import {
  parseGoCheckAnswer, type EndSessionResult, type GoCheckResult, type LaunchClient, type MarkerRead, type QueuedGoAnswer, type RelaunchResult,
  type ReopenResult, type SidecarTarget,
} from './launch-client';
import {
  createFactoryLauncher,
  type CodexLaunchDeps,
  type FactoryLauncher,
  type FactoryLauncherDeps,
  type LauncherEvent,
  type LaunchRecovery,
  type PtyHost,
  type PtyHostMessage,
  type PtyStartRequest,
  type QueuedLaunch,
  type RestoreWatchUpdate,
} from './launcher';
import { claudeConfigLocations, diskConfigFiles, readClaudePermissionKeys, type ClaudePermissionKeys, type ConfigFiles } from './permission-keys';
import { fixtureScreens } from '../../../tests/helpers/claudeScreens';
import { createRedirectCounter } from './redirects';
import { createSendQueue, type SendQueue, type SendQueueSidecar } from './send-queue';
import { writeSessionFolder } from './session-files';
import { CARVE_OUTS, SEND_GATE_MATCHER, sendGateCommand, type SessionSettings } from './session-settings';
import type { TerminalWriteReceipt } from './terminal-typing';
import type { TranscriptMode } from './transcript-mode';
import { createTypingTurns } from './tray-send';
import type { PrepareResult, WorktreesResult } from './worktrees';
import type { SideloadDelivery } from './worktree-sideload';
import {
  WORKTREE_UNREACHABLE, type WorktreeAuthority, type WorktreeCall, type WorktreeHolder, type WorktreePreview, type WorktreeTarget,
} from '../../shared/factory-worktree';

const ACCOUNT_HOME = '/Users/me/Library/Application Support/Cowork/accounts/a1';
const WORKTREE = '/Users/me/.cowork/worktrees/wt_1';
const OTHER_WORKTREE = '/Users/me/.cowork/worktrees/wt_2';
/* Two of the Project's extra folders, as the sidecar resolved them. */
const NOTES = '/Users/me/notes';
const PROMPTS = '/Users/me/prompts';
const TARGET: SidecarTarget = { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'secret-1' };
const HOST_RECEIPT = { writtenAt: '2026-12-05T15:00:00.000Z' } as const;

/* claude answers the hang-up by exiting, as Claude Code does after its SessionEnd hooks. */
const EXITS_ON_HANG_UP = (host: FakeHost) => host.post({ type: 'exit', exitCode: 129 });
/* A claude that ignores the hang-up. */
const IGNORES_HANG_UP = () => {};

class FakeHost implements PtyHost {
  readonly started: PtyStartRequest[] = [];
  readonly written: string[] = [];
  readonly resized: Array<[number, number]> = [];
  hangUps = 0;
  stops = 0;
  private readonly listeners: Array<(message: PtyHostMessage) => void> = [];
  private readonly goneListeners: Array<() => void> = [];

  constructor(
    private readonly onStart: (host: FakeHost) => void = (host) => host.post({ type: 'started', pid: 4242 }),
    private readonly onHangUp: (host: FakeHost) => void = EXITS_ON_HANG_UP,
  ) {}

  start(request: PtyStartRequest): void {
    this.started.push(request);
    this.onStart(this);
  }
  write(data: string): void { this.written.push(data); }
  /* What the host answers Cowork's own writes, and the writes that took one. */
  receipt: TerminalWriteReceipt = HOST_RECEIPT;
  readonly receipted: string[] = [];
  /* The restore watch each receipted write armed, and the host's restore
     watch updates. */
  readonly arms: Array<RestoreArm | undefined> = [];
  /* The receipted writes the host was told are Cowork's Enter, and the
     time from which the host was to refuse each. */
  readonly enters: string[] = [];
  readonly enterBys: number[] = [];
  readonly restoreUpdates: RestoreWatchUpdate[] = [];
  writeWithReceipt(data: string, restore?: RestoreArm, enterBy?: number): Promise<TerminalWriteReceipt> {
    if (this.receipt !== false) this.written.push(data);
    this.receipted.push(data);
    this.arms.push(restore);
    if (enterBy !== undefined) {
      this.enters.push(data);
      this.enterBys.push(enterBy);
    }
    return Promise.resolve(this.receipt);
  }
  updateRestoreWatch(update: RestoreWatchUpdate): void { this.restoreUpdates.push(update); }
  resize(cols: number, rows: number): void { this.resized.push([cols, rows]); }
  /* What the host's screen mirror answers, none as no mirror, and the count
     of reads. */
  screen: ScreenSnapshot | null = null;
  screenReads = 0;
  readScreen(): Promise<ScreenRead> {
    this.screenReads += 1;
    return Promise.resolve(this.screen ? { kind: 'read', screen: this.screen } : { kind: 'unread', reason: 'no_mirror' });
  }
  hangUp(): void {
    this.hangUps += 1;
    this.onHangUp(this);
  }
  stop(): void { this.stops += 1; }
  onMessage(listener: (message: PtyHostMessage) => void): void { this.listeners.push(listener); }
  onGone(listener: () => void): void { this.goneListeners.push(listener); }

  post(message: PtyHostMessage): void {
    for (const listener of this.listeners) listener(message);
  }
  gone(): void {
    for (const listener of this.goneListeners) listener();
  }
}

/* A host whose receipts wait for a gate, as a slow pty would. A write
   waits for the gate set when it starts. */
class GatedHost extends FakeHost {
  constructor(public gate: Promise<void>) { super(); }
  override async writeWithReceipt(data: string, restore?: RestoreArm, enterBy?: number): Promise<TerminalWriteReceipt> {
    const receipt = super.writeWithReceipt(data, restore, enterBy);
    await this.gate;
    return receipt;
  }
}

/* Its overrides may pair an agent with the wrong work item. */
type GoCheckFields = Partial<GoCheckPick & { flow_agent: FlowAgent; work_item_id: string | null }>;

function yes(sessionId: string, overrides: GoCheckFields = {}): GoCheckAnswer {
  return {
    session_id: sessionId,
    launch_seq: 41,
    name: 'start-work-12',
    flow_agent: 'start_work',
    work_item_id: '00000012-0000-4000-8000-000000000012',
    harness: 'claude_code',
    launch_mode: 'own_login',
    model: 'claude-sonnet-5-5',
    effort: 'high',
    ultracode: false,
    mode: 'manual',
    permission_mode: null,
    start_line: 'Start work item 00000012.',
    memory_md: '# Rules\n',
    auto_memory_directory: null,
    plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }],
    sideload_locked: false,
    hooks_locked: false,
    extra_folders: [],
    claude_trust: NO_CLAUDE_TRUST,
    library_folders: [],
    read_folders: [],
    ...overrides,
  } as GoCheckAnswer;
}

const READY: LaunchPreflight = {
  checks: [],
  harnessVersion: '2.1.335',
  launch: { cliPath: '/Users/me/.local/bin/claude', tabEnv: { source: 'login_shell', env: { PATH: '/usr/bin', HOME: '/Users/me' } } },
};

const PREPARED: WorktreesResult = {
  ok: true,
  shellFallback: null,
  answer: {
    setup: null,
    worktrees: [
      { worktreeId: 'wt_1', resourceId: 'res_1', path: WORKTREE, commit: 'abc1234', sourceDirty: false, reused: false },
      { worktreeId: 'wt_2', resourceId: 'res_2', path: OTHER_WORKTREE, commit: 'def5678', sourceDirty: false, reused: false },
    ],
  },
};

const NO_KEYS: ClaudePermissionKeys = { settings: [], mcpServers: [], unreadable: [], managedElsewhereStopsHooks: false };

/* A Linear server the user configured, and one that is neither Linear nor
   GitHub, for the asks that follow the start mode. */
const LINEAR_KEY: McpServerKey = {
  name: 'linear', toolServer: 'linear', url: 'https://mcp.linear.app/mcp', command: null, argsNameLinearOrGitHub: false, source: { kind: 'user' },
};
const NOTION_KEY: McpServerKey = { ...LINEAR_KEY, name: 'notion', toolServer: 'notion', url: 'https://mcp.notion.com/mcp' };

/* The Linear and GitHub asks a written settings.json holds: its ask rules
   but the edit rules, which follow the folders (launchEditRules() in
   session-settings.ts), its PreToolUse entries but the send gate, which
   follows no start mode, the read gate, the second entry, and the
   disableAllHooks pin the read gate needs. */
function linearGitHubAsks(settings: SessionSettings | Record<string, never>) {
  const written = settings as SessionSettings;
  const entries = written.hooks.PreToolUse!.filter(({ matcher }) => matcher !== SEND_GATE_MATCHER);
  const [, gate] = entries;
  return {
    ask: written.permissions.ask.filter((rule) => !rule.startsWith('Edit(')), PreToolUse: entries.length, gate,
    disableAllHooks: gate === undefined ? undefined : written.disableAllHooks,
  };
}
const GATED_ASKS = { ask: writeAskRules(['linear']), PreToolUse: 2, gate: readGate(['linear']), disableAllHooks: false };
const EVERY_TOOL_ASKS = { ask: buildAskRules(['linear']), PreToolUse: 1, gate: undefined, disableAllHooks: undefined };

/* The conversation the first launch's row recorded. */
const HARNESS_ID = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
/* A Codex conversation id, which a relaunch's answer names for a resume by id. */
const CODEX_CONVERSATION = '019b1c2d-3e4f-7a5b-8c6d-0123456789ab';

function relaunched(overrides: Partial<ClaudeRelaunchAnswer> = {}): ClaudeRelaunchAnswer {
  return {
    session_id: '3b2f6a9e-1c44-4d5e-9e8a-000000000001',
    launch_seq: 42,
    name: 'start-work-12',
    flow_agent: 'start_work',
    work_item_id: '00000012-0000-4000-8000-000000000012',
    harness: 'claude_code',
    harness_session_id: HARNESS_ID,
    cwd: WORKTREE,
    worktree: 'wt_1',
    extra_dirs: [OTHER_WORKTREE],
    extra_folders: [],
    claude_trust: NO_CLAUDE_TRUST,
    library_folders: [],
    read_folders: [],
    model: 'claude-sonnet-5-5',
    effort: 'high',
    ultracode: false,
    resume_effort: 'high',
    resume_model: null,
    permission_pick: null,
    permission_mode: null,
    conversation_empty: false,
    memory_md: '# Rules\n',
    auto_memory_directory: null,
    plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }],
    sideload_locked: false,
    hooks_locked: false,
    tab_open: true,
    ports: {},
    start_line: null,
    trust_step: false,
    ask_first: false,
    plan_approved: false,
    pick_hint: null,
    ...overrides,
  };
}

/* The send a hosted reopen answers: a Claude Code writer's, still
   `proposed`, with the parts its reopened writer's prompt carries. */
function proposedSend(overrides: Partial<HostedTraySendAnswer> = {}): HostedTraySendAnswer {
  return {
    send_id: 'ts_1', session_id: SESSION, agent_name: 'build-12b', harness: 'claude_code', delivered: 'proposed', reason: null,
    writer_state: null, parts: [{ kind: 'typed', text: 'Notes on the intro (ts_1):' }, { kind: 'pasted', text: '\n> the intro' }],
    inline: true, asked_since_prompt: false, recent_prompts: [], ...overrides,
  };
}

/* The note the reader found again at a tray send's Reopen, which the reopen
   route carries. */
const FOUND = [{ note_id: 'tn_1', resolved_version: 3, line: 12 }];

function okCall<T>(value: T): WorktreeCall<T> {
  return { kind: 'ok', value };
}

/* A holder as the sidecar reports it: idle unless `busy`, idle since `since`. */
function holderState(sessionId: string | null, { busy = false, since = null as string | null } = {}): WorktreeHolder {
  return { held_by: sessionId && 'build-12', holder_session_id: sessionId, holder_busy: busy, holder_background: false, holder_state_since: since };
}

const HOLDER_CHANGED = { kind: 'refused', status: 409, error: 'holder_changed', detail: null } as const;

interface Harness {
  readonly deps: FactoryLauncherDeps;
  readonly client: { [K in keyof LaunchClient]: ReturnType<typeof vi.fn> };
  readonly hosts: FakeHost[];
  readonly events: LauncherEvent[];
  readonly statusChanges: string[];
  readonly order: string[];
  quitting: boolean;
}

interface HarnessOptions {
  readonly go?: (sessionId: string) => GoCheckResult;
  readonly preflight?: LaunchPreflight;
  readonly answer?: GoCheckFields;
  readonly prepared?: PrepareResult;
  readonly made?: (target: BranchTarget) => BranchCreated;
  readonly checked?: BranchCheckAnswer;
  readonly keys?: ClaudePermissionKeys;
  readonly host?: () => FakeHost;
  readonly relaunch?: (sessionId: string, body: RelaunchRequest, launchSeq: number) => RelaunchResult;
  readonly reopen?: (sessionId: string, body: TrayReopenRequest, launchSeq: number) => ReopenResult;
  readonly overrides?: Partial<FactoryLauncherDeps>;
  readonly gitRoots?: (folder: string) => GitRoots | null;
  /* The realpath trust roots compare and key by, the path itself when absent. */
  readonly trustRealpath?: (path: string) => Promise<string>;
  readonly trustWrite?: TrustWrite;
  /* Whether the sidecar serves CLAUDE_TRUST_WAIT_MARKER. */
  readonly trustWait?: MarkerRead;
  /* Claude Code's config as its read after the trust write finds it: the
     roots it already trusts, which each recorded write adds to, or
     `unreadable`. */
  readonly trustedRoots?: readonly string[] | 'unreadable';
  /* The sidecar's resume signal of the session, as Start again reads it. */
  readonly signal?: (sessionId: string) => ResumeSignal | null;
}

function harness(options: HarnessOptions = {}): Harness {
  const order: string[] = [];
  const hosts: FakeHost[] = [];
  const events: LauncherEvent[] = [];
  let uuid = 0;
  const ok = (step: string) => vi.fn(async () => { order.push(step); return { ok: true as const }; });
  const trustedRoots = new Set(options.trustedRoots === 'unreadable' ? [] : options.trustedRoots);
  const client = {
    previewWorktree: vi.fn(async (): Promise<WorktreeCall<WorktreePreview>> => okCall({ ...holderState(null), ports: {}, uncommitted: [] })),
    worktreeAuthority: vi.fn(async (): Promise<WorktreeCall<WorktreeAuthority>> => okCall({ ...holderState(null), authorized: true })),
    reacquireWorktree: vi.fn(async (): Promise<WorktreeCall<true>> => okCall(true as const)),
    engineOpening: vi.fn(async () => ({ flowAgent: 'start_work' as const, sessionId: null })),
    goCheck: vi.fn(async ({ session_id }: { session_id: string }) => {
      order.push('goCheck');
      return options.go ? options.go(session_id) : { ok: true as const, answer: yes(session_id, options.answer), target: TARGET };
    }),
    registerTokens: ok('registerTokens'),
    revokeTokens: ok('revokeTokens'),
    launchFailed: ok('launchFailed'),
    repairMcpShim: ok('repairMcpShim'),
    sideload: vi.fn(async () => null),
    setVisible: ok('setVisible'),
    putHostedTab: ok('putHostedTab'),
    hostedTabExit: ok('hostedTabExit'),
    endSession: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndSessionResult>>(async () => {
      order.push('endSession');
      return { ok: true };
    }),
    restorableTabs: vi.fn(async () => ({ ok: true as const, tabs: [] })),
    relaunch: vi.fn<LaunchClient['relaunch']>(async (sessionId, body, launchSeq) => {
      order.push('relaunch');
      return options.relaunch ? options.relaunch(sessionId, body, launchSeq) : { ok: true, answer: relaunched({ session_id: sessionId }) };
    }),
    reopen: vi.fn<LaunchClient['reopen']>(async (sessionId, body, launchSeq) => {
      order.push('reopen');
      return options.reopen ? options.reopen(sessionId, body, launchSeq)
        : { ok: true, answer: relaunched({ session_id: sessionId }), send: proposedSend() };
    }),
    servesMarker: vi.fn<LaunchClient['servesMarker']>(async () => (options.trustWait === undefined ? 'not_served' : options.trustWait)),
    resumeSignal: vi.fn<LaunchClient['resumeSignal']>(async (sessionId) => {
      order.push('resumeSignal');
      return options.signal ? options.signal(sessionId) : null;
    }),
  };
  const state: Harness = {
    client,
    hosts,
    events,
    statusChanges: [],
    order,
    quitting: false,
    deps: undefined as unknown as FactoryLauncherDeps,
  };
  const deps: FactoryLauncherDeps = {
    client: client as unknown as LaunchClient,
    preflight: async () => options.preflight ?? READY,
    projectChecks: vi.fn(async () => []),
    currentScope: () => 'account:org',
    generation: () => TARGET.generation,
    accountHome: () => ACCOUNT_HOME,
    sidecarPort: () => 47311,
    branch: {
      check: vi.fn<FactoryBranch['check']>(async () => options.checked ?? { ok: false as const, error: 'unavailable' as const }),
      create: vi.fn<FactoryBranch['create']>(async (target) => {
        order.push('makeBranch');
        return options.made ? options.made(target) : { ok: true as const, result: { branch: target.name, repositories: [] } };
      }),
    },
    prepareWorktrees: vi.fn(async () => { order.push('prepareWorktrees'); return options.prepared ?? PREPARED; }),
    releaseWorktrees: vi.fn(async () => { order.push('releaseWorktrees'); return { skipped: null, removed: ['wt_1'], error: null }; }),
    /* As mainCheckoutRoot() in launch-wiring.ts: null for the main checkout itself. */
    mainCheckoutRoot: vi.fn(async (folder: string) => (folder === '/Users/me/src/repo' ? null : '/Users/me/src/repo')),
    claudeTrust: {
      gitRoots: vi.fn<FactoryLauncherDeps['claudeTrust']['gitRoots']>(async (folder: string) => (options.gitRoots ? options.gitRoots(folder) : { kind: 'not_repository' })),
      realpath: vi.fn<FactoryLauncherDeps['claudeTrust']['realpath']>(options.trustRealpath ?? (async (path) => path)),
      record: vi.fn<FactoryLauncherDeps['claudeTrust']['record']>(async (_file: string, roots: readonly string[]) => {
        order.push('recordTrust');
        const written = options.trustWrite ?? { kind: 'recorded', roots };
        if (written.kind === 'recorded') for (const root of roots) trustedRoots.add(root);
        return written;
      }),
      files: {
        readText: vi.fn(async () => {
          if (options.trustedRoots === 'unreadable') throw Object.assign(new Error('EIO'), { code: 'EIO' });
          return JSON.stringify({ projects: Object.fromEntries([...trustedRoots].map((root) => [root, { hasTrustDialogAccepted: true }])) });
        }),
      },
    },
    readPermissionKeys: vi.fn(async () => options.keys ?? NO_KEYS),
    installSendGate: vi.fn<FactoryLauncherDeps['installSendGate']>(),
    telemetryChoice: vi.fn(async () => 'cowork' as const),
    settingsPredateStart: vi.fn(async () => false),
    writeFolder: vi.fn(async () => { order.push('writeFolder'); return { ok: true as const }; }),
    rewriteFolder: vi.fn<FactoryLauncherDeps['rewriteFolder']>(async () => { order.push('rewriteFolder'); return { ok: true }; }),
    removeFolder: vi.fn(async () => { order.push('removeFolder'); }),
    sideload: {
      codexSkills: vi.fn(async () => true),
      deliver: vi.fn<SideloadDelivery['deliver']>(async () => { order.push('sideloadDeliver'); return 'local_entry'; }),
      clear: vi.fn<SideloadDelivery['clear']>(async () => {}),
      reclaim: vi.fn<SideloadDelivery['reclaim']>(async () => {}),
      end: vi.fn<SideloadDelivery['end']>(async () => {}),
      sweep: vi.fn<SideloadDelivery['sweep']>(async () => {}),
    },
    restoreWorktrees: vi.fn<FactoryLauncherDeps['restoreWorktrees']>(async () => { order.push('restoreWorktrees'); return PREPARED; }),
    folderExists: vi.fn<FactoryLauncherDeps['folderExists']>(async () => true),
    realpath: vi.fn<FactoryLauncherDeps['realpath']>(async (path) => path),
    transcriptPermissionMode: vi.fn<FactoryLauncherDeps['transcriptPermissionMode']>(async () => ({ kind: 'none' })),
    mintTokens: () => ({ hooks: 'h'.repeat(43), mcp: 'm'.repeat(43), telemetry: 't'.repeat(43) }),
    newUuid: () => {
      uuid += 1;
      return `3b2f6a9e-1c44-4d5e-9e8a-${String(uuid).padStart(12, '0')}`;
    },
    redirects: {
      input: vi.fn(async () => []), forget: vi.fn(), pause: vi.fn(),
      promptInput: vi.fn(() => ({ kind: 'clear' as const })), keyAgeMs: vi.fn(() => Infinity), inputMark: vi.fn(() => 0),
      keysSince: vi.fn(() => false),
      coworkEnterRefused: vi.fn(), watchTakeBack: vi.fn(() => () => {}), resize: vi.fn(), submitHeld: vi.fn(() => false),
      stopKeysSince: vi.fn(() => false), userKeysSince: vi.fn(() => false), toolPending: vi.fn(() => false), pendingTools: vi.fn(() => ({ waiting: () => false, writerTurnEnded: vi.fn() })), hooksSeen: vi.fn(() => true), coworkEnterSent: vi.fn(),
      coworkWordsPressedOut: vi.fn(),
    },
    readEditorMode: vi.fn(async () => 'normal' as const),
    forkPtyHost: () => {
      order.push('fork');
      const host = options.host ? options.host() : new FakeHost();
      hosts.push(host);
      return host;
    },
    killProcessGroup: vi.fn(),
    signalWriter: vi.fn(() => true),
    writerGroupStopped: vi.fn(async () => true),
    quitting: () => state.quitting,
    emit: (event) => {
      if (event.type === 'status') state.statusChanges.push(event.sessionId);
      else events.push(event);
    },
    startTimeoutMs: 20,
    claudeExitWaitMs: 20,
    wallNow: () => Date.parse(HUNG_UP_AT),
    ...options.overrides,
  };
  (state as { deps: FactoryLauncherDeps }).deps = deps;
  return state;
}

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
/* The machine's clock when a quit hangs an agent up, as the harness's `wallNow` reads it. */
const HUNG_UP_AT = '2026-12-16T19:30:00.000Z';
/* The line a held plan's go carries, which is the sidecar's to word. */
const GO_LINE = 'Your plan is approved. Go on to Code.';
/* The effort and Ultracode a plan's restart starts the agent again on. */
const PICKS = { effort: 'high', ultracode: false } as const;

describe('Terminal status', () => {
  const missing = { hosted: null, starting: false, restarted: false };
  const prior: ResumeSignal = { launch_seq: 41, turn_seq: 42, hook_ready: false, harness_session_id: SESSION, state: 'done' };

  it('keeps a silent process live, then tells readers it exited without a replay while keeping Resume', async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ ...missing, hosted: launcher.agents()[0] });
    expect(h.statusChanges).toEqual([SESSION]);
    h.hosts[0].post({ type: 'exit', exitCode: 1 });
    expect(h.statusChanges).toEqual([SESSION, SESSION]);
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ ...missing, hosted: launcher.agents()[0], hasOutput: false });
    expect(launcher.agents()[0]).toMatchObject({ running: false, resumable: true });
    expect(launcher.page(SESSION, 0)?.items).toEqual([]);
  });

  it('shows a queued restore without holding the session or hiding the confirmed tab', async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    const release = launcher.queueRestore(SESSION);
    expect(h.statusChanges).toEqual([SESSION]);
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ ...missing, starting: true });
    expect(h.deps.settingsPredateStart).not.toHaveBeenCalled();
    expect(launcher.holdsSession(SESSION)).toBe(false);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(await launcher.agentStatus(SESSION, 42)).toEqual({ ...missing, hosted: launcher.agents()[0] });
    release();
    const alreadyLive = launcher.queueRestore(SESSION);
    expect((await launcher.agentStatus(SESSION)).starting).toBe(false);
    alreadyLive();
  });

  it('isolates queued restores across stores and sidecars and clears them on stop', async () => {
    let scope = 'one';
    let generation = 'first';
    const h = harness({ overrides: { currentScope: () => scope, generation: () => generation } });
    const launcher = createFactoryLauncher(h.deps);
    const old = launcher.queueRestore(SESSION);
    scope = 'two';
    expect(await launcher.agentStatus(SESSION)).toEqual(missing);
    scope = 'one';
    generation = 'second';
    expect(await launcher.agentStatus(SESSION)).toEqual(missing);
    const current = launcher.queueRestore(SESSION);
    old();
    expect(await launcher.agentStatus(SESSION)).toEqual({ ...missing, starting: true });
    await launcher.stopAll({ keepRows: true });
    expect(await launcher.agentStatus(SESSION)).toEqual(missing);
    current();
    expect(h.statusChanges).toEqual([SESSION, SESSION, SESSION]);
  });

  it('clears a waiting restore when skipped or ended, without notifying a different store', async () => {
    let scope = 'one';
    const h = harness({ overrides: { currentScope: () => scope } });
    const launcher = createFactoryLauncher(h.deps);
    const skipped = launcher.queueRestore(SESSION);
    scope = 'two';
    skipped();
    scope = 'one';
    expect(h.statusChanges).toEqual([SESSION]);
    expect(await launcher.agentStatus(SESSION)).toEqual(missing);
    const ended = launcher.queueRestore(SESSION);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(await launcher.agentStatus(SESSION)).toEqual(missing);
    ended();
    expect(h.statusChanges).toEqual([SESSION, SESSION, SESSION]);
  });

  it.each(['one', 'two'])('reports a hosted start before the go answers, then clears a refusal while viewing store %s', async (viewing) => {
    let scope = 'one';
    const h = harness({ overrides: { currentScope: () => scope } });
    let refuse!: () => void;
    h.client.goCheck.mockReturnValueOnce(new Promise((resolve) => {
      refuse = () => resolve({ ok: false, no: { kind: 'refused', code: 'go_changed' } });
    }));
    const launcher = createFactoryLauncher(h.deps);
    const launch = launcher.launch('ask_1');
    await vi.waitFor(() => expect(h.client.goCheck).toHaveBeenCalled());
    expect(h.statusChanges).toEqual([SESSION]);
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ ...missing, starting: true });
    expect(launcher.agents()).toEqual([]);
    expect(h.deps.settingsPredateStart).not.toHaveBeenCalled();
    scope = 'two';
    expect(await launcher.agentStatus(SESSION)).toEqual(missing);
    scope = viewing;
    refuse();
    expect((await launch).ok).toBe(false);
    expect(h.statusChanges).toEqual(viewing === 'one' ? [SESSION, SESSION] : [SESSION]);
    scope = 'one';
    expect(await launcher.agentStatus(SESSION)).toEqual(missing);
  });

  it('needs both prior local files and a hook or turn on the latest launch, and treats errors as unknown', async () => {
    const settingsPredateStart = vi.fn(async () => false);
    const h = harness({ signal: () => prior, overrides: { settingsPredateStart } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.agentStatus(SESSION)).toEqual(missing);
    expect(h.deps.settingsPredateStart).not.toHaveBeenCalled();
    expect(await launcher.agentStatus(SESSION, 41)).toEqual(missing);
    expect(h.deps.settingsPredateStart).toHaveBeenCalledWith(ACCOUNT_HOME, SESSION);
    expect(h.client.resumeSignal).not.toHaveBeenCalled();
    settingsPredateStart.mockResolvedValue(true);
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ ...missing, restarted: true });
    expect(h.client.resumeSignal).toHaveBeenCalledWith(SESSION, 1_000);
    expect(await launcher.agentStatus(SESSION, 40)).toEqual(missing);
    h.client.resumeSignal.mockResolvedValueOnce({ ...prior, turn_seq: 0, hook_ready: true, state: 'stopped' });
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ ...missing, restarted: true });
    for (const turn_seq of [40, 41]) {
      h.client.resumeSignal.mockResolvedValueOnce({ ...prior, turn_seq });
      expect(await launcher.agentStatus(SESSION, 41)).toEqual(missing);
    }
    h.client.resumeSignal.mockRejectedValueOnce(new Error('disconnected'));
    expect(await launcher.agentStatus(SESSION, 41)).toEqual(missing);
    settingsPredateStart.mockRejectedValueOnce(new Error('unreadable'));
    expect(await launcher.agentStatus(SESSION, 41)).toEqual(missing);
  });

  it.each(['currentScope', 'accountHome', 'generation'] as const)('skips the settings read without %s', async (key) => {
    const h = harness({ overrides: { [key]: () => null } });
    expect(await createFactoryLauncher(h.deps).agentStatus(SESSION, 41)).toEqual(missing);
    expect(h.deps.settingsPredateStart).not.toHaveBeenCalled();
  });

  it('drops an old signal if the account, home or sidecar changes during the read', async () => {
    let scope = 'one';
    let home = ACCOUNT_HOME;
    let generation = TARGET.generation;
    const settingsPredateStart = vi.fn(async () => true);
    const h = harness({ overrides: {
      currentScope: () => scope, accountHome: () => home, generation: () => generation, settingsPredateStart,
    } });
    const launcher = createFactoryLauncher(h.deps);
    settingsPredateStart.mockImplementationOnce(async () => { home = '/other'; return true; });
    expect(await launcher.agentStatus(SESSION, 41)).toEqual(missing);
    expect(h.client.resumeSignal).not.toHaveBeenCalled();
    h.client.resumeSignal.mockImplementationOnce(async () => { scope = 'two'; return prior; });
    expect(await launcher.agentStatus(SESSION, 41)).toEqual(missing);
    h.client.resumeSignal.mockImplementationOnce(async () => { generation = 'next'; return prior; });
    expect(await launcher.agentStatus(SESSION, 41)).toEqual(missing);
    h.client.resumeSignal.mockImplementationOnce(async () => {
      generation = TARGET.generation;
      await launcher.launch('ask_1');
      throw new Error('disconnected');
    });
    expect(await launcher.agentStatus(SESSION, 41)).toEqual(missing);
    expect(launcher.agents()).toHaveLength(1);
  });

  it.each(['settings', 'signal', 'disconnect'])('prefers a terminal that appeared during the status read (%s)', async (step) => {
    const settingsPredateStart = vi.fn(async () => true);
    const h = harness({ overrides: { settingsPredateStart } });
    const launcher = createFactoryLauncher(h.deps);
    if (step === 'settings') {
      settingsPredateStart.mockImplementationOnce(async () => { await launcher.launch('ask_1'); return true; });
    } else {
      h.client.resumeSignal.mockImplementationOnce(async () => {
        await launcher.launch('ask_1');
        if (step === 'disconnect') throw new Error('disconnected');
        return prior;
      });
    }
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ ...missing, hosted: launcher.agents()[0] });
    expect(launcher.agents()).toHaveLength(1);
    if (step === 'settings') expect(h.client.resumeSignal).not.toHaveBeenCalled();
  });
});

describe('Claude Code on MindsHub', () => {
  const configDir = '/Users/me/.cowork/claude-mindshub-config';
  function hosted() {
    const lease = { token: 'session-only', baseUrl: 'http://127.0.0.1:47311/api/v1/coding/anthropic',
      access: async () => 'active' as const, revoke: vi.fn(async () => {}) };
    const prepare = vi.fn<NonNullable<FactoryLauncherDeps['prepareHostedClaude']>>(async ({ env }) => ({
      lease, telemetryChoice: 'cowork', env: { ...env, ANTHROPIC_AUTH_TOKEN: lease.token, ANTHROPIC_BASE_URL: lease.baseUrl, CLAUDE_CONFIG_DIR: configDir },
    }));
    return { lease, prepare };
  }
  it("records Claude Code folder trust in the hosted tab's own config file, never the user's", async () => {
    const { prepare } = hosted();
    const h = harness({
      answer: { launch_mode: 'mindshub', project_id: 'project-1', claude_trust: { ...NO_CLAUDE_TRUST, trusted_resources: ['res_2'] } },
      gitRoots: (folder) => ({ kind: 'repository', topLevel: folder, commonDir: '/Users/me/src/repo/.git', gitDir: '/Users/me/src/repo/.git/worktrees/wt', backLink: `${folder}/.git` }),
      overrides: { prepareHostedClaude: prepare },
    });
    expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
    expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(`${configDir}/.claude.json`, ['/Users/me/src/repo']);
  });
  it.each(['claude-fable-5-2', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', null])(
    'passes the saved model %s and scopes permission settings to its project', async (model) => {
      const { prepare } = hosted();
      const h = harness({ answer: { launch_mode: 'mindshub', project_id: 'project-1', model }, overrides: { prepareHostedClaude: prepare } });
      const launcher = createFactoryLauncher(h.deps);
      expect((await launcher.launch('ask_1')).ok).toBe(true);
      const [{ args, env }] = h.hosts[0].started;
      expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION, cwd: WORKTREE }));
      expect(env).toMatchObject({ CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_AUTH_TOKEN: 'session-only' });
      expect(h.client.putHostedTab.mock.calls[0][1].claude_config_dir).toBe(configDir);
      expect(h.deps.readPermissionKeys).toHaveBeenCalledWith(expect.objectContaining({ env: expect.objectContaining({ CLAUDE_CONFIG_DIR: configDir }) }));
      if (model === null) expect(args).not.toContain('--model');
      else expect(args[args.indexOf('--model') + 1]).toBe(model);
    });
  it.each([
    { name: 'a hosted go while setup is still to come', hostedProjectId: 'project-1', unfinished: true, sent: true },
    { name: 'a hosted go once setup is done', hostedProjectId: 'project-1', unfinished: false, sent: false },
    { name: 'a go on the user\'s own sign-in', hostedProjectId: undefined, unfinished: true, sent: false },
  ])('says first_run_setup only for $name', async ({ hostedProjectId, unfinished, sent }) => {
    const { prepare } = hosted();
    const setup = vi.fn(async () => unfinished);
    const answer = hostedProjectId ? { launch_mode: 'mindshub', project_id: hostedProjectId } as const : {};
    const h = harness({ answer, overrides: { prepareHostedClaude: prepare, hostedSetupUnfinished: setup } });
    expect((await createFactoryLauncher(h.deps).launch('ask_1', undefined, { hostedProjectId })).ok).toBe(true);
    const body = h.client.goCheck.mock.calls[0][0];
    if (sent) expect(body.first_run_setup).toBe(true);
    else expect(body).not.toHaveProperty('first_run_setup');
    expect(setup).toHaveBeenCalledTimes(hostedProjectId ? 1 : 0);
  });

  it.each([
    { intent: 'restore' as const, unfinished: true },
    { intent: 'resume' as const, unfinished: true },
    { intent: 'restore' as const, unfinished: false },
  ])('says first_run_setup on a hosted $intent only while setup is still to come ($unfinished)', async ({ intent, unfinished }) => {
    const { prepare } = hosted();
    const answer = { launch_mode: 'mindshub', project_id: 'project-1' } as const;
    const h = harness({ answer, relaunch: () => ({ ok: true, answer: relaunched(answer) }),
      overrides: { prepareHostedClaude: prepare, hostedSetupUnfinished: async () => unfinished } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.relaunch(SESSION, { intent, seq: 41, announce: false, hostedProjectId: 'project-1' })).ok).toBe(true);
    const body = h.client.relaunch.mock.calls[0][1];
    if (unfinished) expect(body.first_run_setup).toBe(true);
    else expect(body).not.toHaveProperty('first_run_setup');
  });

  /* Entering Factory's resume of the coordinator and the Terminal's Resume
     type nothing, so only a confirmed Resume says its prompt follows. */
  it.each([[true, true], [undefined, false]])('says a prompt follows a resume only when one does (%s)', async (promptFollows, sent) => {
    const h = harness({ relaunch: () => ({ ok: true, answer: relaunched() }) });
    const launcher = createFactoryLauncher(h.deps);
    const current = () => true;
    expect((await launcher.relaunch(SESSION, { intent: 'resume', seq: 41, announce: false, confirmationCurrent: current, promptFollows })).ok).toBe(true);
    const body = h.client.relaunch.mock.calls[0][1];
    if (sent) expect(body.prompt_follows).toBe(true);
    else expect(body).not.toHaveProperty('prompt_follows');
  });

  it.each([[true, { quitting: true, exit_code: null, relaunching: true }], [undefined, { quitting: false, exit_code: null }]])(
    'closes a resume whose confirmation ended before its process started (prompt follows: %s)', async (promptFollows, exit) => {
      let current = true;
      const h = harness({ relaunch: () => { current = false; return { ok: true, answer: relaunched() }; } });
      const launcher = createFactoryLauncher(h.deps);
      expect(await launcher.relaunch(SESSION, { intent: 'resume', seq: 41, announce: false, confirmationCurrent: () => current, promptFollows }))
        .toMatchObject({ ok: false });
      expect(h.hosts).toHaveLength(0);
      expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, exit, 42);
    });

  it('asks nothing about setup on a relaunch that switches to the user\'s own sign-in', async () => {
    const setup = vi.fn(async () => true);
    const answer = { launch_mode: 'own_login', project_id: 'project-1', conversation_empty: true } as const;
    const h = harness({ answer, relaunch: () => ({ ok: true, answer: relaunched(answer) }), overrides: { hostedSetupUnfinished: setup } });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.relaunch(SESSION, { intent: 'resume', seq: 41, announce: false, launchMode: 'own_login', hostedProjectId: 'project-1' });
    expect(h.client.relaunch.mock.calls[0][1]).not.toHaveProperty('first_run_setup');
    expect(setup).not.toHaveBeenCalled();
  });

  it.each(['shell', 'personal profile', 'hosted profile', 'default'] as const)(
    'preserves the %s telemetry route on Start, cold Restore, and a stopped coordinator resume', async (source) => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'factory-hosted-telemetry-')));
      try {
        const projectId = 'project-1';
        const personalDir = join(root, 'personal');
        const hostedDir = hostedClaudeConfigDir(root);
        const projectDir = join(root, 'checkout');
        await Promise.all([personalDir, hostedDir, projectDir].map(dir => mkdir(dir, { recursive: true })));
        const exporter = { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp',
          OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example.test', OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc',
          OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=fixture-collector-credential' };
        if (source === 'personal profile' || source === 'hosted profile') {
          await writeFile(join(source === 'personal profile' ? personalDir : hostedDir, 'settings.json'),
            JSON.stringify({ env: { ...exporter, ...(source === 'personal profile' && { UNRELATED_SETTING: 'personal-only' }) } }));
        }
        const read = (tabEnv: Readonly<Record<string, string>>) => hostedTelemetryEnvironment({
          tabEnv, configDir: personalDir, managedDir: join(root, 'managed'), platform: 'linux',
        }, hostedDir);
        const answer = { launch_mode: 'mindshub', project_id: projectId } as const;
        const choice = source === 'default' ? 'cowork' : 'user_exporter';
        for (const intent of ['start', 'restore', 'resume'] as const) {
          const { lease } = hosted();
          const h = harness({ answer, relaunch: () => ({ ok: true, answer: relaunched(answer) }),
            preflight: { ...READY, launch: { cliPath: '/bin/claude', tabEnv: { source: 'login_shell',
              env: { PATH: '/usr/bin', ...(source === 'shell' && exporter) } } } },
            overrides: {
              telemetryChoice: async (env, id) => {
                if (id === projectId) return (await read(env)).choice;
                const personal = await readTelemetryChoice({ tabEnv: env, configDir: personalDir, managedDir: join(root, 'managed'), platform: 'linux' });
                if (!personal.ok) throw new Error('Could not read the personal test profile');
                return personal.choice;
              },
              prepareHostedClaude: async ({ env }) => {
                const dir = await prepareMindsHubConfig(root, projectDir, personalDir);
                const prepared = await read(env);
                applyMindsHubEnvironment(prepared.env, lease, dir, true);
                return { lease, env: prepared.env, telemetryChoice: prepared.choice };
              },
            },
          });
          const launcher = createFactoryLauncher(h.deps);
          const project = { hostedProjectId: projectId };
          let result;
          if (intent === 'start') result = await launcher.launch('ask_1', undefined, project);
          else if (intent === 'restore') result = await launcher.relaunch(SESSION, { intent, seq: 41, announce: false, ...project });
          else result = await launcher.resumeStopped(SESSION, { launchSeq: 41, harness: 'claude_code', ...project });
          const request = intent === 'start' ? h.client.goCheck.mock.calls[0][0] : h.client.relaunch.mock.calls[0][1];
          expect(request.telemetry).toBe(choice);
          expect(result.ok).toBe(true);
          const files = (intent === 'start' ? vi.mocked(h.deps.writeFolder) : vi.mocked(h.deps.rewriteFolder)).mock.calls[0][1];
          const spawned = h.hosts[0].started[0].env;
          const profile = JSON.parse(await readFile(join(spawned.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
          expect(spawned.UNRELATED_SETTING).toBeUndefined();
          if (source === 'default') {
            expect(files.settings.env).toMatchObject({ CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp',
              OTEL_EXPORTER_OTLP_ENDPOINT: expect.stringContaining('127.0.0.1:47311') });
          } else {
            expect({ ...spawned, ...profile.env, ...files.settings.env }).toMatchObject(exporter);
            expect(files.settings.env).not.toHaveProperty('OTEL_EXPORTER_OTLP_ENDPOINT');
          }
          if (source === 'personal profile') expect(profile.env).toBeUndefined();
          expect(JSON.stringify([files.settings, request])).not.toContain('fixture-collector-credential');
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  it('revokes on hosted terminal exit and ignores the old host closing after a replacement', async () => {
    const first = hosted();
    const replacement = hosted();
    const answer = { launch_mode: 'mindshub', project_id: 'project-1' } as const;
    const prepare = vi.fn(replacement.prepare).mockImplementationOnce(first.prepare);
    const h = harness({ answer, overrides: { prepareHostedClaude: prepare }, relaunch: () => ({ ok: true, answer: relaunched(answer) }) });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    h.hosts[0].post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(first.lease.revoke).toHaveBeenCalledOnce());
    expect(await launcher.relaunch(SESSION, { intent: 'resume', seq: 41, announce: true })).toEqual({ ok: true });
    h.hosts[0].gone();
    expect(replacement.lease.revoke).not.toHaveBeenCalled();
    h.hosts[1].post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(replacement.lease.revoke).toHaveBeenCalledOnce());
  });

  // The paired loopback runner supplies a fresh sidecar with a fixture issuer
  // and inference gateway. Only its synthetic desktop proof reaches the mint.
  const fixturePath = process.env.FACTORY_HOSTED_EXIT_FIXTURE;
  const nativeFetch = globalThis.fetch; // Captured before the test suite installs its per-test network guard.
  it.skipIf(!fixturePath)('rejects the exited process token over loopback within fifteen seconds', async () => {
    const fixture: { port: number; auth: string; proof: string; secret: string; result: string } =
      JSON.parse(await readFile(fixturePath!, 'utf8'));
    const headers = { Authorization: 'Bearer ' + fixture.auth, 'X-Cowork-Window-Proof': fixture.proof, 'X-Cowork-App-Secret': fixture.secret };
    const loopback = 'http://127.0.0.1:' + fixture.port;
    const requests = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (new URL(String(input)).origin !== loopback) throw new Error('Unexpected fixture destination');
      return nativeFetch(input, { ...init, redirect: 'error' });
    });
    const client = anthropicTerminalClient(() => fixture.port, () => headers, () => ({ accountId: 'operator', activeOrganizationId: 'team-a' }));
    const processes: ChildProcess[] = [];
    const exitedAt: number[] = [];
    const host = () => new FakeHost(terminal => {
      const child = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.once("end", () => process.exit(1));'], {
        env: terminal.started[0].env, stdio: ['pipe', 'ignore', 'ignore'],
      });
      const index = processes.push(child) - 1;
      child.once('spawn', () => terminal.post({ type: 'started', pid: child.pid! }));
      child.once('exit', code => {
        exitedAt[index] = performance.now();
        terminal.post({ type: 'exit', exitCode: code ?? 1 });
      });
    });
    const answer = { launch_mode: 'mindshub', project_id: 'project-1' } as const;
    const h = harness({ host, answer, relaunch: () => ({ ok: true, answer: relaunched(answer) }), overrides: {
      startTimeoutMs: 5_000,
      prepareHostedClaude: async ({ env, sessionId }) => {
        const lease = await client.mint(sessionId, sessionId);
        const hostedEnv = { ...env };
        applyMindsHubEnvironment(hostedEnv, lease, configDir, true);
        return { lease, env: hostedEnv, telemetryChoice: 'cowork' };
      },
    } });
    const launcher = createFactoryLauncher(h.deps);
    const status = async (i: number) => {
      const env = h.hosts[i].started[0].env;
      const response = await fetch(env.ANTHROPIC_BASE_URL + '/v1/messages', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2_000),
        headers: { Authorization: 'Bearer ' + env.ANTHROPIC_AUTH_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'fixture' }], max_tokens: 1 }),
      });
      await response.arrayBuffer();
      return response.status;
    };
    const exitToDenial = async (i: number) => {
      const exit = once(processes[i], 'exit');
      processes[i].stdin!.end();
      await exit;
      await vi.waitFor(async () => expect(await status(i)).toBe(401), { timeout: 15_000, interval: 25 });
      const ms = Math.ceil(performance.now() - exitedAt[i]);
      expect(ms).toBeLessThanOrEqual(15_000);
      return ms;
    };
    try {
      expect((await launcher.launch('ask_1')).ok).toBe(true);
      expect(await status(0)).toBe(200);
      const firstMs = await exitToDenial(0);
      expect(await launcher.relaunch(SESSION, { intent: 'resume', seq: 41, announce: true })).toEqual({ ok: true });
      h.hosts[0].gone(); // A delayed close from the first terminal.
      expect(await status(0)).toBe(401);
      expect(await status(1)).toBe(200);
      const replacementMs = await exitToDenial(1);
      await writeFile(fixture.result, JSON.stringify({ exit_to_401_ms: [firstMs, replacementMs], after_old_close: [401, 200] }));
    } finally {
      requests.mockRestore();
      for (const child of processes) if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }, 45_000);

  it('re-registers the inference digest after a restart and retires it across later credential changes and restarts', async () => {
    const { prepare, lease } = hosted();
    const h = harness({ answer: { launch_mode: 'mindshub', project_id: 'project-1' }, overrides: { prepareHostedClaude: prepare } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    const digest = h.client.registerTokens.mock.calls.at(-1)?.[2]?.inference;
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    await launcher.reregisterTokens();
    expect(h.client.registerTokens.mock.calls.at(-1)?.[2]?.inference).toBe(digest);
    await launcher.revokeInferenceAccess();
    expect(lease.revoke).toHaveBeenCalledOnce();
    expect(launcher.agents()[0]).toMatchObject({ mindsHubAccessEnded: true });
    await launcher.revokeInferenceAccess();
    await launcher.reregisterTokens();
    expect(h.client.registerTokens.mock.calls.at(-1)?.[2]).not.toHaveProperty('inference');
  });
  it('restores hooks before the credential handoff, then retries inference on the same store after a 403', async () => {
    vi.useFakeTimers();
    try {
      const { prepare, lease } = hosted();
      const h = harness({ answer: { launch_mode: 'mindshub', project_id: 'project-1' }, overrides: { prepareHostedClaude: prepare } });
      const launcher = createFactoryLauncher(h.deps);
      expect((await launcher.launch('ask_1')).ok).toBe(true);
      const hashes = h.client.registerTokens.mock.calls.at(-1)![2];
      const { inference, ...ordinary } = hashes;
      expect(inference).toMatch(/^[a-f0-9]{64}$/);
      h.client.registerTokens.mockClear();
      await launcher.reregisterTokens(true);
      expect(h.client.registerTokens).toHaveBeenLastCalledWith(SESSION, 41, ordinary);
      h.client.registerTokens.mockResolvedValueOnce({ ok: false, status: 403 }).mockResolvedValue({ ok: true });
      await launcher.reregisterInference();
      expect(h.client.registerTokens).toHaveBeenLastCalledWith(SESSION, 41, hashes);
      await vi.advanceTimersByTimeAsync(2001);
      expect(h.client.registerTokens.mock.calls.map(call => call[2])).toEqual([ordinary, hashes, hashes]);
      expect(lease.revoke).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the original inference token retired across an observed account switch and return', async () => {
    const { prepare, lease } = hosted();
    let scope = 'account:org';
    const h = harness({ answer: { launch_mode: 'mindshub', project_id: 'project-1' },
      overrides: { prepareHostedClaude: prepare, currentScope: () => scope } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    scope = 'account:other';
    await launcher.reregisterTokens();
    expect(lease.revoke).toHaveBeenCalledOnce();
    scope = 'account:org';
    await launcher.reregisterTokens();
    expect(h.client.registerTokens.mock.calls.at(-1)?.[2]).not.toHaveProperty('inference');
    expect(launcher.agents()[0]?.mindsHubAccessEnded).toBe(true);
  });

  it.each(['claude-fable-5-2', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', null])(
    'restores the conversation with a fresh capability and the saved model pick %s', async (model) => {
      const { prepare } = hosted();
      const answer = relaunched({ launch_mode: 'mindshub', project_id: 'project-1', resume_model: model, model });
      const h = harness({ relaunch: () => ({ ok: true, answer }), overrides: { prepareHostedClaude: prepare } });
      expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })).toEqual({ ok: true });
      expect(prepare).toHaveBeenCalledOnce();
      const [{ args, env }] = h.hosts[0].started;
      expect(flagValue(args, '--model')).toBe(model ?? undefined);
      expect(flagValue(args, '--resume')).toBe(answer.harness_session_id);
      expect(env).toMatchObject({ CLAUDE_CONFIG_DIR: configDir, ANTHROPIC_AUTH_TOKEN: 'session-only' });
      expect(h.client.putHostedTab.mock.calls[0][1].claude_config_dir).toBe(configDir);
    });

  it('restores a personal conversation under the profile recorded at its original spawn', async () => {
    const profile = process.cwd();
    const answer = relaunched({ launch_mode: 'own_login', claude_config_dir: profile });
    const h = harness({ preflight: MOVED_CONFIG, relaunch: () => ({ ok: true, answer }) });
    expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false }))
      .toEqual({ ok: true });
    expect(h.hosts[0].started[0].env.CLAUDE_CONFIG_DIR).toBe(profile);
    expect(h.deps.readPermissionKeys).toHaveBeenCalledWith(expect.objectContaining({
      env: expect.objectContaining({ CLAUDE_CONFIG_DIR: profile }),
    }));
    expect(h.client.putHostedTab.mock.calls[0][1].claude_config_dir).toBe(profile);
  });

  /* The environment the agent-list poll runs `claude agents --json` with, for
     the one agent `start` brings up. */
  async function stateCheckEnv(h: ReturnType<typeof harness>, start: (launcher: FactoryLauncher) => Promise<{ ok: boolean }>) {
    vi.useFakeTimers();
    try {
      const launcher = createFactoryLauncher(h.deps);
      expect((await start(launcher)).ok).toBe(true);
      const run = vi.fn<(claudePath: string, env: Readonly<Record<string, string>>) => Promise<AgentListRun>>(async () => ({ ok: true, stdout: '[]' }));
      const list = createAgentList({
        processes: () => launcher.claudeProcesses(), running: () => launcher.cliRunning(), run,
        connect: () => ({ origin: TARGET.origin, headers: {}, current: () => true }),
        fetch: vi.fn(async () => Response.json({ sessions: [] })), homeDir: '/Users/me',
      });
      list.update();
      await vi.advanceTimersByTimeAsync(5_000);
      h.hosts[0].post({ type: 'exit', exitCode: 0 });
      list.update();
      expect(run).toHaveBeenCalled();
      return run.mock.calls[0][1];
    } finally {
      vi.useRealTimers();
    }
  }

  it.each([
    ['a start', (launcher: FactoryLauncher) => launcher.launch('ask_1')],
    ['a restore', (launcher: FactoryLauncher) => launcher.relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })],
    ['a resume', (launcher: FactoryLauncher) => launcher.relaunch(SESSION, { intent: 'resume', seq: 41, announce: true })],
  ])("reads the agent's state with neither MindsHub's address nor its token after %s", async (_name, start) => {
    const { prepare, lease } = hosted();
    const answer = { launch_mode: 'mindshub', project_id: 'project-1' } as const;
    const h = harness({ answer, relaunch: () => ({ ok: true, answer: relaunched(answer) }), overrides: { prepareHostedClaude: prepare } });
    const env = await stateCheckEnv(h, start);
    expect(env).not.toHaveProperty('ANTHROPIC_BASE_URL');
    expect(env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
    expect(env.CLAUDE_CONFIG_DIR).toBe(configDir);
    expect(h.hosts[0].started[0].env).toMatchObject({
      ANTHROPIC_BASE_URL: lease.baseUrl, ANTHROPIC_AUTH_TOKEN: lease.token, CLAUDE_CONFIG_DIR: configDir,
    });
  });

  it("reads a personal sign-in agent's state with the address and token the user's own shell set", async () => {
    const own = { ANTHROPIC_BASE_URL: 'https://gateway.example.test', ANTHROPIC_AUTH_TOKEN: 'users-own' };
    const h = harness({ preflight: { ...READY, launch: { ...READY.launch!, tabEnv: { source: 'login_shell', env: { PATH: '/usr/bin', HOME: '/Users/me', ...own } } } } });
    expect(await stateCheckEnv(h, launcher => launcher.launch('ask_1'))).toMatchObject(own);
  });

  it('settles the previous process before retrying on personal sign-in and sends the explicit one-way choice', async () => {
    const { prepare, lease } = hosted();
    const importHostedTranscript = vi.fn(async () => {});
    const h = harness({ answer: { launch_mode: 'mindshub', project_id: 'project-1' },
      relaunch: () => ({ ok: true, answer: relaunched({ launch_mode: 'own_login', project_id: 'project-1' }) }),
      overrides: { prepareHostedClaude: prepare, importHostedTranscript } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    await launcher.revokeInferenceAccess();
    expect(await launcher.resumeMindsHub(SESSION, 'own_login')).toEqual({ ok: true });
    expect(h.hosts[0].hangUps).toBe(1);
    expect(h.hosts[1].started[0].env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
    expect(h.client.relaunch).toHaveBeenCalledWith(SESSION, expect.objectContaining({ intent: 'resume', launch_mode: 'own_login' }), 41);
    expect(lease.revoke).toHaveBeenCalledOnce();
  });

  it('leaves the queued messages of an agent whose MindsHub access ended to its next Resume when the relaunch is refused', async () => {
    const { prepare } = hosted();
    const agentEnded = vi.fn();
    const h = harness({ answer: { launch_mode: 'mindshub', project_id: 'project-1' },
      relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'branch_not_held', status: 409 } }),
      overrides: { prepareHostedClaude: prepare, agentEnded } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    await launcher.revokeInferenceAccess();
    agentEnded.mockClear();
    expect(await launcher.resumeMindsHub(SESSION, 'own_login')).toEqual({ ok: false, reason: 'branch_not_held' });
    expect(h.client.hostedTabExit).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ quitting: true, relaunching: true }), 41);
    expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, true);
    expect(launcher.comesBack(SESSION)).toBe(true);
  });

  it("restarts a running agent for its plan's go: ends the process with no ended card, resumes it, and hands the held go on", async () => {
    const heldPlanGo = vi.fn();
    const agentEnded = vi.fn();
    const go = { permission_mode: 'acceptEdits', line: GO_LINE, note: 'Keep the old flag.' } as const;
    const h = harness({
      relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1, permission_mode: 'plan', held_plan_go: go }) }),
      overrides: { heldPlanGo, agentEnded },
    });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: true, result: { ok: true } });
    expect(h.hosts[0].hangUps).toBe(1);
    expect(h.events.filter(event => event.type === 'exit')).toEqual([{ type: 'exit', sessionId: SESSION, exitCode: null, resumable: false }]);
    expect(agentEnded).not.toHaveBeenCalled();
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, expect.objectContaining({ intent: 'resume' }), 41);
    expect(flagValue(h.hosts[1].started[0].args, '--permission-mode')).toBe('acceptEdits');
    expect(heldPlanGo).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, launchSeq: 42, go });
  });

  /* The page reads Restarting from before the end, so the end never reads
     Ended, and the resumed launch keeps the line until its go typed. */
  it("puts the restart's picks on the agent's page before it ends the process, and carries them onto the launch that takes the go", async () => {
    const go = { permission_mode: 'acceptEdits', line: GO_LINE, note: null } as const;
    const made: { launcher?: FactoryLauncher; ended?: HostedAgentInfo } = {};
    const h = harness({
      relaunch: (_session, _body, seq) => {
        /* The ended launch, as the page reads it while the relaunch runs. */
        made.ended = made.launcher?.agents()[0];
        return { ok: true, answer: relaunched({ launch_seq: seq + 1, permission_mode: 'plan', held_plan_go: go }) };
      },
    });
    const launcher = createFactoryLauncher(h.deps);
    made.launcher = launcher;
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    h.events.length = 0;
    expect(await launcher.restartAgent(SESSION, 41, { effort: 'xhigh', ultracode: true })).toEqual({ ended: true, result: { ok: true } });
    expect(h.events.findIndex(event => event.type === 'relaunched')).toBeLessThan(h.events.findIndex(event => event.type === 'exit'));
    expect(made.ended).toMatchObject({ launchSeq: 41, running: false, planRestart: { effort: 'xhigh', ultracode: true } });
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 42, running: true, planRestart: { effort: 'xhigh', ultracode: true } });
    h.events.length = 0;
    launcher.planGoTyped(SESSION, 41);
    expect(launcher.agents()[0].planRestart).toEqual({ effort: 'xhigh', ultracode: true });
    expect(h.events).toEqual([]);
    launcher.planGoTyped(SESSION, 42);
    expect(launcher.agents()[0].planRestart).toBeNull();
    expect(h.events).toEqual([{ type: 'relaunched', sessionId: SESSION }]);
  });

  it("takes the restart's picks off once the go didn't type, and carries none onto a launch whose answer holds no go", async () => {
    const go = { permission_mode: 'acceptEdits', line: GO_LINE, note: null } as const;
    const h = harness({
      relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1, permission_mode: 'plan', held_plan_go: go }) }),
    });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: true, result: { ok: true } });
    launcher.planGoUntyped(SESSION, 42, GO_LINE);
    expect(launcher.agents()[0]).toMatchObject({ planRestart: null, untypedPlanGo: GO_LINE });
    const none = harness({ relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1 }) }) });
    const plain = createFactoryLauncher(none.deps);
    expect((await plain.launch('ask_1')).ok).toBe(true);
    expect(await plain.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: true, result: { ok: true } });
    expect(plain.agents()[0]).toMatchObject({ launchSeq: 42, planRestart: null });
  });

  it("takes the restart's picks off when the resumed launch exits before its go", async () => {
    const go = { permission_mode: 'acceptEdits', line: GO_LINE, note: null } as const;
    const h = harness({
      relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1, permission_mode: 'plan', held_plan_go: go }) }),
    });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: true, result: { ok: true } });
    expect(launcher.agents()[0].planRestart).toEqual(PICKS);
    h.events.length = 0;
    h.hosts[1].post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(launcher.agents()[0]).toMatchObject({ running: false, planRestart: null }));
    /* The page hears the line go before the exit. */
    expect(h.events.slice(0, 2)).toEqual([
      { type: 'relaunched', sessionId: SESSION }, { type: 'exit', sessionId: SESSION, exitCode: 1, resumable: true },
    ]);
  });

  it('hands no held go on, and keeps plan mode, for a relaunch whose answer carries none', async () => {
    const heldPlanGo = vi.fn();
    const h = harness({ relaunch: () => ({ ok: true, answer: relaunched({ permission_mode: 'plan' }) }), overrides: { heldPlanGo } });
    expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })).toEqual({ ok: true });
    expect(flagValue(h.hosts[0].started[0].args, '--permission-mode')).toBe('plan');
    expect(heldPlanGo).not.toHaveBeenCalled();
  });

  describe("ends a stopped coordinator's process", () => {
    const STOPPED = { session_id: SESSION, attempt_id: 'attempt-1', launch_seq: 41 };
    const signal = (fields: Partial<ResumeSignal> = {}): ResumeSignal => ({
      launch_seq: 41, turn_seq: 50, state: 'stopped', harness_session_id: 'conversation', hook_ready: true, ...fields,
    });
    async function stoppedTab(options: HarnessOptions = {}, screen = inputScreen('')) {
      const agentEnded = vi.fn();
      const h = harness({ signal: () => signal(), ...options, overrides: { agentEnded, ...options.overrides } });
      const launcher = createFactoryLauncher(h.deps);
      expect((await launcher.launch('ask_1')).ok).toBe(true);
      h.hosts[0].screen = screen;
      return { h, launcher, host: h.hosts[0], agentEnded };
    }

    it('answers once the process is gone, keeps its launch and folders for a Resume, and resumes its conversation', async () => {
      const { h, launcher, host, agentEnded } = await stoppedTab({
        relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1 }) }),
      });
      expect(await launcher.endStopped(STOPPED)).toBe('ended');
      expect(host.hangUps).toBe(1);
      expect(launcher.agents()[0]).toMatchObject({ launchSeq: 41, running: false, resumable: true });
      expect(h.client.hostedTabExit).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ quitting: true, relaunching: true }), 41);
      expect(h.client.endSession).not.toHaveBeenCalled();
      expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
      expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, true);
      expect(await launcher.endStopped(STOPPED)).toBe('gone');
      expect(await launcher.relaunch(SESSION, { intent: 'resume', seq: 41, announce: true })).toEqual({ ok: true });
      expect(launcher.agents()[0]).toMatchObject({ launchSeq: 42, running: true });
      expect(await launcher.endStopped(STOPPED)).toBe('gone');
      expect(h.hosts[1].hangUps).toBe(0);
    });

    it('keeps the process while the terminal holds text the user has not sent', async () => {
      const { launcher, host } = await stoppedTab({}, inputScreen('ask the build agent'));
      expect(await launcher.endStopped(STOPPED)).toBe('kept');
      expect(host.hangUps).toBe(0);
      expect(launcher.agents()[0].running).toBe(true);
    });

    it('ends it when the box holds only the start line of its launch or of its relaunch, which the stop put back', async () => {
      let launchSeq = 41;
      const { h, launcher } = await stoppedTab({
        signal: () => signal({ launch_seq: launchSeq }),
        relaunch: () => ({ ok: true, answer: relaunched({ launch_seq: 42, start_line: 'Start over.' }) }),
      }, inputScreen('Start work item 00000012.'));
      expect(await launcher.endStopped(STOPPED)).toBe('ended');
      expect(await launcher.relaunch(SESSION, { intent: 'resume', seq: 41, announce: true })).toEqual({ ok: true });
      launchSeq = 42;
      h.hosts[1].screen = inputScreen('Start over.');
      expect(await launcher.endStopped({ ...STOPPED, launch_seq: 42 })).toBe('ended');
    });

    it("ends it when the box holds only the send queue's last fixed line, and keeps the user's words after it", async () => {
      const line = 'Prepare work item 3f9a1c2e for Plan';
      const { launcher, host } = await stoppedTab({}, inputScreen(line + ' today'));
      launcher.typesFixedLine(SESSION, line);
      expect(await launcher.endStopped(STOPPED)).toBe('kept');
      host.screen = inputScreen(line);
      expect(await launcher.endStopped(STOPPED)).toBe('ended');
    });

    it('answers for a process already on its way out only once it is gone', async () => {
      const { launcher, host } = await stoppedTab({ host: () => new FakeHost(undefined, () => {}), overrides: { claudeExitWaitMs: 60_000 } });
      const ending = launcher.endStopped(STOPPED);
      await vi.waitFor(() => expect(host.hangUps).toBe(1));
      const answered = vi.fn();
      const second = launcher.endStopped(STOPPED).then(answered);
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(answered).not.toHaveBeenCalled();
      host.post({ type: 'exit', exitCode: 129 });
      await second;
      expect(answered).toHaveBeenCalledExactlyOnceWith('gone');
      expect(await ending).toBe('ended');
    });

    it.each(['the window comes to hold an Enter', 'Cowork quits'])('waits when %s while it reads the screen', async (change) => {
      let quitting = false;
      const { h, launcher, host } = await stoppedTab({ overrides: { quitting: () => quitting } });
      const read = host.readScreen.bind(host);
      const reads = vi.spyOn(host, 'readScreen').mockImplementation(() => {
        if (change === 'Cowork quits') quitting = true;
        else vi.mocked(h.deps.redirects.submitHeld).mockReturnValue(true);
        return read();
      });
      expect(await launcher.endStopped(STOPPED)).toBe('later');
      expect(reads).toHaveBeenCalledOnce();
      expect(host.hangUps).toBe(0);
    });

    it.each<[string, HarnessOptions]>([
      ['the sidecar no longer reads it stopped', { signal: () => signal({ state: 'working' }) }],
      ['the sidecar names a newer launch', { signal: () => signal({ launch_seq: 42 }) }],
      ['the sidecar does not answer', { signal: () => null }],
    ])('waits when %s', async (_name, options) => {
      const { launcher, host } = await stoppedTab(options);
      expect(await launcher.endStopped(STOPPED)).toBe('later');
      expect(host.hangUps).toBe(0);
    });

    it("waits after the user's Enter until its turn would have shown, and during one the window holds", async () => {
      let at = 1_000_000;
      const { h, launcher, host } = await stoppedTab({ overrides: { now: () => at } });
      launcher.write(SESSION, 'go on\r', 41);
      await vi.waitFor(() => expect(host.written).toContain('go on\r'));
      expect(await launcher.endStopped(STOPPED)).toBe('later');
      at += 10_000;
      vi.mocked(h.deps.redirects.submitHeld).mockReturnValueOnce(true);
      expect(await launcher.endStopped(STOPPED)).toBe('later');
      expect(host.hangUps).toBe(0);
      expect(await launcher.endStopped(STOPPED)).toBe('ended');
    });
  });

  it("restarts a running agent on the window's saved picks: its page reads Restarting from before the end, and the new launch takes them with no line", async () => {
    const agentEnded = vi.fn();
    const made: { launcher?: FactoryLauncher; ended?: HostedAgentInfo } = {};
    const h = harness({
      relaunch: (_session, _body, seq) => {
        made.ended = made.launcher?.agents()[0];
        return { ok: true, answer: relaunched({ launch_seq: seq + 1, model: 'claude-opus-5-5', resume_model: 'claude-opus-5-5', effort: 'low', resume_effort: 'low', ultracode: true }) };
      },
      overrides: { agentEnded },
    });
    const launcher = createFactoryLauncher(h.deps);
    made.launcher = launcher;
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    h.events.length = 0;
    expect(await launcher.restartForPicks(SESSION, 41)).toEqual({ ended: true, result: { ok: true } });
    expect(h.hosts[0].hangUps).toBe(1);
    expect(agentEnded).not.toHaveBeenCalled();
    expect(h.events.findIndex(event => event.type === 'relaunched')).toBeLessThan(h.events.findIndex(event => event.type === 'exit'));
    expect(made.ended).toMatchObject({ launchSeq: 41, running: false, picksRestart: true });
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, expect.objectContaining({ intent: 'resume', for_picks: true }), 41);
    expect(flagValue(h.hosts[1].started[0].args, '--model')).toBe('claude-opus-5-5');
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 42, running: true, model: 'claude-opus-5-5', effort: 'low', ultracode: true });
    expect(launcher.agents()[0].picksRestart).toBeUndefined();
  });

  it('takes Restarting off the page when the restart for saved picks starts nothing, and ends no other launch', async () => {
    const h = harness({ relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'branch_not_held', status: 409 } }) });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    for (const seq of [40, 42]) expect(await launcher.restartForPicks(SESSION, seq)).toEqual({ ended: false, result: { ok: false, reason: 'not_found' } });
    expect(h.hosts[0].hangUps).toBe(0);
    expect(await launcher.restartForPicks(SESSION, 41)).toMatchObject({ ended: true, result: { ok: false } });
    expect(launcher.agents()[0]).toMatchObject({ running: false });
    expect(launcher.agents()[0].picksRestart).toBeUndefined();
  });

  it("keeps the mode the agent is in from its main thread's hooks, and a restart comes back in it", async () => {
    const h = harness({ relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1, permission_pick: 'default', permission_mode: 'default' }) }) });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    h.events.length = 0;
    const hook: ClaudeHookSeen = {
      event: 'PreToolUse', notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null,
      toolCall: null, agentId: 'a1', startedAt: 900, promptHead: null, permissionMode: 'plan', peerPrompt: false,
    };
    launcher.claudeHook(SESSION, hook);
    expect(launcher.agents()[0].currentMode).toBeUndefined();
    launcher.claudeHook(SESSION, { ...hook, agentId: null, permissionMode: 'auto' });
    launcher.claudeHook(SESSION, { ...hook, agentId: null, permissionMode: null });
    launcher.claudeHook(SESSION, { ...hook, agentId: null, permissionMode: 'auto' });
    expect(launcher.agents()[0].currentMode).toBe('auto');
    /* The page reads the agent again once, for the one change. */
    expect(h.events).toEqual([{ type: 'relaunched', sessionId: SESSION }]);
    await launcher.restartForPicks(SESSION, 41);
    expect(flagValue(h.hosts[1].started[0].args, '--permission-mode')).toBe('auto');
  });

  /* Real timers: 250 ms, then the footer's reads after each of two keys (MODE_READ_WAITS_MS, 1.5 s in all), which a
     busy runner stretches past the default 5 s. */
  it("reads the mode off the footer after the user's Shift+Tab, which fires no hook, and again at a later key while no footer showed", async () => {
    const auto = (await fixtureScreens()).find(replayed => replayed.label === 'auto-idle-empty')!.screen;
    const h = harness({});
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    const reads = h.hosts[0].screenReads;
    launcher.write(SESSION, 'x');
    await new Promise(resolve => { setTimeout(resolve, 250); });
    expect(h.hosts[0].screenReads).toBe(reads);
    launcher.write(SESSION, '\x1b[Z');
    await vi.waitFor(() => { expect(h.hosts[0].screenReads).toBe(reads + 3); }, 4_000);
    expect(launcher.agents()[0].currentMode).toBeUndefined();
    h.hosts[0].screen = auto;
    launcher.write(SESSION, '\r');
    await vi.waitFor(() => { expect(launcher.agents()[0].currentMode).toBe('auto'); });
  }, 15_000);

  it('refuses to restart an agent this store does not run, and a launch its tab is not on', async () => {
    const none = harness({});
    expect(await createFactoryLauncher(none.deps).restartAgent(SESSION, 41, PICKS)).toEqual({ ended: false, result: { ok: false, reason: 'not_found' } });
    expect(none.client.relaunch).not.toHaveBeenCalled();
    const h = harness({});
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    for (const seq of [40, 42]) expect(await launcher.restartAgent(SESSION, seq, PICKS)).toEqual({ ended: false, result: { ok: false, reason: 'not_found' } });
    expect(h.hosts[0].hangUps).toBe(0);
    expect(h.client.relaunch).not.toHaveBeenCalled();
  });

  /* A launched agent whose process then exited alone. */
  async function exitedTab() {
    const h = harness({});
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    h.hosts[0].post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    return { h, launcher };
  }

  it('ends the process once for two restarts of the same launch, and refuses one whose process already exited', async () => {
    const h = harness({ relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1 }) }) });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    const [first, second] = await Promise.all([launcher.restartAgent(SESSION, 41, PICKS), launcher.restartAgent(SESSION, 41, PICKS)]);
    expect([first, second]).toEqual([{ ended: true, result: { ok: true } }, { ended: false, result: { ok: false, reason: 'not_found' } }]);
    expect(h.hosts[0].hangUps).toBe(1);
    expect(h.client.relaunch).toHaveBeenCalledOnce();
    /* The new launch runs, and the old launch's key ends nothing of it. */
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: false, result: { ok: false, reason: 'not_found' } });
    expect(h.hosts[1].hangUps).toBe(0);
    const exited = await exitedTab();
    expect(await exited.launcher.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: false, result: { ok: false, reason: 'not_found' } });
    expect(exited.h.client.relaunch).not.toHaveBeenCalled();
  });

  /* The restart ends the process first, so a relaunch that then starts none
     would leave a stopped tab with no way back in this run. */
  it.each<[string, HarnessOptions, ResumeResult]>([
    ['the sidecar refuses', { relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'not_resumable', status: 409 } }) }, { ok: false, reason: 'not_resumable' }],
    ['writes no files after the sidecar answered', {
      relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1 }) }),
      overrides: { rewriteFolder: vi.fn<FactoryLauncherDeps['rewriteFolder']>(async () => ({ ok: false, reason: 'write_failed', detail: 'disk full' })) },
    }, { ok: false, reason: 'files_failed' }],
  ])("leaves an agent whose restart's relaunch %s with Resume, as one whose process exited alone", async (_name, options, refusal) => {
    const agentEnded = vi.fn();
    const h = harness({ ...options, overrides: { ...options.overrides, agentEnded } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: true, result: refusal });
    expect(h.hosts[0].hangUps).toBe(1);
    expect(h.events.filter(event => event.type === 'exit')).toEqual([
      { type: 'exit', sessionId: SESSION, exitCode: null, resumable: false },
      { type: 'exit', sessionId: SESSION, exitCode: null, resumable: true },
    ]);
    expect(launcher.agents()[0]).toMatchObject({ sessionId: SESSION, running: false, resumable: true, planRestart: null });
    expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, true);
  });

  it("leaves an agent whose restart's relaunch threw with Resume, and passes the error on", async () => {
    const agentEnded = vi.fn();
    const h = harness({ overrides: { agentEnded } });
    h.client.relaunch.mockRejectedValueOnce(new Error('socket closed'));
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    await expect(launcher.restartAgent(SESSION, 41, PICKS)).rejects.toThrow('socket closed');
    expect(h.hosts[0].hangUps).toBe(1);
    expect(launcher.agents()[0]).toMatchObject({ sessionId: SESSION, running: false, resumable: true, planRestart: null });
    expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, true);
  });

  it("resumes an agent whose restart failed, and hands the held go its relaunch answers on", async () => {
    const heldPlanGo = vi.fn();
    const go = { permission_mode: 'acceptEdits', line: GO_LINE, note: null } as const;
    const h = harness({ overrides: { heldPlanGo } });
    h.client.relaunch.mockResolvedValueOnce({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toMatchObject({ ended: true, result: { ok: false } });
    const stopped = launcher.agents()[0];
    expect(stopped).toMatchObject({ launchSeq: 41, running: false, resumable: true });
    h.client.relaunch.mockResolvedValueOnce({ ok: true, answer: relaunched({ launch_seq: 42, permission_mode: 'plan', held_plan_go: go }) });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: stopped.launchSeq! })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'resume' }), 41);
    expect(heldPlanGo).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, launchSeq: 42, go });
    /* The user's Resume is no restart of Cowork's, so its page says nothing of one. */
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 42, running: true, planRestart: null });
  });

  it.each([true, false])("tells a Resume whose prompt would follow (%s) that the launch takes an approved plan's go", async promptFollows => {
    const heldPlanGo = vi.fn();
    const go = { permission_mode: 'acceptEdits', line: GO_LINE, note: null } as const;
    const h = harness({
      relaunch: () => ({ ok: true, answer: relaunched({ permission_mode: 'plan', held_plan_go: go }) }), overrides: { heldPlanGo },
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41, ...(promptFollows && { promptFollows }) }))
      .toEqual({ ok: true, ...(promptFollows && { heldGo: true }) });
    expect(heldPlanGo).toHaveBeenCalledOnce();
  });

  it('offers no Resume after a failed restart of an agent the user ended meanwhile', async () => {
    const agentEnded = vi.fn();
    /* The relaunch's answer ends the agent through the launcher made below. */
    const made: { launcher?: FactoryLauncher } = {};
    const h = harness({
      relaunch: () => {
        void made.launcher?.end(SESSION, []);
        return { ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } };
      },
      overrides: { agentEnded },
    });
    const launcher = createFactoryLauncher(h.deps);
    made.launcher = launcher;
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toMatchObject({ ended: true, result: { ok: false } });
    expect(h.events.filter(event => event.type === 'exit' && event.resumable)).toEqual([]);
    expect(agentEnded).not.toHaveBeenCalledWith(SESSION, true);
  });

  it("shows a plan's go that was not typed on the launch it was for, while that launch runs", async () => {
    const h = harness({ relaunch: (_session, _body, seq) => ({ ok: true, answer: relaunched({ launch_seq: seq + 1 }) }) });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: true, result: { ok: true } });
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 42, untypedPlanGo: null });
    h.events.length = 0;
    launcher.planGoUntyped(SESSION, 41, 'A go for the launch before.');
    expect(launcher.agents()[0].untypedPlanGo).toBeNull();
    expect(h.events).toEqual([]);
    launcher.planGoUntyped(SESSION, 42, `${GO_LINE}\n\nKeep the old flag.`);
    expect(launcher.agents()[0].untypedPlanGo).toBe(`${GO_LINE}\n\nKeep the old flag.`);
    expect(h.events).toEqual([{ type: 'relaunched', sessionId: SESSION }]);
    const exited = await exitedTab();
    exited.launcher.planGoUntyped(SESSION, 41, GO_LINE);
    expect(exited.launcher.agents()[0].untypedPlanGo).toBeUndefined();
  });

  it('imports a named hosted conversation before the first personal PTY and neither mints nor injects inference access', async () => {
    const { prepare } = hosted();
    const imported = vi.fn(async () => {});
    const answer = relaunched({ launch_mode: 'own_login', project_id: 'project-1' });
    const h = harness({ relaunch: () => ({ ok: true, answer }), overrides: { prepareHostedClaude: prepare, importHostedTranscript: imported } });
    expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'resume', seq: 41, announce: true })).toEqual({ ok: true });
    expect(imported).toHaveBeenCalledWith(expect.objectContaining({ cwd: answer.cwd, harnessSessionId: answer.harness_session_id }));
    expect(prepare).not.toHaveBeenCalled();
    expect(h.hosts[0].started[0].env).not.toHaveProperty('ANTHROPIC_BASE_URL');
    expect(flagValue(h.hosts[0].started[0].args, '--resume')).toBe(answer.harness_session_id);
  });

  it('preserves the localized hold code before any restore mint or process start', async () => {
    const { prepare } = hosted();
    const h = harness({ relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'mindshub_cost_records_pending', status: 409 } }),
      overrides: { prepareHostedClaude: prepare } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', seq: 41, announce: false }))
      .toEqual({ ok: false, reason: 'mindshub_unavailable', detail: 'mindshub_cost_records_pending' });
    expect(launcher.mindsHubNotices()[0]?.reason).toBe('mindshub_cost_records_pending');
    expect(prepare).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(0);
  });

  it.each(['mindshub', 'own_login'] as const)('keeps restore and the chosen %s payer after a failed personal import', async payer => {
    const { prepare } = hosted();
    const importHostedTranscript = vi.fn(async () => {}).mockRejectedValueOnce(new MindsHubLaunchError('Transcript unavailable.'));
    const h = harness({
      relaunch: (_session, body, seq) => body.launch_mode === 'own_login'
        ? { ok: true, answer: relaunched({ launch_seq: seq + 1, launch_mode: 'own_login', project_id: 'project-1' }) }
        : { ok: false, no: { kind: 'refused', code: 'mindshub_cost_records_pending', status: 409 } },
      overrides: { prepareHostedClaude: prepare, importHostedTranscript },
    });
    const launcher = createFactoryLauncher(h.deps);
    const held = { ok: false, reason: 'mindshub_unavailable', detail: 'mindshub_cost_records_pending' };
    expect(await launcher.relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })).toEqual(held);
    expect(await launcher.resumeMindsHub(SESSION, 'mindshub')).toEqual(held);
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'restore', launch_mode: 'mindshub' }), 41);

    expect(await launcher.resumeMindsHub(SESSION, 'own_login')).toMatchObject({ ok: false, detail: 'Transcript unavailable.' });
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'restore', launch_mode: 'own_login' }), 41);
    expect(launcher.mindsHubNotices()).toEqual([{ sessionId: SESSION, launchSeq: 42, launchMode: 'own_login', reason: 'Transcript unavailable.' }]);
    expect(h.hosts).toHaveLength(0);
    expect(await launcher.resumeMindsHub(SESSION, payer)).toEqual(payer === 'mindshub' ? held : { ok: true });
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'restore', launch_mode: payer }), 42);
    expect(h.hosts).toHaveLength(payer === 'mindshub' ? 0 : 1);
    expect(prepare).not.toHaveBeenCalled();
  });

  /* A hosted tab's Claude Code reads its own CLAUDE_CONFIG_DIR under the
     account home, which the MindsHub environment sets, and not the shell's
     CLAUDE_CONFIG_DIR or CLAUDE_CODE_PLUGIN_CACHE_DIR, which it drops. A
     Library folder that holds the shell's config folders therefore stops a
     tab on the user's own sign-in, at a go and at a restore, but launches a
     hosted tab. */
  it('checks a hosted tab against its own config folder, and an own-login tab against the shell’s', async () => {
    const { prepare } = hosted();
    const library = ['/Users/me/notes'];
    const preflight: LaunchPreflight = { ...READY, launch: { cliPath: '/Users/me/.local/bin/claude', tabEnv: { source: 'login_shell', env: {
      PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/notes/claude', CLAUDE_CODE_PLUGIN_CACHE_DIR: '/Users/me/notes/plugins',
    } } } };
    const overlap = { libraryFolder: '/Users/me/notes', configFolder: '/Users/me/notes/claude' };
    const hostedAnswer = { launch_mode: 'mindshub', project_id: 'project-1', library_folders: library } as const;
    const go = harness({ answer: hostedAnswer, preflight, overrides: { prepareHostedClaude: prepare } });
    expect((await createFactoryLauncher(go.deps).launch('ask_1')).ok).toBe(true);
    expect(go.hosts).toHaveLength(1);
    const restored = harness({
      relaunch: () => ({ ok: true, answer: relaunched(hostedAnswer) }), preflight, overrides: { prepareHostedClaude: prepare },
    });
    expect(await createFactoryLauncher(restored.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })).toEqual({ ok: true });
    expect(restored.hosts).toHaveLength(1);

    const own = harness({ answer: { library_folders: library }, preflight });
    expect(await createFactoryLauncher(own.deps).launch('ask_1')).toEqual({ ok: false, refusal: { code: 'library_folder_overlaps_config', overlap } });
    expect(own.hosts).toHaveLength(0);
    const ownRestored = harness({ relaunch: () => ({ ok: true, answer: relaunched({ library_folders: library }) }), preflight });
    expect(await createFactoryLauncher(ownRestored.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false }))
      .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap });
    expect(ownRestored.hosts).toHaveLength(0);
  });

  /* The sidecar's row already names the new launch, so its receipt says the
     agent can still come back, and its queued messages wait. A quit's
     receipt says no relaunch follows. */
  it.each([[false, { relaunching: true }], [true, {}]] as const)(
    'closes a Resume that opened no process with a receipt that keeps its queued messages, unless Cowork quits (%s)', async (quits, relaunching) => {
      const preflight: LaunchPreflight = { ...READY, launch: { cliPath: '/Users/me/.local/bin/claude', tabEnv: { source: 'login_shell', env: {
        PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/notes/claude',
      } } } };
      const h = harness({ preflight, relaunch: () => {
        h.quitting = quits;
        return { ok: true, answer: relaunched({ library_folders: ['/Users/me/notes'] }) };
      } });
      const launcher = createFactoryLauncher(h.deps);
      expect((await launcher.resumeStopped(SESSION, { launchSeq: 41, harness: 'claude_code' })).ok).toBe(false);
      expect(h.hosts).toHaveLength(0);
      await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(
        SESSION, { quitting: true, exit_code: null, ...relaunching }, 42,
      ));
    });

  /* A guard: no store's sidecar saves Cowork's data folders as a Library
     folder (app_data_roots in cowork-server), but the check still reads a
     hosted tab's own config folder under the account home, so a hosted go
     and a hosted restore over it stop before the MindsHub lease. */
  it.each([
    { name: 'the account home', folder: ACCOUNT_HOME },
    { name: "the account's hosted config folder", folder: `${ACCOUNT_HOME}/claude-mindshub-config` },
  ])('stops a hosted go and a hosted restore when a Library folder is $name', async ({ folder }) => {
    const { prepare } = hosted();
    const overlap = { libraryFolder: folder, configFolder: mindshubConfigDir(ACCOUNT_HOME) };
    const hostedAnswer = { launch_mode: 'mindshub', project_id: 'project-1', library_folders: [folder] } as const;
    const go = harness({ answer: hostedAnswer, overrides: { prepareHostedClaude: prepare } });
    expect(await createFactoryLauncher(go.deps).launch('ask_1')).toEqual({ ok: false, refusal: { code: 'library_folder_overlaps_config', overlap } });
    expect(go.hosts).toHaveLength(0);
    const restored = harness({ relaunch: () => ({ ok: true, answer: relaunched(hostedAnswer) }), overrides: { prepareHostedClaude: prepare } });
    expect(await createFactoryLauncher(restored.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false }))
      .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap });
    expect(restored.hosts).toHaveLength(0);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('opens no process on a refused restore and returns the refusal to the agent page', async () => {
    const { prepare } = hosted();
    prepare.mockRejectedValue(new MindsHubLaunchError('MindsHub is not connected.'));
    const h = harness({
      relaunch: () => ({ ok: true, answer: relaunched({ launch_mode: 'mindshub', project_id: 'project-1' }) }),
      overrides: { prepareHostedClaude: prepare },
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })).toMatchObject({
      ok: false, reason: 'mindshub_unavailable',
    });
    expect(h.hosts).toHaveLength(0);
    expect(launcher.mindsHubNotices()).toEqual([{ sessionId: SESSION, launchSeq: 42, reason: 'MindsHub is not connected.', launchMode: 'mindshub' }]);
  });
});

function flagValue(args: readonly string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
}

/* A login shell that moves Claude Code's config folder and Codex's home
   away from where this process's environment names them. */
const TAB_CLAUDE_CONFIG = '/Users/me/claude-config';
const TAB_CODEX_HOME = '/Users/me/codex-home';
const MOVED_CONFIG: LaunchPreflight = {
  ...READY,
  launch: {
    cliPath: '/Users/me/.local/bin/claude',
    tabEnv: { source: 'login_shell', env: { PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: TAB_CLAUDE_CONFIG, CODEX_HOME: TAB_CODEX_HOME } },
  },
};

/* Memory folders the sidecar's own check, which reads this process's
   ~/.claude and ~/.codex, would pass, and what the launcher does with each
   under MOVED_CONFIG. */
const MEMORY_FOLDER_CASES = [
  { name: "a repository's folder in the tab's Claude Code projects folder", folder: `${TAB_CLAUDE_CONFIG}/projects/-Users-me-src-repo/memory`, verdict: 'keeps' },
  { name: 'a folder outside every config folder', folder: '/Users/me/notes/claude-memory', verdict: 'keeps' },
  { name: "the agents folder in the tab's Claude Code config folder", folder: `${TAB_CLAUDE_CONFIG}/agents`, verdict: 'drops' },
  { name: "the tab's Claude Code projects folder itself", folder: `${TAB_CLAUDE_CONFIG}/projects`, verdict: 'drops' },
  { name: "the tab's CODEX_HOME", folder: TAB_CODEX_HOME, verdict: 'drops' },
] as const;

/* settings.json keeps the memory folder and logs nothing, or leaves it out
   and logs one warning that names no path. */
function expectMemoryFolderVerdict(
  settings: SessionSettings | Record<string, never>, warn: MockInstance<typeof console.warn>, folder: string, verdict: 'keeps' | 'drops',
): void {
  const printed = warn.mock.calls.map(([line]) => String(line));
  const dropped = printed.filter((line) => line.includes('factory_memory_folder_dropped')).map((line) => JSON.parse(line));
  if (verdict === 'keeps') {
    expect(settings).toMatchObject({ autoMemoryDirectory: folder });
    expect(dropped).toEqual([]);
    return;
  }
  expect(settings).not.toHaveProperty('autoMemoryDirectory');
  expect(dropped).toEqual([expect.objectContaining({ log_level: 'WARNING', session_id: SESSION })]);
  for (const line of printed) expect(line).not.toContain(folder);
}

/* Library folders the sidecar's own check, which reads this process's
   ~/.claude and ~/.codex, would pass, each over one of a Claude Code tab's
   config folders under MOVED_CONFIG, the projects folder included. */
const LIBRARY_FOLDER_OVER_CONFIG = [
  { name: "the tab's moved Claude Code config folder", folder: TAB_CLAUDE_CONFIG, configFolder: TAB_CLAUDE_CONFIG },
  { name: "the moved config folder's projects folder", folder: `${TAB_CLAUDE_CONFIG}/projects`, configFolder: TAB_CLAUDE_CONFIG },
  { name: "a repository's memory folder in it", folder: `${TAB_CLAUDE_CONFIG}/projects/-Users-me-src-repo/memory`, configFolder: TAB_CLAUDE_CONFIG },
] as const;

/* Library folders over the folders only a Codex tab loads, under
   MOVED_CONFIG, which a Claude Code tab launches with. */
const LIBRARY_FOLDER_OVER_CODEX_CONFIG = [
  { name: "the tab's moved CODEX_HOME", folder: `${TAB_CODEX_HOME}/prompts` },
  { name: '~/.agents', folder: '/Users/me/.agents/skills' },
] as const;

/* A login shell that puts Claude Code's config folder inside the Library
   folder ~/notes, which the user then moves out in the shell's startup
   file (MOVED_CONFIG). */
const CONFIG_IN_NOTES: LaunchPreflight = {
  ...READY,
  launch: {
    cliPath: '/Users/me/.local/bin/claude',
    tabEnv: { source: 'login_shell', env: { PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/notes/claude' } },
  },
};
const NOTES_OVERLAP = { libraryFolder: '/Users/me/notes', configFolder: '/Users/me/notes/claude' };

/* A preflight whose cached read keeps the config folder in ~/notes, and
   whose fresh read finds it moved out. */
function shellMovedOut() {
  return vi.fn<FactoryLauncherDeps['preflight']>(async (_harness, _context, shellRead) => (shellRead?.fresh ? MOVED_CONFIG : CONFIG_IN_NOTES));
}

/* Library folders beside every config folder, which launch. */
const LIBRARY_FOLDERS_BESIDE = ['/Users/me/notes', '/Users/me/.claude-notes', `${TAB_CLAUDE_CONFIG}-notes`, `${TAB_CODEX_HOME}-notes`];

/* One warning that names the session and no folder, as the stop logs it. */
function expectLibraryFolderStopLogged(warn: MockInstance<typeof console.warn>, folder: string): void {
  const printed = warn.mock.calls.map(([line]) => String(line));
  expect(printed.filter((line) => line.includes('factory_library_folder_overlaps_config')).map((line) => JSON.parse(line)))
    .toEqual([expect.objectContaining({ log_level: 'WARNING', session_id: SESSION })]);
  for (const line of printed) expect(line).not.toContain(folder);
}

describe('a launch on a yes', () => {
  const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
  it.skipIf(!sidecar).each([
    { kind: 'small_fix', agent: 'start_work', skills: ['findings-format', 'small-fix', 'start-work'] },
    { kind: 'pr_review', agent: 'pr_review', skills: ['findings-format', 'pr-review'] },
  ] as const)('installs the paired sidecar’s $kind bundle in the hosted $agent plugin', async ({ kind, agent, skills }) => {
    const { stdout } = await promisify(execFile)('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, sys, tempfile',
      'from pathlib import Path',
      'from cowork.coding.project_store import CodeProjectStore',
      'from cowork.coding.skill_layers import SkillLayers',
      'from cowork.coding.skill_library import SkillLibraryService',
      'from cowork.coding.skill_runtime import SkillRuntimeResolver',
      'from cowork.factory.launches import resolve_plugin_skills',
      'with tempfile.TemporaryDirectory() as root:',
      '    runtime = SkillRuntimeResolver(SkillLibraryService(Path(root), CodeProjectStore(Path(root))))',
      '    skills = resolve_plugin_skills(runtime=runtime, session_id="paired", work_kind=sys.argv[1], flow_agent=sys.argv[2], layers=SkillLayers(), namespace_requires=True)',
      'print(json.dumps([skill.model_dump() for skill in skills]))',
    ].join('\n'), kind, agent], { encoding: 'utf8', timeout: 90_000 });
    const answer = parseGoCheckAnswer({
      ...yes(SESSION), name: `${agent}-12`, flow_agent: agent,
      start_line: `Start work item 00000012 (${kind}).`, plugin_skills: JSON.parse(stdout),
    }, SESSION);
    if (!answer) throw new Error('Desktop refused the paired sidecar’s skill bundle');

    const home = await mkdtemp(join(tmpdir(), 'hosted-skills-'));
    try {
      const h = harness({ answer, overrides: { accountHome: () => home, writeFolder: writeSessionFolder } });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      const args = h.hosts[0].started[0].args;
      expect(args).toContain('--plugin-dir');
      const plugin = args[args.indexOf('--plugin-dir') + 1];
      expect(JSON.parse(await readFile(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'))).toEqual({ name: 'cowork-factory' });
      expect((await readdir(join(plugin, 'skills'))).sort()).toEqual(skills);
      for (const slug of skills) {
        const source = await readFile(join(sidecar!, 'cowork', 'skills_builtin', slug, 'SKILL.md'), 'utf8');
        const expected = source.replace('cowork.requires: "findings-format"', 'cowork.requires: "cowork-factory:findings-format"');
        expect(await readFile(join(plugin, 'skills', slug, 'SKILL.md'), 'utf8')).toEqual(expected);
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 100_000);

  /* A managed start-work above the built-in, with a reference, a script,
     a file that isn't UTF-8 and a git folder, through the paired sidecar's
     own resolver into this side's parse and writer. */
  it.skipIf(!sidecar)('installs the paired sidecar’s managed winner, with its files, in the hosted start_work plugin', async () => {
    const { stdout } = await promisify(execFile)('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
      'import json, os, tempfile',
      'from pathlib import Path',
      'from cowork.coding.project_store import CodeProjectStore',
      'from cowork.coding.skill_layers import ManagedLayer, SkillLayers',
      'from cowork.coding.skill_library import SkillLibraryService',
      'from cowork.coding.skill_runtime import SkillRuntimeResolver',
      'from cowork.factory.launches import resolve_plugin_skills',
      'with tempfile.TemporaryDirectory() as root, tempfile.TemporaryDirectory() as managed:',
      '    folder = Path(managed) / "start-work"',
      '    for sub in ("references", "scripts", ".git"):',
      '        (folder / sub).mkdir(parents=True)',
      '    (folder / "SKILL.md").write_text(',
      '        "---\\nname: start-work\\ndescription: The operator\'s start.\\nmetadata:\\n  cowork.builtin: start-work\\n---\\n"',
      '        "Follow `replaced/built-in.md`, and read `references/lint.md` first.\\n", encoding="utf-8")',
      '    (folder / "references" / "lint.md").write_text("# Lint\\n", encoding="utf-8")',
      '    (folder / "scripts" / "check.sh").write_text("#!/bin/sh\\necho checked\\n", encoding="utf-8")',
      '    os.chmod(folder / "scripts" / "check.sh", 0o755)',
      '    (folder / "diagram.png").write_bytes(b"\\x89PNG\\r\\n\\x1a\\n\\xff\\xfe")',
      '    (folder / ".git" / "HEAD").write_text("ref: refs/heads/main\\n", encoding="utf-8")',
      '    runtime = SkillRuntimeResolver(SkillLibraryService(Path(root), CodeProjectStore(Path(root))))',
      '    layers = SkillLayers(managed=ManagedLayer.read(root=Path(managed)))',
      '    skills = resolve_plugin_skills(runtime=runtime, session_id="paired", work_kind="small_fix", flow_agent="start_work", layers=layers)',
      'print(json.dumps([skill.model_dump() for skill in skills]))',
    ].join('\n')], { encoding: 'utf8', timeout: 90_000 });
    const answer = parseGoCheckAnswer({ ...yes(SESSION), plugin_skills: JSON.parse(stdout) }, SESSION);
    if (!answer) throw new Error('Desktop refused the paired sidecar’s skill bundle');

    const home = await mkdtemp(join(tmpdir(), 'hosted-skills-'));
    /* Each file under `folder` by its relative path, with its mode. */
    const filesUnder = async (folder: string): Promise<Record<string, number>> => {
      const found: Record<string, number> = {};
      for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name);
        if (!entry.isDirectory()) found[relative(folder, path)] = (await lstat(path)).mode & 0o777;
      }
      return found;
    };
    try {
      const h = harness({ answer, overrides: { accountHome: () => home, writeFolder: writeSessionFolder } });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      const args = h.hosts[0].started[0].args;
      const skills = join(args[args.indexOf('--plugin-dir') + 1], 'skills');
      expect((await readdir(skills)).sort()).toEqual(['findings-format', 'small-fix', 'start-work']);
      const shipped = (slug: string) => readFile(join(sidecar!, 'cowork', 'skills_builtin', slug, 'SKILL.md'));
      expect(await filesUnder(join(skills, 'start-work'))).toEqual({
        'SKILL.md': 0o600, 'references/lint.md': 0o600, 'replaced/built-in.md': 0o600, 'scripts/check.sh': 0o700,
      });
      expect(await readFile(join(skills, 'start-work', 'replaced', 'built-in.md'))).toEqual(await shipped('start-work'));
      expect(await readFile(join(skills, 'start-work', 'SKILL.md'), 'utf8'))
        .toMatch(/\n---\nFollow `replaced\/built-in\.md`, and read `references\/lint\.md` first\.\n$/);
      for (const slug of ['findings-format', 'small-fix']) {
        expect(await filesUnder(join(skills, slug))).toEqual({ 'SKILL.md': 0o600 });
        expect(await readFile(join(skills, slug, 'SKILL.md'))).toEqual(await shipped(slug));
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 100_000);

  it('runs the steps in order and starts one claude in the working worktree', async () => {
    const h = harness();
    const result = await createFactoryLauncher(h.deps).launch('ask_1');
    expect(result.ok).toBe(true);
    expect(h.order).toEqual(['goCheck', 'registerTokens', 'prepareWorktrees', 'writeFolder', 'fork', 'putHostedTab']);
    expect(h.hosts).toHaveLength(1);
    const [start] = h.hosts[0].started;
    expect(start.cliPath).toBe('/Users/me/.local/bin/claude');
    expect(start.cwd).toBe(WORKTREE);
    expect(start.env).toMatchObject({ PATH: '/usr/bin', TERM: 'xterm-256color', COLORTERM: 'truecolor' });
    expect(start.args).toContain('--name');
    expect(start.args).toContain('start-work-12');
    expect(start.args).toContain(OTHER_WORKTREE);
    expect(start.args.at(-1)).toBe('Start work item 00000012.');
  });

  it("adds the Project's extra folders after the other worktree, and records only the worktree on the row", async () => {
    const h = harness({ answer: { extra_folders: [NOTES, PROMPTS] } });
    expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
    const { args } = h.hosts[0].started[0];
    expect(args.slice(args.indexOf('--add-dir'))).toEqual([
      '--add-dir', OTHER_WORKTREE, '--add-dir', NOTES, '--add-dir', PROMPTS, '--', 'Start work item 00000012.',
    ]);
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1].extra_dirs).toEqual([OTHER_WORKTREE]);
    expect(h.deps.realpath).toHaveBeenCalledWith(NOTES);
    expect(h.deps.folderExists).toHaveBeenCalledWith(PROMPTS);
  });

  /* The sidecar's go answers no field before the Project has a list, which
     the parser reads as an empty one. */
  it('passes the same arguments as before for a Project with no extra folders, and reads no folder', async () => {
    const launched = async (answer: GoCheckAnswer) => {
      const h = harness({ go: () => ({ ok: true, answer, target: TARGET }) });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      expect(h.deps.realpath).not.toHaveBeenCalled();
      return h.hosts[0].started[0].args;
    };
    const older: Record<string, unknown> = { ...yes(SESSION) };
    delete older.extra_folders;
    const absent = parseGoCheckAnswer(older, SESSION);
    if (!absent) throw new Error('the parser refused an answer without extra_folders');
    const folder = `${ACCOUNT_HOME}/factory/sessions/${SESSION}`;
    const today = [
      '--name', 'start-work-12', '--session-id', '3b2f6a9e-1c44-4d5e-9e8a-000000000002',
      '--settings', `${folder}/settings.json`, '--mcp-config', `${folder}/mcp.json`,
      '--plugin-dir', `${folder}/plugin`, '--append-system-prompt-file', `${folder}/memory.md`,
      '--model', 'claude-sonnet-5-5', '--effort', 'high', '--add-dir', OTHER_WORKTREE, '--', 'Start work item 00000012.',
    ];
    expect(await launched(yes(SESSION, { extra_folders: [] }))).toEqual(today);
    expect(await launched(absent)).toEqual(today);
  });

  describe('Claude Code folder trust', () => {
    const REPO_ROOT = '/Users/me/src/repo';
    /* Each worktree is a checkout's root in the repository at REPO_ROOT, and
       each extra folder is in no repository, as git answers them. */
    const gitRoots = (folder: string): GitRoots => (folder === WORKTREE || folder === OTHER_WORKTREE
      ? { kind: 'repository', topLevel: folder, commonDir: `${REPO_ROOT}/.git`, gitDir: `${REPO_ROOT}/.git/worktrees/wt`, backLink: `${folder}/.git` }
      : { kind: 'not_repository' });
    const trust = (overrides: Partial<ClaudeTrust>): ClaudeTrust => ({ ...NO_CLAUDE_TRUST, ...overrides });

    it("leaves a declined repository's worktree and a declined extra folder off --add-dir and the row, and changes nothing else", async () => {
      const launched = async (claudeTrust: ClaudeTrust) => {
        const h = harness({ answer: { extra_folders: [NOTES, PROMPTS], claude_trust: claudeTrust }, gitRoots });
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        return { args: h.hosts[0].started[0].args, row: vi.mocked(h.client.putHostedTab).mock.calls[0][1].extra_dirs, h };
      };
      const before = await launched(NO_CLAUDE_TRUST);
      const after = await launched(trust({ declined_resources: ['res_2'], declined_folders: [NOTES] }));
      expect(after.args).toEqual(before.args.filter((arg, i) => ![OTHER_WORKTREE, NOTES].includes(arg)
        && !(arg === '--add-dir' && [OTHER_WORKTREE, NOTES].includes(before.args[i + 1]))));
      expect(after.args.slice(after.args.indexOf('--add-dir'))).toEqual(['--add-dir', PROMPTS, '--', 'Start work item 00000012.']);
      expect(after.row).toEqual([]);
      expect(after.h.deps.folderExists).not.toHaveBeenCalledWith(NOTES);
      for (const run of [before, after]) expect(run.h.deps.claudeTrust.record).not.toHaveBeenCalled();
    });

    it('never drops the working folder, whose repository the person declined: Claude Code asks for it in the tab', async () => {
      const h = harness({ answer: { claude_trust: trust({ declined_resources: ['res_1'] }) }, gitRoots });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      const { args, cwd } = h.hosts[0].started[0];
      expect(cwd).toBe(WORKTREE);
      expect(args.slice(args.indexOf('--add-dir'))).toEqual(['--add-dir', OTHER_WORKTREE, '--', 'Start work item 00000012.']);
      expect(h.deps.claudeTrust.record).not.toHaveBeenCalled();
    });

    it("allows no edit in a declined repository's worktree for a Build part whose plan the user approved, and keeps auto mode's asks there", async () => {
      const editRules = async (answer: GoCheckFields) => {
        const h = harness({ answer: { flow_agent: 'build', claude_trust: trust({ declined_resources: ['res_2'] }), ...answer }, gitRoots });
        const approval = { decision: 'start' as const, opened_seq: 7, start_line: 'Use this edit',
          pick: { harness: 'claude_code' as const, model: null, effort: null, ultracode: false }, memory_level: null };
        const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {
          expectedOpenedSeq: 7, branchApproval: approval, skillWarningRevision: 'a'.repeat(64),
          branch: { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-fix-the-flaky-login-test' },
        });
        expect(result.ok).toBe(true);
        const { permissions } = vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings as SessionSettings;
        return { allow: permissions.allow.filter((rule) => rule.startsWith('Edit(')), ask: permissions.ask.filter((rule) => rule.startsWith('Edit(')) };
      };
      const asking = await editRules({ ask_first: true, plan_approved: true });
      expect(asking.allow).toEqual([`Edit(/${WORKTREE}/**)`]);
      expect(asking.ask.some((rule) => rule.includes(OTHER_WORKTREE))).toBe(false);
      /* A part whose go picked auto mode keeps the asks auto mode would skip
         in every worktree it was given, the declined one too. */
      const auto = await editRules({ mode: 'auto', permission_mode: 'auto', plan_approved: true });
      expect(auto.allow).toEqual([`Edit(/${WORKTREE}/**)`]);
      expect(auto.ask).toEqual([...CARVE_OUTS.map((carveOut) => `Edit(/${WORKTREE}/${carveOut})`), ...CARVE_OUTS.map((carveOut) => `Edit(/${OTHER_WORKTREE}/${carveOut})`)]);
    });

    it("records trust for each trusted folder's root in the tab's own config file, before the spawn", async () => {
      const h = harness({
        preflight: MOVED_CONFIG, gitRoots,
        answer: { extra_folders: [NOTES, PROMPTS], claude_trust: trust({ trusted_resources: ['res_1', 'res_2'], trusted_folders: [NOTES], declined_folders: [PROMPTS] }) },
      });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(`${TAB_CLAUDE_CONFIG}/.claude.json`, [REPO_ROOT, NOTES]);
      expect(h.deps.claudeTrust.gitRoots).toHaveBeenCalledWith(WORKTREE, expect.objectContaining({ CLAUDE_CONFIG_DIR: TAB_CLAUDE_CONFIG }));
      expect(h.order.indexOf('recordTrust')).toBeLessThan(h.order.indexOf('fork'));
      const { args } = h.hosts[0].started[0];
      expect(args).not.toContain(PROMPTS);
      expect(args.some((arg) => arg.startsWith('--dangerously') || arg === '--permission-mode')).toBe(false);
    });

    it("records no trust for the home folder, a folder inside a repository or one git can't place, and still starts", async () => {
      const inside = '/Users/me/src/repo/docs';
      const unknown = '/Users/me/unknown';
      const h = harness({
        gitRoots: (folder) => (folder === inside ? { kind: 'repository', topLevel: REPO_ROOT, commonDir: `${REPO_ROOT}/.git`, gitDir: `${REPO_ROOT}/.git`, backLink: null }
          : folder === unknown ? null : gitRoots(folder)),
        answer: { extra_folders: ['/Users/me', inside, unknown], claude_trust: trust({ trusted_folders: ['/Users/me', inside, unknown] }) },
      });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      expect(h.deps.claudeTrust.record).not.toHaveBeenCalled();
      expect(h.hosts[0].started[0].args).toEqual(expect.arrayContaining(['/Users/me', inside, unknown]));
    });

    it('starts the tab and records the other roots when reading one folder fails', async () => {
      const broken = '/Users/me/broken';
      const h = harness({
        gitRoots,
        answer: { extra_folders: [broken, NOTES], claude_trust: trust({ trusted_folders: [broken, NOTES] }) },
        /* The extra folders check reads the folder with the launcher's own
           realpath; the trust read, with the trust realpath, fails. */
        trustRealpath: async (path: string) => {
          if (path === broken) throw Object.assign(new Error('EIO'), { code: 'EIO' });
          return path;
        },
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [NOTES]);
    });

    it('starts the tab with no trust written when the write is skipped', async () => {
      const h = harness({ gitRoots, trustWrite: { kind: 'skipped', reason: 'lock_busy' }, answer: { claude_trust: trust({ trusted_resources: ['res_2'] }) } });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [REPO_ROOT]);
      expect(h.hosts[0].started).toHaveLength(1);
    });

    it('leaves a declined extra folder off a relaunch, records the trusted one, and keeps the worktrees on the row', async () => {
      const h = harness({
        gitRoots,
        relaunch: (id) => ({ ok: true, answer: relaunched({
          session_id: id, extra_folders: [NOTES, PROMPTS], claude_trust: trust({ trusted_folders: [NOTES], declined_folders: [PROMPTS] }),
        }) }),
      });
      expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
      const { args } = h.hosts[0].started[0];
      expect(args.slice(args.indexOf('--add-dir'))).toEqual(['--add-dir', OTHER_WORKTREE, '--add-dir', NOTES]);
      expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [NOTES]);
    });

    describe('the folders a launch waits to trust', () => {
      const REPO_A = '/Users/me/src/app';
      const REPO_B = '/Users/me/src/api';
      /* The working worktree is in REPO_A and the other in REPO_B; each extra
         folder is in no repository. */
      const twoRepos = (folder: string): GitRoots => (folder === WORKTREE
        ? { kind: 'repository', topLevel: folder, commonDir: `${REPO_A}/.git`, gitDir: `${REPO_A}/.git/worktrees/wt`, backLink: `${folder}/.git` }
        : folder === OTHER_WORKTREE ? { kind: 'repository', topLevel: folder, commonDir: `${REPO_B}/.git`, gitDir: `${REPO_B}/.git/worktrees/wt`, backLink: `${folder}/.git` } : { kind: 'not_repository' });
      const spawnRow = (h: Harness, at = 0) => vi.mocked(h.client.putHostedTab).mock.calls[at][1];
      const WAITING: ResumeSignal = { launch_seq: 41, turn_seq: 0, harness_session_id: null, hook_ready: false, state: 'waiting_on_trust' };
      const START_LINE = 'Start work item 00000012.';

      it("reads each folder's trust root once, all at once, for the write and the wait list alike", async () => {
        const h = harness({
          trustWait: 'served', gitRoots: twoRepos,
          answer: { extra_folders: [NOTES, PROMPTS], claude_trust: trust({ trusted_resources: ['res_1', 'res_2'], trusted_folders: [NOTES] }) },
        });
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(vi.mocked(h.deps.claudeTrust.gitRoots).mock.calls.map(([folder]) => folder).sort())
          .toEqual([WORKTREE, OTHER_WORKTREE, NOTES, PROMPTS].sort());
        expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [REPO_A, REPO_B, NOTES]);
      });

      /* Trust for a linked worktree is trust for its main checkout, so an
         extra folder that is a worktree of a declined repository gets none:
         the decline wins, and the tab asks for it. */
      /* Claude Code keys a linked worktree's trust on its main checkout, so
         trusting the worktree would trust the declined repository. The
         sidecar names each declined repository's checkout, which a relaunch
         holds no worktree of. */
      it("records no trust for a trusted extra folder that is a linked worktree of a repository the person declined, at the go and at a restore", async () => {
        const FEATURE = '/Users/me/wt/api-feature';
        const gitRoots = (folder: string): GitRoots | null => (folder === FEATURE
          ? { kind: 'repository', topLevel: folder, commonDir: `${REPO_B}/.git`, gitDir: `${REPO_B}/.git/worktrees/api-feature`, backLink: `${folder}/.git` }
          : twoRepos(folder));
        const declined = trust({ declined_resources: ['res_2'], declined_checkouts: [REPO_B], trusted_folders: [FEATURE, NOTES] });
        const h = harness({ trustWait: 'served', gitRoots, answer: { extra_folders: [FEATURE, NOTES], claude_trust: declined } });
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [NOTES]);
        expect(h.hosts[0].started[0].args).not.toContain(OTHER_WORKTREE);
        expect(spawnRow(h).trust_folders).toContainEqual(expect.objectContaining({ folder: FEATURE, answerable: true }));
        const restored = harness({
          trustWait: 'served', gitRoots,
          relaunch: (id) => ({ ok: true, answer: relaunched({
            session_id: id, extra_dirs: [], extra_folders: [FEATURE, NOTES], claude_trust: declined,
            worktree_resources: [{ path: WORKTREE, resource_id: 'res_1' }],
          }) }),
        });
        expect(await createFactoryLauncher(restored.deps).relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
        expect(restored.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [NOTES]);
      });

      it('names on the spawn receipt each folder Claude Code still asks to trust after the write, in its order', async () => {
        const h = harness({
          trustWait: 'served', gitRoots: twoRepos,
          answer: {
            extra_folders: [NOTES, PROMPTS], library_folders: [PROMPTS],
            claude_trust: trust({ trusted_resources: ['res_2'], trusted_folders: [NOTES] }),
          },
        });
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(h.client.servesMarker).toHaveBeenCalledWith('claude-trust-wait');
        expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [REPO_B, NOTES]);
        expect(spawnRow(h).trust_folders).toEqual([
          { kind: 'repository', target: 'res_1', name: 'wt_1', folder: WORKTREE, library: false, working: true, answerable: true },
          { kind: 'extra_folder', target: PROMPTS, name: 'prompts', folder: PROMPTS, library: true, working: false, answerable: true },
        ]);
        expect(h.order.indexOf('recordTrust')).toBeLessThan(h.order.indexOf('fork'));
      });

      it("names the working folder of a repository the person declined as one the question can't answer, at the go and at Start again", async () => {
        const declined = trust({ declined_resources: ['res_1'] });
        const h = harness({
          trustWait: 'served', gitRoots: twoRepos, trustedRoots: [REPO_B], signal: () => WAITING, answer: { claude_trust: declined },
          relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, conversation_empty: true, start_line: START_LINE, claude_trust: declined }) }),
        });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
        for (const at of [0, 1]) {
          expect(spawnRow(h, at).trust_folders).toEqual([
            { kind: 'repository', target: 'res_1', name: 'wt_1', folder: WORKTREE, library: false, working: true, answerable: false },
          ]);
        }
      });

      it('names the checkout an extra folder inside a repository sits inside, as one only the tab answers', async () => {
        const NOTES_REPO = '/Users/me/src/notes';
        const h = harness({
          trustWait: 'served', trustedRoots: [REPO_A, REPO_B], answer: { extra_folders: [NOTES] },
          gitRoots: (folder) => (folder === NOTES ? { kind: 'repository', topLevel: NOTES_REPO, commonDir: `${NOTES_REPO}/.git`, gitDir: `${NOTES_REPO}/.git`, backLink: null } : twoRepos(folder)),
        });
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(spawnRow(h).trust_folders).toEqual([
          { kind: 'extra_folder', target: NOTES, name: 'notes', folder: NOTES, library: false, working: false, answerable: false, inside: NOTES_REPO },
        ]);
      });

      it('names no folder the question answers on Windows, where Cowork records no lasting trust', async () => {
        const h = harness({ trustWait: 'served', gitRoots: twoRepos, answer: { extra_folders: [NOTES] } });
        const windows = { ...h.deps, claudeTrust: { ...h.deps.claudeTrust, platform: 'win32' as const } };
        expect((await createFactoryLauncher(windows).launch('ask_1')).ok).toBe(true);
        expect(spawnRow(h).trust_folders?.map((folder: { folder: string; answerable: boolean }) => [folder.folder, folder.answerable])).toEqual([[WORKTREE, false], [OTHER_WORKTREE, false], [NOTES, false]]);
      });

      it("makes the list while the sidecar's markers can't be read, so the spawn's write can send it once it reads them", async () => {
        const h = harness({ trustWait: 'unread', gitRoots: twoRepos, trustedRoots: [REPO_A, REPO_B], answer: { extra_folders: [NOTES] } });
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(spawnRow(h).trust_folders).toEqual([
          { kind: 'extra_folder', target: NOTES, name: 'notes', folder: NOTES, library: false, working: false, answerable: true },
        ]);
      });

      it('sends no list to a sidecar without the marker, and reads nothing for it', async () => {
        const h = harness({ gitRoots: twoRepos, answer: { extra_folders: [NOTES] } });
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(spawnRow(h)).not.toHaveProperty('trust_folders');
        expect(h.deps.claudeTrust.files?.readText).not.toHaveBeenCalled();
        expect(h.deps.claudeTrust.gitRoots).not.toHaveBeenCalled();
      });

      it("starts the tab with no list when Claude Code's config can't be read", async () => {
        const h = harness({ trustWait: 'served', trustedRoots: 'unreadable', gitRoots: twoRepos });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(h.deps.claudeTrust.files?.readText).toHaveBeenCalled();
        expect(spawnRow(h)).not.toHaveProperty('trust_folders');
        expect(h.hosts[0].started).toHaveLength(1);
      });

      it("starts the tab with no list when a folder's repository can't be read", async () => {
        const h = harness({ trustWait: 'served', gitRoots: () => { throw new Error('git failed'); } });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(h.deps.claudeTrust.gitRoots).toHaveBeenCalled();
        expect(spawnRow(h)).not.toHaveProperty('trust_folders');
        expect(h.hosts[0].started).toHaveLength(1);
      });

      it("names a restored worktree by the resource the restore route gives, and writes the trust its Project gave", async () => {
        const h = harness({
          trustWait: 'served', gitRoots: twoRepos,
          relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, claude_trust: trust({ trusted_resources: ['res_2'] }) }) }),
          overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE || h.order.includes('restoreWorktrees')) },
        });
        expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
        expect(h.deps.restoreWorktrees).toHaveBeenCalled();
        expect(h.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [REPO_B]);
        expect(spawnRow(h).trust_folders).toEqual([
          { kind: 'repository', target: 'res_1', name: 'wt_1', folder: WORKTREE, library: false, working: true, answerable: true },
        ]);
      });

      it('sends an empty list when Claude Code already trusts every folder', async () => {
        const h = harness({ trustWait: 'served', trustedRoots: [REPO_A, REPO_B], gitRoots: twoRepos });
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(spawnRow(h).trust_folders).toEqual([]);
      });

      it("names each worktree of a restore with no tab by the resource the relaunch's answer gives, and writes the trust its Project gave", async () => {
        const RESOURCES = [{ path: WORKTREE, resource_id: 'res_1' }, { path: OTHER_WORKTREE, resource_id: 'res_2' }];
        const restored = async (claudeTrust: ClaudeTrust, worktreeResources: readonly WorktreeResource[] | null = RESOURCES) => {
          const h = harness({
            trustWait: 'served', gitRoots: twoRepos, trustedRoots: [REPO_B],
            relaunch: (id) => ({ ok: true, answer: relaunched({
              session_id: id, extra_folders: [NOTES], claude_trust: claudeTrust,
              ...(worktreeResources !== null && { worktree_resources: worktreeResources }),
            }) }),
          });
          expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
          /* Every folder is there, so the restore route never ran. */
          expect(h.deps.restoreWorktrees).not.toHaveBeenCalled();
          return h;
        };
        const unanswered = await restored(NO_CLAUDE_TRUST);
        expect(spawnRow(unanswered).trust_folders).toEqual([
          { kind: 'repository', target: 'res_1', name: 'wt_1', folder: WORKTREE, library: false, working: true, answerable: true },
          { kind: 'extra_folder', target: NOTES, name: 'notes', folder: NOTES, library: false, working: false, answerable: true },
        ]);
        const trusted = await restored(trust({ trusted_resources: ['res_1'] }));
        expect(trusted.deps.claudeTrust.record).toHaveBeenCalledExactlyOnceWith(expect.any(String), [REPO_A]);
        expect(spawnRow(trusted).trust_folders).toEqual([
          { kind: 'extra_folder', target: NOTES, name: 'notes', folder: NOTES, library: false, working: false, answerable: true },
        ]);
        /* An older sidecar's answer names no resource, and a restore with no
           tab then knows none, so the worktree gets no trust and only its
           tab answers it. */
        const older = await restored(trust({ trusted_resources: ['res_1'] }), null);
        expect(older.deps.claudeTrust.record).not.toHaveBeenCalled();
        expect(spawnRow(older).trust_folders).toEqual([
          { kind: 'repository', target: WORKTREE, name: 'wt_1', folder: WORKTREE, library: false, working: true, answerable: false },
          { kind: 'extra_folder', target: NOTES, name: 'notes', folder: NOTES, library: false, working: false, answerable: true },
        ]);
      });

      it('Start again on a Claude Code go that waits on trust stops it, keeping its worktrees, writes the new trust and starts the go again with its start line', async () => {
        const h = harness({
          trustWait: 'served', gitRoots: twoRepos, signal: () => WAITING,
          relaunch: (id) => ({ ok: true, answer: relaunched({
            session_id: id, conversation_empty: true, start_line: START_LINE, claude_trust: trust({ trusted_resources: ['res_1'] }),
          }) }),
        });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        expect(spawnRow(h).trust_folders?.[0]).toMatchObject({ folder: WORKTREE, working: true, answerable: true });
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
        expect(h.client.resumeSignal).toHaveBeenCalledExactlyOnceWith(SESSION);
        expect(h.hosts[0].stops).toBeGreaterThan(0);
        expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, expect.objectContaining({ quitting: true }), 41);
        expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
        expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, expect.objectContaining({ intent: 'start_again' }), 41);
        /* The relaunch knows the go's worktree's resource from the tab, so it
           writes the trust the person gave since. */
        expect(h.deps.claudeTrust.record).toHaveBeenLastCalledWith(expect.any(String), [REPO_A]);
        const { args } = h.hosts[1].started[0];
        expect(args.slice(-2)).toEqual(['--', START_LINE]);
        expect(args).not.toContain('--resume');
        expect(args[args.indexOf('--session-id') + 1]).not.toBe(HARNESS_ID);
        /* The other repository, which the person hasn't answered, still asks, by the resource the tab knew. */
        expect(spawnRow(h, 1).trust_folders).toEqual([
          { kind: 'repository', target: 'res_2', name: 'wt_2', folder: OTHER_WORKTREE, library: false, working: false, answerable: true },
        ]);
      });

      it('Start again on a restored Claude Code tab that waits on trust resumes its conversation once the sidecar says it owes no start line', async () => {
        const h = harness({
          signal: () => ({ ...WAITING, launch_seq: 42 }),
          relaunch: (id, body) => (body.intent === 'start_again'
            ? { ok: false, no: { kind: 'refused', code: 'not_startable_again', status: 409 } }
            : { ok: true, answer: relaunched({ session_id: id }) }),
        });
        const launcher = createFactoryLauncher(h.deps);
        expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
        expect(h.hosts[0].stops).toBeGreaterThan(0);
        expect(h.client.relaunch.mock.calls.slice(1).map(([, body, seq]) => [body.intent, seq])).toEqual([['start_again', 42], ['resume', 42]]);
        expect(h.hosts[1].started[0].args).toContain('--resume');
      });

      it('Start again on a restored Claude Code go that never got past the prompt sends its start line, as the sidecar still owes it', async () => {
        const h = harness({
          signal: () => ({ ...WAITING, launch_seq: 42 }),
          relaunch: (id, body) => ({ ok: true, answer: relaunched(body.intent === 'start_again'
            ? { session_id: id, conversation_empty: true, start_line: START_LINE }
            : { session_id: id }) }),
        });
        const launcher = createFactoryLauncher(h.deps);
        expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
        expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'start_again' }), 42);
        expect(h.client.relaunch).toHaveBeenCalledTimes(2);
        const { args } = h.hosts[1].started[0];
        expect(args.slice(-2)).toEqual(['--', START_LINE]);
        expect(args).not.toContain('--resume');
      });

      it("Start again on an agent that runs without Cowork's skills sends the go's start line for it", async () => {
        const withoutPlugin = 'Follow the work item. Keep my launch note.';
        const keys: ClaudePermissionKeys = { ...NO_KEYS, settings: [{
          scope: 'user', path: '/home/dev/.claude/settings.json', enabledPlugins: { 'cowork-factory@inline': false },
          disablesAutoMode: false, disablesHooks: false, permissions: { defaultMode: null, allow: [], ask: [], deny: [] },
        }] };
        const h = harness({
          keys, signal: () => ({ ...WAITING, launch_seq: 42 }),
          relaunch: (id, body) => ({ ok: true, answer: relaunched(body.intent === 'start_again'
            ? { session_id: id, conversation_empty: true, start_line: START_LINE, start_line_without_plugin: withoutPlugin }
            : { session_id: id }) }),
        });
        const launcher = createFactoryLauncher(h.deps);
        expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
        const { args } = h.hosts[1].started[0];
        expect(args.slice(-2)).toEqual(['--', withoutPlugin]);
        expect(args).not.toContain(START_LINE);
      });

      it.each([
        ['asks first in the Inbox', { ask_first: true }],
        ['picked auto mode', { permission_pick: 'auto', permission_mode: 'auto' }],
      ] as const)('Start again on a Build part that %s writes the edit rules the approval of its split plan gave at the go', async (_case, mode) => {
        const h = harness({
          signal: () => ({ ...WAITING, launch_seq: 42 }),
          relaunch: (id, body) => ({ ok: true, answer: relaunched(body.intent === 'start_again'
            ? { session_id: id, flow_agent: 'build', conversation_empty: true, start_line: START_LINE, plan_approved: true, ...mode }
            : { session_id: id, flow_agent: 'build', ...mode }) }),
        });
        const launcher = createFactoryLauncher(h.deps);
        expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
        expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'start_again' }), 42);
        const { permissions } = vi.mocked(h.deps.rewriteFolder).mock.calls[1][1].settings as SessionSettings;
        expect(permissions.allow.filter((rule) => rule.startsWith('Edit('))).toEqual([`Edit(/${WORKTREE}/**)`, `Edit(/${OTHER_WORKTREE}/**)`]);
      });

      it('Start again on a waiting Claude Code tab stops at any other refusal and resumes nothing', async () => {
        const agentEnded = vi.fn();
        const h = harness({
          signal: () => WAITING,
          relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'branch_not_held', status: 409 } }),
        });
        const launcher = createFactoryLauncher({ ...h.deps, agentEnded });
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'branch_not_held' });
        /* The stop says a relaunch follows, so its queued sends wait, and the
           refusal leaves the agent to come back. */
        expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, expect.objectContaining({ quitting: true, relaunching: true }), 41);
        expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, true);
        expect(launcher.comesBack(SESSION)).toBe(true);
        expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, expect.objectContaining({ intent: 'start_again' }), 41);
        expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
        expect(launcher.comesBack(SESSION)).toBe(false);
      });

      it.each([
        ['works past the prompt', { ...WAITING, state: 'working' }],
        ['waits on trust in another launch', { ...WAITING, launch_seq: 42 }],
      ] as const)('refuses Start again and stops nothing when the sidecar says the agent %s at the call', async (_case, signal) => {
        const h = harness({ signal: () => signal });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'not_found' });
        expect(h.hosts[0].stops).toBe(0);
        expect(h.client.hostedTabExit).not.toHaveBeenCalled();
        expect(h.client.relaunch).not.toHaveBeenCalled();
        expect(launcher.agents()[0]).toMatchObject({ running: true });
      });

      it('Start again on a waiting tab whose process already exited relaunches it without reporting the exit again', async () => {
        const h = harness({ signal: () => WAITING, relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, conversation_empty: true, start_line: START_LINE }) }) });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        h.hosts[0].post({ type: 'exit', exitCode: 1 });
        await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
        expect(h.client.hostedTabExit).toHaveBeenCalledOnce();
        expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, expect.objectContaining({ intent: 'start_again' }), 41);
      });

      it("answers unavailable and stops nothing when the sidecar's signal can't be read", async () => {
        const h = harness({ signal: () => null });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'unavailable' });
        expect(h.hosts[0].stops).toBe(0);
        expect(h.client.relaunch).not.toHaveBeenCalled();
      });

      it.each(['the store changes', 'the app quits'] as const)('stops nothing when %s while the signal is read', async (change) => {
        let scope = 'account:org';
        const h: Harness = harness({
          signal: () => {
            if (change === 'the app quits') h.quitting = true;
            else scope = 'account:other';
            return WAITING;
          },
          overrides: { currentScope: () => scope },
        });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'unavailable' });
        expect(h.hosts[0].stops).toBe(0);
        expect(h.client.relaunch).not.toHaveBeenCalled();
      });

      it.each([
        ['the app quits as the relaunch reads the login shell', 'relaunch'],
        ['the store changes while the tab stops', 'stop'],
      ] as const)('answers unavailable_after_stop, which no Retry takes, when %s', async (_case, at) => {
        let scope = 'account:org';
        let started = false;
        const h: Harness = harness({
          signal: () => WAITING,
          overrides: {
            currentScope: () => scope,
            preflight: async () => {
              if (started && at === 'relaunch') h.quitting = true;
              return READY;
            },
          },
        });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        started = true;
        if (at === 'stop') {
          vi.mocked(h.client.hostedTabExit).mockImplementationOnce(async () => {
            scope = 'account:other';
            return { ok: true };
          });
        }
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'unavailable_after_stop' });
        expect(h.hosts[0].hangUps).toBe(1);
        expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, expect.objectContaining({ quitting: true }), 41);
        expect(h.client.relaunch).not.toHaveBeenCalled();
      });

      it('answers running, and reads and stops nothing, while a relaunch of the agent is under way', async () => {
        const h = harness({ signal: () => WAITING });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        h.hosts[0].post({ type: 'exit', exitCode: 1 });
        await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
        let answer!: () => void;
        const answered = new Promise<void>((resolve) => { answer = resolve; });
        vi.mocked(h.client.relaunch).mockImplementationOnce(async (sessionId) => {
          await answered;
          return { ok: true, answer: relaunched({ session_id: sessionId }) };
        });
        const resumed = launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 });
        await vi.waitFor(() => expect(h.client.relaunch).toHaveBeenCalled());
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'running' });
        expect(h.client.resumeSignal).not.toHaveBeenCalled();
        expect(h.client.hostedTabExit).toHaveBeenCalledOnce();
        answer();
        expect(await resumed).toEqual({ ok: true });
        expect(h.client.relaunch).toHaveBeenCalledOnce();
      });

      it("waits for the stopped claude's exit before the relaunch writes Claude Code's config", async () => {
        const h: Harness = harness({
          trustWait: 'served', gitRoots: twoRepos, signal: () => WAITING,
          relaunch: (id) => ({ ok: true, answer: relaunched({
            session_id: id, conversation_empty: true, start_line: START_LINE, claude_trust: trust({ trusted_resources: ['res_1'] }),
          }) }),
          /* A claude that saves its config as it exits, a moment after the hang-up. */
          host: () => new FakeHost(undefined, (host) => {
            setTimeout(() => {
              h.order.push('claudeExited');
              host.post({ type: 'exit', exitCode: 129 });
            }, 5);
          }),
        });
        const launcher = createFactoryLauncher(h.deps);
        expect((await launcher.launch('ask_1')).ok).toBe(true);
        expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
        expect(h.hosts[0].hangUps).toBe(1);
        expect(h.deps.killProcessGroup).not.toHaveBeenCalled();
        const exited = h.order.indexOf('claudeExited');
        expect(exited).toBeGreaterThan(-1);
        expect(exited).toBeLessThan(h.order.lastIndexOf('recordTrust'));
        expect(exited).toBeLessThan(h.order.lastIndexOf('relaunch'));
      });
    });
  });

  it('asks the sidecar with a fresh session id and registers its tokens against the launch seq', async () => {
    const h = harness();
    await createFactoryLauncher(h.deps).launch('ask_1');
    expect(h.client.goCheck).toHaveBeenCalledWith({
      ask_id: 'ask_1', session_id: SESSION, telemetry: 'cowork', harness_version: '2.1.335',
    }, null);
    expect(h.client.registerTokens).toHaveBeenCalledWith(SESSION, 41, expect.objectContaining({
      hooks: expect.stringMatching(/^[0-9a-f]{64}$/),
    }));
  });

  /* The window names the language it shows; the go check tells the sidecar
     a supported one, so an Anton agent's first turn answers in it. */
  it.each([['pt-BR', 'pt-BR'], ['pt-PT', 'pt-BR'], ['tlh', null], [undefined, null]] as const)(
    "names the window's language %s to the go check as %s", async (uiLocale, sent) => {
      const h = harness();
      await createFactoryLauncher(h.deps).launch('ask_1', undefined, uiLocale === undefined ? {} : { uiLocale });
      expect(h.client.goCheck).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ask_id: 'ask_1' }), sent);
    },
  );

  it("sends no version when the checks couldn't read one, and launches anyway", async () => {
    const h = harness({ preflight: { ...READY, harnessVersion: null } });
    const result = await createFactoryLauncher(h.deps).launch('ask_1');
    expect(result.ok).toBe(true);
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ harness_version: null }), null);
  });

  it('records the tab row with the pid and announces the agent', async () => {
    const h = harness();
    const result = await createFactoryLauncher(h.deps).launch('ask_1');
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, {
      harness_session_id: '3b2f6a9e-1c44-4d5e-9e8a-000000000002',
      pid: 4242,
      claude_config_dir: '/Users/me/.claude',
      cwd: WORKTREE,
      worktree: 'wt_1',
      extra_dirs: [OTHER_WORKTREE],
      resume_effort: 'high',
      permission_pick: null,
      bypass_available: false,
      cowork_tools: 'flags',
    }, 41);
    const agent = { sessionId: SESSION, launchSeq: 41, name: 'start-work-12', flowAgent: 'start_work', workItemId: '00000012-0000-4000-8000-000000000012', cliVersion: '2.1.335',
      model: 'claude-sonnet-5-5', effort: 'high', ultracode: false, permissionMode: null, cwd: WORKTREE, commit: 'abc1234',
      launchMode: 'own_login', running: true, exitCode: null };
    expect(result).toEqual({ ok: true, agent });
    expect(h.events).toEqual([{ type: 'opened', agent }]);
  });

  it('writes the session folder with the memory and the telemetry token when Cowork collects telemetry', async () => {
    const h = harness();
    await createFactoryLauncher(h.deps).launch('ask_1');
    const [paths, contents] = vi.mocked(h.deps.writeFolder).mock.calls[0];
    expect(paths.folder).toBe(`${ACCOUNT_HOME}/factory/sessions/${SESSION}`);
    expect(contents.memoryMd).toBe('# Rules\n');
    expect(contents.pluginSkills).toEqual([{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }]);
    expect(JSON.stringify(contents.settings)).toContain('t'.repeat(43));
  });

  it('writes an approved Build part’s worktree edit rules, and turns plan mode’s auto mode off for every agent that asks first', async () => {
    const settingsOf = async (answer: Partial<GoCheckAnswer>) => {
      const h = harness({ answer: { flow_agent: 'build', ...answer } });
      /* A Build go starts only after its branch step, as a part's does. */
      const approval = { decision: 'start' as const, opened_seq: 7, start_line: 'Use this edit',
        pick: { harness: 'claude_code' as const, model: null, effort: null, ultracode: false }, memory_level: null };
      const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {
        expectedOpenedSeq: 7, branchApproval: approval, skillWarningRevision: 'a'.repeat(64),
        branch: { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-fix-the-flaky-login-test' },
      });
      expect(result.ok).toBe(true);
      return vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings as SessionSettings;
    };
    const part = await settingsOf({ ask_first: true, plan_approved: true });
    expect(part.useAutoModeDuringPlan).toBe(false);
    expect(part.permissions.allow).toEqual(['mcp__cowork__*', `Edit(/${WORKTREE}/**)`, `Edit(/${OTHER_WORKTREE}/**)`]);
    expect(part.permissions.ask).toEqual(expect.arrayContaining([`Edit(/${WORKTREE}/.codex/**)`, `Edit(/${OTHER_WORKTREE}/.mcp.json)`]));
    const asking = await settingsOf({ ask_first: true });
    expect(asking.useAutoModeDuringPlan).toBe(false);
    expect(JSON.stringify(asking.permissions)).not.toContain('Edit(');
    const plain = await settingsOf({});
    expect(plain).not.toHaveProperty('useAutoModeDuringPlan');
    expect(JSON.stringify(plain.permissions)).not.toContain('Edit(');
  });

  it('writes a writer’s worktree edit rules again on a restore and a Resume after the user approved its plan, and never in a Project folder', async () => {
    const settingsOf = async (answer: Partial<ClaudeRelaunchAnswer>, start: 'restore' | 'resume' | 'reopen' = 'restore') => {
      const h = harness({ relaunch: (sessionId) => ({ ok: true, answer: relaunched({ session_id: sessionId, flow_agent: 'build', ...answer }) }) });
      const launcher = createFactoryLauncher(h.deps);
      const result = start === 'resume'
        ? await launcher.resumeStopped(SESSION, { launchSeq: 41, harness: 'claude_code' })
        : await launcher.relaunch(SESSION, { intent: start, seq: 41, announce: false });
      expect(result.ok).toBe(true);
      return vi.mocked(h.deps.rewriteFolder).mock.calls[0][1].settings as SessionSettings;
    };
    for (const start of ['restore', 'resume'] as const) {
      const approved = await settingsOf({ ask_first: true, plan_approved: true }, start);
      expect(approved.useAutoModeDuringPlan).toBe(false);
      expect(approved.permissions.allow).toEqual(['mcp__cowork__*', `Edit(/${WORKTREE}/**)`, `Edit(/${OTHER_WORKTREE}/**)`]);
    }
    /* A reopen is a new start, so it writes no rules even when an answer
       says the plan was approved. */
    const reopened = await settingsOf({ ask_first: true, plan_approved: true }, 'reopen');
    expect(reopened.useAutoModeDuringPlan).toBe(false);
    expect(JSON.stringify(reopened.permissions)).not.toContain('Edit(');
    const before = await settingsOf({ ask_first: true });
    expect(before.useAutoModeDuringPlan).toBe(false);
    expect(JSON.stringify(before.permissions)).not.toContain('Edit(');
    const projectFolder = await settingsOf({ ask_first: true, plan_approved: true, worktree: null, extra_dirs: [] });
    expect(JSON.stringify(projectFolder.permissions)).not.toContain('Edit(');
  });

  describe('the edit asks of an agent that may run in auto mode', () => {
    const PROJECT_FOLDER = '/Users/me/projects/alpha';
    const LISTED_FOLDER = '/Users/me/notes/alpha';
    const SHARED_FOLDER = '/Users/me/shared';
    /* A no-remote Project's own folder and a folder it lists, which the
       sidecar prepares as project_folder rows with no public id. */
    const IN_PROJECT_FOLDERS: WorktreesResult = {
      ok: true, shellFallback: null,
      answer: { setup: null, worktrees: [
        { worktreeId: null, resourceId: null, path: PROJECT_FOLDER, commit: null, sourceDirty: false, reused: false },
        { worktreeId: null, resourceId: 'res_notes', path: LISTED_FOLDER, commit: null, sourceDirty: false, reused: false },
      ] },
    };
    const carveOuts = (folder: string) => CARVE_OUTS.map((carveOut) => `Edit(/${folder}/${carveOut})`);
    const edits = (settings: SessionSettings) => ({
      allow: settings.permissions.allow.filter((rule) => rule.startsWith('Edit(')),
      ask: settings.permissions.ask.filter((rule) => rule.startsWith('Edit(')),
    });
    const NONE = { allow: [], ask: [] };
    const IN_WORKTREES = { allow: [], ask: [...carveOuts(WORKTREE), ...carveOuts(OTHER_WORKTREE)] };

    const launchedSettings = async (answer: GoCheckFields, prepared?: PrepareResult) => {
      const h = harness({ answer, ...(prepared && { prepared }) });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      return vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings as SessionSettings;
    };

    const relaunchedSettings = async (answer: Partial<ClaudeRelaunchAnswer>, start: 'restore' | 'resume' = 'restore') => {
      const h = harness({ relaunch: (sessionId) => ({ ok: true, answer: relaunched({ session_id: sessionId, ...answer }) }) });
      const launcher = createFactoryLauncher(h.deps);
      const result = start === 'resume'
        ? await launcher.resumeStopped(SESSION, { launchSeq: 41, harness: 'claude_code' })
        : await launcher.relaunch(SESSION, { intent: start, seq: 41, announce: false });
      expect(result.ok).toBe(true);
      const [spawned] = h.hosts[0].started;
      return { settings: vi.mocked(h.deps.rewriteFolder).mock.calls[0][1].settings as SessionSettings, args: spawned.args };
    };

    it('asks before each carve-out inside the folders Cowork made, and before every edit inside a folder the agent works in in place', async () => {
      expect(edits(await launchedSettings({ mode: 'auto', permission_mode: 'auto' }))).toEqual(IN_WORKTREES);
      /* The user's own defaultMode starts a launch that passes no mode in auto mode too. */
      const userAuto = harness({ keys: { ...NO_KEYS, settings: [{
        scope: 'user', path: '/user/settings.json', enabledPlugins: {}, disablesAutoMode: false, disablesHooks: false,
        permissions: { defaultMode: 'auto', allow: [], ask: [], deny: [] } }] } });
      expect((await createFactoryLauncher(userAuto.deps).launch('ask_1')).ok).toBe(true);
      expect(edits(vi.mocked(userAuto.deps.writeFolder).mock.calls[0][1].settings as SessionSettings)).toEqual(IN_WORKTREES);
      /* The Project's extra folders, which every agent of the Project may write, get no ask. */
      const inPlace = await launchedSettings({ mode: 'auto', permission_mode: 'auto', extra_folders: [SHARED_FOLDER] }, IN_PROJECT_FOLDERS);
      expect(edits(inPlace)).toEqual({ allow: [], ask: [`Edit(/${PROJECT_FOLDER}/**)`, `Edit(/${LISTED_FOLDER}/**)`] });
    });

    it('writes no edit rule for a Manual launch, in a worktree or in place', async () => {
      expect(edits(await launchedSettings({ permission_mode: 'default', ask_first: true }))).toEqual(NONE);
      expect(edits(await launchedSettings({ permission_mode: 'default', ask_first: true }, IN_PROJECT_FOLDERS))).toEqual(NONE);
    });

    it('gives an Auto Build part whose split plan the user approved its worktree edit rules, each carve-out once', async () => {
      const h = harness({ answer: { flow_agent: 'build', mode: 'auto', permission_mode: 'auto', plan_approved: true } });
      const approval = { decision: 'start' as const, opened_seq: 7, start_line: 'Use this edit',
        pick: { harness: 'claude_code' as const, model: null, effort: null, ultracode: false }, memory_level: null };
      const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {
        expectedOpenedSeq: 7, branchApproval: approval, skillWarningRevision: 'a'.repeat(64),
        branch: { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-fix-the-flaky-login-test' },
      });
      expect(result.ok).toBe(true);
      const settings = vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings as SessionSettings;
      expect(edits(settings)).toEqual({ allow: [`Edit(/${WORKTREE}/**)`, `Edit(/${OTHER_WORKTREE}/**)`], ask: IN_WORKTREES.ask });
      expect(settings).not.toHaveProperty('useAutoModeDuringPlan');
    });

    it('asks the same way on a restore and a Resume, and while a relaunch keeps an agent whose go picked auto in plan mode', async () => {
      for (const start of ['restore', 'resume'] as const) {
        const { settings } = await relaunchedSettings({ permission_pick: 'auto', permission_mode: 'auto' }, start);
        expect(edits(settings), start).toEqual(IN_WORKTREES);
      }
      /* Waiting on its plan's go, the agent restarts in plan mode, and the approval sends it back to auto. */
      const planning = await relaunchedSettings({ permission_pick: 'auto', permission_mode: 'plan' });
      expect(flagValue(planning.args, '--permission-mode')).toBe('plan');
      expect(edits(planning.settings)).toEqual(IN_WORKTREES);
      const inPlace = await relaunchedSettings({ permission_pick: 'auto', worktree: null, cwd: PROJECT_FOLDER, extra_dirs: [LISTED_FOLDER] });
      expect(edits(inPlace.settings)).toEqual({ allow: [], ask: [`Edit(/${PROJECT_FOLDER}/**)`, `Edit(/${LISTED_FOLDER}/**)`] });
      const manual = await relaunchedSettings({ permission_pick: 'default', permission_mode: 'default', ask_first: true });
      expect(edits(manual.settings)).toEqual(NONE);
      const manualInPlace = await relaunchedSettings({ permission_pick: 'default', ask_first: true, worktree: null, cwd: PROJECT_FOLDER, extra_dirs: [] });
      expect(edits(manualInPlace.settings)).toEqual(NONE);
    });

    it("asks before every edit of a coordinator in auto mode in the project's own folders, at its go and on a restore", async () => {
      const coordinator = { flow_agent: 'coordinator', work_item_id: null, name: 'coord-alpha' } as const;
      const inPlace = { allow: [], ask: [`Edit(/${PROJECT_FOLDER}/**)`, `Edit(/${LISTED_FOLDER}/**)`] };
      const h = harness({
        answer: { ...coordinator, start_line: 'You coordinate alpha.', mode: 'auto', permission_mode: 'auto' }, prepared: IN_PROJECT_FOLDERS,
      });
      expect((await createFactoryLauncher(h.deps).launch('ask_coord')).ok).toBe(true);
      expect(flagValue(h.hosts[0].started[0].args, '--permission-mode')).toBe('auto');
      expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1].worktree).toBeNull();
      expect(edits(vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings as SessionSettings)).toEqual(inPlace);
      const restored = await relaunchedSettings({
        ...coordinator, permission_pick: 'auto', permission_mode: 'auto', worktree: null, cwd: PROJECT_FOLDER, extra_dirs: [LISTED_FOLDER],
      });
      expect(flagValue(restored.args, '--permission-mode')).toBe('auto');
      expect(edits(restored.settings)).toEqual(inPlace);
    });
  });

  it('names the memory folder in settings.json only when one is in effect', async () => {
    const folder = '/Users/me/notes/claude-memory';
    const named = harness({ answer: { auto_memory_directory: folder } });
    await createFactoryLauncher(named.deps).launch('ask_1');
    /* The folder's contents carry settings.json's own type, so a key the launcher writes is checked against it. */
    expectTypeOf(vi.mocked(named.deps.writeFolder).mock.calls[0][1].settings).toEqualTypeOf<SessionSettings | Record<string, never>>();
    expect(vi.mocked(named.deps.writeFolder).mock.calls[0][1].settings).toMatchObject({ autoMemoryDirectory: folder });
    const none = harness();
    await createFactoryLauncher(none.deps).launch('ask_1');
    expect(vi.mocked(none.deps.writeFolder).mock.calls[0][1].settings).not.toHaveProperty('autoMemoryDirectory');
  });

  it("gives settings.json a read rule for each folder the go's answer names, and its typing the same folders", async () => {
    const h = harness({ answer: { read_folders: ['/Users/me/alpha/library/images'] } });
    const launcher = createFactoryLauncher(h.deps);
    if (!(await launcher.launch('ask_1')).ok) throw new Error('expected a launch');
    const settings = vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings as SessionSettings;
    expect(settings.permissions.allow).toEqual(['mcp__cowork__*', 'Read(//Users/me/alpha/library/images/**)']);
    /* A Chat send's image paths in these folders go in as pastes (tray-send.ts). */
    expect(launcher.typingTerminal(SESSION)?.readFolders()).toEqual(['/Users/me/alpha/library/images']);
  });

  /* The sidecar checks the memory folder against its own environment, which
     it inherits from desktop main, while the tab runs with the login
     shell's. */
  describe("against the tab environment's config folders", () => {
    afterEach(() => { vi.unstubAllEnvs(); });

    it.each(MEMORY_FOLDER_CASES)('$verdict $name', async ({ folder, verdict }) => {
      vi.stubEnv('CLAUDE_CONFIG_DIR', '/Users/me/.claude');
      vi.stubEnv('CODEX_HOME', '/Users/me/.codex');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const h = harness({ preflight: MOVED_CONFIG, answer: { auto_memory_directory: folder } });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      const { settings } = vi.mocked(h.deps.writeFolder).mock.calls[0][1];
      expectMemoryFolderVerdict(settings, warn, folder, verdict);
      warn.mockRestore();
    });
  });

  /* The sidecar refuses a Library folder over the config folders its own
     environment names, which it inherits from desktop main, while the tab
     runs with the login shell's. */
  describe("against every Project's Library folder", () => {
    afterEach(() => { vi.unstubAllEnvs(); });

    it.each(LIBRARY_FOLDER_OVER_CONFIG)('stops before the session files when a Library folder is $name, and names both folders', async ({ folder, configFolder }) => {
      vi.stubEnv('CLAUDE_CONFIG_DIR', '/Users/me/.claude');
      vi.stubEnv('CODEX_HOME', '/Users/me/.codex');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const h = harness({ preflight: MOVED_CONFIG, answer: { library_folders: ['/Users/me/notes', folder] } });
        expect(await createFactoryLauncher(h.deps).launch('ask_1'))
          .toEqual({ ok: false, refusal: { code: 'library_folder_overlaps_config', overlap: { libraryFolder: folder, configFolder } } });
        expect(h.hosts).toEqual([]);
        /* The go's answer names the folders, and the check stops it before
           any token, worktree, sideload or file. */
        expect(h.client.registerTokens).not.toHaveBeenCalled();
        expect(h.deps.prepareWorktrees).not.toHaveBeenCalled();
        expect(h.deps.sideload.deliver).not.toHaveBeenCalled();
        expect(h.deps.writeFolder).not.toHaveBeenCalled();
        expect(h.order).toEqual(['goCheck', 'launchFailed']);
        expect(h.client.launchFailed).toHaveBeenCalledExactlyOnceWith(SESSION, 'spawn_failed', undefined, undefined);
        expectLibraryFolderStopLogged(warn, folder);
      } finally {
        warn.mockRestore();
      }
    });

    it("stops when a Library folder holds ~/.claude, Claude Code's config folder while the shell names none", async () => {
      const h = harness({ answer: { library_folders: ['/Users/me/dotfiles', '/Users/me'] } });
      expect(await createFactoryLauncher(h.deps).launch('ask_1')).toEqual({
        ok: false, refusal: { code: 'library_folder_overlaps_config', overlap: { libraryFolder: '/Users/me', configFolder: '/Users/me/.claude' } },
      });
      expect(h.deps.writeFolder).not.toHaveBeenCalled();
      const memory = harness({ answer: { library_folders: ['/Users/me/.claude/projects/-Users-me-src-repo/memory'] } });
      expect(await createFactoryLauncher(memory.deps).launch('ask_1')).toEqual({
        ok: false, refusal: {
          code: 'library_folder_overlaps_config',
          overlap: { libraryFolder: '/Users/me/.claude/projects/-Users-me-src-repo/memory', configFolder: '/Users/me/.claude' },
        },
      });
    });

    /* The check reads the config folders from the login shell's read,
       which desktop main caches, and the user moves a config folder out of
       the Library folder in the shell's startup file: the Retry after a
       stop reads the shell again, with no restart. */
    it('reads the login shell again, fresh, at the go after a stop, so a config folder moved out of the Library folder launches', async () => {
      const preflight = shellMovedOut();
      const h = harness({ answer: { library_folders: ['/Users/me/notes'] }, overrides: { preflight } });
      const launcher = createFactoryLauncher(h.deps);
      expect(await launcher.launch('ask_1')).toEqual({ ok: false, refusal: { code: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP } });
      expect(preflight).toHaveBeenLastCalledWith('claude_code');
      expect((await launcher.launch('ask_1')).ok).toBe(true);
      expect(preflight).toHaveBeenLastCalledWith('claude_code', undefined, { fresh: true });
      expect(h.hosts).toHaveLength(1);
      /* A go the check let through takes the cached read again. */
      await launcher.launch('ask_2');
      expect(preflight).toHaveBeenLastCalledWith('claude_code');
    });

    it('launches with a Library folder beside every config folder', async () => {
      const h = harness({ preflight: MOVED_CONFIG, answer: { library_folders: LIBRARY_FOLDERS_BESIDE } });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      expect(h.hosts).toHaveLength(1);
      expect(h.client.launchFailed).not.toHaveBeenCalled();
    });

    /* Claude Code never loads Codex's home or ~/.agents. */
    it.each(LIBRARY_FOLDER_OVER_CODEX_CONFIG)('launches a Claude Code tab with a Library folder over $name, which only a Codex tab loads', async ({ folder }) => {
      const h = harness({ preflight: MOVED_CONFIG, answer: { library_folders: [folder] } });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      expect(h.hosts).toHaveLength(1);
    });

    /* Each ask keeps its own stop, so another go the check lets through,
       on the cached read, leaves the fresh read for the stopped ask's
       Retry. */
    it("reads the shell fresh at a stopped ask's Retry after another ask's go passed", async () => {
      const preflight = shellMovedOut();
      let library = ['/Users/me/notes'];
      const h = harness({ go: (id) => ({ ok: true, answer: yes(id, { library_folders: library }), target: TARGET }), overrides: { preflight } });
      const launcher = createFactoryLauncher(h.deps);
      expect(await launcher.launch('ask_1')).toEqual({ ok: false, refusal: { code: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP } });
      library = [];
      expect((await launcher.launch('ask_2')).ok).toBe(true);
      expect(preflight).toHaveBeenLastCalledWith('claude_code');
      library = ['/Users/me/notes'];
      expect((await launcher.launch('ask_1')).ok).toBe(true);
      expect(preflight).toHaveBeenLastCalledWith('claude_code', undefined, { fresh: true });
    });
  });

  it("keeps Cowork's telemetry out of the settings when the user exports their own", async () => {
    const h = harness({ overrides: { telemetryChoice: vi.fn(async () => 'user_exporter' as const) } });
    await createFactoryLauncher(h.deps).launch('ask_1');
    const [, contents] = vi.mocked(h.deps.writeFolder).mock.calls[0];
    expect(JSON.stringify(contents.settings)).not.toContain('t'.repeat(43));
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ telemetry: 'user_exporter' }), null);
  });

  it("records the user's own exporter when the sidecar has no port for Cowork's block", async () => {
    const h = harness({ overrides: { sidecarPort: () => null } });
    await createFactoryLauncher(h.deps).launch('ask_1');
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ telemetry: 'user_exporter' }), null);
    const [, contents] = vi.mocked(h.deps.writeFolder).mock.calls[0];
    expect(JSON.stringify(contents.settings)).not.toContain('t'.repeat(43));
  });

  it('reads the telemetry choice in the tab environment, before the go check', async () => {
    const h = harness();
    await createFactoryLauncher(h.deps).launch('ask_1');
    expect(h.deps.telemetryChoice).toHaveBeenCalledWith(expect.objectContaining({ PATH: '/usr/bin', TERM: 'xterm-256color' }), undefined);
    expect(vi.mocked(h.deps.telemetryChoice).mock.invocationCallOrder[0]).toBeLessThan(h.client.goCheck.mock.invocationCallOrder[0]);
  });

  describe('the mode Claude Code applies', () => {
    const file = (scope: 'managed' | 'local' | 'project' | 'user', defaultMode: ClaudePermissionMode | null, disablesAutoMode = false, disablesHooks = false) => ({
      scope, path: `/${scope}/settings.json`, enabledPlugins: {}, disablesAutoMode, disablesHooks, permissions: { defaultMode, allow: [], ask: [], deny: [] },
    });
    /* READY with Claude Code's safe mode variable in the tab's login shell. */
    const withSafeMode = (value: string): LaunchPreflight => ({ ...READY, launch: { cliPath: '/Users/me/.local/bin/claude', tabEnv: {
      source: 'login_shell', env: { PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CODE_SAFE_MODE: value },
    } } });
    const shown = async (settings: ClaudePermissionKeys['settings'], harnessVersion: string | null = READY.harnessVersion) => {
      const result = await createFactoryLauncher(harness({ keys: { ...NO_KEYS, settings }, preflight: { ...READY, harnessVersion } }).deps).launch('ask_1');
      if (!result.ok) throw new Error('expected a launch');
      return result.agent.harness === 'codex_engine' || result.agent.harness === 'anton' ? undefined : result.agent.permissionMode;
    };

    /* An agent gets the read gate and the writes' rules in place of the
       Linear and GitHub servers' wildcards, unless it starts in
       bypassPermissions or its hooks may not run. */
    describe('the Linear and GitHub asks', () => {
      const keysWith = (settings: ClaudePermissionKeys['settings']): ClaudePermissionKeys => ({ ...NO_KEYS, settings, mcpServers: [LINEAR_KEY, NOTION_KEY] });
      const launched = async (options: HarnessOptions) => {
        const h = harness(options);
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        return linearGitHubAsks(vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings);
      };

      it('hold the read gate in every start mode but bypassPermissions, from the go or the user\'s own settings', async () => {
        expect(await launched({ keys: keysWith([]) })).toEqual(GATED_ASKS);
        for (const mode of ['default', 'plan', 'acceptEdits', 'auto', 'dontAsk'] as const) {
          expect(await launched({ keys: keysWith([file('user', mode)]) }), mode).toEqual(GATED_ASKS);
          expect(await launched({ keys: keysWith([]), answer: { permission_mode: mode } }), mode).toEqual(GATED_ASKS);
        }
        /* A go's auto mode where a settings file disables it starts in
           default mode. */
        expect(await launched({ keys: keysWith([file('user', null, true)]), answer: { permission_mode: 'auto' } })).toEqual(GATED_ASKS);
        for (const rule of CLAUDE_AI_CONNECTOR_RULES) expect(GATED_ASKS.ask).not.toContain(rule);
        expect(GATED_ASKS.ask).not.toContain('mcp__linear__*');
      });

      it('keep every Linear and GitHub tool asking for a start in bypassPermissions', async () => {
        expect(await launched({ keys: keysWith([file('user', 'bypassPermissions')]) })).toEqual(EVERY_TOOL_ASKS);
        expect(await launched({ keys: keysWith([]), answer: { permission_mode: 'bypassPermissions' } })).toEqual(EVERY_TOOL_ASKS);
      });

      /* The read gate is a hook, so whatever can keep hooks from running
         keeps the wildcards, in auto mode too. */
      it('keeps every Linear and GitHub tool asking when a settings file can turn hooks off', async () => {
        expect(await launched({ keys: keysWith([file('user', null, false, true)]) })).toEqual(EVERY_TOOL_ASKS);
        expect(await launched({ keys: keysWith([file('user', 'auto'), file('managed', null, false, true)]) })).toEqual(EVERY_TOOL_ASKS);
      });

      it('keeps every Linear and GitHub tool asking under a lock outside the settings files, or in safe mode', async () => {
        expect(await launched({ keys: { ...keysWith([]), managedElsewhereStopsHooks: true } })).toEqual(EVERY_TOOL_ASKS);
        expect(await launched({ keys: keysWith([]), answer: { hooks_locked: true } })).toEqual(EVERY_TOOL_ASKS);
        expect(await launched({ keys: keysWith([]), preflight: withSafeMode('1') })).toEqual(EVERY_TOOL_ASKS);
        expect(await launched({ keys: keysWith([]), answer: { hooks_locked: false }, preflight: withSafeMode('0') })).toEqual(GATED_ASKS);
      });

      it('keeps every Linear and GitHub tool asking on a Claude Code too old for the gate, or one whose version went unread', async () => {
        expect(await launched({ keys: keysWith([]), preflight: { ...READY, harnessVersion: '2.1.294' } })).toEqual(EVERY_TOOL_ASKS);
        expect(await launched({ keys: keysWith([]), preflight: { ...READY, harnessVersion: '2.1.295' } })).toEqual(GATED_ASKS);
        expect(await launched({ keys: keysWith([]), preflight: { ...READY, harnessVersion: null } })).toEqual(EVERY_TOOL_ASKS);
      });
    });

    /* The send gate follows no start mode: every launch and relaunch gets it,
       or the deny rules and --disallowedTools where it can't hold. */
    describe('the send gate', () => {
      /* Under the HOME of READY's login shell. */
      const DEFAULT_CONFIG = '/Users/me/.claude';
      const sendGateOf = (settings: SessionSettings | Record<string, never>, args: readonly string[]) => {
        const { hooks, permissions, disableAllHooks, isolatePeerMachines } = settings as SessionSettings;
        const entry = hooks.PreToolUse!.find(({ matcher }) => matcher === SEND_GATE_MATCHER);
        return {
          command: entry?.hooks[0].command, deny: permissions.deny, disallowedTools: flagValue(args, '--disallowedTools'),
          disableAllHooks, isolatePeerMachines,
        };
      };
      const gated = (tab: string, personal: string) => ({
        command: sendGateCommand(ACCOUNT_HOME, `${ACCOUNT_HOME}/factory/sessions/${SESSION}`, { tab, personal }),
        deny: undefined, disallowedTools: undefined, disableAllHooks: false, isolatePeerMachines: true,
      });
      const DENIED = {
        command: undefined, deny: ['SendMessage', 'SendFile'], disallowedTools: 'SendMessage,SendFile', disableAllHooks: undefined, isolatePeerMachines: true,
      };
      const launched = async (options: HarnessOptions) => {
        const h = harness(options);
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        return sendGateOf(vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings, h.hosts[0].started[0].args);
      };
      const restored = async (options: HarnessOptions, answer: Partial<ClaudeRelaunchAnswer> = {}) => {
        const h = harness({ ...options, relaunch: (sessionId) => ({ ok: true, answer: relaunched({ session_id: sessionId, ...answer }) }) });
        expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })).toEqual({ ok: true });
        return sendGateOf(vi.mocked(h.deps.rewriteFolder).mock.calls[0][1].settings, h.hosts[0].started[0].args);
      };

      it('goes into a launch in every mode and into a relaunch', async () => {
        for (const mode of ['auto', 'default', 'plan', 'acceptEdits'] as const) {
          expect(await launched({ answer: { permission_mode: mode } }), mode).toEqual(gated(DEFAULT_CONFIG, DEFAULT_CONFIG));
        }
        expect(await restored({})).toEqual(gated(DEFAULT_CONFIG, DEFAULT_CONFIG));
      });

      it("names the config folder of the tab's login shell, and of the profile a relaunch resumes in", async () => {
        expect(await launched({ preflight: MOVED_CONFIG })).toEqual(gated(TAB_CLAUDE_CONFIG, TAB_CLAUDE_CONFIG));
        const profile = process.cwd();
        expect(await restored({ preflight: MOVED_CONFIG }, { launch_mode: 'own_login', claude_config_dir: profile })).toEqual(gated(profile, TAB_CLAUDE_CONFIG));
      });

      describe('on MindsHub', () => {
        const hostedConfig = '/tmp/hosted-claude-config';
        const prepareHostedClaude: NonNullable<FactoryLauncherDeps['prepareHostedClaude']> = async ({ env }) => {
          const lease = { token: 'session-only', baseUrl: 'http://127.0.0.1:47311/x', access: async () => 'active' as const, revoke: async () => {} };
          const hostedEnv = { ...env };
          applyMindsHubEnvironment(hostedEnv, lease, hostedConfig, true);
          return { lease, telemetryChoice: 'cowork', env: hostedEnv };
        };
        const answer = { launch_mode: 'mindshub', project_id: 'project-1' } as const;

        it("names the hosted tab's own config folder beside the user's", async () => {
          expect(await launched({ answer, overrides: { prepareHostedClaude } })).toEqual(gated(hostedConfig, DEFAULT_CONFIG));
          expect(await restored({ overrides: { prepareHostedClaude } }, answer)).toEqual(gated(hostedConfig, DEFAULT_CONFIG));
        });

        /* The hosted tab goes without the shell's safe mode variable
           (applyMindsHubEnvironment()), so its hooks run. */
        it("holds while the user's shell sets safe mode, which the hosted tab doesn't get", async () => {
          const options: HarnessOptions = { preflight: withSafeMode('1'), overrides: { prepareHostedClaude } };
          expect(await launched({ ...options, answer })).toEqual(gated(hostedConfig, DEFAULT_CONFIG));
          for (const conversation_empty of [false, true]) {
            expect(await restored(options, { ...answer, conversation_empty })).toEqual(gated(hostedConfig, DEFAULT_CONFIG));
          }
        });
      });

      it('gives way to the deny rules when hooks can be turned off or Claude Code is too old', async () => {
        for (const options of [
          { keys: { ...NO_KEYS, settings: [file('user', null, false, true)] } },
          { keys: { ...NO_KEYS, managedElsewhereStopsHooks: true } }, { preflight: withSafeMode('true') },
          { preflight: { ...READY, harnessVersion: '2.1.294' } }, { preflight: { ...READY, harnessVersion: null } },
        ]) {
          expect(await launched(options)).toEqual(DENIED);
          for (const conversation_empty of [false, true]) expect(await restored(options, { conversation_empty })).toEqual(DENIED);
        }
      });

      it('gives way to the deny rules when the last managed settings report locks hooks, and holds when it doesn’t', async () => {
        expect(await launched({ answer: { hooks_locked: true } })).toEqual(DENIED);
        expect(await launched({ answer: { hooks_locked: false } })).toEqual(gated(DEFAULT_CONFIG, DEFAULT_CONFIG));
        for (const conversation_empty of [false, true]) {
          expect(await restored({}, { conversation_empty, hooks_locked: true })).toEqual(DENIED);
          expect(await restored({}, { conversation_empty, hooks_locked: false })).toEqual(gated(DEFAULT_CONFIG, DEFAULT_CONFIG));
        }
      });

      it('holds in a tab whose safe mode variable is off', async () => {
        for (const value of ['0', 'false', '']) expect(await launched({ preflight: withSafeMode(value) }), value).toEqual(gated(DEFAULT_CONFIG, DEFAULT_CONFIG));
      });

      it('writes the helper again before the folder of each start, and fails the start when it can’t', async () => {
        const h = harness();
        expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
        expect(h.deps.installSendGate).toHaveBeenCalledExactlyOnceWith(ACCOUNT_HOME);
        expect(h.deps.installSendGate).toHaveBeenCalledBefore(vi.mocked(h.deps.writeFolder));
        const again = harness({ relaunch: (sessionId) => ({ ok: true, answer: relaunched({ session_id: sessionId }) }) });
        expect(await createFactoryLauncher(again.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })).toEqual({ ok: true });
        expect(again.deps.installSendGate).toHaveBeenCalledExactlyOnceWith(ACCOUNT_HOME);
        expect(again.deps.installSendGate).toHaveBeenCalledBefore(vi.mocked(again.deps.rewriteFolder));

        const failing = harness({ overrides: { installSendGate: () => { throw new Error('EACCES'); } } });
        expect(await createFactoryLauncher(failing.deps).launch('ask_1')).toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'files_failed' } });
        expect(failing.hosts).toEqual([]);
      });
    });

    it('shows managed first, and never a project auto or bypassPermissions', async () => {
      expect(await shown([file('project', 'bypassPermissions'), file('user', 'acceptEdits')])).toBe('acceptEdits');
      expect(await shown([file('local', 'auto'), file('project', 'plan'), file('user', 'acceptEdits')])).toBe('plan');
      expect(await shown([file('project', 'auto')])).toBeNull();
      expect(await shown([file('managed', 'default'), file('local', 'plan')])).toBe('default');
    });

    it('persists whether the settings make bypass available to the launched tab', async () => {
      for (const [scope, expected] of [['user', true], ['project', false]] as const) {
        const h = harness({ keys: { ...NO_KEYS, settings: [file(scope, 'bypassPermissions')] } });
        await createFactoryLauncher(h.deps).launch('ask_1');
        expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ bypass_available: expected }), 41);
      }
    });

    it('shows default for a lone project bypassPermissions, which Claude Code starts in', async () => {
      expect(await shown([file('project', 'bypassPermissions')])).toBe('default');
    });

    it('shows a project bypassPermissions on a Claude Code that applies it: below 2.1.257, or unread', async () => {
      expect(await shown([file('project', 'bypassPermissions'), file('user', 'acceptEdits')], '2.1.256')).toBe('bypassPermissions');
      expect(await shown([file('project', 'bypassPermissions'), file('user', 'acceptEdits')], null)).toBe('bypassPermissions');
    });

    it('shows default where a settings file turns auto mode off', async () => {
      expect(await shown([file('managed', null, true)])).toBe('default');
      expect(await shown([file('user', 'auto', true)])).toBe('default');
    });

    /* redirects.ts reads Shift+Tab as the bypass offer only in a launch that
       started in bypassPermissions (Reading.bypassLaunch). */
    it('hands the prompt reading the mode the launch started in, so only a bypassPermissions Claude Code applies reads as a bypass launch', async () => {
      const context = { askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], screenIdleClear: false, screenGated: false, sinceMarkMs: null } as const;
      const handed = async (settings: ClaudePermissionKeys['settings'], harnessVersion: string | null = READY.harnessVersion) => {
        const h = harness({ keys: { ...NO_KEYS, settings }, preflight: { ...READY, harnessVersion } });
        const launcher = createFactoryLauncher(h.deps);
        if (!(await launcher.launch('ask_1')).ok) throw new Error('expected a launch');
        launcher.typingTerminal(SESSION)?.promptInput(context);
        return vi.mocked(h.deps.redirects.promptInput).mock.calls.at(-1)?.[1].permissionMode;
      };
      expect(await handed([file('user', 'bypassPermissions')])).toBe('bypassPermissions');
      expect(await handed([file('project', 'bypassPermissions')])).toBe('default');
      expect(await handed([file('project', 'bypassPermissions')], '2.1.256')).toBe('bypassPermissions');
      expect(await handed([file('project', 'auto')])).toBeNull();
    });
  });

  it("shows the go's permission pick, else the user's own defaultMode", async () => {
    const keys: ClaudePermissionKeys = {
      ...NO_KEYS,
      settings: [{ scope: 'user', path: '/Users/me/.claude/settings.json', enabledPlugins: {}, disablesAutoMode: false, disablesHooks: false,
        permissions: { defaultMode: 'acceptEdits', allow: [], ask: [], deny: [] } }],
    };
    const own = await createFactoryLauncher(harness({ keys }).deps).launch('ask_1');
    expect(own).toMatchObject({ ok: true, agent: { permissionMode: 'acceptEdits' } });
    const picked = await createFactoryLauncher(harness({ keys, answer: { permission_mode: 'plan' } }).deps).launch('ask_1');
    expect(picked).toMatchObject({ ok: true, agent: { permissionMode: 'plan' } });
  });
});

describe('a launch under disableSideloadFlags', () => {
  const LOCKED = { sideload_locked: true } as const;
  const NO_WORKTREE = [{ code: 'sideload_no_worktree', level: 'warning' }] as const;
  const PROJECT_FOLDER = '/Users/me/projects/alpha';
  const IN_PROJECT_FOLDER: WorktreesResult = {
    ok: true, shellFallback: null,
    answer: { setup: null, worktrees: [{ worktreeId: null, resourceId: null, path: PROJECT_FOLDER, commit: null, sourceDirty: false, reused: false }] },
  };
  const FOLDER = `${ACCOUNT_HOME}/factory/sessions/${SESSION}`;

  it('copies the skills and the entry into the worktree, leaves out both flags and names the session folder in the tab', async () => {
    const h = harness({ answer: LOCKED });
    expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
    expect(h.deps.sideload.deliver).toHaveBeenCalledExactlyOnceWith({
      sessionId: SESSION, worktree: WORKTREE, skills: yes(SESSION).plugin_skills, claudePath: READY.launch!.cliPath,
      env: expect.objectContaining({ PATH: '/usr/bin' }),
    });
    expect(h.order).toEqual(['goCheck', 'registerTokens', 'prepareWorktrees', 'sideloadDeliver', 'writeFolder', 'fork', 'putHostedTab']);
    const [start] = h.hosts[0].started;
    expect(start.args).not.toContain('--plugin-dir');
    expect(start.args).not.toContain('--mcp-config');
    expect(flagValue(start.args, '--settings')).toBe(`${FOLDER}/settings.json`);
    expect(start.env).toMatchObject({ COWORK_SESSION_FOLDER: FOLDER });
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ cowork_tools: 'local_entry' }), 41);
  });

  it("launches without the flags or Cowork's tools when the worktree delivery falls through", async () => {
    const h = harness({ answer: LOCKED });
    vi.mocked(h.deps.sideload.deliver).mockResolvedValueOnce('none');
    expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
    const [start] = h.hosts[0].started;
    expect(start.args).not.toContain('--plugin-dir');
    expect(start.args).not.toContain('--mcp-config');
    expect(start.env).toMatchObject({ COWORK_SESSION_FOLDER: FOLDER });
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ cowork_tools: 'none' }), 41);
  });

  it("refuses an agent in its Project's folder whose start never showed the warning", async () => {
    const h = harness({ answer: LOCKED, prepared: IN_PROJECT_FOLDER });
    expect(await createFactoryLauncher(h.deps).launch('ask_1')).toEqual({
      ok: false, refusal: { code: 'launch_failed', reason: 'sideload_unconfirmed' },
    });
    expect(h.hosts).toHaveLength(0);
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'sideload_unconfirmed', undefined, undefined);
    expect(h.deps.releaseWorktrees).toHaveBeenCalled();
  });

  it("starts an agent in its Project's folder without Cowork's tools after Start anyway, and runs the checks for its project", async () => {
    const preflight = vi.fn(async () => ({ ...READY, checks: [...NO_WORKTREE] }));
    const h = harness({ answer: LOCKED, prepared: IN_PROJECT_FOLDER, overrides: { preflight } });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {
      acknowledgedWarnings: [...NO_WORKTREE], checkContext: { projectId: 'proj_alpha', flowAgent: 'start_work' },
    });
    expect(result.ok).toBe(true);
    expect(preflight).toHaveBeenCalledWith('claude_code', { projectId: 'proj_alpha', flowAgent: 'start_work' });
    expect(h.deps.sideload.deliver).not.toHaveBeenCalled();
    expect(h.deps.sideload.clear).not.toHaveBeenCalled();
    const [start] = h.hosts[0].started;
    expect(start.cwd).toBe(PROJECT_FOLDER);
    expect(start.args).not.toContain('--plugin-dir');
    expect(start.args).not.toContain('--mcp-config');
    expect(start.env).toMatchObject({ COWORK_SESSION_FOLDER: FOLDER });
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ cowork_tools: 'none', worktree: null }), 41);
  });

  it('holds the start for review when the warning shows and the user has not acknowledged it', async () => {
    const h = harness({ answer: LOCKED, preflight: { ...READY, checks: [...NO_WORKTREE] } });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, { checkContext: { projectId: 'proj_alpha', flowAgent: 'start_work' } })).toEqual({
      ok: false, refusal: { code: 'checks', checks: [...NO_WORKTREE] },
    });
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('clears what an earlier locked launch left in the worktree when the lock is gone', async () => {
    const h = harness();
    expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
    expect(h.deps.sideload.clear).toHaveBeenCalledExactlyOnceWith({
      sessionId: SESSION, worktree: WORKTREE, claudePath: READY.launch!.cliPath, env: expect.objectContaining({ PATH: '/usr/bin' }),
    });
    expect(h.deps.sideload.deliver).not.toHaveBeenCalled();
    expect(h.hosts[0].started[0].args).toContain('--plugin-dir');
    /* A local entry an earlier locked launch left for the repository finds
       this session too. */
    expect(h.hosts[0].started[0].env).toMatchObject({ COWORK_SESSION_FOLDER: FOLDER });
  });

  it("copies the skills and the entry into the private folder of an agent with no repository, which needs no warning", async () => {
    const PRIVATE = `${ACCOUNT_HOME}/factory/worktrees/workspaces/${SESSION}/private`;
    const inPrivateFolder: WorktreesResult = {
      ok: true, shellFallback: null,
      answer: { setup: null, worktrees: [{ worktreeId: 'wt_private', resourceId: null, path: PRIVATE, commit: null, sourceDirty: false, reused: false }] },
    };
    const h = harness({ answer: LOCKED, prepared: inPrivateFolder });
    expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
    expect(h.deps.sideload.deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: SESSION, worktree: PRIVATE }));
    const [start] = h.hosts[0].started;
    expect(start.cwd).toBe(PRIVATE);
    expect(start.args).not.toContain('--plugin-dir');
    expect(start.args).not.toContain('--mcp-config');
    expect(start.env).toMatchObject({ COWORK_SESSION_FOLDER: FOLDER });
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ cowork_tools: 'local_entry', worktree: 'wt_private' }), 41);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  it('queues the release at once and sends it after the skills and the entry are gone', async () => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const h = harness({ answer: LOCKED, overrides: { recovery } });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    let cleaned!: () => void;
    vi.mocked(h.deps.sideload.end).mockImplementationOnce(() => new Promise(resolve => { cleaned = resolve; }));
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.deps.sideload.end).toHaveBeenCalledWith(SESSION));
    /* Another start saves the pending writes, the release among them, though
       the cleanup still runs. */
    expect((await launcher.launch('ask_2', undefined, { expectedOpenedSeq: 7 })).ok).toBe(true);
    expect(records).toContainEqual({ scope: 'account:org', sessionId: SESSION, operation: { kind: 'release', seq: 41 } });
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    cleaned();
    await vi.waitFor(() => expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41));
  });

  it('sweeps the entries no agent uses before it releases an agent this run never started', async () => {
    const preflight = vi.fn(async () => READY);
    const h = harness({ overrides: { preflight } });
    const order: string[] = [];
    vi.mocked(h.deps.sideload.sweep).mockImplementation(async () => { order.push('sweep'); });
    vi.mocked(h.deps.sideload.end).mockImplementation(async () => { order.push('end'); });
    vi.mocked(h.deps.releaseWorktrees).mockImplementation(async () => { order.push('release'); return { skipped: null, removed: ['wt_1'], error: null }; });
    expect(await createFactoryLauncher(h.deps).end(SESSION, [])).toEqual({ ok: true });
    expect(order).toEqual(['sweep', 'end', 'release']);
    expect(h.deps.sideload.end).toHaveBeenCalledWith(SESSION);
    /* The sweep asks for the launch itself, only when it has entries to remove. */
    expect(preflight).not.toHaveBeenCalled();
    const [launch] = vi.mocked(h.deps.sideload.sweep).mock.calls[0];
    expect(await launch()).toEqual({ claudePath: READY.launch!.cliPath, env: expect.objectContaining({ PATH: '/usr/bin', TERM: 'xterm-256color' }) });
    expect(preflight).toHaveBeenCalledExactlyOnceWith();
  });

  it('gives the sweep no launch when claude is not found, and releases the agent', async () => {
    const h = harness({ preflight: { ...READY, launch: null } });
    let found: unknown;
    vi.mocked(h.deps.sideload.sweep).mockImplementation(async (launch) => { found = await launch(); });
    expect(await createFactoryLauncher(h.deps).end(SESSION, [])).toEqual({ ok: true });
    expect(found).toBeNull();
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, undefined);
  });

  it('still ends and releases the agent when the preflight the sweep asks for fails', async () => {
    const h = harness({ overrides: { preflight: async () => { throw new Error('the login shell hung'); } } });
    vi.mocked(h.deps.sideload.sweep).mockImplementation(async (launch) => { await launch(); });
    expect(await createFactoryLauncher(h.deps).end(SESSION, [])).toEqual({ ok: true });
    expect(h.deps.sideload.end).toHaveBeenCalledWith(SESSION);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, undefined);
  });

  it('sweeps before it sends each release a quit saved, so a private folder outlives its entry', async () => {
    const [second, third] = ['3b2f6a9e-1c44-4d5e-9e8a-000000000002', '3b2f6a9e-1c44-4d5e-9e8a-000000000003'];
    let records: LaunchRecovery[] = [
      { scope: 'account:org', sessionId: SESSION, operation: { kind: 'release', seq: 41 } },
      { scope: 'account:org', sessionId: second, operation: { kind: 'unconfirmed', askId: 'ask_2', openedSeq: 7, seq: 43 } },
      { scope: 'account:org', sessionId: third, operation: {
        kind: 'row', visible: null, exit: { quitting: true, exit_code: null, pid: 4242 },
        spawn: { harness_session_id: '3b2f6a9e-1c44-4d5e-9e8a-000000000004', pid: 4242, cwd: WORKTREE, worktree: 'wt_private',
          extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'local_entry' },
      } },
    ];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const h = harness({ overrides: { recovery } });
    h.client.putHostedTab.mockResolvedValueOnce({ ok: false, status: 404, launchEnded: true });
    let sweepDone!: () => void;
    const swept = new Promise<void>((resolve) => { sweepDone = resolve; });
    vi.mocked(h.deps.sideload.sweep).mockImplementation(() => swept);
    const reconciled = createFactoryLauncher(h.deps).reregisterTokens();
    await vi.waitFor(() => expect(vi.mocked(h.deps.sideload.sweep).mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    sweepDone();
    await reconciled;
    await vi.waitFor(() => expect(vi.mocked(h.deps.releaseWorktrees).mock.calls).toEqual(expect.arrayContaining([[SESSION, 41], [second, 43], [third, undefined]])));
  });

  it('removes the skills and its share of the entry before the worktrees go at a clean exit, and keeps both after a crash', async () => {
    const clean = harness({ answer: LOCKED });
    const order: string[] = [];
    vi.mocked(clean.deps.sideload.end).mockImplementation(async () => { order.push('end'); });
    vi.mocked(clean.deps.releaseWorktrees).mockImplementation(async () => { order.push('release'); return { skipped: null, removed: ['wt_1'], error: null }; });
    await createFactoryLauncher(clean.deps).launch('ask_1');
    clean.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(order).toEqual(['end', 'release']));
    expect(clean.deps.sideload.end).toHaveBeenCalledWith(SESSION);

    const crashed = harness({ answer: LOCKED });
    await createFactoryLauncher(crashed.deps).launch('ask_1');
    crashed.hosts[0].post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(crashed.client.hostedTabExit).toHaveBeenCalled());
    expect(crashed.deps.sideload.end).not.toHaveBeenCalled();
  });

  it('delivers again on a restore under the lock and records how', async () => {
    const h = harness({ relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, sideload_locked: true }) }) });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    h.hosts[0].post({ type: 'exit', exitCode: 0, signal: 9 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(h.deps.sideload.deliver).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION, worktree: WORKTREE }));
    const { args, env } = h.hosts[1].started[0];
    expect(args).not.toContain('--plugin-dir');
    expect(env).toMatchObject({ COWORK_SESSION_FOLDER: FOLDER });
    expect(h.client.putHostedTab).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ cowork_tools: 'local_entry' }), 42);
  });
});

describe("a sub-session's launch", () => {
  const PARENT_CONVERSATION = '5d2c1b0a-9f8e-4d7c-8b6a-5f4e3d2c1b0a';
  const facts = { parent_session_id: 'p1', fork_of: PARENT_CONVERSATION, fork_config_dir: null, parent_folders: ['/Users/me/wt/parent'], may_write: true } as const;
  const sub = { flow_agent: 'sub_session', name: 'sub-12', start_line: 'Check the tests.', permission_mode: 'acceptEdits', sub_session: facts } as const;

  it("copies the parent's conversation under its own id, in a folder prepared on its ask, with the parent's folder refused", async () => {
    const h = harness({ answer: sub });
    expect((await createFactoryLauncher(h.deps).launch('ask_sub', undefined, { expectedOpenedSeq: 7 })).ok).toBe(true);
    expect(h.deps.prepareWorktrees).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      flowAgent: 'sub_session', opening: { ask_id: 'ask_sub', opened_seq: 7, expected_holder_session_id: null },
    }));
    const { args } = h.hosts[0].started[0];
    expect(flagValue(args, '--resume')).toBe(PARENT_CONVERSATION);
    expect(args[args.indexOf('--resume') + 2]).toBe('--fork-session');
    const own = flagValue(args, '--session-id');
    expect(own).not.toBe(PARENT_CONVERSATION);
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1].harness_session_id).toBe(own);
    expect(flagValue(args, '--permission-mode')).toBe('acceptEdits');
    expect(h.deps.branch.create).not.toHaveBeenCalled();
    const settings = vi.mocked(h.deps.writeFolder).mock.calls[0][1].settings as SessionSettings;
    expect(settings.permissions.deny).toEqual(['Edit(//Users/me/wt/parent/**)']);
    expect(flagValue(args, '--disallowedTools')).toBe('Edit(//Users/me/wt/parent/**)');
  });

  it("refuses its parent's folders again on every relaunch, in the settings and on the command line", async () => {
    const parents = ['/Users/me/wt/parent', '/Users/me/wt/grand (parent)'];
    const h = harness({ relaunch: (sessionId) => ({ ok: true, answer: relaunched({
      session_id: sessionId, flow_agent: 'sub_session', sub_session: { ...facts, parent_folders: parents },
    }) }) });
    expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', seq: 41, announce: false })).toEqual({ ok: true });
    const rules = ['Edit(//Users/me/wt/parent/**)', 'Edit(//Users/me/wt/grand ?parent?/**)'];
    const settings = vi.mocked(h.deps.rewriteFolder).mock.calls[0][1].settings as SessionSettings;
    expect(settings.permissions.deny).toEqual(rules);
    const { args } = h.hosts[0].started[0];
    expect(args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--append-system-prompt-file'))).toEqual(rules);
  });

  it("runs in the config folder the parent's process recorded", async () => {
    const h = harness({ answer: { ...sub, sub_session: { ...facts, fork_config_dir: '/Users/me/.claude-work' } } });
    expect((await createFactoryLauncher(h.deps).launch('ask_sub', undefined, { expectedOpenedSeq: 7 })).ok).toBe(true);
    expect(h.hosts[0].started[0].env.CLAUDE_CONFIG_DIR).toBe('/Users/me/.claude-work');
  });

  it('starts a new conversation without one to copy, and never without the opening that fixed its commit', async () => {
    const fresh = harness({ answer: { ...sub, sub_session: { ...facts, fork_of: null } } });
    expect((await createFactoryLauncher(fresh.deps).launch('ask_sub', undefined, { expectedOpenedSeq: 7 })).ok).toBe(true);
    expect(fresh.hosts[0].started[0].args).not.toContain('--resume');
    const unopened = harness({ answer: sub });
    expect((await createFactoryLauncher(unopened.deps).launch('ask_sub')).ok).toBe(false);
    expect(unopened.deps.prepareWorktrees).not.toHaveBeenCalled();
  });
});

describe("the coordinator's launch", () => {
  const coordinator = { flow_agent: 'coordinator', work_item_id: null, name: 'coord-auth', start_line: 'You coordinate auth.' } as const;

  it('prepares its worktrees with no work item, starts in the first and adds the others', async () => {
    const h = harness({ answer: coordinator });
    const result = await createFactoryLauncher(h.deps).launch('ask_coord');
    expect(h.deps.prepareWorktrees).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sessionId: SESSION, workItemId: null, flowAgent: 'coordinator', retrySetup: false,
    }));
    expect(h.order).toEqual(['goCheck', 'registerTokens', 'prepareWorktrees', 'writeFolder', 'fork', 'putHostedTab']);
    const [start] = h.hosts[0].started;
    expect(start.cwd).toBe(WORKTREE);
    expect(start.args.slice(start.args.indexOf('--add-dir'), start.args.indexOf('--add-dir') + 2)).toEqual(['--add-dir', OTHER_WORKTREE]);
    expect(start.args.at(-1)).toBe('You coordinate auth.');
    expect(result).toEqual({ ok: true, agent: expect.objectContaining({
      name: 'coord-auth', flowAgent: 'coordinator', workItemId: null, cwd: WORKTREE, commit: 'abc1234',
    }) });
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ cwd: WORKTREE, extra_dirs: [OTHER_WORKTREE] }), 41);
  });

  it("adds the Project's extra folders after its other worktrees, and records only the worktrees on the row", async () => {
    const h = harness({ answer: { ...coordinator, extra_folders: [NOTES, PROMPTS] } });
    expect((await createFactoryLauncher(h.deps).launch('ask_coord')).ok).toBe(true);
    const { args } = h.hosts[0].started[0];
    expect(args.slice(args.indexOf('--add-dir'))).toEqual([
      '--add-dir', OTHER_WORKTREE, '--add-dir', NOTES, '--add-dir', PROMPTS, '--', 'You coordinate auth.',
    ]);
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1].extra_dirs).toEqual([OTHER_WORKTREE]);
  });

  it('keeps the work item on every other agent that writes no code', async () => {
    for (const flowAgent of ['start_work', 'answer', 'pr_review'] as const) {
      const h = harness({ answer: { flow_agent: flowAgent } });
      expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
      expect(h.deps.prepareWorktrees).toHaveBeenCalledWith(expect.objectContaining({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent }));
    }
  });
});

describe('a launch that gets no yes', () => {
  it('refuses before opening a tab if Claude disappears after the displayed preflight', async () => {
    const checks: LaunchCheck[] = [{ code: 'cli_missing', level: 'refusal' }];
    const preflight = vi.fn<FactoryLauncherDeps['preflight']>().mockResolvedValue({ checks, harnessVersion: null, launch: null })
      .mockResolvedValueOnce(READY);
    const h = harness({ overrides: { preflight } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.preflight()).toEqual([]);
    expect(await launcher.launch('ask_1')).toEqual({ ok: false, refusal: { code: 'checks', checks } });
    expect(preflight).toHaveBeenCalledTimes(2);
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(0);
  });

  it('refuses while the sidecar is not ready', async () => {
    const checks: LaunchCheck[] = [{ code: 'sidecar_waiting', level: 'wait' }];
    const h = harness({ preflight: { ...READY, checks } });
    expect(await createFactoryLauncher(h.deps).launch('ask_1')).toEqual({ ok: false, refusal: { code: 'checks', checks } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('asks again before consuming the go if a warning appears or changes since the click', async () => {
    const warning: LaunchCheck = { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.320' } };
    const preflight = vi.fn(async () => ({ ...READY, checks: [warning] })).mockResolvedValueOnce({ ...READY, checks: [] });
    const h = harness({ overrides: { preflight } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.preflight()).toEqual([]);
    const refusal = { ok: false, refusal: { code: 'checks', checks: [warning] } };
    expect(await launcher.launch('ask_1')).toEqual(refusal);
    expect(await launcher.launch('ask_1', undefined, {
      acknowledgedWarnings: [{ ...warning, detail: { version: '2.1.319' } }],
    })).toEqual(refusal);
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(0);
    expect((await launcher.launch('ask_1', undefined, { acknowledgedWarnings: [warning], expectedOpenedSeq: 19 })).ok).toBe(true);
    expect(h.client.goCheck).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expected_opened_seq: 19 }), null);
    expect(h.hosts).toHaveLength(1);
  });

  it.each(['user', 'project', 'managed'] as const)('requires Start anyway for a disabled %s plugin and keeps the MCP config when it starts', async layer => {
    const keys: ClaudePermissionKeys = { ...NO_KEYS, settings: [{
      scope: layer === 'project' ? 'project' : 'user',
      path: layer === 'project' ? '/repo/.claude/settings.json' : '/home/dev/.claude/settings.json',
      enabledPlugins: { 'cowork-factory@inline': false },
      disablesAutoMode: false, disablesHooks: false, permissions: { defaultMode: null, allow: [], ask: [], deny: [] },
    }] };
    const warning = { code: 'factory_plugin_disabled', level: 'warning' } as const;
    const disabledLine = 'Follow the work item. Keep my launch note.';
    const disabledMemory = 'Follow the work item.\n\nMy saved standard.';
    const options = { ...(layer !== 'managed' && { keys }), answer: {
      ...(layer === 'managed' && { factory_plugin_enabled: false }), start_line_without_plugin: disabledLine,
      memory_without_plugin: disabledMemory,
    }, relaunch: () => ({ ok: true as const, answer: relaunched({ memory_without_plugin: disabledMemory,
      ...(layer === 'managed' && { factory_plugin_enabled: false }) }) }) };
    const denied = harness(options);
    expect(await createFactoryLauncher(denied.deps).launch('ask_1')).toEqual({ ok: false, refusal: { code: 'spawn_checks', checks: [warning] } });
    expect(denied.hosts).toHaveLength(0);
    const h = harness(options);
    const launcher = createFactoryLauncher(h.deps);
    const result = await launcher.launch('ask_1', undefined, { acknowledgedWarnings: [warning] });
    expect(result).toMatchObject({ ok: true, agent: { projectSkillsOff: true } });
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ project_skills_off: true }), 41);
    const [start] = h.hosts[0].started;
    expect(start.args).toContain('--mcp-config');
    expect(start.args).not.toContain('--plugin-dir');
    expect(start.args).toContain(disabledLine);
    expect(h.deps.writeFolder).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ pluginSkills: [], memoryMd: disabledMemory }));
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(h.deps.rewriteFolder).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ pluginSkills: [], memoryMd: disabledMemory }));
    const [resumed] = h.hosts[1].started;
    expect(resumed.args).toContain('--mcp-config');
    expect(resumed.args).not.toContain('--plugin-dir');
    expect(resumed.args).toContain('--append-system-prompt-file');
  });

  it('passes the go refusal on and forks nothing', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'refused', code: 'go_used' } }) });
    expect(await createFactoryLauncher(h.deps).launch('ask_1')).toEqual({ ok: false, refusal: { code: 'go_refused', go: 'go_used' } });
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(h.client.registerTokens).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(0);
  });

  it("names the skill the go check refused, and passes a refusal that names none on as the go's", async () => {
    const skill = { name: 'kickoff-ticket', layer: 'team', source: 'Platform' } as const;
    const named = harness({ go: () => ({ ok: false, no: { kind: 'refused', code: 'skill_unavailable', skill } }) });
    expect(await createFactoryLauncher(named.deps).launch('ask_1')).toEqual({ ok: false, refusal: { code: 'skill_unavailable', skill } });
    const unnamed = harness({ go: () => ({ ok: false, no: { kind: 'refused', code: 'skill_unavailable', skill: null } }) });
    expect(await createFactoryLauncher(unnamed.deps).launch('ask_1'))
      .toEqual({ ok: false, refusal: { code: 'go_refused', go: 'skill_unavailable' } });
    for (const h of [named, unnamed]) {
      expect(h.client.launchFailed).not.toHaveBeenCalled();
      expect(h.client.registerTokens).not.toHaveBeenCalled();
      expect(h.hosts).toHaveLength(0);
    }
  });

  it("names the extra folder the go check refused, and passes a refusal that names none on as the go's", async () => {
    const named = harness({ go: () => ({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', folder: NOTES } }) });
    expect(await createFactoryLauncher(named.deps).launch('ask_1'))
      .toEqual({ ok: false, refusal: { code: 'extra_folder_unavailable', folder: NOTES } });
    const unnamed = harness({ go: () => ({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', folder: null } }) });
    expect(await createFactoryLauncher(unnamed.deps).launch('ask_1'))
      .toEqual({ ok: false, refusal: { code: 'go_refused', go: 'extra_folder_unavailable' } });
    for (const h of [named, unnamed]) {
      expect(h.client.launchFailed).not.toHaveBeenCalled();
      expect(h.client.registerTokens).not.toHaveBeenCalled();
      expect(h.hosts).toHaveLength(0);
    }
  });

  it('tells the sidecar the launch failed when the go check went unanswered, since the yes may be written', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }) });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 10 })).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'go_check_unanswered', 'ask_1', 10);
    expect(h.hosts).toHaveLength(0);
  });

  /* An older sidecar takes only its own launch failure reasons, so the
     report stays go_check_unanswered, which reopens its ask. */
  it('tells the window the sidecar is outdated for a yes that lacks a field this desktop requires, and reports go_check_unanswered', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'version_mismatch', status: 200 } }) });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 10 }))
      .toEqual({ ok: false, refusal: { code: 'sidecar_outdated' } });
    expect(h.client.launchFailed).toHaveBeenCalledExactlyOnceWith(SESSION, 'go_check_unanswered', 'ask_1', 10);
    expect(h.client.registerTokens).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(0);
  });

  it.each(WRITE_UNANSWERED_REASONS.filter((reason) => reason !== 'version_mismatch'))(
    'reads the unanswered reason %s as no answer', async (reason) => {
      const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason, status: null } }) });
      expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 10 }))
        .toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
      expect(h.client.launchFailed).toHaveBeenCalledExactlyOnceWith(SESSION, 'go_check_unanswered', 'ask_1', 10);
    },
  );

  it.each([
    { kind: 'unavailable', reason: 'unreachable', status: null },
    { kind: 'app_secret_required' },
    { kind: 'sidecar_untrusted' },
  ] as const)('reads $kind as no answer and writes nothing', async (no) => {
    const h = harness({ go: () => ({ ok: false, no }) });
    expect(await createFactoryLauncher(h.deps).launch('ask_1')).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(0);
  });
});

describe('the work item\u2019s branch before the go check', () => {
  const BUILD: BranchTarget = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-fix-the-flaky-login-test' };
  const TAKEN = { resource_id: 'res_1', repo: 'alpha-api', state: 'taken' as const, git: 'refs/heads/jdoe/wi-12-fix-the-flaky-login-test' };
  /* Build and Debug can't launch yet, so these tests let them past the rule
     to follow the branch step; the launch after the go still refuses them. */
  const LAUNCHES = { launchable: (agent: FlowAgent): agent is NoCodeFlowAgent => FLOW_AGENTS.includes(agent) };

  it.each(['claude_code', 'codex_engine', 'anton'] as const)('creates the branch and records the %s click before a successful launch', async harnessName => {
    const h = harness({ answer: { flow_agent: 'build' } });
    h.client.engineOpening = vi.fn(async () => ({ flowAgent: 'build', sessionId: null }));
    const approval = { decision: 'start' as const, opened_seq: 7, start_line: 'Use this edit',
      pick: { harness: harnessName, model: null, effort: null, ultracode: false }, memory_level: null };
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {
      expectedOpenedSeq: 7, branch: BUILD, branchApproval: approval, skillWarningRevision: 'a'.repeat(64),
      ...(harnessName === 'codex_engine' && { engineWorkItemId: BUILD.workItemId }),
      ...(harnessName === 'anton' && { antonWorkItemId: BUILD.workItemId }),
    });
    expect(result.ok).toBe(true);
    expect(h.deps.branch.create).toHaveBeenCalledExactlyOnceWith(BUILD, 'ask_1', expect.any(Function), approval);
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ skill_warning_revision: 'a'.repeat(64) }), null);
    expect(h.order[0]).toBe('makeBranch');
    if (harnessName !== 'claude_code') {
      expect(h.client.engineOpening).toHaveBeenCalledWith(BUILD.workItemId, 'ask_1', 7, harnessName);
      expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ harness: harnessName }), null);
      expect(h.order).toEqual(['makeBranch', 'prepareWorktrees', 'goCheck']);
    } else {
      expect(h.order[1]).toBe('goCheck');
      expect(h.hosts).toHaveLength(1);
    }
  });

  it.each(['claude_code', 'codex_engine', 'anton'] as const)('stops %s before claiming or preparing when the sidecar refuses the branch and click', async harnessName => {
    const h = harness({ made: () => ({ ok: false, refusal: { error: 'code_worktree_unavailable' } }) });
    const approval = { decision: 'start' as const, opened_seq: 7, start_line: 'Build the parser',
      pick: { harness: harnessName, model: null, effort: null, ultracode: false }, memory_level: null };
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {
      expectedOpenedSeq: 7, branch: BUILD, branchApproval: approval,
      ...(harnessName === 'codex_engine' && { engineWorkItemId: BUILD.workItemId }),
      ...(harnessName === 'anton' && { antonWorkItemId: BUILD.workItemId }),
    });
    expect(result).toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'agent_writes_code' } });
    expect(h.deps.branch.create).toHaveBeenCalledExactlyOnceWith(BUILD, 'ask_1', expect.any(Function), approval);
    expect(h.order).toEqual(['makeBranch']);
  });

  it.each(['build', 'debug'] as const)('refuses %s before the checks, the branch and the go while it can\u2019t launch', async (flowAgent) => {
    const preflight = vi.fn(async () => READY);
    const h = harness({ answer: { flow_agent: flowAgent }, overrides: { preflight } });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 7, branch: { ...BUILD, flowAgent } });
    expect(result).toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'agent_writes_code' } });
    expect(preflight).not.toHaveBeenCalled();
    expect(h.deps.branch.create).not.toHaveBeenCalled();
    expect(h.order).toEqual([]);
  });

  it.each(['build', 'debug'] as const)('makes the branch for %s after the checks and before the go check', async (flowAgent) => {
    const preflight = vi.fn(async () => READY);
    const h = harness({ answer: { flow_agent: flowAgent }, overrides: { preflight, ...LAUNCHES } });
    await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 7, branch: { ...BUILD, flowAgent } });
    expect(h.deps.branch.create).toHaveBeenCalledExactlyOnceWith({ ...BUILD, flowAgent }, 'ask_1', expect.any(Function));
    expect(preflight).toHaveBeenCalledBefore(vi.mocked(h.deps.branch.create));
    expect(h.order.slice(0, 2)).toEqual(['makeBranch', 'goCheck']);
  });

  it.each(['start_work', 'pr_review', 'review', 'answer', 'coordinator'] as const)('makes no branch for %s', async (flowAgent) => {
    const h = harness();
    await createFactoryLauncher(h.deps).launch('ask_1', undefined, { branch: { ...BUILD, flowAgent } });
    expect(h.deps.branch.create).not.toHaveBeenCalled();
    expect(h.order[0]).toBe('goCheck');
  });

  /* Fix my PR's first agent takes the PR's branch at its first Start. The
     sidecar binds that branch to the click the first start recorded, so the
     launch needs no hand-off approval. */
  const PR_FIX: BranchTarget = { ...BUILD, flowAgent: 'review', workKind: 'pr_fix', name: null };

  it("takes the PR's branch for a Fix my PR Review's first Start, before the go check", async () => {
    const h = harness({ answer: { flow_agent: 'review' } });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 7, branch: PR_FIX });
    expect(result.ok).toBe(true);
    expect(h.deps.branch.create).toHaveBeenCalledExactlyOnceWith(PR_FIX, 'ask_1', expect.any(Function));
    expect(h.order.slice(0, 2)).toEqual(['makeBranch', 'goCheck']);
  });

  it.each(['branch_checked_out', 'branch_diverged'] as const)("holds a Fix my PR branch the route refuses with %s, and uses no go", async (error) => {
    const repositories = [{ ...TAKEN, state: error === 'branch_checked_out' ? 'checked_out' as const : 'diverged' as const }];
    const h = harness({ answer: { flow_agent: 'review' }, made: () => ({ ok: false, refusal: { error, repositories } }) });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 7, branch: PR_FIX });
    expect(result).toEqual({ ok: false, refusal: { code: 'branch_refused', refusal: { error, repositories } } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(0);
  });

  it('makes no branch for a Review on any other kind', async () => {
    const h = harness({ answer: { flow_agent: 'review' } });
    await createFactoryLauncher(h.deps).launch('ask_1', undefined, { branch: { ...PR_FIX, workKind: 'feature' } });
    expect(h.deps.branch.create).not.toHaveBeenCalled();
    expect(h.order[0]).toBe('goCheck');
  });

  it('makes no branch while a check holds Start, or for a launch that sends none', async () => {
    const checks: LaunchCheck[] = [{ code: 'cli_missing', level: 'refusal' }];
    const held = harness({ preflight: { checks, harnessVersion: null, launch: null }, overrides: LAUNCHES });
    await createFactoryLauncher(held.deps).launch('ask_1', undefined, { branch: BUILD });
    expect(held.deps.branch.create).not.toHaveBeenCalled();
    const plain = harness({ overrides: LAUNCHES });
    await createFactoryLauncher(plain.deps).launch('ask_1');
    expect(plain.deps.branch.create).not.toHaveBeenCalled();
  });

  it('holds a taken name with the repository and Git\u2019s words, and uses no go', async () => {
    const h = harness({ made: () => ({ ok: false, refusal: { error: 'branch_taken', repositories: [TAKEN] } }), overrides: LAUNCHES });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, { branch: BUILD });
    expect(result).toEqual({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'branch_taken', repositories: [TAKEN] } } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(0);
  });

  it('holds a Project with no repository, and uses no go', async () => {
    const h = harness({ made: () => ({ ok: false, refusal: { error: 'no_repository' } }), overrides: LAUNCHES });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, { branch: BUILD });
    expect(result).toEqual({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'no_repository' } } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('keeps a branch refusal for a card that remounts, until the next start of the ask', async () => {
    const refusal = { error: 'branch_taken' as const, repositories: [TAKEN] };
    const made = vi.fn((target: BranchTarget): BranchCreateAnswer => ({ ok: true, result: { branch: target.name, repositories: [] } }))
      .mockReturnValueOnce({ ok: false, refusal });
    const h = harness({ made, overrides: LAUNCHES });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1', undefined, { branch: BUILD });
    expect(await launcher.heldSetup('ask_1')).toEqual({ code: 'branch_refused', refusal });
    expect(await launcher.heldSetup('ask_2')).toBeNull();
    await launcher.launch('ask_1', undefined, { branch: BUILD });
    expect(await launcher.heldSetup('ask_1')).toBeNull();
  });

  /* The window reads the opening to tell a refusal of the ask it shows from
     one of an earlier opening. */
  it.each<[string, LaunchOptions]>([
    ['the opening the launch expects', { expectedOpenedSeq: 12 }],
    ['the opening and the pick the click names', { branchApproval: { decision: 'start', opened_seq: 12, pick: { model: 'claude-opus-5-5', effort: 'max', ultracode: false }, memory_level: null } }],
  ])('stamps the branch refusal it keeps with %s', async (_case, options) => {
    const refusal = { error: 'no_repository_selected' as const };
    const h = harness({ made: () => ({ ok: false, refusal }), overrides: LAUNCHES });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1', undefined, { branch: BUILD, ...options })).toEqual({ ok: false, refusal: { code: 'branch_refused', refusal } });
    expect(await launcher.heldSetup('ask_1')).toEqual({ code: 'branch_refused', refusal, openedSeq: 12,
      ...(typeof options.branchApproval === 'object' && { pick: options.branchApproval.pick }) });
  });

  /* The branch route refused the Start's answer, so it recorded no go: the
     launch says why, and Auto's sender keeps nothing for it. */
  it.each(['ask_changed', 'auto_declined'] as const)("answers a start whose answer the branch route refused with %s as that refusal, and uses no go", async (error) => {
    const h = harness({ made: () => ({ ok: false, refusal: { error } }), overrides: LAUNCHES });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1', undefined, { branch: BUILD })).toEqual({ ok: false, refusal: { code: 'start_answer_refused', reason: error } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(await launcher.heldSetup('ask_1')).toBeNull();
  });

  it('shows Git\u2019s words for an unreachable remote, and a plain Start tries again', async () => {
    const failed: BranchCreateAnswer = {
      ok: false, refusal: { error: 'git_failed', failures: [{ resource_id: 'res_1', repo: 'alpha-api', git: 'fatal: unable to access: Could not resolve host: github.com' }] },
    };
    const made = vi.fn((target: BranchTarget): BranchCreateAnswer => ({ ok: true, result: { branch: target.name, repositories: [] } }))
      .mockReturnValueOnce(failed);
    const h = harness({ made, overrides: LAUNCHES });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1', undefined, { branch: BUILD })).toEqual({ ok: false, refusal: { code: 'branch_refused', refusal: failed.refusal } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
    await launcher.launch('ask_1', undefined, { branch: BUILD });
    expect(made).toHaveBeenCalledTimes(2);
    expect(h.client.goCheck).toHaveBeenCalledOnce();
  });

  it('asks nothing more when the store changed while the branch was made', async () => {
    let scope = 'account:org';
    const h = harness({
      made: (target) => { scope = 'account:other'; return { ok: true, result: { branch: target.name, repositories: [] } }; },
      overrides: { currentScope: () => scope, ...LAUNCHES },
    });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, { branch: BUILD })).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('lets the branch call post only while the store it began in is current', async () => {
    let scope = 'account:org';
    const h = harness({ overrides: { currentScope: () => scope, ...LAUNCHES } });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1', undefined, { branch: BUILD });
    await launcher.checkBranch(BUILD);
    const createMaySend = vi.mocked(h.deps.branch.create).mock.calls[0][2];
    const checkMaySend = vi.mocked(h.deps.branch.check).mock.calls[0][1];
    expect([createMaySend(), checkMaySend()]).toEqual([true, true]);
    scope = 'account:other';
    expect([createMaySend(), checkMaySend()]).toEqual([false, false]);
  });

  it.each(['build', 'debug'] as const)('starts nothing for a %s go that arrives with no branch target', async (flowAgent) => {
    const h = harness({ answer: { flow_agent: flowAgent } });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 7 });
    expect(result).toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'branch_missing' } });
    expect(h.deps.branch.create).not.toHaveBeenCalled();
    expect(h.order).toEqual(['goCheck', 'launchFailed']);
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'branch_missing', undefined, undefined);
    expect(h.hosts).toHaveLength(0);
  });

  it.each([
    ['another work item', { ...BUILD, workItemId: '00000099-0000-4000-8000-000000000099' }],
    ['another agent', { ...BUILD, flowAgent: 'debug' as const }],
  ] as const)('starts nothing when the branch was made for %s than the go names', async (_, branch) => {
    const h = harness({ answer: { flow_agent: 'build' }, overrides: LAUNCHES });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, { branch });
    expect(h.deps.branch.create).toHaveBeenCalledExactlyOnceWith(branch, 'ask_1', expect.any(Function));
    expect(result).toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'branch_missing' } });
    expect(h.order).toEqual(['makeBranch', 'goCheck', 'launchFailed']);
    expect(h.hosts).toHaveLength(0);
  });

  it('answers a branch check from the current store only', async () => {
    const checked: BranchCheckAnswer = { ok: true, check: { name: BUILD.name!, own: false, refusal: null, startable: true, repositories: [] } };
    let scope: string | null = 'account:org';
    const h = harness({ checked, overrides: { currentScope: () => scope } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.checkBranch(BUILD)).toEqual(checked);
    vi.mocked(h.deps.branch.check).mockImplementationOnce(async () => { scope = 'account:other'; return checked; });
    expect(await launcher.checkBranch(BUILD)).toEqual({ ok: false, error: 'unavailable' });
    scope = null;
    expect(await launcher.checkBranch(BUILD)).toEqual({ ok: false, error: 'unavailable' });
    expect(h.deps.branch.check).toHaveBeenCalledTimes(2);
  });
});

describe('a step that fails after the yes', () => {
  function failedWith(result: Awaited<ReturnType<ReturnType<typeof createFactoryLauncher>['launch']>>) {
    return result.ok ? null : result.refusal;
  }

  it('refuses a start line that runs a claude subcommand before minting anything', async () => {
    const h = harness({ answer: { start_line: 'update' } });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason: 'start_line_refused' });
    expect(h.order).toEqual(['goCheck', 'launchFailed']);
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'start_line_refused', undefined, undefined);
  });

  it('refuses a coordinator on the work-item launch before minting anything', async () => {
    const h = harness({ answer: { flow_agent: 'coordinator' } });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason: 'agent_writes_code' });
    expect(h.order).toEqual(['goCheck', 'launchFailed']);
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'agent_writes_code', undefined, undefined);
  });

  it.each(['build', 'review', 'debug'] as const)('requires the worktree assigned to %s before spawning', async flowAgent => {
    const h = harness({
      answer: { flow_agent: flowAgent }, overrides: { launchable: (agent): agent is NoCodeFlowAgent => FLOW_AGENTS.includes(agent) }, prepared: { ok: false, status: 422, error: 'agent_writes_code', git: null, detail: null },
    });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1', undefined, { expectedOpenedSeq: 7, branch: { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent, name: null } }))).toEqual({ code: 'launch_failed', reason: 'agent_writes_code' });
    expect(h.deps.prepareWorktrees).toHaveBeenCalledWith(expect.objectContaining({ flowAgent }));
    expect(h.hosts).toHaveLength(0);
  });

  it('reconciles the capability registration when its acknowledgment fails', async () => {
    const h = harness();
    h.client.registerTokens.mockResolvedValueOnce({ ok: false, status: 409 });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason: 'tokens_failed' });
    expect(h.order).toEqual(['goCheck', 'revokeTokens', 'launchFailed']);
  });

  it.each([
    ['agent_writes_code', 'agent_writes_code'],
    ['checkout_failed', 'worktree_failed'],
    ['worktrees_folder_project_unavailable', 'worktrees_folder_project_unavailable'],
    ['worktrees_folder_default_unavailable', 'worktrees_folder_default_unavailable'],
  ] as const)('revokes the tokens when the worktrees fail with %s', async (error, reason) => {
    const h = harness({ prepared: { ok: false, status: 409, error, git: null, detail: null } });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason });
    expect(h.order).toEqual(['goCheck', 'registerTokens', 'prepareWorktrees', 'revokeTokens', 'launchFailed']);
  });

  it("passes Git's own error on when Git couldn't make the worktree", async () => {
    const git = 'fatal: could not create work tree dir: No space left on device';
    const h = harness({ prepared: { ok: false, status: 422, error: 'checkout_failed', git, detail: null } });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason: 'worktree_failed', git });
  });

  it('revokes and releases when the folder write fails, and leaves its cleanup to the writer', async () => {
    const h = harness({ overrides: {
      writeFolder: vi.fn(async () => ({ ok: false as const, reason: 'folder_exists' as const, detail: 'exists' })),
    } });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason: 'files_failed' });
    expect(h.order).toEqual(['goCheck', 'registerTokens', 'prepareWorktrees', 'revokeTokens', 'releaseWorktrees', 'launchFailed']);
    expect(h.deps.removeFolder).not.toHaveBeenCalled();
  });

  it.each([
    ['an error', (host: FakeHost) => host.post({ type: 'error', reason: 'spawn', where: 'node-pty' })],
    ['an exit', (host: FakeHost) => host.post({ type: 'exit', exitCode: 127 })],
    ['a gone host', (host: FakeHost) => host.gone()],
    ['no answer', () => undefined],
  ] as const)('undoes every step when the spawn ends with %s before the pid', async (_case, onStart) => {
    const h = harness({ host: () => new FakeHost(onStart) });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason: 'spawn_failed' });
    expect(h.hosts[0].stops).toBe(1);
    expect(h.order.slice(-4).sort()).toEqual(['launchFailed', 'releaseWorktrees', 'removeFolder', 'revokeTokens'].sort());
    expect(h.order.at(-1)).toBe('launchFailed');
    expect(h.client.putHostedTab).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it('still tells the sidecar when an undo step throws', async () => {
    const h = harness({
      host: () => new FakeHost((host) => host.gone()),
      overrides: { removeFolder: vi.fn(async () => { throw new Error('EBUSY'); }) },
    });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason: 'spawn_failed' });
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'spawn_failed', undefined, undefined);
  });

  it('fails without an account home and writes nothing', async () => {
    const h = harness({ overrides: { accountHome: () => null } });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'launch_failed', reason: 'spawn_failed' });
    expect(h.order).toEqual(['goCheck', 'launchFailed']);
  });

  const errno = (code: string) => Object.assign(new Error(`${code}: realpath '${NOTES}'`), { code });

  it.each([
    ['is missing', { realpath: async (path: string) => { if (path === NOTES) throw errno('ENOENT'); return path; } }],
    ["can't be read", { realpath: async (path: string) => { if (path === NOTES) throw errno('EACCES'); return path; } }],
    ['hits an I/O error', { realpath: async (path: string) => { if (path === NOTES) throw errno('EIO'); return path; } }],
    ['now resolves somewhere else', { realpath: async (path: string) => (path === NOTES ? '/Users/me' : path) }],
    ['is no longer a folder', { folderExists: async (path: string) => path !== NOTES }],
  ] as const)('spawns nothing and names the folder when an extra folder %s right before the spawn', async (_case, override) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness({ answer: { extra_folders: [PROMPTS, NOTES] }, overrides: {
      ...('realpath' in override && { realpath: vi.fn(override.realpath) }),
      ...('folderExists' in override && { folderExists: vi.fn(override.folderExists) }),
    } });
    expect(failedWith(await createFactoryLauncher(h.deps).launch('ask_1'))).toEqual({ code: 'extra_folder_unavailable', folder: NOTES });
    expect(h.order).toEqual(['goCheck', 'registerTokens', 'prepareWorktrees', 'revokeTokens', 'releaseWorktrees', 'launchFailed']);
    expect(h.client.launchFailed).toHaveBeenCalledExactlyOnceWith(SESSION, 'extra_folder_unavailable', undefined, undefined, NOTES);
    expect(h.hosts).toHaveLength(0);
    expect(h.deps.writeFolder).not.toHaveBeenCalled();
    /* Only the window hears the folder: no log line names it. */
    expect(JSON.stringify(warn.mock.calls)).not.toContain(NOTES);
    warn.mockRestore();
  });

  it("checks the extra folders again when a held setup's Retry or Start anyway proceeds", async () => {
    let missing = false;
    const realpath = vi.fn(async (path: string) => { if (missing && path === NOTES) throw errno('ENOENT'); return path; });
    const failedSetup = { ...PREPARED, answer: { ...PREPARED.answer, setup: { ok: false, timedOut: false, output: 'npm ci failed' } } } as const;
    for (const action of ['retry', 'start_anyway'] as const) {
      missing = false;
      const h = harness({ prepared: failedSetup, answer: { extra_folders: [NOTES] }, overrides: { realpath } });
      const launcher = createFactoryLauncher(h.deps);
      expect(await launcher.launch('ask_1')).toMatchObject({ ok: false, refusal: { code: 'setup_failed' } });
      missing = true;
      /* A Retry runs the setup again, which passes this time. */
      vi.mocked(h.deps.prepareWorktrees).mockResolvedValueOnce(PREPARED);
      expect(failedWith(await launcher.launch('ask_1', action))).toEqual({ code: 'extra_folder_unavailable', folder: NOTES });
      expect(h.hosts).toHaveLength(0);
      expect(h.client.launchFailed).toHaveBeenCalledExactlyOnceWith(SESSION, 'extra_folder_unavailable', undefined, undefined, NOTES);
      expect(await launcher.heldSetup('ask_1')).toBeNull();
    }
  });

  it('passes an extra folder that is one of the worktrees, by realpath, or that the list names twice, only once', async () => {
    const linked = '/Volumes/work/wt_2';
    const h = harness({ answer: { extra_folders: [NOTES, linked, NOTES, WORKTREE] }, overrides: {
      realpath: vi.fn(async (path: string) => (path === OTHER_WORKTREE ? linked : path)),
    } });
    expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
    const { args } = h.hosts[0].started[0];
    expect(args.slice(args.indexOf('--add-dir'))).toEqual(['--add-dir', OTHER_WORKTREE, '--add-dir', NOTES, '--', 'Start work item 00000012.']);
  });
});

describe('one launch per ask at a time', () => {
  it('refuses a second launch of the same ask while the first runs, and allows one after', async () => {
    let release!: () => void;
    let scope = 'account:org';
    const h = harness({ overrides: { currentScope: () => scope } });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    h.client.goCheck.mockImplementationOnce(async ({ session_id }: { session_id: string }) => {
      await gate;
      return { ok: true, answer: yes(session_id), target: TARGET };
    });
    const launcher = createFactoryLauncher(h.deps);
    const first = launcher.launch('ask_1');
    await vi.waitFor(() => expect(h.client.goCheck).toHaveBeenCalledTimes(1));
    expect(await launcher.launch('ask_1')).toEqual({ ok: false, refusal: { code: 'launch_running' } });
    /* A window that reloads reads it back, in the signed-in user's store alone. */
    expect(launcher.runningStarts()).toEqual(['ask_1']);
    scope = 'another store';
    expect(launcher.runningStarts()).toEqual([]);
    scope = 'account:org';
    release();
    expect((await first).ok).toBe(true);
    expect(launcher.runningStarts()).toEqual([]);
    expect(h.hosts).toHaveLength(1);
    await launcher.launch('ask_1');
    expect(h.client.goCheck).toHaveBeenCalledTimes(2);
  });
});

describe('a running agent', () => {
  async function running(options: HarnessOptions = {}) {
    const h = harness(options);
    const launcher = createFactoryLauncher(h.deps);
    const result = await launcher.launch('ask_1');
    if (!result.ok) throw new Error('launch failed');
    return { h, launcher, host: h.hosts[0] };
  }

  it("keeps the pty's size with each chunk the host sends it with", async () => {
    const { h, launcher, host } = await running();
    host.post({ type: 'data', data: 'wide', size: { cols: 120, rows: 32 } });
    expect(h.events.at(-1)).toEqual({ type: 'data', sessionId: SESSION, chunk: { seq: 1, data: 'wide', size: { cols: 120, rows: 32 } } });
    expect(launcher.page(SESSION, 0)?.items).toEqual([{ seq: 1, data: 'wide', size: { cols: 120, rows: 32 } }]);
  });

  it('keeps the output from before the pid in the buffer without sending it live', async () => {
    const { h, launcher, host } = await running({ host: () => new FakeHost((self) => {
      self.post({ type: 'data', data: 'Welcome' });
      self.post({ type: 'started', pid: 4242 });
    }) });
    expect(h.events.map((event) => event.type)).toEqual(['opened']);
    host.post({ type: 'data', data: ' back' });
    expect(h.events.at(-1)).toEqual({ type: 'data', sessionId: SESSION, chunk: { seq: 2, data: ' back' } });
    expect(launcher.page(SESSION, 0)).toEqual({
      items: [{ seq: 1, data: 'Welcome' }, { seq: 2, data: ' back' }], firstSeq: 1, nextSeq: 2, status: 'running', exitCode: null,
    });
    expect(launcher.page(SESSION, 1)?.items).toEqual([{ seq: 2, data: ' back' }]);
    expect(launcher.page('unknown', 0)).toBeNull();
  });

  it('drops an exited tab’s output once its records are deleted, and keeps a live tab’s', async () => {
    const { launcher, host } = await running({ host: () => new FakeHost((self) => {
      self.post({ type: 'started', pid: 4242 });
      self.post({ type: 'data', data: 'token sk-secret' });
    }) });

    launcher.forgetExitedTerminals(SESSION);
    launcher.forgetAllExitedTerminals(() => true);
    expect(launcher.page(SESSION, 0)?.items).toEqual([{ seq: 1, data: 'token sk-secret' }]);

    host.post({ type: 'exit', exitCode: 0 });
    launcher.forgetExitedTerminals('another-session');
    expect(launcher.page(SESSION, 0)?.items).toEqual([{ seq: 1, data: 'token sk-secret' }]);
    launcher.forgetExitedTerminals(SESSION);
    expect(launcher.page(SESSION, 0)).toEqual({ items: [], firstSeq: 1, nextSeq: 1, status: 'exited', exitCode: 0 });
  });

  /* Delete all covers every store of the account, so an exited tab of a
     store that isn't serving now loses its output too, and a tab of a scope
     it doesn't cover keeps it. */
  it('drops the output of exited tabs in each scope Delete all covers, serving or not, and keeps the rest', async () => {
    let scope = 'one';
    const { launcher, host } = await running({
      overrides: { currentScope: () => scope },
      host: () => new FakeHost((self) => {
        self.post({ type: 'started', pid: 4242 });
        self.post({ type: 'data', data: 'token sk-secret' });
      }),
    });
    host.post({ type: 'exit', exitCode: 0 });

    scope = 'two';
    launcher.forgetExitedTerminals(SESSION);
    launcher.forgetAllExitedTerminals((covered) => covered === 'two');
    scope = 'one';
    expect(launcher.page(SESSION, 0)?.items).toHaveLength(1);

    scope = 'two';
    launcher.forgetAllExitedTerminals((covered) => covered === 'one' || covered === 'two');
    scope = 'one';
    expect(launcher.page(SESSION, 0)?.items).toEqual([]);
  });

  it('sends input and a bounded resize to its pty, and each width to the redirect counter', async () => {
    const { h, launcher, host } = await running();
    launcher.write(SESSION, 'y\r');
    launcher.resize(SESSION, 200, 50);
    launcher.resize(SESSION, 5000, 9000);
    launcher.resize(SESSION, 0, 10);
    launcher.resize(SESSION, 1.5, 10);
    launcher.write('unknown', 'x');
    expect(host.written).toEqual(['y\r']);
    expect(host.resized).toEqual([[200, 50], [1000, 1000]]);
    /* The start width first, then each resize the pty took. */
    expect(vi.mocked(h.deps.redirects.resize).mock.calls).toEqual([[SESSION, 120], [SESSION, 200], [SESSION, 1000]]);
  });

  it("hands each chunk the user types to the redirect counter as the user's own", async () => {
    const { h, launcher } = await running();
    /* With the version of the Claude Code the tab runs. */
    expect(h.deps.redirects.forget).toHaveBeenCalledWith(SESSION, '2.1.335');
    launcher.write(SESSION, 'retry the sync job');
    launcher.write(SESSION, '\r');
    launcher.write('unknown', '\r');
    expect(h.deps.redirects.input).toHaveBeenCalledTimes(2);
    expect(h.deps.redirects.input).toHaveBeenNthCalledWith(1, SESSION, 'retry the sync job', { typedByCowork: false, mayPost: expect.any(Function) });
    expect(h.deps.redirects.input).toHaveBeenNthCalledWith(2, SESSION, '\r', { typedByCowork: false, mayPost: expect.any(Function) });
  });

  it('revokes and closes its row at an exit Cowork did not ask for, keeps its worktrees for Resume, and takes no more input', async () => {
    const { h, launcher, host } = await running();
    host.post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 1, pid: 4242 }, 41);
    expect(h.events.at(-1)).toEqual({ type: 'exit', sessionId: SESSION, exitCode: 1, resumable: true });
    expect(host.stops).toBe(1);
    expect(launcher.agents()[0]).toMatchObject({ running: false, exitCode: 1, resumable: true });
    expect(launcher.page(SESSION, 0)).toMatchObject({ status: 'exited', exitCode: 1 });
    expect(h.deps.redirects.forget).toHaveBeenCalledTimes(2);
    launcher.write(SESSION, 'x');
    expect(host.written).toEqual([]);
    expect(h.deps.redirects.input).not.toHaveBeenCalled();
    host.gone();
    expect(h.client.hostedTabExit).toHaveBeenCalledTimes(1);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  it('releases the worktrees at a clean exit 0, which the sidecar projects as done, and offers no Resume', async () => {
    const { h, launcher, host } = await running();
    host.post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.deps.releaseWorktrees).toHaveBeenCalled());
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 0, pid: 4242 }, 41);
    expect(h.events.at(-1)).toEqual({ type: 'exit', sessionId: SESSION, exitCode: 0, resumable: false });
    expect(launcher.agents()[0]).toMatchObject({ running: false, exitCode: 0, resumable: false });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(h.deps.releaseWorktrees).toHaveBeenCalledTimes(1);
  });

  it('ends the agent when its host process is gone without an exit, kills a claude the host left, and keeps the worktrees', async () => {
    const { h, host } = await running({ host: () => new FakeHost(undefined, IGNORES_HANG_UP) });
    host.gone();
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.events.at(-1)).toEqual({ type: 'exit', sessionId: SESSION, exitCode: null, resumable: true });
    await vi.waitFor(() => expect(h.deps.killProcessGroup).toHaveBeenCalledExactlyOnceWith(4242));
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('reports a claude a signal ended with 128 plus the signal, as a shell does', async () => {
    const { h, launcher, host } = await running();
    host.post({ type: 'exit', exitCode: 0, signal: 9 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 137, pid: 4242 }, 41);
    expect(h.events.at(-1)).toEqual({ type: 'exit', sessionId: SESSION, exitCode: 137, resumable: true });
    expect(launcher.page(SESSION, 0)).toMatchObject({ status: 'exited', exitCode: 137 });
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('releases the worktrees, naming no launch, when End agent follows an exit alone', async () => {
    const { h, launcher, host } = await running();
    host.post({ type: 'exit', exitCode: 0, signal: 9 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.events.at(-1)).toEqual({ type: 'exit', sessionId: SESSION, exitCode: 137, resumable: true });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    /* The sidecar resolves the launch the end closed, which may be newer
       than the one this run knows of. */
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, undefined);
    expect(h.client.hostedTabExit).toHaveBeenCalledTimes(1);
    expect(launcher.agents()[0]).toMatchObject({ running: false, resumable: false });
    /* An open page drops its Resume and End agent without waiting for the snapshot. */
    expect(h.events.at(-1)).toEqual({ type: 'exit', sessionId: SESSION, exitCode: 137, resumable: false });
  });

  it('ends for good on End agent: the sidecar records the end, then the process stops and its worktrees go', async () => {
    const { h, launcher, host } = await running();
    expect(await launcher.end(SESSION, ['ask_7'])).toEqual({ ok: true });
    expect(h.client.endSession).toHaveBeenCalledExactlyOnceWith(SESSION, ['ask_7'], undefined);
    expect(host.hangUps).toBe(1);
    expect(host.stops).toBe(1);
    expect(h.deps.killProcessGroup).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.order.indexOf('endSession')).toBeLessThan(h.order.indexOf('releaseWorktrees'));
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41);
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: null, pid: 4242 }, 41);
    expect(h.events.at(-1)).toEqual({ type: 'exit', sessionId: SESSION, exitCode: null, resumable: false });
    // The exit that follows the stop changes nothing more.
    host.post({ type: 'exit', exitCode: 129 });
    expect(h.client.hostedTabExit).toHaveBeenCalledTimes(1);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledTimes(1);
  });

  it("waits for claude's exit after the hang-up before it stops the host and releases the worktrees", async () => {
    const { h, launcher, host } = await running({
      host: () => new FakeHost(undefined, IGNORES_HANG_UP),
      overrides: { claudeExitWaitMs: 60_000 },
    });
    const ending = launcher.end(SESSION, []);
    await vi.waitFor(() => expect(host.hangUps).toBe(1));
    expect(host.stops).toBe(0);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    host.post({ type: 'exit', exitCode: 129 });
    expect(await ending).toEqual({ ok: true });
    expect(host.stops).toBe(1);
    expect(h.deps.killProcessGroup).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
  });

  it('kills the process group of a claude still running 5 seconds after the hang-up, then releases the worktrees', async () => {
    vi.useFakeTimers();
    try {
      const { h, launcher, host } = await running({
        host: () => new FakeHost(undefined, IGNORES_HANG_UP),
        overrides: { claudeExitWaitMs: undefined },
      });
      const ending = launcher.end(SESSION, []);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(host.hangUps).toBe(1);
      expect(h.deps.killProcessGroup).not.toHaveBeenCalled();
      expect(host.stops).toBe(0);
      expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await ending).toEqual({ ok: true });
      expect(h.deps.killProcessGroup).toHaveBeenCalledExactlyOnceWith(4242);
      expect(host.stops).toBe(1);
      expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
      expect(vi.mocked(h.deps.killProcessGroup).mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(h.deps.releaseWorktrees).mock.invocationCallOrder[0]);
    } finally {
      vi.useRealTimers();
    }
  });

  /* claude at 4242, which leads its pty group, and a Bash command it runs
     as the leader of a session of its own. */
  const TREE: ProcessRow[] = [
    { pid: 4242, ppid: 1, pgid: 4242, stat: 'S+', startedAt: 'Wed Dec 16 11:49:24 2026' },
    { pid: 5151, ppid: 4242, pgid: 5151, stat: 'Ss', startedAt: 'Wed Dec 16 11:50:01 2026' },
  ];

  it('ends the commands claude left running once it is gone, from the tree it read before the hang-up', async () => {
    const order: string[] = [];
    const { h, launcher, host } = await running({ overrides: {
      processTree: vi.fn(async () => { order.push('processTree'); return TREE; }),
      endProcesses: vi.fn(async () => { order.push('endProcesses'); }),
    } });
    const hangUp = host.hangUp.bind(host);
    host.hangUp = () => { order.push('hangUp'); hangUp(); };
    vi.mocked(h.deps.releaseWorktrees).mockImplementation(async () => {
      order.push('releaseWorktrees');
      return { skipped: null, removed: [], error: null };
    });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    await vi.waitFor(() => expect(order).toContain('releaseWorktrees'));
    expect(order).toEqual(['processTree', 'hangUp', 'endProcesses', 'releaseWorktrees']);
    expect(h.deps.processTree).toHaveBeenCalledExactlyOnceWith(4242);
    expect(h.deps.endProcesses).toHaveBeenCalledExactlyOnceWith([TREE[1]], 2_000);
    expect(h.deps.killProcessGroup).not.toHaveBeenCalled();
  });

  it("ends the agent for its work item's close through End agent's path, with the close's body", async () => {
    const { h, launcher, host } = await running();
    const close = { work_item_id: 'wi_1', launch_seq: 41 };
    expect(await launcher.end(SESSION, null, close)).toEqual({ ok: true });
    expect(h.client.endSession).toHaveBeenCalledExactlyOnceWith(SESSION, null, close);
    expect(host.hangUps).toBe(1);
    await vi.waitFor(() => expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41));
    h.client.endSession.mockResolvedValueOnce({ ok: false, reason: 'failed', status: 409 });
    expect(await launcher.end(SESSION, null, close)).toEqual({ ok: false, reason: 'failed' });
  });

  it("starts no CLI before the start's sweep has ended the last run's, then records it until it exits", async () => {
    let swept: () => void = () => undefined;
    const sweep = new Promise<void>(resolve => { swept = resolve; });
    const agentProcesses = { sweep: vi.fn(() => sweep), started: vi.fn(async () => undefined), exited: vi.fn() };
    const h = harness({ overrides: { agentProcesses } });
    const launcher = createFactoryLauncher(h.deps);
    const launching = launcher.launch('ask_1');
    await vi.waitFor(() => expect(agentProcesses.sweep).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(h.hosts).toHaveLength(0);
    swept();
    expect((await launching).ok).toBe(true);
    expect(agentProcesses.started).toHaveBeenCalledExactlyOnceWith(4242, SESSION);
    expect(agentProcesses.exited).not.toHaveBeenCalled();
    h.hosts[0].post({ type: 'exit', exitCode: 1 });
    expect(agentProcesses.exited).toHaveBeenCalledExactlyOnceWith(4242);
  });

  it("holds a quit until End's wait for claude ends, and saves the release the quit can't send", async () => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const { h, launcher, host } = await running({
      host: () => new FakeHost(undefined, IGNORES_HANG_UP),
      overrides: { recovery, claudeExitWaitMs: 60_000 },
    });
    const ending = launcher.end(SESSION, []);
    await vi.waitFor(() => expect(host.hangUps).toBe(1));
    h.quitting = true;
    // releaseFactoryWorktrees sends no release while Cowork quits.
    vi.mocked(h.deps.releaseWorktrees).mockResolvedValue({ skipped: 'quitting', removed: [], error: null });
    let stopped = false;
    const stopAll = launcher.stopAll().then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopped).toBe(false);
    expect(host.stops).toBe(0);
    host.post({ type: 'exit', exitCode: 129 });
    await stopAll;
    expect(await ending).toEqual({ ok: true });
    expect(host.stops).toBe(1);
    expect(h.deps.killProcessGroup).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41);
    expect(records).toEqual([{ scope: 'account:org', sessionId: SESSION, operation: { kind: 'release', seq: 41 } }]);
  });

  it('holds a quit for an End still on its way, then releases the worktrees of the tab the quit stopped and saves that release', async () => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const { h, launcher, host } = await running({ overrides: { recovery } });
    let recordEnd!: () => void;
    h.client.endSession.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { recordEnd = resolve; });
      return { ok: true };
    });
    const ending = launcher.end(SESSION, []);
    await vi.waitFor(() => expect(h.client.endSession).toHaveBeenCalled());
    h.quitting = true;
    // releaseFactoryWorktrees sends no release while Cowork quits.
    vi.mocked(h.deps.releaseWorktrees).mockResolvedValue({ skipped: 'quitting', removed: [], error: null });
    let stopped = false;
    const stopAll = launcher.stopAll().then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The quit stops the tab at once and keeps its worktrees for a restore.
    expect(host.stops).toBe(1);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(stopped).toBe(false);
    recordEnd();
    expect(await ending).toEqual({ ok: true });
    await stopAll;
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, undefined);
    expect(records).toEqual([{ scope: 'account:org', sessionId: SESSION, operation: { kind: 'release' } }]);
  });

  it('releases the worktrees of an agent ended after the quit stopped its tab, and saves the release itself', async () => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const { h, launcher } = await running({ overrides: { recovery } });
    h.quitting = true;
    vi.mocked(h.deps.releaseWorktrees).mockResolvedValue({ skipped: 'quitting', removed: [], error: null });
    await launcher.stopAll();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(records).toEqual([]);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, undefined);
    expect(records).toEqual([{ scope: 'account:org', sessionId: SESSION, operation: { kind: 'release' } }]);
  });

  it('stops nothing when the sidecar does not record the end', async () => {
    const { h, launcher, host } = await running();
    h.client.endSession.mockResolvedValueOnce({ ok: false, reason: 'not_found', status: 404 });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: false, reason: 'not_found' });
    h.client.endSession.mockResolvedValueOnce({ ok: false, reason: 'close_check_changed', status: 409 });
    expect(await launcher.end(SESSION, ['ask_1'])).toEqual({ ok: false, reason: 'close_check_changed' });
    h.client.endSession.mockResolvedValueOnce({ ok: false, reason: 'failed', status: 422 });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: false, reason: 'failed' });
    expect(h.client.endSession).toHaveBeenCalledTimes(3);
    h.client.endSession
      .mockResolvedValueOnce({ ok: false, reason: 'failed', status: 500 })
      .mockResolvedValueOnce({ ok: false, reason: 'failed', status: 503 });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: false, reason: 'failed' });
    h.client.endSession
      .mockResolvedValueOnce({ ok: false, reason: 'failed', status: null })
      .mockResolvedValueOnce({ ok: false, reason: 'failed', status: null });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: false, reason: 'failed' });
    expect(h.client.endSession).toHaveBeenCalledTimes(7);
    expect(host.hangUps).toBe(0);
    expect(host.stops).toBe(0);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(launcher.agents()[0]).toMatchObject({ running: true });
  });

  it.each([
    ['no answer', null],
    ['a 5xx', 502],
  ] as const)('asks the sidecar once more after %s, since a second end writes nothing, and then ends the agent', async (_case, status) => {
    const { h, launcher, host } = await running();
    h.client.endSession.mockResolvedValueOnce({ ok: false, reason: 'failed', status });
    expect(await launcher.end(SESSION, ['ask_1'])).toEqual({ ok: true });
    expect(h.client.endSession.mock.calls).toEqual([[SESSION, ['ask_1'], undefined], [SESSION, ['ask_1'], undefined]]);
    expect(host.stops).toBe(1);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41);
  });

  it('releases the worktrees of an agent no process of this run holds, as after a quit or a crash', async () => {
    const { h, launcher, host } = await running();
    const restored = '5b6a9c1e-2f4d-4a8b-9c3e-7d1f0a2b4c6e';
    expect(await launcher.end(restored, null)).toEqual({ ok: true });
    expect(h.client.endSession).toHaveBeenCalledWith(restored, null, undefined);
    expect(host.stops).toBe(0);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(restored, undefined);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  it('releases for the store the end went to, once that store is back', async () => {
    let scope = 'one';
    const h = harness({ overrides: { currentScope: () => scope } });
    const launcher = createFactoryLauncher(h.deps);
    const restored = '5b6a9c1e-2f4d-4a8b-9c3e-7d1f0a2b4c6e';
    h.client.endSession.mockImplementationOnce(async () => {
      scope = 'two';
      return { ok: true };
    });
    expect(await launcher.end(restored, [])).toEqual({ ok: true });
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    scope = 'one';
    await launcher.reregisterTokens();
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(restored, undefined);
  });

  it('keeps the worktrees and the row open for a restore when Cowork quits', async () => {
    const { h, launcher, host } = await running();
    h.quitting = true;
    launcher.stopAll();
    expect(host.stops).toBe(1);
    host.post({ type: 'exit', exitCode: 129 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: true, exit_code: null, pid: 4242, hung_up_at: HUNG_UP_AT }, 41);
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it("stamps a quit's receipt from the machine's clock before it hangs the agent up, and an exit with no quit not at all", async () => {
    const stopsAtStamp: number[] = [];
    const { h, launcher, host } = await running({ overrides: {
      now: () => 5,
      wallNow: () => { stopsAtStamp.push(h.hosts[0].stops); return Date.parse(HUNG_UP_AT); },
    } });
    h.quitting = true;
    await launcher.stopAll();
    expect(stopsAtStamp).toEqual([0]);
    expect(host.stops).toBe(1);
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, expect.objectContaining({ hung_up_at: HUNG_UP_AT }), 41);

    const alone = await running();
    alone.host.post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(alone.h.client.hostedTabExit).toHaveBeenCalled());
    expect(alone.h.client.hostedTabExit.mock.calls[0][1]).not.toHaveProperty('hung_up_at');
  });

  it('registers the running agents again with a sidecar that just started', async () => {
    const { h, launcher } = await running();
    const hashes = h.client.registerTokens.mock.calls[0][2];
    h.client.registerTokens.mockClear();
    await launcher.reregisterTokens();
    expect(h.client.registerTokens).toHaveBeenCalledWith(SESSION, 41, hashes);
  });

  it('registers no agent that has exited', async () => {
    const { h, launcher, host } = await running();
    host.post({ type: 'exit', exitCode: 0 });
    h.client.registerTokens.mockClear();
    await launcher.reregisterTokens();
    expect(h.client.registerTokens).not.toHaveBeenCalled();
  });
});

describe("a running agent's typing terminal", () => {
  async function running(options: HarnessOptions = {}) {
    const h = harness(options);
    const launcher = createFactoryLauncher(h.deps);
    const result = await launcher.launch('ask_1');
    if (!result.ok) throw new Error('launch failed');
    return { h, launcher, host: h.hosts[0] };
  }

  /* A tray send's screen checks key on the tab's own harness, never on the
     sidecar's answer. */
  it('names Claude Code as the harness of a Claude Code tab it hosts', async () => {
    const { h, launcher } = await running();
    expect(h.hosts[0].started[0].harness).toBe('claude_code');
    expect(launcher.typingTerminal(SESSION)?.harness).toBe('claude_code');
    expect(launcher.stopTerminal(SESSION)?.harness).toBe('claude_code');
  });

  it("writes each chunk with the host's receipt and hands it to the counter as Cowork's own", async () => {
    const { h, launcher, host } = await running();
    const terminal = launcher.typingTerminal(SESSION);
    await expect(terminal?.write('fix the intro')).resolves.toEqual(HOST_RECEIPT);
    await expect(terminal?.write('\r')).resolves.toEqual(HOST_RECEIPT);
    expect(host.receipted).toEqual(['fix the intro', '\r']);
    expect(h.deps.redirects.input).toHaveBeenNthCalledWith(1, SESSION, 'fix the intro', { typedByCowork: true });
    expect(h.deps.redirects.input).toHaveBeenNthCalledWith(2, SESSION, '\r', { typedByCowork: true });
    host.receipt = 'unknown';
    await expect(terminal?.write('more')).resolves.toBe('unknown');
    host.receipt = false;
    await expect(terminal?.write('more')).resolves.toBe(false);
  });

  it('hands an Enter to the counter as it is written, and tells it when the pty never took it or no receipt came', async () => {
    const { h, launcher, host } = await running();
    const terminal = launcher.typingTerminal(SESSION);
    await expect(terminal?.write('\r')).resolves.toEqual(HOST_RECEIPT);
    expect(h.deps.redirects.input).toHaveBeenCalledExactlyOnceWith(SESSION, '\r', { typedByCowork: true });
    expect(h.deps.redirects.coworkEnterRefused).not.toHaveBeenCalled();
    host.receipt = false;
    await expect(terminal?.write('words')).resolves.toBe(false);
    host.receipt = 'unknown';
    await expect(terminal?.write('words')).resolves.toBe('unknown');
    expect(h.deps.redirects.coworkEnterRefused).not.toHaveBeenCalled();
    await expect(terminal?.write('\r')).resolves.toBe('unknown');
    expect(h.deps.redirects.input).toHaveBeenLastCalledWith(SESSION, '\r', { typedByCowork: true });
    expect(h.deps.redirects.coworkEnterRefused).toHaveBeenCalledExactlyOnceWith(SESSION);
    host.receipt = false;
    await expect(terminal?.write('\r')).resolves.toBe(false);
    expect(h.deps.redirects.coworkEnterRefused).toHaveBeenCalledTimes(2);
  });

  /* A PreToolUse the relay taps after the Enter's write started waits for
     its receipt, so the Enter reaches the prompt before a dialog the tool's
     permission check opens. */
  it("tells the counter of Cowork's Enter as its write starts, before any await, with the receipt it waits for", async () => {
    let release!: () => void;
    const gated = new GatedHost(Promise.resolve());
    const { h, launcher, host } = await running({ host: () => gated });
    const terminal = launcher.typingTerminal(SESSION);
    await terminal?.write('fix the intro');
    expect(h.deps.redirects.coworkEnterSent).not.toHaveBeenCalled();
    gated.gate = new Promise<void>((done) => { release = done; });
    const enter = terminal?.write('\r');
    expect(h.deps.redirects.coworkEnterSent).toHaveBeenCalledExactlyOnceWith(SESSION, expect.any(Promise));
    const receipt = vi.mocked(h.deps.redirects.coworkEnterSent).mock.calls[0][1];
    let landed = false;
    void receipt.then(() => { landed = true; });
    await vi.waitFor(() => expect(host.receipted).toEqual(['fix the intro', '\r']));
    expect(landed).toBe(false);
    release();
    await enter;
    await expect(receipt).resolves.toEqual(HOST_RECEIPT);
    expect(landed).toBe(true);
  });

  /* The relay answers a PreToolUse that waits for the Enter's receipt
     ENTER_RECEIPT_WAIT_MS after its tap at most, and the tap comes no
     earlier than the Enter's registration. An Enter the host wrote after
     that could reach the dialog the tool's permission check opens. */
  it("gives the host Cowork's Enter with a deadline ENTER_WRITE_WINDOW_MS after it registers, even behind a slow earlier write", async () => {
    let at = Date.UTC(2026, 11, 9, 9, 0);
    let release!: () => void;
    const gated = new GatedHost(Promise.resolve());
    const { h, launcher, host } = await running({ host: () => gated, overrides: { now: () => at } });
    const terminal = launcher.typingTerminal(SESSION);
    gated.gate = new Promise<void>((done) => { release = done; });
    const words = terminal?.write('fix the intro');
    await vi.waitFor(() => expect(host.receipted).toEqual(['fix the intro']));
    const registeredAt = at;
    const enter = terminal?.write('\r');
    expect(h.deps.redirects.coworkEnterSent).toHaveBeenCalledOnce();
    at += 5_000;
    release();
    await words;
    await enter;
    expect(host.enters).toEqual(['\r']);
    expect(host.enterBys).toEqual([registeredAt + ENTER_WRITE_WINDOW_MS]);
    expect(ENTER_WRITE_WINDOW_MS).toBeLessThan(ENTER_RECEIPT_WAIT_MS);
  });

  it("asks the counter whether the writer's tools are pending, and marks Cowork's Enter for the host", async () => {
    const { h, launcher, host } = await running();
    const terminal = launcher.typingTerminal(SESSION);
    expect(terminal?.toolPending()).toBe(false);
    vi.mocked(h.deps.redirects.toolPending).mockReturnValue(true);
    expect(terminal?.toolPending()).toBe(true);
    expect(h.deps.redirects.toolPending).toHaveBeenLastCalledWith(SESSION);
    const waits = { waiting: () => true, writerTurnEnded: vi.fn() };
    vi.mocked(h.deps.redirects.pendingTools).mockReturnValue(waits);
    expect(terminal?.pendingTools()).toBe(waits);
    expect(h.deps.redirects.pendingTools).toHaveBeenLastCalledWith(SESSION);
    vi.mocked(h.deps.redirects.hooksSeen).mockReturnValue(false);
    expect(terminal?.hooksSeen()).toBe(false);
    expect(h.deps.redirects.hooksSeen).toHaveBeenLastCalledWith(SESSION);
    await terminal?.write('fix the intro');
    await terminal?.write('\r');
    expect(host.receipted).toEqual(['fix the intro', '\r']);
    expect(host.enters).toEqual(['\r']);
  });

  it("keeps the user's keys that come between Enter's write and its receipt", async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    const redirects = createRedirectCounter({
      fetch: vi.fn(async () => new Response(JSON.stringify({ recorded: true }), { status: 200 })),
      origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => new Date(), timeoutMs: 1_000,
    });
    const gated = new GatedHost(Promise.resolve());
    const { launcher, host } = await running({ host: () => gated, overrides: { redirects } });
    const typing = launcher.typingTerminal(SESSION);
    const context = { askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], screenIdleClear: false, screenGated: false, sinceMarkMs: null } as const;
    await typing?.write('fix the intro');
    gated.gate = gate;
    const enter = typing?.write('\r');
    await vi.waitFor(() => expect(host.receipted).toEqual(['fix the intro', '\r']));
    launcher.write(SESSION, 'also');
    release();
    await enter;
    expect(host.written).toEqual(['fix the intro', '\r', 'also']);
    expect(typing?.promptInput(context)).toEqual({ kind: 'draft' });
  });

  it("reads Cowork's words as still in the prompt when the pty never took its Enter, whatever the user deletes", async () => {
    const redirects = createRedirectCounter({
      fetch: vi.fn(async () => new Response(JSON.stringify({ recorded: true }), { status: 200 })),
      origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => new Date(), timeoutMs: 1_000,
    });
    const { launcher, host } = await running({ overrides: { redirects } });
    const typing = launcher.typingTerminal(SESSION);
    const context = { askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], screenIdleClear: false, screenGated: false, sinceMarkMs: null } as const;
    await typing?.write('fix the intro');
    host.receipt = false;
    await expect(typing?.write('\r')).resolves.toBe(false);
    launcher.write(SESSION, 'x\x7f\x7f');
    expect(typing?.promptInput(context)).toEqual({ kind: 'not_clear', cause: 'cowork_words' });
    launcher.write(SESSION, '\x15');
    expect(typing?.promptInput(context)).toEqual({ kind: 'not_clear', cause: 'cowork_words' });
  });

  it("reads the session's prompt and keys from the redirect counter, and its editor mode from the tab's folders", async () => {
    const { h, launcher } = await running();
    const draft = { kind: 'draft' } as const;
    vi.mocked(h.deps.redirects.promptInput).mockReturnValue(draft);
    vi.mocked(h.deps.redirects.inputMark).mockReturnValue(7);
    vi.mocked(h.deps.redirects.keysSince).mockImplementation((_sessionId, mark) => mark < 9);
    vi.mocked(h.deps.readEditorMode).mockResolvedValue('vim');
    const terminal = launcher.typingTerminal(SESSION);
    const context = { askedSincePrompt: true, editorMode: 'vim', recentPrompts: [], screenIdleClear: false, screenGated: false, sinceMarkMs: null } as const;
    expect(terminal?.promptInput(context)).toBe(draft);
    expect(h.deps.redirects.promptInput).toHaveBeenCalledWith(SESSION, { ...context, permissionMode: null });
    await expect(terminal?.editorMode()).resolves.toBe('vim');
    expect(h.deps.readEditorMode).toHaveBeenCalledExactlyOnceWith({
      env: expect.objectContaining({ HOME: '/Users/me', TERM: 'xterm-256color' }),
      workingFolder: WORKTREE,
      mainCheckoutRoot: '/Users/me/src/repo',
      flagSettingsFile: `${ACCOUNT_HOME}/factory/sessions/${SESSION}/settings.json`,
    });
    expect(vi.mocked(h.deps.writeFolder).mock.calls[0][0].settings).toBe(`${ACCOUNT_HOME}/factory/sessions/${SESSION}/settings.json`);
    expect(terminal?.inputMark()).toBe(7);
    expect(terminal?.typedSince(7)).toBe(true);
    expect(terminal?.typedSince(9)).toBe(false);
    expect(h.deps.redirects.keysSince).toHaveBeenCalledWith(SESSION, 9);
  });

  it("adds the launch's permission mode to the prompt's context, and hands the take-back watch and held Enter to the counter", async () => {
    const { h, launcher } = await running({ answer: { permission_mode: 'bypassPermissions' } });
    const unwatch = vi.fn();
    vi.mocked(h.deps.redirects.watchTakeBack).mockReturnValue(unwatch);
    const terminal = launcher.typingTerminal(SESSION);
    const context = { askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], screenIdleClear: false, screenGated: false, sinceMarkMs: null } as const;
    terminal?.promptInput(context);
    expect(h.deps.redirects.promptInput).toHaveBeenCalledWith(SESSION, { ...context, permissionMode: 'bypassPermissions' });
    const onKey = vi.fn();
    expect(terminal?.watchTakeBack(onKey)).toBe(unwatch);
    expect(h.deps.redirects.watchTakeBack).toHaveBeenCalledExactlyOnceWith(SESSION, onKey);
    vi.mocked(h.deps.redirects.submitHeld).mockReturnValue(true);
    expect(terminal?.submitHeld()).toBe(true);
    expect(h.deps.redirects.submitHeld).toHaveBeenCalledExactlyOnceWith(SESSION);
  });

  /* A take-back watch and the counter's Esc read what the screen showed
     before the key reached Claude Code. */
  it("asks for the screen before it writes a user's key that may take a message back, and hands the read to the counter", async () => {
    const { h, launcher, host } = await running();
    const order: string[] = [];
    const shown: ScreenSnapshot = { cols: 2, rows: [[{ text: '❯ ', dim: false }]] };
    host.screen = shown;
    const read = host.readScreen.bind(host);
    host.readScreen = () => { order.push('screen'); return read(); };
    const write = host.write.bind(host);
    host.write = (data) => { order.push(JSON.stringify(data)); write(data); };
    for (const data of ['a', '\x1b', '\x1b[A', '\x1bOA', '\x03', '\x10', '\x1b\x1b', '\x1b[B', '\x1bb']) launcher.write(SESSION, data);
    expect(order).toEqual([
      '"a"', 'screen', '"\\u001b"', 'screen', '"\\u001b[A"', 'screen', '"\\u001bOA"', 'screen', '"\\u0003"',
      'screen', '"\\u0010"', 'screen', '"\\u001b\\u001b"', '"\\u001b[B"', '"\\u001bb"',
    ]);
    const screens = vi.mocked(h.deps.redirects.input).mock.calls.map(([, , options]) => options.keyScreen);
    expect(screens.map((screen) => screen !== undefined)).toEqual([false, true, true, true, true, true, true, false, false]);
    await expect(screens[1]).resolves.toBe(shown);
  });

  it("reads the tab's screen from its host, and reads none once the process exits", async () => {
    const { h, launcher, host } = await running();
    const shown: ScreenSnapshot = { cols: 2, rows: [[{ text: '❯ ', dim: false }]] };
    host.screen = shown;
    const terminal = launcher.typingTerminal(SESSION);
    await expect(terminal?.screen()).resolves.toEqual({ kind: 'read', screen: shown });
    host.post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    await expect(terminal?.screen()).resolves.toEqual({ kind: 'unread', reason: 'host_gone' });
    expect(host.screenReads).toBe(1);
  });

  it('still types into an agent whose tab the user closed', async () => {
    const { launcher, host } = await running();
    await launcher.setVisible(SESSION, false);
    const terminal = launcher.typingTerminal(SESSION);
    expect(terminal?.running()).toBe(true);
    await expect(terminal?.write('go on')).resolves.toEqual(HOST_RECEIPT);
    expect(host.written).toEqual(['go on']);
  });

  it('is gone once the process exits, and a terminal taken before writes nothing', async () => {
    const { h, launcher, host } = await running();
    const terminal = launcher.typingTerminal(SESSION);
    host.post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(launcher.typingTerminal(SESSION)).toBeNull();
    expect(terminal?.running()).toBe(false);
    await expect(terminal?.write('late')).resolves.toBe(false);
    expect(host.receipted).toEqual([]);
    expect(h.deps.redirects.input).not.toHaveBeenCalled();
  });

  it('is gone when its host process ends without an exit', async () => {
    const { launcher, host } = await running();
    host.gone();
    expect(launcher.typingTerminal(SESSION)).toBeNull();
  });

  it('is gone in another store, and for a session this app run never hosted', async () => {
    let scope = 'one';
    const { launcher, host } = await running({ overrides: { currentScope: () => scope } });
    const terminal = launcher.typingTerminal(SESSION);
    expect(launcher.typingTerminal('3b2f6a9e-1c44-4d5e-9e8a-0000000000ff')).toBeNull();
    scope = 'two';
    expect(launcher.typingTerminal(SESSION)).toBeNull();
    await expect(terminal?.write('other store')).resolves.toBe(false);
    expect(host.receipted).toEqual([]);
  });

  it('queues a stop key behind a tray write, and hands it to the counter at once as a key', async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    const { h, launcher, host } = await running({ host: () => new GatedHost(gate) });
    const typing = launcher.typingTerminal(SESSION);
    const stop = launcher.stopTerminal(SESSION);
    const words = typing?.write('fix the intro');
    await vi.waitFor(() => expect(host.receipted).toEqual(['fix the intro']));
    const key = stop?.writeKey('escape');
    expect(h.deps.redirects.input).toHaveBeenLastCalledWith(
      SESSION, '\x1b', { typedByCowork: true, asKey: true, keyScreen: expect.any(Promise) },
    );
    await new Promise((done) => setTimeout(done, 0));
    expect(host.receipted).toEqual(['fix the intro']);
    expect(host.screenReads).toBe(0);
    /* The key's screen is the one its own turn reads, after the words went in. */
    const shown: ScreenSnapshot = { cols: 2, rows: [[{ text: '❯ ', dim: false }]] };
    host.screen = shown;
    release();
    await expect(words).resolves.toEqual(HOST_RECEIPT);
    await expect(key).resolves.toEqual(HOST_RECEIPT);
    expect(host.receipted).toEqual(['fix the intro', '\x1b']);
    await expect(vi.mocked(h.deps.redirects.input).mock.lastCall?.[2].keyScreen).resolves.toBe(shown);
    expect(host.screenReads).toBe(1);
  });

  it('gives a stop key that the tab ends before its turn no screen', async () => {
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    const { h, launcher, host } = await running({ host: () => new GatedHost(gate) });
    const typing = launcher.typingTerminal(SESSION);
    const stop = launcher.stopTerminal(SESSION);
    const words = typing?.write('fix the intro');
    await vi.waitFor(() => expect(host.receipted).toEqual(['fix the intro']));
    host.screen = { cols: 2, rows: [[{ text: '❯ ', dim: false }]] };
    const key = stop?.writeKey('escape');
    host.post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    release();
    await words;
    await expect(key).resolves.toBe(false);
    await expect(vi.mocked(h.deps.redirects.input).mock.lastCall?.[2].keyScreen).resolves.toBeNull();
    expect(host.screenReads).toBe(0);
  });

  it("reads a stop key as a key since the mark, so a tray send typing stops, and as Cowork's stop, unlike the user's key", async () => {
    const redirects = createRedirectCounter({
      fetch: vi.fn(), origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => new Date(), timeoutMs: 1_000,
    });
    const { launcher } = await running({ overrides: { redirects } });
    const typing = launcher.typingTerminal(SESSION);
    const mark = typing?.inputMark() ?? -1;
    await typing?.write('fix the intro');
    expect(typing?.typedSince(mark)).toBe(false);
    await launcher.stopTerminal(SESSION)?.writeKey('interrupt');
    expect(typing?.typedSince(mark)).toBe(true);
    expect(typing?.stoppedSince(mark)).toBe(true);
    expect(typing?.userKeysSince(mark)).toBe(false);
    const later = typing?.inputMark() ?? -1;
    launcher.write(SESSION, '\x1b');
    expect(typing?.typedSince(later)).toBe(true);
    expect(typing?.stoppedSince(later)).toBe(false);
    expect(typing?.userKeysSince(later)).toBe(true);
    expect(typing?.promptInput({ askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], screenIdleClear: false, screenGated: false, sinceMarkMs: null })).toEqual({ kind: 'not_clear', cause: 'esc' });
  });

  /* Words wider than a row of the box take a Ctrl+U for each row, which the
     prompt log can't follow, until the typing says its presses emptied the
     box: the log then drops the words and presses. */
  it("drops Cowork's words that its own presses took out of the box from the session's prompt log", async () => {
    const redirects = createRedirectCounter({
      fetch: vi.fn(), origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => new Date(), timeoutMs: 1_000,
    });
    const { launcher } = await running({ overrides: { redirects } });
    const typing = launcher.typingTerminal(SESSION);
    await typing?.write('fix the intro, then the outro, then every heading between them, and keep the links as they are in each of those sections');
    await typing?.write('\x15');
    await typing?.write('\x15');
    const context = { askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], screenIdleClear: false, screenGated: false, sinceMarkMs: null } as const;
    expect(typing?.promptInput(context)).toEqual({ kind: 'not_clear', cause: 'edit' });
    typing?.coworkWordsPressedOut();
    expect(typing?.promptInput(context)).toEqual({ kind: 'clear' });
  });

  /* The send queue reads how long ago the last thing came in the tab from
     the typing terminal, to keep Send now off while the typing's read of
     the key log would hold. */
  it("answers the age of the session's last key from the key counter", async () => {
    let at = 0;
    const redirects = createRedirectCounter({
      fetch: vi.fn(), origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => new Date(), monotonicNow: () => at,
      timeoutMs: 1_000,
    });
    const { launcher } = await running({ overrides: { redirects } });
    const typing = launcher.typingTerminal(SESSION);
    expect(typing?.keyAgeMs()).toBe(Infinity);
    launcher.write(SESSION, 'x');
    at += 1_000;
    expect(typing?.keyAgeMs()).toBe(1_000);
  });

  it("calls a take-back watch at each key from Cowork's Enter on, Up as up and Cowork's stop keys once the prompt's hook wait passed as other", async () => {
    let now = new Date('2026-12-05T15:00:00.000Z');
    const redirects = createRedirectCounter({
      fetch: vi.fn(), origin: () => 'http://127.0.0.1:26866', headers: () => ({}), now: () => now, timeoutMs: 1_000,
    });
    const { launcher } = await running({ overrides: { redirects } });
    const typing = launcher.typingTerminal(SESSION);
    const stop = launcher.stopTerminal(SESSION);
    const onKey = vi.fn();
    typing?.watchTakeBack(onKey);
    launcher.write(SESSION, '\x1b');
    await typing?.write('fix the intro');
    await typing?.write('\r');
    expect(onKey).not.toHaveBeenCalled();
    /* Right after the Enter, before the prompt's hook, a stop key puts the
       prompt back (redirects.test.ts), so these come once that wait passed. */
    now = new Date('2026-12-05T15:00:05.000Z');
    await stop?.writeKey('escape');
    await stop?.writeKey('interrupt');
    launcher.write(SESSION, 'more');
    now = new Date('2026-12-05T15:00:08.000Z');
    launcher.write(SESSION, '\x1b[A');
    launcher.write(SESSION, '\x1b');
    expect(onKey.mock.calls.map(([key]) => [key.kind, key.at.toISOString()])).toEqual([
      ['other', '2026-12-05T15:00:05.000Z'], ['other', '2026-12-05T15:00:05.000Z'], ['other', '2026-12-05T15:00:05.000Z'],
      ['up', '2026-12-05T15:00:08.000Z'], ['other', '2026-12-05T15:00:08.000Z'],
    ]);
  });

  it("arms the host's restore watch with the next write, calls its listener at each of its restores, and unwatches at its stop", async () => {
    const { launcher, host } = await running();
    const typing = launcher.typingTerminal(SESSION)!;
    const restored = vi.fn();
    const arm: RestoreArm = { id: 'ts_1', message: { first: 'ts1', last: 'end', marks: ['ts1', 'end'] } };
    const stop = typing.watchRestore(arm, restored);
    await typing.write('fix the intro');
    await typing.write('\r');
    expect(host.arms).toEqual([arm, undefined]);
    host.post({ type: 'restored', id: 'ts_1', kind: 'restored', at: 1_000 });
    host.post({ type: 'restored', id: 'ts_2', kind: 'restored', at: 1_000 });
    host.post({ type: 'restored', id: 'ts_1', kind: 'stopped', at: 1_500 });
    expect(restored.mock.calls).toEqual([[new Date(1_000), 'restored'], [new Date(1_500), 'stopped']]);
    const hook: ClaudeHookSeen = {
      event: 'UserPromptSubmit', notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null,
      toolCall: null, agentId: null, startedAt: 900, promptHead: 'ts1', permissionMode: null, peerPrompt: false,
    };
    launcher.claudeHook(SESSION, hook);
    launcher.claudeHook(SESSION, { ...hook, agentId: 'a1' });
    launcher.claudeHook(SESSION, { ...hook, event: 'Stop', promptHead: null });
    expect(host.restoreUpdates).toEqual([{ kind: 'hook', startedAt: 900, head: 'ts1' }]);
    stop();
    expect(host.restoreUpdates.at(-1)).toEqual({ kind: 'unwatch', id: 'ts_1' });
    host.post({ type: 'restored', id: 'ts_1', kind: 'restored', at: 2_000 });
    launcher.claudeHook(SESSION, hook);
    expect(restored).toHaveBeenCalledTimes(2);
    expect(host.restoreUpdates).toHaveLength(2);
  });

  it('drops an already queued resume Enter if the confirming document changed before the host write', async () => {
    let current = true;
    const { launcher, host } = await running();
    const terminal = launcher.typingTerminal(SESSION, () => current)!;
    const queued = terminal.write('\r');
    current = false;
    await expect(queued).resolves.toBe(false);
    expect(host.receipted).toEqual([]);
  });

  it('writes nothing to a launch the session no longer runs', async () => {
    let seq = 40;
    const { h, launcher } = await running({ overrides: { newUuid: () => SESSION },
      go: sessionId => ({ ok: true, target: TARGET, answer: yes(sessionId, { launch_seq: ++seq }) }) });
    const old = launcher.typingTerminal(SESSION);
    expect((await launcher.launch('second')).ok).toBe(true);
    await expect(old?.write('stale')).resolves.toBe(false);
    await expect(launcher.typingTerminal(SESSION)?.write('fresh')).resolves.toEqual(HOST_RECEIPT);
    expect(h.hosts.map(host => host.receipted)).toEqual([[], ['fresh']]);
  });
});

describe('a relaunch', () => {
  /* A launched agent whose claude a SIGKILL ended alone. */
  async function exitedAlone(options: HarnessOptions = {}) {
    const h = harness(options);
    const launcher = createFactoryLauncher(h.deps);
    const result = await launcher.launch('ask_1');
    if (!result.ok) throw new Error('launch failed');
    h.hosts[0].post({ type: 'exit', exitCode: 0, signal: 9 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    h.order.length = 0;
    h.events.length = 0;
    return { h, launcher };
  }



  it('resumes the conversation with no model, no session id and no start line, and reopens the same Terminal', async () => {
    const { h, launcher } = await exitedAlone();
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 41, resumable: true });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { intent: 'resume', harness_version: '2.1.335', telemetry: 'cowork' }, 41);
    expect(h.order).toEqual(['relaunch', 'registerTokens', 'rewriteFolder', 'fork', 'putHostedTab']);
    expect(h.deps.writeFolder).toHaveBeenCalledTimes(1);
    expect(h.client.registerTokens).toHaveBeenLastCalledWith(SESSION, 42, expect.objectContaining({ hooks: expect.stringMatching(/^[0-9a-f]{64}$/) }));
    const [paths, contents] = vi.mocked(h.deps.rewriteFolder).mock.calls[0];
    expect(paths.folder).toBe(`${ACCOUNT_HOME}/factory/sessions/${SESSION}`);
    expect(contents).toMatchObject({ memoryMd: '# Rules\n', pluginSkills: [{ name: 'findings-format' }] });
    expect(JSON.stringify(contents.settings)).toContain('47311');
    const start = h.hosts[1].started[0];
    expect(start).toMatchObject({ cliPath: '/Users/me/.local/bin/claude', cwd: WORKTREE, cols: 120, rows: 32 });
    expect(start.env).toMatchObject({ PATH: '/usr/bin', TERM: 'xterm-256color' });
    expect(flagValue(start.args, '--resume')).toBe(HARNESS_ID);
    expect(flagValue(start.args, '--name')).toBe('start-work-12');
    expect(flagValue(start.args, '--effort')).toBe('high');
    expect(flagValue(start.args, '--add-dir')).toBe(OTHER_WORKTREE);
    for (const flag of ['--settings', '--mcp-config', '--plugin-dir', '--append-system-prompt-file']) expect(start.args).toContain(flag);
    for (const absent of ['--model', '--session-id', '--', 'Start work item 00000012.']) expect(start.args).not.toContain(absent);
    expect(h.client.putHostedTab).toHaveBeenLastCalledWith(SESSION, {
      harness_session_id: HARNESS_ID, pid: 4242, cwd: WORKTREE, worktree: 'wt_1', extra_dirs: [OTHER_WORKTREE],
      resume_effort: 'high', permission_pick: null, bypass_available: false, cowork_tools: 'flags',
      claude_config_dir: '/Users/me/.claude',
    }, 42);
    /* No turn starts on its own: nothing is typed into the resumed Terminal. */
    expect(h.hosts[1].written).toEqual([]);
    expect(h.events).toEqual([{ type: 'opened', agent: expect.objectContaining({ sessionId: SESSION, launchSeq: 42, running: true, exitCode: null }) }]);
    expect(launcher.agents()).toMatchObject([{ launchSeq: 42, running: true }]);
    expect(launcher.agents()[0].resumable).toBeUndefined();
  });

  it.each(['resume', 'restore'] as const)('names the memory folder the %s reads in settings.json only when one is in effect', async (intent) => {
    const folder = '/Users/me/notes/claude-memory';
    const named = await exitedAlone({ relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, auto_memory_directory: folder }) }) });
    expect(await named.launcher.relaunch(SESSION, { intent, announce: false, seq: 41 })).toEqual({ ok: true });
    expect(vi.mocked(named.h.deps.rewriteFolder).mock.calls[0][1].settings).toMatchObject({ autoMemoryDirectory: folder });
    const none = await exitedAlone();
    expect(await none.launcher.relaunch(SESSION, { intent, announce: false, seq: 41 })).toEqual({ ok: true });
    expect(vi.mocked(none.h.deps.rewriteFolder).mock.calls[0][1].settings).not.toHaveProperty('autoMemoryDirectory');
  });

  it.each(['resume', 'restore'] as const)("gives settings.json a read rule for each folder the %s's answer names", async (intent) => {
    const images = '/Users/me/alpha/library/images';
    const named = await exitedAlone({ relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, read_folders: [images] }) }) });
    expect(await named.launcher.relaunch(SESSION, { intent, announce: false, seq: 41 })).toEqual({ ok: true });
    const settings = vi.mocked(named.h.deps.rewriteFolder).mock.calls[0][1].settings as SessionSettings;
    expect(settings.permissions.allow).toEqual(['mcp__cowork__*', 'Read(//Users/me/alpha/library/images/**)']);
  });

  /* A relaunch writes its settings again, so an agent a build with older
     asks launched gets this build's. */
  it.each(['resume', 'restore'] as const)('gives a %s the Linear and GitHub asks of the mode it starts in', async (intent) => {
    const bypass = { scope: 'user' as const, path: '/user/settings.json', enabledPlugins: {}, disablesAutoMode: false, disablesHooks: false,
      permissions: { defaultMode: 'bypassPermissions' as const, allow: [], ask: [], deny: [] } };
    for (const [settings, expected] of [[[], GATED_ASKS], [[bypass], EVERY_TOOL_ASKS]] as const) {
      const { h, launcher } = await exitedAlone({ keys: { ...NO_KEYS, settings: [...settings], mcpServers: [LINEAR_KEY, NOTION_KEY] } });
      expect(await launcher.relaunch(SESSION, { intent, announce: false, seq: 41 })).toEqual({ ok: true });
      expect(linearGitHubAsks(vi.mocked(h.deps.rewriteFolder).mock.calls[0][1].settings)).toEqual(expected);
    }
  });

  /* A Resume and a restore check the memory folder against the tab
     environment's config folders, as a go does. */
  describe("against the tab environment's config folders", () => {
    afterEach(() => { vi.unstubAllEnvs(); });

    it.each([[MOVED_CONFIG, TAB_CLAUDE_CONFIG], [READY, '/Users/me/.claude']] as const)(
      'records the final PTY profile at go and resume, independently of the desktop profile', async (preflight, profile) => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', '/Users/me/sidecar-profile');
        const { h, launcher } = await exitedAlone({ preflight });
        expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41 })).toEqual({ ok: true });
        expect(h.client.putHostedTab.mock.calls.map(([, row]) => row.claude_config_dir)).toEqual([profile, profile]);
        expect(launcher.agents()[0]).not.toHaveProperty('claude_config_dir');
      },
    );

    /* The sidecar answers an own-login resume with the profile the go's row
       recorded. Naming ~/.claude in CLAUDE_CONFIG_DIR would make Claude Code
       read ~/.claude/.claude.json, with no sign-in, onboarding or trusted
       folders, in place of ~/.claude.json. */
    it.each([
      { name: 'no CLAUDE_CONFIG_DIR resumes with none', go: READY, resume: READY, profile: '/Users/me/.claude', expected: undefined },
      { name: 'a moved profile resumes in it', go: MOVED_CONFIG, resume: MOVED_CONFIG, profile: TAB_CLAUDE_CONFIG, expected: TAB_CLAUDE_CONFIG },
      { name: 'a moved profile resumes in it once the shell drops it', go: MOVED_CONFIG, resume: READY, profile: TAB_CLAUDE_CONFIG,
        expected: TAB_CLAUDE_CONFIG },
      { name: 'no CLAUDE_CONFIG_DIR resumes with none once the shell names one', go: READY, resume: MOVED_CONFIG, profile: '/Users/me/.claude',
        expected: undefined },
    ])('an own-login launch with $name', async ({ go, resume, profile, expected }) => {
      let preflight = go;
      const recorded = (): ClaudeRelaunchAnswer => relaunched({
        launch_mode: 'own_login', claude_config_dir: vi.mocked(h.client.putHostedTab).mock.calls[0][1].claude_config_dir,
      });
      const { h, launcher } = await exitedAlone({ overrides: { preflight: async () => preflight }, relaunch: () => ({ ok: true, answer: recorded() }) });
      preflight = resume;
      expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41 })).toEqual({ ok: true });
      expect(h.hosts[1].started[0].env.CLAUDE_CONFIG_DIR).toBe(expected);
      expect(vi.mocked(h.deps.readPermissionKeys).mock.calls.at(-1)?.[0].env.CLAUDE_CONFIG_DIR).toBe(expected);
      expect(vi.mocked(h.deps.transcriptPermissionMode).mock.calls.at(-1)?.[1].CLAUDE_CONFIG_DIR).toBe(expected);
      expect(vi.mocked(h.deps.sideload.clear).mock.calls.at(-1)?.[0].env.CLAUDE_CONFIG_DIR).toBe(expected);
      /* The resumed process runs in the go's profile, so its row records it again. */
      expect(h.client.putHostedTab.mock.calls.map(([, row]) => row.claude_config_dir)).toEqual([profile, profile]);
    });

    it.each((['resume', 'restore'] as const).flatMap((intent) => MEMORY_FOLDER_CASES.map((entry) => ({ ...entry, intent }))))(
      'the $intent $verdict $name', async ({ intent, folder, verdict }) => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', '/Users/me/.claude');
        vi.stubEnv('CODEX_HOME', '/Users/me/.codex');
        const { h, launcher } = await exitedAlone({
          preflight: MOVED_CONFIG,
          relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, auto_memory_directory: folder }) }),
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await launcher.relaunch(SESSION, { intent, announce: false, seq: 41 })).toEqual({ ok: true });
        expectMemoryFolderVerdict(vi.mocked(h.deps.rewriteFolder).mock.calls[0][1].settings, warn, folder, verdict);
        warn.mockRestore();
      },
    );
  });

  /* A Resume and a restore check every Project's Library folder against the
     tab environment's config folders, as a go does, and a stop leaves the
     agent restorable. */
  describe("against every Project's Library folder", () => {
    it.each((['resume', 'restore'] as const).flatMap((intent) => LIBRARY_FOLDER_OVER_CONFIG.map((entry) => ({ ...entry, intent }))))(
      'stops the $intent before the session files when a Library folder is $name, and names both folders', async ({ intent, folder, configFolder }) => {
        const { h, launcher } = await exitedAlone({
          preflight: MOVED_CONFIG,
          relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, library_folders: [folder] }) }),
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
          expect(await launcher.relaunch(SESSION, { intent, announce: false, seq: 41 }))
            .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap: { libraryFolder: folder, configFolder } });
          expect(h.deps.rewriteFolder).not.toHaveBeenCalled();
          expect(h.hosts).toHaveLength(1);
          expect(h.order).toEqual(['relaunch', 'hostedTabExit']);
          expect(h.deps.sideload.deliver).not.toHaveBeenCalled();
          expect(h.client.hostedTabExit).toHaveBeenLastCalledWith(SESSION, { quitting: true, exit_code: null, relaunching: true }, 42);
          expectLibraryFolderStopLogged(warn, folder);
          expect(warn.mock.calls.map(([line]) => JSON.parse(String(line))))
            .toContainEqual(expect.objectContaining({ event: 'factory_relaunch_failed', relaunch_reason: 'library_folder_overlaps_config' }));
        } finally {
          warn.mockRestore();
        }
      },
    );

    it('reads the login shell again, fresh, at the Resume after a stop, so a config folder moved out of the Library folder relaunches', async () => {
      const preflight = shellMovedOut();
      const { h, launcher } = await exitedAlone({
        relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, library_folders: ['/Users/me/notes'] }) }),
        overrides: { preflight },
      });
      expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41 }))
        .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP });
      expect(preflight).toHaveBeenLastCalledWith('claude_code');
      expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41 })).toEqual({ ok: true });
      expect(preflight).toHaveBeenLastCalledWith('claude_code', undefined, { fresh: true });
      expect(h.hosts).toHaveLength(2);
      /* A relaunch the check let through takes the cached read again. */
      const exits = h.client.hostedTabExit.mock.calls.length;
      h.hosts[1].post({ type: 'exit', exitCode: 0, signal: 9 });
      await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledTimes(exits + 1));
      await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41 });
      expect(preflight).toHaveBeenLastCalledWith('claude_code');
    });

    it('relaunches with a Library folder beside every config folder', async () => {
      const { h, launcher } = await exitedAlone({
        preflight: MOVED_CONFIG,
        relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, library_folders: LIBRARY_FOLDERS_BESIDE }) }),
      });
      expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41 })).toEqual({ ok: true });
      expect(h.hosts).toHaveLength(2);
    });

    /* An own-login Resume runs in the profile its go recorded, so the check
       takes that profile, even once the shell names no CLAUDE_CONFIG_DIR. */
    it('stops an own-login Resume over the profile its go recorded, once the shell drops it', async () => {
      let preflight = MOVED_CONFIG;
      const recorded = (): string | undefined => vi.mocked(h.client.putHostedTab).mock.calls[0][1].claude_config_dir;
      const { h, launcher } = await exitedAlone({
        overrides: { preflight: async () => preflight },
        relaunch: (id) => ({ ok: true, answer: relaunched({
          session_id: id, launch_mode: 'own_login', claude_config_dir: recorded(), library_folders: [TAB_CLAUDE_CONFIG],
        }) }),
      });
      expect(recorded()).toBe(TAB_CLAUDE_CONFIG);
      preflight = READY;
      const sideloads = vi.mocked(h.deps.sideload.clear).mock.calls.length + vi.mocked(h.deps.sideload.deliver).mock.calls.length;
      expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41 })).toEqual({
        ok: false, reason: 'library_folder_overlaps_config', overlap: { libraryFolder: TAB_CLAUDE_CONFIG, configFolder: TAB_CLAUDE_CONFIG },
      });
      expect(h.order).toEqual(['relaunch', 'hostedTabExit']);
      expect(vi.mocked(h.deps.sideload.clear).mock.calls.length + vi.mocked(h.deps.sideload.deliver).mock.calls.length).toBe(sideloads);
      expect(h.deps.rewriteFolder).not.toHaveBeenCalled();
    });

    /* A switch from MindsHub to the user's own sign-in imports the hosted
       conversation into the user's profile, which the check runs before. */
    it("stops a switch to the user's own sign-in before the hosted conversation is imported", async () => {
      const importHostedTranscript = vi.fn(async () => {});
      const h = harness({
        preflight: CONFIG_IN_NOTES,
        relaunch: (id) => ({ ok: true, answer: relaunched({
          session_id: id, launch_mode: 'own_login', project_id: 'project-1', conversation_empty: false, library_folders: ['/Users/me/notes'],
        }) }),
        overrides: { importHostedTranscript },
      });
      expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 }))
        .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP });
      expect(importHostedTranscript).not.toHaveBeenCalled();
      expect(h.client.registerTokens).not.toHaveBeenCalled();
      expect(h.deps.sideload.deliver).not.toHaveBeenCalled();
      expect(h.hosts).toEqual([]);
    });

    /* A restore pass reads the login shell fresh at most once, however many
       of its agents the check stopped before, and a Resume after it still
       reads fresh for its own agent. */
    it('reads the login shell fresh once per restore pass', async () => {
      const OTHER = '3b2f6a9e-1c44-4d5e-9e8a-0000000000aa';
      const preflight = vi.fn<FactoryLauncherDeps['preflight']>(async () => CONFIG_IN_NOTES);
      const h = harness({
        relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, library_folders: ['/Users/me/notes'] }) }),
        overrides: { preflight },
      });
      const launcher = createFactoryLauncher(h.deps);
      const stopped = { ok: false, reason: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP };
      for (const id of [SESSION, OTHER]) expect(await launcher.relaunch(id, { intent: 'resume', announce: false, seq: 41 })).toEqual(stopped);
      preflight.mockClear();
      const restorePass = { shellRead: false };
      for (const id of [SESSION, OTHER]) {
        expect(await launcher.relaunch(id, { intent: 'restore', announce: false, seq: 41, restorePass })).toEqual(stopped);
      }
      expect(preflight.mock.calls).toEqual([['claude_code', undefined, { fresh: true }], ['claude_code']]);
      expect(restorePass.shellRead).toBe(true);
      expect(await launcher.relaunch(OTHER, { intent: 'resume', announce: false, seq: 41 })).toEqual(stopped);
      expect(preflight).toHaveBeenLastCalledWith('claude_code', undefined, { fresh: true });
    });
  });

  /* A tray send to a relaunched writer types into its new tab as into a
     launched one (tray-send.ts). */
  it("gives the relaunched agent a typing terminal with its own editor mode, permission mode, restore watch and start width", async () => {
    const { h, launcher } = await exitedAlone({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, permission_pick: 'plan' }) }),
    });
    expect(launcher.typingTerminal(SESSION)).toBeNull();
    vi.mocked(h.deps.redirects.resize).mockClear();
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    const host = h.hosts[1];
    expect(h.deps.redirects.resize).toHaveBeenCalledExactlyOnceWith(SESSION, 120);
    const typing = launcher.typingTerminal(SESSION)!;
    expect(typing.running()).toBe(true);
    await expect(typing.editorMode()).resolves.toBe('normal');
    expect(h.deps.readEditorMode).toHaveBeenLastCalledWith({
      env: expect.objectContaining({ HOME: '/Users/me', TERM: 'xterm-256color' }),
      workingFolder: WORKTREE,
      mainCheckoutRoot: '/Users/me/src/repo',
      flagSettingsFile: `${ACCOUNT_HOME}/factory/sessions/${SESSION}/settings.json`,
    });
    expect(vi.mocked(h.deps.rewriteFolder).mock.calls[0][0].settings).toBe(`${ACCOUNT_HOME}/factory/sessions/${SESSION}/settings.json`);
    const context = { askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], screenIdleClear: false, screenGated: false, sinceMarkMs: null } as const;
    typing.promptInput(context);
    expect(h.deps.redirects.promptInput).toHaveBeenLastCalledWith(SESSION, { ...context, permissionMode: 'plan' });
    const restored = vi.fn();
    const arm: RestoreArm = { id: 'ts_1', message: { first: 'ts1', last: 'end', marks: ['ts1', 'end'] } };
    typing.watchRestore(arm, restored);
    await expect(typing.write('fix the intro')).resolves.toEqual(HOST_RECEIPT);
    expect(host.receipted).toEqual(['fix the intro']);
    expect(host.arms).toEqual([arm]);
    host.post({ type: 'restored', id: 'ts_1', kind: 'restored', at: 1_000 });
    expect(restored).toHaveBeenCalledExactlyOnceWith(new Date(1_000), 'restored');
  });

  it("passes no effort once an event reported another level, and echoes the row's picks in its PUT", async () => {
    const { h, launcher } = await exitedAlone({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, resume_effort: null, ultracode: true, permission_pick: 'plan' }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    const { args } = h.hosts[1].started[0];
    expect(args).not.toContain('--effort');
    expect(args).not.toContain('--model');
    expect(flagValue(args, '--permission-mode')).toBe('plan');
    expect(h.client.putHostedTab).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ resume_effort: null, permission_pick: 'plan' }), 42);
    expect(launcher.agents()[0]).toMatchObject({ effort: null, permissionMode: 'plan' });
  });

  it("starts a fresh session when the newest conversation is empty, at the row's resume effort, and records the new id and that effort on the row", async () => {
    const { h, launcher } = await exitedAlone({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, conversation_empty: true, effort: 'high', resume_effort: 'low' }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    const fresh = '3b2f6a9e-1c44-4d5e-9e8a-000000000003';
    const { args } = h.hosts[1].started[0];
    expect(flagValue(args, '--session-id')).toBe(fresh);
    expect(flagValue(args, '--model')).toBe('claude-sonnet-5-5');
    /* The pick's effort is the launch's level after an /effort change, which
       no hook reports. */
    expect(flagValue(args, '--effort')).toBe('low');
    expect(args).not.toContain('--resume');
    expect(args).not.toContain('--');
    expect(h.client.putHostedTab).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ harness_session_id: fresh, resume_effort: 'low' }), 42);
    expect(launcher.agents()[0]).toMatchObject({ effort: 'low' });
  });

  it('passes no effort and no Ultracode to a fresh session after /clear once an event cleared the effort, and records none', async () => {
    const { h, launcher } = await exitedAlone({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, conversation_empty: true, ultracode: true, resume_effort: null }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(h.hosts[1].started[0].args).not.toContain('--effort');
    expect(vi.mocked(h.deps.rewriteFolder).mock.calls[0][1].settings).not.toHaveProperty('ultracode');
    expect(h.client.putHostedTab).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ resume_effort: null }), 42);
  });

  const NO_MODE: TranscriptMode = { kind: 'none' };
  const inTranscript = (mode: string): TranscriptMode => ({ kind: 'mode', mode });
  it.each([
    ['the transcript says manual', inTranscript('default'), null, null, 'default'],
    ["the transcript's mode wins over the hook's", inTranscript('acceptEdits'), 'default', null, 'acceptEdits'],
    ['no transcript entry falls back to the hook', NO_MODE, 'default', null, 'default'],
    ['no transcript entry and no manual mode', NO_MODE, 'acceptEdits', null, 'acceptEdits'],
    ["the mode the user left it in wins over the agent's pick", inTranscript('auto'), 'default', 'default', 'auto'],
    ["no mode seen leaves the agent's pick", NO_MODE, null, 'plan', 'plan'],
    ['an unreadable transcript passes the stricter default over the hook', { kind: 'unreadable' } as const, 'acceptEdits', null, 'default'],
  ] as const)('reads the permission flag from the transcript first: %s', async (_case, transcript, hook, pick, flag) => {
    const { h, launcher } = await exitedAlone({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, permission_mode: hook, permission_pick: pick }) }),
      overrides: { transcriptPermissionMode: vi.fn(async () => transcript) },
    });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(h.deps.transcriptPermissionMode).toHaveBeenCalledWith(HARNESS_ID, expect.objectContaining({ PATH: '/usr/bin' }));
    expect(flagValue(h.hosts[1].started[0].args, '--permission-mode')).toBe(flag);
  });

  it("brings an ask-first agent back in Claude Code's default mode: the launch records the pick, and a relaunch passes it", async () => {
    /* The sidecar answers an ask-first go with permission_mode 'default'
       (FactoryStartPick in cowork-server's cowork/factory/first_start.py),
       and its relaunch answer carries the row's permission_pick. */
    const h = harness({ answer: { permission_mode: 'default' } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ permission_pick: 'default' }), 41);
    h.hosts[0].post({ type: 'exit', exitCode: 0, signal: 9 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    const row = h.client.putHostedTab.mock.calls[0][1] as { readonly permission_pick: ClaudeRelaunchAnswer['permission_pick'] };
    h.client.relaunch.mockResolvedValueOnce({ ok: true, answer: relaunched({ permission_pick: row.permission_pick, permission_mode: null }) });
    vi.mocked(h.deps.transcriptPermissionMode).mockResolvedValueOnce({ kind: 'none' });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(flagValue(h.hosts[1].started[0].args, '--permission-mode')).toBe('default');
    expect(h.client.putHostedTab).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ permission_pick: 'default' }), 42);
  });

  it('restores an agent whose tab was closed with no view: no opened event, and its tab starts closed', async () => {
    const h = harness({ relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, tab_open: false }) }) });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(h.events).toEqual([{ type: 'relaunched', sessionId: SESSION }]);
    expect(h.hosts[0].started[0]).toMatchObject({ cols: 120, rows: 32 });
    expect(launcher.agents()).toMatchObject([{ sessionId: SESSION, launchSeq: 42, running: true }]);
    h.hosts[0].post({ type: 'data', data: 'resumed' });
    expect(launcher.page(SESSION, 0)?.items).toEqual([{ seq: 1, data: 'resumed' }]);
    await launcher.setVisible(SESSION, false);
    expect(h.client.setVisible).not.toHaveBeenCalled();
    await launcher.setVisible(SESSION, true);
    expect(h.client.setVisible).toHaveBeenCalledExactlyOnceWith(SESSION, true, 42);
  });

  it('restores a writer with the ports its go reserved', async () => {
    const ports = { PORT: 41020, API_PORT: 41021 };
    const h = harness({ relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, flow_agent: 'build', ports }) }) });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(h.hosts[0].started[0].env).toMatchObject({ PORT: '41020', API_PORT: '41021' });
    expect(launcher.claudeProcesses()[0].env).toMatchObject({ PORT: '41020', API_PORT: '41021' });
  });

  it('starts nothing for a relaunch whose ports name a variable the agent needs, before any other step, and closes its launch', async () => {
    const h = harness({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, flow_agent: 'build', ports: { path: 41022 } }) }),
      overrides: { folderExists: vi.fn(async () => false) },
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 }))
      .toEqual({ ok: false, reason: 'port_name_reserved' });
    expect(h.hosts).toHaveLength(0);
    expect(h.order).toEqual(['relaunch', 'hostedTabExit']);
    expect(h.client.registerTokens).not.toHaveBeenCalled();
    expect(h.deps.restoreWorktrees).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null }, 42);
  });

  it('opens no page for a restore whose tab was open either', async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(h.events).toEqual([{ type: 'relaunched', sessionId: SESSION }]);
    expect(h.client.setVisible).not.toHaveBeenCalled();
  });

  it("tells an open page a restore is back once its row is confirmed, though claude drew its whole screen before the row's answer", async () => {
    const h = harness({ host: () => new FakeHost((self) => {
      self.post({ type: 'started', pid: 4242 });
      self.post({ type: 'data', data: 'resumed history' });
      self.post({ type: 'data', data: '> ' });
    }) });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    /* No chunk reached the window live, so the page reads the buffer on this. */
    expect(h.events).toEqual([{ type: 'relaunched', sessionId: SESSION }]);
    expect(launcher.page(SESSION, 0)?.items.map((item) => item.data)).toEqual(['resumed history', '> ']);
  });

  it('sends no relaunched event for a relaunch that opens its page, which the opened event already tells', async () => {
    const { h, launcher } = await exitedAlone();
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(h.events.map((event) => event.type)).toEqual(['opened']);
  });

  it('refuses an agent the user ended, and launches nothing on the sidecar’s refusal', async () => {
    const { h, launcher } = await exitedAlone();
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'unavailable' });
    expect(h.client.relaunch).not.toHaveBeenCalled();
    h.client.relaunch.mockResolvedValueOnce({ ok: false, no: { kind: 'refused', code: 'not_resumable', status: 409 } });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: false, reason: 'not_resumable' });
    expect(h.hosts).toHaveLength(1);
    expect(h.client.registerTokens).toHaveBeenCalledTimes(1);
    expect(h.client.hostedTabExit).toHaveBeenCalledTimes(1);
  });

  it('refuses while the session has a live process, and while Cowork quits', async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    expect(launcher.holdsSession(SESSION)).toBe(true);
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: false, reason: 'running' });
    h.quitting = true;
    expect(await launcher.relaunch('5b6a9c1e-2f4d-4a8b-9c3e-7d1f0a2b4c6e', { intent: 'restore', announce: false, seq: 3 })).toEqual({ ok: false, reason: 'unavailable' });
    expect(h.client.relaunch).not.toHaveBeenCalled();
  });

  describe('resume of an agent the user stopped', () => {
    const coordinator = { session_id: SESSION, flow_agent: 'coordinator', work_item_id: null, name: 'coord-auth' } as const;

    /* A launched coordinator whose claude exited 0 alone, which released
       its worktrees, so they are gone until a relaunch puts them back. */
    async function exitedClean() {
      const h = harness({
        answer: { flow_agent: 'coordinator', work_item_id: null, name: 'coord-auth', start_line: 'You coordinate auth.' },
        relaunch: () => ({ ok: true, answer: relaunched(coordinator) }),
        overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE || h.order.includes('restoreWorktrees')) },
      });
      const launcher = createFactoryLauncher(h.deps);
      if (!(await launcher.launch('ask_coord')).ok) throw new Error('launch failed');
      h.hosts[0].post({ type: 'exit', exitCode: 0 });
      await vi.waitFor(() => expect(h.deps.releaseWorktrees).toHaveBeenCalled());
      h.order.length = 0;
      h.events.length = 0;
      return { h, launcher };
    }

    it('with no tab in this run, resumes the launch and harness the window names, putting its released worktrees back first', async () => {
      const h = harness({
        relaunch: () => ({ ok: true, answer: relaunched({ ...coordinator, launch_seq: 44 }) }),
        overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE || h.order.includes('restoreWorktrees')) },
      });
      const launcher = createFactoryLauncher(h.deps);
      expect(await launcher.resumeStopped(SESSION, { launchSeq: 43, harness: 'claude_code' })).toEqual({ ok: true });
      expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { intent: 'resume', harness_version: '2.1.335', telemetry: 'cowork' }, 43);
      expect(h.order).toEqual(['relaunch', 'registerTokens', 'restoreWorktrees', 'rewriteFolder', 'fork', 'putHostedTab']);
      const { args, cwd } = h.hosts[0].started[0];
      expect(cwd).toBe(WORKTREE);
      expect(flagValue(args, '--resume')).toBe(HARNESS_ID);
      expect(h.events).toEqual([{ type: 'opened', agent: expect.objectContaining({ sessionId: SESSION, flowAgent: 'coordinator', launchSeq: 44, running: true }) }]);
    });

    it("with this run's tab exited, resumes its launch, putting back the worktrees its exit released", async () => {
      const { h, launcher } = await exitedClean();
      expect(launcher.agents()[0]).toMatchObject({ launchSeq: 41, running: false, resumable: false });
      expect(await launcher.resumeStopped(SESSION, { launchSeq: 41, harness: 'claude_code' })).toEqual({ ok: true });
      expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, expect.objectContaining({ intent: 'resume' }), 41);
      expect(h.order).toEqual(['relaunch', 'registerTokens', 'restoreWorktrees', 'rewriteFolder', 'fork', 'putHostedTab']);
      expect(flagValue(h.hosts[1].started[0].args, '--resume')).toBe(HARNESS_ID);
      expect(launcher.agents()).toMatchObject([{ launchSeq: 42, running: true }]);
    });

    it("refuses while this run's tab of the agent runs", async () => {
      const h = harness();
      const launcher = createFactoryLauncher(h.deps);
      await launcher.launch('ask_1');
      expect(await launcher.resumeStopped(SESSION, { launchSeq: 41, harness: 'claude_code' })).toEqual({ ok: false, reason: 'running' });
      expect(h.client.relaunch).not.toHaveBeenCalled();
    });

    it("refuses a launch or harness other than this run's exited tab ran", async () => {
      const { h, launcher } = await exitedClean();
      for (const launch of [{ launchSeq: 40, harness: 'claude_code' }, { launchSeq: 43, harness: 'claude_code' }, { launchSeq: 41, harness: 'codex_tab' }] as const) {
        expect(await launcher.resumeStopped(SESSION, launch)).toEqual({ ok: false, reason: 'not_found' });
      }
      expect(h.client.relaunch).not.toHaveBeenCalled();
    });

    /* The relaunch's answer wrote launch 42, which the agent row now names,
       while this run's tab still ran 41. */
    it("takes the newer launch a failed relaunch closed, which the row names, beside the tab's own", async () => {
      const { h, launcher } = await exitedClean();
      vi.mocked(h.deps.restoreWorktrees).mockResolvedValueOnce({ ok: false, status: 409, error: 'checkout_failed', git: null, detail: null });
      expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: false, reason: 'restore_checkout_failed' });
      expect(await launcher.resumeStopped(SESSION, { launchSeq: 42, harness: 'claude_code' })).toEqual({ ok: true });
      expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'resume' }), 42);
    });
  });

  it("puts a missing working folder back through the restore route before a Resume starts claude, at the commit the route names", async () => {
    let restored = false;
    const { h, launcher } = await exitedAlone({ overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE || restored) } });
    vi.mocked(h.deps.restoreWorktrees).mockImplementationOnce(async (_sessionId, maySend) => {
      h.order.push('restoreWorktrees');
      expect(maySend()).toBe(true);
      restored = true;
      return { ...PREPARED, answer: { ...PREPARED.answer, worktrees: [{ ...PREPARED.answer.worktrees[0], commit: 'fed9876' }] } } as WorktreesResult;
    });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(h.order).toEqual(['relaunch', 'registerTokens', 'restoreWorktrees', 'rewriteFolder', 'fork', 'putHostedTab']);
    expect(h.deps.restoreWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, expect.any(Function), expect.any(AbortSignal));
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 42, commit: 'fed9876' });
  });

  describe("a tray send's reopen of an ended Claude Code writer", () => {
    const reopenWith = () => ({ sendId: 'ts_1', notes: FOUND });

    it("posts the reopen route, puts a missing working folder back before claude starts, and starts claude with the send's message", async () => {
      let restored = false;
      const { h, launcher } = await exitedAlone({ overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE || restored) } });
      vi.mocked(h.deps.restoreWorktrees).mockImplementationOnce(async () => {
        h.order.push('restoreWorktrees');
        restored = true;
        return PREPARED;
      });
      const reopen = reopenWith();
      expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen })).toEqual({ ok: true });
      expect(h.client.reopen).toHaveBeenCalledExactlyOnceWith(SESSION, {
        send_id: 'ts_1', harness_version: '2.1.335', telemetry: 'cowork', notes: FOUND,
      }, 41);
      expect(h.client.relaunch).not.toHaveBeenCalled();
      expect(h.order).toEqual(['reopen', 'registerTokens', 'restoreWorktrees', 'rewriteFolder', 'fork', 'putHostedTab']);
      const { args, cwd } = h.hosts[1].started[0];
      expect(cwd).toBe(WORKTREE);
      expect(flagValue(args, '--resume')).toBe(HARNESS_ID);
      expect(args.slice(-2)).toEqual(['--', 'Notes on the intro (ts_1):\n> the intro']);
    });

    it('says first_run_setup on a Claude · MindsHub reopen while setup is still to come', async () => {
      const { h, launcher } = await exitedAlone({ overrides: { hostedSetupUnfinished: async () => true } });
      await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: reopenWith(), hostedProjectId: 'project-1' });
      expect(h.client.reopen.mock.calls[0][1]).toMatchObject({ first_run_setup: true });
    });

    it('starts nothing when the restore route refuses to put the folder back', async () => {
      const { h, launcher } = await exitedAlone({ overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE) } });
      vi.mocked(h.deps.restoreWorktrees).mockResolvedValueOnce({ ok: false, status: 409, error: 'checkout_failed', git: null, detail: null });
      expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: reopenWith() }))
        .toEqual({ ok: false, reason: 'restore_checkout_failed' });
      expect(h.hosts).toHaveLength(1);
      expect(h.order).not.toContain('fork');
    });

    it.each([
      ['another send', proposedSend({ send_id: 'ts_2' })],
      ['no message', proposedSend({ parts: [] })],
      ['a send that is no longer proposed', proposedSend({ delivered: 'queued', reason: 'no_input_state' })],
      ['no send', undefined],
    ])('starts no claude for an answer whose send is %s', async (_name, send) => {
      const { h, launcher } = await exitedAlone({ reopen: (id) => ({ ok: true, answer: relaunched({ session_id: id }), send }) });
      const result = await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: reopenWith() });
      expect(result.ok).toBe(false);
      expect(h.hosts).toHaveLength(1);
    });

    it("stops the reopen before the session files when the route's answer names a Library folder that holds the tab's config folder, "
      + 'names both folders, and keeps the writer restorable', async () => {
      const { h, launcher } = await exitedAlone({
        preflight: CONFIG_IN_NOTES,
        reopen: (id) => ({ ok: true, answer: relaunched({ session_id: id, library_folders: ['/Users/me/notes'] }), send: proposedSend() }),
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: reopenWith() }))
          .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP });
        expect(h.deps.rewriteFolder).not.toHaveBeenCalled();
        expect(h.hosts).toHaveLength(1);
        expect(h.client.hostedTabExit).toHaveBeenLastCalledWith(SESSION, { quitting: true, exit_code: null, relaunching: true }, 42);
        expectLibraryFolderStopLogged(warn, '/Users/me/notes');
      } finally {
        warn.mockRestore();
      }
    });

    /* The first answer was lost after its write used the go and wrote
       launch 42, so the same launch's ask meets 412, and the ask that names
       launch 42 resumes the reopen there. */
    it('asks once more at the same launch when the reopen route\'s answer was lost, then at the newest launch it names', async () => {
      const { h, launcher } = await exitedAlone();
      h.client.reopen
        .mockResolvedValueOnce({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } })
        .mockResolvedValueOnce({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: 42 } });
      expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: reopenWith() }))
        .toEqual({ ok: true });
      expect(h.client.reopen.mock.calls.map(([, , seq]) => seq)).toEqual([41, 41, 42]);
      expect(h.client.relaunch).not.toHaveBeenCalled();
      expect(h.hosts[1].started).toHaveLength(1);
    });

    it('asks only once more when the reopen route\'s answer is lost again, and names why', async () => {
      const { h, launcher } = await exitedAlone();
      h.client.reopen.mockResolvedValue({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } });
      expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: reopenWith() }))
        .toEqual({ ok: false, reason: 'relaunch_unanswered_timeout' });
      expect(h.client.reopen).toHaveBeenCalledTimes(2);
      expect(h.hosts).toHaveLength(1);
    });

    it.each([[['tn_1'], ['tn_1']], [undefined, []]] as const)(
      "passes the reopen route's stale_passage on with the notes its body named (%j), and starts nothing",
      async (named, staleNoteIds) => {
        const { h, launcher } = await exitedAlone({
          reopen: () => ({ ok: false, no: { kind: 'refused', code: 'stale_passage', status: 409, ...(named && { staleNoteIds: named }) } }),
        });
        expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: reopenWith() }))
          .toEqual({ ok: false, reason: 'stale_passage', staleNoteIds });
        expect(h.hosts).toHaveLength(1);
      },
    );

    it('passes the reopen route\'s refusal on, as not_reopenable for a writer whose tab is live again', async () => {
      const { h, launcher } = await exitedAlone({ reopen: () => ({ ok: false, no: { kind: 'refused', code: 'not_reopenable', status: 409 } }) });
      expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'claude_code', announce: false, seq: 41, reopen: reopenWith() }))
        .toEqual({ ok: false, reason: 'not_reopenable' });
      expect(h.hosts).toHaveLength(1);
    });

    it("holds the launch and Claude profile of this run's exited tab, for the transcript check", async () => {
      const { launcher } = await exitedAlone();
      expect(launcher.heldConversation(SESSION)).toEqual({ launchSeq: 41, claudeConfigDir: '/Users/me/.claude', codexHome: null });
      expect(launcher.heldConversation('5b6a9c1e-2f4d-4a8b-9c3e-7d1f0a2b4c6e')).toBeNull();
    });

    it('tells a live tab from a start under way, which holds the session with no live process', async () => {
      const { h, launcher } = await exitedAlone();
      expect(launcher.liveTab(SESSION)).toBe(false);
      let answer!: (result: RelaunchResult) => void;
      h.client.relaunch.mockImplementationOnce(() => new Promise<RelaunchResult>((resolve) => { answer = resolve; }));
      const relaunching = launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 });
      await vi.waitFor(() => expect(h.client.relaunch).toHaveBeenCalled());
      expect(launcher.holdsSession(SESSION)).toBe(true);
      expect(await launcher.agentStatus(SESSION, 41)).toEqual({ hosted: launcher.agents()[0], starting: true, restarted: false, hasOutput: false });
      expect(launcher.liveTab(SESSION)).toBe(false);
      answer({ ok: true, answer: relaunched() });
      expect(await relaunching).toEqual({ ok: true });
      expect(launcher.liveTab(SESSION)).toBe(true);
      expect(await launcher.agentStatus(SESSION, 42)).toEqual({ hosted: launcher.agents()[0], starting: false, restarted: false });
      expect(launcher.heldConversation(SESSION)).toBeNull();
    });
  });

  it("shows a restored writer's commit from the restore route, which a startup restore's page has no other source for", async () => {
    let restored = false;
    const h = harness({ overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE || restored) } });
    vi.mocked(h.deps.restoreWorktrees).mockImplementationOnce(async () => { restored = true; return PREPARED; });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(launcher.agents()[0]).toMatchObject({ cwd: WORKTREE, commit: 'abc1234' });
  });

  it("lets a quit cut a worktree restore under way, whose setup could run for minutes, and closes the launch for the next start", async () => {
    const h = harness({ overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE) } });
    vi.mocked(h.deps.restoreWorktrees).mockImplementationOnce((_sessionId, _maySend, signal) => new Promise<WorktreesResult>((resolve) => {
      signal?.addEventListener('abort', () => resolve({ ok: false, status: 0, error: 'sidecar_unreachable', git: null, detail: null }));
    }));
    const launcher = createFactoryLauncher(h.deps);
    const relaunching = launcher.relaunch(SESSION, { intent: 'reopen', announce: true, seq: 41 });
    await vi.waitFor(() => expect(h.deps.restoreWorktrees).toHaveBeenCalled());
    h.quitting = true;
    await launcher.stopAll();
    expect(await relaunching).toEqual({ ok: false, reason: 'restore_sidecar_unreachable' });
    expect(h.hosts).toEqual([]);
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null }, 42);
  });

  it('keeps the agent restorable when the restore route gets no answer, as when the sidecar stopped, and logs why', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness({ overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE) } });
    vi.mocked(h.deps.restoreWorktrees).mockResolvedValueOnce({ ok: false, status: 0, error: 'timed_out', git: null, detail: null });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'restore_timed_out' });
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, relaunching: true }, 42);
    expect(await launcher.agentStatus(SESSION, 42)).toEqual({ hosted: null, starting: false, restarted: false });
    expect(h.deps.settingsPredateStart).not.toHaveBeenCalled();
    const printed = warn.mock.calls.map(([line]) => JSON.parse(String(line))).filter((event) => event.event === 'factory_relaunch_failed');
    expect(printed).toEqual([expect.objectContaining({ session_id: SESSION, intent: 'restore', relaunch_reason: 'restore_timed_out' })]);
    expect(printed[0]).not.toHaveProperty('status_code');
    warn.mockRestore();
  });

  it('keeps the agent restorable when a new sidecar took over during the worktree restore', async () => {
    let generation: string | null = 'secret-1';
    const h = harness({ overrides: { generation: () => generation, folderExists: vi.fn(async (folder: string) => folder !== WORKTREE) } });
    vi.mocked(h.deps.restoreWorktrees).mockImplementationOnce(async () => {
      generation = 'secret-2';
      return { ok: false, status: 404, error: 'session_not_found', git: null, detail: null };
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'restore_session_not_found' });
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, relaunching: true }, 42);
  });

  it('launches in the folders a restore put back though their setup failed, and logs the failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let back = false;
    const h = harness({ overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE || back) } });
    vi.mocked(h.deps.restoreWorktrees).mockImplementationOnce(async () => {
      back = true;
      return { ...PREPARED, answer: { ...PREPARED.answer, setup: { ok: false, timedOut: false, output: 'npm ci failed' } } } as WorktreesResult;
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(h.hosts).toHaveLength(1);
    expect(h.client.hostedTabExit).not.toHaveBeenCalled();
    const printed = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(printed).toContainEqual(expect.objectContaining({ event: 'factory_relaunch_setup_failed', session_id: SESSION, intent: 'restore' }));
    expect(JSON.stringify(printed)).not.toContain('npm ci failed');
    warn.mockRestore();
  });

  it.each([false, true])("adds the Project's extra folders as the list stands now after the worktrees, and records only the worktrees (empty conversation: %s)", async (empty) => {
    const answers = [[NOTES, PROMPTS], [PROMPTS]].map((extraFolders) => relaunched({ conversation_empty: empty, extra_folders: extraFolders }));
    const h = harness({ relaunch: () => ({ ok: true, answer: answers.shift()! }) });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    const tail = (args: readonly string[]) => args.slice(args.indexOf('--add-dir'));
    expect(tail(h.hosts[0].started[0].args)).toEqual(['--add-dir', OTHER_WORKTREE, '--add-dir', NOTES, '--add-dir', PROMPTS]);
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1].extra_dirs).toEqual([OTHER_WORKTREE]);
    /* The user took the notes folder off the list before the next start. */
    await launcher.stopAll({ keepRows: true });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 42 })).toEqual({ ok: true });
    expect(tail(h.hosts[1].started[0].args)).toEqual(['--add-dir', OTHER_WORKTREE, '--add-dir', PROMPTS]);
  });

  it('passes an extra folder that is one of the worktrees, by realpath, only once on a relaunch', async () => {
    const linked = '/Volumes/work/wt_2';
    const h = harness({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, extra_folders: [WORKTREE, linked, NOTES] }) }),
      overrides: { realpath: vi.fn(async (path: string) => (path === OTHER_WORKTREE ? linked : path)) },
    });
    expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    const { args } = h.hosts[0].started[0];
    expect(args.slice(args.indexOf('--add-dir'))).toEqual(['--add-dir', OTHER_WORKTREE, '--add-dir', NOTES]);
  });

  it('keeps the agent restorable when an extra folder is missing, asks no restore of it, and tells the window which folder', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const missing = Object.assign(new Error(`ENOENT: realpath '${NOTES}'`), { code: 'ENOENT' });
    const h = harness({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, extra_folders: [NOTES] }) }),
      overrides: {
        folderExists: vi.fn(async (folder: string) => folder !== WORKTREE),
        realpath: vi.fn(async (path: string) => { if (path === NOTES) throw missing; return path; }),
      },
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 }))
      .toEqual({ ok: false, reason: 'extra_folder_unavailable', folder: NOTES });
    expect(h.order).toEqual(['relaunch', 'hostedTabExit']);
    expect(h.deps.restoreWorktrees).not.toHaveBeenCalled();
    expect(h.client.registerTokens).not.toHaveBeenCalled();
    expect(h.hosts).toEqual([]);
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, relaunching: true }, 42);
    expect(h.events).toEqual([{ type: 'extra_folder_unavailable', notice: { sessionId: SESSION, folder: NOTES } }]);
    expect(launcher.extraFoldersUnavailable()).toEqual([{ sessionId: SESSION, folder: NOTES }]);
    const printed = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(printed).toContainEqual(expect.objectContaining({ event: 'factory_relaunch_failed', relaunch_reason: 'extra_folder_unavailable' }));
    expect(JSON.stringify(printed)).not.toContain(NOTES);
    warn.mockRestore();
    launcher.dismissExtraFolderUnavailable(SESSION);
    expect(launcher.extraFoldersUnavailable()).toEqual([]);
  });

  it("keeps an extra folder's notice for its own store until the agent starts again or ends", async () => {
    let scope = 'one';
    let missing = true;
    const h = harness({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, extra_folders: [NOTES] }) }),
      overrides: {
        currentScope: () => scope,
        realpath: vi.fn(async (path: string) => { if (missing && path === NOTES) throw new Error('gone'); return path; }),
      },
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toMatchObject({ reason: 'extra_folder_unavailable' });
    scope = 'two';
    expect(launcher.extraFoldersUnavailable()).toEqual([]);
    launcher.dismissExtraFolderUnavailable(SESSION);
    scope = 'one';
    expect(launcher.extraFoldersUnavailable()).toEqual([{ sessionId: SESSION, folder: NOTES }]);
    missing = false;
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 42 })).toEqual({ ok: true });
    expect(launcher.extraFoldersUnavailable()).toEqual([]);
    const ended = harness({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, extra_folders: [NOTES] }) }),
      overrides: { realpath: vi.fn(async () => { throw new Error('gone'); }) },
    });
    const other = createFactoryLauncher(ended.deps);
    await other.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 });
    expect(other.extraFoldersUnavailable()).toHaveLength(1);
    expect(await other.end(SESSION, [])).toEqual({ ok: true });
    expect(other.extraFoldersUnavailable()).toEqual([]);
  });

  /* The restore pass runs with no window to answer, so a restore the
     Library folder check stopped leaves a notice that names both folders on
     the restore card, as a missing extra folder does. A Resume answers its
     own click and keeps none. */
  it('keeps a notice for a restore the Library folder check stopped until the agent starts again or ends', async () => {
    let library = ['/Users/me/notes'];
    const h = harness({
      preflight: CONFIG_IN_NOTES,
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, library_folders: library }) }),
    });
    const launcher = createFactoryLauncher(h.deps);
    const stopped = { ok: false, reason: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP };
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual(stopped);
    expect(h.events).toEqual([]);
    expect(launcher.extraFoldersUnavailable()).toEqual([]);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual(stopped);
    expect(h.events).toEqual([{ type: 'extra_folder_unavailable', notice: { sessionId: SESSION, overlap: NOTES_OVERLAP } }]);
    expect(launcher.extraFoldersUnavailable()).toEqual([{ sessionId: SESSION, overlap: NOTES_OVERLAP }]);
    library = [];
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(launcher.extraFoldersUnavailable()).toEqual([]);

    const ended = harness({
      preflight: CONFIG_IN_NOTES,
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, library_folders: ['/Users/me/notes'] }) }),
    });
    const other = createFactoryLauncher(ended.deps);
    expect(await other.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual(stopped);
    expect(other.extraFoldersUnavailable()).toHaveLength(1);
    expect(await other.end(SESSION, [])).toEqual({ ok: true });
    expect(other.extraFoldersUnavailable()).toEqual([]);
  });

  it("keeps the notice of an extra folder that a store switch cut, for that store, and tells no window of it", async () => {
    let scope = 'one';
    const h = harness({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, extra_folders: [NOTES] }) }),
      overrides: {
        currentScope: () => scope,
        realpath: vi.fn(async () => { scope = 'two'; throw new Error('gone'); }),
      },
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 }))
      .toEqual({ ok: false, reason: 'extra_folder_unavailable', folder: NOTES });
    expect(h.events).toEqual([]);
    scope = 'one';
    expect(launcher.extraFoldersUnavailable()).toEqual([{ sessionId: SESSION, folder: NOTES }]);
  });

  it("passes the sidecar's refusal of an extra folder on with the folder, and writes no receipt, since nothing was written", async () => {
    for (const folder of [NOTES, null]) {
      const h = harness({ relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', status: 409, folder } }) });
      const launcher = createFactoryLauncher(h.deps);
      expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 }))
        .toEqual({ ok: false, reason: 'extra_folder_unavailable', folder });
      expect(h.order).toEqual(['relaunch']);
      expect(h.events).toEqual(folder ? [{ type: 'extra_folder_unavailable', notice: { sessionId: SESSION, folder } }] : []);
      expect(launcher.extraFoldersUnavailable()).toEqual(folder ? [{ sessionId: SESSION, folder }] : []);
    }
  });

  it("passes the sidecar's refusal of a skill on with the skill, and writes no receipt, since nothing was written", async () => {
    for (const skill of [{ name: 'kickoff-ticket', layer: 'yours' } as const, null]) {
      const h = harness({ relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'skill_unavailable', status: 409, skill } }) });
      const launcher = createFactoryLauncher(h.deps);
      expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 }))
        .toEqual({ ok: false, reason: 'skill_unavailable', skill });
      expect(h.order).toEqual(['relaunch']);
      expect(h.events).toEqual([]);
    }
  });

  it("answers a Resume or a reopen that an extra folder stopped with the folder, and keeps no restore notice for it", async () => {
    for (const intent of ['resume', 'reopen'] as const) {
      const local = harness({
        relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, extra_folders: [NOTES] }) }),
        overrides: { realpath: vi.fn(async (path: string) => { if (path === NOTES) throw new Error('gone'); return path; }) },
      });
      const launcher = createFactoryLauncher(local.deps);
      expect(await launcher.relaunch(SESSION, { intent, announce: true, seq: 41 }))
        .toEqual({ ok: false, reason: 'extra_folder_unavailable', folder: NOTES });
      expect(local.events).toEqual([]);
      expect(launcher.extraFoldersUnavailable()).toEqual([]);
      const sidecar = harness({ relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', status: 409, folder: NOTES } }) });
      const refused = createFactoryLauncher(sidecar.deps);
      expect(await refused.relaunch(SESSION, { intent, announce: true, seq: 41 }))
        .toEqual({ ok: false, reason: 'extra_folder_unavailable', folder: NOTES });
      expect(sidecar.events).toEqual([]);
      expect(refused.extraFoldersUnavailable()).toEqual([]);
    }
  });

  it('checks the ports before the extra folders, and the extra folders before any token', async () => {
    const h = harness({
      relaunch: (id) => ({ ok: true, answer: relaunched({ session_id: id, flow_agent: 'build', ports: { path: 41022 }, extra_folders: [NOTES] }) }),
      overrides: { realpath: vi.fn(async () => { throw new Error('gone'); }) },
    });
    expect(await createFactoryLauncher(h.deps).relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 }))
      .toEqual({ ok: false, reason: 'port_name_reserved' });
    expect(h.deps.realpath).not.toHaveBeenCalled();
    expect(h.order).toEqual(['relaunch', 'hostedTabExit']);
  });

  it("refuses a folder it can't read without asking the restore route to put it back, and closes the new launch", async () => {
    const unreadable = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    const h = harness({ overrides: { folderExists: vi.fn(async (folder: string) => { if (folder === WORKTREE) throw unreadable; return true; }) } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'folder_unreadable' });
    expect(h.deps.restoreWorktrees).not.toHaveBeenCalled();
    expect(h.hosts).toEqual([]);
    expect(h.client.revokeTokens).toHaveBeenCalledExactlyOnceWith(SESSION, 42);
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null }, 42);
  });

  it.each([
    ['the restore route refuses, with its error', { ok: false, status: 409, error: 'holder_changed', git: null, detail: null } as WorktreesResult, 'restore_holder_changed'],
    ['the restore route finds no session', { ok: false, status: 404, error: 'session_not_found', git: null, detail: null } as WorktreesResult, 'restore_session_not_found'],
    ['the folder is still missing', PREPARED, 'worktree_failed'],
  ] as const)('launches nothing when %s, and closes the new launch while keeping the folder', async (_case, answer, reason) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness({ overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE) } });
    vi.mocked(h.deps.restoreWorktrees).mockResolvedValueOnce(answer);
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason });
    const printed = warn.mock.calls.map(([line]) => JSON.parse(String(line))).find((event) => event.event === 'factory_relaunch_failed');
    expect(printed).toMatchObject({ session_id: SESSION, intent: 'restore', relaunch_reason: reason });
    if (!answer.ok) expect(printed.status_code).toBe(answer.status);
    warn.mockRestore();
    expect(h.hosts).toEqual([]);
    expect(h.deps.rewriteFolder).not.toHaveBeenCalled();
    expect(h.client.revokeTokens).toHaveBeenCalledExactlyOnceWith(SESSION, 42);
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null }, 42);
    expect(h.deps.removeFolder).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  it('closes the new launch when a step after the answer fails, names it in the next relaunch, and End releases naming no launch', async () => {
    const h = harness();
    vi.mocked(h.deps.rewriteFolder).mockResolvedValueOnce({ ok: false, reason: 'unsafe_folder', detail: 'a link' });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'files_failed' });
    expect(h.hosts).toEqual([]);
    expect(h.client.revokeTokens).toHaveBeenCalledExactlyOnceWith(SESSION, 42);
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null }, 42);
    expect(h.deps.removeFolder).not.toHaveBeenCalled();
    h.client.relaunch.mockResolvedValueOnce({ ok: false, no: { kind: 'refused', code: 'not_restorable', status: 409 } });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: false, reason: 'not_restorable' });
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'resume' }), 42);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, undefined);
  });

  it('asks once more, naming the newest launch, when the sidecar refuses a Resume after a lost answer for naming an older one', async () => {
    const { h, launcher } = await exitedAlone();
    h.client.relaunch.mockResolvedValueOnce({ ok: false, no: { kind: 'unanswered', reason: 'server_error', status: 500 } });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: false, reason: 'relaunch_unanswered_server_error' });
    /* The launch the lost answer may have written stays open, untouched. */
    expect(h.client.restorableTabs).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).toHaveBeenCalledTimes(1);
    h.client.relaunch.mockClear();
    h.client.relaunch
      .mockResolvedValueOnce({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: 42 } })
      .mockResolvedValueOnce({ ok: true, answer: relaunched({ launch_seq: 43 }) });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(h.client.relaunch.mock.calls.map(([, body, seq]) => [(body as { intent: string }).intent, seq])).toEqual([['resume', 41], ['resume', 42]]);
    expect(launcher.agents()).toMatchObject([{ launchSeq: 43, running: true }]);
  });

  it('an explicit note confirmation cannot relaunch a newer generation', async () => {
    const { h, launcher } = await exitedAlone();
    h.client.relaunch.mockResolvedValueOnce({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: 42 } });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: false, seq: 41, confirmationCurrent: () => true }))
      .toEqual({ ok: false, reason: 'stale_launch' });
    expect(h.client.relaunch).toHaveBeenCalledOnce();
    expect(h.hosts).toHaveLength(1);
  });

  it('asks only once more when the second answer names a newer launch again', async () => {
    const { h, launcher } = await exitedAlone();
    h.client.relaunch
      .mockResolvedValueOnce({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: 42 } })
      .mockResolvedValueOnce({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: 43 } });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'stale_launch' });
    expect(h.client.relaunch.mock.calls.map(([, , seq]) => seq)).toEqual([41, 42]);
    expect(h.hosts).toHaveLength(1);
  });

  it('asks no more when the refusal names no newer launch', async () => {
    const { h, launcher } = await exitedAlone();
    h.client.relaunch.mockResolvedValueOnce({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: null } });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: false, reason: 'stale_launch' });
    h.client.relaunch.mockResolvedValueOnce({ ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: 41 } });
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: false, reason: 'stale_launch' });
    expect(h.client.relaunch).toHaveBeenCalledTimes(2);
  });

  it('asks no more while a live tab of this run holds the session, whose launch the newer seq may be', async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    h.client.relaunch.mockImplementationOnce(async () => {
      expect((await launcher.launch('ask_1')).ok).toBe(true);
      return { ok: false, no: { kind: 'stale_launch', status: 412, newestSeq: 41 } };
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 40 })).toEqual({ ok: false, reason: 'stale_launch' });
    expect(h.client.relaunch).toHaveBeenCalledOnce();
    expect(h.hosts).toHaveLength(1);
    expect(launcher.agents()).toMatchObject([{ sessionId: SESSION, launchSeq: 41, running: true }]);
  });

  it('posts no receipt for a restore whose answer was lost, and leaves the launch for the next pass', async () => {
    const h = harness();
    h.client.relaunch.mockResolvedValueOnce({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } });
    /* The sidecar did write the launch, and lists it. */
    h.client.restorableTabs.mockResolvedValue({ ok: true, tabs: [{
      session_id: SESSION, launch_seq: 42, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
      work_item_title: 'Start', project_label: null, state: 'working', tab_open: true, pid: null, harness_session_id: HARNESS_ID,
    }] });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'relaunch_unanswered_timeout' });
    expect(h.client.hostedTabExit).not.toHaveBeenCalled();
    expect(h.client.restorableTabs).not.toHaveBeenCalled();
    expect(h.client.revokeTokens).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(launcher.holdsSession(SESSION)).toBe(false);
    /* The next pass lists the launch the lost answer wrote, and relaunches it. */
    h.client.relaunch.mockResolvedValueOnce({ ok: true, answer: relaunched({ launch_seq: 43 }) });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 42 })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'restore' }), 42);
  });

  it('waits for a claude whose host died to finish its hang-up wait before a Resume starts another', async () => {
    const h = harness({
      host: () => new FakeHost(undefined, IGNORES_HANG_UP),
      overrides: { claudeExitWaitMs: 50, killProcessGroup: vi.fn(() => { h.order.push('killProcessGroup'); }) },
    });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    h.hosts[0].gone();
    await vi.waitFor(() => expect(launcher.agents()[0]).toMatchObject({ running: false, resumable: true }));
    h.order.length = 0;
    expect(launcher.holdsSession(SESSION)).toBe(false);
    expect(await launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(h.order.indexOf('killProcessGroup')).toBeGreaterThanOrEqual(0);
    expect(h.order.indexOf('killProcessGroup')).toBeLessThan(h.order.indexOf('relaunch'));
    expect(h.order.indexOf('relaunch')).toBeLessThan(h.order.indexOf('fork'));
  });

  it("closes a relaunch an account change cut with a quitting receipt, which reaches that account's sidecar once it is back", async () => {
    let scope: string | null = 'account:org';
    const h = harness({ overrides: { currentScope: () => scope } });
    h.client.relaunch.mockImplementationOnce(async (sessionId: string) => {
      scope = null;
      return { ok: true, answer: relaunched({ session_id: sessionId }) };
    });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'spawn_failed' });
    expect(h.client.hostedTabExit).not.toHaveBeenCalled();
    scope = 'account:org';
    await launcher.reregisterTokens();
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, relaunching: true }, 42);
  });

  it('stops a claude that never reports its pid, and closes the new launch', async () => {
    const h = harness({ host: () => new FakeHost(() => {}) });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'spawn_failed' });
    expect(h.hosts[0].stops).toBe(1);
    expect(h.client.putHostedTab).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null }, 42);
    expect(launcher.holdsSession(SESSION)).toBe(false);
  });

  it('answers that claude exited when it exits as it starts, and keeps the worktrees for another Resume', async () => {
    const h = harness({ host: () => new FakeHost((self) => {
      self.post({ type: 'started', pid: 4242 });
      self.post({ type: 'exit', exitCode: 1 });
    }) });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'exited' });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 1, pid: 4242 }, 42));
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ pid: 4242 }), 42);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 42, running: false, exitCode: 1, resumable: true });
    expect(await launcher.agentStatus(SESSION, 42)).toEqual({ hosted: launcher.agents()[0], starting: false, restarted: false, hasOutput: false });
  });

  it('waits for a published End and its local cleanup before another window reopens the session', async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    let endReply!: (result: EndSessionResult) => void;
    let published!: () => void;
    const endPublished = new Promise<void>(resolve => { published = resolve; });
    h.client.endSession.mockImplementationOnce(() => new Promise(resolve => {
      endReply = resolve;
      published();
    }));

    const ending = launcher.end(SESSION, null);
    await endPublished;
    const reopening = launcher.relaunch(SESSION, { intent: 'reopen', announce: true, seq: 41 });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(h.client.relaunch).not.toHaveBeenCalled();

    endReply({ ok: true });
    expect(await ending).toEqual({ ok: true });
    expect(await reopening).toEqual({ ok: true });
    expect(h.deps.releaseWorktrees).toHaveBeenCalledBefore(h.client.relaunch);
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 42, running: true });
  });

  it("sends the session's queued release first, and refuses while it stays queued", async () => {
    const records: LaunchRecovery[] = [{ scope: 'account:org', sessionId: SESSION, operation: { kind: 'release', seq: 41 } }];
    const recovery = { load: () => records, save: vi.fn() };
    const h = harness({ overrides: { recovery } });
    vi.mocked(h.deps.releaseWorktrees).mockResolvedValueOnce({ skipped: null, removed: [], error: 'timed_out' });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.relaunch(SESSION, { intent: 'reopen', announce: true, seq: 41 })).toEqual({ ok: false, reason: 'cleanup_pending' });
    expect(h.client.relaunch).not.toHaveBeenCalled();
    expect(await launcher.relaunch(SESSION, { intent: 'reopen', announce: true, seq: 41 })).toEqual({ ok: true });
    expect(vi.mocked(h.deps.releaseWorktrees).mock.calls).toEqual([[SESSION, 41], [SESSION, 41]]);
    expect(h.order.slice(0, 2)).toEqual(['releaseWorktrees', 'relaunch']);
  });

  it('stops a Resume the user ends before claude starts, and releases the worktrees against the new launch', async () => {
    const { h, launcher } = await exitedAlone();
    let answer!: (result: RelaunchResult) => void;
    h.client.relaunch.mockImplementationOnce(() => new Promise<RelaunchResult>((resolve) => { answer = resolve; }));
    const relaunching = launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 });
    await vi.waitFor(() => expect(h.client.relaunch).toHaveBeenCalled());
    expect(launcher.holdsSession(SESSION)).toBe(true);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    answer({ ok: true, answer: relaunched() });
    expect(await relaunching).toEqual({ ok: false, reason: 'ended' });
    expect(h.hosts).toHaveLength(1);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 42);
    expect(h.client.hostedTabExit).toHaveBeenCalledTimes(1);
  });

  it('takes the Resume from the tab a Resume came from when the user ends it in flight, and tells the page at once', async () => {
    const { h, launcher } = await exitedAlone();
    let answer!: (result: RelaunchResult) => void;
    h.client.relaunch.mockImplementationOnce(() => new Promise<RelaunchResult>((resolve) => { answer = resolve; }));
    const relaunching = launcher.relaunch(SESSION, { intent: 'resume', announce: true, seq: 41 });
    await vi.waitFor(() => expect(h.client.relaunch).toHaveBeenCalled());
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(launcher.agents()[0]).toMatchObject({ launchSeq: 41, running: false, resumable: false });
    expect(h.events).toEqual([expect.objectContaining({ type: 'exit', sessionId: SESSION, resumable: false })]);
    answer({ ok: true, answer: relaunched() });
    expect(await relaunching).toEqual({ ok: false, reason: 'ended' });
  });

  it('releases without a seq when the user ends a relaunch the sidecar has not answered', async () => {
    const h = harness();
    let answer!: (result: RelaunchResult) => void;
    h.client.relaunch.mockImplementationOnce(() => new Promise<RelaunchResult>((resolve) => { answer = resolve; }));
    const launcher = createFactoryLauncher(h.deps);
    const relaunching = launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 });
    await vi.waitFor(() => expect(h.client.relaunch).toHaveBeenCalled());
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    answer({ ok: false, no: { kind: 'refused', code: 'not_restorable', status: 409 } });
    expect(await relaunching).toEqual({ ok: false, reason: 'ended' });
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, undefined);
  });

  it("answers ended for an extra folder's refusal of a relaunch the user ended meanwhile, and keeps no notice", async () => {
    const h = harness();
    let answer!: (result: RelaunchResult) => void;
    h.client.relaunch.mockImplementationOnce(() => new Promise<RelaunchResult>((resolve) => { answer = resolve; }));
    const launcher = createFactoryLauncher(h.deps);
    const relaunching = launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 });
    await vi.waitFor(() => expect(h.client.relaunch).toHaveBeenCalled());
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    answer({ ok: false, no: { kind: 'refused', code: 'extra_folder_unavailable', status: 409, folder: NOTES } });
    expect(await relaunching).toEqual({ ok: false, reason: 'ended' });
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, undefined);
    expect(h.events).toEqual([]);
    expect(launcher.extraFoldersUnavailable()).toEqual([]);
  });

  it('lets a quit wait for a relaunch under way, whose receipt then keeps the agent for the next start', async () => {
    const h = harness();
    let answer!: (result: RelaunchResult) => void;
    h.client.relaunch.mockImplementationOnce(() => new Promise<RelaunchResult>((resolve) => { answer = resolve; }));
    const launcher = createFactoryLauncher(h.deps);
    const relaunching = launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 });
    await vi.waitFor(() => expect(h.client.relaunch).toHaveBeenCalled());
    h.quitting = true;
    let stopped = false;
    const stopAll = launcher.stopAll().then(() => { stopped = true; });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stopped).toBe(false);
    expect((await launcher.agentStatus(SESSION)).starting).toBe(false);
    answer({ ok: true, answer: relaunched() });
    await stopAll;
    expect(await relaunching).toEqual({ ok: false, reason: 'spawn_failed' });
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null }, 42);
    expect(h.hosts).toEqual([]);
  });
});

/* The send queue (send-queue.ts) keeps a resumable agent's items and
   drains the others, and the Chat's unsent text stays while the agent comes
   back. */
describe("the send queue's agentEnded hook", () => {
  async function hooked() {
    const agentEnded = vi.fn();
    const h = harness({ overrides: { agentEnded } });
    const launcher = createFactoryLauncher(h.deps);
    if (!(await launcher.launch('ask_1')).ok) throw new Error('launch failed');
    return { h, launcher, host: h.hosts[0], agentEnded };
  }

  it('says the agent comes back after an exit Cowork did not ask for, which offers Resume', async () => {
    const { h, launcher, host, agentEnded } = await hooked();
    expect(launcher.endedForGood(SESSION)).toBe(false);
    host.post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, true);
    expect(launcher.endedForGood(SESSION)).toBe(false);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(agentEnded).toHaveBeenLastCalledWith(SESSION, false);
    expect(launcher.endedForGood(SESSION)).toBe(true);
  });

  it('says a clean exit 0 ends the agent for good', async () => {
    const { h, launcher, host, agentEnded } = await hooked();
    host.post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, false);
    expect(launcher.endedForGood(SESSION)).toBe(true);
    expect(launcher.endedForGood('7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e')).toBe(false);
  });

  it('says End agent ends it for good once the sidecar recorded that, and never that it comes back at the exit that follows', async () => {
    const { h, launcher, agentEnded } = await hooked();
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(agentEnded).toHaveBeenCalledWith(SESSION, false);
    expect(agentEnded).not.toHaveBeenCalledWith(SESSION, true);
    expect(launcher.endedForGood(SESSION)).toBe(true);
  });

  it('says nothing when the sidecar does not record End agent', async () => {
    const { h, launcher, agentEnded } = await hooked();
    h.client.endSession.mockResolvedValue({ ok: false, reason: 'failed', status: 422 });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: false, reason: 'failed' });
    expect(agentEnded).not.toHaveBeenCalled();
  });

  /* A quit's restore brings the agent back at the next start. */
  it('says nothing for a quit or for a stop that keeps the rows', async () => {
    const quit = await hooked();
    quit.h.quitting = true;
    await quit.launcher.stopAll();
    expect(quit.agentEnded).not.toHaveBeenCalled();
    expect(quit.launcher.endedForGood(SESSION)).toBe(false);
    const kept = await hooked();
    await kept.launcher.stopAll({ keepRows: true });
    expect(kept.agentEnded).not.toHaveBeenCalled();
  });
});

/* The send queue as launch-wiring.ts wires it to the launcher: its terminals
   and its agentEnded hook. Its sidecar answers each release `to_type` until
   the exit reached the sidecar, and `tab_gone` after, as the sidecar does
   once the exit closed the hosted tab. */
describe('the send queue over the launcher', () => {
  async function wired() {
    let queue: SendQueue | null = null;
    const h = harness({ overrides: { agentEnded: (sessionId, resumable) => { void queue?.agentEnded(sessionId, resumable); } } });
    const launcher = createFactoryLauncher(h.deps);
    if (!(await launcher.launch('ask_1')).ok) throw new Error('launch failed');
    const target = { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'gen-1' };
    const released: string[] = [];
    const typed: string[] = [];
    let timers: Array<() => void> = [];
    const sidecar: SendQueueSidecar = {
      release: async (sendId) => {
        released.push(sendId);
        const gone = h.client.hostedTabExit.mock.calls.length > 0;
        return { kind: 'answered', target, value: {
          send_id: sendId, session_id: SESSION, agent_name: 'build-7', harness: 'claude_code', delivered: gone ? 'held' : 'to_type',
          reason: gone ? 'tab_gone' : null, writer_state: gone ? null : 'idle', parts: gone ? [] : [{ kind: 'typed', text: 'Notes' }],
          inline: true, asked_since_prompt: false, recent_prompts: [],
        } };
      },
      deliver: async () => ({ kind: 'answered', target, value: 'returned' }),
      editNotes: async () => ({ kind: 'answered', target, value: 'queued' }),
      writeRecord: async () => ({ kind: 'unavailable' }),
      takeRecord: async () => ({ kind: 'unavailable' }),
      resolveRecord: async () => ({ kind: 'unavailable' }),
      recordWords: async () => ({ kind: 'unavailable' }),
      queuedSends: async () => ({ kind: 'unavailable' }),
    };
    queue = createSendQueue({
      sidecar,
      storeSidecar: () => sidecar,
      typing: {
        screen: async () => ({ turn: null, dialog: false, clear: true, boxText: false, toolWaits: false, blocker: null, unread: null }),
        typeTray: async ({ answer }) => {
          typed.push(answer.send_id);
          return { kind: 'typed', sendId: answer.send_id, agentName: answer.agent_name, state: 'typed' };
        },
        typeText: async () => ({ kind: 'not_typed' }),
      },
      terminal: (sessionId) => launcher.typingTerminal(sessionId),
      typesFixedLine: (sessionId, text) => launcher.typesFixedLine(sessionId, text),
      comesBack: (sessionId) => launcher.comesBack(sessionId),
      trustStep: (sessionId) => launcher.runsTrustStep(sessionId),
      readAgent: async () => null,
      clock: {
        now: () => 0,
        wall: () => new Date('2026-12-09T15:00:00Z'),
        after: (_ms, run) => {
          timers.push(run);
          return () => { timers = timers.filter((pending) => pending !== run); };
        },
      },
      scope: () => 'account:org',
      newRecordId: () => `rec_${'1'.padStart(32, '0')}`,
      newAttemptId: () => `ra_${'1'.padStart(32, '0')}`,
      push: () => {},
    });
    const join = (sendId: string) => queue!.join({
      sendId, sessionId: SESSION, agentName: 'build-7', pageId: 'pg_1', noteCount: 1, reason: 'no_input_state',
    }, queue!.fence());
    /* Runs the queue's next release check and lets it finish. */
    async function poll(): Promise<void> {
      const due = timers;
      timers = [];
      for (const run of due) run();
      for (let i = 0; i < 20; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
    }
    return { h, launcher, queue, host: h.hosts[0], released, typed, join, poll };
  }

  it('types the head item at the next poll for a Cowork tab the user closed while its claude runs', async () => {
    const { launcher, typed, join, poll } = await wired();
    await launcher.setVisible(SESSION, false);
    join('ts_1');
    await poll();
    expect(typed).toEqual(['ts_1']);
    expect(launcher.typingTerminal(SESSION)?.running()).toBe(true);
  });

  it("checks nothing after claude's resumable exit, and keeps every item held as stopped", async () => {
    const { h, queue, host, released, join, poll } = await wired();
    join('ts_1');
    join('ts_2');
    host.post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    await vi.waitFor(() => expect(queue.waiting(SESSION)).toEqual({ reason: 'stopped' }));
    for (let i = 0; i < 3; i += 1) await poll();
    expect(released).toEqual([]);
    expect(queue.snapshot().queues[0].items.map((item) => [item.id, item.reason])).toEqual([['ts_1', 'stopped'], ['ts_2', 'stopped']]);
  });
});

describe('a stop that keeps the rows', () => {
  it('stops every agent as a quit does while Cowork keeps running: quitting receipts, worktrees kept, writes saved', async () => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const h = harness({ overrides: { recovery } });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    h.client.hostedTabExit.mockResolvedValue({ ok: false, status: null });
    await launcher.stopAll({ keepRows: true });
    expect(h.hosts[0].stops).toBe(1);
    expect(h.hosts[0].hangUps).toBe(0);
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: true, exit_code: null, pid: 4242, hung_up_at: HUNG_UP_AT }, 41);
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.events.at(-1)).toEqual({ type: 'exit', sessionId: SESSION, exitCode: null, resumable: false });
    /* The saved receipt keeps the hang-up's time for the next start to send. */
    expect(records).toEqual([{ scope: 'account:org', sessionId: SESSION, operation: {
      kind: 'row', seq: 41, spawn: null, visible: null, exit: { quitting: true, exit_code: null, pid: 4242, hung_up_at: HUNG_UP_AT },
    } }]);
    expect(h.quitting).toBe(false);
    expect((await launcher.launch('ask_2')).ok).toBe(true);
  });

  /* A host that reports claude's pid only when the test says so. */
  function startsOnCue(): { host: () => FakeHost } {
    return { host: () => new FakeHost(() => {}) };
  }

  it('stops a restore whose claude reports its pid during the stop as a quit does: a quitting receipt, worktrees kept', async () => {
    const h = harness({ ...startsOnCue(), overrides: { startTimeoutMs: 1000 } });
    const launcher = createFactoryLauncher(h.deps);
    const relaunching = launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 });
    await vi.waitFor(() => expect(h.hosts).toHaveLength(1));
    const stopping = launcher.stopAll({ keepRows: true });
    h.hosts[0].post({ type: 'started', pid: 4242 });
    await stopping;
    await relaunching;
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, pid: 4242, hung_up_at: HUNG_UP_AT }, 42);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.hosts[0].stops).toBe(1);
  });

  it('stops a first launch whose claude reports its pid during the stop as a quit does: a quitting receipt, worktrees kept', async () => {
    const h = harness({ ...startsOnCue(), overrides: { startTimeoutMs: 1000 } });
    const launcher = createFactoryLauncher(h.deps);
    const launching = launcher.launch('ask_1');
    await vi.waitFor(() => expect(h.hosts).toHaveLength(1));
    const stopping = launcher.stopAll({ keepRows: true });
    h.hosts[0].post({ type: 'started', pid: 4242 });
    await stopping;
    await launching;
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, pid: 4242, hung_up_at: HUNG_UP_AT }, 41);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('ends an agent the user ended during the stop for good: End wins, so its row is not kept and its worktrees go', async () => {
    const h = harness({ ...startsOnCue(), overrides: { startTimeoutMs: 1000 } });
    const launcher = createFactoryLauncher(h.deps);
    const relaunching = launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 });
    await vi.waitFor(() => expect(h.hosts).toHaveLength(1));
    const stopping = launcher.stopAll({ keepRows: true });
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    h.hosts[0].post({ type: 'started', pid: 4242 });
    await stopping;
    expect(await relaunching).toEqual({ ok: false, reason: 'ended' });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null, pid: 4242 }, 42);
    await vi.waitFor(() => expect(h.deps.releaseWorktrees).toHaveBeenCalled());
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 42);
  });

  it('counts each stop that begins, so a restore pass can tell one landed', async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    expect(launcher.stopCount()).toBe(0);
    const stopping = launcher.stopAll({ keepRows: true });
    expect(launcher.stopCount()).toBe(1);
    await stopping;
    await launcher.stopAll();
    expect(launcher.stopCount()).toBe(2);
  });
});

describe('End agent on a launch that has no confirmed tab yet', () => {
  const ENDED = { ok: false, refusal: { code: 'go_refused', go: 'go_cancelled' } };
  const LAUNCH_ENDED = { ok: false, status: 404, launchEnded: true } as const;

  it.each([
    ['a yes', (sessionId: string): GoCheckResult => ({ ok: true, answer: yes(sessionId), target: TARGET }), ENDED],
    ['no answer', (): GoCheckResult => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }), { ok: false, refusal: { code: 'go_unanswered' } }],
  ] as const)('starts nothing and reports no failure when the end lands while the go check waits for %s', async (_case, answer, refusal) => {
    const h = harness();
    let finishCheck!: () => void;
    h.client.goCheck.mockImplementationOnce(async ({ session_id }: { session_id: string }) => {
      await new Promise<void>((resolve) => { finishCheck = resolve; });
      return answer(session_id);
    });
    const launcher = createFactoryLauncher(h.deps);
    const launch = launcher.launch('ask_1');
    await vi.waitFor(() => expect(h.client.goCheck).toHaveBeenCalled());
    expect((await launcher.agentStatus(SESSION)).starting).toBe(true);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect((await launcher.agentStatus(SESSION)).starting).toBe(false);
    finishCheck();
    expect(await launch).toEqual(refusal);
    expect(h.statusChanges).toEqual([SESSION, SESSION]);
    expect(h.hosts).toHaveLength(0);
    expect(h.client.registerTokens).not.toHaveBeenCalled();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  it('stops a launch still preparing its worktrees, releases what it made, and reports no failure', async () => {
    const h = harness();
    let finishPrepare!: () => void;
    vi.mocked(h.deps.prepareWorktrees).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finishPrepare = resolve; });
      return PREPARED;
    });
    const launcher = createFactoryLauncher(h.deps);
    const launch = launcher.launch('ask_1');
    await vi.waitFor(() => expect(h.deps.prepareWorktrees).toHaveBeenCalled());
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(vi.mocked(h.deps.prepareWorktrees).mock.calls[0][0].signal?.aborted).toBe(true);
    // The launch releases once its prepare settles, so nothing races the sidecar's setup.
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    finishPrepare();
    expect(await launch).toEqual(ENDED);
    expect(h.hosts).toHaveLength(0);
    expect(h.deps.writeFolder).not.toHaveBeenCalled();
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  it('drops a held setup, and Start anyway afterwards starts nothing', async () => {
    const failedSetup = { ...PREPARED, answer: { ...PREPARED.answer, setup: { ok: false, timedOut: false, output: 'npm ci failed' } } };
    const h = harness({ prepared: failedSetup });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toMatchObject({ ok: false, refusal: { code: 'setup_failed' } });
    expect(await launcher.end(SESSION, null)).toEqual({ ok: true });
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(await launcher.heldSetup('ask_1')).toBeNull();
    expect(await launcher.launch('ask_1', 'start_anyway')).toEqual({ ok: false, refusal: { code: 'go_refused', go: 'go_not_found' } });
    expect(h.hosts).toHaveLength(0);
    expect(h.deps.prepareWorktrees).toHaveBeenCalledTimes(1);
  });

  it('leaves the approval available when it cannot save the recovery record', async () => {
    const first = harness({ overrides: { recovery: { load: () => [], save: () => false } } });
    const result = await createFactoryLauncher(first.deps).launch('ask_1', undefined, { expectedOpenedSeq: 42 });
    expect(result).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(first.client.goCheck).not.toHaveBeenCalled();
  });

  it('recovers a hosted hand-off interrupted during setup from its exact saved opening', async () => {
    let saved: LaunchRecovery[] = [];
    const recovery = { load: () => saved, save: (entries: LaunchRecovery[]) => { saved = structuredClone(entries); } };
    const first = harness({ overrides: { recovery } });
    vi.mocked(first.deps.prepareWorktrees).mockResolvedValue({
      ...PREPARED, answer: { ...PREPARED.answer, setup: { ok: false, timedOut: false, output: 'setup failed' } },
    });
    const launcher = createFactoryLauncher(first.deps);
    expect(await launcher.launch('ask_1', undefined, { expectedOpenedSeq: 42 })).toMatchObject({ refusal: { code: 'setup_failed' } });
    await launcher.reregisterTokens();
    expect(first.client.launchFailed).not.toHaveBeenCalled();
    expect(saved).toContainEqual({ scope: 'account:org', sessionId: SESSION, operation: {
      kind: 'unconfirmed', askId: 'ask_1', openedSeq: 42, seq: 41,
    } });
    const restarted = harness({ overrides: { recovery } });
    await createFactoryLauncher(restarted.deps).reregisterTokens();
    expect(restarted.client.launchFailed).toHaveBeenCalledExactlyOnceWith(SESSION, 'go_check_unanswered', 'ask_1', 42);
    expect(restarted.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
    expect(saved).toEqual([]);
  });

  it('retires only the confirmed predecessor when the replacement spawn acknowledgement is retried', async () => {
    const agentEnded = vi.fn();
    const h = harness({ overrides: { agentEnded } });
    h.client.putHostedTab.mockResolvedValueOnce({ ok: false, status: 503, launchEnded: false });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toMatchObject({ ok: false, refusal: { code: 'row_pending' } });
    expect(agentEnded).not.toHaveBeenCalled();
    h.client.putHostedTab.mockResolvedValue({ ok: true, replacedSession: 'old-coordinator' });
    await launcher.reregisterTokens();
    expect(agentEnded).toHaveBeenCalledExactlyOnceWith('old-coordinator', false);
    expect(h.client.endSession).not.toHaveBeenCalled();
    expect(launcher.agents().map(agent => agent.sessionId)).toContain(SESSION);
  });

  it.each([true, false])('reports the pending PTY exit before deciding whether its predecessor was replaced (committed=%s)', async committed => {
    const agentEnded = vi.fn();
    const h = harness({ overrides: { agentEnded } });
    h.client.putHostedTab.mockResolvedValueOnce({ ok: false, status: 503, launchEnded: false });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toMatchObject({ ok: false, refusal: { code: 'row_pending' } });
    h.client.putHostedTab.mockResolvedValue(committed ? { ok: true, replacedSession: 'incumbent' } : LAUNCH_ENDED);
    h.hosts[0].post({ type: 'exit', exitCode: 7 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.client.putHostedTab).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({
      knownExit: { pid: 4242, quitting: false, exit_code: 7 },
    }), 41);
    expect(agentEnded.mock.calls.filter(([id]) => id === 'incumbent')).toHaveLength(committed ? 1 : 0);
  });

  it('refreshes the retained output without opening a page when End beats a successful row reply', async () => {
    const h = harness();
    let acknowledge!: () => void;
    h.client.putHostedTab.mockReturnValueOnce(new Promise((resolve) => { acknowledge = () => resolve({ ok: true }); }));
    const launcher = createFactoryLauncher(h.deps);
    const launch = launcher.launch('ask_1');
    await vi.waitFor(() => expect(h.client.putHostedTab).toHaveBeenCalled());
    h.hosts[0].post({ type: 'data', data: 'saved in memory' });
    const end = launcher.end(SESSION, []);
    await vi.waitFor(() => expect(h.hosts[0].hangUps).toBe(1));
    expect(h.statusChanges).toEqual([SESSION, SESSION]);
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ hosted: null, starting: false, restarted: false });
    acknowledge();
    expect(await end).toEqual({ ok: true });
    expect(await launch).toEqual(ENDED);
    expect(h.statusChanges).toEqual([SESSION, SESSION, SESSION]);
    expect(h.events).toEqual([]);
    expect(await launcher.agentStatus(SESSION, 41)).toMatchObject({ starting: false, hosted: { launchSeq: 41, running: false } });
    expect(launcher.page(SESSION, 0)).toMatchObject({ status: 'exited', items: [{ data: 'saved in memory' }] });
  });

  it('stops a spawned claude whose tab the sidecar has not confirmed, and a later Start on its ask starts nothing', async () => {
    const h = harness();
    h.client.putHostedTab.mockResolvedValueOnce({ ok: false, status: 503, launchEnded: false });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toEqual({ ok: false, refusal: { code: 'row_pending', sessionId: SESSION } });
    h.client.putHostedTab.mockResolvedValue(LAUNCH_ENDED);
    expect((await launcher.agentStatus(SESSION)).starting).toBe(true);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect((await launcher.agentStatus(SESSION)).starting).toBe(false);
    expect(h.statusChanges).toEqual([SESSION, SESSION]);
    expect(h.hosts[0].hangUps).toBe(1);
    expect(h.hosts[0].stops).toBe(1);
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null, pid: 4242 }, 41);
    expect(h.events).toEqual([]);
    expect(launcher.agents()).toEqual([]);
    expect(await launcher.launch('ask_1')).toEqual(ENDED);
    expect(h.hosts).toHaveLength(1);
    expect(h.client.goCheck).toHaveBeenCalledTimes(1);
    expect(h.client.putHostedTab).toHaveBeenCalledTimes(2);
    expect(h.client.hostedTabExit).toHaveBeenCalledOnce();
  });

  it('stops a claude that reports its pid after the end, past the launch’s last check', async () => {
    let reportPid!: () => void;
    const h = harness({
      host: () => new FakeHost((host) => { reportPid = () => host.post({ type: 'started', pid: 4242 }); }),
      overrides: { startTimeoutMs: 60_000 },
    });
    h.client.putHostedTab.mockResolvedValue(LAUNCH_ENDED);
    const launcher = createFactoryLauncher(h.deps);
    const launch = launcher.launch('ask_1');
    await vi.waitFor(() => expect(h.hosts[0]?.started).toHaveLength(1));
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    reportPid();
    expect(await launch).toEqual(ENDED);
    expect(h.hosts[0].hangUps).toBe(1);
    expect(h.hosts[0].stops).toBe(1);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null, pid: 4242 }, 41);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
  });

  it("stops the process, sends its exit receipt and releases its worktrees when the sidecar answers the tab's row with launch_ended", async () => {
    const h = harness();
    h.client.putHostedTab.mockResolvedValueOnce(LAUNCH_ENDED);
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toEqual(ENDED);
    expect(h.statusChanges).toEqual([SESSION, SESSION]);
    expect((await launcher.agentStatus(SESSION)).starting).toBe(false);
    expect(h.client.endSession).not.toHaveBeenCalled();
    expect(h.hosts[0].hangUps).toBe(1);
    expect(h.hosts[0].stops).toBe(1);
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
    expect(h.client.putHostedTab).toHaveBeenCalledTimes(1);
    expect(h.client.setVisible).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null, pid: 4242 }, 41);
    expect(h.client.putHostedTab.mock.invocationCallOrder[0]).toBeLessThan(h.client.hostedTabExit.mock.invocationCallOrder[0]);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
    expect(launcher.agents()).toEqual([]);
  });

  it('sends only the exit receipt again when it fails after launch_ended, and a quit saves that receipt alone', async () => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const h = harness({ overrides: { recovery } });
    h.client.putHostedTab.mockResolvedValueOnce(LAUNCH_ENDED);
    h.client.hostedTabExit.mockResolvedValue({ ok: false, status: 503 });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toEqual(ENDED);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 41);
    h.quitting = true;
    await launcher.stopAll();
    expect(h.client.putHostedTab).toHaveBeenCalledOnce();
    expect(h.client.hostedTabExit).toHaveBeenCalledTimes(2);
    expect(h.client.setVisible).not.toHaveBeenCalled();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(records).toEqual([{ scope: 'account:org', sessionId: SESSION, operation: {
      kind: 'row', seq: 41, spawn: null, visible: null, exit: { quitting: false, exit_code: null, pid: 4242 },
    } }]);

    const restarted = harness({ overrides: { recovery } });
    await createFactoryLauncher(restarted.deps).reregisterTokens();
    expect(restarted.client.putHostedTab).not.toHaveBeenCalled();
    expect(restarted.client.setVisible).not.toHaveBeenCalled();
    expect(restarted.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: null, pid: 4242 }, 41);
    expect(records).toEqual([]);
  });

  it('sends a quit’s exit receipt, drops its pending tab row and releases its worktrees once the sidecar answers launch_ended', async () => {
    let records: LaunchRecovery[] = [{ scope: 'account:org', sessionId: SESSION, operation: {
      kind: 'row', visible: false, exit: { quitting: true, exit_code: null, pid: 4242 },
      spawn: { harness_session_id: '3b2f6a9e-1c44-4d5e-9e8a-000000000002', pid: 4242, cwd: WORKTREE, worktree: 'wt_1',
        extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'flags' },
    } }];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const h = harness({ overrides: { recovery } });
    h.client.putHostedTab.mockResolvedValueOnce(LAUNCH_ENDED);
    await createFactoryLauncher(h.deps).reregisterTokens();
    expect(h.client.putHostedTab).toHaveBeenCalledOnce();
    expect(h.client.setVisible).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, pid: 4242 }, undefined);
    // The quit kept the worktrees for a restore, which the ended launch rules out.
    expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, undefined);
    expect(records).toEqual([]);
  });

  it('releases the worktrees of a launch the sidecar ended once the quit stopped its tab, and the quit saves the release', async () => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const h = harness({ overrides: { recovery } });
    h.client.putHostedTab.mockResolvedValueOnce({ ok: false, status: 503, launchEnded: false });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toEqual({ ok: false, refusal: { code: 'row_pending', sessionId: SESSION } });
    h.quitting = true;
    vi.mocked(h.deps.releaseWorktrees).mockResolvedValue({ skipped: 'quitting', removed: [], error: null });
    h.client.putHostedTab.mockResolvedValue(LAUNCH_ENDED);
    await launcher.stopAll();
    expect(h.hosts[0].stops).toBe(1);
    expect(h.client.putHostedTab).toHaveBeenCalledTimes(2);
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, pid: 4242, hung_up_at: HUNG_UP_AT }, 41);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(records).toEqual([{ scope: 'account:org', sessionId: SESSION, operation: { kind: 'release', seq: 41 } }]);
  });

  it('drops a launch failure still queued when the user ends the agent, since the end closed the launch', async () => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }), overrides: { recovery } });
    h.client.launchFailed.mockResolvedValueOnce({ ok: false, status: null });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(h.client.launchFailed).toHaveBeenCalledOnce();
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    // The sidecar answers a failure for an ended launch with 404.
    h.client.launchFailed.mockResolvedValue({ ok: false, status: 404 });
    await launcher.reregisterTokens();
    expect(h.client.launchFailed).toHaveBeenCalledOnce();
    h.quitting = true;
    await launcher.stopAll();
    expect(h.client.launchFailed).toHaveBeenCalledOnce();
    expect(records).toEqual([]);
  });

  it('drops a launch failure a quit saved once the user ends the agent', async () => {
    let records: LaunchRecovery[] = [
      { scope: 'account:org', sessionId: SESSION, operation: { kind: 'failure', reason: 'go_check_unanswered', askId: 'ask_1' } },
    ];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const h = harness({ overrides: { recovery } });
    h.client.launchFailed.mockResolvedValue({ ok: false, status: 404 });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(records).toEqual([]);
    await launcher.reregisterTokens();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });
});

describe('hosted launch reconciliation', () => {
  const failedSetup = {
    ...PREPARED,
    answer: { ...PREPARED.answer, setup: { ok: false, timedOut: true, output: 'setup timed out' } },
  } as const;

  it.each(['start_anyway', 'retry'] as const)('only resumes a failed setup after an explicit %s for that same store and ask', async (action) => {
    let scope = 'one';
    const h = harness({ prepared: failedSetup, overrides: { currentScope: () => scope } });
    const launcher = createFactoryLauncher(h.deps);
    const stopped = { ok: false, refusal: { code: 'setup_failed', timedOut: true, output: 'setup timed out' } };
    const binding = { expectedOpenedSeq: 15 };
    expect(await launcher.heldSetup('ask_1')).toBeNull();
    const launch = launcher.launch('ask_1', undefined, binding);
    const heldWhileStarting = launcher.heldSetup('ask_1');
    expect(await launch).toEqual(stopped);
    expect(await heldWhileStarting).toEqual(stopped.refusal);
    expect(h.statusChanges).toEqual([SESSION, SESSION]);
    expect((await launcher.agentStatus(SESSION)).starting).toBe(false);
    expect(await launcher.launch('ask_1', undefined, binding)).toEqual(stopped);
    expect(await launcher.heldSetup('ask_1')).toEqual(stopped.refusal);
    expect(await launcher.launch('ask_1', action, { expectedOpenedSeq: 16 })).toMatchObject({ refusal: { go: 'go_changed' } });
    expect(h.hosts).toHaveLength(0);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    scope = 'two';
    expect(await launcher.heldSetup('ask_1')).toBeNull();
    expect((await launcher.launch('ask_1', action, binding)).ok).toBe(false);
    scope = 'one';
    vi.mocked(h.deps.prepareWorktrees).mockResolvedValueOnce(PREPARED);
    expect((await launcher.launch('ask_1', action, binding)).ok).toBe(true);
    expect(await launcher.heldSetup('ask_1')).toBeNull();
    expect(h.statusChanges).toEqual([SESSION, SESSION, SESSION]);
    expect(h.client.goCheck).toHaveBeenCalledTimes(1);
    expect(h.hosts).toHaveLength(1);
    expect(h.deps.prepareWorktrees).toHaveBeenCalledTimes(action === 'retry' ? 2 : 1);
    if (action === 'retry') expect(h.deps.prepareWorktrees).toHaveBeenLastCalledWith(expect.objectContaining({ retrySetup: true }));
  });

  it('never reads, writes, pushes or registers a terminal across an account or organization change', async () => {
    let scope = 'one';
    const h = harness({ overrides: { currentScope: () => scope } });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    scope = 'two';
    h.events.length = 0;
    h.client.registerTokens.mockClear();
    h.hosts[0].post({ type: 'data', data: 'private output' });
    launcher.write(SESSION, 'other account');
    launcher.resize(SESSION, 100, 30);
    await launcher.setVisible(SESSION, false);
    await launcher.reregisterTokens();
    expect(h.events).toEqual([]);
    expect(h.hosts[0].written).toEqual([]);
    expect(h.hosts[0].resized).toEqual([]);
    expect(h.client.setVisible).not.toHaveBeenCalled();
    expect(h.client.registerTokens).not.toHaveBeenCalled();
    expect(launcher.agents()).toEqual([]);
    expect(launcher.page(SESSION, 0)).toBeNull();
    scope = 'one';
    await launcher.reregisterTokens();
    expect(h.client.registerTokens).toHaveBeenCalledOnce();
    expect(launcher.page(SESSION, 0)?.items[0].data).toBe('private output');
  });

  it('writes only the stop key to its original live PTY, including when a slow stop races a scope change', async () => {
    let scope = 'one';
    const h = harness({ overrides: { currentScope: () => scope } });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    const terminal = launcher.stopTerminal(SESSION);
    expect(terminal?.harness).toBe('claude_code');
    await expect(terminal?.writeKey('escape')).resolves.toEqual(HOST_RECEIPT);
    await expect(terminal?.writeKey('interrupt')).resolves.toEqual(HOST_RECEIPT);
    expect(h.hosts[0].written).toEqual(['\x1b', '\x03']);
    expect(h.hosts[0].receipted).toEqual(['\x1b', '\x03']);
    expect(h.hosts[0].stops).toBe(0);
    scope = 'two';
    expect(terminal?.writeKey('interrupt')).toBe(false);
    scope = 'one';
    await launcher.stopAll();
    expect(terminal?.writeKey('escape')).toBe(false);
    expect(h.hosts[0].written).toEqual(['\x1b', '\x03']);
  });

  it('holds one process when its hosted row needs to be retried', async () => {
    const h = harness();
    h.client.putHostedTab.mockResolvedValueOnce({ ok: false, status: 503 });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toEqual({ ok: false, refusal: { code: 'row_pending', sessionId: SESSION } });
    expect(launcher.agents()).toEqual([]);
    expect(h.events).toEqual([]);
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(h.hosts).toHaveLength(1);
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ hosted: launcher.agents()[0], starting: false, restarted: false });
    expect(h.client.goCheck).toHaveBeenCalledTimes(1);
    expect(h.events[0].type).toBe('opened');
  });

  it.each([412, 428])('retires a superseded local PTY on status %i without publishing it or retrying its row', async (status) => {
    const h = harness();
    h.client.putHostedTab.mockResolvedValueOnce({ ok: false, status });
    const launcher = createFactoryLauncher(h.deps);
    const launch = () => launcher.launch('ask_1', undefined, { expectedOpenedSeq: 18 });
    const refusal = { ok: false, refusal: { code: 'go_refused', go: 'go_changed' } };
    expect(await launch()).toEqual(refusal);
    expect(h.hosts[0].stops).toBe(1);
    h.hosts[0].gone();
    await launcher.reregisterTokens();
    expect(await launch()).toEqual(refusal);
    expect(h.order.filter(step => step === 'registerTokens')).toHaveLength(1);
    expect(h.client.putHostedTab).toHaveBeenCalledTimes(1);
    expect(h.client.hostedTabExit).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(launcher.agents()).toEqual([]);
    expect(launcher.stopTerminal(SESSION)).toBeNull();
    expect(await launcher.agentStatus(SESSION, 41)).toEqual({ hosted: null, starting: false, restarted: false });
    expect(h.statusChanges).toEqual([SESSION, SESSION]);
    expect(h.events).toEqual([]);
  });

  it('returns the saved tab for the same click after a background retry has confirmed it', async () => {
    vi.useFakeTimers();
    try {
      let scope = 'one';
      const h = harness({ overrides: { currentScope: () => scope } });
      h.client.putHostedTab.mockResolvedValueOnce({ ok: false, status: 503 });
      const launcher = createFactoryLauncher(h.deps);
      const binding = { expectedOpenedSeq: 18 };
      const result = await launcher.launch('ask_1', undefined, binding);
      expect(result).toEqual({ ok: false, refusal: { code: 'row_pending', sessionId: SESSION } });
      expect(await launcher.agentStatus(SESSION, 41)).toEqual({ hosted: null, starting: true, restarted: false });
      scope = 'two';
      expect((await launcher.agentStatus(SESSION)).starting).toBe(false);
      scope = 'one';
      await vi.advanceTimersByTimeAsync(2001);
      expect(h.events).toMatchObject([{ type: 'opened', agent: { sessionId: SESSION } }]);
      expect(await launcher.launch('ask_1', undefined, binding)).toEqual({ ok: true, agent: launcher.agents()[0] });
      expect(h.client.goCheck).toHaveBeenCalledTimes(1);
      h.client.goCheck.mockResolvedValueOnce({ ok: false, no: { kind: 'refused', code: 'go_changed' } });
      expect(await launcher.launch('ask_1', undefined, { expectedOpenedSeq: 19 })).toMatchObject({ refusal: { go: 'go_changed' } });
      expect(h.client.goCheck).toHaveBeenLastCalledWith(expect.objectContaining({ expected_opened_seq: 19 }), null);
      expect(h.hosts).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('includes successful setup output when publishing the terminal', async () => {
    const output = '<strong>prepared</strong>';
    const h = harness({ prepared: { ...PREPARED, answer: { ...PREPARED.answer, setup: { ok: true, timedOut: false, output } } } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toMatchObject({ ok: true, agent: { setupOutput: output } });
    expect(launcher.agents()[0].setupOutput).toBe(output);
    expect(h.events).toMatchObject([{ type: 'opened', agent: { setupOutput: output } }]);
  });

  it('records the pid before its exit and publishes the final state when the child exits during the row write', async () => {
    const h = harness();
    let acknowledge!: () => void;
    h.client.putHostedTab.mockReturnValueOnce(new Promise((resolve) => { acknowledge = () => resolve({ ok: true }); }));
    const launcher = createFactoryLauncher(h.deps);
    const running = launcher.launch('ask_1');
    await vi.waitFor(() => expect(h.client.putHostedTab).toHaveBeenCalled());
    h.hosts[0].post({ type: 'exit', exitCode: 23 });
    expect(h.client.hostedTabExit).not.toHaveBeenCalled();
    acknowledge();
    expect(await running).toMatchObject({ ok: true, agent: { running: false, exitCode: 23 } });
    expect(h.events).toMatchObject([{ type: 'opened', agent: { running: false, exitCode: 23 } }]);
    expect(h.statusChanges).toEqual([SESSION, SESSION]);
    expect((await launcher.agentStatus(SESSION)).hasOutput).toBe(false);
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 23, pid: 4242 }, 41);
  });

  it('restores pending capabilities when the sidecar changes generation while preparing worktrees', async () => {
    let generation = 'old';
    const h = harness({ overrides: { generation: () => generation } });
    const launcher = createFactoryLauncher(h.deps);
    vi.mocked(h.deps.prepareWorktrees).mockImplementationOnce(async () => {
      generation = 'new';
      await launcher.reregisterTokens();
      return PREPARED;
    });
    expect((await launcher.launch('ask_1')).ok).toBe(true);
    expect(h.client.registerTokens).toHaveBeenCalledTimes(2);
    expect(h.client.registerTokens.mock.calls[0]).toEqual(h.client.registerTokens.mock.calls[1]);
  });

  it('writes telemetry for the current protected port when setup outlives the original sidecar', async () => {
    let port = 47311;
    let generation = 'old';
    const h = harness({ overrides: { sidecarPort: () => port, generation: () => generation } });
    vi.mocked(h.deps.prepareWorktrees).mockImplementationOnce(async () => {
      port = 47312;
      generation = 'new';
      return PREPARED;
    });
    expect((await createFactoryLauncher(h.deps).launch('ask_1')).ok).toBe(true);
    const [, contents] = vi.mocked(h.deps.writeFolder).mock.calls[0];
    expect(contents.settings).toMatchObject({ env: {
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: expect.stringContaining('127.0.0.1:47312/'),
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: expect.stringContaining('127.0.0.1:47312/'),
    } });
    expect(h.client.registerTokens).toHaveBeenCalledTimes(2);
  });

  it('rolls a confirmed continuation back if its approving document changes before spawn', async () => {
    let current = true;
    const h = harness();
    vi.mocked(h.deps.writeFolder).mockImplementationOnce(async () => {
      current = false;
      return { ok: true };
    });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {}, () => current);
    expect(result).toMatchObject({ ok: false, refusal: { reason: 'spawn_failed' } });
    expect(h.hosts).toEqual([]);
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.removeFolder).toHaveBeenCalledOnce();
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41);
  });

  it('rolls back before forking if the telemetry port changes while writing the session files', async () => {
    let port = 47311;
    let generation = 'old';
    const h = harness({ overrides: { sidecarPort: () => port, generation: () => generation } });
    vi.mocked(h.deps.writeFolder).mockImplementationOnce(async () => {
      port = 47312;
      generation = 'new';
      return { ok: true };
    });
    expect(await createFactoryLauncher(h.deps).launch('ask_1')).toMatchObject({ ok: false, refusal: { reason: 'tokens_failed' } });
    expect(h.hosts).toEqual([]);
    expect(h.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(h.deps.removeFolder).toHaveBeenCalledOnce();
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41);
  });

  it('releases a session folder whose prepare reply was lost', async () => {
    const h = harness({ prepared: { ok: false, error: 'timed_out', detail: null, git: null, status: 0 } });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1')).ok).toBe(false);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledWith(SESSION, 41);
  });

  it('cleans up an offline exit only after the matching store returns', async () => {
    let generation: string | null = 'one';
    let scope = 'one';
    const h = harness({ overrides: { generation: () => generation, currentScope: () => scope } });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    generation = null;
    h.hosts[0].post({ type: 'exit', exitCode: 2 });
    expect(h.client.hostedTabExit).not.toHaveBeenCalled();
    generation = 'two';
    scope = 'two';
    await launcher.reregisterTokens();
    expect(h.client.revokeTokens).not.toHaveBeenCalled();
    scope = 'one';
    await launcher.reregisterTokens();
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 2, pid: 4242 }, 41);
    expect(h.client.revokeTokens).toHaveBeenCalledOnce();
    // The process exited alone, so its worktrees stay for Resume.
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('replays an old store’s pending quit after restarting under another account', async () => {
    let records: LaunchRecovery[] = [];
    const recovery = {
      load: () => records,
      save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); },
    };
    let scope = 'old';
    const overrides = { currentScope: () => scope, recovery };
    const original = harness({ overrides });
    const first = createFactoryLauncher(original.deps);
    await first.launch('ask_1');
    scope = 'new';
    original.quitting = true;
    await first.stopAll();
    expect(original.client.hostedTabExit).not.toHaveBeenCalled();
    expect(records.map((record) => record.operation.kind).sort()).toEqual(['revoke', 'row']);

    const restarted = harness({ overrides });
    const second = createFactoryLauncher(restarted.deps);
    await second.reregisterTokens();
    expect(restarted.client.hostedTabExit).not.toHaveBeenCalled();
    scope = 'old';
    await second.reregisterTokens();
    expect(restarted.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: true, exit_code: null, pid: 4242, hung_up_at: HUNG_UP_AT }, 41);
    expect(restarted.client.revokeTokens).toHaveBeenCalledWith(SESSION, 41);
    expect(restarted.hosts).toEqual([]);
    expect(restarted.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(records).toEqual([]);
  });

  it("types a stop's prompt into no tab but the session's current one", async () => {
    let seq = 40;
    const h = harness({ overrides: { newUuid: () => SESSION },
      go: sessionId => ({ ok: true, target: TARGET, answer: yes(sessionId, { launch_seq: ++seq }) }) });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('first')).ok).toBe(true);
    const oldTerminal = launcher.stopTerminal(SESSION);
    expect((await launcher.launch('second')).ok).toBe(true);
    await expect(oldTerminal!.typePrompt('Write your resume card, then stop.', { askedSincePrompt: false, recentPrompts: [] }))
      .resolves.toEqual({ kind: 'not_typed', draft: false });
    expect(h.hosts.map(host => host.written)).toEqual([[], []]);
  });

  it('keeps stop keys and delayed callbacks attached to their PTY when the session has a new launch', async () => {
    let seq = 40;
    const h = harness({ overrides: { newUuid: () => SESSION },
      go: sessionId => ({ ok: true, target: TARGET, answer: yes(sessionId, { launch_seq: ++seq }) }) });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('first')).ok).toBe(true);
    const oldTerminal = launcher.stopTerminal(SESSION);
    expect(oldTerminal).not.toBeNull();
    expect((await launcher.launch('second')).ok).toBe(true);
    const newTerminal = launcher.stopTerminal(SESSION);
    expect(oldTerminal?.writeKey('escape')).toBe(false);
    expect(oldTerminal?.writeKey('interrupt')).toBe(false);
    expect(h.hosts.map(host => host.written)).toEqual([[], []]);
    h.events.length = 0;
    h.hosts[0].post({ type: 'data', data: 'old terminal' });
    h.hosts[0].post({ type: 'exit', exitCode: 7 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 7, pid: 4242 }, 41));
    expect(h.client.revokeTokens).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
    expect(launcher.page(SESSION, 0)).toMatchObject({ items: [], status: 'running' });
    await expect(newTerminal?.writeKey('escape')).resolves.toEqual(HOST_RECEIPT);
    await expect(newTerminal?.writeKey('interrupt')).resolves.toEqual(HOST_RECEIPT);
    expect(h.hosts.map(host => host.written)).toEqual([[], ['\x1b', '\x03']]);
    expect(h.hosts[1].stops).toBe(0);
  });

  it('keeps a failed release bound to its exited launch when the same session starts again', async () => {
    const releaseWorktrees = vi.fn<FactoryLauncherDeps['releaseWorktrees']>()
      .mockResolvedValueOnce({ skipped: null, removed: [], error: 'timed_out' })
      .mockResolvedValueOnce({ skipped: null, removed: [], error: 'timed_out' })
      .mockResolvedValueOnce({ skipped: null, removed: [], error: 'launch_precondition_failed' })
      .mockResolvedValue({ skipped: null, removed: ['wt_1'], error: null });
    let seq = 40;
    const h = harness({ overrides: { newUuid: () => SESSION, releaseWorktrees },
      go: sessionId => ({ ok: true, target: TARGET, answer: yes(sessionId, { launch_seq: ++seq }) }) });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('first');
    // A stop Cowork asks for, outside a quit, releases the worktrees.
    await launcher.stopAll();
    expect(releaseWorktrees.mock.calls).toEqual([[SESSION, 41], [SESSION, 41]]);
    await launcher.launch('second');
    await launcher.reregisterTokens();
    await launcher.reregisterTokens();
    expect(releaseWorktrees.mock.calls).toEqual([[SESSION, 41], [SESSION, 41], [SESSION, 41]]);
    expect(launcher.agents()).toMatchObject([{ launchSeq: 42, running: true }]);
    expect(await launcher.end(SESSION, [])).toEqual({ ok: true });
    expect(releaseWorktrees).toHaveBeenLastCalledWith(SESSION, 42);
  });

  it('replays legacy and sequenced releases separately across launches and accounts', async () => {
    const legacy: LaunchRecovery = { scope: 'one', sessionId: SESSION, operation: { kind: 'release' } };
    const first: LaunchRecovery = { ...legacy, operation: { kind: 'release', seq: 41 } };
    const second: LaunchRecovery = { ...legacy, operation: { kind: 'release', seq: 57 } };
    const other = { ...first, scope: 'two' };
    let scope = 'one';
    let records = [legacy, first, second, other];
    const releaseWorktrees = vi.fn<FactoryLauncherDeps['releaseWorktrees']>()
      .mockResolvedValueOnce({ skipped: null, removed: [], error: 'launch_precondition_failed' })
      .mockResolvedValueOnce({ skipped: null, removed: [], error: 'launch_precondition_failed' })
      .mockResolvedValueOnce({ skipped: null, removed: [], error: 'sidecar_unreachable' })
      .mockResolvedValue({ skipped: null, removed: [], error: null });
    const h = harness({ overrides: { releaseWorktrees, currentScope: () => scope,
      recovery: { load: () => records, save: pending => { records = pending; } } } });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.reregisterTokens();
    expect(releaseWorktrees.mock.calls).toEqual([[SESSION, undefined], [SESSION, 41], [SESSION, 57]]);
    expect(records).toEqual([second, other]);
    await launcher.reregisterTokens();
    expect(records).toEqual([other]);
    scope = 'two';
    await launcher.reregisterTokens();
    expect(releaseWorktrees.mock.calls.slice(3)).toEqual([[SESSION, 57], [SESSION, 41]]);
    expect(records).toEqual([]);
  });

  it('reconciles each saved launch independently, retaining only the transient failure', async () => {
    const spawn = { harness_session_id: SESSION, pid: 42, cwd: '/work', worktree: null,
      extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'flags' as const };
    const exit = { pid: 42, quitting: true, exit_code: null };
    const row = { kind: 'row' as const, visible: false, spawn, exit };
    const legacy: LaunchRecovery = { scope: 'account:org', sessionId: SESSION, operation: row };
    const old: LaunchRecovery = { ...legacy, operation: { ...row, seq: 41 } };
    const current: LaunchRecovery = { ...legacy, operation: { ...row, seq: 57 } };
    let records = [legacy, old, current];
    const h = harness({ overrides: { recovery: { load: () => records, save: pending => { records = pending; } } } });
    h.client.putHostedTab
      .mockResolvedValueOnce({ ok: false, status: 428 })
      .mockResolvedValueOnce({ ok: false, status: 412 })
      .mockResolvedValueOnce({ ok: false, status: 503 });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.reregisterTokens();
    const registration = { ...spawn, knownExit: exit };
    expect(h.client.putHostedTab.mock.calls).toEqual([[SESSION, registration, undefined], [SESSION, registration, 41], [SESSION, registration, 57]]);
    expect(h.client.setVisible).not.toHaveBeenCalled();
    expect(h.client.hostedTabExit).not.toHaveBeenCalled();
    expect(records).toEqual([current]);
    await launcher.reregisterTokens();
    expect(h.client.setVisible.mock.calls).toEqual([[SESSION, false, 57]]);
    expect(h.client.hostedTabExit.mock.calls).toEqual([[SESSION, exit, 57]]);
    expect(records).toEqual([]);
  });

  it('retries a lost cancellation acknowledgement with the original ask and session IDs', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'transport', status: null } }) });
    h.client.launchFailed.mockResolvedValueOnce({ ok: false, status: null });
    const launcher = createFactoryLauncher(h.deps);
    expect((await launcher.launch('ask_1', undefined, { expectedOpenedSeq: 16 })).ok).toBe(false);
    await launcher.reregisterTokens();
    expect(h.client.launchFailed.mock.calls).toEqual(Array(2).fill([SESSION, 'go_check_unanswered', 'ask_1', 16]));
  });

  it('changes persisted view visibility without affecting the process', async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    await launcher.setVisible(SESSION, false);
    await launcher.setVisible(SESSION, true);
    expect(h.client.setVisible.mock.calls).toEqual([[SESSION, false, 41], [SESSION, true, 41]]);
    expect(h.hosts[0].stops).toBe(0);
    expect(h.client.revokeTokens).not.toHaveBeenCalled();
  });

  it.each([
    { effort: 'low', ultracode: false, flag: 'low' },
    { effort: 'xhigh', ultracode: true, flag: 'ultracode' },
  ])('reports the shell override after acknowledgement and keeps --effort $flag', async ({ effort, ultracode, flag }) => {
    if (!READY.launch) throw new Error('expected a runnable fixture');
    const warning: LaunchCheck = { code: 'effort_env_exported', level: 'warning' };
    const h = harness({ answer: { effort, ultracode }, preflight: { ...READY, checks: [warning], launch: { ...READY.launch,
      tabEnv: { source: 'login_shell', env: { CLAUDE_CODE_EFFORT_LEVEL: 'high', OTHER_ENV: 'private fixture' } },
    } } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1')).toMatchObject({ ok: false, refusal: { code: 'checks' } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(await launcher.launch('ask_1', undefined, { acknowledgedWarnings: [warning] })).toMatchObject({
      ok: true, agent: { effort: 'high', ultracode },
    });
    expect(h.client.goCheck).toHaveBeenCalledWith({
      ask_id: 'ask_1', session_id: SESSION, telemetry: 'cowork', harness_version: READY.harnessVersion,
      shell_effort_override: 'high',
    }, null);
    const [start] = h.hosts[0].started;
    expect(start.env.CLAUDE_CODE_EFFORT_LEVEL).toBe('high');
    expect(start.args[start.args.indexOf('--effort') + 1]).toBe(flag);
  });

  it('omits an unrecognised shell effort from the go and uses the clicked effort for the tab', async () => {
    if (!READY.launch) throw new Error('expected a runnable fixture');
    const warning: LaunchCheck = { code: 'effort_env_exported', level: 'warning' };
    const h = harness({ preflight: { ...READY, checks: [warning], launch: { ...READY.launch,
      tabEnv: { source: 'login_shell', env: { CLAUDE_CODE_EFFORT_LEVEL: 'private fixture' } },
    } } });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, { acknowledgedWarnings: [warning] });
    expect(result).toMatchObject({ ok: true, agent: { effort: 'high' } });
    expect(h.client.goCheck).toHaveBeenCalledWith({
      ask_id: 'ask_1', session_id: SESSION, telemetry: 'cowork', harness_version: READY.harnessVersion,
    }, null);
  });

  it('refuses incomplete permission inventories before writing credentials or forking', async () => {
    const h = harness({ keys: { ...NO_KEYS, unreadable: [{ path: '/private/config.json', reason: 'too_large' }] } });
    expect(await createFactoryLauncher(h.deps).launch('ask_1')).toMatchObject({ ok: false, refusal: { reason: 'config_unreadable' } });
    expect(h.hosts).toEqual([]);
    expect(h.deps.writeFolder).not.toHaveBeenCalled();
    expect(h.client.revokeTokens).toHaveBeenCalledOnce();
  });

  describe('a settings file read as Claude Code reads it', () => {
    /* The real key reader over injected files, from the tab environment's HOME. */
    function readerOver(files: Readonly<Record<string, string | { code: string }>>): Partial<FactoryLauncherDeps> {
      const config: ConfigFiles = {
        async readText(path) {
          const file = Object.hasOwn(files, path) ? files[path] : { code: 'ENOENT' };
          if (typeof file === 'string') return file;
          throw Object.assign(new Error(file.code), { code: file.code });
        },
      };
      return {
        readPermissionKeys: ({ workingFolder, mainCheckoutRoot, env }) => readClaudePermissionKeys({
          ...claudeConfigLocations(env, '/nonexistent-home'), workingFolder, mainCheckoutRoot, managedDir: '/managed', files: config,
        }),
      };
    }
    const LINEAR = JSON.stringify({ mcpServers: { linear: { url: 'https://mcp.linear.app/mcp' } } });

    it.each([
      ['a user settings file with a byte-order mark', { '/Users/me/.claude/settings.json': '\uFEFF{"permissions": {"defaultMode": "plan"}}' }, 'plan'],
      ['an empty local settings file', { '/Users/me/src/repo/.claude/settings.local.json': '' }, null],
      ['a whitespace-only project settings file', { [`${WORKTREE}/.claude/settings.json`]: ' \n' }, null],
    ])('launches past %s, which Claude Code applies, and keeps the Linear server\'s asks', async (_case, files, permissionMode) => {
      const h = harness({ overrides: readerOver({ ...files, '/Users/me/.claude.json': LINEAR }) });
      const result = await createFactoryLauncher(h.deps).launch('ask_1');
      expect(result).toMatchObject({ ok: true, agent: { permissionMode } });
      const [, contents] = vi.mocked(h.deps.writeFolder).mock.calls[0];
      expect(linearGitHubAsks(contents.settings)).toEqual(GATED_ASKS);
    });

    it.each([
      ['a user settings file that is not JSON', { '/Users/me/.claude/settings.json': '{"permissions": ' }],
      ['a project settings file with the wrong shape', { [`${WORKTREE}/.claude/settings.json`]: JSON.stringify({ permissions: ['Read'] }) }],
      ['a local settings file that is not JSON', { '/Users/me/src/repo/.claude/settings.local.json': '{' }],
      ['a project defaultMode the schema rejects', { [`${WORKTREE}/.claude/settings.json`]: JSON.stringify({ permissions: { defaultMode: 'Plan' } }) }],
      ['a user enabledPlugins that is not an object', { '/Users/me/.claude/settings.json': JSON.stringify({ enabledPlugins: ['x'] }) }],
      ['.claude.json that is not JSON', { '/Users/me/.claude.json': '{' }],
      ['a user settings file it could not open', { '/Users/me/.claude/settings.json': { code: 'EACCES' } }],
      ['a project settings file with an IO error', { [`${WORKTREE}/.claude/settings.json`]: { code: 'EIO' } }],
      ['.mcp.json with the wrong shape', { [`${WORKTREE}/.mcp.json`]: JSON.stringify({ mcpServers: ['linear'] }) }],
      ['a managed settings file that is not JSON', { '/managed/managed-settings.json': '{' }],
      ['managed-mcp.json that is not JSON', { '/managed/managed-mcp.json': '{' }],
    ])('refuses %s before writing credentials or forking', async (_case, files) => {
      const h = harness({ overrides: readerOver(files) });
      expect(await createFactoryLauncher(h.deps).launch('ask_1')).toMatchObject({ ok: false, refusal: { reason: 'config_unreadable' } });
      expect(h.hosts).toEqual([]);
      expect(h.deps.writeFolder).not.toHaveBeenCalled();
    });
  });

  it.each([true, false])('bounds completed-session replay and retains a running terminal when exit acknowledgements succeed=%s', async (acknowledged) => {
    const h = harness();
    if (!acknowledged) h.client.hostedTabExit.mockResolvedValue({ ok: false, status: 503 });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('live');
    const first = await launcher.launch('done_0');
    if (!first.ok) throw new Error('expected hosted terminal');
    h.hosts[1].post({ type: 'data', data: 'finished' });
    h.hosts[1].post({ type: 'exit', exitCode: 0 });
    expect(launcher.page(first.agent.sessionId, 0)?.items).toEqual([{ seq: 1, data: 'finished' }]);
    for (let i = 1; i <= 16; i++) {
      await launcher.launch('done_' + i);
      h.hosts[i + 1].post({ type: 'data', data: 'finished' });
      h.hosts[i + 1].post({ type: 'exit', exitCode: 0 });
    }
    await launcher.reregisterTokens();
    expect(launcher.page(first.agent.sessionId, 0)).toBeNull();
    expect(h.statusChanges.at(-1)).toBe(first.agent.sessionId);
    expect(launcher.page(SESSION, 0)?.status).toBe('running');
    expect(await launcher.agentStatus(first.agent.sessionId, 41)).toEqual({ hosted: null, starting: false, restarted: false });
    expect(h.client.resumeSignal).not.toHaveBeenCalled();
    expect(launcher.agents()).toHaveLength(17);
    // A later run can establish that the launch predates it, even if replay was already evicted.
    const next = createFactoryLauncher({ ...h.deps, settingsPredateStart: async () => true });
    h.client.resumeSignal.mockResolvedValueOnce({
      launch_seq: 41, turn_seq: 42, hook_ready: false, harness_session_id: first.agent.sessionId, state: 'done',
    });
    expect(await next.agentStatus(first.agent.sessionId, 41)).toEqual({ hosted: null, starting: false, restarted: true });
  });
});

describe('Factory engine launch', () => {
  const options = { expectedOpenedSeq: 10, engineWorkItemId: '00000012-0000-4000-8000-000000000012' };
  it('prepares before the sidecar creates the engine and opens Chat without a hosted process', async () => {
    const preflight = vi.fn<FactoryLauncherDeps['preflight']>();
    const h = harness({ answer: { harness: 'codex_engine', launch_mode: null }, overrides: { preflight } });
    const launcher = createFactoryLauncher(h.deps);
    const result = await launcher.launch('ask_1', undefined, options);
    expect(result).toMatchObject({ ok: true, agent: { harness: 'codex_engine', workItemId: '00000012-0000-4000-8000-000000000012' } });
    if (!result.ok) throw new Error('Launch failed');
    const { sessionId } = result.agent;
    expect(h.client.engineOpening).toHaveBeenCalledWith('00000012-0000-4000-8000-000000000012', 'ask_1', 10, 'codex_engine');
    expect(h.deps.prepareWorktrees).toHaveBeenCalledWith(expect.objectContaining({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'start_work', sessionId }));
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ session_id: sessionId, harness: 'codex_engine', expected_opened_seq: 10 }), null);
    expect(h.order).toEqual(['prepareWorktrees', 'goCheck']);
    expect(preflight).not.toHaveBeenCalled();
    expect(h.statusChanges).toEqual([]);
    expect(h.hosts).toHaveLength(0);
    expect(launcher.agents()).toEqual([]);
  });

  it.each(['worktrees_folder_project_unavailable', 'worktrees_folder_default_unavailable'] as const)(
    'names the setting that refused the engine start for %s', async error => {
      const h = harness({ prepared: { ok: false, status: 409, error, git: null, detail: null } });
      expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, options)).toMatchObject({ refusal: { code: 'launch_failed', reason: error } });
      expect(h.client.goCheck).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['build', 'anton_git_source_unwritable', null, { code: 'go_refused', go: 'anton_git_source_unwritable' }],
    ['review', 'anton_git_source_unwritable', null, { code: 'go_refused', go: 'anton_git_source_unwritable' }],
    ['build', 'anton_port_name_not_supported', 'PYTHON_APP_PORT', { code: 'anton_port_name_not_supported', port: 'PYTHON_APP_PORT' }],
    ['review', 'anton_port_name_not_supported', 'unreadable name', { code: 'go_refused', go: 'anton_port_name_not_supported' }],
  ] as const)('shows the %s Start refusal for %s from worktree preparation', async (flowAgent, error, git, refusal) => {
    const h = harness({ prepared: { ok: false, status: 422, error, git, detail: null } });
    h.client.engineOpening.mockResolvedValue({ flowAgent, sessionId: null });
    const branch = { workItemId: options.engineWorkItemId, name: 'review/checkout', flowAgent: 'build' as const };
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {
      expectedOpenedSeq: 10, antonWorkItemId: options.engineWorkItemId, ...(flowAgent === 'build' && { branch, branchApproval: 'approved' as const }),
    });
    expect(result).toEqual({ ok: false, refusal });
    expect(h.deps.prepareWorktrees).toHaveBeenCalledOnce();
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('reports a worktree failure if a Codex engine preparation returns an Anton refusal', async () => {
    const h = harness({ prepared: { ok: false, status: 422, error: 'anton_port_name_not_supported', git: 'PYTHON_PORT', detail: null } });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, options)).toEqual({
      ok: false, refusal: { code: 'launch_failed', reason: 'worktree_failed' },
    });
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('requires a separate Start anyway click to accept a failed setup', async () => {
    const h = harness({ prepared: { ...PREPARED, answer: { ...PREPARED.answer,
      setup: { ok: false, timedOut: false, output: 'dependency unavailable' } } } });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1', undefined, { ...options, skillWarningRevision: 'a'.repeat(64) })).toMatchObject({ refusal: { code: 'setup_failed' } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
    await launcher.launch('ask_1', 'start_anyway', { ...options, skillWarningRevision: 'b'.repeat(64) });
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ allow_failed_setup: true, skill_warning_revision: 'b'.repeat(64) }), null);
  });

  it('reuses the reservation on an unconfirmed retry, including across a desktop restart', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }) });
    for (let i = 0; i < 2; i++) {
      const launcher = createFactoryLauncher(h.deps);
      expect(await launcher.launch('ask_1', undefined, options)).toMatchObject({ refusal: { code: 'go_unanswered' } });
    }
    const reservations = h.client.goCheck.mock.calls.map(([request]) => request.session_id);
    expect(reservations).toHaveLength(2);
    expect(reservations[1]).toBe(reservations[0]);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  it('finishes an outstanding release before preparing the same opening again', async () => {
    const h = harness({ answer: { harness: 'codex_engine', launch_mode: null } });
    h.client.goCheck.mockResolvedValueOnce({ ok: false, no: { kind: 'refused', code: 'engine_worktree_not_ready' } });
    const release = vi.mocked(h.deps.releaseWorktrees);
    release.mockResolvedValueOnce({ skipped: null, removed: [], error: 'sidecar_unreachable' })
      .mockResolvedValueOnce({ skipped: null, removed: [], error: 'sidecar_unreachable' });
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1', undefined, options)).toMatchObject({ refusal: { go: 'engine_worktree_not_ready' } });
    expect(await launcher.launch('ask_1', undefined, options)).toMatchObject({ refusal: { code: 'go_unanswered' } });
    expect(h.deps.prepareWorktrees).toHaveBeenCalledTimes(1);
    expect(await launcher.launch('ask_1', undefined, options)).toMatchObject({ ok: true });
    expect(h.deps.prepareWorktrees).toHaveBeenCalledTimes(2);
  });

  it('tells the window the sidecar is outdated for a yes that lacks a field this desktop requires, and keeps the worktree', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'version_mismatch', status: 200 } }) });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, options)).toEqual({ ok: false, refusal: { code: 'sidecar_outdated' } });
    expect(h.client.engineOpening).toHaveBeenCalledTimes(2);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  it('recovers a committed launch after a lost reply and after a restart without starting again', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }) });
    h.client.engineOpening.mockResolvedValueOnce({ flowAgent: 'start_work', sessionId: null })
      .mockResolvedValue({ flowAgent: 'start_work', sessionId: 'existing-session' });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, options);
    expect(result).toMatchObject({ ok: true, agent: { sessionId: 'existing-session', harness: 'codex_engine' } });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, options)).toEqual(result);
    expect(h.client.goCheck).toHaveBeenCalledTimes(1);
    expect(h.deps.prepareWorktrees).toHaveBeenCalledTimes(1);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('fences a timed-out Anton go and follows its saved opening while the first question is pending', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }) });
    const pending = { flowAgent: 'start_work', sessionId: null } as const;
    h.client.engineOpening.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
      .mockResolvedValue({ flowAgent: 'start_work', sessionId: SESSION });
    const result = await createFactoryLauncher(h.deps).launch('ask_1', undefined, {
      expectedOpenedSeq: 10, antonWorkItemId: options.engineWorkItemId,
    });
    expect(result).toMatchObject({ ok: true, agent: { sessionId: SESSION, harness: 'anton' } });
    expect(h.client.launchFailed).toHaveBeenCalledWith(expect.any(String), 'go_check_unanswered', 'ask_1', 10);
    expect(h.client.goCheck).toHaveBeenCalledOnce();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  const antonOptions = { expectedOpenedSeq: 10, antonWorkItemId: options.engineWorkItemId };
  const antonPending = { flowAgent: 'review', sessionId: null } as const;

  it("names the window's language to an Anton go check", async () => {
    const h = harness();
    h.client.engineOpening.mockResolvedValue(antonPending);
    await createFactoryLauncher(h.deps).launch('ask_1', undefined, { ...antonOptions, uiLocale: 'ja' });
    expect(h.client.goCheck).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ harness: 'anton', expected_opened_seq: 10 }), 'ja');
  });

  it('opens the saved chat when the Anton launch already ended before its timeout fence arrived', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }) });
    h.client.launchFailed.mockResolvedValue({ ok: false, status: 404 });
    h.client.engineOpening.mockResolvedValueOnce(antonPending).mockResolvedValue({ ...antonPending, sessionId: SESSION });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions))
      .toMatchObject({ ok: true, agent: { sessionId: SESSION, harness: 'anton' } });
    expect(h.client.goCheck).toHaveBeenCalledOnce();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('keeps the reservation and offers Retry when the fence or conclusive opening is unavailable', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }) });
    const launcher = createFactoryLauncher(h.deps);
    h.client.launchFailed.mockResolvedValueOnce({ ok: false, status: null }).mockResolvedValue({ ok: true });
    h.client.engineOpening.mockResolvedValueOnce(antonPending).mockResolvedValueOnce(null)
      .mockResolvedValueOnce(antonPending).mockRejectedValueOnce(new Error('Unreadable launch opening'));
    for (let i = 0; i < 2; i++) {
      expect(await launcher.launch('ask_1', undefined, antonOptions)).toMatchObject({ refusal: { code: 'anton_start_unconfirmed' } });
    }
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('releases only after the fence and a confirmed missing opening', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }) });
    h.client.engineOpening.mockResolvedValueOnce(antonPending).mockResolvedValueOnce(null);
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions))
      .toMatchObject({ refusal: { code: 'go_refused', go: 'anton_start_failed' } });
    expect(h.deps.releaseWorktrees).toHaveBeenCalledOnce();
  });

  it('recovers a committed Anton handoff when its retry sees that worktree preparation has advanced', async () => {
    const h = harness({ prepared: { ok: false, status: 409, error: 'opening_changed', git: null, detail: null } });
    h.client.engineOpening.mockResolvedValueOnce(antonPending).mockResolvedValue({ ...antonPending, sessionId: SESSION });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions))
      .toMatchObject({ ok: true, agent: { sessionId: SESSION, harness: 'anton' } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  /* The opening that moved on can't hold a go, and the fence would reopen an
     ask whose item closed. */
  it('releases and leaves the ask alone when a changed Anton opening no longer reads approved or used', async () => {
    const h = harness({ prepared: { ok: false, status: 409, error: 'opening_changed', git: null, detail: null } });
    h.client.engineOpening.mockResolvedValueOnce(antonPending).mockResolvedValueOnce(null);
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions))
      .toEqual({ ok: false, refusal: { code: 'go_refused', go: 'go_changed' } });
    expect(h.client.engineOpening).toHaveBeenCalledTimes(2);
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).toHaveBeenCalledOnce();
  });

  /* An unreadable read may hide a committed hand-off go that already holds
     the session, so the start can't read as one that didn't happen. */
  it('fences a changed Anton opening it can’t read, and keeps the worktree for Retry', async () => {
    const h = harness({ prepared: { ok: false, status: 409, error: 'opening_changed', git: null, detail: null } });
    h.client.engineOpening.mockResolvedValueOnce(antonPending).mockRejectedValue(new Error('Unreadable launch opening'));
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions))
      .toEqual({ ok: false, refusal: { code: 'anton_start_unconfirmed' } });
    expect(h.client.launchFailed).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'go_check_unanswered', 'ask_1', 10);
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('fences a changed Anton opening that still reads approved, and follows it', async () => {
    const h = harness({ prepared: { ok: false, status: 409, error: 'opening_changed', git: null, detail: null } });
    h.client.engineOpening.mockResolvedValueOnce(antonPending).mockResolvedValueOnce(antonPending)
      .mockResolvedValue({ ...antonPending, sessionId: SESSION });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions))
      .toMatchObject({ ok: true, agent: { sessionId: SESSION, harness: 'anton' } });
    expect(h.client.launchFailed).toHaveBeenCalledWith(expect.any(String), 'go_check_unanswered', 'ask_1', 10);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it.each([
    { code: 'anton_too_old', problem: 'too_old', installed: '2.26.11.1', required: '2.26.12.1' },
    { code: 'anton_too_old', problem: 'not_installed', required: '2.26.12.1' },
    { code: 'anton_too_old', problem: 'missing_support', installed: '2.26.12.2', required: '2.26.12.1' },
  ] as const)('shows the $problem Anton refusal from worktree preparation, before setup or the go', async refusal => {
    const h = harness({ prepared: { ok: false, status: 409, error: 'anton_too_old', refusal } });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions)).toEqual({ ok: false, refusal });
    expect(h.deps.prepareWorktrees).toHaveBeenCalledOnce();
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
  });

  /* The sidecar refuses an old Anton at prepare only for a prepare that
     names its opening, and a reader, such as Start work, writes no code. */
  it.each(['start_work', 'answer', 'pr_review'] as const)('names the opening on an Anton prepare for %s', async flowAgent => {
    const refusal = { code: 'anton_too_old', problem: 'too_old', installed: '2.26.11.1', required: '2.26.12.1' } as const;
    const h = harness({ prepared: { ok: false, status: 409, error: 'anton_too_old', refusal } });
    h.client.engineOpening.mockResolvedValue({ flowAgent, sessionId: null });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions)).toEqual({ ok: false, refusal });
    expect(h.deps.prepareWorktrees).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      flowAgent, opening: { ask_id: 'ask_1', opened_seq: 10, expected_holder_session_id: null },
    }));
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('shows the go check’s Anton refusal with its problem', async () => {
    const refusal = { code: 'anton_too_old', problem: 'missing_support', installed: '2.26.12.2', required: '2.26.12.1' } as const;
    const h = harness({ go: () => ({ ok: false, no: { kind: 'refused', code: 'anton_too_old', refusal } }) });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions)).toEqual({ ok: false, refusal });
    expect(h.deps.releaseWorktrees).toHaveBeenCalledOnce();
  });

  it('answers an Anton start the sidecar couldn’t confirm at once, with no recovery reads', async () => {
    const h = harness({ go: () => ({ ok: false, no: { kind: 'anton_start_unconfirmed' } }) });
    expect(await createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions))
      .toEqual({ ok: false, refusal: { code: 'anton_start_unconfirmed' } });
    expect(h.client.engineOpening).toHaveBeenCalledOnce();
    expect(h.client.launchFailed).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
  });

  it('stops reading a recovered Anton start after 60 seconds and keeps its worktree for Retry', async () => {
    vi.useFakeTimers();
    try {
      const h = harness({ go: () => ({ ok: false, no: { kind: 'unanswered', reason: 'timeout', status: null } }) });
      h.client.engineOpening.mockResolvedValue(antonPending);
      const launched = createFactoryLauncher(h.deps).launch('ask_1', undefined, antonOptions);
      let result: unknown;
      void launched.then((value) => { result = value; });
      await vi.advanceTimersByTimeAsync(59_000);
      expect(result).toBeUndefined();
      const reads = h.client.engineOpening.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(result).toEqual({ ok: false, refusal: { code: 'anton_start_unconfirmed' } });
      expect(reads).toBeGreaterThan(70);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(h.client.engineOpening.mock.calls.length).toBeLessThanOrEqual(reads + 2);
      expect(h.client.launchFailed).toHaveBeenCalledOnce();
      expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never prepares or starts for a stale approval or an unreadable trusted opening', async () => {
    const h = harness();
    h.client.engineOpening.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Unavailable'));
    const launcher = createFactoryLauncher(h.deps);
    expect(await launcher.launch('ask_1', undefined, options)).toMatchObject({ refusal: { go: 'go_changed' } });
    expect(await launcher.launch('ask_1', undefined, options)).toMatchObject({ refusal: { code: 'go_unanswered' } });
    expect(h.deps.prepareWorktrees).not.toHaveBeenCalled();
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });
});

describe('the running Claude Code processes the agent list follows', () => {
  const CONFIG = '/Users/me/.claude-work';
  const TAB_ENV = { PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: CONFIG, CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' };
  const WITH_TAB_ENV: LaunchPreflight = { ...READY, launch: { cliPath: '/opt/claude/bin/claude', tabEnv: { source: 'login_shell', env: TAB_ENV } } };

  it('lists a confirmed tab with the path and environment it started with, open or closed, until its exit', async () => {
    let scope = 'one';
    const changed = vi.fn();
    const h = harness({ preflight: WITH_TAB_ENV, overrides: { currentScope: () => scope, claudeProcessesChanged: changed } });
    const launcher = createFactoryLauncher(h.deps);
    expect(launcher.cliRunning()).toBe(false);
    await launcher.launch('ask_1');
    expect(changed).toHaveBeenCalledOnce();
    const listed = {
      sessionId: SESSION, launchSeq: 41, pid: 4242, spawnedAt: expect.any(Number), claudePath: '/opt/claude/bin/claude',
      env: { ...TAB_ENV, TERM: 'xterm-256color', COLORTERM: 'truecolor', COWORK_SESSION_FOLDER: `${ACCOUNT_HOME}/factory/sessions/${SESSION}` },
      readScreen: expect.any(Function),
    };
    expect(launcher.claudeProcesses()).toEqual([listed]);
    await launcher.setVisible(SESSION, false);
    expect(launcher.claudeProcesses()).toEqual([listed]);
    scope = 'two';
    expect(launcher.claudeProcesses()).toEqual([]);
    expect(launcher.cliRunning()).toBe(true);
    scope = 'one';
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    expect(changed).toHaveBeenCalledTimes(2);
    expect(launcher.claudeProcesses()).toEqual([]);
    expect(launcher.cliRunning()).toBe(false);
  });

  it("reads its own tab's screen from that tab's pty host, and no screen once the tab exits", async () => {
    const h = harness({ preflight: WITH_TAB_ENV });
    const launcher = createFactoryLauncher(h.deps);
    await launcher.launch('ask_1');
    const [listed] = launcher.claudeProcesses();
    const screen: ScreenSnapshot = { cols: 40, rows: [[{ text: ' Do you want to proceed?', dim: false }]] };
    h.hosts[0].screen = screen;
    await expect(listed.readScreen()).resolves.toEqual({ kind: 'read', screen });
    expect(h.hosts[0].screenReads).toBe(1);
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await expect(listed.readScreen()).resolves.toEqual({ kind: 'unread', reason: 'host_gone' });
    expect(h.hosts[0].screenReads).toBe(1);
  });

  it('takes the spawn time from the pty host\u2019s started message, and a new launch of the session takes its own', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 6, 9, 30) });
    try {
      /* Setup before the spawn takes 30 s for the first launch. */
      const spawns = [Date.UTC(2026, 11, 6, 9, 30, 30), Date.UTC(2026, 11, 6, 9, 45)];
      let seq = 40;
      const h = harness({
        preflight: WITH_TAB_ENV,
        overrides: { newUuid: () => SESSION },
        go: sessionId => ({ ok: true, target: TARGET, answer: yes(sessionId, { launch_seq: ++seq }) }),
        host: () => new FakeHost((host) => {
          vi.setSystemTime(spawns[h.hosts.length - 1]);
          host.post({ type: 'started', pid: 4242 });
        }),
      });
      const launcher = createFactoryLauncher(h.deps);
      await launcher.launch('first');
      expect(launcher.claudeProcesses()).toEqual([expect.objectContaining({ launchSeq: 41, spawnedAt: spawns[0] })]);
      await launcher.launch('second');
      expect(launcher.claudeProcesses()).toEqual([expect.objectContaining({ launchSeq: 42, spawnedAt: spawns[1] })]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps polling after the tab closes and runs no more once the last process exits', async () => {
    vi.useFakeTimers();
    try {
      /* The launcher calls back only once it spawns, after the list exists. */
      const h = harness({ preflight: WITH_TAB_ENV, overrides: { claudeProcessesChanged: () => list.update() } });
      const launcher = createFactoryLauncher(h.deps);
      const run = vi.fn(async (): Promise<AgentListRun> => ({ ok: true, stdout: '[]' }));
      const connected = { origin: TARGET.origin, headers: {}, current: () => true };
      const list = createAgentList({
        processes: () => launcher.claudeProcesses(), running: () => launcher.cliRunning(), run,
        connect: () => connected, fetch: vi.fn(async () => Response.json({ sessions: [] })), homeDir: '/Users/me',
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(run).not.toHaveBeenCalled();
      await launcher.launch('ask_1');
      await launcher.setVisible(SESSION, false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(run).toHaveBeenCalledTimes(2);
      expect(run.mock.calls[0]).toEqual(['/opt/claude/bin/claude', expect.not.objectContaining({ CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' })]);
      h.hosts[0].post({ type: 'exit', exitCode: 0 });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(run).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Stop on a Claude Code tab through the agent list', () => {
  const HARNESS_SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000002';
  const command = (force: boolean) => ({
    session_id: SESSION, attempt_id: 'attempt-1', harness: 'claude_code', how: 'now', turn_index: 3,
    harness_session_id: HARNESS_SESSION, engine_turn_id: null, force, asked_since_prompt: false, recent_prompts: [],
  });

  /* The launcher, the agent list and the stops, wired by wireAgentList as
     launch-wiring.ts wires them, with a fake pty host, a fake
     `claude agents --json` and a fake sidecar. */
  async function rig(row: { status: string; waitingFor?: string }, force = false) {
    const h = harness({ overrides: { claudeProcessesChanged: () => list.update() } });
    const launcher = createFactoryLauncher(h.deps);
    const commands = [command(force)];
    const outcomes: string[] = [];
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (path === AGENT_VIEW_PATH) {
        return Response.json({ sessions: (body as AgentViewRequest).sessions.filter(s => s.row)
          .map(s => ({ session_id: s.session_id, turn_index: 3, harness_session_id: HARNESS_SESSION })) });
      }
      if (path === STOP_OBSERVATION_PATH) {
        outcomes.push(body.outcome);
        return new Response(null, { status: 204 });
      }
      return Response.json({ commands: commands.splice(0), pending: false, watches: [] });
    });
    const connect = () => ({ ...TARGET, storeKey: 'store', current: () => true });
    const run = vi.fn(async (): Promise<AgentListRun> => ({ ok: true, stdout: JSON.stringify([{
      pid: 4242, cwd: WORKTREE, kind: 'interactive', sessionId: HARNESS_SESSION, name: 'start-work-12', ...row,
    }]) }));
    const { list, stops } = wireAgentList(launcher, { run, connect, fetch, homeDir: '/Users/me', typingTurns: createTypingTurns() });
    await launcher.launch('ask_1');
    await vi.advanceTimersByTimeAsync(5_000);
    return { host: h.hosts[0], stops, outcomes };
  }

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it('offers force after two busy reads when Esc leaves Claude busy in vim INSERT mode, and sends no second key', async () => {
    /* In vim INSERT mode, Esc only returns the prompt to NORMAL mode, so
       Claude Code keeps working and the list keeps reading busy. */
    const { host, stops, outcomes } = await rig({ status: 'busy' });
    const stopping = stops.stopNow(SESSION, false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await stopping).toBe(true);
    expect(host.written).toEqual(['\x1b']);
    expect(outcomes).toEqual(['authorized', 'dispatched']);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(outcomes).toEqual(['authorized', 'dispatched', 'force_offered']);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(outcomes).toEqual(['authorized', 'dispatched', 'force_offered']);
    expect(host.written).toEqual(['\x1b']);
  });

  it.each([false, true])('reports the open dialog and writes no key (force=%s)', async (force) => {
    const { host, stops, outcomes } = await rig({ status: 'waiting', waitingFor: 'permission prompt' }, force);
    const stopping = stops.stopNow(SESSION, force);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await stopping).toBe(true);
    expect(outcomes).toEqual(['dialog']);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(host.written).toEqual([]);
  });

  it("ends a deleted project's coordinator as End agent does: the sidecar records it, then its process stops", async () => {
    const h = harness();
    const launcher = createFactoryLauncher(h.deps);
    const { stops } = wireAgentList(launcher, {
      run: async () => ({ ok: true, stdout: '[]' }), connect: () => ({ ...TARGET, storeKey: 'store', current: () => true }),
      fetch: async () => Response.json({ commands: [], pending: false, ending_coordinators: [SESSION] }),
      homeDir: '/Users/me', typingTurns: createTypingTurns(),
    });
    await launcher.launch('ask_1');
    expect(launcher.cliRunning()).toBe(true);
    await stops.ready();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.client.endSession).toHaveBeenCalledExactlyOnceWith(SESSION, null, undefined);
    expect(launcher.cliRunning()).toBe(false);
  });
});

describe('ownership of a writing agent’s folder', () => {
  const project = '00000012-0000-4000-8000-000000000012';
  const build = { workItemId: project, flowAgent: 'build' as const, name: 'dev/work' };
  const ports = { PORT: 41020, API_PORT: 41021 };

  it('keeps the same prepared ports in the hosted process and its restored process listing', async () => {
    if (!PREPARED.ok) throw new Error('expected prepared fixture');
    const h = harness({ answer: { flow_agent: 'build' }, prepared: { ...PREPARED, answer: { ...PREPARED.answer, ports } } });
    const launcher = createFactoryLauncher(h.deps);
    const result = await launcher.launch('ask_build', undefined, { expectedOpenedSeq: 7, branch: build, branchApproval: 'approved' });
    expect(result.ok).toBe(true);
    expect(h.hosts[0].started[0].env).toMatchObject({ PORT: '41020', API_PORT: '41021' });
    expect(launcher.claudeProcesses()[0].env).toMatchObject({ PORT: '41020', API_PORT: '41021' });
    expect(h.deps.prepareWorktrees).toHaveBeenCalledWith(expect.objectContaining({ flowAgent: 'build', opening: {
      ask_id: 'ask_build', opened_seq: 7, expected_holder_session_id: null,
    } }));
  });

  /* A running Build holds the branch's folder; a Review Start can take it.
     The fake sidecar keeps one holder, and `prepared` is what Review gets. */
  async function heldByBuild(options: HarnessOptions & { reviewPrepared?: WorktreesResult } = {}) {
    let pid = 4241;
    const h = harness({ answer: { flow_agent: 'build' }, host: () => new FakeHost(host => host.post({ type: 'started', pid: pid += 1 })), ...options });
    const sidecar = { holder: null as string | null, since: null as string | null, busy: false, prepared: options.reviewPrepared ?? PREPARED };
    const state = () => holderState(sidecar.holder, { busy: sidecar.busy, since: sidecar.since });
    h.client.worktreeAuthority.mockImplementation(async (id: string) => okCall({ ...state(), authorized: sidecar.holder === id }));
    h.client.previewWorktree.mockImplementation(async () => okCall({ ...state(), uncommitted: [], ports }));
    h.client.reacquireWorktree.mockImplementation(async (id: string, expected: string | null) => {
      if (sidecar.holder !== expected) return HOLDER_CHANGED;
      sidecar.holder = id;
      return okCall(true);
    });
    vi.mocked(h.deps.releaseWorktrees).mockImplementation(async (sessionId) => {
      if (sidecar.holder === sessionId) sidecar.holder = null;
      return { skipped: null, removed: [], error: null };
    });
    const launcher = createFactoryLauncher(h.deps);
    const first = await launcher.launch('ask1', undefined, { expectedOpenedSeq: 7, branch: build, branchApproval: 'approved' });
    if (!first.ok) throw new Error('expected Build');
    const old = sidecar.holder = first.agent.sessionId;
    h.client.goCheck.mockImplementation(async ({ session_id }: { session_id: string }) => ({
      ok: true, target: TARGET, answer: yes(session_id, { flow_agent: 'review' }),
    }));
    vi.mocked(h.deps.prepareWorktrees).mockImplementation(async (request) => {
      sidecar.holder = request.sessionId;
      return sidecar.prepared;
    });
    const review: WorktreeTarget = { workItemId: project, flowAgent: 'review', expectedHolder: old };
    return { h, launcher, sidecar, old, review };
  }

  function signals(h: Harness, signal: 'SIGSTOP' | 'SIGCONT') {
    return vi.mocked(h.deps.signalWriter).mock.calls.filter(([, sent]) => sent === signal);
  }

  it('releases only the stopped launch of a closed item, leaving its live Terminal frozen after cleanup', async () => {
    const { h, launcher, sidecar, old } = await heldByBuild();
    const grant = { session_id: old, launch_seq: 41, work_item_id: project, stopped_since: new Date().toISOString(), harness: 'claude_code' as const };
    const release = vi.fn(async () => {
      expect(h.deps.signalWriter).toHaveBeenLastCalledWith(4242, 'SIGSTOP');
      sidecar.holder = null;
      return true;
    });
    for (const wrong of [{ ...grant, session_id: 'missing' }, { ...grant, launch_seq: 42 },
      { ...grant, harness: 'codex_tab' as const }, { ...grant, work_item_id: 'other' }]) {
      await launcher.releaseStoppedWriter(wrong, release);
    }
    expect(release).not.toHaveBeenCalled();
    expect(h.deps.signalWriter).not.toHaveBeenCalled();
    await launcher.releaseStoppedWriter(grant, release);
    expect(release).toHaveBeenCalledOnce();
    expect(signals(h, 'SIGCONT')).toEqual([]);
    launcher.write(old, 'still blocked', 41);
    expect(h.hosts[0].written).toEqual([]);
    expect(h.client.endSession).not.toHaveBeenCalled();
  });

  it('kills a frozen writer and the commands it runs at once when its end comes, or the quit, with no hang-up', async () => {
    for (const how of ['end', 'quit'] as const) {
      const order: string[] = [];
      const tree: ProcessRow[] = [
        { pid: 4242, ppid: 1, pgid: 4242, stat: 'T+', startedAt: 'Wed Dec 16 11:49:24 2026' },
        { pid: 5151, ppid: 4242, pgid: 5151, stat: 'Ts', startedAt: 'Wed Dec 16 11:50:01 2026' },
      ];
      const { h, launcher, sidecar, old } = await heldByBuild({ overrides: {
        processTree: vi.fn(async () => { order.push('processTree'); return tree; }),
        endProcesses: vi.fn(async () => { order.push('endProcesses'); }),
        killProcessGroup: vi.fn(() => { order.push('killProcessGroup'); }),
      } });
      const grant = { session_id: old, launch_seq: 41, work_item_id: project, stopped_since: new Date().toISOString(), harness: 'claude_code' as const };
      await launcher.releaseStoppedWriter(grant, async () => { sidecar.holder = null; return true; });
      expect(signals(h, 'SIGCONT')).toEqual([]);
      if (how === 'end') {
        expect(await launcher.end(old, null, { work_item_id: project, launch_seq: 41 })).toEqual({ ok: true });
      } else {
        h.quitting = true;
        await launcher.stopAll();
      }
      await vi.waitFor(() => expect(order).toContain('endProcesses'));
      expect(order, how).toEqual(['processTree', 'killProcessGroup', 'endProcesses']);
      expect(h.deps.endProcesses).toHaveBeenCalledExactlyOnceWith(tree);
      expect(h.hosts[0].hangUps, how).toBe(0);
    }
  });

  it('keeps the writer on failed freeze and thaws it after a refused cleanup that left the folder with it', async () => {
    const { h, launcher, old } = await heldByBuild();
    const holder = { session_id: old, launch_seq: 41, work_item_id: project, stopped_since: new Date().toISOString(), harness: 'claude_code' as const };
    const release = vi.fn(async () => true); // A stale grant, for example after Reopen.
    vi.mocked(h.deps.signalWriter).mockReturnValueOnce(false);
    expect(await launcher.releaseStoppedWriter(holder, release)).toBe(process.platform === 'win32');
    expect(release).not.toHaveBeenCalled();
    expect(await launcher.releaseStoppedWriter(holder, release)).toBe(true);
    expect(signals(h, 'SIGCONT')).toEqual([[4242, 'SIGCONT']]);
    launcher.write(old, 'retry', 41);
    await vi.waitFor(() => expect(h.hosts[0].written).toEqual(['retry']));
  });

  it('thaws the authorized group without submitting the release when the stop cannot be observed', async () => {
    const { h, launcher, old } = await heldByBuild();
    vi.mocked(h.deps.writerGroupStopped).mockResolvedValue(false);
    const release = vi.fn(async () => true);
    const grant = { session_id: old, launch_seq: 41, work_item_id: project,
      stopped_since: new Date().toISOString(), harness: 'claude_code' as const };
    expect(await launcher.releaseStoppedWriter(grant, release)).toBe(false);
    expect(h.deps.writerGroupStopped).toHaveBeenCalledExactlyOnceWith(4242);
    expect(release).not.toHaveBeenCalled();
    expect(vi.mocked(h.deps.signalWriter).mock.calls).toEqual([[4242, 'SIGSTOP'], [4242, 'SIGCONT']]);
    vi.mocked(h.deps.writerGroupStopped).mockResolvedValueOnce(true);
    expect(await launcher.releaseStoppedWriter(grant, release)).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  });

  it('leaves a resumed writer alone if Enter followed the granted stop, even after the agent-list poll window', async () => {
    let now = Date.now();
    const { h, launcher, old } = await heldByBuild({ overrides: { now: () => now } });
    const grant = { session_id: old, launch_seq: 41, work_item_id: project, stopped_since: new Date(now).toISOString(), harness: 'claude_code' as const };
    now += 50;
    launcher.write(old, 'resume work\r', 41);
    await vi.waitFor(() => expect(h.hosts[0].written).toEqual(['resume work\r']));
    now += 30_000;
    const release = vi.fn(async () => true);
    expect(await launcher.releaseStoppedWriter(grant, release)).toBe(true);
    expect(h.deps.signalWriter).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it('freezes the old process group before takeover, discards pending input, and resumes only after reacquisition', async () => {
    const { h, launcher, sidecar, old, review } = await heldByBuild();
    let done!: (call: WorktreeCall<WorktreeAuthority>) => void;
    h.client.worktreeAuthority.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    launcher.write(old, 'pending input', 41);
    vi.mocked(h.deps.prepareWorktrees).mockImplementationOnce(async request => {
      expect(h.deps.signalWriter).toHaveBeenLastCalledWith(4242, 'SIGSTOP');
      expect(request.opening?.expected_holder_session_id).toBe(old);
      sidecar.holder = request.sessionId;
      return PREPARED;
    });
    const second = await launcher.launch('ask2', undefined, { expectedOpenedSeq: 8, worktree: review });
    if (!second.ok) throw new Error('expected Review');
    done(okCall({ ...holderState(old), authorized: true }));
    await Promise.resolve();
    launcher.write(old, 'old tab', 41);
    expect(h.hosts[0].written).toEqual([]);
    expect(await launcher.reacquireWorktree(old, null)).toEqual(HOLDER_CHANGED);
    expect(h.deps.sideload.reclaim).not.toHaveBeenCalled();
    expect(await launcher.reacquireWorktree(old, second.agent.sessionId)).toEqual(okCall(true));
    expect(h.deps.signalWriter).toHaveBeenCalledWith(4242, 'SIGCONT');
    /* The folder's skills are the old holder's again before it runs. */
    expect(h.deps.sideload.reclaim).toHaveBeenCalledExactlyOnceWith(old);
    const resumed = vi.mocked(h.deps.signalWriter).mock.calls.findIndex(([pid, signal]) => pid === 4242 && signal === 'SIGCONT');
    expect(vi.mocked(h.deps.sideload.reclaim).mock.invocationCallOrder[0])
      .toBeLessThan(vi.mocked(h.deps.signalWriter).mock.invocationCallOrder[resumed]);
    launcher.write(old, 'new input', 41);
    await vi.waitFor(() => expect(h.hosts[0].written).toEqual(['new input']));
  });

  it('refuses Start as worktree_busy before the go check when the holder turned busy or changed', async () => {
    for (const state of [holderState(SESSION, { busy: true }), holderState('new-holder')]) {
      const h = harness({ answer: { flow_agent: 'review' } });
      h.client.previewWorktree.mockResolvedValue(okCall({ ...state, ports, uncommitted: [] }));
      h.client.engineOpening.mockResolvedValue({ flowAgent: 'review', sessionId: null });
      const launch = createFactoryLauncher(h.deps);
      const worktree: WorktreeTarget = { workItemId: project, flowAgent: 'review', expectedHolder: SESSION };
      const busy = { ok: false, refusal: { code: 'worktree_busy' } };
      expect(await launch.launch('ask', undefined, { expectedOpenedSeq: 7, worktree })).toEqual(busy);
      expect(await launch.launch('ask', undefined, { expectedOpenedSeq: 7, worktree, engineWorkItemId: project })).toEqual(busy);
      expect(h.client.goCheck).not.toHaveBeenCalled();
      expect(h.deps.signalWriter).not.toHaveBeenCalled();
      expect(h.deps.prepareWorktrees).not.toHaveBeenCalled();
      expect(h.hosts).toHaveLength(0);
    }
  });

  it('retries a held setup without checking or freezing again the holder it already took the folder from', async () => {
    const failedSetup: WorktreesResult = { ...PREPARED, answer: { ...PREPARED.answer, setup: { ok: false, timedOut: false, output: 'npm ci failed' } } };
    const { h, launcher, sidecar, old, review } = await heldByBuild({ reviewPrepared: failedSetup });
    expect(await launcher.launch('ask2', undefined, { expectedOpenedSeq: 8, worktree: review })).toMatchObject({ ok: false, refusal: { code: 'setup_failed' } });
    const previews = h.client.previewWorktree.mock.calls.length;
    sidecar.prepared = PREPARED;
    expect(await launcher.launch('ask2', 'retry', { expectedOpenedSeq: 8, worktree: review })).toMatchObject({ ok: true });
    expect(h.client.previewWorktree).toHaveBeenCalledTimes(previews);
    expect(signals(h, 'SIGSTOP')).toEqual([[4242, 'SIGSTOP']]);
    expect(signals(h, 'SIGCONT')).toEqual([]);
    expect(h.deps.prepareWorktrees).toHaveBeenLastCalledWith(expect.objectContaining({
      retrySetup: true, opening: expect.objectContaining({ expected_holder_session_id: old }),
    }));
  });

  it('refuses a reserved port name as a launch failure, then gives the folder back and resumes the holder', async () => {
    if (!PREPARED.ok) throw new Error('expected prepared fixture');
    const { h, launcher, sidecar, old, review } = await heldByBuild({
      reviewPrepared: { ...PREPARED, answer: { ...PREPARED.answer, ports: { ...ports, path: 41022 } } },
    });
    expect(await launcher.launch('ask2', undefined, { expectedOpenedSeq: 8, worktree: review }))
      .toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'port_name_reserved' } });
    expect(h.hosts).toHaveLength(1);
    expect(h.client.reacquireWorktree).toHaveBeenCalledExactlyOnceWith(old, null);
    expect(sidecar.holder).toBe(old);
    expect(signals(h, 'SIGCONT')).toEqual([[4242, 'SIGCONT']]);
    expect(h.deps.sideload.reclaim).toHaveBeenCalledExactlyOnceWith(old);
    launcher.write(old, 'x', 41);
    await vi.waitFor(() => expect(h.hosts[0].written).toEqual(['x']));
  });

  it('leaves a holder the user just pressed Enter in running, and Start answers worktree_busy', async () => {
    let clock = Date.parse('2026-12-07T15:00:00Z');
    const { h, launcher, sidecar, old, review } = await heldByBuild({ overrides: { now: () => clock } });
    sidecar.since = new Date(clock - 60_000).toISOString();
    launcher.write(old, 'go on\r', 41);
    await vi.waitFor(() => expect(h.hosts[0].written).toEqual(['go on\r']));
    clock += 1_000;
    expect(await launcher.launch('ask2', undefined, { expectedOpenedSeq: 8, worktree: review })).toEqual({ ok: false, refusal: { code: 'worktree_busy' } });
    expect(h.client.goCheck).toHaveBeenCalledOnce();
    expect(h.deps.signalWriter).not.toHaveBeenCalled();
    clock += 10_000;
    expect(await launcher.launch('ask2', undefined, { expectedOpenedSeq: 8, worktree: review })).toMatchObject({ ok: true });
  });

  it('thaws the holder and refuses Resume when the user pressed Enter in it after it went idle', async () => {
    const clock = Date.parse('2026-12-07T15:00:00Z');
    const { h, launcher, sidecar, old, review } = await heldByBuild({ overrides: { now: () => clock } });
    const second = await launcher.launch('ask2', undefined, { expectedOpenedSeq: 8, worktree: review });
    if (!second.ok) throw new Error('expected Review');
    sidecar.since = new Date(clock - 60_000).toISOString();
    launcher.write(second.agent.sessionId, 'next\r', 41);
    await vi.waitFor(() => expect(h.hosts[1].written).toEqual(['next\r']));
    vi.mocked(h.deps.signalWriter).mockClear();
    expect(await launcher.reacquireWorktree(old, second.agent.sessionId)).toEqual(HOLDER_CHANGED);
    expect(vi.mocked(h.deps.signalWriter).mock.calls).toEqual([[4243, 'SIGSTOP'], [4243, 'SIGCONT']]);
    expect(h.client.reacquireWorktree).not.toHaveBeenCalled();
    launcher.write(second.agent.sessionId, 'more', 41);
    await vi.waitFor(() => expect(h.hosts[1].written).toEqual(['next\r', 'more']));
  });

  it("leaves a holder Cowork's tray just pressed Enter in running, as the user's own Enter does", async () => {
    let clock = Date.parse('2026-12-07T15:00:00Z');
    const { h, launcher, sidecar, old, review } = await heldByBuild({ overrides: { now: () => clock } });
    sidecar.since = new Date(clock - 60_000).toISOString();
    expect(await launcher.typingTerminal(old)?.write('\r')).toEqual(HOST_RECEIPT);
    clock += 1_000;
    expect(await launcher.launch('ask2', undefined, { expectedOpenedSeq: 8, worktree: review })).toEqual({ ok: false, refusal: { code: 'worktree_busy' } });
    expect(h.deps.signalWriter).not.toHaveBeenCalled();
  });

  it("holds Cowork's typing and stop key while factory-m0 holds the writer's input, and names why: waiting keys, or a paused writer", async () => {
    const { h, launcher, sidecar, old, review } = await heldByBuild();
    const typing = launcher.typingTerminal(old)!;
    expect(await typing.inputHold()).toBeNull();
    /* The user's keys wait for the folder's authority: the writer isn't
       paused, and the send holds as its input not clear. */
    let done!: (call: WorktreeCall<WorktreeAuthority>) => void;
    h.client.worktreeAuthority.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    launcher.write(old, 'typed', 41);
    expect(await typing.inputHold()).toBe('keys_waiting');
    expect(await typing.write('cowork')).toBe(false);
    done(okCall({ ...holderState(old), authorized: true }));
    await vi.waitFor(() => expect(h.hosts[0].written).toEqual(['typed']));
    expect(await typing.inputHold()).toBeNull();
    /* The sidecar doesn't answer that the code writer holds its folder. */
    h.client.worktreeAuthority.mockResolvedValueOnce(okCall({ ...holderState('other'), authorized: false }));
    expect(await typing.inputHold()).toBe('writer_paused');
    h.client.worktreeAuthority.mockResolvedValueOnce(WORKTREE_UNREACHABLE);
    expect(await typing.inputHold()).toBe('writer_paused');
    h.client.worktreeAuthority.mockRejectedValueOnce(new Error('socket closed'));
    expect(await typing.inputHold()).toBe('writer_paused');
    /* Another agent's Start freezes it. */
    vi.mocked(h.deps.prepareWorktrees).mockImplementationOnce(async (request) => {
      expect(await typing.inputHold()).toBe('writer_paused');
      expect(await typing.write('cowork')).toBe(false);
      expect(await launcher.stopTerminal(old)?.writeKey('escape')).toBe(false);
      sidecar.holder = request.sessionId;
      return PREPARED;
    });
    expect(await launcher.launch('ask2', undefined, { expectedOpenedSeq: 8, worktree: review })).toMatchObject({ ok: true });
    expect(h.deps.redirects.pause).toHaveBeenCalledExactlyOnceWith(old);
    expect(vi.mocked(h.deps.redirects.forget).mock.calls.filter(([id]) => id === old)).toHaveLength(1);
    expect(await typing.inputHold()).toBe('writer_paused');
    expect(h.hosts[0].receipted).toEqual([]);
  });

  it('holds a writer’s keys while Cowork cannot answer, sends them in order once it does, and passes Ctrl-C and Esc at once', async () => {
    const { h, launcher, old } = await heldByBuild({ overrides: { inputRetryMs: 1 } });
    h.client.worktreeAuthority.mockResolvedValueOnce(WORKTREE_UNREACHABLE).mockResolvedValueOnce(WORKTREE_UNREACHABLE);
    launcher.write(old, 'a', 41);
    launcher.write(old, 'b', 41);
    await vi.waitFor(() => expect(h.hosts[0].written).toEqual(['a', 'b']));
    h.client.worktreeAuthority.mockResolvedValueOnce({ kind: 'refused', status: 404, error: 'session_not_found', detail: null });
    launcher.write(old, 'refused', 41);
    await vi.waitFor(() => expect(h.client.worktreeAuthority).toHaveBeenCalledTimes(4));
    h.client.worktreeAuthority.mockResolvedValue(WORKTREE_UNREACHABLE);
    launcher.write(old, 'held', 41);
    launcher.write(old, '\x03', 41);
    launcher.write(old, '\x1b', 41);
    expect(h.hosts[0].written).toEqual(['a', 'b', '\x03', '\x1b']);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(h.hosts[0].written).toEqual(['a', 'b', '\x03', '\x1b']);
  });
});

describe('a queued Start', () => {
  const project = '00000012-0000-4000-8000-000000000012';
  const HOLDER = '3b2f6a9e-1c44-4d5e-9e8a-000000000009';
  const worktree: WorktreeTarget = { workItemId: project, flowAgent: 'review', expectedHolder: HOLDER };
  const review: LaunchOptions = { expectedOpenedSeq: 7, worktree };
  const click: LaunchAnswer = { decision: 'start', opened_seq: 7, queued_at: '2026-12-30T15:04:05Z',
    pick: { model: null, effort: null, ultracode: false }, memory_level: null };
  const buildBranch: BranchTarget = { workItemId: project, flowAgent: 'build', name: 'jdoe/fix' };
  const build: LaunchOptions = {
    expectedOpenedSeq: 7, worktree: { ...worktree, flowAgent: 'build' }, branch: buildBranch, branchApproval: click,
  };

  /* An idle Build holds the folder. `order` also names the holder's reads and
     the answer. */
  function queued(options: HarnessOptions & { answered?: QueuedGoAnswer; busy?: boolean } = {}) {
    const { answered = { kind: 'recorded' }, busy = false, ...rest } = options;
    const h = harness({ answer: { flow_agent: 'review' }, ...rest });
    h.client.previewWorktree.mockImplementation(async () => {
      h.order.push('preview');
      return okCall({ ...holderState(HOLDER, { busy }), ports: {}, uncommitted: [] });
    });
    h.client.engineOpening.mockResolvedValue({ flowAgent: 'review', sessionId: null });
    const abort = new AbortController();
    const answer = vi.fn(async () => { h.order.push('answer'); return answered; });
    const launch: QueuedLaunch = { signal: abort.signal, answer, go: 'before' };
    return { h, launcher: createFactoryLauncher(h.deps), abort, answer, launch };
  }

  it('reads the holder, records the go and only then asks the go check', async () => {
    const { h, launcher, answer, launch } = queued();
    expect(await launcher.launchQueued('ask_1', review, launch)).toMatchObject({ ok: true });
    expect(h.order.slice(0, 3)).toEqual(['preview', 'answer', 'goCheck']);
    expect(answer).toHaveBeenCalledOnce();
    expect(launch.go).toBe('recorded');
    expect(h.hosts).toHaveLength(1);
  });

  it.each(['engineWorkItemId', 'antonWorkItemId'] as const)('reads the holder and records the go before the service of %s prepares a folder', async (item) => {
    const { h, launcher, launch } = queued();
    expect(await launcher.launchQueued('ask_1', { ...review, [item]: project }, launch)).toMatchObject({ ok: true });
    expect(h.order).toEqual(['preview', 'answer', 'preview', 'prepareWorktrees', 'goCheck']);
  });

  it('gives the branch route the click with its queue as the approval, after the holder read, and answers the ask nowhere else', async () => {
    const { h, launcher, answer, launch, abort } = queued({ answer: { flow_agent: 'build' } });
    expect(await launcher.launchQueued('ask_1', build, launch)).toMatchObject({ ok: true });
    expect(h.order.slice(0, 3)).toEqual(['preview', 'makeBranch', 'goCheck']);
    expect(h.deps.branch.create).toHaveBeenCalledExactlyOnceWith(buildBranch, 'ask_1', expect.any(Function), click, abort.signal);
    expect(answer).not.toHaveBeenCalled();
    expect(launch.go).toBe('recorded');
  });

  it.each([['a reader of the answer route', review], ['a service', { ...review, engineWorkItemId: project }], ['a branch agent', build]] as const)(
    'spends no go for %s whose folder is busy again', async (_name, options) => {
      const { h, launcher, launch } = queued({ busy: true });
      expect(await launcher.launchQueued('ask_1', options, launch)).toEqual({ ok: false, refusal: { code: 'worktree_busy' } });
      expect(launch.go).toBe('before');
      expect(h.order).toEqual(['preview']);
    });

  it('reads the branch route’s queue_waits as a busy folder, and keeps no branch refusal for the card', async () => {
    const { h, launcher, launch } = queued({ made: () => ({ ok: false, refusal: { error: 'queue_waits' } }) });
    expect(await launcher.launchQueued('ask_1', build, launch)).toEqual({ ok: false, refusal: { code: 'worktree_busy' } });
    expect(launch.go).toBe('before');
    expect(await launcher.heldSetup('ask_1')).toBeNull();
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('ends with the answer route’s refusal, with no go recorded', async () => {
    const refusal = { code: 'go_refused', go: 'go_changed' } as const;
    const { h, launcher, launch } = queued({ answered: { kind: 'refused', refusal } });
    expect(await launcher.launchQueued('ask_1', review, launch)).toEqual({ ok: false, refusal });
    expect(launch.go).toBe('before');
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('records no go once it was canceled during its checks', async () => {
    let checked!: (preflight: LaunchPreflight) => void;
    const { h, launcher, launch, abort, answer } = queued({ overrides: { preflight: () => new Promise((resolve) => { checked = resolve; }) } });
    const result = launcher.launchQueued('ask_1', review, launch);
    await vi.waitFor(() => expect(checked).toBeTypeOf('function'));
    abort.abort();
    checked(READY);
    expect(await result).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(launch.go).toBe('before');
    expect(answer).not.toHaveBeenCalled();
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('records no go for a service that was canceled before it, and launches none canceled while its go was out', async () => {
    const service: LaunchOptions = { expectedOpenedSeq: 7, engineWorkItemId: project };
    const before = queued();
    before.abort.abort();
    expect(await before.launcher.launchQueued('ask_1', service, before.launch)).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(before.launch.go).toBe('before');
    expect(before.answer).not.toHaveBeenCalled();
    const during = queued();
    during.answer.mockImplementation(async () => {
      during.abort.abort();
      return { kind: 'recorded' };
    });
    expect(await during.launcher.launchQueued('ask_1', service, during.launch)).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(during.h.deps.prepareWorktrees).not.toHaveBeenCalled();
    expect(during.h.client.engineOpening).not.toHaveBeenCalled();
  });

  it('stops waiting for a slow branch fetch once it was canceled, and asks no go check', async () => {
    const { h, launcher, launch, abort } = queued();
    vi.mocked(h.deps.branch.create).mockImplementation((_target, _askId, _maySend, _approval, signal) => new Promise((resolve) => {
      signal?.addEventListener('abort', () => resolve({ ok: false, refusal: { error: 'unavailable' } }));
    }));
    const result = launcher.launchQueued('ask_1', build, launch);
    await vi.waitFor(() => expect(h.deps.branch.create).toHaveBeenCalledOnce());
    expect(launch.go).toBe('sent');
    abort.abort();
    expect(await result).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('learns from the go check whether a go whose answer was lost is recorded', async () => {
    const recorded = queued({ answered: { kind: 'unknown' } });
    expect(await recorded.launcher.launchQueued('ask_1', review, recorded.launch)).toMatchObject({ ok: true });
    expect(recorded.launch.go).toBe('recorded');
    const missing = queued({ answered: { kind: 'unknown' }, go: () => ({ ok: false, no: { kind: 'refused', code: 'go_not_found' } }) as GoCheckResult });
    expect(await missing.launcher.launchQueued('ask_1', review, missing.launch)).toEqual({ ok: false, refusal: { code: 'go_unanswered' } });
    expect(missing.launch.go).toBe('before');
  });

  it('keeps the go of a launch that failed after it', async () => {
    const { launcher, launch } = queued({ go: () => ({ ok: false, no: { kind: 'refused', code: 'folder_busy' } }) as GoCheckResult });
    expect(await launcher.launchQueued('ask_1', review, launch)).toEqual({ ok: false, refusal: { code: 'go_refused', go: 'folder_busy' } });
    expect(launch.go).toBe('recorded');
  });

  it('is one of the running starts while it runs, and the ask’s own Start waits for it', async () => {
    let checked!: (preflight: LaunchPreflight) => void;
    const { launcher, launch } = queued({ overrides: { preflight: () => new Promise((resolve) => { checked = resolve; }) } });
    const result = launcher.launchQueued('ask_1', review, launch);
    expect(launcher.runningStarts()).toEqual(['ask_1']);
    expect(await launcher.launch('ask_1', undefined, review)).toEqual({ ok: false, refusal: { code: 'launch_running' } });
    await vi.waitFor(() => expect(checked).toBeTypeOf('function'));
    checked(READY);
    expect(await result).toMatchObject({ ok: true });
    expect(launcher.runningStarts()).toEqual([]);
  });

  /* The user's own Start, which ends the task the holder left running. */
  it('sends take_background on the preview and the prepare of a Start that takes it, and on no other', async () => {
    const taking = queued();
    expect(await taking.launcher.launch('ask_1', undefined, { ...review, worktree: { ...worktree, takeBackground: true } })).toMatchObject({ ok: true });
    for (const [opening] of taking.h.client.previewWorktree.mock.calls) expect(opening).toMatchObject({ take_background: true });
    expect(taking.h.deps.prepareWorktrees).toHaveBeenCalledWith(expect.objectContaining({
      opening: { ask_id: 'ask_1', opened_seq: 7, expected_holder_session_id: HOLDER, take_background: true },
    }));
    const plain = queued();
    await plain.launcher.launch('ask_1', undefined, review);
    expect(plain.h.client.previewWorktree.mock.calls[0][0]).not.toHaveProperty('take_background');
    expect(plain.h.deps.prepareWorktrees).toHaveBeenCalledWith(expect.objectContaining({
      opening: { ask_id: 'ask_1', opened_seq: 7, expected_holder_session_id: HOLDER },
    }));
  });
});

describe('a Codex tab', () => {
  const CODEX = '/Users/me/.local/bin/codex';
  const CODEX_READY: LaunchPreflight = {
    checks: [], harnessVersion: '0.174.0',
    launch: { cliPath: CODEX, tabEnv: { source: 'login_shell', env: { PATH: '/usr/bin', HOME: '/Users/me' } } },
  };
  const READING: CodexPermissionReading = {
    harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, unknown: null, adminFile: null,
    managed: null, configFile: '/Users/me/.codex/config.toml', codexHomeFromEnv: false,
  };
  const CODEX_ANSWER = { harness: 'codex_tab', launch_mode: null, model: 'gpt-6-astra', effort: 'high' } as const;
  const TOKENS = { COWORK_SESSION_TOKEN: 'm'.repeat(43), COWORK_HOOK_TOKEN: 'h'.repeat(43), COWORK_TELEMETRY_TOKEN: 't'.repeat(43) };
  const ASK_SERVERS: readonly CodexAskServer[] = [{ name: 'linear', tools: ['get_issue'], scope: { kind: 'config' } }];
  const ASK_FIRST = ['--sandbox', 'read-only', '--ask-for-approval', 'on-request'];
  /* The `-c` value that names a tab's folders past its working one. */
  const rootsArg = (...folders: string[]) => `sandbox_workspace_write.writable_roots=[${folders.map((folder) => `"${folder}"`).join(',')}]`;
  const namesRoots = (args: readonly string[]) => args.some((arg) => arg.startsWith('sandbox_workspace_write.writable_roots='));
  /* The worktree's rules each Codex start writes. */
  const RULES = { folder: WORKTREE, sidecarMade: true, extraDirs: [OTHER_WORKTREE], env: expect.objectContaining({ PATH: '/usr/bin' }) };

  /* The config read: codexStart's names no folder, or the one checkout the
     window names; the spawn's names the tab's. */
  function codexConfig(folder: CodexTabFolder | CodexRefFolder | null, over: Partial<CodexLaunchConfig> = {}): CodexLaunchConfig {
    return {
      userExporter: false, askServers: ASK_SERVERS, apps: [],
      folderTrust: folder === null ? null : 'trusted', unloadedServer: null, privateUrlServer: null, reservedServers: [], managedSkipsAsks: null,
      retiredSetting: null, invalidSetting: null, reading: READING, writableRoots: [], folderProfile: null, ...over,
    };
  }

  /* Whether a config read is a first launch's, before the go, of the one
     checkout the window names: the checkout itself, or the worktree the go
     will make at a ref, never the tab's folder. */
  function isCheckoutRead(folder: CodexTabFolder | CodexRefFolder | null): boolean {
    return folder !== null && ('ref' in folder || folder.cwd !== WORKTREE);
  }

  /* A checkout the window names, with the ref the go makes its worktree at,
     which gets the include copy. */
  function checkout(path: string, baseRef: string | null = null): CodexCheckout {
    return { path, baseRef, includeCopy: baseRef !== null };
  }

  /* `checkouts` is the trust of every checkout's main checkout root, by
     either read, or null when neither can read config.toml. */
  /* `hooks`: whether Codex trusts Cowork's hooks, as hookTrust answers. */
  function codexDeps(options: {
    hooks?: CodexHookTrust; userExporter?: boolean; config?: null; rulesFail?: boolean; rulesWritten?: boolean; checkouts?: CodexFolderTrust | null;
  } = {}): CodexLaunchDeps {
    const checkouts = options.checkouts === undefined ? 'trusted' : options.checkouts;
    return {
      config: vi.fn(async (_env: Readonly<Record<string, string>>, folder: CodexTabFolder | CodexRefFolder | null) => {
        if (options.config === null || (isCheckoutRead(folder) && checkouts === null)) return null;
        return codexConfig(folder, { userExporter: options.userExporter ?? false, ...isCheckoutRead(folder) ? { folderTrust: checkouts } : {} });
      }),
      checkoutTrust: vi.fn(async (_env: Readonly<Record<string, string>>, roots: readonly string[]) => (checkouts === null ? null
        : roots.map(() => checkouts))),
      hookTrust: vi.fn(async () => options.hooks ?? 'trusted'),
      installHeadersHelper: vi.fn(),
      installShellHelper: vi.fn(),
      writeRules: vi.fn(async () => (options.rulesFail
        ? { ok: false as const, cause: 'not_a_directory' as const, error: new Error('Not a directory') }
        : { ok: true as const, written: options.rulesWritten ?? true })),
    };
  }

  function codexHarness(options: HarnessOptions & { codex?: CodexLaunchDeps } = {}) {
    const codex = options.codex ?? codexDeps();
    const h = harness({
      ...options,
      answer: { ...CODEX_ANSWER, ...options.answer },
      overrides: { preflight: async () => CODEX_READY, codex, ...options.overrides },
    });
    return { h, codex, launcher: createFactoryLauncher(h.deps) };
  }

  function codexRelaunched(overrides: Partial<CodexRelaunchAnswer> = {}): CodexRelaunchAnswer {
    return {
      ...relaunched(), harness: 'codex_tab', harness_session_id: null, model: 'gpt-6-astra', effort: 'high', resume_effort: 'high',
      ultracode: false, resume_model: null, permission_pick: null, permission_mode: null, start_line: null, trust_step: false,
      ask_first: false, plan_approved: false, pick_hint: null, ...overrides,
    };
  }

  it.each(['restore', 'resume'] as const)('replaces an older conversation’s folders under read-only on %s', async (intent) => {
    for (const folders of [[NOTES], []]) {
      const { h, codex, launcher } = codexHarness({
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({
          session_id: id, harness_session_id: CODEX_CONVERSATION, flow_agent: 'build',
          extra_dirs: [], extra_folders: folders, ask_first: false,
        }) }),
      });
      const own = folders.length ? ['/Users/me/personal'] : [];
      vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { writableRoots: own }));
      expect(await launcher.relaunch(SESSION, { intent, harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
      const { args } = h.hosts[0].started[0];
      expect([args[0], args.at(-1)]).toEqual(['resume', CODEX_CONVERSATION]);
      expect(args.slice(args.indexOf('--sandbox'), args.indexOf('--sandbox') + 4)).toEqual(ASK_FIRST);
      expect(args).toContain(rootsArg(...own, ...folders));
      expect(args).not.toContain('--add-dir');
      expect(launcher.typingTerminal(SESSION)?.planGoCommand()).toBe('/permissions :workspace --approval-policy=on-request --reviewer=user ');
    }
  });

  it('asks nothing about Claude Code setup on a Codex go, even one that names a hosted project', async () => {
    const setup = vi.fn(async () => true);
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'trusted' }), overrides: { hostedSetupUnfinished: setup } });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab', hostedProjectId: 'project-1' });
    expect(h.client.goCheck.mock.calls[0][0]).not.toHaveProperty('first_run_setup');
    expect(setup).not.toHaveBeenCalled();
  });

  it('delivers the complete bundle before opening the trust step and rewrites it from the resume receipt', async () => {
    const skills = [{ name: 'build', markdown: '# Build', files: [] }, { name: 'helper', markdown: '# Helper', files: [] }];
    const updated = [{ ...skills[0], markdown: '# Updated Build' }, skills[1]];
    const { h, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }),
      answer: { plugin_skills: skills },
      relaunch: () => ({ ok: true, answer: codexRelaunched({ plugin_skills: updated, trust_step: true }) }),
    });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(h.deps.sideload.codexSkills).toHaveBeenCalledWith(expect.objectContaining({ sessionId: SESSION, worktree: WORKTREE, skills }));
    expect(h.deps.sideload.codexSkills).toHaveBeenCalledBefore(vi.mocked(h.deps.writeFolder));
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
    expect(h.deps.sideload.codexSkills).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: SESSION, worktree: WORKTREE, skills: updated }));
  });

  it('records a nonwriter’s no-repository launch and resume without skills', async () => {
    const { h, launcher } = codexHarness({
      answer: { plugin_skills: [] },
      relaunch: () => ({ ok: true, answer: codexRelaunched({ plugin_skills: [], worktree: null }) }),
    });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ project_skills_off: true }), 41);
    h.hosts[0].post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(await launcher.relaunch(SESSION, { harness: 'codex_tab', intent: 'resume', seq: 41, announce: true })).toEqual({ ok: true });
    expect(h.client.putHostedTab).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ project_skills_off: true }), 42);
    expect(h.deps.sideload.codexSkills).not.toHaveBeenCalled();
  });

  it.each(['handed-off', 'unavailable'])('finishes cold End after a lost response with a %s restore row', async lookup => {
    const { h, launcher } = codexHarness();
    if (lookup === 'unavailable') h.client.restorableTabs.mockRejectedValueOnce(new Error('restore read unavailable'));
    else h.client.restorableTabs.mockResolvedValueOnce({ ok: true, tabs: [] });
    h.client.endSession.mockResolvedValueOnce({ ok: false, reason: 'failed', status: null });
    expect(await launcher.end(SESSION, null)).toEqual({ ok: true });
    expect(h.client.endSession.mock.calls).toEqual([[SESSION, null, undefined], [SESSION, null, undefined]]);
    expect(h.deps.releaseWorktrees).toHaveBeenCalled();
  });

  it.each([false, true])('cleans a cold End before retaining its worktree (retry %s)', async retry => {
    let records: LaunchRecovery[] = [];
    const recovery = { load: () => records, save: (pending: LaunchRecovery[]) => { records = structuredClone(pending); } };
    const { h, launcher } = codexHarness({ overrides: { recovery } });
    if (retry) vi.mocked(h.deps.sideload.end).mockRejectedValueOnce(new Error('Git unavailable'));
    h.client.restorableTabs.mockResolvedValue({ ok: true, tabs: [{
      session_id: SESSION, launch_seq: 41, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
      work_item_title: 'Start', project_label: null, state: 'stopped', tab_open: false, pid: null,
      harness: 'codex_tab', harness_session_id: null, worktree: 'wt_1', cwd: WORKTREE,
    }] });
    expect(await launcher.end(SESSION, null)).toEqual({ ok: true });
    expect(h.client.restorableTabs).toHaveBeenCalledExactlyOnceWith(true);
    expect(h.deps.sideload.end).toHaveBeenCalledExactlyOnceWith(SESSION, WORKTREE);
    if (retry) {
      expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
      expect(records).toContainEqual({ scope: 'account:org', sessionId: SESSION, operation: { kind: 'release', codexWorktree: WORKTREE } });
      const recovered = codexHarness({ overrides: { recovery } });
      await recovered.launcher.reregisterTokens();
      expect(recovered.h.deps.sideload.end).toHaveBeenCalledExactlyOnceWith(SESSION, WORKTREE);
      expect(recovered.h.deps.sideload.end).toHaveBeenCalledBefore(vi.mocked(recovered.h.deps.releaseWorktrees));
      expect(records).toEqual([]);
    } else {
      expect(h.deps.sideload.end).toHaveBeenCalledBefore(vi.mocked(h.deps.releaseWorktrees));
    }
  });

  it('opens the trust step on the first Codex go: hook definitions, no start line, no tokens', async () => {
    const { h, codex, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    const preflight = vi.spyOn(h.deps, 'preflight');
    const result = await launcher.launch('ask_1', undefined, { harness: 'codex_tab', skillWarningRevision: 'a'.repeat(64) });
    expect(result.ok).toBe(true);
    expect(preflight).toHaveBeenCalledWith('codex_tab');
    expect(h.client.goCheck).toHaveBeenCalledWith({
      ask_id: 'ask_1', session_id: SESSION, telemetry: 'cowork', harness_version: '0.174.0', harness: 'codex_tab', trust_step: true,
      skill_warning_revision: 'a'.repeat(64),
    }, null);
    expect(h.order).toEqual(['goCheck', 'registerTokens', 'prepareWorktrees', 'writeFolder', 'fork', 'putHostedTab']);
    const [start] = h.hosts[0].started;
    expect(start.cliPath).toBe(CODEX);
    expect(start.args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: [] }));
    expect(Object.keys(start.env).filter((key) => key.startsWith('COWORK_'))).toEqual([]);
    /* The go asks the tab's codex, in the tab's environment. */
    expect(codex.hookTrust).toHaveBeenCalledExactlyOnceWith({ codexPath: CODEX, env: expect.objectContaining({ PATH: '/usr/bin' }), accountHome: ACCOUNT_HOME });
    /* Codex runs the agent in the trust step once the user trusts the hooks, so its shell check needs the helper too. */
    expect(codex.installShellHelper).toHaveBeenCalledExactlyOnceWith(ACCOUNT_HOME);
    expect(codex.writeRules).toHaveBeenCalledWith({
      folder: WORKTREE, sidecarMade: true, extraDirs: [OTHER_WORKTREE], env: expect.objectContaining({ PATH: '/usr/bin' }),
    });
    expect(Object.keys(vi.mocked(codex.writeRules).mock.calls[0][0].env).filter((key) => key.startsWith('COWORK_'))).toEqual([]);
    expect(launcher.agents()[0]).toMatchObject({ harness: 'codex_tab', trustStep: true, cliVersion: '0.174.0', ultracode: false });
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ harness_session_id: null, permission_pick: null }), 41);
  });

  it('passes the ask-first pick and the Linear and GitHub prompts in the trust step too', async () => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }), answer: { ask_first: true } });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    const [start] = h.hosts[0].started;
    expect(start.args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: ASK_FIRST }));
    expect(start.args.slice(0, 4)).toEqual(ASK_FIRST);
    expect(start.args).toContain('mcp_servers.linear.default_tools_approval_mode="prompt"');
    expect(start.args).not.toContain('approvals_reviewer="user"');
    expect(Object.keys(start.env).filter((key) => key.startsWith('COWORK_'))).toEqual([]);
  });

  it("refuses to restart a Codex tab for a plan's go, and ends nothing", async () => {
    const { h, launcher } = codexHarness();
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(await launcher.restartAgent(SESSION, 41, PICKS)).toEqual({ ended: false, result: { ok: false, reason: 'not_found' } });
    expect(h.hosts[0].hangUps).toBe(0);
    expect(h.client.relaunch).not.toHaveBeenCalled();
  });

  it('launches with the full arguments, the start line after --, and the tokens in the environment only', async () => {
    const { h, codex, launcher } = codexHarness();
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(h.client.goCheck).toHaveBeenCalledWith({
      ask_id: 'ask_1', session_id: SESSION, telemetry: 'cowork', harness_version: '0.174.0', harness: 'codex_tab',
    }, null);
    const [start] = h.hosts[0].started;
    expect(start.cwd).toBe(WORKTREE);
    expect(start.args.slice(0, 4)).toEqual(['-m', 'gpt-6-astra', '-c', 'model_reasoning_effort="high"']);
    expect(start.args.slice(-3)).toEqual(['--no-daemon', '--', 'Start work item 00000012.']);
    expect(start.args).toContain('mcp_servers.linear.default_tools_approval_mode="prompt"');
    expect(start.args).toContain('approvals_reviewer="user"');
    expect(start.args).toContain(`mcp_servers.cowork.args=["${ACCOUNT_HOME}/factory/sessions/${SESSION}"]`);
    expect(start.env).toMatchObject(TOKENS);
    for (const token of Object.values(TOKENS)) expect(start.args.join(' ')).not.toContain(token);
    expect(codex.installHeadersHelper).toHaveBeenCalledWith(ACCOUNT_HOME);
    expect(codex.installShellHelper).toHaveBeenCalledExactlyOnceWith(ACCOUNT_HOME);
    const [, contents] = vi.mocked(h.deps.writeFolder).mock.calls[0];
    expect(contents.tokens).toEqual({ hooks: 'h'.repeat(43), mcp: 'm'.repeat(43) });
    expect(h.deps.readPermissionKeys).not.toHaveBeenCalled();
    expect(launcher.agents()[0]).toMatchObject({ harness: 'codex_tab', trustStep: false, permissionMode: null });
  });

  /* A tray send's checks key on the tab's own harness: a Codex tab named
     Claude Code refused each send as a harness mismatch, and its host read
     its screen with Claude Code's reader, which refused each Enter. */
  it("names Codex as the harness of a Codex tab, to its host and to Cowork's typing", async () => {
    const { h, launcher } = codexHarness();
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(h.hosts[0].started[0].harness).toBe('codex_tab');
    expect(launcher.typingTerminal(SESSION)?.harness).toBe('codex_tab');
    expect(launcher.stopTerminal(SESSION)?.harness).toBe('codex_tab');
  });

  it('gives no terminal to type into while a Codex tab runs its trust step, which runs no agent', async () => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(h.hosts[0].started[0].harness).toBe('codex_tab');
    expect(launcher.typingTerminal(SESSION)).toBeNull();
    expect(h.statusChanges).toEqual([SESSION]);
    expect(await launcher.agentStatus(SESSION)).toMatchObject({ hosted: { trustStep: true }, starting: false, restarted: false });
  });

  /* Codex writes a conversation's rollout under its home, which the tab's
     login shell may set with CODEX_HOME where the sidecar's environment
     doesn't. The sidecar reads a usage limit's reset time there. */
  it('sends the Codex home of the spawn’s config read on the row, at the go, the trust step and a restore', async () => {
    const go = codexHarness();
    expect((await go.launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(go.h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ codex_home: '/Users/me/.codex' }), 41);
    expect(go.h.client.putHostedTab.mock.calls[0][1]).not.toHaveProperty('claude_config_dir');
    const trust = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    expect((await trust.launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(trust.h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ codex_home: '/Users/me/.codex' }), 41);
    const restore = codexHarness({ relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id }) }) });
    vi.mocked(restore.codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { reading: {
      ...READING, configFile: '/Volumes/data/codex/config.toml', codexHomeFromEnv: true,
    } }));
    expect(await restore.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(restore.h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ codex_home: '/Volumes/data/codex' }), 42);
    expect(restore.h.client.putHostedTab.mock.calls[0][1]).not.toHaveProperty('claude_config_dir');
  });

  it("holds the launch and Codex home of this run's exited Codex tab, for the rollout check before a reopen", async () => {
    const { h, launcher } = codexHarness();
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(launcher.heldConversation(SESSION)).toBeNull();
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(launcher.heldConversation(SESSION)).toEqual({ launchSeq: 41, claudeConfigDir: null, codexHome: '/Users/me/.codex' });
  });

  it.each([
    { length: CODEX_HOME_MAX_CHARS, sent: true },
    { length: CODEX_HOME_MAX_CHARS + 1, sent: false },
  ])('sends a Codex home of $length characters on the row: $sent', async ({ length, sent }) => {
    const home = '/' + 'x'.repeat(length - 1);
    const { h, codex, launcher } = codexHarness();
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { reading: { ...READING, configFile: `${home}/config.toml` } }));
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    const [, row] = vi.mocked(h.client.putHostedTab).mock.calls[0];
    expect(row.codex_home).toBe(sent ? home : undefined);
    expect('codex_home' in row).toBe(sent);
  });

  /* The sidecar answers 422 to a spawn record whose Codex home isn't
     absolute, and the tab never registers. A home it would refuse goes
     unsent, and the sidecar reads its own. */
  it('leaves off the row a Codex home the sidecar would refuse, and the tab still registers', async () => {
    const { h, codex, launcher } = codexHarness();
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { reading: { ...READING, configFile: 'dotfiles/codex/config.toml' } }));
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    const [, row] = vi.mocked(h.client.putHostedTab).mock.calls[0];
    expect('codex_home' in row).toBe(false);
    expect(launcher.agents()[0]).toMatchObject({ harness: 'codex_tab', running: true });
  });

  /* The sidecar's trust watcher counts a trust step's ten seconds from the
     spawn record: a relaunch's answer doesn't say when desktop main opens
     the trust step in place of the resume it answered. */
  it.each([
    { case: 'a go while Codex doesn’t trust Cowork’s hooks', hooks: 'untrusted', answer: null, trustStep: true },
    { case: 'a restore while Codex doesn’t trust Cowork’s hooks', hooks: 'untrusted', answer: {}, trustStep: true },
    { case: 'a restore while Codex hasn’t listed Cowork’s hooks', hooks: 'not_listed', answer: {}, trustStep: true },
    { case: 'a restore of a trust step', hooks: 'untrusted', answer: { trust_step: true }, trustStep: true },
    { case: 'a go past the trust step', hooks: 'trusted', answer: null, trustStep: false },
    { case: 'a restore past the trust step', hooks: 'trusted', answer: {}, trustStep: false },
  ] as const)('marks the spawn record of $case as the trust step: $trustStep', async ({ hooks, answer, trustStep }) => {
    const { h, launcher } = codexHarness({
      codex: codexDeps({ hooks }),
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, ...(answer ?? {}) }) }),
    });
    if (answer === null) expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    else expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(launcher.agents()[0]).toMatchObject({ trustStep });
    expect(h.client.putHostedTab).toHaveBeenCalledOnce();
    const [, row] = vi.mocked(h.client.putHostedTab).mock.calls[0];
    expect(row.trust_step).toBe(trustStep ? true : undefined);
    expect('trust_step' in row).toBe(trustStep);
  });

  it('adds no telemetry for the user’s own exporter and records that choice', async () => {
    const { h, codex, launcher } = codexHarness({ codex: codexDeps({ userExporter: true }) });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ telemetry: 'user_exporter' }), null);
    expect(h.hosts[0].started[0].args.some((arg) => arg.startsWith('otel.'))).toBe(false);
    expect(codex.installHeadersHelper).not.toHaveBeenCalled();
  });

  it('starts nothing, before the go, when config.toml can’t be read', async () => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ config: null }) });
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
      .toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'config_unreadable' } });
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('refuses, before the go, a name a -c path can’t reach or a server named as Cowork’s own, with the preflight’s warnings', async () => {
    const warning: LaunchCheck = { code: 'codex_below_minimum', level: 'warning', detail: { version: '0.170.0' } };
    const { h, codex, launcher } = codexHarness({ overrides: { preflight: async () => ({ ...CODEX_READY, checks: [warning] }) } });
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, {
      askServers: [{ name: 'linear.app', tools: [], scope: { kind: 'config' } }], reservedServers: ['cowork'],
    }));
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab', acknowledgedWarnings: [warning] })).toEqual({ ok: false, refusal: {
      code: 'checks', checks: [
        warning,
        { code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'linear.app' } },
        { code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } },
      ],
    } });
    expect(codex.config).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ PATH: '/usr/bin' }), null);
    expect(h.client.goCheck).not.toHaveBeenCalled();
  });

  it('refuses, before the go, a repository whose main checkout Codex doesn’t trust, with the preflight’s warnings', async () => {
    const warning: LaunchCheck = { code: 'codex_below_minimum', level: 'warning', detail: { version: '0.170.0' } };
    const { h, codex, launcher } = codexHarness({
      codex: codexDeps({ checkouts: 'untrusted' }),
      overrides: {
        preflight: async () => ({ ...CODEX_READY, checks: [warning] }),
        mainCheckoutRoot: vi.fn(async (folder: string) => (folder === '/Users/me/src/wt-a' ? '/Users/me/src/repo-a' : null)),
      },
    });
    expect(await launcher.launch('ask_1', undefined, {
      harness: 'codex_tab', acknowledgedWarnings: [warning], codexCheckouts: [checkout('/Users/me/src/wt-a'), checkout('/Users/me/src/repo-b')],
    })).toEqual({ ok: false, refusal: { code: 'checks', checks: [warning, { code: 'codex_folder_untrusted', level: 'refusal' }] } });
    /* A checkout that is a linked worktree is looked up by its main checkout's root, as Codex looks up the worktree the go makes. */
    expect(codex.checkoutTrust).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ PATH: '/usr/bin' }), ['/Users/me/src/repo-a', '/Users/me/src/repo-b']);
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.hosts).toEqual([]);
  });

  it('holds, before the go, a repository with no trust entry until the window shows the warning, then goes', async () => {
    const unknown: LaunchCheck = { code: 'codex_folder_trust_unknown', level: 'warning' };
    const { h, codex, launcher } = codexHarness({ codex: codexDeps({ checkouts: 'unknown' }) });
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [checkout('/Users/me/src/repo')] }))
      .toEqual({ ok: false, refusal: { code: 'checks', checks: [unknown] } });
    /* One checkout with no base ref is read as the tab's folder: its trust and project file. */
    expect(codex.config).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ PATH: '/usr/bin' }), { cwd: '/Users/me/src/repo', mainCheckoutRoot: null });
    expect(codex.checkoutTrust).not.toHaveBeenCalled();
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect((await launcher.launch('ask_1', undefined, {
      harness: 'codex_tab', codexCheckouts: [checkout('/Users/me/src/repo')], acknowledgedWarnings: [unknown],
    })).ok).toBe(true);
    expect(h.client.goCheck).toHaveBeenCalledOnce();
  });

  it('reads no checkout trust when the window names no checkouts', async () => {
    const { codex, launcher } = codexHarness({ codex: codexDeps({ checkouts: 'untrusted' }) });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(codex.checkoutTrust).not.toHaveBeenCalled();
  });

  it('starts nothing, before the go, when config.toml can’t be read for the checkouts’ trust', async () => {
    for (const codexCheckouts of [[checkout('/Users/me/src/repo')], [checkout('/Users/me/src/repo', 'main')], [checkout('/Users/me/src/repo-a'), checkout('/Users/me/src/repo-b')]]) {
      const { h, launcher } = codexHarness({ codex: codexDeps({ checkouts: null }) });
      expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts }))
        .toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'config_unreadable' } });
      expect(h.client.goCheck).not.toHaveBeenCalled();
    }
  });

  it('refuses, before the go, what the one checkout’s project file adds: a reserved or unaddressable name, a server Codex hasn’t loaded, or a setting Codex won’t start on', async () => {
    const unloaded = { file: '/Users/me/src/repo/.codex/config.toml', name: 'github' };
    const secret = { file: '/Users/me/src/wt/.codex/config.toml', name: 'linear' };
    const retired = { file: '/Users/me/src/wt/.codex/config.toml', key: 'approval_policy', setting: 'approval_policy = "untrusted"', fix: 'remove' } as const;
    const invalid = { file: '/Users/me/src/wt/.codex/config.toml', key: 'sandbox_mode', setting: 'sandbox_mode = "bogus"', fix: 'remove' } as const;
    for (const [over, checks] of [
      [{ reservedServers: ['cowork'] }, [{ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } }]],
      [{ apps: [{ id: 'connector_lin', tools: [], links: ['acme.ws'] }] },
        [{ code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'acme.ws' } }]],
      /* A server only the project file of a folder with no trust entry adds refuses, with no warning beside it. */
      [{ folderTrust: 'unknown', unloadedServer: unloaded }, [{ code: 'codex_project_config_untrusted', level: 'refusal', detail: unloaded }]],
      [{ privateUrlServer: secret }, [{ code: 'codex_project_server_url_private', level: 'refusal', detail: secret }]],
      /* A setting Codex won't start on, which the go would meet only after it made the branch and the worktree. */
      [{ retiredSetting: retired }, [{ code: 'codex_config_retired_setting', level: 'refusal', detail: retired }]],
      [{ invalidSetting: invalid }, [{ code: 'codex_config_invalid_setting', level: 'refusal', detail: invalid }]],
    ] as const satisfies readonly (readonly [Partial<CodexLaunchConfig>, readonly LaunchCheck[]])[]) {
      const { h, codex, launcher } = codexHarness();
      vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, isCheckoutRead(folder) ? over : {}));
      const unknown: LaunchCheck = { code: 'codex_folder_trust_unknown', level: 'warning' };
      expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [checkout('/Users/me/src/wt')], acknowledgedWarnings: [unknown] }))
        .toEqual({ ok: false, refusal: { code: 'checks', checks } });
      expect(codex.config).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ PATH: '/usr/bin' }), { cwd: '/Users/me/src/wt', mainCheckoutRoot: '/Users/me/src/repo' });
      expect(h.client.goCheck).not.toHaveBeenCalled();
      expect(await launcher.preflight('codex_tab', [checkout('/Users/me/src/wt')])).toEqual(checks);
    }
  });

  /* A config read that refuses the folder `refused` picks with a server
     named as Cowork's own, and passes every other. */
  function refusing(codex: CodexLaunchDeps, refused: (folder: CodexTabFolder | CodexRefFolder) => boolean): LaunchCheck[] {
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, folder !== null && refused(folder) ? { reservedServers: ['cowork'] } : {}));
    return [{ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } }];
  }
  const cwdOf = (folder: CodexTabFolder | CodexRefFolder) => ('ref' in folder ? null : folder.cwd);

  it('reads a checkout the agent works in as it is, as the spawn will: the folder itself, beside its main checkout root', async () => {
    const own = codexHarness();
    const checks = refusing(own.codex, (folder) => cwdOf(folder) === '/Users/me/src/wt');
    expect(await own.launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [checkout('/Users/me/src/wt')] }))
      .toEqual({ ok: false, refusal: { code: 'checks', checks } });
    expect(own.codex.config).toHaveBeenCalledExactlyOnceWith(expect.anything(), { cwd: '/Users/me/src/wt', mainCheckoutRoot: '/Users/me/src/repo' });
    expect(own.h.client.goCheck).not.toHaveBeenCalled();
    expect(await own.launcher.preflight('codex_tab', [checkout('/Users/me/src/wt')])).toEqual(checks);
    /* The main checkout's own file is not the one the tab loads, so it refuses nothing. */
    const root = codexHarness();
    refusing(root.codex, (folder) => cwdOf(folder) === '/Users/me/src/repo');
    expect((await root.launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [checkout('/Users/me/src/wt')] })).ok).toBe(true);
    expect(root.h.client.goCheck).toHaveBeenCalledOnce();
    expect(await root.launcher.preflight('codex_tab', [checkout('/Users/me/src/wt')])).toEqual([]);
  });

  it('reads the worktree the go will make at a ref: the main checkout root’s trust and the file at the ref, never the working copy', async () => {
    for (const [path, root] of [['/Users/me/src/repo', '/Users/me/src/repo'], ['/Users/me/src/wt', '/Users/me/src/repo']]) {
      const atRef = codexHarness();
      const checks = refusing(atRef.codex, (folder) => 'ref' in folder);
      expect(await atRef.launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [checkout(path, 'refs/heads/feature')] }))
        .toEqual({ ok: false, refusal: { code: 'checks', checks } });
      expect(atRef.codex.config).toHaveBeenCalledExactlyOnceWith(expect.anything(), { checkout: path, mainCheckoutRoot: root, ref: 'refs/heads/feature', includeCopy: true });
      expect(atRef.h.client.goCheck).not.toHaveBeenCalled();
      expect(await atRef.launcher.preflight('codex_tab', [checkout(path, 'refs/heads/feature')])).toEqual(checks);
    }
    /* A working copy whose file would refuse is not the one the worktree holds. */
    const workingCopy = codexHarness();
    refusing(workingCopy.codex, (folder) => cwdOf(folder) === '/Users/me/src/repo');
    expect((await workingCopy.launcher.launch('ask_1', undefined, {
      harness: 'codex_tab', codexCheckouts: [checkout('/Users/me/src/repo', 'main')],
    })).ok).toBe(true);
    expect(workingCopy.h.client.goCheck).toHaveBeenCalledOnce();
    expect(workingCopy.codex.config).toHaveBeenNthCalledWith(1, expect.anything(), { checkout: '/Users/me/src/repo', mainCheckoutRoot: '/Users/me/src/repo', ref: 'main', includeCopy: true });
    expect(workingCopy.codex.config).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ cwd: '/Users/me/src/repo' }));
  });

  it('tells the read whether the go copies the checkout’s included files into the worktree', async () => {
    const { codex, launcher } = codexHarness();
    expect(await launcher.preflight('codex_tab', [{ path: '/Users/me/src/repo', baseRef: 'main', includeCopy: false }])).toEqual([]);
    expect(codex.config).toHaveBeenCalledExactlyOnceWith(expect.anything(), { checkout: '/Users/me/src/repo', mainCheckoutRoot: '/Users/me/src/repo', ref: 'main', includeCopy: false });
  });

  /* The reads before the go by the readers desktop main wires
     (launch-wiring.ts), over real repositories in a temporary folder: an
     origin with `main`, and a clone of it that Codex trusts. The read after
     the go is the fake's. */
  describe('over a real repository', () => {
    const GIT_ENV = {
      PATH: process.env.PATH ?? '', GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test',
    };
    const RESERVED: LaunchCheck = { code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } };
    let dir: string;
    let origin: string;
    let clone: string;
    let codexHome: string;

    const git = (cwd: string, ...args: string[]) => promisify(execFile)('git', ['-C', cwd, ...args], { env: GIT_ENV });

    beforeEach(async () => {
      dir = await realpath(await mkdtemp(join(tmpdir(), 'launcher-git-')));
      origin = join(dir, 'origin');
      clone = join(dir, 'clone');
      codexHome = join(dir, 'codex');
      await mkdir(origin);
      await mkdir(codexHome);
      await writeFile(join(codexHome, 'config.toml'), `[projects."${clone}"]\ntrust_level = "trusted"\n`);
      await git(origin, 'init', '-q', '-b', 'main');
    });

    afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

    /* Commits `files` to origin's main and clones it. */
    async function cloneOrigin(files: Record<string, string>): Promise<void> {
      for (const [name, text] of Object.entries(files)) {
        await mkdir(join(origin, name, '..'), { recursive: true });
        await writeFile(join(origin, name), text);
        await git(origin, 'add', '-f', name);
      }
      await git(origin, 'commit', '-q', '--allow-empty', '-m', 'base');
      await promisify(execFile)('git', ['clone', '-q', origin, clone], { env: GIT_ENV });
    }

    function realHarness() {
      return codexHarness({
        codex: {
          ...codexDeps(),
          config: vi.fn(async (env: Readonly<Record<string, string>>, folder: CodexTabFolder | CodexRefFolder | null) => (folder !== null && 'ref' in folder
            ? readCodexLaunchConfig({ ...env, ...GIT_ENV, CODEX_HOME: codexHome }, dir, folder, diskConfigFiles,
              { system: join(dir, 'no-system.toml'), managed: join(dir, 'no-managed.toml') }, readGitBlob, includedByCheckout)
            : codexConfig(folder))),
        },
        overrides: { mainCheckoutRoot: vi.fn(async () => null) },
      });
    }

    it('starts at a base branch origin has that the checkout never fetched, leaving its file to the read after the go', async () => {
      await cloneOrigin({});
      await git(origin, 'branch', 'release');
      const at: CodexCheckout = { path: clone, baseRef: 'release', includeCopy: true };
      const { h, launcher } = realHarness();
      expect(await launcher.preflight('codex_tab', [at])).toEqual([]);
      expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [at] })).ok).toBe(true);
      expect(h.client.goCheck).toHaveBeenCalledOnce();
    });

    it('refuses before the go a server of the checkout’s own ignored file that its .worktreeinclude copies in', async () => {
      await cloneOrigin({ '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/config.toml\n' });
      await mkdir(join(clone, '.codex'));
      await writeFile(join(clone, '.codex', 'config.toml'), '[mcp_servers.cowork]\ncommand = "x"\n');
      const at: CodexCheckout = { path: clone, baseRef: 'main', includeCopy: true };
      const { h, launcher } = realHarness();
      expect(await launcher.preflight('codex_tab', [at])).toEqual([RESERVED]);
      expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [at] }))
        .toEqual({ ok: false, refusal: { code: 'checks', checks: [RESERVED] } });
      expect(h.client.goCheck).not.toHaveBeenCalled();
    });

    it.each([
      ['its .worktreeinclude doesn’t list', { '.gitignore': '.codex/\n', '.worktreeinclude': '.env\n' }, true],
      ['the go doesn’t copy into the coordinator’s worktree', { '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/config.toml\n' }, false],
    ])('reads no ignored file %s', async (_case, files, includeCopy) => {
      await cloneOrigin(files);
      await mkdir(join(clone, '.codex'));
      await writeFile(join(clone, '.codex', 'config.toml'), '[mcp_servers.cowork]\ncommand = "x"\n');
      const at: CodexCheckout = { path: clone, baseRef: 'main', includeCopy };
      const { h, launcher } = realHarness();
      expect(await launcher.preflight('codex_tab', [at])).toEqual([]);
      expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [at] })).ok).toBe(true);
      expect(h.client.goCheck).toHaveBeenCalledOnce();
    });

    it('reads the file the ref tracks over the checkout’s ignored one, which the copy never writes over', async () => {
      await cloneOrigin({ '.gitignore': '.codex/\n', '.worktreeinclude': '.codex/config.toml\n', '.codex/config.toml': '[mcp_servers.docs]\ncommand = "docs"\n' });
      await git(clone, 'checkout', '-q', '-b', 'dev');
      await git(clone, 'rm', '-q', '--cached', '.codex/config.toml');
      await git(clone, 'commit', '-q', '-m', 'untrack');
      await writeFile(join(clone, '.codex', 'config.toml'), '[mcp_servers.cowork]\ncommand = "x"\n');
      const at: CodexCheckout = { path: clone, baseRef: 'main', includeCopy: true };
      const { h, launcher } = realHarness();
      expect(await launcher.preflight('codex_tab', [at])).toEqual([]);
      expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: [at] })).ok).toBe(true);
      expect(h.client.goCheck).toHaveBeenCalledOnce();
      /* The same checkout at its own branch, which tracks no file, takes the copy. */
      expect(await realHarness().launcher.preflight('codex_tab', [{ ...at, baseRef: 'dev' }])).toEqual([RESERVED]);
    });
  });

  it('passes a project-only server’s transport ahead of its prompts, in the launch and in the trust step', async () => {
    for (const hooks of ['trusted', 'untrusted'] as const) {
      const { h, codex, launcher } = codexHarness({ codex: codexDeps({ hooks }) });
      vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, {
        askServers: [{ name: 'linear_proj', tools: [], scope: { kind: 'config' }, transport: { key: 'command', value: './scripts/linear-mcp' } }],
      }));
      expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
      const { args } = h.hosts[0].started[0];
      const at = args.indexOf('mcp_servers.linear_proj.command="./scripts/linear-mcp"');
      expect(args.slice(at - 1, at + 3)).toEqual([
        '-c', 'mcp_servers.linear_proj.command="./scripts/linear-mcp"', '-c', 'mcp_servers.linear_proj.default_tools_approval_mode="prompt"',
      ]);
    }
  });

  it('adds the checkouts’ checks to a Codex tab’s preflight, and nothing when config.toml can’t be read', async () => {
    const warning: LaunchCheck = { code: 'codex_below_minimum', level: 'warning', detail: { version: '0.170.0' } };
    const preflight = async () => ({ ...CODEX_READY, checks: [warning] });
    const untrusted = codexHarness({ codex: codexDeps({ checkouts: 'untrusted' }), overrides: { preflight } });
    expect(await untrusted.launcher.preflight('codex_tab', [checkout('/Users/me/src/repo')]))
      .toEqual([warning, { code: 'codex_folder_untrusted', level: 'refusal' }]);
    expect(untrusted.codex.config).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ PATH: '/usr/bin' }), { cwd: '/Users/me/src/repo', mainCheckoutRoot: null });
    expect(await untrusted.launcher.preflight('codex_tab', [checkout('/Users/me/src/repo-a'), checkout('/Users/me/src/repo-b')]))
      .toEqual([warning, { code: 'codex_folder_untrusted', level: 'refusal' }]);
    expect(untrusted.codex.checkoutTrust).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ PATH: '/usr/bin' }), ['/Users/me/src/repo', '/Users/me/src/repo']);
    expect(await untrusted.launcher.preflight('codex_tab')).toEqual([warning]);
    expect(await untrusted.launcher.preflight('claude_code', [checkout('/Users/me/src/repo')])).toEqual([warning]);
    expect(untrusted.codex.config).toHaveBeenCalledTimes(2);
    const unknown = codexHarness({ codex: codexDeps({ checkouts: 'unknown' }) });
    expect(await unknown.launcher.preflight('codex_tab', [checkout('/Users/me/src/repo')])).toEqual([{ code: 'codex_folder_trust_unknown', level: 'warning' }]);
    const unreadable = codexHarness({ codex: codexDeps({ checkouts: null }), overrides: { preflight } });
    expect(await unreadable.launcher.preflight('codex_tab', [checkout('/Users/me/src/repo')])).toEqual([warning]);
    const missing = codexHarness({ codex: codexDeps({ checkouts: 'untrusted' }), overrides: {
      preflight: async () => ({ checks: [{ code: 'codex_missing', level: 'refusal' }], harnessVersion: null, launch: null }),
    } });
    expect(await missing.launcher.preflight('codex_tab', [checkout('/Users/me/src/repo')])).toEqual([{ code: 'codex_missing', level: 'refusal' }]);
    expect(missing.codex.config).not.toHaveBeenCalled();
    expect(missing.codex.checkoutTrust).not.toHaveBeenCalled();
  });

  it('reads config.toml once at the spawn, in the tab’s folder, for the arguments and the ask-first flags', async () => {
    const { h, codex, launcher } = codexHarness({ answer: { ask_first: true } });
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => (folder === null ? codexConfig(null) : codexConfig(folder, {
      askServers: [{ name: 'github', tools: [], scope: { kind: 'plugin', plugin: 'tracker@acme' } }],
      apps: [{ id: 'gmail', tools: [], links: [] }],
      reading: { ...READING, defaultPermissions: ':workspace' },
    })));
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(codex.config).toHaveBeenCalledTimes(2);
    expect(codex.config).toHaveBeenLastCalledWith(expect.objectContaining({ PATH: '/usr/bin' }), { cwd: WORKTREE, mainCheckoutRoot: '/Users/me/src/repo' });
    const { args } = h.hosts[0].started[0];
    expect(args).toContain('plugins.tracker@acme.mcp_servers.github.default_tools_approval_mode="prompt"');
    expect(args).not.toContain('mcp_servers.linear.default_tools_approval_mode="prompt"');
    expect(args).toContain('apps.gmail.default_tools_approval_mode="prompt"');
    /* The spawn's own read names a profile, so the flags pick one, not the sandbox. */
    expect(args.slice(4, 8)).toEqual(['-c', 'default_permissions=":read-only"', '--ask-for-approval', 'on-request']);
  });

  it('refuses at the spawn a folder Codex doesn’t trust: nothing written or started, and the window shows the check', async () => {
    const { h, codex, launcher } = codexHarness();
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { folderTrust: folder === null ? null : 'untrusted' }));
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
      .toEqual({ ok: false, refusal: { code: 'spawn_checks', checks: [{ code: 'codex_folder_untrusted', level: 'refusal' }] } });
    expect(h.client.goCheck).toHaveBeenCalled();
    expect(codex.writeRules).not.toHaveBeenCalled();
    expect(h.deps.writeFolder).not.toHaveBeenCalled();
    expect(h.hosts).toEqual([]);
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'spawn_failed', undefined, undefined);
  });

  it('refuses the trust step at the spawn in a folder Codex doesn’t trust', async () => {
    const { h, codex, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { folderTrust: folder === null ? null : 'untrusted' }));
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
      .toEqual({ ok: false, refusal: { code: 'spawn_checks', checks: [{ code: 'codex_folder_untrusted', level: 'refusal' }] } });
    expect(h.hosts).toEqual([]);
    expect(codex.installShellHelper).not.toHaveBeenCalled();
  });

  it('fails the launch, before anything starts, when the shell check’s helper can’t be written', async () => {
    for (const hooks of ['trusted', 'untrusted'] as const) {
      const { h, codex, launcher } = codexHarness({ codex: codexDeps({ hooks }) });
      vi.mocked(codex.installShellHelper).mockImplementation(() => { throw new Error('EACCES'); });
      expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
        .toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'files_failed' } });
      expect(h.hosts).toEqual([]);
    }
  });

  it('opens the trust step when Codex can’t say whether it trusts Cowork’s hooks', async () => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'unread' }) });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ trust_step: true }), null);
    expect(h.hosts[0].started[0].args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: [] }));
    expect(launcher.agents()[0].hooksNotListed).toBeUndefined();
  });

  it('opens the trust step marked not listed when Codex lists none of Cowork’s hooks, as when its hooks are turned off', async () => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'not_listed' }) });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(h.client.goCheck).toHaveBeenCalledWith(expect.objectContaining({ trust_step: true }), null);
    expect(h.hosts[0].started[0].args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: [] }));
    expect(launcher.agents()[0]).toMatchObject({ trustStep: true, hooksNotListed: true });
  });

  it('marks a tab whose folder got no Cowork rules, so its trust line says Codex’s sandbox and the user’s rules decide what asks', async () => {
    const written = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    expect((await written.launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(written.launcher.agents()[0].noWriteAsks).toBeUndefined();
    const none = codexHarness({ codex: codexDeps({ hooks: 'untrusted', rulesWritten: false }) });
    expect((await none.launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(none.launcher.agents()[0]).toMatchObject({ trustStep: true, noWriteAsks: true });
  });

  it('fails the launch when config.toml can’t be read at the spawn', async () => {
    const { h, codex, launcher } = codexHarness();
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => (folder === null ? codexConfig(null) : null));
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
      .toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'config_unreadable' } });
    expect(h.hosts).toEqual([]);
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'config_unreadable', undefined, undefined);
  });

  it('starts a coordinator read-only and asking first in its first worktree, and names the others as writable roots', async () => {
    const { h, launcher } = codexHarness({ answer: { ask_first: true, flow_agent: 'coordinator', work_item_id: null, name: 'coord-auth', start_line: 'You coordinate auth.' } });
    expect((await launcher.launch('ask_coord', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    const [start] = h.hosts[0].started;
    expect(start.cwd).toBe(WORKTREE);
    const at = start.args.indexOf('--sandbox');
    expect(start.args.slice(at, at + 6)).toEqual([...ASK_FIRST, '-c', rootsArg(OTHER_WORKTREE)]);
    expect(start.args.slice(-3)).toEqual(['--no-daemon', '--', 'You coordinate auth.']);
  });

  /* The user's own config turns Codex's asks and its sandbox off, and the launch's flags outrank it. */
  it('asks first, with the network off once it can write, over a config.toml that says never and danger-full-access', async () => {
    const reading: CodexPermissionReading = { ...READING, approvalPolicy: 'never', sandboxMode: 'danger-full-access' };
    const conversation = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
    const { h, codex, launcher } = codexHarness({ answer: { ask_first: true } });
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { reading }));
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    const go = h.hosts[0].started[0].args;
    const at = go.indexOf('--sandbox');
    expect(go.slice(at, at + 4)).toEqual(ASK_FIRST);

    const approved = codexHarness({ relaunch: (id) => ({ ok: true, answer: codexRelaunched({
      session_id: id, flow_agent: 'build', harness_session_id: conversation, ask_first: true, plan_approved: true,
    }) }) });
    vi.mocked(approved.codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { reading }));
    expect(await approved.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    const resume = approved.h.hosts[0].started[0].args;
    const from = resume.indexOf('--sandbox');
    expect(resume.slice(from, from + 6)).toEqual([
      '--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=false', '--ask-for-approval', 'on-request',
    ]);
  });

  it('passes the shell’s CODEX_HOME to Codex and to the config read unchanged', async () => {
    const env = { PATH: '/usr/bin', HOME: '/Users/me', CODEX_HOME: '/Users/me/codex-work' };
    const { h, codex, launcher } = codexHarness({ overrides: {
      preflight: async () => ({ ...CODEX_READY, launch: { cliPath: CODEX, tabEnv: { source: 'login_shell' as const, env } } }),
    } });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(h.hosts[0].started[0].env.CODEX_HOME).toBe('/Users/me/codex-work');
    for (const [read] of vi.mocked(codex.config).mock.calls) expect(read.CODEX_HOME).toBe('/Users/me/codex-work');
  });

  it('fails the launch when the worktree’s rules can’t be written, and logs why with no path', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { h, launcher } = codexHarness({ codex: codexDeps({ rulesFail: true }) });
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
      .toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'files_failed' } });
    expect(h.hosts).toEqual([]);
    expect(h.client.launchFailed).toHaveBeenCalledWith(SESSION, 'files_failed', undefined, undefined);
    const logged = warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .filter((line) => line.event === 'factory_codex_rules_not_a_directory');
    expect(logged).toEqual([expect.objectContaining({ session_id: SESSION, error_type: 'Error' })]);
    expect(JSON.stringify(logged)).not.toContain('Not a directory');
  });

  it('fails a go whose pick runs another harness', async () => {
    const { h, launcher } = codexHarness({ answer: { harness: 'claude_code', launch_mode: 'own_login' } });
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
      .toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } });
    expect(h.hosts).toEqual([]);
  });

  it('passes the agent’s recommended setting when the user asked it to ask first', async () => {
    const { h, launcher } = codexHarness({ answer: { ask_first: true } });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    expect(h.hosts[0].started[0].args.slice(4, 8)).toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'on-request']);
  });

  it('keeps a Codex tab out of the agent list’s processes, counts it as a running CLI until its exit, and Stop names its harness', async () => {
    const { h, launcher } = codexHarness();
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    expect(launcher.claudeProcesses()).toEqual([]);
    expect(launcher.cliRunning()).toBe(true);
    expect(launcher.stopTerminal(SESSION)?.harness).toBe('codex_tab');
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    expect(launcher.cliRunning()).toBe(false);
  });

  it('keeps a trust step’s worktrees when the user quits Codex, and offers Start again rather than Resume', async () => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.events).toContainEqual({ type: 'exit', sessionId: SESSION, exitCode: 0, resumable: false });
    expect(launcher.agents()[0]).toMatchObject({ trustStep: true, running: false, resumable: false });
  });

  /* The Chat's unsent text stays for Start again, and desktop main keeps
     the window's writes for it, until End. */
  it('says a trust step that exits alone comes back, and that End ends it for good', async () => {
    const agentEnded = vi.fn();
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }), overrides: { agentEnded } });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    expect(launcher.typingTerminal(SESSION)).toBeNull();
    expect([launcher.comesBack(SESSION), launcher.runsTrustStep(SESSION)]).toEqual([true, true]);
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, true);
    expect(launcher.endedForGood(SESSION)).toBe(false);
    expect([launcher.comesBack(SESSION), launcher.runsTrustStep(SESSION)]).toEqual([true, false]);
    expect(await launcher.end(SESSION, null)).toEqual({ ok: true });
    expect(agentEnded).toHaveBeenLastCalledWith(SESSION, false);
    expect([launcher.comesBack(SESSION), launcher.runsTrustStep(SESSION)]).toEqual([false, false]);
    expect(launcher.agents()[0]).toMatchObject({ trustStep: true, running: false });
    expect(launcher.endedForGood(SESSION)).toBe(true);
  });

  it('says a running trust step that End stops ends for good', async () => {
    const agentEnded = vi.fn();
    const { launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }), overrides: { agentEnded } });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    expect(launcher.endedForGood(SESSION)).toBe(false);
    expect(await launcher.end(SESSION, null)).toEqual({ ok: true });
    expect(agentEnded).toHaveBeenCalledWith(SESSION, false);
    expect(agentEnded).not.toHaveBeenCalledWith(SESSION, true);
    expect(launcher.endedForGood(SESSION)).toBe(true);
  });

  it('releases a trust step’s kept worktrees at End, once', async () => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    await launcher.end(SESSION, null);
    expect(h.deps.releaseWorktrees).toHaveBeenCalledOnce();
  });

  it('releases a running trust step’s worktrees once at End', async () => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    await launcher.end(SESSION, null);
    await vi.waitFor(() => expect(h.deps.releaseWorktrees).toHaveBeenCalled());
    expect(h.deps.releaseWorktrees).toHaveBeenCalledOnce();
  });

  it('Start again, once Codex trusts Cowork’s hooks, stops the trust process and starts Codex with the go’s start line', async () => {
    const { h, codex, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }),
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, start_line: 'Start work item 00000012.' }) }),
    });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    vi.mocked(codex.hookTrust).mockResolvedValue('trusted');
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
    /* Start again asks the running trust step's codex, then the relaunch asks again. */
    expect(codex.hookTrust).toHaveBeenNthCalledWith(2, { codexPath: CODEX, env: expect.objectContaining({ PATH: '/usr/bin' }), accountHome: ACCOUNT_HOME });
    expect(codex.hookTrust).toHaveBeenCalledTimes(3);
    expect(h.hosts[0].stops).toBeGreaterThan(0);
    expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, expect.objectContaining({ quitting: true }), 41);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.client.relaunch).toHaveBeenCalledWith(SESSION, { intent: 'start_again', harness_version: '0.174.0', telemetry: 'cowork' }, 41);
    const start = h.hosts[1].started[0];
    expect(start.args.slice(-3)).toEqual(['--no-daemon', '--', 'Start work item 00000012.']);
    expect(start.args[0]).not.toBe('resume');
    expect(start.args).toContain('approvals_reviewer="user"');
    expect(start.env).toMatchObject(TOKENS);
    expect(launcher.agents()[0]).toMatchObject({ trustStep: false, launchSeq: 42, running: true });
    /* The go's rules and helper and Start again's: each start writes them again. */
    expect(codex.writeRules).toHaveBeenCalledTimes(2);
    expect(codex.writeRules).toHaveBeenLastCalledWith(RULES);
    expect(codex.installShellHelper).toHaveBeenCalledTimes(2);
  });

  it('keeps the queued messages of a trust step whose Start again the sidecar refused after the stop', async () => {
    const agentEnded = vi.fn();
    const { codex, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }), overrides: { agentEnded },
      relaunch: () => ({ ok: false, no: { kind: 'refused', code: 'branch_not_held', status: 409 } }),
    });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    vi.mocked(codex.hookTrust).mockResolvedValue('trusted');
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'branch_not_held' });
    expect(agentEnded).toHaveBeenCalledExactlyOnceWith(SESSION, true);
    expect([launcher.comesBack(SESSION), launcher.runsTrustStep(SESSION)]).toEqual([true, false]);
  });

  it.each([['untrusted', 'hooks_untrusted'], ['not_listed', 'hooks_not_listed'], ['unread', 'hooks_unread']] as const)(
    'refuses Start again while Codex says %s of Cowork’s hooks, and keeps the trust step’s Codex open to trust them',
    async (hooks, reason) => {
      const { h, codex, launcher } = codexHarness({ codex: codexDeps({ hooks }) });
      await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
      expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason });
      expect(h.hosts[0].stops).toBe(0);
      expect(h.client.hostedTabExit).not.toHaveBeenCalled();
      expect(h.client.relaunch).not.toHaveBeenCalled();
      expect(launcher.agents()[0]).toMatchObject({ trustStep: true, running: true });
      expect(codex.hookTrust).toHaveBeenCalledTimes(2);
    },
  );

  it('Start again on an exited trust step while Codex still doesn’t trust the hooks asks for a Resume, which opens the trust step again', async () => {
    const { h, codex, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }),
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, trust_step: true }) }),
    });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalled());
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { intent: 'resume', harness_version: '0.174.0', telemetry: 'cowork' }, 41);
    expect(h.hosts[1].started[0].args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: ASK_FIRST }));
    expect(launcher.agents()[0]).toMatchObject({ trustStep: true, running: true });
    expect(codex.hookTrust).toHaveBeenCalledTimes(2);
  });

  it('Start again with no tab in this run relaunches the launch the agent row names, and the sidecar decides', async () => {
    const { h, codex, launcher } = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, launch_seq: 44, start_line: 'Start work item 00000012.' }) }),
    });
    expect(await launcher.startAgain(SESSION, { launchSeq: 43, intent: 'start_again' })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { intent: 'start_again', harness_version: '0.174.0', telemetry: 'cowork' }, 43);
    expect(h.hosts[0].started[0].args.slice(-3)).toEqual(['--no-daemon', '--', 'Start work item 00000012.']);
    expect(launcher.agents()[0]).toMatchObject({ trustStep: false, launchSeq: 44, running: true, pickHint: null });
    expect(codex.writeRules).toHaveBeenCalledExactlyOnceWith(RULES);
  });

  /* After a restart, a trust step that desktop main opened in place of a
     restore's `codex resume` and that exited alone leaves a Stopped row that
     owes no start line. Its Start again names the row's launch with intent
     resume, and the sidecar's answer resumes the conversation by its id. */
  it('Start again with no tab in this run resumes the conversation on the launch and with the intent the row names', async () => {
    const { h, launcher } = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, launch_seq: 44, harness_session_id: CODEX_CONVERSATION }) }),
    });
    expect(await launcher.startAgain(SESSION, { launchSeq: 43, intent: 'resume' })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { intent: 'resume', harness_version: '0.174.0', telemetry: 'cowork' }, 43);
    const { args } = h.hosts[0].started[0];
    expect([args[0], args.at(-1)]).toEqual(['resume', CODEX_CONVERSATION]);
    expect(args).not.toContain('--');
    expect(launcher.agents()[0]).toMatchObject({ trustStep: false, launchSeq: 44, running: true });
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1]).toMatchObject({ harness_session_id: CODEX_CONVERSATION });
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1].trust_step).toBeUndefined();
  });

  it("reopens an ended Codex tab writer for a tray send in the folder the answer names, with the send's message as codex resume's prompt", async () => {
    let restored = false;
    const { h, launcher } = codexHarness({
      reopen: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, launch_seq: 44, harness_session_id: CODEX_CONVERSATION }),
        send: proposedSend({ harness: 'codex_tab' }) }),
      overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE || restored) },
    });
    vi.mocked(h.deps.restoreWorktrees).mockImplementationOnce(async () => {
      h.order.push('restoreWorktrees');
      restored = true;
      return PREPARED;
    });
    expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'codex_tab', announce: false, seq: 43, reopen: { sendId: 'ts_1', notes: FOUND } }))
      .toEqual({ ok: true });
    expect(h.client.reopen).toHaveBeenCalledExactlyOnceWith(SESSION, {
      send_id: 'ts_1', harness_version: '0.174.0', telemetry: 'cowork', notes: FOUND,
    }, 43);
    expect(h.order.indexOf('restoreWorktrees')).toBeLessThan(h.order.indexOf('fork'));
    const { args } = h.hosts[0].started[0];
    expect(args[0]).toBe('resume');
    expect(args.slice(-5)).toEqual(['-C', WORKTREE, '--', CODEX_CONVERSATION, proposedSend({}).parts.map(part => part.text).join('')]);
  });

  it.each([
    ['another send', { send_id: 'ts_2' }], ['no message', { parts: [] }], ['a Claude Code send', { harness: 'claude_code' }],
  ] as const)('starts no codex for a tray reopen whose answer names %s', async (_name, change) => {
    const { h, launcher } = codexHarness({
      reopen: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, launch_seq: 44, harness_session_id: CODEX_CONVERSATION }),
        send: proposedSend({ harness: 'codex_tab', ...change }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'codex_tab', announce: false, seq: 43, reopen: { sendId: 'ts_1', notes: FOUND } }))
      .toMatchObject({ ok: false });
    expect(h.hosts.flatMap(host => host.started)).toEqual([]);
  });

  it.each([
    ['untrusted', 'hooks_untrusted'], ['not_listed', 'hooks_not_listed'], ['unread', 'hooks_unread'],
  ] as const)("refuses a tray reopen while Codex's hooks read %s, before the reopen route uses the go, and starts nothing", async (hooks, reason) => {
    const { h, launcher } = codexHarness({ codex: codexDeps({ hooks }) });
    expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'codex_tab', announce: false, seq: 43, reopen: { sendId: 'ts_1', notes: FOUND } }))
      .toEqual({ ok: false, reason });
    expect(h.client.reopen).not.toHaveBeenCalled();
    expect(h.client.relaunch).not.toHaveBeenCalled();
    expect(h.hosts.flatMap(host => host.started)).toEqual([]);
  });

  it('starts no codex for a tray reopen whose restore route refuses to put the folder back', async () => {
    const { h, launcher } = codexHarness({
      reopen: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, launch_seq: 44, harness_session_id: CODEX_CONVERSATION }),
        send: proposedSend({ harness: 'codex_tab' }) }),
      overrides: { folderExists: vi.fn(async (folder: string) => folder !== WORKTREE) },
    });
    vi.mocked(h.deps.restoreWorktrees).mockResolvedValueOnce({ ok: false, status: 409, error: 'checkout_failed', git: null, detail: null });
    expect(await launcher.relaunch(SESSION, { intent: 'reopen', harness: 'codex_tab', announce: false, seq: 43, reopen: { sendId: 'ts_1', notes: FOUND } }))
      .toEqual({ ok: false, reason: 'restore_checkout_failed' });
    expect(h.hosts).toEqual([]);
  });

  /* After a restart, a Codex agent the user stopped holds no tab of this
     run: its resume names the row's launch and Codex, and the sidecar's
     answer resumes the conversation by its id. */
  it('resumes a stopped Codex agent with no tab in this run as a Codex tab, on the launch the row names', async () => {
    const { h, launcher } = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, launch_seq: 44, harness_session_id: CODEX_CONVERSATION }) }),
    });
    expect(await launcher.resumeStopped(SESSION, { launchSeq: 43, harness: 'codex_tab' })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { intent: 'resume', harness_version: '0.174.0', telemetry: 'cowork' }, 43);
    const { args } = h.hosts[0].started[0];
    expect([args[0], args.at(-1)]).toEqual(['resume', CODEX_CONVERSATION]);
    expect(launcher.agents()[0]).toMatchObject({ harness: 'codex_tab', launchSeq: 44, running: true });
  });

  /* While Codex still doesn't trust the hooks, that Start again opens the
     trust step in place of the resume again, whose own Start again resumes. */
  it('Start again with no tab in this run opens the trust step in place of the resume while Codex doesn’t trust the hooks', async () => {
    const { h, codex, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }),
      relaunch: (id, _body, seq) => ({
        ok: true, answer: codexRelaunched({ session_id: id, launch_seq: seq + 1, harness_session_id: CODEX_CONVERSATION }),
      }),
    });
    expect(await launcher.startAgain(SESSION, { launchSeq: 43, intent: 'resume' })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { intent: 'resume', harness_version: '0.174.0', telemetry: 'cowork' }, 43);
    expect(h.hosts[0].started[0].args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: ASK_FIRST }));
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1].trust_step).toBe(true);
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 0, pid: 4242 }, 44));
    vi.mocked(codex.hookTrust).mockResolvedValue('trusted');
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'resume' }), 44);
    const { args } = h.hosts[1].started[0];
    expect([args[0], args.at(-1)]).toEqual(['resume', CODEX_CONVERSATION]);
  });

  /* A row that still owes its start line keeps the start_again path. While
     Codex doesn't trust the hooks, Start again asks for a resume, which the
     sidecar answers for that launch with the trust step, so the trust step's
     own Start again still sends the start line. */
  it('Start again with no tab in this run, for a row that owes its start line, opens the trust step while Codex doesn’t trust the hooks, and its Start again sends the line', async () => {
    const { h, codex, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }),
      relaunch: (id, body, seq) => ({
        ok: true, answer: codexRelaunched({ session_id: id, launch_seq: seq + 1, ...(body.intent === 'start_again'
          ? { start_line: 'Start work item 12.' } : { trust_step: true }) }),
      }),
    });
    expect(await launcher.startAgain(SESSION, { launchSeq: 43, intent: 'start_again' })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenCalledExactlyOnceWith(SESSION, { intent: 'resume', harness_version: '0.174.0', telemetry: 'cowork' }, 43);
    expect(h.hosts[0].started[0].args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: ASK_FIRST }));
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 0, pid: 4242 }, 44));
    vi.mocked(codex.hookTrust).mockResolvedValue('trusted');
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'start_again' }), 44);
    expect(h.hosts[1].started[0].args.slice(-3)).toEqual(['--no-daemon', '--', 'Start work item 12.']);
  });

  it('refuses Start again with no tab in this run and no launch named, and with a tab past its trust step', async () => {
    const { h, launcher } = codexHarness();
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'not_found' });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    for (const intent of ['start_again', 'resume'] as const) {
      expect(await launcher.startAgain(SESSION, { launchSeq: 41, intent })).toEqual({ ok: false, reason: 'not_found' });
    }
    expect(h.client.relaunch).not.toHaveBeenCalled();
  });

  it('refuses, before the go, a hand-off whose Codex start line the sidecar refuses as a shell command', async () => {
    const { h, launcher } = codexHarness({ answer: { flow_agent: 'build' }, made: () => ({ ok: false, refusal: { error: CODEX_START_LINE_SHELL } }) });
    const approval = { decision: 'start' as const, opened_seq: 7, start_line: '!git status',
      pick: { harness: 'codex_tab' as const, model: null, effort: null, ultracode: false }, memory_level: null };
    const branch: BranchTarget = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-fix-the-flaky-login-test' };
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab', expectedOpenedSeq: 7, branch, branchApproval: approval }))
      .toEqual({ ok: false, refusal: { code: 'launch_failed', reason: 'start_line_refused' } });
    expect(h.order).toEqual(['makeBranch']);
    expect(h.client.goCheck).not.toHaveBeenCalled();
    expect(h.hosts).toEqual([]);
  });

  it('starts a Build part that asks first with its flow agent’s Codex flags, at the go as at a restore', async () => {
    const part: WorktreeTarget = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', expectedHolder: null, partLabel: 'api' };
    const branch: BranchTarget = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-api' };
    const go = codexHarness({ answer: { flow_agent: 'build', ask_first: true } });
    expect(await go.launcher.launch('ask_1', undefined, {
      harness: 'codex_tab', expectedOpenedSeq: 7, worktree: part, branch, branchApproval: 'approved',
    })).toMatchObject({ ok: true });
    expect(go.h.hosts[0].started[0].args.slice(0, 8)).toEqual(['-m', 'gpt-6-astra', '-c', 'model_reasoning_effort="high"', ...ASK_FIRST]);
    const restore = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, flow_agent: 'build', ask_first: true }) }),
    });
    expect(await restore.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    const { args } = restore.h.hosts[0].started[0];
    expect(args.slice(args.indexOf('--sandbox'), args.indexOf('--sandbox') + 4)).toEqual(ASK_FIRST);
  });

  /* The approval's line types it first (tray-send.ts's switchForPlanGo). */
  it('gives a writer that starts in its ask-first setting the command that moves it on at the plan’s approval, until it is typed', async () => {
    const part: WorktreeTarget = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', expectedHolder: null, partLabel: 'api' };
    const branch: BranchTarget = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12-api' };
    const go = codexHarness({ answer: { flow_agent: 'build', ask_first: true } });
    expect(await go.launcher.launch('ask_1', undefined, {
      harness: 'codex_tab', expectedOpenedSeq: 7, worktree: part, branch, branchApproval: 'approved',
    })).toMatchObject({ ok: true });
    const terminal = go.launcher.typingTerminal(SESSION);
    expect(terminal?.planGoCommand()).toBe('/permissions :workspace --approval-policy=on-request --reviewer=user ');
    terminal?.planGoTyped();
    expect(go.launcher.typingTerminal(SESSION)?.planGoCommand()).toBeNull();
  });

  it('gives no such command to a writer that starts approved, to an agent with no after-approval setting, or with ask first off', async () => {
    const approved = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({
        session_id: id, flow_agent: 'build', harness_session_id: '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31', ask_first: true, plan_approved: true,
      }) }),
    });
    expect(await approved.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(approved.launcher.typingTerminal(SESSION)?.planGoCommand()).toBeNull();
    for (const answer of [{ flow_agent: 'start_work', ask_first: true }, { flow_agent: 'start_work', ask_first: false }] as const) {
      const { launcher } = codexHarness({ answer });
      await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
      expect(launcher.typingTerminal(SESSION)?.planGoCommand()).toBeNull();
    }
  });

  it.each([
    { profile: null, flags: ['--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=false'] },
    { profile: ':read-only', extraDirs: [], flags: ['-c', 'default_permissions=":workspace"'] },
    /* A profile takes no folder list, so the other worktree needs the sandbox. */
    { profile: ':read-only', flags: ['--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=false'] },
  ] as const)('resumes an approved writer in the user’s settings format ($profile, $flags)', async ({ profile, flags, ...folders }) => {
    const conversation = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
    const { h, codex, launcher } = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({
        session_id: id, flow_agent: 'build', harness_session_id: conversation, ask_first: true, plan_approved: true,
        ...('extraDirs' in folders && { extra_dirs: folders.extraDirs }),
      }) }),
    });
    vi.mocked(codex.config).mockImplementation(async (_env, folder) =>
      codexConfig(folder, { reading: { ...READING, defaultPermissions: profile } }));
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    const { args } = h.hosts[0].started[0];
    const start = args.indexOf(flags[1]) - 1;
    expect(args.slice(start, start + flags.length + 2)).toEqual([...flags, '--ask-for-approval', 'on-request']);
    expect(args).toContain(conversation);
  });

  /* Only a restore or a Resume past the trust step takes the after-approval
     setting: a trust step and a reopen start read-only, as the go did. */
  it.each([
    { intent: 'restore', hooks: 'trusted', writes: true },
    { intent: 'resume', hooks: 'trusted', writes: true },
    { intent: 'restore', hooks: 'untrusted', writes: false },
    { intent: 'reopen', hooks: 'trusted', writes: false },
  ] as const)('gives an approved writer’s $intent with $hooks hooks the after-approval setting: $writes', async ({ intent, hooks, writes }) => {
    const conversation = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
    const { h, launcher } = codexHarness({
      codex: codexDeps({ hooks }),
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({
        session_id: id, flow_agent: 'build', harness_session_id: conversation, ask_first: true, plan_approved: true,
      }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent, harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    const { args } = h.hosts[0].started[0];
    if (hooks === 'untrusted') {
      expect(args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: ASK_FIRST }));
    }
    const askFirst = writes
      ? ['--sandbox', 'workspace-write', '-c', 'sandbox_workspace_write.network_access=false', '--ask-for-approval', 'on-request'] : ASK_FIRST;
    const start = args.indexOf('--sandbox');
    expect(args.slice(start, start + askFirst.length)).toEqual(askFirst);
  });

  it('refuses Start again, before the relaunch, in a folder Codex doesn’t trust', async () => {
    const { h, codex, launcher } = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }) });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    vi.mocked(codex.hookTrust).mockResolvedValue('trusted');
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { folderTrust: folder === null ? null : 'untrusted' }));
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'checks' });
    expect(codex.config).toHaveBeenLastCalledWith(expect.anything(), { cwd: WORKTREE, mainCheckoutRoot: '/Users/me/src/repo' });
    expect(h.client.relaunch).not.toHaveBeenCalled();
    expect(h.hosts).toHaveLength(1);
  });

  it('refuses Start again for an agent that isn’t in its trust step', async () => {
    const { h, launcher } = codexHarness();
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'not_found' });
    expect(h.client.relaunch).not.toHaveBeenCalled();
  });

  it("sends no Claude Code trust list on a Codex spawn, and its Start again reads no agent state", async () => {
    const { h, launcher } = codexHarness({ trustWait: 'served', signal: () => ({ launch_seq: 41, turn_seq: 0, harness_session_id: null, hook_ready: false, state: 'waiting_on_trust' }) });
    await launcher.launch('ask_1', undefined, { harness: 'codex_tab' });
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1]).not.toHaveProperty('trust_folders');
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'not_found' });
    expect(h.client.resumeSignal).not.toHaveBeenCalled();
    expect(h.hosts[0].stops).toBe(0);
  });

  it('writes no settings, so no memory folder, at a Codex launch or restore', async () => {
    const folder = '/Users/me/notes/claude-memory';
    const launched = codexHarness({ answer: { auto_memory_directory: folder } });
    expect((await launched.launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(vi.mocked(launched.h.deps.writeFolder).mock.calls[0][1].settings).toEqual({});
    const restored = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, auto_memory_directory: folder }) }),
    });
    expect(await restored.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(vi.mocked(restored.h.deps.rewriteFolder).mock.calls[0][1].settings).toEqual({});
  });

  it('restores through Codex’s picker with the go’s effort and the agent’s model when the row holds no conversation id', async () => {
    const { h, launcher } = codexHarness({ relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id }) }) });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    const { args } = h.hosts[0].started[0];
    expect(args.slice(0, 5)).toEqual(['resume', '-m', 'gpt-6-astra', '-c', 'model_reasoning_effort="high"']);
    expect(args.at(-1)).toBe('--no-daemon');
  });

  it('restores with codex resume and no id: no -m, effort or start line while the row holds no effort, the overrides kept', async () => {
    const { h, codex, launcher } = codexHarness({ relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, resume_effort: null }) }) });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    const { args, cliPath } = h.hosts[0].started[0];
    expect(cliPath).toBe(CODEX);
    expect(args[0]).toBe('resume');
    expect(args).not.toContain('-m');
    expect(args.at(-1)).toBe('--no-daemon');
    expect(args).not.toContain('--');
    expect(args.some((arg) => arg.startsWith('model_reasoning_effort='))).toBe(false);
    expect(args).toContain('mcp_servers.cowork.tool_timeout_sec=86400');
    expect(args).toContain('mcp_servers.cowork.env.COWORK_MCP_TOOL_TIMEOUT="86400"');
    expect(args).toContain('approvals_reviewer="user"');
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ harness_session_id: null, resume_effort: null }), 42);
    expect(codex.writeRules).toHaveBeenCalledExactlyOnceWith(RULES);
    expect(launcher.agents()[0]).toMatchObject({ pickHint: null });
  });

  it("passes the Project's extra folders after the worktrees and into the push rules, at a go and a restore, and none to the trust step", async () => {
    const { h, codex, launcher } = codexHarness({
      answer: { ask_first: true, extra_folders: [NOTES, PROMPTS] },
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, extra_folders: [NOTES] }) }),
    });
    expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    const go = h.hosts[0].started[0].args;
    /* Codex exits on --add-dir beside the read-only sandbox a go starts in. */
    const at = go.indexOf('--sandbox');
    expect(go.slice(at, at + 6)).toEqual([...ASK_FIRST, '-c', rootsArg(OTHER_WORKTREE, NOTES, PROMPTS)]);
    expect(go).not.toContain('--add-dir');
    expect(codex.writeRules).toHaveBeenLastCalledWith({ ...RULES, extraDirs: [OTHER_WORKTREE, NOTES, PROMPTS] });
    expect(vi.mocked(h.client.putHostedTab).mock.calls[0][1].extra_dirs).toEqual([OTHER_WORKTREE]);
    expect(h.deps.folderExists).toHaveBeenCalledWith(PROMPTS);

    const restored = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, ask_first: true, extra_folders: [NOTES] }) }),
    });
    expect(await restored.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    const resume = restored.h.hosts[0].started[0].args;
    expect(resume).toContain(rootsArg(OTHER_WORKTREE, NOTES));
    expect(resume).not.toContain('--add-dir');
    expect(restored.codex.writeRules).toHaveBeenCalledExactlyOnceWith({ ...RULES, extraDirs: [OTHER_WORKTREE, NOTES] });

    const trust = codexHarness({ codex: codexDeps({ hooks: 'untrusted' }), answer: { extra_folders: [NOTES] } });
    expect((await trust.launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
    expect(trust.h.hosts[0].started[0].args).not.toContain('--add-dir');
    expect(namesRoots(trust.h.hosts[0].started[0].args)).toBe(false);
  });

  /* Codex applies writable_roots under a sandbox alone, so a user of
     default_permissions gets the folders once a resume passes one, and none
     of the roots their config holds for a sandbox they don't use. */
  it('keeps the user’s own writable roots beside the folders, except for a user of default_permissions', async () => {
    for (const { defaultPermissions, approved, roots } of [
      { defaultPermissions: null, approved: false, roots: ['/Users/me/cache', OTHER_WORKTREE] },
      { defaultPermissions: ':workspace', approved: false, roots: null },
      { defaultPermissions: ':workspace', approved: true, roots: [OTHER_WORKTREE] },
    ] as const) {
      const { h, codex, launcher } = codexHarness({ relaunch: (id) => ({ ok: true, answer: codexRelaunched({
        session_id: id, flow_agent: 'build', harness_session_id: '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31', ask_first: true, plan_approved: approved,
      }) }) });
      vi.mocked(codex.config).mockImplementation(async (_env, folder) =>
        codexConfig(folder, { reading: { ...READING, defaultPermissions }, writableRoots: ['/Users/me/cache'] }));
      expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
      const { args } = h.hosts[0].started[0];
      if (roots === null) expect(namesRoots(args)).toBe(false);
      else expect(args).toContain(rootsArg(...roots));
      expect(args.includes('--sandbox')).toBe(roots !== null);
    }
  });

  /* The user's own profile takes the folders on the launch, so the switch
     after the go on the plan brings them, and a tab that starts past its
     plan runs under it at once. */
  it('gives the folders to the user’s own profile, which the go on the plan moves the agent to', async () => {
    const ownRoots = `permissions.my-ws.workspace_roots={"${OTHER_WORKTREE}"=true}`;
    for (const { flowAgent, approved, extraDirs, starts, typed } of [
      { flowAgent: 'build', approved: false, extraDirs: [OTHER_WORKTREE], starts: ':read-only', typed: 'my-ws' },
      { flowAgent: 'build', approved: true, extraDirs: [OTHER_WORKTREE], starts: 'my-ws', typed: null },
      { flowAgent: 'build', approved: false, extraDirs: [], starts: ':read-only', typed: ':workspace' },
      { flowAgent: 'answer', approved: false, extraDirs: [OTHER_WORKTREE], starts: ':read-only', typed: null },
    ] as const) {
      const { h, codex, launcher } = codexHarness({ relaunch: (id) => ({ ok: true, answer: codexRelaunched({
        session_id: id, flow_agent: flowAgent, harness_session_id: '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31', ask_first: true, plan_approved: approved,
        extra_dirs: extraDirs,
      }) }) });
      vi.mocked(codex.config).mockImplementation(async (_env, folder) =>
        codexConfig(folder, { reading: { ...READING, defaultPermissions: 'my-ws' }, folderProfile: 'my-ws' }));
      expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
      const { args } = h.hosts[0].started[0];
      expect(args).toContain(`default_permissions="${starts}"`);
      expect(args).not.toContain('--sandbox');
      expect(args.includes(ownRoots)).toBe(extraDirs.length > 0 && flowAgent === 'build');
      expect(launcher.typingTerminal(SESSION)?.planGoCommand() ?? null)
        .toBe(typed && `/permissions ${typed} --approval-policy=on-request --reviewer=user `);
    }
  });

  /* A Codex tab runs with the login shell's environment too, so its go,
     its trust step and its relaunch stop before the spawn writes anything
     when a Library folder is, holds or sits inside Codex's home or
     ~/.agents, the folders a Codex tab loads. */
  describe("against every Project's Library folder", () => {
    const MOVED_CODEX: LaunchPreflight = {
      ...CODEX_READY,
      launch: { cliPath: CODEX, tabEnv: { source: 'login_shell', env: { PATH: '/usr/bin', HOME: '/Users/me', CODEX_HOME: TAB_CODEX_HOME } } },
    };

    it.each([
      { name: '~/.codex', folder: '/Users/me/.codex', preflight: CODEX_READY, configFolder: '/Users/me/.codex' },
      /* Codex's home, which the same folder holds beside ~/.agents, answers first. */
      { name: "a folder that holds the tab's moved CODEX_HOME", folder: '/Users/me', preflight: MOVED_CODEX, configFolder: TAB_CODEX_HOME },
      { name: "the tab's moved CODEX_HOME", folder: TAB_CODEX_HOME, preflight: MOVED_CODEX, configFolder: TAB_CODEX_HOME },
      { name: '~/.agents', folder: '/Users/me/.agents/skills/review', preflight: CODEX_READY, configFolder: '/Users/me/.agents' },
    ])('stops a go and its trust step when a Library folder is $name, and names both folders', async ({ folder, preflight, configFolder }) => {
      vi.stubEnv('CODEX_HOME', '/Users/me/.codex');
      try {
        for (const hooks of ['trusted', 'untrusted'] as const) {
          const { h, codex, launcher } = codexHarness({
            codex: codexDeps({ hooks }), answer: { library_folders: [folder] }, overrides: { preflight: async () => preflight },
          });
          expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
            .toEqual({ ok: false, refusal: { code: 'library_folder_overlaps_config', overlap: { libraryFolder: folder, configFolder } } });
          expect(h.hosts).toEqual([]);
          expect(codex.writeRules).not.toHaveBeenCalled();
          expect(h.deps.writeFolder).not.toHaveBeenCalled();
          expect(h.client.launchFailed).toHaveBeenCalledExactlyOnceWith(SESSION, 'spawn_failed', undefined, undefined);
        }
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('stops a restore and a Start again before the spawn writes anything, and keeps the agent restorable', async () => {
      const library = { library_folders: [TAB_CODEX_HOME] };
      const overlap = { libraryFolder: TAB_CODEX_HOME, configFolder: TAB_CODEX_HOME };
      const restored = codexHarness({
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, ...library }) }),
        overrides: { preflight: async () => MOVED_CODEX },
      });
      expect(await restored.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 }))
        .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap });
      expect(restored.codex.writeRules).not.toHaveBeenCalled();
      expect(restored.h.deps.rewriteFolder).not.toHaveBeenCalled();
      expect(restored.h.hosts).toEqual([]);
      expect(restored.h.client.hostedTabExit).toHaveBeenLastCalledWith(SESSION, { quitting: true, exit_code: null, relaunching: true }, 42);
      const again = codexHarness({
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, start_line: 'Start work item 00000012.', ...library }) }),
        overrides: { preflight: async () => MOVED_CODEX },
      });
      expect(await again.launcher.relaunch(SESSION, { intent: 'start_again', harness: 'codex_tab', announce: false, seq: 41 }))
        .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap });
      expect(again.h.hosts).toEqual([]);
    });

    /* Codex never loads Claude Code's config folder or its plugin cache,
       whether the shell leaves the config folder at ~/.claude or moves it. */
    it.each<{ name: string; folder: string; env: Record<string, string> }>([
      { name: "~/.claude's projects folder", folder: '/Users/me/.claude/projects', env: { PATH: '/usr/bin', HOME: '/Users/me' } },
      { name: "the shell's Claude Code config folder", folder: '/Users/me/notes', env: {
        PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/notes/claude', CLAUDE_CODE_PLUGIN_CACHE_DIR: '/Users/me/notes/plugins',
      } },
    ])('launches and restores a Codex tab with a Library folder over $name, which only a Claude Code tab loads', async ({ folder, env }) => {
      const preflight: LaunchPreflight = { ...CODEX_READY, launch: { cliPath: CODEX, tabEnv: { source: 'login_shell', env } } };
      const { h, launcher } = codexHarness({
        answer: { library_folders: [folder] },
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, library_folders: [folder] }) }),
        overrides: { preflight: async () => preflight },
      });
      expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
      expect(h.hosts).toHaveLength(1);
      const restored = codexHarness({
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, library_folders: [folder] }) }),
        overrides: { preflight: async () => preflight },
      });
      expect(await restored.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    });

    it('keeps the Library overlap notice until the Codex folder checks pass', async () => {
      let library = [TAB_CODEX_HOME];
      const overlap = { libraryFolder: TAB_CODEX_HOME, configFolder: TAB_CODEX_HOME };
      const { h, launcher } = codexHarness({
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, library_folders: library }) }),
        overrides: { preflight: async () => MOVED_CODEX },
      });
      expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 }))
        .toEqual({ ok: false, reason: 'library_folder_overlaps_config', overlap });
      expect(h.events).toEqual([{ type: 'extra_folder_unavailable', notice: { sessionId: SESSION, overlap } }]);
      expect(launcher.extraFoldersUnavailable()).toEqual([{ sessionId: SESSION, overlap }]);
      library = [];
      expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
      expect(launcher.extraFoldersUnavailable()).toEqual([]);
    });

    it('drops the old Library notice when Codex refuses the repaired restore before registration finishes', async () => {
      let library = [TAB_CODEX_HOME];
      const { launcher } = codexHarness({
        relaunch: (id, _body, seq) => ({ ok: true, answer: codexRelaunched({
          session_id: id, launch_seq: seq + 1, library_folders: library, harness_session_id: CODEX_CONVERSATION,
        }) }),
        overrides: { preflight: async () => MOVED_CODEX },
        host: () => new FakeHost(self => {
          self.post({ type: 'started', pid: 4242 });
          self.post({ type: 'exit', exitCode: 1 });
        }),
      });
      const retry = (seq: number) => launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq });
      expect(await retry(41)).toMatchObject({ reason: 'library_folder_overlaps_config' });
      expect(launcher.extraFoldersUnavailable()).toHaveLength(1);
      library = [];
      expect(await retry(42)).toEqual({ ok: false, reason: 'exited' });
      expect(launcher.extraFoldersUnavailable()).toEqual([]);
    });

    it('launches and restores with a Library folder beside every config folder', async () => {
      const { h, launcher } = codexHarness({
        answer: { library_folders: LIBRARY_FOLDERS_BESIDE },
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, library_folders: LIBRARY_FOLDERS_BESIDE }) }),
        overrides: { preflight: async () => MOVED_CODEX },
      });
      expect((await launcher.launch('ask_1', undefined, { harness: 'codex_tab' })).ok).toBe(true);
      const restored = codexHarness({
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, library_folders: LIBRARY_FOLDERS_BESIDE }) }),
        overrides: { preflight: async () => MOVED_CODEX },
      });
      expect(await restored.launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
      expect(h.hosts).toHaveLength(1);
      expect(restored.h.hosts).toHaveLength(1);
    });
  });

  it('clears a repaired folder notice even if setup then closes the Codex launch before spawn', async () => {
    let missing = true;
    const { h, launcher } = codexHarness({
      relaunch: (id, _body, seq) => ({ ok: true, answer: codexRelaunched({
        session_id: id, launch_seq: seq + 1, extra_folders: [NOTES], harness_session_id: CODEX_CONVERSATION,
      }) }),
      overrides: { folderExists: async path => !missing || path !== NOTES },
    });
    const retry = (seq: number) => launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq });
    for (const seq of [41, 42]) {
      expect(await retry(seq)).toMatchObject({ reason: 'extra_folder_unavailable' });
      expect(launcher.extraFoldersUnavailable()).toEqual([{ sessionId: SESSION, folder: NOTES }]);
    }
    missing = false;
    vi.mocked(h.deps.rewriteFolder).mockResolvedValueOnce({ ok: false, reason: 'unsafe_folder', detail: 'a link' });
    expect(await retry(43)).toEqual({ ok: false, reason: 'files_failed' });
    expect(h.client.hostedTabExit).toHaveBeenLastCalledWith(SESSION, { quitting: false, exit_code: null }, 44);
    expect(launcher.extraFoldersUnavailable()).toEqual([]);
    expect(launcher.resumeProcess(SESSION)).toBeNull();
  });

  it('uses the latest closed launch for the note while retaining the earlier Codex terminal', async () => {
    let scope = 'one';
    const { h, launcher } = codexHarness({
      relaunch: (id, _body, seq) => ({ ok: true, answer: codexRelaunched({
        session_id: id, launch_seq: seq + 1, harness_session_id: CODEX_CONVERSATION,
      }) }),
      overrides: { currentScope: () => scope },
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    h.hosts[0].post({ type: 'exit', exitCode: 1 });
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledOnce());
    const retry = (seq: number) => launcher.relaunch(SESSION, {
      intent: 'resume', harness: 'codex_tab', announce: false, seq, confirmationCurrent: () => true,
    });
    vi.mocked(h.deps.rewriteFolder).mockResolvedValueOnce({ ok: false, reason: 'unsafe_folder', detail: 'a link' });
    expect(await retry(42)).toEqual({ ok: false, reason: 'files_failed' });
    expect(launcher.resumeProcess(SESSION)).toMatchObject({ info: { running: false, launchSeq: 42 }, resumeSeq: 43 });
    scope = 'two';
    expect(launcher.resumeProcess(SESSION)).toBeNull();
    scope = 'one';
    expect(await retry(42)).toEqual({ ok: false, reason: 'stale_launch' });
    expect(h.client.relaunch).toHaveBeenCalledTimes(2);
    expect(await retry(43)).toEqual({ ok: true, codexLaunchSeq: 44 });
    expect(launcher.resumeProcess(SESSION)).toMatchObject({ info: { running: true, launchSeq: 44 }, resumeSeq: 44 });
  });

  it('identifies the retained terminal of a Codex process that exits during a confirmed resume', async () => {
    const { launcher } = codexHarness({
      relaunch: id => ({ ok: true, answer: codexRelaunched({ session_id: id, harness_session_id: CODEX_CONVERSATION }) }),
      host: () => new FakeHost(self => {
        self.post({ type: 'started', pid: 4242 });
        self.post({ type: 'data', data: 'Could not resume the conversation' });
        self.post({ type: 'exit', exitCode: 1 });
      }),
    });
    expect(await launcher.relaunch(SESSION, {
      intent: 'resume', harness: 'codex_tab', announce: false, seq: 41, confirmationCurrent: () => true,
    })).toEqual({ ok: false, reason: 'exited', codexLaunchSeq: 42 });
    expect(launcher.resumeProcess(SESSION)).toMatchObject({ info: { launchSeq: 42, running: false, resumable: true }, resumeSeq: 42 });
    expect(launcher.page(SESSION, 0)?.items).toEqual([{ seq: 1, data: 'Could not resume the conversation' }]);
    expect(await launcher.agentStatus(SESSION, 42)).toEqual({ hosted: launcher.agents()[0], starting: false, restarted: false });
  });

  it('starts no Codex tab when an extra folder is gone, and names the folder to the window', async () => {
    const { h, codex, launcher } = codexHarness({
      answer: { extra_folders: [NOTES] }, overrides: { folderExists: async (path: string) => path !== NOTES },
    });
    expect(await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }))
      .toEqual({ ok: false, refusal: { code: 'extra_folder_unavailable', folder: NOTES } });
    expect(h.hosts).toEqual([]);
    expect(codex.writeRules).not.toHaveBeenCalled();
    expect(h.client.launchFailed).toHaveBeenCalledExactlyOnceWith(SESSION, 'extra_folder_unavailable', undefined, undefined, NOTES);
  });

  it('carries the go’s start line to the Terminal on a restore that opens Codex’s picker', async () => {
    const { h, launcher } = codexHarness({
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, pick_hint: 'Start work item 00000012.' }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(h.hosts[0].started[0].args[0]).toBe('resume');
    expect(h.hosts[0].started[0].args).not.toContain('Start work item 00000012.');
    expect(launcher.agents()[0]).toMatchObject({ pickHint: 'Start work item 00000012.' });
  });

  it('ends a restore with no tab in this run, in a folder Codex doesn’t trust, before its worktrees, tokens or files, and keeps it restorable', async () => {
    const { h, codex, launcher } = codexHarness({ relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id }) }) });
    vi.mocked(codex.config).mockImplementation(async (_env, folder) => codexConfig(folder, { folderTrust: folder === null ? null : 'untrusted' }));
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: false, reason: 'checks' });
    expect(codex.config).toHaveBeenLastCalledWith(expect.anything(), { cwd: WORKTREE, mainCheckoutRoot: '/Users/me/src/repo' });
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, relaunching: true }, 42);
    expect(h.deps.restoreWorktrees).not.toHaveBeenCalled();
    expect(h.client.registerTokens).not.toHaveBeenCalled();
    expect(codex.writeRules).not.toHaveBeenCalled();
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.hosts).toEqual([]);
  });

  /* Codex restores the conversation's saved model and effort, which the user
     may have changed with /model since the go, since the resume passes no -m
     and no -c model, model_provider or model_reasoning_effort. */
  it('restores a conversation by its id when the row holds one, with no -m and no effort of the go’s', async () => {
    const id = '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31';
    const { h, codex, launcher } = codexHarness({ relaunch: (sid) => ({ ok: true, answer: codexRelaunched({ session_id: sid, harness_session_id: id }) }) });
    await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 });
    const { args } = h.hosts[0].started[0];
    expect(args.slice(-2)).toEqual(['--no-daemon', id]);
    expect(args.some((arg) => arg.startsWith('model_reasoning_effort='))).toBe(false);
    expect(args[0]).toBe('resume');
    expect(args).not.toContain('-m');
    expect(h.client.putHostedTab).toHaveBeenCalledWith(SESSION, expect.objectContaining({ harness_session_id: id, resume_effort: 'high' }), 42);
    expect(codex.writeRules).toHaveBeenCalledExactlyOnceWith(RULES);
    expect(launcher.agents()[0]).toMatchObject({ pickHint: null });
  });

  /* Codex 0.173.0 restores the conversation's saved model and effort only
     when the resume passes no -m and no -c model, model_provider or
     model_reasoning_effort, and any one of them makes Codex take the rest
     from the user's config. So the agent's current model, which /model in
     the tab moves (the relaunch answer's model), goes as -m only beside the
     picker's effort. */
  it.each([
    ['by its id', '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31', 'gpt-6-luna', 'high', false],
    ['by its id, with no effort on the row', '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31', 'gpt-6-luna', null, false],
    ['by its id, with no model the sidecar names', '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31', null, 'high', false],
    ['through Codex’s picker', null, 'gpt-6-luna', 'high', true],
    ['through Codex’s picker, with no effort on the row', null, 'gpt-6-luna', null, false],
    ['through Codex’s picker, with no model the sidecar names', null, null, 'high', false],
  ] as const)('passes -m on a restore %s only beside an effort', async (_case, id, model, resumeEffort, withModel) => {
    const { h, launcher } = codexHarness({
      relaunch: (sid) => ({ ok: true, answer: codexRelaunched({ session_id: sid, harness_session_id: id, model, resume_effort: resumeEffort }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    const { args } = h.hosts[0].started[0];
    expect(args.filter((arg) => arg === '-m')).toHaveLength(withModel ? 1 : 0);
    if (withModel) expect(args.slice(0, 3)).toEqual(['resume', '-m', model]);
    expect(args.some((arg) => arg.startsWith('model_reasoning_effort='))).toBe(id === null && resumeEffort !== null);
  });

  it('restores a trust step as the trust step', async () => {
    const { h, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }),
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, trust_step: true }) }),
    });
    await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 });
    expect(h.hosts[0].started[0].args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: ASK_FIRST }));
    expect(launcher.agents()[0]).toMatchObject({ trustStep: true });
    /* The sidecar's own trust step still owes its start line. */
    expect(launcher.agents()[0].resumesConversation).toBeUndefined();
  });

  it.each(['untrusted', 'not_listed', 'unread'] as const)(
    'opens the trust step for a relaunch past it while Codex says %s of Cowork’s hooks, and Start again resumes',
    async (hooks) => {
      const { h, codex, launcher } = codexHarness({
        codex: codexDeps({ hooks }),
        relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, tab_open: false, pick_hint: 'The user picked Plan.' }) }),
      });
      expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
      expect(codex.hookTrust).toHaveBeenCalledExactlyOnceWith({ codexPath: CODEX, env: expect.objectContaining({ PATH: '/usr/bin' }), accountHome: ACCOUNT_HOME });
      expect(h.hosts[0].started[0].args).toEqual(codexTrustArgs({ accountHome: ACCOUNT_HOME, askServers: ASK_SERVERS, apps: [], askFirst: ASK_FIRST }));
      expect(launcher.agents()[0]).toMatchObject({ trustStep: true, pickHint: null, resumesConversation: true });
      expect(launcher.agents()[0].hooksNotListed).toBe(hooks === 'not_listed' ? true : undefined);
      /* Quitting Codex there says no quit: the sidecar reads the exit of the
         process whose spawn record said trust_step as the trust step's, and
         leaves the agent Stopped, not done. */
      h.hosts[0].post({ type: 'exit', exitCode: 0 });
      await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledWith(SESSION, { quitting: false, exit_code: 0, pid: 4242 }, 42));
      expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
      expect(launcher.agents()[0]).toMatchObject({ trustStep: true, running: false, resumable: false });
      /* Once Codex trusts them, Start again resumes the conversation: the sidecar's answer owes no start line. */
      vi.mocked(codex.hookTrust).mockResolvedValue('trusted');
      expect(await launcher.startAgain(SESSION)).toEqual({ ok: true });
      expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'resume' }), 42);
      expect(h.hosts[1].started[0].args[0]).toBe('resume');
      expect(launcher.agents()[0]).toMatchObject({ trustStep: false });
      /* Only the trust step's spawn record says it runs the trust step. */
      const rows = vi.mocked(h.client.putHostedTab).mock.calls.map(([, row]) => row.trust_step);
      expect(rows).toEqual([true, undefined]);
    },
  );

  /* A trust step opened in place of a restore's `codex resume` ran no
     agent. Its exit alone, whatever its code, sends its real receipt, which
     the sidecar reads as the trust step's (runs_the_trust_step in
     cowork-server's cowork/factory/session_launches.py): the agent reads
     Stopped with Resume's action and keeps its folders. */
  it.each([
    ['exits 0', (host: FakeHost) => host.post({ type: 'exit', exitCode: 0 }), 0],
    ['exits 1', (host: FakeHost) => host.post({ type: 'exit', exitCode: 1 }), 1],
    ['loses its host', (host: FakeHost) => host.gone(), null],
  ] as const)('sends no quit when a trust step opened in place of a resume %s alone, keeps its worktrees, and offers Start again, not Resume', async (_case, exit, code) => {
    const { h, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }),
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, harness_session_id: CODEX_CONVERSATION }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    exit(h.hosts[0]);
    await vi.waitFor(() => expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: code, pid: 4242 }, 42));
    /* The stop after an exit releases the worktrees right after it stops the host, when it releases them. */
    await vi.waitFor(() => expect(h.hosts[0].stops).toBe(1));
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    expect(h.events).toContainEqual({ type: 'exit', sessionId: SESSION, exitCode: code, resumable: false });
    expect(launcher.agents()[0]).toMatchObject({ trustStep: true, running: false, exitCode: code, resumable: false });
    expect(h.client.hostedTabExit).toHaveBeenCalledOnce();
  });

  /* A restore past the trust step ran the agent, so its clean exit 0 alone
     is the agent's end, as for any other process: the sidecar reads it as
     done, and the worktrees go. */
  it('releases the worktrees of a restore past the trust step at a clean exit 0 alone, and offers no Start again', async () => {
    const { h, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'trusted' }),
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id, harness_session_id: CODEX_CONVERSATION }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    h.hosts[0].post({ type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(h.deps.releaseWorktrees).toHaveBeenCalledExactlyOnceWith(SESSION, 42));
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: false, exit_code: 0, pid: 4242 }, 42);
    expect(launcher.agents()[0]).toMatchObject({ trustStep: false, running: false, resumable: false });
    expect(await launcher.startAgain(SESSION)).toEqual({ ok: false, reason: 'not_found' });
  });

  /* A quit during that trust step leaves its launch open, as any quit does,
     so the next start's restore relaunches it: the trust step again while
     Codex doesn't trust the hooks, the conversation once it does. */
  it('keeps a trust step opened in place of a resume restorable when Cowork quits, and the next start restores it', async () => {
    const { h, codex, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'untrusted' }),
      relaunch: (id, _body, seq) => ({
        ok: true, answer: codexRelaunched({ session_id: id, launch_seq: seq + 1, harness_session_id: CODEX_CONVERSATION }),
      }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    h.quitting = true;
    await launcher.stopAll();
    h.hosts[0].post({ type: 'exit', exitCode: 129 });
    expect(h.client.hostedTabExit).toHaveBeenCalledExactlyOnceWith(SESSION, { quitting: true, exit_code: null, pid: 4242, hung_up_at: HUNG_UP_AT }, 42);
    expect(h.deps.releaseWorktrees).not.toHaveBeenCalled();
    /* The next start, with Codex now trusting the hooks. */
    h.quitting = false;
    vi.mocked(codex.hookTrust).mockResolvedValue('trusted');
    const next = createFactoryLauncher(h.deps);
    expect(await next.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 42 })).toEqual({ ok: true });
    expect(h.client.relaunch).toHaveBeenLastCalledWith(SESSION, expect.objectContaining({ intent: 'restore' }), 42);
    const { args } = h.hosts[1].started[0];
    expect([args[0], args.at(-1)]).toEqual(['resume', CODEX_CONVERSATION]);
    expect(next.agents()[0]).toMatchObject({ trustStep: false, launchSeq: 43, running: true });
  });

  it('resumes a relaunch past the trust step while Codex trusts Cowork’s hooks', async () => {
    const { h, codex, launcher } = codexHarness({
      codex: codexDeps({ hooks: 'trusted' }),
      relaunch: (id) => ({ ok: true, answer: codexRelaunched({ session_id: id }) }),
    });
    expect(await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 })).toEqual({ ok: true });
    expect(codex.hookTrust).toHaveBeenCalledOnce();
    expect(codex.installShellHelper).toHaveBeenCalledExactlyOnceWith(ACCOUNT_HOME);
    expect(h.hosts[0].started[0].args[0]).toBe('resume');
    expect(launcher.agents()[0]).toMatchObject({ trustStep: false });
  });
});
