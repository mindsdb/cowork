// `<ScheduleRow>` — one scheduled task as a collection-kit list row.
//
// Clicking the title (stretched over the row) opens the detail page. Run and
// the ⋮ menu stay visible at rest. The project link sits above the row's
// click area, so it opens the project without opening the schedule. Every
// schedule has a cadence, so these rows are always two lines. A row that needs
// attention says why on its second line, and its button is what answers it:
// Resume after an auto-pause, else Review run; Run moves to the menu.

import Ico from '../Icons';
import { projectLabel } from '../../lib/projectLabel';
import { Button, Spinner } from '../ui';
import { ListItem } from '../collection';
import { ProjectLink } from '../task/TaskRows';
import OverflowMenu from '../OverflowMenu';
import { relativeTime } from '../../lib/formatTime';
import { scheduleStatusBadge } from './ScheduleStatusBadge';
import { needsAttention, scheduleStatus } from '../../lib/scheduleStatus';
import { dateLocale, describeWhen, deviceZone, timeZoneLabel, usableZone, whenFromDate } from '../../lib/scheduleWhen';
import i18n, { useTranslation } from '../../../lib/i18n';

export function absoluteTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(dateLocale(), {
    weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  });
}

function cadenceLabel(cadence) {
  const key = {
    once:     'once',
    every_15_minutes: 'every15',
    every_30_minutes: 'every30',
    hourly:   'hourly',
    daily:    'daily',
    weekdays: 'weekdays',
    weekly:   'weekly',
    monthly:  'monthly',
  }[cadence];
  return key ? i18n.t(`scheduleRow.cadence.${key}`, { ns: 'projects' }) : cadence;
}

// The schedule in words, naming the zone only when it isn't the viewer's own.
export function scheduleSentence(task) {
  const when = task.nextRunAt && !Number.isNaN(new Date(task.nextRunAt).getTime())
    ? describeWhen(whenFromDate(task.nextRunAt, task.cadence, task.timezone, task.recurrence))
    : cadenceLabel(task.cadence);
  return usableZone(task.timezone) === deviceZone() ? when : `${when}, ${timeZoneLabel(task.timezone)}`;
}

export default function ScheduleRow({
  task, busy = false, projects = [], onOpenProject,
  onOpen, onRunNow, onReviewRun, onStopRun, onPause, onResume, onEdit, onDelete,
}) {
  const { t } = useTranslation('projects');
  // Resolve the project name from the stored id (server keys by UUID, ENG-1255).
  const projectMatch = task.projectId
    ? projects.find((p) => p.id === task.projectId) || null
    : null;
  // One variable, and it holds the label. TasksView keeps a second, slug-valued
  // local because its rows match a project by name; this item resolves by
  // `task.projectId` above, so it needs the slug for nothing (ENG-1676).
  const projectDisplay = projectLabel(projectMatch) || '';
  const status = scheduleStatusBadge(task);

  const { state, running, canResume, canRun, lastEnding } = scheduleStatus(task);
  // Why it needs attention, where the server says; else the schedule in words.
  const reason = needsAttention(task) && lastEnding ? task.lastRun?.error || task.lastError : null;
  const description = reason
    ? t('scheduleDetail.statusWithReason', { status: status.label, reason })
    : scheduleSentence(task);
  const conversationId = needsAttention(task) && lastEnding ? task.lastRun?.conversationId : null;
  const answer = (state === 'auto_paused' && canResume && { label: t('scheduleRow.resume'), onClick: () => onResume?.(task) })
    || (conversationId && onReviewRun && { label: t('scheduleRunAlert.reviewRun'), onClick: () => onReviewRun(conversationId) });
  const next = state === 'active' && !running ? relativeTime(task.nextRunAt) : null;

  return (
    <ListItem
      leading={Ico.clock(16)}
      // Active is the normal state, so it shows nothing.
      state={status.variant === 'success' ? undefined : { tone: status.variant, label: status.label }}
      title={task.title || t('scheduleCommon.untitled')}
      description={description}
      context={projectDisplay && <ProjectLink label={projectDisplay} onOpen={projectMatch && onOpenProject ? () => onOpenProject(projectMatch) : undefined} />}
      time={next && <span title={absoluteTime(task.nextRunAt) || undefined}>{next}</span>}
      onActivate={() => onOpen?.(task)}
      actions={(
          <>
            {/* While a run is going there is nothing to start: the same
                place stops it instead. */}
            {running ? (
              <Button variant="subtle" size="sm" onClick={() => onStopRun?.(task)} disabled={busy}>
                {busy ? <Spinner /> : Ico.stop(12)}
                {t('scheduleRow.stop')}
              </Button>
            ) : answer ? (
              <Button size="sm" onClick={answer.onClick} disabled={busy}>{answer.label}</Button>
            ) : canRun && (
              <Button variant="subtle" size="sm" onClick={() => onRunNow?.(task)} disabled={busy}>
                {busy ? <Spinner /> : Ico.play(12)}
                {t('scheduleRow.run')}
              </Button>
            )}
            <OverflowMenu
              items={taskMenuItems({ task, onEdit, onRunNow: answer ? onRunNow : null, onPause, onResume, onDelete })}
              disabled={busy}
              align="end"
              icon={Ico.moreVert(16)}
              size="sm"
            />
          </>
      )}
    />
  );
}

// Overflow-menu items for the row. Delete routes to the
// caller's confirm flow (a ConfirmModal), not an inline delete. A one-off
// with no time left offers neither Pause nor Resume.
export function taskMenuItems({ task, onEdit, onRunNow, onPause, onResume, onDelete }) {
  const t = (key) => i18n.t(key, { ns: 'projects' });
  const { canPause, canResume, canRun } = scheduleStatus(task);
  return [
    { id: 'edit', label: t('scheduleCommon.edit'), icon: Ico.edit ? Ico.edit(14) : null, onClick: () => onEdit?.(task) },
    onRunNow && canRun && { id: 'run', label: t('scheduleRunAlert.runNow'), icon: Ico.play(14), onClick: () => onRunNow(task) },
    canPause && { id: 'pause', label: t('scheduleRow.pause'), icon: Ico.pause ? Ico.pause(14) : null, onClick: () => onPause?.(task) },
    canResume && { id: 'resume', label: t('scheduleRow.resume'), icon: Ico.power ? Ico.power(14) : null, onClick: () => onResume?.(task) },
    { separator: true },
    { id: 'delete', label: t('scheduleCommon.delete'), icon: Ico.trash ? Ico.trash(14) : null, danger: true, onClick: () => onDelete?.(task) },
  ].filter(Boolean);
}
