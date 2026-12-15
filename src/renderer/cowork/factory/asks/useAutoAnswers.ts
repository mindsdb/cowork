/*
 * The window's Auto sender. The sidecar decides which open ask Auto answers,
 * and how, and says so in the ask's `auto` (parseAutoAnswer). For each such
 * ask the window sends that answer for the ask's opening, marked `by_auto`,
 * through the same `answer` a card's click calls (useFactoryAsks), so a
 * Start makes the same branch, opens the same folder and launches the same
 * way a click on Start would. Nothing here decides whether Auto answers: an
 * ask without `auto` waits on the user.
 *
 * A Start goes only while the checks its card reads before a Start are clear
 * (readStartChecks): a check that needs the user's review leaves the ask to
 * the user's own Start, on the card that shows the check. A launch that
 * starts no agent is kept as a card's own Start keeps it (launchAnswered).
 *
 * The sidecar checks each answer again when it lands, and refuses one that no
 * longer holds with 409 `auto_declined`. An opening is done once the sidecar
 * answered it: a receipt, a refusal with a status, or a launch's result. A
 * refusal is silent: the ask stays open and waits on the user. A send that
 * reached no sidecar goes again: after a network failure at most AUTO_RETRIES
 * times in a row, and for any send this window didn't make or finish, at a
 * later live render, at most AUTO_LOCAL_TRIES times for one opening.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makesBranch, type BranchTarget } from '../../../../shared/factory-branch';
import { diagnostic } from '../../../../shared/diagnostics';
import { isServiceHarness, type HostedHarness } from '../../../../shared/factory-contract';
import type { CodexCheckout, LaunchAnswer, LaunchResult } from '../../../../shared/factory-launch';
import { startWorktreeTarget, writesCode, type WorktreeTarget } from '../../../../shared/factory-worktree';
import { factoryLaunch } from '../../../platform/host';
import { launchGate } from '../launch/LaunchChecks';
import { proposalPick } from '../start/firstStart';
import { codexTrustCheckouts } from '../start/HostedStartComposer';
import { keepSpawnChecks } from '../start/spawnChecks';
import { readStartChecks, setHostedChecks, shownStartChecks, startCheckContext, type ShownChecks } from '../start/useHostedPreflight';
import { NO_KEPT_STARTS, startAnswered, startDone, startFailed, startSent, withoutSuperseded, type KeptStarts } from './keptStarts';
import { hasOpeningSequence, type AutoAnswer, type FactoryAnswerBody, type FactoryAsk } from './types';
import { AnswerNotSent } from './useFactoryAsks';

const LOGGER = 'renderer.factory.auto-answers';

/* How many times a send whose request failed on the network goes again. */
export const AUTO_RETRIES = 2;
/* The wait before each such send again, in ms. */
export const AUTO_RETRY_MS = 2_000;
/* How many times the window tries one opening's answer, counting the tries
   that reached no sidecar. */
export const AUTO_LOCAL_TRIES = 3;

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
   `sent` and `refused`, so the opening is done. `unsendable` and `not_sent`
   are this window's own: it couldn't make the answer now, such as a Start
   whose checks need the user's review or whose folder the preview can't
   read, or the answer reached no sidecar. A later try may send those. */
export type AutoSendOutcome = 'sent' | 'refused' | 'unsendable' | 'not_sent';

/* The key Auto sends once for: the ask and the opening it answers. */
export function autoKey(ask: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>): string {
  return `${ask.ask_id}:${ask.opened_seq ?? ''}`;
}

/* The Start Auto sends for a next-agent ask: the proposal's picks as they
   are, with no ask-first and no start line, which the sidecar compares to the
   pick it chose. An engine pick carries the Code Project's mode, as the card's
   does. Null while the checks the card's Start reads hold a check: a warning
   is the user's to start past, and a refusal or a wait keeps the card's Start
   off too. A writer's folder follows the preview the card's Start reads. */
async function startCall(ask: FactoryAsk): Promise<AutoAnswerCall | null> {
  const proposal = ask.proposal;
  if (!proposal || !hasOpeningSequence(ask.opened_seq)) return null;
  const opened = proposalPick(proposal);
  const engine = opened.harness === 'codex_engine';
  if (engine && !ask.permission) return null;
  const pick = { ...opened, ...(engine && ask.permission && { engine_permission_mode: ask.permission.engine_mode }) };
  const body: LaunchAnswer = { decision: 'start', opened_seq: ask.opened_seq, pick, memory_level: null, by_auto: true };
  const context = startCheckContext(ask.project_id, proposal.flow_agent, opened.harness);
  /* The card's Start reads a Codex tab's checks for the folder the ask
     names, and a Start on a harness the sidecar runs, the Codex engine or
     Anton, reads none. */
  const hosted: HostedHarness | undefined = isServiceHarness(opened.harness) ? undefined : opened.harness === 'codex_tab' ? 'codex_tab' : 'claude_code';
  const codexCheckouts = hosted === 'codex_tab' ? codexTrustCheckouts(null, ask.agent_folder ?? null) ?? [] : [];
  if (hosted) {
    const gate = launchGate(await readStartChecks(hosted, codexCheckouts, context));
    if (gate !== 'clear') {
      diagnostic(LOGGER, 'INFO', 'factory_auto_start_waits_on_checks', { gate });
      return null;
    }
  }
  const workItemId = ask.work_item_id;
  const workKind = proposal.work_kind ?? null;
  const branch: BranchTarget | undefined = workItemId && makesBranch(proposal.flow_agent, workKind)
    ? { workItemId, flowAgent: proposal.flow_agent, ...(workKind && { workKind }), name: null }
    : undefined;
  let worktree: WorktreeTarget | undefined;
  if (workItemId && writesCode(proposal.flow_agent)) {
    const opening = { ask_id: ask.ask_id, opened_seq: ask.opened_seq, work_item_id: workItemId, flow_agent: proposal.flow_agent,
      ...(proposal.part_label && { part_label: proposal.part_label }) };
    const preview = await factoryLaunch.previewWorktree(opening);
    if (preview.kind !== 'ok') return null;
    worktree = startWorktreeTarget(opening, preview.value);
  }
  /* No check is left to start past, so the Start acknowledges none. */
  const shownChecks = shownStartChecks(context, opened.launch_mode, []);
  return { body, shownChecks, ...(hosted && { hosted }), ...(codexCheckouts.length > 0 && { codexCheckouts }),
    ...(branch && { branch }), ...(worktree && { worktree }) };
}

