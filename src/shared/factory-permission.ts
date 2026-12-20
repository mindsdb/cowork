/*
 * The next-agent ask's permission line. A Claude Code agent's line names the
 * mode its work item's Mode starts it in (claudeStartsInAutoMode), and a
 * settings file Claude Code would skip keeps its Start off
 * (settingsStopStart). A Codex agent's line shows the user's own setting,
 * the setting Cowork recommends for the agent, and the lines Copy setting
 * puts on the clipboard to make that recommendation the user's default.
 * Desktop main reads the files at each call
 * (src/main/factory/permission-reading.ts), and the window maps
 * classifyPermission()'s answer to text. Cowork never writes the user's
 * files, and nothing here reads or writes one.
 *
 * A reading holds only what the line shows. The user's allow, ask and deny
 * rules, MCP servers and file text never leave desktop main.
 */

import { stringify as stringifyToml } from 'smol-toml';
import { isOlderVersion } from './factory-cli';
import { isOneOf, PERMISSION_MODE_FLAGS, type FlowAgent, type PermissionModeFlag, type WorkItemMode } from './factory-contract';

export const PERMISSION_HARNESSES = ['claude_code', 'codex_tab'] as const;
export type PermissionHarness = (typeof PERMISSION_HARNESSES)[number];

/* The window's request. `workingFolder` is the absolute path of the folder
   the agent works in first, whose project settings Claude Code reads: its
   repository's checkout or a folder of the Project, as the sidecar names it
   on the ask. null for a private folder, which holds no settings, and for
   Codex, which reads only its own config. `baseRef` is the ref the agent's
   worktree is made at, as the sidecar names it on the ask: main then reads
   the shared .claude/settings.json at that ref in the checkout's repository,
   since that is the file the worktree will hold, and a ref it can't read
   there leaves that file unread, which stops nothing. null or absent where
   the agent works in the folder as it is. */
export interface PermissionReadRequest {
  readonly harness: PermissionHarness;
  /** Together, these select the Cowork-owned Claude config for this Project. */
  readonly launchMode?: 'mindshub';
  readonly projectId?: string;
  readonly workingFolder: string | null;
  readonly baseRef?: string | null;
}

/* The user's own Claude Code settings files: the local file, the project file
   and the user file. */
export type ClaudeOwnScope = 'local' | 'project' | 'user';
/* Every settings scope the launcher reads, managed settings included. */
export type ClaudeSettingsScope = 'managed' | ClaudeOwnScope;

export function isClaudeOwnScope(scope: ClaudeSettingsScope): scope is ClaudeOwnScope {
  return scope !== 'managed';
}

/* The six modes Claude Code's settings schema takes for
   permissions.defaultMode, the same six its --permission-mode flag takes
   (2.1.337: acceptEdits, auto, bypassPermissions, default, dontAsk, plan). */
export type ClaudePermissionMode = PermissionModeFlag;

/* A settings file's permissions.defaultMode as Claude Code reads it: one of
   the six modes, with `manual` read as `default`, as Claude Code 2.1.337's
   schema maps it. undefined when the value is anything else, which Claude
   Code's schema rejects, so it skips the whole file. */
export function claudeDefaultMode(value: unknown): ClaudePermissionMode | undefined {
  if (value === 'manual') return 'default';
  return PERMISSION_MODE_FLAGS.find((mode) => mode === value);
}

/* The default modes Claude Code doesn't take from a local or project file:
   it falls through to the next scope instead. bypassPermissions is refused
   only from CLAUDE_CODE_REFUSES_REPOSITORY_BYPASS_VERSION on. */
export const PROJECT_REFUSED_MODES = ['auto', 'bypassPermissions'] as const;
export type ProjectRefusedMode = (typeof PROJECT_REFUSED_MODES)[number];

/* The oldest Claude Code that refuses bypassPermissions from a local or
   project file. The settings reference: "Before v2.1.257, bypassPermissions
   took effect from any file." */
export const CLAUDE_CODE_REFUSES_REPOSITORY_BYPASS_VERSION = '2.1.257';
/* The oldest Claude Code whose built-in mode in a terminal is auto; before
   it, the built-in mode is default (code.claude.com/docs/en/permission-modes). */
export const CLAUDE_CODE_AUTO_BUILTIN_VERSION = '2.1.283';

/* A local or project file's default that Claude Code doesn't apply. */
export interface ClaudeModeNotApplied {
  readonly mode: ProjectRefusedMode;
  readonly scope: 'local' | 'project';
}

