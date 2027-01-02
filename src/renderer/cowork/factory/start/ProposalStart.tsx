import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from 'react';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { makesBranch, type BranchRefusal, type BranchTarget } from '../../../../shared/factory-branch';
import type { CoordinatorProposalLink, FactoryStartPick, FlowAgent, MemoryLevel, StartHarness, WorkItemMode, WorkKind } from '../../../../shared/factory-contract';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { startLineForHarness, type StartLineHeads } from '../../../../shared/factory-start-line';
import {
  isHeldRefusal, type CodexCheckout, type HeldBranch, type HeldSetup, type FactoryAgentInfo, type LaunchAnswer, type LaunchResult, type SetupAction,
} from '../../../../shared/factory-launch';
import { antonApprovalGap, hasOpeningSequence, type AskAgentFolder, type AskAnswer, type FactoryAsk, type SelectedRepository } from '../asks/types';
import { useSignOffStartPick } from '../asks/signOffStarts';
import { AskAnswerRefused, putQueuedStart, type AnswerOptions } from '../asks/useFactoryAsks';
import { keepClaudeAlias, resolveClaudeAlias, type StartCatalog } from './StartPicks';
import { copyText } from '../../lib/clipboard';
import Button from '../../components/ui/Button';
import { isOwnPick, launchHarness, menuPick, proposalPick, readFirstStart, readLaunchOpening, samePick, type LaunchOpening } from './firstStart';
import { launchSavedStart } from './savedStartLaunch';
import { QueueLine, useQueueOffer } from './QueueLine';
import { heldOnWarning, queueHolder, queueRequest, useQueuedStartServed } from './queuedStart';
import { StartHeld, StartRequestError } from './startRequest';
import { waitsInQueue } from '../../../../shared/factory-queued-start';
import { startWorktreeTarget, writesCode, WORKTREE_UNREACHABLE, type WorktreeOpening, type WorktreeTarget } from '../../../../shared/factory-worktree';
import { WorktreeCheck, useWorktreePreview } from './WorktreeCheck';
import { HandoffRepositories, useHandoffRepositories } from './HandoffRepositories';
import { BranchLine } from './BranchLine';
import { StartLine } from './StartLine';
import { HostedStartComposer, type StartDetails } from './HostedStartComposer';
import type { ShownChecks } from './useHostedPreflight';
import {
  AntonWriteApprovalLine, CheckRow, needsAutoClick, PermissionLine, permissionPick, permissionTarget, usePermissionView,
} from './PermissionLine';
import { needsRepositories, startWaits } from './handoffStart';
import { branchRefusalRetries, endRetriesOnCard, startEndLine } from './startEndWords';
import { useBranchLine } from './useBranchLine';
import type { RepositoryRemoval } from './useRepositoryRemoval';
import { dropSpawnChecks, keepSpawnChecks, useAntonRefusal, useSpawnChecks } from './spawnChecks';
import { startHold } from './startGate';
import { readInTime } from './readInTime';
import {
  beginFirstStart, beginStart, leavesGo, restoreRefusedStart, useKeptStartPick, useStartRecord, type HeldBy, type StartOf, type StartRecordPick, type StartRun,
} from './startRecord';
import { skillLines } from '../skills/skillLayerLabels';
import { useSkillDependenciesSupported } from '../skills/skillDependencies';
import { useSkillLayers } from '../skills/useSkillLayers';

export interface ProposalRecovery {
  record: LaunchOpening;
  held: HeldSetup | null;
  refresh: () => void;
}

/** The hand-off a routed Start answers, with the part its go's folders follow
 * and the folder its agent starts in on Claude Code. */
type RouteTarget = CoordinatorProposalLink & { part_label?: string; agent_folder?: AskAgentFolder | null };

/* `shownChecks`: the checks a Start click showed, which its launch options
   carry. `opened` names the work item of an ask the Start itself had opened
   (AnswerOptions.workItemId). */
export type AnswerAsk = (askId: string, body: AskAnswer, shownChecks?: ShownChecks, branch?: BranchTarget, worktree?: WorktreeTarget,
  codexCheckouts?: readonly CodexCheckout[], opened?: Pick<AnswerOptions, 'workItemId'>) => Promise<void | LaunchResult>;

