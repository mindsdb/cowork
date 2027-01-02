import type { StandardKind } from '../../../shared/factory-contract';
import type { WindowSpan } from '../../../shared/factory-input';
import i18n from '../../lib/i18n';
import { getApiOrigin, isElectron, serverStart, type ServerControlResult } from '../../platform/host';
import { getCodeFixtureApi } from './fixtures';
import { skillSourceFolderPath, TEAM_SKILL_FOLDER_PATH, type SkillSourceKind } from './skillFolderContract';
import type { RepositoryStatus, TaskRepositorySetup } from './repositorySetupModels';
import { readErrorHeaders } from '../lib/httpRefusal';
import { workspaceReasonText } from './workspaceMode';
import type {
  CodeComputer,
  ComputerStatus,
  ProjectBranch,
  ProjectFolder,
  ProjectResource,
  ProjectResourceState,
  RepositoryCloneRequest,
  RepositoryCloneStop,
  RepositoryResource,
  TaskRunStatus,
} from './resourceModels';

export { projectResources } from './resourceModels';
export type {
  CodeComputer,
  ComputerStatus,
  LocalFolderResource,
  ProjectBranch,
  ProjectCommand,
  ProjectFolder,
  ProjectResource,
  ProjectResourceState,
  RepositoryCloneRequest,
  RepositoryCloneStop,
  RepositoryResource,
  ResourceAvailability,
  TaskRunStatus,
} from './resourceModels';

/* The sidecar route that clones a repository into a new folder; the Factory
   editors call it for a repository added by URL. */
export const REPOSITORY_CLONE_PATH = '/project-resources/clone';
/* The sidecar route that lists the branches a repository's row can start from. */
export const RESOURCE_BRANCHES_PATH = '/project-resources/branches';
/* The sidecar route that stops a running clone, as the sidecar's router
   names it; `clone_id` is the clone request's `id`. */
export const REPOSITORY_CLONE_STOP_PATH = `${REPOSITORY_CLONE_PATH}/{clone_id}/stop`;

export function repositoryCloneStopPath(cloneId: string): string {
  return REPOSITORY_CLONE_STOP_PATH.replace('{clone_id}', encodeURIComponent(cloneId));
}

export type CodingStatus =
  | 'ready'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'cancelled'
  | 'interrupted'
  | 'failed';

export type PermissionMode = 'read_only' | 'supervised' | 'workspace' | 'full_access';
export type ApprovalDecision = 'approve_once' | 'approve_session' | 'deny';
export type TaskMode = 'build' | 'plan';

export interface PendingQuestion {
  id: string;
  questions: Array<{
    id: string;
    header: string;
    question: string;
    options?: Array<{ label: string; description: string }> | null;
    isOther: boolean;
    isSecret: boolean;
  }>;
}

export interface WorkspaceCleanupStatus {
  failed: number;
  running: boolean;
}

/**
 * Approximate storage Cowork manages for each task: workspaces, baselines and
 * recovery data in its own folders. The user's checkout and the repository
 * objects worktrees share are not counted, and on macOS folder copies share
 * blocks with their source, so deleting a task can free much less.
 */
export interface WorkspaceUsagePage {
  items: Array<{ session_id: string; bytes: number; recovery_bytes?: number }>;
  /** Storage still held for removed tasks; older servers omit it. */
  removed_task_bytes?: number;
  total_bytes: number;
  measured_at: string | null;
  measuring: boolean;
}

/** ``in_place`` works in the chosen folder itself; ``worktree`` isolates the task. */
export type WorkspaceMode = 'in_place' | 'worktree';

/** The modes a new task could run in, resolved by the server for its project and computer. */
export interface WorkspaceModeOptions {
  windows_local_setup?: boolean;
  windows_local_ready?: boolean;
  supported: WorkspaceMode[];
  default: WorkspaceMode | null;
  /** Why working in the folder itself is not offered; older servers omit it. */
  in_place_unavailable_reason?: string | null;
  worktree_unavailable_reason?: string | null;
  /** The reasons as codes the UI words itself, with the project folder each names. */
  in_place_unavailable_code?: string | null;
  in_place_unavailable_folder?: string | null;
  worktree_unavailable_code?: string | null;
  worktree_unavailable_folder?: string | null;
  can_initialize_git?: boolean;
}

export interface SessionCreateBody {
  repository_setup?: TaskRepositorySetup;
  task_mode?: TaskMode;
  path?: string;
  project_id?: string;
  resource_ids?: string[];
  computer_id?: string;
  prompt: string;
  allow_direct_folder?: boolean;
  /** Omit to let the server choose for the project and computer. */
  workspace_mode?: WorkspaceMode;
  /** The mode is a default, not chosen for this task, so the server may isolate a busy folder. */
  workspace_mode_is_default?: boolean;
  engine_id?: string;
  model?: string;
  permission_mode?: PermissionMode;
  reasoning_effort?: ReasoningEffort | null;
  service_tier?: ServiceTier;
  personality?: Personality;
  network_access?: boolean;
  web_search?: boolean;
  additional_dirs?: string[];
  attachments?: InputReference[];
  source_contexts?: SourceContext[];
}

interface CreateCodeTaskBase {
  repositorySetup?: TaskRepositorySetup;
  taskMode?: TaskMode;
  prompt: string;
  engineId: string;
  model: string;
  /** Omit or null to inherit the project's default, then the model's own. */
  reasoningEffort?: ReasoningEffort | null;
  permissionMode: PermissionMode;
  attachments: InputReference[];
  sourceContexts: SourceContext[];
  resourceIds?: string[];
  computerId?: string;
  /** Set only when the composer offered a choice. */
  workspaceMode?: WorkspaceMode;
  /** True when ``workspaceMode`` came from a default rather than a choice for this task. */
  workspaceModeIsDefault?: boolean;
}

export type CreateCodeTaskInput = CreateCodeTaskBase & (
  | { projectId: string; path?: never }
  | { projectId: null; path: string }
);

/** A reasoning effort level in the model gateway's own vocabulary, advertised per model (see code/reasoning.ts). */
export type ReasoningEffort = string;
export type ServiceTier = 'standard' | 'priority';
export type Personality = 'none' | 'friendly' | 'pragmatic';

export interface RuntimeControls {
  model: string;
  permission_mode: PermissionMode;
  reasoning_effort: ReasoningEffort | null;
  service_tier: ServiceTier;
  personality: Personality;
  network_access: boolean;
  web_search: boolean;
  additional_dirs: string[];
}

export interface RuntimeRegistrationToken {
  registration_token: string;
  expires_in_seconds: number;
}

export interface RecoveryOption {
  computer: CodeComputer;
  mode: 'restore' | 'recreate';
  preserves_workspace_changes: boolean;
  recommended: boolean;
  detail: string;
}

export interface RecoveryPlan {
  run_id: string;
  options: RecoveryOption[];
}

