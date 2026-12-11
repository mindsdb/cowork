import { useId, type ReactNode } from 'react';

import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { useMemoryFolder } from '../standards/useMemoryFolder';

/* Stands for the path in a translated line. */
const PATH_MARK = '\u0000';

interface ProjectMemoryFolderProps {
  projectId: string;
  disabled?: boolean;
}

/* Project settings' Claude Code memory folder: the folder this project's
   Claude Code agents keep their auto memory in. It is the project's own when
   it names one, else the default from Settings › Standards and learning, else
   each repository's own, Claude Code's default. */
export function FactoryProjectMemoryFolderRow({ projectId, disabled }: ProjectMemoryFolderProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const { folders, failed, busy, choose, clear, retry } = useMemoryFolder(projectId);
  const own = folders?.project ?? null;

  let folder: ReactNode;
  if (!folders) folder = failed === 'read' ? t('projectSettings.memoryFolderFailed') : t('projectSettings.memoryFolderLoading');
  else if (folders.effective === null) folder = t('projectSettings.memoryFolderNone');
  else {
    /* The line is translated whole, then the path takes its marker's place
       in the board's monospace. */
    const [before, after = ''] = t(own ? 'projectSettings.memoryFolderOwn' : 'projectSettings.memoryFolderDefault',
      { path: PATH_MARK }).split(PATH_MARK);
    folder = <>{before}<span className="font-mono">{folders.effective}</span>{after}</>;
  }

  return (
    <div role="group" aria-labelledby={titleId} className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <strong id={titleId} className="font-body text-sm text-ink">{t('projectSettings.memoryFolder')}</strong>
        <p className="m-0 mt-1 text-xs text-ink-3">{t('projectSettings.memoryFolderDetail')}</p>
        <p className="m-0 mt-1 break-all text-xs text-ink-3" role="status">{folder}</p>
        {failed === 'change' && <p className="m-0 mt-1 text-xs text-danger" role="alert">{t('projectSettings.memoryFolderChangeFailed')}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {failed === 'read' && !folders && <Button size="sm" variant="subtle" onClick={retry}>{t('startBox.retry')}</Button>}
        {own && <Button size="sm" variant="subtle" disabled={disabled || busy} onClick={() => void clear()}>
          {t('projectSettings.memoryFolderUseDefault')}
        </Button>}
        <Button size="sm" disabled={disabled || busy || !folders} onClick={() => void choose(t('projectSettings.memoryFolderDialogTitle'))}>
          {t('projectSettings.memoryFolderChange')}
        </Button>
      </div>
    </div>
  );
}
