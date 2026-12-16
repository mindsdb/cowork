// Hand-written types for api.js, same pattern as App.d.ts. Every export of
// api.js is declared here, in the order api.js defines it, so the two files
// read side by side. A function that hands back the server's JSON as it came
// resolves to `Untyped`; a return type is spelled out only where api.js builds
// the value or documents its shape.

/**
 * A value nobody has given a shape yet: the server's parsed JSON, or an app
 * object built from it. This is the type `Response.json()` resolves to, so
 * reading a field off it is unchecked.
 */
export type Untyped = Awaited<ReturnType<Response['json']>>;

export const BASE: string;

/**
 * fetch() wrapper that attaches the Keycloak Bearer token in web mode (Electron
 * injects the loopback token in main). Use for any direct call to the server.
 */
export function authFetch(url: string, options?: RequestInit): Promise<Response>;
export const UI_LOCALE_HEADER: 'X-Cowork-UI-Locale';
export function withUiLocale<T extends RequestInit>(options?: T): T;

/** The bound a plain JSON request opts into on a "server may be dead" path. */
export const SHORT_REQUEST_TIMEOUT_MS: number;

/** A request's optional deadline; when it passes, the request aborts. */
export interface RequestTimeout {
  timeoutMs?: number;
}

// ─── Health ──────────────────────────────────────────────────────────────────

/** Never rejects: a failed or timed-out read answers `{ status: 'offline', anton_available: false }`. */
export function fetchHealth(options?: RequestTimeout): Promise<Untyped>;

// ─── Conversations (Tasks) ───────────────────────────────────────────────────

/**
 * A conversation as the app's task: the server's list item merged with
 * cowork-side UI state. The app adds its own fields to a task as it runs,
 * hence the index signature.
 */
export interface ConversationTask {
  id: string;
  title: string;
  subtitle: string;
  status: string;
  messages: Untyped[];
  /** 'loading' until a real transcript fetch resolves. */
  messagesStatus: string;
  projectName: string | null;
  projectId: string | null;
  projectPath: string | null;
  harness: string | null;
  model: string | null;
  reasoningEffort: string | null;
  attachments: Untyped[];
  /** Undefined when the server sent no mutes, so local ones are kept. */
  disabledConnections: { engine: string; name: string }[] | undefined;
  browserOff: boolean;
  pinned: boolean;
  scheduledId: string | null;
  updatedAt: string | null;
  createdAt: string | null;
  [key: string]: Untyped;
}

/** Where a page of a transcript stops, and the cursor for the next older one. */
export interface MessagePageInfo {
  hasMoreMessages: boolean;
  messagesCursor: string | null;
}

/** Never rejects: a failed read is an empty list. */
export function fetchConversationList(): Promise<Untyped[]>;
export function createConversation(input?: {
  project?: string | null;
  projectId?: string | null;
  topic?: string | null;
  harness?: string | null;
  model?: string | null;
}): Promise<Untyped>;

/** How many recent conversations get their transcript warmed in the background. */
export const EAGER: number;

/**
 * Resolves with the task list, or `{ error: true, status }` when the list
 * request failed. `onItems` gets each warmed transcript as it lands; without
 * it nothing is warmed.
 */
export function fetchSessions(options?: {
  onItems?: (conversationId: string, messages: Untyped[], page: MessagePageInfo) => void;
}): Promise<ConversationTask[] | { error: true; status: number }>;
/** Null on any failure. */
export function fetchSession(id: string, options?: RequestTimeout): Promise<(ConversationTask & MessagePageInfo) | null>;
/** The next older page; null without a cursor or on failure. */
export function fetchOlderMessages(
  id: string,
  cursor: string | null | undefined,
  options?: RequestTimeout,
): Promise<({ messages: Untyped[] } & MessagePageInfo) | null>;
export function fetchConversationStatus(
  id: string,
  options?: RequestTimeout,
): Promise<'ok' | 'not_found' | 'forbidden' | 'unavailable'>;
/** Like fetchSession, but tells a gone conversation from a failed read. `code` is the HTTP status, 0 for none. */
export function fetchSessionResult(
  id: string,
  options?: RequestTimeout,
): Promise<
  | { status: 'ok'; task: ConversationTask & MessagePageInfo }
  | { status: 'not_found' }
  | { status: 'unavailable'; code: number }
>;
export function allocateConversationId(): string;

/** The model and effort a request may carry; null for either means "send none". */
export function sendablePicks(
  model: string | null | undefined,
  reasoningEffort: string | null | undefined,
): { sendsPicks: boolean; model: string | null; reasoningEffort: string | null };

/**
 * What a stream's onError gets beside its message. A response.failed frame
 * arrives whole, so any other field the server sends rides along too.
 */
export interface StreamFailure {
  /** A wire code such as server_busy, or api.js's own stalled, interrupted, stream_error or reconnect_error. */
  code?: string;
  /** `response.failed` when the server ended the turn. */
  type?: string;
  at_ms?: number;
  user_message_id?: string;
  /** The status of a question refused before the stream. */
  http_status?: number;
  retry_after?: number | null;
  retry_at?: string | null;
  reset_at?: string;
  balance_use?: string;
  budget_scope?: string;
  budget_period?: string;
  budget_model?: string;
  request_id?: string;
  reconnectable?: boolean;
  provider_label?: string;
  model?: string;
  [key: string]: Untyped;
}

export interface StreamProgress {
  type: 'progress';
  phase: string;
  message: string;
  /** Absent from a data-vault submission's progress. */
  etaSeconds?: number | null;
  thoughtRole: string;
}

export interface StreamToolResult {
  type: 'tool_result';
  name: string;
  action: string;
  content: string;
}

/** The callbacks every turn stream speaks. `conversationId` is null until the server names one. */
export interface StreamCallbacks {
  onChunk?: (delta: string, conversationId: string | null) => void;
  onProgress?: (progress: StreamProgress, conversationId: string | null) => void;
  onToolResult?: (result: StreamToolResult, conversationId: string | null) => void;
  onDone?: (conversationId: string | null) => void;
  onError?: (message: string, failure: StreamFailure) => void;
  /** Every producer frame, raw, before the callbacks above. */
  onEvent?: (event: Untyped) => void;
}

export interface StreamTurnOptions extends StreamCallbacks {
  conversationId?: string | null;
  projectName?: string | null;
  projectId?: string | null;
  model?: string | null;
  harness?: string | null;
  reasoningEffort?: string | null;
  resetPicks?: string[];
  attachmentIds?: string[];
  disabledConnections?: { engine: string; name: string }[];
  browserOff?: boolean;
  output?: unknown;
  docContext?: unknown;
  idleTimeoutMs?: number;
}

