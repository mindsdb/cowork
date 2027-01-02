// A project's tasks: the shared task rows, minus the project in the meta.
// Search, sort and select mode work as on the Tasks page (ENG-4937), without
// the project sort and filter: every row here is in this project.

import { useMemo, useState } from 'react';
import { CollectionState, FilterRow, ListGroup, SearchInput, SelectionBar, SelectToggle, SortPill } from '../collection';
import { TaskRow, ScheduleGroupRow, chatTaskMenu, chatTaskRow, groupScheduleRuns, latestRun } from './TaskRows';
import { orderTaskRows } from './taskListOrder';
import { useTaskBulk } from './useTaskBulk';
import { useTranslation } from '../../../lib/i18n';

// `label` is a message key in the shell namespace, shared with the Tasks page.
const SORT_OPTIONS = [
  { id: 'recent', label: 'tasks.sort.recent' },
  { id: 'name', label: 'tasks.sort.name' },
];

export function TaskList({
  mobile = false,
  tasks = [],
  schedules = [],
  onSelectTask,
  onOpenSchedule,
  onDeleteTask,
  onMoveTaskToProject,
}) {
  const { t } = useTranslation('chat');
  const { t: ts } = useTranslation('shell');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent');
  const rows = useMemo(
    () => groupScheduleRuns(tasks, schedules),
    [tasks, schedules],
  );
  const schedulesById = useMemo(
    () => new Map((schedules || []).map((s) => [s?.id, s])),
    [schedules],
  );
  const visible = useMemo(() => orderTaskRows(rows, {
    query: search,
    sort,
    metaOf: (row) => {
      if (row.kind === 'task') {
        return { title: row.task.title || '', updatedAt: row.task.updatedAt || row.task.subtitle || row.task.createdAt };
      }
      const latest = latestRun(row.runs);
      return {
        title: schedulesById.get(row.scheduledId)?.title || latest?.title || '',
        updatedAt: latest?.updatedAt || latest?.subtitle,
      };
    },
  }), [rows, search, sort, schedulesById]);
  const bulk = useTaskBulk(visible, { onDeleteTask, onMoveTaskToProject });
  const filtered = search.trim().length > 0;

  return (
    <div>
      {bulk.selection.active ? (
        // Selecting, the bar takes the toolbar's row.
        <SelectionBar selection={bulk.selection} actions={bulk.actions} className="mb-3" />
      ) : mobile ? rows.length > 0 && (
        <FilterRow mobile
          search={<SearchInput value={search} onChange={setSearch} placeholder={ts('mobile.searchChats')} shortcut={null} />}
          sort={<SortPill value={sort} onChange={setSort} options={SORT_OPTIONS.map((o) => ({ ...o, label: ts(o.label) }))} />}
          right={bulk.enabled && <SelectToggle selection={bulk.selection} />}
        />
      ) : (
      <div className="flex flex-wrap items-center gap-2.5 mb-3">
        <span className="flex items-baseline gap-2">
          <span className="s-h3">{t('taskList.title')}</span>
          <span className="font-body text-sm text-ink-4">
            {filtered ? ts('tasks.countFiltered', { shown: visible.length, total: rows.length }) : rows.length}
          </span>
        </span>
        <span className="flex-1" />
        {rows.length > 0 && (
          <>
            <SearchInput
              value={search}
              onChange={setSearch}
              placeholder={ts('tasks.searchPlaceholder')}
              // The project page's composer owns ⌘K's neighbourhood; no hint.
              shortcut={null}
            />
            <SortPill value={sort} onChange={setSort} options={SORT_OPTIONS.map((o) => ({ ...o, label: ts(o.label) }))} />
            {bulk.enabled && <SelectToggle selection={bulk.selection} />}
          </>
        )}
      </div>
      )}
      <CollectionState
        total={rows.length}
        shown={visible.length}
        query={search}
        onClear={() => setSearch('')}
        empty={{ title: t('taskList.emptyTitle'), description: t('taskList.emptyDescription') }}
      >
        <ListGroup>
          {visible.map((row) => {
            if (row.kind === 'task') {
              return (
                <TaskRow
                  key={row.task.id}
                  {...chatTaskRow(row.task)}
                  onOpen={() => onSelectTask?.(row.task.id)}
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
                onOpenSchedule={() => onOpenSchedule?.(row.scheduledId)}
                onOpenTask={onSelectTask}
              />
            );
          })}
        </ListGroup>
      </CollectionState>
    </div>
  );
}
