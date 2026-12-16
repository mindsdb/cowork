import { useCallback, useEffect, useEffectEvent, useId, useState, type ReactNode } from 'react';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { makesBranch, type BranchRefusal, type BranchTarget } from '../../../../shared/factory-branch';
import type { CoordinatorProposalLink, FactoryStartPick, FlowAgent, MemoryLevel, StartHarness, WorkKind } from '../../../../shared/factory-contract';
import { startLineForHarness, type StartLineHeads } from '../../../../shared/factory-start-line';
import {
  isHeldRefusal, type CodexCheckout, type HeldSetup, type FactoryAgentInfo, type LaunchAnswer, type LaunchResult, type SetupAction,
} from '../../../../shared/factory-launch';
import { settingsStopStart } from '../../../../shared/factory-permission';
import { antonApprovalGap, hasOpeningSequence, type AskAgentFolder, type AskAnswer, type FactoryAsk, type SelectedRepository } from '../asks/types';
import { AskAnswerRefused } from '../asks/useFactoryAsks';
import type { StartCatalog } from './StartPicks';
import { copyText } from '../../lib/clipboard';
import Button from '../../components/ui/Button';
import { launchHarness, menuPick, proposalPick, readFirstStart, readLaunchOpening, samePick, type LaunchOpening } from './firstStart';
import { StartRequestError } from './startRequest';
import { startWorktreeTarget, writesCode, type WorktreeTarget } from '../../../../shared/factory-worktree';
import { WorktreeCheck, useWorktreePreview } from './WorktreeCheck';
import { BranchLine } from './BranchLine';
import { StartLine } from './StartLine';
import { HostedStartComposer, type StartDetails } from './HostedStartComposer';
import type { ShownChecks } from './useHostedPreflight';
import { AntonWriteApprovalLine, CheckRow, PermissionLine, usePermissionView, type PermissionTarget } from './PermissionLine';
import { useBranchLine } from './useBranchLine';
import { dropSpawnChecks, keepSpawnChecks, useAntonRefusal, useSpawnChecks } from './spawnChecks';
import { skillLines } from '../skills/skillLayerLabels';
import { useSkillDependenciesSupported } from '../skills/skillDependencies';
import { useSkillLayers } from '../skills/useSkillLayers';
import { useOpenFactoryProjectKinds } from '../projectSettings/FactoryProjectSettings';

export interface ProposalRecovery {
  record: LaunchOpening;
  held: HeldSetup | null;
  refresh: () => void;
}

/** The hand-off a routed Start answers, with the part its go's folders follow
 * and the folder its agent starts in on Claude Code. */
type RouteTarget = CoordinatorProposalLink & { part_label?: string; agent_folder?: AskAgentFolder | null };

/* The user's own click on "Ask in the Inbox for this agent", with the
   harness the card showed when they made it. */
interface AskFirstClick {
  readonly harness: StartHarness;
  readonly on: boolean;
}

/* `shownChecks`: the checks a Start click showed, which its launch options carry. */
export type AnswerAsk = (askId: string, body: AskAnswer, shownChecks?: ShownChecks, branch?: BranchTarget, worktree?: WorktreeTarget,
  codexCheckouts?: readonly CodexCheckout[]) => Promise<void | LaunchResult>;

