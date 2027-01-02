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

import { useContext, useEffect, useRef, useState } from 'react';
import Ico from '../Icons';
import { Alert, Button, Field, Input, Textarea, Tooltip } from '../ui';
import { Modal, ModalHeader, ModalBody, ModalFooter } from '../ui/Modal';
import { useToastManager } from '../ui/Toast';
import { applyCommandDrafts, ProjectResourcesEditor } from '../../code/ProjectResourcesEditor';
import { rowsMissingBranch } from './repositoryRules';
import { locationRefusalOf } from './locationRefusal';
import { UnifiedProjectsContext } from '../../code/UnifiedProjectsContext';
import { projectLabel } from '../../lib/projectLabel';
import { notUploadedSentence } from '../../lib/projectUploads';
import {
  createProject,
  uploadProjectFiles,
  writeProjectFile,
  ANTON_PROJECT_INSTRUCTIONS_PATH,
} from '../../api';
import { factoryLaunch, host } from '../../../platform/host';
import { useOrgMode } from '../../../lib/orgMode';
import { useSharingCapabilities, useSharingOrgName } from '../../hooks/useOrgSharing';
import { canShareWithOrg, permissionsUnknown, SHARED_KIND } from '../../lib/orgSharing';
import { LOAD_STATUS } from '../../lib/sharingContract';
import { useTranslation } from '../../../lib/i18n';
import DesktopOfferModal, { DesktopTag } from '../DesktopOfferModal';
import { desktopOfferAvailable } from '../../lib/desktopOffer';
import { trackProjectCreated } from '../../lib/analytics';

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
          className="flex items-center gap-2 py-1.5 px-2.5 rounded-md bg-surface-2 border border-solid border-line font-[family-name:var(--font-body)] text-sm text-ink-2"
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
              className="bg-transparent border-0 p-0 text-ink-4 hover:text-danger cursor-pointer inline-grid place-items-center w-[20px] h-[20px] rounded"
            >×</button>
          </Tooltip>
        </div>
      ))}
    </div>
  );
}

/* `cloneRepositories`: a repository added by URL is cloned into a folder the
   user picks, and every repository row needs a base branch, as Factory starts
   agents only on a checkout on this computer. Without it, as in Code mode, a
   URL row is saved and cloned later.
   `forOrganization`: in org mode the project starts shared with everyone at
   the organization, as Factory's do, and the dialog says so, or says why it
   starts private. */
