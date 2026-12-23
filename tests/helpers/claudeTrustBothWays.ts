/* Claude Code folder trust, both ways: a Project with seventeen repositories
   and two extra folders, launched through the real launcher and the real
   preflight with each of six sets of answers, in Claude Code and Codex tabs,
   at a first go and at a restore, and in seven edge cells (EDGE_CELLS). Each
   launch records its arguments, working folder, the hosted tab row desktop
   main wrote, the request cowork.rules was written for, every Claude Code
   trust write, and the folders Claude Code is left to ask about. The login
   shell, the CLIs, git and the sidecar are faked, and the run's own folder is
   written as <root>.

   Each launch's Claude Code config file is real: the trust write lands in
   it, and desktop main reads it back for the folders the tab still waits
   on. A restore starts from the config file its go's answer set left, as a
   restore after Cowork closed finds it.

   The faked sidecar answers go through the commit's own parsers
   (parseGoCheckAnswer and parseRelaunchAnswer), so the answers' claude_trust
   field reads at every commit as that commit's desktop main reads it: the
   base drops it. A Claude Code relaunch answer passes the worktrees the
   paired cowork-server's own run gives (RelaunchDirs): its
   tests/factory/both_ways_claude_trust.py, through its relaunch-dirs command
   for the code a head run pairs with, and through its base fixture
   (SIDECAR_BASE_FIXTURE) for the base.

   This module imports at run time only what b70371c7a, the merge base, had,
   apart from types, which no run loads. So
   src/main/factory/claude-trust-both-ways.test.ts runs it at the head, and
   this version of it ran once in an export of b70371c7a (git archive, with
   this file copied in) to capture the base column in
   src/main/factory/__fixtures__/claude-trust-launches-b70371c7a.json. */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import type { HostedTabSpawned, RelaunchRequest, StartHarness } from '../../src/shared/factory-contract';
import type { LaunchResult, ResumeResult } from '../../src/shared/factory-launch';
import type { CodexPermissionReading } from '../../src/shared/factory-permission';
import type { ResumeSignal } from '../../src/shared/factory-resume';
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
/* The Project's own Library folder, which the library cell adds to its
   library_folders and its extra folders. */
export const LIBRARY_FOLDER = '<root>/library';
/* An extra folder inside repo_02's main checkout, which the
   folder_inside_repository cell adds and trusts. */
export const INSIDE_FOLDER = '<root>/checkouts/repo_02/docs';
/* The folder above every main checkout, which the parent_trusted cell's
   config file trusts, as a person who trusted ~/Projects in their own
   terminal has it. */
export const PARENT_FOLDER = '<root>';
/* The config folder a CLAUDE_CONFIG_DIR in the claude_config_dir cell's
   login shell names. */
export const CLAUDE_CONFIG_DIR = '<root>/claude-config';
/* The start line a go's sidecar answer carries, and Start again's. */
export const START_LINE = 'Start work item 12.';

/* The grid's launches: a Claude Code tab's first go and its restore after
   Cowork closed, and the same two for a Codex tab. The start_again edge
   cell's Start again on a Claude Code tab waiting at its trust prompt is
   `claude_start_again`. */
export const TRUST_SHAPES = ['claude_go', 'claude_restore', 'codex_go', 'codex_restore'] as const;
export type TrustShape = (typeof TRUST_SHAPES)[number] | 'claude_start_again';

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

/* Per answer set, the worktrees a Claude Code relaunch answer passes after
   the working one (extra_dirs), by repository id, in their order, as the
   paired cowork-server's run measured them (relaunch_dirs). */
export type RelaunchDirs = Readonly<Record<AnswerSet, readonly string[]>>;

/* The paired cowork-server's base capture, whose relaunch_dirs the base
   column passes. */
export const SIDECAR_BASE_FIXTURE = 'tests/factory/fixtures/claude_trust_both_ways_aaecf5661.json';

/* The Factory API marker of a sidecar that takes a spawn's trust_folders
   (CLAUDE_TRUST_WAIT_MARKER), written out since the base has none. */
const TRUST_WAIT_MARKER = 'claude-trust-wait';

export interface TrustAnswers {
  readonly trusted_resources: readonly string[];
  readonly declined_resources: readonly string[];
  readonly trusted_folders: readonly string[];
  readonly declined_folders: readonly string[];
}

