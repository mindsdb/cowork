import { useEffect, useState } from 'react';
import type { ConnectorConnection } from '../api';
import Ico from '../components/Icons';
import ModelSelect from '../components/ModelSelect';
import type { ActionSpec } from '../components/ui/ActionBar';
import LipFrame, { type LipTone } from '../components/LipFrame';
import Button from '../components/ui/Button';
import Select from '../components/ui/Select';
import Spinner from '../components/ui/Spinner';
import Tooltip from '../components/ui/Tooltip';
import { Textarea } from '../components/ui/Input';
import { ComposerFrame } from '../components/chat/ComposerFrame';
import SendButton from '../components/chat/SendButton';
import { useFitTextarea } from '../components/chat/useFitTextarea';
import type { ModelPickerMeta, ModelPickerSource } from '../lib/modelPickerOptions';
import { useTranslation } from '../../lib/i18n';
import type { CodeProject, CreateCodeTaskInput, SkillLibraryItem, TaskMode } from './api';
import './task-control.css';
import { CodeCommandPalette, type CodePaletteItem } from './CodeCommandPalette';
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
import { useComposerInput } from './useComposerInput';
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
}: {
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
  const [sourcesOpen, setSourcesOpen] = useState(false);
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
    engineId, setEngineId, model, setModel, engineLoading, permissionMode, setPermissionMode, setReasoningEffort, resolvedEffort,
    attachments, setAttachments, promptRef, modelOptions, refreshModels,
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
  const sandboxSetup = draft.workspaceModeOptions.worktree_unavailable_code === 'windows_sandbox_setup';
  const localTarget = !computerId || allComputers.find(computer => computer.id === computerId)?.is_local === true;
  const canPlan = localTarget && draft.supportsPlanning;
  const planUnavailable = taskMode === 'plan' && !canPlan;
  const [detailItem, setDetailItem] = useState<SkillLibraryItem | null>(null);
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
    input.focusText();
  };
  // One condition at a time above the box, with whatever resolves it. A failed
  // attempt says so in the same place and keeps its actions to try again.
  const checkingModes = busy || draft.workspaceModesLoading;
  const failure = error || catalogError || draft.workspaceModeCheckError || draft.initializeGitError;
  const setup = draft.initializeOnStart ? t('workspaceMode.initializeOnStart')
    : [
      draft.workspaceModeOptions.windows_local_setup && t('workspaceMode.setupNotice'),
      (!draft.workspaceModesLoading || gitUnavailable || sandboxSetup) && (windowsLocal && gitUnavailable ? t('workspaceMode.gitOptional') : worktreeUnavailable),
    ].filter(Boolean).join(' ');
  const setupActions: ActionSpec[] = [
    ...(draft.workspaceModeOptions.windows_local_setup ? [{
      label: t('workspaceMode.setupLocal'), tooltip: t('workspaceMode.setupDetail'), disabled: checkingModes || draft.initializingGit,
      onClick: () => void draft.recheckWorkspaceModes('local'),
    }] : []),
    ...(gitUnavailable ? [
      { label: t('workspaceMode.installGitWindows'), onClick: () => void openCodeExternalUrl('https://git-scm.com/downloads/win') },
      { label: t('workspaceMode.checkAgain'), disabled: checkingModes, onClick: () => void draft.recheckWorkspaceModes() },
    ] : []),
    ...(sandboxSetup ? [{ label: t('workspaceMode.setupSandbox'), disabled: checkingModes, onClick: () => void draft.recheckWorkspaceModes('sandbox') }] : []),
    ...(!gitUnavailable && !draft.initializeOnStart && setup && draft.workspaceModeOptions.can_initialize_git ? [{
      label: t('workspaceMode.initializeGit'), disabled: checkingModes || draft.initializingGit, onClick: () => void draft.initializeGit(),
    }] : []),
  ];
  const connectMindsHub = async () => {
    setConnecting(true);
    try {
      await onConnectMindsHub?.();
    } finally {
      setConnecting(false);
    }
  };
  const notice: { tone: LipTone; text: string; actions: ActionSpec[] } | null = needsMindsHub
    ? { tone: 'danger', text: t('newTask.mindsHubRequired'), actions: [{ label: connecting ? t('newTask.connecting') : t('newTask.connectMindsHub'), disabled: connecting, onClick: () => void connectMindsHub() }] }
    : failure ? { tone: 'danger', text: failure, actions: setupActions }
      : setup ? { tone: 'neutral', text: setup, actions: setupActions } : null;
  const input = useComposerInput({
    prompt, setPrompt, textareaRef: promptRef, attachFiles, projectId: selectedProjectId, onChoose: choosePaletteItem,
    commands: [...(canPlan ? [planModeCommand(taskMode === 'plan')] : []), ...engineCommands.filter((command) => command.action !== 'client' && command.name !== 'plan')],
  });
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
    <main className="code-new-task titlebar-fade" style={suspended ? { display: 'none' } : undefined}>
      <div className="code-new-task__content">
        <div className="code-new-task__intro">
          <div className="code-new-task__heading">
            <span className="code-new-task__mark" aria-hidden="true">{Ico.code(20)}</span>
            <h1>{t('newTask.heading')}</h1>
          </div>
        </div>

        {notice && (
          <LipFrame
            role={notice.tone === 'danger' ? 'alert' : 'status'}
            tone={notice.tone}
            body={notice.text}
            actions={notice.actions.length > 2
              ? { primary: notice.actions[0], overflow: notice.actions.slice(1) }
              : { primary: notice.actions[0], secondary: notice.actions[1] }}
          />
        )}
        <ComposerFrame
          role="region"
          className="code-start-composer composer-wrap"
          dragging={input.dragging}
          aria-label={t('newTask.composerAriaLabel')}
          {...input.dropProps}
        >
          {input.dragging && <div className="code-drop-hint">{t('newTask.dropHint')}</div>}
          {input.palette && (
            <CodeCommandPalette {...input.palette} agentLabel={engineLabel} onViewSkill={setDetailItem} />
          )}
          <PromptReferenceChips
            items={attachments}
            busy={busy}
            onRemove={(attachmentPath) => setAttachments((current) => current.filter((item) => item.path !== attachmentPath))}
          />
          <TaskSourceLinks
            open={sourcesOpen}
            onOpenChange={setSourcesOpen}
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
          <Textarea
            ref={promptRef}
            value={prompt}
            onChange={(value) => {
              setPrompt(value);
            }}
            rows={1}
            placeholder={t('newTask.promptPlaceholder')}
            aria-label={t('newTask.promptAriaLabel')}
            disabled={busy}
            autoFocus
            aria-keyshortcuts="Enter"
            onPaste={input.onPaste}
            onKeyDown={(event: React.KeyboardEvent<HTMLTextAreaElement>) => {
              if (event.nativeEvent.isComposing) return;
              if (input.onPaletteKey(event)) return;
              // Enter starts, as it sends in the task composer; Shift+Enter is a new line.
              if (event.key !== 'Enter' || event.shiftKey) return;
              event.preventDefault();
              start();
            }}
          />
          <div className="composer-toolbar">
            {input.fileInput}
            <ComposerAddMenu disabled={busy} onAttach={input.pickFiles} onAddSource={() => setSourcesOpen(true)}
              planMode={taskMode === 'plan'} onPlanChange={canPlan || taskMode === 'plan' ? enabled => setTaskMode(enabled ? 'plan' : 'build') : undefined} />
            <PermissionSelect
              value={permissionMode}
              onValueChange={setPermissionMode}
              disabled={busy}
            />
            <span className="flex-1" />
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
              modelEfforts={modelMeta.modelEfforts}
              effort={resolvedEffort || ''}
              onEffortChange={setReasoningEffort}
            />
            <SendButton
              label={busy ? t('newTask.starting') : draft.initializeOnStart ? t('workspaceMode.initializeAndStart') : taskMode === 'plan' ? t('newTask.startPlanning') : t('newTask.startTask')}
              disabled={startUnavailable || planUnavailable}
              onClick={start}
              aria-describedby={readinessText ? 'code-start-readiness' : undefined}
            >
              {busy ? <Spinner className="text-sm" /> : undefined}
            </SendButton>
          </div>
        </ComposerFrame>
        <div className="meta-row code-start-context">
          <CodeProjectPicker
            projects={projects}
            value={selectedProjectId}
            disabled={busy}
            onValueChange={onProjectChange}
            onCreateProject={onCreateProject}
            onEditProject={onOpenProjectSettings}
          />
          {selectedProject ? (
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
          ) : (
            <Tooltip content={standaloneFolderPath}>
              <Button
                variant={standaloneFolderPath ? 'subtle' : 'tinted'}
                size="sm"
                className="max-w-[240px]"
                onClick={() => void chooseStandaloneFolder()}
                disabled={busy}
                aria-label={standaloneFolderPath ? t('newTask.changeFolder', { name: standaloneFolderName }) : t('newTask.chooseFolder')}
              >
                <span className="truncate">{standaloneFolderName || t('newTask.chooseFolder')}</span>
              </Button>
            </Tooltip>
          )}
          {draft.workspaceModeChoice && draft.workspaceMode ? (
            <WorkspaceModeSelect
              value={draft.workspaceMode}
              onValueChange={draft.setWorkspaceMode}
              disabled={busy || (!!selectedProject && (executionLoading || draft.workspaceModesLoading))}
            />
          ) : !draft.workspaceModesLoading && draft.workspaceMode === 'in_place' && (
            <span className="meta-pill" title={t('workspaceMode.local.title')}>{t('taskBar.localFolder', { count: selectedProject ? resourceIds.length : 1 })}</span>
          )}
          <ExecutionTargetSelect
            computers={allComputers}
            computerId={computerId}
            onComputerChange={setComputerId}
            disabled={busy || (!!selectedProject && executionLoading)}
            onOpen={refreshComputers}
            {...(selectedProject
              ? { availableComputerIds: computers.map(computer => computer.id), unavailableReason: t('newTask.localResources') }
              : { localOnly: true, loading: executionLoading })}
          />
        </div>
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
              className={`code-start-readiness${planUnavailable || draft.folderWarningShown ? ' is-attention' : taskReady ? ' is-ready' : ''}`}
              role="status"
              aria-live="polite"
            >
              <span className="code-start-readiness__icon" aria-hidden="true">{readinessIcon}</span>
              <span>{readinessText}</span>
            </div>
          )}
        </div>
        <SkillDetailModal item={detailItem} onClose={() => setDetailItem(null)} />
      </div>
    </main>
  );
}
