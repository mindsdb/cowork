import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { isAntonRefusal, isHeldRefusal, type AntonRefusal, type LaunchRefusal, type LibraryFolderOverlap } from '../../../../shared/factory-launch';
import type { CodexSettingFix, LaunchCheck } from '../../../../shared/factory-launch-checks';
import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import Button from '../../components/ui/Button';
import { useOpenBackendSettings, useOpenFactoryProjectSettings, useOpenFactorySkillsLibrary } from '../projectSettings/FactoryProjectSettings';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { isAntonReopenReason, isWorktreesFolderUnavailable, type AntonTooOld, type GoRefusal, type RefusedSkill } from '../../../../shared/factory-contract';
import type { AskProposal, AskReopenReason } from '../asks/types';
import './launch-checks.css';

/*
 * The checks before a Claude Code or Codex tab agent starts, and why a
 * launch started nothing. The first agent's card shows them under its picks,
 * and a later agent's ask under "Before <agent> starts". `agent` is the agent's
 * display name, such as "Build".
 */

/* What the checks allow: `refused` and `waiting` keep Start off; `warned`
   labels it Start anyway. */
export type LaunchGate = 'refused' | 'waiting' | 'warned' | 'clear';

export function launchGate(checks: readonly LaunchCheck[]): LaunchGate {
  if (checks.some((check) => check.level === 'refusal')) return 'refused';
  if (checks.some((check) => check.level === 'wait')) return 'waiting';
  return checks.length > 0 ? 'warned' : 'clear';
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

type RefusingCheck = Extract<LaunchCheck, { level: 'refusal' }>;

/* The checks of a Codex setting Codex won't start on, whose fix depends on
   the file that sets it (SETTING_FIX_BODY). */
type SettingCheck = Extract<LaunchCheck, { code: 'codex_config_retired_setting' | 'codex_config_invalid_setting' }>;

function isSettingCheck(check: RefusingCheck): check is SettingCheck {
  return check.code === 'codex_config_retired_setting' || check.code === 'codex_config_invalid_setting';
}

/* The fix each other refusing check's card names under its title. */
const REFUSAL_BODY: Record<Exclude<RefusingCheck['code'], SettingCheck['code']>, string> = {
  codex_skills_no_repository: 'codexSkillsNeedRepositoryBody',
  cli_missing: 'cliMissingBody',
  codex_missing: 'codexMissingBody',
  codex_folder_untrusted: 'codexFolderUntrustedBody',
  codex_project_config_untrusted: 'codexProjectConfigUntrustedBody',
  codex_project_server_url_private: 'codexProjectServerUrlPrivateBody',
  codex_server_name_unaddressable: 'codexServerNameUnaddressableBody',
  codex_server_name_reserved: 'codexServerNameReservedBody',
  codex_managed_config_skips_asks: 'codexManagedConfigSkipsAsksBody',
};

/* A retired setting and a value Codex never took share these: the outrank
   fix names the setting's key. */
const SETTING_FIX_BODY: Record<CodexSettingFix, string> = {
  remove: 'codexConfigRetiredRemoveBody',
  outrank: 'codexConfigRetiredOutrankBody',
  administrator: 'codexConfigRetiredAdminBody',
};

/** Whether a refusal among `checks` names a Codex setting Codex won't start
 * on, which a Codex tab's permission line can name too. */
export function refusesCodexSetting(checks: readonly LaunchCheck[]): boolean {
  return checks.some(check => check.level === 'refusal' && isSettingCheck(check));
}

function refusalBody(check: RefusingCheck, agent: string, t: Translate): string {
  if (isSettingCheck(check)) return t(`launch.checks.${SETTING_FIX_BODY[check.detail.fix]}`, { agent, key: check.detail.key });
  return t(`launch.checks.${REFUSAL_BODY[check.code]}`, { agent });
}

function checkText(check: LaunchCheck, agent: string, t: Translate): string {
  switch (check.code) {
    /* A Codex whose version Cowork couldn't read may be current, so the line
       doesn't tell the user to update it. */
    case 'codex_skills_no_repository':
      return t(check.level === 'refusal' ? 'launch.checks.codexSkillsNeedRepository' : 'launch.checks.codexSkillsNoRepository', { agent });
    case 'codex_below_minimum':
      return t(check.detail.version === null ? 'launch.checks.codexVersionUnread' : 'launch.checks.codex_below_minimum');
    case 'shell_read_failed': {
      const { reason, shell, shellFile, exit } = check.detail;
      const file = shellFile ?? shell;
      if (reason === 'unsupported_platform') return t('launch.checks.shellReadUnsupported', { agent });
      if (reason === 'timed_out') return t('launch.checks.shellReadTimedOut', { file, agent });
      if (reason === 'shell_failed' && exit !== null) return t('launch.checks.shellReadExited', { file, exit, agent });
      return t('launch.checks.shellReadEmpty', { file, agent });
    }
    case 'shim_missing':
      return t('launch.checks.shim_missing', { helpers: check.detail.helpers.join(', '), agent });
    case 'codex_server_name_unaddressable':
    case 'codex_server_name_reserved':
      return t(`launch.checks.${check.code}`, { name: check.detail.name, agent });
    case 'codex_project_config_untrusted':
    case 'codex_project_server_url_private':
      return t(`launch.checks.${check.code}`, { name: check.detail.name, file: check.detail.file, agent });
    case 'codex_managed_config_skips_asks':
    case 'codex_config_retired_setting':
    case 'codex_config_invalid_setting':
      return t(`launch.checks.${check.code}`, { file: check.detail.file, setting: check.detail.setting, agent });
    default:
      return t(`launch.checks.${check.code}`, { agent });
  }
}

function ShellReadError({ stderr }: { stderr: string }) {
  const { t } = useTranslation('factory');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="link" className="factory-launch-checks__action" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? t('launch.hideError') : t('launch.showError')}
      </Button>
      {open && <pre className="factory-launch-checks__error">{stderr}</pre>}
    </>
  );
}

