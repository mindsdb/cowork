/*
 * A Claude Code agent's session folder, `<account data root>/factory/sessions/<id>/`,
 * and the files desktop main writes into it before the spawn:
 *
 * - settings.json, from session-settings.ts, passed as --settings.
 * - mcp.json, one stdio server `cowork` that runs `<account data root>/bin/cowork-mcp`
 *   with the session folder as its one argument, passed as --mcp-config.
 * - plugin/.claude-plugin/plugin.json, naming the plugin `cowork-factory`,
 *   and plugin/skills/<name>/ for each skill the sidecar packages: its
 *   SKILL.md and each of its files at its path; plugin/ is passed as
 *   --plugin-dir.
 * - memory.md, the sidecar's composed memory text, passed as
 *   --append-system-prompt-file. It is written even when empty, since claude
 *   stops with "Append system prompt file not found" without it.
 * - tokens.json, `{"hooks": ..., "mcp": ...}`. cowork-hook.ts reads `hooks`
 *   and the sidecar's cowork/factory/mcp_bridge.py (_token) reads `mcp`, each
 *   from this file only, after checking it is a regular file owned by this
 *   user with no group or other bits. The telemetry token reaches Claude Code
 *   in settings.json's env block instead.
 *
 * The folder is made fresh with mode 0700, and every file with mode 0600 by an
 * exclusive create, so a file or link someone planted there first fails the
 * write instead of receiving a token. A skill's file that the sidecar marks
 * executable gets mode 0700 instead. No token is ever an argument.
 *
 * A relaunch rewrites the folder in place (rewriteSessionFolder): each file
 * goes to a new 0600 file beside it, by the same exclusive create, and is
 * renamed over the old one, so a reader sees the old file or the new one,
 * never half of either. The skills folder is built beside plugin/skills and
 * swapped in.
 */

import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants, type Stats } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  COWORK_MCP_SERVER,
  COWORK_TOOL_TIMEOUT_ENV,
  COWORK_TOOL_TIMEOUT_SECONDS,
  MCP_TOKEN_KEY,
  SESSION_ID_PATTERN,
  SESSION_TOKENS_FILE,
  pluginSkillRefusal,
  type PluginSkill,
} from '../../shared/factory-contract';
import type { TokenHashes } from './launch-client';
import type { SessionSettings } from './session-settings';

/* The plugin name Claude Code shows for the session's plugin/ folder. */
export const COWORK_PLUGIN_NAME = 'cowork-factory';

const FOLDER_MODE = 0o700;
const FILE_MODE = 0o600;
/* A skill file the sidecar marks executable, so a script the skill runs by
   its path runs. */
const EXECUTABLE_FILE_MODE = 0o700;

export interface SessionFilePaths {
  readonly folder: string;
  readonly settings: string;
  readonly mcpConfig: string;
  readonly pluginDir: string;
  readonly pluginManifestDir: string;
  readonly pluginManifest: string;
  readonly pluginSkillsDir: string;
  readonly memory: string;
  readonly tokens: string;
}

/* `<accountHome>/factory/sessions/<sessionId>`. The id must be Cowork's
   session id, so it can't climb out of the sessions folder. */
export function sessionFolderPath(accountHome: string, sessionId: string): string {
  if (!isAbsolute(accountHome)) throw new Error('The account data root must be an absolute path');
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error('Not a Cowork session id');
  return join(accountHome, 'factory', 'sessions', sessionId);
}

export function sessionFilePaths(folder: string): SessionFilePaths {
  if (!isAbsolute(folder) || normalize(folder) !== folder) {
    throw new Error('The session folder must be an absolute, normalized path');
  }
  const pluginDir = join(folder, 'plugin');
  const pluginManifestDir = join(pluginDir, '.claude-plugin');
  return {
    folder,
    settings: join(folder, 'settings.json'),
    mcpConfig: join(folder, 'mcp.json'),
    pluginDir,
    pluginManifestDir,
    pluginManifest: join(pluginManifestDir, 'plugin.json'),
    pluginSkillsDir: join(pluginDir, 'skills'),
    memory: join(folder, 'memory.md'),
    tokens: join(folder, SESSION_TOKENS_FILE),
  };
}

