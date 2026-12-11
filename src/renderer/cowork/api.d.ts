// Hand-written types for api.js, same pattern as App.d.ts. Only the
// members imported from TypeScript are declared — extend as TS callers
// need more of the surface.

export const BASE: string;

/**
 * fetch() wrapper that attaches the Keycloak Bearer token in web mode (Electron
 * injects the loopback token in main). Use for any direct call to the server.
 */
export function authFetch(url: string, options?: RequestInit): Promise<Response>;
export const UI_LOCALE_HEADER: 'X-Cowork-UI-Locale';
export function withUiLocale<T extends RequestInit>(options?: T): T;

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

export function fetchDatasources(): Promise<{ connections: ConnectorConnection[] }>;
export function fetchConnector(id: string): Promise<ConnectorSpec>;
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
export function fetchSavedConnection(engine: string, name: string): Promise<SavedConnectorConnection>;
export function deleteDatasource(engine: string, name: string): Promise<unknown>;
export function validateAndSaveConnector(
  connectorId: string,
  payload: { method: string; name?: string; replace_existing?: boolean; values: Record<string, unknown> },
): Promise<SavedConnectorResult>;

export const CONNECTIONS_VAULT_KEEP: string;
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

export interface LiveAppPreviewLease { id: string; intent: string }
export function createLiveAppPreview(launchId: string): Promise<LiveAppPreviewLease>;
export function keepLiveAppPreview(id: string): Promise<void>;
export function revokeLiveAppPreview(id: string): Promise<void>;
export function revokeLiveAppPreviews(): Promise<void>;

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

// ─── Cowork Cloud through the desktop (ENG-4938) ───

/** `${BASE}/cloud`: the desktop server's pass-through to the person's Cowork Cloud. */
export const CLOUD_BASE: string;

/** A cloud call's refusal, stamped with what it means (lib/cloudErrors.js). */
export type CloudError = Error & {
  status?: number;
  code?: string | null;
  cloudKind: 'unavailable' | 'signedOut' | 'unreachable' | 'routeNotAllowed' | 'refused' | null;
};

export interface DatasourceCapabilities {
  manifestVersion: number;
  datasources: Record<string, { methods: Record<string, { available: boolean }> }>;
}

/** The local screens' calls, against the cloud. Reads throw a CloudError rather than answer softly. */
export const cloudApi: Readonly<{
  fetchSchedules(): Promise<{ schedules?: unknown[] }>;
  createSchedule(payload: Record<string, unknown>): Promise<{ id?: string } & Record<string, unknown>>;
  updateSchedule(id: string, payload: Record<string, unknown>): Promise<unknown>;
  deleteSchedule(id: string): Promise<unknown>;
  pauseSchedule(id: string): Promise<unknown>;
  resumeSchedule(id: string): Promise<unknown>;
  runScheduleNow(id: string, options?: { trial?: boolean }): Promise<{ conversation_id?: string } | unknown>;
  fetchScheduleRuns(id: string, options?: { limit?: number; strict?: boolean }): Promise<{ runs: unknown[] }>;
  listDatasourceConnections(): Promise<unknown[]>;
  createDatasourceConnection(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  getDatasourceConnection(connectionId: string | number): Promise<Record<string, unknown>>;
  editDatasourceConnection(connectionId: string | number, payload: Record<string, unknown>, expectedRevision: unknown): Promise<Record<string, unknown>>;
  deleteDatasourceConnection(connectionId: string | number): Promise<unknown>;
  retryDatasourceValidation(connectionId: string | number): Promise<Record<string, unknown>>;
  fetchProjects(): Promise<Array<{ id: string; name?: string; path?: string } & Record<string, unknown>>>;
  /** Creates a project in the cloud: the cloud allocates its folder. */
  createProject(name: string): Promise<{ id?: string; name?: string } & Record<string, unknown>>;
  writeProjectFile(projectName: string, path: string, content: string): Promise<unknown>;
  uploadProjectFiles(projectName: string, files: Iterable<File>): Promise<unknown>;
  fetchArtifactsStrict(options?: { projectId?: string; projectPath?: string }): Promise<Array<Record<string, unknown>>>;
  fetchConnector(id: string): Promise<Record<string, unknown>>;
  fetchDatasourceCapabilities(): Promise<DatasourceCapabilities>;
  /** Where a cloud project opens in the browser. */
  fetchWebOrigin(): Promise<{ webOrigin: string }>;
  /** The cloud's model catalog, for a cloud task's model picker. */
  fetchRecommendedModels(opts?: { refresh?: boolean; scope?: 'all' | 'minds' }): Promise<RecommendedModels | null>;
  /** A cloud run, read-only: its transcript (null when it can't be read). */
  fetchSession(id: string, options?: { timeoutMs?: number }): Promise<({ id: string; messages: unknown[] } & Record<string, unknown>) | null>;
  fetchInFlightStatus(conversationId: string, options?: { strict?: boolean; timeoutMs?: number }): Promise<{ in_flight: boolean; has_buffer: boolean; latest_seq: number }>;
  cancelResponse(conversationId: string, options?: { reason?: string }): Promise<{ status: 'ok' | 'gone' | 'error' } & Record<string, unknown>>;
  /** The run's live stream, through fetch. Returns the stream's abort handle. */
  tailInFlight(conversationId: string, options?: Record<string, unknown>): unknown;
  /** Deletes a cloud artifact (and takes its page down) on the cloud. */
  deleteArtifact(artifact: Record<string, unknown>): Promise<{ status: 'deleted' }>;
}>;

export interface MoveToCloudPreview {
  files: number;
  bytes: number;
  leftBehind: string[];
  localConnectors: string[];
  published: boolean;
  link: string | null;
}

export function previewMoveArtifactToCloud(args: { projectId: string; artifactId: string }): Promise<MoveToCloudPreview>;

export function moveArtifactToCloud(args: {
  projectId: string;
  artifactId: string;
  cloudProjectId?: string | null;
}): Promise<{ cloudProjectId: string; artifactId: string; slug: string; link: string | null }>;