export default function NewProjectModal({ open, suspended = false, onClose, onCreated, onOpenConnectors, unified, connections, cloneRepositories = false, forOrganization = false, from }) {
  const shared = useContext(UnifiedProjectsContext);
  const unifiedProjects = unified ?? shared.enabled;
  const { t: tCode } = useTranslation('code');
  const { t: tFactory } = useTranslation('factory');
  const [repositories, setRepositories] = useState([]);
  const [commandDrafts, setCommandDrafts] = useState({});
  const initialized = useRef(false);
  const { t } = useTranslation('projects');
  const toastManager = useToastManager();
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const [folderPath, setFolderPath] = useState('');
  const nameRef = useRef(null);
  const fileInputRef = useRef(null);
  const missingBranch = cloneRepositories ? rowsMissingBranch(repositories) : [];

  // A chosen folder is a desktop capability: the server has to be on the same
  // machine as the folder, and it refuses the path in org mode anyway. Hidden
  // rather than offered and refused.
  const orgMode = useOrgMode();
  const canChooseFolder = (host.isElectron || unified === true) && !orgMode;
  const asksAudience = open && orgMode && forOrganization;
  const { status: audienceStatus, capabilities } = useSharingCapabilities(asksAudience);
  const orgName = useSharingOrgName(asksAudience);
  const audienceLoading = asksAudience && audienceStatus === LOAD_STATUS.LOADING;
  const sharesWithOrg = asksAudience && canShareWithOrg(capabilities, SHARED_KIND.PROJECT);
  const audienceLine = () => {
    if (!asksAudience || audienceLoading) return null;
    if (sharesWithOrg) return t(orgName ? 'newProjectModal.audience.org' : 'newProjectModal.audience.organization', { org: orgName });
    const unreachable = audienceStatus === LOAD_STATUS.ERROR || permissionsUnknown(capabilities);
    return t(unreachable ? 'newProjectModal.audience.unreachable' : 'newProjectModal.audience.roleWithheld');
  };
  // The web build keeps the field, and its button offers the desktop app.
  const offersFolder = !canChooseFolder && desktopOfferAvailable();
  const [folderOfferOpen, setFolderOfferOpen] = useState(false);

  // Reset everything when the modal opens — `open` flipping false→true
  // should always present a clean form.
  useEffect(() => {
    if (!open) {
      if (!suspended) initialized.current = false;
      return;
    }
    if (initialized.current) return;
    initialized.current = true;
    setRepositories([]);
    setCommandDrafts({});
    setName('');
    setInstructions('');
    setFiles([]);
    setBusy(false);
    setError('');
    setDragActive(false);
    setFolderPath('');
    setFolderOfferOpen(false);
    const id = requestAnimationFrame(() => nameRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open, suspended]);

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
    /* A repository still cloning would be missing from the new project, and
       one with no base branch can't start work. Enter in the name field
       reaches here past the disabled Create button. */
    if (cloning || audienceLoading || missingBranch.length) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('newProjectModal.nameRequired'));
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      /* The sidecar refuses the agent config folders its own environment
         names. One moved only in the login shell (CLAUDE_CONFIG_DIR,
         CODEX_HOME) is known to the desktop alone, so its check runs first.
         A folder that a config folder's link points to, such as a skills
         repository, can still be a Location. */
      if (folderPath) {
        const [check] = await factoryLaunch.checkExtraFolders?.([folderPath]).catch(() => null) ?? [];
        if (check?.kind === 'config_folder') {
          setError(t('newProjectModal.locationRefused.location_agent_config', { folder: folderPath }));
          return;
        }
      }
      // 1) Create the folder. Server sanitises + dedupes — `result.name`
      //    is the canonical name the rest of the steps must use.
      // Called with the name alone when no folder was chosen, so the
      // request body stays exactly what it was before this option existed.
      const resources = applyCommandDrafts(repositories, commandDrafts);
      let result;
      if (sharesWithOrg) result = await createProject(trimmed, folderPath || undefined, resources, true);
      else if (resources.length) result = await createProject(trimmed, folderPath || undefined, resources);
      else if (folderPath) result = await createProject(trimmed, folderPath);
      else result = await createProject(trimmed);
      const finalName = result?.name || trimmed;
      trackProjectCreated({
        from,
        fileCount: files.length,
        hasInstructions: Boolean((instructions || '').trim()),
        ownFolder: Boolean(folderPath),
      });

      // The server shares the project after it makes it, and leaves it private
      // when MindsHub or the save fails.
      if (sharesWithOrg && result?.access?.mode !== 'org') {
        toastManager.add({ type: 'danger', timeout: 0, title: t('newProjectModal.audience.notShared', { name: projectLabel(result) || finalName }) });
      }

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
      /* A refused Location keeps the picked folder, so Change folder is one
         click away. */
      const refusal = locationRefusalOf(e);
      if (refusal) setError(t(`newProjectModal.locationRefused.${refusal.code}`, { folder: refusal.folder || folderPath }));
      else setError(e?.message || t('newProjectModal.couldNotCreate'));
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
      dismissible={!busy && !cloning}
    >
      <ModalHeader
        id="new-project-title"
        title={t('newProjectModal.title')}
        onClose={onClose}
      />
      <ModalBody>
        <div className="flex flex-col gap-3.5">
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

          {canChooseFolder && unifiedProjects && (
            <ProjectResourcesEditor
              title={<>{tCode('projectMerge.addResources')} <span className="font-normal text-ink-4">{t('newProjectModal.optional')}</span></>}
              resources={repositories}
              connections={connections ?? shared.connections}
              onOpenConnectors={onOpenConnectors}
              computers={[]}
              availability={[]}
              commandDrafts={commandDrafts}
              disabled={busy}
              onChange={setRepositories}
              onCommandChange={(id, phase, value) => setCommandDrafts((current) => ({ ...current, [`${id}:${phase}`]: value }))}
              onFirstResource={(resourceName) => setName((current) => current || resourceName)}
              onError={setError}
              checkout={cloneRepositories ? { updateResources: setRepositories } : undefined}
              baseBranchPlaceholder={cloneRepositories ? tFactory('repositories.baseBranchPlaceholder') : undefined}
              onBusyChange={setCloning}
            />
          )}

          <Field
            label={t('newProjectModal.instructionsLabel')}
            optional
            help={
              <>
                {t('newProjectModal.savedAs')} <code className="font-[family-name:var(--font-mono)] bg-surface-2 py-[1px] px-1 rounded-[3px] text-ink-3">.anton/anton.md</code>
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

          {canChooseFolder && (
            <Field
              label={t('newProjectModal.locationLabel')}
              optional
              help={
                folderPath
                  ? t('projectLocation.withHelp', { help: t('newProjectModal.locationHelpChosen'), fixed: t('projectLocation.fixed') })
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
                      className="flex-1 min-w-0 font-[family-name:var(--font-mono)] text-sm text-ink-3 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left"
                    >
                      {/* The box cuts a long path at its start; the path itself reads left to right, so its leading slash stays in front. */}
                      <bdi dir="ltr">{folderPath}</bdi>
                    </span>
                    <Button variant="subtle" disabled={busy} onClick={() => setFolderPath('')}>
                      {t('newProjectModal.clear')}
                    </Button>
                  </>
                )}
              </div>
            </Field>
          )}

          {offersFolder && (
            <Field
              label={t('newProjectModal.locationLabel')}
              optional
              help={t('newProjectModal.locationHelpDefault')}
            >
              <div className="flex items-center gap-2">
                <Button variant="tinted" disabled={busy} onClick={() => setFolderOfferOpen(true)}>
                  {t('newProjectModal.useExistingFolder')}
                  <DesktopTag />
                </Button>
              </div>
            </Field>
          )}
          {offersFolder && (
            <DesktopOfferModal
              feature={folderOfferOpen ? 'local_folder' : null}
              entry="new_project"
              onClose={() => setFolderOfferOpen(false)}
            />
          )}

          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-ink-2">{t('newProjectModal.filesLabel')} <span className="font-normal text-ink-4">{t('newProjectModal.optional')}</span></span>
            <div
              onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
              onDragLeave={() => setDragActive(false)}
              onDrop={onDrop}
              onClick={() => !busy && fileInputRef.current?.click()}
              className="py-[22px] px-4 rounded-[9px] text-ink-3 font-[family-name:var(--font-body)] text-13 text-center [transition:border-color_var(--dur-hover)_ease,background_var(--dur-hover)_ease,color_var(--dur-hover)_ease]"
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
              <div className="text-sm text-ink-4 mt-1">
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

          {audienceLine() && <p className="m-0 text-sm text-ink-3">{audienceLine()}</p>}
          {missingBranch.length > 0 && (
            <p className="text-sm text-ink-3" role="status">
              {tFactory('repositories.dialog.missingBranch', { names: missingBranch.map((resource) => resource.name).join(', ') })}
            </p>
          )}
          {error && (
            <Alert variant="danger">{error}</Alert>
          )}
        </div>
      </ModalBody>

      <ModalFooter
        cancel={(
          <Button
            variant="subtle"
            onClick={() => !busy && !cloning && onClose?.()}
            disabled={busy || cloning}
          >{t('newProjectModal.cancel')}</Button>
        )}
      >
        <Button
          variant="primary"
          onClick={create}
          disabled={busy || cloning || audienceLoading || missingBranch.length > 0 || !name.trim()}
        >
          {!busy && Ico.plus(14)}
          {busy ? t('newProjectModal.creating') : t('newProjectModal.create')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
