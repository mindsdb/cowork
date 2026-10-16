// Collapsible thinking block above an assistant answer — the ONE
// in-progress indicator for a turn.
//
// The parent owns the steps array, the active state and the start time;
// we just render. The header is clickable to expand/collapse the steps.
//
// Header states:
//   active + collapsed  →  [orb] <current step label>            (shimmer)
//   active + collapsed, →  [orb] <current step label> · Waiting for the model (1m 0s)
//   model call silent      (the suffix is muted; it is the server's model-wait
//                          status, never the model's own reasoning text)
//   active + expanded   →  [orb] Working for 6s                  (live timer;
//                          the current step sits at the END of the list below)
//   finished            →  Worked for 3m 9s  ⌄                   (chevron always visible)
//   finished, no timing →  Thought process   ⌄                   (e.g. reopened
//                          conversations where the duration wasn't recoverable)
//
// The block auto-expands the first time inspectable steps stream in,
// and auto-collapses when the turn finishes — the finished header is a
// calm one-liner the user can reopen on demand.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import Ico from '../Icons';
import { Tooltip } from '../ui';
import { ThinkingStep } from './ThinkingStep';
import { WorkingIndicator } from './WorkingIndicator';
import { truncateLabel } from '../../lib/responseStreamAdapter';
import { isActivatableStep, isObjectStep } from '../../lib/stepTargets';
import { useFold } from '../../hooks/useFold';
import i18n, { useTranslation } from '../../../lib/i18n';

function formatDuration(ms) {
  if (ms == null || ms < 0) return null;
  const s = Math.floor(ms / 1000);
  if (s < 60) return i18n.t('duration.seconds', { ns: 'chat', seconds: s });
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return i18n.t('duration.minutesSeconds', { ns: 'chat', minutes: m, seconds: r });
  const h = Math.floor(m / 60);
  return i18n.t('duration.hoursMinutes', { ns: 'chat', hours: h, minutes: m % 60 });
}

