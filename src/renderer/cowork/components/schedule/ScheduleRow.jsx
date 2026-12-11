// `<ScheduleRow>` — one scheduled task as a collection-kit list row.
//
// Clicking the title (stretched over the row) opens the detail page. Run and
// the ⋮ menu stay visible at rest. The project link sits above the row's
// click area, so it opens the project without opening the schedule.

import Ico from '../Icons';
import { projectLabel } from '../../lib/projectLabel';
import ProjectPlaceIcon from '../cloud/ProjectPlaceIcon';
import { Button, Spinner, Tooltip } from '../ui';
import { ItemActions, ListItem, StatusDot } from '../collection';
import OverflowMenu from '../OverflowMenu';
import { relativeTime } from '../../lib/formatTime';
import { scheduleStatusBadge } from './ScheduleStatusBadge';
import { scheduleStatus } from '../../lib/scheduleStatus';
import { dateLocale, describeWhen, deviceZone, timeZoneLabel, usableZone, whenFromDate } from '../../lib/scheduleWhen';
import i18n, { useTranslation } from '../../../lib/i18n';
import CloudBadge from '../cloud/CloudBadge';

function absoluteTime(iso) {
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

export default function ScheduleRow({
  task, busy = false, projects = [], onOpenProject,
  // A task from the person's cloud (ENG-4938): labelled so; its actions go to
  // the cloud.
  cloud = false,
  onOpen, onRunNow, onStopRun, onPause, onResume, onEdit, onDelete,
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

  // A fixed cap so a long name truncates. The row's meta sizes to its content
  // (shrink-0 on desktop, min-width:auto on phones), and only a definite max
  // width limits that; a percentage would not. 11rem fits a 320px phone row.
  const project = projectDisplay && (
    <span className="flex min-w-0 max-w-[11rem] items-center gap-1.5 sm:max-w-[16rem]">
      <ProjectPlaceIcon cloud={cloud} size={12} className="inline-flex shrink-0" />
      {projectMatch && typeof onOpenProject === 'function' ? (
        <ItemActions className="min-w-0 shrink">
          <Tooltip content={t('scheduleRow.openProject', { project: projectDisplay })}>
            <button
              type="button"
              onClick={() => onOpenProject(projectMatch)}
              className="m-0 min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left font-body text-xs text-ink-3 hover:text-accent hover:underline hover:underline-offset-2"
            >{projectDisplay}</button>
          </Tooltip>
        </ItemActions>
      ) : (
        <span title={projectDisplay} className="min-w-0 truncate text-ink-3">{projectDisplay}</span>
      )}
    </span>
  );

  // The schedule in words, then when it next runs: the row's second line.
  const when = task.nextRunAt && !Number.isNaN(new Date(task.nextRunAt).getTime())
    ? describeWhen(whenFromDate(task.nextRunAt, task.cadence, task.timezone, task.recurrence))
    : cadenceLabel(task.cadence);
  // Name the zone only when it isn't the one the viewer is in.
  const sentence = usableZone(task.timezone) === deviceZone() ? when : `${when}, ${timeZoneLabel(task.timezone)}`;
  const next = task.state === 'active' && !task.running ? relativeTime(task.nextRunAt) : null;
  const description = next ? t('scheduleRow.descriptionWithNext', { sentence, next }) : sentence;
  // Badge variants (accent, muted, warning, danger, success) are StatusDot tones.
  const statusDot = <StatusDot tone={status.variant}>{status.label}</StatusDot>;

  return (
    <ListItem
      leading={Ico.clock(16)}
      title={task.title || t('scheduleCommon.untitled')}
      description={<span title={absoluteTime(task.nextRunAt) || undefined}>{description}</span>}
      onActivate={() => onOpen?.(task)}
      actions={(
          <>
            {/* While a run is going there is nothing to start: the same
                place stops it instead. */}
            {task.running ? (
              <Button variant="subtle" size="sm" onClick={() => onStopRun?.(task)} disabled={busy}>
                {busy ? <Spinner /> : Ico.stop(12)}
                {t('scheduleRow.stop')}
              </Button>
            ) : scheduleStatus(task).canRun && (
              <Button variant="subtle" size="sm" onClick={() => onRunNow?.(task)} disabled={busy}>
                {busy ? <Spinner /> : Ico.play(12)}
                {t('scheduleRow.run')}
              </Button>
            )}
            <OverflowMenu
              items={taskMenuItems({ task, onEdit, onPause, onResume, onDelete })}
              disabled={busy}
              align="end"
              icon={Ico.moreVert(16)}
              size="sm"
            />
          </>
      )}
      meta={(
        <>
          {cloud && <CloudBadge />}
          {project}
          {statusDot}
        </>
      )}
    />
  );
}

// Overflow-menu items for the row. Delete routes to the
// caller's confirm flow (a ConfirmModal), not an inline delete. A one-off
// with no time left offers neither Pause nor Resume.
export function taskMenuItems({ task, onEdit, onPause, onResume, onDelete }) {
  const t = (key) => i18n.t(key, { ns: 'projects' });
  const { canPause, canResume } = scheduleStatus(task);
  return [
    { id: 'edit', label: t('scheduleCommon.edit'), icon: Ico.edit ? Ico.edit(14) : null, onClick: () => onEdit?.(task) },
    canPause && { id: 'pause', label: t('scheduleRow.pause'), icon: Ico.pause ? Ico.pause(14) : null, onClick: () => onPause?.(task) },
    canResume && { id: 'resume', label: t('scheduleRow.resume'), icon: Ico.power ? Ico.power(14) : null, onClick: () => onResume?.(task) },
    { separator: true },
    { id: 'delete', label: t('scheduleCommon.delete'), icon: Ico.trash ? Ico.trash(14) : null, danger: true, onClick: () => onDelete?.(task) },
  ].filter(Boolean);
}
