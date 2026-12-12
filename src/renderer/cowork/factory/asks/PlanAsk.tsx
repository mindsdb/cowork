/*
 * The parts of a Claude Code agent's own plan card (isHookPlan) that
 * FactoryAskCard draws beside its own: the line's wait, the plan's first
 * line, and the input that desktop main couldn't type after Approve plan.
 */
import { Hourglass } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Textarea } from '../../components/ui/Input';
import { duration } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { FAILURE_LINES, REFUSAL_LINES } from '../queue/queueModel';
import type { UntypedNote } from './types';

/* A markdown block's own marks at the start of a line: a heading's #, a
   list's bullet or number, a quote's >. */
const BLOCK_MARKS = /^(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)+/u;

/* The plan's first line with words, without its markdown marks, which the
   plan's line shows under "Build's plan is ready". */
export function planFirstLine(plan: string): string {
  const line = plan.split(/\r\n|\r|\n/).map(text => text.trim().replace(BLOCK_MARKS, '').trim()).find(Boolean) ?? '';
  return line.replace(/\*\*|__|`/g, '');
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

/* The plan was approved, but its input neither typed nor queued: why, from
   the send queue's own lines, and the words, for the user to type. */
export function UntypedNoteAlert({ untyped, agent }: { untyped: UntypedNote; agent: string }) {
  const { t } = useTranslation('factory');
  const { outcome } = untyped;
  const reason = outcome.kind === 'refused' ? t(REFUSAL_LINES[outcome.refusal], { agent }) : t(FAILURE_LINES[outcome.failure], { agent });
  return <div className="factory-ask__untyped">
    <p role="alert">{t('asks.plan.noteNotTyped', { agent })} {reason}</p>
    <Textarea className="text-sm" rows={2} readOnly value={untyped.note} aria-label={t('asks.plan.input')} />
  </div>;
}
