/*
 * Cowork's skills and MCP server for a Claude Code agent whose organization
 * sets the managed setting disableSideloadFlags. Claude Code then exits 1 on
 * --plugin-dir and --mcp-config, so launch-args.ts leaves both out and this
 * module gives the agent the same two things through the folder the sidecar
 * made for it: a repository's worktree, or the private folder an agent with
 * no repository gets.
 *
 * - Each skill is copied to `<folder>/.claude/skills/cowork-<4 hex of the
 *   session id>-<name>/`, its SKILL.md and each of its files at its path,
 *   beside a `.gitignore` holding `*`, so `git status` shows nothing. A file
 *   the sidecar marks executable gets mode 0755, and every other file 0644.
 *   A name that `git ls-files` shows tracked gets a number after it, and
 *   nothing here removes a tracked folder. The `.gitignore` marks the folder
 *   as Cowork's: nothing here removes a folder without it. A folder holds the
 *   skills of the agent that holds it now: a writer that takes a branch's
 *   folder from another agent removes that agent's skills, and the agent
 *   gets them back with the folder.
 * - One local-scope MCP entry named `cowork` per repository or private
 *   folder, whose command is `<cowork home>/bin/cowork-mcp` with no argument,
 *   added with `claude mcp add-json --scope local` in the tab's environment.
 *   Claude Code files a local-scope entry under the repository's main
 *   checkout, so every worktree of that repository shares it, and the user's
 *   own sessions in the checkout load it too. A private folder is no
 *   checkout, so its entry is filed under the folder itself. The bridge
 *   finds the session through COWORK_SESSION_FOLDER, which only a Cowork
 *   tab's environment holds; a `claude` Cowork didn't start gets a server
 *   with no tools.
 *
 * An entry named `cowork` whose command is anything else belongs to someone
 * else: it is never changed or removed, and the agent starts without
 * Cowork's skills and tools, as one in its Project's own folder does.
 *
 * The entry stays while any agent this app started on that repository may
 * come back: a crash keeps it for Resume and a quit for the restore. The
 * last agent's end removes it, and the first delivery, End or saved release
 * after the app starts removes the entries no agent uses. `claude mcp` calls
 * for one folder run one at a time, and an entry Claude Code filed elsewhere
 * is removed in its own folder's turn.
 */

import { execFile } from 'child_process';
import { constants as fsConstants, type Stats } from 'fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rm, rmdir } from 'fs/promises';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { isLinkedWorktree } from './codex-rules';
import { factoryAgentEnv } from './login-shell-env';
import {
  COWORK_MCP_SERVER, pluginSkillFilePathKey, pluginSkillRefusal, type CoworkTools, type PluginSkill, type PluginSkillFile,
} from '../../shared/factory-contract';
import { diagnostic } from '../../shared/diagnostics';
import { claudeConfigLocations, ConfigReader, diskConfigFiles, isObject } from './permission-keys';
import { coworkMcpServer } from './session-files';

/* Where Claude Code reads a project's skills. */
export const CLAUDE_SKILLS_FOLDER = '.claude/skills';
const CODEX_SKILLS_FOLDER = '.agents/skills';
const CODEX_FOLDER = /^cowork-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-/;
const IGNORE_ALL = '*\n';
/* The marker's name, and `.git`, which git reads as a nested repository's
   folder or a linked worktree's gitfile, each as pluginSkillFilePathKey()
   folds a skill file's path. */
const MARKER_KEY = pluginSkillFilePathKey('.gitignore');
const GIT_KEY = pluginSkillFilePathKey('.git');
const FILE_MODE = 0o644;
/* A skill file the sidecar marks executable, so a script the skill runs by
   its path runs. */
const EXECUTABLE_FILE_MODE = 0o755;
const CLAUDE_MCP_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 15_000;
const OUTPUT_BYTES = 256 * 1024;
const NOTHING_TRACKED: ReadonlySet<string> = new Set();
const LOGGER = 'main.factory.sideload';

