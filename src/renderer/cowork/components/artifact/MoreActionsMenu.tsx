// The ⋯ menu at the end of a preview's header, shared by the artifact viewer
// and the doc pane: the surface's own `items`, then Delete. Everyone sees
// Delete; for someone who may not manage the artifact it is disabled and says why.
import type { MenuItem } from '../ui/Menu';
import Ico from '../Icons';
import { Button, Menu } from '../ui';
import { IconButton } from './ArtifactViewerIconButton';
import { useTranslation } from '../../../lib/i18n';

type MoreActionsMenuProps = {
  items?: readonly MenuItem[];
  canManage: boolean;
  deleteDisabled?: boolean;
  onDelete: () => void;
  triggerClassName?: string;
};

/** `triggerClassName` applies the caller's layout to the shared icon button. */
export function MoreActionsMenu({ items = [], canManage, deleteDisabled, onDelete, triggerClassName }: MoreActionsMenuProps) {
  const { t } = useTranslation('artifacts');
  const deleteLabel = t('common.delete');
  const all = [
    ...items,
    ...(items.length ? [{ divider: true }] : []),
    {
      key: 'delete',
      label: deleteLabel,
      icon: Ico.trash(14),
      danger: true,
      disabled: !canManage || deleteDisabled,
      // The hint is visual; a screen reader hears the name, then the title as its description.
      ...(canManage ? {} : {
        hint: t('header.deleteOwnerOnlyHint'),
        title: t('artifactsView.ownerOnlyDelete'),
        aria: { 'aria-label': deleteLabel },
      }),
      onClick: onDelete,
    },
  ];
  const label = t('header.moreActions');
  const icon = Ico.moreVert(16);
  return (
    <Menu
      ariaLabel={t('header.artifactActions')}
      align="end"
      width={190}
      trigger={triggerClassName
        ? <Button variant="subtle" size="sm" icon className={triggerClassName} aria-label={label}>{icon}</Button>
        : <IconButton aria-label={label}>{icon}</IconButton>}
      items={all}
    />
  );
}
