// All-tasks page. Reached from the All tasks row under the sidebar's
// Recent tasks, and the folded sidebar's matching button. Lists every task,
// with filtering and sorting.
//
// Rows only, the shared TaskRow (components/task). Every run of one schedule
// collapses into a single group row that opens the schedule.

import { useMemo, useRef, useState } from 'react';
import { projectLabel } from '../lib/projectLabel';
import Ico from '../components/Icons';
import { TaskRow, ScheduleGroupRow, chatTaskMenu, chatTaskRow, groupScheduleRuns, latestRun, orderTaskRows, ts } from '../components/task';
import { useTaskBulk } from '../components/task/useTaskBulk';
import {
  PageHeader,
  FilterRow,
  SearchInput,
  SortPill,
  FilterMenu,
  FilterChips,
  useCollectionShortcut,
  CollectionState,
  ListGroup,
  SelectionBar,
  SelectToggle,
} from '../components/collection';
import { useTranslation } from '../../lib/i18n';

// `label` is a message key; translated at render.
const SORT_OPTIONS = [
  { id: 'recent',  label: 'tasks.sort.recent' },
  { id: 'name',    label: 'tasks.sort.name' },
  { id: 'project', label: 'tasks.sort.project' },
];

export default function TasksView({
  tasks = [],
  projects = [],
  // Every run of a schedule collapses into one row ("<title> · N runs").
  // A run is known by its `scheduledId`, or through this list when the
  // server left that off (lib/scheduleRuns). Click → open the schedule.
  schedules = [],
  mobile = false,
  onOpenTask,
  onOpenProject,
  onOpenSchedule,
  onDeleteTask,
  onMoveTaskToProject,
}) {
  const { t } = useTranslation('shell');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent');
  const [projectFilter, setProjectFilter] = useState('all');
  const searchRef = useRef(null);
  useCollectionShortcut(searchRef);

  // First pass: collapse all runs of a single schedule into one
  // synthetic group row. Without this the page reads as a wall of
  // duplicate "Daily digest" entries — one per execution — which
  // makes scanning impossible. The group row's title comes from
  // the schedule itself; meta carries the most recent run's
  // timestamp + a "N runs" tag. Click the group row → routes to
  // the schedule's detail page (where the per-run history already
  // lives) instead of opening one specific run.
  const schedulesById = useMemo(() => {
    const out = new Map();
    for (const s of schedules || []) {
      if (s && s.id) out.set(s.id, s);
    }
    return out;
  }, [schedules]);

  const grouped = useMemo(
    () => groupScheduleRuns(tasks, schedules),
    [tasks, schedules],
  );

  // Compute a row-shape representative for filtering / sorting that
  // works for both lone tasks AND collapsed schedule groups.
  // Group rows expose:
  //   title:     the schedule's own title (falls back to the latest
  //              run's title if the schedule isn't in the registry)
  //   project:   the schedule's project (or the runs' shared project)
  //   updatedAt: max(updatedAt across all runs)
  // Orphan-schedule fallback: any task or schedule run that traces
  // back to a schedule without an explicit project resolves to the
  // `general` project — matches the server's _run_schedule fallback so
  // the UI doesn't dangle scheduled tasks under a missing project.
  const ORPHAN_SCHEDULE_PROJECT = 'general';
  const rowMeta = (row) => {
    if (row.kind === 'task') {
      const explicit = row.task.projectName || row.task.project || '';
      const isScheduled = !!row.task.scheduledId;
      return {
        title:    row.task.title || '',
        project:  explicit || (isScheduled ? ORPHAN_SCHEDULE_PROJECT : ''),
        updatedAt: row.task.updatedAt || row.task.subtitle,
      };
    }
    const sched = schedulesById.get(row.scheduledId);
    const latest = latestRun(row.runs);
    return {
      title: sched?.title || latest?.title || 'Scheduled task',
      project: sched?.project || latest?.projectName || latest?.project || ORPHAN_SCHEDULE_PROJECT,
      updatedAt: latest?.updatedAt || latest?.subtitle || sched?.lastRunAt,
    };
  };

  const visible = useMemo(() => orderTaskRows(grouped, {
    query: search,
    sort,
    metaOf: rowMeta,
    keep: (_row, meta) => projectFilter === 'all' || meta.project === projectFilter,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [grouped, search, sort, projectFilter, schedulesById]);
  const bulk = useTaskBulk(visible, { onDeleteTask, onMoveTaskToProject });

  // Project filter dropdown options. "All projects" + every project
  // present in the projects list, sorted by name. We only show
  // projects that actually have at least one task to keep the
  // filter compact — tracked via a Set built from the live tasks.
  const projectsWithTasks = useMemo(() => {
    const set = new Set();
    for (const t of tasks) {
      const n = t.projectName || t.project;
      if (n) set.add(n);
    }
    return set;
  }, [tasks]);
  const projectFilterOptions = useMemo(() => {
    const opts = [{ value: 'all', label: t('tasks.allProjects') }];
    const seen = new Set();
    for (const p of projects) {
      if (!projectsWithTasks.has(p.name) || seen.has(p.name)) continue;
      seen.add(p.name);
      opts.push({ value: p.name, label: projectLabel(p) });
    }
    // Catch any task whose project isn't in the registered project
    // list (e.g. project was deleted but tasks linger).
    for (const n of projectsWithTasks) {
      if (seen.has(n)) continue;
      seen.add(n);
      opts.push({ value: n, label: n });
    }
    return opts;
  }, [projects, projectsWithTasks, t]);

  // Group the already sorted rows, keeping scheduled runs and bulk selection intact.
  const groups = [];
  if (mobile && sort === 'recent' && !search.trim() && projectFilter === 'all') {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const week = new Date(today);
    week.setDate(week.getDate() - 7);
    for (const row of visible) {
      const time = ts(rowMeta(row).updatedAt);
      const key = time >= +today ? 'today' : time >= +week ? 'week' : 'older';
      if (groups.at(-1)?.key !== key) groups.push({ key, rows: [] });
      groups.at(-1).rows.push(row);
    }
  } else {
    groups.push({ key: '', rows: visible });
  }

  const filters = [{
    id: 'project', label: t('tasks.sort.project'), value: projectFilter, allValue: 'all',
    options: projectFilterOptions, onChange: setProjectFilter,
  }];

  return (
    <div className="scroll-clean flex-1 overflow-y-auto flex flex-col">
      {!mobile && <PageHeader title={t('mobile.tasks')} subtitle={t('tasks.subtitle')} />}


      {tasks.length > 0 && (
        <FilterRow mobile={mobile}
          search={
            <SearchInput
              value={search}
              onChange={setSearch}
              inputRef={searchRef}
              placeholder={t(mobile ? 'mobile.searchChats' : 'tasks.searchPlaceholder')}
            />
          }
          filter={<FilterMenu filters={filters} />}
          chips={<FilterChips filters={filters} onClear={() => setProjectFilter('all')} />}
          right={bulk.enabled ? <SelectToggle selection={bulk.selection} /> : undefined}
          sort={<SortPill value={sort} onChange={setSort} options={SORT_OPTIONS.map((o) => ({ ...o, label: t(o.label) }))} />}
          counts={
            <>
              {(search || '').trim().length > 0 || projectFilter !== 'all'
                ? t('tasks.countFiltered', { shown: visible.length, total: tasks.length })
                : t('mobile.taskCount', { count: tasks.length })}
            </>
          }
        />
      )}

      {bulk.selection.active && (
        <SelectionBar selection={bulk.selection} actions={bulk.actions} className="mx-8 max-sm:mx-3.5 mb-3" />
      )}

      <CollectionState
        total={tasks.length}
        shown={visible.length}
        query={search}
        onClear={() => { setSearch(''); setProjectFilter('all'); }}
        // Search and the project filter both narrow the list, so the copy
        // and the action cover both.
        noMatchTitle={t('tasks.noMatch')}
        clearLabel={t('tasks.clearFilters')}
        empty={{
          icon: Ico.chats(20),
          title: t('sidebar.noTasks'),
          description: t('tasks.emptyDescription'),
          className: 'mx-8 max-sm:mx-3.5 mb-8',
        }}
      >
        {groups.map(({ key, rows }) => (
          <ListGroup key={key} className="mx-8 max-sm:mx-3.5 mb-8 max-sm:mb-4"
            title={key ? <h2>{t('mobile.' + key)}</h2> : undefined}>
            {rows.map((row) => {
              if (row.kind === 'task') {
                return (
                  <TaskRow
                    key={row.task.id}
                    {...chatTaskRow(row.task, { projects, onOpenProject })}
                    onOpen={() => onOpenTask?.(row.task.id)}
                    menuItems={chatTaskMenu(row.task, { onMoveToProject: onMoveTaskToProject, onDelete: onDeleteTask })}
                    {...bulk.rowProps(row, row.task.title)}
                  />
                );
              }
              return (
                <ScheduleGroupRow
                  key={`sched:${row.scheduledId}`}
                  schedule={schedulesById.get(row.scheduledId)}
                  runs={row.runs}
                  projects={projects}
                  onOpenSchedule={() => onOpenSchedule?.(row.scheduledId)}
                  onOpenTask={onOpenTask}
                  onOpenProject={onOpenProject}
                />
              );
            })}
          </ListGroup>
        ))}
      </CollectionState>
    </div>
  );
}
