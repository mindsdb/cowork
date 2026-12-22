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
 * and a busy writer's folder waits for Auto's next try, for as long as its
 * holder stays busy. A launch that starts no agent is kept as a card's own
 * Start keeps it (launchAnswered).
 *
 * The sidecar checks each answer again when it lands, and refuses one that no
 * longer holds with 409 `auto_declined`. An opening is done once the sidecar
 * answered it: a receipt, a refusal with a status, or a launch's result. A
 * refusal is silent: the ask stays open and waits on the user, and a Start
 * the sidecar declined keeps nothing (startDeclined). A send that reached no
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
 * no ask_first: a Claude Code agent starts in the permission mode its work
 * item's Mode sets at the go, and a Codex agent asks first only on a card's
 * click. The sidecar refuses it with 409 `go_changed` once it no longer
 * holds, and the redo then waits on the person's Start, as Auto's does.
 *
 * It starts a sign-off's next agent the same way, when the person signed off
 * by the button named for the next stage, which records the start it asks
 * for (signOffStarts.ts): the next-agent ask that Sign off opened, for the
 * agent the button named, on the pick the person chose in the stage's picks
 * pill, or the ask's own pick when they chose none. The person's click is
 * the go, as on a card's Start, so that Start carries neither `by_auto` nor
 * `by_send_back`. Its pick carries ask_first only where the person turned on
 * "Ask in the Inbox for this agent" in the pill's menu on a harness other
 * than Claude Code, as a card's click does (SignOffBefore).
 * It gets one try: an Auto answer on the same ask goes instead, and a check
 * or hold that needs the person, or a refusal, leaves the card open for the
 * person's own Start.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makesBranch, type BranchTarget } from '../../../../shared/factory-branch';
import { diagnostic } from '../../../../shared/diagnostics';
import { isServiceHarness, type FactoryStartPick, type HostedHarness, type MemoryLevel } from '../../../../shared/factory-contract';
import type { CodexCheckout, LaunchAnswer, LaunchResult } from '../../../../shared/factory-launch';
import { startWorktreeTarget, writesCode, type WorktreePreview, type WorktreeTarget } from '../../../../shared/factory-worktree';
import { factoryLaunch } from '../../../platform/host';
import { launchGate, type LaunchGate } from '../launch/LaunchChecks';
import { skillPreviewGate } from '../skills/DependencyChecks';
import { readSkillPreview, skillDependenciesServed } from '../skills/skillDependencies';
import { menuPick, proposalPick } from '../start/firstStart';
import { codexTrustCheckouts, readRepositoryCheck } from '../start/HostedStartComposer';
import { keepSpawnChecks } from '../start/spawnChecks';
import { shellRunsLaunchMode, startHold, type StartHold } from '../start/startGate';
import { readStartChecks, setHostedChecks, shownStartChecks, startCheckContext, type ShownChecks } from '../start/useHostedPreflight';
import { NO_KEPT_STARTS, startAnswered, startDone, startFailed, startSent, withoutSuperseded, type KeptStarts } from './keptStarts';
import { dropSignOffStart, heldNextPick, holdNextPick, signOffStartFor } from './signOffStarts';
import { hasOpeningSequence, type AutoAnswer, type FactoryAnswerBody, type FactoryAsk } from './types';
import { AnswerNotSent, StartAnswerRefused, StartGoChanged } from './useFactoryAsks';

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
}

/* useFactoryAsks's `answer`, the one path each card's click takes. A Start
   answers with its launch's result. */
export type AnswerPath = (askId: string, body: FactoryAnswerBody, shownChecks?: ShownChecks, branch?: BranchTarget,
  worktree?: WorktreeTarget, codexCheckouts?: readonly CodexCheckout[]) => Promise<void | LaunchResult>;

