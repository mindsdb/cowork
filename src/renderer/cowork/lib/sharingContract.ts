/*
 * The sharing contract with cowork-server: the audience fields its sharing
 * routes take and answer, the capabilities it reports, and the MindsHub
 * bounds this app mirrors. Every request body is built here and every answer
 * is read here, so each field name is written once, in the frozen maps
 * below.
 *
 * Requests take snake_case: `PUT /skills/{slug}/sharing`,
 * `PUT /projects/{id}/sharing`,
 * `PUT /artifacts/workspace/{project}/{id}/access` (MindsHub mode) and
 * `POST /publish` (desktop). Answers come back camelCase only: a skill's
 * `access`, an artifact's access and its card, and
 * `GET /skills/sharing-capabilities`. A reader takes the camelCase name and
 * no other spelling.
 */

/** The request fields of an audience. */
export const AUDIENCE_FIELD = Object.freeze({
  ORG_ALLOWED: 'org_allowed',
  ALLOWED_TEAM_IDS: 'allowed_team_ids',
  ALLOWED_USER_IDS: 'allowed_user_ids',
  /* People outside the org, on MindsHub mode's artifact access route. */
  ALLOWED_EMAILS: 'allowed_emails',
  /* Everyone named, on desktop's `POST /publish`. */
  EMAILS: 'emails',
  OWNER_ONLY: 'owner_only',
  ALWAYS_ON: 'always_on',
  NOTIFY: 'notify',
  /* Each principal's role, by principal key (ENG-5283). MindsHub mode only. */
  ROLES: 'roles',
});

/** The fields of a request's `notify`: the individuals a save adds whom
    MindsHub emails. */
export const NOTIFY_FIELD = Object.freeze({
  USER_IDS: 'user_ids',
  EMAILS: 'emails',
});

/** The same audience as cowork-server answers it. Outside emails answer as
    `accessEmails`. */
export const AUDIENCE_VIEW_FIELD = Object.freeze({
  ORG_ALLOWED: 'orgAllowed',
  ALLOWED_TEAM_IDS: 'allowedTeamIds',
  ALLOWED_USER_IDS: 'allowedUserIds',
  ACCESS_EMAILS: 'accessEmails',
  OWNER_ONLY: 'ownerOnly',
  ALWAYS_ON: 'alwaysOn',
  ROLES: 'roles',
});

type AudienceField = (typeof AUDIENCE_FIELD)[keyof typeof AUDIENCE_FIELD];
type AudienceViewField = (typeof AUDIENCE_VIEW_FIELD)[keyof typeof AUDIENCE_VIEW_FIELD];

/* ── Roles (ENG-5283) ────────────────────────────────────────────────────
   What each person, team or the whole organization may do with what is
   shared with them. Mirrors cowork-server's ShareRole, SHARE_ROLES and
   DEFAULT_SHARE_ROLE (cowork/services/sharing_contract.py). `owner` is never
   given: it is the resource's owner. Roles are offered in MindsHub mode only;
   cowork-server refuses them on Desktop. */

export type ShareRole = 'viewer' | 'commenter' | 'editor' | 'owner';
export type SharedKindName = 'artifact' | 'project' | 'skill';
/** Roles by principal key (`user:<id>`, `team:<id>`, `email:<address>`, `org`). */
export type RolesByPrincipal = Record<string, ShareRole>;

/** A role, narrowest first. */
export const SHARE_ROLE = Object.freeze({
  VIEWER: 'viewer',
  COMMENTER: 'commenter',
  EDITOR: 'editor',
  OWNER: 'owner',
});

/** The roles a share of each kind may give, narrowest first. An artifact's `editor` is a doc's
    alone, offered where cowork-server says so (`editorOffered`). */
export const SHARE_ROLES: Readonly<Record<SharedKindName, readonly ShareRole[]>> = Object.freeze({
  artifact: Object.freeze([SHARE_ROLE.VIEWER, SHARE_ROLE.COMMENTER, SHARE_ROLE.EDITOR]),
  project: Object.freeze([SHARE_ROLE.VIEWER, SHARE_ROLE.EDITOR]),
  skill: Object.freeze([SHARE_ROLE.VIEWER, SHARE_ROLE.EDITOR]),
});

