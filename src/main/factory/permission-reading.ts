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
 * Codex: the system file /etc/codex/config.toml, then config.toml in
 * $CODEX_HOME when the tab's environment sets it to an absolute path, else
 * in ~/.codex, then the administrator's /etc/codex/managed_config.toml, each
 * through readCodexConfigText(), the reader the launch's read takes too
 * (readCodexLaunchConfig() in codex-config.ts): links on the path followed,
 * bytes decoded as strict UTF-8, and only a missing file read as no file, as
 * Codex 0.175.0 reads them. Nothing else in the Codex folder is opened:
 * auth.json holds the user's credentials. codexPermissionKeys() merges the
 * files as Codex 0.175.0 does, so the user's approval_policy outranks the
 * system file's, and the managed file's outranks both. A file that can't be
 * read or doesn't parse, a key of a type Codex refuses, or a top-level
 * `profile` reads as unknown: Codex won't start on any but the first, and
 * Cowork can't tell what the first sets. A value of a type Codex takes that
 * Codex still refuses reads as set, and the launch's read refuses it before
 * the go (invalidSetting() in codex-config.ts).
 *
 * The reading follows Codex 0.175.0, whose rules the tests pin. An older
 * Codex that still takes `profile = "<name>"` reads as unknown too, so the
 * line recommends nothing for it and the launch passes on-request alone
 * (codexAskFirstArgs() in codex-args.ts). Codex also reads layers no file
 * here holds: managed preferences on macOS, a ChatGPT workspace's cloud
 * settings, and the limits of /etc/codex/requirements.toml. The reading
 * leaves them out.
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
  type CodexAdminFile,
  type CodexConfigKey,
  type CodexPermissionReading,
  type CodexUnknownCause,
  type PermissionReading,
  type PermissionReadRequest,
  type ScopedDefaultMode,
} from '../../shared/factory-permission';
import { BRANCH_NAME_MAX_CHARS } from '../../shared/factory-branch';
import { isOneOf } from '../../shared/factory-contract';
import {
  autoModeDisabled,
  claudeConfigDirFromEnv,
  claudeConfigLocations,
  diskConfigFiles,
  envHome,
  errorCode,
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

/* The two files an administrator sets for every Codex session on the Mac. */
export interface CodexAdminFiles {
  /* The system layer Codex 0.175.0 reads beneath the user's config.toml. */
  readonly system: string;
  /* The legacy managed layer Codex 0.175.0 reads over every other file and
     over the launch's own `-c` values and --ask-for-approval. Its
     sandbox_mode also limits --sandbox: Codex runs the flag's sandbox only
     when it is that value or read-only, and read-only otherwise
     (codexSandboxUnderManaged() in factory-permission.ts). --sandbox
     outranks its default_permissions. */
  readonly managed: string;
}

export const CODEX_ADMIN_FILES: CodexAdminFiles = { system: '/etc/codex/config.toml', managed: '/etc/codex/managed_config.toml' };
const WORKING_FOLDER_MAX_CHARS = 4096;
const BASE_REF_MAX_CHARS = 'refs/heads/'.length + BRANCH_NAME_MAX_CHARS;
// A folder import can select a remote and its default branch of up to 255 characters each.
const TRACKING_REF_MAX_CHARS = 'refs/remotes/'.length + BRANCH_NAME_MAX_CHARS + 1 + BRANCH_NAME_MAX_CHARS;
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
  /* Codex's system and managed files, CODEX_ADMIN_FILES unless a test names others. */
  readonly codexAdminFiles?: CodexAdminFiles;
}

/* Whether git reads `value` as a ref name, by Git's check-ref-format rules
   as the sidecar's is_valid_branch_name applies them: nothing REF_FORBIDDEN
   names, no leading "-" that git would read as an option, no trailing ".",
   not HEAD, and no empty part, part that starts with "." or part that ends
   in ".lock". A full commit hash passes too. */
export function validBaseRef(value: string): boolean {
  const withinLimit = value.startsWith('refs/remotes/')
    ? [...value].length <= TRACKING_REF_MAX_CHARS
    : value.length <= BASE_REF_MAX_CHARS;
  return withinLimit && value !== 'HEAD' && !value.startsWith('-') && !value.endsWith('.')
    && !REF_FORBIDDEN.test(value) && value.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));
}

