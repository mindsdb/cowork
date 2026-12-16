import type { TFunction } from 'i18next';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { useTranslation } from '../../../lib/i18n';
import { factoryLaunch, host } from '../../../platform/host';
import type { LibraryFolderLimit, LibraryFolderRefused, ProjectLibraryFolder } from '../../../../shared/factory-contract';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { displayFolder } from '../../terminal/userTerminalLabels';
import {
  libraryFolderFailure, lookForNewFiles, readLibraryFolder, saveLibraryFolder, shortPagePath, type LibraryFolderFailure,
} from './libraryFolder';

/* The row's read of the saved setting. */
type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unread'; readonly failure: LibraryFolderFailure }
  | { readonly kind: 'read'; readonly saved: ProjectLibraryFolder };

/* What the row's error line says went wrong: the folder picker failed, or a
   Save or a Look for new files did. */
type Problem =
  | { readonly action: 'pick' }
  | { readonly action: 'save' | 'look'; readonly failure: LibraryFolderFailure };

const LINE = 'm-0 mt-1 text-xs text-ink-3';
const ICON_LINE = 'm-0 mt-1 flex items-start gap-1.5 text-xs';
/* The type of a repository's path in the Repositories list
   (.code-project-resource__identity code), wrapping so the whole path shows. */
const PATH = 'break-all font-mono text-[12px] text-ink-3';
/* A text button, as ProjectConnections' Open Connect Apps and Data. */
const TEXT_BUTTON = 'w-fit shrink-0 cursor-pointer whitespace-nowrap border-0 bg-transparent p-0 text-left text-sm text-accent '
  + 'hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-[0.55]';

/* Stands in for the folder's path in the translated line, so the path renders
   as code wherever the locale puts it. */
const PATH_SLOT = '\u0000';

function FolderLine({ folder }: { folder: string | null }) {
  const { t } = useTranslation('factory');
  if (folder === null) return <p className={LINE}>{t('projectSettings.libraryFolder.dataFolder')}</p>;
  const [before, after = ''] = t('projectSettings.libraryFolder.folder', { path: PATH_SLOT }).split(PATH_SLOT);
  return <p className={LINE}>
    {before}<code className={PATH} title={folder}>{displayFolder(folder, host.homeDir)}</code>{after}
  </p>;
}

function refusalText({ t, refusal }: { t: TFunction; refusal: LibraryFolderRefused }): string {
  switch (refusal.error) {
    case 'library_folder_not_found': return t('projectSettings.libraryFolder.refusals.notFound');
    case 'library_folder_link': return t('projectSettings.libraryFolder.refusals.link');
    case 'library_folder_data_folder': return t('projectSettings.libraryFolder.refusals.dataFolder');
    case 'library_folder_worktrees_folder': return t('projectSettings.libraryFolder.refusals.worktreesFolder');
    case 'library_folder_memory_folder': return t('projectSettings.libraryFolder.refusals.memoryFolder');
    case 'library_folder_agent_config': return t('projectSettings.libraryFolder.refusals.agentConfig');
    case 'library_folder_project_folder':
      return t('projectSettings.libraryFolder.refusals.projectFolder', { project: refusal.project_name });
    case 'library_folder_in_use': return t('projectSettings.libraryFolder.refusals.inUse', { project: refusal.project_name });
    case 'library_folder_too_large': return t('projectSettings.libraryFolder.refusals.tooLarge', { limit: refusal.limit });
    case 'library_folder_file_exists':
      return t('projectSettings.libraryFolder.refusals.fileExists', { path: shortPagePath(refusal.path) });
    case 'library_folder_already_set': return t('projectSettings.libraryFolder.refusals.alreadySet');
    case 'library_folder_unreadable': return t('projectSettings.libraryFolder.refusals.unreadable');
    case 'library_folder_unwritable': return t('projectSettings.libraryFolder.refusals.unwritable');
    case 'library_folder_too_many_entries':
      return t('projectSettings.libraryFolder.refusals.tooManyEntries', { limit: refusal.limit });
    case 'library_folder_page_file_unkept':
      return t('projectSettings.libraryFolder.refusals.pageFileUnkept', { path: shortPagePath(refusal.path) });
    case 'library_folder_images_read_only': return t('projectSettings.libraryFolder.refusals.imagesReadOnly');
    case 'library_folder_images_link': return t('projectSettings.libraryFolder.refusals.imagesLink');
    case 'library_folder_images_not_a_folder': return t('projectSettings.libraryFolder.refusals.imagesNotAFolder');
    case 'library_folder_image_exists':
      return t('projectSettings.libraryFolder.refusals.imageExists', { path: refusal.path });
    case 'library_folder_images_unreadable': return t('projectSettings.libraryFolder.refusals.imagesUnreadable');
  }
}

/* The warning for a saved folder that a listing found over a limit, with the
   count the answer names for that limit. */
function overLimitText({ t, over, saved }: { t: TFunction; over: LibraryFolderLimit; saved: ProjectLibraryFolder }): string {
  switch (over) {
    case 'markdown_files': return t('projectSettings.libraryFolder.overLimit', { limit: saved.file_limit });
    case 'entries': return t('projectSettings.libraryFolder.overEntryLimit', { limit: saved.entry_limit });
  }
}

