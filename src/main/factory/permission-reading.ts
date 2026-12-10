/*
 * The user's own permission setting for a next-agent ask's harness
 * (PermissionReading in src/shared/factory-permission.ts), read from the
 * user's files at each call and never written, logged or stored.
 *
 * Claude Code: readClaudeSettingsKeys() in permission-keys.ts reads the
 * settings files the launcher reads at a go, for the working folder, its
 * repository root and the tab's environment, and no MCP or plugin file. With
 * a base ref, the shared .claude/settings.json comes from that ref in the
 * folder's repository, the file the agent's worktree will hold; a ref that
 * isn't a Git ref name or that Git can't read leaves that file unread, and
 * the reading says so. The reading keeps only the defaultMode Claude Code
 * applies at the tab's Claude Code version, where it comes from, a default
 * it doesn't apply, which of the user's three settings files couldn't be
 * read and why, and whether the user's file has allow rules. The allow, ask
 * and deny lists themselves, the MCP servers and every other key go.
 *
 * Codex: only config.toml in $CODEX_HOME when the tab's environment sets it
 * to an absolute path, else in ~/.codex, through the same ConfigFiles seam,
 * with links on its path followed and its bytes decoded as strict UTF-8, as
 * Codex reads it. Nothing else in that folder is opened: auth.json holds the
 * user's credentials. `profile = "<name>"` picks [profiles.<name>], whose
 * approval_policy, sandbox_mode and default_permissions override the
 * top-level ones. A missing file sets none of them. A file that can't be
 * read, isn't UTF-8 or doesn't parse, a key of a type Codex refuses, or a
 * profile the file doesn't define reads as unknown: Codex won't start on
 * any but the first, and Cowork can't tell what the first sets.
 *
 * Nothing here logs. A parse error's message can quote the file, so it is
 * dropped where it is caught.
 */

import { isAbsolute, join } from 'node:path';
import { parse as parseToml, TomlDate } from 'smol-toml';
import {
  effectiveClaudeMode,
  isClaudeOwnScope,
  PERMISSION_HARNESSES,
  type ClaudeOwnScope,
  type ClaudePermissionReading,
  type ClaudeSettingsProblem,
  type ClaudeUnreadableSettings,
  type CodexPermissionReading,
  type PermissionReading,
  type PermissionReadRequest,
  type ScopedDefaultMode,
} from '../../shared/factory-permission';
import { BRANCH_NAME_MAX_CHARS } from '../../shared/factory-branch';
import {
  autoModeDisabled,
  claudeConfigDirFromEnv,
  claudeConfigLocations,
  diskConfigFiles,
  envHome,
  isMissingConfig,
  readClaudeSettingsKeys,
  scopedDefaultModes,
  userSettingsFile,
  type ClaudeSettingsKeys,
  type ConfigFiles,
  type SettingsSource,
  type UnreadableFile,
  type UnreadableReason,
} from './permission-keys';

/* config.toml holds a few kilobytes; a larger file reads as unknown. */
export const CODEX_CONFIG_MAX_BYTES = 1024 * 1024;
const WORKING_FOLDER_MAX_CHARS = 4096;
/* The longest base ref read: a Build part's `refs/heads/<work item's
   branch>`, whose branch name takes up to BRANCH_NAME_MAX_CHARS. */
const BASE_REF_MAX_CHARS = 'refs/heads/'.length + BRANCH_NAME_MAX_CHARS;
/* What no Git ref name holds (git check-ref-format): a control character, a
   space, any of ~^:?*[\, "..", or "@{". The sidecar's is_valid_branch_name
   refuses the same. */
// eslint-disable-next-line no-control-regex
const REF_FORBIDDEN = /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{/;
/* The shared settings file, relative to the repository's root. */
const SHARED_SETTINGS_PATH = '.claude/settings.json';

/* readGitBlob() in git-read.ts: the text of `path` at `ref` in the
   repository of `folder`, failing with ENOENT when the ref names a commit
   that has no such path, EFBIG past `maxBytes`, ENOREF when the ref names no
   commit, and with no errno when git fails. */
export type GitBlobReader = (folder: string, ref: string, path: string, maxBytes: number, env: Readonly<Record<string, string>>) => Promise<string>;

export interface PermissionReadingSources {
  /* The tab's environment, as the launcher builds it from the login shell
     (buildTabEnv() in launch-env.ts). */
  readonly env: Readonly<Record<string, string>>;
  /* The home folder when the environment names none. */
  readonly homeDir: string;
  /* The folder of managed-settings.json (managedSettingsDir() in coding-resume.ts). */
  readonly managedDir: string;
  /* mainCheckoutRoot() in launch-wiring.ts. */
  readonly mainCheckoutRoot: (workingFolder: string, env: Readonly<Record<string, string>>) => Promise<string | null>;
  readonly readGitBlob: GitBlobReader;
  /* The tab's Claude Code version, or null when it can't be read. Cached
     by the caller, so a window focus never waits on `claude --version`. */
  readonly claudeVersion: (env: Readonly<Record<string, string>>) => Promise<string | null>;
  readonly files?: ConfigFiles;
}

/* Whether git reads `value` as a ref name, by Git's check-ref-format rules
   as the sidecar's is_valid_branch_name applies them: nothing REF_FORBIDDEN
   names, no leading "-" that git would read as an option, no trailing ".",
   not HEAD, and no empty part, part that starts with "." or part that ends
   in ".lock". A full commit hash passes too. */
export function validBaseRef(value: string): boolean {
  return value.length <= BASE_REF_MAX_CHARS && value !== 'HEAD' && !value.startsWith('-') && !value.endsWith('.')
    && !REF_FORBIDDEN.test(value) && value.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));
}

