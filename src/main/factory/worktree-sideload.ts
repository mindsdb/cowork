/*
 * Cowork's skills and MCP server for a Claude Code agent whose organization
 * sets the managed setting disableSideloadFlags. Claude Code then exits 1 on
 * --plugin-dir and --mcp-config, so launch-args.ts leaves both out and this
 * module gives the agent the same two things through its worktree:
 *
 * - Each skill is copied to `<worktree>/.claude/skills/cowork-<4 hex of the
 *   session id>-<name>/SKILL.md`, beside a `.gitignore` holding `*`, so
 *   `git status` shows nothing. A name that `git ls-files` shows tracked gets
 *   a number after it. The `.gitignore` marks the folder as Cowork's: nothing
 *   here removes a folder without it.
 * - One local-scope MCP entry named `cowork` per repository, whose command is
 *   `<cowork home>/bin/cowork-mcp` with no argument, added with
 *   `claude mcp add --scope local` in the tab's environment. Claude Code files
 *   a local-scope entry under the repository's main checkout, so every
 *   worktree of that repository shares it, and the user's own sessions in
 *   the checkout load it too. The bridge finds the session through
 *   COWORK_SESSION_FOLDER, which only a Cowork tab's environment holds; a
 *   `claude` Cowork didn't start gets a server with no tools.
 *
 * An entry named `cowork` whose command is anything else belongs to someone
 * else: it is never changed or removed, and the agent starts without
 * Cowork's skills and tools, as one with no worktree does.
 *
 * The entry stays while any agent this app started on that repository may
 * come back: a crash keeps it for Resume and a quit for the restore. The
 * last agent's end removes it, and the first delivery after the app starts
 * removes the entries no agent uses. `claude mcp` calls for one repository
 * run one at a time.
 */

import { execFile } from 'child_process';
import { constants as fsConstants, type Stats } from 'fs';
import { lstat, mkdir, open, readdir, readFile, realpath, rm, rmdir } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';
import { PLUGIN_SKILL_NAME_PATTERN, type CoworkTools, type PluginSkill } from '../../shared/factory-contract';
import { diagnostic } from '../../shared/diagnostics';
import { claudeConfigLocations, isMissingConfig, MAX_CONFIG_FILE_BYTES, readConfigBytes } from './permission-keys';

/* The tab's variable cowork-mcp reads the session folder from. Mirrored in
   cowork-server's cowork/factory/contract.py (SESSION_FOLDER_ENV), which
   cowork/factory/mcp_bridge.py repeats. */
export const COWORK_SESSION_FOLDER_ENV = 'COWORK_SESSION_FOLDER';
export const COWORK_SERVER_NAME = 'cowork';
/* Where Claude Code reads a project's skills. */
export const CLAUDE_SKILLS_FOLDER = '.claude/skills';
const IGNORE_ALL = '*\n';
const CLAUDE_MCP_TIMEOUT_MS = 30_000;
const GIT_TIMEOUT_MS = 15_000;
const OUTPUT_BYTES = 256 * 1024;

/* How an agent gets Cowork's tools: with the flags when nothing locks them,
   else from its worktree, and not at all without one. */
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
  readonly trackedSkillFolders: (worktree: string, env: Readonly<Record<string, string>>) => Promise<ReadonlySet<string> | null>;
  /* The main checkout of a linked worktree, or null for a main checkout. */
  readonly mainCheckoutRoot: (folder: string, env: Readonly<Record<string, string>>) => Promise<string | null>;
  /* The user's .claude.json for an environment. */
  readonly configFile?: (env: Readonly<Record<string, string>>) => string;
}

