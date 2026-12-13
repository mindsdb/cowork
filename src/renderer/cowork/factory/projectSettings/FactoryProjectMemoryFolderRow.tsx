import { useContext } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { SkillScopeContext } from '../../code/useSkillLibrary';
import { FOLDER_SLOT, FolderSettingRow } from '../FolderSettingRow';
import { useMemoryFolder } from '../standards/useMemoryFolder';

interface ProjectMemoryFolderProps {
  projectId: string;
  disabled?: boolean;
}

/* Project settings' Claude Code memory folder: the folder this project's
   Claude Code agents keep their auto memory in. It is the project's own when
   it names one, else the default from Settings › Standards and learning, else
   each repository's own, Claude Code's default. The row starts afresh for
   each account and project, as the Worktrees row beside it does. */
export function FactoryProjectMemoryFolderRow(props: ProjectMemoryFolderProps) {
  const account = useContext(SkillScopeContext);
  return <ProjectMemoryFolder key={JSON.stringify([account, props.projectId])} {...props} />;
}

function ProjectMemoryFolder({ projectId, disabled }: ProjectMemoryFolderProps) {
  const { t } = useTranslation('factory');
  const folder = useMemoryFolder(projectId);
  return <FolderSettingRow {...folder} actions="right" place="project" disabled={disabled} labels={{
    title: t('projectSettings.memoryFolder'),
    detail: t('projectSettings.memoryFolderDetail'),
    own: t('projectSettings.memoryFolderOwn', { path: FOLDER_SLOT }),
    inherited: t('projectSettings.memoryFolderDefault', { path: FOLDER_SLOT }),
    none: t('projectSettings.memoryFolderNone'),
    loading: t('projectSettings.memoryFolderLoading'),
    readFailed: t('projectSettings.memoryFolderFailed'),
    retry: t('startBox.retry'),
    change: t('projectSettings.memoryFolderChange'),
    reset: t('projectSettings.memoryFolderUseDefault'),
    pickTitle: t('projectSettings.memoryFolderDialogTitle'),
    saveFailed: t('projectSettings.memoryFolderChangeFailed'),
  }} />;
}