/* The helpers' stable paths, which shims at `<account data root>/bin` keep
   pointing at the installed app (hook-shim.ts installs cowork-hook; the
   sidecar's hook_listener.py install_mcp_shim installs cowork-mcp). */
export function coworkHookPath(accountHome: string): string {
  return join(accountHome, 'bin', 'cowork-hook');
}

export function coworkMcpPath(accountHome: string): string {
  return join(accountHome, 'bin', 'cowork-mcp');
}

/* The helper a Codex tab's shell check runs (installCodexShellHelper() in
   hook-shim.ts). No build before the shell check writes a file by this
   name, so another checkout's older build can't swap it for a helper that
   answers nothing. */
export const CODEX_SHELL_HELPER = 'cowork-codex-shell';
export function coworkCodexShellPath(accountHome: string): string {
  return join(accountHome, 'bin', CODEX_SHELL_HELPER);
}

/* The helper a Claude Code tab's send gate runs before each SendMessage and
   SendFile (installSendGateHelper() in hook-shim.ts). */
export const SEND_GATE_HELPER = 'cowork-send-gate';
export function coworkSendGatePath(accountHome: string): string {
  return join(accountHome, 'bin', SEND_GATE_HELPER);
}

/* The helper a Codex tab's telemetry runs for its Authorization header
   (hook-shim.ts installs it). */
export function coworkOtelHeadersPath(accountHome: string): string {
  return join(accountHome, 'bin', 'cowork-otel-headers');
}

/* One session's capability tokens, each for one purpose: the sidecar's
   cowork/capability_tokens.py CapabilityPurpose names them. */
export interface CapabilityTokens {
  readonly hooks: string;
  readonly mcp: string;
  readonly telemetry: string;
}

/* 32 random bytes each, as base64url: the same form as the sidecar's own
   secrets.token_urlsafe(32). */
export function mintCapabilityTokens(random: (size: number) => Buffer = randomBytes): CapabilityTokens {
  const mint = (): string => random(32).toString('base64url');
  return { hooks: mint(), mcp: mint(), telemetry: mint() };
}

/* What desktop main registers: the SHA-256 of each token's UTF-8 bytes in
   hex, as the sidecar's capability_tokens.token_digest hashes a presented
   token. The raw tokens stay in the session folder. */
export function capabilityTokenHashes(tokens: CapabilityTokens): TokenHashes {
  const digest = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');
  return { hooks: digest(tokens.hooks), mcp: digest(tokens.mcp), telemetry: digest(tokens.telemetry) };
}

export interface TokensFile {
  readonly hooks: string;
  readonly [MCP_TOKEN_KEY]: string;
}

export function buildTokensFile(tokens: CapabilityTokens): TokensFile {
  return { hooks: tokens.hooks, [MCP_TOKEN_KEY]: tokens.mcp };
}

interface McpStdioServer {
  readonly type: 'stdio';
  readonly command: string;
  readonly args: readonly string[];
  /* Claude Code's limit on one tool call, in milliseconds. It also turns off
     its limit on a call that reports no progress. */
  readonly timeout: number;
  readonly env: Readonly<Record<typeof COWORK_TOOL_TIMEOUT_ENV, string>>;
}

/* The `cowork` server of a Claude Code tab, in the session's mcp.json or in
   the shared local-scope entry (worktree-sideload.ts). */
export function coworkMcpServer(command: string, args: readonly string[]): McpStdioServer {
  return {
    type: 'stdio', command, args,
    timeout: COWORK_TOOL_TIMEOUT_SECONDS * 1000,
    env: { [COWORK_TOOL_TIMEOUT_ENV]: String(COWORK_TOOL_TIMEOUT_SECONDS) },
  };
}

export interface McpConfigFile {
  readonly mcpServers: Readonly<Record<typeof COWORK_MCP_SERVER, McpStdioServer>>;
}