/**
 * A turn stream's handle: abort() ends this reader, `injectEvent` puts an
 * event through the stream's own onEvent, and `responseId` is the running
 * turn's id once `response.created` arrived.
 */
export type TurnStreamController = AbortController & {
  injectEvent: (event: Untyped) => void;
  responseId: string | null;
};

export function streamNewSession(text: string, opts?: StreamTurnOptions): TurnStreamController;

/** `strict` rethrows a failed or timed-out check instead of answering "not running". */
export function fetchInFlightStatus(
  conversationId: string | null | undefined,
  options?: { strict?: boolean; timeoutMs?: number },
): Promise<{ in_flight: boolean; has_buffer: boolean; latest_seq: number; [key: string]: Untyped }>;
/** Null when the poll itself failed, as distinct from `[]` for nothing running. */
export function fetchInFlightList(): Promise<Untyped[] | null>;
export function tailInFlight(
  conversationId: string,
  options?: StreamCallbacks & { fromSeq?: number; model?: string; idleTimeoutMs?: number },
): TurnStreamController;
/** A `tmp-` session id is not sent, so the server starts a new conversation. */
export function streamMessage(
  sessionId: string | null | undefined,
  text: string,
  opts?: StreamTurnOptions,
): TurnStreamController;

// ─── Projects ────────────────────────────────────────────────────────────────

/** A project by name, or its record: the id is used when present, else the name is looked up. */
export type ProjectRef = string | { id?: string | null; name?: string | null; [key: string]: Untyped };

/** Never rejects: a failed read is an empty list. */
export function fetchProjects(): Promise<Untyped[]>;
/** `path` points the project at a folder the user already has. Desktop only. */
export function createProject(name: string, path?: string | null): Promise<Untyped>;
export function renameProject(projectOrName: ProjectRef, newName: string): Promise<Untyped>;
/** Null without a path or on failure. */
export function revealProjectInFinder(projectPath: string | null | undefined): Promise<Untyped>;
/** Never rejects; null without a name. */
export function cancelScratchpad(name: string | null | undefined): Promise<Untyped>;
/**
 * Never rejects. 'ok': the server took the cancel, and the rest of its answer
 * rides along. 'gone': nothing to stop. 'error': the cancel did not land.
 */
export function cancelResponse(
  conversationId: string | null | undefined,
  options?: { reason?: string },
): Promise<{ status: 'ok' | 'gone' | 'error'; [key: string]: Untyped }>;
/** Never rejects: the server's answer, else a `status` of not_found, already_answered, rejected or error. */
export function submitAnswer(
  conversationId: string | null | undefined,
  questionId: string | null | undefined,
  answer?: Record<string, unknown> | null,
): Promise<Untyped>;
/** Never rejects. `body` is `{ status: 'passed' | 'failed' | 'unavailable', errors, ms }`. */
export function submitArtifactCheck(
  checkId: string | null | undefined,
  body: { status: string; [key: string]: unknown },
): Promise<Untyped>;
/**
 * Never rejects. Answers `{ status: 'added', addon_id, decided_by }`, or a
 * status the caller queues on: queued, not_found, unsupported, timeout or error.
 */
export function sendAddon(
  conversationId: string | null | undefined,
  text: string,
  options?: { force?: boolean; responseId?: string | null; localKey?: string | null; timeoutMs?: number },
): Promise<{ status: string; [key: string]: Untyped }>;
/** Never rejects. `withdrawn` means the agent never saw it; `already_read` means it is too late. */
export function withdrawAddon(
  conversationId: string | null | undefined,
  addonId: string | null | undefined,
): Promise<{ status: string; [key: string]: Untyped }>;
/** A 404 answers `{ status: 'gone' }`. */
export function unpublishArtifact(path: string): Promise<Untyped>;

/** An artifact card, or on desktop its bare path. */
export type ArtifactRef =
  | string
  | {
      projectId?: string | null;
      slug?: string | null;
      folder?: string | null;
      path?: string | null;
      [key: string]: Untyped;
    };

export function deleteArtifact(artifact: ArtifactRef): Promise<{ status: 'deleted' }>;
/** `othersWork`: 'return' (the server's default) gives other people's work back to them; 'delete' deletes it. */
export function deleteProject(
  projectOrName: ProjectRef,
  options?: { othersWork?: 'return' | 'delete' | null },
): Promise<Untyped>;

// ── Project sharing ──

/** `{ access, capabilities: { canShare } }`. */
export function fetchProjectSharing(projectId: string): Promise<Untyped>;
export function setProjectSharing(
  projectId: string,
  body: import('./lib/sharingContract').ProjectAccessPayload,
): Promise<Untyped>;
export function dismissProjectSharingNotice(projectId: string): Promise<Untyped>;
/** Answers `{ action, moved_to_project_id? }`. */
export function removeProjectArtifact(
  projectId: string,
  artifactRef: string,
  action: 'delete' | 'return',
): Promise<Untyped>;
/** `{ returned: [{ user_id, conversations, artifacts }] }`. */
export function fetchProjectDeleteImpact(projectId: string): Promise<Untyped>;

// ── Project files ──

export const ANTON_PROJECT_INSTRUCTIONS_PATH: '.anton/anton.md';
export function isProjectInstructionsPath(relPath: string | null | undefined): boolean;
export function isUnderContextDir(relPath: string | null | undefined): boolean;
export function isUnderAntonDir(relPath: string | null | undefined): boolean;
/** `{ file }`; `file` is null without a project name. */
export function fetchProjectInstructions(projectName: string | null | undefined): Promise<Untyped>;
/** `{ files }`. `forceFresh` skips a request already in flight, for a read after a write. */
export function listProjectFiles(
  projectName: string | null | undefined,
  options?: { forceFresh?: boolean },
): Promise<Untyped>;
export function readProjectFile(projectName: string, path: string): Promise<Untyped>;
export function listSharedProjectFiles(projectId: string): Promise<Untyped>;
export function readSharedProjectFile(projectId: string, path: string): Promise<Untyped>;
export function downloadSharedProjectFile(projectId: string, path: string): Promise<Blob>;
/** The server's answer plus `url`, the absolute iframe src ('' when it sent no `relUrl`). */
export function mountProjectFilePreview(
  projectName: string,
  path: string,
): Promise<{ url: string; [key: string]: Untyped }>;
export function projectFileDownloadUrl(projectName: string, path: string): string;
export function writeProjectFile(projectName: string, path: string, content?: string | null): Promise<Untyped>;
/** A file of a type the server refuses is left out and comes back as a refused result. */
export function uploadProjectFiles(projectName: string, files: Iterable<File> | ArrayLike<File>): Promise<Untyped>;
/** A 404 answers `{ status: 'gone', path }`. */
export function deleteProjectFile(projectName: string, path: string): Promise<Untyped>;
/** The active project's name, or null. */
export function fetchActiveProject(): Promise<string | null>;
export function setActiveProject(projectOrName: ProjectRef): Promise<Untyped>;

