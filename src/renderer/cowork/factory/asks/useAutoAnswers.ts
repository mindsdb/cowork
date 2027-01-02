/*
 * The window's Auto sender. The sidecar decides which open ask Auto answers,
 * and how, and says so in the ask's `auto` (parseAutoAnswer). For each such
 * ask the window sends that answer for the ask's opening, marked `by_auto`,
 * through the same `answer` a card's click calls (useFactoryAsks), so a
 * Start makes the same branch, opens the same folder and launches the same
 * way a click on Start would. Nothing here decides whether Auto answers: an
 * ask without `auto` waits on the user.
 *
 * A Start goes only while the repositories, the checks and the skill
 * preview its card reads before a Start are ready and clear
 * (readRepositoryCheck, readStartChecks, readSkillPreview), and while the
 * start gate that keeps the card's Start off holds nothing (startHold): a
 * repository that needs a clone, or a check or skill that needs the user's
 * review, leaves the ask to the user's own Start, on the card that shows it,
 * as does a work item that names none of its Project's several repositories
 * where the agent needs a branch, and a busy writer's folder waits for Auto's
 * next try, for as long as its holder stays busy. A launch that starts no
 * agent is kept as a card's own Start keeps it (launchAnswered).
 *
 * Each Start of a hand-off's agent writes the ask's start record, and what
 * became of it after (startRecord.ts), so every copy of the ask's card shows
 * the start this window makes. A start the person's click asked for, on a
 * sign-off or a Send back, writes it before it reads anything. Auto's writes
 * it as it asks the sidecar, and so does the redo's try after its first, so
 * the card stays the person's to pick on and to start while such a try reads
 * its checks. Where the person's own Start began meanwhile, or chose another
 * pick, the try sends nothing. A Start whose reads don't answer in time
 * (readInTime) holds as one whose read failed.
 *
 * The sidecar checks each answer again when it lands, and refuses one that no
 * longer holds with 409 `auto_declined`. An opening is done once the sidecar
 * answered it: a receipt, a refusal with a status, or a launch's result. A
 * refusal is silent: the ask stays open and waits on the user, and a Start
 * the sidecar declined keeps nothing (startDeclined). A launch that was
 * refused is done too, also one that left its ask open, as when the branch
 * route could make no branch: Auto tries that opening once, and the ask waits
 * on the user's own Start or on a newer opening. A send that reached no
 * sidecar goes again: after a network failure at most AUTO_RETRIES times in a
 * row, and for any send this window didn't make or finish, on a timer, after
 * each wait of AUTO_LOCAL_RETRY_MS in turn. A Start a busy holder's folder
 * keeps back goes on after the last wait, at that wait, until the holder
 * frees it.
 *
 * The sender starts a Send back's redo the same way: the next-agent ask a
 * Send back opened, while the sidecar marks it `starts` (handoff.sent_back),
 * on the picks the sent-back attempt ran on. The person's Send back is the
 * go, so that Start is marked `by_send_back`, not `by_auto`. Its pick carries
 * no ask_first: the work item's Mode sets the agent's permission at the go.
 * The sidecar refuses it with 409 `go_changed` once it no longer
 * holds, and the redo then waits on the person's Start, as Auto's does.
 *
 * It starts a sign-off's next agent the same way, when the person signed off
 * by the button named for the next stage, which records the start it asks
 * for (signOffStarts.ts): the next-agent ask that Sign off opened, for the
 * agent the button named, on the pick the person chose in the stage's picks
 * pill, or the ask's own pick when they chose none. The person's click is
 * the go, as on a card's Start, so that Start carries neither `by_auto` nor
 * `by_send_back`, and its pick carries no ask_first, as a Send back's does.
 * It goes past a warning the sign-off's card showed the person, and past no
 * other. It gets one try: a check or hold that needs the person, or a refusal,
 * leaves the card open on the person's pick for their own Start, and Auto
 * sends nothing for that ask while its start record keeps the pick. A pill the
 * person left as it was names the ask's own pick, so it keeps none, and Auto
 * answers the ask as it says. Where another agent still works in the folder,
 * that try queues the Start as a card's click does (queuedStart.ts), and
 * desktop main starts the agent once the folder is free. Auto's own Start and
 * a redo's never queue. The sender sends nothing for an ask that holds a
 * queued Start.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makesBranch, type BranchTarget } from '../../../../shared/factory-branch';
import { diagnostic } from '../../../../shared/diagnostics';
import { isServiceHarness, type FactoryStartPick, type HostedHarness, type MemoryLevel } from '../../../../shared/factory-contract';
import type { CodexCheckout, LaunchAnswer, LaunchResult } from '../../../../shared/factory-launch';
import { startWorktreeTarget, writesCode, type WorktreePreview, type WorktreeTarget } from '../../../../shared/factory-worktree';
import { factoryLaunch } from '../../../platform/host';
import { needsRepositoryPick } from '../inbox/StartCardRepositories';
import { readProjectRepositories } from '../inbox/useProjectRepositories';
import { launchGate } from '../launch/LaunchChecks';
import { holdsStart, holdsUnseenWarning, skillPreviewGate } from '../skills/DependencyChecks';
import { readSkillPreview, skillDependenciesServed } from '../skills/skillDependencies';
import { isOwnPick, menuPick, proposalPick } from '../start/firstStart';
import { codexTrustCheckouts, readRepositoryCheck } from '../start/HostedStartComposer';
import { keepSpawnChecks } from '../start/spawnChecks';
import { queuedStartServed, queueHolder, queueRequest } from '../start/queuedStart';
import { shellRunsLaunchMode, startHold, type StartHold } from '../start/startGate';
import { readInTime } from '../start/readInTime';
import {
  beginStart, beginUnattendedStart, failedInGit, followStarts, holdUnattendedStart, keptStartPick, restoreRefusedStart, runsElsewhere, startRecordOf,
  startRuns, type HeldBy, type StartOf, type StartRecordPick, type StartRun,
} from '../start/startRecord';
import {
  readStartChecks, seenWarnings, setHostedChecks, shownStartChecks, startCheckContext, type ShownChecks,
} from '../start/useHostedPreflight';
import { NO_KEPT_STARTS, startAnswered, startDone, startFailed, startSent, withoutSuperseded, type KeptStarts } from './keptStarts';
import { askForRepositories, dropSignOffStart, NO_SIGN_OFF_CHECKS, signOffStartFor, type SignOffChecks } from './signOffStarts';
import { hasOpeningSequence, type AutoAnswer, type FactoryAnswerBody, type FactoryAsk } from './types';
import { answerNotSent, heldAnswer, networkFailure, putQueuedStart, StartAnswerRefused, StartGoChanged } from './useFactoryAsks';

const LOGGER = 'renderer.factory.auto-answers';

/* How many times a send whose request failed on the network goes again. */
export const AUTO_RETRIES = 2;
/* The wait before each such send again, in ms. */
export const AUTO_RETRY_MS = 2_000;
/* The waits, in ms, before the window tries one opening's answer again
   after a try it couldn't make or that reached no sidecar, one for each try
   again: three tries after the first, on a timer, whatever renders happen. */
