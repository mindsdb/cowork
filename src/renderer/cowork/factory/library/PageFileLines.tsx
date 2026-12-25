import { useCallback, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import { LIBRARY_MAX_BODY_BYTES, LIBRARY_WATCH_ENTRY_LIMIT } from '../../../../shared/factory-contract';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { useConfirm } from '../../components/ConfirmModal';
import { LoadError } from './LoadError';
import {
  restoreFile, type FileRestore, type FileRestoreResult, type PageDetail, type PageFileState, type PageSummary, type UnkeptFileState,
  type WatcherStopped,
} from './pages';
import { formatMegabytes } from './sourcePages';

/* How a Restore file request ended when it didn't write the file: `failed`
   for a refusal or a lost answer, `changed` for the sidecar's `file_changed`. */
export type FileRestoreOutcome = 'failed' | 'changed';

/* Restore file requests, and how each page's last request ended when it
   didn't write the file. `onWritten` runs after every answer the sidecar
   gave about the file, so the caller reads the list or the page again: it
   wrote the file, kept the file's text as a new version, or found the file
   holding something Cowork can't keep (`file_state_changed`). `restore`
   resolves to that answer, or to null when the request failed. A page that
   reads again after `file_state_changed` shows its reason and its confirm.
   The list has no line for such a file, so it opens the page. */
export function useFileRestore(onWritten: () => void) {
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, { page: PageSummary; outcome: FileRestoreOutcome }>>(
    () => new Map());
  const restore = useCallback(async (page: PageSummary, request?: FileRestore): Promise<FileRestoreResult | null> => {
    const id = page.page_id;
    setBusy(ids => new Set(ids).add(id));
    setOutcomes(rows => {
      const next = new Map(rows);
      next.delete(id);
      return next;
    });
    let result: FileRestoreResult | null = null;
    let outcome: FileRestoreOutcome | null = null;
    try {
      result = await restoreFile(id, request);
      if (result === 'file_changed') outcome = 'changed';
    } catch {
      outcome = 'failed';
    }
    setBusy(ids => {
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
    if (outcome) {
      const ended = { page, outcome };
      setOutcomes(rows => new Map(rows).set(id, ended));
    }
    if (outcome !== 'failed') onWritten();
    return result;
  }, [onWritten]);
  /* Forgets how the page's last request ended, so its line goes. */
  const dismiss = useCallback((pageId: string) => {
    setOutcomes(rows => {
      if (!rows.has(pageId)) return rows;
      const next = new Map(rows);
      next.delete(pageId);
      return next;
    });
  }, []);
  return { busy, outcomes, restore, dismiss };
}

/* Whether a Restore file outcome still shows. A failed request shows only
   while the page's file still needs restoring, since only then can its Retry
   help: a page that left the list, or whose file came back, has nothing to
   retry. A `changed` line shows until the user dismisses it. */
export function showsFileOutcome(outcome: FileRestoreOutcome, needsFile: boolean): boolean {
  return outcome === 'changed' || needsFile;
}

/* Why a page shows its last version read-only: its file holds something no
   version can keep. Null for a file that is there and readable, or missing. */
export function useReadOnlyReason(state: PageFileState | null | undefined): string | null {
  const { t } = useTranslation('factoryLibrary');
  if (state === 'not_text') return t('file.notText');
  if (state === 'unreadable') return t('file.unreadable');
  if (state === 'link') return t('file.link');
  if (state === 'too_large') {
    return t('file.tooLarge', { limit: formatMegabytes(LIBRARY_MAX_BODY_BYTES, 1024 * 1024, currentLocale()) });
  }
  return null;
}

/* Each refused first read's words, as the ask cards word the same
   refusals: the reason, and what to do so the page opens. */
const FIRST_READ_REFUSALS: Readonly<Record<UnkeptFileState, string>> = {
  not_text: 'file.firstRead.notText',
  unreadable: 'file.firstRead.unreadable',
  link: 'file.firstRead.link',
  too_large: 'file.firstRead.tooLarge',
};

/* A page that has no version yet, whose first read the sidecar refused
   because Cowork can't keep its file as version 1. A read of the same file
   gets the same refusal, so the line offers no Retry: the person fixes the
   file and opens the page again, which reads it again. With no version to
   write back, the line offers no Restore file. */
export function FirstReadRefusedLine({ state }: { state: UnkeptFileState }) {
  const { t } = useTranslation('factoryLibrary');
  return <Alert variant="warning" role="status">
    {t(FIRST_READ_REFUSALS[state], { limit: formatMegabytes(LIBRARY_MAX_BODY_BYTES, 1024 * 1024, currentLocale()) })}
  </Alert>;
}

/* The stopped watch's folder, named relative to the project's Library
   folder, or the Library folder itself when the sidecar names it ".". */
export function WatcherStoppedNotice({ stopped }: { stopped: WatcherStopped }) {
  const { t } = useTranslation('factoryLibrary');
  const limit = LIBRARY_WATCH_ENTRY_LIMIT.toLocaleString(currentLocale());
  return <Alert variant="warning" role="status">
    {stopped.largest_folder === '.'
      ? t('watcherStoppedLibraryFolder', { limit })
      : t('watcherStopped', { folder: stopped.largest_folder, limit })}
  </Alert>;
}

interface MissingFileLineProps {
  /* The page's title, or empty when the open that showed the page didn't
     know it: the line then names no page. */
  title: string;
  /* Names the page on each button, for a list that holds several lines. */
  named?: boolean;
  /* Restore file, which writes the head version back to the file. Absent
     for a page with no version yet (head_version 0), which has nothing to
     write back. */
  restore?: { onClick: () => void; disabled: boolean };
  /* Archives the page. Absent for a kind the Library keeps. */
  onRemove?: () => void;
  removeDisabled?: boolean;
}

/* A page whose file is missing on disk, with Restore file and, for a kind
   the Library can let go, Remove from the Library. Restore file keeps focus
   while its request runs. */
export function MissingFileLine({ title, named, restore, onRemove, removeDisabled }: MissingFileLineProps) {
  const { t } = useTranslation('factoryLibrary');
  const label = (text: string) => named ? text + ' · ' + title : undefined;
  return <Alert variant="warning" role="status" actions={<>
    {restore && <Button size="sm" disabled={restore.disabled} focusableWhenDisabled aria-label={label(t('file.restore'))}
      onClick={restore.onClick}>{t('file.restore')}</Button>}
    {onRemove && <Button size="sm" variant="subtle" disabled={removeDisabled} aria-label={label(t('file.remove'))}
      onClick={onRemove}>{t('file.remove')}</Button>}
  </>}>{title ? t('file.missing', { title }) : t('file.missingUntitled')}</Alert>;
}

/* Up to this many pages whose files are missing, the list gives each its own
   line with Restore file. Past it, one line counts them. */
export const MISSING_LINES_UP_TO = 3;

/* How many pages' files, or how many images, are missing on disk, for a list
   that holds more of them than it gives a line each. Each page still shows its
   own line, with Restore file if it has a version, when it opens. */
export function MissingFilesLine({ count, images }: { count: number; images?: boolean }) {
  const { t } = useTranslation('factoryLibrary');
  return <Alert variant="warning" role="status">{t(images ? 'images.missingCount' : 'file.missingCount', { count })}</Alert>;
}

/* What a Restore file request that didn't write the file ended with. A
   `changed` line stays until its Dismiss. */
export function FileRestoreLine({ outcome, title, named, retry, onDismiss }: {
  outcome: FileRestoreOutcome;
  title: string;
  named?: boolean;
  retry?: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation('factoryLibrary');
  if (outcome === 'changed') {
    const dismiss = t('shell:ui.toast.dismiss');
    return <Alert role="status" title={named ? title : undefined}
      actions={<Button size="sm" variant="subtle" aria-label={named ? dismiss + ' · ' + title : undefined}
        onClick={onDismiss}>{dismiss}</Button>}>{t('file.changed')}</Alert>;
  }
  return <LoadError message={t('file.restoreFailed', { title })} retry={retry}
    retryLabel={named ? t('retry') + ' · ' + title : undefined} />;
}

interface PageFileLinesOptions {
  /* The page as the sidecar last read it, or null while it loads. */
  page: PageDetail | null;
  /* False while the sidecar is unreachable: Restore file waits. */
  connected: boolean;
  /* Reads the page again after a Restore file request the sidecar answered. */
  onRestored: () => void;
  /* Archives the page. Absent for a kind the Library keeps and for a work
     item's note, whose missing-file line shows Restore file alone. */
  onRemove?: () => void;
  removeDisabled?: boolean;
  /* Moves focus to the heading above the lines. */
  focusHeading: () => void;
}

export interface PageFileLines {
  /* The missing-file line, the read-only line and how the last Restore file
     ended, or null when the page shows none. */
  lines: ReactNode;
  /* The confirm before a Restore file that replaces what the file holds.
     The caller renders it whether or not a line shows. */
  confirmModal: ReactNode;
  /* Why the page shows its last version read-only, or null. */
  readOnlyReason: string | null;
}

/* Holds what had focus when an action started. Once that element leaves the
   document and focus has fallen to the body, `fallback` places it. */
export function useFocusFallback(fallback: () => void): MutableRefObject<Element | null> {
  const from = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const element = from.current;
    if (!element || element.isConnected) return;
    from.current = null;
    if (document.activeElement === document.body) fallback();
  });
  return from;
}

/* The lines a page shows above its text about its file. A missing file has
   nothing to lose, so Restore file writes it at once. A file that holds
   anything else asks first, since its content is lost. Once the line whose
   button had focus is gone, focus moves to the heading. */
export function usePageFileLines({
  page, connected, onRestored, onRemove, removeDisabled, focusHeading,
}: PageFileLinesOptions): PageFileLines {
  const { t } = useTranslation('factoryLibrary');
  const files = useFileRestore(onRestored);
  const [confirm, confirmModal] = useConfirm();
  const readOnlyReason = useReadOnlyReason(page?.file_state);
  /* What had focus when the last Restore file started: its button, or the
     Retry of a failed one. */
  const restoredFromRef = useFocusFallback(focusHeading);
  if (!page) return { lines: null, confirmModal, readOnlyReason };
  const shown = page;
  async function restoreReadOnlyFile() {
    const restore = await confirm({
      title: t('file.confirmTitle'), message: t('file.confirmBody', { version: shown.version }),
      confirmLabel: t('file.restore'), cancelLabel: t('file.cancel'),
    });
    /* The confirm's own button takes focus as it opens, so the closing
       dialog has nothing outside it to hand focus back to. */
    const from = restoredFromRef.current;
    if (from instanceof HTMLElement && from.isConnected && document.activeElement === document.body) from.focus();
    if (restore) await files.restore(shown, { confirmed: true });
  }
  const missing = shown.file_state === 'missing';
  function restoreShownFile() {
    restoredFromRef.current = document.activeElement;
    void (missing ? files.restore(shown) : restoreReadOnlyFile());
  }
  const restoreDisabled = !connected || files.busy.has(shown.page_id);
  const needsFile = missing || readOnlyReason !== null;
  const ended = files.outcomes.get(shown.page_id);
  const outcome = ended && showsFileOutcome(ended.outcome, needsFile) ? ended.outcome : null;
  /* An outcome that stops showing goes, so a file that goes missing again
     later shows no old failure. */
  if (ended && !outcome) files.dismiss(shown.page_id);
  const missingLine = missing && <MissingFileLine title={shown.title}
    restore={{ onClick: restoreShownFile, disabled: restoreDisabled }} onRemove={onRemove} removeDisabled={removeDisabled} />;
  /* The line names only the reason, as the canvas draws it. */
  const readOnlyLine = readOnlyReason && <Alert variant="warning" role="status"
    actions={<Button size="sm" disabled={restoreDisabled} focusableWhenDisabled onClick={restoreShownFile}>
      {t('file.restore')}</Button>}>
    {readOnlyReason}</Alert>;
  /* Retry runs only while no request runs. Dismiss takes its own button
     away, so focus moves to the heading. */
  const outcomeLine = outcome && <FileRestoreLine outcome={outcome} title={shown.title}
    retry={restoreDisabled ? undefined : restoreShownFile}
    onDismiss={() => { focusHeading(); files.dismiss(shown.page_id); }} />;
  const lines = missingLine || readOnlyLine || outcomeLine ? <>{missingLine}{readOnlyLine}{outcomeLine}</> : null;
  return { lines, confirmModal, readOnlyReason };
}
