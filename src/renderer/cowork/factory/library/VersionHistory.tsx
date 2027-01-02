import { useId, useRef, useState, type RefObject } from 'react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { MoreMenu } from '../../components/ui/MoreMenu';
import Modal from '../../components/ui/Modal';
import { dateTitle } from '../inbox/inboxLabels';
import { useNow } from '../inbox/useNow';
import { StaleBar } from '../StaleBar';
import { refusedFileState, restoreVersion, type PageFileState } from './pages';
import { useReadOnlyReason } from './PageFileLines';
import { clockTime, useVersionLabels } from './versionLabels';
import type { VersionList } from './useVersionList';
import type { VersionEntry } from './versionEntries';
import { saveFailure, type SaveFailure } from './usePageSave';

/* The refusals of a restore the dialog names by the reasons the page bar
   gives a save: the page's folder is read-only, the disk is full, or
   another process holds the Library's store. */
const RESTORE_REASONS: ReadonlySet<SaveFailure> = new Set(['page_file_read_only', 'disk_full', 'store_busy']);

export interface VersionHistoryProps {
  pageId: string;
  headVersion: number;
  /* The page's versions, as useVersionList reads them for the page. */
  list: VersionList;
  /* False while the sidecar is unreachable: the list keeps what it last
     loaded and holds Restore back. */
  connected: boolean;
  /* Why the page shows its last version read-only, or null. While it is set,
     the list holds Restore back and shows the reason in its place, since
     the sidecar's version restore route answers 409 for a file no version
     can keep. */
  readOnlyReason: string | null;
  /* The page's writer, which saved its own `session` versions and sees a
     restore the next time it reads or saves the page. */
  agent: string | null;
  /* The writer's session. A `session` version another session saved names
     that session's agent. */
  writerSessionId: string | null;
  /* The version an open edit's draft started from, whose entry the list
     marks "You · your edit starts here" (`byline` in versionLabels.ts).
     Absent while the page shows in Read. */
  editBase?: number;
  /* Opens the diff of two versions, the older first. */
  onCompare: (before: number, after: number) => void;
  /* Opens the text of an earlier version. Absent: the list offers no Open. */
  onOpen?: (version: number) => void;
  /* A restore saved a new head: the page reads it again. */
  onRestored: () => void;
  /* The page's file held a restore back, as it changed after the page
     opened: the page reads its file state again. */
  onFileRefused: () => void;
  /* Where focus goes once a restore, or a refusal that shows the page's
     read-only reason, took away the button that opened its dialog. */
  restoreFocus: RefObject<HTMLElement | null>;
}

const rowClass = 'grid w-full gap-0.5 rounded-[9px] border border-solid border-line bg-surface px-3 py-[9px] text-left font-body';

/* The page's history, newest first, with each run of the user's saves as one
   entry that stands for the run's latest version. Under the list, the picked
   run offers the diff of what the user typed in it, and a picked entry other
   than the newest offers a diff against the head, its text, and a restore.
   The newest entry is the head, so it can be picked only when it is a run. */