/* The fix a refusal offers, as the card's one button. */
export interface RefusalAction {
  label: string;
  onClick: () => void;
}

/* A refusal as D-Refusals draws it: the "Refused" kicker, a title, a body
   line and, where the refusal has a fix, its button, with a second one beside
   it where the board draws two. Start stays off or on as its caller decides;
   the card only says why. A note that is there when the surface opens takes
   role "note", so a screen reader doesn't announce it. */
/* The refusals a Details popup shows (HostedStartComposer's details layout):
   each RefusalCard inside it counts itself for the tab's "1 refused", and
   hands its fix to the popup's action row, where it sits beside Start in
   place of the card's own button. */
export interface RefusalRegistry {
  set: (id: string, fix: RefusalAction | null) => void;
  remove: (id: string) => void;
}

export const RefusalRegistryContext = createContext<RefusalRegistry | null>(null);

/* Whether each RefusalCard inside draws as one line, its words then its fix
   as a link, as a sign-off shows what would hold the next agent's start: the
   sign-off itself can still go, so no card says it can't. The surface's own
   live region reads the line, so it takes no role. */
export const RefusalLinesContext = createContext(false);

/* Whether a refusal failed the Start, so a row shows it as an error: a setup
   that failed, or a launch refused for good. A refused check, branch or
   worktree leaves the go in place for the user to fix on the Before tab, so
   its row says "Start is off" instead. A start that already runs failed at
   nothing. */
export function refusalFailsStart(refusal: LaunchRefusal): boolean {
  return refusal.code === 'setup_failed' || !(isHeldRefusal(refusal) || refusal.code === 'spawn_checks' || refusal.code === 'launch_running');
}