export type SessionUpdateBody = Partial<RuntimeControls> & { writes_allowed?: boolean };

/** A path an access request asks for, and the access it asks: a glob pattern when Codex sent one. */
export interface GrantedPath {
  path: string;
  access: 'read' | 'write' | 'deny';
}

/** A file a patch writes, and how. A move deletes its source and creates its destination. */
export interface ChangedFile {
  path: string;
  kind: 'add' | 'update' | 'delete';
}

/** What a click on the card grants, as cowork-server's approval_grant builds it from the request's fields. */
export interface ApprovalGrant {
  /** The files a file change writes, from the patch the model sent before Codex asked. */
  files: ChangedFile[];
  paths: GrantedPath[];
  network: boolean;
  /** The folder a file change asks to write under for the rest of the task. */
  write_root: string | null;
  /** What the request grants that the card can't name field by field, as Codex sent it. */
  other: string | null;
}

export interface PendingApproval {
  id: string;
  kind: string;
  title: string;
  detail: string;
  cwd?: string | null;
  risk: string;
  scope: string;
  grant?: ApprovalGrant | null;
  allow_session: boolean;
  /** The words Always allow keeps: commands that start with them run without asking for the rest of the task.
      Set whenever allow_session is. */
  session_rule: string | null;
  /** Why Always allow keeps more than its words say, as cowork-server's command_warning names it. The card asks a
      second click for it. */
  session_warning: 'any_code' | 'editable_scripts' | null;
}

export interface ResolvedSkill {
  id: string;
  kind: 'skill' | 'instructions' | 'workflow';
  name: string;
  description: string;
  origin: 'team' | 'personal' | 'built_in';
  source_id?: string | null;
  source_name: string;
  source_path: string;
  version?: string | null;
  content_hash: string;
}

export interface TaskCapabilities {
  files: boolean;
  review: boolean;
  terminal: boolean;
  project_actions: boolean;
  slash_commands: boolean;
  task_controls: boolean;
  extensions: boolean;
  platform_settings: boolean;
  fork: boolean;
  open_workspace: boolean;
}

export interface CodingSession {
  schema_version: number;
  id: string;
  /** Set by the sidecar when Factory creates an engine session. */
  factory_owned?: boolean;
  title: string;
  engine_id: string;
  engine_adapter_version: string;
  model: string;
  permission_mode: PermissionMode;
  /** Chosen during a turn; the next one takes it. */
  next_permission_mode?: PermissionMode | null;
  reasoning_effort?: ReasoningEffort | null;
  service_tier?: ServiceTier;
  personality?: Personality;
  network_access?: boolean;
  web_search?: boolean;
  additional_dirs?: string[];
  /** False while a task on a folder without a commit is held to a read-only sandbox. */
  writes_allowed?: boolean;
  status: CodingStatus;
  project_id?: string | null;
  project_name?: string | null;
  task_id?: string | null;
  run_id?: string | null;
  computer_id?: string | null;
  run_status?: TaskRunStatus | null;
  computer_name?: string | null;
  computer_status?: ComputerStatus | null;
  computer_is_local?: boolean;
  task_capabilities?: TaskCapabilities;
  resource_ids?: string[];
  scope_all_project_resources?: boolean;
  runtime_epoch?: number;
  source_path: string;
  workspace_path: string;
  workspace_kind: 'git_worktree' | 'local_copy' | 'direct_folder';
  /** Absent on tasks created before modes were recorded; those are all isolated. */
  workspace_mode?: WorkspaceMode | null;
  windows_local_identity?: [number, number] | null;
  workspaces?: TaskWorkspace[];
  repository_root?: string | null;
  base_revision?: string | null;
  source_dirty: boolean;
  workspace_warning?: string | null;
  /** Set while the workspace is put away to save disk; it is rebuilt on next use. */
  workspace_released_at?: string | null;
  /** Why archiving kept the workspace instead of putting it away. */
  workspace_kept_reason?: string | null;
  /** Why rebuilding a put-away workspace last failed; its work is still saved. */
  workspace_restore_error?: string | null;
  guidance_summary?: string | null;
  resolved_skills?: ResolvedSkill[];
  skill_roots?: string[];
  skill_instructions?: string;
  allocated_ports?: Record<string, number>;
  source_contexts?: SourceContext[];
  deliveries?: DeliveryRecord[];
  delivery_policy?: DeliveryAutomationPolicy;
  engine_session_id?: string | null;
  active_turn_id?: string | null;
  pending_approval?: PendingApproval | null;
  pending_question?: PendingQuestion | null;
  task_mode?: TaskMode;
  queued_instructions?: QueuedInstruction[];
  pinned?: boolean;
  archived?: boolean;
  last_error?: string | null;
  event_count: number;
  created_at: string;
  updated_at: string;
}

export interface DeliveryAutomationPolicy {
  fix_failing_checks: boolean;
  mark_ready_when_passing: boolean;
  merge_when_approved: boolean;
  complete_source_after_merge: boolean;
  archive_after_merge: boolean;
  max_fix_attempts: number;
}

export interface QueuedInstruction {
  id: string;
  prompt: string;
  created_at: string;
  attachments?: InputReference[];
}

export interface InputReference {
  name: string;
  path: string;
  kind: 'mention' | 'local_image';
  resource_id?: string;
  relative_path?: string;
  line_start?: number;
  line_end?: number;
  content_hash?: string;
}

export interface ExtensionEntry {
  id: string;
  label: string;
  description: string;
  status: string;
  detail: string;
  path?: string | null;
  supersedes?: ExtensionEntry[];
}

export interface ExtensionInventory {
  skills: ExtensionEntry[];
  mcp_servers: ExtensionEntry[];
  hooks: ExtensionEntry[];
  apps: ExtensionEntry[];
  plugins: ExtensionEntry[];
  errors: string[];
  config_path?: string | null;
}

export interface RuntimePlatformStatus {
  platform: string;
  windows_sandbox?: string | null;
  setup_started?: boolean;
}

export interface CodingEvent {
  schema_version: number;
  seq: number;
  timestamp: string;
  type: 'session' | 'user_message' | 'agent_message' | 'reasoning' | 'plan' | 'tool' | 'command' | 'file_change' | 'diff' | 'child_work' | 'approval' | 'usage' | 'error' | 'command_result';
  title: string;
  text: string;
  phase?: 'started' | 'progress' | 'completed' | 'failed' | 'pending' | null;
  item_id?: string | null;
  turn_id?: string | null;
  data: Record<string, unknown>;
}

export interface WorkspaceInspection {
  path: string;
  exists: boolean;
  is_directory: boolean;
  is_git: boolean;
  repository_root?: string | null;
  branch?: string | null;
  revision?: string | null;
  dirty: boolean;
  warning?: string | null;
}

