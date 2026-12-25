/*
 * The user's Claude Code permission keys and MCP servers, read at each go and
 * never written, logged or stored:
 *
 * - `permissions.defaultMode`, `allow`, `ask` and `deny`, `disableAutoMode`,
 *   `enabledPlugins`, and whether the file can stop the launch's hooks, from the user's settings.json in their config
 *   folder ($CLAUDE_CONFIG_DIR, else ~/.claude), the working folder's
 *   .claude/settings.json (or that file at the agent's base ref, read
 *   through `sharedSettings`), and .claude/settings.local.json. Claude Code
 *   keeps the local file at the repository root (the main checkout's root
 *   for a worktree), and beside .claude/settings.json outside a repository
 *   and when the root is the home folder; it also reads a legacy local file
 *   in the starting folder below the root's. When the working folder's
 *   .claude/settings.json is the user's settings file, as in the home
 *   folder, Claude Code reads no project or local file, and neither does
 *   this. The managed settings files on disk are read for the same keys, for
 *   the plugins they turn on.
 * - Whether the managed settings kept outside those files can stop the
 *   launch's hooks (managedElsewhereStopsHooks()): the com.anthropic.claudecode
 *   profiles on macOS, and remote-settings.json in the config folder, Claude
 *   Code's copy of the settings an organization serves from claude.ai
 *   (code.claude.com/docs/en/server-managed-settings). Only the keys that
 *   turn hooks off are read from them.
 * - Each MCP server's name, `url` and `command`, and whether one of its
 *   `args` names Linear or GitHub, never its `env`, `headers` or an `args`
 *   value, from: the top-level `mcpServers` of .claude.json in the user's home
 *   (or $CLAUDE_CONFIG_DIR; a non-empty older .config.json in the config
 *   folder when there is one, and .claude-custom-oauth.json under
 *   CLAUDE_CODE_CUSTOM_OAUTH_URL), and its local-scope `projects[<path>].mcpServers`
 *   for the working folder and the main checkout's root; the working folder's
 *   .mcp.json; managed-mcp.json; and each installed plugin that isn't turned
 *   off, located through the plugins folder's installed_plugins.json, from its
 *   .mcp.json and the `mcpServers` its .claude-plugin/plugin.json names.
 *   readClaudeSettingsKeys() reads the settings files alone.
 *
 * A file that isn't there adds nothing. A file that is there but can't be
 * read, isn't JSON or has the wrong shape is named in `unreadable`, with its
 * scope when it was read as a settings file, so the caller can say what it
 * couldn't read instead of treating it as empty. A profile or a
 * remote-settings.json in that state counts as one that stops the hooks, and
 * is named nowhere, so it stops no launch. A settings file is parsed
 * as Claude Code 2.1.337 parses one: one leading byte-order mark is dropped,
 * an empty or whitespace-only file holds no settings, and a defaultMode
 * outside its six modes (`manual` read as `default`) or a disableAutoMode
 * other than "disable" is the wrong shape.
 * While a settings file can't be read, every installed plugin counts as on,
 * since that file's enabledPlugins are unknown. Every file is parsed whole
 * and every other key is dropped at once.
 *
 * A repository's files and the managed files open with no link followed
 * anywhere on their path, which refuses a link planted in a repository. The
 * user's own settings file is the user's, so links on its path are resolved
 * first (dotfile managers link it into place), and the resolved file opens
 * the same way. The user's config folder and plugins folder are the user's
 * too, so their own paths are resolved once (GNU Stow links a whole
 * ~/.claude into place), and each file below them opens with no link
 * followed, which still refuses a link inside a plugin's folder.
 *
 * Claude Code names a server's tools `mcp__<server>__<tool>`, with every
 * character of the server name outside [A-Za-z0-9_-] turned into `_`, and a
 * plugin's server `plugin:<plugin>:<server>` before that, so its tools read
 * `mcp__plugin_<plugin>_<server>__<tool>` (Claude Code 2.1.335's bundle,
 * and code.claude.com/docs/en/permissions, "MCP").
 */

