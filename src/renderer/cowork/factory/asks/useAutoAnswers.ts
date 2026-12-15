/*
 * The window's Auto sender. The sidecar decides which open ask Auto answers,
 * and how, and says so in the ask's `auto` (parseAutoAnswer). For each such
 * ask the window sends that answer once per opening, marked `by_auto`,
 * through the same `answer` a card's click calls (useFactoryAsks), so a
 * Start makes the same branch, opens the same folder and launches the same
 * way a click on Start would. Nothing here decides whether Auto answers: an
 * ask without `auto` waits on the user.
 *
 * The sidecar checks each answer again when it lands, and refuses one that no
 * longer holds with 409 `auto_declined`. A refusal of any kind is final and
 * silent: the ask stays open and waits on the user. A send whose request never
 * reached the sidecar goes again, at most AUTO_RETRIES times.
 */
import { useEffect, useRef } from 'react';
import { makesBranch, type BranchTarget } from '../../../../shared/factory-branch';
import { diagnostic } from '../../../../shared/diagnostics';
import type { LaunchAnswer } from '../../../../shared/factory-launch';
import { startWorktreeTarget, writesCode, type WorktreeTarget } from '../../../../shared/factory-worktree';
import { factoryLaunch } from '../../../platform/host';
import { proposalPick } from '../start/firstStart';
import { shownStartChecks, startCheckContext, type ShownChecks } from '../start/useHostedPreflight';
import { hasOpeningSequence, type AutoAnswer, type FactoryAnswerBody, type FactoryAsk } from './types';

const LOGGER = 'renderer.factory.auto-answers';

/* How many times a send whose request failed on the network goes again. */
export const AUTO_RETRIES = 2;
/* The wait before each such send again, in ms. */
export const AUTO_RETRY_MS = 2_000;

/* One Auto answer as the click path takes it: the body, and for a Start the
   checks, branch and folder its launch carries, as the card's Start sends. */
export interface AutoAnswerCall {
  readonly body: FactoryAnswerBody;
  readonly shownChecks?: ShownChecks;
  readonly branch?: BranchTarget;
  readonly worktree?: WorktreeTarget;
}

/* useFactoryAsks's `answer`, the one path each card's click takes. */
export type AnswerPath = (askId: string, body: FactoryAnswerBody, shownChecks?: ShownChecks, branch?: BranchTarget,
  worktree?: WorktreeTarget) => Promise<unknown>;

/* What became of one ask's Auto answer: sent, refused (final), or not
   sendable from this window, such as a Start whose ask carries no proposal. */
export type AutoSendOutcome = 'sent' | 'refused' | 'unsendable';

/* The key Auto sends once for: the ask and the opening it answers. */
export function autoKey(ask: Pick<FactoryAsk, 'ask_id' | 'opened_seq'>): string {
  return `${ask.ask_id}:${ask.opened_seq ?? ''}`;
}

/* The Start Auto sends for a next-agent ask: the proposal's picks as they
   are, with no ask-first and no start line, which the sidecar compares to the
   pick it chose. An engine pick carries the Code Project's mode, as the card's
   does. A writer's folder follows the preview the card's Start reads too. */
async function startCall(ask: FactoryAsk): Promise<AutoAnswerCall | null> {
  const proposal = ask.proposal;
  if (!proposal || !hasOpeningSequence(ask.opened_seq)) return null;
  const opened = proposalPick(proposal);
  const engine = opened.harness === 'codex_engine';
  if (engine && !ask.permission) return null;
  const pick = { ...opened, ...(engine && ask.permission && { engine_permission_mode: ask.permission.engine_mode }) };
  const body: LaunchAnswer = { decision: 'start', opened_seq: ask.opened_seq, pick, memory_level: null, by_auto: true };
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
  const shownChecks = shownStartChecks(startCheckContext(ask.project_id, proposal.flow_agent, opened.harness), opened.launch_mode, []);
  return { body, shownChecks, ...(branch && { branch }), ...(worktree && { worktree }) };
}

/* The answer `auto` names for `ask`, in the body each card's click sends, or
   null when this window can't send it. */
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

/* A send whose request never reached the sidecar: fetch's own failure. A
   refusal, or an error the click path raised, is an answer. */
function networkFailure(cause: unknown): boolean {
  return cause instanceof TypeError;
}

export interface AutoSendDeps {
  readonly answer: AnswerPath;
  readonly wait: (ms: number) => Promise<void>;
}

/* Sends `ask`'s Auto answer through the click path, again after a network
   failure, at most AUTO_RETRIES times. */
export async function sendAutoAnswer(ask: FactoryAsk, auto: AutoAnswer, deps: AutoSendDeps): Promise<AutoSendOutcome> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const call = await autoAnswerCall(ask, auto);
      if (!call) return 'unsendable';
      await deps.answer(ask.ask_id, call.body, call.shownChecks, call.branch, call.worktree);
      return 'sent';
    } catch (cause) {
      if (!networkFailure(cause) || attempt >= AUTO_RETRIES) {
        diagnostic(LOGGER, 'INFO', 'factory_auto_answer_not_sent', { decision: auto.decision, retried: attempt });
        return 'refused';
      }
      await deps.wait(AUTO_RETRY_MS);
    }
  }
}

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/* Mounted once for the window, beside the Inbox's open asks. While the
   window's view of the store is live, sends each open ask's Auto answer
   once per ask and opening. */
export function useAutoAnswers(asks: readonly FactoryAsk[], answer: AnswerPath, live: boolean): void {
  const sent = useRef(new Set<string>());
  useEffect(() => {
    if (!live) return;
    for (const ask of asks) {
      if (!ask.auto || ask.state !== 'open') continue;
      const key = autoKey(ask);
      if (sent.current.has(key)) continue;
      sent.current.add(key);
      void sendAutoAnswer(ask, ask.auto, { answer, wait });
    }
  }, [asks, answer, live]);
}
