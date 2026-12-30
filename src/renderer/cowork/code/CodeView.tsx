import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { budgetModelName } from '../lib/budgetScope';
import type { ConnectorConnection } from '../api';
import Alert from '../components/ui/Alert';
import Spinner from '../components/ui/Spinner';
import { codingApi, codingErrorCode, type CodingSession, type InputReference, type ProjectActionSummary, type RecoveryOption, type RecoveryPlan } from './api';
import { ApprovalCard } from './ApprovalCard';
import { QuestionCard } from './QuestionCard';
import { PlanDecision } from './PlanDecision';
import { isDirectCodeTask } from '../factory/engineSessions';
import { TaskAttentionBar } from './TaskAttentionBar';
import { WorkspaceCleanupNotice } from './WorkspaceCleanupNotice';
import { CodeComposer } from './CodeComposer';
import { CodeConnectorsView } from './CodeConnectorsView';
import { CodeProjectsView } from './CodeProjectsView';
import { CodeTasksView } from './CodeTasksView';
import { CodeSkillsView } from './CodeSkillsView';
import { DeliveryAutomationMonitor } from './DeliveryAutomationMonitor';
import { EventTimeline } from './EventTimeline';
import { useDockInset } from '../components/chat/useDockInset';
import { ComposerLip } from './ComposerLip';
import { PromptQueue } from './ComposerMenus';
import { accountFailure, failureNotice, messageNotice, queueNotice, recoveryNotice, releaseNotice, usageNotice, writesNotice } from './composerNotices';
import { ExtensionsModal, type ExtensionTab } from './ExtensionsModal';
import { FilesPanel } from './FilesPanel';
import { NewTaskPanel } from './NewTaskPanel';
import { PreviewPanel } from './PreviewPanel';
import { ReviewPanel } from './ReviewPanel';
import { RuntimeControlsModal } from './RuntimeControlsModal';
import NewProjectModal from '../components/project/NewProjectModal';
import { DeleteProjectModal } from './DeleteProjectModal';
import { ProjectSettingsModal } from './ProjectSettingsModal';
import type { CodeTaskListActions } from './useCodeTaskMenu';
import { RecoveryModal } from './RecoveryModal';
import { TaskBar } from './TaskBar';
import { taskDiskUsage, useWorkspaceUsage } from './workspaceUsage';
import { TaskTerminal } from './TaskTerminal';
import { useCodingSession } from './useCodingSession';
import { supportsTaskCapability } from './taskCapabilities';
import { useCodeTaskActions, withControlTimeout } from './useCodeTaskActions';
import { useCodeTaskList } from './useCodeTaskList';
import { useQueuedInstructionResume } from './useQueuedInstructionResume';
import { connectorReturnLabel, withProjectConnection, type ConnectorReturn } from './projectConnections';
import { useCodeProjects } from './useCodeProjects';
import { useCodingCatalog } from './useCodingCatalog';
import { useProjectActions } from './useProjectActions';
import { SkillScopeContext } from './useSkillLibrary';
import { codeFixtureReviewOpen } from './fixtures';
import { isActiveStatus, promptHistory } from './presentation';
import { useComposerNotice } from './useComposerNotice';
import { permitsRecovery, readRecoveryPlan, recoveryDestinations, useRecreationPlan } from './useRecreationPlan';
import type { ModelPickerMeta, ModelPickerSource } from '../lib/modelPickerOptions';
import { trackBillingOpened } from '../lib/analytics';
import { MINDS_BALANCE_USE_URL, MINDS_BUDGETS_DENIAL_URL, consoleUrlFor } from '../../lib/mindsUrls';
import { USAGE_ACTIONS, balanceKnownEmpty, deriveComposerWarning, usageActionUrl } from '../lib/usageWarnings';
import { useHubUsageContext } from '../lib/hubUsageContext';
import { asksAdminForFunds, asksOwnerForPlan } from '../lib/billingLinks';
import { useUpgradeOffer } from '../hooks/useUpgradeOffer';
import { openCodeExternalUrl } from './shellLinks';
import { useTranslation } from '../../lib/i18n';
import './code.css';




