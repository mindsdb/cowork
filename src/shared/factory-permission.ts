/*
 * The next-agent ask's permission line: the user's own permission setting for
 * the agent's harness, the setting Cowork recommends for the agent, and the
 * lines Copy setting puts on the clipboard to make that recommendation the
 * user's default. Desktop main reads the setting at each call
 * (src/main/factory/permission-reading.ts), and the window maps
 * classifyPermission()'s answer to text. Cowork never writes the user's
 * files, and nothing here reads or writes one.
 *
 * A reading holds only what the line shows. The user's allow, ask and deny
 * rules, MCP servers and file text never leave desktop main.
 */

import { stringify as stringifyToml } from 'smol-toml';
import { isOlderVersion } from './factory-cli';
import { PERMISSION_MODE_FLAGS, type FlowAgent, type PermissionModeFlag } from './factory-contract';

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
   there leaves that file unread (`sharedSettingsUnread`). null or absent
   where the agent works in the folder as it is. */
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
   none of these: the reading says it apart (`sharedSettingsUnread`). */
export type ClaudeSettingsProblem = 'not_json' | 'bad_shape' | 'unreadable';

export interface ClaudeUnreadableSettings {
  /* The highest-precedence own file that reads as unknown. */
  readonly scope: ClaudeOwnScope;
  readonly problem: ClaudeSettingsProblem;
}

