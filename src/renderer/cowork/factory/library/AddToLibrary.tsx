import { useEffect, useId, useReducer, useRef, useState } from 'react';
import { currentLocale, useTranslation } from '../../../lib/i18n';
import Ico from '../../components/Icons';
import { Alert } from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { Input, Textarea } from '../../components/ui/Input';
import Menu from '../../components/ui/Menu';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import Select from '../../components/ui/Select';
import { FileDropOverlay, useFileDrop } from '../../lib/useFileDrop';
import { LIBRARY_MAX_BODY_BYTES, LIBRARY_MAX_TITLE_CHARS } from '../../../../shared/factory-contract';
import { workItemOptionLabels } from './pages';
import {
  attachmentNameAvailable, createLibrarySourcePage, defaultTitle, isPendingSourcePage, formatMegabytes, LibraryCreateError,
  readProjectWorkItems, readSourceFile,
  type FileIntake, type SourceInput, type WorkItemChoice,
} from './sourcePages';

/* Both file attachments and pages are keyed by the selected project's stable ID. */
export interface LibraryProject {
  id: string;
}

interface AddToLibraryProps {
  project: LibraryProject | null;
  serverOnline: boolean;
}

type OpenDialog = 'upload' | 'paste' | null;

/** The Library header's "Add to the Library" menu and the dialog each item opens. */
export function AddToLibrary({ project, serverOnline }: AddToLibraryProps) {
  const { t } = useTranslation('factoryLibrary');
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const close = () => setDialog(null);
  return <>
    <Menu ariaLabel={t('add.button')} align="end" width={420}
      trigger={<Button size="sm" disabled={!project || !serverOnline}>{Ico.plus(14)} {t('add.button')}</Button>}
      items={[
        { id: 'upload', label: t('add.upload'), hint: t('add.uploadHint'), onClick: () => setDialog('upload') },
        { id: 'paste', label: t('add.paste'), hint: t('add.pasteHint'), onClick: () => setDialog('paste') },
      ]} />
    {project && dialog && <IntakeDialog project={project} mode={dialog} serverOnline={serverOnline} onClose={close} />}
  </>;
}

/* A Select needs a non-empty value for its label to show (Select.test.jsx). */
const NO_WORK_ITEM = '__no_work_item__';

type WorkItemsLoad =
  | { kind: 'loading' }
  | { kind: 'ready'; items: WorkItemChoice[] }
  | { kind: 'failed' };

function useWorkItems(projectId: string): WorkItemsLoad {
  const [load, setLoad] = useState<WorkItemsLoad>({ kind: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    void readProjectWorkItems(projectId, controller.signal).then(
      items => { if (!controller.signal.aborted) setLoad({ kind: 'ready', items }); },
      () => { if (!controller.signal.aborted) setLoad({ kind: 'failed' }); },
    );
    return () => controller.abort();
  }, [projectId]);
  return load;
}

