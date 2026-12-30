import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { codingApi } from '../../code/api';
import { parseCommandLine } from '../../code/commandLine';
import { applyCommandDrafts, ProjectResourcesEditor, resourceLocation } from '../../code/ProjectResourcesEditor';
import { servesFactoryApiVersion } from '../../factory/factoryVersion';
import { rereadFactoryVersion, useFactoryVersion } from '../../factory/useFactoryVersion';
import { ProjectConnections } from '../../factory/projects/ProjectConnections';
import { ClaudeTrustLine } from '../../factory/projects/ClaudeTrustLine';
import { ClaudeTrustQuestion } from '../../factory/projects/ClaudeTrustQuestion';
import { claudeTrustQuestionDue, dismissClaudeTrustQuestion, targetKey, trustAnswer } from '../../factory/projects/claudeTrust';
import { useClaudeTrust, useClaudeTrustDismissals } from '../../factory/projects/useClaudeTrust';
import { FactoryProjectKindsRow } from '../../factory/projectSettings/FactoryProjectKindsRow';
import { useLibraryFolderOverlap } from '../../factory/projectSettings/FactoryProjectLibraryFolderRow';
import { useSharedContextDraft } from '../../factory/projectSettings/FactoryProjectSharedContextRow';
import { RailCard } from '../rail/RailCard';
import { ProjectLocationRow } from './ProjectLocationRow';
import { Alert, Button } from '../ui';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../ui/Modal';
import { isStaleSettingsRefusal } from '../../code/projectSettingsConflict';
import { withImportedResources } from '../../factory/projectSettings/repositoryImport';
import { rowsMissingBranch } from './repositoryRules';

const COMMAND_PHASES = ['setup', 'validate', 'run'];

// The first command field that doesn't parse, such as an unclosed quote, with
// its row, so Save names the row and sends nothing.
function unparsedCommand(resources, drafts) {
  for (const resource of resources) {
    for (const phase of COMMAND_PHASES) {
      const value = drafts[`${resource.id}:${phase}`];
      if (!value?.trim()) continue;
      try {
        parseCommandLine(value);
      } catch (reason) {
        return { resource, message: reason instanceof Error ? reason.message : String(reason) };
      }
    }
  }
  return null;
}

/* onOpenProjectSettings, when given, opens Factory's Project settings in this
   card's place and calls back once it closes, so the card reads the project
   again; without it, the card's own dialog edits the repositories. It is
   given only while Factory runs the project's agents, so it also turns on
   the Claude Code trust question and each repository's trust line.
   endSignInWait is set while a sign-in tab keeps the dialogs here away
   (useWaitForSignInTab), and a click that asks for one calls it. */
