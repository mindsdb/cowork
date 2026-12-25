// DecisionCard — the one frame for a decision the agent waits on: a question,
// an approval, a plan to build, a browser hand-over, a connection form. It is
// a step in the conversation, in Cowork chat and Code Mode alike.
//
//   <DecisionCard question="Run this command?" actions={{ secondary, primary }}>
//     npm test
//   </DecisionCard>
//
// The thing being decided fills the card; the question and its answers share
// one strip along the bottom edge. A settled card drops its actions, and the
// strip says how it ended.
//
// `takesFocus` answers from the keyboard with `onEnter` and `onEscape`. The
// card can scroll away, so a key only counts while the strip is on screen. It
// listens on its own element, not through React, which would also bubble the
// keys of its portaled menu here: Enter on "Always allow" must not also allow
// once.

import { useEffect, useRef, type FormEvent, type HTMLAttributes, type ReactNode } from 'react';
import { Ban, Check, Clock } from 'lucide-react';
import { Icon } from './ui/Icon';
import ActionBar, { type ActionBarProps } from './ui/ActionBar';
import type { CardState } from './ChatCardShell';
import { cn } from '../lib/cn';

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

export interface DecisionCardProps extends Omit<HTMLAttributes<HTMLElement>, 'onSubmit'> {
  /** Names the card for assistive tech, as a region. */
  label?: string;
  /** What is being decided, on the strip; a hint or a status line works too. */
  question?: ReactNode;
  /** Quiet context after the question, such as where a command runs. */
  aside?: string;
  actions?: ActionBarProps | null;
  error?: ReactNode;
  state?: Exclude<CardState, 'failed'>;
  /** The settled strip's words. */
  receipt?: ReactNode;
  /** Takes focus on arrival, unless the person is typing somewhere. */
  takesFocus?: boolean;
  onEnter?: () => void;
  onEscape?: () => void;
  /** Makes the card a form, so Enter in a field and a `submit` action both send it. */
  onSubmit?: () => void;
}

export default function DecisionCard({
  label, question, aside, actions, error, state = 'pending', receipt,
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

  const settledIcon = state === 'pending' ? null : SETTLED_ICONS[state];
  const strip = settledIcon ? receipt : question;
  const body = (
    <>
      {(children || error) && (
        <div className="flex flex-col gap-2 px-4 py-3.5 font-body text-sm leading-relaxed text-ink">
          {children}
          {error && <div role="alert" className="text-xs text-danger">{error}</div>}
        </div>
      )}
      {(strip || actions) && (
        <div
          ref={stripRef}
          data-decision-strip
          className={cn(
            'flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 rounded-b-[15px] py-2 pl-4 pr-2 font-body text-sm text-ink-2',
            children || error ? 'border-0 border-t border-solid border-line bg-surface-2' : 'rounded-t-[15px]',
          )}
        >
          {settledIcon && <Icon of={settledIcon} size={14} className="shrink-0 text-ink-4" aria-hidden />}
          <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
            <div className="min-w-0">{strip}</div>
            {aside && <span className="min-w-0 text-xs text-ink-3">{aside}</span>}
          </div>
          {actions && !settledIcon && <ActionBar size="sm" className="ml-auto" {...actions} />}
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
