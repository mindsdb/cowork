// Hand-written types for api.js, same pattern as App.d.ts. Only the
// members imported from TypeScript are declared — extend as TS callers
// need more of the surface.

import type { ANSWER_SOURCE_INBOX } from '../../shared/factory-contract';
import type { ProjectResource } from './code/resourceModels';

export const BASE: string;

/** The Factory sidecar's /factory/projects/{project_id}/connections response. */
export interface FactoryProjectConnections {
  connections: { provider: 'github' | 'linear'; name: string }[];
  repository_connections: Record<string, string | null>;
  linear_team: string | null;
}

export type FactoryProjectConnectionsPatch = Partial<FactoryProjectConnections> & {
  /** API v3 compares this with the saved Linear workspace before applying the patch. */
  expected_linear_connection?: string | null;
};

export function fetchFactoryProjectConnections(projectId: string, signal?: AbortSignal): Promise<FactoryProjectConnections>;
export function updateFactoryProjectConnections(projectId: string, changes: FactoryProjectConnectionsPatch): Promise<FactoryProjectConnections>;

/**
 * A project's own Library folder. Each answers the sidecar's body unchecked;
 * factory/projectSettings/libraryFolder.ts parses it as ProjectLibraryFolder
 * (GET) or ProjectLibraryFolderListing (PATCH and the listing's POST). A
 * refusal rejects with api.js's RefusalError, whose `body.detail` carries a
 * 409's LibraryFolderRefused.
 */
export function fetchFactoryProjectLibraryFolder(projectId: string, signal?: AbortSignal): Promise<unknown>;
export function saveFactoryProjectLibraryFolder(projectId: string, folder: string): Promise<unknown>;
export function listFactoryProjectLibraryFolder(projectId: string): Promise<unknown>;

/** A row of GET /projects/: the project's folder is `path`, which a rename moves. */
export interface ProjectRow {
  id: string;
  name: string;
  path: string;
  [key: string]: unknown;
}

/** GET /projects/; rejects when the list can't be read, never answers an empty list for a failure. */
export function fetchProjectsStrict(signal?: AbortSignal): Promise<ProjectRow[]>;

/** POST /projects/; `repositories` are rows such as a clone's answer. */
export function createProject(name: string, path?: string, repositories?: readonly ProjectResource[]): Promise<ProjectRow>;

/**
 * fetch() wrapper that attaches the Keycloak Bearer token in web mode (Electron
 * injects the loopback token in main). Use for any direct call to the server.
 */
export function authFetch(url: string, options?: RequestInit): Promise<Response>;
/**
 * GET /api/v1/health, bounded by `timeoutMs`. Any failure answers
 * `{status: 'offline', anton_available: false}` rather than throwing.
 */
export function fetchHealth(options?: { timeoutMs?: number }): Promise<{
  status?: string;
  anton_available?: boolean;
  server_version?: string;
  anton_version?: string;
  [key: string]: unknown;
} | null>;
export const UI_LOCALE_HEADER: 'X-Cowork-UI-Locale';
export function withUiLocale<T extends RequestInit>(options?: T): T;

/** Where an answer to a chat's question came from: Factory's Inbox, which
    includes a work item's page. An answer without one counts as given in the
    chat's own tab. */
export type AnswerSource = typeof ANSWER_SOURCE_INBOX;

/** The body of POST /api/v1/responses/answer, past the chat and question it names. */
export interface ChatAnswer {
  values?: string[];
  text?: string;
  skipped?: boolean;
}

/** The sidecar took the answer, or why it didn't: the question is gone
    (404), already answered (409), or refused the answer (400); `error` is any
    other failure, a stopped request included. */
export type SubmitAnswerResult = { accepted: true }
  | { status: 'not_found' | 'already_answered' | 'rejected' | 'error' };

/** POST /api/v1/responses/answer; never throws. */
export function submitAnswer(
  conversationId: string, questionId: string, answer: ChatAnswer,
  options?: { source?: AnswerSource; signal?: AbortSignal },
): Promise<SubmitAnswerResult>;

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

/** One row of GET /projects/{name}/files. `path` is relative to the project's folder. */
export interface ProjectFileRow {
  path: string;
  name: string;
  size: number;
  modified: number | null;
  is_dir: boolean;
  synthetic?: boolean;
}
/** `truncated` when the listing stopped at its cap; the walk lists the shallowest files first. */
export function listProjectFiles(
  projectName: string,
  options?: { forceFresh?: boolean },
): Promise<{ files: ProjectFileRow[]; truncated?: boolean }>;
/** One file's result in a project upload's answer (lib/projectUploads.js). */
export interface ProjectUploadResult {
  name: string;
  ok: boolean;
  size?: number;
  error?: string;
}
/** Keyed by the project's folder name. Throws the route's refusal for a non-2xx answer. */
export function uploadProjectFiles(projectName: string, files: Iterable<File>): Promise<{ results: ProjectUploadResult[] }>;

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
/** POST /skills/{label}/adapt: the caller's own version of a Factory built-in, under its name. */
export function adaptSkill(label: string, body: import('./lib/skillsStore').SkillAdaptRequest): Promise<import('./lib/skillsStore').CoworkSkill>;
/** POST /skills/{label}/reset: drops the caller's adapted skill and answers the restored built-in. */
export function resetSkill(label: string): Promise<import('./lib/skillsStore').CoworkSkill>;
/** POST /skills/{label}/keep-mine: keeps the caller's adapted skill after the built-in changed. */
export function keepMySkill(label: string): Promise<import('./lib/skillsStore').CoworkSkill>;
/** GET /skills/{label}/update: the built-in's changes since the caller's full copy started. */
export function fetchSkillUpdate(label: string): Promise<import('./lib/skillsStore').SkillUpdate>;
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
/** GET /artifacts/, scoped to one project by either field; rejects when the list can't be read or the answer holds no list, never answers an empty list for a failure. */
export function fetchArtifactsStrict(scope?: {
  projectId?: string;
  projectPath?: string;
}): Promise<import('./components/artifact').ArtifactViewerArtifact[]>;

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
