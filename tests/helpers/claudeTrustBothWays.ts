/* Claude Code folder trust, both ways: a Project with seventeen repositories
   and two extra folders, launched through the real launcher and the real
   preflight with each of six sets of answers, in Claude Code and Codex tabs,
   at a first go and at a restore. Each launch records its arguments, working
   folder, the hosted tab row desktop main wrote, the request cowork.rules was
   written for, every Claude Code trust write, and the folders Claude Code is
   left to ask about. The login shell, the CLIs, git and the sidecar are
   faked, and the run's own folder is written as <root>.

   Each launch's Claude Code config file is real: the trust write lands in
   it, and desktop main reads it back for the folders the tab still waits
   on. A restore starts from the config file its answer set's go left, as a
   restore after Cowork closed finds it.

   The faked sidecar answers go through the commit's own parsers
   (parseGoCheckAnswer and parseRelaunchAnswer), so the answers' claude_trust
   field reads at every commit as that commit's desktop main reads it: the
   base drops it. The faked sidecar's relaunch answer follows one of two
   rules (RelaunchRule), since the sidecar's own commit decides which
   worktrees a Claude Code relaunch passes.

   This module imports at run time only what 683d702c5 had, apart from types,
   which no run loads, so src/main/factory/claude-trust-both-ways.test.ts
   runs it at the head, and the same module ran once in an export of
   683d702c5 (git archive, with this file copied in) to capture the base
   column in src/main/factory/__fixtures__/claude-trust-launches-<commit>.json. */
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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

/* The Project's repositories, `repo_01` to `repo_17`. A go works in
   `repo_01`'s worktree and gets the other sixteen on --add-dir. */
export const REPOSITORY_COUNT = 17;
export const REPOSITORIES = Array.from({ length: REPOSITORY_COUNT }, (_, at) => `repo_${String(at + 1).padStart(2, '0')}`);
export const WORKING_REPOSITORY = REPOSITORIES[0];
/* The Project's two extra folders, as the capture writes them. */
export const EXTRA_FOLDERS = ['<root>/factory-notes', '<root>/Prompts Folder'] as const;

/* The launches: a Claude Code tab's first go and its restore after Cowork
   closed, and the same two for a Codex tab. */
export const TRUST_SHAPES = ['claude_go', 'claude_restore', 'codex_go', 'codex_restore'] as const;
export type TrustShape = (typeof TRUST_SHAPES)[number];

/* What the person answered, by resource id and by extra folder.
   - unanswered: nothing yet.
   - all_yes: Trust for every repository and both folders.
   - one_no: Don't trust for repo_05, Trust for the rest.
   - folder_no: Don't trust for the Prompts Folder, the rest unanswered.
   - working_no: Don't trust for repo_01, which the go works in.
   - mixed: Don't trust for repo_02, repo_09, repo_17 and the notes folder,
     Trust for the rest. */
export const ANSWER_SETS = ['unanswered', 'all_yes', 'one_no', 'folder_no', 'working_no', 'mixed'] as const;
export type AnswerSet = (typeof ANSWER_SETS)[number];

/* The worktrees the faked sidecar's relaunch answer passes a Claude Code tab:
   - keeps_row: the row's extra_dirs as the go wrote them, as cowork-server
     answered before it read the trust answers on a relaunch.
   - drops_declined: the row's extra_dirs less each worktree whose repository
     the answers decline, never the working folder, as cowork-server's
     relaunch answers with claude_trust.declined_worktrees. */
export type RelaunchRule = 'keeps_row' | 'drops_declined';

/* The Factory API marker of a sidecar that takes a spawn's trust_folders
   (CLAUDE_TRUST_WAIT_MARKER), written out since the base has none. */
const TRUST_WAIT_MARKER = 'claude-trust-wait';

export interface TrustAnswers {
  readonly trusted_resources: readonly string[];
  readonly declined_resources: readonly string[];
  readonly trusted_folders: readonly string[];
  readonly declined_folders: readonly string[];
}

