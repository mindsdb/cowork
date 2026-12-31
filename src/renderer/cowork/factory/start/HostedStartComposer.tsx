import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { factoryLaunch, getPlatform, isIntelMac } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { isServiceHarness, type FactoryStartPick, type FlowAgent, type HostedHarness, type MemoryLevel, type WorkKind } from '../../../../shared/factory-contract';
import {
  isAntonRefusal, isCheckoutPath, type AntonRefusal, type CodexCheckout, type FactoryAgentInfo, type LaunchResult, type LaunchRefusal,
  type SetupAction,
} from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { isLongStartLine, validHandoffStartLine } from '../../../../shared/factory-start-line';
import { hasRemoteIdentity } from '../../../../shared/factory-worktree';
import { answerChord } from '../asks/AskRow';
import type { AskAgentFolder, SelectedRepository } from '../asks/types';
import { heldAnswer } from '../asks/useFactoryAsks';
import {
  refreshHostedChecks, seenWarnings, setHostedChecks, shownStartChecks, startCheckContext, useHostedPreflight, type ShownChecks, type StartRepositories,
} from './useHostedPreflight';
import { FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION, isOlderVersion } from '../../../../shared/factory-cli';
import { codingApi, projectResources, type RepositoryResource } from '../../code/api';
import { ComposerFrame } from '../../components/chat/ComposerFrame';
import Button from '../../components/ui/Button';
import { MoreMenu } from '../../components/ui/MoreMenu';
import { useKeysGiveWay } from '../../components/ui/useKeysGiveWay';
import { shortcut, shortcutAria, usesMacShortcuts } from '../../lib/shortcutLabel';
import { launchGate, LaunchChecks, LaunchRefusalNote, RefusalCard, RefusalRegistryContext, refusalFailsStart, type LaunchGate, type RefusalAction, type RefusalRegistry } from '../launch/LaunchChecks';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { useFactoryMemorySample } from '../useFactoryMemorySample';
import { hasClaudeAlias, startHarnessPath, supportedStartPick, StartPicks, type StartCatalog } from './StartPicks';
import { shellRunsHarness, shellRunsLaunchMode } from './startGate';
import type { HeldBy, StartRun } from './startRecord';
import type { SuggestedPick } from './suggestedPick';
import { MindsHubCostRecordsPending, RepositoryNotCloned, StartRequestError, StartSignInRequired } from './startRequest';
import { useSkillPreview, type SkillPreview } from '../skills/skillDependencies';
import { DependencyChecks, holdsStart, holdsUnseenWarning, skillPreviewGate } from '../skills/DependencyChecks';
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
   ready. A repository the Project no longer holds needs no clone: the sidecar
   leaves it out of the Start. */