/* How an agent gets Cowork's tools: with the flags when nothing locks them,
   else from the folder the sidecar made for it, and not at all in its
   Project's own folder, which has no worktree id. */
export function coworkToolsFor(sideloadLocked: boolean, worktreeId: string | null): CoworkTools {
  if (!sideloadLocked) return 'flags';
  return worktreeId === null ? 'none' : 'local_entry';
}

/* The start of each skill folder a session copies. */
export function skillFolderPrefix(sessionId: string): string {
  return `cowork-${sessionId.slice(0, 4).toLowerCase()}-`;
}

const COWORK_FOLDER = /^cowork-[0-9a-f]{4}-/;

export type LocalEntry = 'absent' | 'ours' | 'foreign';

export interface SideloadDeps {
  /* `<cowork home>/bin/cowork-mcp`, or null when no account runs. */
  readonly coworkMcp: () => string | null;
  /* Runs `claude` with `args` in `cwd`; true when it exits 0. */
  readonly runClaude: (claudePath: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string>>) => Promise<boolean>;
  /* The folder names under CLAUDE_SKILLS_FOLDER that hold a tracked file, or
     null when git can't say. */
  readonly trackedSkillFolders: (worktree: string, env: Readonly<Record<string, string>>, skillsFolder?: string) => Promise<ReadonlySet<string> | null>;
  /* The main checkout of a linked worktree, or null for a main checkout. */
  readonly mainCheckoutRoot: (folder: string, env: Readonly<Record<string, string>>) => Promise<string | null>;
  /* The user's .claude.json for an environment. */
  readonly configFile?: (env: Readonly<Record<string, string | undefined>>) => string;
}

/* The `claude` a launch would run and the tab's environment for it. */
export interface SweepLaunch {
  readonly claudePath: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface DeliverRequest {
  readonly sessionId: string;
  /* The folder the sidecar made for the agent: a worktree or a private folder. */
  readonly worktree: string;
  readonly skills: readonly PluginSkill[];
  readonly claudePath: string;
  readonly env: Readonly<Record<string, string>>;
}

type CodexSkillRequest = Omit<DeliverRequest, 'claudePath'>;

export interface SideloadDelivery {
  /* True only when a session-owned Git worktree received this bundle. */
  codexSkills(request: CodexSkillRequest): Promise<boolean>;
  /* Under the lock: copies the skills and makes sure the shared entry is
     there. `local_entry` when both are in place, else `none`, with what was
     copied removed again. */
  deliver(request: DeliverRequest): Promise<Extract<CoworkTools, 'local_entry' | 'none'>>;
  /* Without the lock: removes the Cowork skills the folder holds, and the
     entry when no agent uses it. */
  clear(request: Omit<DeliverRequest, 'skills'>): Promise<void>;
  /* The agent got its folder back from a writer that took it: the folder's
     skills are its own again. */
  reclaim(sessionId: string): Promise<void>;
  /* The agent ended: removes its skill folders, and the entry after the
     repository's last agent. */
  end(sessionId: string, recoveredCodexWorktree?: string): Promise<void>;
  /* Once per app run: removes the entries this home added that no agent
     uses, such as those a quit left for a restore that never came. `launch`
     costs a read of the login shell, so it runs only while no sweep has run
     and the user's config, as this app's own environment finds it, holds an
     entry of this home's; a launch's delivery sweeps with its own. */
  sweep(launch: () => Promise<SweepLaunch | null>): Promise<void>;
}

interface User {
  readonly worktree: string;
  /* The folder Claude Code files the entry under. */
  readonly project: string;
  readonly claudePath: string;
  readonly env: Readonly<Record<string, string>>;
  /* Copied back when the agent gets its folder back (reclaim). */
  readonly skills: readonly PluginSkill[];
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | undefined)?.code ?? 'unknown';
}

/* Whether `folder` is the root of a git checkout, as a repository's
   worktree is. A private folder has no `.git`, and git asked there would
   answer for whatever repository holds the folder, if any does. A `.git`
   that can't be read counts as one, so git is asked and says whether it
   can answer. */
