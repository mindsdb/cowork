import { useCallback } from 'react';

import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { WorktreesFolderSetting } from '../work/WorktreesFolderSetting';
import { FieldSet } from '../../components/ui/Field';
import { countKindOverrides, listKindPicks } from '../workPicks/api';
import { usePickRows } from '../workPicks/pickSettings';
import { FactoryProjectMemoryFolderRow } from './FactoryProjectMemoryFolderRow';
import { FactoryProjectExtraFoldersRow, type PendingExtraFoldersSave } from './FactoryProjectExtraFoldersRow';
import { FactoryProjectLibraryFolderRow, type PendingLibraryFolder } from './FactoryProjectLibraryFolderRow';
import { FactoryProjectSharedContextRow, type SharedContextDraft } from './FactoryProjectSharedContextRow';

interface ProjectKindsProps {
  projectId: string;
  /* The project's name, which the Library folder row's Save dialog names. */
  projectName: string;
  onEdit: (projectId: string) => void;
  disabled?: boolean;
  /* Set while the Extra folders list is unsaved, for the dialog's Save. */
  pendingExtraFoldersRef?: PendingExtraFoldersSave;
  /* Set while the Library folder row holds a picked folder it hasn't saved,
     for the dialog's Save. */
  pendingLibraryFolderRef?: PendingLibraryFolder;
  /* Told whether the Library folder row shows an overlap refusal, which keeps
     the dialog's Save off (useLibraryFolderOverlap). */
  onLibraryFolderOverlap?: (refused: boolean) => void;
  /* The Shared context switch's unsaved position, which the dialog saves. */
  sharedContext: SharedContextDraft;
}

export function FactoryProjectKindsRow({
  projectId, projectName, onEdit, disabled, pendingExtraFoldersRef, pendingLibraryFolderRef, onLibraryFolderOverlap,
  sharedContext,
}: ProjectKindsProps) {
  const { t } = useTranslation('factory');
  const { t: settings } = useTranslation('settings');
  const read = useCallback((signal: AbortSignal) => listKindPicks(projectId, signal), [projectId]);
  const { rows, error, retry } = usePickRows(projectId, read);

  return <FieldSet legend={settings('nav.groups.Factory')}>
    <div className="divide-y divide-solid divide-line [&>*]:border-x-0 rounded-md border border-solid border-line px-3">
      <div className="flex items-center justify-between gap-3 py-3">
        <div>
          <strong className="block font-body text-sm leading-6 text-ink">{settings('nav.items.factoryKinds')}</strong>
          <p className="m-0 mt-1 text-xs text-ink-3" role="status">
            {rows ? t('projectSettings.kindsDiffer', { count: countKindOverrides(rows, projectId) })
              : error ? t('projectSettings.kindsFailed') : t('projectSettings.kindsLoading')}
          </p>
        </div>
        {error && !rows && <Button size="sm" variant="subtle" onClick={retry}>{t('startBox.retry')}</Button>}
        <Button size="sm" variant="subtle" disabled={disabled} onClick={() => onEdit(projectId)}>{t('projectSettings.editKinds')}</Button>
      </div>
      <FactoryProjectMemoryFolderRow projectId={projectId} disabled={disabled} />
      <WorktreesFolderSetting projectId={projectId} disabled={disabled} />
      <FactoryProjectExtraFoldersRow key={projectId} projectId={projectId} projectName={projectName} disabled={disabled} pendingSaveRef={pendingExtraFoldersRef} />
      <FactoryProjectLibraryFolderRow key={`${projectId}:library-folder`} projectId={projectId} projectName={projectName} disabled={disabled}
        pendingRef={pendingLibraryFolderRef} onOverlapRefused={onLibraryFolderOverlap} />
      <FactoryProjectSharedContextRow key={`${projectId}:shared-context`} projectId={projectId} disabled={disabled}
        draft={sharedContext} />
    </div>
  </FieldSet>;
}