/* A Claude Code config file's projects, by folder. */
export type ConfigProjects = Record<string, Record<string, unknown>>;

/* One launch of the run, named by its inputs. Each folder is a <root> path. */
export interface TrustCell {
  /* `<shape>/<answers>` for the grid, the edge's own name for an edge cell. */
  readonly name: string;
  readonly shape: TrustShape;
  /* The answers the launch's sidecar answer carries. */
  readonly answers: AnswerSet;
  /* The answers of the go before it: a Claude Code restore starts from the
     config file the grid's go with these answers left, and Start again
     follows a go with them in the same run of Cowork. */
  readonly goAnswers?: AnswerSet;
  /* What the tab's config file already holds, as the person's own terminal
     left it. */
  readonly seed?: ConfigProjects;
  /* The Project's extra folders, EXTRA_FOLDERS when absent. */
  readonly extraFolders?: readonly string[];
  /* The answer's library_folders, none when absent. */
  readonly libraryFolders?: readonly string[];
  /* Extra folders the person trusted beyond the answer set's. */
  readonly alsoTrustedFolders?: readonly string[];
  /* The login shell's CLAUDE_CONFIG_DIR, none when absent. */
  readonly claudeConfigDir?: string;
}

const TRUSTED = { hasTrustDialogAccepted: true } as const;

/* The grid: every answer set in each shape, in the order the run takes. */
export const GRID_CELLS: readonly TrustCell[] = ANSWER_SETS.flatMap((answers) => TRUST_SHAPES.map((shape): TrustCell => ({
  name: `${shape}/${answers}`, shape, answers, ...(shape === 'claude_restore' && { goAnswers: answers }),
})));

/* The cells the grid lacks, each a Claude Code launch:
   - parent_trusted: the config file trusts the folder above every main
     checkout, which Claude Code 2.1.352 doesn't read as trust of a
     repository below it, so every repository still waits.
   - checkout_trusted: the config file trusts repo_03's main checkout, so
     repo_03 never waits and gets no write.
   - folder_inside_repository: a trusted extra folder inside repo_02's main
     checkout, which gets no lasting trust of its own and waits with no
     answer.
   - library: the Project's Library folder, unanswered, beside all_yes.
   - start_again: Start again after the person saved all_yes for an agent
     whose go had no answers.
   - restore_after_change: a restore after the person declined repo_05 since
     an all_yes go.
   - claude_config_dir: an all_yes go whose login shell names
     CLAUDE_CONFIG_DIR. */
export const EDGE_CELLS: readonly TrustCell[] = [
  { name: 'parent_trusted', shape: 'claude_go', answers: 'unanswered', seed: { [PARENT_FOLDER]: TRUSTED } },
  { name: 'checkout_trusted', shape: 'claude_go', answers: 'unanswered', seed: { '<root>/checkouts/repo_03': TRUSTED } },
  {
    name: 'folder_inside_repository', shape: 'claude_go', answers: 'unanswered', extraFolders: [...EXTRA_FOLDERS, INSIDE_FOLDER],
    alsoTrustedFolders: [INSIDE_FOLDER],
  },
  { name: 'library', shape: 'claude_go', answers: 'all_yes', extraFolders: [...EXTRA_FOLDERS, LIBRARY_FOLDER], libraryFolders: [LIBRARY_FOLDER] },
  { name: 'start_again', shape: 'claude_start_again', answers: 'all_yes', goAnswers: 'unanswered' },
  { name: 'restore_after_change', shape: 'claude_restore', answers: 'one_no', goAnswers: 'all_yes' },
  { name: 'claude_config_dir', shape: 'claude_go', answers: 'all_yes', claudeConfigDir: CLAUDE_CONFIG_DIR },
];

export const TRUST_CELLS: readonly TrustCell[] = [...GRID_CELLS, ...EDGE_CELLS];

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

/* The answers a cell's launch carries (`set`, the cell's own when absent),
   with the extra folders it trusts beyond the set's. */
export function cellAnswers(cell: TrustCell, set: AnswerSet = cell.answers): TrustAnswers {
  const answers = answersFor(set);
  return { ...answers, trusted_folders: [...answers.trusted_folders, ...(cell.alsoTrustedFolders ?? [])] };
}

/* The tab's config file in a cell, as a <root> path. */
export function configFileOf(cell: TrustCell): string {
  return `${cell.claudeConfigDir ?? '<root>/home'}/.claude.json`;
}

