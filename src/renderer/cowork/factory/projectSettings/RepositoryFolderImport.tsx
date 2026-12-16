import { useEffect, useId, useRef, useState } from 'react';
import { MAX_PROJECT_RESOURCES, type RepositoryImportPreview } from '../../../../shared/factory-contract';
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

type Preview = RepositoryImportPreview & { folder: string };

export function RepositoryFolderImport({ projectId, revision, onImported, onStale, resources, disabled }: RepositoryFolderImportProps & {
  resources: ProjectResource[];
  disabled: boolean;
}) {
  const { t } = useTranslation('factory');
  const titleId = useId();
  const version = useFactoryVersion({ enabled: host.isElectron });
  const request = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<'pick' | 'scan' | 'add' | null>(null);
  const [error, setError] = useState('');
  useEffect(() => () => request.current?.abort(), [projectId]);

  if (!host.isElectron || !servesFactoryApiMarker(version.result, 'project-repository-folder-import')) return null;

  function close() {
    request.current?.abort();
    request.current = null;
    setOpen(false);
    setBusy(null);
  }

  function showFailure(reason: unknown, fallback: string) {
    if (!(reason instanceof RepositoryImportError)) { setError(fallback); return; }
    if (reason.code === 'stale_settings') { close(); onStale(); return; }
    if (reason.code === 'selection_changed') { setPreview(null); setSelected([]); }
    setError(reason.code === 'capacity' || reason.code === 'selection_changed'
      ? t(`repositories.import.${reason.code}`, { limit: MAX_PROJECT_RESOURCES })
      : t(`projectSettings.extraFolders.refusals.${reason.code}`, { folder: reason.folder }));
  }

  async function pick() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setPreview(null);
    setSelected([]);
    setBusy('pick');
    setOpen(true);
    try {
      const choice = await host.pickCodeFolder();
      if (controller.signal.aborted) return;
      if (!choice.ok || !choice.path) {
        if (choice.cancelled) close();
        else setError(t('code:projectResources.errors.chooseFolder'));
        return;
      }
      setBusy('scan');
      const result = await previewRepositories(projectId, choice.path, controller.signal);
      if (!controller.signal.aborted) setPreview({ ...result, folder: choice.path });
    } catch (reason) {
      if (!controller.signal.aborted) showFailure(reason, t('repositories.import.failed'));
    } finally {
      if (request.current === controller) { request.current = null; setBusy(null); }
    }
  }

  async function add() {
    if (request.current || !preview || !selected.length) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy('add');
    setError('');
    try {
      const project = await addRepositories(projectId, {
        folder: preview.folder, names: selected, preview_revision: preview.preview_revision, expected_settings_revision: revision,
      }, controller.signal);
      if (!controller.signal.aborted) { onImported(project); close(); }
    } catch (reason) {
      if (!controller.signal.aborted) showFailure(reason, t('repositories.import.addFailed'));
    } finally {
      if (request.current === controller) { request.current = null; setBusy(null); }
    }
  }

  const draftRemotes = new Set(resources.flatMap(resource =>
    resource.kind === 'repository' && resource.source_url ? [repositoryKey(resource.source_url)] : []));
  const title = t('repositories.import.action');
  return <>
    <Button ref={trigger} size="sm" variant="subtle" disabled={disabled || busy !== null} onClick={() => void pick()}>
      {Ico.folder(14)} {title}
    </Button>
    <Modal open={open} size="md" onClose={close} labelledBy={titleId} dismissible={busy !== 'add'} backdropWhenNested finalFocus={trigger}>
      <ModalHeader id={titleId} title={title} onClose={busy === 'add' ? undefined : close} />
      <ModalBody>
        {busy === 'scan' && <p role="status">{t('repositories.import.scanning')}</p>}
        {preview && <>
          <code className="mb-2 block break-all text-xs text-ink-3">{preview.folder}</code>
          {!preview.rows.length && <p role="status">{t('repositories.import.empty')}</p>}
          {preview.rows.length > 0 && <div className="code-project-list">
            {preview.rows.map(row => {
              const status = row.status === 'available' && row.remote && draftRemotes.has(repositoryKey(row.remote)) ? 'in_draft' : row.status;
              return <label key={row.name} className="code-project-resource flex items-center gap-3 px-3 py-2">
                <Checkbox aria-label={row.name} size="sm" disabled={status !== 'available' || busy === 'add'}
                  checked={selected.includes(row.name)} onCheckedChange={checked => {
                    setSelected(current => checked ? [...current, row.name] : current.filter(name => name !== row.name));
                    setError('');
                  }} />
                <span className="code-project-resource__identity"><strong title={row.name}>{row.name}</strong>
                  {row.remote && <code title={row.remote}>{row.remote}</code>}
                </span>
                {row.default_branch && <code className="code-project-resource__summary" title={row.default_branch}>{row.default_branch}</code>}
                {status !== 'available' && <span className="max-w-[40%] text-right text-xs text-ink-3">{t(`repositories.import.${status}`)}</span>}
              </label>;
            })}
          </div>}
        </>}
        {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" disabled={busy === 'add'} onClick={close}>{t('code:projectSettings.cancel')}</Button>}>
        <Button variant="primary" disabled={!preview || !selected.length || busy !== null} onClick={() => void add()}>{t('repositories.import.add')}</Button>
      </ModalFooter>
    </Modal>
  </>;
}
