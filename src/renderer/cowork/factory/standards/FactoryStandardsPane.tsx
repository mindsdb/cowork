/*
 * Settings › Factory › Standards and learning. "Your standards" holds the
 * user's three standards, each loaded at every start by the agents its line
 * names: Edit and Import a file when there is none, else Edit, Re-import and
 * Clear. A standard's open "changed outside Cowork" card sits under its row.
 * "What agents learn" sets Memory mode, the same setting as Settings ›
 * Agent's, for Factory agents too. The last card sets the folder Claude Code
 * agents keep their auto memory in, in every Project that names none.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import './FactoryStandardsPane.css';

import { STANDARD_KINDS, STANDARD_MAX_BYTES, STANDARD_SOURCE_MAX_CHARS, type StandardSource } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { ConfirmModal } from '../../components/ConfirmModal';
import { utf8ByteLength, wellFormed } from '../../components/markdown/markdownEditorText';
import Button from '../../components/ui/Button';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { MemoryChangeCard } from '../asks/MemoryChangeCard';
import { askProjectionKey } from '../asks/types';
import { FOLDER_SLOT, FolderSettingRow } from '../FolderSettingRow';
import { isOpenStandardChange } from '../inbox/inboxModel';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { StandardDialog, type StandardDialogOpen } from './StandardDialog';
import { refusalNotice, saveNotice, StandardNoticeText, type StandardNotice } from './StandardNotice';
import { clearStandard, holdsText, listStandards, saveStandard, type Standard, type StandardKind } from './standardsApi';
import { useMemoryFolder } from './useMemoryFolder';

export type MemoryMode = 'autopilot' | 'copilot' | 'off';

/* Each mode's hint, as a key in the settings catalog. */
export type MemoryModeHints = Record<MemoryMode, string>;

interface FactoryStandardsPaneProps {
  /* Memory mode as Settings holds it. */
  memoryMode: MemoryMode;
  /* Each mode's hint: the set Settings › Agent shows too, which Settings
     picks by what the sidecar does (memoryModeHints). Only a sidecar that
     reports autopilot_saves gets the hint that Autopilot saves on its own. */
  hints: MemoryModeHints;
  /* Whether Autopilot and Copilot may be picked: the sidecar takes rule cards. */
  canEnableMemory: boolean;
  onMemoryModeChange: (mode: MemoryMode) => void;
  /* The setting's save status, as Settings draws it beside an auto-saved control. */
  memoryStatus?: ReactNode;
  /* The Factory Inbox, whose open "changed outside Cowork" cards on the
     standards show under their rows. Absent outside Factory. */
  inbox?: Pick<FactoryInbox, 'asks' | 'answer' | 'load'>;
}

/* The row's first two lines name the standard and the agents that load it.
   The third says whether they load this copy or a team source's. */
const ROW_KEYS: Record<StandardKind, { title: string; text: string }> = {
  coding: { title: 'standards.coding.title', text: 'standards.coding.text' },
  writing: { title: 'standards.writing.title', text: 'standards.writing.text' },
  review: { title: 'standards.review.title', text: 'standards.review.text' },
};

/* Where a version's text came from, other than an imported file, which the
   row names by the file's name. */
const SOURCE_KEYS: Record<Exclude<StandardSource, 'imported'>, string> = {
  edited: 'standards.source.edited',
  outside: 'standards.source.outside',
};

/* An import reads the file's bytes as UTF-8 and refuses any that aren't. */
const UTF8 = new TextDecoder('utf-8', { fatal: true });

