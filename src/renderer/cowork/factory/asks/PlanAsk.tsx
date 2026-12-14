/*
 * The parts of a Claude Code agent's own plan card (isHookPlan) that
 * FactoryAskCard draws beside its own: the line's wait, the plan's first
 * line, and the input that never reached the agent's Terminal after Approve
 * plan. The agent's page also shows input that the send queue gave back
 * after the plan's card closed (ReturnedPlanInputs).
 */
import { useEffect, useRef, useState } from 'react';
import { Hourglass } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import type { AnswerRefusal } from '../../../../shared/factory-contract';
import type { SendRefusal, SendReturnCause } from '../../../../shared/factory-send-queue';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import Button from '../../components/ui/Button';
import { Textarea } from '../../components/ui/Input';
import { duration } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import type { SendFailure } from '../queue/queueModel';
import { returnedTo, useSendQueue } from '../queue/sendQueueStore';
import { oneLineText } from './askHeading';
import type { UntypedNote, UntypedNoteOutcome } from './types';

/* A markdown block's own marks at the start of a line: a heading's #, a
   list's bullet or number, a quote's >, and a task list's box. */
const BLOCK_MARKS = /^(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*|\[[ xX]\]\s+)+/u;
/* A line that opens or closes a fenced code block. */
const FENCE = /^\s{0,3}(?:`{3,}|~{3,})/u;
/* A thematic break or a setext heading's underline: three or more of one
   mark, alone on the line. */
const RULE = /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|=+\s*)$/u;

/* The plan's first line with words, outside any code block and past any
   rule, without its markdown marks, which the plan's line shows under
   "Build's plan is ready". Its inline marks and link syntax go as a row's
   line drops them (oneLineText). */
export function planFirstLine(plan: string): string {
  let fenced = false;
  for (const line of plan.split(/\r\n|\r|\n/)) {
    if (FENCE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || RULE.test(line)) continue;
    const words = oneLineText(line.trim().replace(BLOCK_MARKS, '')).trim();
    if (words) return words;
  }
  return '';
}

/* The plan as the agent wrote it, its markdown drawn, in a box that scrolls
   once the plan runs long. An overlay scrollbar shows nothing until the user
   scrolls, so each edge with more of the plan past it fades, as the
   Terminal's tab strip does.
   While the box scrolls, it is a tab stop, so the keyboard can scroll it,
   as axe's scrollable-region-focusable asks; a plan that fits takes none.
   The fade's mask clips the box's own outline, so the frame around it draws
   the focus ring (ask-cards.css). */
export function PlanBox({ plan, label }: { plan: string; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState({ start: false, end: false });
  useEffect(() => {
    const node = box.current;
    if (!node) return undefined;
    const measure = () => {
      const start = node.scrollTop > 0;
      const end = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
      setCut(now => (now.start === start && now.end === end ? now : { start, end }));
    };
    measure();
    node.addEventListener('scroll', measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => {
      node.removeEventListener('scroll', measure);
      observer.disconnect();
    };
  }, [plan]);
  const className = ['factory-ask__plan', cut.start && 'is-cut-start', cut.end && 'is-cut-end'].filter(Boolean).join(' ');
  const tabStop = cut.start || cut.end ? 0 : undefined;
  return <div className="factory-ask__plan-frame">
    <div ref={box} className={className} role="region" aria-label={label} tabIndex={tabStop}>
      <MarkdownContent reader text={plan} size="dense" />
    </div>
  </div>;
}

/* How long the plan has waited, after the board's hourglass. */
export function PlanLineWait({ openedAt }: { openedAt: string }) {
  const { t } = useTranslation('factoryInbox');
  const now = useNow();
  const waited = duration(t, openedAt, now);
  return <span className="factory-ask__wait">
    <Hourglass aria-hidden size={12} /><span aria-hidden>{waited}</span>
    <span className="sr-only">{t('asks.plan.waiting', { ns: 'factory', time: waited })}</span>
  </span>;
}

/* Why the input didn't type, by the send queue's refusal, failure or return,
   or by the answer that never reached the sidecar, each line telling the user
   to type the words in the Terminal. */
const REFUSED_LINES: Readonly<Record<SendRefusal, string>> = {
  command: 'asks.plan.untyped.refused.command',
  empty: 'asks.plan.untyped.refused.empty',
  too_long: 'asks.plan.untyped.refused.too_long',
  no_agent: 'asks.plan.untyped.refused.no_agent',
  dialog_open: 'asks.plan.untyped.refused.dialog_open',
  not_queued: 'asks.plan.untyped.refused.not_queued',
  /* Only the Sign off line gets `not_due`, never a plan's input. */
  not_due: 'asks.plan.untyped.refused.not_queued',
};
const FAILED_LINES: Readonly<Record<SendFailure, string>> = {
  not_main_frame: 'asks.plan.untyped.failed.not_main_frame',
  unavailable: 'asks.plan.untyped.failed.unavailable',
  not_delivered: 'asks.plan.untyped.failed.not_delivered',
};
const RETURNED_LINES: Readonly<Record<SendReturnCause, string>> = {
  removed_by_user: 'asks.plan.untyped.returned.removed_by_user',
  restarted: 'asks.plan.untyped.returned.restarted',
  switched_accounts: 'asks.plan.untyped.returned.switched_accounts',
  agent_ended: 'asks.plan.untyped.returned.agent_ended',
  not_delivered: 'asks.plan.untyped.returned.not_delivered',
};
const ANSWER_REFUSED_LINES: Readonly<Record<AnswerRefusal, string>> = {
  moved_on: 'asks.plan.untyped.answerRefused.moved_on',
  hold_lost: 'asks.plan.untyped.answerRefused.hold_lost',
};

function untypedLine(outcome: UntypedNoteOutcome): string {
  switch (outcome.kind) {
    case 'refused': return REFUSED_LINES[outcome.refusal];
    case 'failed': return FAILED_LINES[outcome.failure];
    case 'returned': return RETURNED_LINES[outcome.cause];
    case 'answer_refused': return ANSWER_REFUSED_LINES[outcome.refusal];
    case 'answer_failed': return 'asks.plan.untyped.answerFailed';
  }
}

/* The input added to Approve plan never reached the agent's Terminal: why,
   and the words, for the user to type there. Where the sidecar took the go,
   the alert says so first. */
export function UntypedNoteAlert({ untyped, agent }: { untyped: UntypedNote; agent: string }) {
  const { t } = useTranslation('factory');
  const { outcome } = untyped;
  const approved = outcome.kind !== 'answer_refused' && outcome.kind !== 'answer_failed';
  return <div className="factory-ask__untyped">
    <p role="alert">{approved && <>{t('asks.plan.noteNotTyped', { agent })}{' '}</>}{t(untypedLine(outcome), { agent })}</p>
    <Textarea className="text-sm" rows={2} readOnly value={untyped.note} aria-label={t('asks.plan.yourInput')} />
  </div>;
}

/* An approved plan's input that the send queue gave back unsent to Chat's
   box (`chat_view`), and that no plan card claimed (claimReturnedNotes):
   input queued before Cowork restarted or switched accounts, which the new
   window never followed, the input of a plan that a restore replaced, or
   typed input that a Retry or Ask again sent again (unfollowQueuedNote).
   Only useFactoryAsks' typePlanNote sends from that box, so a Claude Code
   agent's page shows each with the alert its plan card shows, until Dismiss
   takes the words off desktop main's returned list and the sidecar's send
   record. */
export function ReturnedPlanInputs({ sessionId, agent, className }: { sessionId: string; agent: string; className?: string }) {
  const { t } = useTranslation('factory');
  const { store, state } = useSendQueue();
  const back = returnedTo(state, 'chat_view').filter(text => text.sessionId === sessionId);
  if (back.length === 0) return null;
  return <div className={className ? `grid gap-2 ${className}` : 'grid gap-2'}>
    {back.map(text => <div key={text.id} className="grid gap-1.5" data-returned-id={text.id}>
      <UntypedNoteAlert untyped={{ note: text.text, outcome: { kind: 'returned', cause: text.cause } }} agent={agent} />
      <div><Button size="sm" variant="subtle" onClick={() => { void store.take(text.id); }}>{t('shell:ui.toast.dismiss')}</Button></div>
    </div>)}
  </div>;
}
