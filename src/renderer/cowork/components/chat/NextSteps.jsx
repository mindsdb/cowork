import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Ico from '../Icons';
import { Button } from '../ui';
import { useTranslation } from '../../../lib/i18n';
import { trackNextStepClicked, trackNextStepsShown } from '../../lib/analytics';
import { COMPOSE_STEPS, EMAIL_STEPS, FILE_STEPS, NEXT_STEP, NEXT_STEP_PROMPTS } from '../../lib/nextSteps';
import { localFileAttachments } from '../../lib/localFileAttachments';
import { isAnswerScheduled, subscribeScheduledAnswers } from '../../lib/scheduledAnswers';

const LABEL_KEYS = {
  [NEXT_STEP.OWN_DATA]: 'chatView.nextSteps.ownData',
  [NEXT_STEP.ANOTHER_FILE]: 'chatView.nextSteps.anotherFile',
  [NEXT_STEP.MAKE_PAGE]: 'chatView.nextSteps.makePage',
  [NEXT_STEP.SCHEDULE]: 'chatView.nextSteps.schedule',
  [NEXT_STEP.KEEP_UPDATED]: 'chatView.nextSteps.keepUpdated',
  [NEXT_STEP.ANOTHER_TOPIC]: 'chatView.nextSteps.anotherTopic',
  [NEXT_STEP.FOR_WHAT_I_SELL]: 'chatView.nextSteps.forWhatISell',
  [NEXT_STEP.FOR_MY_PRODUCT]: 'chatView.nextSteps.forMyProduct',
  [NEXT_STEP.WITH_MY_EMAIL]: 'chatView.nextSteps.withMyEmail',
  [NEXT_STEP.SAVE_DRAFTS]: 'chatView.nextSteps.saveDrafts',
  [NEXT_STEP.NEW_LEADS]: 'chatView.nextSteps.newLeads',
  [NEXT_STEP.FOLLOW_UPS_WEEKDAYS]: 'chatView.nextSteps.followUpsWeekdays',
};

const ICONS = {
  [NEXT_STEP.OWN_DATA]: () => Ico.attach(14),
  [NEXT_STEP.ANOTHER_FILE]: () => Ico.attach(14),
  [NEXT_STEP.MAKE_PAGE]: () => Ico.appWindow(14),
  [NEXT_STEP.SCHEDULE]: () => Ico.clock(14),
  [NEXT_STEP.KEEP_UPDATED]: () => Ico.refresh(14),
  [NEXT_STEP.ANOTHER_TOPIC]: () => Ico.plus(14),
  [NEXT_STEP.FOR_WHAT_I_SELL]: () => Ico.edit(14),
  [NEXT_STEP.FOR_MY_PRODUCT]: () => Ico.edit(14),
  [NEXT_STEP.WITH_MY_EMAIL]: () => Ico.mail(14),
  [NEXT_STEP.SAVE_DRAFTS]: () => Ico.mail(14),
  [NEXT_STEP.NEW_LEADS]: () => Ico.refresh(14),
  [NEXT_STEP.FOLLOW_UPS_WEEKDAYS]: () => Ico.refresh(14),
};

// Steps that open the schedule form, and read as done once one is saved.
const SCHEDULE_STEPS = new Set([NEXT_STEP.SCHEDULE, NEXT_STEP.KEEP_UPDATED, NEXT_STEP.NEW_LEADS, NEXT_STEP.FOLLOW_UPS_WEEKDAYS]);

/**
 * A row of next steps under a finished answer. Each one starts without
 * typing: a file step opens the file picker and sends once files are picked,
 * a schedule step opens the schedule form, a compose step starts a message in
 * the box for the person to finish, and the rest send at once. A step that
 * works in the person's email first asks them to connect one, when they have
 * none (`emailConnected`), and stays there to click again once they have.
 * `onConnectEmail` may resolve true when it finds one connected after all;
 * the step then goes ahead.
 */
