// The one task row: Cowork's Tasks page, a project's task list, and Code
// Mode's task lists all render it, so a task looks the same everywhere. Rows
// differ only where the data does (a project, a status worth
// showing). Every run of one schedule collapses into a single group row that
// opens the schedule.

import { projectLabel } from '../../lib/projectLabel';
import Ico from '../Icons';
import { Tooltip } from '../ui';
import { OverflowMenu } from '../OverflowMenu';
import { localDate, relativeAge } from '../../lib/formatTime';
import { ItemActions, ListItem } from '../collection';
import i18n, { useTranslation } from '../../../lib/i18n';
import { scheduleRunResolver } from '../../lib/scheduleRuns';

const tc = (key, vars) => i18n.t(key, { ns: 'chat', ...vars });

export const ts = (raw) => {
  if (!raw) return 0;
  if (typeof raw === 'number') return raw;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : 0;
};

export const latestRun = (runs) => runs.reduce((max, r) =>
  ts(r.updatedAt || r.subtitle) > ts(max?.updatedAt || max?.subtitle) ? r : max,
runs[0]);

// Lone tasks pass through as { kind: 'task' }; runs of one schedule roll into
// a single { kind: 'group' } at the position of the first run. `schedules`
// lets a run the server did not label with its schedule still fold
// (lib/scheduleRuns).
export function groupScheduleRuns(tasks, schedules = []) {
  const resolve = scheduleRunResolver(schedules);
  const out = [];
  const groups = new Map();
  for (const t of tasks || []) {
    const sid = resolve(t);
    if (!sid) {
      out.push({ kind: 'task', task: t });
      continue;
    }
    let g = groups.get(sid);
    if (!g) {
      g = { kind: 'group', scheduledId: sid, runs: [] };
      groups.set(sid, g);
      out.push(g);
    }
    g.runs.push(t);
  }
  return out;
}

// A row's project: a link above the row's own click area when it can open,
// plain text otherwise. Task and schedule rows share it.
export function ProjectLink({ label, onOpen }) {
  const { t } = useTranslation('chat');
  if (!onOpen) return <span title={label}>{label}</span>;
  return (
    <ItemActions className="min-w-0">
      <Tooltip content={t('taskRows.openProject', { project: label })}>
        <button
          type="button"
          onClick={onOpen}
          className="m-0 min-w-0 cursor-pointer truncate border-0 bg-transparent p-0 text-left font-body text-sm text-ink-3 hover:text-accent hover:underline hover:underline-offset-2"
        >{label}</button>
      </Tooltip>
    </ItemActions>
  );
}

export function TaskRow({
  title, project, status, updatedAt, onOpen,
  menuItems, leading = Ico.chats(16), badges, actions, className,
  // Select mode (ENG-4937): `select` adds the row's checkbox; the caller
  // points `onOpen` at the toggle. The ⋯ menu steps aside meanwhile, since the
  // selection bar holds the actions.
  select, selected = false,
}) {
  const { t } = useTranslation('chat');
  const stamp = ts(updatedAt);
  const age = relativeAge(stamp || null);
  return (
    <ListItem
      leading={leading}
      state={status || undefined}
      title={title || t('taskRows.untitled')}
      badges={badges}
      onActivate={onOpen}
      select={select}
      selected={selected}
      className={className}
      context={project && <ProjectLink label={project.label} onOpen={project.onOpen} />}
      time={age ? <time dateTime={new Date(stamp).toISOString()} title={localDate(stamp)}>{age}</time> : '—'}
      actions={select ? undefined : actions ?? (menuItems?.length
        ? <OverflowMenu size="sm" label={title ? t('taskRows.actionsFor', { title }) : t('taskRows.actionsForUntitled')} items={menuItems} />
        : undefined)}
    />
  );
}

// Cowork task → row props. `projects` is omitted inside a project, where
// every row's project is the page's own.
export function chatTaskRow(task, { projects, onOpenProject } = {}) {
  return {
    title: task.title,
    project: projects && chatProject(task.projectName || task.project, projects, onOpenProject),
    status: task.status === 'active' ? { label: tc('taskRows.running'), tone: 'accent' } : null,
    // Older records stamp a display time into `subtitle`.
    updatedAt: task.updatedAt || task.subtitle || task.createdAt,
  };
}

function chatProject(name, projects, onOpenProject) {
  if (!name) return null;
  const match = projects.find((p) => p.name === name) || null;
  // An unresolved project falls back to its slug.
  const label = projectLabel(match) || name;
  return { label, onOpen: match && onOpenProject ? () => onOpenProject(match) : undefined };
}

export function chatTaskMenu(task, { onMoveToProject, onDelete }) {
  return [
    onMoveToProject && { id: 'move', icon: Ico.moveTo(14), label: tc('taskRows.moveToProject'), onClick: () => onMoveToProject(task) },
    onMoveToProject && onDelete && { divider: true },
    onDelete && { id: 'delete', icon: Ico.trash(14), label: tc('taskRows.delete'), danger: true, onClick: () => onDelete(task.id) },
  ].filter(Boolean);
}

export function ScheduleGroupRow({ schedule, runs = [], projects, onOpenSchedule, onOpenTask, onOpenProject }) {
  const { t } = useTranslation('chat');
  const latest = latestRun(runs);
  const running = runs.some((r) => r.status === 'active');
  // The schedule's whole history; only some of its runs are in the list.
  const runCount = schedule?.runCount ?? runs.length;
  return (
    <TaskRow
      leading={Ico.schedule(16)}
      title={schedule?.title || latest?.title || t('taskRows.scheduledTask')}
      badges={<span className="shrink-0 whitespace-nowrap font-body text-sm text-ink-4">{t('taskRows.runs', { count: runCount })}</span>}
      project={projects && chatProject(schedule?.project || latest?.projectName || latest?.project, projects, onOpenProject)}
      status={running ? { label: t('taskRows.running'), tone: 'accent' } : null}
      updatedAt={latest?.updatedAt || latest?.subtitle || schedule?.lastRunAt}
      // The row opens the schedule (where per-run history lives); the menu
      // jumps straight to the most recent run.
      onOpen={onOpenSchedule}
      menuItems={latest?.id ? [{ id: 'latest', icon: Ico.externalLink(14), label: t('taskRows.openLatestRun'), onClick: () => onOpenTask?.(latest.id) }] : undefined}
    />
  );
}
