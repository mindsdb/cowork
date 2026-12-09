// The ⋯ menu at the end of a preview's header, shared by the artifact viewer
// and the doc pane: the surface's own `items`, then Delete for someone who may
// manage the artifact. With nothing to offer it draws no button.
import Ico from '../Icons';
import { Menu } from '../ui';
import { IconButton } from './ArtifactViewerIconButton';
import { useTranslation } from '../../../lib/i18n';

export function moreActionsItems({ items = [], canManage, deleteDisabled = false, onDelete, deleteLabel }) {
  if (!canManage || !onDelete) return items;
  return [
    ...items,
    ...(items.length ? [{ divider: true }] : []),
    { key: 'delete', label: deleteLabel, icon: Ico.trash(14), danger: true, disabled: deleteDisabled, onClick: onDelete },
  ];
}

/** `triggerClassName` draws the trigger as a plain button of the caller's own style. */
export function MoreActionsMenu({ items, canManage, deleteDisabled, onDelete, triggerClassName }) {
  const { t } = useTranslation('artifacts');
  const all = moreActionsItems({ items, canManage, deleteDisabled, onDelete, deleteLabel: t('common.delete') });
  if (!all.length) return null;
  const label = t('header.moreActions');
  const icon = Ico.moreVert(16);
  return (
    <Menu
      ariaLabel={t('header.artifactActions')}
      align="end"
      width={190}
      trigger={triggerClassName
        ? <button type="button" className={triggerClassName} aria-label={label}>{icon}</button>
        : <IconButton aria-label={label}>{icon}</IconButton>}
      items={all}
    />
  );
}