function WorkItemField({ projectId, value, onChange, disabled }: {
  projectId: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation('factoryLibrary');
  const load = useWorkItems(projectId);
  const items = load.kind === 'ready' ? load.items : [];
  const labels = workItemOptionLabels(new Map(items.map(item => [item.id, item.title])));
  const options = [
    { value: NO_WORK_ITEM, label: t('add.noWorkItem') },
    ...Array.from(labels, ([value, label]) => ({ value, label })),
  ];
  return <Field label={t('add.workItem')} help={load.kind === 'failed' ? t('add.workItemsFailed') : undefined}>
    <Select ariaLabel={t('add.workItem')} value={value} options={options} onValueChange={onChange}
      loading={load.kind === 'loading'} disabled={disabled} />
  </Field>;
}


type Chosen = { file: File } & (FileIntake | { kind: 'reading' | 'unreadable' });

function sizeValues(size: number, limit: number) {
  const locale = currentLocale();
  return {
    size: formatMegabytes(size, 1_000_000, locale),
    limit: formatMegabytes(limit, 1024 * 1024, locale),
  };
}

function IntakeDialog({ project, mode, serverOnline, onClose }: {
  project: LibraryProject;
  mode: 'upload' | 'paste';
  serverOnline: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('factoryLibrary');
  const titleId = useId();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [workItem, setWorkItem] = useState(NO_WORK_ITEM);
  const [workItemsRevision, refreshItems] = useReducer(value => value + 1, 0);
  const [busy, setBusy] = useState(false);
  const [checkedFile, setCheckedFile] = useState<File | null>(null);
  const [occupied, setOccupied] = useState<File | null>(null);
  const [pendingRetry, setPendingRetry] = useState<{ file: File; title: string; workItem: string } | null>(null);
  const nameCheck = useRef<AbortController | null>(null);
  const [error, setError] = useState('');
  const activeRequest = useRef<AbortController | null>(null);
  const latestChoice = useRef<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  /* Pasted text opens with focus on its title. */
  const titleInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => {
    activeRequest.current?.abort();
    nameCheck.current?.abort();
    latestChoice.current = null;
  }, []);
  const choose = async (file: File) => {
    if (activeRequest.current) return;
    latestChoice.current = file;
    setChosen({ kind: 'reading', file });
    setTitle(defaultTitle(file.name));
    setError('');
    nameCheck.current?.abort();
    setOccupied(null);
    setCheckedFile(null);
    setPendingRetry(null);
    try {
      const intake = await readSourceFile(file);
      if (latestChoice.current !== file) return;
      setChosen({ ...intake, file });
      if (intake.kind === 'project_file') {
        const check = new AbortController();
        nameCheck.current = check;
        try {
          const available = await attachmentNameAvailable(project.id, file.name, check.signal);
          if (!check.signal.aborted && !available) setOccupied(file);
        } catch {
          // A failed preview leaves the atomic check on Add authoritative.
        } finally {
          if (!check.signal.aborted) setCheckedFile(file);
        }
      }
    } catch {
      if (latestChoice.current === file) setChosen({ kind: 'unreadable', file });
    }
  };
  const { isDragging, dropHandlers } = useFileDrop({
    onFiles: files => { void choose(files[0]); }, disabled: busy,
  });
  const trimmedTitle = title.trim();
  useEffect(() => {
    if (!occupied) return;
    let current = true;
    const source = { type: 'attachment' as const, file: occupied };
    void isPendingSourcePage({
      project_id: project.id, title: trimmedTitle, work_item_id: workItem === NO_WORK_ITEM ? null : workItem, source,
    }).then(pending => {
      if (current) setPendingRetry(pending ? { file: occupied, title: trimmedTitle, workItem } : null);
    }).catch(() => { if (current) setPendingRetry(null); });
    return () => { current = false; };
  }, [occupied, project.id, trimmedTitle, workItem]);
  const nameTaken = occupied !== null && !(pendingRetry?.file === occupied && pendingRetry.title === trimmedTitle && pendingRetry.workItem === workItem);
  const titleTooLong = Array.from(trimmedTitle).length > LIBRARY_MAX_TITLE_CHARS;
  const titleError = titleTooLong ? t('add.titleLimit', { limit: LIBRARY_MAX_TITLE_CHARS }) : undefined;
  const ready = mode === 'paste' ? Boolean(text.trim()) : chosen?.kind === 'text' || (chosen?.kind === 'project_file' && checkedFile === chosen.file);
  const canAdd = serverOnline && Boolean(trimmedTitle) && !titleTooLong && !nameTaken && ready;
  const add = async () => {
    if (activeRequest.current || !canAdd) return;
    let source: SourceInput;
    if (mode === 'paste') source = { type: 'thread', text };
    else if (chosen?.kind === 'text') source = { type: 'text', markdown: chosen.markdown };
    else if (chosen?.kind === 'project_file') source = { type: 'attachment', file: chosen.file };
    else return;
    const controller = new AbortController();
    activeRequest.current = controller;
    setBusy(true);
    setError('');
    try {
      await createLibrarySourcePage({
        project_id: project.id, title: trimmedTitle, work_item_id: workItem === NO_WORK_ITEM ? null : workItem, source,
      }, controller.signal);
      if (!controller.signal.aborted) onClose();
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (!(cause instanceof LibraryCreateError)) {
        setError(t('add.uncertain'));
        return;
      }
      const refusal = cause.refusal;
      if (refusal.kind === 'too_large') {
        setError(t(mode === 'paste' ? 'add.threadTooLarge' : 'add.tooLarge', sizeValues(refusal.size, refusal.limit)));
        return;
      }
      switch (refusal.detail) {
        case 'project_file_exists':
          if (source.type === 'attachment') { setPendingRetry(null); setOccupied(source.file); }
          break;
        case 'work_item_not_found':
          setWorkItem(NO_WORK_ITEM);
          refreshItems();
          setError(t('add.workItemMissing'));
          break;
        case 'project_file_not_found':
        case 'invalid_attachment_name':
          setChosen(null);
          setError(t('add.chooseAnother'));
          break;
        case 'invalid_title':
          setError(t('add.invalidTitle'));
          break;
        case 'empty_thread':
          setError(t('add.emptyThread'));
          break;
        case 'project_not_found':
          setError(t('add.projectMissing'));
          break;
        case 'attachment_unavailable':
        case 'request_conflict':
          setError(t('add.failed'));
          break;
        default:
          // The upload policy supplies a sentence explaining its refusal.
          setError(source.type === 'attachment' && refusal.detail && /\s/.test(refusal.detail)
            ? refusal.detail : t('add.failed'));
      }
    } finally {
      activeRequest.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return <Modal open onClose={onClose} size="md" labelledBy={titleId} initialFocus={mode === 'paste' ? titleInput : undefined}>
    <ModalHeader id={titleId} title={t(mode === 'upload' ? 'add.uploadTitle' : 'add.pasteTitle')} onClose={onClose} />
    <ModalBody><div className="grid gap-4">
      {mode === 'upload' && <>
        <div className="relative grid justify-items-start gap-2 rounded-card border border-dashed border-line p-4" {...dropHandlers}>
          <FileDropOverlay active={isDragging} label={t('add.dropToChoose')} />
          <p className="m-0 font-body text-sm text-ink-3">{chosen ? chosen.file.name : t('add.drop')}</p>
          <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>{t('add.choose')}</Button>
          <input ref={fileInput} type="file" hidden aria-label={t('add.fileInput')} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void choose(file);
          }} />
        </div>
        {chosen?.kind === 'reading' && <p role="status">{t('add.reading')}</p>}
        {chosen?.kind === 'unreadable' && <Alert variant="danger">{t('add.unreadable')}</Alert>}
        {chosen?.kind === 'too_large' && <Alert variant="danger">{t('add.tooLarge', sizeValues(chosen.size, LIBRARY_MAX_BODY_BYTES))}</Alert>}
        {chosen?.kind === 'project_file' && <Alert variant="info">{t(chosen.pdf ? 'add.pdfNote' : 'add.fileNote')}</Alert>}
        {nameTaken && chosen && <Alert variant="danger">{t('add.nameTaken', { name: chosen.file.name.trim() })}</Alert>}
      </>}
      <Field label={t('add.title')} required error={titleError}>
        <Input ref={titleInput} value={title} onChange={setTitle} disabled={busy} />
      </Field>
      {mode === 'paste' && <Field label={t('add.text')} help={t('add.pasteNote')}>
        <Textarea value={text} onChange={setText} disabled={busy} className="h-[90px]" />
      </Field>}
      <WorkItemField key={workItemsRevision} projectId={project.id} value={workItem} onChange={setWorkItem} disabled={busy} />
      {error && <Alert variant="danger">{error}</Alert>}
    </div></ModalBody>
    <ModalFooter cancel={<Button variant="subtle" onClick={onClose}>{t('add.cancel')}</Button>}>
      <Button variant="primary" disabled={busy || !canAdd} onClick={() => { void add(); }}>{t('add.submit')}</Button>
    </ModalFooter>
  </Modal>;
}