/* Why one of the user's own settings files reads as unknown: it isn't JSON,
   it has a shape or a value Claude Code's schema rejects, or it couldn't be
   read at all (permissions, an IO error, a link the read refuses, too large).
   The launch reads the same files, or the worktree's copy of the shared
   file at the base ref, and stops on each of them, so Start fails until the
   file is fixed. Git's failure to read the shared file at the base ref is
   none of these, since the launch reads the worktree's own copy. */
export type ClaudeSettingsProblem = 'not_json' | 'bad_shape' | 'unreadable';

export interface ClaudeUnreadableSettings {
  /* The highest-precedence own file that reads as unknown. */
  readonly scope: ClaudeOwnScope;
  readonly problem: ClaudeSettingsProblem;
}

/* What a Claude Code agent's line and its Start read from the settings
   files. The go's --permission-mode, which the work item's Mode sets,
   outranks the defaultMode of the user's own files, so the reading holds no
   mode. */
export interface ClaudePermissionReading {
  readonly harness: 'claude_code';
  /* The highest-precedence own file that is there but reads as unknown, and
     why; null when all three read. A shared .claude/settings.json at the
     base ref that Git can't read is none of them: the launcher reads the
     worktree's own copy, so Start goes on. */
  readonly unreadable: ClaudeUnreadableSettings | null;
  /* Whether any settings file, managed settings included, sets
     disableAutoMode to "disable", so an agent the go starts with
     --permission-mode auto starts in `default` (claudeStartsInAutoMode). */
  readonly autoModeDisabled: boolean;
  /* Whether the login shell sets CLAUDE_CONFIG_DIR, so the user's settings
     file is $CLAUDE_CONFIG_DIR/settings.json, not ~/.claude/settings.json. */
  readonly configDirFromEnv: boolean;
}

/* Why Cowork can't tell the keys Codex applies (codexPermissionKeys() in
   src/main/factory/permission-reading.ts). */
export type CodexUnknownCause =
  /* A file is there but couldn't be read, decoded or parsed, or a key has a
     type Codex refuses. */
  | 'unreadable'
  /* A file sets a top-level `profile`, which Codex 0.175.0 no longer
     supports and won't start on. */
  | 'legacy_profile';

/* A file an administrator sets for every Codex session on the Mac: the
   system file /etc/codex/config.toml, beneath the user's config.toml, or
   the managed file /etc/codex/managed_config.toml, over every other file. */
export interface CodexAdminFile {
  readonly layer: 'system' | 'managed';
  readonly path: string;
}

export interface CodexPermissionReading {
  readonly harness: 'codex_tab';
  /* approval_policy as Codex applies it from its config files, merged
     (codexPermissionKeys() in permission-reading.ts), 'granular' for a
     table, or null when unset. */
  readonly approvalPolicy: string | null;
  /* The sandbox as Codex applies it: from the highest file that sets
     sandbox_mode or default_permissions, as the one of the two that file
     applies. The other is null. */
  readonly sandboxMode: string | null;
  /* default_permissions: a built-in profile name such as :workspace, or the
     name of a [permissions.<name>] table. */
  readonly defaultPermissions: string | null;
  /* The keys of the three that `configFile` itself sets at its top level, in
     the copy's order: a copy replaces them there. A key only the system file
     sets isn't one, since a key at the top of `configFile` outranks it. */
  readonly fileKeys: readonly CodexConfigKey[];
  /* Why Cowork can't tell what Codex applies, or null when it can. Every
     key is null when it can't. */
  readonly unknown: CodexUnknownCause | null;
  /* The administrator's file the line names in place of `configFile`: the
     reading is unknown because of that file, or Codex takes approval_policy
     from it. null otherwise. */
  readonly adminFile: CodexAdminFile | null;
  /* The managed file and the keys of the three it sets, which outrank
     `configFile`, so a copy pasted there can't change them, or null when it
     sets none. */
  readonly managed: { readonly path: string; readonly keys: readonly CodexConfigKey[] } | null;
  /* <codex folder>/config.toml and <codex folder>/rules/default.rules, where
     the codex folder is $CODEX_HOME when the login shell sets it, else
     ~/.codex. Absolute. */
  readonly configFile: string;
  readonly rulesFile: string;
  readonly codexHomeFromEnv: boolean;
}

