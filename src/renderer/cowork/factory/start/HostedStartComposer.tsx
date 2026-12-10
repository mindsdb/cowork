import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import type { FactoryStartPick, FlowAgent, MemoryLevel } from '../../../../shared/factory-contract';
import type { HeldSetup, FactoryAgentInfo, LaunchResult, LaunchRefusal, SetupAction } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { validHandoffStartLine } from '../../../../shared/factory-start-line';
import { refreshHostedChecks, setHostedChecks, useHostedPreflight, type ShownChecks } from './useHostedPreflight';
import { isOlderVersion } from '../../../../shared/factory-cli';
import { codingApi, projectResources } from '../../code/api';
import { ComposerFrame } from '../../components/chat/ComposerFrame';
import Button from '../../components/ui/Button';
import { launchGate, LaunchChecks, LaunchRefusalNote, RefusalCard, type LaunchGate } from '../launch/LaunchChecks';
import { useOpenFactoryProjectSettings } from '../projectSettings/FactoryProjectSettings';
import { useFactoryMemorySample } from '../useFactoryMemorySample';
import { StartPicks, supportedStartPick, type StartCatalog } from './StartPicks';
import { StartRequestError } from './startRequest';
import './start-box.css';

export type RepositoryCheck = 'ready' | 'remote' | 'loading' | 'failed';

