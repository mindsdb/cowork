import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { isServiceHarness, type FactorySkillPreview, type FactoryStartPick, type FlowAgent, type HostedHarness, type MemoryLevel, type WorkKind } from '../../../../shared/factory-contract';
import {
  isAntonRefusal, isCheckoutPath, type AntonRefusal, type CodexCheckout, type HeldSetup, type FactoryAgentInfo, type LaunchResult, type LaunchRefusal,
  type SetupAction,
} from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { validHandoffStartLine } from '../../../../shared/factory-start-line';
import { hasRemoteIdentity } from '../../../../shared/factory-worktree';
import type { AskAgentFolder, SelectedRepository } from '../asks/types';
import {
  refreshHostedChecks, setHostedChecks, shownStartChecks, startCheckContext, useHostedPreflight, type ShownChecks, type StartRepositories,
} from './useHostedPreflight';
import { FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION, isOlderVersion } from '../../../../shared/factory-cli';
import { codingApi, projectResources, type RepositoryResource } from '../../code/api';
import { ComposerFrame } from '../../components/chat/ComposerFrame';
import Button from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { launchGate, LaunchChecks, LaunchRefusalNote, RefusalCard, RefusalRegistryContext, refusalFailsStart, type LaunchGate, type RefusalAction, type RefusalRegistry } from '../launch/LaunchChecks';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { useFactoryMemorySample } from '../useFactoryMemorySample';
import { StartPicks, supportedStartPick, type CoordinatorTags, type StartCatalog } from './StartPicks';
import { shellRunsHarness, shellRunsLaunchMode } from './startGate';
import type { SuggestedPick } from './suggestedPick';
import { MindsHubCostRecordsPending, StartRequestError, StartSignInRequired } from './startRequest';
import type { SpawnChecks } from './spawnChecks';
import { useSkillPreview } from '../skills/skillDependencies';
import { DependencyChecks, needsSkillWarningConfirmation, skillPreviewGate } from '../skills/DependencyChecks';
import '../parts/parts.css';
import './start-box.css';

export type RepositoryCheck = 'ready' | 'remote' | 'loading' | 'failed';

const NO_CHECKOUTS: readonly CodexCheckout[] = [];

/* The checkouts whose Codex config a Codex tab's launch reads before the
   go. Codex loads .codex/rules and a project's config.toml only in the
   tab's working folder, the agent's first repository, and reaches each
   other repository through --add-dir, whose trust it never reads. So the
   check reads the folder a next-agent ask names, with the ref the go makes
   its worktree at and the include copy every work item's worktree gets, or
   else the start's only repository (repositoryCheckout()). With several and
   no folder named, none is read before the go, and the spawn reads the real
   working folder after it. null while the Project's first read is still
   out. */
export function codexTrustCheckouts(checkouts: readonly CodexCheckout[] | null, agentFolder: AskAgentFolder | null): readonly CodexCheckout[] | null {
  if (agentFolder !== null && isCheckoutPath(agentFolder.path)) {
    return [{ path: agentFolder.path, baseRef: agentFolder.base_ref, includeCopy: agentFolder.base_ref !== null }];
  }
  if (checkouts === null) return null;
  return checkouts.length === 1 ? checkouts : NO_CHECKOUTS;
}

/* The folder the go makes from a repository's checkout at `path`, as the
   sidecar makes it: a checkout with no remote runs in place
   (hasRemoteIdentity()), and any other gets a new worktree at the base
   branch the selection names, else at the repository's default branch, with
   the checkout's include copy when `includeCopy` says the go makes one. */
function repositoryCheckout(row: RepositoryResource, path: string, baseBranch: string | null, includeCopy: boolean): CodexCheckout {
  if (!hasRemoteIdentity(row)) return { path, baseRef: null, includeCopy: false };
  const defaultBranch = row.default_branch ?? '';
  const branch = baseBranch || (defaultBranch.trim() ? defaultBranch : null);
  const baseRef = branch && branch === defaultBranch && row.default_branch_remote
    ? 'refs/remotes/' + row.default_branch_remote + '/' + branch
    : branch;
  return { path, baseRef, includeCopy: baseRef !== null && includeCopy };
}

/* What one read of a Project's repositories says of a start: whether its
   repositories have checkouts on this computer (`remote` when one needs a
   clone, `failed` when the Project can't be read), the checkouts a Codex
   tab's launch reads Codex's config for, and whether a selected repository
   has a remote identity, which can supply a session worktree. `checkouts`
   holds only the paths desktop main takes (isCheckoutPath): the spawn alone
   reads the trust of any other. */
export interface RepositoryRead extends StartRepositories {
  readonly status: Exclude<RepositoryCheck, 'loading'>;
}

/* The base branch each selected repository names, by its resource id, as
   JSON, or undefined for a start that inherits the whole Project. */