// Live "Working for 6s" text — ticks once a second while the turn runs.
function WorkingLabel({ startedAt }) {
  const { t } = useTranslation('chat');
  const [elapsed, setElapsed] = useState(() =>
    startedAt ? Math.max(0, Date.now() - startedAt) : 0
  );
  useEffect(() => {
    if (!startedAt) return undefined;
    const id = setInterval(() => {
      setElapsed(Math.max(0, Date.now() - startedAt));
    }, 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  return <span className="tabular-nums">{t('thinking.workingFor', { duration: formatDuration(elapsed) })}</span>;
}

export function ThinkingBlock({
  steps = [],
  isActive = false,
  startedAt = null,
  // When the turn ended; without it the block ends at its last step.
  endedAt = null,
  currentLabel = null,
  currentThought = null,
  slotId = null,
  onActivateStep,
  // A turn that just finished live: its steps were open while it ran, so the
  // finished block starts open and folds shut, instead of the list vanishing
  // in one frame when the live turn is swapped for the finished message.
  collapseOnMount = false,
}) {
  const { t } = useTranslation('chat');
  const hasSteps = steps.length > 0;
  // ToolProgress rows count: the block that appears below an answered
  // question may hold nothing but a tool's step lines (ENG-2981).
  const hasInspectableSteps = useMemo(
    () => steps.some((s) => s._isScratchpad || s._isToolCall || s.badge === 'ToolProgress'),
    [steps]
  );
  const hasLiveThought = isActive && Boolean(currentThought?.text);
  const modelWaitText = currentThought?.kind === 'model_wait' ? currentThought.text : '';

  const [isExpanded, setIsExpanded] = useState(
    () => (isActive && (hasInspectableSteps || Boolean(currentThought?.text)))
      || (collapseOnMount && hasInspectableSteps)
  );

  // Fold a just-finished turn's steps shut once it has painted open.
  useEffect(() => {
    if (!collapseOnMount || isActive) return undefined;
    const raf = requestAnimationFrame(() => setIsExpanded(false));
    return () => cancelAnimationFrame(raf);
  }, [collapseOnMount, isActive]);

  const { mounted: stepsMounted, folded: stepsFolded } = useFold(isExpanded);
  const hasAutoExpanded = useRef(false);

  // Auto-expand the first time inspectable work appears — including a
  // reasoning burst that arrives before the first tool call. Finished
  // blocks still mount collapsed.
  useEffect(() => {
    if (isActive && (hasInspectableSteps || hasLiveThought) && !hasAutoExpanded.current) {
      setIsExpanded(true);
      hasAutoExpanded.current = true;
    }
  }, [isActive, hasInspectableSteps, hasLiveThought]);

  // Auto-collapse when the turn finishes.
  const wasActive = useRef(isActive);
  useEffect(() => {
    if (wasActive.current && !isActive) setIsExpanded(false);
    wasActive.current = isActive;
  }, [isActive]);

  const finalDuration = useMemo(() => {
    if (!isActive && startedAt && steps.length > 0) {
      const end = endedAt ?? steps[steps.length - 1].completedAt;
      if (end) return formatDuration(end - startedAt);
    }
    return null;
  }, [isActive, startedAt, endedAt, steps]);

  // Glanceable kill signal: how many cells timed out / were killed. Surfaced
  // in the (collapsed) header so a retry-on-timeout loop is visible without
  // expanding — otherwise a ticking timer looks identical to a cell that's
  // making progress. Expanding shows which cells via the per-row badge.
  const timedOutCount = useMemo(
    () => steps.filter((s) => s.cellStatus === 'timeout').length,
    [steps]
  );

  const toggleExpanded = useCallback(() => setIsExpanded((p) => !p), []);

  // Nothing to show: not active and no recorded work. A finished block of
  // object rows only (a skill-draft turn) is left out too: the card under
  // the answer already shows the object, and the fold would hold nothing else.
  if (!isActive && !steps.some((s) => !isObjectStep(s))) return null;

  return (
    <div className="w-full">
      <Tooltip content={isExpanded ? t('thinking.hide') : t('thinking.show')}>
        <button
          type="button"
          onClick={toggleExpanded}
          aria-expanded={isExpanded}
          className={clsx(
            // Only as wide as its label, so hovering empty space beside it does
            // nothing.
            'group flex w-fit max-w-full cursor-pointer items-center gap-1 rounded-md py-1 text-left',
            'border-0 bg-transparent'
          )}
        >
          {isActive ? (
            <WorkingIndicator
              slotId={slotId}
              label={
                isExpanded
                  ? <WorkingLabel startedAt={startedAt} />
                  : (
                    <>
                      {currentLabel || t('thinking.thinking')}
                      {modelWaitText && <span className="text-ink-4"> · {modelWaitText}</span>}
                    </>
                  )
              }
            />
          ) : (
            <>
              {/* Same size as the answer body (14.5px) — the header reads
                  as part of the message, not as fine print. */}
              <span className="flex-none text-[14.5px] text-ink-3 group-hover:text-ink">
                {finalDuration ? t('thinking.workedFor', { duration: finalDuration }) : t('thinking.thoughtProcess')}
              </span>
              <span
                className={clsx(
                  'inline-flex flex-none items-center self-center text-ink-4 group-hover:text-ink',
                  'transition-transform duration-layout',
                  isExpanded && 'rotate-180'
                )}
              >
                {Ico.chevDown(16)}
              </span>
            </>
          )}

          {timedOutCount > 0 && (
            <span
              className="ml-2 flex-none rounded-md border border-line bg-surface-2 px-1.5 py-px text-2xs uppercase tracking-wider text-danger"
              title={t('thinking.timedOutTitle', { count: timedOutCount })}
            >
              {t('thinking.timedOutBadge', { count: timedOutCount })}
            </span>
          )}
        </button>
      </Tooltip>

      {stepsMounted && (hasSteps || (isActive && currentThought?.text)) && (
        <div className={clsx('fold', stepsFolded && 'is-folded')}>
        <div className="fold__inner">
        <div className="ml-0 mt-1">
          {steps.map((step, index) => (
            <ThinkingStep
              key={step.id}
              step={step}
              isFirst={index === 0}
              isLast={!currentThought?.text && index === steps.length - 1}
              onActivate={isActivatableStep(step) ? onActivateStep : undefined}
            />
          ))}
          {/* Live train-of-thought — the model's inner dialogue, NOT a
              persisted step. Rail-aligned under the steps so it fits the
              timeline, but deliberately styled distinct from a step row:
              a small pulsing dot instead of a boxed step icon, and
              italic shimmering text instead of a solid label, so it reads
              as live inner monologue rather than a discrete action. The
              text updates smoothly in place as new deltas arrive and the
              whole line disappears the moment the burst ends or the turn
              completes (ENG-1108/1109). */}
          {isActive && currentThought?.text && (
            <div className="flex gap-1.5">
              <div className="flex w-4 flex-col items-center">
                <div className={clsx('w-px flex-1', hasSteps ? 'bg-line-2' : 'bg-transparent')} />
                <div className="my-0.5 flex h-4 w-4 flex-none items-center justify-center">
                  <span className="pulse-dot inline-block h-1.5 w-1.5 flex-none rounded-full bg-ink-4" />
                </div>
                <div className="w-px flex-1 bg-transparent" />
              </div>
              <div className="flex min-w-0 flex-1 items-center py-1.5">
                <span
                  className="thinking-shimmer min-w-0 truncate px-1 text-sm italic"
                  title={currentThought.text}
                >
                  {truncateLabel(currentThought.text)}
                </span>
              </div>
            </div>
          )}
        </div>
        </div>
        </div>
      )}
    </div>
  );
}