/* What became of one try at an ask's Auto answer. The sidecar answered
   `sent` and `refused`, so the opening is done. `waits` is a Start that only
   the user can make, such as one whose repository needs a clone: the opening
   waits on the user's own Start, and no try is spent on it. `unsendable` and
   `not_sent` are this window's own: it couldn't make the answer now, such as
   a Start whose Project or folder it can't read, or whose checks need the
   user's review, or the answer reached no sidecar. A later try may send
   those. `busy` is a Start whose writer's folder a busy agent holds: a later
   try sends it once the holder frees the folder, so the tries go on for as
   long as the holder stays busy. */
export type AutoSendOutcome = 'sent' | 'refused' | 'waits' | 'unsendable' | 'busy' | 'not_sent';

/* No answer this window can send now: `waits` for one only the user can
   make, `unsendable` for one a later try may make, and `busy` for a Start a
   busy holder's folder keeps back. */
type NoCall = 'waits' | 'unsendable' | 'busy';

/* What a try makes of each hold of the start gate. This desktop's shell
   doesn't change while it runs, so only the user's own pick or update starts
   that agent. A busy holder frees its folder once it goes idle or ends, and
   the other holds may read clear on a later try. */
const HOLD_OUTCOMES = {
  shell: 'waits', folder_unread: 'unsendable', holder_busy: 'busy', settings_unknown: 'unsendable',
} as const satisfies Record<StartHold, NoCall>;

/* The Start of the next-agent ask a Sign off opened, which the person's click
   on the sign-off asked for (signOffStarts.ts): the sign-off it came from,
   and the pick the person chose, or null for the ask's own. */
export interface SignOffStartAnswer {
  readonly decision: 'sign_off_start';
  readonly signOffAskId: string;
  readonly pick: FactoryStartPick | null;
}

/* What the sender sends for one opening: the sidecar's Auto answer, the
   Start of a Send back's redo the sidecar marks `starts`, or the Start a
   sign-off's click asked for. */
export type SenderAnswer = AutoAnswer | { readonly decision: 'send_back_start' } | SignOffStartAnswer;

const SEND_BACK_START: SenderAnswer = { decision: 'send_back_start' };

/* What the sender sends for `ask`, or null when the ask waits on the user.
   The start a sign-off's click asked for goes first, on the pick its pill
   showed, even where Auto would start the ask on the proposal's own pick:
   the button the person clicked named that pick. Once that start's one try
   held its pick for the ask's Start card (holdNextPick), Auto sends nothing
   for the opening either, so the agent never starts on a pick the person
   didn't choose. */
export function senderAnswer(ask: FactoryAsk): SenderAnswer | null {
  if (ask.state !== 'open') return null;
  const signedOff = signOffStartFor(ask);
  if (signedOff) return { decision: 'sign_off_start', signOffAskId: signedOff.ask_id, pick: signedOff.pick };
  if (ask.auto) return heldNextPick(ask) ? null : ask.auto;
  return ask.handoff?.sent_back === 'starts' ? SEND_BACK_START : null;
}

/* Whose go a Start the sender makes is: Auto's, a Send back's, or the
   click on a sign-off's button, with the pick that click chose, or null for
   the ask's own. */
type StartGo =
  | { readonly by: 'auto' }
  | { readonly by: 'send_back' }
  | { readonly by: 'sign_off'; readonly pick: FactoryStartPick | null };

/* What a Start's body says of its go. The sidecar takes a body with neither
   mark as the person's own click, as a sign-off's button is. */