export default function CodeView({
  sessions,
  selectedId,
  newTask,
  projectsOpen = false,
  tasksOpen = false,
  tasksProjectId = null,
  connectorsOpen = false,
  skillsOpen = false,
  settingsOpen = false,
  endSignInWait = null,
  defaultEngineId,
  defaultModel,
  onDraftModelChange,
  models,
  modelLabels,
  modelMeta,
  account = null,
  skillScopeKey = 'signed-out',
  connections = [],
  onConnectionsChange = () => {},
  onOpenConnectors = () => {},
  onOpenUsage,
  onOpenProjects = () => {},
  onOpenTasks = () => {},
  onOpenSkills = () => {},
  onOpenProjectKinds,
  onOpenNewTask = () => {},
  onConnectMindsHub,
  active = true,
  onSessionsChange,
  onSelectionChange,
  onAttentionSelect,
  taskActions,
}: {
  sessions: CodingSession[];
  selectedId: string | null;
  newTask: boolean;
  projectsOpen?: boolean;
  tasksOpen?: boolean;
  tasksProjectId?: string | null;
  connectorsOpen?: boolean;
  skillsOpen?: boolean;
  settingsOpen?: boolean;
  /** Set while a sign-in tab keeps the project editor away (useWaitForSignInTab). */
  endSignInWait?: (() => void) | null;
  defaultEngineId: string;
  defaultModel: string;
  onDraftModelChange?: (model: string | null) => void;
  models: ModelPickerSource[];
  /** The catalog's display labels by model id, from settings. */
  modelLabels?: Record<string, string>;
  modelMeta: ModelPickerMeta;
  /** The signed-in account, used to prefill a Git identity when a commit needs one. */
  account?: { name?: string | null; email?: string | null; orgId?: string | null; sub?: string | null } | null;
  skillScopeKey?: string;
  connections?: ConnectorConnection[];
  onConnectionsChange?: (connections: ConnectorConnection[]) => void;
  onOpenConnectors?: () => void;
  /** Settings > Usage, for a usage warning's View usage. */
  onOpenUsage?: () => void;
  onOpenProjects?: () => void;
  onOpenTasks?: (projectId?: string | null) => void;
  onOpenSkills?: () => void;
  onOpenProjectKinds?: (projectId: string) => void;
  onOpenNewTask?: () => void;
  onConnectMindsHub?: () => Promise<void>;
  active?: boolean;
  onSessionsChange: (sessions: CodingSession[]) => void;
  onSelectionChange: (sessionId: string | null, newTask?: boolean) => void;
  onAttentionSelect?: (sessionId: string) => void;
  /** Row actions for the All tasks list; without them its rows have no menu. */
  taskActions?: CodeTaskListActions;
}) {
  const { t } = useTranslation('code');
  const hubUsage = useHubUsageContext();
  const isBillingOwner = !!hubUsage?.usage?.isBillingOwner;
  const upgrade = useUpgradeOffer();
  const [filesOpen, setFilesOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(codeFixtureReviewOpen);
  const [previewOpen, setPreviewOpen] = useState(false);
  const openReview = useCallback(() => {
    setReviewOpen(true);
    setFilesOpen(false);
    setPreviewOpen(false);
  }, []);
  // The transcript reserves the floating dock's height so its end scrolls clear.
  const dockRef = useDockInset();
  // A commit that stopped because Git has no author identity on this
  // computer; Review › Deliver shows a setup card and retries this message.
  const [gitIdentitySetup, setGitIdentitySetup] = useState<{ sessionId: string; message: string } | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalFocusId, setTerminalFocusId] = useState<string | null>(null);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [extensionsOpen, setExtensionsOpen] = useState(false);
  const [extensionTab, setExtensionTab] = useState<ExtensionTab>('skills');
  const [projectEditor, setProjectEditor] = useState<{ id: string | null } | null>(null);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [projectBusy, setProjectBusy] = useState(false);
  // Back returns to the originating draft/settings. Project-scoped visits also
  // add newly connected accounts to that project; folder-only visits do not.
  const [connectorReturn, setConnectorReturn] = useState<ConnectorReturn | null>(null);
  const draftSuspended = connectorsOpen && connectorReturn?.destination === 'task';
  const [automationErrors, setAutomationErrors] = useState<Record<string, string>>({});
  const [resolvingApprovalId, setResolvingApprovalId] = useState<string | null>(null);
  const [resolvingQuestionId, setResolvingQuestionId] = useState<string | null>(null);
  const [recoveringTaskId, setRecoveringTaskId] = useState<string | null>(null);
  const [recoveryPlan, setRecoveryPlan] = useState<RecoveryPlan | null>(null);
  const [recoveryComputerId, setRecoveryComputerId] = useState('');
  const [recoveryError, setRecoveryError] = useState('');
  const recoveryRequest = useRef(0);
  const [referenceRequest, setReferenceRequest] = useState<{ id: number; sessionId: string; item: InputReference } | null>(null);
  const catalog = useCodingCatalog();
  const managementOpen = projectsOpen || tasksOpen || connectorsOpen || skillsOpen;
  const detail = useCodingSession(newTask || managementOpen ? null : selectedId, active);
  const { refreshReview } = detail;
  useEffect(() => {
    if (active && reviewOpen && selectedId) void refreshReview(selectedId);
  }, [active, reviewOpen, selectedId, refreshReview]);
  const cachedSession = sessions.find((item) => item.id === selectedId) || null;
  // The session list already contains enough information to render the task
  // shell. Keep it interactive while detailed history and review data load in
  // the background instead of replacing the whole workspace with a spinner.
  const selected = detail.session?.id === selectedId ? detail.session : cachedSession;
  const session = selected && isDirectCodeTask(selected) ? selected : null;
  const projects = useCodeProjects(newTask || draftSuspended ? null : session?.project_id);
  const taskList = useCodeTaskList({
    active,
    sessions,
    selectedId,
    newTask: newTask || managementOpen,
    currentSession: session,
    onSessionsChange,
    onSelectionChange,
  });
  const actions = useCodeTaskActions({
    selectedId,
    newTask: newTask || draftSuspended,
    session,
    sessions,
    refresh: detail.refresh,
    loadSessions: taskList.load,
    onSessionsChange,
    onSelectionChange,
  });
  const {
    busy,
    error: actionError,
    setError: setActionError,
    run: runAction,
    runResult,
    create: createTask,
    fork: forkTask,
    toggleArchive,
  } = actions;
  useQueuedInstructionResume(session, detail.refresh, setActionError);
  const commitTask = (sessionId: string, message: string) => runAction(async () => {
    try {
      await codingApi.commit(sessionId, message);
      setGitIdentitySetup(null);
    } catch (reason) {
      if (codingErrorCode(reason) !== 'git_identity_missing') throw reason;
      // Not a failure to report: the Deliver tab asks for the identity and
      // retries this very message once it is saved.
      setGitIdentitySetup({ sessionId, message });
    }
  }, false, true);
  const can = (capability: keyof NonNullable<CodingSession['task_capabilities']>) => (
    session ? supportsTaskCapability(session, capability) : false
  );
  const engineId = session?.engine_id;
  const canSlashCommands = can('slash_commands');
  const canFork = can('fork');
  const canControls = can('task_controls');
  const canTerminal = can('terminal');
  const canExtensions = can('extensions');
  const commands = useMemo(() => {
    const available = catalog.engines.find((engine) => engine.id === engineId)?.commands || [];
    return available.filter((command) => {
      if (command.action !== 'client') return canSlashCommands;
      if (command.client_action === 'fork') return canFork;
      if (command.client_action === 'controls') return canControls;
      if (command.client_action === 'terminal') return canTerminal;
      if (command.client_action === 'skills' || command.client_action === 'mcp') return canExtensions;
      return false;
    });
  }, [catalog.engines, engineId, canSlashCommands, canFork, canControls, canTerminal, canExtensions]);
  const project = useProjectActions(session?.id, active);

  const [seenView, setSeenView] = useState({ selectedId, connectorsOpen, newTask, projectsOpen, tasksOpen, skillsOpen });
  if (seenView.selectedId !== selectedId || seenView.connectorsOpen !== connectorsOpen
      || seenView.newTask !== newTask || seenView.projectsOpen !== projectsOpen
      || seenView.tasksOpen !== tasksOpen || seenView.skillsOpen !== skillsOpen) {
    setSeenView({ selectedId, connectorsOpen, newTask, projectsOpen, tasksOpen, skillsOpen });
    // The setup belongs to the task whose commit stopped; switching tasks drops it.
    if (seenView.selectedId !== selectedId) setGitIdentitySetup((current) => (current && current.sessionId === selectedId ? current : null));
    // Leaving Connectors by any other route (the sidebar, opening a task) ends
    // the hand-back, so a later standalone visit adds nothing to that project.
    if (seenView.connectorsOpen !== connectorsOpen && !connectorsOpen) setConnectorReturn(null);
    setReviewOpen(codeFixtureReviewOpen());
    setFilesOpen(false);
    setPreviewOpen(false);
    setTerminalFocusId(null);
    setActionError('');
    setControlsOpen(false);
    setExtensionsOpen(false);
    setResolvingApprovalId(null);
    setResolvingQuestionId(null);
    setRecoveringTaskId(null);
    setRecoveryPlan(null);
    setRecoveryComputerId('');
    setRecoveryError('');
    setReferenceRequest(null);
  }

  // Invalidate pending recovery work on navigation and unmount.
  useEffect(() => () => { recoveryRequest.current++; },
    [newTask, projectsOpen, tasksOpen, connectorsOpen, skillsOpen, selectedId]);

  // Keep the editor across explicit Connectors round trips, including a new
  // project with no ID. Other navigation still closes it. This runs during
  // render, not in an effect: an effect would commit one frame with the stale
  // editor open, and a Base UI dialog opened and closed in consecutive commits
  // never unmounts, leaving its backdrop over the app.
  const [resumeProjectEditor, setResumeProjectEditor] = useState<{ id: string | null } | null>(null);
  const [connectorWrite, setConnectorWrite] = useState<{ projectId: string; from: string; to: string }>();
  const editorRoute = [skillScopeKey, newTask, projectsOpen, tasksOpen, tasksProjectId, connectorsOpen, skillsOpen, selectedId].join('|');
  const editorSuspended = connectorsOpen || skillsOpen || settingsOpen || endSignInWait !== null || !active;
  const [projectEditorRoute, setProjectEditorRoute] = useState(editorRoute);
  if (projectEditorRoute !== editorRoute) {
    setProjectEditorRoute(editorRoute);
    setProjectEditor(resumeProjectEditor);
    setResumeProjectEditor(null);
  }

  /* An editor that waits behind a sign-in tab comes back with its edits first. */
  function openProjectEditor(id: string | null) {
    endSignInWait?.();
    if (!endSignInWait || !projectEditor) setProjectEditor({ id });
  }

  function openConnectorsFromProjectEditor() {
    setConnectorWrite(undefined);
    setResumeProjectEditor(projectEditor);
    const projectId = projectEditor?.id ?? null;
    if (projectsOpen) {
      setConnectorReturn({ projectId, destination: 'settings' });
    } else if (!newTask && selectedId) {
      setConnectorReturn({ projectId, destination: 'session', sessionId: selectedId });
    } else {
      setConnectorReturn({ projectId, destination: 'task' });
    }
    onOpenConnectors();
  }

  const restoring = !!selectedId && !session;
  const taskBarSession = session;
  // Only this computer's workspaces are measured; a task elsewhere has none here.
  const workspaceUsage = useWorkspaceUsage(
    taskBarSession && taskBarSession.computer_is_local !== false ? taskBarSession.id : null,
    taskBarSession?.workspace_path || '',
  );
  const automationError = selectedId ? automationErrors[selectedId] || '' : '';
  const conversationError = detail.error || (reviewOpen ? '' : actionError || automationError || taskList.error);
  // A local folder is a first-class Code workspace, not an exceptional state.
  // Keep meaningful Git/worktree warnings, but do not turn the absence of Git
  // into a persistent caution banner.
  const workspaceWarning = session?.workspace_kind === 'direct_folder'
    ? ''
    : session?.workspace_warning || '';
  const latestSessionEvent = detail.latestEvents.session?.latest;
  const latestErrorEvent = detail.latestEvents.error?.latest;
  const taskRecovering = !!session && recoveringTaskId === session.id;
  const recreationPlan = useRecreationPlan(
    active && !newTask && !managementOpen && session?.run_id && recoveryDestinations(session) === 'recreate' ? session.id : null,
  );
  const turnFailure = session ? failureNotice(
    accountFailure(session, latestSessionEvent, latestErrorEvent, taskRecovering),
    models.find((model) => model.id === session.model)?.name || session.model,
    (id) => budgetModelName(id, modelLabels, (alias) => models.find((model) => model.id === alias)?.name),
    balanceKnownEmpty(hubUsage?.usage),
    { asksAdmin: asksAdminForFunds(hubUsage?.usage), asksOwner: asksOwnerForPlan(hubUsage?.usage) },
  ) : null;
  // The chat composer's usage rule, for this task's model: said before a turn
  // stops, and left out once a billing failure already says why it stopped.
  const usageWarning = session && hubUsage && !turnFailure?.billingTrigger
    ? deriveComposerWarning(hubUsage.usage, {
      // Code tasks always run on MindsHub, whatever provider chat uses.
      providerType: 'minds-cloud',
      model: session.model,
      coveredByTier: modelMeta?.modelCoveredByTier?.[session.model] ?? null,
    })
    : null;
  // One lip at a time, most blocking first; queued follow-ups, then the usage warning, come last.
  const lip = useComposerNotice(session ? [
    turnFailure,
    recoveryNotice(session, latestSessionEvent, latestErrorEvent, taskRecovering, recreationPlan),
    releaseNotice(session),
    messageNotice('error', conversationError),
    messageNotice('workspace', workspaceWarning === conversationError ? '' : workspaceWarning),
    writesNotice(session),
    queueNotice(session),
    // The account's usage warning comes last: it can hold for hours, and must
    // not hide the task's own short-lived controls (Allow edits, the queue).
    usageNotice(usageWarning, (tier) => upgrade.canOffer(tier)),
  ] : [], selectedId);
  const approval = session?.pending_approval?.id === resolvingApprovalId
    ? null
    : session?.pending_approval;
  const suggestedUpdate = detail.latestEvents.agent_message?.latestWithText?.text.trim() || '';
  const history = useMemo(() => promptHistory(detail.events), [detail.events]);
  const showRecoveryPlan = (plan: RecoveryPlan, preferredId?: string) => {
    setRecoveryPlan(plan);
    const selected = plan.options.find(option => option.computer.id === preferredId)
      ?? plan.options.find(option => option.recommended) ?? plan.options[0];
    setRecoveryComputerId(selected?.computer.id ?? '');
  };
  const recoverTask = async (task: CodingSession, confirmed?: RecoveryOption) => {
    const request = ++recoveryRequest.current;
    const stillSelected = () => recoveryRequest.current === request;
    const destinations = recoveryDestinations(task);
    const loadPlan = () => readRecoveryPlan(task.id, destinations);
    setRecoveringTaskId(task.id);
    setRecoveryError('');
    try {
      let option = confirmed;
      if (!option || !permitsRecovery(option, destinations)) {
        const plan = await loadPlan();
        if (!stillSelected()) return;
        const [only] = plan.options;
        if (confirmed || plan.options.length !== 1 || only.mode !== 'restore') {
          showRecoveryPlan(plan);
          return;
        }
        option = only;
      }
      const { computer, mode } = option;
      try {
        await runAction(() => codingApi.recover(task.id, computer.id, mode === 'recreate'), true, true);
        if (stillSelected()) setRecoveryPlan(null);
      } catch (reason) {
        if (!stillSelected()) return;
        setRecoveryError(reason instanceof Error ? reason.message : t('codeView.resumeFailed'));
        const updated = await loadPlan();
        if (stillSelected()) showRecoveryPlan(updated, computer.id);
      }
    } catch (reason) {
      if (stillSelected()) setActionError(reason instanceof Error ? reason.message : t('codeView.recoveryOptionsFailed'));
    } finally {
      if (stillSelected()) setRecoveringTaskId(null);
    }
  };
  const startProjectAction = async (action: ProjectActionSummary) => {
    if (!session || project.busy) return;
    setActionError('');
    // Open the terminal surface before awaiting the process creation request.
    // This gives immediate feedback and prevents a concurrent session refresh
    // from leaving a successfully started process hidden behind the timeline.
    setTerminalOpen(true);
    try {
      const result = await project.run(action);
      setTerminalFocusId(result.terminal_id);
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : t('codeView.projectActionFailed'));
    }
  };
  return (
    <SkillScopeContext.Provider value={skillScopeKey}>
      <div className="code-page">
        <WorkspaceCleanupNotice key={skillScopeKey} active={active} taskCount={sessions.length} />
        <TaskAttentionBar sessions={sessions} selectedId={newTask ? null : selectedId} active={active} scopeKey={skillScopeKey} onSelect={id => onAttentionSelect ? onAttentionSelect(id) : onSelectionChange(id, false)} />
        <DeliveryAutomationMonitor
          sessions={sessions}
          loadSessions={taskList.load}
          onError={(sessionId, message) => setAutomationErrors((current) => {
            if ((current[sessionId] || '') === message) return current;
            const next = { ...current };
            if (message) next[sessionId] = message;
            else delete next[sessionId];
            return next;
          })}
        />
        <RecoveryModal
          plan={recoveryPlan}
          selectedComputerId={recoveryComputerId}
          busy={!!recoveringTaskId}
          error={recoveryError}
          onSelect={setRecoveryComputerId}
          onClose={() => { if (!recoveringTaskId) setRecoveryPlan(null); }}
          onConfirm={(option) => { if (session) void recoverTask(session, option); }}
        />
        {!newTask && !managementOpen && selectedId && taskBarSession && (
          <TaskBar
            session={taskBarSession}
            git={detail.git}
            files={detail.diff}
            modelLabel={models.find((model) => model.id === taskBarSession.model)?.name}
            filesOpen={filesOpen}
            reviewOpen={reviewOpen}
            terminalOpen={terminalOpen}
            previewOpen={previewOpen}
            previewAvailable={!!project.previewUrl}
            projectActions={project.actions}
            projectActionBusy={project.busy}
            onToggleFiles={() => {
              setFilesOpen((current) => !current);
              setReviewOpen(false);
              setPreviewOpen(false);
            }}
            onToggleReview={() => {
              setReviewOpen((current) => !current);
              setFilesOpen(false);
              setPreviewOpen(false);
            }}
            onToggleTerminal={() => setTerminalOpen((current) => !current)}
            onTogglePreview={() => {
              setPreviewOpen((current) => !current);
              setFilesOpen(false);
              setReviewOpen(false);
            }}
            onRunProjectAction={(action) => void startProjectAction(action)}
            diskUsage={taskDiskUsage(workspaceUsage, taskBarSession.id)}
            onOpenControls={() => setControlsOpen(true)}
            onOpenProjectTasks={() => onOpenTasks(taskBarSession.project_id || null)}
            onFork={() => void forkTask()}
          />
        )}

        {connectorsOpen && (
          <CodeConnectorsView
            connections={connections}
            projects={projects.projects}
            onConnectionsChange={onConnectionsChange}
            returnProjectName={projects.projects.find((project) => project.id === connectorReturn?.projectId)?.name || ''}
            backLabel={connectorReturn ? connectorReturnLabel(projectEditor ? 'settings' : connectorReturn.destination) : undefined}
            onBack={connectorReturn ? () => {
              const { projectId, destination } = connectorReturn;
              setResumeProjectEditor(destination === 'settings' ? { id: projectId } : projectEditor);
              if (destination === 'settings') {
                projects.setSelectedId(projectId);
                onOpenProjects();
              } else if (connectorReturn.destination === 'session') {
                onSelectionChange(connectorReturn.sessionId, false);
              } else {
                onOpenNewTask();
              }
            } : undefined}
            onConnected={connectorReturn?.projectId ? async (provider, connection) => {
              const project = projects.projects.find((item) => item.id === connectorReturn.projectId);
              if (!project) return;
              const connections = withProjectConnection(project, provider, connection);
              if (!connections) return;
              const revision = project.settings_revision;
              const saved = await codingApi.updateProject(project.id, {
                connections, ...(revision ? { expected_settings_revision: revision } : {}),
              }).catch(async (error) => {
                if (error?.status === 409) await projects.load();
                throw error;
              });
              if (revision && saved.settings_revision) {
                const savedRevision = saved.settings_revision;
                setConnectorWrite((prior) => ({
                  projectId: project.id,
                  from: prior?.projectId === project.id && prior.to === revision ? prior.from : revision,
                  to: savedRevision,
                }));
              }
              // Keep the saved list even if the refresh fails, so the next
              // account is added on top of this one rather than replacing it.
              projects.replace(saved);
              await projects.load();
            } : undefined}
          />
        )}

        {skillsOpen ? (
          <CodeSkillsView key={skillScopeKey} projects={projects.projects} />
        ) : connectorsOpen && !draftSuspended ? null : projectsOpen ? (
          <CodeProjectsView
            projects={projects.projects}
            unified={projects.unified}
            loading={projects.loading}
            error={projects.error}
            onOpen={onOpenTasks}
            onCreate={() => openProjectEditor(null)}
            onEdit={openProjectEditor}
            onDelete={setDeletingProjectId}
          />
        ) : tasksOpen ? (
          <CodeTasksView
            key={tasksProjectId || 'all'}
            active={active}
            sessions={sessions}
            projects={projects.projects}
            projectId={tasksProjectId}
            unified={projects.unified}
            loading={taskList.loading || projects.loading}
            error={taskList.error || projects.error}
            onOpen={(id) => onSelectionChange(id, false)}
            onOpenProject={onOpenTasks}
            taskActions={taskActions}
            onNewTask={(id) => {
              projects.setSelectedId(id);
              onSelectionChange(null, true);
            }}
            onEditProject={openProjectEditor}
            onDeleteProject={setDeletingProjectId}
            onBack={onOpenProjects}
            onRetry={() => { void taskList.retry(); void projects.load(); }}
          />
        ) : taskList.loading && !sessions.length ? (
          <div className="code-loading"><Spinner className="text-lg" /> {t('codeView.loadingTasks')}</div>
        ) : newTask || !selectedId || draftSuspended ? (
          <NewTaskPanel
            suspended={draftSuspended}
            busy={busy}
            error={actionError || taskList.error}
            defaultEngineId={defaultEngineId}
            onDraftModelChange={onDraftModelChange}
            defaultModel={defaultModel}
            models={models}
            modelMeta={modelMeta}
            catalog={catalog}
            onCreate={createTask}
            onConnectMindsHub={onConnectMindsHub ? async () => {
              await onConnectMindsHub();
              setActionError('');
            } : undefined}
            projects={projects.projects}
            selectedProjectId={projects.selectedId}
            connections={connections}
            onProjectChange={projects.setSelectedId}
            onProjectConnectionsChange={projects.load}
            onOpenProjectSettings={() => openProjectEditor(projects.selectedId)}
            onOpenConnectors={() => {
              setConnectorReturn({ projectId: projects.selectedId, destination: 'task' });
              onOpenConnectors();
            }}
            onCreateProject={() => openProjectEditor(null)}
          />
        ) : restoring && !session ? (
          <div className="code-loading"><Spinner className="text-lg" /> {t('codeView.restoringTask')}</div>
        ) : session ? (
          <div className="code-workspace">
            <section className="code-conversation">
              {/* The dock floats over the timeline only; the terminal stays
                  below this stage so the dock never covers it. */}
              <div className="code-conversation__stage">
                <EventTimeline
                  key={`timeline-${session.id}`}
                  events={detail.events}
                  latestEvents={detail.latestEvents}
                  session={session}
                  recovering={recoveringTaskId === session.id}
                  onOpenReview={can('review') ? openReview : undefined}
                />
                <div ref={dockRef} className="code-composer-dock">
                  {lip.notice?.queue ? (
                    <PromptQueue
                      items={session.queued_instructions || []}
                      active={isActiveStatus(session.status) && !session.pending_question && !session.pending_approval}
                      busy={busy}
                      onSteer={(instructionId) => runAction(
                        () => withControlTimeout(codingApi.steerQueued(session.id, instructionId), t('codeView.steerTimeout')),
                        true,
                      )}
                      onSend={isActiveStatus(session.status) ? undefined : (instructionId) => runAction(
                        () => codingApi.runQueued(session.id, instructionId, { userRequested: true }),
                        true,
                      )}
                      onRemove={(instructionId) => runAction(
                        () => codingApi.removeQueued(session.id, instructionId),
                        true,
                      )}
                      more={lip.more}
                      onShowMore={lip.showNext}
                    />
                  ) : lip.notice && (
                    <ComposerLip
                      key={lip.notice.key}
                      notice={lip.notice}
                      more={lip.more}
                      onShowMore={lip.showNext}
                      onChooseModel={() => setControlsOpen(true)}
                      onAddCredits={(billingTrigger) => {
                        trackBillingOpened(billingTrigger, 'code');
                        void openCodeExternalUrl(consoleUrlFor(usageActionUrl(USAGE_ACTIONS.addFunds, { isBillingOwner }), {
                          organizationId: account?.orgId ?? null,
                          subject: account?.sub ?? null,
                        }));
                      }}
                      onViewBudgets={() => {
                        trackBillingOpened('budget_exceeded', 'code');
                        // The session's organization, so the console opens its Budgets tab.
                        void openCodeExternalUrl(consoleUrlFor(MINDS_BUDGETS_DENIAL_URL, {
                          organizationId: account?.orgId ?? null,
                          subject: account?.sub ?? null,
                        }));
                      }}
                      onUpgrade={(tier) => upgrade.open(tier, 'code_composer')}
                      onTurnOnBalanceUse={() => {
                        trackBillingOpened('balance_use_off', 'code');
                        void openCodeExternalUrl(consoleUrlFor(MINDS_BALANCE_USE_URL, {
                          organizationId: account?.orgId ?? null,
                          subject: account?.sub ?? null,
                        }));
                      }}
                      onViewUsage={onOpenUsage}
                      onReopen={() => void recoverTask(session)}
                      onAllowWrites={() => runAction(
                        () => codingApi.updateSession(session.id, { writes_allowed: true }),
                        true,
                      )}
                      onDismiss={lip.dismiss}
                    />
                  )}
                  {session.pending_question && <QuestionCard
                    key={session.pending_question.id}
                    pending={session.pending_question}
                    busy={resolvingQuestionId === session.pending_question.id}
                    onAnswer={async answers => {
                      // An input request can arrive while a steer RPC is waiting
                      // on Codex's reader. Answering must remain independently usable.
                      const questionId = session.pending_question!.id;
                      setResolvingQuestionId(questionId);
                      try { await runAction(() => codingApi.answerQuestion(session.id, questionId, answers), true, true); }
                      finally { setResolvingQuestionId(current => current === questionId ? null : current); }
                    }}
                  />}
                  {session.task_mode === 'plan' && session.status === 'completed' && <PlanDecision
                    key={`plan-${session.id}`}
                    busy={busy}
                    onBuild={() => runAction(() => codingApi.modeTurn(session.id, 'Implement the plan we just reviewed. Verify the result and report what changed.', 'build', session.event_count), true, true)}
                    onRevise={changes => runAction(() => codingApi.turn(session.id, changes), true, true)}
                  />}
                  {approval && !session.pending_question && (
                    <ApprovalCard
                      approval={approval}
                      busy={!!resolvingApprovalId}
                      onDecision={(decision) => {
                        // The user's decision is final from the UI's perspective.
                        // Remove the card synchronously, then reconcile with the
                        // server; a failed request restores it with the error shown.
                        setResolvingApprovalId(approval.id);
                        void runAction(
                          () => codingApi.approve(session.id, approval.id, decision),
                          true,
                          true,
                        ).catch(() => {}).finally(() => setResolvingApprovalId(null));
                      }}
                    />
                  )}
                  <CodeComposer
                    key={`composer-${session.id}`}
                    session={session}
                    busy={busy}
                    supportsPlanning={session.computer_is_local !== false && catalog.engines.find(engine => engine.id === session.engine_id)?.features?.planning === 'supported'}
                    canRecreateWorkspace={typeof recreationPlan === 'string' ? null : !!recreationPlan}
                    planningLoading={session.computer_is_local !== false && catalog.enginesLoading}
                    onModeSend={(prompt, mode, attachments) => runAction(
                      () => codingApi.modeTurn(session.id, prompt, mode, session.event_count, attachments), true, true,
                    )}
                    onSend={(prompt, delivery, attachments) => runAction(
                      () => delivery === 'steer'
                        ? withControlTimeout(codingApi.steer(session.id, prompt, attachments), t('codeView.steerTimeout'))
                        : delivery === 'queue'
                          ? codingApi.queue(session.id, prompt, attachments)
                          : codingApi.turn(session.id, prompt, attachments),
                      true,
                      true,
                    )}
                    onStop={() => runAction(() => withControlTimeout(codingApi.cancel(session.id), t('codeView.stopTimeout')), true)}
                    commands={commands}
                    onPermissionChange={(permissionMode) => runAction(
                      () => codingApi.updateSession(session.id, { permission_mode: permissionMode }),
                      true,
                    )}
                    history={history}
                    // The effect that clears this runs after the next task's composer
                    // has already mounted and merged it.
                    referenceRequest={referenceRequest?.sessionId === session.id ? referenceRequest : null}
                    onClientCommand={(command) => {
                      if (command.client_action === 'terminal') {
                        setTerminalOpen(true);
                        return;
                      }
                      if (command.client_action === 'controls') {
                        setControlsOpen(true);
                        return;
                      }
                      if (command.client_action === 'skills' || command.client_action === 'mcp') {
                        setExtensionTab(command.client_action === 'mcp' ? 'mcp_servers' : 'skills');
                        setExtensionsOpen(true);
                        return;
                      }
                      if (command.client_action === 'fork') {
                        void forkTask();
                        return;
                      }
                      setActionError(t('codeView.commandUnavailable', { command: command.name }));
                    }}
                  />
                </div>
              </div>
              {can('terminal') && terminalOpen && <TaskTerminal sessionId={session.id} focusTerminalId={terminalFocusId} onClose={() => setTerminalOpen(false)} />}
            </section>
            {can('review') && <ReviewPanel
              open={reviewOpen}
              session={session}
              git={detail.git}
              files={detail.diff}
              busy={busy}
              error={actionError || automationError || detail.reviewError}
              onClose={() => setReviewOpen(false)}
              onBranch={(name) => runAction(() => codingApi.branch(session.id, name), false, true)}
              onCommit={(message) => commitTask(session.id, message)}
              gitIdentitySetup={gitIdentitySetup && gitIdentitySetup.sessionId === session.id ? {
                name: account?.name || '',
                email: account?.email || '',
                onSubmit: async (name, email) => {
                  await codingApi.setGitIdentity({ name, email });
                  await commitTask(gitIdentitySetup.sessionId, gitIdentitySetup.message);
                },
              } : null}
              onApply={async versions => {
                try {
                  await runAction(() => codingApi.apply(session.id, versions), false, true);
                } catch (reason) {
                  await refreshReview(session.id);
                  throw reason;
                }
              }}
              onValidate={async () => (await runResult(
                () => codingApi.validate(session.id),
                false,
                true,
              ))?.items || []}
              onAdoptProjectCommands={async () => {
                const refreshed = await runResult(async () => {
                  const summary = await codingApi.refreshProjectCommands(session.id);
                  // Run actions read the same task snapshot, so re-read them
                  // before the panel reports what is now available.
                  await project.refresh();
                  return summary;
                }, false, true);
                if (!refreshed) throw new Error(t('codeView.projectCommandsNotUpdated'));
                return refreshed;
              }}
              connections={projects.selected?.connections || []}
              onDraftPullRequests={async (title, body, connectionName, drafts) => (await runResult(async () => {
                const result = await codingApi.draftPullRequests(session.id, { title, body, drafts, connection_name: connectionName, confirmed: true });
                return result.items;
              }, true, true)) || []}
              onPublish={(context, text, action) => runAction(() => codingApi.publish(session.id, {
                provider: context.provider,
                action,
                target_url: context.url,
                text,
                connection_name: context.connection_name,
                confirmed: true,
              }), true, true)}
              onCompleteSource={(context) => {
                if (context.provider !== 'github' && context.provider !== 'linear') return Promise.resolve();
                const provider = context.provider;
                return runAction(() => codingApi.completeSource(session.id, {
                  provider,
                  action: 'complete',
                  target_url: context.url,
                  connection_name: context.connection_name,
                  confirmed: true,
                }), true, true);
              }}
              onOpenProjectSettings={() => openProjectEditor(session.project_id || null)}
              onAgentAction={(prompt) => runAction(() => codingApi.turn(session.id, prompt), true, true)}
              onPullRequestAction={(item, action, threadId) => runAction(() => codingApi.pullRequestAction(session.id, {
                action,
                target_url: item.external_url || '',
                connection_name: item.connection_name,
                thread_id: threadId,
                confirmed: true,
              }), true, true)}
              onDeliveryPolicyChange={(policy) => runAction(() => codingApi.updateDeliveryPolicy(session.id, policy), true, true)}
              onArchive={toggleArchive}
              onFileAction={async (file, action) => {
                try {
                  await runAction(() => codingApi.reviewFile(session.id, {
                    folder_id: file.folder_id,
                    path: file.path,
                    action,
                    review_version: file.review_version,
                  }), false, true);
                } catch {
                  // runAction already surfaced the error. Require a fresh decision.
                  await refreshReview(session.id);
                }
              }}
              suggestedUpdate={suggestedUpdate}
              onResolveConflicts={() => runAction(() => codingApi.turn(
                session.id,
                'Resolve the source handoff conflict inside the isolated task workspace. Inspect the current source folders read-only, preserve both the user’s source changes and the intended task changes, update only the task workspace, run the relevant checks, and report when it is ready for review. Do not modify the source folders directly.',
              ), true, true)}
            />}
            {can('files') && <FilesPanel
              open={filesOpen}
              sessionId={session.id}
              onClose={() => setFilesOpen(false)}
              onReference={(item) => setReferenceRequest((current) => ({ id: (current?.id || 0) + 1, sessionId: session.id, item }))}
            />}
            <PreviewPanel
              open={previewOpen}
              url={project.previewUrl}
              onClose={() => setPreviewOpen(false)}
            />
          </div>
        ) : (
          <div className="code-loading"><Alert variant="danger">{detail.error || t('codeView.restoreFailed')}</Alert></div>
        )}
        {session && can('task_controls') && (
          <RuntimeControlsModal
            open={controlsOpen}
            sessionId={session.id}
            windowsLocal={session.windows_local_identity != null}
            value={{
              model: session.model,
              permission_mode: session.next_permission_mode || session.permission_mode,
              reasoning_effort: session.reasoning_effort ?? null,
              service_tier: session.service_tier || 'standard',
              personality: session.personality || 'pragmatic',
              network_access: !!session.network_access,
              web_search: !!session.web_search,
              additional_dirs: session.additional_dirs || [],
            }}
            models={models}
            modelMeta={modelMeta}
            busy={busy}
            applyBlockedReason={isActiveStatus(session.status) ? t('codeView.applyBlocked') : undefined}
            onClose={() => setControlsOpen(false)}
            onApply={async (value) => {
              try {
                await runAction(() => codingApi.updateSession(session.id, value), true, true);
              } catch (reason) {
                // The modal shows this failure; the page banner sits behind it.
                setActionError('');
                throw reason;
              }
              setControlsOpen(false);
            }}
          />
        )}
        {projectEditor && !projectEditor.id && projects.unified ? (
          <NewProjectModal
            open={!connectorsOpen && !skillsOpen}
            suspended={connectorsOpen || skillsOpen}
            onClose={() => setProjectEditor(null)}
            unified
            connections={connections}
            onCreated={(project: { id: string }) => projects.setSelectedId(project.id)}
            onOpenConnectors={openConnectorsFromProjectEditor}
          />
        ) : <ProjectSettingsModal
          connectorWrite={connectorWrite}
          unified={projects.unified}
          open={projectEditor !== null && !editorSuspended}
          suspended={projectEditor !== null && editorSuspended}
          project={projectEditor?.id ? projects.projects.find((project) => project.id === projectEditor.id) || null : null}
          connections={connections}
          busy={projectBusy}
          defaultEngineId={defaultEngineId}
          defaultModel={defaultModel}
          models={models}
          modelMeta={modelMeta}
          catalog={catalog}
          onClose={() => setProjectEditor(null)}
          onReload={async () => {
            if (projectEditor?.id) projects.replace(await codingApi.project(projectEditor.id));
          }}
          onSave={async (values) => {
            setProjectBusy(true);
            try {
              const editingProject = projectEditor?.id
                ? projects.projects.find((project) => project.id === projectEditor.id) || null
                : null;
              const saved = await projects.save(editingProject, values);
              // A new project can be persisted before its optional Team Setup clone
              // finishes. Switch the editor to that saved identity immediately so a
              // recoverable clone error can be retried without creating a duplicate.
              setProjectEditor({ id: saved.id });
              return saved;
            } finally {
              setProjectBusy(false);
            }
          }}
          onOpenConnectors={openConnectorsFromProjectEditor}
          onOpenProjectKinds={projects.unified ? onOpenProjectKinds : undefined}
          onOpenSkills={() => {
            setProjectEditor(null);
            onOpenSkills();
          }}
        />}
        <DeleteProjectModal
          unified={projects.unified}
          open={deletingProjectId !== null}
          onClose={() => setDeletingProjectId(null)}
          onDelete={async () => {
            await projects.remove(deletingProjectId!);
            if (!projects.unified && tasksOpen && tasksProjectId === deletingProjectId) onOpenProjects();
          }}
        />
        {session && can('extensions') && (
          <ExtensionsModal
            open={extensionsOpen}
            sessionId={session.id}
            initialTab={extensionTab}
            onClose={() => setExtensionsOpen(false)}
          />
        )}
      </div>
    </SkillScopeContext.Provider>
  );
}