import { execFile } from 'node:child_process';
import { constants, statSync } from 'node:fs';
import { open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { claudeDefaultMode, type ClaudePermissionMode, type ClaudeSettingsScope, type ScopedDefaultMode } from '../../shared/factory-permission';

/* The largest config file read. ~/.claude.json grows with the user's history. */
export const MAX_CONFIG_FILE_BYTES = 64 * 1024 * 1024;

/* How one file is read. `followLinks` resolves links on the path first,
   for a file of the user's own; `strictUtf8` fails on bytes that aren't
   UTF-8, as Codex does, in place of decoding them as U+FFFD. `keepBom`
   keeps a leading byte-order mark in a strict read's text, which the strict
   decode drops otherwise, for a file whose reader refuses one, as Codex's
   JSON parse does. */
export interface ConfigReadOptions {
  readonly followLinks?: boolean;
  readonly strictUtf8?: boolean;
  readonly keepBom?: boolean;
}

/* The text of a file, or a thrown error with the errno `code` of the failed
   open or read. Tests inject one, so they never read the real home. */
export interface ConfigFiles {
  readText(path: string, maxBytes: number, options?: ConfigReadOptions): Promise<string>;
  /* A file's bytes, for a macOS profile, which can be a binary plist.
     Injected files may leave it out, which reads no profile. */
  readBytes?(path: string, maxBytes: number): Promise<Buffer>;
  listDirectory?(path: string): Promise<string[]>;
  /* The folder at `path` with every link on its path resolved, for the
     user's own config folders. Injected files may leave it out, which keeps
     each folder's path as it is. */
  resolveFolder?(path: string): Promise<string>;
}

class FileTooLarge extends Error {
  readonly code = 'EFBIG';
}

class NotAFile extends Error {
  readonly code = 'EISDIR';
}

class NotUtf8 extends Error {
  readonly code = 'EILSEQ';
}

class NotAProfile extends Error {
  readonly code = 'EILSEQ';
}

/* Darwin's O_NOFOLLOW_ANY (sys/fcntl.h) rejects links in every component.
   /tmp, /var and /etc are aliases supplied by macOS itself. On Linux, open
   each child relative to a pinned directory through procfs. */
const DARWIN_NOFOLLOW_ANY = 0x20000000;
async function openConfigPath(path: string, directory = false): Promise<FileHandle> {
  if (!isAbsolute(path) || path.split('/').includes('..')) throw new NotAFile(path);
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY | constants.O_NOFOLLOW;
  const finalFlags = flags | (directory ? constants.O_DIRECTORY : 0);
  if (process.platform === 'darwin') {
    const systemPath = path.replace(/^\/(var|tmp|etc)(?=\/|$)/, '/private/$1');
    return open(systemPath, (finalFlags & ~constants.O_NOFOLLOW) | DARWIN_NOFOLLOW_ANY);
  }
  if (process.platform !== 'linux') throw new NotAFile(path);
  const components = path.split('/').filter(part => part !== '' && part !== '.');
  let parent = await open('/', flags | constants.O_DIRECTORY);
  try {
    for (const part of components.slice(0, -1)) {
      const child = await open(`/proc/self/fd/${parent.fd}/${part}`, flags | constants.O_DIRECTORY);
      await parent.close();
      parent = child;
    }
    return await open(`/proc/self/fd/${parent.fd}/${components.at(-1) ?? '.'}`, finalFlags);
  } finally {
    await parent.close();
  }
}

export async function readConfigBytes(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await openConfigPath(path);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new NotAFile(path);
    return await readConfigFileContents(handle, stat.size, maxBytes);
  } finally {
    await handle.close();
  }
}

/* Read at most the observed size plus one byte to detect a growing file. */
export async function readConfigFileContents(handle: FileHandle, size: number, maxBytes: number): Promise<Buffer> {
  if (size > maxBytes) throw new FileTooLarge('The configuration file exceeds the read limit.');
  const buffer = Buffer.alloc(size + 1);
  let total = 0;
  while (total < buffer.length) {
    const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
    if (!bytesRead) break;
    total += bytesRead;
  }
  if (total > size) throw new FileTooLarge('The configuration file exceeds the read limit.');
  if (total !== size) throw new Error('Configuration changed during read');
  return buffer.subarray(0, total);
}

async function listConfigDirectory(path: string): Promise<string[]> {
  const dir = await openConfigPath(path, true);
  try {
    if (process.platform === 'darwin') {
      /* macOS exposes a pinned vnode by volume and file ID. Its /dev/fd
         aliases cannot be passed to opendir. Keep the handle live throughout
         enumeration so this inode cannot be reused. */
      const { dev, ino } = await dir.stat({ bigint: true });
      return await readdir(`/.vol/${dev}/${ino}`);
    }
    return await readdir(`/proc/self/fd/${dir.fd}`);
  } catch (cause) {
    // Only an absent original directory means there are no drop-ins.
    throw new Error('Cannot enumerate managed settings directory', { cause });
  } finally {
    await dir.close();
  }
}

export const diskConfigFiles: ConfigFiles = {
  async readText(path, maxBytes, options = {}) {
    if (!isAbsolute(path)) throw new NotAFile(path);
    const bytes = await readConfigBytes(options.followLinks ? await realpath(path) : path, maxBytes);
    if (!options.strictUtf8) return bytes.toString('utf8');
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: options.keepBom === true }).decode(bytes);
    } catch {
      throw new NotUtf8(path);
    }
  },
  readBytes: readConfigBytes,
  listDirectory: listConfigDirectory,
  async resolveFolder(path) {
    if (!isAbsolute(path)) throw new NotAFile(path);
    return realpath(path);
  },
};