async function isCheckout(folder: string): Promise<boolean> {
  try {
    await lstat(join(folder, '.git'));
    return true;
  } catch (error) {
    return errorCode(error) !== 'ENOENT';
  }
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/* A folder on the way to the skills that is a link or not a folder stops
   the copy, so nothing lands outside the agent's folder. */
async function realFolder(path: string, make: boolean): Promise<boolean> {
  let stat: Stats;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT' || !make) return false;
    await mkdir(path);
    stat = await lstat(path);
  }
  return stat.isDirectory() && !stat.isSymbolicLink();
}

async function skillsRoot(worktree: string, make: boolean, skillsFolder: string): Promise<string | null> {
  let path = worktree;
  for (const part of skillsFolder.split('/')) {
    path = join(path, part);
    if (!await realFolder(path, make)) return null;
  }
  return path;
}

/* A new file with `mode`, less the umask: O_EXCL refuses one already there
   and O_NOFOLLOW a link. */
async function writeNewFile(path: string, content: string, mode: number): Promise<void> {
  const handle = await open(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, mode);
  try {
    await handle.writeFile(content, 'utf8');
  } finally {
    await handle.close();
  }
}

/* Whether `folder` is a real folder whose `.gitignore` is Cowork's. */
async function isCoworkFolder(folder: string): Promise<boolean> {
  try {
    const stat = await lstat(folder);
    if (!stat.isDirectory()) return false;
    const marker = join(folder, '.gitignore');
    if (!(await lstat(marker)).isFile()) return false;
    return await readFile(marker, 'utf8') === IGNORE_ALL;
  } catch {
    return false;
  }
}

/* Removes the Cowork folders under the folder's skills that `drop` picks,
   never one whose name git tracks. */
async function removeSkillFolders(worktree: string, tracked: ReadonlySet<string>, drop: (name: string) => boolean = () => true,
  skillsFolder = CLAUDE_SKILLS_FOLDER,
): Promise<void> {
  const root = await skillsRoot(worktree, false, skillsFolder);
  if (!root) return;
  const owned = skillsFolder === CODEX_SKILLS_FOLDER ? CODEX_FOLDER : COWORK_FOLDER;
  for (const name of await readdir(root)) {
    if (!owned.test(name) || tracked.has(pluginSkillFilePathKey(name)) || !drop(name)) continue;
    const folder = join(root, name);
    if (await isCoworkFolder(folder)) await rm(folder, { recursive: true, force: true });
  }
  /* The folders the copy made go too, once nothing else is in them. */
  for (const folder of [root, dirname(root)]) {
    try {
      await rmdir(folder);
    } catch {
      return;
    }
  }
}

/* Whether the copy leaves `file` out: the skill's own top-level .gitignore,
   a file or a folder, whose place the marker takes, and a top-level .git, a
   folder or a gitfile, which would make git take the copy for a nested
   repository and ignore the marker. The sidecar leaves every hidden file out
   of the bundle, so this is a second guard. */
function leftOutOfCopy(file: PluginSkillFile): boolean {
  const first = pluginSkillFilePathKey(file.path.split('/')[0]);
  return first === MARKER_KEY || first === GIT_KEY;
}

/* Copies each skill's files beside the marker, and then its SKILL.md, so a
   folder holds a skill only once its files are in. Every name and path is
   checked before anything is made. Each folder on a file's path is made by
   the first file under it, and a later file keeps it only while lstat still
   finds a real folder, not a link. */
