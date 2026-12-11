import { diagnostic } from '../../../../shared/diagnostics';
// "Start a new project" modal.
//
// Replaces the inline-edit dashed card on the projects page. Owns
// the full create flow:
//   1. Validate the name (server sanitises + dedupes; we just guard
//      empty / whitespace).
//   2. POST /v1/projects to create the folder.
//   3. If the user supplied instructions text, PUT it at
//      ANTON_PROJECT_INSTRUCTIONS_PATH (`.anton/anton.md`).
//   4. If files are queued, upload them in one multipart request.
//
// Failure handling: each step that touches the server is independent
// — we show a status line if a step fails but don't roll back the
// already-completed steps. The user can finish the rest manually.

import { useEffect, useRef, useState } from 'react';
import Ico from '../Icons';
import { Alert, Button, Field, Input, Textarea, Tooltip } from '../ui';
import { Modal, ModalHeader, ModalBody, ModalFooter } from '../ui/Modal';
import { useToastManager } from '../ui/Toast';
import { projectLabel } from '../../lib/projectLabel';
import { notUploadedSentence } from '../../lib/projectUploads';
import {
  cloudApi,
  createProject,
  uploadProjectFiles,
  writeProjectFile,
  ANTON_PROJECT_INSTRUCTIONS_PATH,
} from '../../api';
import { host } from '../../../platform/host';
import { useOrgMode } from '../../../lib/orgMode';
import { useTranslation } from '../../../lib/i18n';
import { useCloud, showsCloud } from '../../lib/cloudAvailability';
import { CLOUD_STATE } from '../../lib/cloudErrors';
import LocationChoice, { LOCATION } from '../cloud/LocationChoice';
import { CLOUD_PROJECTS_CHANGED } from '../../hooks/useCloudProjects';

// Kept for the Input/Textarea `style` props below: those carry the
// `.field-input` globals class (which itself declares padding/border/bg), so
// the per-field overrides must stay inline to win the cascade tie.
const FONT_BODY = "var(--font-body, 'Inter', system-ui, sans-serif)";

function FileList({ files, onRemove }) {
  const { t } = useTranslation('projects');
  if (!files.length) return null;
  return (
    <div className="flex flex-col gap-1 mt-2">
      {files.map((f, i) => (
        <div
          key={`${f.name}-${i}`}
          className="flex items-center gap-2 py-[6px] px-[10px] rounded-[6px] bg-surface-2 border border-solid border-line font-[family-name:var(--font-body)] text-sm text-ink-2"
        >
          <span className="inline-flex text-ink-3">{Ico.doc(14)}</span>
          <span className="flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{f.name}</span>
          <span className="text-xs tabular-nums text-ink-4">
            {t('newProjectModal.fileSizeKb', { size: Math.ceil(f.size / 1024) })}
          </span>
          <Tooltip content={t('newProjectModal.remove')}>
            <button
              type="button"
              onClick={() => onRemove(i)}
              aria-label={t('newProjectModal.remove')}
              className="bg-transparent border-0 p-0 text-ink-4 hover:text-danger cursor-pointer inline-grid place-items-center w-[20px] h-[20px] rounded-[4px]"
            >×</button>
          </Tooltip>
        </div>
      ))}
    </div>
  );
}

