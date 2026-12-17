import type { TFunction } from 'i18next';
import { CircleAlert, TriangleAlert } from 'lucide-react';
import {
  useEffect, useEffectEvent, useId, useLayoutEffect, useReducer, useRef, useState, type MutableRefObject, type ReactNode,
} from 'react';

import { currentLocale, useTranslation } from '../../../lib/i18n';
import { factoryLaunch, host } from '../../../platform/host';
import {
  LIBRARY_MAX_BODY_BYTES, type LibraryFolderClashRefused, type LibraryFolderLimit, type LibraryFolderRefusal,
  type LibraryFolderRefused, type LibraryFolderRun, type LibrarySkipReason, type ProjectLibraryFolder, type ProjectPageFileOffer,
  type SkippedFile,
} from '../../../../shared/factory-contract';
import type { Translate } from '../../../../shared/i18n/translate';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { TEXT_SLOT, withTextSlot } from '../../lib/textSlot';
import { displayFolder } from '../../terminal/userTerminalLabels';
import { formatMegabytes } from '../library/sourcePages';
import {
  libraryFolderFailure, lookForNewFiles, planLibraryFolder, readLibraryFolder, runGoes, saveLibraryFolder, shortPagePath,
  type GoingRun, type LibraryFolderFailure,
} from './libraryFolder';
import {
  defaultChoices, handOverOf, LibraryFolderProjectPageFiles, useKindName, type ProjectPageChoices,
} from './LibraryFolderProjectPageFiles';
import { LibraryFolderSaveDialog } from './LibraryFolderSaveDialog';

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

/* The sidecar's plan for the picked folder's Save: the folder's own files it
   offers to make the project's pages. */
type Plan = { readonly folder: string; readonly offers: readonly ProjectPageFileOffer[] };

/* What a Save's or a Look's listing found and couldn't list. */
type Skipped = Pick<LibraryFolderRun, 'unlisted_files' | 'unread_folders' | 'skipped_files'>;

/* A run that stopped on an error. */
type FailedRun = Extract<LibraryFolderRun, { readonly phase: 'failed' }>;

/* How often the row reads the setting again while a run goes. */
const RUN_POLL_MS = 500;

/* What the row shows of the runs over its folder. */
interface RunView {
  /* The run the row watches: one it saw going, or the one its own Save's or
     Look's answer carried. Only that run's end shows a line, so a run that
     ended before the row opened shows none. */
  readonly watched: number | null;
  /* The watched run whose end the row took, so a later answer with that run
     changes nothing. */
  readonly taken: number | null;
  /* How many files the watched Save or Look listed, until the next Save or
     Look, or another run, starts. */
  readonly listed: number | null;
  /* What the last watched listing skipped, until another one ends or the
     dialog closes. A Look that fails before its run ends has no new counts. */
  readonly skipped: Skipped | null;
  /* The watched run, when it stopped on an error, until the next Save or
     Look, or another run, starts. */
  readonly stopped: FailedRun | null;
}

const NO_RUN: RunView = { watched: null, taken: null, listed: null, skipped: null, stopped: null };

/* An answer that carries the setting's run, `own` when it answers the row's
   own Save or Look, or a Save or a Look that starts. */
type RunEvent =
  | { readonly kind: 'answer'; readonly run: LibraryFolderRun | null; readonly own: boolean }
  | { readonly kind: 'starts' };

function runViewAfter(view: RunView, event: RunEvent): RunView {
  if (event.kind === 'starts') return { ...view, listed: null, stopped: null };
  const { run, own } = event;
  if (run === null) return view;
  if (runGoes(run)) return run.id === view.watched ? view : { ...view, watched: run.id, listed: null, stopped: null };
  if ((!own && run.id !== view.watched) || run.id === view.taken) return view;
  const taken = { ...view, watched: run.id, taken: run.id };
  if (run.phase === 'failed') return { ...taken, listed: null, stopped: run };
  /* The sidecar's start listing shows its progress and no end line. */
  if (run.kind === 'start') return taken;
  return {
    ...taken,
    listed: run.listed,
    skipped: { unlisted_files: run.unlisted_files, unread_folders: run.unread_folders, skipped_files: run.skipped_files },
    stopped: null,
  };
}