export function RefusalCard({ title, body, children, action, secondary, role = 'alert' }: {
  title: string;
  body: ReactNode;
  /* What the refusal is about, under the body, such as the repositories that failed. */
  children?: ReactNode;
  action?: RefusalAction;
  secondary?: RefusalAction;
  role?: 'alert' | 'note';
}) {
  const { t } = useTranslation('factory');
  const registry = useContext(RefusalRegistryContext);
  const asLine = useContext(RefusalLinesContext);
  const id = useId();
  /* The fix runs the card's newest action, whichever render registered it. */
  const latest = useRef(action);
  useLayoutEffect(() => { latest.current = action; });
  const fixLabel = action?.label;
  useLayoutEffect(() => {
    if (!registry) return;
    registry.set(id, fixLabel === undefined ? null : { label: fixLabel, onClick: () => latest.current?.onClick() });
    return () => registry.remove(id);
  }, [registry, id, fixLabel]);
  if (asLine) return <div className="factory-launch-checks__check" data-level="refusal">
    <strong>{title}</strong> {body}
    {action && <Button variant="link" className="factory-launch-checks__action" onClick={action.onClick}>{action.label}</Button>}
  </div>;
  const primary = action && !registry && <Button type="button" variant="primary" size="sm" onClick={action.onClick}>{action.label}</Button>;
  return <div className="factory-launch-checks__card" data-level="refusal" role={role}>
    <p className="factory-launch-checks__kicker">{t('launch.refused')}</p>
    <p className="factory-launch-checks__title">{title}</p>
    <p className="factory-launch-checks__body">{body}</p>
    {children}
    {secondary ? <div className="factory-launch-checks__actions">
      {primary}
      <Button type="button" variant="default" size="sm" onClick={secondary.onClick}>{secondary.label}</Button>
    </div> : primary}
  </div>;
}

export function SkillRefusal({ code, name, chain, agent }: {
  code: 'skill_missing' | 'skill_cycle'; name: string; chain: readonly string[]; agent: string;
}) {
  const { t } = useTranslation('factorySkills');
  const openLibrary = useOpenFactorySkillsLibrary();
  return <RefusalCard title={t(code === 'skill_missing' ? 'dependencies.missing' : 'dependencies.cycle', { name })}
    body={t(code === 'skill_missing' ? 'dependencies.missingBody' : 'dependencies.cycleBody', { name, agent, chain: chain.join(' → ') })}
    action={{ label: t('dependencies.openLibrary'), onClick: openLibrary }} />;
}

function ProjectSettingsLink({ projectId }: { projectId: string }) {
  const open = useOpenFactoryProjectSettings();
  const { t } = useTranslation('factory');
  return <Button variant="link" className="factory-launch-checks__action" onClick={() => open(projectId)}>{t('launch.projectSettings')}</Button>;
}

export function LaunchChecks({ checks, agent, projectId, heading = false, onRetry }: {
  projectId?: string;
  checks: readonly LaunchCheck[];
  agent: string;
  /* The next-agent ask's "Before <agent> starts". */
  heading?: boolean;
  /* Reads the checks again, for the wait on Cowork's service and a missing
     Claude Code or Codex. */
  onRetry?: () => void;
}) {
  const { t } = useTranslation('factory');
  /* Nothing to say: render nothing, so the composer's flex gap adds no space. */
  if (!heading && checks.length === 0) return null;
  /* A check that refuses shows as a card, with its fix and, on the last
     card, Retry; the waits and warnings stay lines. */
  const refusals = checks.filter((check): check is RefusingCheck => check.level === 'refusal');
  const lines = checks.filter((check) => check.level !== 'refusal');
  return (
    <div>
      {heading && <p className="factory-launch-checks__heading">{t('launch.before', { agent })}</p>}
      {refusals.map((check, index) => <RefusalCard key={check.code} title={checkText(check, agent, t)}
        body={<>{refusalBody(check, agent, t)}
          {check.code === 'codex_skills_no_repository' && projectId && <ProjectSettingsLink projectId={projectId} />}</>}
        action={onRetry && index === refusals.length - 1 ? { label: t('launch.retry'), onClick: onRetry } : undefined} />)}
      {lines.length > 0 && <ul className="factory-launch-checks">
        {lines.map((check) => (
          <li key={check.code} className="factory-launch-checks__check" data-level={check.level}>
            {check.code === 'shell_read_failed' && <strong>{t('launch.checks.shellReadTitle')} </strong>}
            {checkText(check, agent, t)}
            {(check.code === 'factory_plugin_disabled' || check.code === 'codex_skills_no_repository') && projectId && <ProjectSettingsLink projectId={projectId} />}
            {check.code === 'sidecar_waiting' && onRetry && (
              <Button variant="link" className="factory-launch-checks__action" onClick={onRetry}>{t('launch.retry')}</Button>
            )}
            {check.code === 'shell_read_failed' && check.detail.stderr && <ShellReadError stderr={check.detail.stderr} />}
          </li>
        ))}
      </ul>}
    </div>
  );
}