async function readRepositories(projectId: string, selection: string | undefined, includeCopy: boolean): Promise<RepositoryRead> {
  if (selection === '[]') return { status: 'ready', checkouts: NO_CHECKOUTS, hasSkillRepository: false };
  try {
    const project = await codingApi.project(projectId);
    const rows = projectResources(project).filter(row => row.kind === 'repository');
    const selected = selection === undefined ? null : new Map(JSON.parse(selection) as [string, string | null][]);
    const chosen = selected === null ? rows : rows.filter(row => selected.has(row.id));
    const remote = chosen.some(row => !row.local_path?.trim());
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

const NO_CHECKS: readonly LaunchCheck[] = [];
const NO_REPOSITORIES: readonly string[] = [];

/* The skill preview's read, as the notes and the gate take it. */
export type SkillRead = ReturnType<typeof useSkillPreview>['read'];

interface StartReadsOptions {
  /* The start's Project, or null while the surface knows none. */
  projectId: string | null;
  flowAgent: FlowAgent;
  workKind: WorkKind | null;
  /* An existing opening's exact repository selection, [] included; undefined
     reads the whole project. */
  repositories?: readonly SelectedRepository[];
  /* Whether the go copies each checkout's .worktreeinclude files into the
     worktree it makes there. */
  includeCopy: boolean;
  /* Its harness, Claude Code when it names none, and its launch mode decide the checks. */
  pick: Pick<FactoryStartPick, 'harness' | 'launch_mode'>;
  agentFolder: AskAgentFolder | null;
  /* Off, it reads nothing. */
  enabled: boolean;
}

/* What a start shows before its click: whether its repositories are here, its
   launch checks and its agent's skill preview, read for the pick and again on
   focus and after a Project changed. A Start card reads them (useHostedStart),
   and so does a sign-off whose button starts the next agent
   (useNextAgentChecks), so both say the same of one start. */
export function useStartReads({ projectId, flowAgent, workKind, repositories, includeCopy, pick, agentFolder, enabled }: StartReadsOptions) {
  const supported = factoryLaunch.supportsHostedClaude();
  const service = isServiceHarness(pick.harness);
  const hosted: HostedHarness = pick.harness === 'codex_tab' ? 'codex_tab' : 'claude_code';
  const [revision, setRevision] = useState(0);
  const repositoryRead = useRepositoryCheck(enabled ? projectId : null, revision, includeCopy, repositories);
  const preview = useSkillPreview(enabled && projectId !== null, projectId, workKind, flowAgent, pick.harness ?? 'claude_code', revision);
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
    skillDependencies: preview.supported, repositories: repositoryRead.checkouts === null ? null
      : { checkouts: repositoryRead.checkouts, hasSkillRepository: repositoryRead.hasSkillRepository } });
  const hostedChecks = useHostedPreflight(supported && enabled && !service && checkouts !== null, hosted, checkouts ?? NO_CHECKOUTS, checkContext);
  const readAgain = useCallback(() => setRevision(value => value + 1), []);
  useEffect(() => {
    window.addEventListener('anton:projects-changed', readAgain);
    window.addEventListener('focus', readAgain);
    return () => {
      window.removeEventListener('anton:projects-changed', readAgain);
      window.removeEventListener('focus', readAgain);
    };
  }, [readAgain]);
  return {
    supported, service, hosted, repoCheck: repositoryRead.status, preview, checkouts, checkContext,
    /* Null until they answer. A harness the sidecar runs has none. */
    checks: service ? NO_CHECKS : hostedChecks,
    /* Reads the repositories and the skill preview again; `reread` the checks too. */
    readAgain, reread: () => { refreshHostedChecks(checkContext); readAgain(); },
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

/* Whether MindsHub refused the start, which a pick on the user's own sign-in
   doesn't meet. */
function mindsHubRefuses(refusal: LaunchRefusal): boolean {
  return refusal.code === 'mindshub_unavailable' || (refusal.code === 'go_refused' && refusal.go === 'mindshub_cost_records_pending');
}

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
     (supportedStartPick), or as saved while `approvedPick` holds. */
  pick: FactoryStartPick;
  /* Keeps Start off for a reason the caller shows, such as a taken branch name. */
  startOff?: boolean;
  /** `pick` is an approval's, which can launch only its saved picks. */
  approvedPick?: boolean;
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
     that go, a hosted cost hold, or what the hand-off's last start on
     another copy of its card ended on. */
  heldRefusal?: LaunchRefusal | null;
  /* The same for a start that got no launch. */
  heldError?: string | null;
  /* Another copy of the hand-off's card, or the window's sender, starts the
     agent now. */
  starting?: boolean;
  /* Called when Retry reads the checks again, so the caller drops the spawn
     checks it passes as `heldRefusal`. */
  onReread?: () => void;
  /* The caller saw the settings file behind a config_unreadable refusal read
     again, so the refusal no longer shows. */
  settingsFixed?: boolean;
  onPendingConfirmed?: (agent: FactoryAgentInfo) => void;
  /* Records the click's start on the pick it sends, and the launch warnings it
     goes past, before the click waits on anything, for a surface that starts a
     hand-off's agent (beginStart in startRecord.ts) or a first agent that makes
     a branch (beginFirstStart). Null while another start of the ask runs, and
     the click then sends nothing. The composer reports how the start ended. */
  onBegin?: (pick: FactoryStartPick, warnings: readonly LaunchCheck[]) => StartRun | null;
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
  /* This surface's own click started the agent. */
  submitting: boolean;
  gate: LaunchGate;
  skillRead: SkillRead;
  canLaunch: boolean;
  canStart: boolean;
  /* Checks for the current terminal, including any returned after the go. */
  checks: readonly LaunchCheck[] | null;
  /* The launch warnings this card's last click went past. */
  passed: readonly LaunchCheck[];
  refusal: LaunchRefusal | null;
  error: string;
  repoCheck: RepositoryCheck;
  /* The repositories the sidecar refused the last Start for, since they have
     no checkout on this computer. */
  notCloned: readonly string[];
  /* False while a hand-off's edited start line is one this harness can't take. */
  validLine: boolean;
  /* A terminal tab can't take the start line, because it is too long. */
  longLine: boolean;
  /* Whether Codex · MindsHub, whose limit is higher, takes the line as it is. */
  engineTakesLine: boolean;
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

export function useHostedStart({ projectId, flowAgent, workKind = null, repositories, includeCopy = true, pick, modelMeta, approvedPick = false, ready, startOff, startable = true, startLine, agentFolder = null,
  failureMessage, heldRefusal, heldError = null, starting = false, onReread, settingsFixed = false, onPendingConfirmed, onBegin, onStart }: HostedStartOptions): HostedStart {
  const { t } = useTranslation('factory');
  const engineSupported = factoryLaunch.supportsEngine?.() === true;
  const reads = useStartReads({ projectId, flowAgent, workKind, repositories, includeCopy, pick, agentFolder, enabled: startable });
  const { supported, service, hosted, repoCheck, preview, checkouts, checkContext, checks, readAgain } = reads;
  /* Preflight includes the exact version for every CLI older than 2.1.337.
     Earlier than 2.1.284, Ultracode only works through the xhigh effort flag. */
  const flexibleUltracode = !startable || (checks !== null && !checks.some(check =>
    check.code === 'claude_version_unread' || check.code === 'cli_missing' || check.code === 'sidecar_waiting'
    || (check.code === 'claude_below_2_1_337' && isOlderVersion(check.detail.version, FLEXIBLE_ULTRACODE_CLAUDE_CODE_VERSION))));
  const finalPick = supportedStartPick(pick, modelMeta, flexibleUltracode);
  const incompatibleApproval = approvedPick && finalPick !== pick;
  const personalAlias = pick.launch_mode !== 'mindshub' && hasClaudeAlias(pick);
  const waitingForCatalog = Boolean(pick.model && !personalAlias && modelMeta?.modelsLoading);
  const shownPick = approvedPick || !startable ? pick : finalPick;
  const [launchRefusal, setRefusal] = useState<LaunchRefusal | null>(null);
  const [ownError, setError] = useState('');
  const [notCloned, setNotCloned] = useState<readonly string[]>([]);
  /* The launch warnings this card's last click went past, for an ask that keeps no start record. */
  const [passed, setPassed] = useState(NO_CHECKS);
  const [submitting, setBusy] = useState(false);
  const busy = submitting || starting;
  /* What the last Start found holds for the repositories it was for, so a
     card that stays while they change drops it. */
  const selection = repositorySelection(repositories);
  const [startedFor, setStartedFor] = useState(selection);
  if (selection !== startedFor) {
    setStartedFor(selection);
    setRefusal(null);
    setError('');
    setNotCloned([]);
  }
  /* What this card's last Start ended on is over once any start of the ask
     begins, on another card too. The ask's record then says how that one ends. */
  const [wasStarting, setWasStarting] = useState(starting);
  if (starting !== wasStarting) {
    setWasStarting(starting);
    if (starting) {
      setRefusal(null);
      setError('');
      setNotCloned([]);
    }
  }
  const error = ownError || (busy || launchRefusal ? '' : heldError ?? '');
  /* Anton's refusal of a go is no refusal of another harness: a pick off
     Anton hides it, and Start sends that pick. */
  const stands = (shown: LaunchRefusal | null | undefined) => (shown && !(mindsHubRefuses(shown) && shownPick.launch_mode !== 'mindshub')
    && !(isAntonRefusal(shown) && shownPick.harness !== 'anton') ? shown : null);
  const lastRefusal = stands(launchRefusal) ?? (busy ? null : stands(heldRefusal));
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
    /* A clone changes the Project, so the last Start's refusal for it no longer holds. */
    const changed = () => setNotCloned([]);
    window.addEventListener('anton:projects-changed', changed);
    return () => window.removeEventListener('anton:projects-changed', changed);
  }, []);
  const gate = skillPreviewGate(shownChecks ? launchGate(shownChecks) : 'waiting', preview.read);
  const canLaunch = !busy && !incompatibleApproval && !waitingForCatalog && shellRunsHarness(pick.harness) && repoCheck === 'ready' && (gate === 'clear' || gate === 'warned');
  const validLine = startLine === undefined || validHandoffStartLine(startLine, pick.harness ?? 'claude_code');
  const longLine = startLine !== undefined && !service && isLongStartLine(startLine);
  const engineTakesLine = startLine !== undefined && validHandoffStartLine(startLine, 'codex_engine');
  const startReady = ready && canLaunch && !startOff && validLine;
  const hostedRefused = shownPick.launch_mode === 'mindshub' && refusal !== null && mindsHubRefuses(refusal);
  const canStart = startReady && !hostedRefused;
  async function submit(action?: SetupAction, retry = false) {
    const signal = lifetime.current?.signal;
    const recoveringSetup = !!action && canLaunch && refusal?.code === 'setup_failed';
    if (!signal || signal.aborted || inFlight.current || (!canStart && !recoveringSetup && !(retry && startReady && hostedRefused))
      || (!action && refusal?.code === 'setup_failed')) return;
    const warnings = shownChecks?.filter(check => check.level === 'warning') ?? [];
    const run = onBegin?.(shownPick, warnings);
    if (run === null) return;
    setPassed(warnings);
    /* What the record names when the click ends with no launch's result. */
    let held: HeldBy = { by: 'not_sent' };
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotCloned([]);
    setRefusal(null);
    try {
      if (!shellRunsLaunchMode(shownPick.launch_mode)) {
        setRefusal({ code: 'mindshub_unavailable', reason: t('mindsHubLaunch.updateDesktop') });
        held = { by: 'gate', hold: 'shell' };
        return;
      }
      let skillWarningRevision: string | null | undefined;
      if (preview.read.status === 'ready') {
        let fresh: SkillPreview;
        try {
          fresh = await preview.readNow(signal);
        } catch {
          if (!signal.aborted) {
            held = { by: 'read_failed' };
            setError(t('view.loadFailed', { ns: 'factorySkills' }));
            preview.reload();
          }
          return;
        }
        if (signal.aborted) return;
        if (fresh.refusal || holdsUnseenWarning(preview.read.value, fresh)) {
          held = { by: 'skills', gate: fresh.refusal ? 'refused' : holdsStart(preview.read.value) ? 'changed' : 'warned' };
          readAgain();
          return;
        }
        skillWarningRevision = fresh.warning_revision;
      }
      const launchChecks: ShownChecks = {
        ...shownStartChecks(checkContext, shownPick.launch_mode, warnings),
        ...(skillWarningRevision && { skillWarningRevision }),
      };
      const shownCheckouts = checkouts ?? NO_CHECKOUTS;
      const result = await onStart(shownPick, sample?.level ?? null, signal, action, launchChecks,
        ...(shownCheckouts.length ? [shownCheckouts] as const : []));
      run?.ended(result ?? undefined);
      if (signal.aborted) return;
      if (result && !result.ok) {
        if (preview.supported && result.refusal.code === 'go_refused' && result.refusal.go === 'skill_warnings_changed') {
          // The approval is still live. Wait for the new graph before another click can use it.
          readAgain();
          return;
        }
        /* The hand-off's record says that its start runs elsewhere, for as long as it does. */
        if (!run?.keepsEnd || result.refusal.code !== 'launch_running') setRefusal(result.refusal);
        if (result.refusal.code === 'go_refused' && (result.refusal.go === 'skill_missing' || result.refusal.go === 'skill_cycle')) preview.reload();
        if (result.refusal.code === 'checks') setHostedChecks(hosted, result.refusal.checks, shownCheckouts, checkContext);
      }
    } catch (cause) {
      held = heldAnswer(cause);
      if (signal.aborted) return;
      if (cause instanceof MindsHubCostRecordsPending) setRefusal({ code: 'go_refused', go: 'mindshub_cost_records_pending' });
      else if (cause instanceof StartSignInRequired && shownPick.launch_mode === 'mindshub') setRefusal({ code: 'mindshub_unavailable', reason: cause.message });
      else if (cause instanceof RepositoryNotCloned && cause.repositories.length > 0) {
        setNotCloned(cause.repositories);
        readAgain();
      } else setError(cause instanceof StartRequestError ? cause.message : failureMessage);
    } finally {
      run?.held(held);
      inFlight.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  const reread = () => { setRefusal(null); onReread?.(); reads.reread(); };
  return {
    projectId, supported, engineSupported, service, busy, submitting, gate, skillRead: preview.read, canLaunch, canStart, checks: shownChecks, passed, refusal, error, repoCheck, notCloned, validLine, longLine, engineTakesLine,
    flexibleUltracode, shownPick, incompatibleApproval, waitingForCatalog,
    inFlight: () => inFlight.current, submit, reread,
  };
}

/* A repository of the opening that isn't cloned on this computer, named when the
   sidecar refused the Start for it. Its own component, so only a surface
   that shows it reads the Project settings opener, which App's
   FactoryProjectSettingsProvider supplies. */
function CloneRepositoryNotice({ agent, projectId, notCloned }: { agent: string; projectId: string; notCloned: readonly string[] }) {
  const { t } = useTranslation('factory');
  const openProjectSettings = useOpenFactoryProjectSettings();
  return <RefusalCard role="note" title={t('startBox.cloneTitle')}
    body={notCloned.length > 0 ? t('startBox.cloneBodyNamed', { agent, repositories: notCloned.join(', ') }) : t('startBox.cloneBody', { agent })}
    action={{ label: t('branch.noRepository.settings'), onClick: () => openProjectSettings(projectId) }} />;
}

/* Names the computer whose shell runs no terminal tabs. */
function unsupportedTitle(): string {
  if (getPlatform() === 'win32') return 'startBox.unsupportedWindows';
  return isIntelMac() ? 'startBox.unsupportedIntelMac' : 'startBox.unsupported';
}

/* What a start's own reads say before its click (useStartReads): a repository
   with no clone here, a Project Cowork couldn't read, the skill preview and
   the launch checks, each with its fix. A Start card shows them among its
   notes, and a sign-off under its buttons (NextAgentNotes). */
export function StartReadNotes({ projectId, agent, pick, servicePicks = true, signOff = false, supported, tabNotes, repoCheck, notCloned = NO_REPOSITORIES, skillRead, showRoleLines, checks, reread, children }: {
  projectId: string | null;
  agent: string;
  pick: Pick<FactoryStartPick, 'harness' | 'launch_mode'>;
  /* False where the picks beside the notes offer no Codex · MindsHub or
     Anton, so the refusal of a terminal pick doesn't point to them. */
  servicePicks?: boolean;
  /* A sign-off's pick sits on its card, not under Agents. */
  signOff?: boolean;
  supported: boolean;
  /* Whether the start runs in a terminal tab, whose notes alone these are. */
  tabNotes: boolean;
  repoCheck: RepositoryCheck;
  notCloned?: readonly string[];
  skillRead: SkillRead;
  /* Whether the agent's own skills are named too, which hold no start. */
  showRoleLines: boolean;
  checks: readonly LaunchCheck[] | null;
  reread: () => void;
  /* What the surface adds before the skill preview. */
  children?: ReactNode;
}) {
  const { t } = useTranslation('factory');
  return <>
    {!supported && !isServiceHarness(pick.harness) && <RefusalCard role="note" title={t(unsupportedTitle())}
      body={t(!servicePicks || factoryLaunch.supportsEngine?.() !== true ? 'startBox.unsupportedOnlyBody' : signOff ? 'startBox.unsupportedSignOffBody' : 'startBox.unsupportedBody',
        { pick: t('harnessMenu.' + startHarnessPath(pick)), agent })} />}
    {(repoCheck === 'remote' || notCloned.length > 0) && projectId && <CloneRepositoryNotice agent={agent} projectId={projectId} notCloned={notCloned} />}
    {repoCheck === 'failed' && <RefusalCard title={t('startBox.projectReadFailed')} body={t('startBox.projectReadFailedBody')}
      action={{ label: t('startBox.retry'), onClick: reread }} />}
    {children}
    <DependencyChecks read={skillRead} agent={agent} retry={reread} showRoleLines={showRoleLines} />
    {checks && supported && tabNotes && <LaunchChecks checks={checks} agent={agent} projectId={projectId ?? undefined} onRetry={reread} />}
  </>;
}

/* Why the start can't run, or why its last click started nothing. A
   hand-off's card names its agent in `handoffAgent`: a Codex engine hand-off
   shows none of the terminal tab's notes. `servicePicks` is false where the
   picks beside the notes offer no Codex · MindsHub or Anton, so the refusal of
   a terminal pick doesn't point to them. */
export function HostedStartNotes({ start, agent, handoffAgent, servicePicks = true, onOwnSignIn }: {
  start: HostedStart; agent: string; handoffAgent?: string; servicePicks?: boolean; onOwnSignIn?: () => void;
}) {
  const { t } = useTranslation('factory');
  const { projectId, supported, service, repoCheck, notCloned, checks, refusal, canLaunch, error, submit, reread, incompatibleApproval, waitingForCatalog, validLine, longLine, engineTakesLine } = start;
  const tabNotes = handoffAgent === undefined ? start.shownPick.harness !== 'anton' : !service;
  return <>
    {/* A coordinator's card shows its start line read-only, so its note points
        to the hand-off's card, where the line can be edited. */}
    {!validLine && <p role="alert">{longLine ? t(servicePicks && engineTakesLine && factoryLaunch.supportsEngine?.() === true ? 'handoff.startLineTooLong' : 'handoff.startLineTooLongOnly') : handoffAgent === undefined
      ? t('asks.proposalStartLineRefused', { agent }) : t('handoff.invalidStartLine')}</p>}
    {incompatibleApproval && checks && !waitingForCatalog && <p role="alert">{t('startBox.approvedPickUnavailable')}</p>}
    <StartReadNotes projectId={projectId} agent={agent} pick={start.shownPick} servicePicks={servicePicks} supported={supported} tabNotes={tabNotes} repoCheck={repoCheck} notCloned={notCloned}
      skillRead={start.skillRead} checks={checks} reread={reread}
      showRoleLines={!checks?.some(check => check.code === 'factory_plugin_disabled' || check.code === 'codex_skills_no_repository')}>
      {/* No copy of the agent's Factory skills reaches a Codex tab yet, so the
          sidecar's start line names none there (skills_instruction in
          cowork-server's cowork/factory/starter_skills.py). */}
      {start.skillRead.status === 'unsupported' && supported && tabNotes && start.shownPick.harness === 'codex_tab'
        && <p className="factory-launch-checks__check">{t('launch.codexNoSkills', { agent })}</p>}
    </StartReadNotes>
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
  freezePick?: boolean;
  /** `pick` is an approval's, which can launch only its saved picks. */
  approvedPick?: boolean;
  children?: ReactNode;
  summary?: ReactNode;
  /* A hand-off's card: Start sits at the right of the picks row, Not now sits
     alone under the launch checks, and the edited start line must be one this
     harness takes. `suggested`: the picks the hand-off suggested, which the
     effort pill tags while the pick holds them. */
  handoff?: { flowAgent: string; onNotNow?: () => void; canDefer: boolean; deferWaits?: string; startLine?: string; suggested?: SuggestedPick };
  /* What a card draws right under its frame, above the launch checks, so
     Start stays above it, such as a hand-off's folded summary. Details
     draws none. */
  underStart?: ReactNode;
  /* The start line a card sends with Start and shows read-only, such as a
     coordinator proposal's that starts a hand-off: it must be one this
     harness takes. */
  startLine?: string;
  failureMessage: string;
  onPendingConfirmed?: (agent: FactoryAgentInfo) => void;
  heldRefusal?: LaunchRefusal | null;
  heldError?: string | null;
  starting?: boolean;
  /* The start's failure names Retry as the click to try again, so Start reads so. */
  retries?: boolean;
  /* The launch warnings the person's last start of the ask went past. A row's
     Start opens the checks for any other. */
  accepted?: readonly LaunchCheck[];
  /* The start that failed got past the card's warnings, so its button stays
     Retry, as the words over it name it, until the card shows a new one. */
  pastWarnings?: boolean;
  onReread?: () => void;
  settingsFixed?: boolean;
  onBegin?: HostedStartOptions['onBegin'];
  onStart: (pick: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
    shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]) => Promise<LaunchResult | null>;
  /* The checks ask for something Start needs (StartState). */
  asks?: boolean;
  /* A hand-off's card in Details: the checks sit in the Before tab, and the
     picks, the first refusal's fix or Not now, Start and a ⋯ menu with the
     rest in the action row at the popup's foot. */
  details?: StartDetails;
}

/* Whether Start can go now, for the row that shows the same Start as the
   popup: off while a refusal holds it, and how many refusals show. `failed`:
   a Start that ran failed, as when setup failed or the launch was refused
   for good (refusalFailsStart); its row shows an error, and Details shows
   the failure and its Retry. `antonRefusal`: the Anton refusal the surface
   shows, which the row names in place of the failure. `confirms`: a skill
   warning, or a launch warning the person hasn't gone past for this ask, waits
   for their confirmation. The row doesn't list the warnings, so its Start
   opens the checks instead of starting. `asks`: the card asks for
   something Start needs, such as a repository, which is no refusal. */
export interface StartState {
  canStart: boolean;
  asks: boolean;
  confirms: boolean;
  busy: boolean;
  refused: number;
  failed: boolean;
  /* A check didn't read, so Start is off until the card's own Retry reads it again. */
  unread: boolean;
  antonRefusal: AntonRefusal | null;
  /* The settings file behind a config_unreadable refusal reads again. */
  settingsFixed: boolean;
}

export interface StartDetails {
  /* The Before tab shows; else `lead`, the Hand-off tab, shows. */
  showChecks: boolean;
  /* Opens the Before tab, where `lead` can hide it. */
  onShowChecks?: () => void;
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

export function HostedStartComposer({ projectId, repositories, agentFolder = null, agent, flowAgent, workKind, pick, onPick, ready, startOff, startable, claudeOnly = false,
  freezePick, approvedPick, children, summary, handoff, underStart, startLine, models, modelMeta,
  failureMessage, onBegin, onStart, onPendingConfirmed, heldRefusal, heldError, starting, retries = false, accepted = NO_CHECKS, pastWarnings = false, onReread, settingsFixed = false, details, asks = false }: HostedStartProps) {
  const { t } = useTranslation('factory');
  /* A change of harness waits for Codex's models, and Start waits for it. */
  const [switching, setSwitching] = useState(false);
  const [picksRow, setPicksRow] = useState<HTMLElement | null>(null);
  const keysOut = useKeysGiveWay(picksRow) ? '' : undefined;
  const start = useHostedStart({
    projectId, flowAgent, workKind, repositories, agentFolder, pick, modelMeta, approvedPick, ready, startOff: startOff || switching, startable, startLine: handoff?.startLine ?? startLine, failureMessage, heldRefusal, heldError, starting,
    onReread, settingsFixed, onPendingConfirmed, onBegin, onStart,
  });
  const { supported, engineSupported, busy, gate, canStart, refusal, error, submit } = start;
  const warnings = start.checks?.filter(check => check.level === 'warning') ?? NO_CHECKS;
  const newWarnings = warnings.length > seenWarnings([...accepted, ...start.passed], warnings).length;
  const confirms = newWarnings || (start.skillRead.status === 'ready' && holdsStart(start.skillRead.value));
  /* While the Hand-off tab hides a warning that waits for a confirmation, Start and each refusal's fix, which can be a
     Retry, open the warning's tab. */
  const showWarning = confirms && details && !details.showChecks ? details.onShowChecks : undefined;
  const pressStart = showWarning ?? (() => { void submit(); });
  const startButton = (
    <Button type="button" className="factory-start__go" data-factory-start="" aria-keyshortcuts={shortcutAria('Enter')} variant="primary" size="sm" disabled={!canStart || refusal?.code === 'setup_failed'}
      focusableWhenDisabled={busy} onClick={pressStart}>
      {busy ? t('startBox.preparing') : gate === 'warned' && !showWarning && (newWarnings || !pastWarnings) ? t('launch.startAnyway') : retries ? t('asks.rows.retry') : t('startBox.start')}
      <kbd aria-hidden="true" className="ml-1 text-xs opacity-75">{shortcut('↵')}</kbd>
    </Button>
  );
  const [refusals, registry] = useRefusalRegistry();
  const startNow = canStart && refusal?.code !== 'setup_failed';
  const reportState = useEffectEvent((state: StartState) => details?.onState(state));
  const refused = refusals.size;
  const failed = Boolean(error) || (refusal !== null && refusalFailsStart(refusal));
  const unread = start.checks?.some(check => check.code === 'sidecar_waiting') ?? false;
  const antonRefusal = refusal !== null && isAntonRefusal(refusal) ? refusal : null;
  useEffect(() => {
    reportState({ canStart: startNow, asks, confirms, busy, refused, failed, unread, antonRefusal, settingsFixed });
  }, [startNow, asks, confirms, busy, refused, failed, unread, antonRefusal, settingsFixed]);
  // ⌘↵ from any control in the card starts the work; the card only catches the key as it bubbles.
  const startKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' && answerChord(event, usesMacShortcuts()) && !event.altKey && !event.shiftKey
      && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.preventDefault(); event.stopPropagation(); pressStart();
    }
  };
  const startNotes = <HostedStartNotes start={start} agent={agent} handoffAgent={handoff?.flowAgent} servicePicks={!claudeOnly && !freezePick}
    onOwnSignIn={!busy && !freezePick && start.shownPick.launch_mode === 'mindshub' ? () => {
      start.reread();
      onPick({ ...start.shownPick, launch_mode: 'own_login' });
    } : undefined} />;
  const startPicks = <StartPicks agent={agent} pick={start.shownPick} onChange={onPick} onSwitching={setSwitching} supported={supported} engineSupported={!claudeOnly && engineSupported}
    codexTab={!claudeOnly} disabled={busy || Boolean(freezePick)} flexibleUltracode={start.flexibleUltracode}
    models={models} modelMeta={modelMeta} suggested={handoff?.suggested} />;
  /* Details' foot holds two buttons: the first refusal's fix, or Not now with none, then Start. The ⋯ menu holds the rest. */
  const [fix, ...otherFixes] = refusalFixes(refusals).map(({ label, onClick }) => ({ label, onClick: showWarning ?? onClick }));
  const notNow = handoff?.onNotNow ? { label: t('handoff.notNow'), disabled: busy || !handoff.canDefer,
    offReason: busy ? t('agentStart.offWhile', { agent }) : handoff.deferWaits, onClick: handoff.onNotNow } : null;
  if (details) return <RefusalRegistryContext value={registry}>
    <div role="presentation" className="factory-ask-details__start" onKeyDown={startKey}>
      <div className="factory-ask-details__panel" hidden={details.showChecks}>{details.lead}</div>
      <div className="factory-ask-details__panel factory-ask-details__checks" hidden={!details.showChecks}>
        {children && <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy}>{children}</fieldset>}
        {summary}
        {startNotes}
      </div>
      {/* Details covers the page, whose stage row says it aloud otherwise. */}
      <p role="status" className="sr-only">{start.submitting ? t('workItemPage.draft.starting', { agent, ns: 'factoryInbox' }) : ''}</p>
      <div ref={setPicksRow} className="factory-ask-details__actions" data-keys-out={keysOut}>
        <div className="factory-start__agent-picks factory-start__pick-group">
          {handoff && <span className="factory-start__runs-on">{t('handoff.runsOn', { agent })}</span>}
          {startPicks}
        </div>
        {/* The buttons wrap as one group, at the right, so Start ends the foot's last line. */}
        <div className="factory-ask-details__buttons">
          {fix ? <Button type="button" size="sm" className="factory-ask-details__fix" onClick={fix.onClick}>{fix.label}</Button>
            : notNow && <Button type="button" size="sm" variant="subtle" disabled={notNow.disabled} title={notNow.disabled ? notNow.offReason : undefined} onClick={notNow.onClick}>{notNow.label}</Button>}
          {startButton}
          <MoreMenu side="top" items={[...otherFixes, fix && notNow]} />
        </div>
      </div>
    </div>
  </RefusalRegistryContext>;
  return <RefusalRegistryContext value={null}><div role="presentation" className="flex flex-col gap-3" onKeyDown={startKey}>
    <ComposerFrame className="factory-start__frame p-3">
      {children && <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy}>{children}</fieldset>}
      {/* A card's picks keep one row with Start at its right end. A hand-off's picks start the row and
          wrap in a narrow card, as the boards draw them. Any other card's picks sit at the right, and
          move to a line of their own in a frame narrower than the board's row. */}
      <div ref={setPicksRow} className={handoff ? 'factory-start__picks factory-start__picks--wrap' : 'factory-start__picks'} data-keys-out={keysOut}>
        {!handoff && <span className="factory-start__spacer" aria-hidden="true" />}
        <div className="factory-start__agent-picks factory-start__pick-group">
          {handoff && <span className="factory-start__runs-on">{t('handoff.runsOn', { agent })}</span>}
          {startPicks}
        </div>
        {startButton}
      </div>
    </ComposerFrame>
    {underStart}
    {handoff && <p className="factory-launch-checks__heading">{t('launch.before', { agent })}</p>}
    {summary}
    {startNotes}
    {handoff?.onNotNow && <div className="flex justify-end">
      <Button type="button" size="sm" disabled={busy || !handoff.canDefer} title={notNow?.disabled ? notNow.offReason : undefined} onClick={handoff.onNotNow}>{t('handoff.notNow')}</Button>
    </div>}
  </div></RefusalRegistryContext>;
}
