import { useEffect, useState } from 'react';
import type { ConnectorConnection } from '../api';
import Ico from '../components/Icons';
import ModelSelect from '../components/ModelSelect';
import Alert from '../components/ui/Alert';
import Button from '../components/ui/Button';
import Select from '../components/ui/Select';
import Spinner from '../components/ui/Spinner';
import Tooltip from '../components/ui/Tooltip';
import { Textarea } from '../components/ui/Input';
import { useFitTextarea } from '../components/chat/useFitTextarea';
import type { ModelPickerMeta, ModelPickerSource } from '../lib/modelPickerOptions';
import { useTranslation } from '../../lib/i18n';
import type { CodeProject, CreateCodeTaskInput, SkillLibraryItem, TaskMode } from './api';
import './task-control.css';
import { effortOptions } from './reasoning';
import { CodeCommandPalette, useCodePaletteItems, type CodePaletteItem } from './CodeCommandPalette';
import { CodeProjectPicker } from './CodeProjectPicker';
import { ExecutionTargetSelect } from './ExecutionTargetSelect';
import { PermissionSelect } from './PermissionSelect';
import { WorkspaceModeSelect } from './WorkspaceModeSelect';
import { worktreeUnavailableText } from './workspaceMode';
import { openCodeExternalUrl } from './shellLinks';
import { PromptReferenceChips } from './PromptReferences';
import { SkillDetailModal } from './SkillDetailModal';
import { TaskSourceLinks } from './TaskSourceLinks';
import { TaskRepositoriesControl } from './TaskRepositoriesControl';
import { useNewTaskDraft } from './useNewTaskDraft';
import { ComposerAddMenu } from './ComposerAddMenu';
import { planModeCommand } from './planModeCommand';
import type { CodingCatalog } from './useCodingCatalog';

// cowork-server refuses a Code task without a MindsHub key with this message
// and no error code, from the task route and the engine alike. Usually the
// empty model list catches it first; this covers a refusal that still gets
// through, such as a key that went away after the models loaded.
const MINDSHUB_NOT_CONNECTED = 'MindsHub is not connected';

function mindsHubNotConnected(error: string): boolean {
  return error.startsWith(MINDSHUB_NOT_CONNECTED);
}

