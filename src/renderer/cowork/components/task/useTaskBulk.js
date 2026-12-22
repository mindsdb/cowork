// Select mode for a task list (ENG-4937): the Tasks page and a project's
// task list share it. Lone task rows are selectable; a schedule's group row
// isn't (selectableTaskId). The actions reuse the row menu's own handlers,
// handed a list instead of one task: `onDeleteTask(ids)` asks once for all of
// them, `onMoveTaskToProject(tasks)` opens one Move to project dialog.

import { useMemo } from 'react';
import Ico from '../Icons';
import { useSelection } from '../collection';
import { useTranslation } from '../../../lib/i18n';
import { selectableTaskId } from './taskListOrder';

export function useTaskBulk(rows, { onDeleteTask, onMoveTaskToProject } = {}) {
  const { t } = useTranslation('chat');
  const ids = useMemo(() => rows.map(selectableTaskId).filter(Boolean), [rows]);
  const tasksById = useMemo(() => {
    const out = new Map();
    for (const row of rows) {
      const id = selectableTaskId(row);
      if (id) out.set(id, row.task);
    }
    return out;
  }, [rows]);
  const selection = useSelection(ids);

  const actions = [
    onMoveTaskToProject && {
      id: 'move',
      icon: Ico.moveTo(14),
      label: t('taskRows.moveToProject'),
      onClick: (selected) => onMoveTaskToProject(selected.map((id) => tasksById.get(id)).filter(Boolean)),
    },
    onDeleteTask && {
      id: 'delete',
      icon: Ico.trash(14),
      label: t('taskRows.delete'),
      tone: 'danger',
      onClick: (selected) => onDeleteTask(selected),
    },
  ].filter(Boolean);

  // Props a TaskRow takes in select mode; none outside it, or for a row that
  // can't be selected.
  const rowProps = (row, title) => {
    const id = selectableTaskId(row);
    if (!selection.active || !id) return {};
    const checked = selection.isSelected(id);
    return {
      select: {
        checked,
        onChange: () => selection.toggle(id),
        label: t('taskRows.select', { title: title || t('taskRows.untitled') }),
      },
      selected: checked,
      onOpen: () => selection.toggle(id),
    };
  };

  return { selection, actions, rowProps, enabled: actions.length > 0 && ids.length > 0 };
}