const GO_MARKS = {
  auto: { by_auto: true }, send_back: { by_send_back: true }, sign_off: {},
} as const satisfies Record<StartGo['by'], Pick<LaunchAnswer, 'by_auto' | 'by_send_back'>>;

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
   repository the card's Start reads needs a clone, which keeps the card's
   Start off until the user acts. `unsendable` while the Project can't be
   read, which a later read may, and while the checks or the skill preview
   the card's Start reads hold a check: a warning is the user's to start past,
   and a refusal or a wait keeps the card's Start off too. While the start
   gate the card's Start reads holds (startHold), the try answers by the hold
   (HOLD_OUTCOMES): `waits` while this desktop can't launch the pick's
   harness, or a MindsHub pick on a shell without the MindsHub launch, which a
   click's submit refuses too, `busy` while the writer's folder is busy, and
   `unsendable` for the rest. A writer's folder follows the preview the card's
   Start reads. A Send back's redo and a sign-off's click are the person's
   go (`go`). Their pick carries no ask_first: a Claude Code agent's work
   item Mode sets its permission mode at the go, and a Codex card asks first
   only on a click. A sign-off's click that chose a pick in the stage's picks
   pill starts on that pick, and every read and hold below reads it in place
   of the proposal's, with the menu's "Ask in the Inbox" click on a harness
   other than Claude Code. */
async function startCall(ask: FactoryAsk, go: StartGo): Promise<AutoAnswerCall | NoCall> {
  const proposal = ask.proposal;
  if (!proposal || !hasOpeningSequence(ask.opened_seq)) return 'unsendable';
  /* The menus' picks alone: a Start sends no ask_first, and the engine mode
     it sends comes from the ask's permission line, never from the pill. */
  const chosen = go.by === 'sign_off' && go.pick ? menuPick(go.pick) : proposalPick(proposal);
  const engine = chosen.harness === 'codex_engine';
  if (engine && !ask.permission) return 'unsendable';
  const askFirst = go.by === 'sign_off' && go.pick?.ask_first === true && (chosen.harness ?? 'claude_code') !== 'claude_code';
  const pick = { ...chosen, ...(askFirst && { ask_first: true }),
    ...(engine && ask.permission && { engine_permission_mode: ask.permission.engine_mode }) };
  /* The card's Start reads the opening's repositories first, for every
     harness (HostedStartComposer's useRepositoryCheck). */
  const repositories = await readRepositoryCheck(ask.project_id, proposal.repositories);
  if (repositories.status !== 'ready') {
    diagnostic(LOGGER, 'INFO', 'factory_auto_start_waits_on_repositories', { status: repositories.status, go: go.by });
    return repositories.status === 'remote' ? 'waits' : 'unsendable';
  }
  const workKind = proposal.work_kind ?? null;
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
  let gate: LaunchGate = hosted ? launchGate(await readStartChecks(hosted, codexCheckouts, context)) : 'clear';
  if (skillDependencies) {
    const skills = await readSkillPreview(ask.project_id, workKind, proposal.flow_agent, chosen.harness ?? 'claude_code');
    gate = skillPreviewGate(gate, { status: 'ready', value: skills });
  }
  if (gate !== 'clear') {
    diagnostic(LOGGER, 'INFO', 'factory_auto_start_waits_on_checks', { gate, go: go.by });
    return 'unsendable';
  }
  const workItemId = ask.work_item_id;
  const branch: BranchTarget | undefined = workItemId && makesBranch(proposal.flow_agent, workKind)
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
  const hold = startHold({ pick: chosen, writer, preview, reading }) ?? (shellRunsLaunchMode(chosen.launch_mode) ? null : 'shell');
  if (hold !== null) {
    diagnostic(LOGGER, 'INFO', 'factory_auto_start_waits_on_gate', { hold, go: go.by });
    return HOLD_OUTCOMES[hold];
  }
  const body: LaunchAnswer = { decision: 'start', opened_seq: ask.opened_seq, pick,
    memory_level: await memoryLevel(), ...GO_MARKS[go.by] };
  /* No check is left to start past, so the Start acknowledges none. */
  const shownChecks = shownStartChecks(context, chosen.launch_mode, []);
  return { body, shownChecks, ...(hosted && { hosted }), ...(codexCheckouts.length > 0 && { codexCheckouts }),
    ...(branch && { branch }), ...(worktree && { worktree }) };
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
      return startCall(ask, { by: 'sign_off', pick: auto.pick });
    case 'sign_off':
    case 'approve_review_edits':
      return hasOpeningSequence(ask.opened_seq) ? { body: { decision: auto.decision, opened_seq: ask.opened_seq, by_auto: true } } : 'unsendable';
    case 'plan_accepted':
      return { body: { decision: 'plan_accepted', by_auto: true } };
    case 'answer':
      return { body: { answers: [{ index: 0, values: [auto.option], text: null }], by_auto: true } };
  }
}