// ─── Artifacts ───────────────────────────────────────────────────────────────

/** One project's artifacts by id (org mode) or folder (desktop); neither lists every project's. */
export interface ArtifactListScope {
  projectId?: string | null;
  projectPath?: string | null;
}

/** Never rejects: a failed read is an empty list. */
export function fetchArtifacts(scope?: ArtifactListScope): Promise<Untyped>;
/** Rejects on a failed read, so an empty list is the server's own answer. */
export function fetchArtifactsStrict(scope?: ArtifactListScope): Promise<Untyped[]>;
export function fetchSharedArtifactPreview(target: Record<string, unknown>, signal?: AbortSignal): Promise<Untyped>;
export function previewArtifact(path: string): Promise<Untyped>;
/** Null on any failure, without a path, and in org mode. */
export function fetchArtifactStatus(path: string | null | undefined): Promise<Untyped>;

export interface ArtifactPreviewMount {
  /** 'static' (the iframe loads `url`), 'proxy' (a backend artifact), or '' when the server said neither. */
  kind: string;
  token: Untyped;
  entry: Untyped;
  artifactDir: string;
  /** Backend port for a proxy preview. */
  port: number | null;
  /** Absolute iframe src for a static preview, '' for a proxy one. */
  url: string;
  proxyUrl: string;
  serveUrl: string;
  publishedUrl: string;
  /** When false, `launchError` says why. */
  backendRunning: boolean;
  launchError: string;
}

export function mountArtifactPreview(path: string): Promise<ArtifactPreviewMount>;
export function openArtifact(path: string): Promise<Untyped>;
/** Absolute URL of the artifact's primary file, '' when it has none yet. */
export function artifactServeUrl(artifact: { serveUrl?: string | null; [key: string]: Untyped } | null | undefined): string;
/** Off the desktop's local server this opens the serve URL and answers `{ ok, reason? }`. */
export function openArtifactFile(
  artifact:
    | { serveUrl?: string | null; publishedUrl?: string | null; path?: string | null; [key: string]: Untyped }
    | null
    | undefined,
): Promise<Untyped>;
export function revealArtifact(path: string): Promise<Untyped>;

// ─── Settings ────────────────────────────────────────────────────────────────

/** Per-provider recommended (planning, coding) model id pair. */
export interface RecommendedModels {
  /** Per-provider model-id lists for the picker (server-owned). */
  recommendedModels?: Record<string, string[]>;
  /**
   * Where the 'minds-cloud' list came from. `live`: a MindsHub listing listed
   * chat models. `stored`: the listing failed and cowork-server served the ids
   * its last good listing stored, with no labels, effort levels or grouping.
   * Absent in every other case and from older servers, which reads as live.
   */
  mindsCatalog?: 'live' | 'stored';
  recommendedPair?: Record<string, [string, string] | string[]>;
  /** Per-model effort capability: id → { efforts, default }. */
  modelEfforts?: Record<string, { efforts: string[]; default: string }>;
  /** Per-model availability; a model mapped to false renders locked. */
  modelEnabled?: Record<string, boolean>;
  /**
   * Why a model mapped to false above is unavailable, from the MindsHub listing
   * only (never a custom endpoint). cowork-server relays any non-empty
   * `disabled_reason` string, so this is the raw relay: mergeRecommendedModels
   * narrows it with `knownModelDisabledReasons` before anything reads it.
   * `model_restricted` renders "Restricted" and `budget_exceeded` "Budget
   * reached", both with no credits action; any other
   * known reason, an unknown one, or no entry renders "Needs credits".
   */
  modelDisabledReasons?: Record<string, string>;
  /**
   * The cheapest plan (`free` | `plus` | `pro`) whose allowance covers each
   * MindsHub model, from the listing's `covered_by_tier` (ENG-4186). Absent
   * from older servers and while the plans gate is off.
   */
  modelCoveredByTier?: Record<string, string>;
  /** MindsHub's display label per model id. Absent ⇒ derive from the id. */
  modelLabels?: Record<string, string>;
  /** Refresh scopes the server honors ('all', 'minds'); absent on servers that predate them. */
  refreshScopes?: string[];
  /** MindsHub's authoritative maker per model id, deciding the picker section. */
  modelProviders?: Record<string, string>;
  /**
   * The moving alias each model belongs to. `modelFamilies[id] === id` means the
   * version behind that alias moves (tagged "latest"); anything else names the
   * moving alias this entry is a frozen version of.
   */
  modelFamilies?: Record<string, string>;
  /**
   * MindsHub's image models (`kind: "image"` rows), in catalog order (ENG-4024).
   * Never in a `recommendedModels` bucket; mergeRecommendedModels strips any
   * that a bucket lists anyway.
   */
  imageModels?: string[];
  /** The catalog's `default_for: ["image"]` model, when it declares one. */
  imageModelDefault?: string;
  [key: string]: unknown;
}

/**
 * Fetch the backend's recommended-models map (MindsHub's live `/v1/models`
 * for minds-cloud). Returns null if the request fails.
 */
export function fetchRecommendedModels(opts?: { refresh?: boolean; scope?: 'all' | 'minds' }): Promise<RecommendedModels | null>;

// ── MindsHub workspaces ──

/**
 * The workspace selector's state. Answers the disabled shape when the surface
 * is off or the server has no such route, and rejects on a transient failure.
 */
export function fetchHubWorkspaces(): Promise<{
  enabled: boolean;
  reachable: boolean;
  workspaces: Untyped[];
  activeWorkspaceId: string | null;
  [key: string]: Untyped;
}>;
/** Rejects on failure; `err.status` tells 403, 409 and 503 apart. */
export function setActiveHubWorkspace(workspaceId: string): Promise<Untyped>;
/** Never rejects: `{ reachable: false }` when there is nothing to show. `refresh` skips the sidecar's cache. */
export function fetchHubUsage(options?: { refresh?: boolean }): Promise<Untyped>;
/** The raw org-branding read. Rejects on failure. */
export function fetchOrgBranding(): Promise<Untyped>;
/** `{ reachable, orgs: [{ id, iconUrl }] }`, or null when it can't be read. */
export function fetchHubOrgIcons(): Promise<Untyped>;
/** Takes the snake_case body and resolves to the same body as fetchOrgBranding. */
export function updateOrgAppearance(payload: Record<string, unknown>): Promise<Untyped>;
/** The open deletion request, `{ requestedAt, deleteBy }`, or null on a 404. Any other failure rejects. */
export function getDeletionRequest(): Promise<Untyped>;
/** Resolves to the same shape as getDeletionRequest. */
export function requestAccountDeletion(): Promise<Untyped>;

