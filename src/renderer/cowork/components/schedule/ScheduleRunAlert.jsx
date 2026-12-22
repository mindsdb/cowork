// `<ScheduleRunAlert>` — what a schedule's detail page says about how its
// last run went, when there is something to act on: a pause with a run still
// finishing, a task that can never run, a missed one-off, an auto-pause, a run
// that stopped at a limit, or a run that failed. Each says
// what is known about whether the run did anything, and offers the run's
// output (Review run) before anything that runs again.
//
// Resume may catch up a pending run; Run now / Run again runs once,
// now. Neither is offered while a run is still going.

import { Alert, Button } from '../ui';
import i18n, { useTranslation } from '../../../lib/i18n';
import { missedOnceTitle } from '../../lib/scheduleCopy';
import { scheduleStatus } from '../../lib/scheduleStatus';

const msg = (key, vars) => i18n.t(`scheduleRunAlert.${key}`, { ns: 'projects', ...vars });

export function runAlert(task) {
  const { state, running, lastEnding } = scheduleStatus(task);
  const reason = task.lastRun?.error || task.lastError || null;
  if (running && (state === 'paused' || state === 'auto_paused')) {
    return {
      kind: 'finishing',
      variant: 'info',
      title: msg('finishingTitle'),
      reason: null,
      note: msg('finishingNote'),
    };
  }
  if (state === 'disabled') {
    return {
      kind: 'disabled',
      variant: 'danger',
      title: msg('disabledTitle'),
      reason: null,
      note: msg('disabledNote'),
    };
  }
  if (state === 'missed') {
    return {
      kind: 'missed',
      variant: 'warning',
      title: missedOnceTitle(),
      reason: null,
      note: msg('missedNote'),
    };
  }
  if (state === 'auto_paused') {
    return {
      kind: 'auto_paused',
      variant: 'danger',
      title: task.consecutiveFailures
        ? msg('autoPausedTitleCount', { count: task.consecutiveFailures })
        : msg('autoPausedTitle'),
      reason,
      note: msg('autoPausedNote'),
    };
  }
  if (running || !lastEnding) return null;
  if (lastEnding === 'taskRefused' || lastEnding === 'partialRefusal') {
    return { kind: lastEnding, variant: 'warning', title: i18n.t(`chatView.incomplete.${lastEnding}`, { ns: 'chat' }) };
  }
  if (lastEnding === 'limit') {
    // The reason names the limit; Settings is where it is raised.
    return {
      kind: 'limit',
      variant: 'warning',
      title: msg('limitTitle'),
      reason,
      note: msg('limitNote'),
    };
  }
  if (lastEnding === 'waiting') {
    return { kind: 'waiting', variant: 'warning', title: msg('waitingTitle'), note: msg('waitingNote') };
  }
  if (lastEnding === 'approval') {
    // The reason says to open the run and run it again to approve there.
    return {
      kind: 'approval',
      variant: 'warning',
      title: msg('approvalTitle'),
      reason,
    };
  }
  if (lastEnding === 'partial') {
    return {
      kind: 'partial',
      variant: 'warning',
      title: msg('partialTitle'),
      reason,
      note: msg('partialNote'),
    };
  }
  return {
    kind: 'failed',
    variant: 'danger',
    title: msg('failedTitle'),
    reason,
  };
}

export default function ScheduleRunAlert({ task, busy, onResume, onRunNow, onReviewRun, onOpenSettings }) {
  const { t } = useTranslation('projects');
  const alert = runAlert(task);
  if (!alert) return null;
  const conversationId = ['finishing', 'missed', 'disabled'].includes(alert.kind)
    ? null
    : task.lastRun?.conversationId || null;
  // The action that answers the alert comes first as a default button; the
  // rest are subtle.
  const actions = [
    alert.kind === 'auto_paused' && (
      <Button key="resume" size="sm" onClick={() => onResume?.(task.id)} disabled={busy}>{t('scheduleRunAlert.resume')}</Button>
    ),
    alert.kind === 'missed' && (
      <Button key="run" size="sm" onClick={() => onRunNow?.(task.id)} disabled={busy}>{t('scheduleRunAlert.runNow')}</Button>
    ),
    conversationId && (
      <Button key="review" size="sm" variant={['partial', 'limit', 'failed', 'approval', 'waiting', 'taskRefused', 'partialRefusal'].includes(alert.kind) ? 'default' : 'subtle'} onClick={() => onReviewRun?.(conversationId)}>{t('scheduleRunAlert.reviewRun')}</Button>
    ),
    (alert.kind === 'limit' || (alert.kind === 'auto_paused' && scheduleStatus(task).lastEnding === 'limit')) && onOpenSettings && (
      <Button key="settings" size="sm" variant="subtle" onClick={() => onOpenSettings('agent')}>{t('scheduleRunAlert.openSettings')}</Button>
    ),
    ['partial', 'limit', 'approval'].includes(alert.kind) && (
      <Button key="again" size="sm" variant="subtle" onClick={() => onRunNow?.(task.id)} disabled={busy || task.running}>{t('scheduleRunAlert.runAgain')}</Button>
    ),
  ].filter(Boolean);
  return (
    // The notice of a run still finishing changes as the run ends, so it is
    // announced politely; the others are alerts.
    <Alert
      variant={alert.variant}
      title={alert.title}
      role={alert.variant === 'info' ? 'status' : undefined}
      actions={actions.length ? actions : null}
    >
      {alert.reason && <p className="m-0">{alert.reason}</p>}
      {alert.note && <p className="m-0 mt-1 text-ink-3">{alert.note}</p>}
    </Alert>
  );
}