export interface TaskWorkspace {
  folder_id: string;
  folder_name: string;
  source_path: string;
  workspace_path: string;
  workspace_kind: 'git_worktree' | 'local_copy' | 'direct_folder';
  repository_root?: string | null;
  base_revision?: string | null;
  base_branch?: string | null;
  task_branch?: string | null;
  source_dirty: boolean;
}

/** A failed Code request: the server's message, its HTTP status and, when it names one, a stable error code. */
export interface CodingRequestError extends Error {
  status?: number;
  code?: string;
}

export function codingErrorCode(reason: unknown): string | undefined {
  return reason instanceof Error ? (reason as CodingRequestError).code : undefined;
}

/** The author identity Git would use for commits on this computer; unset fields are null. */
export interface GitIdentity {
  name: string | null;
  email: string | null;
}

export interface GitState {
  folder_id?: string | null;
  folder_name?: string | null;
  is_git: boolean;
  branch?: string | null;
  revision?: string | null;
  detached: boolean;
  dirty: boolean;
  status_lines: string[];
  worktree_path: string;
  source_path: string;
}

export interface ProjectCommandResult {
  command_id: string;
  label: string;
  folder_id: string;
  phase: 'setup' | 'validate';
  return_code: number;
  output: string;
}

export interface ProjectActionRunResponse {
  terminal_id: string;
  label: string;
  preview_url?: string | null;
  /** A run action is live but nothing answers on its port yet. */
  preview_pending?: boolean;
}

export interface ProjectActionSummary {
  id: string;
  resource_id: string;
  label: string;
  resource_name: string;
}

export interface ProjectActionPage {
  items: ProjectActionSummary[];
  preview_url?: string | null;
  preview_pending?: boolean;
}

/** Commands a task can run, within its own folders, after adopting the project's current settings. */
export interface ProjectCommandRefresh {
  validate_count: number;
  run_count: number;
}

export interface ProjectFolderInspection {
  folder: ProjectFolder;
  inspection: WorkspaceInspection;
  base_branch_available: boolean;
}

export interface ProjectConnection {
  provider: 'github' | 'linear' | 'slack';
  name: string;
  label: string;
}

export interface GitHubRepository {
  full_name: string;
  clone_url: string;
  private: boolean;
  default_branch: string | null;
  archived: boolean;
  connection_name: string;
}

export interface GitHubRepositoryPage {
  items: GitHubRepository[];
  next_page: number | null;
}

export interface PlaybookReference {
  repository: string;
  branch: string;
  applied_revision?: string | null;
  available_revision?: string | null;
  cache_path?: string | null;
  last_checked_at?: string | null;
}

export interface ProjectSkillSource {
  source_id: string;
  enabled_paths: string[];
}

export interface CodeProject {
  readonly max_project_resources?: number;
  schema_version: number;
  settings_revision?: string;
  id: string;
  name: string;
  resources: ProjectResource[];
  folders: ProjectFolder[];
  playbook?: PlaybookReference | null;
  skill_sources?: ProjectSkillSource[];
  connections: ProjectConnection[];
  environment: { variables: Record<string, string>; port_names: string[] };
  default_engine_id: string;
  default_model: string;
  default_reasoning_effort?: ReasoningEffort | null;
  permission_mode: PermissionMode;
  /** Null lets the server choose for each task's folder and computer. */
  default_workspace_mode?: WorkspaceMode | null;
  created_at: string;
  updated_at: string;
}

export type CodeProjectUpdate = Partial<Omit<CodeProject, 'settings_revision' | 'max_project_resources'>> & { expected_settings_revision?: string };

export interface SkillLibraryItem {
  id: string;
  /* `standard` is a team source's coding standards, writing register or review
     rules, which only Factory's agents load. */
  kind: 'skill' | 'instructions' | 'workflow' | 'standard';
  /* Which standard the item is, when `kind` is `standard`. Absent from a
     sidecar that lists no standards. */
  standard?: StandardKind | null;
  name: string;
  description: string;
  origin: 'team' | 'personal' | 'built_in';
  source_id?: string | null;
  source_name: string;
  path: string;
  version?: string | null;
  enabled: boolean;
  enabled_project_ids: string[];
  supersedes?: SkillLibraryItem[];
  /* Whether the Skills page can edit the team skill in its folder source's
     folder, or adapt it from its Git URL source. False when a folder on its
     path has a name the sidecar's no-follow folder walk refuses, such as
     one with a backslash on macOS or Linux. Absent from a sidecar that
     doesn't send it, which counts as true. */
  actionable?: boolean;
}

export interface SkillLibrarySource {
  id: string;
  name: string;
  /* `folder` for a folder on this computer, `git` for a Git URL. Absent from
     a sidecar that doesn't list TEAM_SKILL_FOLDERS_MARKER. */
  kind?: SkillSourceKind;
  repository: string;
  branch: string;
  current_revision: string;
  available_revision: string;
  update_available: boolean;
  last_checked_at: string;
  item_count: number;
  enabled_project_count: number;
  diff: string;
  error?: string | null;
}

export interface SkillLibraryPage {
  sources: SkillLibrarySource[];
  items: SkillLibraryItem[];
}

export interface SkillLibraryDocument {
  item: SkillLibraryItem;
  files: string[];
  selected_path: string;
  content: string;
}

/* A folder source's working tree as the folder status read finds it
   (SkillSourceFolderStatus in cowork-server's cowork/coding/skill_models.py). */
export interface SkillSourceFolderStatus {
  source_id: string;
  /* The folder's checked-out branch; null when HEAD is detached. */
  branch: string | null;
  /* Whether `branch` is the source's own branch. */
  on_source_branch: boolean;
  /* Repository-relative paths with uncommitted changes (staged, unstaged or
     untracked) under the source's team skill folders, sorted, at most 50. */
  uncommitted: string[];
  /* Every such path, before the cap. */
  uncommitted_count: number;
  /* Whether the source's branch in the folder holds a commit that Apply
     hasn't taken. */
  unapplied_commit: boolean;
}

/* One editable file of a team skill's folder (TeamSkillFolderFile). */
export interface TeamSkillFolderFile {
  /* Relative to the skill folder. */
  path: string;
  size: number;
  /* Hex sha256 of the file's bytes. */
  sha256: string;
}

/* A team skill's folder in a folder source's working tree, with one of its
   files open (TeamSkillFolderDocument). */
export interface TeamSkillFolderDocument {
  item_id: string;
  source_id: string;
  /* The skill folder, relative to the repository root. */
  skill_path: string;
  files: TeamSkillFolderFile[];
  /* Relative to the skill folder; SKILL.md unless the read named another. */
  selected_path: string;
  content: string;
  /* Hex sha256 of the selected file's bytes as read. */
  sha256: string;
}

/* A write of one listed file (TeamSkillFolderWrite). The sidecar refuses it
   with skill_file_changed when the file no longer hashes to `base_sha256`. */