/** `asks` false when the person turned approvals off; `offAtMs` null when the server doesn't say when. */
export interface BrowserApprovalSetting {
  asks: boolean;
  offAtMs: number | null;
}

/** The Approve browser steps setting as the server holds it now; null when it can't be read. */
export function readBrowserApproveSteps(): Promise<BrowserApprovalSetting | null>;
/** The settings as the app reads them (lib/settingsTransform). Never rejects: offline answers mock defaults with `configReady: false`. */
export function fetchSettings(): Promise<Untyped>;
/**
 * Writes the keys of `patch` that changed; a null value clears the stored
 * row. `settings` is the read-back, null when that read failed. A failed
 * write rejects with `failed`, the keys it could not save.
 */
export function updateSettings(patch: Record<string, unknown>): Promise<{
  status: 'ok';
  updated: string[];
  committedPatch: Record<string, Untyped>;
  settings: Untyped;
}>;
export function validateSettings(): Promise<Untyped>;

/**
 * `providerStatusReasons` is absent from a sidecar too old to classify the
 * probe. `error` is set when the test itself failed.
 */
export interface ProviderTestResult {
  providerStatus: Record<string, string>;
  providerStatusDetails: Record<string, string>;
  providerStatusReasons?: Record<string, import('./lib/providerStatus').ProbeDenialReason>;
  error?: string;
}

/** Never rejects. Anything but an array tests the stored providers. */
export function testProviders(providers?: unknown[] | null): Promise<ProviderTestResult>;
/** Tests the endpoint and key given, or the stored ones where left out (a key of '***' is the stored one). */
export function testDecisionModel(target?: {
  url?: string | null;
  apiKey?: string | null;
  model?: string | null;
}): Promise<{ ok: boolean; error: string | null; ms?: number }>;
/** '' on the web and on any failure. */
export function revealSettingKey(name: string): Promise<string>;
/** '' on the web and on most failures; rejects with a 409 refusal when signed in with no key yet. */
export function revealInferenceKey(): Promise<string>;

export { labelCategory, countNonEmptyMemory, findMemoryEntry } from './lib/memoryTransform';

// ─── Anton Utilities ─────────────────────────────────────────────────────────

/** `{ sections }`, grouped by scope and project. `projectRef` is a project's record, id, name or path. */
export function fetchMemory(
  projectRef?: string | { id?: string | null; [key: string]: Untyped } | null,
  options?: { forceFresh?: boolean },
): Promise<ReturnType<typeof import('./lib/memoryTransform').groupMemoryItems>>;

/** One memory slot: `projectId` is required for the project scope. */
export interface MemorySlotRef {
  scope?: string | null;
  category: string;
  projectId?: string | null;
  project_id?: string | null;
  [key: string]: unknown;
}

export function saveMemory(payload: MemorySlotRef & { content?: string | null }): Promise<Untyped>;
export function deleteMemory(payload: MemorySlotRef): Promise<Untyped>;
/** `canReset` false on a server without the route; any other failure rejects. */
export function fetchMemoryCapabilities(): Promise<{ canReset: boolean }>;
export function resetMemory(): Promise<Untyped>;

export function fetchSkills(): Promise<Untyped>;
/** `isEdit` replaces the skill named `payload.label`; otherwise it is created. */
export function saveSkill(payload: { label: string; [key: string]: unknown }, isEdit?: boolean): Promise<Untyped>;
/** `shared` goes out only as a boolean; left out, the server's default (Only me) applies. */
export function uploadSkillFile(file: File, options?: { shared?: boolean }): Promise<Untyped>;
export function setSkillEnabledForMe(slug: string, enabled: boolean): Promise<Untyped>;
export function setSkillSharing(label: string, shared: boolean): Promise<Untyped>;

/** A team of the caller's MindsHub org, as the sharing pickers show it. */
export interface MindsHubTeam { id: string; display_name: string; is_default: boolean }
/** A person of the caller's MindsHub org: the id sharing stores, and what labels a row. */
export interface MindsHubPerson { id: string; name: string | null; email: string | null }
/** A MindsHub read's outcome: `reachable` false when it got no answer, and
 *  `failure` saying why (null when it answered). */
export interface MindsHubRead {
  reachable: boolean;
  failure: import('./lib/sharingContract').MindsHubFailure | null;
}
/** One `GET /hub/people/` lookup by ids or emails. `unanswered` could not be
 *  asked yet; `invalid` are values cowork-server refused as malformed (an id
 *  that isn't a UUID, an address MindsHub wouldn't take). */
export interface MindsHubPeopleLookup extends MindsHubRead {
  people: MindsHubPerson[];
  unanswered: string[];
  invalid: string[];
}
export function fetchSkillSharingCapabilities(): Promise<import('./lib/sharingContract').SharingCapabilities>;
export function setSkillAccess(
  slug: string,
  access: import('./lib/sharingContract').SkillAccessPayload | import('./lib/sharingContract').SkillAlwaysOnPayload,
): Promise<Record<string, unknown>>;
export function fetchMindsHubTeams(): Promise<MindsHubRead & { teams: MindsHubTeam[] }>;
export function fetchMindsHubDirectory(): Promise<MindsHubRead & { people: MindsHubPerson[]; truncated: boolean }>;
export function fetchMindsHubPeopleByIds(ids: string[]): Promise<MindsHubPeopleLookup>;
export function fetchMindsHubPeopleByEmails(emails: string[]): Promise<MindsHubPeopleLookup>;

export function deleteSkill(label: string): Promise<Untyped>;
/** Idempotent: a missing draft is a no-op. */
export function deleteSkillDraft(projectName: string, slug: string): Promise<Untyped>;

export function fetchTeamsBotConnection(): Promise<Untyped>;
export function connectTeamsBot(): Promise<Untyped>;
export function disconnectTeamsBot(): Promise<Untyped>;