/* The harness a launch ran on. Absent means Claude Code, as in a
   FactoryStartPick from before the pick named one. */
export type LaunchHarness = AskProposal['harness'] | undefined;

/* Why a launch failed after the go. A reason the agent's CLI gives names
   that CLI, and Codex refuses a start line for what it holds (codex-args.ts
   isRefusedCodexStartLine), never for naming a command. The sidecar reopens
   a Claude Code or Codex go with work_item_mode_changed when its work item's
   Mode changed since the click (reopen_changed_permission in cowork-server's
   cowork/factory/launches.py), and an engine go with permission_changed when
   the Code Project changed to or from Read only. */
function failedReason(reason: AskReopenReason, harness: LaunchHarness, t: Translate): string {
  if (harness === 'codex_tab' && reason === 'start_line_refused') return t('launch.failed.codexStartLineRefused');
  const cli = harness === 'anton' ? t('harnessMenu.anton')
    : harness === 'codex_tab' || harness === 'codex_engine' ? t('agent.codex') : t('agent.claudeCode');
  return t(`launch.failed.${reason}`, { cli });
}

/* Why a Library folder stopped a launch, a Resume or a Start again: the
   agent config folder that is, holds or sits inside it, and both folders,
   so the user can find the shell variable that moves the config folder, or
   the Project, which may sit in another organization's store. Once a
   variable moves, the next try reads the shell again (launcher.ts). */
export function libraryFolderOverlapText(overlap: LibraryFolderOverlap, t: Translate): string {
  return t('launch.refusals.library_folder_overlaps_config', {
    config: displayFolder(overlap.configFolder, host.homeDir), folder: displayFolder(overlap.libraryFolder, host.homeDir),
  });
}

/* Auto's two refusals of a go, which name Claude by default and Anton for
   an Anton go: an Anton that may not ask before a write outside Cowork,
   and Anton on the person's own provider key (auto_needs_click and
   auto_may_start in cowork-server's cowork/factory/go_records.py). */
const ANTON_AUTO_REFUSALS: Partial<Record<GoRefusal, string>> = {
  go_auto_skips_asks: 'launch.refusals.goAutoSkipsAsksAnton',
  go_auto_own_login: 'launch.refusals.goAutoOwnLoginAnton',
};

/* A go the sidecar refused for a skill it couldn't bundle, which the
   refusal's headers named: the skill, and where the user fixes or turns it
   off, by the layer it comes from. */
function skillUnavailableBody(skill: RefusedSkill, agent: string, t: Translate): string {
  if (skill.layer === 'team') return t('launch.refusals.skillUnavailableTeam', { agent, skill: skill.name, source: skill.source });
  const key = skill.layer === 'yours' ? 'skillUnavailableYours' : 'skillUnavailableManaged';
  return t(`launch.refusals.${key}`, { agent, skill: skill.name });
}

/* A launch refusal that names the extra folder or the skill to fix, or
   names the kind of each when the sidecar's refusal named none, in the
   shape LaunchRefusalNote takes. */
export type NamedLaunchRefusal =
  | Extract<LaunchRefusal, { readonly code: 'extra_folder_unavailable' | 'skill_unavailable' }>
  | {
    readonly code: 'go_refused';
    readonly go: Extract<GoRefusal, 'extra_folder_unavailable' | 'skill_unavailable' | 'skill_missing' | 'skill_cycle' | 'team_sources_unreadable'>;
    readonly slug?: string | null;
    readonly chain?: readonly string[];
  };