export function NewTaskPanel({
  suspended = false,
  busy,
  error,
  defaultEngineId,
  defaultModel,
  onDraftModelChange,
  models,
  modelMeta,
  projects = [],
  selectedProjectId = null,
  connections,
  onProjectChange = () => {},
  onOpenProjectSettings = () => {},
  onOpenConnectors = () => {},
  onProjectConnectionsChange,
  onCreateProject = onOpenProjectSettings,
  onCreate,
  onConnectMindsHub,
  catalog,
  modeSwitch = null,
}: {
  /** The folded sidebar's Cowork | Compare | Code switch, under the box (ENG-4923). */
  modeSwitch?: React.ReactNode;
  suspended?: boolean;
  busy: boolean;
  error: string;
  defaultEngineId: string;
  defaultModel: string;
  onDraftModelChange?: (model: string | null) => void;
  models: ModelPickerSource[];
  modelMeta: ModelPickerMeta;
  projects: CodeProject[];
  selectedProjectId: string | null;
  connections?: ConnectorConnection[];
  onProjectChange: (id: string | null) => void;
  onOpenProjectSettings: () => void;
  onOpenConnectors?: () => void;
  onProjectConnectionsChange?: () => Promise<void> | void;
  onCreateProject?: () => void;
  onCreate: (args: CreateCodeTaskInput) => Promise<void>;
  // Offered when a task is refused for want of MindsHub; absent where the app
  // has no sign-in to offer.
  onConnectMindsHub?: () => Promise<void>;
  catalog?: CodingCatalog;
}) {
  const { t } = useTranslation('code');
  const [sourceLoading, setSourceLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [taskMode, setTaskMode] = useState<TaskMode>('build');
  const draft = useNewTaskDraft({
    busy: busy || sourceLoading, defaultEngineId, defaultModel, models, modelMeta,
    projects, selectedProjectId, onProjectChange, onOpenProjectSettings,
    onCreate: input => onCreate({ ...input, ...(taskMode === 'plan' ? { taskMode } : {}) }), startKey: taskMode, catalog,
  });
  const {
    prompt, setPrompt, catalogError,
    engineId, setEngineId, model, setModel, engineLoading, permissionMode, setPermissionMode, setReasoningEffort, effortLevels, resolvedEffort,
    attachments, setAttachments, draggingFiles, setDraggingFiles,
    fileInputRef, promptRef, modelOptions, refreshModels,
    availableEngines, attachFiles, selectedProject, sourceContexts, setSourceContexts, taskReady,
    startUnavailable, readinessMessage, readinessKind, handleStart, engineCommands, engineLabel,
    standaloneFolderPath, standaloneFolderName, chooseStandaloneFolder,
    projectResources, resourceIds, setResourceIds, resourceStates,
    computers, allComputers, computerId, setComputerId, executionLoading, refreshComputers,
  } = draft;
  useEffect(() => {
    onDraftModelChange?.(model);
    return () => onDraftModelChange?.(null);
  }, [model, onDraftModelChange]);
  useFitTextarea(promptRef, prompt);
  const windowsLocal = draft.workspaceModeOptions.windows_local_setup || draft.workspaceModeOptions.windows_local_ready;
  const worktreeUnavailable = worktreeUnavailableText(draft.workspaceModeOptions);
  const gitUnavailable = draft.workspaceModeOptions.worktree_unavailable_code === 'git_unavailable';
  const localTarget = !computerId || allComputers.find(computer => computer.id === computerId)?.is_local === true;
  const canPlan = localTarget && draft.supportsPlanning;
  const planUnavailable = taskMode === 'plan' && !canPlan;
  const commandQuery = /^\/([^\s]*)$/.exec(prompt)?.[1] ?? null;
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [detailItem, setDetailItem] = useState<SkillLibraryItem | null>(null);
  const paletteItems = useCodePaletteItems({
    commands: [...(canPlan ? [planModeCommand(taskMode === 'plan')] : []), ...engineCommands.filter((command) => command.action !== 'client' && command.name !== 'plan')],
    query: commandQuery,
    projectId: selectedProjectId,
  });
  const [paletteQuery, setPaletteQuery] = useState(commandQuery);
  if (paletteQuery !== commandQuery) {
    setPaletteQuery(commandQuery);
    setPaletteIndex(0);
  }
  const needsMindsHub = !!onConnectMindsHub
    && (mindsHubNotConnected(error) || (!error && !catalogError && draft.noCodingModels));
  const readinessText = sourceLoading ? t('newTask.loadingSource') : planUnavailable && !engineLoading && !catalogError
    ? t('newTask.planUnavailable')
    : needsMindsHub && draft.noCodingModels ? t('newTask.connectToStart') : readinessMessage;
  const readinessIcon = readinessKind === 'loading'
    ? <Spinner className="text-xs" />
    : readinessKind === 'folder'
      ? Ico.folder(12)
      : Ico.lock(12);
  const choosePaletteItem = (item: CodePaletteItem) => {
    if (item.kind === 'command' && item.command.name === 'plan') {
      setTaskMode(mode => mode === 'plan' ? 'build' : 'plan');
      setPrompt('');
    } else {
      setPrompt(item.kind === 'skill' ? `${item.invocation} ` : `${item.invocation}${item.argumentHint ? ' ' : ''}`);
    }
    requestAnimationFrame(() => promptRef.current?.focus());
  };
  const start = () => {
    if (planUnavailable) return;
    if (prompt.trim() === '/plan' && canPlan) {
      setTaskMode(mode => mode === 'plan' ? 'build' : 'plan');
      setPrompt('');
      return;
    }
    void handleStart();
  };

  return (
    // Keep the in-memory draft intact during its Connectors detour, without
    // leaving its controls visible or keyboard-accessible behind that view.
    <main className="code-new-task" style={suspended ? { display: 'none' } : undefined}>
      <div className="code-new-task__content">
        <div className="code-new-task__intro">
          <div className="code-new-task__heading">
            <span className="code-new-task__mark" aria-hidden="true">{Ico.code(20)}</span>
            <h1>{t('newTask.heading')}</h1>
          </div>
        </div>

        <section
          className={`code-start-composer${draggingFiles ? ' is-dragging-files' : ''}`}
          aria-label={t('newTask.composerAriaLabel')}
          onDragEnter={(event) => {
            if (event.dataTransfer.types.includes('Files')) {
              event.preventDefault();
              setDraggingFiles(true);
            }
          }}
          onDragOver={(event) => {
            if (event.dataTransfer.types.includes('Files')) event.preventDefault();
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false);
          }}
          onDrop={(event) => {
            event.preventDefault();
            setDraggingFiles(false);
            attachFiles(event.dataTransfer.files);
          }}
        >
          {draggingFiles && <div className="code-drop-hint">{t('newTask.dropHint')}</div>}
          <div className="code-start-project-bar">
            <CodeProjectPicker
              projects={projects}
              value={selectedProjectId}
              disabled={busy}
              onValueChange={onProjectChange}
              onCreateProject={onCreateProject}
            />
            {selectedProject ? (
              <Button
                icon
                variant="subtle"
                size="sm"
                onClick={onOpenProjectSettings}
                disabled={busy}
                aria-label={t('newTask.editProject', { name: selectedProject.name })}
              >
                {Ico.settings(14)}
              </Button>
            ) : (
              <Tooltip content={standaloneFolderPath}>
                <Button
                  variant={standaloneFolderPath ? 'subtle' : 'tinted'}
                  size="sm"
                  className="code-standalone-folder-picker"
                  onClick={() => void chooseStandaloneFolder()}
                  disabled={busy}
                  aria-label={standaloneFolderPath ? t('newTask.changeFolder', { name: standaloneFolderName }) : t('newTask.chooseFolder')}
                >
                  <span className="code-standalone-folder-picker__icon" aria-hidden="true">{Ico.folder(14)}</span>
                  <span className="code-standalone-folder-picker__label">{standaloneFolderName || t('newTask.chooseFolder')}</span>
                </Button>
              </Tooltip>
            )}
            {selectedProject && (
              <div className="code-task-execution-controls">
                <TaskRepositoriesControl
                  key={`${selectedProject.id}:${computerId}`}
                  projectId={selectedProject.id}
                  resources={projectResources}
                  resourceStates={resourceStates}
                  computers={allComputers}
                  selectedIds={resourceIds}
                  setup={draft.repositorySetup}
                  local={localTarget}
                  disabled={busy || executionLoading}
                  onRefresh={draft.recheckProjectFolders}
                  onApply={(ids, setup) => {
                    setResourceIds(ids);
                    draft.setRepositorySetup(setup);
                  }}
                />
                {draft.workspaceModeChoice && draft.workspaceMode && (
                  <WorkspaceModeSelect
                    value={draft.workspaceMode}
                    onValueChange={draft.setWorkspaceMode}
                    disabled={busy || executionLoading || draft.workspaceModesLoading}
                  />
                )}
                {!draft.workspaceModesLoading && !draft.workspaceModeChoice && draft.workspaceMode === 'in_place' && (
                  <span className="meta-pill" title={t('workspaceMode.local.title')}>{t('taskBar.localFolder', { count: selectedProject ? resourceIds.length : 1 })}</span>
                )}
                <ExecutionTargetSelect
                  computers={allComputers}
                  computerId={computerId}
                  onComputerChange={setComputerId}
                  disabled={busy || executionLoading}
                  availableComputerIds={computers.map(computer => computer.id)}
                  unavailableReason={t('newTask.localResources')}
                  onOpen={refreshComputers}
                />
              </div>
            )}
            {!selectedProject && (
              <div className="code-task-execution-controls">
                {draft.workspaceModeChoice && draft.workspaceMode && (
                  <WorkspaceModeSelect
                    value={draft.workspaceMode}
                    onValueChange={draft.setWorkspaceMode}
                    disabled={busy}
                  />
                )}
                {!draft.workspaceModesLoading && !draft.workspaceModeChoice && draft.workspaceMode === 'in_place' && (
                  <span className="meta-pill" title={t('workspaceMode.local.title')}>{t('taskBar.localFolder', { count: selectedProject ? resourceIds.length : 1 })}</span>
                )}
                <ExecutionTargetSelect
                  computers={allComputers}
                  computerId={computerId}
                  onComputerChange={setComputerId}
                  disabled={busy}
                  loading={executionLoading}
                  localOnly
                  onOpen={refreshComputers}
                />
              </div>
            )}
          </div>
          {draft.workspaceModeOptions.windows_local_setup && (
            <div className="flex flex-wrap items-center gap-2 px-2 py-2 text-xs text-ink-2">
              <span>{t('workspaceMode.setupNotice')}</span>
              <Button size="sm" title={t('workspaceMode.setupDetail')} disabled={busy || draft.workspaceModesLoading || draft.initializingGit}
                onClick={() => void draft.recheckWorkspaceModes(true)}>
                {t('workspaceMode.setupLocal')}
              </Button>
            </div>
          )}
          {worktreeUnavailable && (!draft.workspaceModesLoading || gitUnavailable) && (
            <div className="flex flex-wrap items-center gap-x-2 px-2 py-2 text-xs text-ink-2">
              <span>{windowsLocal && gitUnavailable ? t('workspaceMode.gitOptional') : worktreeUnavailable}</span>
              {gitUnavailable && <>
                <Button size="sm" variant="subtle" onClick={() => void openCodeExternalUrl('https://git-scm.com/downloads/win')}>
                  {t('workspaceMode.installGitWindows')}
                </Button>
                <Button size="sm" variant="subtle" disabled={busy || draft.workspaceModesLoading} onClick={() => void draft.recheckWorkspaceModes()}>
                  {t('workspaceMode.checkAgain')}
                </Button>
              </>}
              {!gitUnavailable && !draft.initializeOnStart && draft.workspaceModeOptions.can_initialize_git && (
                <Button size="sm" variant="subtle" disabled={busy || draft.initializingGit || draft.workspaceModesLoading} onClick={() => void draft.initializeGit()}>
                  {t('workspaceMode.initializeGit')}
                </Button>
              )}
            </div>
          )}
          {draft.workspaceModeCheckError && <Alert variant="danger">{draft.workspaceModeCheckError}</Alert>}
          {draft.initializeGitError && <Alert variant="danger">{draft.initializeGitError}</Alert>}
          {commandQuery != null && (
            <CodeCommandPalette
              items={paletteItems}
              query={commandQuery}
              selectedIndex={paletteIndex}
              agentLabel={engineLabel}
              onQueryChange={(query) => setPrompt(`/${query}`)}
              onSelectedIndexChange={setPaletteIndex}
              onChoose={choosePaletteItem}
              onViewSkill={setDetailItem}
              onDismiss={() => { setPrompt(''); requestAnimationFrame(() => promptRef.current?.focus()); }}
            />
          )}
          <Textarea
            ref={promptRef}
            value={prompt}
            onChange={(value) => {
              setPrompt(value);
            }}
            rows={6}
            placeholder={t('newTask.promptPlaceholder')}
            aria-label={t('newTask.promptAriaLabel')}
            disabled={busy}
            autoFocus
            aria-keyshortcuts="Enter"
            onPaste={(event: React.ClipboardEvent<HTMLTextAreaElement>) => {
              if (event.clipboardData.files.length) {
                event.preventDefault();
                attachFiles(event.clipboardData.files);
                return;
              }
            }}
            onKeyDown={(event: React.KeyboardEvent<HTMLTextAreaElement>) => {
              if (event.nativeEvent.isComposing) return;
              if (commandQuery != null && paletteItems.length > 0) {
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setPaletteIndex((value) => (value + 1) % paletteItems.length);
                  return;
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setPaletteIndex((value) => (value - 1 + paletteItems.length) % paletteItems.length);
                  return;
                }
                if (event.key === 'Enter' || event.key === 'Tab') {
                  event.preventDefault();
                  choosePaletteItem(paletteItems[Math.min(paletteIndex, paletteItems.length - 1)]);
                  return;
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setPrompt('');
                  return;
                }
              }
              // Enter starts, as it sends in the task composer; Shift+Enter is a new line.
              if (event.key !== 'Enter' || event.shiftKey) return;
              event.preventDefault();
              start();
            }}
          />

          <PromptReferenceChips
            items={attachments}
            busy={busy}
            onRemove={(attachmentPath) => setAttachments((current) => current.filter((item) => item.path !== attachmentPath))}
          />
          <TaskSourceLinks
            key={selectedProject?.id ?? 'standalone'}
            project={selectedProject}
            availableConnections={connections}
            value={sourceContexts}
            onChange={setSourceContexts}
            onOpenConnectors={onOpenConnectors}
            onProjectConnectionsChange={onProjectConnectionsChange}
            onAddingChange={setSourceLoading}
            busy={busy}
          />

          <div className="code-start-composer__controls">
            <input
              ref={fileInputRef}
              className="code-file-input"
              type="file"
              multiple
              tabIndex={-1}
              onChange={(event) => {
                attachFiles(event.target.files);
                event.target.value = '';
              }}
            />
            <ComposerAddMenu disabled={busy} onAttach={() => fileInputRef.current?.click()}
              planMode={taskMode === 'plan'} onPlanChange={canPlan || taskMode === 'plan' ? enabled => setTaskMode(enabled ? 'plan' : 'build') : undefined} />
            <PermissionSelect
              value={permissionMode}
              onValueChange={setPermissionMode}
              disabled={busy}
            />
            <span className="code-start-composer__spacer" />
            <Select
              value={engineId}
              onValueChange={setEngineId}
              options={availableEngines}
              variant="unstyled"
              size="sm"
              ariaLabel={t('newTask.agentAriaLabel')}
              menuLabel={t('newTask.agentMenuLabel')}
              disabled={busy || engineLoading}
              loading={engineLoading}
              className="meta-pill code-composer-picker code-agent-picker"
            />
            <ModelSelect
              value={model}
              onValueChange={setModel}
              options={modelOptions}
              onOpenChange={refreshModels}
              variant="unstyled"
              className="meta-pill code-composer-picker code-model-picker"
              ariaLabel={t('newTask.modelAriaLabel')}
              menuLabel={t('newTask.modelMenuLabel')}
              placeholder={t('newTask.modelPlaceholder')}
              emptyText={t('newTask.noModels')}
              disabled={busy || modelOptions.length === 0}
            />
            {effortLevels && (
              <Select
                value={resolvedEffort || ''}
                onValueChange={setReasoningEffort}
                options={effortOptions(effortLevels, selectedProject?.default_reasoning_effort)}
                variant="unstyled"
                size="sm"
                ariaLabel={t('newTask.effortLabel')}
                menuLabel={t('newTask.effortLabel')}
                placeholder={t('newTask.effortPlaceholder')}
                disabled={busy}
                className="meta-pill code-composer-picker code-effort-picker"
              />
            )}
            <Button
              variant="primary"
              size="sm"
              className="code-start-task-button"
              disabled={startUnavailable || planUnavailable}
              onClick={start}
              aria-describedby={readinessText ? 'code-start-readiness' : undefined}
            >
              {busy ? <Spinner className="text-sm" /> : Ico.send(14)}
              {busy ? t('newTask.starting') : draft.initializeOnStart ? t('workspaceMode.initializeAndStart') : taskMode === 'plan' ? t('newTask.startPlanning') : t('newTask.startTask')}
            </Button>
          </div>
        </section>
        {modeSwitch && <div className="code-start-mode-row">{modeSwitch}</div>}
        {selectedProject && draft.repositorySetup && (
          <div className="code-repository-summary">
            <span>{Ico.code(12)}</span>
            <span>{draft.repositorySetup.branch || t('newTask.automaticBranches')}</span>
            <span>{draft.repositorySetup.include_local_changes ? t('newTask.localChangesIncluded') : t('newTask.localChangesExcluded')}</span>
          </div>
        )}
        <div className="code-start-status-slot">
          {readinessText && (
            <div
              id="code-start-readiness"
              className={`code-start-readiness${planUnavailable ? ' is-attention' : taskReady ? ' is-ready' : ''}`}
              role="status"
              aria-live="polite"
            >
              <span className="code-start-readiness__icon" aria-hidden="true">{readinessIcon}</span>
              <span>{readinessText}</span>
            </div>
          )}
        </div>
        {onConnectMindsHub && needsMindsHub ? (
          <Alert variant="danger">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{t('newTask.mindsHubRequired')}</span>
              <Button
                size="sm"
                variant="subtle"
                disabled={connecting}
                onClick={async () => {
                  setConnecting(true);
                  try {
                    await onConnectMindsHub();
                  } finally {
                    setConnecting(false);
                  }
                }}
              >
                {connecting ? t('newTask.connecting') : t('newTask.connectMindsHub')}
              </Button>
            </div>
          </Alert>
        ) : (error || catalogError) && <Alert variant="danger">{error || catalogError}</Alert>}
        <SkillDetailModal item={detailItem} onClose={() => setDetailItem(null)} />
      </div>
    </main>
  );
}
