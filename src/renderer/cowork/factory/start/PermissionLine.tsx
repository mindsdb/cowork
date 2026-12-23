import { useEffect, useState, type ReactNode } from 'react';
import { Info, TriangleAlert } from 'lucide-react';
import type { TFunction } from 'i18next';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { isOneOf, NO_CODE_FLOW_AGENTS, type FactoryStartPick, type FlowAgent, type StartHarness, type WorkItemMode } from '../../../../shared/factory-contract';
import {
  claudeStartsInAutoMode, codexLaunchAsks, codexManagedSandbox, codexRecommendation, retiredApprovalPolicy, settingsStopStart,
  type ClaudeOwnScope, type ClaudePermissionReading, type ClaudeSettingsProblem, type CodexManagedSandbox, type CodexPermissionReading, type CodexSetting,
  type PermissionHarness, type PermissionReading,
} from '../../../../shared/factory-permission';
import type { AntonApprovalGap, AskAgentFolder, AskPermission, FactoryAsk } from '../asks/types';
import { usePanelLook } from '../workspace/panelVisible';
import '../launch/launch-checks.css';
import './permission-line.css';

/* Whose permission setting the line reads. A "Codex · MindsHub" agent runs
   read only on a Read only Code Project, whose mode the sidecar reads and
   sends on the ask. */
export type PermissionTarget =
  | { readonly harness: 'claude_code'; readonly launchMode: 'own_login' | 'mindshub'; readonly projectId?: string | null }
  | { readonly harness: 'codex_tab' }
  | { readonly harness: 'codex_engine'; readonly permission: AskPermission | null };

/* The permission setting a next-agent Start on `harness` reads for `ask`'s
   agent, or null for Anton, whose writes Anton's own approval holds. */
export function permissionTarget(ask: Pick<FactoryAsk, 'permission'>, harness: StartHarness | 'anton',
  launchMode: FactoryStartPick['launch_mode'], projectId: string | null): PermissionTarget | null {
  if (harness === 'anton') return null;
  if (harness === 'codex_engine') return { harness: 'codex_engine', permission: ask.permission ?? null };
  if (harness === 'codex_tab') return { harness: 'codex_tab' };
  return { harness: 'claude_code', launchMode: launchMode ?? 'own_login', projectId };
}

/* Whether Auto can't start a "Claude · MindsHub" pick of `ask` until Cowork
   confirms the project's settings allow Inbox asks, so the card says so. */
export function needsAutoClick(pick: Pick<FactoryStartPick, 'launch_mode'>, ask: Pick<FactoryAsk, 'claude_mindshub_skips_asks'> | undefined): boolean {
  return pick.launch_mode === 'mindshub' && ask !== undefined && ask.claude_mindshub_skips_asks !== false;
}

/* The pick a next-agent Start sends: the menus' pick, and on the Codex
   engine the Code Project's mode the ask carries, so the go refuses when
   the Project changed to or from Read only since. It carries no ask_first,
   since the work item's Mode sets the agent's permission at the go. */
export function permissionPick(pick: FactoryStartPick, permission: AskPermission | null | undefined): FactoryStartPick {
  return {
    ...pick,
    ...(pick.harness === 'codex_engine' && permission && { engine_permission_mode: permission.engine_mode }),
  };
}

/* What the line reads: the user's files for a harness that reads them, or
   the Code Project's mode for the Codex engine. */
export type PermissionView =
  | { readonly kind: 'reading'; readonly reading: PermissionReading }
  | { readonly kind: 'engine'; readonly permission: AskPermission | null };

/* The window shows a file as the user names it: under $CLAUDE_CONFIG_DIR or
   $CODEX_HOME when the login shell sets that, else under the home folder. */
function shownClaudeFile(reading: ClaudePermissionReading): string {
  return reading.configDirFromEnv ? '$CLAUDE_CONFIG_DIR/settings.json' : '~/.claude/settings.json';
}

function shownCodexFile(reading: CodexPermissionReading): string {
  return reading.codexHomeFromEnv ? '$CODEX_HOME/config.toml' : '~/.codex/config.toml';
}

/* One of the user's own Claude Code settings files, as the line names it:
   a folder's files by their path inside the folder. */
function shownSettingsFile(scope: ClaudeOwnScope, reading: ClaudePermissionReading): string {
  if (scope === 'local') return '.claude/settings.local.json';
  return scope === 'project' ? '.claude/settings.json' : shownClaudeFile(reading);
}