export const AUTO_LOCAL_RETRY_MS: readonly number[] = [5_000, 15_000, 45_000];

/* One Auto answer as the click path takes it: the body, and for a Start the
   checks, branch and folder its launch carries, as the card's Start sends. */
export interface AutoAnswerCall {
  readonly body: FactoryAnswerBody;
  readonly shownChecks?: ShownChecks;
  readonly branch?: BranchTarget;
  readonly worktree?: WorktreeTarget;
  /* The harness whose checks a Start read before it went, which the cards
     on it show. A Codex engine or Anton Start reads none. */
  readonly hosted?: HostedHarness;
  /* A Codex tab Start's checkouts, whose Codex config its checks read and
     desktop main reads again before the go. */
  readonly codexCheckouts?: readonly CodexCheckout[];
  /* The session that still works in the writer's folder, which a sign-off's
     Start queues behind. Absent for a Start that goes now. */
  readonly behind?: string;
}

/* useFactoryAsks's `answer`, the one path each card's click takes. A Start
   answers with its launch's result. */
export type AnswerPath = (askId: string, body: FactoryAnswerBody, shownChecks?: ShownChecks, branch?: BranchTarget,
  worktree?: WorktreeTarget, codexCheckouts?: readonly CodexCheckout[]) => Promise<void | LaunchResult>;

/* What became of one try at an ask's Auto answer. The sidecar answered
   `sent` and `refused`, so the opening is done. `launch_refused` is a Start
   whose launch started no agent, such as one whose branch couldn't be made:
   the opening is done too, whether or not the ask is still open, so no try
   repeats what refused it. `waits` is a Start that only
   the user can make, such as one whose repository needs a clone: the opening
   waits on the user's own Start, and no try is spent on it. `unsendable` and
   `not_sent` are this window's own: it couldn't make the answer now, such as
   a Start whose Project or folder it can't read, or whose checks need the
   user's review, or the answer reached no sidecar. A later try may send
   those. `busy` is a Start whose writer's folder a busy agent holds: a later
   try sends it once the holder frees the folder, so the tries go on for as
   long as the holder stays busy. */
export type AutoSendOutcome = 'sent' | 'refused' | 'launch_refused' | NoCallOutcome | 'not_sent';

type NoCallOutcome = 'waits' | 'unsendable' | 'busy';

/* No answer this window can send now, and what holds it. The outcome is
   `waits` for one only the user can make, `unsendable` for one a later try
   may make, and `busy` for a Start a busy holder's folder keeps back. */
interface NoCall {
  readonly outcome: NoCallOutcome;
  readonly held: HeldBy;
}

/* The ask lacks what its Start sends. */
const UNREADABLE: NoCall = { outcome: 'unsendable', held: { by: 'read_failed' } };