/** The role someone a share newly adds gets. */
export const DEFAULT_SHARE_ROLE: Readonly<Record<SharedKindName, ShareRole>> = Object.freeze({
  artifact: SHARE_ROLE.COMMENTER,
  project: SHARE_ROLE.EDITOR,
  skill: SHARE_ROLE.VIEWER,
});

/* Who a role is given to: a person by user id, a team by id, a person
   outside the organization by address, or everyone in the organization.
   cowork-server stores and answers keys lowercased. */
export const ORG_PRINCIPAL = 'org';
export const userPrincipal = (id: string): string => `user:${String(id).trim().toLowerCase()}`;
export const teamPrincipal = (id: string): string => `team:${String(id).trim().toLowerCase()}`;
export const emailPrincipal = (address: string): string => `email:${String(address).trim().toLowerCase()}`;

/* An audience as a request builder takes it: a field left out is no one. */
type AudienceInput = {
  orgAllowed?: boolean;
  teamIds?: readonly string[];
  userIds?: readonly string[];
  emails?: readonly string[];
};

/** The principal keys an audience names, in cowork-server's order. */
export function audiencePrincipals({ orgAllowed = false, teamIds = [], userIds = [], emails = [] }: AudienceInput): string[] {
  return [...new Set([
    ...(orgAllowed ? [ORG_PRINCIPAL] : []),
    ...teamIds.map(teamPrincipal),
    ...userIds.map(userPrincipal),
    ...emails.map(emailPrincipal),
  ])];
}

/**
 * The roles a save sends: one for each principal the audience names, as
 * `roles` gives it, else the kind's default. A key naming nobody in the
 * audience is left out, since cowork-server refuses one with a 400.
 */
export function rolesRequest(
  kind: SharedKindName,
  audience: AudienceInput,
  roles: Record<string, string> | null | undefined,
): Record<string, string> {
  const offered: readonly string[] = SHARE_ROLES[kind] || [];
  const given = roles || {};
  return Object.fromEntries(audiencePrincipals(audience).map((key) => {
    const role = given[key];
    return [key, offered.includes(role) ? role : DEFAULT_SHARE_ROLE[kind]];
  }));
}

/** `GET /skills/sharing-capabilities`'s answer. It names no organization:
    the app takes the name from its own organization list (useSharingOrgName). */
export const CAPABILITY_FIELD = Object.freeze({
  ENABLED: 'enabled',
  CAN_SHARE_SKILLS_ORG: 'canShareSkillsOrg',
  CAN_WRITE_SKILLS_ORG: 'canWriteSkillsOrg',
  CAN_SHARE_ARTIFACTS_ORG: 'canShareArtifactsOrg',
  PERMISSIONS_KNOWN: 'permissionsKnown',
  TEAMS_KNOWN: 'teamsKnown',
});

/** `GET /skills/sharing-capabilities`, as the app keeps it. */
export interface SharingCapabilities {
  /** MindsHub mode with sharing on; every other build reads false. */
  enabled: boolean;
  /** `skills.share_org`: share a skill with everyone at the org. */
  canShareSkillsOrg: boolean;
  /** `skills.write_org`: change a skill shared with everyone that someone
   *  else owns. */
  canWriteSkillsOrg: boolean;
  /** `artifacts.share_org`: share an artifact with everyone at the org. */
  canShareArtifactsOrg: boolean;
  /** False when cowork-server couldn't ask MindsHub for the caller's
   *  permissions: the three `can…` flags then say nothing. */
  permissionsKnown: boolean;
  /** False when cowork-server couldn't ask MindsHub for the caller's teams:
   *  skills shared with their teams are then left out. */
  teamsKnown: boolean;
}

type CapabilityField = (typeof CAPABILITY_FIELD)[keyof typeof CAPABILITY_FIELD];

/** Where a read that a sharing surface waits on stands. */
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

/** Where a read that a sharing surface waits on stands: not asked, on its
    way, answered, or failed. */
export const LOAD_STATUS = Object.freeze({
  IDLE: 'idle',
  LOADING: 'loading',
  READY: 'ready',
  ERROR: 'error',
});

/* ── Bounds this app mirrors ────────────────────────────────────────────
   The MindsHub people lookup answers at most this many ids, or this many
   addresses, in one call, and cowork-server forwards each batch as one call.
   The app asks in batches of the same size. */

/** Ids one `GET /hub/people/?ids=` asks about; mirrors MindsHub's ids per lookup. */
export const MAX_IDS_PER_LOOKUP = 50;