/* Text with each `{{name}}` value in `code` shown as inline code. The values
   go through t() as numbered markers and come back as elements, so a
   translation can move them, a value never reads as markup, and the dev
   pseudo-locale, which accents every letter, leaves the markers intact. */
function withCode(t: TFunction, key: string, values: Record<string, string>, code: Record<string, string>): ReactNode {
  const names = Object.keys(code);
  const marked = Object.fromEntries(names.map((name, index) => [name, `\u0001${index}\u0001`]));
  const parts = t(key, { ...values, ...marked }).split('\u0001');
  return parts.map((part, index) => {
    const name = index % 2 === 1 && /^\d+$/.test(part) ? names[Number(part)] : undefined;
    return name === undefined ? part : <code key={index}>{code[name]}</code>;
  });
}

/* A row of the line, keyed for the list. `stopsStart`: the row names a
   settings file that keeps Start off, so it draws as a warning. */
interface LineRow {
  readonly key: string;
  readonly text: ReactNode;
  readonly stopsStart?: boolean;
}

/* What the line shows for one harness, top to bottom. */
interface PermissionLines {
  /* How the agent starts, or null where the card can't say. */
  readonly line: ReactNode;
  /* The line names a settings file that keeps the agent from starting. */
  readonly lineStopsStart: boolean;
  /* Under the line: a settings file that stops Start, what an
     administrator's file changes, a setting Cowork can't read the meaning
     of. */
  readonly rows: readonly LineRow[];
}

/* The row for a settings file that reads as unknown, by why: Claude Code
   skips a file that isn't JSON or that its schema rejects, and Cowork can't
   tell what an unreadable file holds. */
const CLAUDE_UNKNOWN_ROWS = {
  not_json: 'permission.claudeUnknown.not_json',
  bad_shape: 'permission.claudeUnknown.bad_shape',
  unreadable: 'permission.claudeUnknown.unreadable',
} as const satisfies Record<ClaudeSettingsProblem, string>;

/* A Claude Code agent's line: the permission mode its work item's Mode
   starts it in. The go passes --permission-mode, which outranks the user's
   own settings files (first_start.claude_permission in cowork-server):
   Manual starts it in `default` with its asks in the Inbox, and Auto in auto
   mode, unless its model runs none or a settings file turns auto mode off,
   when it starts as Manual starts it. `startsInAuto` is null while the card
   doesn't know the work item's Mode, so the line names no mode. A settings
   file that reads as unknown still keeps Start off, since the launcher
   reads each one. */
function claudeLines(t: TFunction, reading: ClaudePermissionReading, agent: string, startsInAuto: boolean | null): PermissionLines {
  const { unreadable } = reading;
  return {
    line: startsInAuto === null ? null : t(startsInAuto ? 'permission.autoModeClaude' : 'permission.askInInboxClaude', { agent }),
    lineStopsStart: false,
    rows: unreadable ? [{ key: 'unreadable', stopsStart: true,
      text: withCode(t, CLAUDE_UNKNOWN_ROWS[unreadable.problem], {}, { file: shownSettingsFile(unreadable.scope, reading) }) }] : [],
  };
}

/* The retired policy's note, by the file it comes from: the user can remove
   it from their own file, outrank the system file's from their own, and
   leave the managed file's to an administrator. */
const UNTRUSTED_NOTES = {
  user: 'permission.untrusted',
  system: 'permission.untrustedSystem',
  managed: 'permission.untrustedManaged',
} as const;

/* The managed file's note on a setting Cowork moves the agent to, by when
   the setting applies and what the file does to it: at the start, the
   sandbox the launch passes; after the go on the plan, the one the approval
   moves the agent to. */
const MANAGED_SANDBOX_NOTES = {
  start: { profile: 'permission.codexManagedProfile', read_only: 'permission.codexManagedSandbox' },
  afterPlanGo: { profile: 'permission.codexManagedProfileAfterGo', read_only: 'permission.codexManagedSandboxAfterGo' },
} as const satisfies Record<'start' | 'afterPlanGo', Record<CodexManagedSandbox['kind'], string>>;

/* The flag that passes a setting's sandbox, without its approval policy. */
function codexSandboxFlag(setting: CodexSetting): string {
  return setting.kind === 'profile' ? `-c default_permissions="${setting.defaultPermissions}"` : `--sandbox ${setting.sandboxMode}`;
}

/* The note on what Codex runs in place of `setting` under the managed file
   (`file`), which keeps its own profile or holds the sandbox to read-only.
   The profile note after the go also names the flag the file outranks. */