/* What a try makes of each hold of the start gate. This desktop's shell
   doesn't change while it runs, so only the user's own pick or update starts
   that agent. A busy holder frees its folder once it goes idle or ends, and
   the other holds may read clear on a later try. */
const HOLD_OUTCOMES = {
  shell: 'waits', folder_unread: 'unsendable', holder_busy: 'busy', settings_unknown: 'unsendable',
} as const satisfies Record<StartHold, NoCallOutcome>;

/* The Start of the next-agent ask a Sign off opened, which the person's click
   on the sign-off asked for (signOffStarts.ts): the sign-off it came from,
   the pick the person chose, or null for the ask's own, and the checks the
   sign-off's card showed. */
export interface SignOffStartAnswer {
  readonly decision: 'sign_off_start';
  readonly signOffAskId: string;
  readonly pick: StartRecordPick | null;
  readonly shown: SignOffChecks;
  /* The list of cards the person clicked in, which opens the ask's card where
     the start needs a repository first (askForRepositories). */
  readonly list?: string;
}

/* What the sender sends for one opening: the sidecar's Auto answer, the
   Start of a Send back's redo the sidecar marks `starts`, or the Start a
   sign-off's click asked for. */
export type SenderAnswer = AutoAnswer | { readonly decision: 'send_back_start' } | SignOffStartAnswer;

const SEND_BACK_START: SenderAnswer = { decision: 'send_back_start' };

/* What the sender sends for `ask`, or null when the ask waits on the user.
   The start a sign-off's click asked for goes first, on the pick its pill
   showed, even where Auto would start the ask on the proposal's own pick:
   the button the person clicked named that pick. While the ask's start
   record keeps a pick the person chose (keptStartPick), from that start's one
   try or from a card's Start, the sender sends nothing for the ask, also once
   it opened again on other repositories, so the agent never starts on a pick
   the person didn't choose. Nor does it after Git failed the start, also once
   the person took a repository off: that saves the list and starts nothing.
   An ask that holds a queued Start has its click, so the sender leaves it to
   desktop main and the person. */
export function senderAnswer(ask: FactoryAsk): SenderAnswer | null {
  if (ask.state !== 'open' || ask.kind === 'skill_stop' || ask.queued_start) return null;
  const signedOff = signOffStartFor(ask);
  if (signedOff) return { decision: 'sign_off_start', signOffAskId: signedOff.ask_id, pick: signedOff.pick, shown: signedOff.shown,
    ...(signedOff.list !== undefined && { list: signedOff.list }) };
  /* Auto must also wait for a click on the refreshed proposal after the
     sidecar dropped an unavailable suggestion. */
  if (ask.proposal?.unavailable_suggested_model || keptStartPick(ask) || failedInGit(startRecordOf(ask))) return null;
  if (ask.auto) return ask.auto;
  return ask.handoff?.sent_back === 'starts' ? SEND_BACK_START : null;
}

/* Whose go a Start the sender makes is: Auto's, a Send back's, or the
   click on a sign-off's button, with the pick that click chose, or null for
   the ask's own, and the checks its card showed. */
type StartGo =
  | { readonly by: 'auto' }
  | { readonly by: 'send_back' }
  | { readonly by: 'sign_off'; readonly pick: FactoryStartPick | null; readonly shown: SignOffChecks };

/* What a Start's body says of its go. The sidecar takes a body with neither
   mark as the person's own click, as a sign-off's button is. */
const GO_MARKS = {
  auto: { by_auto: true }, send_back: { by_send_back: true }, sign_off: {},
} as const satisfies Record<StartGo['by'], Pick<LaunchAnswer, 'by_auto' | 'by_send_back'>>;

/* The pick a sign-off's Start sends: the menus' picks alone of the one the
   person chose, or the ask's own. A Start sends no ask_first, and the engine
   mode it sends comes from the ask's permission line, never from the pill. */
function sentPick(proposal: NonNullable<FactoryAsk['proposal']>, pick: FactoryStartPick | null): FactoryStartPick {
  return pick ? menuPick(pick) : proposalPick(proposal);
}

/* The key Auto sends once for: the ask and the opening it answers. */
export function autoKey(ask: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>): string {
  return `${ask.ask_id}:${ask.opened_seq ?? ''}`;
}

/* The memory reading a card's Start sends with its answer
   (useFactoryMemorySample), read once. A read that fails sends none, as a
   card's missing reading does, and never holds the Start. */
async function memoryLevel(): Promise<MemoryLevel | null> {
  try {
    return (await factoryLaunch.readMemory())?.level ?? null;
  } catch {
    return null;
  }
}