/* A relaunch_dirs map from the paired cowork-server, read from `source`:
   each answer set's worktrees, each a repository of this run. */
export function parseRelaunchDirs(value: unknown, source: string): RelaunchDirs {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${source} holds no relaunch_dirs map`);
  const map = value as Record<string, unknown>;
  const dirs: Partial<Record<AnswerSet, readonly string[]>> = {};
  for (const set of ANSWER_SETS) {
    const labels = map[set];
    if (!Array.isArray(labels) || !labels.every((label) => typeof label === 'string' && REPOSITORIES.includes(label))) {
      throw new Error(`${source} names no list of this run's repositories for ${set}: ${JSON.stringify(labels)}`);
    }
    dirs[set] = labels as string[];
  }
  return dirs as RelaunchDirs;
}

/* The relaunch_dirs of the paired cowork-server's base capture, from its
   checkout `checkout`. */
export async function sidecarBaseRelaunchDirs(checkout: string): Promise<RelaunchDirs> {
  const fixture = JSON.parse(await readFile(join(checkout, SIDECAR_BASE_FIXTURE), 'utf8')) as { readonly relaunch_dirs?: unknown };
  return parseRelaunchDirs(fixture.relaunch_dirs, SIDECAR_BASE_FIXTURE);
}

/* The relaunch_dirs the paired cowork-server's routes give at the code its
   checkout `checkout` holds, from its relaunch-dirs command, which prints
   the map alone on stdout. It takes about 85 seconds. */
export async function sidecarRelaunchDirs(checkout: string): Promise<RelaunchDirs> {
  const { stdout } = await promisify(execFile)('uv', [
    'run', '--locked', '--inexact', '--directory', checkout, 'python', '-m', 'tests.factory.both_ways_claude_trust', 'relaunch-dirs',
  ], { maxBuffer: 16 * 1024 * 1024 });
  return parseRelaunchDirs(JSON.parse(stdout), `${checkout}'s relaunch-dirs command`);
}

/* A trust write: the config file and the roots, as <root> paths. */
export interface CapturedTrustWrite {
  readonly configFile: string;
  readonly roots: readonly string[];
}

export interface TrustLaunch {
  readonly cell: string;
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
     the spawn sends none, as at the base and for Codex. The row holds each
     folder's whole entry. */
  readonly trustWait: readonly string[] | null;
  /* The folders Claude Code is left to ask about: the working folder, then
     each --add-dir folder in the line's order, whose root the config file
     doesn't trust once the launch has written to it. null for Codex. */
  readonly claudeAsks: readonly string[] | null;
}

export interface TrustLaunches {
  readonly commit: string;
  readonly relaunchDirs: RelaunchDirs;
  readonly launches: readonly TrustLaunch[];
}

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const CLAUDE_SESSION = '6f1c1a52-0b7e-4d2a-9c33-0d8f1c2e7a44';
const CODEX_CONVERSATION = '0199c0de-7a1e-7c2d-8e3f-000000000042';
const CLAUDE_VERSION = '2.1.337';
const CODEX_VERSION = '0.174.0';
const GO_SEQ = 41;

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

/* The repository whose main checkout holds `folder`, or is it. */
function checkoutHolding(root: string, folder: string): string | undefined {
  return REPOSITORIES.find((name) => folder === checkoutOf(root, name) || folder.startsWith(`${checkoutOf(root, name)}/`));
}

function isCodex(shape: TrustShape): boolean {
  return shape.startsWith('codex_');
}

/* The answers as the sidecar sends them in this run, with each declined
   repository's checkout, which it leaves out when there is none. */
function trustField(answers: TrustAnswers, root: string): TrustAnswers & { readonly declined_checkouts?: readonly string[] } {
  const atRun = (folder: string) => folder.split('<root>').join(root);
  const declinedCheckouts = answers.declined_resources.map((repository) => checkoutOf(root, repository));
  return {
    ...answers, trusted_folders: answers.trusted_folders.map(atRun), declined_folders: answers.declined_folders.map(atRun),
    ...(declinedCheckouts.length > 0 && { declined_checkouts: declinedCheckouts }),
  };
}

