/*
 * The kind chip: a kind's icon and name on the plain chip, with no color and
 * no dot, for a work item's kind of work and for a Library page's group. A
 * screen reader hears "Kind: Feature" from visually hidden text, and the
 * icon and the name it shows are hidden from it.
 */
import type { LucideIcon } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import type { WorkKind } from '../../../../shared/factory-contract';
import type { LibraryGroup } from '../library/pages';
import { Chip, ChipIcon } from './Chip';
import { LIBRARY_KIND_ICONS, WORK_KIND_ICONS } from './kindIcons';
import './parts.css';

function KindChip({ icon, name }: { icon: LucideIcon; name: string }) {
  const { t } = useTranslation('factory');
  return (
    <Chip className="factory-kind-chip">
      <ChipIcon icon={icon} />
      <span aria-hidden="true">{name}</span>
      <span className="sr-only">{t('parts.kind.label', { name })}</span>
    </Chip>
  );
}

/* A work item's kind of work, named as the Inbox names it (workKinds). */
export function WorkKindChip({ kind }: { kind: WorkKind }) {
  const { t } = useTranslation('factoryInbox');
  return <KindChip icon={WORK_KIND_ICONS[kind]} name={t('workKinds.' + kind)} />;
}

/* A Library page's group, named as the Library names one page of it (kind). */
export function LibraryKindChip({ group }: { group: LibraryGroup }) {
  const { t } = useTranslation('factoryLibrary');
  return <KindChip icon={LIBRARY_KIND_ICONS[group]} name={t('kind.' + group)} />;
}