export function ProposalStart({ ask, proposal, startable: offeredStart, route, projectId, workItemMode, ready, waits, onAnswer, onStarted, onStartRefused, onOutcome, onNotNow,
  recovery, refusalNote, startOff, underStart, models, modelMeta, removal = null, details }: StartCatalog & {
  ask?: FactoryAsk;
  proposal: Omit<FactoryStartPick, 'harness'> & { flow_agent: FlowAgent; work_kind?: WorkKind; part_label?: string; harness?: string; start_line?: string;
    model_alias?: string | null; start_line_heads?: StartLineHeads; repositories?: readonly SelectedRepository[] };
  /** False for a coordinator's proposal of a later agent: its card shows the
   * proposal, and Start stays off until `route` names the open hand-off to
   * that agent. True for a hand-off and a first agent. */
  startable: boolean;
  /** The open hand-off a coordinator's proposal of a later agent starts
   * through. Start answers that hand-off with the line this card shows and
   * names this proposal, and the sidecar answers both in one write. */
  route?: FactoryAsk;
  projectId: string;
  /** The work item's Mode, which the agent's permission line names, or
   * undefined where the card doesn't know it. */
  workItemMode?: WorkItemMode;
  ready: boolean;
  /** Why the ask takes no answer, while `ready` is false. */
  waits?: string;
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
  /** What the card draws right under its Start box, such as a hand-off's
   * folded summary (HostedStartComposer). */
  underStart?: ReactNode;
  /** Takes a repository the hand-off's last start failed in off the work item. */
  removal?: RepositoryRemoval | null;
  /** The card in Details: the checks go in the Before tab and the action row
   * at the popup's foot (HostedStartComposer). */
  details?: StartDetails;
}) {
  const { t } = useTranslation('factory');
  const { t: writer } = useTranslation('factoryLibrary');
  const [edited, setEdited] = useState<FactoryStartPick | null>(null);
  const [editedLine, setEditedLine] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const startLineLabel = useId();
  const [launching, setLaunching] = useState(false);
  const [held, setHeld] = useState(false);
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
  /* The opening whose go this card's Start is: a saved go's, the hand-off's a
     coordinator's proposal starts, or the ask's own. */
  const openingId = approved?.ask_id ?? target?.ask_id ?? ask?.ask_id;
  const openingSeq = approved?.opened_seq ?? target?.opened_seq ?? ask?.opened_seq;
  const handoffOpening = handoffGo && openingId && openingSeq ? { ask_id: openingId, opened_seq: openingSeq, storeEpoch: ask?.storeEpoch } : null;
  /* What became of the hand-off's last start, whichever copy of its card, or
     the window's sender, began it (startRecord.ts). */
  const startRecord = useStartRecord(handoffOpening);
  const running = startRecord?.state.kind === 'running' ? startRecord : null;
  /* A hand-off opens on the pick the person chose for its start, on a card or
     in the sign-off's picks pill, from its first render and after that start
     ended without the agent, and shows that pick while the start runs, so its
     checks and its Start read it. A start on the pick the ask proposes, such as
     Auto's, leaves the picks the person set on this card since. */
  const handoffAsk = later && ask ? ask : null;
  const requestedPick = useSignOffStartPick(handoffAsk);
  /* The queue the Start stands in, and the click that made it, whose pick and
     line a Start from the queue's row sends again. */
  const queueAsk = (later ? ask : routed ? route : null) ?? null;
  const queue = queueAsk?.queued_start ?? null;
  const queueWaits = queueAsk !== null && waitsInQueue(queueAsk);
  const queuedClick = handoffAsk?.queued_start?.click ?? null;
  const keptPick: StartRecordPick | null = useKeptStartPick(handoffAsk) ?? queuedClick?.pick ?? requestedPick;
  const initial = proposal.model_alias ? { ...opened, model: proposal.model_alias } : opened;
  const selectedPick = edited ?? (keptPick ? menuPick({ ...keptPick, model: keptPick.model_alias ?? keptPick.model }) : initial);
  /* Keep a running click on its displayed version. Once it waits on the
     person, the family follows the current sign-in and catalog again. */
  const picked = handoffAsk && running?.own_pick ? menuPick(running.pick)
    : resolveClaudeAlias(selectedPick, { models, modelMeta }, keptPick?.model ?? opened.model);
  const pickedHarness = picked.harness ?? 'claude_code';
  /* The line as the go records it on the picked harness: one that still
     opens with the words for the proposal's harness gets the picked
     harness's, as cowork-server's start_line_for_harness does, so the card
     shows and sends the line the agent gets. */
  const line = approved?.start_line
    ?? startLineForHarness(editedLine ?? queuedClick?.start_line ?? proposal.start_line ?? '', proposal.start_line_heads, proposedHarness, pickedHarness);
  /* A saved go shows the pick it recorded, so its harness, not the
     proposal's suggestion, decides the permission line. */
  const shownHarness = (approved?.pick ?? picked).harness ?? 'claude_code';
  const pick: FactoryStartPick = approved?.pick ?? permissionPick(picked, ask?.permission);
  const choosePick = (next: FactoryStartPick) => {
    const nextHarness = next.harness ?? 'claude_code';
    if (nextHarness !== pickedHarness || next.launch_mode !== picked.launch_mode) {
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
    setEdited(menuPick(keepClaudeAlias(selectedPick, picked, next)));
  };
  const permissionFor = startable && ask ? permissionTarget(ask, shownHarness, pick.launch_mode, projectId) : null;
  const permissionAsk = routed ? route : ask;
  const autoClick = needsAutoClick(pick, permissionAsk);
  /* Auto starts an Anton agent, one that writes no code included, only while
     Anton's write approval holds every write, since every Anton agent can run
     a cell that writes (auto_answer in cowork-server's
     cowork/factory/auto_mode.py). Its card says why Auto won't. */
  const antonGap = startable && permissionAsk && shownHarness === 'anton'
    ? antonApprovalGap(permissionAsk.anton_write_approval ?? null) : null;
  const hostedPermissionChanged = ask?.launch_failure_reason === 'permission_changed' && ask.proposal?.launch_mode === 'mindshub';
  const agent = writer('writers.' + proposal.flow_agent);
  /* The picks an open hand-off's agent suggested, from its proposal's
     `recommended_*` fields, never from the ask's prefill. */
  const suggestion = ask?.handoff?.kind === 'next' ? ask.proposal?.suggestion?.pick : undefined;
  const suggested = suggestion && proposal.model_alias
    ? { ...suggestion, model: resolveClaudeAlias(initial, { models, modelMeta }, opened.model).model } : suggestion;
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
  const branch = useBranchLine(approved?.work_item_id ?? ask?.work_item_id, proposal.flow_agent, workKind, shown && startable, running !== null);
  /* The work item's repositories, which the row above the branch line shows and
     changes until each has its branch. */
  const unselected = startRecord !== null && startRecord.state.kind !== 'running' && needsRepositories(startRecord.state);
  const repositories = useHandoffRepositories({ workItemId: ask?.work_item_id, ask: (routed ? route : ask) ?? null, agent,
    active: shown && startable && handoffGo && takesBranch && !approved,
    refused: unselected || (branch.check?.ok === true && branch.check.check.refusal === 'no_repository_selected') || branch.refusal?.error === 'no_repository_selected' });
  /* The row and Remove each save the whole list, so one waits for the other. */
  const removing = Boolean(removal?.leaving.length);
  const lineRemoval = handoffGo && removal ? { ...removal,
    offReason: removal.offReason ?? (repositories.edits.unsettled ? t('workItemPage.startCard.repositories.saving', { ns: 'factoryInbox' }) : undefined) } : null;
  /* The agent whose sign-off opened the hand-off. A Send back's redo follows none. */
  const signedOff = (routed ? route : ask)?.handoff;
  /* A hand-off's skill lines: one for each of the agent's skills, the work
     item's kind's and then its own, that isn't the built-in in the ask's
     Project. None on a harness the skills don't reach, such as a Codex tab,
     and none until the read answers. */
  const hasDependencies = useSkillDependenciesSupported();
  const skillLayers = useSkillLayers({ projectId, enabled: later && shown && startable && !hasDependencies });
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
  const { view: permission, settingsFixed } = usePermissionView(shown ? permissionFor : null,
    target ? target.agent_folder : ask?.agent_folder, settingsRefusal);
  /* A writer's opening is the go's: a routed Start's go is the hand-off's. */
  const openingItem = approved?.work_item_id ?? ask?.work_item_id;
  const openingPart = routed ? target?.part_label : proposal.part_label;
  const queueServed = useQueuedStartServed();
  /* A Start from a queue that an agent's own task keeps waiting takes the
     folder from that agent, task and all. */
  const takesBackground = queueServed && queue?.waits_on === 'background';
  const opening: WorktreeOpening | null = shown && startable && openingId && openingSeq && openingItem && writesCode(proposal.flow_agent)
    ? { ask_id: openingId, opened_seq: openingSeq, work_item_id: openingItem, flow_agent: proposal.flow_agent, part_label: openingPart,
      ...(takesBackground && { take_background: true }) }
    : null;
  const writerOpening = opening !== null;
  const preview = useWorktreePreview(opening);
  const previewed = preview.call?.kind === 'ok' ? preview.call.value : null;
  const worktree: WorktreeTarget | undefined = opening && previewed ? startWorktreeTarget(opening, previewed) : undefined;
  /* A hand-off's Start queues behind the agent that works in the folder. A
     saved go has its click already, so its launch waits for the folder. */
  const queues = handoffGo && !approved && !held && queueServed;
  const queueOffer = useQueueOffer(previewed, agent, queues && !queue);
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
  /* What the hand-off's last start ended on, which every copy of its card
     shows, one that mounts after it included. A saved go's card shows only
     what its launch refused that go on. */
  const ended = startRecord && startRecord.state.kind !== 'running' && !queueWaits && (!approved || leavesGo(startRecord)) ? startRecord.state : null;
  /* A branch refusal shows on the card's branch line. */
  const recordedRefusal = ended?.kind === 'refused' && ended.refusal.code === 'branch_refused' ? ended.refusal.refusal : null;
  const endedRefusal = ended?.kind === 'refused' && ended.refusal.code !== 'branch_refused' && ended.refusal.code !== 'row_pending' ? ended.refusal : null;
  const endedHeld = ended?.kind === 'held' ? ended.held : null;
  const endedLine = endedHeld && startEndLine({ kind: 'held', held: endedHeld }, agent, startRecord?.pick.harness, t);
  /* The checks, the skills and the folder a start held on show on the card as
     they are now, so it only says the ends nothing else on it does. */
  const endedWords = endedHeld && (endedHeld.by === 'read_failed' || endedHeld.by === 'not_sent' || endedHeld.by === 'answer_refused') ? endedLine : null;
  /* The window's sender tries the start again by itself, so it failed at nothing. */
  const waiting = ended !== null && startWaits(ended);
  const showRecordedRefusal = useEffectEvent((refusal: BranchRefusal | null) => {
    if (refusal) branch.refused(refusal);
    else branch.clearRefusal();
  });
  useEffect(() => { showRecordedRefusal(recordedRefusal); }, [recordedRefusal]);
  /* A reload of the window empties the record while desktop main still holds
     the branch refusal. An open hand-off's card takes it back, once desktop
     main's own start ended where one runs (useStartsElsewhere). */
  const recordedStart = ({ storeEpoch, ...of }: NonNullable<typeof handoffOpening>, onPick: FactoryStartPick, ownPick: boolean,
    accepted: readonly LaunchCheck[]): StartOf => ({
    ...of, store_epoch: storeEpoch, work_item_id: approved?.work_item_id ?? ask?.work_item_id ?? null, agent: proposal.flow_agent,
    pick: { ...menuPick(onPick), ...(!approved && selectedPick.model && selectedPick.model !== onPick.model && { model_alias: selectedPick.model }) },
    own_pick: ownPick, accepted, ...(approved && { saved_go: true }) });
  const restoreRefusal = useEffectEvent((refusal: HeldBranch) => {
    const handedOff = routed ? route : ask;
    if (handedOff) restoreRefusedStart(handedOff, refusal);
  });
  /* A queue says itself what its start waits on, and names a branch refusal by its code alone. */
  const lostRefusalOf = startable && takesBranch && !approved && !answered && (!queue || queue.hold?.code === 'branch_refused')
    ? handoffOpening?.ask_id ?? null : null;
  useEffect(() => {
    if (!lostRefusalOf) return;
    let live = true;
    factoryLaunch.heldSetup(lostRefusalOf).then((refusal) => {
      if (live && refusal?.code === 'branch_refused') restoreRefusal(refusal);
    }, () => undefined);
    return () => { live = false; };
  }, [lostRefusalOf]);
  /* The run of this card's Start, which names the answer it sends. A first
     agent that makes a branch has one too, for the page's stage row. */
  const run = useRef<StartRun | null>(null);
  const firstOpening = !handoffGo && startable && takesBranch && openingId && openingSeq
    ? { ask_id: openingId, opened_seq: openingSeq, storeEpoch: ask?.storeEpoch } : null;
  const begin = handoffOpening ? (finalPick: FactoryStartPick, warnings: readonly LaunchCheck[]) => {
    run.current = beginStart(recordedStart(handoffOpening, finalPick, routed || isOwnPick(finalPick, proposal), warnings));
    return run.current;
  } : firstOpening ? (finalPick: FactoryStartPick, warnings: readonly LaunchCheck[]) => {
    run.current = beginFirstStart(recordedStart(firstOpening, finalPick, false, warnings));
    return run.current;
  } : undefined;
  /* The writer's folder as the click finds it, since its agent can begin or
     end a turn after the card's last read: the session to queue behind, or the
     folder to take. */
  async function readFolder(of: WorktreeOpening): Promise<{ holder: string } | { holder: null; worktree: WorktreeTarget | undefined }> {
    const stop = (by: HeldBy) => {
      preview.refresh();
      return new StartHeld(startEndLine({ kind: 'held', held: by }, agent, pick.harness, t), by);
    };
    const read = await factoryLaunch.previewWorktree(of).catch(() => WORKTREE_UNREACHABLE);
    if (read.kind !== 'ok') throw stop({ by: 'read_failed' });
    const holder = queueHolder(read.value);
    if (holder) return { holder };
    if (read.value.holder_busy) throw stop({ by: 'gate', hold: 'holder_busy' });
    return { holder: null, worktree: startWorktreeTarget(of, read.value) };
  }
  async function start(finalPick: FactoryStartPick, memory_level: MemoryLevel | null, signal: AbortSignal, action: SetupAction | undefined,
    shownChecks: ShownChecks, codexCheckouts?: readonly CodexCheckout[]) {
    const id = openingId;
    const seq = openingSeq;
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
          const actual = workItemId && await readInTime<LaunchOpening | null>(handoffGo ? readLaunchOpening(workItemId, signal, id)
            : readFirstStart(workItemId, signal));
          if (!actual || actual.ask_id !== id || actual.opened_seq !== seq || actual.state === 'open' || !samePick(actual.pick, finalPick)
            || (handoffGo && (!('start_line' in actual) || actual.start_line !== line))) {
            throw new StartRequestError(t('startBox.proposalChanged'));
          }
          if (actual.state === 'approved' && actual.session_id && !action) throw new StartRequestError(t('startBox.preparing'));
        }
        signal.throwIfAborted();
        run.current?.asks();
        result = await launchSavedStart(workItemId, proposal.flow_agent, () => factoryLaunch.launch(id, action, {
          expectedOpenedSeq: seq, ...shownChecks, ...launchHarness(finalPick, codexCheckouts, workItemId),
          ...(worktree && { worktree }), ...(branch.target && { branch: branch.target, ...(handoffGo && { branchApproval: 'approved' as const }) }),
        }));
      } else {
        if (!ready || !ask || (ask.expires_at && Date.parse(ask.expires_at) <= Date.now())
          || (routed && !hasOpeningSequence(ask.opened_seq))) throw new StartRequestError(t('startBox.answerFailed'));
        const body: LaunchAnswer = { decision: 'start', opened_seq: seq, pick: finalPick, memory_level, ...(handoffGo && { start_line: line }),
          ...(routed && { coordinator_proposal: { ask_id: ask.ask_id, opened_seq: ask.opened_seq! } }) };
        setSentRoute(target);
        const folder = queues && opening ? await readFolder(opening) : { holder: null, worktree };
        if (folder.holder !== null) {
          /* The run stays at its checks: nothing starts yet (startMayQueue). */
          await putQueuedStart(id, queueRequest(body, folder.holder, shownChecks, branch.target, codexCheckouts));
          return null;
        }
        run.current?.asks(body);
        try {
          /* The trailing arguments go only when set. */
          result = await (codexCheckouts ? onAnswer(id, body, shownChecks, branch.target, folder.worktree, codexCheckouts)
            : onAnswer(id, body, shownChecks, branch.target, ...(folder.worktree ? [folder.worktree] as const : [])));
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
      /* An open hand-off's comes from its start record, as on every copy. */
      if (!(handoffGo && !approved) && !result.ok && result.refusal.code === 'branch_refused') branch.refused(result.refusal.refusal);
      if (!result.ok && result.refusal.code === 'worktree_busy') preview.refresh();
      if (!signal.aborted) {
        if (!result.ok && result.refusal.code === 'launch_failed' && result.refusal.reason === 'config_unreadable') {
          setSettingsRefusals(count => count + 1);
        }
        if (result.ok) onStarted?.(result.agent);
        setEdited(menuPick(keepClaudeAlias(selectedPick, picked, finalPick)));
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
        run.current?.ended(result);
        throw new StartRequestError(t('asks.states.workItemChanged'));
      }
      return result;
    } finally {
      recovery?.refresh();
      if (!signal.aborted) setLaunching(false);
    }
  }
  if (!shown) return null;
  /* The warnings the person went past for this ask: the ones of their last
     start or queued click, and the one a held queue's row names in full. */
  const heldWarning = heldOnWarning(queue);
  const accepted = [...(startRecord?.accepted ?? queuedClick?.warnings ?? []), ...(heldWarning ? [heldWarning] : [])];
  /* Start stays off while the gate that Auto's Start reads too holds
     (startHold): on a desktop that can't launch the pick's harness, until the
     writer's folder reads and while its holder is busy with no queue to wait
     in, and until a settings file the reading names as unknown reads again,
     since that file stops the launch only after the branch and worktree
     exist. It stays off too while the click it already had waits in the
     queue. */
  const gated = startHold({ pick, writer: writerOpening, preview: previewed, queues,
    reading: permission?.kind === 'reading' ? permission.reading : null }) !== null;
  /* The agent gets the start line as the user's own first prompt, so the
     card shows the line for the harness it picks: a hand-off's to edit, any
     other proposal's read-only, and the coordinator that wrote it, by its
     launch name, when one did. A first agent's line is all the sidecar's
     words, which the sidecar records for the picked harness at the go. Only a
     coordinator proposes an agent, so the line names it by its kind. */
  const offered = ask?.proposal;
  /* In Details they lead the Before tab, inside the composer. The note on
     changed repositories names no button: Start reads Start anyway where a
     check warns. */
  const lead = <>
    {!hostedPermissionChanged && ask?.launch_failure_reason !== 'mindshub_cost_records_pending'
      && !(settingsFixed && ask?.launch_failure_reason === 'config_unreadable') && refusalNote}
    {(endedHeld?.by === 'reopened' || endedHeld?.by === 'removed') && <p role="note" className="m-0 text-sm text-ink-2">{t('agentStart.held.notOnThem', { agent })}</p>}
    {waiting && endedWords && <p role="note" className="m-0 text-sm text-ink-2">{endedWords}</p>}
    {offered?.proposed_by_session_id && !later && <p className="m-0 text-xs text-ink-3">
      {t('asks.proposedBy', { agent: writer('writers.coordinator') })}
    </p>}
  </>;
  return <>
    {!details && lead}
    {/* A routed Start launches in the hand-off's checkouts, which a work item's
        repository change updates on the hand-off alone. */}
    <HostedStartComposer projectId={projectId} repositories={(routed ? route?.proposal?.repositories : undefined) ?? offered?.repositories ?? proposal.repositories}
      agentFolder={(target ? target.agent_folder : ask?.agent_folder) ?? null}
      agent={agent} flowAgent={proposal.flow_agent} workKind={workKind} startable={startable}
      claudeOnly={!later && Boolean(offered?.proposed_by_session_id)}
      ready={startable && (!handoffGo || Boolean(line.trim())) && (held || recoverable || (ready && Boolean(ask?.opened_seq)))}
      startLine={routed ? line : undefined}
      startOff={startOff || branch.startOff || repositories.startOff || removing || claimed || gated || queueWaits || running !== null}
      settingsFixed={settingsFixed}
      pick={pick} onPick={choosePick} freezePick={held || Boolean(approved) || queueWaits || running !== null} approvedPick={held || Boolean(approved)}
      onBegin={begin} onStart={start}
      handoff={later ? { flowAgent: proposal.flow_agent, startLine: line, onNotNow, canDefer: ready, deferWaits: waits, suggested } : undefined}
      underStart={underStart} details={details} asks={repositories.asking} queueOffer={queueOffer}
      summary={!startable ? <>{details && lead}<p role="note">{t('asks.laterAgentWaits', { agent })}</p></> : <>
        {details && lead}
        {autoClick && <p role="note">{t('launch.refusals.go_auto_skips_asks')}</p>}
        {claimed && !recovery?.held && <p role="status">{t('startBox.preparing')}</p>}
        {durable?.opening && <p className="text-sm text-ink-3">{t('startBox.prefillSource.' + durable.opening.prefill_source)}</p>}
        {/* A hand-off's card heads its checks itself (HostedStartComposer). */}
        {!later && permission && !details && <p className="factory-launch-checks__heading">{t('launch.before', { agent })}</p>}
        {repositories.shown && <HandoffRepositories row={repositories} agent={agent}
          signedOff={signedOff && !signedOff.sent_back ? writer('writers.' + signedOff.flow_agent) : null}
          disabled={launching || running !== null || held || removing} />}
        {branch.active && repositories.namesBranch && <BranchLine line={branch} agent={agent} projectId={projectId} launching={launching || running !== null}
          removal={lineRemoval} />}
        {shown && antonGap && <AntonWriteApprovalLine gap={antonGap} />}
        {permission && <PermissionLine view={permission} flowAgent={proposal.flow_agent} agent={agent} workItemMode={workItemMode}
          model={pick.model} />}
        {queue && queueAsk && <QueueLine ask={queueAsk} queue={queue} agent={agent} harness={shownHarness} onHolderEnded={preview.refresh} />}
        {writerOpening && !repositories.asking && <WorktreeCheck call={preview.call} agent={agent} onHolderEnded={preview.refresh}
          busyLine={queue ? null : queueOffer ?? undefined} />}
        {later && <div className="factory-handoff__line">
          <label><span id={startLineLabel}>{t('handoff.startLine')}</span>
            <textarea rows={2} value={line} readOnly={Boolean(approved || held || launching || running || queueWaits)}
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
      models={models} modelMeta={modelMeta} heldRefusal={recovery?.held ?? (queue ? endedRefusal : spawnChecks ?? antonRefusal ?? endedRefusal)
        ?? (!queue && pick.launch_mode === 'mindshub' && ask?.launch_failure_reason === 'mindshub_cost_records_pending'
          ? { code: 'go_refused', go: 'mindshub_cost_records_pending' } : null)}
      heldError={waiting ? null : endedWords} starting={running !== null} retries={ended ? endRetriesOnCard(ended) : branchRefusalRetries(branch.refusal)}
      accepted={accepted} pastWarnings={branchRefusalRetries(branch.refusal)}
      onReread={askId ? () => dropSpawnChecks(askId) : undefined} onPendingConfirmed={onStarted}
      failureMessage={t('startBox.answerFailed')}>
      {offered && !later && <StartLine text={line} />}
    </HostedStartComposer>
  </>;
}