export default function NewProjectModal({ open, onClose, onCreated }) {
  const { t } = useTranslation('projects');
  const toastManager = useToastManager();
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [folderPath, setFolderPath] = useState('');
  const nameRef = useRef(null);
  const fileInputRef = useRef(null);

  // A chosen folder is a desktop capability: the server has to be on the same
  // machine as the folder, and it refuses the path in org mode anyway. Hidden
  // rather than offered and refused. Cowork Cloud has no location to pick, so
  // the web build asks nothing.
  const orgMode = useOrgMode();
  const canChooseFolder = host.isElectron && !orgMode;
  // On the desktop, with the person's cloud there (ENG-4938), the project can
  // live in a local folder or in the cloud. The folder button is then part of
  // the local choice.
  const cloud = useCloud();
  const askLocation = canChooseFolder && showsCloud(cloud.state);
  const [location, setLocation] = useState(LOCATION.LOCAL);
  const cloudUnavailableReason = cloud.state === CLOUD_STATE.SIGNED_OUT
    ? t('newProjectModal.where.signInFirst')
    : cloud.state === CLOUD_STATE.UNREACHABLE ? t('newProjectModal.where.unreachable') : '';
  // Signing out with Cloud picked falls back to a local folder.
  const inCloud = askLocation && !cloudUnavailableReason && location === LOCATION.CLOUD;

  // Reset everything when the modal opens — `open` flipping false→true
  // should always present a clean form.
  useEffect(() => {
    if (!open) return;
    setName('');
    setInstructions('');
    setFiles([]);
    setBusy(false);
    setError('');
    setDragActive(false);
    setFolderPath('');
    setLocation(LOCATION.LOCAL);
    const id = requestAnimationFrame(() => nameRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  // Esc, backdrop and X dismissal are <Modal>'s job (suppressed while busy
  // via `dismissible`). The name field auto-focuses on open.

  const addFiles = (incoming) => {
    if (!incoming || !incoming.length) return;
    // Dedupe on name+size — common case is the user re-dragging the
    // same selection; merging without dedupe creates dupes.
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}::${f.size}`));
      const next = [...prev];
      for (const f of incoming) {
        const key = `${f.name}::${f.size}`;
        if (!seen.has(key)) { next.push(f); seen.add(key); }
      }
      return next;
    });
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragActive(false);
    addFiles(e.dataTransfer?.files);
  };

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('newProjectModal.nameRequired'));
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    setError('');
    if (inCloud) {
      await createInCloud(trimmed);
      return;
    }
    try {
      // 1) Create the folder. Server sanitises + dedupes — `result.name`
      //    is the canonical name the rest of the steps must use.
      // Called with the name alone when no folder was chosen, so the
      // request body stays exactly what it was before this option existed.
      const result = folderPath
        ? await createProject(trimmed, folderPath)
        : await createProject(trimmed);
      const finalName = result?.name || trimmed;

      // A server without this capability drops the unknown `path` and
      // allocates its own directory, so a 200 is not proof the folder was
      // adopted. Reported, not rolled back: the project exists, and no step
      // here undoes an earlier one.
      if (folderPath && result?.capabilities?.directoryIsExternal !== true) {
        // Dropped so the obvious retry cannot strand a second managed project
        // for a folder this server ignores either way.
        setFolderPath('');
        // The message names a project to delete, and onCreated (the only other
        // refresh signal) is skipped here, so ask for the refetch directly.
        window.dispatchEvent(new CustomEvent('anton:projects-changed'));
        setError(t('newProjectModal.folderUnsupported', { name: finalName }));
        return;
      }

      // 2) Write instructions if the user typed any. Use the final
      //    (post-sanitisation) project name.
      const trimmedInstr = (instructions || '').trim();
      if (trimmedInstr) {
        try {
          await writeProjectFile(finalName, ANTON_PROJECT_INSTRUCTIONS_PATH, trimmedInstr);
        } catch (e) {
          diagnostic("renderer.cowork.components.project.NewProjectModal", "WARNING", "new_project_writing_anton_md_failed", '[new-project] writing anton.md failed', e);
        }
      }

      // 3) The project exists even if the multipart upload fails. Keep any
      // upload notice visible after the dialog closes.
      if (files.length) {
        const label = projectLabel(result) || finalName;
        try {
          const uploaded = await uploadProjectFiles(finalName, files);
          // A 200 still lists a file the server refused, such as a dotfile.
          const notUploaded = notUploadedSentence(uploaded);
          if (notUploaded) {
            toastManager.add({
              type: 'danger',
              timeout: 0,
              title: t('newProjectModal.someFilesNotUploaded', { name: label }),
              description: notUploaded,
            });
          }
        } catch (e) {
          diagnostic("renderer.cowork.components.project.NewProjectModal", "WARNING", "new_project_uploads_failed", '[new-project] uploads failed', e);
          // cowork-server answers a 4xx before it writes any file. A 5xx from a
          // gateway, a dropped connection or an unreadable success can come
          // after some files were saved.
          const refused = e?.status >= 400 && e.status < 500;
          toastManager.add({
            type: 'danger',
            timeout: 0,
            title: refused
              ? t('newProjectModal.filesNotUploaded', { name: label })
              : t('newProjectModal.filesUploadUnconfirmed', { name: label }),
            description: refused ? e.message : undefined,
          });
        }
      }

      onCreated?.(result);
      onClose?.();
    } catch (e) {
      setError(e?.message || t('newProjectModal.couldNotCreate'));
    } finally {
      setBusy(false);
    }
  };

  // The same three steps against the cloud. The callers' onCreated selects a
  // local project by name, so it is not called: the dialog says where the
  // project went instead.
  const createInCloud = async (trimmed) => {
    try {
      const result = await cloudApi.createProject(trimmed);
      const finalName = result?.name || trimmed;
      const label = projectLabel(result) || finalName;
      const trimmedInstr = (instructions || '').trim();
      if (trimmedInstr) {
        try {
          await cloudApi.writeProjectFile(finalName, ANTON_PROJECT_INSTRUCTIONS_PATH, trimmedInstr);
        } catch (e) {
          diagnostic("renderer.cowork.components.project.NewProjectModal", "WARNING", "new_cloud_project_writing_anton_md_failed", '[new-project] cloud anton.md failed', e);
        }
      }
      let filesFailed = false;
      if (files.length) {
        try {
          const uploaded = await cloudApi.uploadProjectFiles(finalName, files);
          const notUploaded = notUploadedSentence(uploaded);
          if (notUploaded) {
            toastManager.add({
              type: 'danger',
              timeout: 0,
              title: t('newProjectModal.someFilesNotUploaded', { name: label }),
              description: notUploaded,
            });
          }
        } catch (e) {
          diagnostic("renderer.cowork.components.project.NewProjectModal", "WARNING", "new_cloud_project_uploads_failed", '[new-project] cloud uploads failed', e);
          filesFailed = true;
          toastManager.add({
            type: 'danger',
            timeout: 0,
            title: t('newProjectModal.filesUploadUnconfirmed', { name: label }),
          });
        }
      }
      // The Projects page lists cloud projects too.
      window.dispatchEvent(new CustomEvent(CLOUD_PROJECTS_CHANGED));
      if (!filesFailed) {
        toastManager.add({ type: 'success', title: t('newProjectModal.createdInCloud', { name: label }) });
      }
      onClose?.();
    } catch (e) {
      setError(e?.message || t('newProjectModal.couldNotCreate'));
    } finally {
      setBusy(false);
    }
  };

  const removeFile = (i) => setFiles((prev) => prev.filter((_, j) => j !== i));

  const chooseFolder = async () => {
    setError('');
    let result;
    try {
      result = await host.pickCodeFolder();
    } catch (e) {
      // A rejected invoke would otherwise throw out of the click handler and
      // the button would look like it did nothing.
      setError(e?.message || t('newProjectModal.couldNotOpenPicker'));
      return;
    }
    if (result?.cancelled) return;
    if (!result?.ok || !result.path) {
      setError(result?.reason || t('newProjectModal.couldNotOpenPicker'));
      return;
    }
    setFolderPath(result.path);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      width="min(560px, 92vw)"
      maxHeight="min(680px, 88vh)"
      labelledBy="new-project-title"
      dismissible={!busy}
    >
      <ModalHeader
        id="new-project-title"
        title={t('newProjectModal.title')}
        onClose={onClose}
      />
      <ModalBody>
        <div className="flex flex-col gap-[14px]">
          <Field label={t('newProjectModal.nameLabel')}>
            <Input
              ref={nameRef}
              value={name}
              onChange={(v) => setName(v)}
              placeholder="acme-engineering"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              disabled={busy}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); create(); }
              }}
              style={{
                padding: '9px 11px', borderRadius: 7,
                background: 'var(--surface-2)',
                border: '1px solid var(--line)',
                color: 'var(--ink)',
                fontFamily: FONT_BODY, fontSize: 13.5,
                outline: 'none',
              }}
            />
          </Field>

          <Field
            label={t('newProjectModal.instructionsLabel')}
            optional
            help={
              <>
                {t('newProjectModal.savedAs')} <code className="font-[family-name:var(--font-mono)] bg-surface-2 py-[1px] px-[5px] rounded-[3px] text-ink-3">.anton/anton.md</code>
              </>
            }
          >
            <Textarea
              value={instructions}
              onChange={(v) => setInstructions(v)}
              placeholder={t('newProjectModal.instructionsPlaceholder')}
              rows={5}
              disabled={busy}
              spellCheck={false}
              style={{
                padding: '9px 11px', borderRadius: 7,
                background: 'var(--surface-2)',
                border: '1px solid var(--line)',
                color: 'var(--ink)',
                fontFamily: FONT_BODY, fontSize: 13, lineHeight: 1.5,
                outline: 'none',
                resize: 'vertical',
                minHeight: 80, maxHeight: 220,
              }}
            />
          </Field>

          {askLocation && (
            <LocationChoice
              value={inCloud ? LOCATION.CLOUD : LOCATION.LOCAL}
              onChange={setLocation}
              disabled={busy}
              label={t('newProjectModal.where.label')}
              localLabel={t('newProjectModal.where.local')}
              localDescription={t('newProjectModal.where.localDescription')}
              cloudLabel={t('newProjectModal.where.cloud')}
              cloudDescription={t('newProjectModal.where.cloudDescription')}
              cloudDisabledReason={cloudUnavailableReason}
            />
          )}

          {canChooseFolder && !inCloud && (
            <Field
              label={askLocation ? t('newProjectModal.folderLabel') : t('newProjectModal.locationLabel')}
              optional
              help={
                folderPath
                  ? t('newProjectModal.locationHelpChosen')
                  : t('newProjectModal.locationHelpDefault')
              }
            >
              <div className="flex items-center gap-2">
                <Button
                  variant={folderPath ? 'subtle' : 'tinted'}
                  disabled={busy}
                  onClick={chooseFolder}
                >
                  {folderPath ? t('newProjectModal.changeFolder') : t('newProjectModal.useExistingFolder')}
                </Button>
                {folderPath && (
                  <>
                    <span
                      title={folderPath}
                      className="flex-1 min-w-0 font-[family-name:var(--font-mono)] text-[12px] text-ink-3 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left"
                    >
                      {folderPath}
                    </span>
                    <Button variant="subtle" disabled={busy} onClick={() => setFolderPath('')}>
                      {t('newProjectModal.clear')}
                    </Button>
                  </>
                )}
              </div>
            </Field>
          )}

          <div className="flex flex-col gap-[6px]">
            <span className="text-sm font-medium text-ink-2">{t('newProjectModal.filesLabel')} <span className="font-normal text-ink-4">{t('newProjectModal.optional')}</span></span>
            <div
              onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
              onDragLeave={() => setDragActive(false)}
              onDrop={onDrop}
              onClick={() => !busy && fileInputRef.current?.click()}
              className="py-[22px] px-4 rounded-[9px] text-ink-3 font-[family-name:var(--font-body)] text-[13px] text-center [transition:border-color_var(--dur-hover)_ease,background_var(--dur-hover)_ease,color_var(--dur-hover)_ease]"
              style={{
                // Dynamic (dragActive / busy) — the fill, dashed border colour,
                // and cursor all depend on drag + busy state.
                background: dragActive
                  ? 'color-mix(in srgb, var(--accent) 8%, var(--surface-2))'
                  : 'var(--surface-2)',
                border: `1px dashed ${dragActive ? 'var(--accent)' : 'var(--line-2)'}`,
                cursor: busy ? 'not-allowed' : 'pointer',
              }}
            >
              <div className="inline-flex text-ink-3 mb-2">
                {Ico.upload?.(20) || Ico.plus(20)}
              </div>
              <div className="font-medium text-ink-2">
                {t('newProjectModal.dropFiles')} <span className="text-accent">{t('newProjectModal.clickToBrowse')}</span>
              </div>
              <div className="text-[11.5px] text-ink-4 mt-1">
                {t('newProjectModal.dropHint')}
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                // Snapshot before clearing `value`: clearing empties the live
                // FileList, and React runs the setState updater after this
                // handler returns — so passing FileList alone would add nothing.
                const picked = e.target.files ? Array.from(e.target.files) : [];
                e.target.value = '';
                addFiles(picked);
              }}
            />
            <FileList files={files} onRemove={removeFile} />
          </div>

          {error && (
            <Alert variant="danger">{error}</Alert>
          )}
        </div>
      </ModalBody>

      <ModalFooter
        cancel={(
          <Button
            variant="subtle"
            onClick={() => !busy && onClose?.()}
            disabled={busy}
          >{t('newProjectModal.cancel')}</Button>
        )}
      >
        <Button
          variant="primary"
          onClick={create}
          disabled={busy || !name.trim()}
        >
          {!busy && Ico.plus(14)}
          {busy ? t('newProjectModal.creating') : t('newProjectModal.create')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
