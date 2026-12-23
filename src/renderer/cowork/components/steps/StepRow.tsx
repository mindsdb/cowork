// One step row, shared by Cowork's ThinkingBlock and Code Mode's activity
// groups. It only draws: each surface's adapter turns its own data into
// these props (thinking/ThinkingStep.jsx, code/EventTimeline.tsx).
//
// Anatomy, in order: glyph · verb + target · label extra · status · tag ·
// extra · chevron · duration (timeline only, always last). A row that opens something is a button: it toggles its
// own detail when given `detail`, or calls `onActivate` (Cowork opens the
// object or the scratchpad). A row with neither is plain text and has no
// hover state.
//
// The variant is layout only. `timeline` puts the glyph on a vertical rail
// in small text, inside Cowork's "Worked for" block. `list` is Code Mode's
// railless list in body text.

import { useEffect, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import Ico from '../Icons';
import { StepGlyph } from './stepIcons';
import type { StepStatus } from './stepStatus';
import { useTranslation } from '../../../lib/i18n';

export type StepRowVariant = 'timeline' | 'list';

export interface StepRowProps {
  icon?: string;
  verb?: string;
  /** Usually text; a node when the label animates in. Pass `title` then. */
  target: ReactNode;
  /** Timeline only: the hover text, in place of verb + target. */
  title?: string;
  /** Wrap a long label instead of truncating it. */
  wrap?: boolean;
  /** Drawn in place of verb + target, for a label that is not one line of
      text (Anton's notes render as markdown). */
  content?: ReactNode;
  /** Timeline only: follows the label, e.g. a browser step's pills. */
  labelExtra?: ReactNode;
  status?: StepStatus;
  /** Replaces the default status word or tooltip, e.g. "Timed out". */
  statusLabel?: string;
  statusTitle?: string;
  /** Timeline only. */
  duration?: string | null;
  /** The kind of object the row made, e.g. "artifact". */
  tag?: string;
  extra?: ReactNode;
  variant?: StepRowVariant;
  /** Timeline only: the rail stops at the first and last rows. */
  first?: boolean;
  last?: boolean;
  onActivate?: () => void;
  detail?: () => ReactNode;
  className?: string;
}

/** The running step's animated ellipsis (also the generating widget's HUD, ArtifactWidget.tsx). */
const DOT_FRAMES = ['.', '..', '...', '..', '.'];

export function TextDots() {
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setIdx((i) => (i + 1) % DOT_FRAMES.length), 400);
    return () => clearInterval(id);
  }, []);
  // Match the label's size. Without an explicit size the dots inherit the
  // 16px body size, and a running row is ~5px taller than a settled one.
  return <span className="inline-block w-5 text-ink-4 text-sm leading-normal">{DOT_FRAMES[idx]}</span>;
}