async function copySkills(
  worktree: string, sessionId: string, skills: readonly PluginSkill[], tracked: ReadonlySet<string>,
  skillsFolder = CLAUDE_SKILLS_FOLDER,
): Promise<void> {
  /* The name and paths become folders and files, so they are checked here as well as at the parse. */
  const refusal = skills.map(pluginSkillRefusal).find((found) => found !== null);
  if (refusal) throw new Error(`A plugin skill is unsafe to write: ${refusal}`);
  const root = await skillsRoot(worktree, true, skillsFolder);
  if (!root) throw new Error('The folder\'s skills folder is not a real folder');
  const prefix = skillsFolder === CODEX_SKILLS_FOLDER ? `cowork-${sessionId}-` : skillFolderPrefix(sessionId);
  for (const skill of skills) {
    let name = prefix + skill.name;
    for (let n = 2; tracked.has(pluginSkillFilePathKey(name)); n++) name = `${prefix}${skill.name}-${n}`;
    const folder = join(root, name);
    await mkdir(folder);
    await writeNewFile(join(folder, '.gitignore'), IGNORE_ALL, FILE_MODE);
    for (const file of skill.files) {
      if (leftOutOfCopy(file)) continue;
      const parts = file.path.split('/');
      let parent = folder;
      for (const part of parts.slice(0, -1)) {
        parent = join(parent, part);
        if (!await realFolder(parent, true)) throw new Error('A folder on a skill file\'s path is not a real folder');
      }
      await writeNewFile(join(folder, ...parts), file.text, file.executable === true ? EXECUTABLE_FILE_MODE : FILE_MODE);
    }
    await writeNewFile(join(folder, 'SKILL.md'), skill.markdown, FILE_MODE);
  }
}

/* The `projects` of the user's .claude.json, read as Claude Code reads the
   file: {} when it isn't there, null when it can't be read. */
async function readProjects(configFile: string): Promise<Record<string, unknown> | null> {
  const read = await new ConfigReader(diskConfigFiles).object(configFile);
  if (read === null) return null;
  if (read.kind === 'missing') return {};
  const projects = read.value.projects ?? {};
  return isObject(projects) ? projects : null;
}

/* The local-scope `cowork` entry filed under `project`, read from the
   user's .claude.json; null when the file can't be read. */
export async function readLocalEntry(configFile: string, project: string, coworkMcp: string): Promise<LocalEntry | null> {
  const projects = await readProjects(configFile);
  if (projects === null) return null;
  const entry = projectEntry(projects, project);
  if (entry === undefined) return 'absent';
  return isOurEntry(entry, coworkMcp) ? 'ours' : 'foreign';
}

function projectEntry(projects: Record<string, unknown>, project: string): unknown {
  const settings = Object.hasOwn(projects, project) ? projects[project] : undefined;
  if (!isObject(settings) || !isObject(settings.mcpServers)) return undefined;
  return Object.hasOwn(settings.mcpServers, COWORK_MCP_SERVER) ? settings.mcpServers[COWORK_MCP_SERVER] : undefined;
}

function isOurEntry(entry: unknown, coworkMcp: string): boolean {
  if (!isObject(entry) || entry.command !== coworkMcp) return false;
  const args = entry.args ?? [];
  return Array.isArray(args) && args.length === 0 && (entry.type === undefined || entry.type === 'stdio');
}

/* The projects whose `cowork` entry is this home's. */
async function ourProjects(configFile: string, coworkMcp: string): Promise<string[]> {
  const projects = await readProjects(configFile) ?? {};
  return Object.keys(projects).filter((project) => isOurEntry(projectEntry(projects, project), coworkMcp));
}