/** Addresses one `GET /hub/people/?emails=` asks about; mirrors MindsHub's
    emails per lookup. */
export const MAX_EMAILS_PER_LOOKUP = 50;

/** The `code` cowork-server's people lookup answers with a 400 when an
    address in `?emails=` is malformed; the body's `emails` lists them.
    Mirrors cowork-server's INVALID_EMAIL_CODE (cowork/services/sharing_contract.py). */
export const INVALID_EMAIL_CODE = 'invalid_email';

/** The `code` of the same 400 when an id in `?ids=` isn't a UUID; the body's
    `ids` lists them. Mirrors cowork-server's INVALID_ID_CODE
    (cowork/services/sharing_contract.py). */
export const INVALID_ID_CODE = 'invalid_id';

/** The `code` cowork-server answers with a 403 when a save would newly share
    an artifact with everyone in the organization and the caller lacks
    `artifacts.share_org`; the body's string `detail` is the reason. Mirrors
    cowork-server's SHARE_ORG_REQUIRED_CODE (cowork/services/sharing_contract.py);
    MindsHub, the upload service, and anton's publisher hold it under the same
    name. */
export const SHARE_ORG_REQUIRED_CODE = 'share_org_required';

// A publish that approves connections, refused on the desktop because this
// Electron shell predates the bridge that sends the app secret.
export const PUBLISH_SHELL_TOO_OLD_CODE = 'publish_shell_too_old';

/** One of `GET /hub/people/`'s two lookups. */
export interface PeopleLookup {
  param: 'ids' | 'emails';
  invalidCode: 'invalid_id' | 'invalid_email';
  batchSize: number;
}

/** `GET /hub/people/`'s two lookups. `param` is the query parameter, and the
    field of a 400 `invalidCode` body that lists the values cowork-server
    refused before asking MindsHub; `batchSize` is how many one call asks. */
export const PEOPLE_LOOKUP = Object.freeze({
  IDS: Object.freeze({ param: 'ids', invalidCode: INVALID_ID_CODE, batchSize: MAX_IDS_PER_LOOKUP }),
  EMAILS: Object.freeze({ param: 'emails', invalidCode: INVALID_EMAIL_CODE, batchSize: MAX_EMAILS_PER_LOOKUP }),
});

/* ── Why MindsHub gave no answer ─────────────────────────────────────── */

/**
 * The `code` cowork-server answers when a read it makes of MindsHub for the
 * caller gets no answer: MindsHub couldn't be asked (503), it refused (403 or
 * 400; asking again gets the same answer), or it is limiting how often the
 * caller asks (429). The app tags a MindsHub read that got no answer with one
 * of these (readMindsHubFailure).
 */
export const MINDSHUB_ERROR_CODE = Object.freeze({
  UNREACHABLE: 'mindshub_unreachable',
  REFUSED: 'mindshub_refused',
  THROTTLED: 'mindshub_throttled',
});

/** Why a MindsHub read through cowork-server got no answer. */
export type MindsHubFailure = 'mindshub_unreachable' | 'mindshub_refused' | 'mindshub_throttled';

/**
 * Why a request to one of cowork-server's MindsHub reads failed, from the
 * error api.js's responseError throws (its `code` is read from the body's
 * top level or its `detail`). A refusal or a throttle says so; anything else,
 * a network failure or a 5xx included, is UNREACHABLE.
 */
export function readMindsHubFailure(error: unknown): MindsHubFailure {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === MINDSHUB_ERROR_CODE.REFUSED || code === MINDSHUB_ERROR_CODE.THROTTLED) return code;
  return MINDSHUB_ERROR_CODE.UNREACHABLE;
}

/* Asking again helps a throttle first, then an outage, and never a refusal. */
const FAILURE_RANK = [MINDSHUB_ERROR_CODE.THROTTLED, MINDSHUB_ERROR_CODE.UNREACHABLE, MINDSHUB_ERROR_CODE.REFUSED];

/**
 * The one failure to report for several reads that failed (a lookup's
 * batches, the ids a list couldn't name): a throttle, then an outage, then a
 * refusal, so a surface offers Retry whenever asking again can help one of
 * them. Null when none failed.
 */
export function firstMindsHubFailure(failures: Iterable<MindsHubFailure | null | undefined>): MindsHubFailure | null {
  const seen = new Set(failures);
  return FAILURE_RANK.find((failure) => seen.has(failure)) ?? null;
}

