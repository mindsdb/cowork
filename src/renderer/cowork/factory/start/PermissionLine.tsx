import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { Info, TriangleAlert } from 'lucide-react';
import type { TFunction } from 'i18next';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { NO_CODE_FLOW_AGENTS, type FactoryStartPick, type FlowAgent, type StartHarness } from '../../../../shared/factory-contract';
import {
  classifyPermission, codexManagedSandbox, permissionCopies, permissionRecommendation, readingSkipsAsks, settingsStopStart,
  type ClaudeOwnScope, type ClaudePermissionReading, type ClaudeRecommendation, type ClaudeSettingsProblem, type CodexManagedSandbox,
  type CodexPermissionReading, type CodexRecommendation, type CodexSetting, type PermissionCopy, type PermissionHarness, type PermissionReading,
  type PermissionRecommendation,
} from '../../../../shared/factory-permission';
import { PERMISSION_LABELS } from '../../code/permissions';
import { copyText } from '../../lib/clipboard';
import type { AntonApprovalGap, AskAgentFolder, AskPermission, FactoryAsk } from '../asks/types';
import { usePanelLook } from '../workspace/panelVisible';
import { saveRememberedAskFirst, useRememberedAskFirst } from './rememberedAskFirst';
import '../launch/launch-checks.css';
import './permission-line.css';

/* Whose permission setting the line reads. A "Claude · MindsHub" agent shows
   its line with no Copy setting, since a paste into the user's own files
   never reaches its config folder. A "Codex · MindsHub" agent runs in the
   Code Project's mode, which the sidecar reads and sends on the ask. */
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

/* The pick a next-agent Start sends: the menus' pick with "Ask in the Inbox
   for this agent" as `askFirst` says, and on the Codex engine the Code
   Project's mode the ask carries, so the go refuses when that mode changed
   since. */
export function permissionPick(pick: FactoryStartPick, askFirst: boolean, permission: AskPermission | null | undefined): FactoryStartPick {
  return {
    ...pick,
    ...(askFirst && { ask_first: true }),
    ...(pick.harness === 'codex_engine' && permission && { engine_permission_mode: permission.engine_mode }),
  };
}

/* "Ask in the Inbox for this agent" on the harness a card shows: the user's
   own click on that harness, else the remembered choice for Claude Code
   (rememberedAskFirst.ts), on until the user turns it off, and off for a
   Codex tab or the engine, whose line offers it only beside a warning.
   A card takes the remembered choice once, when it first reads, and then
   changes only on its own click, so a click on another card never moves a
   pick this card's go already holds. A click on Claude Code's pick also
   saves it for every new Claude Code agent. `forgetAskFirst` drops the
   click, as a switch of harness or launch mode does, so each shows its own
   default again. */
export function useAskFirst(harness: StartHarness): {
  askFirst: boolean;
  keepAskFirst: (on: boolean) => void;
  forgetAskFirst: () => void;
} {
  const remembered = useRememberedAskFirst().on;
  const [opening, setOpening] = useState<boolean | null>(remembered);
  if (opening === null && remembered !== null) setOpening(remembered);
  const [click, setClick] = useState<{ readonly harness: StartHarness; readonly on: boolean } | null>(null);
  const keepAskFirst = useCallback((on: boolean) => {
    setClick({ harness, on });
    if (harness === 'claude_code') void saveRememberedAskFirst(on);
  }, [harness]);
  const forgetAskFirst = useCallback(() => setClick(null), []);
  return {
    askFirst: click?.harness === harness ? click.on : harness === 'claude_code' && (opening ?? true),
    keepAskFirst,
    forgetAskFirst,
  };
}

/* The line's state: what the user's setting means for this agent, the
   warning when the Inbox will get no asks from it, and the copies.
   `folderUnknown`: the sidecar named no folder for a Claude Code agent, so
   the reading holds the user's own file alone and the line says the
   folder's settings are unknown. */
export type PermissionView =
  | { readonly kind: 'reading'; readonly reading: PermissionReading; readonly copies: boolean; readonly folderUnknown: boolean }
  | { readonly kind: 'engine'; readonly permission: AskPermission | null };

/* The window shows a file as the user names it: under $CLAUDE_CONFIG_DIR or
   $CODEX_HOME when the login shell sets that, else under the home folder. */