export interface TeamSkillFolderWrite {
  item_id: string;
  /* Relative to the skill folder. */
  path: string;
  content: string;
  base_sha256: string;
}

export interface PlaybookItem {
  kind: 'skill' | 'instructions' | 'workflow';
  name: string;
  path: string;
  description: string;
  enabled: boolean;
}

export interface PlaybookStatus {
  configured: boolean;
  current_revision?: string | null;
  available_revision?: string | null;
  update_available: boolean;
  items: PlaybookItem[];
  diff: string;
  error?: string | null;
}

export interface SourceContext {
  provider: 'github' | 'linear' | 'slack';
  kind: 'issue' | 'pull_request' | 'conversation';
  url: string;
  title: string;
  external_id: string;
  connection_name?: string | null;
  body: string;
  state?: string;
  author?: string;
  comments?: SourceComment[];
  attachments?: SourceAttachment[];
}

export interface WorkItemSummary {
  provider: 'github' | 'linear';
  kind: 'issue' | 'pull_request';
  url: string;
  title: string;
  external_id: string;
  state: string;
  scope: string;
  assignee: string;
  updated_at: string;
  connection_name: string;
}

export interface WorkItemPage {
  items: WorkItemSummary[];
  incomplete: boolean;
}

export interface SourceComment {
  id: string;
  author: string;
  body: string;
  url: string;
  created_at: string;
}

export interface SourceAttachment {
  id: string;
  title: string;
  url: string;
}

export interface DeliveryRecord {
  provider: 'github' | 'linear' | 'slack';
  action: 'progress' | 'result' | 'draft_pull_request' | 'complete_source';
  target_url: string;
  status: 'pending' | 'published' | 'failed';
  external_url?: string | null;
  detail: string;
  folder_id?: string | null;
  folder_name?: string | null;
  base_branch?: string | null;
  task_branch?: string | null;
  connection_name?: string | null;
  created_at: string;
}

export interface PullRequestStatus {
  state: 'draft' | 'open' | 'merged' | 'closed';
  review_state: 'approved' | 'changes_requested' | 'pending' | 'none';
  ci_state: 'passing' | 'failing' | 'pending' | 'none';
  number?: number | null;
  title?: string;
  url?: string;
  updated_at?: string;
  checks?: PullRequestCheck[];
  feedback?: PullRequestFeedback[];
  detail: string;
}

export interface PullRequestCheck {
  id?: string;
  name: string;
  state: 'passing' | 'failing' | 'pending' | 'neutral';
  url: string;
  detail?: string;
  annotations?: PullRequestAnnotation[];
}

export interface PullRequestAnnotation {
  path: string;
  start_line?: number | null;
  end_line?: number | null;
  level: 'notice' | 'warning' | 'failure';
  title: string;
  message: string;
}

export interface PullRequestFeedback {
  id: string;
  author: string;
  state: string;
  body: string;
  url: string;
  path: string;
  line?: number | null;
  created_at: string;
  thread_id?: string;
  resolved?: boolean;
  outdated?: boolean;
}

export interface DeliveryPlanItem {
  folder_id: string;
  folder_name: string;
  workspace_path: string;
  remote_url?: string | null;
  base_branch?: string | null;
  task_branch?: string | null;
  head_revision?: string | null;
  status: 'ready' | 'needs_commit' | 'no_changes' | 'unavailable' | 'published';
  detail: string;
  external_url?: string | null;
  connection_name?: string | null;
  pull_request_status?: PullRequestStatus | null;
  status_error?: string | null;
}

export interface DeliveryPlan {
  items: DeliveryPlanItem[];
  integrations?: IntegrationStatus[];
}

export interface IntegrationStatus {
  provider: 'github' | 'linear' | 'slack';
  connection_name: string;
  label: string;
  status: 'connected' | 'reconnect' | 'missing';
  detail: string;
}

export interface DiffFile {
  review_version?: string | null;
  folder_id?: string | null;
  folder_name?: string | null;
  path: string;
  status: string;
  additions: number;
  deletions: number;
  patch: string;
  binary: boolean;
  staged?: boolean;
  unstaged?: boolean;
}

export interface EngineCapability {
  manifest_version?: number;
  id: string;
  label: string;
  adapter_version: string;
  available: boolean;
  reason?: string | null;
  supports_steering?: boolean;
  supports_approvals?: boolean;
  supports_reasoning?: boolean;
  supports_diff_events?: boolean;
  supports_models?: boolean;
  supports_terminal?: boolean;
  features?: Record<string, 'supported' | 'unsupported'>;
  commands?: EngineCommand[];
}

export interface EngineCommand {
  name: string;
  label: string;
  description: string;
  argument_hint?: string | null;
  action: 'turn' | 'goal' | 'compact' | 'status' | 'client';
  client_action?: 'controls' | 'skills' | 'mcp' | 'fork' | 'terminal' | null;
}

export type TerminalStatus = 'stopped' | 'running' | 'exited' | 'failed';
export type TerminalShellPreference = 'auto' | 'bash' | 'zsh' | 'fish' | 'system' | 'pwsh' | 'powershell' | 'cmd';

export interface TerminalShellInventory {
  platform: string;
  resolved: TerminalShellPreference;
  items: Array<{ id: TerminalShellPreference; label: string }>;
}

export interface TerminalChunk {
  seq: number;
  data_base64: string;
  stream: 'stdout' | 'stderr';
  cap_reached: boolean;
  timestamp: string;
}

export interface TerminalPage {
  process_id?: string | null;
  status: TerminalStatus;
  items: TerminalChunk[];
  first_seq: number;
  next_seq: number;
  exit_code?: number | null;
  error?: string | null;
}

export interface TerminalTab {
  id: string;
  label: string;
  created_at: string;
}

export interface TerminalTabState extends TerminalTab {
  status: TerminalStatus;
  exit_code?: number | null;
  error?: string | null;
}

export interface TerminalTabPage {
  items: TerminalTabState[];
}

const EVENT_TYPES = new Set<CodingEvent['type']>([
  'session', 'user_message', 'agent_message', 'reasoning', 'plan', 'tool',
  'command', 'file_change', 'diff', 'child_work', 'approval', 'usage', 'error', 'command_result',
]);
const EVENT_PHASES = new Set<NonNullable<CodingEvent['phase']>>([
  'started', 'progress', 'completed', 'failed', 'pending',
]);

interface RequestPolicy {
  ensureService?: boolean;
}

