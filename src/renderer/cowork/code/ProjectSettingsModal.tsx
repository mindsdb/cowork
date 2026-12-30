import { useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import Ico from '../components/Icons';
import ModelSelect from '../components/ModelSelect';
import Button from '../components/ui/Button';
import { Alert } from '../components/ui/Alert';
import Badge from '../components/ui/Badge';
import Checkbox from '../components/ui/Checkbox';
import { Collapsible } from '../components/ui/Collapsible';
import type { PendingExtraFoldersSave } from '../factory/projectSettings/FactoryProjectExtraFoldersRow';
import { useLibraryFolderOverlap, type PendingLibraryFolder } from '../factory/projectSettings/FactoryProjectLibraryFolderRow';
import { FactoryProjectKindsRow } from '../factory/projectSettings/FactoryProjectKindsRow';
import { useSharedContextDraft } from '../factory/projectSettings/FactoryProjectSharedContextRow';
import { FactoryProjectSkillList } from '../factory/projectSettings/FactoryProjectSkillList';
import { FactoryTeamSources, type TeamSourcesOptions } from '../factory/projectSettings/FactoryTeamSources';
import { useRepositoryAccounts } from '../factory/projectSettings/useRepositoryAccounts';
import { Field, FieldSet } from '../components/ui/Field';
import Input, { Textarea } from '../components/ui/Input';
import Select from '../components/ui/Select';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../components/ui/Modal';
import { rowsMissingBranch } from '../components/project/repositoryRules';
import { fetchDatasources, type ConnectorConnection } from '../api';
import { withoutRouterModels } from '../lib/modelCatalog';
import {
  buildModelPickerOptions,
  withModelPickerFallback,
  type ModelPickerMeta,
  type ModelPickerSource,
} from '../lib/modelPickerOptions';
import {
  codingApi,
  type CodeComputer,
  type CodeProject,
  type CodeProjectUpdate,
  type PermissionMode,
  type PlaybookStatus,
  type ProjectCommand,
  type ProjectResource,
  type ResourceAvailability,
  type ProjectSkillSource,
  ReasoningEffort,
  type WorkspaceMode,
} from './api';
import { DEFAULT_CODING_AGENT_MODEL, preferredCodingModel } from './defaults';
import { isPermissionMode, permissionOptions } from './permissions';
import { DEFAULT_WORKSPACE_MODE_VALUE, isWorkspaceMode, projectWorkspaceModeOptions, offersWorkspaceChoice } from './workspaceMode';
import { MODEL_DEFAULT_VALUE, effortLevelsFor, projectEffortOptions } from './reasoning';
import { parseEnvironmentVariables, parsePortNames } from './projectDefaults';
import { ProjectConnectedTools } from './ProjectConnectedTools';
import { withImportedResources, type ImportedProject } from '../factory/projectSettings/repositoryImport';
import { applyCommandDrafts, ProjectResourcesEditor } from './ProjectResourcesEditor';
import { isStaleSettingsRefusal } from './projectSettingsConflict';
import { ProjectSkillSelector } from './ProjectSkillSelector';
import { openCodePath, openCodeRepository } from './shellLinks';
import { useCodingCatalog, type CodingCatalog } from './useCodingCatalog';
import { SkillScopeContext, useSkillLibrary } from './useSkillLibrary';
import { ProjectLocationRow } from '../components/project/ProjectLocationRow';
import i18n, { useTranslation } from '../../lib/i18n';

const supportedProviders = new Set(['github', 'linear']);
const NO_MODEL_IDS: string[] = [];

type CommandPhase = ProjectCommand['phase'];

function repositoryLabel(repository: string): string {
  const normalized = repository.replace(/[\\/]+$/, '').replace(/\.git$/i, '');
  return normalized.split(/[\\/]/).filter(Boolean).at(-1) || repository;
}

export function ProjectSettingsModal({
  open,
  unified = false,
  suspended = false,
  project,
  connections,
  busy,
  onClose,
  onSave,
  onReload,
  connectorWrite,
  onOpenConnectors = () => {},
  onOpenSkills = () => {},
  onOpenProjectKinds,
  defaultEngineId = 'codex',
  defaultModel = DEFAULT_CODING_AGENT_MODEL,
  models = [],
  modelMeta = {},
  catalog,
  requireBaseBranch = false,
  cloneRepositories = false,
  onRepositoriesImported,
  baseBranchPlaceholder,
  repositoryAccounts,
  teamSources,
  skillsInView = false,
}: {
  open: boolean;
  unified?: boolean;
  suspended?: boolean;
  project: CodeProject | null;
  connections: ConnectorConnection[];
  busy: boolean;
  onClose: () => void;
  onSave: (values: CodeProjectUpdate & Pick<CodeProject, 'name' | 'resources'>) => Promise<CodeProject>;
  onReload?: () => Promise<void>;
  connectorWrite?: { projectId: string; from: string; to: string };
  onOpenConnectors?: () => void;
  onOpenSkills?: () => void;
  onOpenProjectKinds?: (projectId: string) => void;
  defaultEngineId?: string;
  defaultModel?: string;
  models?: ModelPickerSource[];
  modelMeta?: ModelPickerMeta;
  catalog?: CodingCatalog;
  /** Keep Save off while a repository row has no default branch, as the Repositories card does. */
  requireBaseBranch?: boolean;
  /** Clone a repository added by URL into a folder the user picks, as Factory needs a checkout on this computer. */
  cloneRepositories?: boolean;
  onRepositoriesImported?: (project: ImportedProject) => void;
  baseBranchPlaceholder?: string;
  /** Draw the Projects view's GitHub account picker on a line under each repository's row, as Factory needs.
   *  `inView` names the repository whose line scrolls into view and whose picker takes the focus. */
  repositoryAccounts?: { inView: string | null };
  /** Shows Factory's Team sources in place of Code's skill picker. Only
   *  Factory's Project settings passes it, so Code mode's dialog keeps its picker. */
  teamSources?: TeamSourcesOptions;
  /** Scrolls the Skills group into view once the dialog shows the project. */
  skillsInView?: boolean;
}) {
  const { t } = useTranslation('code');
  const { t: tFactory } = useTranslation('factory');
  const accountScope = useContext(SkillScopeContext);
  const projectId = project?.id;
  const warningSource = useMemo(
    () => open && projectId ? { projectId, accountScope, connections } : null,
    [open, projectId, accountScope, connections],
  );
  const [observedRefusals, setObservedRefusals] = useState<{
    source: NonNullable<typeof warningSource>; accounts: Set<string>;
  } | null>(null);
  /* A draft PR refusal changes the server's connection summary while the
     window's inventory still shows the token as healthy. Read it on open
     and when returning from Connect Apps and Data. */
  useEffect(() => {
    if (!warningSource) return;
    const request = new AbortController();
    void fetchDatasources({ signal: request.signal }).then(({ connections: rows }) => {
      if (request.signal.aborted) return;
      const accounts = new Set(rows.filter(row => row.engine === 'github' && row.github_pr_permission_refused === true).map(row => row.name));
      setObservedRefusals({ source: warningSource, accounts });
    }).catch(() => { /* Keep the window's inventory when the refresh fails. */ });
    return () => request.abort();
  }, [warningSource]);
  /* Only the warning follows this read. Replacing the project's picker
     inventory here could drop an account the user just checked from Save. */
  const latestRefusals = observedRefusals?.source === warningSource
    ? observedRefusals.accounts : undefined;
  const localCatalog = useCodingCatalog(catalog === undefined);
  const codingCatalog = catalog || localCatalog;
  const { loadModels: loadEngineModels, revision: catalogRevision } = codingCatalog;
  const [name, setName] = useState('');
  const [resources, setResources] = useState<ProjectResource[]>([]);
  // A running clone holds Save, Cancel and dismissal until its row lands.
  const [cloning, setCloning] = useState(false);
  const [computers, setComputers] = useState<CodeComputer[]>([]);
  const [availability, setAvailability] = useState<ResourceAvailability[]>([]);
  const [commandDrafts, setCommandDrafts] = useState<Record<string, string>>({});
  const [selectedConnections, setSelectedConnections] = useState<string[]>([]);
  /* Code's skill picker reads the library. Factory's Team sources, which
     replaces the picker, reads it for itself. */
  const { page: skillLibrary, loading: skillsLoading, error: skillsError } = useSkillLibrary(undefined, { enabled: open && !teamSources });
  const [selectedSkillSources, setSelectedSkillSources] = useState<ProjectSkillSource[]>([]);
  const [skillsSaving, setSkillsSaving] = useState(false);
  const [environmentText, setEnvironmentText] = useState('');
  const [portNames, setPortNames] = useState('PORT');
  const [projectEngineId, setProjectEngineId] = useState(defaultEngineId);
  const [projectModelChoice, setProjectModel] = useState(defaultModel);
  const [projectPermission, setProjectPermission] = useState<PermissionMode>('supervised');
  const [projectReasoningEffort, setProjectReasoningEffort] = useState<ReasoningEffort | null>(null);
  const [projectWorkspaceMode, setProjectWorkspaceMode] = useState<WorkspaceMode | null>(null);
  // Offer the setting only where a task can choose, as the composer does.
  const [workspaceModeChoice, setWorkspaceModeChoice] = useState(false);
  const [error, setError] = useState('');
  /* A refused save's message ends the long body, out of sight of the button
     that asked for the save, so each refusal scrolls the body down to it. */
  const [refusedSaves, setRefusedSaves] = useState(0);
  const settingsNode = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusedSaves) settingsNode.current?.scrollIntoView?.({ block: 'end' });
  }, [refusedSaves]);
  const [settingsConflict, setSettingsConflict] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const savedResources = useRef<ProjectResource[]>([]);
  const [initialRevision, setInitialRevision] = useState<string>();
  const [playbookBusy, setPlaybookBusy] = useState(false);
  const [playbookStatus, setPlaybookStatus] = useState<PlaybookStatus | null>(null);
  const initializedProjectId = useRef<string | null | undefined>(undefined);
  const projectIdForModes = project?.id ?? null;
  useEffect(() => {
    if (!open) return undefined;
    let current = true;
    void (async () => {
      try {
        const options = await codingApi.workspaceModes(projectIdForModes);
        if (current) setWorkspaceModeChoice(offersWorkspaceChoice(options));
      } catch {
        if (current) setWorkspaceModeChoice(false);
      }
    })();
    return () => { current = false; };
  }, [open, projectIdForModes]);
  const resumeWithoutReset = useRef(false);
  /* The body's scroll position, kept through a suspension, such as a skill
     opened from Team sources, so the dialog comes back where the user was.
     The dialog mounts its body after it opens, so a ref on the body's first
     node follows the scroll and puts it back when the body mounts again. */
  const bodyScroll = useRef(0);
  const scrollBack = useRef<number | null>(null);
  /* The Team sources checked for an update during this opening of the
     dialog. A suspension keeps it, and a close clears it. */
  const [checkedTeamSources] = useState(() => new Set<string>());
  const detachBody = useRef<(() => void) | null>(null);
  const bodyStart = useCallback((node: HTMLSpanElement | null) => {
    detachBody.current?.();
    detachBody.current = null;
    const body = node?.parentElement;
    if (!body) return;
    const remember = () => { bodyScroll.current = body.scrollTop; };
    body.addEventListener('scroll', remember, { passive: true });
    const top = scrollBack.current;
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (top === null) {
      bodyScroll.current = 0;
    } else {
      /* After the dialog moves focus to its first field as it opens. The
         saved place clears only once it is back, since a detach before then,
         as StrictMode's second ref call makes, cancels the restore. */
      const restore = () => {
        body.scrollTop = top;
        scrollBack.current = null;
      };
      frame = requestAnimationFrame(restore);
      timer = setTimeout(restore, 60);
    }
    detachBody.current = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      body.removeEventListener('scroll', remember);
    };
  }, []);
  const availableConnections = useMemo(() => {
    const items = new Map(
      connections
        .filter((item) => supportedProviders.has(item.engine))
        .map((item) => [`${item.engine}:${item.name}`, item]),
    );
    for (const connection of project?.connections || []) {
      const key = `${connection.provider}:${connection.name}`;
      if (!items.has(key)) {
        items.set(key, {
          engine: connection.provider,
          name: connection.name,
          display_name: connection.label,
          status: 'missing',
        });
      }
    }
    return [...items.values()];
  }, [connections, project]);

  /* The Shared context switch's unsaved position, kept while a page this dialog opened covers it. */
  const sharedContext = useSharedContextDraft(project?.id ?? null);
  const fillForm = useEffectEvent(() => {
    setName(project?.name || '');
    sharedContext.set(null);
    const nextResources = project?.resources || (project?.folders || []).map((folder) => ({
      kind: 'local_folder' as const,
      id: folder.id,
      name: folder.name,
      path: folder.path,
      computer_id: 'local',
      commands: folder.commands,
    }));
    savedResources.current = nextResources;
    setResources(nextResources);
    setCommandDrafts({});
    setSelectedConnections((project?.connections || []).map((item) => `${item.provider}:${item.name}`));
    setSelectedSkillSources((project?.skill_sources || []).map((source) => ({
      ...source,
      enabled_paths: [...source.enabled_paths],
    })));
    setEnvironmentText(Object.entries(project?.environment.variables || {}).map(([key, value]) => `${key}=${value}`).join('\n'));
    setPortNames((project?.environment.port_names || ['PORT']).join(', '));
    setProjectEngineId(project?.default_engine_id || defaultEngineId);
    setProjectModel(project?.default_model || defaultModel);
    setProjectPermission(project?.permission_mode || 'supervised');
    setProjectReasoningEffort(project?.default_reasoning_effort || null);
    setProjectWorkspaceMode(project?.default_workspace_mode || null);
    setError('');
    setPlaybookStatus(null);
    if (project?.playbook) {
      codingApi.playbook(project.id).then((status) => {
        if (initializedProjectId.current === project.id) setPlaybookStatus(status);
      }).catch((reason) => {
        if (initializedProjectId.current !== project.id) return;
        setError(reason instanceof Error ? reason.message : t('projectSettings.errors.inspectPlaybook'));
      });
    }
  });
  // The Connectors write and the saved revision are read when the editor
  // opens or resumes; a change to either is no reason to reset the draft.
  const carryConnectorWrite = useEffectEvent((projectId: string | null) => {
    if (connectorWrite && connectorWrite.projectId === projectId && connectorWrite.from === initialRevision) {
      setInitialRevision(connectorWrite.to);
    }
  });
  const savedRevision = useEffectEvent(() => project?.settings_revision);
  useEffect(() => {
    if (!open) {
      if (suspended) {
        // A form that is hidden before it first showed has no draft yet, so it still fills as it opens.
        resumeWithoutReset.current = initializedProjectId.current !== undefined;
        scrollBack.current = bodyScroll.current;
        return;
      }
      initializedProjectId.current = undefined;
      resumeWithoutReset.current = false;
      scrollBack.current = null;
      checkedTeamSources.clear();
      return;
    }
    const nextProjectId = project?.id || null;
    if (resumeWithoutReset.current) {
      resumeWithoutReset.current = false;
      initializedProjectId.current = nextProjectId;
      // An account attached during this editor's Connectors detour is already in the draft.
      carryConnectorWrite(nextProjectId);
      return;
    }
    const projectWasJustCreated = initializedProjectId.current === null && nextProjectId !== null;
    initializedProjectId.current = nextProjectId;
    setInitialRevision(savedRevision());
    setSettingsConflict(false);
    if (projectWasJustCreated) return;
    fillForm();
  // Initialize when the editor changes identity. Saving updates the selected
  // project object before slower playbook work finishes; depending on the full
  // object here would erase the in-progress playbook fields on a recoverable
  // clone/fetch error.
  }, [checkedTeamSources, defaultEngineId, defaultModel, open, project?.id, suspended, reloadCount]);

  // Connecting an account from the Connectors detour adds it to the saved
  // project; carry it into a draft that survived the detour so Save keeps it.
  // Only newly saved accounts are added: a project refresh must not re-tick
  // one the user cleared in this draft.
  const savedConnectionKeys = useRef<string[]>([]);
  /* The Extra folders row's Save while its list is unsaved, so Save changes saves it too. */
  const pendingExtraFoldersRef: PendingExtraFoldersSave = useRef(null);
  /* Set while the Library folder row holds a picked folder it hasn't saved. */
  const pendingLibraryFolderRef: PendingLibraryFolder = useRef(null);
  /* Save changes stays off while the Library folder row shows an overlap refusal. */
  const { overlapRefused, onOverlapRefused } = useLibraryFolderOverlap(resources);
  useEffect(() => {
    const keys = (project?.connections || []).map((item) => `${item.provider}:${item.name}`);
    const added = keys.filter((key) => !savedConnectionKeys.current.includes(key));
    savedConnectionKeys.current = keys;
    if (added.length) setSelectedConnections((current) => [...new Set([...current, ...added])]);
  }, [project?.connections]);

  /* Checks a GitHub account under Connectors, so Save attaches it to the project. */
  const attachGitHub = (connectionName: string) => setSelectedConnections((current) => [...new Set([...current, `github:${connectionName}`])]);
  /* Unchecks a GitHub account under Connectors that a repository's pick checked. */
  const detachGitHub = (connectionName: string) => setSelectedConnections((current) => current.filter((key) => key !== `github:${connectionName}`));
  /* Opened at Skills, the dialog scrolls that group into view when the
     group first draws, which the dialog's portal does after this
     component mounts. The ref keeps one identity, so a later render
     scrolls nothing. */
  const scrollSkillsIntoView = useCallback((node: HTMLFieldSetElement | null) => {
    node?.scrollIntoView({ block: 'start' });
  }, []);
  const accounts = useRepositoryAccounts({
    projectId: repositoryAccounts && project ? project.id : null,
    revision: reloadCount,
    resources,
    inventory: connections,
    selectedConnections,
    disabled: busy || skillsSaving,
    inView: repositoryAccounts?.inView ?? null,
    onAttach: attachGitHub,
    onDetach: detachGitHub,
    onError: setError,
  });

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    Promise.all([
      codingApi.computers(),
      projectIdForModes ? codingApi.projectResources(projectIdForModes) : Promise.resolve({ items: [] }),
    ]).then(([computerPage, resourcePage]) => {
      if (!active) return;
      setComputers(computerPage.items);
      setAvailability(resourcePage.items.map((item) => item.availability));
    }).catch((reason) => {
      if (active) setError(reason instanceof Error ? reason.message : i18n.t('projectSettings.errors.checkAvailability', { ns: 'code' }));
    });
    return () => { active = false; };
  }, [open, projectIdForModes]);

  useEffect(() => {
    if (!open || !projectEngineId) return undefined;
    void loadEngineModels(projectEngineId);
    return undefined;
  }, [loadEngineModels, catalogRevision, open, projectEngineId]);

  const engines = codingCatalog.engines;
  const rawEngineModelIds = codingCatalog.modelIds(projectEngineId) || NO_MODEL_IDS;
  // A router (Auto) picks a model per request; Code runs one coding model.
  const engineModelIds = useMemo(() => withoutRouterModels(rawEngineModelIds, modelMeta), [rawEngineModelIds, modelMeta]);
  const projectModel = engineModelIds.length
    ? preferredCodingModel(projectModelChoice, engineModelIds, defaultModel)
    : projectModelChoice;

  const projectModelOptions = useMemo(() => {
    const shared = new Map(models.map((item) => [item.id, item]));
    const available = engineModelIds.map((id) => shared.get(id) || { id, name: id });
    return buildModelPickerOptions(
      withModelPickerFallback(available, projectModel, shared.get(projectModel)?.name),
      modelMeta,
    );
  }, [engineModelIds, modelMeta, models, projectModel]);
  // A project default only makes sense among the levels its default model
  // advertises; changing the model drops a default the new one lacks.
  const projectEffortLevels = useMemo(() => effortLevelsFor(projectModel, modelMeta.modelEfforts), [modelMeta.modelEfforts, projectModel]);
  const [clampedLevels, setClampedLevels] = useState(projectEffortLevels);
  if (clampedLevels !== projectEffortLevels) {
    setClampedLevels(projectEffortLevels);
    if (projectReasoningEffort && !projectEffortLevels?.levels.includes(projectReasoningEffort)) setProjectReasoningEffort(null);
  }

  const availableEngines = engines.filter((engine) => engine.available);
  const missingBranch = requireBaseBranch ? rowsMissingBranch(resources) : [];

  const updateCommand = (folderId: string, phase: CommandPhase, value: string) => {
    setCommandDrafts((current) => ({ ...current, [`${folderId}:${phase}`]: value }));
    setError('');
  };

  const save = async () => {
    if (!name.trim()) { setError(t('projectSettings.errors.nameRequired')); return; }
    if (!unified && !resources.length) { setError(t('projectSettings.errors.resourceRequired')); return; }
    setSkillsSaving(true);
    try {
      const normalizedResources = applyCommandDrafts(resources, commandDrafts);
      const projectConnections = availableConnections.filter((item) => selectedConnections.includes(`${item.engine}:${item.name}`)).map((item) => ({
        provider: item.engine as 'github' | 'linear' | 'slack',
        name: item.name,
        label: item.display_name || item.label || item.name,
      }));
      const variables = Object.fromEntries(parseEnvironmentVariables(environmentText));
      const parsedPortNames = parsePortNames(portNames);
      /* A refused list shows on its row, and the dialog stays open with nothing else saved. */
      if (pendingExtraFoldersRef.current && !await pendingExtraFoldersRef.current()) return;
      const saved = await onSave({
        ...(project && initialRevision ? { expected_settings_revision: initialRevision } : {}),
        name: name.trim(), resources: normalizedResources, connections: projectConnections,
        environment: { variables, port_names: parsedPortNames },
        skill_sources: selectedSkillSources,
        default_engine_id: projectEngineId,
        default_model: projectModel,
        default_reasoning_effort: projectReasoningEffort,
        permission_mode: projectPermission,
        default_workspace_mode: projectWorkspaceMode,
      });
      savedResources.current = saved.resources;
      /* The repositories' accounts save after the project, so an account the
         Connections card attached in this edit is attached when a pick names
         it. A refused pick keeps the dialog open, and its next Save checks
         against the revision this one saved. */
      if (!await accounts.save()) {
        if (saved.settings_revision) setInitialRevision(saved.settings_revision);
        return;
      }
      /* A failed save shows on its row, and the dialog stays open with the rest saved. */
      if (sharedContext.pendingSaveRef.current && !await sharedContext.pendingSaveRef.current()) {
        if (saved.settings_revision) setInitialRevision(saved.settings_revision);
        return;
      }
      /* A Library folder's Save can't be undone, so only its row's own Save
         saves a picked folder. The dialog stays open with the rest saved, and
         the row asks for that Save or a discard. */
      if (pendingLibraryFolderRef.current) {
        if (saved.settings_revision) setInitialRevision(saved.settings_revision);
        pendingLibraryFolderRef.current();
        return;
      }
      onClose();
    } catch (reason) {
      /* Only the stale-revision refusal reads as "settings changed". Any
         other 409, such as two team skills of one name, shows its own detail
         and leaves Save on. */
      if (initialRevision && isStaleSettingsRefusal(reason)) {
        setSettingsConflict(true);
        setError(t('factory:repositories.dialog.settingsChanged'));
        window.dispatchEvent(new Event('anton:projects-changed'));
      } else setError(reason instanceof Error ? reason.message : t('projectSettings.errors.save'));
      setRefusedSaves((count) => count + 1);
    } finally {
      setPlaybookBusy(false);
      setSkillsSaving(false);
    }
  };

  const reload = async () => {
    if (!onReload) return;
    setSkillsSaving(true);
    try {
      await onReload();
      setReloadCount((value) => value + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('projects.loadFailed'));
    } finally {
      setSkillsSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      // Creating asks only for a name and code, so it keeps the narrower width.
      width={project ? undefined : 'min(560px, 92vw)'}
      maxHeight="min(720px, 88vh)"
      labelledBy="code-project-settings-title"
      dismissible={!busy && !skillsSaving && !cloning}
      waitsForSignInTab
    >
      <ModalHeader
        id="code-project-settings-title"
        title={project ? t('projectSettings.title') : t('projectSettings.newTitle')}
        subtitle={project ? t('projectSettings.subtitle') : undefined}
        onClose={onClose}
      />
      <ModalBody>
        <span ref={bodyStart} aria-hidden="true" className="block h-0" />
        <div ref={settingsNode} className="code-project-settings">
          <Field label={t('projectSettings.name')} heading>
            <Input value={name} onChange={setName} placeholder="atlas" spellCheck={false} autoFocus />
          </Field>
          {project && <ProjectLocationRow projectId={project.id} />}

          <ProjectResourcesEditor
            connections={connections}
            onOpenConnectors={onOpenConnectors}
            onRepositoryConnection={attachGitHub}
            resources={resources}
            computers={computers}
            availability={availability}
            commandDrafts={commandDrafts}
            disabled={busy || skillsSaving}
            onChange={setResources}
            onCommandChange={updateCommand}
            onFirstResource={(resourceName) => { if (!name) setName(resourceName); }}
            onError={setError}
            title={unified ? t('projectMerge.repositories') : undefined}
            allowMultiple={!!project}
            savedResourceCount={project?.resources?.length}
            resourceLimit={project?.max_project_resources}
            checkout={cloneRepositories ? { updateResources: setResources } : undefined}
            baseBranchPlaceholder={baseBranchPlaceholder}
            onBusyChange={setCloning}
            repositoryLine={repositoryAccounts ? accounts.line : undefined}
            repositoryImport={project && onRepositoriesImported && initialRevision && !settingsConflict ? {
              projectId: project.id,
              revision: initialRevision,
              onImported: (saved) => {
                const before = savedResources.current;
                setResources(current => withImportedResources(current, before, saved.resources));
                savedResources.current = saved.resources;
                setInitialRevision(saved.settings_revision);
                onRepositoriesImported(saved);
              },
              onStale: () => {
                setSettingsConflict(true);
                setError(t('factory:repositories.dialog.settingsChanged'));
                window.dispatchEvent(new Event('anton:projects-changed'));
              },
            } : undefined}
          />
          {accounts.notice}

          {/* Creating asks only for a name and code. Connectors, skills and
              task defaults are optional, so they wait for Project settings.
              A repository picked through a GitHub account still records that
              connection, it just isn't shown here. An account a repository
              holds, or one picked for it on its line, stays checked. */}
          {project && <ProjectConnectedTools
            required={resources.flatMap((resource) => resource.kind === 'repository'
              ? [resource.connector_name, accounts.picks[resource.id]].flatMap((name) => name ? [`github:${name}`] : [])
              : [])}
            connections={availableConnections}
            latestRefusals={latestRefusals}
            selected={selectedConnections}
            onChange={setSelectedConnections}
            onOpenConnectors={onOpenConnectors}
            leavingDisabled={cloning}
          />}

          {project && <>
            <FieldSet ref={skillsInView ? scrollSkillsIntoView : undefined} legend={t('projectSettings.skills')}>
              {teamSources?.onOpenSkill && <FactoryProjectSkillList key={JSON.stringify([accountScope, project.id])} projectName={project.name}
                onOpen={slug => teamSources.onOpenSkill?.(slug, project.id)} openLibrary={onOpenSkills} />}
              {teamSources ? (
                <FactoryTeamSources
                  key={JSON.stringify([accountScope, project.id])}
                  projectId={project.id}
                  projectName={project.name}
                  selected={selectedSkillSources}
                  onChange={setSelectedSkillSources}
                  disabled={busy || skillsSaving || cloning}
                  onOpenSkill={teamSources.onOpenSkill}
                  checked={checkedTeamSources}
                />
              ) : (
                <ProjectSkillSelector
                  items={skillLibrary.items}
                  selected={selectedSkillSources}
                  loading={skillsLoading}
                  error={skillsError}
                  onChange={setSelectedSkillSources}
                  onOpenSkills={onOpenSkills}
                  leavingDisabled={cloning}
                />
              )}
            </FieldSet>

            {open && onOpenProjectKinds && <FactoryProjectKindsRow key={JSON.stringify([accountScope, project.id])} projectId={project.id} projectName={project.name} onEdit={onOpenProjectKinds} disabled={busy || skillsSaving || cloning} pendingExtraFoldersRef={pendingExtraFoldersRef} pendingLibraryFolderRef={pendingLibraryFolderRef} onLibraryFolderOverlap={onOverlapRefused} sharedContext={sharedContext} />}

            {project.playbook && (
              <FieldSet legend={t('projectSettings.teamSetup.title')}>
                <div className="code-team-setup__connected">
                <div className="code-team-setup__summary">
                  <span className="code-team-setup__icon" aria-hidden="true">{Ico.cube(16)}</span>
                  <div>
                    <strong>{repositoryLabel(project.playbook.repository)}</strong>
                    <span>{t('projectSettings.teamSetup.summary', { branch: project.playbook.branch, count: playbookStatus?.items.filter((item) => item.enabled).length || 0 })}</span>
                  </div>
                  {playbookStatus?.update_available && <Badge variant="warning" size="sm">{t('projectSettings.teamSetup.updateAvailable')}</Badge>}
                </div>
                <div className="code-playbook-actions">
                  <Button size="sm" variant="subtle" disabled={playbookBusy} onClick={async () => {
                    setPlaybookBusy(true); setError('');
                    try { setPlaybookStatus(await codingApi.refreshPlaybook(project.id)); }
                    catch (reason) { setError(reason instanceof Error ? reason.message : t('projectSettings.errors.checkTeamSetup')); }
                    finally { setPlaybookBusy(false); }
                  }}>{t('projectSettings.teamSetup.checkForUpdates')}</Button>
                </div>

                {playbookStatus?.update_available && (
                  <Collapsible className="code-playbook-update" title={t('projectSettings.teamSetup.reviewUpdate')}>
                    <pre>{playbookStatus.diff || t('projectSettings.teamSetup.newerRevision')}</pre>
                    <Button size="sm" variant="primary" disabled={playbookBusy} onClick={async () => {
                      setPlaybookBusy(true); setError('');
                      try { setPlaybookStatus(await codingApi.applyPlaybook(project.id)); }
                      catch (reason) { setError(reason instanceof Error ? reason.message : t('projectSettings.errors.applyTeamSetup')); }
                      finally { setPlaybookBusy(false); }
                    }}>{t('projectSettings.teamSetup.applyUpdate')}</Button>
                  </Collapsible>
                )}

                {!!playbookStatus?.items.length && (
                  <Collapsible
                    className="code-playbook-items"
                    title={t('projectSettings.teamSetup.includedGuidance')}
                    meta={t('projectSettings.teamSetup.includedCount', { enabled: playbookStatus.items.filter((item) => item.enabled).length, total: playbookStatus.items.length })}
                  >
                    <div>
                      {playbookStatus.items.map((item) => (
                        <label key={item.path}>
                          <Checkbox size="sm" aria-label={item.name} checked={item.enabled} disabled={playbookBusy} onCheckedChange={async () => {
                            const enabled = playbookStatus.items
                              .filter((candidate) => candidate.path === item.path ? !item.enabled : candidate.enabled)
                              .map((candidate) => candidate.path);
                            setPlaybookBusy(true); setError('');
                            try { setPlaybookStatus(await codingApi.setPlaybookItems(project.id, enabled)); }
                            catch (reason) { setError(reason instanceof Error ? reason.message : t('projectSettings.errors.updateGuidance')); }
                            finally { setPlaybookBusy(false); }
                          }} />
                          <span className="code-playbook-items__copy"><strong>{item.name}</strong><small>{item.kind}</small></span>
                        </label>
                      ))}
                    </div>
                  </Collapsible>
                )}

                <Collapsible className="code-team-setup__details" title={t('projectSettings.teamSetup.details')}>
                  <dl>
                    <div><dt>{t('projectSettings.teamSetup.source')}</dt><dd title={project.playbook.repository}>{project.playbook.repository}</dd></div>
                    <div><dt>{t('projectSettings.teamSetup.revision')}</dt><dd>{playbookStatus?.current_revision?.slice(0, 8) || t('projectSettings.teamSetup.checking')}</dd></div>
                  </dl>
                  <div>
                    <Button size="sm" variant="subtle" onClick={() => void openCodeRepository(project.playbook!.repository).catch((reason) => setError(reason instanceof Error ? reason.message : t('projectSettings.errors.openRepository')))}>{t('projectSettings.teamSetup.openSource')}</Button>
                    {project.playbook.cache_path && <Button size="sm" variant="subtle" onClick={() => void openCodePath(project.playbook!.cache_path!)}>{t('projectSettings.teamSetup.openLocalCopy')}</Button>}
                  </div>
                </Collapsible>
                {playbookStatus?.error && <Alert variant="danger" className="code-project-error">{playbookStatus.error}</Alert>}
                </div>
              </FieldSet>
            )}

            <FieldSet legend={t('projectSettings.defaults.title')}>
              <div className="code-project-columns">
                <Field label={t('projectSettings.defaults.agent')}><Select value={projectEngineId} onValueChange={setProjectEngineId} options={availableEngines.map((engine) => ({ value: engine.id, label: engine.label }))} ariaLabel={t('projectSettings.defaults.agentAriaLabel')} /></Field>
                <Field label={t('projectSettings.defaults.model')}><ModelSelect value={projectModel} onValueChange={setProjectModel} options={projectModelOptions} ariaLabel={t('projectSettings.defaults.modelAriaLabel')} placeholder={t('projectSettings.defaults.modelPlaceholder')} emptyText={t('projectSettings.defaults.noModels')} onOpenChange={(opened: boolean) => { if (opened) void modelMeta.onRefresh?.(); }} /></Field>
                {projectEffortLevels && (
                  <Field label={t('projectSettings.defaults.reasoning')}><Select value={projectReasoningEffort || MODEL_DEFAULT_VALUE} onValueChange={(value) => setProjectReasoningEffort(value === MODEL_DEFAULT_VALUE ? null : value)} options={projectEffortOptions(projectEffortLevels)} ariaLabel={t('projectSettings.defaults.reasoningAriaLabel')} /></Field>
                )}
                <Field label={t('projectSettings.defaults.permissions')}><Select value={projectPermission} onValueChange={(value) => {
                  if (isPermissionMode(value)) setProjectPermission(value);
                }} options={permissionOptions(projectPermission)} ariaLabel={t('projectSettings.defaults.permissionsAriaLabel')} /></Field>
                {workspaceModeChoice && (
                  <Field label={t('projectSettings.defaults.workspace')}><Select
                    value={projectWorkspaceMode || DEFAULT_WORKSPACE_MODE_VALUE}
                    onValueChange={(value) => setProjectWorkspaceMode(isWorkspaceMode(value) ? value : null)}
                    options={projectWorkspaceModeOptions()}
                    ariaLabel={t('projectSettings.defaults.workspaceAriaLabel')}
                  /></Field>
                )}
              </div>
            </FieldSet>

            <FieldSet legend={t('projectSettings.environment.title')}>
              <div className="grid gap-3">
                <Field label={t('projectSettings.environment.ports')} help={t('projectSettings.environment.portsHelp')}>
                  <Input variant="mono" value={portNames} onChange={setPortNames} placeholder="PORT, API_PORT" />
                </Field>
                <Field label={t('projectSettings.environment.variables')} help={t('projectSettings.environment.variablesHelp')}>
                  <Textarea variant="mono" value={environmentText} onChange={setEnvironmentText} placeholder={'API_URL=http://127.0.0.1\nNODE_ENV=development'} rows={3} />
                </Field>
              </div>
            </FieldSet>
          </>}
          {missingBranch.length > 0 && (
            <p className="text-sm text-ink-3" role="status">
              {tFactory('repositories.dialog.missingBranch', { names: missingBranch.map((resource) => resource.name).join(', ') })}
            </p>
          )}
          {error && <Alert variant="danger">{error}</Alert>}
          {settingsConflict && onReload && <Button size="sm" onClick={reload} disabled={busy || skillsSaving}>{t('repositoryDrawer.refresh')}</Button>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy || skillsSaving || cloning}>{t('projectSettings.cancel')}</Button>}>
        <Button variant="primary" onClick={() => void save()} disabled={busy || skillsSaving || playbookBusy || cloning || settingsConflict || !name.trim() || (!unified && !resources.length) || missingBranch.length > 0 || overlapRefused}>
          {busy || skillsSaving || playbookBusy
            ? (project ? t('projectSettings.saving') : t('projectSettings.creating'))
            : project ? t('projectSettings.save') : <>{Ico.plus(14)} {t('projectSettings.create')}</>}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