export type PermissionReading = ClaudePermissionReading | CodexPermissionReading;

/* One settings file's defaultMode, null when the file sets none. */
export interface ScopedDefaultMode<S extends ClaudeSettingsScope = ClaudeSettingsScope> {
  readonly scope: S;
  readonly defaultMode: ClaudePermissionMode | null;
}

/* A full Claude model id names its family and then its version, as in
   claude-opus-5-5. It may end in an 8-digit date, as in
   claude-sonnet-4-5-20250929, or a context window, as in
   claude-opus-5-5[1m]. Mirrors _MODEL_VERSION in cowork-server's
   cowork/factory/contract.py. */
const CLAUDE_MODEL_VERSION = /^claude-(?<family>opus|sonnet|haiku|fable)-(?<major>[0-9]+)(?<rest>(?:[-.][0-9]+)*)(?:\[[a-z0-9]+\])?$/;
/* An older full Claude model id names its version and then its family, as
   in claude-3-7-sonnet-20250219. Mirrors _OLDER_MODEL_VERSION in
   cowork-server's cowork/factory/contract.py. */
const CLAUDE_OLDER_MODEL_VERSION = /^claude-(?<major>[0-9]+)(?<rest>(?:-[0-9]+)?)-(?<family>opus|sonnet|haiku|fable)(?:-[0-9]{8})?$/;
/* How many digits the date at the end of a dated model id has. A number of
   that length after the major version is the date, not a minor version. */
const MODEL_DATE_DIGITS = 8;

/* The Claude families a full model id names. */
const CLAUDE_MODEL_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'] as const;

/* The oldest version of each Claude family that Claude Code runs auto mode
   on, as (major, minor): Opus 4.6, Sonnet 4.6 and Haiku 5.5, and every
   Fable model (code.claude.com/docs/en/permission-modes). Mirrors
   CLAUDE_AUTO_MODE_MINIMUM in cowork-server's cowork/factory/contract.py. */
export const CLAUDE_AUTO_MODE_MINIMUM = {
  opus: [4, 6], sonnet: [4, 6], haiku: [5, 5], fable: [0, 0],
} as const satisfies Record<(typeof CLAUDE_MODEL_FAMILIES)[number], readonly [major: number, minor: number]>;

/* Whether a launch on `model` can't run auto mode: a full id older than its
   family's minimum (CLAUDE_AUTO_MODE_MINIMUM), such as claude-opus-4-5 or
   claude-3-7-sonnet-20250219. The minor version is the first number after
   the major one, and 0 when there is none or that number is the id's date.
   No model, an alias such as `sonnet`, and an id neither form reads, such
   as a provider's own id, count as running it: the first two get Claude
   Code's current model. Mirrors lacks_auto_mode in cowork-server's
   cowork/factory/contract.py. */
export function claudeLacksAutoMode(model: string | null | undefined): boolean {
  const groups = (CLAUDE_MODEL_VERSION.exec(model ?? '') ?? CLAUDE_OLDER_MODEL_VERSION.exec(model ?? ''))?.groups;
  if (groups === undefined || !isOneOf(CLAUDE_MODEL_FAMILIES, groups.family)) return false;
  /* The rest starts with its separator, so the first item of the split is empty. */
  const numbers = groups.rest.split(/[-.]/).slice(1);
  const minor = numbers.length > 0 && numbers[0].length !== MODEL_DATE_DIGITS ? Number(numbers[0]) : 0;
  const [minimumMajor, minimumMinor] = CLAUDE_AUTO_MODE_MINIMUM[groups.family];
  const major = Number(groups.major);
  return major < minimumMajor || (major === minimumMajor && minor < minimumMinor);
}

/* Whether a Claude Code agent of a work item in `mode` starts in auto mode.
   The go passes --permission-mode auto for Auto on a model that runs it
   (first_start.claude_permission in cowork-server), and a settings file that
   turns auto mode off starts the agent in `default`, as Manual starts it. */
export function claudeStartsInAutoMode(mode: WorkItemMode, model: string | null | undefined, reading: ClaudePermissionReading): boolean {
  return mode === 'auto' && !claudeLacksAutoMode(model) && !reading.autoModeDisabled;
}

/* What decides the mode besides the files' own defaultMode values. */
export interface ClaudeModeContext {
  /* Claude Code's version, or null when it couldn't be read. */
  readonly version: string | null;
  /* Whether any settings file, managed settings included, sets
     disableAutoMode to "disable". */
  readonly autoModeDisabled: boolean;
}

