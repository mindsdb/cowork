/*
 * The parts of a Claude Code agent's own plan card (isHookPlan) that
 * FactoryAskCard draws beside its own: the line's wait, the plan's first
 * line, and the input that desktop main couldn't type after Approve plan.
 */
import { useEffect, useRef, useState } from 'react';
import { Hourglass } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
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

/* The plan as the agent wrote it, its markdown drawn, in a box that scrolls
   once the plan runs long. An overlay scrollbar shows nothing until the user
   scrolls, so each edge with more of the plan past it fades, as the
   Terminal's tab strip does.
   Chromium lets the keyboard focus a box that scrolls, so it takes no tabIndex. */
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
  return <div ref={box} className={className} role="region" aria-label={label}>
    <MarkdownContent reader text={plan} size="dense" />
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