export interface ClaudePermissionReading {
  readonly harness: 'claude_code';
  /* The mode Claude Code starts in, or null for its built-in auto mode. With
     no file that sets a mode it applies, this is `default` when a settings
     file sets disableAutoMode to "disable" or when Claude Code is older than
     CLAUDE_CODE_AUTO_BUILTIN_VERSION, as the built-in mode is then default. */
  readonly defaultMode: ClaudePermissionMode | null;
  /* The file the mode comes from, or 'builtin' when none of the user's files
     sets one that Claude Code applies. */
  readonly source: ClaudeOwnScope | 'builtin';
  /* True when no file sets a mode Claude Code applies, but a local or project
     bypassPermissions that it refuses makes it start in `default`. `source`
     then names that file, which doesn't set `default` itself. */
  readonly refusedBypassFallback: boolean;
  /* The highest-precedence auto or bypassPermissions default in a local or
     project file, which Claude Code skips; null when there is none. */
  readonly notApplied: ClaudeModeNotApplied | null;
  /* The highest-precedence own file that is there but reads as unknown, and
     why; null when all three read. */
  readonly unreadable: ClaudeUnreadableSettings | null;
  /* True when the shared .claude/settings.json at the base ref went unread:
     the ref isn't a Git ref name or names no commit, or git failed or timed
     out. The mode then leaves that file out, so the folder's settings are
     unknown. The launcher reads the worktree's own copy, so Start goes on. */
  readonly sharedSettingsUnread: boolean;
  /* Whether the user's settings file has rules in its "allow" list, or may
     have them, as when it couldn't be read. Copy setting then gives its Git
     rules to add to that list, and otherwise the whole list. */
  readonly userAllowRules: boolean;
  /* Claude Code's version on the tab's PATH, such as "2.1.337", or null when
     it couldn't be read. */
  readonly claudeVersion: string | null;
  /* Whether any settings file, managed settings included, sets
     disableAutoMode to "disable", so an agent the go starts with
     --permission-mode auto starts in `default` (claudeStartsInAutoMode). */
  readonly autoModeDisabled: boolean;
  /* The user's settings file, which Copy setting names:
     $CLAUDE_CONFIG_DIR/settings.json when the login shell sets
     CLAUDE_CONFIG_DIR, else ~/.claude/settings.json. Absolute. */
  readonly settingsFile: string;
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

/* A full Claude model id and its generation, as cowork-server's
   _MODEL_GENERATION in cowork/factory/contract.py reads it. */
const CLAUDE_MODEL_GENERATION = /^claude-(?:opus|sonnet|haiku|fable)-([0-9]+)(?:[-.][0-9]+)*(?:\[[a-z0-9]+\])?$/;
/* The first generation Claude Code offers auto mode to. */
const CLAUDE_AUTO_MODE_GENERATION = 5;

/* Whether a launch on `model` can't run auto mode: a full id of an older
   generation, such as claude-haiku-4-5. No model, or an alias such as
   `sonnet`, gets Claude Code's current model, which runs it. Mirrors
   lacks_auto_mode in cowork-server's cowork/factory/contract.py. */
export function claudeLacksAutoMode(model: string | null | undefined): boolean {
  const match = CLAUDE_MODEL_GENERATION.exec(model ?? '');
  return match !== null && Number(match[1]) < CLAUDE_AUTO_MODE_GENERATION;
}

/* Whether a Claude Code agent of a work item in `mode` starts in auto mode.
   The go passes --permission-mode auto for Auto on a model that runs it
   (first_start.claude_permission in cowork-server), and a settings file that
   turns auto mode off starts the agent in `default`, as Manual starts it. */
export function claudeStartsInAutoMode(mode: 'manual' | 'auto', model: string | null | undefined, reading: ClaudePermissionReading): boolean {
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
   The ask passes the user's own three scopes; the launcher passes managed
   settings too, so the agent's shown mode follows the same rule. */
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

export type ClaudeRecommendedMode = 'plan' | 'default' | 'acceptEdits';

export interface ClaudeRecommendation {
  readonly harness: 'claude_code';
  readonly start: ClaudeRecommendedMode;
  /* The mode the user's go on the agent's plan moves it to, or null for an
     agent that keeps its starting mode. An agent that started in `auto`, as
     a work item in Auto starts its Claude Code agents, goes back to `auto`.
     Any other agent that writes no code goes on in `default`. A writer goes
     on in `acceptEdits` only when it started there with "Ask in the Inbox
     for this agent" off, and in `default` from any other mode, dontAsk
     included (go_mode in cowork-server's
     cowork/factory/claude_permission_asks.py). The recommended start is
     plan, so the go leaves the agent in `default` either way. */
  readonly afterPlanGo: ClaudeRecommendedMode | null;
}

const CLAUDE_RECOMMENDATIONS = {
  start_work: { start: 'plan', afterPlanGo: 'default' },
  answer: { start: 'plan', afterPlanGo: 'default' },
  pr_review: { start: 'default', afterPlanGo: null },
  coordinator: { start: 'default', afterPlanGo: null },
  build: { start: 'plan', afterPlanGo: 'default' },
  debug: { start: 'plan', afterPlanGo: 'default' },
  review: { start: 'plan', afterPlanGo: 'default' },
  build_part: { start: 'acceptEdits', afterPlanGo: null },
} as const satisfies Record<PermissionAgent, Omit<ClaudeRecommendation, 'harness'>>;

export function claudeRecommendation(agent: PermissionAgent): ClaudeRecommendation {
  return { harness: 'claude_code', ...CLAUDE_RECOMMENDATIONS[agent] };
}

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

export type PermissionRecommendation = ClaudeRecommendation | CodexRecommendation;

export function permissionRecommendation(agent: PermissionAgent, reading: ClaudePermissionReading): ClaudeRecommendation;
export function permissionRecommendation(agent: PermissionAgent, reading: CodexPermissionReading): CodexRecommendation | null;
export function permissionRecommendation(agent: PermissionAgent, reading: PermissionReading): PermissionRecommendation | null;
export function permissionRecommendation(agent: PermissionAgent, reading: PermissionReading): PermissionRecommendation | null {
  return reading.harness === 'claude_code' ? claudeRecommendation(agent) : codexRecommendation(agent, reading);
}

/* The config.toml keys a Codex copy sets. */
export type CodexConfigKey = 'approval_policy' | 'sandbox_mode' | 'default_permissions';

/* What Copy setting puts on the clipboard, the absolute path of the file it
   sets, and how the user applies it. Each kind has its own text in the
   window, which says what to change, so a paste done as the text says keeps
   the file valid JSON and keeps the user's own rules. */
export type PermissionCopy =
  /* A Claude Code command that writes permissions.defaultMode into `file`
     itself: run it in Claude Code. */
  | { readonly kind: 'claude_command'; readonly text: string; readonly file: string }
  /* A JSON string, the mode: set "defaultMode" in the "permissions" object
     of `file` to it, in place of any value there. */
  | { readonly kind: 'claude_mode'; readonly text: string; readonly file: string }
  /* Allow rules as JSON strings, each followed by a comma: add them at the
     start of the "allow" list in that object, before the user's own rules. */
  | { readonly kind: 'claude_allow_rules'; readonly text: string; readonly file: string }
  /* A JSON list of allow rules, for a file whose "allow" list holds none:
     set "allow" in that object to it. */
  | { readonly kind: 'claude_allow_list'; readonly text: string; readonly file: string }
  /* config.toml lines for a file that sets none of their keys: paste them at
     the top, above any table. */
  | { readonly kind: 'codex_top'; readonly text: string; readonly file: string }
  /* config.toml lines for a file that already sets `keys` at the top level:
     they replace those lines. */
  | { readonly kind: 'codex_replace'; readonly text: string; readonly file: string; readonly keys: readonly CodexConfigKey[] }
  /* rules/default.rules lines: add them to the file. */
  | { readonly kind: 'codex_rules'; readonly text: string; readonly file: string };

/* The /config key that sets Claude Code's default permission mode. In
   Claude Code 2.1.336's and 2.1.337's bundles, /config's permissionMode
   setting writes {permissions: {defaultMode}} to the userSettings source
   (the user's settings.json in the config folder) through
   updateSettingsForSource, and its options are default, plan, acceptEdits,
   auto and dontAsk. */
export const CLAUDE_CONFIG_MODE_KEY = 'permissionMode';
/* The oldest Claude Code whose bundle was checked for that. An older or
   unread version gets no command copy. */
export const CLAUDE_CODE_CONFIG_MODE_VERSION = '2.1.336';

function claudeAllowRule(command: readonly string[]): string {
  return `Bash(${command.join(' ')}:*)`;
}

/* The agent's starting recommendation as the value of "defaultMode" in the
   "permissions" object of the user's settings file. */
export function claudeModeCopy(agent: PermissionAgent, reading: ClaudePermissionReading): PermissionCopy {
  return { kind: 'claude_mode', text: JSON.stringify(claudeRecommendation(agent).start), file: reading.settingsFile };
}

/* The Git commands allowed for an agent that commits, for the "allow" list
   of that "permissions" object: rules to put at the start of the user's own
   list, or the whole list where the file has no rules there. null for any
   other agent. */
export function claudeAllowCopy(agent: PermissionAgent, reading: ClaudePermissionReading): PermissionCopy | null {
  if (!writesGit(agent)) return null;
  const rules = GIT_COMMANDS.map(claudeAllowRule);
  if (reading.userAllowRules) {
    return { kind: 'claude_allow_rules', text: rules.map((rule) => `${JSON.stringify(rule)},`).join('\n'), file: reading.settingsFile };
  }
  return { kind: 'claude_allow_list', text: JSON.stringify(rules, null, 2), file: reading.settingsFile };
}

/* The one-line Claude Code command that sets only the agent's starting
   recommendation as the default mode, in the same settings.json, or null
   when the reading's Claude Code isn't known to take it. */
export function claudeConfigCommandCopy(agent: PermissionAgent, reading: ClaudePermissionReading): PermissionCopy | null {
  if (reading.claudeVersion === null || isOlderVersion(reading.claudeVersion, CLAUDE_CODE_CONFIG_MODE_VERSION)) return null;
  return { kind: 'claude_command', text: `/config ${CLAUDE_CONFIG_MODE_KEY}=${claudeRecommendation(agent).start}`, file: reading.settingsFile };
}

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

/* Every copy the ask offers for the agent, in the order it shows them: for
   Claude Code the /config command first where the version takes it, then
   the mode and the Git rules for the settings file; for Codex the
   config.toml lines, then the rules, and none on a config.toml it couldn't
   read. */
export function permissionCopies(agent: PermissionAgent, reading: PermissionReading): readonly PermissionCopy[] {
  if (reading.harness === 'claude_code') {
    return [claudeConfigCommandCopy(agent, reading), claudeModeCopy(agent, reading), claudeAllowCopy(agent, reading)].filter(present);
  }
  return [codexConfigCopy(agent, reading), codexRulesCopy(agent, reading)].filter(present);
}

/* What the line says about the user's Claude Code setting. A warning is
   never hidden: bypassPermissions and dontAsk from a file that was read come
   before unknown. */
export type ClaudeSettingKind =
  /* bypassPermissions: the warning that the agent runs without Claude Code's asks. */
  | { readonly kind: 'skips_asks' }
  /* dontAsk: the warning that Claude Code denies whatever would ask. */
  | { readonly kind: 'dont_ask' }
  /* One of the user's files reads as unknown; the classification's
     `unreadable` names which and why. */
  | { readonly kind: 'unknown' }
  /* auto: a note, not a warning. A classifier decides instead of asking. */
  | { readonly kind: 'auto' }
  /* No file sets a mode Claude Code applies, and its built-in mode is auto:
     the built-in text, with the auto note beside it. */
  | { readonly kind: 'builtin' }
  /* Any other mode, shown as set, `default` included when it comes from
     disableAutoMode, an older Claude Code's built-in mode or a refused
     bypassPermissions. */
  | { readonly kind: 'mode'; readonly mode: ClaudePermissionMode };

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

export interface ClaudePermissionClassification {
  readonly harness: 'claude_code';
  readonly setting: ClaudeSettingKind;
  /* The default Claude Code doesn't apply, which can sit beside any mode. */
  readonly notApplied: ClaudeModeNotApplied | null;
  /* The own file that reads as unknown, also beside a warning: Start stops
     until it is fixed. */
  readonly unreadable: ClaudeUnreadableSettings | null;
  /* The repository file whose own defaultMode applies over the user's file,
     so a paste into the user's file doesn't change this repository's mode;
     null when the mode comes from the user's file, the built-in default or
     a refused bypassPermissions. */
  readonly outranksUserFile: 'local' | 'project' | null;
}

export interface CodexPermissionClassification {
  readonly harness: 'codex_tab';
  readonly setting: CodexSettingKind;
  /* approval_policy = "untrusted", which Codex no longer supports: the
     notice shows beside any warning, and the ask recommends nothing. */
  readonly retiredPolicy: boolean;
}

/* The line's verdict, one shape per harness. */
export type PermissionClassification = ClaudePermissionClassification | CodexPermissionClassification;

function claudeSettingKind(reading: ClaudePermissionReading): ClaudeSettingKind {
  if (reading.defaultMode === 'bypassPermissions') return { kind: 'skips_asks' };
  if (reading.defaultMode === 'dontAsk') return { kind: 'dont_ask' };
  if (reading.unreadable !== null) return { kind: 'unknown' };
  if (reading.defaultMode === null) return { kind: 'builtin' };
  if (reading.defaultMode === 'auto') return { kind: 'auto' };
  return { kind: 'mode', mode: reading.defaultMode };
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

export function classifyPermission(reading: ClaudePermissionReading): ClaudePermissionClassification;
export function classifyPermission(reading: CodexPermissionReading): CodexPermissionClassification;
export function classifyPermission(reading: PermissionReading): PermissionClassification;
export function classifyPermission(reading: PermissionReading): PermissionClassification {
  if (reading.harness === 'codex_tab') {
    return { harness: 'codex_tab', setting: codexSettingKind(reading), retiredPolicy: retiredApprovalPolicy(reading) };
  }
  const outranks = (reading.source === 'local' || reading.source === 'project') && !reading.refusedBypassFallback ? reading.source : null;
  return {
    harness: 'claude_code',
    setting: claudeSettingKind(reading),
    notApplied: reading.notApplied,
    unreadable: reading.unreadable,
    outranksUserFile: outranks,
  };
}

const SKIPS_ASKS_KINDS: ReadonlySet<string> = new Set([
  'skips_asks', 'dont_ask', 'skips_asks_full_access', 'skips_asks_unclear', 'skips_asks_refuses',
] satisfies (ClaudeSettingKind | CodexSettingKind)['kind'][]);

/* Whether the Inbox gets no permission asks from an agent under this setting:
   the line's warnings. */
export function readingSkipsAsks(reading: PermissionReading): boolean {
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