/* The window's request, or null for anything else: a harness of the two, no
   folder or an absolute folder with no `..` segment, and no base ref or a
   text one for a folder. A base ref git wouldn't take as a ref name still
   reads the user's files: the reading then says the shared settings file
   went unread. */
export function parsePermissionReadRequest(value: unknown): PermissionReadRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { harness, workingFolder, baseRef = null } = value as Record<string, unknown>;
  const knownHarness = PERMISSION_HARNESSES.find((name) => name === harness);
  if (knownHarness === undefined) return null;
  if (baseRef !== null && (typeof baseRef !== 'string' || typeof workingFolder !== 'string')) return null;
  if (workingFolder === null) return { harness: knownHarness, workingFolder, baseRef: null };
  if (typeof workingFolder !== 'string') return null;
  if (workingFolder.length > WORKING_FOLDER_MAX_CHARS || workingFolder.includes('\0')) return null;
  if (!isAbsolute(workingFolder) || workingFolder.split('/').includes('..')) return null;
  return { harness: knownHarness, workingFolder, baseRef };
}

function isOwnFile(file: ScopedDefaultMode): file is ScopedDefaultMode<ClaudeOwnScope> {
  return isClaudeOwnScope(file.scope);
}

function settingsProblem(reason: UnreadableReason): ClaudeSettingsProblem {
  return reason === 'not_json' || reason === 'bad_shape' ? reason : 'unreadable';
}

/* The highest-precedence own file the read couldn't use. */
function unreadableSettings(unreadable: readonly UnreadableFile[]): ClaudeUnreadableSettings | null {
  for (const file of unreadable) {
    if (file.scope !== undefined && isClaudeOwnScope(file.scope)) return { scope: file.scope, problem: settingsProblem(file.reason) };
  }
  return null;
}

/* Whether the user's settings file has rules in its "allow" list, or may
   have them: a file that couldn't be read counts. */
function userAllowRules(keys: ClaudeSettingsKeys): boolean {
  const user = keys.settings.find((file) => file.scope === 'user');
  return user ? user.permissions.allow.length > 0 : keys.unreadable.some((file) => file.scope === 'user');
}

/* The Claude Code reading of the keys readClaudeSettingsKeys() read, at the
   tab's Claude Code version. Managed settings count only for
   disableAutoMode: the line names the user's own setting. `sharedLabel`
   names the shared settings file read at the base ref: Git's failure to
   read it is no file the launcher reads, so it is said apart from the files
   that stop Start. A file there that isn't JSON or that is too large stops
   Start as the worktree's copy, so it counts with them. */
export function claudePermissionReading(
  keys: ClaudeSettingsKeys,
  configDir: string,
  configDirFromEnv: boolean,
  claudeVersion: string | null,
  sharedLabel: string | null = null,
): ClaudePermissionReading {
  const effective = effectiveClaudeMode(scopedDefaultModes(keys.settings).filter(isOwnFile), {
    version: claudeVersion,
    autoModeDisabled: autoModeDisabled(keys.settings),
  });
  const sharedUnread = (file: UnreadableFile): boolean => file.path === sharedLabel && file.reason === 'io_error';
  return {
    harness: 'claude_code',
    defaultMode: effective.defaultMode,
    source: effective.source,
    refusedBypassFallback: effective.refusedBypassFallback,
    notApplied: effective.notApplied,
    unreadable: unreadableSettings(keys.unreadable.filter((file) => !sharedUnread(file))),
    sharedSettingsUnread: keys.unreadable.some(sharedUnread),
    userAllowRules: userAllowRules(keys),
    claudeVersion,
    settingsFile: userSettingsFile(configDir),
    configDirFromEnv,
  };
}

/* The shared settings file at the base ref, read through Git. A ref git
   wouldn't take as a ref name never reaches git: its read fails with no
   errno, as a failed git read does. */
function sharedSettingsSource(workingFolder: string, baseRef: string, sources: PermissionReadingSources): SettingsSource {
  return {
    label: `${baseRef}:${SHARED_SETTINGS_PATH}`,
    readText: (maxBytes) => validBaseRef(baseRef)
      ? sources.readGitBlob(workingFolder, baseRef, SHARED_SETTINGS_PATH, maxBytes, sources.env)
      : Promise.reject(new Error('Not a Git ref name')),
  };
}