function useRepositoryCheck(projectId: string | null, revision: number, repositories?: readonly { resource_id: string }[]): RepositoryCheck {
  // A new item inherits the whole project. An existing opening supplies its exact selection, including [].
  const selection = repositories && JSON.stringify(repositories.map(repo => repo.resource_id).sort());
  const [result, setResult] = useState<{ id: string; selection?: string; revision: number; status: RepositoryCheck } | null>(null);
  useEffect(() => {
    if (!projectId || selection === '[]') return;
    let active = true;
    codingApi.project(projectId).then(project => {
      const rows = projectResources(project).filter(row => row.kind === 'repository');
      const remote = selection === undefined ? rows.some(row => !row.local_path?.trim())
        : (JSON.parse(selection) as string[]).some(id => !rows.find(row => row.id === id)?.local_path?.trim());
      if (active) setResult({ id: projectId, selection, revision, status: remote ? 'remote' : 'ready' });
    }).catch(() => { if (active) setResult({ id: projectId, selection, revision, status: 'failed' }); });
    return () => { active = false; };
  }, [projectId, selection, revision]);
  if (projectId && selection === '[]') return 'ready';
  return result?.id === projectId && result?.revision === revision && result.selection === selection ? result.status : 'loading';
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

/* What starts an agent from a click: the checks before it, the project's
   repositories, and the click's own run, held off while one runs. A Codex
   engine start runs none of Claude Code's checks. */
interface HostedStartOptions extends Pick<StartCatalog, 'modelMeta'> {
  projectId: string | null;
  /* The agent the card starts, which some checks depend on. */
  flowAgent: FlowAgent;
  /* An existing opening's exact repository selection, [] included, which the
     repository check reads alone; undefined checks the whole project. */
  repositories?: readonly { resource_id: string }[];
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
  failureMessage: string;
  /* A setup refusal the caller recovered, shown until a click replaces it. */
  heldRefusal?: HeldSetup | null;
  /* The caller saw the settings file behind a config_unreadable refusal read
     again, so the refusal no longer shows. */
  settingsFixed?: boolean;
  onPendingConfirmed?: (agent: FactoryAgentInfo) => void;
  /* Takes the pick the click sends, and the checks it showed, which the
     caller puts in its launch options. null when the caller has nothing to
     show for the click, such as a start that found the agent already running. */
  onStart: (pick: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
    shownChecks: ShownChecks) => Promise<LaunchResult | null>;
}

export interface HostedStart {
  projectId: string | null;
  supported: boolean;
  engineSupported: boolean;
  /* Whether the pick runs on the Codex engine. */
  engine: boolean;
  busy: boolean;
  gate: LaunchGate;
  canLaunch: boolean;
  canStart: boolean;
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
  submit: (action?: SetupAction) => Promise<void>;
  reread: () => void;
}

export function useHostedStart({ projectId, flowAgent, repositories, pick, modelMeta, savedPick, ready, startOff, startable = true, startLine, failureMessage,
  heldRefusal, settingsFixed = false, onPendingConfirmed, onStart }: HostedStartOptions): HostedStart {
  const supported = factoryLaunch.supportsHostedClaude();
  const engineSupported = factoryLaunch.supportsEngine?.() === true;
  const engine = pick.harness === 'codex_engine';
  const [revision, setRevision] = useState(0);
  /* Some checks depend on the project the agent starts in and the agent,
     such as whether it gets a folder to load Cowork's skills and tools from.
     A Codex engine start runs none of Claude Code's checks. */
  const checkContext = projectId && !engine ? { projectId, flowAgent } : undefined;
  const hostedChecks = useHostedPreflight(supported && startable && !engine, checkContext);
  const checks = engine ? [] : hostedChecks;
  /* Preflight includes the exact version for every CLI older than 2.1.337.
     Earlier than 2.1.284, Ultracode only works through the xhigh effort flag. */
  const flexibleUltracode = !startable || (checks !== null && !checks.some(check =>
    check.code === 'claude_version_unread' || check.code === 'cli_missing' || check.code === 'sidecar_waiting'
    || (check.code === 'claude_below_2_1_337' && isOlderVersion(check.detail.version, '2.1.284'))));
  const finalPick = supportedStartPick(pick, modelMeta, flexibleUltracode);
  const incompatibleApproval = savedPick === 'approval' && finalPick !== pick;
  const waitingForCatalog = Boolean(pick.model && modelMeta?.modelsLoading && savedPick !== 'request');
  const shownPick = savedPick || !startable ? pick : finalPick;
  const [launchRefusal, setRefusal] = useState<LaunchRefusal | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lastRefusal = launchRefusal ?? (busy ? null : heldRefusal ?? null);
  const refusal = settingsFixed && lastRefusal?.code === 'launch_failed' && lastRefusal.reason === 'config_unreadable' ? null : lastRefusal;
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
  const repoCheck = useRepositoryCheck(startable ? projectId : null, revision, repositories);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('anton:projects-changed', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener('anton:projects-changed', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  const gate = checks ? launchGate(checks) : 'waiting';
  const canLaunch = !busy && !incompatibleApproval && !waitingForCatalog && (engine ? engineSupported : supported) && repoCheck === 'ready' && (gate === 'clear' || gate === 'warned');
  const validLine = startLine === undefined || validHandoffStartLine(startLine, engine);
  const canStart = ready && canLaunch && !startOff && validLine;
  async function submit(action?: SetupAction) {
    const signal = lifetime.current?.signal;
    const recoveringSetup = !!action && canLaunch && refusal?.code === 'setup_failed';
    if (!signal || signal.aborted || inFlight.current || (!canStart && !recoveringSetup)
      || (!action && refusal?.code === 'setup_failed')) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setRefusal(null);
    try {
      const warnings = checks?.filter(check => check.level === 'warning') ?? [];
      const shownChecks: ShownChecks = { ...(warnings.length > 0 && { acknowledgedWarnings: warnings }), ...(checkContext && { checkContext }) };
      const result = await onStart(shownPick, sample?.level ?? null, signal, action, shownChecks);
      if (signal.aborted) return;
      if (result && !result.ok) {
        setRefusal(result.refusal);
        if (result.refusal.code === 'checks') setHostedChecks(result.refusal.checks, checkContext);
      }
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof StartRequestError ? cause.message : failureMessage);
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }
  const reread = () => { setRefusal(null); refreshHostedChecks(checkContext); setRevision(value => value + 1); };
  return {
    projectId, supported, engineSupported, engine, busy, gate, canLaunch, canStart, checks, refusal, error, repoCheck, validLine,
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
   shows none of Claude Code's notes. */
export function HostedStartNotes({ start, agent, handoffAgent }: { start: HostedStart; agent: string; handoffAgent?: string }) {
  const { t } = useTranslation('factory');
  const { projectId, supported, engine, repoCheck, checks, refusal, canLaunch, error, submit, reread, incompatibleApproval, waitingForCatalog, validLine } = start;
  const claudeNotes = handoffAgent === undefined || !engine;
  return <>
    {/* A coordinator's card shows its start line read-only, so its note points
        to the hand-off's card, where the line can be edited. */}
    {!validLine && <p role="alert">{handoffAgent === undefined
      ? t('asks.proposalStartLineRefused', { agent }) : t('handoff.invalidStartLine')}</p>}
    {incompatibleApproval && checks && !waitingForCatalog && <p role="alert">{t('startBox.approvedPickUnavailable')}</p>}
    {!supported && claudeNotes && <RefusalCard role="note" title={t('startBox.unsupported')} body={t('startBox.unsupportedBody')} />}
    {repoCheck === 'remote' && projectId && <CloneRepositoryNotice agent={agent} projectId={projectId} />}
    {repoCheck === 'failed' && <RefusalCard title={t('startBox.projectReadFailed')} body={t('startBox.projectReadFailedBody')}
      action={{ label: t('startBox.retry'), onClick: reread }} />}
    {checks && supported && claudeNotes && <LaunchChecks checks={checks} agent={agent} onRetry={reread} />}
    {/* Setup's Retry runs the repository setup again; any other refusal's
        Retry is the Start click again. */}
    {refusal && refusal.code !== 'checks' && <LaunchRefusalNote refusal={refusal} agent={agent}
      onRetry={canLaunch ? () => { void submit(refusal.code === 'setup_failed' ? 'retry' : undefined); } : undefined}
      onStartAnyway={canLaunch ? () => { void submit('start_anyway'); } : undefined} />}
    {error && <p role="alert">{error}</p>}
  </>;
}

interface HostedStartProps extends StartCatalog {
  projectId: string | null;
  repositories?: readonly { resource_id: string }[];
  /* The agent's name as the card shows it, and the agent itself. */
  agent: string;
  flowAgent: FlowAgent;
  pick: FactoryStartPick;
  onPick: (pick: FactoryStartPick) => void;
  ready: boolean;
  /* Keeps Start off for a reason the caller shows, such as a taken branch name. */
  startOff?: boolean;
  startable?: boolean;
  /* False when the sidecar runs this start on Claude Code alone, such as a
     coordinator's proposal. */
  engineAllowed?: boolean;
  freezeContext?: boolean;
  freezePick?: boolean;
  waitingForPrefill?: boolean;
  /** A retry replays the original request. An approval can launch only its saved picks. */
  savedPick?: 'request' | 'approval';
  children?: ReactNode;
  contextPills?: ReactNode;
  summary?: ReactNode;
  /* A hand-off's card: Start sits at the right of the picks row, Not now sits
     alone under the launch checks, and the edited start line must be one this
     harness takes. */
  handoff?: { flowAgent: string; onNotNow?: () => void; canDefer: boolean; startLine?: string };
  /* The start line a card sends with Start and shows read-only, such as a
     coordinator proposal's that starts a hand-off: it must be one this
     harness takes. */
  startLine?: string;
  failureMessage: string;
  onNewDraft?: () => void;
  onPendingConfirmed?: (agent: FactoryAgentInfo) => void;
  heldRefusal?: HeldSetup | null;
  settingsFixed?: boolean;
  onStart: (pick: FactoryStartPick, memory: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
    shownChecks: ShownChecks) => Promise<LaunchResult>;
}

export function HostedStartComposer({ projectId, repositories, agent, flowAgent, pick, onPick, ready, startOff, startable, engineAllowed = true, freezeContext,
  freezePick, waitingForPrefill, savedPick, children, contextPills, summary, handoff, startLine, models, modelMeta, failureMessage, onStart, onNewDraft,
  onPendingConfirmed, heldRefusal, settingsFixed }: HostedStartProps) {
  const { t } = useTranslation('factory');
  const start = useHostedStart({
    projectId, flowAgent, repositories, pick, modelMeta, savedPick, ready, startOff, startable, startLine: handoff?.startLine ?? startLine, failureMessage, heldRefusal,
    settingsFixed, onPendingConfirmed, onStart,
  });
  const { supported, engineSupported, busy, gate, canStart, refusal, submit } = start;
  const startButton = (
    <Button type="button" className="factory-start__go" data-factory-start="" aria-keyshortcuts="Meta+Enter" variant="primary" size="sm" disabled={!canStart || refusal?.code === 'setup_failed'}
      onClick={() => { void submit(); }}>
      {busy ? t('startBox.preparing') : gate === 'warned' ? t('launch.startAnyway') : t('startBox.start')}
      <kbd aria-hidden="true" className="ml-1 text-xs opacity-75">⌘↵</kbd>
    </Button>
  );
  // ⌘↵ from any control in the box starts the work; the box only catches the key as it bubbles.
  return <div role="presentation" className="flex flex-col gap-3" onKeyDown={event => {
    if (event.key === 'Enter' && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
      && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      event.preventDefault(); event.stopPropagation(); void submit();
    }
  }}>
    <ComposerFrame className="factory-start__frame p-3">
      {children && <fieldset className="m-0 min-w-0 border-0 p-0" disabled={busy || freezeContext}>{children}</fieldset>}
      {/* One row with Start at its right end: the context picks, then the agent's picks. In the
          board's full-width column the Start box's row stays on one line, and a long pick shortens
          with an ellipsis. In a narrower box, such as a split pane, the agent's picks move to a
          line of their own, with Start at the right of the last line. A hand-off's picks start
          the row and wrap the same way in a narrow card, as the boards draw them. */}
      <div className={handoff ? 'factory-start__picks factory-start__picks--wrap' : 'factory-start__picks'}>
        {contextPills && <fieldset className="factory-start__pick-group m-0 border-0 p-0" disabled={busy || freezeContext}>
          {contextPills}
        </fieldset>}
        {!handoff && <span className="factory-start__spacer" aria-hidden="true" />}
        <div className="factory-start__agent-picks factory-start__pick-group">
          {handoff && <span className="factory-start__runs-on">{t('handoff.runsOn', { agent })}</span>}
          <StartPicks agent={agent} pick={start.shownPick} onChange={onPick} supported={supported} engineSupported={engineAllowed && engineSupported}
            disabled={busy || Boolean(freezePick)} waitingForPrefill={waitingForPrefill} flexibleUltracode={start.flexibleUltracode}
            models={models} modelMeta={modelMeta} />
        </div>
        {startButton}
      </div>
    </ComposerFrame>
    {handoff && <p className="factory-launch-checks__heading">{t('launch.before', { agent })}</p>}
    {summary}
    <HostedStartNotes start={start} agent={agent} handoffAgent={handoff?.flowAgent} />
    {handoff?.onNotNow && <div className="flex justify-end">
      <Button type="button" size="sm" className="factory-start__not-now" disabled={busy || !handoff.canDefer} onClick={handoff.onNotNow}>{t('handoff.notNow')}</Button>
    </div>}
    {onNewDraft && <div><Button type="button" variant="subtle" size="sm" disabled={busy}
      onClick={() => { if (!start.inFlight()) onNewDraft(); }}>{t('startBox.newDraft')}</Button></div>}
  </div>;
}