/* A Look for new files refused because the saved folder is gone, is now a
   link, or is one Cowork may no longer read. The saved row has no Change
   folder…, so the line asks for the folder back rather than for another one. */
function lookRefusalText({ t, refusal }: { t: TFunction; refusal: LibraryFolderRefused }): string {
  switch (refusal.error) {
    case 'library_folder_not_found': return t('projectSettings.libraryFolder.lookRefusals.notFound');
    case 'library_folder_link': return t('projectSettings.libraryFolder.lookRefusals.link');
    case 'library_folder_unreadable': return t('projectSettings.libraryFolder.lookRefusals.unreadable');
    default: return refusalText({ t, refusal });
  }
}

/* The sentence for a failed read, Save or Look. Anything the contract doesn't
   name reads as the action's own failure. */
function failureText({ t, action, failure }: { t: TFunction; action: 'read' | 'save' | 'look'; failure: LibraryFolderFailure }): string {
  switch (failure.kind) {
    case 'refused':
      return action === 'look' ? lookRefusalText({ t, refusal: failure.refusal }) : refusalText({ t, refusal: failure.refusal });
    case 'gone': return t('projectSettings.notFound');
    case 'access': return t('workPicks.accessError');
    case 'failed':
      if (action === 'read') return t('projectSettings.libraryFolder.loadFailed');
      return action === 'save' ? t('workPicks.saveError') : t('projectSettings.libraryFolder.lookFailed');
  }
}

/* The error line under the row, in a field error's type and color
   (Field.tsx). The button the problem is about names it by `id`. */
function ProblemLine({ id, problem }: { id: string; problem: Problem }) {
  const { t } = useTranslation('factory');
  const message = problem.action === 'pick'
    ? t('code:projectResources.errors.chooseFolder')
    : failureText({ t, action: problem.action, failure: problem.failure });
  return <p id={id} role="alert" className={`${ICON_LINE} text-danger-text`}>
    <Icon of={CircleAlert} size={14} className="mt-px shrink-0" />
    <span>{message}</span>
  </p>;
}

/*
 * The Library folder row in a project's Factory settings. By default the
 * project keeps its pages in Cowork's data folder. Change folder… picks a
 * folder the user keeps, and the row's own Save changes saves it: desktop main
 * checks it against the agent config folders the login shell names, and the
 * sidecar copies the project's earlier pages into it and lists its Markdown
 * files as pages. Once saved, the folder can't change here, and Look for new files
 * lists it again and says how many files it listed. A refusal keeps the
 * picked folder, says why on the row, and leaves Save on. Save and Look for
 * new files keep focus while they run. When the control that holds focus
 * leaves, as Save changes does once the folder is saved and Try again does
 * while the setting is read again, focus moves to the first control the row
 * draws next.
 */