function repositorySelection(repositories: readonly SelectedRepository[] | undefined): string | undefined {
  return repositories && JSON.stringify(repositories.map((repo): [string, string | null] => [repo.resource_id, repo.base_branch ?? null])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/* Reads the repositories of `projectId` that a start's `selection`
   (repositorySelection) names. An empty selection reads nothing and is
   ready. */
async function readRepositories(projectId: string, selection: string | undefined, includeCopy: boolean): Promise<RepositoryRead> {
  if (selection === '[]') return { status: 'ready', checkouts: NO_CHECKOUTS, hasSkillRepository: false };
  try {
    const project = await codingApi.project(projectId);
    const rows = projectResources(project).filter(row => row.kind === 'repository');
    const selected = selection === undefined ? null : new Map(JSON.parse(selection) as [string, string | null][]);
    const chosen = selected === null ? rows : rows.filter(row => selected.has(row.id));
    const remote = selected === null ? rows.some(row => !row.local_path?.trim())
      : [...selected.keys()].some(id => !rows.find(row => row.id === id)?.local_path?.trim());
    const checkouts = chosen.flatMap(row => {
      const path = row.local_path?.trim() ?? '';
      return isCheckoutPath(path) ? [repositoryCheckout(row, path, selected?.get(row.id) ?? null, includeCopy)] : [];
    });
    return { status: remote ? 'remote' : 'ready', checkouts, hasSkillRepository: chosen.some(hasRemoteIdentity) };
  } catch {
    return { status: 'failed', checkouts: NO_CHECKOUTS, hasSkillRepository: false };
  }
}

/* The repository check a start's card reads before its Start
   (useRepositoryCheck), read once, for a Start that no card sends, such as
   Auto's. A new item inherits the whole project; an existing opening
   supplies its exact selection, including [], with the base branch it names
   for each. */
export function readRepositoryCheck(projectId: string, repositories?: readonly SelectedRepository[], includeCopy = true): Promise<RepositoryRead> {
  return readRepositories(projectId, repositorySelection(repositories), includeCopy);
}

/* Whether the start's repositories have checkouts on this computer, and the
   checkouts a Codex tab's launch reads Codex's config for. `checkouts` comes
   from the newest read of this Project and selection, so a read again on
   focus keeps the last list until it answers; it is null before the first
   read answers. */
function useRepositoryCheck(projectId: string | null, revision: number, includeCopy: boolean, repositories?: readonly SelectedRepository[]): {
  status: RepositoryCheck;
  checkouts: readonly CodexCheckout[] | null;
  hasSkillRepository: boolean;
} {
  /* A new item inherits the whole project. An existing opening supplies its
     exact selection, including [], with the base branch it names for each. */
  const selection = repositorySelection(repositories);
  const [result, setResult] = useState<{
    id: string; selection?: string; revision: number; status: RepositoryCheck; checkouts: readonly CodexCheckout[]; hasSkillRepository: boolean;
  } | null>(null);
  useEffect(() => {
    if (!projectId || selection === '[]') return;
    let active = true;
    void readRepositories(projectId, selection, includeCopy).then(({ status, checkouts, hasSkillRepository }) => {
      if (active) setResult({ id: projectId, selection, revision, status, checkouts, hasSkillRepository });
    });
    return () => { active = false; };
  }, [projectId, selection, revision, includeCopy]);
  if (!projectId || selection === '[]') return { status: projectId ? 'ready' : 'loading', checkouts: NO_CHECKOUTS, hasSkillRepository: false };
  const sameRead = result?.id === projectId && result.selection === selection;
  return {
    status: sameRead && result.revision === revision ? result.status : 'loading',
    checkouts: sameRead ? result.checkouts : null,
    hasSkillRepository: sameRead && result.hasSkillRepository,
  };
}

// A row may be saved before the pending IPC reply arrives. Subscribe first
// and then read the current agents to cover both sides of that handoff.
export function usePendingAgent(sessionId: string | null, onConfirmed?: (agent: FactoryAgentInfo) => void) {
  const callback = useRef(onConfirmed);
  useLayoutEffect(() => { callback.current = onConfirmed; }, [onConfirmed]);
  const waiting = Boolean(onConfirmed);
  useLayoutEffect(() => {
    if (!sessionId || !waiting) return;
    let active = true;
    function show(agent: FactoryAgentInfo) {
      if (!active || agent.sessionId !== sessionId) return;
      active = false;
      callback.current?.(agent);
    }
    const unsubscribe = factoryLaunch.onOpened(show);
    factoryLaunch.agents().then(agents => agents.forEach(show)).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [sessionId, waiting]);
}

// Keep the originating click's navigation callback even after its card closes.
export function useLaunchOutcome(onStarted: (agent: FactoryAgentInfo) => void) {
  const [pending, setPending] = useState<{ sessionId: string; show: typeof onStarted } | null>(null);
  usePendingAgent(pending?.sessionId ?? null, pending ? agent => {
    setPending(null);
    pending.show(agent);
  } : undefined);
  return (result: LaunchResult) => {
    if (result.ok) onStarted(result.agent);
    else if (result.refusal.code === 'row_pending') setPending({ sessionId: result.refusal.sessionId, show: onStarted });
  };
}

/* The next-agent ask can carry one of these refusals from an earlier launch. */
type RecoveredRefusal = HeldSetup | SpawnChecks | AntonRefusal | { code: 'go_refused'; go: 'mindshub_cost_records_pending' };

interface HostedStartOptions extends Pick<StartCatalog, 'modelMeta'> {
  projectId: string | null;
  /* The agent the card starts, which some checks depend on. */
  flowAgent: FlowAgent;
  workKind?: WorkKind | null;
  /* An existing opening's exact repository selection, [] included, which the
     repository check reads alone; undefined checks the whole project. */
  repositories?: readonly SelectedRepository[];
  /* Whether the go copies each checkout's .worktreeinclude files into the
     worktree it makes there, as for every work item's agent. False for the
     coordinator's start, whose worktrees get no copy. */
  includeCopy?: boolean;
  /* The surface's pick. Its harness, Claude Code when it names none, decides
     the checks; a click sends it as this launch can run it
     (supportedStartPick), or as saved while `savedPick` holds. */
  pick: FactoryStartPick;
  /* Keeps Start off for a reason the caller shows, such as a taken branch name. */
  startOff?: boolean;
  /** A retry replays the original request. An approval can launch only its saved picks. */
  savedPick?: 'request' | 'approval';
  /* Whether the surface has what the start needs, beside the checks. */
  ready: boolean;
  /* False when the surface can't start anything yet, such as a coordinator's
     proposal of a later agent: it reads no memory, runs no checks and reads
     no project. */
  startable?: boolean;
  /* A hand-off's editable start line, which keeps Start off until it is a
     start line this harness takes. */
  startLine?: string;
  /* The folder the agent works in first, when the surface knows it: a
     next-agent ask's agent_folder (codexTrustCheckouts). */
  agentFolder?: AskAgentFolder | null;
  failureMessage: string;
  /* A refusal of a launch this surface didn't run, shown until a click
     replaces it: a setup refusal the caller recovered, the checks a Codex
     tab's spawn refused after an earlier go of the ask, Anton's refusal of
     that go, or a hosted cost hold. */
  heldRefusal?: RecoveredRefusal | null;
  /* Called when Retry reads the checks again, so the caller drops the spawn
     checks it passes as `heldRefusal`. */
  onReread?: () => void;
  /* The caller saw the settings file behind a config_unreadable refusal read
     again, so the refusal no longer shows. */
  settingsFixed?: boolean;
  onPendingConfirmed?: (agent: FactoryAgentInfo) => void;
  /* Takes the pick the click sends, and the checks it showed, which the
     caller puts in its launch options. null when the caller has nothing to
     show for the click, such as a start that found the agent already
     running. A Codex tab's click also names its repository checkouts, which
     the caller sends as LaunchOptions.codexCheckouts (launchHarness). */
  onStart: (pick: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
    shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]) => Promise<LaunchResult | null>;
}

export interface HostedStart {
  projectId: string | null;
  supported: boolean;
  engineSupported: boolean;
  /* Whether the sidecar runs the agent without a terminal. */
  service: boolean;
  busy: boolean;
  gate: LaunchGate;
  skillRead: ReturnType<typeof useSkillPreview>['read'];
  canLaunch: boolean;
  canStart: boolean;
  /* Checks for the current terminal, including any returned after the go. */
  checks: readonly LaunchCheck[] | null;
  refusal: LaunchRefusal | null;
  error: string;
  repoCheck: RepositoryCheck;
  /* False while a hand-off's edited start line is one this harness can't take. */
  validLine: boolean;
  /* Whether this Claude Code takes Ultracode at any effort; false until the
     checks answer. A surface that can't start runs no checks and shows its
     proposal as made, so it reads as flexible. */
  flexibleUltracode: boolean;
  /* The pick the surface shows and a click sends. */
  shownPick: FactoryStartPick;
  /* An approved go whose saved picks this launch can't run. */
  incompatibleApproval: boolean;
  /* The picked model's efforts wait on the model catalog. */
  waitingForCatalog: boolean;
  /* True from the click until its run ends, before `busy` renders. */
  inFlight: () => boolean;
  submit: (action?: SetupAction, retry?: boolean) => Promise<void>;
  reread: () => void;
}

export function useHostedStart({ projectId, flowAgent, workKind = null, repositories, includeCopy = true, pick, modelMeta, savedPick, ready, startOff, startable = true, startLine, agentFolder = null,
  failureMessage, heldRefusal, onReread, settingsFixed = false, onPendingConfirmed, onStart }: HostedStartOptions): HostedStart {
  const { t } = useTranslation('factory');
  const supported = factoryLaunch.supportsHostedClaude();
  const engineSupported = factoryLaunch.supportsEngine?.() === true;
  const service = isServiceHarness(pick.harness);
  const hosted: HostedHarness = pick.harness === 'codex_tab' ? 'codex_tab' : 'claude_code';
  const [revision, setRevision] = useState(0);
  const repositoryRead = useRepositoryCheck(startable ? projectId : null, revision, includeCopy, repositories);
  const repoCheck = repositoryRead.status;
  const preview = useSkillPreview(startable && projectId !== null, projectId, workKind, flowAgent, pick.harness ?? 'claude_code', revision);
  const hasDependencies = preview.supported;
  /* A Codex tab's checks read Codex's config for its checkouts, so they
     wait for the first read of the Project's. */
  const trustCheckouts = useMemo(() => codexTrustCheckouts(repositoryRead.checkouts, agentFolder), [repositoryRead.checkouts, agentFolder]);
  const checkouts = hosted === 'codex_tab' ? trustCheckouts : NO_CHECKOUTS;
  /* Some checks depend on the project the agent starts in and the agent,
     such as whether it gets a folder to load Cowork's skills and tools from.
     Where the sidecar serves skill dependencies, a terminal tab's checks
     also read the skills its selected repositories deliver; an older
     sidecar's are Claude Code's alone (startCheckContext). */
  const checkContext = startCheckContext({ projectId, flowAgent, harness: pick.harness, launchMode: pick.launch_mode,
    skillDependencies: hasDependencies, repositories: repositoryRead.checkouts === null ? null
      : { checkouts: repositoryRead.checkouts, hasSkillRepository: repositoryRead.hasSkillRepository } });
  const hostedChecks = useHostedPreflight(supported && startable && !service && checkouts !== null, hosted, checkouts ?? NO_CHECKOUTS, checkContext);
  const checks = service ? [] : hostedChecks;
  /* Preflight includes the exact version for every CLI older than 2.1.337.
     Earlier than 2.1.284, Ultracode only works through the xhigh effort flag. */
  const flexibleUltracode = !startable || (checks !== null && !checks.some(check =>
    check.code === 'claude_version_unread' || check.code === 'cli_missing' || check.code === 'sidecar_waiting'
    || (check.code === 'claude_below_2_1_337' && isOlderVersion(check.detail.version, FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION))));
  const finalPick = supportedStartPick(pick, modelMeta, flexibleUltracode);
  const incompatibleApproval = savedPick === 'approval' && finalPick !== pick;
  const waitingForCatalog = Boolean(pick.model && modelMeta?.modelsLoading && savedPick !== 'request');
  const shownPick = savedPick || !startable ? pick : finalPick;
  const [launchRefusal, setRefusal] = useState<LaunchRefusal | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const hostedFailure = launchRefusal?.code === 'mindshub_unavailable'
    || (launchRefusal?.code === 'go_refused' && launchRefusal.go === 'mindshub_cost_records_pending');
  /* Anton's refusal of a go is no refusal of another harness: a pick off
     Anton hides it, and Start sends that pick. */
  const offAnton = (shown: LaunchRefusal | null | undefined) => Boolean(shown && isAntonRefusal(shown)) && shownPick.harness !== 'anton';
  const lastRefusal = ((hostedFailure && shownPick.launch_mode !== 'mindshub') || offAnton(launchRefusal) ? null : launchRefusal)
    ?? (busy || offAnton(heldRefusal) ? null : heldRefusal ?? null);
  const refusal = settingsFixed && lastRefusal?.code === 'launch_failed' && lastRefusal.reason === 'config_unreadable' ? null : lastRefusal;
  /* A terminal can discover a check in its actual launch folder after the go.
     Keep it on that harness until Retry, replacing any earlier check with
     the same code. */
  const spawnChecks = !service && refusal?.code === 'spawn_checks'
    ? refusal.checks.filter(check => check.code === 'factory_plugin_disabled' ? hosted === 'claude_code' : hosted === 'codex_tab') : null;
  const shownChecks = spawnChecks?.length
    ? [...spawnChecks, ...(checks ?? []).filter(check => !spawnChecks.some(held => held.code === check.code))] : checks;
  const inFlight = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => { controller.abort(); };
  }, []);
  usePendingAgent(refusal?.code === 'row_pending' ? refusal.sessionId : null, onPendingConfirmed && (agent => {
    setRefusal(null);
    onPendingConfirmed(agent);
  }));
  const sample = useFactoryMemorySample(startable);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('anton:projects-changed', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('anton:projects-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  const gate = skillPreviewGate(shownChecks ? launchGate(shownChecks) : 'waiting', preview.read);
  const canLaunch = !busy && !incompatibleApproval && !waitingForCatalog && shellRunsHarness(pick.harness) && repoCheck === 'ready' && (gate === 'clear' || gate === 'warned');
  const validLine = startLine === undefined || validHandoffStartLine(startLine, pick.harness ?? 'claude_code');
  const startReady = ready && canLaunch && !startOff && validLine;
  const hostedRefused = shownPick.launch_mode === 'mindshub' && (refusal?.code === 'mindshub_unavailable'
    || (refusal?.code === 'go_refused' && refusal.go === 'mindshub_cost_records_pending'));
  const canStart = startReady && !hostedRefused;
  async function submit(action?: SetupAction, retry = false) {
    const signal = lifetime.current?.signal;
    const recoveringSetup = !!action && canLaunch && refusal?.code === 'setup_failed';
    if (!signal || signal.aborted || inFlight.current || (!canStart && !recoveringSetup && !(retry && startReady && hostedRefused))
      || (!action && refusal?.code === 'setup_failed')) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setRefusal(null);
    try {
      if (!shellRunsLaunchMode(shownPick.launch_mode)) {
        setRefusal({ code: 'mindshub_unavailable', reason: t('mindsHubLaunch.updateDesktop') });
        return;
      }
      let skillWarningRevision: string | null | undefined;
      if (preview.read.status === 'ready') {
        let fresh: FactorySkillPreview;
        try {
          fresh = await preview.readNow(signal);
        } catch {
          if (!signal.aborted) { setError(t('view.loadFailed', { ns: 'factorySkills' })); preview.reload(); }
          return;
        }
        if (signal.aborted) return;
        const seen = new Set(preview.read.value.warnings.map(warning => JSON.stringify(warning)));
        if (fresh.refusal || fresh.warnings.some(warning => needsSkillWarningConfirmation(warning) && !seen.has(JSON.stringify(warning)))) {
          setRevision(value => value + 1);
          return;
        }
        skillWarningRevision = fresh.warning_revision;
      }
      const warnings = shownChecks?.filter(check => check.level === 'warning') ?? [];
      const launchChecks: ShownChecks = {
        ...shownStartChecks(checkContext, shownPick.launch_mode, warnings),
        ...(skillWarningRevision && { skillWarningRevision }),
      };
      const shownCheckouts = checkouts ?? NO_CHECKOUTS;
      const result = await onStart(shownPick, sample?.level ?? null, signal, action, launchChecks,
        ...(shownCheckouts.length ? [shownCheckouts] as const : []));
      if (signal.aborted) return;
      if (result && !result.ok) {
        if (preview.supported && result.refusal.code === 'go_refused' && result.refusal.go === 'skill_warnings_changed') {
          // The approval is still live. Wait for the new graph before another click can use it.
          setRevision(value => value + 1);
          return;
        }
        setRefusal(result.refusal);
        if (result.refusal.code === 'go_refused' && (result.refusal.go === 'skill_missing' || result.refusal.go === 'skill_cycle')) preview.reload();
        if (result.refusal.code === 'checks') setHostedChecks(hosted, result.refusal.checks, shownCheckouts, checkContext);
      }
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof MindsHubCostRecordsPending) setRefusal({ code: 'go_refused', go: 'mindshub_cost_records_pending' });
      else if (cause instanceof StartSignInRequired && shownPick.launch_mode === 'mindshub') setRefusal({ code: 'mindshub_unavailable', reason: cause.message });
      else setError(cause instanceof StartRequestError ? cause.message : failureMessage);
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  const reread = () => { setRefusal(null); onReread?.(); refreshHostedChecks(checkContext); setRevision(value => value + 1); };
  return {
    projectId, supported, engineSupported, service, busy, gate, skillRead: preview.read, canLaunch, canStart, checks: shownChecks, refusal, error, repoCheck, validLine,
    flexibleUltracode, shownPick, incompatibleApproval, waitingForCatalog,
    inFlight: () => inFlight.current, submit, reread,
  };
}

/* A repository of the opening that isn't cloned on this Mac. Its own
   component, so only a surface that shows it reads the Project settings
   opener, which App's FactoryProjectSettingsProvider supplies. */
function CloneRepositoryNotice({ agent, projectId }: { agent: string; projectId: string }) {
  const { t } = useTranslation('factory');
  const openProjectSettings = useOpenFactoryProjectSettings();
  return <RefusalCard role="note" title={t('startBox.cloneTitle')} body={t('startBox.cloneBody', { agent })}
    action={{ label: t('branch.noRepository.settings'), onClick: () => openProjectSettings(projectId) }} />;
}

/* Why the start can't run, or why its last click started nothing. A
   hand-off's card names its agent in `handoffAgent`: a Codex engine hand-off
   shows none of the terminal tab's notes. */
export function HostedStartNotes({ start, agent, handoffAgent, onOwnSignIn }: { start: HostedStart; agent: string; handoffAgent?: string; onOwnSignIn?: () => void }) {
  const { t } = useTranslation('factory');
  const { projectId, supported, service, repoCheck, checks, refusal, canLaunch, error, submit, reread, incompatibleApproval, waitingForCatalog, validLine } = start;
  const tabNotes = handoffAgent === undefined ? start.shownPick.harness !== 'anton' : !service;
  return <>
    {/* A coordinator's card shows its start line read-only, so its note points
        to the hand-off's card, where the line can be edited. */}
    {!validLine && <p role="alert">{handoffAgent === undefined
      ? t('asks.proposalStartLineRefused', { agent }) : t('handoff.invalidStartLine')}</p>}
    {incompatibleApproval && checks && !waitingForCatalog && <p role="alert">{t('startBox.approvedPickUnavailable')}</p>}
    {!supported && tabNotes && <RefusalCard role="note" title={t('startBox.unsupported')} body={t('startBox.unsupportedBody')} />}
    {repoCheck === 'remote' && projectId && <CloneRepositoryNotice agent={agent} projectId={projectId} />}
    {repoCheck === 'failed' && <RefusalCard title={t('startBox.projectReadFailed')} body={t('startBox.projectReadFailedBody')}
      action={{ label: t('startBox.retry'), onClick: reread }} />}
    {/* No copy of the agent's Factory skills reaches a Codex tab yet, so the
        sidecar's start line names none there (skills_instruction in
        cowork-server's cowork/factory/starter_skills.py). */}
    {start.skillRead.status === 'unsupported' && supported && tabNotes && start.shownPick.harness === 'codex_tab'
      && <p className="factory-launch-checks__check">{t('launch.codexNoSkills', { agent })}</p>}
    <DependencyChecks read={start.skillRead} agent={agent} retry={reread}
      showRoleLines={!checks?.some(check => check.code === 'factory_plugin_disabled' || check.code === 'codex_skills_no_repository')} />
    {checks && supported && tabNotes && <LaunchChecks checks={checks} agent={agent} projectId={projectId ?? undefined} onRetry={reread} />}
    {/* Setup's Retry runs the repository setup again; any other refusal's
        Retry is the Start click again. The spawn's checks show with the
        checks above. */}
    {refusal && refusal.code !== 'checks' && refusal.code !== 'spawn_checks' && <LaunchRefusalNote refusal={refusal} agent={agent} harness={start.shownPick.harness} projectId={projectId ?? undefined}
      onRetry={canLaunch ? () => { void submit(refusal.code === 'setup_failed' ? 'retry' : undefined, true); } : undefined}
      onOwnSignIn={onOwnSignIn}
      onStartAnyway={canLaunch ? () => { void submit('start_anyway'); } : undefined} />}
    {error && <p role="alert">{error}</p>}
  </>;
}

interface HostedStartProps extends StartCatalog {
  projectId: string | null;
  repositories?: readonly SelectedRepository[];
  /* A next-agent ask's agent_folder, for a Codex tab's config check. */
  agentFolder?: AskAgentFolder | null;
  /* The agent's name as the card shows it, and the agent itself. */
  agent: string;
  flowAgent: FlowAgent;
  workKind?: WorkKind | null;
  pick: FactoryStartPick;
  onPick: (pick: FactoryStartPick) => void;
  ready: boolean;
  /* Keeps Start off for a reason the caller shows, such as a taken branch name. */
  startOff?: boolean;
  startable?: boolean;
  /* True when the sidecar runs this start on Claude Code alone, such as a
     coordinator's proposal. */
  claudeOnly?: boolean;
  freezeContext?: boolean;
  freezePick?: boolean;
  waitingForPrefill?: boolean;
  /** A retry replays the original request. An approval can launch only its saved picks. */
  savedPick?: 'request' | 'approval';
  children?: ReactNode;
  /* The Start box's context picks, such as the project and the kind. With
     them and no hand-off, the frame draws a body and a foot. */
  contextPills?: ReactNode;
  summary?: ReactNode;
  /* The Start box's tooltips: Start's says why Start is off and what else it
     starts, and the agent's picks' says where they came from. */
  startTip?: ReactNode;
  pickSource?: ReactNode;
  /* The picks the project's coordinator suggested that still hold, which
     the model and effort pills tag. */
  coordinatorTags?: CoordinatorTags;
  /* A hand-off's card: Start sits at the right of the picks row, Not now sits
     alone under the launch checks, and the edited start line must be one this
     harness takes. `suggested`: the picks the hand-off suggested, which the
     effort pill tags while the pick holds them. */
  handoff?: { flowAgent: string; onNotNow?: () => void; canDefer: boolean; startLine?: string; suggested?: SuggestedPick };
  /* What a card draws right under its frame, above the launch checks, so
     Start stays above it, such as a hand-off's folded summary. Details
     draws none. */
  underStart?: ReactNode;
  /* The start line a card sends with Start and shows read-only, such as a
     coordinator proposal's that starts a hand-off: it must be one this
     harness takes. */
  startLine?: string;
  failureMessage: string;
  onNewDraft?: () => void;
  onPendingConfirmed?: (agent: FactoryAgentInfo) => void;
  heldRefusal?: RecoveredRefusal | null;
  onReread?: () => void;
  settingsFixed?: boolean;
  onStart: (pick: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
    shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]) => Promise<LaunchResult | null>;
  /* A hand-off's card in Details: the checks sit in the Before tab, and the
     picks, each refusal's fix, Not now and Start in the action row at the
     popup's foot. */
  details?: StartDetails;
}

/* Whether Start can go now, for the row that shows the same Start as the
   popup: off while a refusal holds it, and how many refusals show. `failed`:
   a Start that ran failed, as when setup failed or the launch was refused
   for good (refusalFailsStart); its row shows an error, and Details shows
   the failure and its Retry. `antonRefusal`: the Anton refusal the surface
   shows, which the row names in place of the failure. */
export interface StartState {
  canStart: boolean;
  busy: boolean;
  refused: number;
  failed: boolean;
  antonRefusal: AntonRefusal | null;
}

export interface StartDetails {
  /* The Before tab shows; else `lead`, the Hand-off tab, shows. */
  showChecks: boolean;
  lead: ReactNode;
  onState: (state: StartState) => void;
}

/* The refusals the Before tab shows, each with its fix or none. */
function useRefusalRegistry(): [Map<string, RefusalAction | null>, RefusalRegistry] {
  const [refusals, setRefusals] = useState<Map<string, RefusalAction | null>>(() => new Map());
  const registry = useMemo<RefusalRegistry>(() => ({
    set: (id, fix) => setRefusals(current => new Map(current).set(id, fix)),
    remove: id => setRefusals(current => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    }),
  }), []);
  return [refusals, registry];
}

/* The fixes the popup's action row offers, one button per label, since two
   refusals can share a fix, such as Project settings. The button runs the
   action of the refusal that came last. */
function refusalFixes(refusals: ReadonlyMap<string, RefusalAction | null>): RefusalAction[] {
  const fixes = new Map<string, RefusalAction>();
  for (const fix of refusals.values()) if (fix) fixes.set(fix.label, fix);
  return [...fixes.values()];
}

export function HostedStartComposer({ projectId, repositories, agentFolder = null, agent, flowAgent, workKind, pick, onPick, ready, startOff, startable, claudeOnly = false, freezeContext,
  freezePick, waitingForPrefill, savedPick, children, contextPills, summary, startTip, pickSource, coordinatorTags, handoff, underStart, startLine, models, modelMeta,
  failureMessage, onStart, onNewDraft, onPendingConfirmed, heldRefusal, onReread, settingsFixed, details }: HostedStartProps) {
  const { t } = useTranslation('factory');
  /* A change of harness waits for Codex's models, and Start waits for it. */
  const [switching, setSwitching] = useState(false);
  const start = useHostedStart({
    projectId, flowAgent, workKind, repositories, agentFolder, pick, modelMeta, savedPick, ready, startOff: startOff || switching, startable, startLine: handoff?.startLine ?? startLine, failureMessage, heldRefusal,
    onReread, settingsFixed, onPendingConfirmed, onStart,
  });
  const { supported, engineSupported, busy, gate, canStart, refusal, error, submit } = start;
  /* Start names its tooltip's text as its description, for a screen reader,
     and the agent's picks name where they came from. With a tooltip, a
     turned-off Start stays focusable and hoverable (aria-disabled), so the
     keyboard and the pointer both open it. */
  const tipId = useId();
  const runsOnId = useId();
  const sourceId = useId();
  const startButton = (
    <Button type="button" className="factory-start__go" data-factory-start="" aria-keyshortcuts="Meta+Enter" variant="primary" size="sm" disabled={!canStart || refusal?.code === 'setup_failed'}
      focusableWhenDisabled={Boolean(startTip)} aria-describedby={startTip ? tipId : undefined} onClick={() => { void submit(); }}>
      {busy ? t('startBox.preparing') : gate === 'warned' ? t('launch.startAnyway') : t('startBox.start')}
      <kbd aria-hidden="true" className="ml-1 text-xs opacity-75">⌘↵</kbd>
    </Button>
  );
  const [refusals, registry] = useRefusalRegistry();
  const startNow = canStart && refusal?.code !== 'setup_failed';
  const reportState = useEffectEvent((state: StartState) => details?.onState(state));
  const refused = refusals.size;
  const failed = Boolean(error) || (refusal !== null && refusalFailsStart(refusal));
  const antonRefusal = refusal !== null && isAntonRefusal(refusal) ? refusal : null;
  useEffect(() => { reportState({ canStart: startNow, busy, refused, failed, antonRefusal }); }, [startNow, busy, refused, failed, antonRefusal]);
  // ⌘↵ from any control in the box starts the work; the box only catches the key as it bubbles.
  const startKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
      && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.preventDefault(); event.stopPropagation(); void submit();
    }
  };
  const startNotes = <HostedStartNotes start={start} agent={agent} handoffAgent={handoff?.flowAgent}
    onOwnSignIn={!busy && !freezePick && start.shownPick.launch_mode === 'mindshub' ? () => {
      start.reread();
      onPick({ ...start.shownPick, launch_mode: 'own_login' });
    } : undefined} />;
  const startPicks = <StartPicks agent={agent} pick={start.shownPick} onChange={onPick} onSwitching={setSwitching} supported={supported} engineSupported={!claudeOnly && engineSupported}
    codexTab={!claudeOnly} disabled={busy || Boolean(freezePick)} waitingForPrefill={waitingForPrefill} flexibleUltracode={start.flexibleUltracode}
    models={models} modelMeta={modelMeta} suggested={handoff?.suggested} coordinatorTags={coordinatorTags} />;
  if (details) return <RefusalRegistryContext value={registry}>
    <div role="presentation" className="factory-ask-details__start" onKeyDown={startKey}>
      <div className="factory-ask-details__panel" hidden={details.showChecks}>{details.lead}</div>
      <div className="factory-ask-details__panel factory-ask-details__checks" hidden={!details.showChecks}>
        {children && <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy || freezeContext}>{children}</fieldset>}
        {summary}
        {startNotes}
      </div>
      <div className="factory-ask-details__actions">
        <div className="factory-start__agent-picks factory-start__pick-group">
          {handoff && <span className="factory-start__runs-on">{t('handoff.runsOn', { agent })}</span>}
          {startPicks}
        </div>
        {/* The buttons wrap as one group, at the right, so Start ends the foot's last line. */}
        <div className="factory-ask-details__buttons">
          {refusalFixes(refusals).map(fix => <Button key={fix.label} type="button" size="sm" className="factory-ask-details__fix" onClick={fix.onClick}>{fix.label}</Button>)}
          {handoff?.onNotNow && <Button type="button" size="sm" variant="subtle" className="factory-start__not-now" disabled={busy || !handoff.canDefer}
            onClick={handoff.onNotNow}>{t('handoff.notNow')}</Button>}
          {startButton}
        </div>
      </div>
    </div>
  </RefusalRegistryContext>;
  /* The Start box is the surface that brings context picks, the project and
     the kind. A card brings none: a hand-off's, or a first agent's proposal. */
  const startBox = !handoff && Boolean(contextPills);
  return <RefusalRegistryContext value={null}><div role="presentation" className="flex flex-col gap-3" onKeyDown={startKey}>
    <ComposerFrame className={startBox ? 'factory-start__frame factory-start__frame--box p-3' : 'factory-start__frame p-3'}>
      {children && <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy || freezeContext}>{children}</fieldset>}
      {/* The Start box is a body and a foot at every width. The body's row holds the context
          picks under the text. The foot runs from edge to edge of the frame under a rule, and
          holds "Runs on", the agent's picks and Start at its right end. No pick shortens: the
          body's row wraps, and a narrow box wraps the foot as a hand-off's card wraps its row,
          with Start at the right of the last line.
          A card's picks keep one row with Start at its right end. A hand-off's picks start the
          row and wrap in a narrow card, as the boards draw them. Any other card's picks sit at
          the right, and move to a line of their own in a frame narrower than the board's row. */}
      {startBox ? <>
        <div className="factory-start__context">
          <fieldset className="factory-start__pick-group m-0 border-0 p-0" disabled={busy || freezeContext}>
            {contextPills}
          </fieldset>
        </div>
        <div className="factory-start__foot">
          {withTip(pickSource, <div role="group" aria-labelledby={runsOnId} aria-describedby={pickSource ? sourceId : undefined}
            className="factory-start__agent-picks factory-start__pick-group">
            <span id={runsOnId} className="factory-start__runs-on">{t('startBox.runsOn')}</span>
            {startPicks}
          </div>)}
          {pickSource && <span id={sourceId} hidden>{pickSource}</span>}
          {/* Start's tooltip opens above Start, flush with its right edge, as the board draws it. */}
          {startTip ? <Tooltip content={startTip} side="top" align="end" sideOffset={START_TIP_GAP} alignOffset={START_TIP_SHIFT}>{startButton}</Tooltip> : startButton}
          {startTip && <span id={tipId} hidden>{startTip}</span>}
        </div>
      </> : <div className={handoff ? 'factory-start__picks factory-start__picks--wrap' : 'factory-start__picks'}>
        {contextPills && <fieldset className="factory-start__pick-group m-0 border-0 p-0" disabled={busy || freezeContext}>
          {contextPills}
        </fieldset>}
        {!handoff && <span className="factory-start__spacer" aria-hidden="true" />}
        <div className="factory-start__agent-picks factory-start__pick-group">
          {handoff && <span className="factory-start__runs-on">{t('handoff.runsOn', { agent })}</span>}
          {startPicks}
        </div>
        {startButton}
      </div>}
    </ComposerFrame>
    {underStart}
    {handoff && <p className="factory-launch-checks__heading">{t('launch.before', { agent })}</p>}
    {summary}
    {startNotes}
    {handoff?.onNotNow && <div className="flex justify-end">
      <Button type="button" size="sm" className="factory-start__not-now" disabled={busy || !handoff.canDefer} onClick={handoff.onNotNow}>{t('handoff.notNow')}</Button>
    </div>}
    {onNewDraft && <div><Button type="button" variant="subtle" size="sm" disabled={busy}
      onClick={() => { if (!start.inFlight()) onNewDraft(); }}>{t('startBox.newDraft')}</Button></div>}
  </div></RefusalRegistryContext>;
}

/* Start's tooltip as Main-TryIt-a draws it: its foot 19 px over Start's top,
   and its right edge 19 px past Start's, 5 px past the box's. */
const START_TIP_GAP = 18;
const START_TIP_SHIFT = -19;

function withTip(tip: ReactNode, trigger: ReactElement) {
  return tip ? <Tooltip content={tip}>{trigger}</Tooltip> : trigger;
}