function managedSandboxRow(t: TFunction, when: 'start' | 'afterPlanGo', sandbox: CodexManagedSandbox, setting: CodexSetting,
  agent: string, file: string): LineRow {
  const code = sandbox.kind === 'profile'
    ? { file, setting: `default_permissions = "${sandbox.profile}"`, ...(when === 'afterPlanGo' ? { after: codexSandboxFlag(setting) } : {}) }
    : { file, setting: `sandbox_mode = "${sandbox.sandboxMode}"` };
  return { key: `managed:${when}`, text: withCode(t, MANAGED_SANDBOX_NOTES[when][sandbox.kind], { agent }, code) };
}

/* The line when Cowork can't tell what Codex applies, by why. */
function codexUnknownLine(t: TFunction, reading: CodexPermissionReading, file: string): ReactNode {
  return reading.unknown === 'legacy_profile'
    ? withCode(t, 'permission.codexLegacyProfile', {}, { setting: 'profile', file })
    : withCode(t, 'permission.codexUnknown', {}, { file });
}

/* How a Codex agent starts in each Mode, by harness: the one place that maps
   a Mode to its words. The go sets ask-first in both Modes, whatever the
   user's own config.toml or the Code Project sets (codex_asks_first() in
   cowork-server's cowork/factory/go_records.py). A Codex tab asks from its
   start. An engine writer starts in Code's plan task mode, where it runs
   read only and Codex refuses what leaves the sandbox with no ask, and it
   asks once its plan is approved (codex_task_mode() in
   cowork/factory/engine_launch.py, and prepare_launch() in
   cowork/coding/engines/codex_config.py). */
const CODEX_MODE_LINES = {
  codex_tab: { manual: 'permission.codexAsks', auto: 'permission.codexAuto' },
  codex_engine: { manual: 'permission.engineAsks', auto: 'permission.engineAuto' },
} as const satisfies Record<'codex_tab' | 'codex_engine', Record<WorkItemMode, string>>;

/* The Mode's line, or null while the card doesn't know the Mode. */
function codexModeLine(t: TFunction, harness: keyof typeof CODEX_MODE_LINES, mode: WorkItemMode | undefined, agent: string): ReactNode {
  return mode === undefined ? null : t(CODEX_MODE_LINES[harness][mode], { agent });
}

/* A Codex tab's line: how its work item's Mode starts it. The launch's
   flags outrank the user's own config.toml, so the line names no setting of
   the user's. An administrator's managed file outranks the launch, so its
   approval_policy can keep the Mode's line from being true
   (codexLaunchAsks()), and a row names each setting it holds. */
function codexLines(t: TFunction, reading: CodexPermissionReading, flowAgent: FlowAgent, agent: string, mode: WorkItemMode | undefined): PermissionLines {
  const userFile = shownCodexFile(reading);
  /* The unknown line and the retired policy's note name the file they come from. */
  const file = reading.adminFile?.path ?? userFile;
  /* Codex won't start on a file Cowork can't tell the keys of, nor on the
     retired policy, and the launch refuses either before the go (readCodexLaunchConfig() and
     codexConfigChecks() in src/main/factory/codex-config.ts). */
  if (reading.unknown !== null) return { line: codexUnknownLine(t, reading, file), lineStopsStart: true, rows: [] };
  if (retiredApprovalPolicy(reading)) {
    const notice = withCode(t, UNTRUSTED_NOTES[reading.adminFile?.layer ?? 'user'], {}, {
      setting: 'approval_policy = "untrusted"', file, userFile, key: 'approval_policy',
    });
    return { line: notice, lineStopsStart: true, rows: [] };
  }
  const asks = codexLaunchAsks(reading);
  let line: ReactNode = null;
  if (asks === 'never') line = withCode(t, 'permission.codexManagedNever', { agent }, { setting: 'approval_policy = "never"' });
  else if (asks === 'on_request') line = codexModeLine(t, 'codex_tab', mode, agent);
  const rows: LineRow[] = [];
  let unclear = asks === 'unclear';
  const { managed } = reading;
  if (managed !== null) {
    const approval = managed.keys.includes('approval_policy');
    rows.push({ key: 'managed', text: withCode(t, approval ? 'permission.codexManagedApproval' : 'permission.codexManaged', {}, {
      file: managed.path, userFile, keys: managed.keys.join(', '), ...(approval ? { setting: 'approval_policy' } : {}),
    }) });
    const recommendation = codexRecommendation(flowAgent, reading);
    for (const when of ['start', 'afterPlanGo'] as const) {
      const setting = recommendation?.[when];
      const sandbox = setting && codexManagedSandbox(setting, reading);
      if (!sandbox) continue;
      rows.push(managedSandboxRow(t, when, sandbox, setting, agent, managed.path));
      /* A name with no leading colon is a custom profile, whose table Cowork doesn't read. */
      if (sandbox.kind === 'profile' && !sandbox.profile.startsWith(':')) unclear = true;
    }
  }
  if (unclear) rows.push({ key: 'unclear', text: t('permission.codexUnclear') });
  return { line, lineStopsStart: false, rows };
}

