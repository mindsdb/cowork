import { useEffect, useRef } from 'react';
import Ico from './Icons';
import { Button, Card } from './ui';
import { useTranslation } from '../../lib/i18n';
import { relativeAge } from '../lib/formatTime';
import { trackContinueClicked, trackContinueDismissed, trackContinueShown } from '../lib/analytics';
import { CONTINUE_STATE, CONTINUE_STEP, ageInDays, continueStepTakesFiles } from '../lib/continueCard';
import { NEXT_STEP } from '../lib/nextSteps';
import { localFileAttachments } from '../lib/localFileAttachments';

const STEP_KEYS = {
  [NEXT_STEP.OWN_DATA]: 'home.continue.step.ownData',
  [NEXT_STEP.ANOTHER_FILE]: 'home.continue.step.anotherFile',
  [NEXT_STEP.MAKE_PAGE]: 'home.continue.step.makePage',
  [CONTINUE_STEP.SHARE]: 'home.continue.step.share',
  [CONTINUE_STEP.KEEP_GOING]: 'home.continue.step.keepGoing',
  [CONTINUE_STEP.ANSWER]: 'home.continue.step.answer',
  [CONTINUE_STEP.RESUME]: 'home.continue.step.resume',
  [CONTINUE_STEP.RETRY]: 'home.continue.step.retry',
};

const STEP_ICONS = {
  [NEXT_STEP.OWN_DATA]: () => Ico.attach(14),
  [NEXT_STEP.ANOTHER_FILE]: () => Ico.attach(14),
  [NEXT_STEP.MAKE_PAGE]: () => Ico.appWindow(14),
  [CONTINUE_STEP.SHARE]: () => Ico.upload(14),
  [CONTINUE_STEP.RETRY]: () => Ico.refresh(14),
};

/**
 * Home's card for the person's last task (lib/continueCard decides which task
 * and what it says): what the task made, and one next step that opens it with
 * the step ready. `card` is continueCardFor's result plus the task itself.
 */
export default function ContinueCard({ task, card, canRun = true, moreCount = 0, onStep, onOpen, onAllTasks, onDismiss }) {
  const { t } = useTranslation('shell');
  const fileInputRef = useRef(null);
  const { state, step, excerpt, artifactTitle, resultKind } = card;

  useEffect(() => {
    trackContinueShown(task.id, { state, step, resultKind, ageDays: ageInDays(task) });
  }, [task, state, step, resultKind]);

  const runStep = () => {
    trackContinueClicked(task.id, { action: 'step', state, step });
    if (continueStepTakesFiles(step)) {
      fileInputRef.current?.click();
      return;
    }
    onStep?.(step, []);
  };

  const onFilesPicked = (event) => {
    const files = event.target.files;
    if (files?.length) onStep?.(step, localFileAttachments(files));
    event.target.value = '';
  };

  const age = relativeAge(task.updatedAt);

  return (
    <Card
      as="section"
      padding="compact"
      className="w-full max-w-[var(--composer-max-width,640px)] mt-4 flex flex-col gap-2.5"
      aria-label={t('home.continue.label')}
      data-testid="continue-card"
    >
      <div className="flex items-center gap-2 text-xs text-ink-3">
        <span className="font-semibold tracking-[0.02em]">{t('home.continue.label')}</span>
        {age && <span aria-hidden="true">·</span>}
        {age && <span>{age}</span>}
        <div className="flex-1" />
        <Button
          icon
          size="sm"
          variant="subtle"
          aria-label={t('home.continue.dismiss')}
          onClick={() => {
            trackContinueDismissed(task.id, { state, step });
            onDismiss?.(task.id);
          }}
        >
          {Ico.close(14)}
        </Button>
      </div>

      <div className="-mt-1 text-[15px] font-semibold leading-snug text-strong">{task.title}</div>

      {state === CONTINUE_STATE.ARTIFACT && artifactTitle && (
        <div className="flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
          <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-bg text-accent">{Ico.sparkle(16)}</span>
          <span className="min-w-0 truncate text-sm font-semibold text-ink">{artifactTitle}</span>
        </div>
      )}
      {state === CONTINUE_STATE.ANSWER && excerpt && (
        <p className="m-0 line-clamp-2 text-sm leading-normal text-ink-2">{excerpt}</p>
      )}
      {state === CONTINUE_STATE.QUESTION && (
        <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
          <div className="text-xs font-semibold text-ink-3">{t('home.continue.waiting')}</div>
          {excerpt && <div className="mt-0.5 line-clamp-2 text-sm leading-normal text-ink">{excerpt}</div>}
        </div>
      )}
      {(state === CONTINUE_STATE.STOPPED || state === CONTINUE_STATE.FAILED) && (
        <div className="flex items-center gap-2 text-sm text-ink-2">
          <span aria-hidden="true" className="inline-flex text-ink-3">{state === CONTINUE_STATE.FAILED ? Ico.warning(14) : Ico.info(14)}</span>
          <span>{state === CONTINUE_STATE.FAILED ? t('home.continue.failed') : t('home.continue.stopped')}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {step && (
          <Button variant="default" size="sm" onClick={runStep}>
            {STEP_ICONS[step]?.()}
            {t(STEP_KEYS[step])}
          </Button>
        )}
        <Button
          variant="subtle"
          size="sm"
          onClick={() => {
            trackContinueClicked(task.id, { action: 'open', state, step });
            onOpen?.(task.id);
          }}
        >
          {t('home.continue.open')}
        </Button>
        <div className="flex-1" />
        {moreCount > 0 && onAllTasks && (
          <Button
            variant="subtle"
            size="sm"
            onClick={() => {
              trackContinueClicked(task.id, { action: 'all_tasks', state, step });
              onAllTasks();
            }}
          >
            {t('home.continue.allTasks', { count: moreCount + 1 })}
          </Button>
        )}
      </div>

      {!canRun && (
        <div className="border-t border-line pt-2.5 text-xs text-ink-3">{t('home.continue.noAllowance')}</div>
      )}

      {continueStepTakesFiles(step) && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          aria-hidden="true"
          tabIndex={-1}
          data-testid="continue-file-input"
          onChange={onFilesPicked}
        />
      )}
    </Card>
  );
}
