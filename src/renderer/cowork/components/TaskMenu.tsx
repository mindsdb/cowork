// Task action menu — used in two places:
//   1. Sidebar RecentItem / pinned items (kebab click)
//   2. Chat header (with extra Schedule + Turn into skill items)
//
// This is a thin wrapper over the shared <Menu> primitive (ui/Menu.tsx,
// Base UI). It keeps the controlled `open` + `anchorRect` API the call
// sites already use, and just translates this menu's props into the
// primitive's item array — including the "Move to project" fly-out,
// which used to be ~150 lines of hand-rolled hover-corridor + flip math
// and is now a declarative `submenu`. Base UI owns positioning, Escape,
// click-outside, keyboard navigation, and submenu hover-intent.

import type { MenuProps } from './ui/Menu';
import { Menu } from './ui';
import Ico from './Icons';
import { useTranslation } from '../../lib/i18n';

type TaskMenuProps = {
  task?: { pinned?: boolean } | null;
  open: boolean;
  anchorRect: MenuProps['anchor'];
  navigationItems?: MenuProps['items'];
  align?: 'left' | 'right';
  onClose: () => void;
  onPin?: () => void;
  onUnpin?: () => void;
  onRename?: () => void;
  onDelete: () => void;
  onMoveToProject?: () => void;
  onSchedule?: () => void;
  onTurnIntoSkill?: () => void;
  showHeaderActions?: boolean;
  hideMoveToProject?: boolean;
  hideRename?: boolean;
};

export function TaskMenu({
  task,
  open,
  anchorRect,                 // {top, left, bottom, right} from trigger.getBoundingClientRect()
  navigationItems = [],
  align = 'right',
  onClose,
  onPin,
  onUnpin,
  onRename,
  onDelete,
  onMoveToProject,
  // Header-only extras:
  onSchedule,
  onTurnIntoSkill,
  showHeaderActions = false,
  hideMoveToProject = true,
  hideRename = true,
}: TaskMenuProps) {
  const { t } = useTranslation('shell');
  const hasPinItem = !!(onPin || onUnpin);

  // Declarative item list — each row is conditional, falsy entries are
  // dropped by `.filter(Boolean)`. Dividers are sectioned the same way
  // so they only render when the section they separate is present.
  const items = [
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
  ].filter(Boolean);

  return (
    <Menu
      open={open}
      anchor={anchorRect}
      onClose={onClose}
      align={align === 'left' ? 'start' : 'end'}
      width={220}
      zIndex={60}
      ariaLabel={t('taskMenu.ariaLabel')}
      items={items}
    />
  );
}