/* The window's request, or null for anything else: a harness of the two, no
   folder or an absolute folder with no `..` segment, and no base ref or a
   text one for a folder. A base ref git wouldn't take as a ref name still
   reads the user's files: the reading then says the shared settings file
   went unread. */
export function parsePermissionReadRequest(value: unknown): PermissionReadRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { harness, workingFolder, baseRef = null, launchMode, projectId } = value as Record<string, unknown>;
  const knownHarness = PERMISSION_HARNESSES.find((name) => name === harness);
  if (knownHarness === undefined) return null;
  if ((launchMode !== undefined || projectId !== undefined) &&
      (knownHarness !== 'claude_code' || launchMode !== 'mindshub' || typeof projectId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(projectId))) return null;
  const hosted = launchMode === 'mindshub' && typeof projectId === 'string' ? { launchMode, projectId } as const : {};
  if (baseRef !== null && (typeof baseRef !== 'string' || typeof workingFolder !== 'string')) return null;
  if (workingFolder === null) return { harness: knownHarness, workingFolder, baseRef: null, ...hosted };
  if (typeof workingFolder !== 'string') return null;
  if (workingFolder.length > WORKING_FOLDER_MAX_CHARS || workingFolder.includes('\0')) return null;
  if (!isAbsolute(workingFolder) || workingFolder.split('/').includes('..')) return null;
  return { harness: knownHarness, workingFolder, baseRef, ...hosted };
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
    autoModeDisabled: autoModeDisabled(keys.settings),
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

export async function readAskClaudeKeys(request: Pick<PermissionReadRequest, 'workingFolder' | 'baseRef'>, sources: PermissionReadingSources) {
  const { workingFolder, baseRef } = request;
  const locations = claudeConfigLocations(sources.env, sources.homeDir);
  const mainCheckoutRoot = workingFolder === null ? null : await sources.mainCheckoutRoot(workingFolder, sources.env);
  const sharedSettings = workingFolder !== null && typeof baseRef === 'string'
    ? sharedSettingsSource(workingFolder, baseRef, sources)
    : undefined;
  const keys = await readClaudeSettingsKeys({
    home: locations.home,
    configDir: locations.configDir,
    workingFolder,
    mainCheckoutRoot,
    managedDir: sources.managedDir,
    sharedSettings,
    files: sources.files,
  });
  return { keys, configDir: locations.configDir, sharedLabel: sharedSettings?.label };
}

async function readClaudePermissionReading(request: PermissionReadRequest, sources: PermissionReadingSources): Promise<ClaudePermissionReading> {
  const [read, claudeVersion] = await Promise.all([readAskClaudeKeys(request, sources), sources.claudeVersion(sources.env)]);
  return claudePermissionReading(read.keys, read.configDir, claudeConfigDirFromEnv(sources.env) !== null, claudeVersion, read.sharedLabel);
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

/* Which of Codex's config files a layer of the permission keys is. */
export type CodexLayerKind = 'system' | 'user' | 'project' | 'managed';

/* One of Codex's config files, lowest layer first: its text, or null when
   it isn't there. */
export interface CodexKeyLayer {
  readonly kind: CodexLayerKind;
  readonly text: string | null;
}

/* One of the three keys whose merged value Codex 0.175.0 won't start on,
   by the layer the merge takes it from. */
export interface CodexInvalidSetting {
  readonly layer: CodexLayerKind;
  readonly key: CodexConfigKey;
  /* The setting as the refusal shows it: the key and its value, such as
     `sandbox_mode = "bogus"`, or for a table, its header, such as
     `[approval_policy.granular]`. */
  readonly setting: string;
}

export interface CodexPermissionKeys {
  /* The policy Codex applies, a refused value as the file writes it, or
     'granular' for a table that names no policy Codex takes. */
  readonly approvalPolicy: string | null;
  /* The sandbox the layers give, as one of the two keys: the other is null. */
  readonly sandboxMode: string | null;
  readonly defaultPermissions: string | null;
  /* The layer whose approval_policy Codex applies, or null when none sets it. */
  readonly approvalLayer: CodexLayerKind | null;
  /* The keys of the three that the user's config.toml sets at its top level. */
  readonly userKeys: readonly CodexConfigKey[];
  /* The keys of the three that the managed file sets. */
  readonly managedKeys: readonly CodexConfigKey[];
  /* The first of the three whose merged value Codex won't start on
     (invalidSetting()), or null. */
  readonly invalid: CodexInvalidSetting | null;
}

/* The keys Codex applies from its layers, or the layer Codex won't start on and why. */
export type CodexKeysRead =
  | { readonly kind: 'read'; readonly keys: CodexPermissionKeys }
  | { readonly kind: 'unknown'; readonly layer: CodexLayerKind; readonly cause: CodexUnknownCause };

/* The three keys, in the order a copy names them. */
const CODEX_KEYS: readonly CodexConfigKey[] = ['approval_policy', 'sandbox_mode', 'default_permissions'];

/* The values Codex 0.175.0 takes for the three keys, which it checks as it
   loads the merged files and won't start on any other. approval_policy
   takes one of these words, or a table whose one key is one of them over an
   empty table or list, or whose one key is `granular` over a table of
   booleans: GRANULAR_REQUIRED, which it needs, and GRANULAR_OPTIONAL. It
   ignores any other key of that table. */
const CODEX_APPROVAL_POLICIES = ['untrusted', 'on-failure', 'on-request', 'never'] as const;
const GRANULAR_REQUIRED = ['sandbox_approval', 'rules', 'mcp_elicitations'];
const GRANULAR_OPTIONAL = ['skill_approval', 'request_permissions'];
const CODEX_SANDBOX_MODES = ['read-only', 'workspace-write', 'danger-full-access'] as const;
/* default_permissions' built-in profiles. Any other name with a leading
   colon is a built-in Codex doesn't know, and a name without one has to
   name a [permissions.<name>] table of the merged files. */
const CODEX_BUILTIN_PROFILES = [':read-only', ':workspace', ':danger-full-access'] as const;

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof TomlDate);
}