/* ── Reading answers ─────────────────────────────────────────────────── */

/**
 * Who something is shared with inside an org: everyone at it, teams by id,
 * people in it by MindsHub user id, and people outside it by email (artifacts
 * only).
 */
export interface Audience {
  orgAllowed: boolean;
  teamIds: string[];
  userIds: string[];
  emails: string[];
}

/** An artifact's audience, with whether only its owner may open it (null
 *  when the answer doesn't say). */
export interface ArtifactAudience extends Audience {
  ownerOnly: boolean | null;
  /** Each principal's role; null when the answer gives none. */
  roles: RolesByPrincipal | null;
}

/** What an answer says about an audience; null where it leaves a field out. */
export interface AudienceAnswer {
  orgAllowed: boolean | null;
  teamIds: string[] | null;
  userIds: string[] | null;
  emails: string[] | null;
  ownerOnly: boolean | null;
  alwaysOn: boolean | null;
  roles: RolesByPrincipal | null;
}

/** The audience a request body names. */
export interface RequestedAudience extends Audience {
  ownerOnly: boolean;
  alwaysOn: boolean;
  roles: RolesByPrincipal | null;
}

const NO_IDS = Object.freeze([]);

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v) : null;
}

function flag(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

const ROLE_VALUES: ReadonlySet<unknown> = new Set(Object.values(SHARE_ROLE));

/* Roles by principal key, keys lowercased; null when the answer gives none
   (an older server, or an audience it doesn't know). */
function roleMap(value: unknown): RolesByPrincipal | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value)
    .filter(([, role]) => ROLE_VALUES.has(role))
    .map(([key, role]) => [key.trim().toLowerCase(), role]));
}

/**
 * What an answer (a save's, the access route's, a card, a skill's `access`)
 * says about its audience. A field the answer leaves out is null, so a
 * caller decides what stands in for it.
 */
export function readAudienceAnswer(answer: unknown): AudienceAnswer {
  const view: Partial<Record<AudienceViewField, unknown>> = answer && typeof answer === 'object' ? answer : {};
  return {
    orgAllowed: flag(view[AUDIENCE_VIEW_FIELD.ORG_ALLOWED]),
    teamIds: stringList(view[AUDIENCE_VIEW_FIELD.ALLOWED_TEAM_IDS]),
    userIds: stringList(view[AUDIENCE_VIEW_FIELD.ALLOWED_USER_IDS]),
    emails: stringList(view[AUDIENCE_VIEW_FIELD.ACCESS_EMAILS]),
    ownerOnly: flag(view[AUDIENCE_VIEW_FIELD.OWNER_ONLY]),
    alwaysOn: flag(view[AUDIENCE_VIEW_FIELD.ALWAYS_ON]),
    roles: roleMap(view[AUDIENCE_VIEW_FIELD.ROLES]),
  };
}

/* The fields of an artifact's audience, any of which cowork-server answers
   as null when it doesn't know who the artifact reaches. */
const ARTIFACT_AUDIENCE_VIEW_FIELDS = Object.freeze([
  AUDIENCE_VIEW_FIELD.ORG_ALLOWED,
  AUDIENCE_VIEW_FIELD.ALLOWED_TEAM_IDS,
  AUDIENCE_VIEW_FIELD.ALLOWED_USER_IDS,
  AUDIENCE_VIEW_FIELD.ACCESS_EMAILS,
  AUDIENCE_VIEW_FIELD.OWNER_ONLY,
]);

/**
 * An artifact's audience as an answer or a card reports it, a list it
 * leaves out read as empty. `ownerOnly` stays null when it doesn't say.
 *
 * Null when the answer doesn't know who the artifact reaches: it gives one of
 * the audience fields as null, the way a MindsHub mode card of a restricted
 * artifact does (only `GET .../access` says who that reaches). Nothing is
 * derived from such an answer, "Only me" included.
 */
export function readArtifactAudience(answer: unknown): ArtifactAudience | null {
  const view: Partial<Record<AudienceViewField, unknown>> = answer && typeof answer === 'object' ? answer : {};
  if (ARTIFACT_AUDIENCE_VIEW_FIELDS.some((field) => view[field] === null)) return null;
  const said = readAudienceAnswer(answer);
  return {
    orgAllowed: said.orgAllowed === true,
    teamIds: said.teamIds ?? [...NO_IDS],
    userIds: said.userIds ?? [...NO_IDS],
    emails: said.emails ?? [...NO_IDS],
    ownerOnly: said.ownerOnly,
    roles: said.roles,
  };
}