/* The Start Auto sends for a next-agent ask: the proposal's picks as they
   are, with no ask-first and no start line, which the sidecar compares to the
   pick it chose, and the memory reading the card's Start sends. An engine
   pick carries the Code Project's mode, as the card's does. `waits` while a
   repository the card's Start reads needs a clone, or while the work item
   of an agent that needs a branch names none of the several its Project has,
   which keeps the card's Start off until the user acts. `unsendable` while the Project can't be
   read, which a later read may, and while the checks or the skill preview
   the card's Start reads hold a check: a warning is the user's to start past,
   and a refusal or a wait keeps the card's Start off too. A warning the
   sign-off's card showed the person (`go.shown`) holds nothing, and the Start
   acknowledges it as a card's Start anyway does (useHostedStart). While the start
   gate the card's Start reads holds (startHold), the try answers by the hold
   (HOLD_OUTCOMES): `waits` while this desktop can't launch the pick's
   harness, or a MindsHub pick on a shell without the MindsHub launch, which a
   click's submit refuses too, `busy` while the writer's folder is busy, and
   `unsendable` for the rest. A writer's folder follows the preview the card's
   Start reads. A Send back's redo and a sign-off's click are the person's
   go (`go`). Their pick carries no ask_first: the work item's Mode sets the
   agent's permission at the go. A sign-off's click that chose a pick in the stage's picks
   pill starts on that pick, and every read and hold below reads it in place
   of the proposal's. Where another agent works in its folder, it names that
   agent (`behind`), and the Start queues. */
async function startCall(ask: FactoryAsk, go: StartGo): Promise<AutoAnswerCall | NoCall> {
  const proposal = ask.proposal;
  if (!proposal || !hasOpeningSequence(ask.opened_seq)) return UNREADABLE;
  const chosen = go.by === 'sign_off' ? sentPick(proposal, go.pick) : proposalPick(proposal);
  const engine = chosen.harness === 'codex_engine';
  if (engine && !ask.permission) return UNREADABLE;
  const pick = { ...chosen, ...(engine && ask.permission && { engine_permission_mode: ask.permission.engine_mode }) };
  const workKind = proposal.work_kind ?? null;
  const workItemId = ask.work_item_id;
  const takesBranch = Boolean(workItemId) && makesBranch(proposal.flow_agent, workKind);
  /* The branch route refuses this start before it runs Git, so nothing is
     asked of it. It takes a Project's only repository by itself, and answers
     for a Project that didn't read here. */
  if (takesBranch && proposal.repositories?.length === 0
    && needsRepositoryPick(await readProjectRepositories(ask.project_id).catch(() => []))) {
    diagnostic(LOGGER, 'INFO', 'factory_auto_start_waits_on_repositories', { status: 'unselected', go: go.by });
    return { outcome: 'waits', held: { by: 'repositories', status: 'unselected' } };
  }
  /* The card's Start reads the opening's repositories first, for every
     harness (HostedStartComposer's useRepositoryCheck). */
  const repositories = await readRepositoryCheck(ask.project_id, proposal.repositories);
  if (repositories.status !== 'ready') {
    diagnostic(LOGGER, 'INFO', 'factory_auto_start_waits_on_repositories', { status: repositories.status, go: go.by });
    /* The Project read, or its read failed: readRepositoryCheck answers
       nothing else here. */
    const status = repositories.status === 'remote' ? 'remote' : 'failed';
    return { outcome: status === 'remote' ? 'waits' : 'unsendable', held: { by: 'repositories', status } };
  }
  const skillDependencies = await skillDependenciesServed();
  const context = startCheckContext({ projectId: ask.project_id, flowAgent: proposal.flow_agent, harness: chosen.harness,
    launchMode: chosen.launch_mode, skillDependencies, repositories });
  /* The card's Start reads a Codex tab's checks for the folder the ask
     names, else for the opening's only checkout, and a Start on a harness
     the sidecar runs, the Codex engine or Anton, reads none. Where the
     sidecar serves skill dependencies, it reads the agent's skill preview on
     every harness too. */
  const hosted: HostedHarness | undefined = isServiceHarness(chosen.harness) ? undefined : chosen.harness === 'codex_tab' ? 'codex_tab' : 'claude_code';
  const codexCheckouts = hosted === 'codex_tab' ? codexTrustCheckouts(repositories.checkouts, ask.agent_folder ?? null) ?? [] : [];
  const shown = go.by === 'sign_off' ? go.shown : NO_SIGN_OFF_CHECKS;
  const checks = hosted ? await readStartChecks(hosted, codexCheckouts, context) : [];
  const accepted = seenWarnings(shown.checks, checks);
  const waiting = checks.filter(check => !accepted.includes(check));
  let gate = launchGate(waiting);
  let held: HeldBy = { by: 'checks', checks: waiting };
  let skillWarningRevision: string | null | undefined;
  if (skillDependencies) {
    const skills = await readSkillPreview(ask.project_id, workKind, proposal.flow_agent, chosen.harness ?? 'claude_code');
    const checksGate = gate;
    if (shown.skills && !skills.refusal && !holdsUnseenWarning(shown.skills, skills)) skillWarningRevision = skills.warning_revision;
    else gate = skillPreviewGate(checksGate, { status: 'ready', value: skills });
    /* The checks' own hold is the one to name while they hold too. */
    if (checksGate === 'clear' && gate !== 'clear') {
      held = { by: 'skills', gate: gate === 'refused' ? 'refused' : shown.skills && holdsStart(shown.skills) ? 'changed' : 'warned' };
    }
  }
  if (gate !== 'clear') {
    diagnostic(LOGGER, 'INFO', 'factory_auto_start_waits_on_checks', { gate, go: go.by });
    /* The ask's card can still show the checks an earlier read answered, such
       as the sign-off's, and its Start goes by the ones it shows. */
    if (hosted) setHostedChecks(hosted, checks, codexCheckouts, context);
    return { outcome: 'unsendable', held };
  }
  const branch: BranchTarget | undefined = workItemId && takesBranch
    ? { workItemId, flowAgent: proposal.flow_agent, ...(workKind && { workKind }), name: null }
    : undefined;
  const writer = Boolean(workItemId) && writesCode(proposal.flow_agent);
  let preview: WorktreePreview | null = null;
  let worktree: WorktreeTarget | undefined;
  if (workItemId && writesCode(proposal.flow_agent)) {
    const opening = { ask_id: ask.ask_id, opened_seq: ask.opened_seq, work_item_id: workItemId, flow_agent: proposal.flow_agent,
      ...(proposal.part_label && { part_label: proposal.part_label }) };
    const call = await factoryLaunch.previewWorktree(opening);
    if (call.kind === 'ok') {
      preview = call.value;
      worktree = startWorktreeTarget(opening, call.value);
    }
  }
  /* The card's permission line reads the user's own Claude Code settings for
     the folder the ask names (usePermissionView). A read that fails sends
     nothing, as any read the answer needs. */
  const folder = ask.agent_folder ?? null;
  const reading = hosted === 'claude_code' ? await factoryLaunch.readPermission({ harness: 'claude_code', workingFolder: folder?.path ?? null,
    baseRef: folder?.base_ref ?? null, ...(chosen.launch_mode === 'mindshub' && { launchMode: 'mindshub', projectId: ask.project_id }) }) : null;
  const holder = go.by === 'sign_off' ? queueHolder(preview) : null;
  const behind = holder !== null && await queuedStartServed() ? holder : null;
  const hold = startHold({ pick: chosen, writer, preview, reading, queues: behind !== null }) ?? (shellRunsLaunchMode(chosen.launch_mode) ? null : 'shell');
  if (hold !== null) {
    diagnostic(LOGGER, 'INFO', 'factory_auto_start_waits_on_gate', { hold, go: go.by });
    return { outcome: HOLD_OUTCOMES[hold], held: { by: 'gate', hold } };
  }
  const body: LaunchAnswer = { decision: 'start', opened_seq: ask.opened_seq, pick,
    memory_level: await memoryLevel(), ...GO_MARKS[go.by] };
  /* The warnings the person saw on the sign-off, and no other. */
  const shownChecks: ShownChecks = { ...shownStartChecks(context, chosen.launch_mode, accepted), ...(skillWarningRevision && { skillWarningRevision }) };
  return { body, shownChecks, ...(hosted && { hosted }), ...(codexCheckouts.length > 0 && { codexCheckouts }),
    ...(branch && { branch }), ...(worktree && { worktree }), ...(behind !== null && { behind }) };
}