export function VersionHistory({
  pageId, headVersion, list, connected, readOnlyReason, agent, writerSessionId, editBase, onCompare, onOpen, onRestored,
  onFileRefused, restoreFocus,
}: VersionHistoryProps) {
  const { t } = useTranslation('factoryLibrary');
  const labels = useVersionLabels({ agent, writerSessionId, editBase });
  const { entries, loadedAt, failed, reload } = list;
  /* The picked entry by its key, so a run stays picked while it grows. */
  const [selected, setSelected] = useState<{ pageId: string; first: number } | null>(null);
  const [confirming, setConfirming] = useState<{ pageId: string; version: number } | null>(null);
  const newest = entries?.[0];
  /* The head a restore lands on: the list's newest version, or the page's
     head when a save moved it before the list loaded again. */
  const liveHead = Math.max(newest?.version.version ?? 0, headVersion);
  const canPick = (entry: VersionEntry) => entry !== newest || entry.run !== null;
  const picked = selected?.pageId === pageId
    ? entries?.find(entry => entry.first === selected.first && canPick(entry)) : undefined;
  const now = useNow();
  /* A restore unmounts the button that opened the dialog, and so does a
     refusal once the page shows its read-only reason, so the closing dialog
     hands focus to `restoreFocus` instead. Cancel returns it to that
     button. */
  const restoreDone = useRef(false);
  const focusAfterConfirm = () => restoreDone.current ? restoreFocus.current : true;
  function confirm(version: number) {
    restoreDone.current = false;
    setConfirming({ pageId, version });
  }
  function restored() {
    restoreDone.current = true;
    setConfirming(null);
    setSelected(null);
    reload();
    onRestored();
  }
  function refused() {
    restoreDone.current = true;
    onFileRefused();
  }
  return <>
    {!connected && entries && loadedAt !== null && <>
      <StaleBar>{t('history.reconnecting', { time: clockTime(loadedAt) })}</StaleBar>
      <p className="m-0 font-body text-[12px] leading-[18px] text-ink-3">{t('history.restoreWaits')}</p>
    </>}
    {failed ? <div role="alert" className="grid justify-items-start gap-2">
      <span className="font-body text-[12.5px] font-medium text-danger">{t('history.loadError')}</span>
      <Button size="sm" onClick={reload}>{t('retry')}</Button>
    </div>
      : !entries ? <Placeholder />
      /* A page whose first read the sidecar refused is still at version 0. */
      : !newest ? <p className="m-0 font-body text-[12.5px] text-ink-2">{t('history.empty')}</p>
      : <>
        <ol className="m-0 grid list-none gap-2 p-0">
          {entries.map(entry => {
            const { first, version } = entry;
            const row = <>
              <span className="flex items-baseline justify-between gap-2 text-[13px] text-ink">
                <span>{t('history.version', { version: version.version })}</span>
                <time dateTime={version.created_at} title={dateTitle(version.created_at, currentLocale())} className="shrink-0 text-[11.5px] text-ink-3">{labels.when(version, now)}</time>
              </span>
              <span className="break-words text-[12px] text-ink-3">{labels.byline(entry, entry === newest)}</span>
            </>;
            return <li key={first}>
              {!canPick(entry) ? <div className={rowClass}>{row}</div>
                : <button type="button" aria-pressed={picked === entry}
                  className={`${rowClass} cursor-pointer hover:bg-surface-2 aria-pressed:border-[color:color-mix(in_srgb,var(--accent)_45%,transparent)] aria-pressed:bg-surface-2`}
                  onClick={() => setSelected(picked === entry ? null : { pageId, first })}>{row}</button>}
            </li>;
          })}
        </ol>
        {picked && <div className="mt-1 flex items-center gap-1.5 [&>.btn]:whitespace-nowrap">
          <PickedActions picked={picked} head={picked === newest ? null : newest.version.version}
            connected={connected} readOnlyReason={readOnlyReason} onCompare={onCompare} onOpen={onOpen} onRestore={confirm} />
        </div>}
      </>}
    {confirming?.pageId === pageId && <RestoreConfirm pageId={pageId} version={confirming.version} head={liveHead}
      writer={agent} connected={connected} finalFocus={focusAfterConfirm} onCancel={() => setConfirming(null)}
      onRestored={restored} onFileRefused={refused} />}
  </>;
}

interface PickedActionsProps extends Pick<VersionHistoryProps, 'connected' | 'readOnlyReason' | 'onCompare' | 'onOpen'> {
  picked: VersionEntry;
  /* The head version, or null while the picked entry holds it. */
  head: number | null;
  onRestore: (version: number) => void;
}

/* What the picked entry offers: Compare and Restore, then its run's diff and
   its text in the ⋯ menu. The two labels are one word each, so the row keeps
   one line in the 330px side panel in every language, and each button's name
   says the rest, as "Restore version 7" does. The entry that holds the head
   has nothing to compare with it, open or restore, so its run's diff is its
   one button. */