/* The answers each set sends, with the extra folders as <root> paths. */
export function answersFor(set: AnswerSet): TrustAnswers {
  const [notes, prompts] = EXTRA_FOLDERS;
  const except = (declined: readonly string[]) => REPOSITORIES.filter((repository) => !declined.includes(repository));
  switch (set) {
    case 'unanswered': return { trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [] };
    case 'all_yes': return { trusted_resources: REPOSITORIES, declined_resources: [], trusted_folders: [notes, prompts], declined_folders: [] };
    case 'one_no': return { trusted_resources: except(['repo_05']), declined_resources: ['repo_05'], trusted_folders: [notes, prompts], declined_folders: [] };
    case 'folder_no': return { trusted_resources: [], declined_resources: [], trusted_folders: [], declined_folders: [prompts] };
    case 'working_no': return { trusted_resources: [], declined_resources: [WORKING_REPOSITORY], trusted_folders: [], declined_folders: [] };
    case 'mixed': {
      const declined = ['repo_02', 'repo_09', 'repo_17'];
      return { trusted_resources: except(declined), declined_resources: declined, trusted_folders: [prompts], declined_folders: [notes] };
    }
  }
}

/* A trust write: the config file and the roots, as <root> paths. */
export interface CapturedTrustWrite {
  readonly configFile: string;
  readonly roots: readonly string[];
}

export interface TrustLaunch {
  readonly shape: TrustShape;
  readonly answers: AnswerSet;
  readonly result: string;
  readonly cwd: string | null;
  readonly args: readonly string[] | null;
  readonly row: HostedTabSpawned | null;
  /* The --add-dir list cowork.rules was written for; null for Claude Code. */
  readonly rulesExtraDirs: readonly string[] | null;
  readonly trustWrites: readonly CapturedTrustWrite[];
  /* The folders the spawn's trust_folders names, in its order; null when
     the spawn sends none, as at the base and for Codex. */
  readonly trustWait: readonly string[] | null;
  /* The folders Claude Code is left to ask about: the working folder, then
     each --add-dir folder in the line's order, whose root the config file
     doesn't trust once the launch has written to it. null for Codex. */
  readonly claudeAsks: readonly string[] | null;
}

export interface TrustLaunches {
  readonly commit: string;
  readonly relaunchRule: RelaunchRule;
  readonly launches: readonly TrustLaunch[];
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

/* Each repository's worktree and main checkout under the launch's root. */
const worktreeOf = (root: string, repository: string) => join(root, 'worktrees', repository);
const checkoutOf = (root: string, repository: string) => join(root, 'checkouts', repository);

function isCodex(shape: TrustShape): boolean {
  return shape.startsWith('codex_');
}

function trustField(set: AnswerSet, root: string): TrustAnswers {
  const answers = answersFor(set);
  const atRun = (folder: string) => folder.split('<root>').join(root);
  return { ...answers, trusted_folders: answers.trusted_folders.map(atRun), declined_folders: answers.declined_folders.map(atRun) };
}

function extraFolders(root: string): string[] {
  return EXTRA_FOLDERS.map((folder) => folder.split('<root>').join(root));
}

function goBody(shape: TrustShape, sessionId: string, root: string, set: AnswerSet): Record<string, unknown> {
  const codex = isCodex(shape);
  return {
    session_id: sessionId, launch_seq: 41, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
    harness: codex ? 'codex_tab' : 'claude_code', launch_mode: codex ? null : 'own_login',
    model: codex ? 'gpt-6-astra' : 'claude-sonnet-5-5', effort: 'high', ultracode: false, mode: 'manual', permission_mode: null,
    start_line: 'Start work item 12.', memory_md: '# Rules\n', auto_memory_directory: null,
    plugin_skills: codex ? [] : [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }], sideload_locked: false,
    library_folders: [], extra_folders: extraFolders(root), claude_trust: trustField(set, root),
  };
}

/* A restore's answer: the row the go wrote, whose extra_dirs are the other
   sixteen worktrees, as the base's go writes them, less what `rule` drops
   for a Claude Code tab. */
function relaunchBody(shape: TrustShape, sessionId: string, root: string, set: AnswerSet, rule: RelaunchRule): Record<string, unknown> {
  const declined = rule === 'drops_declined' && !isCodex(shape) ? answersFor(set).declined_resources : [];
  const others = REPOSITORIES.slice(1).filter((repository) => !declined.includes(repository));
  const common = {
    session_id: sessionId, launch_seq: 42, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
    cwd: worktreeOf(root, WORKING_REPOSITORY), worktree: `wt_${WORKING_REPOSITORY}`,
    extra_dirs: others.map((repository) => worktreeOf(root, repository)), effort: 'high', resume_effort: 'high', ultracode: false,
    resume_model: null, permission_pick: null, permission_mode: null, memory_md: '# Rules\n', auto_memory_directory: null, tab_open: true, ports: {},
    sideload_locked: false, trust_step: false, ask_first: false, pick_hint: null, library_folders: [], extra_folders: extraFolders(root),
    claude_trust: trustField(set, root),
  };
  if (!isCodex(shape)) {
    return {
      ...common, harness: 'claude_code', harness_session_id: CLAUDE_SESSION, model: 'claude-sonnet-5-5', conversation_empty: false, start_line: null,
      plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }],
    };
  }
  return { ...common, harness: 'codex_tab', harness_session_id: CODEX_CONVERSATION, model: 'gpt-6-astra', conversation_empty: false, start_line: null, plugin_skills: [] };
}