/* The words LaunchRefusalNote's card shows for such a refusal, for a line
   outside a card, as a tray send's Reopen alert: the card's title where
   the body alone doesn't name the folder or the skill, and its body. */
export function namedRefusalWords(refusal: NamedLaunchRefusal, agent: string, t: Translate): { readonly title: string | null; readonly body: string } {
  if (refusal.code === 'extra_folder_unavailable') {
    return {
      title: t('launch.refusals.extraFolderTitle', { folder: displayFolder(refusal.folder, host.homeDir) }),
      body: t('launch.refusals.extraFolderBody', { agent }),
    };
  }
  if (refusal.code === 'skill_unavailable') return { title: null, body: skillUnavailableBody(refusal.skill, agent, t) };
  if (refusal.go === 'skill_missing' || refusal.go === 'skill_cycle') {
    const name = refusal.slug ?? '';
    const missing = refusal.go === 'skill_missing';
    return {
      title: t(missing ? 'dependencies.missing' : 'dependencies.cycle', { ns: 'factorySkills', name }),
      body: t(missing ? 'dependencies.missingBody' : 'dependencies.cycleBody', {
        ns: 'factorySkills', name, agent, chain: (refusal.chain ?? []).join(' → '),
      }),
    };
  }
  return { title: null, body: t(`launch.refusals.${refusal.go}`, { agent }) };
}

/* A launch that one of the Project's extra folders stopped, with Project
   settings beside its Retry, where the user takes the folder off the list.
   `folder` is null when the refusal came from the sidecar's reopened ask,
   which never holds the folder. The card reads App's Project settings
   opener, so it mounts only for this refusal. */
function ExtraFolderRefusal({ folder, body, projectId, agent, onRetry }: {
  folder: string | null;
  body: string;
  projectId: string;
  agent: string;
  onRetry?: () => void;
}) {
  const { t } = useTranslation('factory');
  const openProjectSettings = useOpenFactoryProjectSettings();
  const settings = { label: t('launch.projectSettings'), onClick: () => openProjectSettings(projectId) };
  const retry = onRetry && { label: t('launch.retry'), onClick: onRetry };
  return <RefusalCard
    title={folder === null ? t('launch.refusals.title', { agent }) : t('launch.refusals.extraFolderTitle', { folder: displayFolder(folder, host.homeDir) })}
    body={body} action={retry ?? settings} secondary={retry ? settings : undefined} />;
}

/* Why the sidecar's Anton can't run a Factory agent, by the problem the
   sidecar named. */
function antonRefusalText(refusal: AntonTooOld, t: Translate): { title: string; body: string } {
  const { required } = refusal;
  switch (refusal.problem) {
    case 'not_installed':
      return { title: t('launch.refusals.antonNotInstalled'), body: t('launch.refusals.antonUpdate', { required }) };
    case 'too_old':
      return { title: t('launch.refusals.antonTooOld', { installed: refusal.installed }), body: t('launch.refusals.antonUpdate', { required }) };
    /* At or above the required version, so naming that version would tell the
       user to install what they have. */
    case 'missing_support':
      return { title: t('launch.refusals.antonTooOld', { installed: refusal.installed }), body: t('launch.refusals.anton_too_old') };
  }
}

/* The line that names an Anton refusal on a next-agent row, where starting
   again on Anton can't help: the version's title, or the refusal's own
   sentence. */
export function antonRefusalLine(refusal: AntonRefusal, t: Translate): string {
  if (refusal.code === 'anton_too_old') return antonRefusalText(refusal, t).title;
  if (refusal.code === 'anton_port_name_not_supported') return t('launch.refusals.antonPortName', { port: refusal.port });
  return t(`launch.refusals.${refusal.go}`);
}

function AntonVersionRefusal({ refusal }: { refusal: AntonTooOld }) {
  const { t } = useTranslation('factory');
  const openBackendSettings = useOpenBackendSettings();
  const { title, body } = antonRefusalText(refusal, t);
  return <RefusalCard title={title} body={body}
    action={openBackendSettings && { label: t('sidebar.openSettings', { ns: 'shell' }), onClick: openBackendSettings }} />;
}

