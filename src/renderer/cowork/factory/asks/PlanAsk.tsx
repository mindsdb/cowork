/*
 * The parts of a Claude Code agent's own plan card (isHookPlan) that
 * FactoryAskCard draws beside its own: the line's wait, the plan's first
 * line, the Effort and Ultracode rows for the build, and the input that
 * never reached the agent's Terminal after Approve plan. The agent's page
 * also shows input that the send queue gave back after the plan's card
 * closed (ReturnedPlanInputs).
 */
import { useId } from 'react';
import { Hourglass } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { CLAUDE_EFFORT_LEVELS, type AnswerRefusal, type ClaudeEffortLevel } from '../../../../shared/factory-contract';
import type { SendRefusal, SendReturnCause } from '../../../../shared/factory-send-queue';
import { effortLabel } from '../../code/reasoning';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import Button from '../../components/ui/Button';
import { Textarea } from '../../components/ui/Input';
import Switch from '../../components/ui/Switch';
import { duration, type Translate } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import type { SendFailure } from '../queue/queueModel';
import { returnedTo, useSendQueue } from '../queue/sendQueueStore';
import { EffortPill } from '../start/StartPicks';
import { oneLineText } from '../../../../shared/factory-one-line';
import { planRestart, planSuggestion, type PlanRows, type PlanSuggestion } from './planRestart';
import { ScrollBox } from './ScrollBox';
import type { PlanPicks, UntypedNote, UntypedNoteOutcome } from './types';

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
   once the plan runs long, with a fade at each edge that cuts it (ScrollBox).
   The user approves the plan as written, so the words Markdown would hide
   show as text (MarkdownContent's asWritten), as the row's Details shows
   them, and a code line that runs past the box's edge is marked. */
export function PlanBox({ plan, label }: { plan: string; label: string }) {
  return <ScrollBox label={label} className="factory-ask__plan" frameClassName="factory-ask__plan-frame" text={plan}>
    <MarkdownContent reader text={plan} size="dense" asWritten codeOverflowCue />
  </ScrollBox>;
}

/* The line under the plan's Effort and Ultracode rows while Approve would
   restart the agent (planRestart): the picks it runs at and the ones it
   restarts at, or null while Approve goes on in the same process. */
export function planRestartLine(t: Translate, agent: string, picks: PlanPicks, rows: PlanRows): string | null {
  const restart = planRestart(picks, rows);
  if (!restart) return null;
  return t('asks.plan.restart', {
    ns: 'factory', agent,
    running: picks.running_effort ? effortLabel(picks.running_effort) : t('asks.plan.defaultEffort', { ns: 'factory' }),
    runningUltracode: picks.running_ultracode ? 'on' : 'off',
    effort: effortLabel(restart.effort), ultracode: restart.ultracode ? 'on' : 'off',
  });
}

/* The line that names the plan's suggestion under the rows: only the values
   the plan names, so a row it names nothing for says nothing. */
function planSuggestionLine(t: Translate, agent: string, suggestion: PlanSuggestion): string {
  const ultracode = suggestion.ultracode ? 'on' : 'off';
  if (suggestion.effort === null) return t('asks.plan.suggestionUltracode', { ns: 'factory', agent, ultracode });
  const effort = effortLabel(suggestion.effort);
  if (suggestion.ultracode === null) return t('asks.plan.suggestionEffort', { ns: 'factory', agent, effort });
  return t('asks.plan.suggestion', { ns: 'factory', agent, effort, ultracode });
}

/* A Claude Code writer's own plan's Effort and Ultracode rows (plan_picks),
   under its question: the Start box's effort pill, with the levels the
   agent's model takes (`levels`) and the ones the agent runs at and the plan
   suggests, and Ultracode's switch. Each row names its control and carries
   the "Suggested" tag while it holds the plan's suggestion. The rows open on
   what the agent runs at, and a quiet line under them names the values the
   plan suggests (planSuggestion) with Use the suggestion, which moves only
   those rows through `onChange`, so every copy of the card follows. The line
   under them then says when Approve restarts the agent. Ultracode goes with
   an effort level, so its switch is off while the effort row holds none. */
export function PlanPickRows({ picks, rows, levels, agent, disabled, onChange }: {
  picks: PlanPicks;
  rows: PlanRows;
  levels: readonly ClaudeEffortLevel[];
  agent: string;
  disabled: boolean;
  onChange: (rows: PlanRows) => void;
}) {
  const { t } = useTranslation('factory');
  const effortId = useId();
  const ultracodeId = useId();
  const tagId = useId();
  const effortTagged = picks.suggested_effort !== null && rows.effort === picks.suggested_effort;
  const ultracodeTagged = picks.suggested_ultracode !== null && rows.ultracode === picks.suggested_ultracode;
  const offered = CLAUDE_EFFORT_LEVELS.filter(level => levels.includes(level) || level === picks.running_effort || level === picks.suggested_effort);
  const shown = rows.effort ? effortLabel(rows.effort) : t('startBox.defaultEffort');
  const restartLine = planRestartLine(t, agent, picks, rows);
  const suggestion = planSuggestion(picks, rows);
  return <div className="factory-ask__plan-build">
    <div className="factory-ask__plan-picks">
      <div className="factory-ask__plan-pick">
        <span id={effortId} className="factory-ask__plan-pick-label">{t('asks.plan.effortRow')}</span>
        <span className="factory-ask__plan-control">
          <EffortPill label={t('asks.plan.effortRow')} labelledBy={effortId} shown={shown} selected={shown} suggested={effortTagged}
            disabled={disabled} items={offered.map(effort => ({ id: effort, label: effortLabel(effort),
              aria: { role: 'menuitemradio', 'aria-checked': effort === rows.effort }, onClick: () => onChange({ ...rows, effort }) }))} />
        </span>
      </div>
      <div className="factory-ask__plan-pick">
        <span id={ultracodeId} className="factory-ask__plan-pick-label">{t('asks.plan.ultracodeRow')}</span>
        <span className="factory-ask__plan-control">
          <span className="factory-ask__plan-switch">
            <Switch size="sm" checked={rows.ultracode} disabled={disabled || rows.effort === null} aria-labelledby={ultracodeId}
              aria-describedby={ultracodeTagged ? tagId : undefined} onCheckedChange={ultracode => onChange({ ...rows, ultracode })} />
            <span aria-hidden>{t(rows.ultracode ? 'asks.plan.on' : 'asks.plan.off')}</span>
          </span>
          {ultracodeTagged && <span id={tagId} className="factory-start__suggested">{t('startBox.suggested')}</span>}
        </span>
      </div>
    </div>
    {suggestion && <p className="factory-ask__plan-suggestion">
      {planSuggestionLine(t, agent, suggestion)}{' '}
      <button type="button" className="factory-ask__link" disabled={disabled} onClick={() => onChange(suggestion.rows)}>
        {t('asks.plan.useSuggestion')}
      </button>
    </p>}
    {restartLine && <p className="factory-ask__plan-restart">{restartLine}</p>}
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
