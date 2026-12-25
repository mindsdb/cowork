// DecisionCard — the one frame for a decision the agent waits on: a question,
// an approval, a plan to build, a browser hand-over, a connection form. It is
// a step in the conversation, in Cowork chat and Code Mode alike.
//
//   <DecisionCard question="Run this command?" actions={{ secondary, primary }}>
//     npm test
//   </DecisionCard>
//
// The thing being decided fills the card; the question and its answers share
// one strip along the bottom edge. Once settled it is one line, the question
// and how it ended, which opens to what was asked.
//
// `takesFocus` answers from the keyboard with `onEnter` and `onEscape`. The
// card can scroll away, so a key only counts while the strip is on screen. It
// listens on its own element, not through React, which would also bubble the
// keys of its portaled menu here: Enter on "Always allow" must not also allow
// once.

import { useEffect, useRef, useState, type FormEvent, type HTMLAttributes, type ReactNode } from 'react';
import { Ban, Check, ChevronDown, Clock } from 'lucide-react';
import { Icon } from './ui/Icon';
import ActionBar, { type ActionBarProps } from './ui/ActionBar';
import { cn } from '../lib/cn';

export type DecisionState = 'pending' | 'answered' | 'denied' | 'expired';

const SETTLED_ICONS = { answered: Check, denied: Ban, expired: Clock } as const;

function isEditable(element: Element | null): boolean {
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) return !['radio', 'checkbox', 'button', 'submit'].includes(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

/** Whether the strip shows: not scrolled past an edge, nor behind the composer. */
function isOnScreen(strip: HTMLElement): boolean {
  const scroller = strip.closest('.chat-scroller__box');
  if (!scroller) return true;
  const view = scroller.getBoundingClientRect();
  const dock = parseFloat(getComputedStyle(scroller).getPropertyValue('--chat-dock-height')) || 0;
  const { top, bottom } = strip.getBoundingClientRect();
  return top >= view.top && bottom <= view.bottom - dock;
}

function SettledDecision({ state, summary, receipt, className, children, ...rest }: Omit<HTMLAttributes<HTMLElement>, 'onSubmit'> & {
  state: keyof typeof SETTLED_ICONS; summary?: string; receipt?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section data-state={state} className={cn('font-body text-sm', className)} {...rest}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="m-0 flex w-full min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left font-body text-sm text-ink-3 hover:text-ink-2"
      >
        <Icon of={SETTLED_ICONS[state]} size={14} className="shrink-0 text-ink-4" aria-hidden />
        {summary && <span className="min-w-0 truncate">{summary}</span>}
        {/* The answer keeps its place beside a long question. */}
        {receipt && <span className={cn('truncate text-ink', summary ? 'max-w-[60%] shrink-0' : 'min-w-0')}>{receipt}</span>}
        <Icon of={ChevronDown} size={14} className={cn('shrink-0 text-ink-4 transition-transform duration-hover', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="mt-2 flex flex-col gap-2 rounded-2xl border border-solid border-line bg-surface px-4 py-3.5 leading-relaxed text-ink">
          {children}
        </div>
      )}
    </section>
  );
}

export interface DecisionCardProps extends Omit<HTMLAttributes<HTMLElement>, 'onSubmit'> {
  /** Names the card for assistive tech, as a region. */
  label?: string;
  /** What is being decided, on the strip; a hint or a status line works too. */
  question?: ReactNode;
  /** Quiet context after the question, such as where a command runs. */
  aside?: ReactNode;
  actions?: ActionBarProps | null;
  error?: ReactNode;
  state?: DecisionState;
  /** What was asked, on the settled line. */
  summary?: string;
  /** How it ended, after the summary. */
  receipt?: string;
  /** Takes focus on arrival, unless the person is typing somewhere. */
  takesFocus?: boolean;
  onEnter?: () => void;
  onEscape?: () => void;
  /** Makes the card a form, so Enter in a field and a `submit` action both send it. */
  onSubmit?: () => void;
}

export default function DecisionCard({
  label, question, aside, actions, error, state = 'pending', summary, receipt,
  takesFocus = false, onEnter, onEscape, onSubmit, className, children, ...rest
}: DecisionCardProps) {
  const cardRef = useRef<HTMLElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (takesFocus && !isEditable(document.activeElement)) cardRef.current?.focus({ preventScroll: true });
  }, [takesFocus]);

  // Without shortcuts the card listens for nothing.
  useEffect(() => {
    const card = cardRef.current;
    if (!card || (!onEnter && !onEscape)) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as Element;
      if (event.defaultPrevented || event.isComposing || isEditable(target)) return;
      if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
      // A focused button already answers Enter with its own click.
      const answer = event.key === 'Escape' ? onEscape
        : event.key === 'Enter' && !(target instanceof HTMLButtonElement) ? onEnter : undefined;
      if (!answer || !stripRef.current || !isOnScreen(stripRef.current)) return;
      event.preventDefault();
      answer();
    };
    card.addEventListener('keydown', onKeyDown);
    return () => card.removeEventListener('keydown', onKeyDown);
  }, [onEnter, onEscape]);

  if (state !== 'pending') {
    return <SettledDecision state={state} summary={summary} receipt={receipt} className={className} {...rest}>{children}</SettledDecision>;
  }
  const body = (
    <>
      {(children || error) && (
        <div className="flex flex-col gap-2 px-4 py-3.5 font-body text-sm leading-relaxed text-ink">
          {children}
          {error && <div role="alert" className="text-xs text-danger">{error}</div>}
        </div>
      )}
      {(question || actions) && (
        <div
          ref={stripRef}
          data-decision-strip
          className={cn(
            'flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 rounded-b-[15px] py-2 pl-4 pr-2 font-body text-sm text-ink-2',
            children || error ? 'border-0 border-t border-solid border-line bg-surface-2' : 'rounded-t-[15px]',
          )}
        >
          <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
            <div className="min-w-0">{question}</div>
            {aside && <span className="min-w-0 text-xs text-ink-3">{aside}</span>}
          </div>
          {actions && <ActionBar size="sm" className="ml-auto" {...actions} />}
        </div>
      )}
    </>
  );
  return (
    <section
      ref={cardRef}
      aria-label={label}
      tabIndex={takesFocus ? -1 : undefined}
      data-state={state}
      className={cn('rounded-2xl border border-solid border-line bg-surface shadow-sh-1 focus:outline-none', className)}
      {...rest}
    >
      {onSubmit
        ? <form className="m-0" onSubmit={(event: FormEvent) => { event.preventDefault(); onSubmit(); }}>{body}</form>
        : body}
    </section>
  );
}