async function readClaudePermissionReading(request: PermissionReadRequest, sources: PermissionReadingSources): Promise<ClaudePermissionReading> {
  const { workingFolder, baseRef } = request;
  const locations = claudeConfigLocations(sources.env, sources.homeDir);
  const mainCheckoutRoot = workingFolder === null ? null : await sources.mainCheckoutRoot(workingFolder, sources.env);
  const sharedSettings = workingFolder !== null && typeof baseRef === 'string'
    ? sharedSettingsSource(workingFolder, baseRef, sources)
    : undefined;
  const [keys, claudeVersion] = await Promise.all([
    readClaudeSettingsKeys({
      home: locations.home,
      configDir: locations.configDir,
      workingFolder,
      mainCheckoutRoot,
      managedDir: sources.managedDir,
      sharedSettings,
      files: sources.files,
    }),
    sources.claudeVersion(sources.env),
  ]);
  return claudePermissionReading(keys, locations.configDir, claudeConfigDirFromEnv(sources.env) !== null, claudeVersion, sharedSettings?.label);
}

export interface CodexLocations {
  readonly configFile: string;
  readonly rulesFile: string;
  readonly fromEnv: boolean;
}

/* $CODEX_HOME when the environment sets it to an absolute path, else ~/.codex. */
export function codexLocations(env: Readonly<Record<string, string | undefined>>, homeDir: string): CodexLocations {
  const own = env.CODEX_HOME;
  const fromEnv = Boolean(own && isAbsolute(own));
  const codexHome = own && fromEnv ? own : join(envHome(env, homeDir), '.codex');
  return { configFile: join(codexHome, 'config.toml'), rulesFile: join(codexHome, 'rules', 'default.rules'), fromEnv };
}

export interface CodexPermissionKeys {
  readonly approvalPolicy: string | null;
  readonly sandboxMode: string | null;
  readonly defaultPermissions: string | null;
  /* The active profile's name, or null. */
  readonly profile: string | null;
}

export const NO_CODEX_KEYS: CodexPermissionKeys = { approvalPolicy: null, sandboxMode: null, defaultPermissions: null, profile: null };

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof TomlDate);
}

function own(table: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/* The three keys of config.toml's text, with the active profile's values
   first, or null when Codex wouldn't start on it. */
export function codexPermissionKeys(text: string): CodexPermissionKeys | null {
  let table: Record<string, unknown>;
  try {
    table = parseToml(text);
  } catch {
    return null;
  }
  let profile: Record<string, unknown> | null = null;
  let profileName: string | null = null;
  const name = own(table, 'profile');
  if (name !== undefined) {
    const profiles = own(table, 'profiles');
    const picked = typeof name === 'string' && isTable(profiles) ? own(profiles, name) : undefined;
    if (typeof name !== 'string' || !isTable(picked)) return null;
    profile = picked;
    profileName = name;
  }
  const value = (key: string): unknown => (profile !== null && Object.hasOwn(profile, key) ? profile[key] : own(table, key));
  const approval = value('approval_policy');
  const sandbox = value('sandbox_mode');
  const permissions = value('default_permissions');
  if (approval !== undefined && typeof approval !== 'string' && !isTable(approval)) return null;
  if ((sandbox !== undefined && typeof sandbox !== 'string') || (permissions !== undefined && typeof permissions !== 'string')) return null;
  return {
    approvalPolicy: approval === undefined ? null : typeof approval === 'string' ? approval : 'granular',
    sandboxMode: sandbox ?? null,
    defaultPermissions: permissions ?? null,
    profile: profileName,
  };
}

async function readCodexKeys(configFile: string, files: ConfigFiles): Promise<CodexPermissionKeys | null> {
  let text: string;
  try {
    text = await files.readText(configFile, CODEX_CONFIG_MAX_BYTES, { followLinks: true, strictUtf8: true });
  } catch (error) {
    return isMissingConfig(error) ? NO_CODEX_KEYS : null;
  }
  return codexPermissionKeys(text);
}

async function readCodexPermissionReading(sources: Pick<PermissionReadingSources, 'env' | 'homeDir' | 'files'>): Promise<CodexPermissionReading> {
  const where = codexLocations(sources.env, sources.homeDir);
  return codexPermissionReading(await readCodexKeys(where.configFile, sources.files ?? diskConfigFiles), where);
}

/* The reading of keys already read from `where`'s config.toml, or of a file
   that couldn't be read (null). A Codex launch builds it from its own read
   (readCodexLaunchConfig() in codex-config.ts). */
export function codexPermissionReading(keys: CodexPermissionKeys | null, where: CodexLocations): CodexPermissionReading {
  return {
    harness: 'codex_tab',
    approvalPolicy: keys?.approvalPolicy ?? null,
    sandboxMode: keys?.sandboxMode ?? null,
    defaultPermissions: keys?.defaultPermissions ?? null,
    profile: keys?.profile ?? null,
    unknown: keys === null,
    configFile: where.configFile,
    rulesFile: where.rulesFile,
    codexHomeFromEnv: where.fromEnv,
  };
}

export function readPermissionReading(request: PermissionReadRequest, sources: PermissionReadingSources): Promise<PermissionReading> {
  return request.harness === 'claude_code'
    ? readClaudePermissionReading(request, sources)
    : readCodexPermissionReading(sources);
}