export default function ProjectRepositories({ project, connections, onNavigateToConnectors, onOpenProjectKinds, onOpenProjectSettings, allowRepositoryImport = false, suspended = false, endSignInWait = null }) {
  const { t } = useTranslation('code');
  const { t: tFactory } = useTranslation('factory');
  const [resourceProject, setResourceProject] = useState(null);
  const resources = resourceProject?.resources;
  const [computers, setComputers] = useState([]);
  const [draft, setDraft] = useState(null);
  const savedResources = useRef([]);
  const [draftRevision, setDraftRevision] = useState(null);
  const [settingsConflict, setSettingsConflict] = useState(false);
  const [commands, setCommands] = useState({});
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  /* The Extra folders row's Save while its list is unsaved, so Save changes saves it too. */
  const pendingExtraFoldersRef = useRef(null);
  /* Set while the Library folder row holds a picked folder it hasn't saved. */
  const pendingLibraryFolderRef = useRef(null);
  /* Save changes stays off while the Library folder row shows an overlap refusal. */
  const { overlapRefused, onOverlapRefused } = useLibraryFolderOverlap(draft);
  /* The Shared context switch's unsaved position, which Save changes saves. */
  const sharedContext = useSharedContextDraft(project.id);
  const [cloning, setCloning] = useState(false);
  const [revision, setRevision] = useState(0);
  const [resourcesRevision, setResourcesRevision] = useState(-1);
  const [connectionsSaving, setConnectionsSaving] = useState(false);
  /* The shared read of the sidecar's Factory API. Its refresh reads
     a failed answer again; a refusal from the Connections card's write, or
     its own Try again, reads even a kept version again, since the sidecar may
     have restarted into other code. */
  const { result: factoryVersion, refresh: retryProbe } = useFactoryVersion();
  const probeFailed = factoryVersion?.kind === 'failed';
  const supportsConnections = servesFactoryApiVersion(factoryVersion, 2);
  const editing = draft !== null;
  /* Whether Factory's Project settings, opened from this card, is open. */
  const [factorySettingsOpen, setFactorySettingsOpen] = useState(false);
  const trust = useClaudeTrust(project.id, { active: Boolean(onOpenProjectSettings), revision });
  const trustRows = trust.load.kind === 'ready' ? trust.load.rows : null;
  const trustDismissals = useClaudeTrustDismissals();
  /* Set by a repository's Answer, which opens the question again. */
  const [answering, setAnswering] = useState(false);
  const questionShown = trustRows !== null && !suspended && !editing && !factorySettingsOpen
    && (answering || claudeTrustQuestionDue(trustDismissals, project.id, trustRows));
  /* Every way the question closes keeps the folders it listed out of the
     next automatic opening, so only a folder listed later opens it again. */
  const closeQuestion = () => {
    if (trustRows) dismissClaudeTrustQuestion(project.id, trustRows);
    setAnswering(false);
  };
  const trustRowOf = (resource) => trustRows?.find((row) => targetKey(row.target) === targetKey({ kind: 'repository', target: resource.id }));
  /* Each repository's name, where focus goes once its line's Trust lands and the line goes. */
  const repositoryNames = useRef(new Map());

  useEffect(() => {
    if (!editing) return;
    let active = true;
    codingApi.computers().then((page) => {
      if (active) setComputers(page.items);
    }).catch(() => {
      // The recorded computer ID still identifies the folder while the inventory is unavailable.
      if (active) setComputers([]);
    });
    return () => { active = false; };
  }, [editing]);

  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener('anton:projects-changed', refresh);
    return () => window.removeEventListener('anton:projects-changed', refresh);
  }, []);

  useEffect(() => {
    let active = true;
    codingApi.project(project.id).then((result) => {
      if (active) {
        setResourceProject(result);
        setResourcesRevision(revision);
        setLoadError('');
      }
    }).catch((reason) => {
      if (active) setLoadError(reason.message || t('projects.loadFailed'));
    });
    return () => { active = false; };
  }, [project.id, revision, t]);

  const startDraft = (snapshot) => {
    savedResources.current = snapshot.resources;
    setDraft(snapshot.resources);
    setDraftRevision(snapshot.settings_revision);
    setCommands({});
    setSettingsConflict(false);
    setError('');
  };
  const close = () => { setDraft(null); setError(''); sharedContext.set(null); };
  const missingBranch = draft ? rowsMissingBranch(draft) : [];
  const save = async () => {
    const unparsed = unparsedCommand(draft, commands);
    if (unparsed) {
      setError(tFactory('repositories.dialog.commandError', { name: unparsed.resource.name, message: unparsed.message }));
      return;
    }
    setSaving(true);
    try {
      /* A refused list shows on its row, and the dialog stays open with nothing else saved. */
      if (pendingExtraFoldersRef.current && !await pendingExtraFoldersRef.current()) return;
      const result = await codingApi.updateProject(project.id, {
        resources: applyCommandDrafts(draft, commands),
        ...(draftRevision ? { expected_settings_revision: draftRevision } : {}),
      });
      setResourceProject(result);
      savedResources.current = result.resources;
      window.dispatchEvent(new Event('anton:projects-changed'));
      /* A failed save shows on its row, and the dialog stays open with the rest saved. */
      if (sharedContext.pendingSaveRef.current && !await sharedContext.pendingSaveRef.current()) {
        if (result.settings_revision) setDraftRevision(result.settings_revision);
        return;
      }
      /* A Library folder's Save can't be undone, so only its row's own Save
         saves a picked folder. The dialog stays open with the rest saved, and
         the row asks for that Save or a discard. The next Save checks
         against the revision this one saved. */
      if (pendingLibraryFolderRef.current) {
        if (result.settings_revision) setDraftRevision(result.settings_revision);
        pendingLibraryFolderRef.current();
        return;
      }
      close();
    } catch (reason) {
      if (draftRevision && isStaleSettingsRefusal(reason)) {
        setSettingsConflict(true);
        setError(tFactory('repositories.dialog.settingsChanged'));
        setRevision((value) => value + 1);
      } else setError(reason.message || t('projectSettings.errors.save'));
    } finally {
      setSaving(false);
    }
  };
  const reloadDraft = async () => {
    setSaving(true);
    try {
      const latest = await codingApi.project(project.id);
      setResourceProject(latest);
      startDraft(latest);
    } catch (reason) {
      setError(reason.message || t('projects.loadFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (<>
    <RailCard title={t('projectMerge.repositories')} defaultOpen>
      <div className="flex flex-col items-start gap-2">
        <span className="text-sm text-ink-3 break-all">
          {project.capabilities?.directoryIsExternal ? project.path : t('projectMerge.noFolder')}
        </span>
        {resources?.length > 0 && <ul className="m-0 flex w-full list-none flex-col gap-2 p-0">
          {resources.map((resource) => {
            const location = resourceLocation(resource);
            const trustRow = trustRowOf(resource);
            return <li key={resource.id} className="min-w-0 text-sm text-ink-2">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="break-all font-medium outline-none" tabIndex={-1} ref={(node) => {
                  if (node) repositoryNames.current.set(resource.id, node);
                  else repositoryNames.current.delete(resource.id);
                }}>{resource.name}</span>
                {resource.default_branch && <code className="text-xs text-ink-3">{resource.default_branch}</code>}
              </div>
              {location !== resource.name && <code className="block break-all text-xs text-ink-3">{location}</code>}
              {trustRow && <ClaudeTrustLine row={trustRow} rows={trustRows} place="card"
                onTrust={(row) => trust.save([trustAnswer(row)])}
                onTrusted={() => repositoryNames.current.get(resource.id)?.focus()}
                onAnswer={() => { endSignInWait?.(); setAnswering(true); }} />}
            </li>;
          })}
        </ul>}
        {loadError && <Alert variant="danger">{loadError}</Alert>}
        {resources && <Button size="sm" variant="subtle" disabled={connectionsSaving || resourcesRevision !== revision} onClick={() => {
          endSignInWait?.();
          /* The dialog that waited comes back with its edits. */
          if (endSignInWait && (editing || factorySettingsOpen)) return;
          if (!onOpenProjectSettings) return startDraft(resourceProject);
          setFactorySettingsOpen(true);
          onOpenProjectSettings(() => { setFactorySettingsOpen(false); setRevision((value) => value + 1); });
        }}>{t('projectSettings.title')}</Button>}
        {loadError && <Button size="sm" variant="subtle" onClick={() => {
          setLoadError(''); setRevision((value) => value + 1);
        }}>{t('repositoryPicker.tryAgain')}</Button>}
      </div>
      {draft && !suspended && <Modal open onClose={close} labelledBy="project-repositories-title" size="md" dismissible={!saving && !cloning} waitsForSignInTab>
        <ModalHeader id="project-repositories-title" title={t('projectSettings.title')} onClose={close} />
        <ModalBody>
          <ProjectLocationRow projectId={project.id} project={project} />
          <ProjectResourcesEditor
            title={t('projectMerge.repositories')}
            resources={draft} connections={connections} computers={computers} availability={[]}
            savedResourceCount={resources.length} resourceLimit={resourceProject.max_project_resources}
            commandDrafts={commands} disabled={saving}
            onChange={setDraft}
            onCommandChange={(id, phase, value) => setCommands((current) => ({ ...current, [`${id}:${phase}`]: value }))}
            onError={setError}
            checkout={{ updateResources: (change) => setDraft((current) => current && change(current)) }}
            baseBranchPlaceholder={tFactory('repositories.baseBranchPlaceholder')}
            onBusyChange={setCloning}
            repositoryImport={allowRepositoryImport && draftRevision && !settingsConflict ? {
              projectId: project.id,
              revision: draftRevision,
              onImported: (saved) => {
                const before = savedResources.current;
                setDraft(current => withImportedResources(current, before, saved.resources));
                savedResources.current = saved.resources;
                setDraftRevision(saved.settings_revision);
                setResourceProject(saved);
              },
              onStale: () => {
                setSettingsConflict(true);
                setError(tFactory('repositories.dialog.settingsChanged'));
                setRevision(value => value + 1);
              },
            } : undefined}
          />
          {/* Editing kinds suspends this dialog, so it waits for a running clone. */}
          {onOpenProjectKinds && <FactoryProjectKindsRow projectId={project.id} projectName={project.name} onEdit={onOpenProjectKinds} disabled={saving || cloning} pendingExtraFoldersRef={pendingExtraFoldersRef} pendingLibraryFolderRef={pendingLibraryFolderRef} onLibraryFolderOverlap={onOverlapRefused} sharedContext={sharedContext} />}
          {missingBranch.length > 0 && (
            <p className="text-sm text-ink-3" role="status">
              {tFactory('repositories.dialog.missingBranch', { names: missingBranch.map((resource) => resource.name).join(', ') })}
            </p>
          )}
          {error && <Alert variant="danger">{error}</Alert>}
          {settingsConflict && <Button size="sm" onClick={reloadDraft} disabled={saving}>{t('repositoryDrawer.refresh')}</Button>}
        </ModalBody>
        <ModalFooter cancel={<Button variant="subtle" onClick={close} disabled={saving || cloning}>{t('projectSettings.cancel')}</Button>}>
          <Button variant="primary" onClick={save} disabled={saving || cloning || settingsConflict || missingBranch.length > 0 || overlapRefused}>{t('projectSettings.save')}</Button>
        </ModalFooter>
      </Modal>}
    </RailCard>
    {/* Beside the card, so the question opens while the card is collapsed. */}
    {questionShown && <ClaudeTrustQuestion projectName={project.name} rows={trustRows} opensItself={!answering}
      onSave={trust.save} onStale={trust.reread} onClose={closeQuestion} />}
    {(probeFailed || (supportsConnections && resources)) && (
      <RailCard title={tFactory('connections.title')} defaultOpen>
        {probeFailed && <div className="grid gap-2">
          <Alert variant="danger">{tFactory('connections.loadFailed')}</Alert>
          <Button size="sm" onClick={retryProbe}>{t('repositoryPicker.tryAgain')}</Button>
        </div>}
        {supportsConnections && resources && <ProjectConnections projectId={project.id} inventory={connections} resources={resources}
          revision={revision} conditionalWrites={servesFactoryApiVersion(factoryVersion, 3)}
          onRetryVersion={rereadFactoryVersion} onSavingChange={setConnectionsSaving} onOpenApps={onNavigateToConnectors} />}
      </RailCard>
    )}
  </>);
}