/* The Codex engine's line: how its work item's Mode starts it. An agent that
   writes no code, and any agent on a Read only Code Project, runs read only
   in either Mode, and Cowork then refuses its requests with no ask
   (cowork/coding/approvals.py in cowork-server). An ask with no permission
   field, from a Project whose mode the sidecar couldn't read, shows the
   Mode's line. */
function engineLines(t: TFunction, permission: AskPermission | null, flowAgent: FlowAgent, agent: string, mode: WorkItemMode | undefined): PermissionLines {
  let line = codexModeLine(t, 'codex_engine', mode, agent);
  if (isOneOf(NO_CODE_FLOW_AGENTS, flowAgent)) line = t('permission.engineReadOnlyAgent', { agent });
  else if (permission?.engine_mode === 'read_only') line = t('permission.engineReadOnlyProject', { agent });
  return { line, lineStopsStart: false, rows: [] };
}

/* One row of the "Before <agent> starts" list, as D-NextMore draws it: an
   info or warning icon, the text, and an action at the row's right end. It
   goes in a `factory-launch-checks` list, such as the agent's skill lines'.
   The work item page's account line draws its warning rows with it too. */
export function CheckRow({ level, icon, children, action }: { level?: 'warning'; icon: 'info' | 'warning'; children: ReactNode; action?: ReactNode }) {
  const Icon = icon === 'warning' ? TriangleAlert : Info;
  return <li className="factory-launch-checks__check factory-permission__row" data-level={level}>
    <Icon className="factory-permission__icon" aria-hidden="true" size={14} />
    <span className="factory-permission__text">{children}</span>
    {action}
  </li>;
}

/* The words for each gap in Anton's write approval (antonApprovalGap). */
const ANTON_APPROVAL_LINES = {
  off: 'permission.antonApprovalOff',
  unchecked: 'permission.antonApprovalUnchecked',
  unread: 'permission.antonApprovalUnread',
} as const satisfies Record<AntonApprovalGap, string>;

/* Why Auto won't start an Anton agent: one warning row of the "Before
   <agent> starts" list. Anton's write approval is the server's own setting,
   so the row offers no pick. */
export function AntonWriteApprovalLine({ gap }: { gap: AntonApprovalGap }) {
  const { t } = useTranslation('factory');
  return <ul className="factory-launch-checks" data-factory-permission="">
    <CheckRow level="warning" icon="warning">
      {withCode(t, ANTON_APPROVAL_LINES[gap], {}, { approval: 'ANTON_WRITE_APPROVAL', unchecked: 'ANTON_WRITE_APPROVAL_UNCHECKED', all: 'all' })}
    </CheckRow>
  </ul>;
}

/* A row that names a settings file keeping Start off draws as a warning; any
   other row of the line only informs. */
function stopRow(stopsStart: boolean): { level?: 'warning'; icon: 'info' | 'warning' } {
  return stopsStart ? { level: 'warning', icon: 'warning' } : { icon: 'info' };
}

/* The line under "Before <agent> starts": how the work item's Mode starts
   the agent, with a row for each file of the user's or an administrator's
   that changes it or stops the start. The files are read at each look and
   never stored, and Cowork writes none of them. The Mode decides, so the
   line offers no pick. */
export function PermissionLine({ view, flowAgent, agent, workItemMode, model }: {
  view: PermissionView;
  flowAgent: FlowAgent;
  agent: string;
  /* The work item's Mode, or undefined while the card doesn't know it. */
  workItemMode: WorkItemMode | undefined;
  /* The model the card's pick starts the agent on. */
  model: string | null | undefined;
}) {
  const { t } = useTranslation('factory');
  let lines: PermissionLines;
  if (view.kind === 'engine') lines = engineLines(t, view.permission, flowAgent, agent, workItemMode);
  else if (view.reading.harness === 'claude_code') {
    lines = claudeLines(t, view.reading, agent, workItemMode === undefined ? null : claudeStartsInAutoMode(workItemMode, model, view.reading));
  } else lines = codexLines(t, view.reading, flowAgent, agent, workItemMode);
  /* A row that keeps Start off leads, above the line it makes unsure
     (D-NextMore-SettingsUnknown-eng5324); the other rows explain the line, under it. */
  const sourceRow = (row: LineRow) => <CheckRow key={row.key} {...stopRow(row.stopsStart === true)}>{row.text}</CheckRow>;
  return <ul className="factory-launch-checks" data-factory-permission="">
    {lines.rows.filter(row => row.stopsStart === true).map(sourceRow)}
    {lines.line && <CheckRow {...stopRow(lines.lineStopsStart)}>{lines.line}</CheckRow>}
    {lines.rows.filter(row => row.stopsStart !== true).map(sourceRow)}
  </ul>;
}