export function createSideloadDelivery(deps: SideloadDeps): SideloadDelivery {
  const configFile = deps.configFile ?? ((env) => claudeConfigLocations(env, homedir()).globalConfigFile);
  const users = new Map<string, User>();
  const codexUsers = new Map<string, CodexSkillRequest>();
  const queues = new Map<string, Promise<unknown>>();
  let swept: Promise<void> | null = null;

  /* `claude mcp` calls for one project, one at a time. */
  function queued<T>(project: string, step: () => Promise<T>): Promise<T> {
    const run = (queues.get(project) ?? Promise.resolve()).then(step, step);
    const settled = run.catch(() => {});
    queues.set(project, settled);
    void settled.then(() => { if (queues.get(project) === settled) queues.delete(project); });
    return run;
  }

  /* Where Claude Code files the folder's local-scope entry: under the main
     checkout's real path for a worktree, and under a private folder's own. */
  async function projectOf(folder: string, env: Readonly<Record<string, string>>): Promise<string> {
    const root = await isCheckout(folder) ? await deps.mainCheckoutRoot(folder, env) ?? folder : folder;
    try {
      return await realpath(root);
    } catch {
      return root;
    }
  }

  /* The skill folder names git tracks in the folder; none in a private
     folder, and null when git can't say. */
  async function trackedIn(folder: string, env: Readonly<Record<string, string>>): Promise<ReadonlySet<string> | null> {
    return await isCheckout(folder) ? deps.trackedSkillFolders(folder, env) : NOTHING_TRACKED;
  }

  function inUse(project: string): boolean {
    return [...users.values()].some((user) => user.project === project);
  }

  /* Removes the project's entry when it is this home's and no agent uses it. */
  function removeIfUnused(project: string, claudePath: string, env: Readonly<Record<string, string>>, coworkMcp: string): Promise<void> {
    return queued(project, async () => {
      if (inUse(project)) return;
      if (await readLocalEntry(configFile(env), project, coworkMcp) !== 'ours') return;
      /* A private folder the sidecar deleted while an entry stayed, as after
         a crash: `claude` can't run there. The entry stays, unused, until a
         folder comes back at that path. */
      if (!await isFolder(project)) return;
      const removed = await deps.runClaude(claudePath, ['mcp', 'remove', '--scope', 'local', COWORK_MCP_SERVER], project, env);
      if (!removed) diagnostic(LOGGER, 'WARNING', 'factory_sideload_entry_remove_failed', 'Could not remove the shared cowork MCP entry');
    });
  }

  function sweepOnce(claudePath: string, env: Readonly<Record<string, string>>, coworkMcp: string): Promise<void> {
    swept ??= (async () => {
      for (const project of await ourProjects(configFile(env), coworkMcp)) {
        await removeIfUnused(project, claudePath, env, coworkMcp);
      }
    })().catch(() => {});
    return swept;
  }

  async function sweep(launch: () => Promise<SweepLaunch | null>): Promise<void> {
    const coworkMcp = deps.coworkMcp();
    if (!coworkMcp) return;
    if (swept) return swept;
    if ((await ourProjects(configFile(process.env), coworkMcp)).length === 0) return;
    const found = await launch();
    if (found) await sweepOnce(found.claudePath, found.env, coworkMcp);
  }

  async function ensureEntry(project: string, worktree: string, claudePath: string, env: Readonly<Record<string, string>>, coworkMcp: string): Promise<boolean> {
    const added = await queued(project, async (): Promise<boolean | readonly string[]> => {
      const entry = await readLocalEntry(configFile(env), project, coworkMcp);
      if (entry === 'ours') return true;
      if (entry !== 'absent') {
        diagnostic(LOGGER, 'WARNING', 'factory_sideload_entry_foreign',
          entry === null ? 'Could not read the user\'s Claude Code config' : 'A local MCP entry named cowork belongs to someone else');
        return false;
      }
      const before = new Set(await ourProjects(configFile(env), coworkMcp));
      if (!await deps.runClaude(claudePath, ['mcp', 'add-json', '--scope', 'local', COWORK_MCP_SERVER, JSON.stringify(coworkMcpServer(coworkMcp, []))], worktree, env)) return false;
      if (await readLocalEntry(configFile(env), project, coworkMcp) === 'ours') return true;
      /* Claude Code filed the entry under another folder than `project`, as
         it may for a bare repository or a submodule. The folders that gained
         an entry of this home's are where it went. */
      diagnostic(LOGGER, 'WARNING', 'factory_sideload_entry_misfiled', 'Claude Code filed the cowork MCP entry under another folder');
      return (await ourProjects(configFile(env), coworkMcp)).filter((key) => !before.has(key));
    });
    if (typeof added === 'boolean') return added;
    /* Each goes in its own folder's turn, unless an agent filed under it
       uses it meanwhile. Run from the folder the add ran in, the remove
       finds the same entry. */
    for (const key of added) {
      await queued(key, async () => {
        if (inUse(key) || await readLocalEntry(configFile(env), key, coworkMcp) !== 'ours') return;
        const removed = await deps.runClaude(claudePath, ['mcp', 'remove', '--scope', 'local', COWORK_MCP_SERVER], worktree, env);
        if (!removed) diagnostic(LOGGER, 'WARNING', 'factory_sideload_entry_remove_failed', 'Could not remove the shared cowork MCP entry');
      });
    }
    return false;
  }

  async function codexSkills(request: CodexSkillRequest): Promise<boolean> {
    const { worktree, env, sessionId, skills } = request;
    if (!await isLinkedWorktree(worktree)) return false;
    return queued(worktree, async () => {
      const tracked = await deps.trackedSkillFolders(worktree, env, CODEX_SKILLS_FOLDER);
      if (!tracked) throw new Error('Could not read the worktree’s tracked skill folders');
      await removeSkillFolders(worktree, tracked, () => true, CODEX_SKILLS_FOLDER);
      try {
        if (skills.length) await copySkills(worktree, sessionId, skills, tracked, CODEX_SKILLS_FOLDER);
        codexUsers.set(sessionId, request);
        return true;
      } catch (error) {
        await removeSkillFolders(worktree, tracked, name => name.startsWith(`cowork-${sessionId}-`), CODEX_SKILLS_FOLDER);
        throw error;
      }
    });
  }

  async function end(sessionId: string, recoveredCodexWorktree?: string): Promise<void> {
    const codex = codexUsers.get(sessionId) ?? (recoveredCodexWorktree
      ? { worktree: recoveredCodexWorktree, env: (await factoryAgentEnv()).env } : null);
    if (codex) {
      await queued(codex.worktree, async () => {
        if (!await isLinkedWorktree(codex.worktree)) return;
        const tracked = await deps.trackedSkillFolders(codex.worktree, codex.env, CODEX_SKILLS_FOLDER);
        if (!tracked) throw new Error('Could not read the worktree’s tracked skill folders');
        await removeSkillFolders(codex.worktree, tracked, name => name.startsWith(`cowork-${sessionId}-`), CODEX_SKILLS_FOLDER);
      });
      codexUsers.delete(sessionId);
    }
    const user = users.get(sessionId);
    if (!user) return;
    users.delete(sessionId);
    const prefix = skillFolderPrefix(sessionId);
    /* Two sessions whose ids start alike in one folder share folders. */
    const twin = [...users].some(([id, other]) => other.worktree === user.worktree && skillFolderPrefix(id) === prefix);
    try {
      const tracked = twin ? null : await trackedIn(user.worktree, user.env);
      if (tracked) await removeSkillFolders(user.worktree, tracked, (name) => name.startsWith(prefix));
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_sideload_cleanup_failed', 'Could not remove Cowork\'s skills from the agent\'s folder', error);
    }
    const coworkMcp = deps.coworkMcp();
    if (coworkMcp) await removeIfUnused(user.project, user.claudePath, user.env, coworkMcp);
  }

  async function deliver(request: DeliverRequest): Promise<Extract<CoworkTools, 'local_entry' | 'none'>> {
    const coworkMcp = deps.coworkMcp();
    if (!coworkMcp) return 'none';
    const { sessionId, worktree, skills, claudePath, env } = request;
    await sweepOnce(claudePath, env, coworkMcp);
    try {
      const project = await projectOf(worktree, env);
      users.set(sessionId, { worktree, project, claudePath, env, skills });
      const tracked = await trackedIn(worktree, env);
      if (!tracked) throw new Error('git could not list the folder\'s tracked skills');
      /* Every Cowork skill the folder holds goes, so the copy starts clean:
         this session's from an earlier launch, an ended session's, and those
         of an agent this one took the folder from, which stays counted for
         the entry and gets its skills back with the folder (reclaim). */
      await removeSkillFolders(worktree, tracked);
      await copySkills(worktree, sessionId, skills, tracked);
      if (await ensureEntry(project, worktree, claudePath, env, coworkMcp)) return 'local_entry';
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_sideload_copy_failed', 'Could not copy Cowork\'s skills into the agent\'s folder', error);
    }
    await end(sessionId);
    return 'none';
  }

  async function reclaim(sessionId: string): Promise<void> {
    const codex = codexUsers.get(sessionId);
    if (codex) await codexSkills(codex);
    const user = users.get(sessionId);
    if (!user) return;
    let tracked: ReadonlySet<string> | null = null;
    try {
      tracked = await trackedIn(user.worktree, user.env);
      if (!tracked) throw new Error('git could not list the folder\'s tracked skills');
      await removeSkillFolders(user.worktree, tracked);
      await copySkills(user.worktree, sessionId, user.skills, tracked);
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_sideload_copy_failed', 'Could not copy Cowork\'s skills back into the agent\'s folder', error);
      /* A copy that stopped partway goes too, as the end removes it, so the
         agent finds no skill without its files. */
      const prefix = skillFolderPrefix(sessionId);
      try {
        if (tracked) await removeSkillFolders(user.worktree, tracked, (name) => name.startsWith(prefix));
      } catch (cleanupError) {
        diagnostic(LOGGER, 'WARNING', 'factory_sideload_cleanup_failed', 'Could not remove Cowork\'s skills from the agent\'s folder', cleanupError);
      }
    }
  }

  async function clear(request: Omit<DeliverRequest, 'skills'>): Promise<void> {
    const coworkMcp = deps.coworkMcp();
    if (!coworkMcp) return;
    const { sessionId, worktree, claudePath, env } = request;
    await sweepOnce(claudePath, env, coworkMcp);
    users.delete(sessionId);
    try {
      /* The agent starts with the flags, so the Cowork skills the folder
         still holds go: an earlier locked launch's, or those of an agent this
         one took the folder from. */
      const tracked = await trackedIn(worktree, env);
      if (tracked) await removeSkillFolders(worktree, tracked);
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_sideload_cleanup_failed', 'Could not remove Cowork\'s skills from the agent\'s folder', error);
    }
    await removeIfUnused(await projectOf(worktree, env), claudePath, env, coworkMcp);
  }

  return { deliver, clear, codexSkills, reclaim, end, sweep };
}