/* A launch's refusal, or the reason a reopened ask's card names. */
export type ShownRefusal = LaunchRefusal | { readonly code: 'launch_failed'; readonly reason: AskReopenReason };

/* The sentence of a refusal that has no card of its own. */
function refusalText(refusal: ShownRefusal, agent: string, harness: LaunchHarness, t: Translate): string {
  if (refusal.code === 'anton_port_name_not_supported') return t('launch.refusals.antonPortName', { port: refusal.port });
  if (refusal.code === 'go_refused') return refusal.go === 'go_changed' ? t('startBox.proposalChanged')
    : t((harness === 'anton' && ANTON_AUTO_REFUSALS[refusal.go]) || `launch.refusals.${refusal.go}`, { agent });
  if (refusal.code === 'start_answer_refused') return t('startBox.proposalChanged');
  if (refusal.code === 'skill_unavailable') return skillUnavailableBody(refusal.skill, agent, t);
  if (refusal.code === 'launch_failed') return isWorktreesFolderUnavailable(refusal.reason) ? t(`worktreesFolder.${refusal.reason}`)
    : t('launch.refusals.launch_failed', { agent, reason: failedReason(refusal.reason, harness, t) });
  return t(`launch.refusals.${refusal.code}`, { agent });
}

/** What `checks` hold a start on, in one line: the first that refuses, else
 * the first. */
export function heldChecksLine(checks: readonly LaunchCheck[], agent: string, t: Translate): string {
  const check = checks.find(({ level }) => level === 'refusal') ?? checks.at(0);
  return check ? checkText(check, agent, t) : t('startBox.answerFailed');
}

/** Why a launch started nothing, in one line, for a row that draws no card.
 * It says what LaunchRefusalNote's card says first. A branch refusal has its
 * own words (startEndLine). */
export function launchRefusalLine(refusal: Exclude<ShownRefusal, { code: 'branch_refused' }>, agent: string, harness: LaunchHarness, t: Translate): string {
  if ((refusal.code === 'go_refused' && refusal.go === 'mindshub_cost_records_pending')
    || (refusal.code === 'launch_failed' && refusal.reason === 'mindshub_cost_records_pending')) return t('mindsHubLaunch.costPending');
  if (refusal.code === 'mindshub_unavailable') return refusal.reason;
  if (refusal.code === 'checks' || refusal.code === 'spawn_checks') return heldChecksLine(refusal.checks, agent, t);
  if (refusal.code === 'setup_failed') return t(refusal.timedOut ? 'launch.refusals.setup_timed_out' : 'launch.refusals.setup_failed');
  if (refusal.code === 'library_folder_overlaps_config') return libraryFolderOverlapText(refusal.overlap, t);
  let named: ReturnType<typeof namedRefusalWords> | null = null;
  if (refusal.code === 'extra_folder_unavailable') named = namedRefusalWords(refusal, agent, t);
  else if (refusal.code === 'go_refused' && (refusal.go === 'skill_missing' || refusal.go === 'skill_cycle')) {
    named = namedRefusalWords({ code: refusal.code, go: refusal.go, slug: refusal.slug, chain: refusal.chain }, agent, t);
  }
  if (named) return named.title ?? named.body;
  if (refusal.code !== 'launch_failed' && isAntonRefusal(refusal)) return antonRefusalLine(refusal, t);
  return refusalText(refusal, agent, harness, t);
}