export interface EffectiveClaudeMode<S extends ClaudeSettingsScope> {
  readonly defaultMode: ClaudePermissionMode | null;
  readonly source: S | 'builtin';
  readonly refusedBypassFallback: boolean;
  readonly notApplied: ClaudeModeNotApplied | null;
}

const CLAUDE_PRECEDENCE: readonly ClaudeSettingsScope[] = ['managed', 'local', 'project', 'user'];

/* Whether Claude Code skips this default in a local or project file. An
   unread version counts as older, so a bypassPermissions there applies. */
function refusedFromRepository(mode: ClaudePermissionMode, version: string | null): mode is ProjectRefusedMode {
  if (mode === 'auto') return true;
  return mode === 'bypassPermissions' && version !== null && !isOlderVersion(version, CLAUDE_CODE_REFUSES_REPOSITORY_BYPASS_VERSION);
}

/* The defaultMode Claude Code starts in, as its permission-modes docs and
   2.1.337's startup resolver give it: the highest-precedence file that sets
   one, managed first, then local, project and user. An auto, or from 2.1.257
   a bypassPermissions, in a local or project file isn't applied, so it is
   recorded and the lower scopes decide. When nothing applies and one of the
   refused values was bypassPermissions, Claude Code starts in `default`.
   With disableAutoMode set to "disable" in any file, an applied auto and the
   built-in mode are `default`. Files of one scope come in their own order,
   the first winning: the root's local file before the starting folder's.
   The launcher passes every scope, managed settings included, for the mode
   an agent it starts with no --permission-mode shows. */
export function effectiveClaudeMode<S extends ClaudeSettingsScope>(
  files: readonly ScopedDefaultMode<S>[],
  context: ClaudeModeContext,
): EffectiveClaudeMode<S> {
  let notApplied: ClaudeModeNotApplied | null = null;
  let refusedBypass: S | null = null;
  for (const scope of CLAUDE_PRECEDENCE) {
    for (const file of files) {
      if (file.scope !== scope || file.defaultMode === null) continue;
      const fileScope = file.scope;
      if ((fileScope === 'local' || fileScope === 'project') && refusedFromRepository(file.defaultMode, context.version)) {
        notApplied ??= { mode: file.defaultMode, scope: fileScope };
        if (file.defaultMode === 'bypassPermissions') refusedBypass ??= fileScope;
        continue;
      }
      const defaultMode = file.defaultMode === 'auto' && context.autoModeDisabled ? 'default' : file.defaultMode;
      return { defaultMode, source: fileScope, refusedBypassFallback: false, notApplied };
    }
  }
  if (refusedBypass !== null) return { defaultMode: 'default', source: refusedBypass, refusedBypassFallback: true, notApplied };
  const builtinIsDefault = context.autoModeDisabled
    || (context.version !== null && isOlderVersion(context.version, CLAUDE_CODE_AUTO_BUILTIN_VERSION));
  return { defaultMode: builtinIsDefault ? 'default' : null, source: 'builtin', refusedBypassFallback: false, notApplied };
}

/* The agents a recommendation names: the flow's agents (FLOW_AGENTS in
   factory-contract.ts), and Build's parts, which the go on Build's plan
   starts and which aren't flow agents of their own. */
export type PermissionAgent = FlowAgent | 'build_part';

/* The agents whose skills commit, branch and merge, so Copy setting adds the
   Git rules for them. */
export const GIT_WRITING_AGENTS = ['build', 'build_part', 'debug', 'review'] as const satisfies readonly PermissionAgent[];

function writesGit(agent: PermissionAgent): boolean {
  return (GIT_WRITING_AGENTS as readonly PermissionAgent[]).includes(agent);
}

/* The Git commands those agents run, word by word. `git push` is never one:
   it asks first in every mode. */
const GIT_COMMANDS: readonly (readonly string[])[] = [
  ['git', 'add'],
  ['git', 'commit'],
  ['git', 'checkout', '-b'],
  ['git', 'merge'],
];

export type CodexSandboxMode = 'read-only' | 'workspace-write';
/* default_permissions' built-in profiles for those sandboxes. */
export type CodexProfile = ':read-only' | ':workspace';

export const CODEX_PROFILES: Readonly<Record<CodexSandboxMode, CodexProfile>> = {
  'read-only': ':read-only',
  'workspace-write': ':workspace',
};

