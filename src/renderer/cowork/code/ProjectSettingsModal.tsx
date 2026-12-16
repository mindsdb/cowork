import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';

import Ico from '../components/Icons';
import ModelSelect from '../components/ModelSelect';
import Button from '../components/ui/Button';
import { Alert } from '../components/ui/Alert';
import Badge from '../components/ui/Badge';
import Checkbox from '../components/ui/Checkbox';
import { Collapsible } from '../components/ui/Collapsible';
import { Field, FieldSet } from '../components/ui/Field';
import Input, { Textarea } from '../components/ui/Input';
import Select from '../components/ui/Select';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../components/ui/Modal';
import type { ConnectorConnection } from '../api';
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
  type PermissionMode,
  type PlaybookStatus,
  type ProjectCommand,
  type ProjectResource,
  type ResourceAvailability,
  type ProjectSkillSource,
  ReasoningEffort,
  type WorkspaceMode,
} from './api';
import { formatCommandLine, parseCommandLine } from './commandLine';
import { DEFAULT_CODING_AGENT_MODEL, preferredCodingModel } from './defaults';
import { isPermissionMode, permissionOptions } from './permissions';
import { DEFAULT_WORKSPACE_MODE_VALUE, isWorkspaceMode, projectWorkspaceModeOptions, offersWorkspaceChoice } from './workspaceMode';
import { MODEL_DEFAULT_VALUE, effortLevelsFor, projectEffortOptions } from './reasoning';
import { parseEnvironmentVariables, parsePortNames } from './projectDefaults';
import { ProjectConnectedTools } from './ProjectConnectedTools';
import { ProjectResourcesEditor } from './ProjectResourcesEditor';
import { ProjectSkillSelector } from './ProjectSkillSelector';
import { openCodePath, openCodeRepository } from './shellLinks';
import { useCodingCatalog, type CodingCatalog } from './useCodingCatalog';
import { useSkillLibrary } from './useSkillLibrary';
import i18n, { useTranslation } from '../../lib/i18n';

const supportedProviders = new Set(['github', 'linear']);
const NO_MODEL_IDS: string[] = [];

type CommandPhase = ProjectCommand['phase'];

function command(id: string, phase: CommandPhase): ProjectCommand {
  const labels: Record<CommandPhase, string> = { setup: 'Set up', validate: 'Validate', run: 'Run' };
  return { id, label: labels[phase], argv: [], phase };
}

function repositoryLabel(repository: string): string {
  const normalized = repository.replace(/[\\/]+$/, '').replace(/\.git$/i, '');
  return normalized.split(/[\\/]/).filter(Boolean).at(-1) || repository;
}