/** The audience a request body names, MindsHub mode's or desktop's. */
export function readAudienceRequest(payload: unknown): RequestedAudience {
  const body: Partial<Record<AudienceField, unknown>> = payload && typeof payload === 'object' ? payload : {};
  return {
    orgAllowed: body[AUDIENCE_FIELD.ORG_ALLOWED] === true,
    teamIds: stringList(body[AUDIENCE_FIELD.ALLOWED_TEAM_IDS]) ?? [],
    userIds: stringList(body[AUDIENCE_FIELD.ALLOWED_USER_IDS]) ?? [],
    // One body carries one of the two: `allowed_emails` in MindsHub mode,
    // `emails` on desktop (lib/shareState's artifactAccessPayload).
    emails: stringList(body[AUDIENCE_FIELD.ALLOWED_EMAILS]) ?? stringList(body[AUDIENCE_FIELD.EMAILS]) ?? [],
    ownerOnly: body[AUDIENCE_FIELD.OWNER_ONLY] === true,
    alwaysOn: body[AUDIENCE_FIELD.ALWAYS_ON] === true,
    roles: roleMap(body[AUDIENCE_FIELD.ROLES]),
  };
}

/**
 * `GET /skills/sharing-capabilities`'s answer. Only `permissionsKnown: false`
 * or `teamsKnown: false` says MindsHub couldn't be asked; a missing one reads
 * as known.
 */
export function readSharingCapabilities(answer: unknown): SharingCapabilities {
  const data: Partial<Record<CapabilityField, unknown>> = answer && typeof answer === 'object' ? answer : {};
  return {
    enabled: data[CAPABILITY_FIELD.ENABLED] === true,
    canShareSkillsOrg: data[CAPABILITY_FIELD.CAN_SHARE_SKILLS_ORG] === true,
    canWriteSkillsOrg: data[CAPABILITY_FIELD.CAN_WRITE_SKILLS_ORG] === true,
    canShareArtifactsOrg: data[CAPABILITY_FIELD.CAN_SHARE_ARTIFACTS_ORG] === true,
    permissionsKnown: data[CAPABILITY_FIELD.PERMISSIONS_KNOWN] !== false,
    teamsKnown: data[CAPABILITY_FIELD.TEAMS_KNOWN] !== false,
  };
}

/* ── Building requests ───────────────────────────────────────────────── */

/** The body of `PUT /skills/{slug}/sharing` from the owner or an admin. */
export interface SkillAccessPayload {
  org_allowed: boolean;
  allowed_team_ids: string[];
  allowed_user_ids: string[];
  always_on: boolean;
  roles?: Record<string, string>;
}

/** `PUT /projects/{id}/sharing`'s body. */
export interface ProjectAccessPayload {
  org_allowed: boolean;
  allowed_team_ids: string[];
  allowed_user_ids: string[];
  roles?: Record<string, string>;
  notify?: boolean;
}

/** The same route's body from someone who may switch only "always on" (a
 *  member of a team the skill is shared with): the route keeps the audience. */
export interface SkillAlwaysOnPayload {
  always_on: boolean;
}

/** Whom a save tells by email: exactly the individuals it adds. */
export interface NotifyPayload {
  user_ids: string[];
  emails: string[];
}

/** MindsHub mode's restricted artifact body. */
export interface OrgRestrictedAccessPayload {
  mode: 'restricted';
  org_allowed: boolean;
  allowed_team_ids: string[];
  allowed_user_ids: string[];
  allowed_emails: string[];
  owner_only: boolean;
  roles?: Record<string, string>;
  notify?: NotifyPayload;
}

/** Desktop's restricted body. */
export interface DesktopRestrictedAccessPayload {
  mode: 'restricted';
  emails: string[];
  org_allowed: boolean;
  owner_only: boolean;
  notify?: NotifyPayload;
}

/** The `access` an artifact save sends. A website (MindsHub mode only)
    carries no other field. */
export type ArtifactAccessPayload =
  | { mode: 'public' }
  | { mode: 'website' }
  | { mode: 'password'; password: string }
  | OrgRestrictedAccessPayload
  | DesktopRestrictedAccessPayload;

type OrgAudience = Pick<Audience, 'orgAllowed' | 'teamIds' | 'userIds'>;

