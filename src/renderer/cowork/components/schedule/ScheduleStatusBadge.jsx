import { Badge } from '../ui';
import i18n from '../../../lib/i18n';
import { scheduleStatus } from '../../lib/scheduleStatus';

const label = (key) => i18n.t(`scheduleStatus.${key}`, { ns: 'projects' });

export function scheduleStatusBadge(task, failedLabel = label('lastFailed')) {
  const { state, running, lastEnding } = scheduleStatus(task);
  if (running) {
    // Paused while a run was going: that run finishes, and nothing else starts
    // until the task is resumed.
    if (state === 'paused' || state === 'auto_paused') return { label: label('pausedFinishing'), variant: 'accent' };
    return { label: label('running'), variant: 'accent' };
  }
  // Paused by the server after repeated failures, not by the user.
  if (state === 'auto_paused') return { label: label('autoPaused'), variant: 'danger' };
  if (state === 'paused') return { label: label('paused'), variant: 'muted' };
  if (state === 'disabled') return { label: label('disabled'), variant: 'danger' };
  // A one-off whose time passed while the app was closed; Run now runs it.
  if (state === 'missed') return { label: label('missed'), variant: 'warning' };
  if (lastEnding === 'limit') return { label: label('stoppedAtLimit'), variant: 'warning' };
  if (lastEnding === 'waiting') return { label: label('waitingForUser'), variant: 'warning' };
  if (lastEnding === 'approval') return { label: label('writesRefused'), variant: 'warning' };
  if (lastEnding) return { label: failedLabel, variant: 'danger' };
  if (state === 'done') return { label: label('done'), variant: 'muted' };
  return { label: label('active'), variant: 'success' };
}

export function ScheduleStatusBadge({ task, failedLabel, ...props }) {
  const status = scheduleStatusBadge(task, failedLabel);
  return (
    <Badge variant={status.variant} {...props}>
      {status.label}
    </Badge>
  );
}

export default ScheduleStatusBadge;