export function ProjectSettingsModal({
  open,
  suspended = false,
  project,
  connections,
  busy,
  onClose,
  onSave,
  onOpenConnectors = () => {},
  onOpenSkills = () => {},
  defaultEngineId = 'codex',
  defaultModel = DEFAULT_CODING_AGENT_MODEL,
  models = [],
  modelMeta = {},
  catalog,
}: {
  open: boolean;
  suspended?: boolean;
  project: CodeProject | null;
  connections: ConnectorConnection[];
  busy: boolean;
  onClose: () => void;
  onSave: (values: Partial<CodeProject> & Pick<CodeProject, 'name' | 'resources'>) => Promise<CodeProject>;
  onOpenConnectors?: () => void;
  onOpenSkills?: () => void;
  defaultEngineId?: string;
  defaultModel?: string;
  models?: ModelPickerSource[];
  modelMeta?: ModelPickerMeta;
  catalog?: CodingCatalog;
}) {
  const { t } = useTranslation('code');
  const localCatalog = useCodingCatalog(catalog === undefined);
  const codingCatalog = catalog || localCatalog;
  const { loadModels: loadEngineModels, revision: catalogRevision } = codingCatalog;
  const [name, setName] = useState('');
  const [resources, setResources] = useState<ProjectResource[]>([]);
  const [computers, setComputers] = useState<CodeComputer[]>([]);
  const [availability, setAvailability] = useState<ResourceAvailability[]>([]);
  const [commandDrafts, setCommandDrafts] = useState<Record<string, string>>({});
  const [selectedConnections, setSelectedConnections] = useState<string[]>([]);
  const { page: skillLibrary, loading: skillsLoading, error: skillsError } = useSkillLibrary(undefined, { enabled: open });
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

  const fillForm = useEffectEvent(() => {
    setName(project?.name || '');
    const nextResources = project?.resources || (project?.folders || []).map((folder) => ({
      kind: 'local_folder' as const,
      id: folder.id,
      name: folder.name,
      path: folder.path,
      computer_id: 'local',
      commands: folder.commands,
    }));
    setResources(nextResources);
    setCommandDrafts(Object.fromEntries(nextResources.flatMap((resource) => [
      [`${resource.id}:setup`, formatCommandLine(resource.commands.find((item) => item.phase === 'setup')?.argv || [])],
      [`${resource.id}:validate`, formatCommandLine(resource.commands.find((item) => item.phase === 'validate')?.argv || [])],
      [`${resource.id}:run`, formatCommandLine(resource.commands.find((item) => item.phase === 'run')?.argv || [])],
    ])));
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
  useEffect(() => {
    if (!open) {
      if (suspended) {
        resumeWithoutReset.current = true;
        return;
      }
      initializedProjectId.current = undefined;
      resumeWithoutReset.current = false;
      return;
    }
    const nextProjectId = project?.id || null;
    if (resumeWithoutReset.current) {
      resumeWithoutReset.current = false;
      initializedProjectId.current = nextProjectId;
      return;
    }
    const projectWasJustCreated = initializedProjectId.current === null && nextProjectId !== null;
    initializedProjectId.current = nextProjectId;
    if (projectWasJustCreated) return;
    fillForm();
  // Initialize when the editor changes identity. Saving updates the selected
  // project object before slower playbook work finishes; depending on the full
  // object here would erase the in-progress playbook fields on a recoverable
  // clone/fetch error.
  }, [defaultEngineId, defaultModel, open, project?.id, suspended]);

  // Connecting an account from the Connectors detour adds it to the saved
  // project; carry it into a draft that survived the detour so Save keeps it.
  // Only newly saved accounts are added: a project refresh must not re-tick
  // one the user cleared in this draft.
  const savedConnectionKeys = useRef<string[]>([]);
  useEffect(() => {
    const keys = (project?.connections || []).map((item) => `${item.provider}:${item.name}`);
    const added = keys.filter((key) => !savedConnectionKeys.current.includes(key));
    savedConnectionKeys.current = keys;
    if (added.length) setSelectedConnections((current) => [...new Set([...current, ...added])]);
  }, [project?.connections]);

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

  const updateCommand = (folderId: string, phase: CommandPhase, value: string) => {
    setCommandDrafts((current) => ({ ...current, [`${folderId}:${phase}`]: value }));
    setError('');
  };

  const save = async () => {
    if (!name.trim()) { setError(t('projectSettings.errors.nameRequired')); return; }
    if (!resources.length) { setError(t('projectSettings.errors.resourceRequired')); return; }
    setSkillsSaving(true);
    try {
      const normalizedResources = resources.map((resource) => {
        const commands = (['setup', 'validate', 'run'] as const).flatMap((phase) => {
          const value = commandDrafts[`${resource.id}:${phase}`]?.trim() || '';
          if (!value) return [];
          const existing = resource.commands.find((item) => item.phase === phase) || command(`${resource.id}-${phase}`, phase);
          return [{ ...existing, argv: parseCommandLine(value) }];
        });
        return { ...resource, commands };
      });
      const projectConnections = availableConnections.filter((item) => selectedConnections.includes(`${item.engine}:${item.name}`)).map((item) => ({
        provider: item.engine as 'github' | 'linear' | 'slack',
        name: item.name,
        label: item.display_name || item.label || item.name,
      }));
      const variables = Object.fromEntries(parseEnvironmentVariables(environmentText));
      const parsedPortNames = parsePortNames(portNames);
      await onSave({
        name: name.trim(), resources: normalizedResources, connections: projectConnections,
        environment: { variables, port_names: parsedPortNames },
        skill_sources: selectedSkillSources,
        default_engine_id: projectEngineId,
        default_model: projectModel,
        default_reasoning_effort: projectReasoningEffort,
        permission_mode: projectPermission,
        default_workspace_mode: projectWorkspaceMode,
      });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('projectSettings.errors.save'));
    } finally {
      setPlaybookBusy(false);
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
      dismissible={!busy && !skillsSaving}
    >
      <ModalHeader
        id="code-project-settings-title"
        title={project ? t('projectSettings.title') : t('projectSettings.newTitle')}
        subtitle={project ? t('projectSettings.subtitle') : undefined}
        onClose={onClose}
      />
      <ModalBody>
        <div className="code-project-settings">
          <Field label={t('projectSettings.name')} heading>
            <Input value={name} onChange={setName} placeholder="atlas" spellCheck={false} autoFocus />
          </Field>

          <ProjectResourcesEditor
            connections={connections}
            onOpenConnectors={onOpenConnectors}
            onRepositoryConnection={(connectionName) => setSelectedConnections((current) => [...new Set([...current, `github:${connectionName}`])])}
            resources={resources}
            computers={computers}
            availability={availability}
            commandDrafts={commandDrafts}
            disabled={busy || skillsSaving}
            onChange={setResources}
            onCommandChange={updateCommand}
            onFirstResource={(resourceName) => { if (!name) setName(resourceName); }}
            onError={setError}
            allowMultiple={!!project}
          />

          {/* Creating asks only for a name and code. Connectors, skills and
              task defaults are optional, so they wait for Project settings.
              A repository picked through a GitHub account still records that
              connection, it just isn't shown here. */}
          {project && <ProjectConnectedTools
            required={resources.flatMap((resource) => resource.kind === 'repository' && resource.connector_name ? [`github:${resource.connector_name}`] : [])}
            connections={availableConnections}
            selected={selectedConnections}
            onChange={setSelectedConnections}
            onOpenConnectors={onOpenConnectors}
          />}

          {project && <>
            <FieldSet legend={t('projectSettings.skills')}>
              <ProjectSkillSelector
                items={skillLibrary.items}
                selected={selectedSkillSources}
                loading={skillsLoading}
                error={skillsError}
                onChange={setSelectedSkillSources}
                onOpenSkills={onOpenSkills}
              />
            </FieldSet>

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
          {error && <Alert variant="danger">{error}</Alert>}
        </div>
      </ModalBody>
      <ModalFooter cancel={<Button variant="subtle" onClick={onClose} disabled={busy || skillsSaving}>{t('projectSettings.cancel')}</Button>}>
        <Button variant="primary" onClick={() => void save()} disabled={busy || skillsSaving || playbookBusy || !name.trim() || !resources.length}>
          {busy || skillsSaving || playbookBusy
            ? (project ? t('projectSettings.saving') : t('projectSettings.creating'))
            : project ? t('projectSettings.save') : <>{Ico.plus(14)} {t('projectSettings.create')}</>}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