function PickedActions({ picked, head, connected, readOnlyReason, onCompare, onOpen, onRestore }: PickedActionsProps) {
  const { t } = useTranslation('factoryLibrary');
  const { run, version: { version } } = picked;
  const showDiff = run && { label: t('edit.newer.showDiff'), onClick: () => onCompare(run.base_version, run.last_version) };
  const compare = t('history.compare');
  const restore = t('history.restore', { version });
  if (head === null) return showDiff && <Button size="sm" onClick={showDiff.onClick}>{showDiff.label}</Button>;
  return <>
    <Button size="sm" aria-label={compare} title={compare} onClick={() => onCompare(version, head)}>{t('history.compareShort')}</Button>
    {readOnlyReason ? <span className="min-w-0 font-body text-[12.5px] text-ink-2">
      {t('file.readOnly', { reason: readOnlyReason })}</span>
      : connected && <Button size="sm" aria-label={restore} title={restore} onClick={() => onRestore(version)}>{t('history.restoreShort')}</Button>}
    <MoreMenu items={[showDiff, onOpen && { label: t('pageView.openVersion', { version }), onClick: () => onOpen(version) }]} />
  </>;
}

function Placeholder() {
  const { t } = useTranslation('factoryLibrary');
  return <div className="grid gap-[7px]">
    <span role="status" className="sr-only">{t('history.loading')}</span>
    {[0, 1, 2].map(row => <span key={row} aria-hidden="true" data-testid="version-placeholder"
      className="h-[9px] w-3/4 rounded-[5px] bg-surface-3 animate-pulse" />)}
  </div>;
}

interface RestoreConfirmProps {
  pageId: string;
  version: number;
  /* The page's head now, which the restore names as its base. It moves when
     a save lands while the confirm is open. */
  head: number;
  writer: string | null;
  connected: boolean;
  /* Where focus goes when the dialog closes. */
  finalFocus: () => boolean | HTMLElement | null;
  onCancel: () => void;
  onRestored: () => void;
  /* The page's file held the restore back. */
  onFileRefused: () => void;
}

function RestoreConfirm({
  pageId, version, head, writer, connected, finalFocus, onCancel, onRestored, onFileRefused,
}: RestoreConfirmProps) {
  const { t } = useTranslation('factoryLibrary');
  const titleId = useId();
  const [restoring, setRestoring] = useState(false);
  const [failed, setFailed] = useState(false);
  /* The reason a refused restore names, which trying again may clear. */
  const [refusal, setRefusal] = useState<SaveFailure | null>(null);
  /* The file state a refusal named. Trying again can't help until the file
     changes, so the dialog shows why and holds Restore back. */
  const [refusedBy, setRefusedBy] = useState<PageFileState | null>(null);
  const refusedReason = useReadOnlyReason(refusedBy);
  /* One id for every try of this restore, so a try that got no answer and
     landed anyway answers the next try with the version it made. */
  const [restoreId] = useState(() => crypto.randomUUID());
  async function restore() {
    setRestoring(true);
    setFailed(false);
    setRefusal(null);
    try {
      await restoreVersion(pageId, version, head, restoreId);
    } catch (error) {
      setRestoring(false);
      const state = refusedFileState(error);
      const reason = saveFailure(error);
      if (state) {
        setRefusedBy(state);
        onFileRefused();
      } else if (RESTORE_REASONS.has(reason)) setRefusal(reason);
      else setFailed(true);
      return;
    }
    onRestored();
  }
  const outcome = { version, next: head + 1, writer };
  return <Modal open onClose={onCancel} size="sm" width="min(440px, 92vw)" labelledBy={titleId} finalFocus={finalFocus}
    closeOnBackdrop={!restoring} closeOnEsc={!restoring} backdropWhenNested>
    <div className="grid gap-3 p-5">
      <h2 id={titleId} className="m-0 font-body text-base font-semibold text-ink">{t('history.confirmTitle', { version })}</h2>
      <p className="m-0 font-body text-sm text-ink-2">
        {writer ? t('history.confirmBodyWriter', outcome) : t('history.confirmBody', outcome)}
      </p>
      {refusedReason && <Alert role="alert" variant="warning">{t('file.readOnly', { reason: refusedReason })}</Alert>}
      {failed && <Alert role="alert" variant="danger">{t('history.restoreFailed', { version })}</Alert>}
      {refusal && <Alert role="alert" variant="danger">
        {t('history.restoreRefused', { version, reason: t('edit.reasons.' + refusal) })}</Alert>}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel} disabled={restoring}>{t('history.cancel')}</Button>
        <Button variant="primary" onClick={restore} disabled={restoring || !connected || refusedReason !== null}>
          {t(restoring ? 'history.restoring' : 'history.confirm')}</Button>
      </div>
    </div>
  </Modal>;
}