export async function requestJson<T>(path: string, init?: RequestInit, policy: RequestPolicy = {}): Promise<T> {
  const url = `${getApiOrigin()}/api/v1/coding${path}`;
  const method = (init?.method || 'GET').toUpperCase();
  // Every write gets a sidecar preflight. Retrying after fetch fails would be
  // unsafe because the server may already have committed the mutation; making
  // availability an invariant at this shared boundary gives projects, tasks,
  // approvals, and future writes the same recovery behavior without replaying
  // any of them.
  if (method !== 'GET' && method !== 'HEAD' && policy.ensureService !== false) {
    await ensureCodeService();
  }
  const request = {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  };
  let response: Response;
  try {
    response = await fetch(url, request);
  } catch (error) {
    // Reads are safe to repeat. If the desktop sidecar disappeared, ask main
    // to recover it and retry once. Mutations are deliberately not replayed:
    // the server may have committed one before the connection dropped.
    if (!isElectron || (method !== 'GET' && method !== 'HEAD')) throw error;
    const recovered = await serverStart();
    if (!recovered.running) throw new Error(serviceDownText(recovered), { cause: error });
    response = await fetch(url, request);
  }
  if (!response.ok) {
    let detail = i18n.t('api.requestFailed', { ns: 'code', status: String(response.status) });
    try {
      const body = await response.json();
      if (typeof body?.detail === 'string') detail = body.detail;
      // FastAPI answers a refused body (422) with a list of errors.
      else if (Array.isArray(body?.detail) && typeof body.detail[0]?.msg === 'string') {
        detail = body.detail[0].msg.replace(/^Value error, /, '');
      }
    } catch {
      // Preserve the status-based message when an intermediary returns HTML.
    }
    if (response.status === 404 && detail === 'Not Found') {
      detail = i18n.t('api.outdatedBackend', { ns: 'code' });
    }
    // The server names actionable failures in a header so the UI can offer a
    // fix (a missing Git identity, a sign-in that no longer matches), and
    // names a refused workspace mode so its reason reads in the UI's language.
    const { code, folder } = readErrorHeaders(response.headers);
    const error = new Error(workspaceReasonText(code, folder, detail)) as CodingRequestError;
    error.status = response.status;
    if (code) error.code = code;
    throw error;
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

async function ensureCodeService(): Promise<void> {
  if (!isElectron) return;
  const result = await serverStart();
  if (!result.running) throw new Error(serviceDownText(result));
}

// Why the local service is down: the person stopped it, or a start failed.
function serviceDownText(result: ServerControlResult): string {
  if (result.stoppedByPerson) return i18n.t('api.serviceStopped', { ns: 'code' });
  return result.error || i18n.t('api.serviceStartFailed', { ns: 'code' });
}

const liveCodingApi = {
  engines: () => requestJson<EngineCapability[]>('/engines'),
  githubRepositories: (connectionName: string, page = 1) => requestJson<GitHubRepositoryPage>(
    `/github/repositories?${new URLSearchParams({ connection_name: connectionName, page: String(page) })}`,
  ),
  models: (engineId: string) => requestJson<{ items: string[] }>(`/models?engineId=${encodeURIComponent(engineId)}`),
  inspect: (path: string) => requestJson<WorkspaceInspection>(`/workspace/inspect?path=${encodeURIComponent(path)}`),
  projects: () => requestJson<{ items: CodeProject[]; unified_projects?: boolean }>('/projects'),
  legacyProject: (id: string) => requestJson<{ id: string }>(`/projects/legacy/${encodeURIComponent(id)}`),
  consumeProjectImportNotice: () => requestJson<{ count: number }>('/projects/import-notice/consume', { method: 'POST' }, { ensureService: false }),
  project: (id: string) => requestJson<CodeProject>(`/projects/${encodeURIComponent(id)}`),
  projectFolders: (id: string) => requestJson<{ items: ProjectFolderInspection[] }>(`/projects/${encodeURIComponent(id)}/folders`),
  repositoryStatus: (id: string) => requestJson<{ items: RepositoryStatus[] }>(`/projects/${encodeURIComponent(id)}/repository-status`),
  repositoryBranches: (id: string, resourceId: string) => requestJson<{ items: string[] }>(`/projects/${encodeURIComponent(id)}/repositories/${encodeURIComponent(resourceId)}/branches`),
  repositoryDiff: (id: string, resourceId: string) => requestJson<{ files: DiffFile[] }>(`/projects/${encodeURIComponent(id)}/repositories/${encodeURIComponent(resourceId)}/diff`),
  projectResources: (id: string) => requestJson<{ items: ProjectResourceState[] }>(`/projects/${encodeURIComponent(id)}/resources`),
  projectComputers: (id: string, resourceIds: string[] | undefined, engineId?: string) => {
    const query = new URLSearchParams();
    resourceIds?.forEach((resourceId) => query.append('resourceId', resourceId));
    if (engineId) query.set('engineId', engineId);
    const suffix = query.size ? `?${query.toString()}` : '';
    return requestJson<{ items: CodeComputer[] }>(`/projects/${encodeURIComponent(id)}/computers${suffix}`);
  },
  computers: () => requestJson<{ items: CodeComputer[] }>('/computers'),
  workspaceCleanup: () => requestJson<WorkspaceCleanupStatus>('/workspace-cleanup'),
  retryWorkspaceCleanup: () => requestJson<WorkspaceCleanupStatus>('/workspace-cleanup/retry', { method: 'POST' }),
  workspaceUsage: (sessionId?: string) => requestJson<WorkspaceUsagePage>(
    `/workspace-usage${sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : ''}`,
  ),
  workspaceModes: (projectId: string | null, computerId?: string, path?: string) => {
    const query = new URLSearchParams();
    if (projectId) query.set('project_id', projectId);
    if (computerId) query.set('computer_id', computerId);
    if (path) query.set('path', path);
    const suffix = query.size ? `?${query.toString()}` : '';
    return requestJson<WorkspaceModeOptions>(`/workspace-modes${suffix}`);
  },
  setupWindowsLocal: (path: string | undefined, projectId?: string) => requestJson<WorkspaceModeOptions>('/workspace/windows-local', {
    method: 'POST', body: JSON.stringify(projectId ? { project_id: projectId } : { path }),
  }),
  // Shows Windows' administrator prompt.
  setupWindowsSandboxForFolder: (path: string | undefined, projectId?: string) => requestJson<WorkspaceModeOptions>('/workspace/windows-sandbox', {
    method: 'POST', body: JSON.stringify(projectId ? { project_id: projectId } : { path }),
  }),
  initializeGit: (path: string | undefined, projectId?: string) => requestJson<WorkspaceModeOptions>('/workspace/initialize-git', {
    method: 'POST', body: JSON.stringify(projectId ? { project_id: projectId } : { path }),
  }),
  computerRegistrationToken: () => requestJson<RuntimeRegistrationToken>('/runtime/registration-token', {
    method: 'POST',
  }),
  renameComputer: (id: string, name: string) => requestJson<CodeComputer>(`/computers/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ name }),
  }),
  revokeComputer: (id: string) => requestJson<void>(`/computers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  }),
  resolveLocalResource: (body: ProjectFolder) => requestJson<ProjectResource>('/project-resources/inspect', {
    method: 'POST', body: JSON.stringify(body),
  }),
  resourceBranches: (body: RepositoryResource) => requestJson<{ items: ProjectBranch[] }>(RESOURCE_BRANCHES_PATH, {
    method: 'POST', body: JSON.stringify(body),
  }),
  cloneResource: (body: RepositoryCloneRequest) => requestJson<ProjectResource>(REPOSITORY_CLONE_PATH, {
    method: 'POST', body: JSON.stringify(body),
  }),
  stopClone: (id: string) => requestJson<RepositoryCloneStop>(repositoryCloneStopPath(id), { method: 'POST' }),
  createProject: (body: Pick<CodeProject, 'name' | 'resources' | 'connections' | 'environment' | 'skill_sources' | 'default_engine_id' | 'default_model' | 'default_reasoning_effort' | 'permission_mode' | 'default_workspace_mode'>) =>
    requestJson<CodeProject>('/projects', { method: 'POST', body: JSON.stringify(body) }),
  updateProject: (id: string, body: CodeProjectUpdate) => requestJson<CodeProject>(`/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(body),
  }),
  deleteProject: (id: string) => requestJson<void>(`/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  skillLibrary: (projectId?: string | null) => requestJson<SkillLibraryPage>(
    `/skills/library${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
  ),
  skillDocument: (itemId: string, path?: string) => requestJson<SkillLibraryDocument>(
    `/skills/library/content?itemId=${encodeURIComponent(itemId)}${path ? `&path=${encodeURIComponent(path)}` : ''}`,
  ),
  skillSourceFolder: (sourceId: string) => requestJson<SkillSourceFolderStatus>(skillSourceFolderPath(sourceId)),
  teamSkillFolder: (itemId: string, path?: string) => requestJson<TeamSkillFolderDocument>(
    `${TEAM_SKILL_FOLDER_PATH}?${new URLSearchParams(path ? { itemId, path } : { itemId })}`,
  ),
  writeTeamSkillFolder: (body: TeamSkillFolderWrite) => requestJson<TeamSkillFolderDocument>(TEAM_SKILL_FOLDER_PATH, {
    method: 'PUT', body: JSON.stringify(body),
  }),
  addSkillSource: (body: { name?: string; repository: string; branch: string }) => requestJson<SkillLibrarySource>('/skills/sources', {
    method: 'POST', body: JSON.stringify(body),
  }),
  refreshSkillSource: (id: string) => requestJson<SkillLibrarySource>(`/skills/sources/${encodeURIComponent(id)}/refresh`, { method: 'POST' }),
  applySkillSource: (id: string) => requestJson<SkillLibrarySource>(`/skills/sources/${encodeURIComponent(id)}/apply`, { method: 'POST' }),
  removeSkillSource: (id: string) => requestJson<void>(`/skills/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  setProjectSkillSource: (projectId: string, sourceId: string, enabledPaths: string[]) => requestJson<SkillLibraryPage>(
    `/projects/${encodeURIComponent(projectId)}/skills/${encodeURIComponent(sourceId)}`,
    { method: 'PUT', body: JSON.stringify({ enabled_paths: enabledPaths }) },
  ),
  setSkillSourceProjects: (sourceId: string, assignments: Array<{ project_id: string; enabled_paths: string[] }>) => requestJson<SkillLibraryPage>(
    `/skills/sources/${encodeURIComponent(sourceId)}/projects`,
    { method: 'PUT', body: JSON.stringify({ assignments }) },
  ),
  configurePlaybook: (id: string, repository: string, branch: string) => requestJson<PlaybookStatus>(`/projects/${encodeURIComponent(id)}/playbook`, {
    method: 'POST', body: JSON.stringify({ repository, branch }),
  }),
  playbook: (id: string) => requestJson<PlaybookStatus>(`/projects/${encodeURIComponent(id)}/playbook`),
  removePlaybook: (id: string) => requestJson<void>(`/projects/${encodeURIComponent(id)}/playbook`, { method: 'DELETE' }),
  refreshPlaybook: (id: string) => requestJson<PlaybookStatus>(`/projects/${encodeURIComponent(id)}/playbook/refresh`, { method: 'POST' }),
  applyPlaybook: (id: string) => requestJson<PlaybookStatus>(`/projects/${encodeURIComponent(id)}/playbook/apply`, { method: 'POST' }),
  setPlaybookItems: (id: string, enabledPaths: string[]) => requestJson<PlaybookStatus>(`/projects/${encodeURIComponent(id)}/playbook/items`, {
    method: 'POST', body: JSON.stringify({ enabled_paths: enabledPaths }),
  }),
  integrations: (id: string) => requestJson<{ items: IntegrationStatus[] }>(`/projects/${encodeURIComponent(id)}/integrations`),
  readSourceContext: (id: string | null, body: Omit<SourceContext, 'title' | 'external_id' | 'body'>) => requestJson<SourceContext>(`${id === null ? '' : `/projects/${encodeURIComponent(id)}`}/source-context`, {
    method: 'POST', body: JSON.stringify(body),
  }),
  searchWorkItems: (id: string | null, body: { provider: 'github' | 'linear'; query: string; connection_name?: string | null; limit?: number }) => requestJson<WorkItemPage>(`${id === null ? '' : `/projects/${encodeURIComponent(id)}`}/work-items/search`, {
    method: 'POST', body: JSON.stringify(body),
  }),
  sessions: (includeArchived = false) => requestJson<{ items: CodingSession[] }>(`/sessions?includeArchived=${includeArchived}`),
  session: (id: string) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}`),
  workspaceFiles: (id: string, query = '') => requestJson<{ items: InputReference[] }>(
    `/sessions/${encodeURIComponent(id)}/workspace/files?query=${encodeURIComponent(query)}`,
  ),
  extensions: (id: string) => requestJson<ExtensionInventory>(`/sessions/${encodeURIComponent(id)}/extensions`),
  platformStatus: (id: string) => requestJson<RuntimePlatformStatus>(`/sessions/${encodeURIComponent(id)}/platform`),
  setupWindowsSandbox: (id: string) => requestJson<RuntimePlatformStatus>(`/sessions/${encodeURIComponent(id)}/windows-sandbox/setup`, { method: 'POST' }),
  updateSession: (id: string, body: SessionUpdateBody) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify(body),
  }),
  deleteSession: (id: string) => requestJson<void>(`/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  renameSession: (id: string, title: string) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/rename`, {
    method: 'POST', body: JSON.stringify({ title }),
  }),
  setPinned: (id: string, pinned: boolean) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/${pinned ? 'pin' : 'unpin'}`, { method: 'POST' }),
  setArchived: (id: string, archived: boolean) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/${archived ? 'archive' : 'unarchive'}`, { method: 'POST' }),
  forkSession: (id: string) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/fork`, { method: 'POST' }),
  events: (id: string, after = 0) => requestJson<{ items: CodingEvent[]; next_seq: number }>(`/sessions/${encodeURIComponent(id)}/events?after=${after}`),
  create: (body: SessionCreateBody) =>
    requestJson<CodingSession>('/sessions', { method: 'POST', body: JSON.stringify(body) }),
  turn: (id: string, prompt: string, attachments: InputReference[] = [], spans?: WindowSpan[]) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/turns`, { method: 'POST', body: JSON.stringify({ prompt, attachments, factory_input: spans?.length ? { spans } : undefined }) }),
  modeTurn: (id: string, prompt: string, taskMode: TaskMode, expectedEventCount: number, attachments: InputReference[] = []) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/mode-turns`, { method: 'POST', body: JSON.stringify({ prompt, task_mode: taskMode, expected_event_count: expectedEventCount, attachments }) }),
  answerQuestion: (id: string, questionId: string, answers: Record<string, string[]>) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/questions/${encodeURIComponent(questionId)}`, { method: 'POST', body: JSON.stringify({ answers }) }),
  steer: (id: string, prompt: string, attachments: InputReference[] = [], spans?: WindowSpan[]) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/steer`, { method: 'POST', body: JSON.stringify({ prompt, attachments, factory_input: spans?.length ? { spans } : undefined }) }),
  queue: (id: string, prompt: string, attachments: InputReference[] = [], spans?: WindowSpan[]) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/queue`, { method: 'POST', body: JSON.stringify({ prompt, attachments, factory_input: spans?.length ? { spans } : undefined }) }),
  removeQueued: (id: string, instructionId: string) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/queue/${encodeURIComponent(instructionId)}`, { method: 'DELETE' }),
  steerQueued: (id: string, instructionId: string) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/queue/${encodeURIComponent(instructionId)}/steer`, { method: 'POST' }),
  runQueued: (id: string, instructionId: string, options?: { userRequested: true }) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/queue/run`, {
      method: 'POST',
      body: JSON.stringify({ instruction_id: instructionId, user_requested: options?.userRequested }),
    }),
  cancel: (id: string) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  recoveryOptions: (id: string) => requestJson<RecoveryPlan>(
    `/sessions/${encodeURIComponent(id)}/recovery-options`,
  ),
  recover: (id: string, computerId?: string, allowRecreate = false) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/recover`, {
    method: 'POST', body: JSON.stringify({ computer_id: computerId || null, allow_recreate: allowRecreate }),
  }),
  approve: (id: string, approvalId: string, decision: ApprovalDecision) =>
    requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/approvals/${encodeURIComponent(approvalId)}`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),
  git: (id: string) => requestJson<GitState>(`/sessions/${encodeURIComponent(id)}/git`),
  diff: (id: string) => requestJson<{ files: DiffFile[] }>(`/sessions/${encodeURIComponent(id)}/diff`),
  reviewFile: (id: string, body: { review_version?: string | null; folder_id?: string | null; path: string; action: 'stage' | 'unstage' | 'discard' }) =>
    requestJson<{ files: DiffFile[] }>(`/sessions/${encodeURIComponent(id)}/review/file`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  branch: (id: string, name: string) => requestJson<GitState>(`/sessions/${encodeURIComponent(id)}/branch`, { method: 'POST', body: JSON.stringify({ name }) }),
  commit: (id: string, message: string) => requestJson<GitState>(`/sessions/${encodeURIComponent(id)}/commit`, { method: 'POST', body: JSON.stringify({ message }) }),
  gitIdentity: () => requestJson<GitIdentity>('/git/identity'),
  /** Fills in whichever of name / email Git has no value for; configured values are kept. */
  setGitIdentity: (body: { name: string; email: string }) => requestJson<GitIdentity>('/git/identity', { method: 'PUT', body: JSON.stringify(body) }),
  apply: (id: string, versions?: Record<string, string>) =>
    requestJson<{ status: string; snapshot?: string | null }>(`/sessions/${encodeURIComponent(id)}/apply`, {
      method: 'POST', body: versions && JSON.stringify({ review_versions: versions }),
    }),
  validate: (id: string) => requestJson<{ items: ProjectCommandResult[] }>(`/sessions/${encodeURIComponent(id)}/validate`, { method: 'POST' }),
  runProjectAction: (id: string, body: { resource_id: string; command_id: string; shell?: TerminalShellPreference; cols?: number; rows?: number }) =>
    requestJson<ProjectActionRunResponse>(`/sessions/${encodeURIComponent(id)}/project-actions/run`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  projectActions: (id: string) => requestJson<ProjectActionPage>(`/sessions/${encodeURIComponent(id)}/project-actions`),
  /** Copies the project's current commands onto an existing task; its resource scope stays frozen. */
  refreshProjectCommands: (id: string) => requestJson<ProjectCommandRefresh>(`/sessions/${encodeURIComponent(id)}/project-commands/refresh`, { method: 'POST' }),
  deliveryPlan: (id: string) => requestJson<DeliveryPlan>(`/sessions/${encodeURIComponent(id)}/delivery`),
  updateDeliveryPolicy: (id: string, body: DeliveryAutomationPolicy) => requestJson<CodingSession>(`/sessions/${encodeURIComponent(id)}/delivery-policy`, {
    method: 'PUT', body: JSON.stringify(body),
  }),
  claimDeliveryAutomation: (id: string, fingerprint: string) => requestJson<{ claimed: boolean; attempts: number; limit: number }>(`/sessions/${encodeURIComponent(id)}/delivery-automation/claim`, {
    method: 'POST', body: JSON.stringify({ fingerprint }),
  }),
  draftPullRequests: (id: string, body: { title: string; body: string; drafts?: Array<{ folder_id: string; title: string; body: string; head_revision?: string | null; base_branch?: string | null; task_branch?: string | null; remote_url?: string | null }>; connection_name?: string | null; confirmed: boolean }) => requestJson<{ items: DeliveryRecord[] }>(`/sessions/${encodeURIComponent(id)}/draft-pull-requests`, {
    method: 'POST', body: JSON.stringify(body),
  }),
  pullRequestAction: (id: string, body: { action: 'ready' | 'merge' | 'resolve_thread'; target_url: string; connection_name?: string | null; thread_id?: string | null; confirmed: boolean }) => requestJson<PullRequestStatus>(`/sessions/${encodeURIComponent(id)}/pull-request-action`, {
    method: 'POST', body: JSON.stringify(body),
  }),
  publish: (id: string, body: { provider: 'github' | 'linear' | 'slack'; action: 'progress' | 'result'; target_url: string; text: string; connection_name?: string | null; confirmed: boolean }) => requestJson<DeliveryRecord>(`/sessions/${encodeURIComponent(id)}/publish`, {
    method: 'POST', body: JSON.stringify(body),
  }),
  completeSource: (id: string, body: { provider: 'github' | 'linear'; action: 'complete'; target_url: string; connection_name?: string | null; confirmed: boolean }) => requestJson<DeliveryRecord>(`/sessions/${encodeURIComponent(id)}/source-action`, {
    method: 'POST', body: JSON.stringify(body),
  }),
  terminals: (id: string) => requestJson<TerminalTabPage>(`/sessions/${encodeURIComponent(id)}/terminals`),
  terminalShells: () => requestJson<TerminalShellInventory>('/terminal-shells'),
  createTerminal: (id: string, label?: string) => requestJson<TerminalTabState>(`/sessions/${encodeURIComponent(id)}/terminals`, {
    method: 'POST', body: JSON.stringify({ label: label || null }),
  }),
  renameTerminal: (id: string, terminalId: string, label: string) => requestJson<TerminalTabState>(
    `/sessions/${encodeURIComponent(id)}/terminals/${encodeURIComponent(terminalId)}`,
    { method: 'PATCH', body: JSON.stringify({ label }) },
  ),
  deleteTerminal: (id: string, terminalId: string) => requestJson<void>(
    `/sessions/${encodeURIComponent(id)}/terminals/${encodeURIComponent(terminalId)}`,
    { method: 'DELETE' },
  ),
  terminal: (id: string, terminalId: string, after = 0) => requestJson<TerminalPage>(
    `/sessions/${encodeURIComponent(id)}/terminals/${encodeURIComponent(terminalId)}?after=${after}`,
  ),
  startTerminal: (id: string, terminalId: string, cols: number, rows: number, shell: TerminalShellPreference = 'auto') => requestJson<TerminalPage>(
    `/sessions/${encodeURIComponent(id)}/terminals/${encodeURIComponent(terminalId)}/start`,
    { method: 'POST', body: JSON.stringify({ cols, rows, shell }) },
  ),
  terminalInput: (id: string, terminalId: string, dataBase64: string) => requestJson<TerminalPage>(
    `/sessions/${encodeURIComponent(id)}/terminals/${encodeURIComponent(terminalId)}/input`,
    { method: 'POST', body: JSON.stringify({ data_base64: dataBase64 }) },
    // A terminal can only accept input after the backend created its process.
    // Avoid an Electron lifecycle/keychain round-trip for every keystroke.
    { ensureService: false },
  ),
  resizeTerminal: (id: string, terminalId: string, cols: number, rows: number) => requestJson<TerminalPage>(
    `/sessions/${encodeURIComponent(id)}/terminals/${encodeURIComponent(terminalId)}/resize`,
    { method: 'POST', body: JSON.stringify({ cols, rows }) },
    { ensureService: false },
  ),
  stopTerminal: (id: string, terminalId: string) => requestJson<TerminalPage>(
    `/sessions/${encodeURIComponent(id)}/terminals/${encodeURIComponent(terminalId)}/stop`,
    { method: 'POST' },
  ),
};

const fixtureCodingApi = getCodeFixtureApi();
export const codingApi: typeof liveCodingApi = fixtureCodingApi
  ? { ...liveCodingApi, ...fixtureCodingApi }
  : liveCodingApi;

export function openCodingEventStream(
  sessionId: string,
  after: number,
  onEvent: (event: CodingEvent) => void,
  onError: () => void,
  onOpen?: () => void,
): () => void {
  if (fixtureCodingApi) return () => {};
  const url = `${getApiOrigin()}/api/v1/coding/sessions/${encodeURIComponent(sessionId)}/stream?after=${after}`;
  const source = new EventSource(url);
  if (onOpen) source.onopen = onOpen;
  source.addEventListener('coding-event', (raw) => {
    try {
      const parsed: unknown = JSON.parse((raw as MessageEvent).data);
      if (isCodingEvent(parsed)) onEvent(parsed);
    } catch {
      // The sidecar validates its own output, but an OTA renderer may meet an
      // older/newer schema. Ignore malformed frames rather than crashing UI.
    }
  });
  source.onerror = onError;
  return () => source.close();
}

export function openCodingTerminalStream(
  sessionId: string,
  terminalId: string,
  after: number,
  onOutput: (chunk: TerminalChunk) => void,
  onState: (state: TerminalPage) => void,
  onError: () => void,
): () => void {
  if (fixtureCodingApi) return () => {};
  const url = `${getApiOrigin()}/api/v1/coding/sessions/${encodeURIComponent(sessionId)}/terminals/${encodeURIComponent(terminalId)}/stream?after=${after}`;
  const source = new EventSource(url);
  source.addEventListener('terminal-output', (raw) => {
    try {
      const parsed: unknown = JSON.parse((raw as MessageEvent).data);
      if (isTerminalChunk(parsed)) onOutput(parsed);
    } catch {
      // Ignore malformed sidecar frames; a compatible later frame can still
      // keep the live terminal usable during mixed-version desktop updates.
    }
  });
  source.addEventListener('terminal-state', (raw) => {
    try {
      const parsed: unknown = JSON.parse((raw as MessageEvent).data);
      if (isTerminalPage(parsed)) {
        onState(parsed);
        source.close();
      }
    } catch {
      // See terminal-output handling above.
    }
  });
  source.onerror = onError;
  return () => source.close();
}

export function isCodingEvent(value: unknown): value is CodingEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<CodingEvent>;
  return event.schema_version === 1
    && Number.isInteger(event.seq)
    && (event.seq ?? -1) >= 0
    && typeof event.timestamp === 'string'
    && typeof event.type === 'string'
    && EVENT_TYPES.has(event.type as CodingEvent['type'])
    && typeof event.title === 'string'
    && typeof event.text === 'string'
    && (event.phase == null || EVENT_PHASES.has(event.phase))
    && (event.item_id == null || typeof event.item_id === 'string')
    && (event.turn_id == null || typeof event.turn_id === 'string')
    && !!event.data
    && typeof event.data === 'object'
    && !Array.isArray(event.data);
}

export function isTerminalChunk(value: unknown): value is TerminalChunk {
  if (!value || typeof value !== 'object') return false;
  const chunk = value as Partial<TerminalChunk>;
  return Number.isInteger(chunk.seq)
    && (chunk.seq ?? -1) > 0
    && typeof chunk.data_base64 === 'string'
    && (chunk.stream === 'stdout' || chunk.stream === 'stderr')
    && typeof chunk.cap_reached === 'boolean'
    && typeof chunk.timestamp === 'string';
}

export function isTerminalPage(value: unknown): value is TerminalPage {
  if (!value || typeof value !== 'object') return false;
  const page = value as Partial<TerminalPage>;
  return ['stopped', 'running', 'exited', 'failed'].includes(page.status || '')
    && Number.isInteger(page.next_seq)
    && Number.isInteger(page.first_seq)
    && Array.isArray(page.items)
    && page.items.every(isTerminalChunk)
    && (page.process_id == null || typeof page.process_id === 'string')
    && (page.exit_code == null || Number.isInteger(page.exit_code))
    && (page.error == null || typeof page.error === 'string');
}