export function shownClaudeFile(reading: ClaudePermissionReading): string {
  return reading.configDirFromEnv ? '$CLAUDE_CONFIG_DIR/settings.json' : '~/.claude/settings.json';
}

export function shownCodexFile(reading: CodexPermissionReading, name: 'config.toml' | 'rules/default.rules'): string {
  return (reading.codexHomeFromEnv ? '$CODEX_HOME/' : '~/.codex/') + name;
}

/* One of the user's own Claude Code settings files, as the line names it:
   a folder's files by their path inside the folder. */
function shownSettingsFile(scope: ClaudeOwnScope, reading: ClaudePermissionReading): string {
  if (scope === 'local') return '.claude/settings.local.json';
  return scope === 'project' ? '.claude/settings.json' : shownClaudeFile(reading);
}

/* Whether the line warns that the Inbox gets no asks from the agent, which
   offers "Ask in the Inbox for this agent". */
export function permissionWarns(view: PermissionView): boolean {
  if (view.kind === 'engine') return view.permission?.skips_asks === true;
  return readingSkipsAsks(view.reading);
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

function codexSettingText(setting: CodexSetting): string {
  return setting.kind === 'profile'
    ? `-c default_permissions="${setting.defaultPermissions}" --ask-for-approval ${setting.approvalPolicy}`
    : `--sandbox ${setting.sandboxMode} --ask-for-approval ${setting.approvalPolicy}`;
}

function codexKeysText(reading: CodexPermissionReading): string | null {
  const keys = [
    reading.approvalPolicy && (reading.approvalPolicy === 'granular' ? 'approval_policy = { granular }' : `approval_policy = "${reading.approvalPolicy}"`),
    reading.sandboxMode && `sandbox_mode = "${reading.sandboxMode}"`,
    reading.defaultPermissions && `default_permissions = "${reading.defaultPermissions}"`,
  ].filter(Boolean);
  return keys.length ? keys.join(', ') : null;
}

/* The recommendation shows only where the user's own setting differs from
   it, so an ask whose setting already matches stays one line. */
function claudeMatches(reading: ClaudePermissionReading, recommendation: ClaudeRecommendation): boolean {
  return reading.defaultMode === recommendation.start;
}

function codexMatches(reading: CodexPermissionReading, { start }: CodexRecommendation): boolean {
  return reading.approvalPolicy === start.approvalPolicy && (start.kind === 'profile'
    ? reading.defaultPermissions === start.defaultPermissions
    : reading.sandboxMode === start.sandboxMode && reading.defaultPermissions === null);
}

function recommendationText(recommendation: PermissionRecommendation): { start: string; after: string | null } {
  if (recommendation.harness === 'claude_code') return { start: recommendation.start, after: recommendation.afterPlanGo };
  return { start: codexSettingText(recommendation.start), after: recommendation.afterPlanGo && codexSettingText(recommendation.afterPlanGo) };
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
  readonly line: ReactNode;
  /* The line names a settings file that keeps Start off. */
  readonly lineStopsStart: boolean;
  /* Where the setting comes from, under the line. */
  readonly sources: readonly LineRow[];
  readonly recommendation: PermissionRecommendation | null;
  /* Beside the copies, once they show. */
  readonly copyNote: ReactNode | null;
  /* After the copies: the auto note, a retired Codex policy, a setting
     Cowork can't read the meaning of. */
  readonly notes: readonly LineRow[];
  /* The warning that the Inbox gets no asks from the agent. */
  readonly warning: ReactNode | null;
  /* A second warning sentence, in its own row. */
  readonly warningDetail: ReactNode | null;
}

const CLAUDE_UNKNOWN_LINES = {
  not_json: 'permission.claudeUnknownNotJson',
  bad_shape: 'permission.claudeUnknownBadShape',
  unreadable: 'permission.claudeUnknownUnreadable',
} as const satisfies Record<ClaudeSettingsProblem, string>;

function claudeLines(t: TFunction, reading: ClaudePermissionReading, flowAgent: FlowAgent, agent: string, folderUnknown: boolean): PermissionLines {
  const { setting, notApplied, unreadable, outranksUserFile } = classifyPermission(reading);
  const recommendation = permissionRecommendation(flowAgent, reading);
  const mode = reading.defaultMode ?? '';
  const untilGo = reading.defaultMode === 'plan' && recommendation.afterPlanGo !== null;
  /* A mode no file sets: the built-in default of an older Claude Code or
     under disableAutoMode, or the default a refused bypassPermissions leaves. */
  const fallback = reading.source === 'builtin' || reading.refusedBypassFallback;
  let line: ReactNode;
  const lineStopsStart = setting.kind === 'unknown' && unreadable !== null;
  if (setting.kind === 'unknown' && unreadable) {
    line = withCode(t, CLAUDE_UNKNOWN_LINES[unreadable.problem], {}, { file: shownSettingsFile(unreadable.scope, reading) });
  } else if (setting.kind === 'builtin') {
    line = t('permission.claudeBuiltin');
  } else {
    line = withCode(t, fallback ? 'permission.claudeFallbackMode' : untilGo ? 'permission.claudeLineUntilGo' : 'permission.claudeLine', {}, { mode });
  }
  const sources: LineRow[] = [];
  if (notApplied) {
    sources.push({ key: 'notApplied', text: withCode(t, 'permission.notApplied', {}, {
      file: shownSettingsFile(notApplied.scope, reading), mode: notApplied.mode,
    }) });
  }
  /* Beside a warning, the file that reads as unknown still stops Start. */
  if (unreadable && setting.kind !== 'unknown') {
    sources.push({ key: 'unreadable', stopsStart: true,
      text: withCode(t, 'permission.claudeUnreadableRow', {}, { file: shownSettingsFile(unreadable.scope, reading) }) });
  }
  if (folderUnknown) sources.push({ key: 'folderUnknown', text: t('permission.claudeFolderUnknown', { agent }) });
  /* Git couldn't read the shared file at the base ref; the launcher reads
     the worktree's own copy, so this stops nothing. */
  if (reading.sharedSettingsUnread) {
    sources.push({ key: 'sharedUnread', text: withCode(t, 'permission.claudeSharedUnread', { agent }, { file: shownSettingsFile('project', reading) }) });
  }
  return {
    line,
    lineStopsStart,
    sources,
    recommendation: setting.kind === 'unknown' || claudeMatches(reading, recommendation) ? null : recommendation,
    /* A paste into the user's file leaves a folder's own mode in force. */
    copyNote: outranksUserFile && withCode(t, 'permission.outranksUserFile', {}, {
      file: shownSettingsFile(outranksUserFile, reading), mode, userFile: shownClaudeFile(reading),
    }),
    notes: setting.kind === 'auto' || setting.kind === 'builtin' ? [{ key: 'auto', text: t('permission.autoNote') }] : [],
    warning: setting.kind === 'skips_asks' ? withCode(t, 'permission.claudeSkipsAsks', {}, { push: 'git push' })
      : setting.kind === 'dont_ask' ? t('permission.dontAsk', { agent }) : null,
    warningDetail: null,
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

/* The managed file's note on a setting Cowork recommends, by when the
   setting applies and what the file does to it: at the start, the sandbox
   "Ask in the Inbox for this agent" passes; after the go on the plan, the
   one the recommendation names for then. */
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

function codexLines(t: TFunction, reading: CodexPermissionReading, flowAgent: FlowAgent, agent: string): PermissionLines {
  const { setting, retiredPolicy } = classifyPermission(reading);
  const keys = codexKeysText(reading);
  const recommendation = permissionRecommendation(flowAgent, reading);
  /* The recommendation shows where the user's own setting differs from it. */
  const shown = recommendation === null || codexMatches(reading, recommendation) ? null : recommendation;
  /* What the managed file does to the sandbox Ask in the Inbox passes, and
     to the setting the shown recommendation names for after the go on the
     plan. Where it keeps the latter from applying, the recommendation names
     no step after the go, and a note names what Codex runs instead. */
  const startManaged = recommendation && codexManagedSandbox(recommendation.start, reading);
  const afterManaged = shown?.afterPlanGo ? codexManagedSandbox(shown.afterPlanGo, reading) : null;
  const userFile = shownCodexFile(reading, 'config.toml');
  /* The unknown line and the retired policy's note name the file they come from. */
  const file = reading.adminFile?.path ?? userFile;
  const commands = { push: 'git push', gh: 'gh' };
  const notes: LineRow[] = [];
  const { managed } = reading;
  if (managed !== null) {
    const approval = managed.keys.includes('approval_policy');
    notes.push({ key: 'managed', text: withCode(t, approval ? 'permission.codexManagedApproval' : 'permission.codexManaged', {}, {
      file: managed.path, userFile, keys: managed.keys.join(', '), ...(approval ? { setting: 'approval_policy' } : {}),
    }) });
    if (recommendation && startManaged) notes.push(managedSandboxRow(t, 'start', startManaged, recommendation.start, agent, managed.path));
    if (shown?.afterPlanGo && afterManaged) notes.push(managedSandboxRow(t, 'afterPlanGo', afterManaged, shown.afterPlanGo, agent, managed.path));
  }
  if (retiredPolicy) {
    notes.push({ key: 'untrusted', text: withCode(t, UNTRUSTED_NOTES[reading.adminFile?.layer ?? 'user'], {}, {
      setting: 'approval_policy = "untrusted"', file, userFile, key: 'approval_policy',
    }) });
  }
  if (setting.kind === 'unclear' || setting.kind === 'skips_asks_unclear') notes.push({ key: 'unclear', text: t('permission.codexUnclear') });
  let warning: ReactNode | null = null;
  if (setting.kind === 'skips_asks_full_access') warning = withCode(t, 'permission.codexFullAccess', {}, commands);
  else if (setting.kind === 'skips_asks_refuses') warning = withCode(t, 'permission.codexSkipsAsksRefuses', {}, commands);
  else if (setting.kind === 'skips_asks_unclear') warning = t('permission.codexSkipsAsksUnclear');
  else if (setting.kind === 'skips_asks') warning = withCode(t, 'permission.codexSkipsAsks', {}, { push: 'git push' });
  return {
    line: setting.kind === 'unknown' ? codexUnknownLine(t, reading, file)
      : keys === null ? t('permission.codexDefaults') : withCode(t, 'permission.codexLine', {}, { setting: keys }),
    /* Codex won't start on a file Cowork can't tell the keys of, and the
       launch refuses it before the go (readCodexLaunchConfig() and
       codexConfigChecks() in src/main/factory/codex-config.ts). */
    lineStopsStart: setting.kind === 'unknown',
    sources: [],
    recommendation: shown && afterManaged ? { ...shown, afterPlanGo: null } : shown,
    copyNote: null,
    notes,
    warning,
    warningDetail: null,
  };
}

/* With no setting on the ask, from a Project whose mode the sidecar couldn't
   read, the start sends no mode and an agent that writes code runs on Ask
   for approval. */
function engineLines(t: TFunction, shown: AskPermission | null, flowAgent: FlowAgent, agent: string): PermissionLines {
  const writesCode = !(NO_CODE_FLOW_AGENTS as readonly FlowAgent[]).includes(flowAgent);
  const permission = shown ?? { engine_mode: writesCode ? 'supervised' : 'read_only', skips_asks: false };
  const line = !writesCode ? t('permission.engineReadOnly', { agent, mode: PERMISSION_LABELS.read_only })
    : t('permission.engineLine', { readOnly: PERMISSION_LABELS.read_only, mode: PERMISSION_LABELS[permission.engine_mode] });
  return {
    line, lineStopsStart: false, sources: [], recommendation: null, copyNote: null, notes: [],
    warning: permission.skips_asks ? withCode(t, 'permission.engineSkipsAsks', {}, { gh: 'gh', push: 'git push' }) : null,
    warningDetail: permission.skips_asks && permission.engine_mode === 'workspace' ? t('permission.engineReviewer') : null,
  };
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
   <agent> starts" list, as the Codex · MindsHub line warns that the Inbox
   gets no asks from its agent. Anton's write approval is the server's own
   setting, so the row offers no pick and no copy. */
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

/* The file a copy's text names. */
function shownCopyFile(copy: PermissionCopy, reading: PermissionReading): string {
  if (reading.harness === 'claude_code') return shownClaudeFile(reading);
  return shownCodexFile(reading, copy.kind === 'codex_rules' ? 'rules/default.rules' : 'config.toml');
}

/* What to do with a copy, by its kind. */
function pasteText(t: TFunction, copy: PermissionCopy, reading: PermissionReading): ReactNode {
  const file = shownCopyFile(copy, reading);
  const keys = { permissions: '"permissions"', defaultMode: '"defaultMode"', allow: '"allow"' };
  switch (copy.kind) {
    case 'claude_command': return t('permission.runConfig');
    case 'claude_mode': return withCode(t, 'permission.pasteMode', {}, { file, ...keys });
    case 'claude_allow_rules': return withCode(t, 'permission.pasteAllowRules', {}, { file, ...keys });
    case 'claude_allow_list': return withCode(t, 'permission.pasteAllowList', {}, { file, ...keys });
    case 'codex_top': return withCode(t, 'permission.pasteConfig', {}, { file });
    case 'codex_replace': return withCode(t, 'permission.pasteConfigReplace', {}, { file, keys: copy.keys.join(', ') });
    case 'codex_rules': return withCode(t, 'permission.pasteRules', {}, { file });
  }
}

/* The mode a Claude Code agent starts in, as the card's pick sets it: its
   default mode while "Ask in the Inbox for this agent" is on, and otherwise
   the user's own setting, with no permission flag. A setting no file sets is
   Claude Code's built-in default, auto mode from v2.1.283. */
function claudeStartMode(t: TFunction, reading: PermissionReading, agent: string, askFirst: boolean): ReactNode {
  if (askFirst) return t('permission.askInInboxClaude', { agent });
  if (reading.harness !== 'claude_code' || reading.defaultMode === null) return t('permission.askOffClaudeBuiltin', { agent });
  return withCode(t, 'permission.askOffClaude', { agent }, { mode: reading.defaultMode });
}

/* The line under "Before <agent> starts": the user's own setting for the
   agent's harness, read at each look and never stored, with the warning
   when the Inbox will get no asks from the agent, and Copy setting for a
   harness that reads the user's files. Cowork writes none of them.
   "Ask in the Inbox for this agent" picks ask-first permissions for this
   agent alone. A Codex tab's or the engine's line offers it beside its
   warning, with what it does under the warning. A Claude Code agent asks
   first unless the user turns the pick off, so its line offers it on every
   setting: beside the warning, or in a row of its own where the warning
   would be, with what it does under it while the pick is on. */
export function PermissionLine({ view, flowAgent, agent, askFirst, onAskFirst, disabled }: {
  view: PermissionView;
  flowAgent: FlowAgent;
  agent: string;
  askFirst: boolean;
  onAskFirst: (on: boolean) => void;
  /* The pick is frozen: a go holds it, or its launch runs. */
  disabled: boolean;
}) {
  const { t } = useTranslation('factory');
  const id = useId();
  /* Each copy's outcome, counted, so the status says "Copied" again for a
     second copy. */
  const [copied, setCopied] = useState<{ readonly ok: boolean; readonly count: number } | null>(null);
  const [open, setOpen] = useState(false);
  const warns = permissionWarns(view);
  const claude = view.kind === 'reading' && view.reading.harness === 'claude_code';
  /* A Codex tab's or the engine's pick follows the warning: when the setting
     no longer skips asks, the agent starts on the user's own setting. A
     Claude Code pick stays as the card holds it, warning or not. A frozen
     pick stays as the go recorded it, so its Retry still matches. */
  useEffect(() => {
    if (!claude && !warns && askFirst && !disabled) onAskFirst(false);
  }, [claude, warns, askFirst, disabled, onAskFirst]);
  const reading = view.kind === 'reading' ? view.reading : null;
  let lines: PermissionLines;
  if (view.kind === 'engine') lines = engineLines(t, view.permission, flowAgent, agent);
  else if (view.reading.harness === 'claude_code') lines = claudeLines(t, view.reading, flowAgent, agent, view.folderUnknown);
  else lines = codexLines(t, view.reading, flowAgent, agent);
  /* A line that keeps Start off offers no copy: the fix is the named file,
     and a setting pasted into a file that doesn't read changes nothing. */
  const copies = reading && view.kind === 'reading' && view.copies && !lines.lineStopsStart
    ? permissionCopies(flowAgent, reading) : [];
  const pasteId = (index: number) => `${id}-paste-${index}`;
  const copy = async (text: string) => {
    const ok = await copyText(text);
    setCopied(current => ({ ok, count: (current?.count ?? 0) + 1 }));
  };
  const recommended = lines.recommendation && recommendationText(lines.recommendation);
  const keepKey = view.kind === 'engine' ? 'permission.askInInboxEngine' : 'permission.askInInboxCodex';
  const askInInbox = <button type="button" className="factory-launch-checks__action factory-permission__action" aria-pressed={askFirst}
    disabled={disabled} onClick={() => onAskFirst(!askFirst)}>{t('permission.askInInbox')}</button>;
  /* What the pick does shows under a Codex tab's or the engine's warning.
     Under Claude Code's pick, the line names the mode the agent starts in,
     on the pick or on the user's own setting. */
  const detailShown = !claude && Boolean(lines.warning) && warns;
  const { saveFailed } = useRememberedAskFirst();
  return <>
    <ul className="factory-launch-checks" data-factory-permission="">
      <CheckRow {...stopRow(lines.lineStopsStart)} action={copies.length > 0 && <button type="button" className="factory-launch-checks__action factory-permission__action"
        aria-describedby={open ? pasteId(0) : undefined} onClick={async () => { setOpen(true); await copy(copies[0].text); }}>
        {t('permission.copySetting')}</button>}>
        {lines.line}
      </CheckRow>
      {lines.sources.map(row => <CheckRow key={row.key} {...stopRow(row.stopsStart === true)}>{row.text}</CheckRow>)}
      {recommended && <CheckRow icon="info">{withCode(t, recommended.after ? 'permission.recommendedUntilGo' : 'permission.recommended', { agent },
        recommended.after ? { setting: recommended.start, after: recommended.after } : { setting: recommended.start })}</CheckRow>}
      {reading && open && copies.map((entry, index) => <li key={`${entry.kind}:${entry.file}`} className="factory-permission__copy">
        <span className="factory-permission__copy-head">
          <span id={pasteId(index)} className="factory-permission__paste">{pasteText(t, entry, reading)}</span>
          {index > 0 && <button type="button" className="factory-launch-checks__action factory-permission__action"
            aria-describedby={pasteId(index)} onClick={() => copy(entry.text)}>{t('asks.copy')}</button>}
        </span>
        <pre className="factory-launch-checks__error">{entry.text}</pre>
      </li>)}
      {open && lines.copyNote && <CheckRow icon="info">{lines.copyNote}</CheckRow>}
      {lines.notes.map(row => <CheckRow key={row.key} icon="info">{row.text}</CheckRow>)}
      {lines.warning && <CheckRow level="warning" icon="warning" action={warns && askInInbox}>
        {lines.warning}
      </CheckRow>}
      {/* A Claude Code line with no warning holds the pick in a row of its own,
          where the warning's row would be. */}
      {claude && !lines.warning && <li className="factory-launch-checks__check factory-permission__pick">{askInInbox}</li>}
      {lines.warningDetail && <CheckRow icon="info">{lines.warningDetail}</CheckRow>}
      {detailShown && <li className="factory-launch-checks__check factory-permission__detail">{t(keepKey, {
        agent, ...(view.kind === 'engine' && { mode: PERMISSION_LABELS.supervised }),
      })}</li>}
      {claude && reading && <li className="factory-launch-checks__check factory-permission__detail">
        {claudeStartMode(t, reading, agent, askFirst)}</li>}
      {claude && saveFailed && !disabled && <CheckRow level="warning" icon="warning">{t('permission.askSaveFailed', { agent })}</CheckRow>}
    </ul>
    {/* The live regions sit outside the list. Each copy's outcome mounts anew,
        so a second failure or a second copy is announced again. */}
    {open && copied?.ok === false && <p key={copied.count} className="factory-launch-checks__check" data-level="refusal" role="alert">
      {t('permission.copyFailed')}</p>}
    <p className="sr-only" role="status">{copied?.ok && <span key={copied.count}>{t('asks.copied')}</span>}</p>
  </>;
}

/* The user's own setting for the target's harness, read when the ask shows,
   and again on the next look after the user may have changed it: when the
   window gets focus, after an edit in another app; when the card's panel
   shows again, after a switch of workspace tab or of workspace mode, such as
   a visit to Code mode's Terminal; and when the user comes back to the
   workspace's panels from Factory's Terminal or the other pane. Claude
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
  return {
    view: reading && {
      kind: 'reading', reading, copies: !(target.harness === 'claude_code' && target.launchMode === 'mindshub'),
      folderUnknown: target.harness === 'claude_code' && !folder,
    },
    settingsFixed,
  };
}
