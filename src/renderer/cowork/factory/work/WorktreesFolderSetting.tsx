import { useContext, useEffect, useRef, useState } from 'react';
import { host } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { SkillScopeContext } from '../../code/useSkillLibrary';
import Button from '../../components/ui/Button';
import { SettingsGroup, Section } from '../../views/settings/settingsLayout';
import { folderChanges, readWorktreesFolder, writeWorktreesFolder, type FolderSetting } from './worktreesFolder';

interface Props {
  projectId?: string;
  disabled?: boolean;
}

const refusals: Readonly<Record<string, string>> = {
  worktrees_folder_private: 'worktreesFolder.private',
  worktrees_folder_git: 'worktreesFolder.git',
  worktrees_folder_unwritable: 'worktreesFolder.unwritable',
  worktrees_folder_overlap: 'worktreesFolder.overlap',
};

export function WorktreesFolderSetting(props: Props) {
  const account = useContext(SkillScopeContext);
  return <FolderRow key={JSON.stringify([account, props.projectId])} {...props} />;
}

function FolderRow({ projectId, disabled }: Props) {
  const { t } = useTranslation('factory');
  // null is an older sidecar without the folder routes. undefined is a pending first read.
  const [stored, setStored] = useState<FolderSetting | null>();
  const [readFailed, setReadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);

  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    function refresh(event: Event) {
      const scope: unknown = (event as CustomEvent).detail;
      if (scope === null || scope === projectId) setRevision(current => current + 1);
    }
    folderChanges.addEventListener('change', refresh);
    return () => folderChanges.removeEventListener('change', refresh);
  }, [projectId]);

  useEffect(() => {
    const request = new AbortController();
    void readWorktreesFolder(projectId, request.signal).then(value => {
      if (request.signal.aborted) return;
      setStored(value);
      setReadFailed(false);
    }, () => { if (!request.signal.aborted) setReadFailed(true); });
    return () => request.abort();
  }, [revision, projectId]);

  async function change(reset: boolean) {
    if (operation.current) return;
    const request = new AbortController();
    operation.current = request;
    setBusy(true);
    setIssue('');
    try {
      let folder: string | null = null;
      if (!reset) {
        const picked = await host.pickCodeFolder();
        if (picked.cancelled || request.signal.aborted) return;
        if (!picked.ok || !picked.path) {
          setIssue('worktreesFolder.pickFailed');
          return;
        }
        folder = picked.path;
      }
      const saved = await writeWorktreesFolder(projectId, folder, request.signal);
      if (!request.signal.aborted) setStored(saved);
    } catch (error) {
      if (!request.signal.aborted) setIssue(error instanceof Error && Object.hasOwn(refusals, error.message)
        ? refusals[error.message] : 'worktreesFolder.saveFailed');
    } finally {
      operation.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  const global = projectId === undefined;
  const title = t('projectSettings.worktrees');
  const path = stored?.folder ?? stored?.default_folder;
  const value = path ?? t('worktreesFolder.cowork');
  const readError = readFailed && !stored && <div className="flex items-center gap-2">
    <span role="alert" className="text-xs text-danger">{t('worktreesFolder.readFailed')}</span>
    <Button size="sm" variant="subtle" onClick={() => setRevision(current => current + 1)}>{t('startBox.retry')}</Button>
  </div>;
  const controls = stored && <div className="flex min-w-0 flex-col items-start gap-2">
    <p className={'m-0 break-all text-sm ' + (path ? 'font-mono text-ink' : 'text-ink')}>
      {global ? value : t(stored.folder === null ? 'worktreesFolder.inherited' : 'worktreesFolder.own', { folder: value })}
    </p>
    <div className="flex flex-wrap items-center gap-1.5">
      <Button size="sm" disabled={disabled || busy} onClick={() => void change(false)}>{t('worktreesFolder.change')}</Button>
      {stored.folder !== null && <Button size="sm" variant="subtle" disabled={disabled || busy} onClick={() => void change(true)}>
        {t(global ? 'worktreesFolder.resetGlobal' : 'worktreesFolder.resetProject')}
      </Button>}
    </div>
    {issue && <p className="m-0 text-xs text-danger" role="alert">{t(issue)}</p>}
  </div>;

  if (global) {
    if (!stored) return readError || null;
    return <SettingsGroup title={title}>
      <Section title={t('worktreesFolder.label')} subtitle={t('worktreesFolder.description')}
        notice={stored.folder !== null && <span className="text-sm text-ink-3">{t('worktreesFolder.newOnly')}</span>}>
        {controls}
      </Section>
    </SettingsGroup>;
  }
  return <div className="py-3">
    <div className="flex items-center gap-2.5">
      <strong className="font-body text-sm text-ink">{title}</strong>
      <span className="shrink-0 text-xs text-ink-3">{t('projectSettings.worktreesAlwaysOn')}</span>
    </div>
    <p className="m-0 mt-1 text-xs text-ink-3">{t('projectSettings.worktreesDetail')}</p>
    {(controls || readError) && <div className="mt-2">{controls || readError}</div>}
  </div>;
}