/* A Codex setting Cowork recommends: a sandbox, or the matching profile when
   the config uses default_permissions (namesProfile()), always with
   on-request. */
export type CodexSetting =
  | { readonly kind: 'sandbox'; readonly sandboxMode: CodexSandboxMode; readonly approvalPolicy: 'on-request' }
  | { readonly kind: 'profile'; readonly defaultPermissions: CodexProfile; readonly approvalPolicy: 'on-request' };

export interface CodexRecommendation {
  readonly harness: 'codex_tab';
  readonly start: CodexSetting;
  /* The setting the user's go on the agent's plan moves it to, or null. */
  readonly afterPlanGo: CodexSetting | null;
}

const CODEX_SANDBOXES = {
  start_work: { start: 'read-only', afterPlanGo: null },
  answer: { start: 'read-only', afterPlanGo: null },
  pr_review: { start: 'read-only', afterPlanGo: null },
  coordinator: { start: 'read-only', afterPlanGo: null },
  build: { start: 'read-only', afterPlanGo: 'workspace-write' },
  debug: { start: 'read-only', afterPlanGo: 'workspace-write' },
  review: { start: 'read-only', afterPlanGo: 'workspace-write' },
  build_part: { start: 'workspace-write', afterPlanGo: null },
} as const satisfies Record<PermissionAgent, { readonly start: CodexSandboxMode; readonly afterPlanGo: CodexSandboxMode | null }>;

/* The built-in default_permissions profiles each sandbox tightens: each
   reads the whole disk, as the sandbox does, and writes more than it. A
   custom [permissions.<name>] profile can limit what it reads, which no
   sandbox does, and nothing tightens :read-only. */
const SANDBOX_TIGHTENS: Readonly<Record<CodexSandboxMode, ReadonlySet<string>>> = {
  'read-only': new Set([':workspace', ':danger-full-access']),
  'workspace-write': new Set([':danger-full-access']),
};

/* Whether the launch names `sandboxMode` as a default_permissions profile,
   for a user whose sandbox comes from default_permissions. Codex 0.175.0
   takes the managed file's default_permissions over the launch's `-c
   default_permissions`, and takes --sandbox over it. So under a managed
   default_permissions the profile form keeps the administrator's profile,
   and the sandbox form goes only where it tightens that profile
   (SANDBOX_TIGHTENS). */
function namesProfile(reading: CodexPermissionReading, sandboxMode: CodexSandboxMode): boolean {
  if (reading.defaultPermissions === null) return false;
  if (!reading.managed?.keys.includes('default_permissions')) return true;
  return !SANDBOX_TIGHTENS[sandboxMode].has(reading.defaultPermissions);
}

function codexSetting(sandboxMode: CodexSandboxMode, reading: CodexPermissionReading): CodexSetting {
  return namesProfile(reading, sandboxMode)
    ? { kind: 'profile', defaultPermissions: CODEX_PROFILES[sandboxMode], approvalPolicy: 'on-request' }
    : { kind: 'sandbox', sandboxMode, approvalPolicy: 'on-request' };
}

/* Codex 0.175.0 no longer supports `approval_policy = "untrusted"` and won't
   start with it, so the ask shows the notice. */
function retiredApprovalPolicy(reading: CodexPermissionReading): boolean {
  return reading.approvalPolicy === 'untrusted';
}

/* The recommendation, or null where the ask shows none: on a file it
   couldn't read, whose form is unknown, and on the retired policy, unless
   the system file sets it, which a copy into config.toml outranks. A user
   whose sandbox comes from default_permissions gets the profile form, except
   where the sandbox form tightens a managed profile (namesProfile()). */
export function codexRecommendation(agent: PermissionAgent, reading: CodexPermissionReading): CodexRecommendation | null {
  if (reading.unknown !== null) return null;
  if (retiredApprovalPolicy(reading) && reading.adminFile?.layer !== 'system') return null;
  const { start, afterPlanGo } = CODEX_SANDBOXES[agent];
  return {
    harness: 'codex_tab',
    start: codexSetting(start, reading),
    afterPlanGo: afterPlanGo === null ? null : codexSetting(afterPlanGo, reading),
  };
}

/* The sandbox Codex 0.175.0 runs when the managed file sets sandbox_mode
   to `managed` and the launch passes `--sandbox <flag>`: the flag's own when
   it is that value or read-only, else read-only. */
