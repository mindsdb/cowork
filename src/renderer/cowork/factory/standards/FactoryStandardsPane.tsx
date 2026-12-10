/*
 * Settings › Factory › Standards and learning. "Your standards" holds the
 * user's three standards, each loaded at every start by the agents its line
 * names: Import a file when there is none, else Edit, Re-import and Clear.
 * "What agents learn" sets Memory mode, the same setting as Settings ›
 * Agent's, for Factory agents too. The last card sets the folder Claude Code
 * agents keep their auto memory in, in every Project that names none.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import './FactoryStandardsPane.css';

import { STANDARD_EDITED, STANDARD_KINDS, STANDARD_SOURCE_MAX_CHARS } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { ConfirmModal } from '../../components/ConfirmModal';
import Button from '../../components/ui/Button';
import { ToggleGroup } from '../../components/ui/ToggleGroup';
import { StandardDialog, type StandardDialogOpen } from './StandardDialog';
import { refusalNotice, saveNotice, StandardNoticeText, type StandardNotice } from './StandardNotice';
import { clearStandard, listStandards, saveStandard, type Standard, type StandardKind } from './standardsApi';
import { useMemoryFolder } from './useMemoryFolder';

export type MemoryMode = 'autopilot' | 'copilot' | 'off';

interface FactoryStandardsPaneProps {
  /* Memory mode as Settings holds it. */
  memoryMode: MemoryMode;
  /* Whether Autopilot and Copilot may be picked: the sidecar takes rule cards. */
  canEnableMemory: boolean;
  onMemoryModeChange: (mode: MemoryMode) => void;
  /* The setting's save status, as Settings draws it beside an auto-saved control. */
  memoryStatus?: ReactNode;
}

/* The row's lines name the standard and the agents that load it. */
const ROW_KEYS: Record<StandardKind, { title: string; text: string }> = {
  coding: { title: 'standards.coding.title', text: 'standards.coding.text' },
  writing: { title: 'standards.writing.title', text: 'standards.writing.text' },
  review: { title: 'standards.review.title', text: 'standards.review.text' },
};

const MEMORY_HINTS: Record<MemoryMode, string> = {
  autopilot: 'memory.mode.factoryAutopilotHint',
  copilot: 'memory.mode.factoryCopilotHint',
  off: 'memory.mode.offHint',
};