/* Whether an answer is older than the setting the row holds, as a read the
   sidecar answered before a Save's write or a run's end can be, though it
   came back after: a saved folder never goes back to unsaved, and a run that
   ended never goes again. */
function olderThan(next: ProjectLibraryFolder, held: ProjectLibraryFolder): boolean {
  if (next.project_id !== held.project_id) return false;
  if (held.folder !== null && next.folder === null) return true;
  return held.run !== null && next.run !== null && held.run.id === next.run.id && !runGoes(held.run) && runGoes(next.run);
}

/* Set while the row holds a picked folder it hasn't saved, for Project
   settings' own Save changes. A Library folder's Save can't be undone, so
   Project settings never saves it: it saves its other fields, stays open,
   and calls this, and the row asks for its own Save or a discard. */
export type PendingLibraryFolder = MutableRefObject<(() => void) | null>;

/* For a dialog that hosts the row: whether the row shows an overlap refusal
   for its picked folder, which keeps the dialog's Save changes off, and the
   callback the row reports it through. A change to the dialog's own folders
   or repositories (`resources`) turns Save changes back on, since that change
   may clear the overlap and only Save changes saves it. */
export function useLibraryFolderOverlap(resources: unknown): {
  overlapRefused: boolean;
  onOverlapRefused: (refused: boolean) => void;
} {
  const [overlapRefused, setOverlapRefused] = useState(false);
  const [refusedWith, setRefusedWith] = useState(resources);
  if (refusedWith !== resources) {
    setRefusedWith(resources);
    setOverlapRefused(false);
  }
  return { overlapRefused, onOverlapRefused: setOverlapRefused };
}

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
/* How many skipped files the warning names under its count. Show all opens
   the rest in a dialog. */
const SKIPPED_SHOWN = 3;

function FolderLine({ folder }: { folder: string | null }) {
  const { t } = useTranslation('factory');
  if (folder === null) return <p className={LINE}>{t('projectSettings.libraryFolder.dataFolder')}</p>;
  const [before, after = ''] = t('projectSettings.libraryFolder.folder', { path: PATH_SLOT }).split(PATH_SLOT);
  return <p className={LINE}>
    {before}<code className={PATH} title={folder}>{displayFolder(folder, host.homeDir)}</code>{after}
  </p>;
}

/* An overlap refusal's line, which names the folder the pick overlaps, whose
   folder it is, and what the person can change to save a folder. */
function clashText({ t, refusal }: { t: Translate; refusal: LibraryFolderClashRefused }): string {
  const vars = { folder: displayFolder(refusal.folder, host.homeDir), project: refusal.project_name };
  if (refusal.error === 'library_folder_in_use') return t('projectSettings.libraryFolder.refusals.inUse', vars);
  if (refusal.this_project) {
    switch (refusal.folder_kind) {
      case 'location': return t('projectSettings.libraryFolder.refusals.clash.thisLocation', vars);
      case 'listed': return t('projectSettings.libraryFolder.refusals.clash.thisListed', vars);
      case 'repository': return t('projectSettings.libraryFolder.refusals.clash.thisRepository', vars);
    }
  }
  switch (refusal.folder_kind) {
    case 'location': return t('projectSettings.libraryFolder.refusals.clash.otherLocation', vars);
    case 'listed': return t('projectSettings.libraryFolder.refusals.clash.otherListed', vars);
    case 'repository': return t('projectSettings.libraryFolder.refusals.clash.otherRepository', vars);
    case 'extra': return t('projectSettings.libraryFolder.refusals.clash.otherExtra', vars);
  }
}

/* A refused Save's line under the row. Exported for the contract's test,
   which reads each overlap refusal the sidecar sends through it. */
