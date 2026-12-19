import { Compass } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import { Chip, ChipIcon } from '../parts/Chip';
import type { WorkItem } from '../workItems';

/*
 * The mark on a to-do the project's coordinator added with work_item_create:
 * the sidecar stores `added_by: 'coordinator'` on its origin, and the window
 * only reads it. The Work items row carries a Coordinator chip beside its
 * kind and To-do chips, the side bar row the coordinator's compass, the side
 * bar's own Coordinator icon, before its "added …" time. Each says "Added by
 * Coordinator" on hover and to screen readers.
 */

export function addedByCoordinator(item: Pick<WorkItem, 'origin'>): boolean {
  return item.origin?.added_by === 'coordinator';
}

/* The Work items row's chip: the compass and "Coordinator". */
export function CoordinatorChip() {
  const { t } = useTranslation('factoryInbox');
  const coordinator = t('agents.coordinator');
  return <Chip lead={<ChipIcon icon={Compass} />} title={t('row.addedByCoordinator', { coordinator })}>{coordinator}</Chip>;
}

/* The side bar row's 12px compass, before its time. */
export function CoordinatorTimeMark() {
  const { t } = useTranslation('factoryInbox');
  const label = t('row.addedByCoordinator', { coordinator: t('agents.coordinator') });
  return <span role="img" aria-label={label} title={label} className="inline-flex shrink-0">
    <Icon of={Compass} size={12} />
  </span>;
}