export function buildMcpConfig(accountHome: string, folder: string): McpConfigFile {
  return {
    mcpServers: {
      [COWORK_MCP_SERVER]: coworkMcpServer(coworkMcpPath(accountHome), [folder]),
    },
  };
}

export interface PluginManifest {
  readonly name: typeof COWORK_PLUGIN_NAME;
}

export function buildPluginManifest(): PluginManifest {
  return { name: COWORK_PLUGIN_NAME };
}

/* Everything the folder holds, built before anything is written. settings
   is settings.json's object: buildSessionSettings's for a Claude Code agent
   (session-settings.ts), and an empty one for a Codex tab, which reads none
   of it. */
export interface SessionFolderContents {
  readonly settings: SessionSettings | Record<string, never>;
  readonly mcpConfig: McpConfigFile;
  readonly pluginManifest: PluginManifest;
  readonly memoryMd: string;
  readonly tokens: TokensFile;
  /* From the go check's yes: each is written to plugin/skills/<name>/, its SKILL.md and its files. */
  readonly pluginSkills: readonly PluginSkill[];
}

export type SessionFolderWrite =
  | { readonly ok: true }
  /* folder_exists: the folder, or a link in its place, was already there.
     unsafe_parent: the sessions folder isn't a directory this user owns that
     only this user can write. write_failed: a create, write or mode check
     failed; the folder this call made is removed again. */
  | { readonly ok: false; readonly reason: 'folder_exists' | 'unsafe_parent' | 'write_failed'; readonly detail: string };

/* unsafe_parent: as writeSessionFolder's. unsafe_folder: the folder, or a
   folder in it, is a link or not a directory this user owns with mode 0700.
   write_failed: a create, write, rename or mode check failed; the folder
   stays, and each file renamed before the failure holds its new content. */
export type SessionFolderRewrite =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'unsafe_parent' | 'unsafe_folder' | 'write_failed'; readonly detail: string };

class UnsafeFolder extends Error {}

function json(value: object): string {
  return JSON.stringify(value, null, 2) + '\n';
}

function errorCode(error: unknown): string {
  return (error as NodeJS.ErrnoException | undefined)?.code ?? 'unknown';
}

function isPrivateDirectory(stat: Stats): boolean {
  return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o777) === FOLDER_MODE;
}

/* Both harnesses replace settings.json for each launch. Inspect its metadata
   only. A folder alone can survive a failure before the CLI starts. */
export async function settingsPredateStart(accountHome: string, sessionId: string, startedAt = performance.timeOrigin): Promise<boolean> {
  try {
    const folder = sessionFolderPath(accountHome, sessionId);
    const parent = await lstat(dirname(folder));
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o022) !== 0) return false;
    if (!isPrivateDirectory(await lstat(folder))) return false;
    const file = await lstat(sessionFilePaths(folder).settings);
    return file.isFile() && file.uid === process.getuid?.() && (file.mode & 0o777) === FILE_MODE
      && file.ctimeMs > 0 && file.ctimeMs < startedAt;
  } catch {
    return false;
  }
}

/* A directory made with `mode`, then chmod'ed and checked, since the umask
   can take bits off mkdir's mode and a race could put something else there. */
async function makePrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: FOLDER_MODE });
  await chmod(path, FOLDER_MODE);
  if (!isPrivateDirectory(await lstat(path))) throw new Error(`${path} is not a private directory`);
}

/* A directory already there must be private and not a link; a missing one is
   made as makePrivateDirectory makes it. */
async function keepPrivateDirectory(path: string): Promise<void> {
  let stat: Stats;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
    await makePrivateDirectory(path);
    return;
  }
  if (!isPrivateDirectory(stat)) throw new UnsafeFolder(path);
}

/* A new file with `mode`: O_EXCL refuses a file or link already there, and
   O_NOFOLLOW a link. The mode is set again on the descriptor and checked
   before the content goes in. A file this call made is removed again when a
   later step fails, its close included. */