function goBody(cell: TrustCell, sessionId: string, root: string, answers: TrustAnswers): Record<string, unknown> {
  const codex = isCodex(cell.shape);
  const atRun = (folder: string) => folder.split('<root>').join(root);
  return {
    session_id: sessionId, launch_seq: GO_SEQ, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
    harness: codex ? 'codex_tab' : 'claude_code', launch_mode: codex ? null : 'own_login',
    model: codex ? 'gpt-6-astra' : 'claude-sonnet-5-5', effort: 'high', ultracode: false, mode: 'manual', permission_mode: null,
    start_line: START_LINE, memory_md: '# Rules\n', auto_memory_directory: null,
    plugin_skills: codex ? [] : [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }], sideload_locked: false, hooks_locked: false,
    library_folders: (cell.libraryFolders ?? []).map(atRun), extra_folders: (cell.extraFolders ?? EXTRA_FOLDERS).map(atRun),
    claude_trust: trustField(answers, root),
  };
}

/* A relaunch's answer for the row the go wrote. A Codex restore passes the
   other sixteen worktrees as that row has them, as cowork-server answers at
   both commits; a Claude Code relaunch passes the worktrees the paired
   cowork-server's run gives for the answers it carries (`relaunchDirs`),
   each named with its repository (worktree_resources). Start again carries
   the go's start line on a fresh conversation, as cowork-server answers it
   for a launch no process carried past Claude Code's trust prompt. */
