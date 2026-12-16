import { useCallback, useContext, useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { SkillScopeContext } from '../../code/useSkillLibrary';
import { FOLDER_SLOT, FolderSettingRow, slotted, type FolderSetting } from '../FolderSettingRow';
import { isOneOf, WORKTREES_FOLDER_REFUSALS, type WorktreesFolderRefusal } from '../../../../shared/factory-contract';
import { folderChanges, readWorktreesFolder, writeWorktreesFolder, type FolderSetting as StoredFolder } from './worktreesFolder';
import './work-settings.css';

interface Props {
  projectId?: string;
  disabled?: boolean;
}

/* A line for each of WORKTREES_FOLDER_REFUSALS, so a code added there fails typecheck here until it has one. */
const refusals: Readonly<Record<WorktreesFolderRefusal, string>> = {
  worktrees_folder_private: 'worktreesFolder.private',
  worktrees_folder_git: 'worktreesFolder.git',
  worktrees_folder_unwritable: 'worktreesFolder.unwritable',
  worktrees_folder_overlap: 'worktreesFolder.overlap',
  worktrees_folder_library: 'worktreesFolder.library',
};

/* The row's view of the stored setting: the folder this scope names, and the one its worktrees go in. */
function asSetting(stored: StoredFolder): FolderSetting {
  return { own: stored.folder, effective: stored.folder ?? stored.default_folder };
}

export function WorktreesFolderSetting(props: Props) {
  const account = useContext(SkillScopeContext);
  return <FolderRow key={JSON.stringify([account, props.projectId])} {...props} />;
}

function FolderRow({ projectId, disabled }: Props) {
  const { t } = useTranslation('factory');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    function refresh(event: Event) {
      const scope: unknown = (event as CustomEvent).detail;
      if (scope === null || scope === projectId) setRevision(current => current + 1);
    }
    folderChanges.addEventListener('change', refresh);
    return () => folderChanges.removeEventListener('change', refresh);
  }, [projectId]);

  // null is an older sidecar without the folder routes.
  const read = useCallback(async (signal: AbortSignal) => {
    const stored = await readWorktreesFolder(projectId, signal);
    return stored && asSetting(stored);
  }, [projectId]);
  const write = useCallback(async (folder: string | null, signal: AbortSignal) =>
    asSetting(await writeWorktreesFolder(projectId, folder, signal)), [projectId]);
  const refusal = (error: unknown) =>
    error instanceof Error && isOneOf(WORKTREES_FOLDER_REFUSALS, error.message) ? t(refusals[error.message]) : null;
  const shared = {
    readFailed: t('worktreesFolder.readFailed'),
    retry: t('startBox.retry'),
    change: t('worktreesFolder.change'),
    saveFailed: t('worktreesFolder.saveFailed'),
    pickFailed: t('worktreesFolder.pickFailed'),
  };

  if (projectId === undefined) {
    return <FolderSettingRow read={read} write={write} refusal={refusal} revision={revision} disabled={disabled}
      buttonClassName="factory-work__folder-button"
      actions="below" place="page"
      /* The note sits 4px under the row's line, on its own 1.5 line, as R12-Work's strip draws it. */
      ownNote={<span className="-mt-1 block text-sm leading-[1.5] text-ink-3">{t('worktreesFolder.newOnly')}</span>}
      labels={{
        ...shared,
        group: t('projectSettings.worktrees'),
        title: t('worktreesFolder.label'),
        detail: t('worktreesFolder.description'),
        own: FOLDER_SLOT,
        inherited: FOLDER_SLOT,
        none: t('worktreesFolder.cowork'),
        reset: t('worktreesFolder.resetGlobal'),
      }} />;
  }
  // Keep translator-defined word order while setting filesystem paths in monospace.
  const inherited = t('worktreesFolder.inherited', { folder: FOLDER_SLOT });
  return <FolderSettingRow read={read} write={write} refusal={refusal} revision={revision} disabled={disabled}
    actions="below" place="project" tag={<span className="shrink-0 text-xs text-ink-3">{t('projectSettings.worktreesAlwaysOn')}</span>}
    labels={{
      ...shared,
      title: t('projectSettings.worktrees'),
      detail: t('projectSettings.worktreesDetail'),
      own: t('worktreesFolder.own', { folder: FOLDER_SLOT }),
      inherited,
      none: slotted(inherited, t('worktreesFolder.cowork')),
      reset: t('worktreesFolder.resetProject'),
    }} />;
}
