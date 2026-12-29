export interface ProjectCommand {
  id: string;
  label: string;
  argv: string[];
  phase: 'setup' | 'validate' | 'run';
}

export interface ProjectFolder {
  id: string;
  name: string;
  path: string;
  base_branch?: string | null;
  commands: ProjectCommand[];
}

/* The sidecar's RepositoryClone: clone `source_url` into a new folder inside
   `parent_path`. A GitHub pick names its connection, and the sidecar clones
   through that account whether or not a project holds it. `id` also names
   the running clone to its stop route. `update_existing` brings a checkout
   already there up to date when the user hasn't changed it. */
export interface RepositoryCloneRequest {
  id: string;
  source_url: string;
  parent_path: string;
  connector_name?: string | null;
  update_existing?: boolean;
}

/* The stop route's answer: whether a clone by that id was running. */
export interface RepositoryCloneStop {
  stopped: boolean;
}

interface ProjectResourceBase {
  id: string;
  name: string;
  commands: ProjectCommand[];
}

export interface RepositoryResource extends ProjectResourceBase {
  kind: 'repository';
  source_url?: string | null;
  provider?: 'github' | 'gitlab' | 'bitbucket' | 'git';
  repository?: string | null;
  connector_name?: string | null;
  use_connector_for_clone?: boolean;
  local_path?: string | null;
  computer_id?: string | null;
  default_branch?: string | null;
  default_branch_remote?: string | null;
  checkout_strategy: 'worktree' | 'clone';
}

/* A branch a repository can start from, by the bare name its base branch
   saves. `remote` is the checkout's remote that has it. */
export interface ProjectBranch {
  name: string;
  local: boolean;
  remote: string | null;
}

export interface LocalFolderResource extends ProjectResourceBase {
  kind: 'local_folder';
  path: string;
  computer_id: string;
}

export type ProjectResource = RepositoryResource | LocalFolderResource;

export interface ResourceAvailability {
  resource_id: string;
  status: 'available' | 'offline' | 'unavailable';
  eligible_computer_ids: string[];
  required_computer_id?: string | null;
  detail: string;
}

export interface ProjectResourceState {
  resource: ProjectResource;
  availability: ResourceAvailability;
}

export type ComputerStatus = 'online' | 'offline' | 'draining';

export interface CodeComputer {
  schema_version: number;
  id: string;
  name: string;
  is_local?: boolean;
  status: ComputerStatus;
  active_run_count: number;
  last_seen_at: string;
  revoked_at?: string | null;
  capabilities: {
    platform: 'darwin' | 'windows' | 'linux';
    architecture: string;
    runtime_version: string;
    protocol_versions: string[];
    agent_engines: string[];
    shells: string[];
    has_git: boolean;
    has_terminal: boolean;
    supports_local_folders: boolean;
    max_concurrent_runs: number | null;
  };
}

export type TaskRunStatus =
  | 'queued'
  | 'preparing'
  | 'ready'
  | 'running'
  | 'awaiting_approval'
  | 'completed'
  | 'cancelled'
  | 'interrupted'
  | 'failed'
  | 'recovering';

export function projectResources(project: {
  resources?: ProjectResource[];
  folders: ProjectFolder[];
}): ProjectResource[] {
  if (Array.isArray(project.resources)) return project.resources;
  return project.folders.map((folder) => ({
    kind: 'local_folder',
    id: folder.id,
    name: folder.name,
    path: folder.path,
    computer_id: 'local',
    commands: folder.commands,
  }));
}
