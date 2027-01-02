import { ENGINE_RECORDS_DELETED, SESSION_ID_PATTERN, WORKTREES_FOLDER_UNAVAILABLE } from './factory-contract';

/* Mirrored by cowork-server's Factory worktree routes. A preview belongs
   to one opening, including the port numbers it reserves for Start. */
export const WORKTREE_PREVIEW_PATH = '/api/v1/factory/worktrees/preview';
export const WORKTREE_AUTHORITY_PATH = '/api/v1/factory/worktrees/authority/{session_id}';
export const WORKTREE_REACQUIRE_PATH = '/api/v1/factory/worktrees/reacquire';

/* Mirrors cowork.factory.start_box.PROPOSAL_PART_LABEL_MAX_CHARS, counted in
   code points as Python counts a str. */
export const PROPOSAL_PART_LABEL_MAX_CHARS = 200;

/* Mirrors the first and last defaults of cowork.coding.project_workspaces.PortAllocator. */
export const WORKTREE_PORT_FIRST = 41000;
export const WORKTREE_PORT_LAST = 49999;

/* A work item's ID: a canonical lowercase UUID version 4, the only spelling
   cowork.factory.work_item_contracts.canonical_work_item_id takes. A session
   id has the same shape, so both names hold one pattern. */
export const WORK_ITEM_ID_PATTERN = SESSION_ID_PATTERN;

/* How many characters of a work item's ID its short ID keeps. Mirrors
   cowork.factory.work_item_contracts.SHORT_WORK_ITEM_ID_CHARS. */
export const SHORT_WORK_ITEM_ID_CHARS = 8;

/* The short ID people read in branch and launch names: the first 8 hex
   characters of the work item's ID, as
   cowork.factory.work_item_contracts.short_work_item_id cuts it. */
export function shortWorkItemId(workItemId: string): string {
  return workItemId.slice(0, SHORT_WORK_ITEM_ID_CHARS);
}

/* A session's number on its work item, 2 for Session 2: its place in the tree
   when the row carries it, else its launch name, `session-3f9a1c2e-2`, as
   cowork.factory.sub_sessions.sub_session_name builds it. Null for a name of
   another shape. */
export function sessionNumber(agent: { readonly name: string; readonly sub_session?: { readonly numbers: readonly number[] } }): number | null {
  const number = agent.sub_session?.numbers.at(-1) ?? /^session-[0-9a-f]{8}-(\d+)(?:-\d+)?$/.exec(agent.name)?.[1];
  return number === undefined ? null : Number(number);
}

/* The most changed files the preview lists per repository. Mirrors
   cowork.factory.branch_worktrees.UNCOMMITTED_LIMIT. */
export const UNCOMMITTED_LIMIT = 20;

/* Names an agent's own environment needs, which no port may take. Mirrors
   RESERVED_PORT_NAMES in cowork.factory.worktree_ports, which compares them
   ignoring case. */
export const RESERVED_PORT_NAMES: readonly string[] = [
  'MINDSHUB_CODEX_API_KEY', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'PATH', 'HOME', 'TERM', 'SHELL', 'USER',
  'COWORK_HOOK_TOKEN', 'COWORK_SESSION_TOKEN', 'COWORK_TELEMETRY_TOKEN',
];

export type WriterRole = 'build' | 'debug' | 'review';

export function writesCode(role: string): role is WriterRole {
  return role === 'build' || role === 'debug' || role === 'review';
}

/* What agentStep reads of a work item in cowork-server's Factory snapshot:
   the flow agent it is at, that agent's step, and each part's agent and
   step. */
export interface StepItem {
  readonly flow_step?: string | null;
  readonly agent_step?: string | null;
  readonly parts?: readonly StepPart[];
}

/* What agentPart reads of a part of a split work item: its label, its agent and that agent's step. */
export interface StepPart {
  readonly label?: string;
  readonly session_id?: string | null;
  readonly agent_step?: string | null;
}

/* What agentStep reads of an agent: its session, its kind, and the part of
   a split it builds, from the go that launched it
   (SnapshotSessionRow.part_label in cowork-server's
   cowork/factory/schemas.py). */
export interface StepAgent {
  readonly session_id: string;
  readonly flow_agent?: string;
  readonly part_label?: string | null;
}

/* The part of `item` that `agent` builds: the part that names its session,
   else the part its go named. Undefined for an agent that builds no part,
   Build's own included, and for a part's agent while the work item lists
   none of its parts. */