export function StepRow({
  icon,
  verb = '',
  target,
  title,
  wrap = false,
  content,
  labelExtra,
  status = 'done',
  statusLabel,
  statusTitle,
  duration,
  tag,
  extra,
  variant = 'list',
  first = false,
  last = false,
  onActivate,
  detail,
  className,
}: StepRowProps) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const timeline = variant === 'timeline';
  const running = status === 'running';
  const failed = status === 'failed';
  const interactive = Boolean(detail || onActivate);
  const recoveredText = statusTitle || statusLabel || t('thinking.stepRecovered');
  const label = title ?? [verb, typeof target === 'string' ? target : ''].filter(Boolean).join(' ');

  const glyph = (
    <span
      aria-hidden="true"
      className={clsx('step-row__icon inline-flex flex-none', failed ? 'text-danger' : !timeline && 'text-ink-4')}
    >
      <StepGlyph name={icon} size={timeline ? 12 : 14} />
    </span>
  );

  const text = content || (
    <span
      className={clsx(
        'step-row__label min-w-0',
        wrap ? 'whitespace-pre-wrap break-words' : 'truncate',
        timeline && 'text-sm',
        timeline && (running ? 'text-ink' : 'text-ink-3'),
      )}
      title={timeline ? label : undefined}
    >
      {verb && <span className={clsx('step-row__verb', failed && 'text-danger')}>{verb}</span>}
      {verb && target ? ' ' : ''}
      {timeline ? target : <span className="step-row__target text-ink-3">{target}</span>}
    </span>
  );

  const meta = (
    <>
      {failed && (
        <span
          className={clsx('step-row__status flex-none text-danger', timeline ? 'text-xs' : 'text-sm')}
          title={statusTitle}
        >
          {statusLabel || t('thinking.stepFailed')}
        </span>
      )}
      {/* Errors are routine while the agent recovers, so the dot dims rather
          than alarms, but it stays: a failed step must not read as a clean
          one once the turn moves on. */}
      {status === 'recovered' && (
        <span
          role="img"
          aria-label={recoveredText}
          data-testid="step-error-dot"
          className="step-row__status h-1.5 w-1.5 flex-none rounded-full bg-warning"
          style={{ animation: 'step-error-dot-settle 4s ease-out forwards' }}
          title={recoveredText}
        />
      )}
      {tag && (
        <span className="rounded-md border border-line bg-surface-2 px-1.5 py-px text-2xs uppercase tracking-wider text-ink-4">
          {tag}
        </span>
      )}
      {extra}
      {detail && (
        <span
          aria-hidden="true"
          className={clsx(
            'inline-flex flex-none text-ink-4 transition-transform duration-hover',
            open ? 'rotate-180 opacity-100' : 'opacity-0 group-hover:opacity-100',
          )}
        >
          {Ico.chevDown(12)}
        </span>
      )}
    </>
  );

  const body = timeline ? (
    <>
      <span className="flex w-4 flex-none flex-col items-center">
        <span className={clsx('block w-px flex-1', first ? 'bg-transparent' : 'bg-line-2')} />
        <span
          className={clsx(
            'my-0.5 flex h-4 w-4 flex-none items-center justify-center rounded-full',
            running ? 'bg-surface-2' : 'bg-surface-2/60',
          )}
        >
          {glyph}
        </span>
        <span className={clsx('block w-px flex-1', last ? 'bg-transparent' : 'bg-line-2')} />
      </span>
      <span
        className={clsx(
          'flex min-w-0 flex-1 items-center justify-between rounded-md py-1.5',
          interactive && 'transition-colors duration-hover group-hover:bg-surface-2/60',
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5 px-1">
          {text}
          {running && <TextDots />}
          {labelExtra}
        </span>
        <span className="ml-2 flex flex-none items-center gap-2 pr-1">
          {meta}
          {/* The duration is always the last, fixed-width slot, empty when
              there is nothing to show, so every row's time sits on the same
              right edge whatever badges come before it. */}
          <span data-testid="step-duration" className="w-10 text-right text-xs text-ink-4">
            {running ? null : duration}
          </span>
        </span>
      </span>
    </>
  ) : (
    <>
      {glyph}
      {text}
      {meta}
    </>
  );

  const headClass = clsx(
    'step-row__head group flex w-full min-w-0 text-left',
    timeline ? 'gap-1.5' : 'items-center gap-2 py-[3px] text-base leading-[1.45] text-ink-4',
    interactive && 'cursor-pointer rounded-md border-0 bg-transparent px-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
    interactive && timeline && 'py-0 text-inherit [font:inherit]',
    interactive && !timeline && '[font-family:var(--font-sans)] hover:text-ink-3',
  );

  const head = detail ? (
    <button type="button" className={headClass} aria-expanded={open} onClick={() => setOpen((current) => !current)}>
      {body}
    </button>
  ) : onActivate ? (
    <button type="button" className={headClass} onClick={onActivate}>
      {body}
    </button>
  ) : (
    <div className={headClass}>{body}</div>
  );

  return (
    <div
      className={clsx('step-row min-w-0', failed && 'is-failed', open && 'is-open', className)}
      data-status={status}
    >
      {head}
      {open && detail?.()}
    </div>
  );
}