function orgAudienceFields({ orgAllowed = false, teamIds = NO_IDS, userIds = NO_IDS }: AudienceInput) {
  return {
    [AUDIENCE_FIELD.ORG_ALLOWED]: orgAllowed === true,
    [AUDIENCE_FIELD.ALLOWED_TEAM_IDS]: [...teamIds],
    [AUDIENCE_FIELD.ALLOWED_USER_IDS]: [...new Set(userIds)],
  };
}

/**
 * `PUT /skills/{slug}/sharing`'s body: who the skill reaches, and whether it
 * is part of every task for them.
 */
export function skillAccessRequest(
  audience: OrgAudience,
  { alwaysOn, roles = null }: { alwaysOn: boolean; roles?: Record<string, string> | null },
): SkillAccessPayload {
  return {
    ...orgAudienceFields(audience),
    [AUDIENCE_FIELD.ALWAYS_ON]: alwaysOn === true,
    ...rolesField('skill', audience, roles),
  };
}

/* `roles` for the principals `audience` names, when roles are sent at all
   (null leaves each one's role as the server holds it). */
function rolesField(kind: SharedKindName, audience: AudienceInput, roles: Record<string, string> | null) {
  return roles ? { [AUDIENCE_FIELD.ROLES]: rolesRequest(kind, audience, roles) } : {};
}

/**
 * `PUT /projects/{id}/sharing`'s body (ENG-4943): who can see the project,
 * and, when the save adds people, whether MindsHub emails them (`notify`, a
 * plain flag on this route, left out unless asked).
 */
export function projectAccessRequest(
  audience: OrgAudience,
  { notify = null, roles = null }: { notify?: boolean | null; roles?: Record<string, string> | null } = {},
): ProjectAccessPayload {
  const body = { ...orgAudienceFields(audience), ...rolesField('project', audience, roles) };
  return typeof notify === 'boolean' ? { ...body, [AUDIENCE_FIELD.NOTIFY]: notify } : body;
}

/**
 * The same route's body from someone who may switch only "always on": the
 * route keeps the audience it has.
 */
export function skillAlwaysOnRequest(alwaysOn: boolean): SkillAlwaysOnPayload {
  return { [AUDIENCE_FIELD.ALWAYS_ON]: alwaysOn === true };
}

/** MindsHub mode's restricted artifact body. */
export function orgRestrictedAccessRequest(
  { emails = NO_IDS, ownerOnly, roles = null, ...audience }:
    OrgAudience & { emails?: readonly string[]; ownerOnly: boolean; roles?: Record<string, string> | null },
): OrgRestrictedAccessPayload {
  return {
    mode: 'restricted',
    ...orgAudienceFields(audience),
    [AUDIENCE_FIELD.ALLOWED_EMAILS]: [...emails],
    [AUDIENCE_FIELD.OWNER_ONLY]: ownerOnly === true,
    ...rolesField('artifact', { ...audience, emails }, roles),
  };
}

/**
 * Desktop's restricted body: everyone named by email, and with `orgAllowed`
 * everyone in the publisher's organization too.
 */
export function desktopRestrictedAccessRequest(
  { emails, ownerOnly, orgAllowed = false }: { emails: readonly string[]; ownerOnly: boolean; orgAllowed?: boolean },
): DesktopRestrictedAccessPayload {
  return {
    mode: 'restricted',
    [AUDIENCE_FIELD.EMAILS]: [...emails],
    [AUDIENCE_FIELD.ORG_ALLOWED]: orgAllowed === true,
    [AUDIENCE_FIELD.OWNER_ONLY]: ownerOnly === true,
  };
}

/**
 * `payload` with `notify` naming the individuals to email, when there is
 * anyone to name. Only a restricted body carries it.
 */
export function withNotifyRequest<P extends { mode: string }>(
  payload: P,
  notify: { userIds?: readonly string[]; emails?: readonly string[] } | null | undefined,
): P {
  if (!notify || payload.mode !== 'restricted') return payload;
  const userIds = [...new Set(notify.userIds || NO_IDS)];
  const emails = [...new Set(notify.emails || NO_IDS)];
  if (userIds.length + emails.length === 0) return payload;
  return {
    ...payload,
    [AUDIENCE_FIELD.NOTIFY]: { [NOTIFY_FIELD.USER_IDS]: userIds, [NOTIFY_FIELD.EMAILS]: emails },
  };
}