export interface ConnectorConnection {
  engine: string;
  name: string;
  display_name?: string | null;
  user_label?: string | null;
  label?: string | null;
  status?: string | null;
  updated_at?: string | null;
  updatedAt?: string | null;
  /**
   * True for a connection the caller can't change: one the operator provides,
   * or one someone else shares with the caller. The page shows it read-only,
   * with no Reconnect or Remove. With `shared` false, only the operator can
   * change it. Absent means false.
   */
  managed?: boolean;
  /**
   * True for a connection in the shared-connection registry, and also for
   * another person's connection in a deployment-wide vault (connections left
   * off COWORK_PERSONAL_RESOURCES). With `managed` true it is shared with the
   * caller, who can't change it. With `managed` false it is the caller's own
   * shared connection: the page shows a Shared badge and keeps every action.
   * Absent means false.
   */
  shared?: boolean;
}

export interface SavedConnectorConnection {
  method?: string | null;
  fields?: Record<string, unknown>;
  /** Same meaning as ConnectorConnection.managed. */
  managed?: boolean;
  /** Same meaning as ConnectorConnection.shared. */
  shared?: boolean;
}

export function fetchDatasources(): Promise<{ connections: ConnectorConnection[] }>;
/** Deprecated stub: saves nothing and ignores its arguments. */
export function saveDatasource(): Promise<{ ok: true }>;
/** Deprecated stub: validates nothing and ignores its arguments. */
export function validateDatasource(): Promise<{ valid: true }>;
export function deleteDatasource(engine: string, name: string): Promise<unknown>;
/** Merges `files` into the connection's picked files and resolves to the merged list. */
export function savePickedFiles(engine: string, name: string, files: unknown[]): Promise<Untyped[]>;
/** Untags one picked file from `project` only. */
export function deletePickedFile(engine: string, name: string, fileId: string, project: string): Promise<Untyped>;
/** Pages and databases matching `query` in one Notion connection's workspace. */
export function searchNotionPages(name: string, query: string, options?: { signal?: AbortSignal }): Promise<Untyped[]>;
/** A picked page's title and text. */
export function fetchNotionPage(name: string, page: string, options?: { signal?: AbortSignal }): Promise<Untyped>;
export function fetchSavedConnection(engine: string, name: string): Promise<SavedConnectorConnection>;
/** Changes a connection's tool-access mode without a reconnect. */
export function patchConnectionAccessMode(engine: string, name: string, accessMode: string): Promise<Untyped>;

/** The data vault's "keep the stored secret" sentinel. Not CONNECTIONS_VAULT_KEEP. */
export const ANTON_VAULT_KEEP: string;
export const CONNECTIONS_VAULT_KEEP: string;

// ─── SharePoint ──────────────────────────────────────────────────────────────

export const SHAREPOINT_UNAVAILABLE_MESSAGE: string;

export interface SharePointKey {
  userLabel?: string;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  siteUrls: string;
}
export interface SharePointSaved { ok: boolean; name: string; user_label: string | null }
export interface SharePointLibrary { id: string; name: string }
export interface SharePointItem {
  id: string;
  name: string;
  size: number;
  kind: 'file' | 'folder' | 'other';
  modified: string | null;
}
export interface SharePointImportResult {
  imported: { path: string; size: number }[];
  skipped: { path: string; reason: string }[];
}
export function createSharePointConnection(key: SharePointKey & { name: string }): Promise<SharePointSaved>;
export function editSharePointConnection(name: string, key: SharePointKey): Promise<SharePointSaved>;
export function listSharePointLibraries(name: string, site: string): Promise<{ libraries: SharePointLibrary[] }>;
export function listSharePointChildren(
  name: string,
  page: { site: string; driveId: string; itemId?: string; cursor?: string | null },
): Promise<{ items: SharePointItem[]; cursor: string | null }>;
export function importSharePointFiles(
  projectName: string,
  pick: { connection: string; site: string; driveId: string; folder?: string; itemIds: string[] },
): Promise<SharePointImportResult>;

// ─── Connector registry ──────────────────────────────────────────────────────

// ── Cloud datasource connections (org mode only; each rejects outside it) ──

export function listDatasourceConnections(): Promise<Untyped>;
export function createDatasourceConnection(payload: Record<string, unknown>): Promise<Untyped>;
export function getDatasourceConnection(connectionId: string): Promise<Untyped>;
/** `expectedRevision` is the revision the form was opened against; a moved one is refused with code `stale_version`. */
export function editDatasourceConnection(
  connectionId: string,
  payload: Record<string, unknown>,
  expectedRevision: unknown,
): Promise<Untyped>;
export function deleteDatasourceConnection(connectionId: string): Promise<Untyped>;
export function retryDatasourceValidation(connectionId: string): Promise<Untyped>;

// ── Custom API connections ──

export interface CustomConnectPayload {
  name: string;
  address: string;
  values: Record<string, string>;
}
export interface CustomConnection {
  id: number;
  connector_id: string;
  name: string;
  secure_keys: string[];
  status: string;
  credential_version: number;
  created_at?: string | null;
  updated_at?: string | null;
  template_missing: boolean;
}
export function connectCustomConnector(connectorId: string, payload: CustomConnectPayload): Promise<CustomConnection>;
export function listCustomConnections(): Promise<CustomConnection[]>;
export function deleteCustomConnection(connectionId: number): Promise<unknown>;

export interface ConnectorFieldSpec {
  name: string;
  label: string;
  type: string;
  required?: boolean;
  secret?: boolean;
  [key: string]: unknown;
}

export interface ConnectorMethodSpec {
  id: string;
  label: string;
  fields?: ConnectorFieldSpec[];
  [key: string]: unknown;
}