export interface DeliverRequest {
  readonly sessionId: string;
  readonly worktree: string;
  readonly skills: readonly PluginSkill[];
  readonly claudePath: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface SideloadDelivery {
  /* Under the lock: copies the skills and makes sure the shared entry is
     there. `local_entry` when both are in place, else `none`, with what was
     copied removed again. */
  deliver(request: DeliverRequest): Promise<Extract<CoworkTools, 'local_entry' | 'none'>>;
  /* Without the lock: removes what this session left in its worktree, and
     the repository's entry when no agent uses it. */
  clear(request: Omit<DeliverRequest, 'skills'>): Promise<void>;
  /* The agent ended: removes its skill folders, and the entry after the
     repository's last agent. */
  end(sessionId: string): Promise<void>;
}

interface User {
  readonly worktree: string;
  /* The folder Claude Code files the repository's entry under. */
  readonly project: string;
  readonly claudePath: string;
  readonly env: Readonly<Record<string, string>>;
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | undefined)?.code ?? 'unknown';
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* A folder on the way to the skills that is a link or not a folder stops
   the copy, so nothing lands outside the worktree. */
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

async function skillsRoot(worktree: string, make: boolean): Promise<string | null> {
  let path = worktree;
  for (const part of CLAUDE_SKILLS_FOLDER.split('/')) {
    path = join(path, part);
    if (!await realFolder(path, make)) return null;
  }
  return path;
}

/* A new file: O_EXCL refuses one already there and O_NOFOLLOW a link. */
async function writeNewFile(path: string, content: string): Promise<void> {
  const handle = await open(path, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o644);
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

/* Removes the Cowork folders under the worktree's skills that `drop` picks. */
async function removeSkillFolders(worktree: string, drop: (name: string) => boolean): Promise<void> {
  const root = await skillsRoot(worktree, false);
  if (!root) return;
  for (const name of await readdir(root)) {
    if (!COWORK_FOLDER.test(name) || !drop(name)) continue;
    const folder = join(root, name);
    if (await isCoworkFolder(folder)) await rm(folder, { recursive: true, force: true });
  }
  /* The folders the copy made go too, once nothing else is in them. */
  for (const folder of [root, join(worktree, '.claude')]) {
    try {
      await rmdir(folder);
    } catch {
      return;
    }
  }
}

async function copySkills(
  worktree: string, sessionId: string, skills: readonly PluginSkill[], tracked: ReadonlySet<string>,
): Promise<void> {
  const root = await skillsRoot(worktree, true);
  if (!root) throw new Error('The worktree\'s skills folder is not a real folder');
  const prefix = skillFolderPrefix(sessionId);
  for (const skill of skills) {
    if (!PLUGIN_SKILL_NAME_PATTERN.test(skill.name)) throw new Error('A plugin skill has an unsafe name');
    let name = prefix + skill.name;
    for (let n = 2; tracked.has(name); n++) name = `${prefix}${skill.name}-${n}`;
    const folder = join(root, name);
    await mkdir(folder);
    await writeNewFile(join(folder, '.gitignore'), IGNORE_ALL);
    await writeNewFile(join(folder, 'SKILL.md'), skill.markdown);
  }
}

/* The local-scope `cowork` entry filed under `project`, read from the
   user's .claude.json; null when the file can't be read. */
export async function readLocalEntry(configFile: string, project: string, coworkMcp: string): Promise<LocalEntry | null> {
  let config: unknown;
  try {
    config = JSON.parse((await readConfigBytes(configFile, MAX_CONFIG_FILE_BYTES)).toString('utf8'));
  } catch (error) {
    return isMissingConfig(error) ? 'absent' : null;
  }
  if (!isObject(config)) return null;
  const projects = config.projects ?? {};
  if (!isObject(projects)) return null;
  const entry = projectEntry(projects, project);
  if (entry === undefined) return 'absent';
  return isOurEntry(entry, coworkMcp) ? 'ours' : 'foreign';
}

function projectEntry(projects: Record<string, unknown>, project: string): unknown {
  const settings = Object.hasOwn(projects, project) ? projects[project] : undefined;
  if (!isObject(settings) || !isObject(settings.mcpServers)) return undefined;
  return Object.hasOwn(settings.mcpServers, COWORK_SERVER_NAME) ? settings.mcpServers[COWORK_SERVER_NAME] : undefined;
}

function isOurEntry(entry: unknown, coworkMcp: string): boolean {
  if (!isObject(entry) || entry.command !== coworkMcp) return false;
  const args = entry.args ?? [];
  return Array.isArray(args) && args.length === 0 && (entry.type === undefined || entry.type === 'stdio');
}

/* The projects whose `cowork` entry is this home's. */
async function ourProjects(configFile: string, coworkMcp: string): Promise<string[]> {
  try {
    const config: unknown = JSON.parse((await readConfigBytes(configFile, MAX_CONFIG_FILE_BYTES)).toString('utf8'));
    const projects = isObject(config) && isObject(config.projects) ? config.projects : {};
    return Object.keys(projects).filter((project) => isOurEntry(projectEntry(projects, project), coworkMcp));
  } catch {
    return [];
  }
}

export function createSideloadDelivery(deps: SideloadDeps): SideloadDelivery {
  const configFile = deps.configFile ?? ((env) => claudeConfigLocations(env, homedir()).globalConfigFile);
  const users = new Map<string, User>();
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

  /* Claude Code keys local scope by the main checkout's real path. */
  async function projectOf(worktree: string, env: Readonly<Record<string, string>>): Promise<string> {
    const root = await deps.mainCheckoutRoot(worktree, env) ?? worktree;
    try {
      return await realpath(root);
    } catch {
      return root;
    }
  }

  function inUse(project: string, except?: string): boolean {
    return [...users].some(([sessionId, user]) => sessionId !== except && user.project === project);
  }

  /* Removes the project's entry when it is this home's and no agent uses it. */
  function removeIfUnused(project: string, claudePath: string, env: Readonly<Record<string, string>>, coworkMcp: string): Promise<void> {
    return queued(project, async () => {
      if (inUse(project)) return;
      if (await readLocalEntry(configFile(env), project, coworkMcp) !== 'ours') return;
      const removed = await deps.runClaude(claudePath, ['mcp', 'remove', '--scope', 'local', COWORK_SERVER_NAME], project, env);
      if (!removed) diagnostic('main.factory.sideload', 'WARNING', 'factory_sideload_entry_remove_failed', 'Could not remove the shared cowork MCP entry');
    });
  }

  /* Once per app run, before the first delivery: entries this home added
     that no agent uses, such as those a quit left for a restore that never
     came. */
  function sweepOnce(claudePath: string, env: Readonly<Record<string, string>>, coworkMcp: string): Promise<void> {
    swept ??= (async () => {
      for (const project of await ourProjects(configFile(env), coworkMcp)) {
        await removeIfUnused(project, claudePath, env, coworkMcp);
      }
    })().catch(() => {});
    return swept;
  }

  async function ensureEntry(project: string, worktree: string, claudePath: string, env: Readonly<Record<string, string>>, coworkMcp: string): Promise<boolean> {
    return queued(project, async () => {
      const entry = await readLocalEntry(configFile(env), project, coworkMcp);
      if (entry === 'ours') return true;
      if (entry !== 'absent') {
        diagnostic('main.factory.sideload', 'WARNING', 'factory_sideload_entry_foreign',
          entry === null ? 'Could not read the user\'s Claude Code config' : 'A local MCP entry named cowork belongs to someone else');
        return false;
      }
      const added = await deps.runClaude(claudePath, ['mcp', 'add', '--scope', 'local', COWORK_SERVER_NAME, '--', coworkMcp], worktree, env);
      return added && await readLocalEntry(configFile(env), project, coworkMcp) === 'ours';
    });
  }

  async function end(sessionId: string): Promise<void> {
    const user = users.get(sessionId);
    if (!user) return;
    users.delete(sessionId);
    const prefix = skillFolderPrefix(sessionId);
    /* Two sessions whose ids start alike in one worktree share folders. */
    const twin = [...users].some(([id, other]) => other.worktree === user.worktree && skillFolderPrefix(id) === prefix);
    try {
      if (!twin) await removeSkillFolders(user.worktree, (name) => name.startsWith(prefix));
    } catch (error) {
      diagnostic('main.factory.sideload', 'WARNING', 'factory_sideload_cleanup_failed', 'Could not remove Cowork\'s skills from the worktree', error);
    }
    const coworkMcp = deps.coworkMcp();
    if (coworkMcp) await removeIfUnused(user.project, user.claudePath, user.env, coworkMcp);
  }

  /* Whether `name` belongs to no session in `users`. */
  function orphaned(name: string): boolean {
    return ![...users.keys()].some((id) => name.startsWith(skillFolderPrefix(id)));
  }

  async function deliver(request: DeliverRequest): Promise<Extract<CoworkTools, 'local_entry' | 'none'>> {
    const coworkMcp = deps.coworkMcp();
    if (!coworkMcp) return 'none';
    const { sessionId, worktree, claudePath, env } = request;
    await sweepOnce(claudePath, env, coworkMcp);
    const project = await projectOf(worktree, env);
    users.set(sessionId, { worktree, project, claudePath, env });
    const prefix = skillFolderPrefix(sessionId);
    try {
      /* This session's copies from an earlier launch go too, so the copy
         starts clean. */
      await removeSkillFolders(worktree, (name) => name.startsWith(prefix) || orphaned(name));
      const tracked = await deps.trackedSkillFolders(worktree, env);
      if (!tracked) throw new Error('git could not list the worktree\'s tracked skills');
      await copySkills(worktree, sessionId, request.skills, tracked);
      if (await ensureEntry(project, worktree, claudePath, env, coworkMcp)) return 'local_entry';
    } catch (error) {
      diagnostic('main.factory.sideload', 'WARNING', 'factory_sideload_copy_failed', 'Could not copy Cowork\'s skills into the worktree', error);
    }
    await end(sessionId);
    return 'none';
  }

  async function clear(request: Omit<DeliverRequest, 'skills'>): Promise<void> {
    const coworkMcp = deps.coworkMcp();
    if (!coworkMcp) return;
    const { sessionId, worktree, claudePath, env } = request;
    await sweepOnce(claudePath, env, coworkMcp);
    users.delete(sessionId);
    try {
      await removeSkillFolders(worktree, orphaned);
    } catch (error) {
      diagnostic('main.factory.sideload', 'WARNING', 'factory_sideload_cleanup_failed', 'Could not remove Cowork\'s skills from the worktree', error);
    }
    await removeIfUnused(await projectOf(worktree, env), claudePath, env, coworkMcp);
  }

  return { deliver, clear, end };
}

/* `claude <args>` in `cwd`, with stdin closed, a timeout that ends in
   SIGKILL and the output dropped. */
export function runClaude(claudePath: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string>>): Promise<boolean> {
  return new Promise((resolve) => {
    const child = execFile(claudePath, [...args], {
      cwd, env, timeout: CLAUDE_MCP_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: OUTPUT_BYTES, encoding: 'utf8',
    }, (error) => resolve(!error));
    child.stdin?.end();
  });
}

/* The first folder under CLAUDE_SKILLS_FOLDER of each tracked file there. */
export function trackedSkillFolders(worktree: string, env: Readonly<Record<string, string>>): Promise<ReadonlySet<string> | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', worktree, 'ls-files', '-z', '--', CLAUDE_SKILLS_FOLDER], {
      env, timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8',
    }, (error, stdout) => {
      if (error) return resolve(null);
      const names = String(stdout).split('\0').filter(Boolean)
        .map((path) => path.slice(CLAUDE_SKILLS_FOLDER.length + 1).split('/')[0]);
      resolve(new Set(names));
    });
  });
}