export function FactoryStandardsPane({ memoryMode, hints, canEnableMemory, onMemoryModeChange, memoryStatus, inbox }: FactoryStandardsPaneProps) {
  const { t } = useTranslation('factory');
  const { t: settings } = useTranslation('settings');
  const titleId = useId();
  const [standards, setStandards] = useState<Standard[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [reads, setReads] = useState(0);
  const [notices, setNotices] = useState<Partial<Record<StandardKind, StandardNotice>>>({});
  const [dialog, setDialog] = useState<(StandardDialogOpen & { kind: StandardKind }) | null>(null);
  const [clearing, setClearing] = useState<StandardKind | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const importing = useRef<StandardKind | null>(null);
  const folder = useMemoryFolder(null);

  const changes = inbox
    ? inbox.asks.filter(isOpenStandardChange).filter((ask) => ask.storeEpoch === inbox.load.snapshot?.epoch)
    : [];
  /* A new outside edit, or a Keep or Revert, changes what agents load, so the
     rows read the standards again. */
  const changesKey = JSON.stringify(changes.map((ask) => [ask.ask_id, ask.memory_change.external_version_id]));

  useEffect(() => {
    const controller = new AbortController();
    listStandards(controller.signal).then((rows) => {
      setStandards(rows);
      setReadFailed(false);
    }, () => {
      if (!controller.signal.aborted) setReadFailed(true);
    });
    return () => controller.abort();
  }, [reads, changesKey]);

  const name = (kind: StandardKind) => t(ROW_KEYS[kind].title);

  function keep(standard: Standard) {
    setStandards((rows) => rows && rows.map((row) => (row.kind === standard.kind ? standard : row)));
  }

  function notify(kind: StandardKind, notice: StandardNotice | null) {
    setNotices((shown) => {
      const next = { ...shown };
      if (notice) next[kind] = notice;
      else delete next[kind];
      return next;
    });
  }

  /* Saves and answers the notice to show, or null once saved. Text over the
     bound is refused here, as the sidecar would refuse it. */
  async function save(kind: StandardKind, text: string, sourceName: string | null): Promise<StandardNotice | null> {
    const bytes = utf8ByteLength(text);
    if (bytes > STANDARD_MAX_BYTES) return { kind: 'too_large', bytes, limit: STANDARD_MAX_BYTES };
    try {
      const result = await saveStandard(kind, { text, source_name: sourceName });
      if (result.kind === 'saved') keep(result.standard);
      return saveNotice(result);
    } catch (error) {
      return refusalNotice(error);
    }
  }

  function pickFile(kind: StandardKind) {
    importing.current = kind;
    fileInput.current?.click();
  }

  /* A file must be UTF-8 text within the bound that holds more than
     whitespace; anything else is refused under the row and changes nothing.
     A standard with no text takes the file at once; one with text opens the
     file beside it, and changes only on Save. */
  async function imported(file: File) {
    const kind = importing.current;
    const current = standards?.find((row) => row.kind === kind);
    if (!kind || !current) return;
    const fileName = wellFormed(file.name.slice(0, STANDARD_SOURCE_MAX_CHARS));
    let fileBytes: ArrayBuffer;
    try {
      fileBytes = await file.arrayBuffer();
    } catch {
      notify(kind, { kind: 'failed' });
      return;
    }
    let fileText: string;
    try {
      fileText = UTF8.decode(fileBytes);
    } catch {
      notify(kind, { kind: 'not_utf8' });
      return;
    }
    const bytes = utf8ByteLength(fileText);
    if (bytes > STANDARD_MAX_BYTES) {
      notify(kind, { kind: 'too_large', bytes, limit: STANDARD_MAX_BYTES });
      return;
    }
    if (!holdsText(fileText)) {
      notify(kind, { kind: 'empty_file' });
      return;
    }
    if (!holdsText(current.text)) {
      setBusy(true);
      notify(kind, await save(kind, fileText, fileName));
      setBusy(false);
    } else {
      notify(kind, null);
      setDialog({ mode: 'reimport', kind, name: name(kind), text: current.text, fileName, fileText });
    }
  }

  async function clear() {
    if (!clearing || busy) return;
    setBusy(true);
    try {
      keep(await clearStandard(clearing));
      notify(clearing, null);
      setClearing(null);
    } catch (error) {
      notify(clearing, refusalNotice(error));
      setClearing(null);
    } finally {
      setBusy(false);
    }
  }

  /* The row's source and size, or None when agents load nothing from it. */
  function meta(standard: Standard): string {
    if (!holdsText(standard.text) || standard.source === null) return t('standards.none');
    const source = standard.source === 'imported' ? standard.source_name : t(SOURCE_KEYS[standard.source]);
    return t('standards.meta', { source, bytes: standard.bytes });
  }

  /* What the row says about the file on disk when no action of the user's
     has a notice to show. */
  function diskNotice(standard: Standard): StandardNotice | null {
    if (standard.unreadable_on_disk) return { kind: 'unreadable' };
    return standard.over_cap_on_disk ? { kind: 'over_cap' } : null;
  }

  function row(standard: Standard) {
    const { kind } = standard;
    const label = name(kind);
    const notice = notices[kind] ?? diskNotice(standard);
    const has = holdsText(standard.text);
    const shown = meta(standard);
    const cards = changes.filter((ask) => ask.memory_change.slot === kind);
    return (
      <div key={kind} className="factory-standards__row factory-standards__row--wide grid items-center border-0 border-b border-solid border-surface-2 py-[13px] last:border-0">
        <div className="min-w-0">
          <h4 className="m-0 text-[13.5px] font-semibold text-ink">{label}</h4>
          <p className="m-0 mt-0.5 text-sm text-ink-3">{t(ROW_KEYS[kind].text)}</p>
          <p className="m-0 mt-1 text-sm text-ink-3">{t(has ? 'standards.ownLoads' : 'standards.teamLoads')}</p>
        </div>
        <div className="flex min-w-0 items-center justify-end gap-1.5">
          <span className="mr-1 min-w-0 truncate text-sm text-ink-3" title={shown}>{shown}</span>
          <Button size="sm" className="factory-standards__button" disabled={busy} aria-label={t('standards.editRow', { name: label })}
            onClick={() => {
              notify(kind, null);
              setDialog({ mode: 'edit', kind, name: label, text: standard.text, unreadableOnDisk: standard.unreadable_on_disk });
            }}>
            {t('standards.edit')}
          </Button>
          {has ? <>
            <Button size="sm" className="factory-standards__button" disabled={busy} aria-label={t('standards.reimportRow', { name: label })}
              onClick={() => pickFile(kind)}>
              {t('standards.reimport')}
            </Button>
            <Button size="sm" className="factory-standards__button" disabled={busy} aria-label={t('standards.clearRow', { name: label })}
              onClick={() => setClearing(kind)}>
              {t('standards.clear.button')}
            </Button>
          </> : (
            <Button size="sm" className="factory-standards__button" disabled={busy} aria-label={t('standards.importRow', { name: label })}
              onClick={() => pickFile(kind)}>
              {t('standards.import')}
            </Button>
          )}
        </div>
        {inbox && cards.map((ask) => (
          <div key={JSON.stringify([ask.storeEpoch, askProjectionKey(ask)])} className="factory-standards__notice">
            <MemoryChangeCard ask={ask} onAnswer={inbox.answer} refresh={inbox.load.retry} />
          </div>
        ))}
        {notice && <StandardNoticeText notice={notice} className="factory-standards__notice" />}
      </div>
    );
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3.5">
      <h2 id={titleId} className="m-0 font-body text-[22px] font-semibold text-ink">{t('standards.title')}</h2>
      <input ref={fileInput} type="file" hidden accept=".md,.markdown,.txt,text/markdown,text/plain"
        aria-label={t('standards.import')}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void imported(file);
        }} />

      <div role="group" aria-labelledby={titleId + '-yours'} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
        <h3 id={titleId + '-yours'} className="mb-0.5 mt-3.5 text-base font-semibold text-ink">{t('standards.yours')}</h3>
        {standards ? STANDARD_KINDS.map((kind) => {
          const standard = standards.find((one) => one.kind === kind);
          return standard ? row(standard) : null;
        }) : (
          <div className="factory-standards__row grid items-center border-0 border-b border-solid border-surface-2 py-[13px] last:border-0" role="status">
            <p className="m-0 mt-0.5 text-sm text-ink-3">{readFailed ? t('standards.readFailed') : t('standards.loading')}</p>
            {readFailed && <div className="flex items-center justify-end gap-1.5">
              <Button size="sm" className="factory-standards__button" onClick={() => setReads((n) => n + 1)}>{t('standards.retry')}</Button>
            </div>}
          </div>
        )}
      </div>

      <div role="group" aria-labelledby={titleId + '-learn'} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
        <h3 id={titleId + '-learn'} className="mb-0.5 mt-3.5 text-base font-semibold text-ink">{t('standards.learn.title')}</h3>
        <div className="factory-standards__row grid items-center border-0 border-b border-solid border-surface-2 py-[13px] last:border-0">
          <div className="min-w-0">
            <h4 className="m-0 text-[13.5px] font-semibold text-ink">{t('standards.learn.save')}</h4>
            <p className="m-0 mt-0.5 text-sm text-ink-3">{settings(hints[memoryMode])}</p>
            <p className="m-0 mt-1 text-sm text-ink-3">{t('standards.learn.claudeCode')}</p>
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <ToggleGroup value={memoryMode} onValueChange={(mode) => onMemoryModeChange(mode as MemoryMode)}
              aria-label={t('standards.learn.save')}
              options={[
                { value: 'autopilot', disabled: !canEnableMemory, label: settings('memory.mode.autopilot'), title: settings(hints.autopilot) },
                { value: 'copilot', disabled: !canEnableMemory, label: settings('memory.mode.copilot'), title: settings(hints.copilot) },
                { value: 'off', label: settings('memory.mode.off'), title: settings(hints.off) },
              ]} />
            {memoryStatus}
          </div>
        </div>
      </div>

      <div className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
        <FolderSettingRow {...folder} actions="right" place="page" className="factory-standards__row"
          buttonClassName="factory-standards__button" labels={{
            title: t('standards.folder.title'),
            detail: t('standards.folder.text'),
            own: FOLDER_SLOT,
            inherited: FOLDER_SLOT,
            none: t('standards.folder.none'),
            loading: t('standards.loading'),
            readFailed: t('standards.folder.readFailed'),
            retry: t('standards.retry'),
            change: t('standards.folder.choose'),
            reset: t('standards.folder.clear'),
            pickTitle: t('standards.folder.dialogTitle'),
            saveFailed: t('projectSettings.memoryFolderChangeFailed'),
          }} />
      </div>

      {dialog && (
        <StandardDialog key={dialog.kind + dialog.mode} open={dialog}
          onSave={(text, sourceName) => save(dialog.kind, text, sourceName)} onClose={() => setDialog(null)} />
      )}
      <ConfirmModal open={clearing !== null} title={clearing ? t('standards.clear.title', { name: name(clearing) }) : ''}
        message={t('standards.clear.body')} confirmLabel={t('standards.clear.confirm')} busy={busy}
        onClose={() => { if (!busy) setClearing(null); }} onConfirm={clear} />
    </section>
  );
}