/* The user's own setting for the target's harness, read when the ask shows,
   and again on the next look after the user may have changed it: when the
   window gets focus, after an edit in another app; when the card's panel
   shows again, after a switch of workspace tab or of workspace mode, such as
   a visit to Code mode's Terminal; and when the user comes back to the
   workspace's panels from Factory's Terminal. Claude
   Code's comes from the folder the sidecar names on the ask (`folder`), at
   the ref its worktree will be made at, or as the folder is now where the
   sidecar names no ref; where the sidecar names no folder, only the user's
   own file reads, and the view says the folder's settings are unknown. The
   view is null while it loads and where the shell can't read it.

   `refusal` names the config_unreadable refusal the card shows, or null.
   Each new one reads the setting again, and `settingsFixed` says whether
   the window saw the refusal's cause and the card sees it gone: a reading
   asked for after the refusal, on any copy of the card, named a settings
   file Start can't use, and this card's latest reading, asked for after the
   refusal too, names none. A refusal whose cause no reading named, such as
   a worktree .mcp.json that isn't JSON, stays. */
export interface PermissionLook {
  readonly view: PermissionView | null;
  readonly settingsFixed: boolean;
}

/* The config_unreadable refusals, by key, whose cause a reading in this
   window named: a reading asked for after the refusal named a settings file
   that keeps Start off. Window-wide, so the Inbox's copy of a card, and a
   card that mounts after the fix, drop the refusal once they read clean. It
   holds refusal keys alone, never a reading. */
const settingsCauses = new Set<string>();

/* Forgets every refusal's cause, so each test starts with none seen. */
export function forgetSettingsCauses(): void {
  settingsCauses.clear();
}

export function usePermissionView(target: PermissionTarget | null, folder: AskAgentFolder | null | undefined,
  refusal: string | null = null): PermissionLook {
  const harness: PermissionHarness | null = target && target.harness !== 'codex_engine' ? target.harness : null;
  const hosted = target?.harness === 'claude_code' && target.launchMode === 'mindshub';
  const projectId = hosted ? target.projectId : null;
  const workingFolder = harness === 'claude_code' ? folder?.path ?? null : null;
  const baseRef = harness === 'claude_code' ? folder?.base_ref ?? null : null;
  const { visible, returns } = usePanelLook();
  /* `refusal`: the refusal the card showed when the read was asked for. */
  const [read, setRead] = useState<{ key: string; reading: PermissionReading | null; refusal: string | null } | null>(null);
  const [revision, setRevision] = useState(0);
  /* A re-read keeps the line it replaces until it answers. */
  const key = JSON.stringify([harness, workingFolder, baseRef, hosted, projectId]);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  /* A new refusal reads again. A late answer to a read asked for before it
     carries the refusal it was asked under, so it counts for no other. */
  useEffect(() => {
    if (!harness || !visible || (hosted && !projectId)) return;
    let active = true;
    const answer = (reading: PermissionReading | null) => {
      if (!active) return;
      if (refusal !== null && reading && settingsStopStart(reading)) settingsCauses.add(refusal);
      setRead({ key, reading, refusal });
    };
    factoryLaunch.readPermission({ harness, workingFolder, baseRef, ...(hosted && projectId && { launchMode: 'mindshub', projectId }) }).then(answer, () => answer(null));
    return () => { active = false; };
  }, [harness, workingFolder, baseRef, hosted, projectId, key, revision, visible, returns, refusal]);
  if (!target) return { view: null, settingsFixed: false };
  if (target.harness === 'codex_engine') return { view: { kind: 'engine', permission: target.permission }, settingsFixed: false };
  const current = read?.key === key ? read : null;
  const reading = current?.reading ?? null;
  const settingsFixed = refusal !== null && current?.refusal === refusal && settingsCauses.has(refusal)
    && reading !== null && !settingsStopStart(reading);
  return { view: reading && { kind: 'reading', reading }, settingsFixed };
}