export function FactoryStandardsPane({ memoryMode, canEnableMemory, onMemoryModeChange, memoryStatus }: FactoryStandardsPaneProps) {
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

  useEffect(() => {
    const controller = new AbortController();
    listStandards(controller.signal).then((rows) => {
      setStandards(rows);
      setReadFailed(false);
    }, () => {
      if (!controller.signal.aborted) setReadFailed(true);
    });
    return () => controller.abort();
  }, [reads]);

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

  /* Saves and answers the notice to show, or null once saved. */
  async function save(kind: StandardKind, text: string, sourceName: string | null): Promise<StandardNotice | null> {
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

  /* A standard with no text takes the file at once; one with text opens the
     file beside it, and changes only on Save. */
  async function imported(file: File) {
    const kind = importing.current;
    const current = standards?.find((row) => row.kind === kind);
    if (!kind || !current) return;
    const fileName = file.name.slice(0, STANDARD_SOURCE_MAX_CHARS);
    let fileText: string;
    try {
      fileText = await file.text();
    } catch {
      notify(kind, { kind: 'failed' });
      return;
    }
    if (current.text === '') {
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

  function meta(standard: Standard): string {
    if (standard.text === '') return t('standards.none');
    const source = standard.source_name === STANDARD_EDITED ? t('standards.source.edited')
      : standard.source_name === null ? t('standards.source.outside') : standard.source_name;
    return t('standards.meta', { source, bytes: standard.bytes });
  }

  function row(standard: Standard) {
    const { kind } = standard;
    const notice = notices[kind] ?? (standard.over_cap_on_disk ? { kind: 'over_cap' as const } : null);
    const has = standard.text !== '';
    return (
      <div key={kind} className="factory-standards__row factory-standards__row--wide grid items-center border-0 border-b border-solid border-surface-2 py-[13px] last:border-0">
        <div className="min-w-0">
          <h4 className="m-0 text-[13.5px] font-semibold text-ink">{name(kind)}</h4>
          <p className="m-0 mt-0.5 text-sm text-ink-3">{t(ROW_KEYS[kind].text)}</p>
        </div>
        <div className="flex items-center justify-end gap-1.5">
          <span className="mr-1 whitespace-nowrap text-sm text-ink-3">{meta(standard)}</span>
          {has ? <>
            <Button size="sm" className="factory-standards__button" disabled={busy}
              onClick={() => { notify(kind, null); setDialog({ mode: 'edit', kind, name: name(kind), text: standard.text }); }}>
              {t('standards.edit')}
            </Button>
            <Button size="sm" className="factory-standards__button" disabled={busy} onClick={() => pickFile(kind)}>
              {t('standards.reimport')}
            </Button>
            <Button size="sm" className="factory-standards__button" disabled={busy} onClick={() => setClearing(kind)}>
              {t('standards.clear.button')}
            </Button>
          </> : (
            <Button size="sm" className="factory-standards__button" disabled={busy} onClick={() => pickFile(kind)}>
              {t('standards.import')}
            </Button>
          )}
        </div>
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
            <h4 className="m-0 text-[13.5px] font-semibold text-ink">{t('standards.learn.save')}{memoryStatus}</h4>
            <p className="m-0 mt-0.5 text-sm text-ink-3">{settings(MEMORY_HINTS[memoryMode])}</p>
            <p className="m-0 mt-1 text-sm text-ink-3">{t('standards.learn.claudeCode')}</p>
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <ToggleGroup value={memoryMode} onValueChange={(mode) => onMemoryModeChange(mode as MemoryMode)}
              aria-label={t('standards.learn.save')}
              options={[
                { value: 'autopilot', disabled: !canEnableMemory, label: settings('memory.mode.autopilot'), title: settings(MEMORY_HINTS.autopilot) },
                { value: 'copilot', disabled: !canEnableMemory, label: settings('memory.mode.copilot'), title: settings(MEMORY_HINTS.copilot) },
                { value: 'off', label: settings('memory.mode.off'), title: settings(MEMORY_HINTS.off) },
              ]} />
          </div>
        </div>
      </div>

      <div role="group" aria-labelledby={titleId + '-folder'} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
        <div className="factory-standards__row factory-standards__row--wide grid items-center border-0 border-b border-solid border-surface-2 py-[13px] last:border-0">
          <div className="min-w-0">
            <h4 id={titleId + '-folder'} className="m-0 text-[13.5px] font-semibold text-ink">{t('standards.folder.title')}</h4>
            <p className="m-0 mt-0.5 text-sm text-ink-3">{t('standards.folder.text')}</p>
          </div>
          <div className="flex items-center justify-end gap-1.5">
            <span className="mr-1 min-w-0 truncate text-sm text-ink-3" role="status"
              title={folder.folders?.default ?? undefined}>
              {folder.folders ? folder.folders.default ?? t('standards.folder.none')
                : folder.failed === 'read' ? t('standards.folder.readFailed') : t('standards.loading')}
            </span>
            {folder.failed === 'read' && !folder.folders ? (
              <Button size="sm" className="factory-standards__button" onClick={folder.retry}>{t('standards.retry')}</Button>
            ) : <>
              <Button size="sm" className="factory-standards__button" disabled={!folder.folders || folder.busy}
                onClick={() => void folder.choose(t('standards.folder.dialogTitle'))}>
                {t('standards.folder.choose')}
              </Button>
              <Button size="sm" className="factory-standards__button" disabled={!folder.folders?.default || folder.busy}
                onClick={() => void folder.clear()}>
                {t('standards.folder.clear')}
              </Button>
            </>}
          </div>
          {folder.failed === 'change' && <StandardNoticeText notice={{ kind: 'failed' }} className="factory-standards__notice" />}
        </div>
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
