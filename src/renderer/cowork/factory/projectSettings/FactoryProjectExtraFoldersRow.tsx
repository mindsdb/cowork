import type { TFunction } from 'i18next';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import { EXTRA_FOLDERS_MAX, type ExtraFolderRefusalDetail } from '../../../../shared/factory-contract';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import Tooltip from '../../components/ui/Tooltip';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { extraFoldersFailure, readExtraFolders, saveExtraFolders, type ExtraFoldersFailure } from './extraFolders';
/* The list takes Code's Repositories list look, whose rules live in code.css. */
import '../../code/code.css';

/* The row's read of the saved list. */
type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unread'; readonly failure: ExtraFoldersFailure }
  | { readonly kind: 'read'; readonly saved: readonly string[] };

/* What the row's error line says went wrong: the folder picker failed, or a
   Save did. */
type Problem =
  | { readonly action: 'pick' }
  | { readonly action: 'save'; readonly failure: ExtraFoldersFailure };

const LINE = 'm-0 mt-1 text-xs text-ink-3';
const ICON_LINE = 'm-0 mt-1 flex items-start gap-1.5 text-xs';
/* A path in a line, in the type of a folder's path in the list. */
const PATH = 'break-all font-mono text-[12px]';

/* Stands in for the folder's path in the translated line, so the path renders
   as code wherever the locale puts it. */
const PATH_SLOT = '\u0000';

/* The name the list shows above a folder's path: its last part, as Cowork's
   Repositories list names a folder. */
function folderName(folder: string): string {
  return folder.replace(/\/+$/, '').split('/').pop() || folder;
}

function RefusalLine({ refusal, t }: { refusal: ExtraFolderRefusalDetail; t: TFunction }) {
  const [before, after = ''] = t(`projectSettings.extraFolders.refusals.${refusal.code}`, { folder: PATH_SLOT }).split(PATH_SLOT);
  return <span>{before}<code className={PATH}>{displayFolder(refusal.folder, host.homeDir)}</code>{after}</span>;
}

function problemText({ t, problem }: { t: TFunction; problem: Problem }): ReactNode {
  if (problem.action === 'pick') return t('code:projectResources.errors.chooseFolder');
  const { failure } = problem;
  switch (failure.kind) {
    case 'refused': return <RefusalLine refusal={failure.refusal} t={t} />;
    case 'gone': return t('projectSettings.notFound');
    case 'access': return t('workPicks.accessError');
    case 'failed': return t('workPicks.saveError');
  }
}

/* The error line under the row, in a field error's type and color
   (Field.tsx). The button the problem is about names it by `id`. The line
   sits below the list and its warning, so each new problem scrolls it into
   the dialog's view. */
function ProblemLine({ id, problem }: { id: string; problem: Problem }) {
  const { t } = useTranslation('factory');
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { line.current?.scrollIntoView?.({ block: 'nearest' }); }, [problem]);
  return <p ref={line} id={id} role="alert" className={`${ICON_LINE} text-danger-text`}>
    <Icon of={CircleAlert} size={14} className="mt-px shrink-0" />
    {problem.action === 'save' && problem.failure.kind === 'refused' ? problemText({ t, problem }) : <span>{problemText({ t, problem })}</span>}
  </p>;
}

function FolderList({ folders, busy, onRemove }: { folders: readonly string[]; busy: boolean; onRemove: (folder: string) => void }) {
  const { t } = useTranslation('factory');
  return <div className="code-project-list mb-1.5 mt-2">
    {folders.map((folder) => {
      const shown = displayFolder(folder, host.homeDir);
      return <div className="code-project-resource" key={folder}>
        <div className="code-project-resource__row flex w-full items-center">
          <span className="code-project-resource__main">
            <span className="code-project-resource__icon" aria-hidden="true">{Ico.folder(16)}</span>
            <span className="code-project-resource__identity">
              <strong>{folderName(folder)}</strong>
              <code title={folder}>{shown}</code>
            </span>
          </span>
        </div>
        <Tooltip content={t('projectSettings.extraFolders.remove')}>
          <Button icon size="sm" variant="subtle" className="code-project-resource__remove" disabled={busy}
            aria-label={t('projectSettings.extraFolders.removeFolder', { folder: shown })} onClick={() => onRemove(folder)}>
            {Ico.close(12)}
          </Button>
        </Tooltip>
      </div>;
    })}
  </div>;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((folder, index) => folder === b[index]);
}

/* Where the row leaves Save while its list differs from the saved one, so
   the dialog's own Save changes saves the list too. It answers whether the
   list saved; a refusal shows on the row, and the dialog stays open. */
export type PendingExtraFoldersSave = MutableRefObject<(() => Promise<boolean>) | null>;

/*
 * The Extra folders row in a project's Factory settings: folders outside the
 * project that every agent of the project may read and write, such as a
 * notes or prompts folder. Add extra folder picks one, the X takes one off,
 * and the row's own Save changes saves the whole list, as the Linear team
 * row saves on its own. The dialog's Save changes saves an unsaved list
 * first, through pendingSaveRef. The sidecar checks each folder on Save. A
 * refusal keeps the picked folders, names the folder it refused and why,
 * and leaves Save on. A saved list shows no Save, so when Save held focus,
 * focus moves to Add extra folder.
 */