function relaunchBody(cell: TrustCell, sessionId: string, root: string, relaunchDirs: RelaunchDirs, request: RelaunchRequest): Record<string, unknown> {
  const others = isCodex(cell.shape) ? REPOSITORIES.slice(1) : relaunchDirs[cell.answers];
  const startAgain = request.intent === 'start_again';
  const atRun = (folder: string) => folder.split('<root>').join(root);
  const common = {
    session_id: sessionId, launch_seq: GO_SEQ + 1, name: 'start-work-12', flow_agent: 'start_work', work_item_id: '00000012-0000-4000-8000-000000000012',
    cwd: worktreeOf(root, WORKING_REPOSITORY), worktree: `wt_${WORKING_REPOSITORY}`,
    extra_dirs: others.map((repository) => worktreeOf(root, repository)), effort: 'high', resume_effort: 'high', ultracode: false,
    resume_model: null, permission_pick: null, permission_mode: null, memory_md: '# Rules\n', auto_memory_directory: null, tab_open: true, ports: {},
    sideload_locked: false, hooks_locked: false, trust_step: false, ask_first: false, pick_hint: null, library_folders: (cell.libraryFolders ?? []).map(atRun),
    extra_folders: (cell.extraFolders ?? EXTRA_FOLDERS).map(atRun), claude_trust: trustField(cellAnswers(cell), root),
  };
  if (!isCodex(cell.shape)) {
    return {
      ...common, harness: 'claude_code', harness_session_id: CLAUDE_SESSION, model: 'claude-sonnet-5-5', conversation_empty: startAgain,
      start_line: startAgain ? START_LINE : null,
      plugin_skills: [{ name: 'findings-format', markdown: '# Save your findings\n', files: [] }],
      worktree_resources: [WORKING_REPOSITORY, ...others].map((repository) => ({ path: worktreeOf(root, repository), resource_id: repository })),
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

async function readProjectsOf(configFile: string): Promise<ConfigProjects> {
  const config = JSON.parse(await readFile(configFile, 'utf8')) as { projects?: ConfigProjects };
  return config.projects ?? {};
}

/* Whether Claude Code 2.1.352 trusts `folder`, as a real run shows it: a
   worktree by its repository's main checkout's own entry, and a folder in a
   main checkout by that checkout's own entry, which no trusted folder above
   the checkout covers; a folder outside any repository by its own entry or
   one above it. */
function claudeTrusts(projects: ConfigProjects, root: string, folder: string): boolean {
  const repository = REPOSITORIES.find((name) => folder === worktreeOf(root, name)) ?? checkoutHolding(root, folder);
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
  cell: TrustCell, parent: string, relaunchDirs: RelaunchDirs, goProjects: ConfigProjects,
): Promise<{ readonly launch: TrustLaunch; readonly projects: ConfigProjects }> {
  const root = await realpath(await mkdtemp(join(parent, 'launch-')));
  const atRun = (folder: string) => folder.split('<root>').join(root);
  const home = join(root, 'home');
  const configDir = cell.claudeConfigDir === undefined ? null : atRun(cell.claudeConfigDir);
  for (const folder of [
    home, ...(configDir === null ? [] : [configDir]), ...(cell.extraFolders ?? EXTRA_FOLDERS).map(atRun),
    ...REPOSITORIES.flatMap((repository) => [worktreeOf(root, repository), join(checkoutOf(root, repository), '.git', 'worktrees', repository)]),
  ]) {
    await mkdir(folder, { recursive: true });
  }
  /* Each worktree's .git file, which git's record of the worktree names back. */
  for (const repository of REPOSITORIES) {
    await writeFile(join(worktreeOf(root, repository), '.git'), `gitdir: ${join(checkoutOf(root, repository), '.git', 'worktrees', repository)}\n`);
  }
  /* The tab's config file, as Claude Code made it at its first start, with
     what the go before left in it and what the person's own terminal
     trusted, at this launch's root. */
  const configFile = atRun(configFileOf(cell));
  const seed = { ...goProjects, ...cell.seed };
  await writeFile(configFile, JSON.stringify({ projects: JSON.parse(JSON.stringify(seed).split('<root>').join(root)) as ConfigProjects }));
  const account = join(root, 'account');
  const env = { HOME: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', ...(configDir !== null && { CLAUDE_CONFIG_DIR: configDir }) };
  const hosts: StartedHost[] = [];
  const rows: HostedTabSpawned[] = [];
  const rulesRequests: CodexRulesRequest[] = [];
  const trustWrites: CapturedTrustWrite[] = [];
  const atRoot = (value: string) => value.split(root).join('<root>');
  let uuid = 0;
  const ok = async () => ({ ok: true as const });
  const goAnswers = cellAnswers(cell, cell.shape === 'claude_start_again' ? cell.goAnswers : cell.answers);
  const client = {
    servesMarker: async (marker: string) => (marker === TRUST_WAIT_MARKER ? 'served' as const : 'not_served' as const),
    goCheck: async (request: { readonly session_id: string; readonly harness?: StartHarness }) => {
      const answer = parseGoCheckAnswer(goBody(cell, request.session_id, root, goAnswers), request.session_id, request.harness);
      if (!answer) throw new Error(`the ${cell.name} go answer did not parse`);
      return { ok: true as const, answer, target: { origin: 'http://127.0.0.1:47311', headers: {}, generation: 'g' } };
    },
    relaunch: async (sessionId: string, request: RelaunchRequest) => {
      const answer = parseRelaunchAnswer(relaunchBody(cell, sessionId, root, relaunchDirs, request), sessionId);
      if (!answer) throw new Error(`the ${cell.name} relaunch answer did not parse`);
      return { ok: true as const, answer };
    },
    /* The go's process waits at Claude Code's trust prompt, as the row
       Start again reads says. */
    resumeSignal: async (): Promise<ResumeSignal> => ({
      launch_seq: GO_SEQ, turn_seq: 0, hook_ready: false, harness_session_id: null, state: 'waiting_on_trust',
    }),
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
    prepareWorktrees: async () => ({ ok: true, shellFallback: null, answer: { setup: null, worktrees: preparedFolders(root) } }),
    releaseWorktrees: async () => ({ skipped: null, removed: [], error: null }),
    mainCheckoutRoot: async () => null,
    /* The head's: git places each worktree in its repository's main
       checkout as a linked worktree, each folder in a main checkout in that
       checkout, and each other folder outside any repository. b70371c7a's
       launcher has no such dependency and never calls it. */
    claudeTrust: {
      gitRoots: async (folder) => {
        const worktree = REPOSITORIES.find((name) => folder === worktreeOf(root, name));
        if (worktree) {
          return {
            kind: 'repository', topLevel: folder, commonDir: join(checkoutOf(root, worktree), '.git'),
            gitDir: join(checkoutOf(root, worktree), '.git', 'worktrees', worktree), backLink: join(folder, '.git'),
          };
        }
        const checkout = checkoutHolding(root, folder);
        if (checkout) {
          const gitDir = join(checkoutOf(root, checkout), '.git');
          return { kind: 'repository', topLevel: checkoutOf(root, checkout), commonDir: gitDir, gitDir, backLink: null };
        }
        return { kind: 'not_repository' };
      },
      realpath: (folder) => realpath(folder),
      /* Writes only this launch's own config file. Any other file, such as
         the developer's own ~/.claude.json, throws before it is read, and
         trustWrites still names it, so the run fails with nothing written
         outside its folder. */
      record: async (file, roots) => {
        trustWrites.push({ configFile: atRoot(file), roots: roots.map(atRoot) });
        if (file !== configFile) throw new Error(`the launch named ${file}, not its own config file ${configFile}`);
        const config = JSON.parse(await readFile(file, 'utf8')) as { projects?: ConfigProjects };
        const projects = config.projects ?? {};
        for (const each of roots) projects[each] = { ...projects[each], hasTrustDialogAccepted: true };
        await writeFile(file, JSON.stringify({ ...config, projects }));
        return { kind: 'recorded', roots };
      },
    },
    readPermissionKeys: ({ workingFolder, mainCheckoutRoot, env: keysEnv }) => readClaudePermissionKeys({
      ...claudeConfigLocations(keysEnv, '/nonexistent-home'), workingFolder, mainCheckoutRoot, managedDir: join(root, 'managed'),
      preferencesDir: join(root, 'preferences'),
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
  /* Where the captured launch's hosts, rows and trust writes start: after
     the go, for Start again. */
  let from = { hosts: 0, rows: 0, trustWrites: 0 };
  let result: LaunchResult | ResumeResult;
  switch (cell.shape) {
    case 'claude_go': result = await launcher.launch('ask_1'); break;
    case 'claude_restore': result = await launcher.relaunch(SESSION, { intent: 'restore', announce: false, seq: GO_SEQ }); break;
    case 'codex_go': result = await launcher.launch('ask_1', undefined, { harness: 'codex_tab' }); break;
    case 'codex_restore': result = await launcher.relaunch(SESSION, { intent: 'restore', harness: 'codex_tab', announce: false, seq: GO_SEQ }); break;
    case 'claude_start_again': {
      const go = await launcher.launch('ask_1');
      if (!go.ok) throw new Error(`the ${cell.name} go did not launch: ${resultText(go)}`);
      from = { hosts: hosts.length, rows: rows.length, trustWrites: trustWrites.length };
      result = await launcher.startAgain(SESSION);
      break;
    }
  }
  const start = hosts[from.hosts]?.started[0];
  const row = rows[from.rows];
  const rules = rulesRequests[0];
  try {
    const projects = await readProjectsOf(configFile);
    const asks = start && !isCodex(cell.shape)
      ? askedFolders(start.cwd, start.args).filter((folder) => !claudeTrusts(projects, root, folder)).map(atRoot)
      : null;
    return {
      launch: {
        cell: cell.name,
        shape: cell.shape,
        answers: cell.answers,
        result: resultText(result),
        cwd: start ? atRoot(start.cwd) : null,
        args: start ? start.args.map(atRoot) : null,
        row: row ? JSON.parse(atRoot(JSON.stringify(row))) as HostedTabSpawned : null,
        rulesExtraDirs: rules ? rules.extraDirs.map(atRoot) : null,
        trustWrites: trustWrites.slice(from.trustWrites),
        trustWait: row?.trust_folders ? row.trust_folders.map((folder) => atRoot(folder.folder)) : null,
        claudeAsks: asks,
      },
      projects: JSON.parse(atRoot(JSON.stringify(projects))) as ConfigProjects,
    };
  } finally {
    for (const host of hosts) host.hangUp();
  }
}

/* Every cell's launch (TRUST_CELLS) at the commit this module runs in, with
   a Claude Code relaunch passing `relaunchDirs`' worktrees. A Claude Code
   restore starts from the config file the grid's Claude Code go with its
   goAnswers left. */
export async function captureTrustLaunches(commit: string, relaunchDirs: RelaunchDirs): Promise<TrustLaunches> {
  const parent = await mkdtemp(join(tmpdir(), 'claude-trust-launches-'));
  try {
    const launches: TrustLaunch[] = [];
    const afterGo = new Map<AnswerSet, ConfigProjects>();
    for (const cell of TRUST_CELLS) {
      const goProjects = cell.shape === 'claude_restore' && cell.goAnswers ? afterGo.get(cell.goAnswers) : {};
      if (goProjects === undefined) throw new Error(`no Claude Code go with ${cell.goAnswers} ran before ${cell.name}`);
      const captured = await captureOne(cell, parent, relaunchDirs, goProjects);
      if (GRID_CELLS.includes(cell) && cell.shape === 'claude_go') afterGo.set(cell.answers, captured.projects);
      launches.push(captured.launch);
    }
    return { commit, relaunchDirs, launches };
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}