export interface ConnectorSpec {
  id: string;
  logo_url?: string | null;
  form: {
    form_id: string;
    logo_url?: string | null;
    methods?: ConnectorMethodSpec[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface SavedConnectorResult {
  ok: boolean;
  name: string;
  label: string;
  user_label?: string | null;
}

/**
 * Never rejects: a failed read is an empty list. `includeUnavailable` also
 * lists connectors the hosted build can't run, flagged `cloud_available: false`.
 */
export function fetchConnectors(options?: { includeUnavailable?: boolean }): Promise<Untyped[]>;
export function fetchConnector(id: string): Promise<ConnectorSpec>;
/** Never rejects. A server without the route reads as yes; any other failure as no. */
export function fetchCanBuildCustomConnector(): Promise<boolean>;
export interface ConnectorDraftField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  help?: string;
}
export interface ConnectorDraft {
  connector_id: string;
  label: string;
  description?: string;
  category?: string;
  help_url?: string;
  usage_notes?: string;
  fields: ConnectorDraftField[];
  auth:
    | { type: 'header'; headers: Record<string, string> }
    | { type: 'basic'; username: string; password: string }
    | { type: 'query'; params: Record<string, string> };
  check?: { path: string };
}
export function saveConnectorDraft(draft: ConnectorDraft): Promise<unknown>;
export function fetchConnectorDraftSaved(id: string): Promise<boolean | null>;
export function matchConnector(query: string, maxCandidates?: number): Promise<Untyped>;

/** What a data-vault form submission sends. */
export interface DataVaultSubmission {
  formId?: string;
  conversationId?: string | null;
  formSpec?: Record<string, Untyped> | null;
  values?: Record<string, unknown> | null;
  skipped?: string[] | null;
  /** Left out, the form spec's existing or own name is sent. */
  name?: string | null;
  method?: string | null;
}

/** The saved connection a new form submission would overwrite (`{ name, label }`), or null. */
export function fetchSubmissionReplaces(
  submission?: Pick<DataVaultSubmission, 'formId' | 'formSpec' | 'values' | 'skipped' | 'method'>,
): Promise<Untyped>;
export function saveConnector(connectorId: string, payload?: Record<string, unknown> | null): Promise<Untyped>;
export function validateAndSaveConnector(
  connectorId: string,
  payload: { method: string; name?: string; replace_existing?: boolean; values: Record<string, unknown> },
): Promise<SavedConnectorResult>;

// ── Web (redirect-based) connector OAuth ──

export function startConnectorOAuth(
  connectorId: string,
  options?: {
    method?: string | null;
    name?: string | null;
    clientId?: string | null;
    clientSecret?: string | null;
    extraFields?: Record<string, unknown> | null;
  },
): Promise<Untyped>;
/** Rejects with err.code `login_not_yours`, `wrong_organization`, `expired` or `failed`. */
export function finishConnectorOAuth(completion: string): Promise<Untyped>;
export function pollConnectorOAuth(state: string): Promise<Untyped>;

export function fetchPublishable(): Promise<Untyped>;
export function discoverPostHogProjects(key: {
  personalApiKey: string;
  host: string;
  customHost?: string | null;
}): Promise<Untyped>;

/**
 * Submits a data-vault form and streams the agent's answer through the turn
 * callbacks. Here onDone also gets the `response.completed` frame, and
 * onError gets the `response.failed` frame only when the server sent one.
 */
export function streamDataVaultSubmission(
  options?: DataVaultSubmission &
    Omit<StreamCallbacks, 'onDone' | 'onError'> & {
      idleTimeoutMs?: number;
      onDone?: (conversationId: string | null, completed: Untyped) => void;
      onError?: (message: string, failed?: Untyped) => void;
    },
): TurnStreamController;
/** Each id is single use; a 404 means the test is no longer waiting. */
export function allowConnectorTestHost(approvalId: string): Promise<Untyped>;
export function confirmConnectorTest(confirmId: string): Promise<Untyped>;
/** Names the waiting test by `approvalId` when given, else by `confirmId`. */
export function cancelConnectorTest(target?: {
  approvalId?: string | null;
  confirmId?: string | null;
  reason?: string | null;
}): Promise<Untyped>;
/** Non-streaming submit: resolves once the whole answer is read, with its raw text as `body`. */
export function submitDataVaultForm(submission: DataVaultSubmission): Promise<{ status: 'streamed'; body: string }>;

export function publishArtifact(
  path: string,
  access?: import('./lib/sharingContract').ArtifactAccessPayload | null,
  options?: { approvedDatasources?: { engine: string; name: string }[] },
): Promise<Record<string, unknown>>;
export function updateArtifact(
  path: string,
  options?: { approvedDatasources?: { engine: string; name: string }[] },
): Promise<Record<string, unknown>>;
export function fetchPendingDatasources(path: string): Promise<{ engine: string; name: string; label: string }[]>;
/** `{ reportId, currentMd5, artifactType, versions }`, newest first. Rejects on a server without the route. */
export function listArtifactVersions(path: string): Promise<Untyped>;
export function activateArtifactVersion(path: string, md5: string): Promise<Untyped>;
/** Rejects without a path. */
export function fetchPublishStats(path: string): Promise<Untyped>;
/** `settings` is the analytics switch as a boolean, or `{ tracking, require_email }` where an omitted field is left unchanged. */
export function setPublishTracking(
  path: string,
  settings: boolean | { tracking?: boolean; require_email?: boolean },
): Promise<Untyped>;
export function fetchPublishStatsViewer(path: string, viewerId: string): Promise<Untyped>;
export function deletePublishStats(path: string): Promise<Untyped>;
/** The path to publish or unpublish an artifact by: its folder, else its primary file, else ''. */
export function publishTargetPath(
  artifact:
    | {
        folder?: string | null;
        canonicalPath?: string | null;
        file_path?: string | null;
        path?: string | null;
        [key: string]: Untyped;
      }
    | null
    | undefined,
): string;

// ─── Live-app sharing ────────────────────────────────────────────────────────

export interface LiveAppPreviewLease { id: string; intent: string }
export function createLiveAppPreview(launchId: string): Promise<LiveAppPreviewLease>;
export function keepLiveAppPreview(id: string): Promise<void>;
export function revokeLiveAppPreview(id: string): Promise<void>;
export function revokeLiveAppPreviews(): Promise<void>;

export function fetchLiveAppAvailability(): Promise<import('./lib/liveAppAvailability').LiveAppAvailability>;
export function acknowledgeLiveAppAvailability(noticeId: string): Promise<Untyped>;
/** The caller's own live apps, keyed by lib/liveAppState's liveAppKey. */
export function fetchMyLiveApps(): Promise<Map<string, import('./lib/liveAppState').LiveAppState>>;
/** Shares with the one colleague `email` names, or with everyone on the stack when `everyone`. */
export function shareLiveApp(share: {
  projectId: string;
  slug: string;
  email?: string | null;
  everyone?: boolean;
}): Promise<import('./lib/liveAppSharing').LiveAppShare>;
/** Rejects on failure, so "shared with nobody" is the server's own answer. */
export function fetchLiveAppShares(app: {
  projectId: string;
  slug: string;
}): Promise<import('./lib/liveAppSharing').LiveAppShare[]>;
export function withdrawLiveAppShare(shareId: string): Promise<Untyped>;
/** Rejects on failure, so "nothing shared" is the server's own answer. */
export function fetchSharedLiveApps(): Promise<import('./lib/liveAppSharing').SharedLiveApp[]>;
/** Copies a shared app into one of the caller's projects; resolves to the new artifact card. */
export function duplicateLiveApp(copy: {
  shareId: string;
  projectId: string;
}): Promise<Record<string, Untyped> & { receivedFrom: import('./lib/liveAppSharing').ReceivedFrom }>;

// ─── Shared browser ──────────────────────────────────────────────────────────

/** Whether this deployment offers the shared browser to the caller. */
export interface BrowseStatus {
  /** The person's own switch (Settings), read as off without a decisions model. */
  enabled: boolean;
  available: boolean;
  status: 'none' | 'starting' | 'running' | 'unavailable' | 'not_entitled' | 'organization_off';
  /** What picks the browser's steps; with null the browser doesn't run. Absent from an older server. */
  decisions_model?: 'mindshub' | 'own' | null;
  /** Whether the caller may set one up: an organization admin, or anyone on a desktop. */
  can_set_decisions_model?: boolean;
  /** The organization set up its own decision model, but this deployment's browser can't ask it. */
  own_decisions_unused?: boolean;
}

/**
 * A viewer link for the web pane. The router honors it once, before
 * `ticket_expires_at`, and the viewer it opens closes at `lease_expires_at`.
 * Both are Unix seconds.
 */
export interface BrowserEmbed {
  session_id: string;
  view_url: string;
  ticket_expires_at: number;
  lease_expires_at: number;
}

/** The browser's record of an approved held step, which may then run once, until `expires_at` (Unix seconds). */
export interface BrowserApproval {
  pending_id: string;
  approved: boolean;
  expires_at: number;
}

export function fetchBrowseStatus(options?: RequestTimeout): Promise<BrowseStatus>;
/** The browser's time zone and language, each left out when unknown. */
export function browserClientHints(): { timezone?: string; locale?: string };

// ─── Voice calls (prototype) ─────────────────────────────────────────────────

/** Never rejects: a failed read reads as unavailable, with `failed: true`. */
export function fetchVoiceStatus(): Promise<{ available: boolean; failed?: boolean }>;
/** The browser's SDP offer in, the answer out (`{ session: { id }, transport: { sdp } }`). `mode` 'dictation' only listens. */
export function startVoiceSession(sdp: string, voice?: string | null, mode?: string | null): Promise<Untyped>;
/** One step of the call's operator: resolves to the model's next turn (`{ content, tool_calls }`). */
export function voiceOperate(messages: unknown[], snapshot: unknown, widgets?: unknown): Promise<Untyped>;

/** Web only. Resolves `{ session_id }`. */
export function openBrowserAt(conversationId: string, url: string): Promise<Untyped>;
/** Web only. Resolves `{ browsers }`; only the first 100 ids are asked about. */
export function fetchTaskBrowsers(conversationIds: string[]): Promise<Untyped>;
export function switchTaskTab(conversationId: string, tabId: string): Promise<Untyped>;
/** `park` (default true) keeps a note of the tab, to reopen when the task needs it. */
export function closeTaskTab(conversationId: string, tabId: string, options?: { park?: boolean }): Promise<Untyped>;
export function closeTaskBrowser(conversationId: string): Promise<Untyped>;
/** Web only: wakes the person's browser early. */
export function provisionBrowser(): Promise<Untyped>;
/** Web only: records the person's approval of a step the browser held. */
export function approveBrowserStep(sessionId: string, pendingId: string): Promise<BrowserApproval>;
/** Web only: declines a held step. Nothing is read from the answer. */
export function declineBrowserStep(sessionId: string, pendingId: string): Promise<unknown>;
/** Web only: signs the person out of every site in their browser. */
export function signOutOfBrowserSites(): Promise<{ cleared: boolean }>;
/** Web only: a fresh viewer link for one session. */
export function embedBrowser(sessionId: string): Promise<BrowserEmbed>;

// ─── Channels ────────────────────────────────────────────────────────────────

/** Never rejects: a failed read is an empty list. */
export function fetchChannelPlugins(): Promise<Untyped[]>;
/** Never rejects: a failed read answers zero counts and no channels. */
export function fetchChannelStatus(): Promise<Untyped>;
/** Never rejects: a failed read is an empty list. */
export function fetchChannelInstallations(): Promise<Untyped[]>;
/** `{ harness, options }`. Never rejects: a failed read answers '' and no options. */
export function fetchChannelAgent(): Promise<Untyped>;
export function setChannelAgent(harness: string): Promise<Untyped>;
export function fetchChannelConfig(channelType: string): Promise<Untyped>;
export function saveChannelConfig(channelType: string, values?: Record<string, unknown> | null): Promise<Untyped>;
export function deleteChannelConfig(channelType: string): Promise<Untyped>;
export function reloadChannel(channelType: string): Promise<Untyped>;
export function setupChannel(channelType: string): Promise<Untyped>;
export function teardownChannel(channelType: string): Promise<Untyped>;
export function testChannelConnection(channelType: string): Promise<Untyped>;
/** Never rejects: a failed read is an empty list. Without a channel type, every channel's bindings. */
export function fetchChannelBindings(channelType?: string | null): Promise<Untyped[]>;
export function createChannelBinding(payload?: Record<string, unknown> | null): Promise<Untyped>;
export function updateChannelBinding(bindingId: string, patch?: Record<string, unknown> | null): Promise<Untyped>;
export function deleteChannelBinding(bindingId: string): Promise<Untyped>;

// ─── Attachments And Context ─────────────────────────────────────────────────

/** An upload's deadline, which grows with the payload. */
export function uploadTimeoutMs(totalBytes: number): number;
/** Rejects without a project name and session id, and when any file is of a type the server refuses. */
export function uploadAttachments(
  files: Iterable<File> | ArrayLike<File>,
  options?: { projectName?: string | null; sessionId?: string | null; timeoutMs?: number },
): Promise<Untyped[]>;
/** No attachments without a project name and session id. `ids` narrows the list. */
export function fetchAttachments(
  projectName: string | null | undefined,
  sessionId: string | null | undefined,
  options?: { ids?: string[] | null },
): Promise<{ attachments: Untyped[] }>;
export function deleteAttachment(
  id: string,
  scope?: { projectName?: string | null; sessionId?: string | null },
): Promise<Untyped>;
/** Null unless all three are given. */
export function attachmentRawUrl(
  projectName: string | null | undefined,
  sessionId: string | null | undefined,
  attachmentId: string | null | undefined,
): string | null;
/** `{ ok, project_path, absolute_path }`. Rejects unless all three are given. */
export function moveAttachmentToProject(projectName: string, sessionId: string, attachmentId: string): Promise<Untyped>;

// ─── Search, Pins, Schedules ─────────────────────────────────────────────────

export function searchCowork(query: string): Promise<Untyped>;
/** Never rejects: a failed read answers `{ pins: [] }`. */
export function fetchPins(): Promise<Untyped>;
export function pinTask(task: { id: string; title?: string | null; [key: string]: Untyped }): Promise<Untyped>;
export function unpinTask(id: string): Promise<Untyped>;
export function renameConversation(id: string, title: string): Promise<Untyped>;
/** PATCH conversation meta (`title`, `project`, `disabled_connections`, …). */
export function patchConversation(id: string, body: Record<string, unknown>): Promise<Untyped>;
/** `{ folders: [{ id, path, name, available }] }`, oldest first. */
export function listConversationFolders(conversationId: string): Promise<Untyped>;
export function addConversationFolder(conversationId: string, path: string): Promise<Untyped>;
/** Detaches only; nothing on disk changes. */
export function removeConversationFolder(conversationId: string, folderId: string): Promise<Untyped>;
/** `{ files, truncated? }`, like the project listing. */
export function listConversationFolderFiles(conversationId: string, folderId: string): Promise<Untyped>;
/**
 * `messageId` anchors the turn: its assistant message, or its opening user
 * message when the turn produced no answer. A 404 answers `{ status: 'gone' }`;
 * a request that never answers rejects with code 'timeout'.
 */
export function deleteConversationTurn(id: string, messageId: string): Promise<Untyped>;
/** A 404 answers `{ status: 'gone', id }`. */
export function deleteConversation(id: string): Promise<Untyped>;
export function moveConversation(id: string, projectName: string): Promise<Untyped>;
/** `moveObjects` (default true) also moves the artifacts the task created and re-tags its files. */
export function moveTaskToProject(id: string, projectName: string, moveObjects?: boolean): Promise<Untyped>;

/** One page of the comparison history, newest first. Null on a server with no comparisons at all. */
export function fetchComparisons(options?: { offset?: number }): Promise<{ comparisons: Untyped[]; hasMore: boolean } | null>;
export function fetchComparison(id: string): Promise<Untyped>;
/** Null when this server or its gateway cannot say. */
export function fetchComparisonUsage(id: string): Promise<import('./lib/compareSides').ComparisonUsage | null>;
export function createComparison(input?: {
  title?: string | null;
  sides?: { model: string; reasoningEffort?: string | null; [key: string]: Untyped }[] | null;
  sourceProjectId?: string | null;
}): Promise<Untyped>;
export function deleteComparison(id: string): Promise<Untyped>;
export function recordComparisonVerdict(id: string, turnIndex: number | string, winner: string | null): Promise<Untyped>;
/** `modelLabel` names the folder the side's files land in; an older server ignores it. */
export function continueComparisonSide(
  id: string,
  label: string,
  projectId: string,
  modelLabel?: string | null,
): Promise<Untyped>;

export function recordTaskVisit(
  task: { id: string; title?: string | null; [key: string]: Untyped },
  autoPin?: boolean,
): Promise<Untyped>;

/** Null when the list couldn't be read. */
export function fetchSchedules(): Promise<Untyped>;
export function createSchedule(payload: Record<string, unknown>): Promise<Untyped>;
export function updateSchedule(id: string, payload: Record<string, unknown>): Promise<Untyped>;
export function deleteSchedule(id: string): Promise<Untyped>;
export function pauseSchedule(id: string): Promise<Untyped>;
export function resumeSchedule(id: string): Promise<Untyped>;
/** `trial` runs it once without touching its schedule. */
export function runScheduleNow(id: string, options?: { trial?: boolean }): Promise<Untyped>;
/** `{ runs }`, newest first. A failed read is an empty list, unless `strict`, where it rejects. */
export function fetchScheduleRuns(id: string, options?: { limit?: number; strict?: boolean }): Promise<Untyped>;

// ─── Notices ─────────────────────────────────────────────────────────────────

/** Newest first. Null on a server without notices; any other failure rejects. */
export function fetchNotices(options?: { limit?: number }): Promise<{ notices: Untyped[]; unreadCount: number } | null>;
/** Null on a 404: the notice is not the caller's, or is gone. */
export function markNoticeRead(id: string): Promise<Untyped>;
export function markAllNoticesRead(): Promise<Untyped>;

// ─── Mock data (used when server is offline) ─────────────────────────────────

export const MOCK_DATA: {
  tasks: Untyped[];
  projects: Untyped[];
  artifacts: Untyped[];
  scheduled: Untyped[];
  settings: Record<string, Untyped>;
};

// ── Artifact comments ──
// Scope is the composite {userDir}/{reportId}.

/** `status` defaults to 'open'. */
export function listCommentThreads(userDir: string, reportId: string, status?: string): Promise<Untyped>;
/** `kind` defaults to 'review'. */
export function createCommentThread(
  userDir: string,
  reportId: string,
  thread: { selector?: unknown; text: string; revisionId?: string | null; kind?: string },
): Promise<Untyped>;
export function addCommentReply(userDir: string, reportId: string, threadId: string, text: string): Promise<Untyped>;
export function setCommentThreadStatus(userDir: string, reportId: string, threadId: string, status: string): Promise<Untyped>;
export function markCommentsRead(userDir: string, reportId: string): Promise<Untyped>;
export function editCommentThread(userDir: string, reportId: string, threadId: string, text: string): Promise<Untyped>;
export function deleteCommentThread(userDir: string, reportId: string, threadId: string): Promise<Untyped>;
export function editCommentReply(
  userDir: string,
  reportId: string,
  threadId: string,
  replyId: string,
  text: string,
): Promise<Untyped>;
export function deleteCommentReply(userDir: string, reportId: string, threadId: string, replyId: string): Promise<Untyped>;
/**
 * Opens the comments event stream; abort() the result to close it. onEvent
 * gets `thread.*` events only. onError also fires when the stream ends on its
 * own, so the caller can reconnect with the latest `since`. onExpired fires
 * on a terminal 401/403.
 */
export function openCommentsStream(
  userDir: string,
  reportId: string,
  since?: string | number | null,
  handlers?: {
    onEvent?: (event: Untyped) => void;
    onError?: (error: Error) => void;
    onExpired?: () => void;
  },
): AbortController;

/** Mobile app push (ENG-4023): register this device's APNs/FCM token. Rejects with `status` on a refusal. */
export function registerPushDevice(body: {
  token: string;
  platform: 'ios' | 'android';
  appVersion?: string | null;
  environment?: 'production' | 'sandbox' | null;
}): Promise<{ ok: true } | Record<string, unknown>>;
/** Mobile app push: remove this device's token from the signed-in user. */
export function unregisterPushDevice(token: string, options?: { timeoutMs?: number }): Promise<{ ok: true } | Record<string, unknown>>;

export function reportContent(conversationId: string, messageId: string): Promise<{ id: string; status: "received" }>;

export function reportArtifactContent(projectId: string, artifactId: string): Promise<{ id: string; status: "received" }>;