export async function managedConfigFiles(managedDir: string, files: ConfigFiles): Promise<string[]> {
  const dropIns = join(managedDir, 'managed-settings.d');
  let names: string[] = [];
  try {
    names = await files.listDirectory?.(dropIns) ?? [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return [...names.filter(name => !name.startsWith('.') && name.endsWith('.json')).sort().reverse()
    .map(name => join(dropIns, name)), join(managedDir, 'managed-settings.json')];
}

const PROFILE_NAME = 'com.anthropic.claudecode.plist';
/* The largest profile read, and the most JSON plutil may give for one. */
const PROFILE_LIMIT = 1024 * 1024;

/* Convert the bytes already read from the pinned file. plutil must never
   reopen an untrusted pathname. */
function plistJson(bytes: Buffer): Promise<string> {
  return new Promise((resolveJson, reject) => {
    const child = execFile('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'],
      { timeout: 3000, maxBuffer: PROFILE_LIMIT }, (error, stdout) => error ? reject(error) : resolveJson(stdout));
    child.stdin?.on('error', reject);
    child.stdin?.end(bytes);
  });
}

export interface ManagedProfileSources {
  readonly platform?: NodeJS.Platform;
  /* The folder macOS keeps managed preferences profiles in. */
  readonly preferencesDir?: string;
  readonly plistAsJson?: (bytes: Buffer) => Promise<string>;
}

/* A settings file whose text comes from `readText`. */
export type ReadSettingsFile = SettingsFile & Required<Pick<SettingsFile, 'readText'>>;

/* The com.anthropic.claudecode profiles Claude Code reads its managed
   settings from on macOS, the user's own before the machine's, each read as
   JSON text; none on another platform. A profile that isn't there rejects
   with ENOENT, and one plutil can't convert rejects with a code of its own,
   whatever plutil's error was, so it never reads as missing. */
export function managedProfileFiles(sources: ManagedProfileSources, files: ConfigFiles = diskConfigFiles): ReadSettingsFile[] {
  const { platform = process.platform, preferencesDir = '/Library/Managed Preferences', plistAsJson = plistJson } = sources;
  const { readBytes } = files;
  if (platform !== 'darwin' || !readBytes) return [];
  return [join(preferencesDir, userInfo().username), preferencesDir].map((folder) => {
    const path = join(folder, PROFILE_NAME);
    return {
      scope: 'managed',
      path,
      async readText() {
        const bytes = await readBytes(path, PROFILE_LIMIT);
        try {
          return await plistAsJson(bytes);
        } catch (cause) {
          throw new NotAProfile(path, { cause });
        }
      },
    };
  });
}

export type UnreadableReason = 'permission_denied' | 'not_a_file' | 'too_large' | 'io_error' | 'not_json' | 'bad_shape';

export type SettingsScope = ClaudeSettingsScope;

export interface UnreadableFile {
  readonly path: string;
  readonly reason: UnreadableReason;
  /* Set when the file was read as a settings file of this scope. */
  readonly scope?: SettingsScope;
}

export interface PermissionKeys {
  readonly defaultMode: ClaudePermissionMode | null;
  readonly allow: readonly string[];
  readonly ask: readonly string[];
  readonly deny: readonly string[];
}

export interface SettingsFileKeys {
  readonly scope: SettingsScope;
  readonly path: string;
  readonly permissions: PermissionKeys;
  /* Whether the file sets disableAutoMode, at its top or under permissions,
     to "disable". */
  readonly disablesAutoMode: boolean;
  /* Whether the file can keep the hooks a launch passes with --settings from
     running (stopsHooks()). A file of higher precedence can undo it, which
     this leaves out, so it can answer true where the hooks still run. */
  readonly disablesHooks: boolean;
  /* `<plugin>@<marketplace>` to whether this file turns it on. */
  readonly enabledPlugins: Readonly<Record<string, boolean>>;
}

export type McpServerSource =
  | { readonly kind: 'user' }
  | { readonly kind: 'local'; readonly projectPath: string }
  | { readonly kind: 'project' }
  | { readonly kind: 'managed' }
  | { readonly kind: 'plugin'; readonly pluginId: string };

export interface McpServerKey {
  /* The name as configured. */
  readonly name: string;
  /* The name in its tools' names, mcp__<toolServer>__<tool>. */
  readonly toolServer: string;
  readonly url: string | null;
  readonly command: string | null;
  /* Whether one of its arguments names Linear or GitHub, as the package of
     `npx -y @modelcontextprotocol/server-github` does. The values stay
     unread: an argument can hold a token. */
  readonly argsNameLinearOrGitHub: boolean;
  readonly source: McpServerSource;
}

/* The settings files alone. */
export interface ClaudeSettingsKeys {
  /* The settings files read, highest scope first: managed, local, project,
     user. The root's local file comes before the starting folder's. */
  readonly settings: readonly SettingsFileKeys[];
  readonly unreadable: readonly UnreadableFile[];
}

export interface ClaudePermissionKeys extends ClaudeSettingsKeys {
  readonly mcpServers: readonly McpServerKey[];
  /* Whether managed settings outside the settings files read can stop the
     launch's hooks (managedElsewhereStopsHooks()). */
  readonly managedElsewhereStopsHooks: boolean;
}

export interface ClaudeConfigLocations {
  /* The home folder Claude Code runs with: the environment's HOME. */
  readonly home: string;
  readonly configDir: string;
  readonly globalConfigFile: string;
  readonly pluginsDir: string;
}

/* A settings file read from somewhere other than the disk: `label` names it
   in `unreadable`. */
export interface SettingsSource {
  readonly label: string;
  readText(maxBytes: number): Promise<string>;
}

export interface PermissionKeysSources extends ClaudeConfigLocations, ManagedProfileSources {
  /* null for a private folder, which holds no project settings, no .mcp.json
     and no project's plugins. */
  readonly workingFolder: string | null;
  /* The repository root when it isn't the working folder: the main
     checkout's root for a worktree, or the root above a subfolder. null
     outside a repository and at its root. */
  readonly mainCheckoutRoot: string | null;
  /* The folder of managed-settings.json and managed-mcp.json
     (managedSettingsDir() in coding-resume.ts). */
  readonly managedDir: string;
  /* Read in place of the working folder's .claude/settings.json: that file
     at the base ref the agent's worktree will be made at. */
  readonly sharedSettings?: SettingsSource;
  readonly files?: ConfigFiles;
}

export type SettingsKeysSources = Omit<PermissionKeysSources, 'globalConfigFile' | 'pluginsDir'>;

/* The folders Claude Code finds its settings files in for a session that
   has a working folder, as a writer's tab does. */
export interface SettingsFolders extends SettingsKeysSources {
  readonly workingFolder: string;
}

/* The environment's home folder when it names an absolute one, else
   `homeDir`. */
export function envHome(env: Readonly<Record<string, string | undefined>>, homeDir: string): string {
  return env.HOME && isAbsolute(env.HOME) ? env.HOME : homeDir;
}

/* CLAUDE_CONFIG_DIR when the environment sets it to an absolute path, which
   Claude Code then reads in place of ~/.claude; else null. */
export function claudeConfigDirFromEnv(env: Readonly<Record<string, string | undefined>>): string | null {
  const own = env.CLAUDE_CONFIG_DIR;
  return own && isAbsolute(own) ? own : null;
}

/* Whether a file is at `path` and holds at least one byte. A path that
   can't be read answers false. */
function nonEmptyFile(path: string): boolean {
  try {
    const stat = statSync(path);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/* Where Claude Code keeps the user's config for an environment, as it reads
   them: CLAUDE_CONFIG_DIR replaces ~/.claude and holds .claude.json too, and
   CLAUDE_CODE_PLUGIN_CACHE_DIR replaces the plugins folder. Claude Code
   2.1.352 reads its global config from an older `.config.json` in the config
   folder first, while that file is there and not empty. Otherwise it reads
   `.claude-custom-oauth.json` in place of `.claude.json` while
   CLAUDE_CODE_CUSTOM_OAUTH_URL is set, which keeps a custom sign-in's config
   apart. Every reader and the trust writer take the same file. `hasConfig`
   answers whether such an older file is there, the disk's answer when
   absent. */
export function claudeConfigLocations(
  env: Readonly<Record<string, string | undefined>>, homeDir: string, hasConfig: (path: string) => boolean = nonEmptyFile,
): ClaudeConfigLocations {
  const home = envHome(env, homeDir);
  const own = claudeConfigDirFromEnv(env);
  const configDir = own ?? join(home, '.claude');
  const legacyConfigFile = join(configDir, '.config.json');
  const configName = env.CLAUDE_CODE_CUSTOM_OAUTH_URL ? '.claude-custom-oauth.json' : '.claude.json';
  const globalConfigFile = hasConfig(legacyConfigFile) ? legacyConfigFile : join(own ?? home, configName);
  const cache = env.CLAUDE_CODE_PLUGIN_CACHE_DIR;
  const pluginsDir = cache && isAbsolute(cache) ? cache : join(configDir, 'plugins');
  return { home, configDir, globalConfigFile, pluginsDir };
}

/* `env` with CLAUDE_CONFIG_DIR set so that Claude Code uses `configDir` as
   its config folder, as claudeConfigLocations() reads it. An environment
   that already gives `configDir` comes back as it is. The default folder,
   ~/.claude under the environment's home, takes no CLAUDE_CONFIG_DIR: naming
   it there moves Claude Code's global config from ~/.claude.json to
   ~/.claude/.claude.json, which holds none of the user's sign-in, onboarding
   or trusted folders. */
export function withClaudeConfigDir(env: Readonly<Record<string, string>>, configDir: string, homeDir: string): Readonly<Record<string, string>> {
  if (claudeConfigLocations(env, homeDir).configDir === configDir) return env;
  const moved: Record<string, string> = { ...env };
  delete moved.CLAUDE_CONFIG_DIR;
  if (configDir !== join(envHome(env, homeDir), '.claude')) moved.CLAUDE_CONFIG_DIR = configDir;
  return moved;
}

/* The user's settings file in their config folder. */
export function userSettingsFile(configDir: string): string {
  return join(configDir, 'settings.json');
}

/* Each settings file's defaultMode with its scope, for effectiveClaudeMode()
   in src/shared/factory-permission.ts. */
export function scopedDefaultModes(settings: readonly SettingsFileKeys[]): ScopedDefaultMode[] {
  return settings.map((file) => ({ scope: file.scope, defaultMode: file.permissions.defaultMode }));
}

/* Whether any settings file read turns auto mode off, which makes Claude
   Code start in default where it would start in auto. */
export function autoModeDisabled(settings: readonly SettingsFileKeys[]): boolean {
  return settings.some((file) => file.disablesAutoMode);
}

/* Whether any settings file read can keep the launch's hooks from running. */
export function hooksMayBeOff(settings: readonly SettingsFileKeys[]): boolean {
  return settings.some((file) => file.disablesHooks);
}

/* What tells whether a launch's own hooks run. */
export interface LaunchHookSources {
  readonly keys: Pick<ClaudePermissionKeys, 'settings' | 'managedElsewhereStopsHooks'>;
  /* The go's or the relaunch's hooks_locked. */
  readonly hooksLocked: boolean;
  /* The environment the tab's `claude` runs with. */
  readonly tabEnv: Readonly<Record<string, string | undefined>>;
}

/* Whether anything Cowork can see may keep the launch's hooks from running:
   a settings file (hooksMayBeOff()), managed settings kept elsewhere, the
   last managed settings report the sidecar got, or safe mode in the tab's
   environment. */
export function launchHooksMayBeOff({ keys, hooksLocked, tabEnv }: LaunchHookSources): boolean {
  return hooksMayBeOff(keys.settings) || keys.managedElsewhereStopsHooks || hooksLocked || isTruthy(tabEnv[SAFE_MODE_ENV]);
}

/* A server's name in tool names. Claude Code also folds runs of `_` in the
   names of claude.ai connectors, which start "claude.ai ". */
export function toolServerName(name: string): string {
  const replaced = name.replace(/[^a-zA-Z0-9_-]/g, '_');
  return name.startsWith('claude.ai ') ? replaced.replace(/_+/g, '_').replace(/^_|_$/g, '') : replaced;
}

export function pluginToolServerName(pluginName: string, serverName: string): string {
  return toolServerName(`plugin:${pluginName}:${serverName}`);
}

function namesLinearOrGitHub(value: string | null): boolean {
  const text = value?.toLowerCase() ?? '';
  return text.includes('linear') || text.includes('github');
}

/* Whether a server's `args` list holds a string that contains `linear` or
   `github`, in any case. */
export function argsNameLinearOrGitHub(args: unknown): boolean {
  return Array.isArray(args) && args.some((arg) => typeof arg === 'string' && namesLinearOrGitHub(arg));
}

/* A server is a Linear or GitHub server when its name, url, command or one
   of its arguments contains `linear` or `github`, in any case. */
export function isLinearOrGitHubServer(server: McpServerKey): boolean {
  return server.argsNameLinearOrGitHub || [server.name, server.toolServer, server.url, server.command].some(namesLinearOrGitHub);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* Claude Code reads a truthy variable as 1, true, yes or on, in any case. */
export function isTruthy(value: string | undefined): boolean {
  return value !== undefined && ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

/* A settings "env" value as Claude Code would put it in the environment. */
export function settingsValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

/* Claude Code's safe mode, which runs no hook but managed ones and keeps
   permission rules (code.claude.com/docs/en/debug-your-config). */
const SAFE_MODE_ENV = 'CLAUDE_CODE_SAFE_MODE';

/* What a managed lock holds while it is off: absent, null, which removes
   the key, or false. */
const LOCK_OFF: readonly unknown[] = [undefined, null, false];

/* Whether managed settings lock hooks, so that Claude Code drops the ones a
   launch passes with --settings. Claude Code reads a quoted "false" of
   allowManagedHooksOnly as false, and any other value it can't read of either
   key as the lock (code.claude.com/docs/en/managed-settings, "Keys that fail
   closed"). cowork-server answers hooks_locked by the same rule. */
function locksHooks({ allowManagedHooksOnly, strictPluginOnlyCustomization }: Readonly<Record<string, unknown>>): boolean {
  if (!LOCK_OFF.includes(allowManagedHooksOnly) && allowManagedHooksOnly !== 'false') return true;
  if (Array.isArray(strictPluginOnlyCustomization)) return strictPluginOnlyCustomization.includes('hooks');
  return !LOCK_OFF.includes(strictPluginOnlyCustomization);
}

/* Whether settings of this scope can keep the hooks a launch passes with
   --settings from running: disableAllHooks set to true, whose other values
   Claude Code drops; a managed lock; or an `env` that turns safe mode on,
   which Claude Code takes from user and managed settings alone. */
function stopsHooks(settings: Readonly<Record<string, unknown>>, scope: SettingsScope): boolean {
  if (settings.disableAllHooks === true) return true;
  if (scope === 'managed' && locksHooks(settings)) return true;
  return (scope === 'managed' || scope === 'user') && isObject(settings.env) && isTruthy(settingsValue(settings.env[SAFE_MODE_ENV]));
}

/* The code a failed file call's error carries, such as ENOENT, if any. */
export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/* Errors that mean the file isn't there. Any other failure is a file that
   couldn't be read, never an empty one. */
const MISSING_CODES = new Set(['ENOENT']);

export function isMissingConfig(error: unknown): boolean {
  return MISSING_CODES.has(errorCode(error) ?? '');
}

function unreadableReason(error: unknown): UnreadableReason {
  const code = errorCode(error);
  if (code === 'EACCES' || code === 'EPERM') return 'permission_denied';
  if (code === 'EISDIR') return 'not_a_file';
  if (code === 'EFBIG') return 'too_large';
  return 'io_error';
}

export type JsonRead = { readonly kind: 'missing' } | { readonly kind: 'read'; readonly value: Record<string, unknown> };

/* Claude Code's JSON parse drops one leading byte-order mark (2.1.337's
   safeParseJSON). */
export function parseClaudeConfig(text: string, settings: boolean): unknown {
  const content = text.startsWith('\uFEFF') ? text.slice(1) : text;
  return settings && !content.trim() ? {} : JSON.parse(content);
}

/* One pass over the files a read needs, collecting what it couldn't read. */
export class ConfigReader {
  readonly unreadable: UnreadableFile[] = [];

  constructor(readonly files: ConfigFiles) {}

  /* `scope` names the settings scope of a settings file, so its entry in
     `unreadable` says it was read as one, and an empty or whitespace-only
     settings file reads as {}, as Claude Code 2.1.337's parseSettingsContent
     reads it. `readText` reads the text in place of the disk read at
     `path`. */
  async object(
    path: string,
    scope?: SettingsScope,
    readText: (maxBytes: number) => Promise<string> = (maxBytes) => this.files.readText(path, maxBytes),
  ): Promise<JsonRead | null> {
    let text: string;
    try {
      text = await readText(MAX_CONFIG_FILE_BYTES);
    } catch (error) {
      if (isMissingConfig(error)) return { kind: 'missing' };
      this.record(path, unreadableReason(error), scope);
      return null;
    }
    let parsed: unknown;
    try {
      parsed = parseClaudeConfig(text, scope !== undefined);
    } catch {
      this.record(path, 'not_json', scope);
      return null;
    }
    if (!isObject(parsed)) {
      this.badShape(path, scope);
      return null;
    }
    return { kind: 'read', value: parsed };
  }

  badShape(path: string, scope?: SettingsScope): void {
    if (!this.unreadable.some(file => file.path === path && file.reason === 'bad_shape' && file.scope === scope)) {
      this.record(path, 'bad_shape', scope);
    }
  }

  private record(path: string, reason: UnreadableReason, scope: SettingsScope | undefined): void {
    this.unreadable.push(scope === undefined ? { path, reason } : { path, reason, scope });
  }
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/* One settings file to read and the scope Claude Code reads it at: at
   `path` on disk, or through `readText`. */
export interface SettingsFile {
  readonly scope: SettingsScope;
  readonly path: string;
  readonly readText?: (maxBytes: number) => Promise<string>;
}

/* A settings file's keys, or null when it isn't there or Claude Code skips
   it. Claude Code 2.1.337's schema rejects a permissions or enabledPlugins
   that isn't an object, a defaultMode outside its six modes, and a
   disableAutoMode, at the top or under permissions, other than "disable";
   it then shows its Settings Error and skips the whole file. Each is named
   as the wrong shape. A wrong-typed enabledPlugins still gives the file's
   permission keys, with no plugins: the file is named in `unreadable`, so
   every installed plugin counts as on. */
async function readSettings(reader: ConfigReader, file: SettingsFile): Promise<SettingsFileKeys | null> {
  const { scope, path } = file;
  const read = await reader.object(path, scope, file.readText);
  if (read === null || read.kind === 'missing') return null;
  const { permissions = {}, enabledPlugins = {} } = read.value;
  if (!isObject(permissions)) {
    reader.badShape(path, scope);
    return null;
  }
  const defaultMode = permissions.defaultMode === undefined ? null : claudeDefaultMode(permissions.defaultMode);
  /* Claude Code 2.1.337 reads either place. */
  const disableAutoMode = [read.value.disableAutoMode, permissions.disableAutoMode];
  if (defaultMode === undefined || disableAutoMode.some((value) => value !== undefined && value !== 'disable')) {
    reader.badShape(path, scope);
    return null;
  }
  if (!isObject(enabledPlugins)) reader.badShape(path, scope);
  const plugins: Record<string, boolean> = Object.create(null);
  for (const [id, value] of Object.entries(isObject(enabledPlugins) ? enabledPlugins : {})) {
    /* Claude Code counts `true` or a list as on. */
    if (value === true || Array.isArray(value)) plugins[id] = true;
    else if (value === false) plugins[id] = false;
  }
  return {
    scope,
    path,
    permissions: {
      defaultMode,
      allow: strings(permissions.allow),
      ask: strings(permissions.ask),
      deny: strings(permissions.deny),
    },
    disablesAutoMode: disableAutoMode.includes('disable'),
    disablesHooks: stopsHooks(read.value, scope),
    enabledPlugins: plugins,
  };
}

/* name, url and command of each entry in an `mcpServers` map, and whether
   its args name Linear or GitHub. */
function serverKeys(
  reader: ConfigReader,
  path: string,
  servers: Record<string, unknown>,
  source: McpServerSource,
  toolServer: (name: string) => string,
): McpServerKey[] {
  const keys: McpServerKey[] = [];
  for (const [name, config] of Object.entries(servers)) {
    if (!isObject(config)) {
      reader.badShape(path);
      continue;
    }
    keys.push({
      name,
      toolServer: toolServer(name),
      url: typeof config.url === 'string' ? config.url : null,
      command: typeof config.command === 'string' ? config.command : null,
      argsNameLinearOrGitHub: argsNameLinearOrGitHub(config.args),
      source,
    });
  }
  return keys;
}

/* The `mcpServers` map of a file that keeps its servers under that key. */
async function mcpServersFile(reader: ConfigReader, path: string, source: McpServerSource): Promise<McpServerKey[]> {
  const read = await reader.object(path);
  if (read === null || read.kind === 'missing') return [];
  const servers = read.value.mcpServers ?? {};
  if (isObject(servers)) return serverKeys(reader, path, servers, source, toolServerName);
  reader.badShape(path);
  return [];
}

async function globalConfigServers(reader: ConfigReader, path: string, projectPaths: readonly string[]): Promise<McpServerKey[]> {
  const read = await reader.object(path);
  if (read === null || read.kind === 'missing') return [];
  const { mcpServers = {}, projects = {} } = read.value;
  if (!isObject(mcpServers) || !isObject(projects)) {
    reader.badShape(path);
    return [];
  }
  const keys = serverKeys(reader, path, mcpServers, { kind: 'user' }, toolServerName);
  for (const projectPath of projectPaths) {
    const project = Object.hasOwn(projects, projectPath) ? projects[projectPath] : undefined;
    if (project === undefined) continue;
    const local = isObject(project) ? project.mcpServers ?? {} : null;
    if (isObject(local)) keys.push(...serverKeys(reader, path, local, { kind: 'local', projectPath }, toolServerName));
    else reader.badShape(path);
  }
  return keys;
}

/* `path`'s place inside `folder`, or null when it isn't inside it. */
function placeInside(path: string, folder: string): string | null {
  const place = relative(folder, path);
  return place === '..' || place.startsWith(`..${sep}`) || isAbsolute(place) ? null : place;
}

/* The user's config folder and plugins folder with the links on their own
   paths resolved, and the paths below them that the launch opens. */
interface OwnFolders {
  readonly globalConfigFile: string;
  readonly pluginsDir: string;
  /* A path inside the config or plugins folder as named, such as a
     plugin's install folder, moved to the same place inside the resolved
     folder; any other path as it is. */
  own(path: string): string;
}

/* A folder that can't be resolved, such as one that isn't there, keeps its
   place inside the resolved config folder, or else its path. */
async function ownFolders(sources: PermissionKeysSources, files: ConfigFiles): Promise<OwnFolders> {
  const resolved = async (path: string, fallback: string): Promise<string> => {
    if (!files.resolveFolder) return fallback;
    try {
      return await files.resolveFolder(path);
    } catch {
      return fallback;
    }
  };
  const configDir = await resolved(sources.configDir, sources.configDir);
  const inConfig = (path: string): string => {
    const place = placeInside(path, sources.configDir);
    return place === null ? path : join(configDir, place);
  };
  const pluginsDir = await resolved(sources.pluginsDir, inConfig(sources.pluginsDir));
  const own = (path: string): string => {
    const place = placeInside(path, sources.pluginsDir);
    return place === null ? inConfig(path) : join(pluginsDir, place);
  };
  return { globalConfigFile: inConfig(sources.globalConfigFile), pluginsDir, own };
}

interface PluginInstall {
  readonly scope: string | null;
  readonly installPath: string;
  readonly projectPath: string | null;
}

/* `<plugin>@<marketplace>` to its installs, from installed_plugins.json
   (version 2), each install folder moved below the resolved folders. */
async function installedPlugins(reader: ConfigReader, folders: OwnFolders): Promise<Map<string, PluginInstall[]>> {
  const path = join(folders.pluginsDir, 'installed_plugins.json');
  const installed = new Map<string, PluginInstall[]>();
  const read = await reader.object(path);
  if (read === null || read.kind === 'missing') return installed;
  const { version, plugins } = read.value;
  if (version !== 2 || !isObject(plugins)) {
    reader.badShape(path);
    return installed;
  }
  for (const [id, entries] of Object.entries(plugins)) {
    if (!Array.isArray(entries)) {
      reader.badShape(path);
      continue;
    }
    const installs: PluginInstall[] = [];
    for (const entry of entries) {
      if (!isObject(entry) || typeof entry.installPath !== 'string' || !isAbsolute(entry.installPath) || entry.installPath.split('/').includes('..')) {
        reader.badShape(path);
        continue;
      }
      installs.push({
        scope: typeof entry.scope === 'string' ? entry.scope : null,
        installPath: folders.own(entry.installPath),
        projectPath: typeof entry.projectPath === 'string' ? entry.projectPath : null,
      });
    }
    installed.set(id, installs);
  }
  return installed;
}

/* A path a plugin's manifest names, inside the plugin. */
function pluginFile(installPath: string, declared: string): string | null {
  if (isAbsolute(declared) || ['.credentials.json', 'auth.json'].includes(declared.toLowerCase().split('/').at(-1) ?? '')) return null;
  const path = join(installPath, declared);
  const inside = relative(installPath, path);
  return inside === '' || inside.startsWith('..') || isAbsolute(inside) ? null : path;
}

/* A plugin's servers: .mcp.json at its root (an `mcpServers` map, or the map
   itself), then each JSON file or inline map its manifest's `mcpServers`
   names. MCP bundles (.mcpb, .dxt) name their servers inside the bundle and
   aren't read. */
async function pluginServers(
  reader: ConfigReader,
  pluginId: string,
  install: PluginInstall,
  enabled: boolean | undefined,
): Promise<McpServerKey[]> {
  const manifestPath = join(install.installPath, '.claude-plugin', 'plugin.json');
  const manifest = await reader.object(manifestPath);
  if (manifest === null) return [];
  const declared = manifest.kind === 'read' ? manifest.value : {};
  if (enabled === undefined && declared.defaultEnabled === false) return [];
  const pluginName = typeof declared.name === 'string' && declared.name !== ''
    ? declared.name
    : pluginId.slice(0, Math.max(pluginId.lastIndexOf('@'), 0)) || pluginId;
  const source: McpServerSource = { kind: 'plugin', pluginId };
  const named = (name: string): string => pluginToolServerName(pluginName, name);

  const maps: Record<string, unknown>[] = [];
  const rootPath = join(install.installPath, '.mcp.json');
  const root = await reader.object(rootPath);
  if (root?.kind === 'read') {
    const servers = root.value.mcpServers ?? root.value;
    if (isObject(servers)) maps.push(servers);
    else reader.badShape(rootPath);
  }
  const entries = declared.mcpServers === undefined ? [] : Array.isArray(declared.mcpServers) ? declared.mcpServers : [declared.mcpServers];
  for (const entry of entries) {
    if (isObject(entry)) {
      maps.push(entry);
    } else if (typeof entry === 'string' && entry.endsWith('.json')) {
      const path = pluginFile(install.installPath, entry);
      if (path === null) {
        reader.badShape(manifestPath);
        continue;
      }
      const file = await reader.object(path);
      if (file?.kind === 'read') {
        const servers = file.value.mcpServers ?? file.value;
        if (isObject(servers)) maps.push(servers);
        else reader.badShape(path);
      } else if (file?.kind === 'missing') reader.badShape(manifestPath);
    } else reader.badShape(manifestPath);
  }
  /* A server declared later replaces one of the same name. */
  const byName = new Map<string, McpServerKey>();
  for (const map of maps) for (const key of serverKeys(reader, manifestPath, map, source, named)) byName.set(key.name, key);
  return [...byName.values()];
}

/* Where Claude Code reads a working folder's project and local files from. */
export interface ProjectFolders {
  readonly folder: string;
  /* The folder whose .claude/settings.local.json Claude Code keeps: the
     repository root, or the working folder outside a repository and when
     the root is the home folder. */
  readonly localRoot: string;
}

export function projectFolders(sources: Pick<SettingsKeysSources, 'workingFolder' | 'mainCheckoutRoot' | 'home'>): ProjectFolders | null {
  if (sources.workingFolder === null) return null;
  const root = sources.mainCheckoutRoot ?? sources.workingFolder;
  const localRoot = resolve(root) === resolve(sources.home) ? sources.workingFolder : root;
  return { folder: sources.workingFolder, localRoot };
}

/* The settings files Claude Code reads for these sources, highest scope
   first, from the sources' own project folders unless `project` names
   them. A drop-in folder that can't be listed is named in the reader's
   `unreadable` and adds no file. */
export async function settingsFiles(
  reader: ConfigReader,
  sources: SettingsKeysSources,
  project: ProjectFolders | null = projectFolders(sources),
): Promise<SettingsFile[]> {
  let managed: string[] = [];
  try {
    managed = await managedConfigFiles(sources.managedDir, reader.files);
  } catch (error) {
    reader.unreadable.push({ path: join(sources.managedDir, 'managed-settings.d'), reason: unreadableReason(error) });
  }
  const userFile = userSettingsFile(sources.configDir);
  const files: SettingsFile[] = managed.map((path) => ({ scope: 'managed', path }));
  const projectFile = project && join(project.folder, '.claude', 'settings.json');
  /* Claude Code reads no project or local file when the project file is the
     user's own (2.1.337's projectSettingsFileIsUserSettings). */
  if (project && projectFile && (sources.sharedSettings || resolve(projectFile) !== resolve(userFile))) {
    files.push({ scope: 'local', path: join(project.localRoot, '.claude', 'settings.local.json') });
    /* The legacy local file in the starting folder, which the root's local
       file outranks key by key (Claude Code from 2.1.211). */
    if (resolve(project.localRoot) !== resolve(project.folder)) {
      files.push({ scope: 'local', path: join(project.folder, '.claude', 'settings.local.json') });
    }
    const shared = sources.sharedSettings;
    files.push(shared ? { scope: 'project', path: shared.label, readText: (maxBytes) => shared.readText(maxBytes) } : { scope: 'project', path: projectFile });
  }
  files.push({ scope: 'user', path: userFile, readText: (maxBytes) => reader.files.readText(userFile, maxBytes, { followLinks: true }) });
  return files;
}

async function readSettingsFiles(reader: ConfigReader, sources: SettingsKeysSources, project: ProjectFolders | null): Promise<SettingsFileKeys[]> {
  const settings: SettingsFileKeys[] = [];
  for (const file of await settingsFiles(reader, sources, project)) {
    const keys = await readSettings(reader, file);
    if (keys !== null) settings.push(keys);
  }
  return settings;
}

/* The settings files alone, for the ask's permission line: no .claude.json,
   no .mcp.json and no plugin file is opened. */
export async function readClaudeSettingsKeys(sources: SettingsKeysSources): Promise<ClaudeSettingsKeys> {
  const reader = new ConfigReader(sources.files ?? diskConfigFiles);
  const settings = await readSettingsFiles(reader, sources, projectFolders(sources));
  return { settings, unreadable: reader.unreadable };
}

/* A server-managed key outranks on-disk settings. settingsFiles orders the
   remaining scopes from highest precedence to lowest. */
export function factoryPluginDisabled(settings: readonly SettingsFileKeys[], managed?: boolean | null): boolean {
  if (typeof managed === 'boolean') return !managed;
  const id = 'cowork-factory@inline';
  return settings.find(file => Object.hasOwn(file.enabledPlugins, id))?.enabledPlugins[id] === false;
}

/* Whether managed settings outside the managed files can keep the launch's
   hooks from running: the macOS profiles, and remote-settings.json in the
   config folder. Claude Code starts on that copy of the server's settings
   before it fetches them again, and a config folder's link is the user's own,
   so it is followed. One that is there but can't be read or parsed counts as
   yes: a lock it may hold would leave the agent with no gate and no rule in
   its place. */
async function managedElsewhereStopsHooks(sources: PermissionKeysSources, files: ConfigFiles): Promise<boolean> {
  const reader = new ConfigReader(files);
  const served = join(sources.configDir, 'remote-settings.json');
  const reads = await Promise.all([
    ...managedProfileFiles(sources, files).map(({ path, readText }) => reader.object(path, undefined, readText)),
    reader.object(served, undefined, (maxBytes) => files.readText(served, maxBytes, { followLinks: true })),
  ]);
  return reads.some((read) => read === null || (read.kind === 'read' && stopsHooks(read.value, 'managed')));
}

export async function readClaudePermissionKeys(sources: PermissionKeysSources): Promise<ClaudePermissionKeys> {
  const reader = new ConfigReader(sources.files ?? diskConfigFiles);
  const project = projectFolders(sources);
  const projectPaths = project ? [...new Set([project.folder, sources.mainCheckoutRoot ?? project.folder])] : [];
  const settings = await readSettingsFiles(reader, sources, project);
  const folders = await ownFolders(sources, reader.files);

  const mcpServers: McpServerKey[] = [
    ...await globalConfigServers(reader, folders.globalConfigFile, projectPaths),
    ...project ? await mcpServersFile(reader, join(project.folder, '.mcp.json'), { kind: 'project' }) : [],
    ...await mcpServersFile(reader, join(sources.managedDir, 'managed-mcp.json'), { kind: 'managed' }),
  ];

  /* The highest scope that names a plugin decides whether it is on. A
     settings file that couldn't be read may name any plugin, so while one
     can't be read, every installed plugin counts as on: an ask rule for a
     server that doesn't run costs nothing, and a missing one lets a Linear or
     GitHub tool run with no ask. */
  const settingsUnread = reader.unreadable.some((file) => file.scope !== undefined);
  const enabled = (id: string): boolean | undefined => settingsUnread
    ? true
    : settings.find((file) => Object.hasOwn(file.enabledPlugins, id))?.enabledPlugins[id];
  const installed = await installedPlugins(reader, folders);
  for (const [id, installs] of installed) {
    const on = enabled(id);
    if (on === false) continue;
    /* A project or local install loads only in its own project. */
    const here = new Map<string, PluginInstall>();
    for (const install of installs) {
      const applies = (install.scope !== 'project' && install.scope !== 'local') ||
        (install.projectPath !== null && projectPaths.includes(install.projectPath));
      if (applies && !here.has(install.installPath)) here.set(install.installPath, install);
    }
    for (const install of here.values()) mcpServers.push(...await pluginServers(reader, id, install, on));
  }

  return {
    settings, mcpServers, unreadable: reader.unreadable,
    managedElsewhereStopsHooks: await managedElsewhereStopsHooks(sources, reader.files),
  };
}