async function writeNewFile(path: string, content: string, mode: number): Promise<void> {
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW;
  const handle = await open(path, flags, mode);
  try {
    try {
      await handle.chmod(mode);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== mode) {
        throw new Error(`${path} is not a new file of this user with mode ${mode.toString(8)}`);
      }
      await handle.writeFile(content, 'utf8');
    } finally {
      await handle.close();
    }
  } catch (error) {
    await rm(path, { force: true });
    throw error;
  }
}

/* A new file with mode 0600, as writeNewFile() makes it. */
function writePrivateFile(path: string, content: string): Promise<void> {
  return writeNewFile(path, content, FILE_MODE);
}

/* A hidden name beside `path` that no other call picks. */
function besideName(path: string, kind: 'tmp' | 'new' | 'old'): string {
  return join(dirname(path), `.${basename(path)}.${randomBytes(8).toString('hex')}.${kind}`);
}

/* Writes a new file with `mode` beside `path`, under a hidden name that ends
   in `.tmp` (`.<name>.<16 hex digits>.tmp`), and renames it over `path`, so a
   reader sees the old file or the new one. The new file is removed when any
   step fails; only a crash leaves it. */
export async function replaceFileBeside(path: string, content: string, mode: number): Promise<void> {
  const temp = besideName(path, 'tmp');
  await writeNewFile(temp, content, mode);
  try {
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/* Writes a new private file beside `path` and renames it over `path`. */
function replacePrivateFile(path: string, content: string): Promise<void> {
  return replaceFileBeside(path, content, FILE_MODE);
}

/* plugin/skills/<name>/ for each skill, in `skillsDir`, which exists: each
   of `files` at its path, and then SKILL.md from `markdown`, so a folder
   holds a skill only once its files are in. Every name and path is checked
   before anything is written. Each folder on a file's path is made fresh by
   the first file under it, and a later file keeps it only while lstat still
   finds a private directory, not a link. */
async function writeSkills(skillsDir: string, skills: readonly PluginSkill[]): Promise<void> {
  /* The name and paths become folders and files, so they are checked here as well as at the parse. */
  const refusal = skills.map(pluginSkillRefusal).find((found) => found !== null);
  if (refusal) throw new Error(`A plugin skill is unsafe to write: ${refusal}`);
  for (const skill of skills) {
    const skillDir = join(skillsDir, skill.name);
    await makePrivateDirectory(skillDir);
    for (const file of skill.files) {
      const parts = file.path.split('/');
      let folder = skillDir;
      for (const part of parts.slice(0, -1)) {
        folder = join(folder, part);
        await keepPrivateDirectory(folder);
      }
      await writeNewFile(join(skillDir, ...parts), file.text, file.executable === true ? EXECUTABLE_FILE_MODE : FILE_MODE);
    }
    await writePrivateFile(join(skillDir, 'SKILL.md'), skill.markdown);
  }
}

/* Builds the new skills folder beside plugin/skills and swaps it in, or
   removes plugin/skills when there is no skill, as a first write leaves none.
   A failed swap puts the old folder back. */
async function replaceSkills(paths: SessionFilePaths, skills: readonly PluginSkill[]): Promise<void> {
  const next = besideName(paths.pluginSkillsDir, 'new');
  const old = besideName(paths.pluginSkillsDir, 'old');
  try {
    if (skills.length > 0) {
      await makePrivateDirectory(next);
      await writeSkills(next, skills);
    }
    let moved = false;
    try {
      await rename(paths.pluginSkillsDir, old);
      moved = true;
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    try {
      if (skills.length > 0) await rename(next, paths.pluginSkillsDir);
    } catch (error) {
      if (moved) await rename(old, paths.pluginSkillsDir);
      throw error;
    }
  } finally {
    await rm(next, { recursive: true, force: true });
    await rm(old, { recursive: true, force: true });
  }
}

/* The sessions folder, made if missing, must be a directory this user owns
   that no group or other user can write, the rule hook-relay.ts checks
   before it accepts a hook from a session folder. */
async function sessionsParentRefusal(paths: SessionFilePaths): Promise<{ readonly ok: false; readonly reason: 'unsafe_parent'; readonly detail: string } | null> {
  const sessions = join(paths.folder, '..');
  try {
    await mkdir(sessions, { recursive: true, mode: FOLDER_MODE });
    const parent = await lstat(sessions);
    if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o022) !== 0) {
      return { ok: false, reason: 'unsafe_parent', detail: sessions };
    }
    return null;
  } catch (error) {
    return { ok: false, reason: 'unsafe_parent', detail: errorCode(error) };
  }
}

/* Makes the session folder and writes every file in it. The sessions folder
   is made if missing, and must be a directory this user owns that no group
   or other user can write, the rule hook-relay.ts checks before it accepts a
   hook from a session folder. */
export async function writeSessionFolder(paths: SessionFilePaths, contents: SessionFolderContents): Promise<SessionFolderWrite> {
  const unsafe = await sessionsParentRefusal(paths);
  if (unsafe) return unsafe;

  try {
    await mkdir(paths.folder, { mode: FOLDER_MODE });
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return { ok: false, reason: 'folder_exists', detail: paths.folder };
    return { ok: false, reason: 'write_failed', detail: errorCode(error) };
  }

  try {
    await chmod(paths.folder, FOLDER_MODE);
    if (!isPrivateDirectory(await lstat(paths.folder))) throw new Error('The session folder is not private');
    await makePrivateDirectory(paths.pluginDir);
    await makePrivateDirectory(paths.pluginManifestDir);
    await writePrivateFile(paths.pluginManifest, json(contents.pluginManifest));
    if (contents.pluginSkills.length > 0) await makePrivateDirectory(paths.pluginSkillsDir);
    await writeSkills(paths.pluginSkillsDir, contents.pluginSkills);
    await writePrivateFile(paths.settings, json(contents.settings));
    await writePrivateFile(paths.mcpConfig, json(contents.mcpConfig));
    await writePrivateFile(paths.memory, contents.memoryMd);
    await writePrivateFile(paths.tokens, json(contents.tokens));
    return { ok: true };
  } catch (error) {
    /* This call made the folder, so nothing else's files are in it. */
    await rm(paths.folder, { recursive: true, force: true });
    return { ok: false, reason: 'write_failed', detail: error instanceof Error ? error.message : errorCode(error) };
  }
}

/* Rewrites every file of a session folder that is already there, for a
   relaunch: new tokens, the current sidecar port in settings.json, and the
   sidecar's memory and skills. The folder must be a directory this user owns
   with mode 0700 and not a link. A missing folder is made as
   writeSessionFolder makes it. */
export async function rewriteSessionFolder(paths: SessionFilePaths, contents: SessionFolderContents): Promise<SessionFolderRewrite> {
  const unsafe = await sessionsParentRefusal(paths);
  if (unsafe) return unsafe;
  let folder: Stats;
  try {
    folder = await lstat(paths.folder);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') return { ok: false, reason: 'write_failed', detail: errorCode(error) };
    const written = await writeSessionFolder(paths, contents);
    if (written.ok) return written;
    /* Something made the folder between the two looks. */
    if (written.reason === 'folder_exists') return { ok: false, reason: 'unsafe_folder', detail: written.detail };
    return { ok: false, reason: written.reason, detail: written.detail };
  }
  if (!isPrivateDirectory(folder)) return { ok: false, reason: 'unsafe_folder', detail: paths.folder };

  try {
    await keepPrivateDirectory(paths.pluginDir);
    await keepPrivateDirectory(paths.pluginManifestDir);
    await replacePrivateFile(paths.pluginManifest, json(contents.pluginManifest));
    await replaceSkills(paths, contents.pluginSkills);
    await replacePrivateFile(paths.settings, json(contents.settings));
    await replacePrivateFile(paths.mcpConfig, json(contents.mcpConfig));
    await replacePrivateFile(paths.memory, contents.memoryMd);
    await replacePrivateFile(paths.tokens, json(contents.tokens));
    return { ok: true };
  } catch (error) {
    if (error instanceof UnsafeFolder) return { ok: false, reason: 'unsafe_folder', detail: error.message };
    return { ok: false, reason: 'write_failed', detail: error instanceof Error ? error.message : errorCode(error) };
  }
}