export function codexSandboxUnderManaged(managed: string, flag: string): string {
  return flag === managed || flag === 'read-only' ? flag : 'read-only';
}

/* What the managed file does to a setting Cowork recommends: the sandbox
   "Ask in the Inbox for this agent" passes at the start (codexAskFirstArgs()
   in src/main/factory/codex-args.ts), or the one it recommends after the go
   on the plan. The line notes either. */
export type CodexManagedSandbox =
  /* The managed file's default_permissions, `profile`, outranks the
     setting's `-c default_permissions`, so the agent runs with that profile. */
  | { readonly kind: 'profile'; readonly profile: string }
  /* The managed file's sandbox_mode, `sandboxMode`, holds --sandbox to that
     value or read-only (codexSandboxUnderManaged()), so the agent runs
     read-only. */
  | { readonly kind: 'read_only'; readonly sandboxMode: string };

/* How the managed file changes `setting`, one of codexRecommendation()'s,
   or null when the agent runs with it. The managed file is the highest
   layer, so when it sets default_permissions, the reading's
   default_permissions is its value, and when it sets sandbox_mode alone,
   the reading's sandbox_mode is. */
export function codexManagedSandbox(setting: CodexSetting, reading: CodexPermissionReading): CodexManagedSandbox | null {
  const keys = reading.managed?.keys ?? [];
  if (setting.kind === 'profile') {
    const profile = reading.defaultPermissions;
    return keys.includes('default_permissions') && profile !== null && profile !== setting.defaultPermissions ? { kind: 'profile', profile } : null;
  }
  const sandboxMode = reading.sandboxMode;
  if (!keys.includes('sandbox_mode') || sandboxMode === null) return null;
  return codexSandboxUnderManaged(sandboxMode, setting.sandboxMode) === setting.sandboxMode ? null : { kind: 'read_only', sandboxMode };
}

/* The config.toml keys a Codex copy sets. */
export type CodexConfigKey = 'approval_policy' | 'sandbox_mode' | 'default_permissions';

/* What Copy setting puts on the clipboard for a Codex agent, the absolute
   path of the file it sets, and how the user applies it. Each kind has its
   own text in the window, which says what to change. A Claude Code agent's
   card offers no copy, since its work item's Mode sets its mode. */
export type PermissionCopy =
  /* config.toml lines for a file that sets none of their keys: paste them at
     the top, above any table. */
  | { readonly kind: 'codex_top'; readonly text: string; readonly file: string }
  /* config.toml lines for a file that already sets `keys` at the top level:
     they replace those lines. */
  | { readonly kind: 'codex_replace'; readonly text: string; readonly file: string; readonly keys: readonly CodexConfigKey[] }
  /* rules/default.rules lines: add them to the file. */
  | { readonly kind: 'codex_rules'; readonly text: string; readonly file: string };

/* The config.toml lines for the agent's starting recommendation, or null
   when the ask shows none: in place of the top-level keys the user's file
   sets, else for the top of a user's file that sets none of them, which
   outranks the keys the system file sets. */
export function codexConfigCopy(agent: PermissionAgent, reading: CodexPermissionReading): PermissionCopy | null {
  const recommendation = codexRecommendation(agent, reading);
  if (recommendation === null) return null;
  const { start } = recommendation;
  const lines = stringifyToml(start.kind === 'profile'
    ? { approval_policy: start.approvalPolicy, default_permissions: start.defaultPermissions }
    : { approval_policy: start.approvalPolicy, sandbox_mode: start.sandboxMode });
  if (reading.fileKeys.length > 0) return { kind: 'codex_replace', text: lines, file: reading.configFile, keys: reading.fileKeys };
  return { kind: 'codex_top', text: lines, file: reading.configFile };
}

/* A Codex prefix rule, written as Codex saves one to rules/default.rules. */
function codexPrefixRule(command: readonly string[]): string {
  return `prefix_rule(pattern = [${command.map((word) => JSON.stringify(word)).join(', ')}], decision = "allow")`;
}

/* rules/default.rules lines, one per Git command, for an agent that commits;
   null for any other agent, or when the ask shows no recommendation. */
export function codexRulesCopy(agent: PermissionAgent, reading: CodexPermissionReading): PermissionCopy | null {
  if (!writesGit(agent) || codexRecommendation(agent, reading) === null) return null;
  return { kind: 'codex_rules', text: GIT_COMMANDS.map(codexPrefixRule).join('\n'), file: reading.rulesFile };
}

