import { useCallback } from 'react';

import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { FieldSet } from '../../components/ui/Field';
import { countKindOverrides, listKindPicks } from '../workPicks/api';
import { usePickRows } from '../workPicks/pickSettings';
import { FactoryProjectExtraFoldersRow, type PendingExtraFoldersSave } from './FactoryProjectExtraFoldersRow';

interface ProjectKindsProps {
  projectId: string;
  onEdit: (projectId: string) => void;
  disabled?: boolean;
  /* Set while the Extra folders list is unsaved, for the dialog's Save. */
  pendingExtraFoldersRef?: PendingExtraFoldersSave;
}

export function FactoryProjectKindsRow({ projectId, onEdit, disabled, pendingExtraFoldersRef }: ProjectKindsProps) {
  const { t } = useTranslation('factory');
  const { t: settings } = useTranslation('settings');
  const read = useCallback((signal: AbortSignal) => listKindPicks(projectId, signal), [projectId]);
  const { rows, error, retry } = usePickRows(projectId, read);

  return <FieldSet legend={settings('nav.groups.Factory')}>
    <div className="divide-y divide-line rounded-md border border-solid border-line px-3">
      <div className="flex items-center justify-between gap-3 py-3">
        <div>
          <strong className="font-body text-sm text-ink">{settings('nav.items.factoryKinds')}</strong>
          <p className="m-0 mt-1 text-xs text-ink-3" role="status">
            {rows ? t('projectSettings.kindsDiffer', { count: countKindOverrides(rows, projectId) })
              : error ? t('projectSettings.kindsFailed') : t('projectSettings.kindsLoading')}
          </p>
        </div>
        {error && !rows && <Button size="sm" variant="subtle" onClick={retry}>{t('startBox.retry')}</Button>}
        <Button size="sm" variant="subtle" disabled={disabled} onClick={() => onEdit(projectId)}>{t('projectSettings.editKinds')}</Button>
      </div>
      <div className="flex items-center justify-between gap-3 py-3">
        <div>
          <strong className="font-body text-sm text-ink">{t('projectSettings.worktrees')}</strong>
          <p className="m-0 mt-1 text-xs text-ink-3">{t('projectSettings.worktreesDetail')}</p>
        </div>
        <span className="shrink-0 text-xs text-ink-3">{t('projectSettings.worktreesAlwaysOn')}</span>
      </div>
      <FactoryProjectExtraFoldersRow key={projectId} projectId={projectId} disabled={disabled} pendingSaveRef={pendingExtraFoldersRef} />
    </div>
  </FieldSet>;
}
