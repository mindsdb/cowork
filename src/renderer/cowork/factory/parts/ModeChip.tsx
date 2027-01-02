/*
 * The Mode chip: a hand and "Manual", or a fast-forward mark and "Auto", on
 * the plain chip, in the words of the work item page's switch. Its hover and
 * a screen reader say "Mode: Manual", so a list too narrow for the word can
 * hide it (WorkItemsList.css) and keep the icon.
 */
import { FastForward, Hand, type LucideIcon } from 'lucide-react';
import type { WorkItemMode } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { Chip, ChipIcon } from './Chip';

const MODE_ICONS: Readonly<Record<WorkItemMode, LucideIcon>> = { manual: Hand, auto: FastForward };

export function WorkModeChip({ mode }: { mode: WorkItemMode }) {
  const { t } = useTranslation('factoryInbox');
  const name = t('modes.' + mode);
  const label = t('parts.mode.label', { ns: 'factory', name });
  return (
    <Chip className="factory-mode-chip" title={label} lead={<ChipIcon icon={MODE_ICONS[mode]} />}>
      <span className="factory-mode-chip__name" aria-hidden="true">{name}</span>
      <span className="sr-only">{label}</span>
    </Chip>
  );
}