export function NextSteps({
  answerKey, scheduleKey = answerKey, alreadyScheduled = false, resultKind, steps, onSend, onSchedule, onCompose,
  emailConnected = false, onConnectEmail,
}) {
  const { t } = useTranslation('chat');
  const fileInputRef = useRef(null);
  const pendingStepRef = useRef(null);
  // A row sends one step. The ref stops a second click that lands before the
  // re-render (the send awaits a health check before the turn shows as
  // running); the state disables the buttons. Opening the file picker or the
  // schedule form sends nothing, so it leaves the row as it was.
  const sentRef = useRef(false);
  const [sent, setSent] = useState(false);
  // The email step reading the connections: the row waits for it, and the
  // clicked step shows as busy. A row gone by the time it answers (the person
  // left the chat) neither sends nor opens the connect.
  const checkingRef = useRef(false);
  const [checking, setChecking] = useState(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Once a schedule is saved from this answer, its step reads as done, so a
  // second click can't make a duplicate. `scheduleKey` widens that to a report
  // later answers change: one schedule keeps it current for all of them.
  // That lasts until a reload; `alreadyScheduled` is the person's own list.
  const savedHere = useSyncExternalStore(
    subscribeScheduledAnswers,
    () => isAnswerScheduled(scheduleKey),
    () => false,
  );
  const scheduled = savedHere || alreadyScheduled;

  useEffect(() => {
    trackNextStepsShown(answerKey, { resultKind, steps });
  }, [answerKey, resultKind, steps]);

  if (!steps?.length) return null;

  const sendOnce = (prompt, attachments) => {
    if (sentRef.current) return;
    sentRef.current = true;
    setSent(true);
    onSend?.(prompt, attachments);
  };

  const run = (step, position) => {
    if (sentRef.current || checkingRef.current) return;
    trackNextStepClicked({ step, resultKind, position });
    if (SCHEDULE_STEPS.has(step)) {
      onSchedule?.();
      return;
    }
    if (COMPOSE_STEPS.has(step)) {
      onCompose?.(NEXT_STEP_PROMPTS[step]);
      return;
    }
    if (EMAIL_STEPS.has(step) && !emailConnected) {
      // The handler reads the person's connections first: true means an
      // email is connected after all, so the step goes ahead.
      if (checkingRef.current) return;
      checkingRef.current = true;
      setChecking(step);
      Promise.resolve(onConnectEmail?.({ isCurrent: () => mountedRef.current }))
        .then((connected) => { if (connected === true && mountedRef.current) sendOnce(NEXT_STEP_PROMPTS[step], []); })
        .catch(() => {})
        .finally(() => {
          checkingRef.current = false;
          if (mountedRef.current) setChecking(null);
        });
      return;
    }
    if (FILE_STEPS.has(step)) {
      pendingStepRef.current = step;
      fileInputRef.current?.click();
      return;
    }
    sendOnce(NEXT_STEP_PROMPTS[step], []);
  };

  const onFilesPicked = (event) => {
    const step = pendingStepRef.current;
    const files = event.target.files;
    pendingStepRef.current = null;
    if (step && files?.length) sendOnce(NEXT_STEP_PROMPTS[step], localFileAttachments(files));
    event.target.value = '';
  };

  return (
    <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={t('chatView.nextSteps.groupLabel')} data-testid="next-steps">
      {steps.map((step, position) => (SCHEDULE_STEPS.has(step) && scheduled ? (
        <Button key={step} variant="default" size="sm" disabled>
          {ICONS[step]?.()}
          {t('chatView.nextSteps.scheduledDone')}
        </Button>
      ) : (
        <Button
          key={step}
          variant="default"
          size="sm"
          disabled={sent || Boolean(checking)}
          aria-busy={checking === step ? 'true' : undefined}
          onClick={() => run(step, position)}
        >
          {ICONS[step]?.()}
          {t(LABEL_KEYS[step])}
        </Button>
      )))}
      <input /* ds-ignore: hidden native file picker */
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        aria-hidden="true"
        tabIndex={-1}
        data-testid="next-steps-file-input"
        onChange={onFilesPicked}
      />
    </div>
  );
}

export default NextSteps;