export function agentPart<Part extends StepPart>(item: { readonly parts?: readonly Part[] }, agent: StepAgent): Part | undefined {
  const parts = item.parts ?? [];
  return parts.find(part => part.session_id === agent.session_id)
    ?? (agent.part_label ? parts.find(part => part.label === agent.part_label) : undefined);
}

/* Whether `agent` builds one part of a split: its go named a part, or one
   of the work item's parts names its session. */
export function buildsAPart(item: StepItem, agent: StepAgent): boolean {
  return Boolean(agent.part_label) || (item.parts ?? []).some(part => part.session_id === agent.session_id);
}

/* A work item's agents in its order: the sessions it lists, oldest first,
   then the agents that name it but that it doesn't list. */
export function workItemAgents<Agent extends StepAgent>(item: { readonly session_ids: readonly string[] },
  agentsById: ReadonlyMap<string, Agent>, naming: readonly Agent[]): Agent[] {
  const joined = new Set(item.session_ids);
  return [
    ...item.session_ids.flatMap(id => agentsById.get(id) ?? []),
    ...naming.filter(agent => !joined.has(agent.session_id)),
  ];
}

/* The newest of `agents` that runs the work item's `flow_step` and builds
   no part: with the work item's agents in its order (workItemAgents), the
   work item's current agent, which runs the step now or ran it last. A part's
   agent never stands in for its step, so a split's Build reads Build's own
   agent. Undefined with no step, or when no such agent has run it. agentStep
   and the work item page's controls both read it here. */
export function newestAgentOfStep<Agent extends StepAgent>(item: StepItem, agents: readonly Agent[]): Agent | undefined {
  const flowStep = item.flow_step;
  return flowStep ? agents.filter(agent => agent.flow_agent === flowStep && !buildsAPart(item, agent)).at(-1) : undefined;
}

/* The step `agent` is at on `item`: its part's step (agentPart), else the
   work item's own step while the agent is the work item's current agent
   (newestAgentOfStep). `agents` is the work item's agents in its order
   (workItemAgents). Null when neither names one. The agent's row on the work
   item's page, its own page, its plan's row and card, and its plan's banner
   all read it here. */
export function agentStep(item: StepItem, agents: readonly StepAgent[], agent: StepAgent): string | null {
  const part = agentPart(item, agent);
  if (part?.agent_step) return part.agent_step;
  if (!agent.flow_agent || agent.flow_agent !== item.flow_step) return null;
  return newestAgentOfStep(item, agents)?.session_id === agent.session_id ? item.agent_step ?? null : null;
}

/* Whether an agent's own plan is a fix plan: Review's or Debug's at its Fix
   plan step (`fix_plan` and `plan_fix`). A plan at any other step, or with
   no step known, is a plan. */
export function plansAFix(flowAgent: string, step: string | null | undefined): boolean {
  return (flowAgent === 'review' && step === 'fix_plan') || (flowAgent === 'debug' && step === 'plan_fix');
}

export function validPartLabel(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const length = [...value].length;
  return length > 0 && length <= PROPOSAL_PART_LABEL_MAX_CHARS;
}

/* The characters Python's str.isspace() takes as white space, which the
   sidecar's strip() and its regex `\s` match. */