function own(table: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function isEmptyTableOrList(value: unknown): boolean {
  return (isTable(value) && Object.keys(value).length === 0) || (Array.isArray(value) && value.length === 0);
}

/* The approval_policy Codex 0.175.0 applies for a word or a table, as its
   AskForApproval reads it: the policy a word or a one-key table names,
   'granular' for a whole granular table, or null for a value Codex refuses. */
function approvalPolicyOf(value: string | Record<string, unknown>): string | null {
  if (typeof value === 'string') return isOneOf(CODEX_APPROVAL_POLICIES, value) ? value : null;
  const entries = Object.entries(value);
  if (entries.length !== 1) return null;
  const [[name, body]] = entries;
  if (isOneOf(CODEX_APPROVAL_POLICIES, name)) return isEmptyTableOrList(body) ? name : null;
  if (name !== 'granular' || !isTable(body)) return null;
  const whole = GRANULAR_REQUIRED.every((field) => typeof own(body, field) === 'boolean')
    && GRANULAR_OPTIONAL.every((field) => own(body, field) === undefined || typeof own(body, field) === 'boolean');
  return whole ? 'granular' : null;
}

/* Whether Codex 0.175.0 finds the profile default_permissions names: one
   of its built-ins, or a [permissions.<name>] table of the merged files. */
function profileFound(name: string, merged: Record<string, unknown>): boolean {
  if (name.startsWith(':')) return isOneOf(CODEX_BUILTIN_PROFILES, name);
  const profiles = own(merged, 'permissions');
  return isTable(profiles) && isTable(own(profiles, name));
}

/* A key and its text value as a refusal shows them. */
function settingLine(key: CodexConfigKey, value: string): string {
  return `${key} = ${JSON.stringify(value)}`;
}

/* A refused approval_policy table as its header names it: with its one
   key, or alone for a table with none or several. */
function approvalTableHeader(table: Record<string, unknown>): string {
  const keys = Object.keys(table);
  return keys.length === 1 ? `[approval_policy.${keys[0]}]` : '[approval_policy]';
}

/* A Codex config file that is there but can't be read, or isn't UTF-8. */
export class CodexConfigUnreadable extends Error {}

/* The text of the `layer` config file at `path`, decoded as strict UTF-8 as
   Codex reads it, or null when the file isn't there. The system, user and
   managed files open with links on their path followed, and a path through
   something that isn't a folder is a file Codex 0.175.0 can't read, so it
   won't start. A project file opens with no link followed, as
   readProjectFile() in codex-config.ts reads it, and Codex reads such a
   path there as no file. Any other failure throws CodexConfigUnreadable. */
export async function readCodexConfigText(files: ConfigFiles, path: string, layer: CodexLayerKind): Promise<string | null> {
  const project = layer === 'project';
  try {
    return await files.readText(path, CODEX_CONFIG_MAX_BYTES, { followLinks: !project, strictUtf8: true });
  } catch (error) {
    if (isMissingConfig(error) || (project && errorCode(error) === 'ENOTDIR')) return null;
    throw new CodexConfigUnreadable();
  }
}

/* Two layers' tables merged as Codex 0.175.0 merges them: a later layer's
   value replaces an earlier one's, and two tables of the same name merge
   key by key. The result has no prototype, so no key a file names reaches
   one. */
function mergeTables(lower: Record<string, unknown>, higher: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = Object.assign(Object.create(null) as Record<string, unknown>, lower);
  for (const [key, value] of Object.entries(higher)) {
    const before = own(merged, key);
    merged[key] = isTable(before) && isTable(value) ? mergeTables(before, value) : value;
  }
  return merged;
}

/* The three keys of Codex's layers, lowest first, as Codex 0.175.0 applies
   them. It merges the layers' tables (mergeTables()), then checks the
   merge, so a key of a type Codex refuses counts only where no higher layer
   replaces it. approval_policy is the highest layer's. The sandbox is the
   highest layer's that sets sandbox_mode or default_permissions, and that
   layer's default_permissions wins over its sandbox_mode, so a lower
   layer's other key never applies. Codex 0.175.0 won't start on a
   top-level `profile` in the system, user or managed file ("legacy
   `profile` config is no longer supported"), and ignores a project file's,
   so the merge leaves a project file's `profile` and `profiles` out and
   reads no profile table: Cowork's launch passes no --profile. A file that
   doesn't parse, a key of a type Codex refuses, or a `profile` makes the
   reading unknown, with the layer it comes from. A value of the right type
   that Codex still refuses, such as sandbox_mode = "bogus" or a
   default_permissions whose profile no file defines, reads as set, and
   `invalid` names it: a lower layer's that a higher layer replaces, or a
   default_permissions a higher layer's sandbox_mode outranks, starts. */
export function codexPermissionKeys(layers: readonly CodexKeyLayer[]): CodexKeysRead {
  const tables: { readonly kind: CodexLayerKind; readonly table: Record<string, unknown> }[] = [];
  for (const layer of layers) {
    if (layer.text === null) continue;
    let table: Record<string, unknown>;
    try {
      table = parseToml(layer.text);
    } catch {
      return { kind: 'unknown', layer: layer.kind, cause: 'unreadable' };
    }
    if (layer.kind === 'project') table = Object.fromEntries(Object.entries(table).filter(([key]) => key !== 'profile' && key !== 'profiles'));
    else if (own(table, 'profile') !== undefined) return { kind: 'unknown', layer: layer.kind, cause: 'legacy_profile' };
    tables.push({ kind: layer.kind, table });
  }
  const merged = tables.reduce((lower, { table }) => mergeTables(lower, table), Object.create(null) as Record<string, unknown>);
  /* The highest layer that sets one of `keys`. */
  const highest = (...keys: CodexConfigKey[]) => [...tables].reverse().find(({ table }) => keys.some((key) => own(table, key) !== undefined));
  /* The layer the merge takes `key` from. The merge holds a value at each
     key asked for, so some layer sets it, and the fallback never applies. */
  const origin = (key: CodexConfigKey): CodexLayerKind => highest(key)?.kind ?? 'user';
  const approval = own(merged, 'approval_policy');
  const sandbox = own(merged, 'sandbox_mode');
  const permissions = own(merged, 'default_permissions');
  if (approval !== undefined && typeof approval !== 'string' && !isTable(approval)) return { kind: 'unknown', layer: origin('approval_policy'), cause: 'unreadable' };
  if (sandbox !== undefined && typeof sandbox !== 'string') return { kind: 'unknown', layer: origin('sandbox_mode'), cause: 'unreadable' };
  if (permissions !== undefined && typeof permissions !== 'string') return { kind: 'unknown', layer: origin('default_permissions'), cause: 'unreadable' };
  const sandboxLayer = highest('sandbox_mode', 'default_permissions')?.table;
  const usesProfile = sandboxLayer !== undefined && own(sandboxLayer, 'default_permissions') !== undefined;
  const keysOf = (kind: CodexLayerKind): CodexConfigKey[] => {
    const table = tables.find((layer) => layer.kind === kind)?.table;
    return table === undefined ? [] : CODEX_KEYS.filter((key) => own(table, key) !== undefined);
  };
  const policy = approval === undefined ? null : approvalPolicyOf(approval);
  /* The first value Codex refuses, in the order Codex checks them: it reads
     approval_policy and sandbox_mode as it loads the merge, whichever key
     applies the sandbox, then looks up the profile of a default_permissions
     that applies. */
  let invalid: CodexInvalidSetting | null = null;
  if (approval !== undefined && policy === null) {
    invalid = { layer: origin('approval_policy'), key: 'approval_policy',
      setting: typeof approval === 'string' ? settingLine('approval_policy', approval) : approvalTableHeader(approval) };
  } else if (sandbox !== undefined && !isOneOf(CODEX_SANDBOX_MODES, sandbox)) {
    invalid = { layer: origin('sandbox_mode'), key: 'sandbox_mode', setting: settingLine('sandbox_mode', sandbox) };
  } else if (usesProfile && permissions !== undefined && !profileFound(permissions, merged)) {
    invalid = { layer: origin('default_permissions'), key: 'default_permissions', setting: settingLine('default_permissions', permissions) };
  }
  return {
    kind: 'read',
    keys: {
      approvalPolicy: approval === undefined ? null : policy ?? (typeof approval === 'string' ? approval : 'granular'),
      sandboxMode: usesProfile ? null : (sandbox ?? null),
      defaultPermissions: usesProfile ? (permissions ?? null) : null,
      approvalLayer: approval === undefined ? null : origin('approval_policy'),
      userKeys: keysOf('user'),
      managedKeys: keysOf('managed'),
      invalid,
    },
  };
}

/* The Start box's and the next-agent ask's read: the system file, the
   user's config.toml, then the managed file. A file it can't read makes the
   reading unknown. */
async function readCodexPermissionReading(
  sources: Pick<PermissionReadingSources, 'env' | 'homeDir' | 'files' | 'codexAdminFiles'>,
): Promise<CodexPermissionReading> {
  const where = codexLocations(sources.env, sources.homeDir);
  const files = sources.files ?? diskConfigFiles;
  const admin = sources.codexAdminFiles ?? CODEX_ADMIN_FILES;
  const layers: CodexKeyLayer[] = [];
  for (const [kind, path] of [['system', admin.system], ['user', where.configFile], ['managed', admin.managed]] as const) {
    try {
      layers.push({ kind, text: await readCodexConfigText(files, path, kind) });
    } catch (error) {
      if (!(error instanceof CodexConfigUnreadable)) throw error;
      return codexPermissionReading({ kind: 'unknown', layer: kind, cause: 'unreadable' }, where, admin);
    }
  }
  return codexPermissionReading(codexPermissionKeys(layers), where, admin);
}

/* The administrator's file of a layer, or null for the user's and a project's. */
function adminFile(layer: CodexLayerKind, admin: CodexAdminFiles): CodexAdminFile | null {
  return layer === 'system' || layer === 'managed' ? { layer, path: admin[layer] } : null;
}

/* The reading of keys already read from Codex's layers (codexPermissionKeys()).
   A Codex launch builds it from its own read (readCodexLaunchConfig() in
   codex-config.ts). The line names the system or managed file where Codex
   won't start on that file or takes its approval_policy from it, and the
   managed file's keys, which a paste into config.toml can't change. */
export function codexPermissionReading(read: CodexKeysRead, where: CodexLocations, admin: CodexAdminFiles): CodexPermissionReading {
  const keys = read.kind === 'read' ? read.keys : null;
  const named = read.kind === 'unknown' ? read.layer : read.keys.approvalLayer;
  return {
    harness: 'codex_tab',
    approvalPolicy: keys?.approvalPolicy ?? null,
    sandboxMode: keys?.sandboxMode ?? null,
    defaultPermissions: keys?.defaultPermissions ?? null,
    fileKeys: keys?.userKeys ?? [],
    unknown: read.kind === 'unknown' ? read.cause : null,
    adminFile: named === null ? null : adminFile(named, admin),
    managed: keys !== null && keys.managedKeys.length > 0 ? { path: admin.managed, keys: keys.managedKeys } : null,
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