/* The answer `auto` names for `ask`, in the body each card's click sends, or
   why this window can't send it now. */
export async function autoAnswerCall(ask: FactoryAsk, auto: SenderAnswer): Promise<AutoAnswerCall | NoCall> {
  switch (auto.decision) {
    case 'start':
      return startCall(ask, { by: 'auto' });
    case 'send_back_start':
      return startCall(ask, { by: 'send_back' });
    case 'sign_off_start':
      return startCall(ask, { by: 'sign_off', pick: auto.pick, shown: auto.shown });
    case 'sign_off':
    case 'approve_review_edits':
      return hasOpeningSequence(ask.opened_seq) ? { body: { decision: auto.decision, opened_seq: ask.opened_seq, by_auto: true } } : UNREADABLE;
    case 'plan_accepted':
      return { body: { decision: 'plan_accepted', by_auto: true } };
    case 'answer':
      return { body: { answers: [{ index: 0, values: [auto.option], text: null }], by_auto: true } };
  }
}

/* The sidecar holds no go of Auto's Start: it refused the Start's answer
   with a 409, as `auto_declined` for a Start its rules no longer cover, or
   `ask_closed` after the user's own Start answered the opening first, or as
   a go that no longer held (`go_changed`). A refused answer reaches here only
   after its read found no go of this Start (postFirstStartAnswer). The ask
   waits on the user's own Start, as in Manual, so Auto keeps nothing. */
function startDeclined(cause: unknown): boolean {
  return cause instanceof StartAnswerRefused || cause instanceof StartGoChanged;
}

/* The same for a Start whose answer went with its branch: the branch route
   refused it (StartAnswerRefusal). */
function launchDeclined(result: LaunchResult): boolean {
  return !result.ok && result.refusal.code === 'start_answer_refused';
}