// eslint-disable-next-line no-control-regex
const PYTHON_EDGE_SPACE = /^[\x09-\x0d\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028-\u2029\u202f\u205f\u3000]+|[\x09-\x0d\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028-\u2029\u202f\u205f\u3000]+$/g;
// eslint-disable-next-line no-control-regex
const REMOTE_IDENTITY_FORBIDDEN = /[\x09-\x0d\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028-\u2029\u202f\u205f\u3000\x00-\x1f\\:?#]/;

/* The fields of a Project's repository that say whether it has a remote. */
export interface RepositoryRemote {
  readonly repository?: string | null;
  readonly source_url?: string | null;
}

/* Whether a Project's repository names a remote. Mirrors has_remote_identity()
   in cowork-server's cowork/factory/work_item_repositories.py: an
   `owner/name` identity of two or more parts, none empty, `.` or `..`, with
   no white space, control character, `\`, `:`, `?` or `#`, and no
   `source_url` that is a path on a computer. A checkout with no remote runs
   in place, with no worktree (runs_as_folder() there). */
export function hasRemoteIdentity(resource: RepositoryRemote): boolean {
  const sourceUrl = resource.source_url ?? '';
  const local = sourceUrl.replace(PYTHON_EDGE_SPACE, '');
  if (sourceUrl !== '' && (local.startsWith('/') || /^[A-Za-z]:[\\/]/.test(local))) return false;
  const identity = resource.repository ?? '';
  const segments = identity.split('/');
  return segments.length >= 2 && segments.every((part) => part !== '' && part !== '.' && part !== '..')
    && !REMOTE_IDENTITY_FORBIDDEN.test(identity);
}

export interface WorktreeOpening {
  ask_id: string;
  opened_seq: number;
  work_item_id: string;
  flow_agent: WriterRole;
  part_label?: string;
  /* The user's Start takes the folder from an agent whose turn ended and left
     a task running, which the start ends. That agent then reads free. Sent
     only to a sidecar that serves QUEUED_START_MARKER. */
  take_background?: true;
}

/* Why a busy holder never turns idle on its own. Mirrors HolderReason in
   cowork.factory.branch_worktrees. holder_codex_terminal: the one holder is
   a Codex tab whose turns Cowork can't see, so it reads busy until the user
   ends it, and Start offers End agent rather than a wait. */
export const HOLDER_REASONS = ['holder_codex_terminal'] as const;
export type HolderReason = (typeof HOLDER_REASONS)[number];

/* The agent that holds a branch's folder now. */
export interface WorktreeHolder {
  /* The holding agents' names, comma-joined; never a refusal code. */
  held_by: string | null;
  holder_session_id: string | null;
  /* The holder is mid-turn, still preparing, or shared: Start waits. */
  holder_busy: boolean;
  /* Set only beside holder_busy, when Start waits on the user's End agent
     rather than on the holder. Absent from an older sidecar's answer. */
  holder_reason?: HolderReason | null;
  /* An idle holder with background tasks: Start freezes them with the agent. */
  holder_background: boolean;
  /* When the holder entered its current state, as an ISO time. */
  holder_state_since: string | null;
}

/* One repository's uncommitted files, at most UNCOMMITTED_LIMIT of them. */
export interface UncommittedFiles {
  repo: string;
  paths: string[];
  /* How many more files changed past the listed ones. */
  more: number;
}

export interface WorktreePreview extends WorktreeHolder {
  uncommitted: UncommittedFiles[];
  ports: Record<string, number>;
}

export interface WorktreeAuthority extends WorktreeHolder {
  authorized: boolean;
}

/* The codes of the sidecar's 409 Held answer. Mirrors HeldCode in
   cowork.factory.branch_worktrees. */
export const HELD_CODES = [
  'worktree_held', 'holder_changed', 'opening_changed', 'worktree_not_acquired', 'worktree_not_available',
] as const;
export type HeldCode = (typeof HELD_CODES)[number];

/* The `error` of the sidecar's 422, 404 and 409 answers on prepare and
   restore, as RefusalCode in cowork-server's cowork/factory/worktrees.py,
   WorktreeMissing in its cowork/factory/worktree_routes.py and HeldCode in its
   cowork/factory/branch_worktrees.py name them. */
export const REFUSAL_CODES = [
  ...WORKTREES_FOLDER_UNAVAILABLE,
  'base_branch_missing',
  'branch_taken',
  'checkout_failed',
  'agent_writes_code',
  'no_repository_selected',
  'no_remote_repository',
  'anton_git_source_unwritable',
  'anton_port_name_not_supported',
  'work_item_not_found',
  'session_not_found',
  ...HELD_CODES,
] as const;
export type WorktreeRefusalCode = (typeof REFUSAL_CODES)[number];

/* When the sidecar gave no answer desktop main can use:
   - sidecar_unreachable: the sidecar refused the connection or broke it, or,
     for a release, no sidecar runs.
   - timed_out: the call's deadline passed. The sidecar may still finish.
   - invalid_request: the sidecar's request validation refused the body.
   - unexpected_answer: any other answer. */
export const WORKTREE_CALL_FAILURES = ['sidecar_unreachable', 'timed_out', 'invalid_request', 'unexpected_answer'] as const;
export type WorktreeCallFailure = (typeof WORKTREE_CALL_FAILURES)[number];

/* The sidecar's 409 answer. Only `worktree_held` names the holding agent. */
export interface WorktreeHeld {
  error: HeldCode;
  held_by: string | null;
  holder_session_id: string | null;
}

/* What desktop main makes of a worktree call. `unreachable` may pass: no
   sidecar, no answer, a server error or an answer it can't read. `refused`
   holds until something changes: the sidecar's 404, 409 or 422, or a request
   the window sent malformed (status 400). `detail` is the holding agent for
   `worktree_held`, else the Git output of a 422, else null. */
export type WorktreeCallRefused = { readonly kind: 'refused'; readonly status: number; readonly error: string; readonly detail: string | null };
export type WorktreeCall<T> =
  | { readonly kind: 'ok'; readonly value: T }
  | { readonly kind: 'unreachable' }
  | WorktreeCallRefused;

export const WORKTREE_UNREACHABLE = { kind: 'unreachable' } as const;
export const WORKTREE_INVALID_REQUEST: WorktreeCallRefused = { kind: 'refused', status: 400, error: 'invalid_request', detail: null };

/* Reacquire's refusal of a Codex · MindsHub agent whose records were
   deleted: a 409 whose ERROR_CODE_HEADER is ENGINE_RECORDS_DELETED and whose
   body holds only `detail`, as Code answers that agent's turns. The agent
   that holds the folders keeps them. */
export type WorktreeRecordsDeleted = WorktreeCallRefused & { readonly status: 409; readonly error: typeof ENGINE_RECORDS_DELETED };
export const WORKTREE_RECORDS_DELETED: WorktreeRecordsDeleted = { kind: 'refused', status: 409, error: ENGINE_RECORDS_DELETED, detail: null };

/* Who the next agent expects to take the branch's folder from, sent with
   Start. Desktop main reads the holder again before it freezes anyone. */
export interface WorktreeTarget {
  readonly workItemId: string;
  readonly flowAgent: WriterRole;
  readonly expectedHolder: string | null;
  readonly partLabel?: string;
  /* WorktreeOpening's take_background, which the prepare sends too. */
  readonly takeBackground?: true;
}

/* The writer's folder a Start names to desktop main: the folder's holder as
   the preview read it, or the part the opening follows. None when the folder
   is new and the opening follows no part. */
export function startWorktreeTarget(opening: WorktreeOpening, preview: WorktreePreview): WorktreeTarget | undefined {
  return preview.holder_session_id || opening.part_label
    ? { workItemId: opening.work_item_id, flowAgent: opening.flow_agent, expectedHolder: preview.holder_session_id,
      ...(opening.part_label && { partLabel: opening.part_label }), ...(opening.take_background && { takeBackground: true }) }
    : undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nullableText(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

/* A port refusal can come from the go's HTTP header or the prepare route's
   JSON body. Show the configured name only when it is a single identifier. */
export function refusedPortName(value: unknown): string | null {
  return typeof value === 'string' && /^\p{L}[\p{L}\p{N}_]{0,127}$/u.test(value) ? value : null;
}

export function validPorts(value: unknown): value is Record<string, number> {
  return record(value) && Object.entries(value).every(([key, port]) => /^\p{L}[\p{L}\p{N}_]*$/u.test(key)
    && Number.isInteger(port) && (port as number) >= WORKTREE_PORT_FIRST && (port as number) <= WORKTREE_PORT_LAST);
}

function validHolder(value: unknown): value is WorktreeHolder {
  return record(value) && nullableText(value.held_by) && nullableText(value.holder_session_id)
    && typeof value.holder_busy === 'boolean' && typeof value.holder_background === 'boolean'
    && (value.holder_reason === undefined || value.holder_reason === null || (HOLDER_REASONS as readonly unknown[]).includes(value.holder_reason))
    && (value.holder_state_since === null || (typeof value.holder_state_since === 'string' && !Number.isNaN(Date.parse(value.holder_state_since))));
}

function validUncommitted(value: unknown): value is UncommittedFiles {
  return record(value) && typeof value.repo === 'string' && Array.isArray(value.paths)
    && value.paths.length <= UNCOMMITTED_LIMIT && value.paths.every(path => typeof path === 'string')
    && Number.isSafeInteger(value.more) && (value.more as number) >= 0;
}

export function validPreview(value: unknown): value is WorktreePreview {
  return record(value) && validHolder(value) && validPorts(value.ports)
    && Array.isArray(value.uncommitted) && value.uncommitted.every(validUncommitted);
}

export function validAuthority(value: unknown): value is WorktreeAuthority {
  return record(value) && validHolder(value) && typeof value.authorized === 'boolean';
}

export function parseHeld(value: unknown): WorktreeHeld | null {
  if (!record(value) || !(HELD_CODES as readonly unknown[]).includes(value.error)
    || !nullableText(value.held_by) || !nullableText(value.holder_session_id)) return null;
  return { error: value.error as HeldCode, held_by: value.held_by, holder_session_id: value.holder_session_id };
}
