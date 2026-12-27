// Task action menu — used in two places:
//   1. Sidebar task rows, which put `taskMenuItems` in their own menu
//   2. Chat header (with extra Schedule + Turn into skill items)
//
// This is a thin wrapper over the shared <Menu> primitive (ui/Menu.tsx,
// Base UI). It keeps the controlled `open` + `anchorRect` API the call
// sites already use, and just translates this menu's props into the
// primitive's item array — including the "Move to project" fly-out,
// which used to be ~150 lines of hand-rolled hover-corridor + flip math
// and is now a declarative `submenu`. Base UI owns positioning, Escape,
// click-outside, keyboard navigation, and submenu hover-intent.

import type { TFunction } from 'i18next';
import type { MenuItems, MenuProps } from './ui/Menu';
import { Menu } from './ui';
import Ico from './Icons';
import { useTranslation } from '../../lib/i18n';

type TaskMenuActions = {
  task?: { pinned?: boolean } | null;
  navigationItems?: MenuItems;
  onPin?: () => void;
  onUnpin?: () => void;
  onRename?: () => void;
  onDelete: () => void;
  onMoveToProject?: () => void;
  // Header-only extras:
  onSchedule?: () => void;
  onTurnIntoSkill?: () => void;
  showHeaderActions?: boolean;
  hideMoveToProject?: boolean;
  hideRename?: boolean;
};

type TaskMenuProps = TaskMenuActions & {
  open: boolean;
  anchorRect: MenuProps['anchor'];   // {top, left, bottom, right} from trigger.getBoundingClientRect()
  align?: 'left' | 'right';
  onClose: () => void;
};

export function taskMenuItems(t: TFunction<'shell'>, {
  task,
  navigationItems = [],
  onPin,
  onUnpin,
  onRename,
  onDelete,
  onMoveToProject,
  onSchedule,
  onTurnIntoSkill,
  showHeaderActions = false,
  hideMoveToProject = true,
  hideRename = true,
}: TaskMenuActions): MenuItems {
  const hasPinItem = !!(onPin || onUnpin);

  // Declarative item list — each row is conditional, and Menu drops
  // falsy entries. Dividers are sectioned the same way
  // so they only render when the section they separate is present.
  return [
    ...navigationItems,
    navigationItems.length > 0 && { divider: true },
    // Header-only extras (chat header), then a divider off the rest.
    showHeaderActions && { id: 'schedule', icon: Ico.schedule(14), label: t('taskMenu.schedule'), hint: 'WIP', onClick: onSchedule },
    showHeaderActions && { id: 'skill', icon: Ico.brain(14), label: t('taskMenu.turnIntoSkill'), onClick: onTurnIntoSkill },
    showHeaderActions && { divider: true },

    // Move to project — opens a picker modal (search existing projects,
    // type a new name to create one, and choose whether to bring the
    // task's files + artifacts along).
    !hideMoveToProject && {
      id: 'move',
      icon: Ico.moveTo(14),
      label: t('taskMenu.moveToProject'),
      onClick: () => onMoveToProject?.(),
    },
    !hideMoveToProject && { divider: true },

    hasPinItem && {
      id: 'pin',
      icon: Ico.pin(14),
      label: task?.pinned ? t('taskMenu.unpin') : t('taskMenu.pin'),
      onClick: () => (task?.pinned ? onUnpin : onPin)?.(),
    },
    !hideRename && { id: 'rename', icon: Ico.edit(14), label: t('taskMenu.rename'), onClick: onRename },

    // Divider off Delete only when something precedes it.
    (!hideMoveToProject || !hideRename || hasPinItem) && { divider: true },

    { id: 'delete', icon: Ico.trash(14), label: t('common.delete'), danger: true, onClick: onDelete },
  ];
}

export function TaskMenu({ open, anchorRect, align = 'right', onClose, ...actions }: TaskMenuProps) {
  const { t } = useTranslation('shell');
  return (
    <Menu
      open={open}
      anchor={anchorRect}
      onClose={onClose}
      align={align === 'left' ? 'start' : 'end'}
      width={220}
      zIndex={60}
      ariaLabel={t('taskMenu.ariaLabel')}
      items={taskMenuItems(t, actions)}
    />
  );
}