export interface AutoSendDeps {
  readonly answer: AnswerPath;
  readonly wait: (ms: number) => Promise<void>;
  /* Changes the Starts kept for the Inbox's list (keptStarts.ts). */
  readonly keep?: (change: (current: KeptStarts) => KeptStarts) => void;
  /* Whether another try of the opening follows a try that ended so. */
  readonly again?: (outcome: AutoSendOutcome) => boolean;
}

/* What a card's own Start does with its launch's result, for a Start that no
   card sent. The checks a Codex tab's spawn refused go to the ask's cards, as
   from ProposalStart, and the checks a launch refused on go to every card
   that reads them, as from useHostedStart. A launch that started no agent
   keeps its Start for the Inbox's list, as a click there does
   (FactoryAskCards), and one that started its agent drops the Start an
   earlier try kept. */
function launchAnswered(ask: FactoryAsk, call: AutoAnswerCall, result: LaunchResult, keep: AutoSendDeps['keep']): void {
  keepSpawnChecks(ask.ask_id, result);
  if (!result.ok && result.refusal.code === 'checks' && call.hosted) {
    setHostedChecks(call.hosted, result.refusal.checks, call.codexCheckouts, call.shownChecks?.checkContext);
  }
  keep?.(current => startAnswered(startSent(current, ask), ask, result));
}

/* Whether the sender's answer is a Start. */
function isStart(auto: SenderAnswer): boolean {
  return auto.decision === 'start' || auto.decision === 'send_back_start' || auto.decision === 'sign_off_start';
}

/* A hand-off's Start as its start record names it, or null for any other ask,
   which keeps no record. A hand-off's open ask takes no answer from the sender
   but a Start. A sign-off's click went past the warnings its card showed. */
function handoffStart(ask: FactoryAsk, auto: SenderAnswer): StartOf | null {
  if (ask.handoff?.kind !== 'next' || !ask.proposal || !hasOpeningSequence(ask.opened_seq)) return null;
  const clicked = auto.decision === 'sign_off_start' ? auto.pick : null;
  const pick = sentPick(ask.proposal, clicked);
  return { ask_id: ask.ask_id, opened_seq: ask.opened_seq, store_epoch: ask.storeEpoch, work_item_id: ask.work_item_id, agent: ask.proposal.flow_agent,
    pick: clicked?.model_alias ? { ...pick, model_alias: clicked.model_alias } : pick, own_pick: isOwnPick(pick, ask.proposal),
    ...(auto.decision === 'sign_off_start' && { accepted: auto.shown.checks.filter(({ level }) => level === 'warning') }) };
}

/* Whether the sender starts the hand-off's agent again after this try, with no
   click: a sign-off's click gets one try, and only Auto's own Start or a redo's
   follows it, on the ask's own pick. */
function startsAgain(ask: FactoryAsk, auto: SenderAnswer, handoff: StartOf | null): boolean {
  return auto.decision !== 'sign_off_start' || (!handoff?.own_pick && (Boolean(ask.auto) || ask.handoff?.sent_back === 'starts'));
}

/* Whether the person's click asked for this try, so the card shows it from its
   first read: a sign-off's one try, and a Send back's redo until a start of
   its opening ended without the agent. */
function clickedFor(ask: FactoryAsk, auto: SenderAnswer): boolean {
  return auto.decision === 'sign_off_start' || (auto.decision === 'send_back_start' && startRecordOf(ask) === null);
}

/* Whether desktop main still holds why it made no branch for the last start of
   the hand-off, which a reload took from this window. The ask then waits on the
   person, on the pick that start had. A start desktop main still runs ends
   first. `clicked` is this try's own run, which gives way. */
async function refusedBeforeReload(ask: FactoryAsk, clicked: StartRun | null): Promise<boolean> {
  if (!ask.proposal || !makesBranch(ask.proposal.flow_agent, ask.proposal.work_kind ?? null)) return false;
  const held = await factoryLaunch.heldSetup(ask.ask_id).catch(() => null);
  return held?.code === 'branch_refused' && restoreRefusedStart(ask, held, clicked);
}

/* Sends `ask`'s Auto answer through the click path, again after a network
   failure, at most AUTO_RETRIES times. Each send reads the Start's checks and
   folder anew. It answers what became of the try and never throws. A
   sign-off's click gets this one try: its start is spent as the try begins,
   so a later try, or an ask that opens again during it, waits on the person's
   own Start. A start the try didn't make leaves the pill's pick in the ask's
   start record, and the ask's Start card shows it and its checks for it. */