function present(copy: PermissionCopy | null): copy is PermissionCopy {
  return copy !== null;
}

/* Every copy a Codex agent's ask offers, in the order it shows them: the
   config.toml lines, then the rules, and none on a config.toml it couldn't
   read. */
export function permissionCopies(agent: PermissionAgent, reading: CodexPermissionReading): readonly PermissionCopy[] {
  return [codexConfigCopy(agent, reading), codexRulesCopy(agent, reading)].filter(present);
}

/* What the line says about the user's Codex setting. */
export type CodexSettingKind =
  /* Cowork can't tell what Codex applies (CodexPermissionReading.unknown). */
  | { readonly kind: 'unknown' }
  /* never with danger-full-access, or never with the :danger-full-access
     profile: the warning that the Linear and GitHub tools run with no ask
     and Codex refuses `git push` and gh's writes. */
  | { readonly kind: 'skips_asks_full_access' }
  /* never with a custom default_permissions profile: the skips-asks warning,
     with the neutral row that Cowork can't tell what the profile allows. */
  | { readonly kind: 'skips_asks_unclear' }
  /* never with a sandbox, set or Codex's own: the warning that Codex
     refuses the Linear and GitHub tools, `git push` and gh's writes. */
  | { readonly kind: 'skips_asks_refuses' }
  /* danger-full-access or the :danger-full-access profile without never:
     the warning that the Linear and GitHub tools and `git push` still ask. */
  | { readonly kind: 'skips_asks' }
  /* A granular approval_policy table, or a custom default_permissions
     profile (a name with no leading colon): the neutral row that Cowork
     can't tell what this setting allows. */
  | { readonly kind: 'unclear' }
  /* Anything else, shown as set. */
  | { readonly kind: 'setting' };

/* The Codex line's verdict. */
export interface CodexPermissionClassification {
  readonly harness: 'codex_tab';
  readonly setting: CodexSettingKind;
  /* approval_policy = "untrusted", which Codex no longer supports: the
     notice shows beside any warning, and the ask recommends nothing. */
  readonly retiredPolicy: boolean;
}

function codexSettingKind(reading: CodexPermissionReading): CodexSettingKind {
  if (reading.unknown !== null) return { kind: 'unknown' };
  const never = reading.approvalPolicy === 'never';
  const fullAccess = reading.sandboxMode === 'danger-full-access' || reading.defaultPermissions === ':danger-full-access';
  const customProfile = reading.defaultPermissions !== null && !reading.defaultPermissions.startsWith(':');
  if (never && fullAccess) return { kind: 'skips_asks_full_access' };
  if (never && customProfile) return { kind: 'skips_asks_unclear' };
  if (never) return { kind: 'skips_asks_refuses' };
  if (fullAccess) return { kind: 'skips_asks' };
  if (reading.approvalPolicy === 'granular' || customProfile) return { kind: 'unclear' };
  return { kind: 'setting' };
}

/* A Codex agent's line. A Claude Code agent's line names the mode its work
   item's Mode starts it in (claudeStartsInAutoMode), whatever the user's own
   files set. */
export function classifyPermission(reading: CodexPermissionReading): CodexPermissionClassification {
  return { harness: 'codex_tab', setting: codexSettingKind(reading), retiredPolicy: retiredApprovalPolicy(reading) };
}

const SKIPS_ASKS_KINDS: ReadonlySet<string> = new Set([
  'skips_asks', 'skips_asks_full_access', 'skips_asks_unclear', 'skips_asks_refuses',
] satisfies CodexSettingKind['kind'][]);

/* Whether the Inbox gets no permission asks from a Codex agent under this
   setting: the line's warnings. */
export function readingSkipsAsks(reading: CodexPermissionReading): boolean {
  return SKIPS_ASKS_KINDS.has(classifyPermission(reading).setting.kind);
}

/* Whether Start stays off before the go: one of the user's own Claude Code
   settings files reads as unknown, beside a warning or not. The launcher
   refuses that launch with config_unreadable only after the branch and the
   worktree exist (createFactoryLauncher, after its readPermissionKeys call),
   so the card stops it first. Files the reading doesn't open, and a file that breaks after it,
   still meet the launcher's own check. */
export function settingsStopStart(reading: PermissionReading): boolean {
  return reading.harness === 'claude_code' && reading.unreadable !== null;
}