/* `claude <args>` in `cwd`, with stdin closed, a timeout that ends in
   SIGKILL and the output dropped. */
export function runClaude(
  claudePath: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string>>, timeoutMs = CLAUDE_MCP_TIMEOUT_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = execFile(claudePath, [...args], {
      cwd, env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: OUTPUT_BYTES, encoding: 'utf8',
    }, (error) => resolve(!error));
    child.stdin?.end();
  });
}

/* Fold the Git pathspec and the folder name: a checkout can have mixed-case index paths. */
export function trackedSkillFolders(worktree: string, env: Readonly<Record<string, string>>, skillsFolder = CLAUDE_SKILLS_FOLDER): Promise<ReadonlySet<string> | null> {
  // Delivery inherits a login shell. Its alternate index or literal-pathspec setting
  // must not hide tracked files in the checkout whose folders we are about to clean.
  const checkoutEnv = Object.fromEntries(Object.entries(env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
  return new Promise((resolve) => {
    execFile('git', ['-C', worktree, 'ls-files', '-z', '--', `:(icase,literal)${skillsFolder}`], {
      env: { ...checkoutEnv, GIT_OPTIONAL_LOCKS: '0' }, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
    }, (error, stdout) => {
      if (error) return resolve(null);
      const names = String(stdout).split('\0').filter(Boolean)
        .map((path) => pluginSkillFilePathKey(path.slice(skillsFolder.length + 1).split('/')[0]));
      resolve(new Set(names));
    });
  });
}
