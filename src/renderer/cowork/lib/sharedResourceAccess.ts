import { host } from '../../platform/host';
import i18n from '../../lib/i18n';

type Project = {
  name?: string;
  shared?: boolean;
  capabilities?: { canRun?: boolean; canWriteFiles?: boolean };
  is_personal?: boolean;
  is_default?: boolean;
};
type Actor = string | { email?: string; userId?: string; user_id?: string } | null;
type Attribution = {
  createdBy?: Actor;
  created_by?: Actor;
  lastModifiedBy?: Actor;
  last_modified_by?: Actor;
  lastModifiedAt?: string;
  last_modified_at?: string;
};

const tr = (key: string) => i18n.t(`messages.sharedResourceAccess.${key}`, { ns: 'projects' });

/**
 * Shared-resource capabilities are server decisions. Hosted Cowork fails
 * closed when a response does not carry them; desktop keeps its historical
 * local-owner behaviour so older loopback servers remain usable.
 */
export function canUseSharedResource(resource: { capabilities?: Record<string, unknown> } | null | undefined, capability: string, isWeb = host.isWeb) {
  const decision = resource?.capabilities?.[capability];
  if (typeof decision === 'boolean') return decision;
  return !isWeb;
}

/** Older servers have no selective shares; their existing projects remain runnable. */
export function canRunProject(project?: Project | null) {
  return !project?.shared && project?.capabilities?.canRun !== false;
}

/**
 * Whether the caller may add, change or delete a project's files: false for a
 * viewer of a shared project (ENG-5283). Older servers send no
 * `canWriteFiles`, and their projects stay writable.
 */
export function canWriteProjectFiles(project?: Project | null) {
  return project?.capabilities?.canWriteFiles !== false;
}

/**
 * Desktop historically treats both default project names as system-owned.
 * Cowork Cloud has one immutable project, `general`; a hosted project named
 * `default` is an ordinary user-created project whose server capabilities
 * remain authoritative.
 */
export function isReservedProjectName(name: string | undefined, isWeb = host.isWeb) {
  return name === 'general' || (!isWeb && name === 'default');
}

/**
 * The caller's built-in private project ("My workspace", ENG-5823): the
 * server flags it `is_personal` and keeps its slug `_general-<id>`. An older
 * server sends no `is_personal`; there the slug says it.
 */
export function isPersonalProject(project?: Project | null) {
  if (!project) return false;
  if (typeof project.is_personal === 'boolean') return project.is_personal;
  return typeof project.name === 'string' && project.name.startsWith('_general-');
}

/**
 * The caller's default project: where a new task with no project goes. In
 * MindsHub mode the server flags it `is_default` (ENG-5823: the person picks
 * it among the projects only they can see; their built-in project until
 * then). The org's shared `general` is never it there. Elsewhere (desktop)
 * it is the `general` row.
 */
export function findDefaultProject<T extends Project>(projects?: T[] | null): T | null {
  const list = Array.isArray(projects) ? projects : [];
  return list.find((p) => p?.is_default)
    || list.find((p) => isPersonalProject(p))
    || list.find((p) => p?.name === 'general')
    || null;
}

/** The caller's built-in project ("My workspace"), where a copy of
    something shared with them goes whatever their default is; the default
    project where there is none (desktop, an older server). */
export function findPersonalProject<T extends Project>(projects?: T[] | null): T | null {
  const list = Array.isArray(projects) ? projects : [];
  return list.find((p) => isPersonalProject(p)) || findDefaultProject(list);
}

/** Whether a project is the org's General (or desktop's `general`): never
    renamed, deleted or shared. The caller's own built-in project can be
    renamed (ENG-5823), so it isn't reserved. */
export function isReservedProject(project?: Project | null) {
  return Boolean(project && isReservedProjectName(project.name));
}

/** Whether a project can't be deleted: a reserved one, or the caller's
    built-in project (ENG-5823). Deleting the default falls back to the
    built-in project, so the default itself can be. */
export function isUndeletableProject(project?: Project | null) {
  return isReservedProject(project) || isPersonalProject(project);
}

/** Stands in for an actor the server identified but deliberately did not name. */
export const OTHER_ACTOR_LABEL = 'Another member';
export const otherActorLabel = () => tr('otherActor');

/** A MindsHub person's name (or email) once known, else `fallback`
    ("Another member" unless given): the owner on a "Shared by …" line. */
export function ownerDisplayName<Fallback extends string | null = string>(
  person: { pending?: boolean; failed?: boolean; name?: string | null; email?: string | null } | null | undefined,
  fallback: Fallback = otherActorLabel() as Fallback,
): string | Fallback {
  return (person && !person.pending && !person.failed && (person.name || person.email)) || fallback;
}

/** Stands in for an actor the server could not identify at all. */
export const UNKNOWN_ACTOR_LABEL = 'Unknown';
export const unknownActorLabel = () => tr('unknownActor');

/**
 * Attribution carries an email only when the actor is the viewer themselves
 * (shared_resources.py); live-app sharing's `ownerEmail` and `receivedFrom`,
 * which do name an owner, never reach this helper. Everyone else arrives as a
 * bare user id, which is a UUID no member can read and which we have no
 * directory to resolve, so it never reaches the screen.
 */
export function actorLabel(actor?: Actor) {
  if (!actor) return '';
  if (typeof actor === 'string') return actor;
  if (actor.email) return actor.email;
  if (actor.userId || actor.user_id) return OTHER_ACTOR_LABEL;
  return UNKNOWN_ACTOR_LABEL;
}

/**
 * cowork-server serializes attribution through camelCase aliases, so camelCase
 * is the shape on the wire. Read the snake_case spelling as a fallback, the
 * same hedge the actor branch already makes, so a payload dumped without
 * aliases still resolves instead of silently losing the creator.
 */
export function sharedResourceAttribution(resource?: { attribution?: Attribution | null } | null) {
  const attribution = resource?.attribution;
  if (!attribution) return null;
  const createdBy = actorLabel(attribution.createdBy ?? attribution.created_by);
  const lastModifiedBy = actorLabel(
    attribution.lastModifiedBy ?? attribution.last_modified_by,
  );
  const lastModifiedAt = attribution.lastModifiedAt || attribution.last_modified_at || null;
  if (!createdBy && !lastModifiedBy) return null;
  return { createdBy, lastModifiedBy, lastModifiedAt };
}