export function FactoryProjectLibraryFolderRow({ projectId, disabled }: { projectId: string; disabled?: boolean }) {
  const { t } = useTranslation('factory');
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<'saving' | 'looking' | null>(null);
  /* How many files the last Look for new files listed, until the next one
     starts. A row that read the setting or saved the folder shows no count. */
  const [listed, setListed] = useState<number | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const problemId = useId();
  const controls = useRef<HTMLDivElement>(null);
  /* Set when a control in the row held focus as the row moved to a state
     that draws other controls, so focus moves to the first control the row
     draws once the setting is read. */
  const refocus = useRef(false);
  const keepFocusInRow = () => { refocus.current = controls.current?.contains(document.activeElement) ?? false; };

  useEffect(() => {
    const controller = new AbortController();
    readLibraryFolder({ projectId, signal: controller.signal }).then(
      (saved) => { if (!controller.signal.aborted) setLoaded({ kind: 'read', saved }); },
      (error: unknown) => { if (!controller.signal.aborted) setLoaded({ kind: 'unread', failure: libraryFolderFailure(error) }); },
    );
    return () => controller.abort();
  }, [projectId, attempt]);

  useLayoutEffect(() => {
    if (loaded.kind === 'loading' || !refocus.current) return;
    refocus.current = false;
    controls.current?.querySelector('button')?.focus();
  }, [loaded]);

  const readAgain = () => {
    setLoaded({ kind: 'loading' });
    setAttempt((value) => value + 1);
  };

  const pick = async () => {
    try {
      const result = await host.pickCodeFolder();
      if (result.ok && result.path) {
        setPicked(result.path);
        setProblem(null);
      } else if (!result.cancelled) {
        setProblem({ action: 'pick' });
      }
    } catch {
      setProblem({ action: 'pick' });
    }
  };

  const save = async ({ folder }: { folder: string }) => {
    setBusy('saving');
    setProblem(null);
    try {
      /* Desktop main first checks the folder against the agent config
         folders the login shell names, which the sidecar's own check can't
         see. Its refusal reads as the sidecar's would, and no Save goes. */
      const refused = await factoryLaunch.checkLibraryFolder?.(folder) ?? null;
      if (refused !== null) {
        setProblem({ action: 'save', failure: { kind: 'refused', refusal: { error: refused } } });
        return;
      }
      /* The saved row shows no count, so the listing's is left unread. Only a
         Look for new files says how many files it listed. */
      const saved: ProjectLibraryFolder = await saveLibraryFolder({ projectId, folder });
      keepFocusInRow();
      setLoaded({ kind: 'read', saved });
      setPicked(null);
    } catch (error) {
      const failure = libraryFolderFailure(error);
      setProblem({ action: 'save', failure });
      /* The project has a folder this row didn't read, such as one an earlier
         Save saved after the row read the setting: read it again and show it.
         The refusal's line stays while the row reads. */
      if (failure.kind === 'refused' && failure.refusal.error === 'library_folder_already_set') {
        keepFocusInRow();
        setPicked(null);
        readAgain();
      }
    } finally {
      setBusy(null);
    }
  };

  const look = async () => {
    setBusy('looking');
    setProblem(null);
    setListed(null);
    try {
      const { listed: count, ...saved } = await lookForNewFiles({ projectId });
      setLoaded({ kind: 'read', saved });
      setListed(count);
    } catch (error) {
      setProblem({ action: 'look', failure: libraryFolderFailure(error) });
    } finally {
      setBusy(null);
    }
  };

  const rowTitle = t('projectSettings.libraryFolder.title');
  /* A button's visible label with the row's title, a name that tells it from
     the card's other buttons with that label: the memory folder and Worktrees
     rows' Change folder… and Try again, and the dialog's own Save changes,
     which saves the dialog's fields and closes it. */
  const named = (label: string) => label + ' · ' + rowTitle;
  const saved = loaded.kind === 'read' ? loaded.saved : null;
  const saveLabel = busy === 'saving' ? t('code:projectSettings.saving') : t('code:projectSettings.save');

  let status: ReactNode = null;
  if (loaded.kind === 'loading') status = <p className={LINE}>{t('projectSettings.libraryFolder.loading')}</p>;
  else if (loaded.kind === 'unread') status = <p className={LINE}>{failureText({ t, action: 'read', failure: loaded.failure })}</p>;
  else if (loaded.saved.folder !== null && loaded.saved.over_limit !== null) {
    status = <p className={`${ICON_LINE} text-warning-text`}>
      <Icon of={TriangleAlert} size={14} className="mt-px shrink-0" />
      <span>{overLimitText({ t, over: loaded.saved.over_limit, saved: loaded.saved })}</span>
    </p>;
  } else if (listed !== null) status = <p className={LINE}>{t('projectSettings.libraryFolder.listed', { count: listed })}</p>;

  let actions: ReactNode = null;
  if (loaded.kind === 'unread' && loaded.failure.kind !== 'gone') {
    actions = <Button size="sm" variant="subtle" aria-label={named(t('startBox.retry'))} onClick={() => {
      keepFocusInRow();
      readAgain();
    }}>{t('startBox.retry')}</Button>;
  } else if (saved?.folder === null) {
    actions = <>
      <button type="button" className={TEXT_BUTTON} disabled={disabled || busy !== null} aria-label={named(t('projectSettings.libraryFolder.change'))}
        aria-describedby={problem?.action === 'pick' ? problemId : undefined} onClick={() => void pick()}>
        {t('projectSettings.libraryFolder.change')}
      </button>
      {picked !== null && <Button size="sm" variant="primary" disabled={disabled || busy !== null} focusableWhenDisabled
        aria-label={named(saveLabel)} aria-describedby={problem?.action === 'save' ? problemId : undefined} onClick={() => void save({ folder: picked })}>
        {saveLabel}
      </Button>}
    </>;
  } else if (saved) {
    /* Every problem the saved row shows is about its folder: a Look's, or a
       Save refused because the project already had this folder. */
    actions = <Button size="sm" disabled={disabled || busy !== null} focusableWhenDisabled
      aria-describedby={problem ? problemId : undefined} onClick={() => void look()}>
      {busy === 'looking' ? t('projectSettings.libraryFolder.looking') : t('projectSettings.libraryFolder.look')}
    </Button>;
  }

  /* One layout for every state, so the live region and the error line stay
     the same elements while the row reads the setting again. The controls
     keep a 300 px column at the row's right edge, so the lines wrap at one
     width in every state. */
  return <div className="flex items-center py-3">
    <div className="min-w-0 flex-1">
      <strong className="font-body text-sm text-ink">{rowTitle}</strong>
      {saved && <FolderLine folder={picked ?? saved.folder} />}
      {saved && saved.folder !== null && <p className={LINE}>{t('projectSettings.libraryFolder.hint')}</p>}
      {/* The live region stays in the document, so the read's progress, a
          Look's count and the over-limit line are read out when they change. */}
      <div role="status">{status}</div>
      {problem && <ProblemLine id={problemId} problem={problem} />}
    </div>
    <div ref={controls} className="flex basis-[300px] items-center justify-end gap-1.5">{actions}</div>
  </div>;
}
