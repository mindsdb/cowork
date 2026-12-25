// ResultCard — something the agent made this turn, as one row in the
// transcript: an artifact, a doc, a skill, a connector. The row opens it, one
// outlined button is the likeliest next step, and the rest sit behind "…".

import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Card, type CardProps } from './ui/Card';
import ActionBar, { type ActionBarProps, type ActionSpec } from './ui/ActionBar';
import { cn } from '../lib/cn';

/* The row is a button of its own, so the controls in it, and the menus React
   bubbles through their portals, must not also open it. Only Enter and Space
   stop: other keys must still reach the window's shortcut listeners. */
const keepInside = {
  onClick: (e: MouseEvent) => e.stopPropagation(),
  onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); },
};

export interface ResultStatus {
  kind: string;
  text: string;
}

export interface ResultCardProps extends Omit<CardProps, 'title' | 'onActivate' | 'children'> {
  tile: ReactNode;
  title: string;
  /** Opens it, from the row and the title; without one the title is disabled. */
  onOpen?: (() => void) | null;
  /** The title's own open, when it differs from the row's. */
  onOpenTitle?: () => void;
  openHint?: string;
  /** What it is and where, under the title. */
  meta?: ReactNode;
  /** How the last action went. Takes the meta line while set; null announces nothing. */
  status?: ResultStatus | null;
  /** Why the action is disabled: a disabled button takes no hover. */
  note?: ReactNode;
  action?: ActionSpec | null;
  more?: ActionBarProps['overflow'];
  /** A choice the action needs, before it. */
  control?: ReactNode;
  /** The result itself, live under the row. The row is then a group, not a button. */
  frame?: ReactNode;
}

export default function ResultCard({
  tile, title, onOpen, onOpenTitle, openHint, meta, status, note, action, more, control, frame, className, ...rest
}: ResultCardProps) {
  const opens = !!onOpen && !frame;
  return (
    <>
      {/* Outside the card, which is a button and so hides its text from the
          accessibility tree, and mounted empty, so filling it is announced. */}
      {status !== undefined && <div className="sr-only" role="status" aria-live="polite">{status?.text ?? ''}</div>}
      <Card
        as="div"
        interactive={opens}
        flat
        padding="none"
        onActivate={opens ? onOpen : undefined}
        role={frame ? 'group' : undefined}
        className={cn('railed chat-artifact-card', className)}
        {...rest}
      >
        <div className={cn('chat-artifact-card__tile grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg bg-surface-2 text-ink-2', !onOpen && 'opacity-70')}>
          {tile}
        </div>
        <div className="chat-artifact-card__text flex min-w-0 flex-col gap-0.5">
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); (onOpenTitle ?? onOpen)?.(); }}
            disabled={!onOpen}
            title={openHint}
            className="m-0 block min-w-0 max-w-full cursor-pointer self-start truncate border-0 bg-transparent p-0 text-left font-body text-base font-medium text-ink underline-offset-[3px] enabled:hover:underline disabled:cursor-not-allowed disabled:opacity-70"
          >{title}</button>
          {status ? (
            <span className={cn('chat-artifact-card__status font-body text-xs [overflow-wrap:anywhere]', status.kind === 'error' ? 'text-danger' : 'text-ink-2')}>{status.text}</span>
          ) : (
            <span className="chat-artifact-card__meta flex min-w-0 items-center gap-1.5 font-body text-xs text-ink-3">{meta}</span>
          )}
          {note && <span className="font-body text-xs text-ink-4">{note}</span>}
        </div>
        <div className="chat-artifact-card__actions flex flex-wrap items-center gap-2" {...keepInside}>
          {control}
          <ActionBar size="sm" align="start" emphasis="outlined" primary={action} overflow={more} />
        </div>
        {frame && <div className="chat-artifact-card__frame">{frame}</div>}
      </Card>
    </>
  );
}