export async function sendAutoAnswer(ask: FactoryAsk, auto: SenderAnswer, deps: AutoSendDeps): Promise<AutoSendOutcome> {
  const handoff = handoffStart(ask, auto);
  /* A sign-off's click opened the ask, so no start of it came before. */
  const last = startRecordOf(ask);
  const first = handoff !== null && auto.decision !== 'sign_off_start' && (last === null || runsElsewhere(last));
  /* Another start of the ask runs, and what it becomes decides the ask. */
  const elsewhere = handoff !== null && startRuns(handoff.ask_id);
  const clicked = handoff && clickedFor(ask, auto) ? beginStart(handoff) : null;
  if (first && await refusedBeforeReload(ask, clicked)) return 'launch_refused';
  if (auto.decision === 'sign_off_start') dropSignOffStart(auto.signOffAskId);
  const outcome = elsewhere ? 'not_sent' : await sendWithRetries(ask, auto, deps, handoff, clicked);
  if (auto.decision === 'sign_off_start' && outcome !== 'sent') {
    diagnostic(LOGGER, 'INFO', 'factory_sign_off_start_left_to_user', { outcome });
  }
  return outcome;
}

/* A sign-off's click whose start needs a repository first opens the ask's card
   on that question, where the person clicked. Nobody clicked for any other
   start here, so its card waits closed. */
function openOnRepositories(ask: FactoryAsk, auto: SenderAnswer): void {
  if (auto.decision === 'sign_off_start' && auto.list !== undefined) askForRepositories(ask, auto.list);
}

/* `handoff` is the Start as its start record names it, or null for an ask that
   keeps none. `clicked` is its run where the person's click began it. Any other
   hand-off's run begins as the first send asks the sidecar. */
async function sendWithRetries(ask: FactoryAsk, auto: SenderAnswer, deps: AutoSendDeps, handoff: StartOf | null,
  clicked: StartRun | null): Promise<AutoSendOutcome> {
  let run = clicked;
  const again = (outcome: AutoSendOutcome) => startsAgain(ask, auto, handoff) && deps.again?.(outcome) === true;
  const hold = ({ held, outcome }: NoCall) => {
    if (run) run.held(held, again(outcome));
    else if (handoff) holdUnattendedStart(handoff, held, again(outcome));
  };
  for (let attempt = 0; ; attempt += 1) {
    let call: AutoAnswerCall | NoCall;
    try {
      call = await readInTime(autoAnswerCall(ask, auto));
    } catch {
      /* A read the answer needs failed, or didn't answer in time, so nothing
         went out. */
      diagnostic(LOGGER, 'INFO', 'factory_auto_answer_not_sent', { decision: auto.decision, reason: 'read_failed' });
      hold(UNREADABLE);
      return UNREADABLE.outcome;
    }
    if ('outcome' in call) {
      hold(call);
      if (call.held.by === 'repositories' && call.held.status === 'unselected') openOnRepositories(ask, auto);
      return call.outcome;
    }
    const start = isStart(auto);
    if (handoff && !run) {
      run = beginUnattendedStart(handoff);
      if (!run) return 'not_sent';
    }
    run?.asks(call.body);
    try {
      if (call.behind !== undefined && 'pick' in call.body) {
        await putQueuedStart(ask.ask_id, queueRequest(call.body, call.behind, call.shownChecks ?? {}, call.branch, call.codexCheckouts));
        run?.ended();
        return 'sent';
      }
      const result = await deps.answer(ask.ask_id, call.body, call.shownChecks, call.branch, call.worktree,
        ...(call.codexCheckouts ? [call.codexCheckouts] as const : []));
      const declined = Boolean(start && result && launchDeclined(result));
      /* Auto's own Start that the sidecar declined keeps nothing. */
      run?.ended(declined && auto.decision === 'start' ? undefined : result);
      if (declined) {
        diagnostic(LOGGER, 'INFO', 'factory_auto_start_declined', { path: 'branch' });
        return 'refused';
      }
      if (start && result) launchAnswered(ask, call, result, deps.keep);
      if (result && !result.ok && result.refusal.code === 'branch_refused' && result.refusal.refusal.error === 'no_repository_selected') openOnRepositories(ask, auto);
      if (!result || result.ok) return 'sent';
      diagnostic(LOGGER, 'INFO', 'factory_auto_start_refused', { refusal_code: result.refusal.code });
      return 'launch_refused';
    } catch (cause) {
      const network = networkFailure(cause);
      const resends = network && attempt < AUTO_RETRIES;
      if (auto.decision === 'start' && startDeclined(cause)) run?.ended();
      else if (!resends) run?.held(heldAnswer(cause), (network || answerNotSent(cause)) && again('not_sent'));
      if (answerNotSent(cause)) {
        diagnostic(LOGGER, 'INFO', 'factory_auto_answer_not_sent', { decision: auto.decision, reason: 'window' });
        return 'not_sent';
      }
      if (start && startDeclined(cause)) {
        diagnostic(LOGGER, 'INFO', 'factory_auto_start_declined', { path: 'answer' });
        return 'refused';
      }
      if (resends) {
        await deps.wait(AUTO_RETRY_MS);
        continue;
      }
      /* Any other Start that threw may still have recorded its go, as after
         a lost response or a launch call that failed, so the list keeps it as
         it keeps a click's failed Start. It shows once the ask closed, and
         only while the sidecar holds its go (SavedGoCard in FactoryAskCards). */
      if (start) deps.keep?.(current => startFailed(current, ask));
      diagnostic(LOGGER, 'INFO', 'factory_auto_answer_not_sent', { decision: auto.decision, retried: attempt });
      return network ? 'not_sent' : 'refused';
    }
  }
}

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/* The Starts Auto sent whose launch started no agent, for the Inbox's list,
   which shows each as it shows a click's kept Start. */