export function ProposalStart({ ask, proposal, startable: offeredStart, route, projectId, ready, onAnswer, onStarted, onStartRefused, onOutcome, onNotNow,
  recovery, refusalNote, startOff, models, modelMeta, details }: StartCatalog & {
  ask?: FactoryAsk;
  proposal: Omit<FactoryStartPick, 'harness'> & { flow_agent: FlowAgent; work_kind?: WorkKind; part_label?: string; harness?: string; start_line?: string;
    start_line_heads?: StartLineHeads; repositories?: readonly SelectedRepository[] };
  /** False for a coordinator's proposal of a later agent: its card shows the
   * proposal, and Start stays off until `route` names the open hand-off to
   * that agent. True for a hand-off and a first agent. */
  startable: boolean;
  /** The open hand-off a coordinator's proposal of a later agent starts
   * through. Start answers that hand-off with the line this card shows and
   * names this proposal, and the sidecar answers both in one write. */
  route?: FactoryAsk;
  projectId: string;
  ready: boolean;
  onNotNow?: () => void;
  onStarted?: (agent: FactoryAgentInfo) => void;
  onOutcome?: (result: LaunchResult) => void;
  /** The sidecar refused this proposal's Start for good, as `unsupported_start_proposal`. */
  onStartRefused?: () => void;
  onAnswer: AnswerAsk;
  recovery?: ProposalRecovery;
  /** The card's note on why the reopened ask's last Start didn't start its
   * agent. The card hides a config_unreadable one once its cause is fixed. */
  refusalNote?: ReactNode;
  /** Keeps Start off for a reason the caller shows, such as a work item
   * page's stale line while the Inbox's stream is down. */
  startOff?: boolean;
  /** The card in Details: the checks go in the Before tab and the action row
   * at the popup's foot (HostedStartComposer). */
  details?: StartDetails;
}) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const openProjectKinds = useOpenFactoryProjectKinds();
  const [edited, setEdited] = useState<FactoryStartPick | null>(null);
  const [editedLine, setEditedLine] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const startLineLabel = useId();
  const [launching, setLaunching] = useState(false);
  const [held, setHeld] = useState(false);
  /* The card's props can bring a new proposal while it shows, on another
     harness too, so the card keeps only the user's click and its harness. */
  const [askFirstClick, setAskFirstClick] = useState<AskFirstClick | null>(null);
  /* The hand-off this card's Start answers, kept while the launch runs, so the
     card stays routed once that hand-off closes. The hand-off's own recovery
     holds a go that needs Retry or Start anyway. A writer's folders follow
     the hand-off's part, since its go opens them. */
  const [sentRoute, setSentRoute] = useState<RouteTarget | null>(null);
  const durable = recovery?.record;
  const approved = durable && durable.state !== 'open' ? durable : null;
  const later = ask?.handoff?.kind === 'next' || typeof durable?.start_line === 'string';
  const target: RouteTarget | null = later ? null : route && hasOpeningSequence(route.opened_seq)
    ? { ask_id: route.ask_id, opened_seq: route.opened_seq, agent_folder: route.agent_folder,
      ...(route.proposal?.part_label && { part_label: route.proposal.part_label }) }
    : launching ? sentRoute : null;
  const routed = !later && target !== null;
  /* A hand-off's Start, from its own card or a coordinator proposal's:
     it sends the start line, and its go is the hand-off's. */
  const handoffGo = later || routed;
  const startable = offeredStart || routed;
  /* The harness the proposal's line is for, which the card opens on. */
  const opened = proposalPick(proposal);
  const proposedHarness: StartHarness = opened.harness ?? 'claude_code';
  const picked: FactoryStartPick = edited ?? opened;
  const pickedHarness = picked.harness ?? 'claude_code';
  /* "Ask in the Inbox for this agent" on the harness the card shows: the
     user's click on that harness, else on for Claude Code, and off for a
     Codex tab or the engine, whose line offers it only beside a warning. */
  const askFirst = askFirstClick?.harness === pickedHarness ? askFirstClick.on : pickedHarness === 'claude_code';
  /* The line as the go records it on the picked harness: one that still
     opens with the words for the proposal's harness gets the picked
     harness's, as cowork-server's start_line_for_harness does, so the card
     shows and sends the line the agent gets. */
  const line = approved?.start_line
    ?? startLineForHarness(editedLine ?? proposal.start_line ?? '', proposal.start_line_heads, proposedHarness, pickedHarness);
  /* A saved go shows the pick it recorded, so its harness, not the
     proposal's suggestion, decides the permission line. */
  const shownHarness = (approved?.pick ?? picked).harness ?? 'claude_code';
  const engine = shownHarness === 'codex_engine';
  /* An engine pick carries the Code Project's mode the card showed, so the go
     refuses when the Project's mode changed since. */
  const pick: FactoryStartPick = approved?.pick ?? {
    ...picked,
    ...(askFirst && { ask_first: true }),
    ...(engine && ask?.permission && { engine_permission_mode: ask.permission.engine_mode }),
  };
  const choosePick = (next: FactoryStartPick) => {
    const nextHarness = next.harness ?? 'claude_code';
    if (nextHarness !== pickedHarness || next.launch_mode !== picked.launch_mode) {
      /* A switch drops the click, so each harness shows its own default again. */
      setAskFirstClick(null);
      /* A hand-off's line opens with the sidecar's words for the harness the
         card shows, which name the agent's skills only where they reach. The
         line, edited or not, takes the picked harness's words in their place,
         so Start sends the line the agent gets. */
      const switched = later ? startLineForHarness(line, proposal.start_line_heads, pickedHarness, nextHarness) : line;
      if (switched !== line) {
        setEditedLine(switched);
        setCopyStatus('');
      }
    }
    setEdited(menuPick(next));
  };
  const permissionTarget: PermissionTarget | null = !startable || !ask || shownHarness === 'anton' ? null
    : engine ? { harness: 'codex_engine', permission: ask.permission ?? null }
      : shownHarness === 'codex_tab' ? { harness: 'codex_tab' } : { harness: 'claude_code', launchMode: pick.launch_mode ?? 'own_login', projectId };
  const permissionAsk = routed ? route : ask;
  const needsAutoClick = pick.launch_mode === 'mindshub' && permissionAsk && permissionAsk.claude_mindshub_skips_asks !== false;
  /* Auto starts an Anton agent that writes code only while Anton's write
     approval holds every write (auto_answer in cowork-server's
     cowork/factory/auto_mode.py), so its card says why Auto won't. */
  const antonGap = startable && permissionAsk && shownHarness === 'anton' && writesCode(proposal.flow_agent)
    ? antonApprovalGap(permissionAsk.anton_write_approval ?? null) : null;
  const hostedPermissionChanged = ask?.launch_failure_reason === 'permission_changed' && ask.proposal?.launch_mode === 'mindshub';
  const agent = writer('writers.' + proposal.flow_agent);
  /* The picks an open hand-off's agent suggested, from its proposal's
     `recommended_*` fields, never from the ask's prefill. */
  const suggested = ask?.handoff?.kind === 'next' ? ask.proposal?.suggestion?.pick : undefined;
  const claimed = approved?.state === 'approved' && Boolean(approved.session_id);
  const recoverable = approved?.state === 'approved' || Boolean(recovery?.held);
  const shown = ask?.state === 'open' || launching || held || recoverable;
  /* A card that shows nothing checks nothing: no Git, and no GitHub call for
     the prefix. Nor does a coordinator's proposal of a later agent while its
     Start stays off, before the hand-off to that agent opens. */
  /* The work item's kind decides with the agent whether its start takes a
     branch: Fix my PR's Review takes the PR's. */
  const workKind = approved?.work_kind ?? proposal.work_kind ?? null;
  const takesBranch = makesBranch(proposal.flow_agent, workKind);
  const branch = useBranchLine(approved?.work_item_id ?? ask?.work_item_id, proposal.flow_agent, workKind, shown && startable);
  /* A hand-off's skill lines: one for each of the agent's skills, the work
     item's kind's and then its own, that isn't the built-in in the ask's
     Project. None on a harness the skills don't reach, such as a Codex tab,
     and none until the read answers. */
  const hasDependencies = useSkillDependenciesSupported();
  const skillLayers = useSkillLayers({ projectId, enabled: later && shown && startable });
  const agentSkills = later && !hasDependencies && skillLayers.load.status === 'ready'
    ? skillLines(skillLayers.load.layers, projectId, proposal.flow_agent, workKind, shownHarness) : [];
  /* This card's config_unreadable launch refusals, counted, so each new one
     reads the settings again. */
  const [settingsRefusals, setSettingsRefusals] = useState(0);
  const launches = useId();
  /* The config_unreadable refusal the card shows: the reopened ask's, which
     every copy of the card shares, else this card's last launch's. */
  const settingsRefusal = ask?.state === 'open' && ask.launch_failure_reason === 'config_unreadable'
    ? `ask:${ask.ask_id}:${ask.opened_seq}` : settingsRefusals > 0 ? `launch:${launches}:${settingsRefusals}` : null;
  /* A routed Start's agent starts in the hand-off's folder, which its go opens. */
  const { view: permission, settingsFixed } = usePermissionView(shown ? permissionTarget : null,
    target ? target.agent_folder : ask?.agent_folder, settingsRefusal);
  /* A settings file the reading names as unknown stops the launch after the
     branch and worktree exist, so Start stays off until it reads again. */
  const settingsStop = permission?.kind === 'reading' && settingsStopStart(permission.reading);
  const keepAskFirst = useCallback((on: boolean) => setAskFirstClick({ harness: pickedHarness, on }), [pickedHarness]);
  /* A writer's opening is the go's: a routed Start's go is the hand-off's. */
  const openingId = approved?.ask_id ?? target?.ask_id ?? ask?.ask_id;
  const openingSeq = approved?.opened_seq ?? target?.opened_seq ?? ask?.opened_seq;
  const openingItem = approved?.work_item_id ?? ask?.work_item_id;
  const openingPart = routed ? target?.part_label : proposal.part_label;
  const opening = shown && startable && openingId && openingSeq && openingItem && writesCode(proposal.flow_agent)
    ? { ask_id: openingId, opened_seq: openingSeq, work_item_id: openingItem, flow_agent: proposal.flow_agent, part_label: openingPart }
    : null;
  const writerOpening = opening !== null;
  const preview = useWorktreePreview(opening);
  const previewed = preview.call?.kind === 'ok' ? preview.call.value : null;
  const worktree: WorktreeTarget | undefined = opening && previewed ? startWorktreeTarget(opening, previewed) : undefined;
  const askId = ask?.ask_id;
  const answered = ask !== undefined && ask.state !== 'open';
  /* The checks a Codex tab's spawn refused after the ask's last go, which
     every card of the ask the sidecar reopened for that spawn failure shows
     until a Retry. */
  const spawnChecks = useSpawnChecks(ask?.state === 'open' && ask.launch_failure_reason === 'spawn_failed' ? ask.ask_id : null);
  /* Anton's refusal of the ask's last go, which every card of the ask the
     sidecar reopened for it shows until a pick off Anton or the next go. */
  const antonRefusal = useAntonRefusal(ask?.state === 'open' ? ask.ask_id : null, ask?.launch_failure_reason);
  /* The branch refusal desktop main still holds for this ask, when the card
     mounts after its answer: the card shows it and offers Start again. */
  const heldRefusal = useEffectEvent((refusal: BranchRefusal) => {
    setHeld(true);
    branch.refused(refusal);
  });
  useEffect(() => {
    if (!startable || !askId || !answered || handoffGo || !takesBranch) return;
    let live = true;
    factoryLaunch.heldSetup(askId).then((answer) => {
      if (live && answer?.code === 'branch_refused') heldRefusal(answer.refusal);
    }, () => undefined);
    return () => { live = false; };
  }, [startable, askId, answered, handoffGo, takesBranch]);
  async function start(finalPick: FactoryStartPick, memory_level: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
    shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]) {
    const id = approved?.ask_id ?? target?.ask_id ?? ask?.ask_id;
    const seq = approved?.opened_seq ?? target?.opened_seq ?? ask?.opened_seq;
    if (!startable || !id || !seq) throw new StartRequestError(t('startBox.answerFailed'));
    setLaunching(true);
    branch.clearRefusal();
    try {
      let result: void | LaunchResult;
      if (approved || held) {
        /* A hand-off's launch opening must still be this opening, with the
           picks and start line the card shows. Only the Start box's own row
           has a first-start record, and only a first agent's: its first start
           must still be this opening, with the picks the card shows. A held
           Build or Debug go, and any other proposal's held go, launches again
           as recorded: the go check's expected_opened_seq refuses one that
           changed, and desktop main checks the opening, as the coordinator's
           panel does. Either way the card's pick is the recorded one, harness
           included, so a Codex engine go names its work item for desktop main
           to re-read. */
        const workItemId = approved?.work_item_id ?? ask?.work_item_id;
        if (handoffGo || (recovery && (approved || !takesBranch))) {
          const actual = workItemId && (handoffGo ? await readLaunchOpening(workItemId, signal, id) : await readFirstStart(workItemId, signal));
          if (!actual || actual.ask_id !== id || actual.opened_seq !== seq || actual.state === 'open' || !samePick(actual.pick, finalPick)
            || (handoffGo && (!('start_line' in actual) || actual.start_line !== line))) {
            throw new StartRequestError(t('startBox.proposalChanged'));
          }
          if (actual.state === 'approved' && actual.session_id && !action) throw new StartRequestError(t('startBox.preparing'));
        }
        signal.throwIfAborted();
        result = await factoryLaunch.launch(id, action, { expectedOpenedSeq: seq, ...shownChecks, ...launchHarness(finalPick, codexCheckouts, workItemId),
          ...(worktree && { worktree }), ...(branch.target && { branch: branch.target, ...(handoffGo && { branchApproval: 'approved' as const }) }) });
      } else {
        if (!ready || !ask || (ask.expires_at && Date.parse(ask.expires_at) <= Date.now())
          || (routed && !hasOpeningSequence(ask.opened_seq))) throw new StartRequestError(t('startBox.answerFailed'));
        const body: LaunchAnswer = { decision: 'start', opened_seq: seq, pick: finalPick, memory_level, ...(handoffGo && { start_line: line }),
          ...(routed && { coordinator_proposal: { ask_id: ask.ask_id, opened_seq: ask.opened_seq! } }) };
        setSentRoute(target);
        try {
          /* The trailing arguments go only when set. */
          result = await (codexCheckouts ? onAnswer(id, body, shownChecks, branch.target, worktree, codexCheckouts)
            : onAnswer(id, body, shownChecks, branch.target, ...(worktree ? [worktree] as const : [])));
        } catch (cause) {
          /* The sidecar starts a coordinator's proposal only on Claude Code,
             the one harness this card offers it, and only on a Draft whose
             first agent is the one proposed, so trying again can't help. */
          if (!later && cause instanceof AskAnswerRefused && cause.detail === 'unsupported_start_proposal') {
            onStartRefused?.();
            throw new StartRequestError(t('asks.proposalCantStart', { agent }));
          }
          throw cause;
        }
      }
      if (!result) throw new StartRequestError(t('startBox.answerFailed'));
      /* A fold or a replacement snapshot can unmount the card while desktop
         finishes. Its work-item owner still receives the outcome for this
         visit, and the reopened ask's cards the checks its spawn refused, or
         Anton's refusal. */
      keepSpawnChecks(id, result);
      onOutcome?.(result);
      if (!result.ok && result.refusal.code === 'branch_refused') branch.refused(result.refusal.refusal);
      if (!result.ok && result.refusal.code === 'worktree_busy') preview.refresh();
      if (!signal.aborted) {
        if (!result.ok && result.refusal.code === 'launch_failed' && result.refusal.reason === 'config_unreadable') {
          setSettingsRefusals(count => count + 1);
        }
        if (result.ok) onStarted?.(result.agent);
        setEdited(menuPick(finalPick));
        /* A hand-off makes its branch at its approval, so a check or branch
           refusal before that approval holds no go: the card stays editable.
           A coordinator's card holds no go either: the work item's page shows
           the hand-off's recovery, with its Retry and Start anyway. */
        const unapprovedHandoff = handoffGo && branch.active && !approved;
        setHeld(!routed && !result.ok && isHeldRefusal(result.refusal)
          && !(unapprovedHandoff && (result.refusal.code === 'checks' || result.refusal.code === 'branch_refused')));
      }
      /* The go check closes a coordinator's proposal whose work item changed
         after the click, so no card stays to click Start again. Say what the
         closed card says rather than ask for another click. The branch route's
         refusal of a proposal that changed reads the same. */
      if (!later && ask?.proposal?.proposed_by_session_id && !result.ok
        && ((result.refusal.code === 'go_refused' && result.refusal.go === 'go_changed') || result.refusal.code === 'start_answer_refused')) {
        throw new StartRequestError(t('asks.states.workItemChanged'));
      }
      return result;
    } finally {
      recovery?.refresh();
      if (!signal.aborted) setLaunching(false);
    }
  }
  if (!shown) return null;
  /* The agent gets the start line as the user's own first prompt, so the
     card shows the line for the harness it picks: a hand-off's to edit, any
     other proposal's read-only, and the coordinator that wrote it, by its
     launch name, when one did. A first agent's line is all the sidecar's
     words, which the sidecar records for the picked harness at the go. A
     coordinator's proposal that carries no name shows the role. */
  const offered = ask?.proposal;
  const handoffAsk = routed ? route : ask;
  const startHold = handoffAsk?.state === 'open' ? handoffAsk.auto_start_hold : undefined;
  const heldKind = handoffAsk?.proposal?.work_kind;
  const kindName = heldKind && t('startBox.kindLabels.' + heldKind);
  /* In Details they lead the Before tab, inside the composer. */
  const lead = <>
    {!hostedPermissionChanged && ask?.launch_failure_reason !== 'mindshub_cost_records_pending'
      && !(settingsFixed && ask?.launch_failure_reason === 'config_unreadable') && refusalNote}
    {offered?.proposed_by_session_id && !later && <p className="m-0 text-xs text-ink-3">
      {t('asks.proposedBy', { agent: offered.proposed_by_name ?? writer('writers.coordinator') })}
    </p>}
  </>;
  return <>
    {startHold && heldKind && handoffAsk && <p className="m-0 text-sm text-ink-2">
      {t('launch.autoStartHold.' + startHold, { agent, kind: kindName })}{' '}
      {openProjectKinds && <button type="button" className="factory-launch-checks__action"
        onClick={() => openProjectKinds(handoffAsk.project_id, heldKind)}>
        {t('launch.autoStartHold.openKind', { kind: kindName })}
      </button>}
    </p>}
    {!details && lead}
    {/* A routed Start launches in the hand-off's checkouts, which a work item's
        repository change updates on the hand-off alone. */}
    <HostedStartComposer projectId={projectId} repositories={(routed ? route?.proposal?.repositories : undefined) ?? offered?.repositories ?? proposal.repositories}
      agentFolder={(target ? target.agent_folder : ask?.agent_folder) ?? null}
      agent={agent} flowAgent={proposal.flow_agent} workKind={workKind} startable={startable}
      claudeOnly={!later && Boolean(offered?.proposed_by_session_id)}
      ready={startable && (!handoffGo || Boolean(line.trim())) && (held || recoverable || (ready && Boolean(ask?.opened_seq)))}
      startLine={routed ? line : undefined}
      startOff={startOff || branch.startOff || claimed || settingsStop || (writerOpening && (!previewed || previewed.holder_busy))}
      settingsFixed={settingsFixed}
      pick={pick} onPick={choosePick} freezePick={held || Boolean(approved)} savedPick={held || approved ? 'approval' : undefined} onStart={start}
      handoff={later ? { flowAgent: proposal.flow_agent, startLine: line, onNotNow, canDefer: ready, suggested } : undefined}
      details={details}
      summary={!startable ? <>{details && lead}<p role="note">{t('asks.laterAgentWaits', { agent })}</p></> : <>
        {details && lead}
        {needsAutoClick && <p role="note">{t('launch.refusals.go_auto_skips_asks')}</p>}
        {claimed && !recovery?.held && <p role="status">{t('startBox.preparing')}</p>}
        {durable?.opening && <p className="text-sm text-ink-3">{t('startBox.prefillSource.' + durable.opening.prefill_source)}</p>}
        {/* A hand-off's card heads its checks itself (HostedStartComposer). */}
        {!later && permission && !details && <p className="factory-launch-checks__heading">{t('launch.before', { agent })}</p>}
        {branch.active && <BranchLine line={branch} agent={agent} projectId={projectId} launching={launching} />}
        {/* Keyed by harness, so a switch drops the other line's open copies and
            copy state. A saved go shows the pick it recorded, which holds
            ask_first only when it was on. */}
        {shown && antonGap && <AntonWriteApprovalLine gap={antonGap} />}
        {permission && <PermissionLine key={permission.kind === 'engine' ? 'engine' : permission.reading.harness} view={permission}
          flowAgent={proposal.flow_agent} agent={agent} askFirst={approved ? approved.pick.ask_first === true : askFirst} onAskFirst={keepAskFirst}
          disabled={Boolean(approved || held || launching)} />}
        {writerOpening && <WorktreeCheck call={preview.call} agent={agent} onHolderEnded={preview.refresh} />}
        {later && <div className="factory-handoff__line">
          <label><span id={startLineLabel}>{t('handoff.startLine')}</span>
            <textarea rows={2} value={line} readOnly={Boolean(approved || held || launching)}
              onChange={event => { setEditedLine(event.target.value); setCopyStatus(''); }} />
          </label>
          <Button size="sm" variant="subtle" disabled={!line} aria-describedby={startLineLabel} onClick={async () => {
            setCopyStatus(await copyText(line) ? 'copied' : 'copyFailed');
          }}>{t('turnActions.copy', { ns: 'chat' })}</Button>
          {copyStatus && <span role="status">{t('turnActions.' + copyStatus, { ns: 'chat' })}</span>}
        </div>}
        {agentSkills.length > 0 && <ul className="factory-launch-checks">
          {agentSkills.map(line => <CheckRow key={line.skill} icon="info">{line.text}</CheckRow>)}
        </ul>}
      </>}
      models={models} modelMeta={modelMeta} heldRefusal={recovery?.held ?? spawnChecks ?? antonRefusal
        ?? (pick.launch_mode === 'mindshub' && ask?.launch_failure_reason === 'mindshub_cost_records_pending'
          ? { code: 'go_refused', go: 'mindshub_cost_records_pending' } : null)}
      onReread={askId ? () => dropSpawnChecks(askId) : undefined} onPendingConfirmed={onStarted}
      failureMessage={t('startBox.answerFailed')}>
      {offered && !later && <StartLine text={line} />}
    </HostedStartComposer>
  </>;
}