function preparedFolders(root: string): PreparedWorktree[] {
  return REPOSITORIES.map((repository) => ({
    worktreeId: `wt_${repository}`, resourceId: repository, path: worktreeOf(root, repository), commit: 'abc1234', sourceDirty: false, reused: false,
  }));
}

function codexConfig(folderNamed: boolean): CodexLaunchConfig {
  const reading: CodexPermissionReading = {
    harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, fileKeys: [], unknown: null, adminFile: null,
    managed: null, configFile: '/nonexistent/.codex/config.toml', rulesFile: '/nonexistent/.codex/rules/default.rules', codexHomeFromEnv: false,
  };
  return {
    userExporter: false, askServers: [], apps: [], folderTrust: folderNamed ? 'trusted' : null, unloadedServer: null,
    privateUrlServer: null, reservedServers: [], managedSkipsAsks: null, retiredSetting: null, invalidSetting: null, reading,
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

/* A Claude Code config file's projects, by folder. */
type ConfigProjects = Record<string, Record<string, unknown>>;

async function readProjectsOf(configFile: string): Promise<ConfigProjects> {
  const config = JSON.parse(await readFile(configFile, 'utf8')) as { projects?: ConfigProjects };
  return config.projects ?? {};
}

/* Whether Claude Code 2.1.352 trusts `folder`, as a real run shows it: a
   worktree by its repository's main checkout's own entry, which no trusted
   folder above that checkout covers, and a folder outside any repository by
   its own entry or one above it. */
function claudeTrusts(projects: ConfigProjects, root: string, folder: string): boolean {
  const repository = REPOSITORIES.find((name) => folder === worktreeOf(root, name));
  if (repository) return projects[checkoutOf(root, repository)]?.hasTrustDialogAccepted === true;
  for (let at = folder; ; at = dirname(at)) {
    if (projects[at]?.hasTrustDialogAccepted === true) return true;
    if (dirname(at) === at) return false;
  }
}

/* The folders a started Claude Code tab asks about, in its order: the
   working folder, then each --add-dir folder. */
function askedFolders(cwd: string, args: readonly string[]): string[] {
  return [cwd, ...args.flatMap((arg, at) => (at > 0 && args[at - 1] === '--add-dir' ? [arg] : []))];
}

async function captureOne(
  shape: TrustShape, set: AnswerSet, parent: string, rule: RelaunchRule, seed: ConfigProjects,
): Promise<{ readonly launch: TrustLaunch; readonly projects: ConfigProjects }> {
  const root = await realpath(await mkdtemp(join(parent, 'launch-')));
  const home = join(root, 'home');
  for (const folder of [home, ...extraFolders(root), ...REPOSITORIES.flatMap((repository) => [
    worktreeOf(root, repository), join(checkoutOf(root, repository), '.git'),
  ])]) {
    await mkdir(folder, { recursive: true });
  }
  /* The tab's config file, as Claude Code made it at its first start, with
     the projects `seed` names at this launch's root. */
  const configFile = join(home, '.claude.json');
  await writeFile(configFile, JSON.stringify({ projects: JSON.parse(JSON.stringify(seed).split('<root>').join(root)) as ConfigProjects }));
  const account = join(root, 'account');
  const env = { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' };
  const hosts: StartedHost[] = [];
  const rows: HostedTabSpawned[] = [];
  const rulesRequests: CodexRulesRequest[] = [];
  const trustWrites: CapturedTrustWrite[] = [];
  const atRoot = (value: string) => value.split(root).join('<root>');
  let uuid = 0;
  const ok = async () => ({ ok: true as const });
  const client = {
    servesMarker: async (marker: string) => marker === TRUST_WAIT_MARKER,
    goCheck: async (request: { readonly session_id: string; readonly harness?: StartHarness }) => {
      const answer = parseGoCheckAnswer(goBody(shape, request.session_id, root, set), request.session_id, request.harness);
      if (!answer) throw new Error(`the ${shape} go answer did not parse`);
      return { ok: true as const, answer, target: { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'g' } };
    },
    relaunch: async (sessionId: string) => {
      const answer = parseRelaunchAnswer(relaunchBody(shape, sessionId, root, set, rule), sessionId);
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
    hookTrust: async () => 'trusted',
    installHeadersHelper: () => {},
    installShellHelper: () => {},
    writeRules: async (request) => {
      rulesRequests.push(request);
      return { ok: true, written: true };
    },
  };
  const deps: FactoryLauncherDeps = {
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
    prepareWorktrees: async () => ({ ok: true, shellFallback: null, answer: { setup: null, worktrees: preparedFolders(root) } }),
    releaseWorktrees: async () => ({ skipped: null, removed: [], error: null }),
    mainCheckoutRoot: async () => null,
    /* The head's: git places each worktree in its repository's main
       checkout, and each extra folder outside any repository. 683d702c5's
       launcher has no such dependency and never calls it. */
    claudeTrust: {
      gitRoots: async (folder) => {
        const repository = REPOSITORIES.find((name) => folder === worktreeOf(root, name));
        return repository
          ? { kind: 'repository', topLevel: folder, commonDir: join(checkoutOf(root, repository), '.git') }
          : { kind: 'not_repository' };
      },
      record: async (file, roots) => {
        trustWrites.push({ configFile: atRoot(file), roots: roots.map(atRoot) });
        const config = JSON.parse(await readFile(file, 'utf8')) as { projects?: ConfigProjects };
        const projects = config.projects ?? {};
        for (const each of roots) projects[each] = { ...projects[each], hasTrustDialogAccepted: true };
        await writeFile(file, JSON.stringify({ ...config, projects }));
        return { kind: 'recorded', roots };
      },
    },
    readPermissionKeys: ({ workingFolder, mainCheckoutRoot, env: keysEnv }) => readClaudePermissionKeys({
      ...claudeConfigLocations(keysEnv, '/nonexistent-home'), workingFolder, mainCheckoutRoot, managedDir: join(root, 'managed'),
    }),
    telemetryChoice: async () => 'cowork',
    writeFolder: async () => ({ ok: true }),
    rewriteFolder: async () => ({ ok: true }),
    removeFolder: async () => {},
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
      resize: () => {}, submitHeld: () => false, toolPending: () => false, coworkEnterSent: () => {}, coworkWordsPressedOut: () => {},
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
    case 'claude_go': result = await launcher.launch('ask_1'); break;
    case 'claude_restore': result = await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: 41 }); break;
    case 'codex_go': result = await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }); break;
    case 'codex_restore': result = await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: 41 }); break;
  }
  const start = hosts[0]?.started[0];
  const rules = rulesRequests[0];
  try {
    const projects = await readProjectsOf(configFile);
    const asks = start && !isCodex(shape)
      ? askedFolders(start.cwd, start.args).filter((folder) => !claudeTrusts(projects, root, folder)).map(atRoot)
      : null;
    return {
      launch: {
        shape,
        answers: set,
        result: resultText(result),
        cwd: start ? atRoot(start.cwd) : null,
        args: start ? start.args.map(atRoot) : null,
        row: rows[0] ? JSON.parse(atRoot(JSON.stringify(rows[0]))) as HostedTabSpawned : null,
        rulesExtraDirs: rules ? rules.extraDirs.map(atRoot) : null,
        trustWrites,
        trustWait: rows[0]?.trust_folders ? rows[0].trust_folders.map((folder) => atRoot(folder.folder)) : null,
        claudeAsks: asks,
      },
      projects: JSON.parse(atRoot(JSON.stringify(projects))) as ConfigProjects,
    };
  } finally {
    for (const host of hosts) host.hangUp();
  }
}

/* Every shape's launch with every answer set, at the commit this module runs
   in, with the faked sidecar's relaunch answering by `rule`. A Claude Code
   restore starts from the config file the same answers' Claude Code go
   left. */
export async function captureTrustLaunches(commit: string, rule: RelaunchRule): Promise<TrustLaunches> {
  const parent = await mkdtemp(join(tmpdir(), 'claude-trust-launches-'));
  try {
    const launches: TrustLaunch[] = [];
    for (const set of ANSWER_SETS) {
      let afterGo: ConfigProjects = {};
      for (const shape of TRUST_SHAPES) {
        const captured = await captureOne(shape, set, parent, rule, shape === 'claude_restore' ? afterGo : {});
        if (shape === 'claude_go') afterGo = captured.projects;
        launches.push(captured.launch);
      }
    }
    return { commit, relaunchRule: rule, launches };
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}