export interface AutoStarts {
  readonly kept: KeptStarts;
  /* A kept Start's launch answered again, as from its card's Start or Retry. */
  readonly answered: (ask: FactoryAsk, result: LaunchResult) => void;
  /* A kept Start's agent started. */
  readonly started: (ask: FactoryAsk) => void;
}

/* Where Auto stands with one opening. */
interface OpeningTries {
  /* The next try may go: the first one, or one whose timer fired. It goes at
     the next live render, which a fired timer brings about itself. */
  due: boolean;
  /* A try is out. */
  sending: boolean;
  /* How many tries again the opening had (AUTO_LOCAL_RETRY_MS). */
  retries: number;
  /* The timer of the next try again, while it waits. */
  timer: ReturnType<typeof setTimeout> | null;
}

/* How long the opening waits for its next try after one that ended so, having
   had `retries` tries again, or undefined where none follows. */
function retryDelay(outcome: AutoSendOutcome, retries: number): number | undefined {
  if (outcome !== 'unsendable' && outcome !== 'not_sent' && outcome !== 'busy') return undefined;
  return AUTO_LOCAL_RETRY_MS[retries] ?? (outcome === 'busy' ? AUTO_LOCAL_RETRY_MS.at(-1) : undefined);
}

/* Mounted once for the window, beside the Inbox's open asks. While the
   window's view of the store is live, sends each open ask's Auto answer until
   the sidecar answered for its opening, one try at a time. A try this window
   couldn't make, or that reached no sidecar, goes again on a timer, after
   each wait of AUTO_LOCAL_RETRY_MS in turn, whatever renders happen in
   between; after the last, and after a `waits`, the opening waits on the
   user. A Start a busy holder keeps back (`busy`) goes again after the last
   wait too, at that wait, until a try finds the folder free. A render spends
   no try. */
export function useAutoAnswers(asks: readonly FactoryAsk[], answer: AnswerPath, live: boolean): AutoStarts {
  /* Each opening Auto tried, by autoKey, while the window's asks list it. An
     opening that is done keeps its row, with nothing due, so no later render
     tries it again. An opening the asks no longer list loses its row and its
     timer once no try of it is out. */
  const openings = useRef(new Map<string, OpeningTries>());
  /* The window unmounted the sender, so no try goes again. */
  const stopped = useRef(false);
  /* Counts the timers that fired, so the effect sends the tries they made due. */
  const [fired, setFired] = useState(0);
  const [kept, setKept] = useState<KeptStarts>(NO_KEPT_STARTS);
  /* A kept Start leaves once a newer opening of its ask arrives. It follows
     the asks during render, React's pattern for state that follows a prop. */
  const current = withoutSuperseded(kept, asks);
  if (current !== kept) setKept(current);
  useEffect(() => {
    const all = openings.current;
    stopped.current = false;
    return () => {
      stopped.current = true;
      for (const opening of all.values()) if (opening.timer) clearTimeout(opening.timer);
    };
  }, []);
  useEffect(() => {
    if (!live) return;
    followStarts(asks);
    const listed = new Set(asks.map(autoKey));
    for (const [key, opening] of openings.current) {
      if (listed.has(key) || opening.sending) continue;
      if (opening.timer) clearTimeout(opening.timer);
      openings.current.delete(key);
    }
    for (const ask of asks) {
      const sent = senderAnswer(ask);
      if (!sent) continue;
      const key = autoKey(ask);
      const opening = openings.current.get(key) ?? { due: true, sending: false, retries: 0, timer: null };
      openings.current.set(key, opening);
      if (!opening.due || opening.sending) continue;
      opening.due = false;
      opening.sending = true;
      const again = (outcome: AutoSendOutcome) => retryDelay(outcome, opening.retries) !== undefined;
      void sendAutoAnswer(ask, sent, { answer, wait, keep: setKept, again }).then((outcome) => {
        opening.sending = false;
        const delay = retryDelay(outcome, opening.retries);
        if (delay === undefined || stopped.current) return;
        opening.retries += 1;
        opening.timer = setTimeout(() => {
          opening.timer = null;
          opening.due = true;
          setFired(count => count + 1);
        }, delay);
      });
    }
  }, [asks, answer, live, fired]);
  const answered = useCallback((ask: FactoryAsk, result: LaunchResult) => setKept(starts => startAnswered(starts, ask, result)), []);
  const started = useCallback((ask: FactoryAsk) => setKept(starts => startDone(starts, ask)), []);
  return useMemo(() => ({ kept: current, answered, started }), [current, answered, started]);
}