/* The answer `auto` names for `ask`, in the body each card's click sends, or
   null when this window can't send it now. */
export async function autoAnswerCall(ask: FactoryAsk, auto: AutoAnswer): Promise<AutoAnswerCall | null> {
  switch (auto.decision) {
    case 'start':
      return startCall(ask);
    case 'sign_off':
    case 'approve_review_edits':
      return hasOpeningSequence(ask.opened_seq) ? { body: { decision: auto.decision, opened_seq: ask.opened_seq, by_auto: true } } : null;
    case 'plan_accepted':
      return { body: { decision: 'plan_accepted', by_auto: true, ...(auto.restart && { restart: auto.restart }) } };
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
   folder anew. It answers what became of the try and never throws. */
export async function sendAutoAnswer(ask: FactoryAsk, auto: AutoAnswer, deps: AutoSendDeps): Promise<AutoSendOutcome> {
  for (let attempt = 0; ; attempt += 1) {
    let call: AutoAnswerCall | null;
    try {
      call = await autoAnswerCall(ask, auto);
    } catch {
      /* A read the answer needs failed, so nothing went out. */
      diagnostic(LOGGER, 'INFO', 'factory_auto_answer_not_sent', { decision: auto.decision, reason: 'read_failed' });
      return 'unsendable';
    }
    if (!call) return 'unsendable';
    const start = auto.decision === 'start';
    try {
      const result = await deps.answer(ask.ask_id, call.body, call.shownChecks, call.branch, call.worktree,
        ...(call.codexCheckouts ? [call.codexCheckouts] as const : []));
      if (start && result) launchAnswered(ask, call, result, deps.keep);
      return 'sent';
    } catch (cause) {
      if (notSent(cause)) {
        diagnostic(LOGGER, 'INFO', 'factory_auto_answer_not_sent', { decision: auto.decision, reason: 'window' });
        return 'not_sent';
      }
      const network = networkFailure(cause);
      if (network && attempt < AUTO_RETRIES) {
        await deps.wait(AUTO_RETRY_MS);
        continue;
      }
      /* A Start that threw may still have recorded its go, as after a lost
         response or a launch call that failed, so the list keeps it as it
         keeps a click's failed Start. It shows once the ask closed, and only
         while the sidecar holds its go (SavedGoCard in FactoryAskCards). */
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

/* Mounted once for the window, beside the Inbox's open asks. While the
   window's view of the store is live, sends each open ask's Auto answer until
   the sidecar answered for its opening, one try at a time and at most
   AUTO_LOCAL_TRIES tries. A try that reached no sidecar leaves the next one
   to a later render. */
export function useAutoAnswers(asks: readonly FactoryAsk[], answer: AnswerPath, live: boolean): AutoStarts {
  /* The openings the sidecar answered, those a try is out for, and how many
     tries each opening had. */
  const done = useRef(new Set<string>());
  const sending = useRef(new Set<string>());
  const tries = useRef(new Map<string, number>());
  const [kept, setKept] = useState<KeptStarts>(NO_KEPT_STARTS);
  /* A kept Start leaves once a newer opening of its ask arrives. It follows
     the asks during render, React's pattern for state that follows a prop. */
  const current = withoutSuperseded(kept, asks);
  if (current !== kept) setKept(current);
  useEffect(() => {
    if (!live) return;
    for (const ask of asks) {
      if (!ask.auto || ask.state !== 'open') continue;
      const key = autoKey(ask);
      const tried = tries.current.get(key) ?? 0;
      if (done.current.has(key) || sending.current.has(key) || tried >= AUTO_LOCAL_TRIES) continue;
      tries.current.set(key, tried + 1);
      sending.current.add(key);
      void sendAutoAnswer(ask, ask.auto, { answer, wait, keep: setKept }).then((outcome) => {
        sending.current.delete(key);
        if (outcome === 'sent' || outcome === 'refused') done.current.add(key);
      });
    }
  }, [asks, answer, live]);
  const answered = useCallback((ask: FactoryAsk, result: LaunchResult) => setKept(starts => startAnswered(starts, ask, result)), []);
  const started = useCallback((ask: FactoryAsk) => setKept(starts => startDone(starts, ask)), []);
  return useMemo(() => ({ kept: current, answered, started }), [current, answered, started]);
}