/* Why a launch started nothing, on the first agent's card or on the ask. */
export function LaunchRefusalNote({ refusal, agent, harness, projectId, onRetry, onStartAnyway, onOwnSignIn }: {
  refusal: ShownRefusal;
  agent: string;
  /* The harness the refused launch ran on, so a failure names its CLI. */
  harness: LaunchHarness;
  /* The launch's Project, so a missing extra folder's card opens its
     Project settings. */
  projectId?: string;
  onOwnSignIn?: () => void;
  onStartAnyway?: () => void;
  onRetry?: () => void;
}) {
  const { t } = useTranslation('factory');
  if (refusal.code === 'anton_too_old') return <AntonVersionRefusal refusal={refusal} />;
  if (refusal.code === 'anton_start_unconfirmed') return (
    <div role="status">
      <p>{t('launch.refusals.anton_start_unconfirmed')}</p>
      {onRetry && <Button variant="link" className="factory-launch-checks__action" onClick={onRetry}>{t('launch.retry')}</Button>}
    </div>
  );
  const pending = (refusal.code === 'go_refused' && refusal.go === 'mindshub_cost_records_pending')
    || (refusal.code === 'launch_failed' && refusal.reason === 'mindshub_cost_records_pending');
  if (pending || refusal.code === 'mindshub_unavailable') {
    const reason = refusal.code === 'mindshub_unavailable' ? refusal.reason : t('mindsHubLaunch.costPending');
    return <RefusalCard title={t('mindsHubLaunch.title')} body={<>{reason}<br />{t('mindsHubLaunch.nothingRan')}</>}
      action={onRetry && { label: t('launch.retry'), onClick: onRetry }}
      secondary={onOwnSignIn && { label: t('mindsHubLaunch.ownSignIn'), onClick: onOwnSignIn }} />;
  }
  if (projectId !== undefined && refusal.code === 'extra_folder_unavailable') {
    return <ExtraFolderRefusal folder={refusal.folder} projectId={projectId} agent={agent} onRetry={onRetry}
      body={t('launch.refusals.extraFolderBody', { agent })} />;
  }
  if (projectId !== undefined && refusal.code === 'launch_failed' && refusal.reason === 'extra_folder_unavailable') {
    return <ExtraFolderRefusal folder={null} projectId={projectId} agent={agent} onRetry={onRetry}
      body={t('launch.refusals.launch_failed', { agent, reason: failedReason(refusal.reason, harness, t) })} />;
  }
  if (refusal.code === 'checks' || refusal.code === 'spawn_checks') return <LaunchChecks checks={refusal.checks} agent={agent} onRetry={onRetry} />;
  if (refusal.code === 'library_folder_overlaps_config') {
    return <RefusalCard title={t('launch.refusals.title', { agent })} body={libraryFolderOverlapText(refusal.overlap, t)}
      action={onRetry && { label: t('launch.retry'), onClick: onRetry }} />;
  }
  if (refusal.code === 'go_refused' && (refusal.go === 'skill_missing' || refusal.go === 'skill_cycle')) {
    return <SkillRefusal code={refusal.go} name={refusal.slug ?? ''} chain={refusal.chain ?? []} agent={agent} />;
  }
  if (refusal.code === 'setup_failed') return (
    <div className="factory-launch-checks__check" data-level="refusal" role="alert">
      <p>{t(refusal.timedOut ? 'launch.refusals.setup_timed_out' : 'launch.refusals.setup_failed')}</p>
      {refusal.output && <pre className="factory-launch-checks__error">{refusal.output}</pre>}
      {onRetry && <Button variant="link" className="factory-launch-checks__action" onClick={onRetry}>{t('launch.retry')}</Button>}
      {onStartAnyway && <Button variant="link" className="factory-launch-checks__action" onClick={onStartAnyway}>{t('launch.startAnyway')}</Button>}
    </div>
  );
  if (refusal.code === 'row_pending' || refusal.code === 'launch_running') return <p role="status">{refusalText(refusal, agent, harness, t)}</p>;
  /* The ask's branch line (start/BranchLine.tsx) shows a branch refusal. */
  if (refusal.code === 'branch_refused') return null;
  const text = refusalText(refusal, agent, harness, t);
  /* Anton's own refusals stand until Anton or the Project changes, so a
     Retry would only meet them again: another harness starts instead. */
  const standing = refusal.code === 'anton_port_name_not_supported' || (refusal.code === 'go_refused' && isAntonReopenReason(refusal.go));
  return <RefusalCard title={t('launch.refusals.title', { agent })} body={text}
    action={onRetry && !standing ? { label: t('launch.retry'), onClick: onRetry } : undefined} />;
}