export function FactoryProjectExtraFoldersRow({ projectId, disabled, pendingSaveRef }: {
  projectId: string;
  disabled?: boolean;
  pendingSaveRef?: PendingExtraFoldersSave;
}) {
  const { t } = useTranslation('factory');
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  /* The list as the user edits it, or null while it is the saved list. */
  const [draft, setDraft] = useState<readonly string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const problemId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  /* Set when Save held focus as the list saved, so focus moves to Add extra
     folder once Save leaves. */
  const focusAdd = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    readExtraFolders({ projectId, signal: controller.signal }).then(
      (answer) => { if (!controller.signal.aborted) setLoaded({ kind: 'read', saved: answer.folders }); },
      (error: unknown) => { if (!controller.signal.aborted) setLoaded({ kind: 'unread', failure: extraFoldersFailure(error) }); },
    );
    return () => controller.abort();
  }, [projectId, attempt]);

  useLayoutEffect(() => {
    if (!focusAdd.current) return;
    focusAdd.current = false;
    addButton.current?.focus();
  }, [loaded]);

  const saved = loaded.kind === 'read' ? loaded.saved : null;
  const folders = draft ?? saved ?? [];
  const dirty = saved !== null && draft !== null && !sameList(draft, saved);

  const edit = (next: readonly string[]) => {
    setDraft(next);
    setProblem(null);
  };

  const pick = async () => {
    try {
      const result = await host.pickCodeFolder();
      if (result.ok && result.path) {
        if (!folders.includes(result.path)) edit([...folders, result.path]);
      } else if (!result.cancelled) {
        setProblem({ action: 'pick' });
      }
    } catch {
      setProblem({ action: 'pick' });
    }
  };

  const save = async (): Promise<boolean> => {
    setSaving(true);
    setProblem(null);
    try {
      const answer = await saveExtraFolders({ projectId, folders });
      focusAdd.current = document.activeElement === saveButton.current;
      setLoaded({ kind: 'read', saved: answer.folders });
      setDraft(null);
      return true;
    } catch (error) {
      setProblem({ action: 'save', failure: extraFoldersFailure(error) });
      return false;
    } finally {
      setSaving(false);
    }
  };

  /* After every render, so the dialog's Save always runs this render's save. */
  useEffect(() => {
    if (!pendingSaveRef) return undefined;
    pendingSaveRef.current = dirty ? save : null;
    return () => { pendingSaveRef.current = null; };
  });

  const rowTitle = t('projectSettings.extraFolders.title');
  const saveLabel = saving ? t('code:projectSettings.saving') : t('code:projectSettings.save');
  const full = folders.length >= EXTRA_FOLDERS_MAX;

  let status: ReactNode = null;
  if (loaded.kind === 'loading') status = <p className={LINE}>{t('projectSettings.extraFolders.loading')}</p>;
  else if (loaded.kind === 'unread') {
    status = <p className={LINE}>{loaded.failure.kind === 'gone' ? t('projectSettings.notFound') : t('projectSettings.extraFolders.loadFailed')}</p>;
  } else if (full) status = <p className={LINE}>{t('projectSettings.extraFolders.full', { count: EXTRA_FOLDERS_MAX })}</p>;

  let actions: ReactNode = null;
  if (loaded.kind === 'unread' && loaded.failure.kind !== 'gone') {
    actions = <Button size="sm" variant="subtle" onClick={() => {
      setLoaded({ kind: 'loading' });
      setAttempt((value) => value + 1);
    }}>{t('startBox.retry')}</Button>;
  } else if (saved !== null) {
    actions = <>
      <Button ref={addButton} size="sm" variant="subtle" disabled={disabled || saving || full} focusableWhenDisabled
        aria-describedby={problem?.action === 'pick' ? problemId : undefined} onClick={() => void pick()}>
        {Ico.plus(14)} {t('projectSettings.extraFolders.add')}
      </Button>
      {(dirty || saving) && <Button ref={saveButton} size="sm" variant="primary" disabled={disabled || saving} focusableWhenDisabled
        aria-label={saveLabel + ' · ' + rowTitle} aria-describedby={problem?.action === 'save' ? problemId : undefined}
        onClick={() => void save()}>
        {saveLabel}
      </Button>}
    </>;
  }

  return <div className="flex items-center py-3" aria-label={rowTitle} role="group">
    <div className="min-w-0 flex-1">
      <strong className="block font-body text-sm leading-6 text-ink">{rowTitle}</strong>
      <p className={LINE}>{t('projectSettings.extraFolders.lead')}</p>
      {saved !== null && (folders.length === 0
        ? <p className={LINE}>{t('projectSettings.extraFolders.none')}</p>
        : <>
          <FolderList folders={folders} busy={Boolean(disabled) || saving} onRemove={(folder) => edit(folders.filter((item) => item !== folder))} />
          <p className={`${ICON_LINE} text-warning-text`}>
            <Icon of={TriangleAlert} size={14} className="mt-px shrink-0" />
            <span>{t('projectSettings.extraFolders.warning')}</span>
          </p>
        </>)}
      {/* The live region stays in the document, so the read's progress and
          the limit line are read out when they change. */}
      <div role="status">{status}</div>
      {problem && <ProblemLine id={problemId} problem={problem} />}
    </div>
    <div className="flex basis-[300px] items-center justify-end gap-1.5">{actions}</div>
  </div>;
}