/* A send whose request never reached the sidecar: fetch's own failure. */
function networkFailure(cause: unknown): boolean {
  return cause instanceof TypeError;
}

/* The click path sent nothing: it refused the answer itself (AnswerNotSent),
   or the store changed under the request and ended it. */
function notSent(cause: unknown): boolean {
  return cause instanceof AnswerNotSent || (cause instanceof DOMException && cause.name === 'AbortError');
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

/* Sends `ask`'s Auto answer through the click path, again after a network
   failure, at most AUTO_RETRIES times. Each send reads the Start's checks and
   folder anew. It answers what became of the try and never throws. A
   sign-off's click gets this one try: its start is spent whatever the try
   became, so a later try or a reopened ask waits on the person's own Start.
   A start the try didn't send, as one a check held, leaves the pill's pick
   to the ask's Start card, which opens on it and shows its checks for it. */
export async function sendAutoAnswer(ask: FactoryAsk, auto: SenderAnswer, deps: AutoSendDeps): Promise<AutoSendOutcome> {
  const outcome = await sendWithRetries(ask, auto, deps);
  if (auto.decision === 'sign_off_start') {
    dropSignOffStart(auto.signOffAskId);
    if (outcome !== 'sent') {
      if (auto.pick) holdNextPick(ask, menuPick(auto.pick));
      diagnostic(LOGGER, 'INFO', 'factory_sign_off_start_left_to_user', { outcome });
    }
  }
  return outcome;
}

async function sendWithRetries(ask: FactoryAsk, auto: SenderAnswer, deps: AutoSendDeps): Promise<AutoSendOutcome> {
  for (let attempt = 0; ; attempt += 1) {
    let call: AutoAnswerCall | NoCall;
    try {
      call = await autoAnswerCall(ask, auto);
    } catch {
      /* A read the answer needs failed, so nothing went out. */
      diagnostic(LOGGER, 'INFO', 'factory_auto_answer_not_sent', { decision: auto.decision, reason: 'read_failed' });
      return 'unsendable';
    }
    if (call === 'waits' || call === 'unsendable' || call === 'busy') return call;
    const start = auto.decision === 'start' || auto.decision === 'send_back_start' || auto.decision === 'sign_off_start';
    try {
      const result = await deps.answer(ask.ask_id, call.body, call.shownChecks, call.branch, call.worktree,
        ...(call.codexCheckouts ? [call.codexCheckouts] as const : []));
      if (start && result && launchDeclined(result)) {
        diagnostic(LOGGER, 'INFO', 'factory_auto_start_declined', { path: 'branch' });
        return 'refused';
      }
      if (start && result) launchAnswered(ask, call, result, deps.keep);
      return 'sent';
    } catch (cause) {
      if (notSent(cause)) {
        diagnostic(LOGGER, 'INFO', 'factory_auto_answer_not_sent', { decision: auto.decision, reason: 'window' });
        return 'not_sent';
      }
      if (start && startDeclined(cause)) {
        diagnostic(LOGGER, 'INFO', 'factory_auto_start_declined', { path: 'answer' });
        return 'refused';
      }
      const network = networkFailure(cause);
      if (network && attempt < AUTO_RETRIES) {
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
      void sendAutoAnswer(ask, sent, { answer, wait, keep: setKept }).then((outcome) => {
        opening.sending = false;
        if (outcome !== 'unsendable' && outcome !== 'not_sent' && outcome !== 'busy') return;
        const delay = AUTO_LOCAL_RETRY_MS[opening.retries] ?? (outcome === 'busy' ? AUTO_LOCAL_RETRY_MS.at(-1) : undefined);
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