export function refusalText({ t, refusal }: { t: Translate; refusal: LibraryFolderRefused }): string {
  switch (refusal.error) {
    case 'library_folder_not_found': return t('projectSettings.libraryFolder.refusals.notFound');
    case 'library_folder_link': return t('projectSettings.libraryFolder.refusals.link');
    case 'library_folder_data_folder': return t('projectSettings.libraryFolder.refusals.dataFolder');
    case 'library_folder_worktrees_folder': return t('projectSettings.libraryFolder.refusals.worktreesFolder');
    case 'library_folder_memory_folder': return t('projectSettings.libraryFolder.refusals.memoryFolder');
    case 'library_folder_agent_config': return t('projectSettings.libraryFolder.refusals.agentConfig');
    case 'library_folder_project_folder':
    case 'library_folder_in_use':
      return clashText({ t, refusal });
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
    case 'library_folder_project_pages_changed':
      return t('projectSettings.libraryFolder.refusals.projectPagesChanged', { path: refusal.path });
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

/* A failed run's reason as a refusal the row can word. The run carries only
   the code, so a code that names a limit takes the setting's, and one that
   names a folder or a path reads as an error no refusal names. */
function runRefusal({ reason, saved }: { reason: LibraryFolderRefusal; saved: ProjectLibraryFolder }): LibraryFolderRefused | null {
  switch (reason) {
    case 'library_folder_too_large': return { error: reason, limit: saved.file_limit };
    case 'library_folder_too_many_entries': return { error: reason, limit: saved.entry_limit };
    case 'library_folder_project_folder':
    case 'library_folder_in_use':
    case 'library_folder_file_exists':
    case 'library_folder_page_file_unkept':
    case 'library_folder_image_exists':
    case 'library_folder_project_pages_changed':
      return null;
    default:
      return { error: reason };
  }
}

/* The line for a run that stopped on an error: where it stopped, how far it
   got, and why, in the saved row's words for a Look's refusal, since the
   folder was saved before any run could fail. */
function stoppedText({ t, run, saved }: { t: TFunction; run: FailedRun; saved: ProjectLibraryFolder }): string {
  const refusal = run.reason === null ? null : runRefusal({ reason: run.reason, saved });
  const vars = {
    phase: run.failed_in, listed: run.listed, total: run.total,
    reason: refusal === null ? t('projectSettings.libraryFolder.run.unnamed') : lookRefusalText({ t, refusal }),
  };
  if (run.kind === 'save') {
    return run.total === null
      ? t('projectSettings.libraryFolder.run.saveStoppedSoFar', vars)
      : t('projectSettings.libraryFolder.run.saveStopped', vars);
  }
  return run.total === null
    ? t('projectSettings.libraryFolder.run.listingStoppedSoFar', vars)
    : t('projectSettings.libraryFolder.run.listingStopped', vars);
}

function progressText({ t, run }: { t: TFunction; run: GoingRun }): string {
  switch (run.phase) {
    case 'finding': return t('projectSettings.libraryFolder.run.finding', { found: run.found });
    case 'listing': return t('projectSettings.libraryFolder.run.listing', { done: run.done, total: run.total });
    case 'watches': return t('projectSettings.libraryFolder.run.watches');
  }
}

/* The line under the folder while a run goes. It is plain text, not a live
   region, so a screen reader isn't interrupted at every read. */
function RunProgressLine({ run }: { run: GoingRun }) {
  const { t } = useTranslation('factory');
  return <p className={LINE}>{progressText({ t, run })}</p>;
}

function WarningLine({ children }: { children: ReactNode }) {
  return <p className={`${ICON_LINE} text-warning-text`}>
    <Icon of={TriangleAlert} size={14} className="mt-px shrink-0" />
    <span>{children}</span>
  </p>;
}

/* Why a listing skipped a file. The size limit is the one the count line
   names. */
function skipReasonText({ t, reason, limit }: { t: TFunction; reason: LibrarySkipReason; limit: string }): string {
  switch (reason) {
    case 'too_large': return t('projectSettings.libraryFolder.skipped.reasons.tooLarge', { limit });
    case 'not_utf8': return t('projectSettings.libraryFolder.skipped.reasons.notUtf8');
    case 'unreadable': return t('projectSettings.libraryFolder.skipped.reasons.unreadable');
    case 'name': return t('projectSettings.libraryFolder.skipped.reasons.name');
  }
}

/* A skipped file's path, as code, and why it wasn't listed. The translation
   places the two, so each locale keeps its own order. */
function SkippedFileLine({ file, limit }: { file: SkippedFile; limit: string }) {
  const { t } = useTranslation('factory');
  const reason = skipReasonText({ t, reason: file.reason, limit });
  return <li className="m-0 text-xs text-ink-3">
    {withTextSlot(t('projectSettings.libraryFolder.skipped.file', { path: TEXT_SLOT, reason }), <code className={PATH}>{file.path}</code>)}
  </li>;
}

/* Every skipped file the listing's answer names, and how many more it
   counted than it named. It opens over Project settings, so Close, Esc and
   the X close only this dialog. */
function SkippedFilesDialog({ open, skipped, limit, onClose }: {
  open: boolean;
  skipped: Skipped;
  limit: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const unnamed = skipped.unlisted_files - skipped.skipped_files.length;
  return <Modal open={open} onClose={onClose} size="sm" labelledBy={titleId}>
    <ModalHeader id={titleId} title={t('projectSettings.libraryFolder.skipped.title')} onClose={onClose} />
    <ModalBody>
      <ul className="m-0 grid list-none gap-1 p-0">
        {skipped.skipped_files.map((file) => <SkippedFileLine key={file.path} file={file} limit={limit} />)}
      </ul>
      {unnamed > 0 && <p className="m-0 mt-2 text-xs text-ink-3">{t('projectSettings.libraryFolder.skipped.more', { count: unnamed })}</p>}
    </ModalBody>
    <ModalFooter cancel={<Button variant="subtle" onClick={onClose}>{t('projectSettings.libraryFolder.skipped.close')}</Button>} />
  </Modal>;
}

/* The lines under the row for the files and folders a listing skipped, each
   only while its count is above 0. The files' line names the first
   SKIPPED_SHOWN files the answer lists under its count, each with its reason,
   and Show all opens the rest in a dialog. An answer from a sidecar that
   names no file keeps the sentence that gives every reason. The page size
   limit is the one a page's file view names (useReadOnlyReason in
   ../library/PageFileLines.tsx). */
function SkippedLines({ skipped }: { skipped: Skipped }) {
  const { t } = useTranslation('factory');
  const [showingAll, setShowingAll] = useState(false);
  const limit = formatMegabytes(LIBRARY_MAX_BODY_BYTES, 1024 * 1024, currentLocale());
  const { unlisted_files: unlisted, skipped_files: files } = skipped;
  const named = unlisted > 0 && files.length > 0;
  return <>
    {unlisted > 0 && <WarningLine>
      {named
        ? t('projectSettings.libraryFolder.unlistedCount', { count: unlisted })
        : t('projectSettings.libraryFolder.unlistedFiles', { count: unlisted, limit })}
    </WarningLine>}
    {named && <div className="pl-5">
      <ul className="m-0 mt-0.5 grid list-none gap-0.5 p-0">
        {files.slice(0, SKIPPED_SHOWN).map((file) => <SkippedFileLine key={file.path} file={file} limit={limit} />)}
      </ul>
      {unlisted > SKIPPED_SHOWN && <button type="button" className={`${TEXT_BUTTON} mt-1`} onClick={() => setShowingAll(true)}>
        {t('projectSettings.libraryFolder.skipped.showAll', { count: unlisted })}
      </button>}
      <SkippedFilesDialog open={showingAll} skipped={skipped} limit={limit} onClose={() => setShowingAll(false)} />
    </div>}
    {skipped.unread_folders > 0 && <WarningLine>
      {t('projectSettings.libraryFolder.unreadFolders', { count: skipped.unread_folders })}
    </WarningLine>}
  </>;
}

/* A line for each file a Save made the project's page, from the saved
   setting, so it shows again whenever Project settings opens. */
function ProjectPageFileLines({ saved }: { saved: ProjectLibraryFolder }) {
  const { t } = useTranslation('factory');
  const kindName = useKindName();
  return <>{saved.project_page_files.map((file) => <p key={file.path} className={LINE}>
    {t('projectSettings.libraryFolder.pages.made', { path: file.path, kind: kindName(file.kind) })}
  </p>)}</>;
}

/* The line under the row while the dialog's Save changes found a picked
   folder unsaved, in a field error's type and color. Each new ask scrolls it
   into the dialog's view, since the row may sit below a short dialog's
   fold. */
function UnsavedLine({ id, asked }: { id: string; asked: number }) {
  const { t } = useTranslation('factory');
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { line.current?.scrollIntoView?.({ block: 'nearest' }); }, [asked]);
  return <p ref={line} id={id} role="alert" className={`${ICON_LINE} text-danger-text`}>
    <Icon of={CircleAlert} size={14} className="mt-px shrink-0" />
    <span>{t('projectSettings.libraryFolder.saveFirst')}</span>
  </p>;
}

/* An error line under the row, in a field error's type and color
   (Field.tsx). The button the error is about names it by `id`. */
function ErrorLine({ id, children }: { id: string; children: ReactNode }) {
  return <p id={id} role="alert" className={`${ICON_LINE} text-danger-text`}>
    <Icon of={CircleAlert} size={14} className="mt-px shrink-0" />
    <span>{children}</span>
  </p>;
}

function ProblemLine({ id, problem }: { id: string; problem: Problem }) {
  const { t } = useTranslation('factory');
  return <ErrorLine id={id}>
    {problem.action === 'pick'
      ? t('code:projectResources.errors.chooseFolder')
      : failureText({ t, action: problem.action, failure: problem.failure })}
  </ErrorLine>;
}

/*
 * The Library folder row in a project's Factory settings. By default the
 * project keeps its pages in Cowork's data folder. Change folder… picks a
 * folder the user keeps, and the row says the choice is final. The row's own
 * Save folder… asks first in a dialog, and only that dialog's Save folder
 * saves it: desktop main checks it against the agent config folders the login
 * shell names, and the sidecar copies the project's earlier pages into it and
 * lists its Markdown files as pages. Before the dialog opens, the row asks the
 * sidecar's plan which of the folder's own README.md, context.md, state.md
 * and log.md the Save may make the project's pages, and the dialog lists
 * each one to make or keep (LibraryFolderProjectPageFiles). The Save sends
 * the files the person chose to make, and the saved row names each one. A
 * plan refused or failed reads as a Save's would. The Save answers once the
 * folder is saved, and the sidecar lists it in a run of its own. While the
 * Save waits for its answer, a Look waits for its listing, or the setting
 * shows a run going, the row reads the setting every RUN_POLL_MS, shows the
 * run's progress under the folder, and keeps Save folder… and Look for new
 * files off. A run the row watched says how many files it listed when it
 * ends, or where it stopped and why when it fails. Once saved, the folder
 * can't change here, and Look for new files lists it again. A refusal keeps the
 * picked folder, says why on the row, and leaves Save folder… on. An overlap
 * refusal, library_folder_project_folder or library_folder_in_use, also turns
 * the dialog's Save changes off (onOverlapRefused) until the person picks
 * another folder, the pick drops, or they change this project's folders or
 * repositories in the dialog (useLibraryFolderOverlap). A refusal because
 * the project already has a folder instead drops the pick, reads the setting
 * again, and shows that folder with the refusal's line. Save and Look for
 * new files keep focus while they run. When the control that holds focus
 * leaves, as Save folder… does once the folder is saved and Try again does
 * while the setting is read again, focus moves to the first control the row
 * draws next. Focus in the Save dialog counts as focus in the row, since the
 * dialog's Save folder starts the Save and a quick answer can come before the
 * closed dialog gives focus back to the row. A Save or a Look whose listing skipped files or folders it
 * couldn't read says how many, and names the skipped files with their reasons. While a picked folder is unsaved, the
 * dialog's own Save changes leaves it to this row (pendingRef).
 */
export function FactoryProjectLibraryFolderRow({ projectId, projectName, disabled, pendingRef, onOverlapRefused }: {
  projectId: string;
  /* The project's name, for the dialog's line on a page that stays. */
  projectName: string;
  disabled?: boolean;
  pendingRef?: PendingLibraryFolder;
  /* Called with true when the row shows an overlap refusal for its picked
     folder, and with false when it stops or the row unmounts. */
  onOverlapRefused?: (refused: boolean) => void;
}) {
  const { t } = useTranslation('factory');
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState<'planning' | 'saving' | 'looking' | null>(null);
  /* Open while the dialog asks before the Save. */
  const [confirming, setConfirming] = useState(false);
  /* The plan the open dialog shows, and the person's choice for each file. */
  const [plan, setPlan] = useState<Plan | null>(null);
  const [choices, setChoices] = useState<ProjectPageChoices>({});
  const [runs, dispatchRun] = useReducer(runViewAfter, NO_RUN);
  const [problem, setProblem] = useState<Problem | null>(null);
  /* How many times the dialog's Save changes found the picked folder
     unsaved, until the next pick or Save. Above 0, the row says so while the
     folder is still picked. */
  const [unsavedAsks, setUnsavedAsks] = useState(0);
  const problemId = useId();
  const unsavedId = useId();
  const finalId = useId();
  const stoppedId = useId();
  const controls = useRef<HTMLDivElement>(null);
  /* The row's Save folder…, where focus goes back when the dialog closes. */
  const saveButton = useRef<HTMLButtonElement>(null);
  /* The Save dialog's content, which sits outside the row's DOM. */
  const saveDialog = useRef<HTMLDivElement>(null);
  /* Set from the dialog's Save folder until that Save ends, so a second click
     or Enter before the dialog closes sends no second Save. */
  const confirmed = useRef(false);
  /* Set when a control in the row held focus as the row moved to a state
     that draws other controls, so focus moves to the first control the row
     draws once the setting is read. */
  const refocus = useRef(false);
  const keepFocusInRow = () => {
    const active = document.activeElement;
    refocus.current = [controls.current, saveDialog.current].some((area) => area?.contains(active) ?? false);
  };

  /* Takes a read's, a Save's or a Look's answer, unless it is older than the
     setting the row holds (olderThan). */
  const takeAnswer = (folder: ProjectLibraryFolder, own: boolean) => {
    setLoaded((current) => (current.kind === 'read' && olderThan(folder, current.saved) ? current : { kind: 'read', saved: folder }));
    dispatchRun({ kind: 'answer', run: folder.run, own });
  };
  const takeRead = useEffectEvent((folder: ProjectLibraryFolder) => takeAnswer(folder, false));

  useEffect(() => {
    const controller = new AbortController();
    readLibraryFolder({ projectId, signal: controller.signal }).then(
      (saved) => { if (!controller.signal.aborted) takeRead(saved); },
      (error: unknown) => { if (!controller.signal.aborted) setLoaded({ kind: 'unread', failure: libraryFolderFailure(error) }); },
    );
    return () => controller.abort();
  }, [projectId, attempt]);

  const saved = loaded.kind === 'read' ? loaded.saved : null;
  const run = saved?.run ?? null;
  const going = busy === 'saving' || busy === 'looking' || (run !== null && runGoes(run));
  /* Reads the setting every RUN_POLL_MS while a run goes, each read once the
     last one answered. A failed read keeps the last answer, and the next one
     goes at the same interval. */
  useEffect(() => {
    if (!going) return undefined;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const readLater = () => {
      timer = setTimeout(() => {
        readLibraryFolder({ projectId, signal: controller.signal }).then(
          (folder) => { if (!controller.signal.aborted) takeRead(folder); },
          () => undefined,
        ).finally(() => { if (!controller.signal.aborted) readLater(); });
      }, RUN_POLL_MS);
    };
    readLater();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [going, projectId]);

  useEffect(() => {
    if (!pendingRef) return undefined;
    pendingRef.current = picked === null ? null : () => setUnsavedAsks((asks) => asks + 1);
    return () => { pendingRef.current = null; };
  }, [pendingRef, picked]);

  const overlapRefused = picked !== null && problem?.action === 'save' && problem.failure.kind === 'refused'
    && (problem.failure.refusal.error === 'library_folder_project_folder' || problem.failure.refusal.error === 'library_folder_in_use');
  useEffect(() => {
    if (!overlapRefused || !onOverlapRefused) return undefined;
    onOverlapRefused(true);
    return () => onOverlapRefused(false);
  }, [overlapRefused, onOverlapRefused]);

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
        setUnsavedAsks(0);
      } else if (!result.cancelled) {
        setProblem({ action: 'pick' });
      }
    } catch {
      setProblem({ action: 'pick' });
    }
  };

  /* A Save refused because the project already has a folder drops the pick
     and reads the setting again, to show that folder. The refusal's line
     stays while the row reads. */
  const saveFailed = (failure: LibraryFolderFailure) => {
    setProblem({ action: 'save', failure });
    if (failure.kind === 'refused' && failure.refusal.error === 'library_folder_already_set') {
      keepFocusInRow();
      setPicked(null);
      readAgain();
    }
  };

  /* Save folder…: asks the sidecar's plan for the picked folder, then opens
     the dialog with the folder's own files it offers, each on its default
     choice. The plan reads the folder and writes nothing; desktop main's
     check stays with the dialog's Save. */
  const confirm = async ({ folder }: { folder: string }) => {
    setBusy('planning');
    setProblem(null);
    setUnsavedAsks(0);
    try {
      const { project_page_files: offers } = await planLibraryFolder({ projectId, folder });
      /* The dialog takes focus onto its Save folder, which can't be undone,
         so it opens only while the person is still at the row. A plan that
         answers after they moved on opens nothing, and the next Save
         folder… asks again. */
      const active = document.activeElement;
      if (active !== null && active !== document.body && !controls.current?.contains(active)) return;
      setPlan({ folder, offers });
      setChoices(defaultChoices(offers));
      setConfirming(true);
    } catch (error) {
      saveFailed(libraryFolderFailure(error));
    } finally {
      setBusy(null);
    }
  };

  const save = async ({ folder, handOver }: { folder: string; handOver: ReturnType<typeof handOverOf> }) => {
    setBusy('saving');
    setProblem(null);
    setUnsavedAsks(0);
    dispatchRun({ kind: 'starts' });
    try {
      /* Desktop main first checks the folder against the agent config
         folders the login shell names, which the sidecar's own check can't
         see. Its refusal reads as the sidecar's would, and no Save goes. A
         shell whose preload predates the check, which an updated renderer
         can run on, answers null, as NO_FACTORY_LAUNCH's stub does
         (src/renderer/platform/factory-launch.ts). The Save then goes, and
         the sidecar's own check against its own environment decides it
         (_refuse_overlaps in cowork-server's cowork/factory/library_folder.py).
         That shell's launcher has no Library folder stop either, so refusing
         the Save there would block every Library folder and guard no
         launch. */
      const refused = await factoryLaunch.checkLibraryFolder?.(folder) ?? null;
      if (refused !== null) {
        setProblem({ action: 'save', failure: { kind: 'refused', refusal: { error: refused } } });
        return;
      }
      const answer = await saveLibraryFolder({ projectId, folder, handOver });
      keepFocusInRow();
      takeAnswer(answer, true);
      setPicked(null);
    } catch (error) {
      /* Such as a folder an earlier Save saved after the row read the
         setting, or a file that changed while the dialog was open, which
         the next Save folder… plans again. */
      saveFailed(libraryFolderFailure(error));
    } finally {
      confirmed.current = false;
      setPlan(null);
      setBusy(null);
    }
  };

  const saveConfirmed = (folder: string) => {
    if (confirmed.current || plan?.folder !== folder) return;
    confirmed.current = true;
    setConfirming(false);
    void save({ folder, handOver: handOverOf(plan.offers, choices) });
  };

  const look = async () => {
    setBusy('looking');
    setProblem(null);
    dispatchRun({ kind: 'starts' });
    try {
      /* The answer's count is 0 when another run went, so the row reads
         what the Look listed from its run. */
      takeAnswer(await lookForNewFiles({ projectId }), true);
    } catch (error) {
      setProblem({ action: 'look', failure: libraryFolderFailure(error) });
    } finally {
      setBusy(null);
    }
  };

  const rowTitle = t('projectSettings.libraryFolder.title');
  /* A button's visible label with the row's title, a name that tells it from
     the card's other buttons with that label: the memory folder and Worktrees
     rows' Change folder… and Try again, and the Saving… that Project settings'
     own Save shows while it saves. */
  const named = (label: string) => label + ' · ' + rowTitle;
  const saveLabel = busy === 'saving' ? t('code:projectSettings.saving') : t('projectSettings.libraryFolder.save');

  let status: ReactNode = null;
  if (loaded.kind === 'loading') status = <p className={LINE}>{t('projectSettings.libraryFolder.loading')}</p>;
  else if (loaded.kind === 'unread') status = <p className={LINE}>{failureText({ t, action: 'read', failure: loaded.failure })}</p>;
  else if (loaded.saved.folder !== null && loaded.saved.over_limit !== null) {
    status = <WarningLine>{overLimitText({ t, over: loaded.saved.over_limit, saved: loaded.saved })}</WarningLine>;
  } else if (runs.listed !== null) status = <p className={LINE}>{t('projectSettings.libraryFolder.listed', { count: runs.listed })}</p>;

  /* Closing cannot cancel a Save already in flight. Never promise to discard it. */
  const unsaved = picked !== null && busy !== 'saving' && unsavedAsks > 0;
  /* Until the folder is saved, the row says a saved folder is final. */
  const final = saved?.folder === null && picked !== null;
  /* Save folder… names the line that the choice is final, the refusal of its
     last Save and the unsaved line. */
  const saveDescription = [final ? finalId : null, problem?.action === 'save' ? problemId : null, unsaved ? unsavedId : null]
    .filter((id) => id !== null).join(' ') || undefined;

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
      {picked !== null && <Button ref={saveButton} size="sm" variant="primary" disabled={disabled || busy !== null || going} focusableWhenDisabled
        aria-label={named(saveLabel)} aria-describedby={saveDescription} aria-busy={busy === 'planning' || undefined}
        onClick={() => void confirm({ folder: picked })}>
        {saveLabel}
      </Button>}
    </>;
  } else if (saved) {
    /* Every problem the saved row shows is about its folder: a Look's, a
       Save refused because the project already had this folder, or a run
       that stopped. */
    const lookDescription = [problem ? problemId : null, runs.stopped ? stoppedId : null]
      .filter((id) => id !== null).join(' ') || undefined;
    actions = <Button size="sm" disabled={disabled || busy !== null || going} focusableWhenDisabled
      aria-describedby={lookDescription} onClick={() => void look()}>
      {busy === 'looking' ? t('projectSettings.libraryFolder.looking') : t('projectSettings.libraryFolder.look')}
    </Button>;
  }

  /* One layout for every state, so the live region and the error line stay
     the same elements while the row reads the setting again. The controls
     keep a 300 px column at the row's right edge, so the lines wrap at one
     width in every state. Each button keeps its label on one line, and where
     two don't fit side by side the second goes under the first. */
  return <div className="flex items-center py-3">
    <div className="min-w-0 flex-1">
      <strong className="block font-body text-sm leading-6 text-ink">{rowTitle}</strong>
      {saved && <FolderLine folder={picked ?? saved.folder} />}
      {run !== null && runGoes(run) && <RunProgressLine run={run} />}
      {saved && saved.folder !== null && <ProjectPageFileLines saved={saved} />}
      {saved && saved.folder !== null && <p className={LINE}>{t('projectSettings.libraryFolder.hint')}</p>}
      {final && <p id={finalId} className={LINE}>{t('projectSettings.libraryFolder.final')}</p>}
      {/* The live region stays in the document, so the read's progress, a
          Save's or a Look's count, the over-limit line and the skipped files'
          lines are read out when they change. */}
      <div role="status">{status}{runs.skipped && <SkippedLines skipped={runs.skipped} />}</div>
      {saved && runs.stopped && <ErrorLine id={stoppedId}>{stoppedText({ t, run: runs.stopped, saved })}</ErrorLine>}
      {problem && <ProblemLine id={problemId} problem={problem} />}
      {unsaved && <UnsavedLine id={unsavedId} asked={unsavedAsks} />}
    </div>
    <div ref={controls} className="flex basis-[300px] flex-wrap items-center justify-end gap-1.5 [&>*]:whitespace-nowrap">{actions}</div>
    <LibraryFolderSaveDialog open={confirming} folder={picked} finalFocus={saveButton} contentRef={saveDialog}
      onSave={() => { if (picked !== null) saveConfirmed(picked); }} onClose={() => { setConfirming(false); setPlan(null); }}>
      {plan && <LibraryFolderProjectPageFiles offers={plan.offers} choices={choices} projectName={projectName}
        onChoose={(path, choice) => setChoices((current) => ({ ...current, [path]: choice }))} />}
    </LibraryFolderSaveDialog>
  </div>;
}
