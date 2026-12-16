import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { REPOSITORY_IMPORT_SELECTION_REFUSALS, type RepositoryImportPreview, type RepositoryImportSelection } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import type { ProjectResource } from '../../code/api';
import { repositoryKey } from '../../code/RepositoryPicker';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import Checkbox from '../../components/ui/Checkbox';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { servesFactoryApiMarker } from '../factoryVersion';
import { useFactoryVersion } from '../useFactoryVersion';
import { addRepositories, previewRepositories, RepositoryImportError, type ImportedProject } from './repositoryImport';

export interface RepositoryFolderImportProps {
  projectId: string;
  revision: string;
  onImported: (project: ImportedProject) => void;
  onStale: () => void;
}

type Preview = RepositoryImportPreview & { folder: string; grant: string };
interface EditorProps {
  resources: ProjectResource[];
  resourceLimit: number;
  savedResourceCount: number;
  triggerRef: RefObject<HTMLButtonElement | null>;
  disabled: boolean;
}

export function RepositoryFolderImport({ projectId, revision, onImported, onStale, resources, resourceLimit, savedResourceCount, triggerRef, disabled }: RepositoryFolderImportProps & EditorProps) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const version = useFactoryVersion({ enabled: host.isElectron });
  const request = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [needsPreview, setNeedsPreview] = useState(false);
  const [retry, setRetry] = useState<RepositoryImportSelection | null>(null);
  const [busy, setBusy] = useState<'pick' | 'scan' | 'add' | null>(null);
  const [error, setError] = useState('');
  useEffect(() => () => request.current?.abort(), [projectId]);

  if (!host.isElectron || !servesFactoryApiMarker(version.result, 'project-repository-folder-import')) return null;

  const draftRemotes = new Set(resources.flatMap(resource =>
    resource.kind === 'repository' && resource.source_url ? [repositoryKey(resource.source_url)] : []));
  const title = t('repositories.import.action');

  function close() {
    request.current?.abort();
    request.current = null;
    setOpen(false);
    setBusy(null);
    setPreview(null);
    setSelected([]);
    setRetry(null);
    setNeedsPreview(false);
    setError('');
  }

  function dismiss() {
    close();
    // A request that lost its answer may already have saved. Refresh before the outer draft can write.
    if (retry) onStale();
  }

  function showFailure(reason: unknown, fallback: string) {
    if (!(reason instanceof RepositoryImportError)) { setError(fallback); return; }
    if (reason.code === 'stale_settings') { close(); onStale(); return; }
    if (reason.code === 'selection_changed') setNeedsPreview(true);
    const isSelection = REPOSITORY_IMPORT_SELECTION_REFUSALS.some(code => code === reason.code);
    setError(isSelection
      ? t(`repositories.import.${reason.code}`, { limit: resourceLimit, folder: reason.folder })
      : t(`projectSettings.extraFolders.refusals.${reason.code}`, { folder: reason.folder }));
  }

  async function pick() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setBusy('pick');
    setOpen(true);
    try {
      const choice = await host.pickCodeFolder({ title, parent: true, repositoryImportProjectId: projectId });
      if (controller.signal.aborted) return;
      if (!choice.ok || !choice.path || !choice.folderGrant) {
        if (choice.cancelled) close();
        else { setNeedsPreview(true); setError(t('code:projectResources.errors.chooseFolder')); }
        return;
      }
      setBusy('scan');
      const result = await previewRepositories(projectId, choice.path, choice.folderGrant, controller.signal);
      if (controller.signal.aborted) return;
      // A refreshed picker retains only checkouts that still match what the person selected.
      const previous = new Map(preview?.rows.map(row => [row.name, row.revision]));
      setSelected(preview?.folder === choice.path ? result.rows.filter(row =>
        row.status === 'available' && selected.includes(row.name) && row.revision === previous.get(row.name)
        && row.remote && !draftRemotes.has(repositoryKey(row.remote))).map(row => row.name) : []);
      setPreview({ ...result, folder: choice.path, grant: choice.folderGrant });
      setNeedsPreview(false);
    } catch (reason) {
      if (!controller.signal.aborted) { setNeedsPreview(true); showFailure(reason, t('repositories.import.failed')); }
    } finally {
      if (request.current === controller) { request.current = null; setBusy(null); }
    }
  }

  async function add() {
    if (request.current || !preview || needsPreview || !selected.length) return;
    const rows = preview.rows.filter(row => selected.includes(row.name));
    if (!retry && Math.max(resources.length, savedResourceCount) + rows.length > resourceLimit) {
      setError(t('repositories.import.capacity', { limit: resourceLimit }));
      return;
    }
    const body = retry ?? {
      folder: preview.folder, names: selected, expected_settings_revision: revision,
      preview_revision: preview.preview_revision, row_revisions: Object.fromEntries(rows.map(row => [row.name, row.revision])),
    };
    const controller = new AbortController();
    request.current = controller;
    setBusy('add');
    setError('');
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
      const project = await addRepositories(projectId, body, preview.grant, signal);
      if (!controller.signal.aborted) { onImported(project); close(); }
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof RepositoryImportError) {
        setRetry(null);
        showFailure(reason, t('repositories.import.addFailed'));
      } else {
        // Repeat the exact same request, including its settings revision, if the user retries.
        setRetry(body);
        setError(t('repositories.import.unconfirmed'));
      }
    } finally {
      if (request.current === controller) { request.current = null; setBusy(null); }
    }
  }

  const selectedRemotes = new Set(preview?.rows.flatMap(row =>
    selected.includes(row.name) && row.remote ? [repositoryKey(row.remote)] : []));

  return <>
    <Button ref={triggerRef} size="sm" variant="subtle" disabled={disabled || busy !== null} onClick={() => void pick()}>
      {Ico.folder(14)} {title}
    </Button>
    <Modal open={open} size="md" onClose={dismiss} labelledBy={titleId} dismissible={busy !== 'add'} backdropWhenNested finalFocus={triggerRef}>
      <ModalHeader id={titleId} title={title} onClose={busy === 'add' ? undefined : dismiss} />
      <ModalBody>
        {busy === 'scan' && <p role="status">{t('repositories.import.scanning')}</p>}
        {preview && !needsPreview && <>
          <code className="mb-2 block break-all text-xs text-ink-3">{preview.folder}</code>
          {!preview.rows.length && <p role="status">{t('repositories.import.empty')}</p>}
          {preview.rows.length > 0 && <div className="code-project-list">
            {preview.rows.map((row, index) => {
              const remoteKey = row.remote && repositoryKey(row.remote);
              let status: string = row.status;
              if (status === 'available' && remoteKey) {
                if (draftRemotes.has(remoteKey)) status = 'in_draft';
                else if (!selected.includes(row.name) && selectedRemotes.has(remoteKey)) status = 'sibling_selected';
              }
              const id = titleId + '-' + index;
              const details = [row.remote && id + '-remote', row.default_branch && id + '-branch', status !== 'available' && id + '-status'].filter(Boolean);
              return <label key={row.name} className="code-project-resource flex items-center gap-3 px-3 py-2">
                <Checkbox aria-labelledby={id + '-name'} aria-describedby={details.join(' ') || undefined} size="sm" disabled={status !== 'available' || busy === 'add' || !!retry}
                  checked={selected.includes(row.name)} onCheckedChange={checked => {
                    setSelected(current => checked ? [...current, row.name] : current.filter(name => name !== row.name));
                    setError('');
                  }} />
                <span className="code-project-resource__identity"><strong id={id + '-name'} title={row.name}>{row.name}</strong>
                  {row.remote && <code id={id + '-remote'} title={row.remote}>{row.remote}</code>}
                </span>
                {row.default_branch && <code id={id + '-branch'} className="code-project-resource__summary" title={row.default_branch}>{row.default_branch}</code>}
                {status !== 'available' && <span id={id + '-status'} className="max-w-[40%] text-right text-xs text-ink-3">{t(`repositories.import.${status}`)}</span>}
              </label>;
            })}
          </div>}
        </>}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" disabled={busy === 'add'} onClick={dismiss}>{t('code:projectSettings.cancel')}</Button>}>
        {needsPreview && <Button disabled={busy !== null} onClick={() => void pick()}>{t('code:projectResources.chooseFolder')}</Button>}
        <Button variant="primary" disabled={needsPreview || !preview || !selected.length || busy !== null} onClick={() => void add()}>{retry ? t('code:repositoryPicker.tryAgain') : t('repositories.import.add')}</Button>
      </ModalFooter>
    </Modal>
  </>;
}
