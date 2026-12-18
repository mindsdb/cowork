import { host } from '../../platform/host';
import i18n from '../../lib/i18n';

const tr = (key, vars) => i18n.t(`messages.sharedResourceAccess.${key}`, { ns: 'projects', ...vars });

/**
 * Shared-resource capabilities are server decisions. Hosted Cowork fails
 * closed when a response does not carry them; desktop keeps its historical
 * local-owner behaviour so older loopback servers remain usable.
 */
export function canUseSharedResource(resource, capability, isWeb = host.isWeb) {
  const decision = resource?.capabilities?.[capability];
  if (typeof decision === 'boolean') return decision;
  return !isWeb;
}

/** Older servers have no selective shares; their existing projects remain runnable. */
export function canRunProject(project) {
  return !project?.shared && project?.capabilities?.canRun !== false;
}

/**
 * Whether the caller may add, change or delete a project's files: false for a
 * viewer of a shared project (ENG-5283). Older servers send no
 * `canWriteFiles`, and their projects stay writable.
 */
export function canWriteProjectFiles(project) {
  return project?.capabilities?.canWriteFiles !== false;
}

/**
 * Desktop historically treats both default project names as system-owned.
 * Cowork Cloud has one immutable project, `general`; a hosted project named
 * `default` is an ordinary user-created project whose server capabilities
 * remain authoritative.
 */
export function isReservedProjectName(name, isWeb = host.isWeb) {
  return name === 'general' || (!isWeb && name === 'default');
}

/**
 * The caller's default project. In MindsHub mode that is their own General,
 * which the server flags `is_default` and names `_general-<id>`; the org's
 * shared `general` is not it. Elsewhere it is the `general` row.
 */
export function findDefaultProject(projects) {
  const list = Array.isArray(projects) ? projects : [];
  return list.find((p) => p?.is_default) || list.find((p) => p?.name === 'general') || null;
}

/** Whether a project is a General (the caller's own or the org's): never renamed, deleted or shared. */
export function isReservedProject(project) {
  return Boolean(project && (project.is_default || isReservedProjectName(project.name)));
}

/** Stands in for an actor the server identified but deliberately did not name. */
export const OTHER_ACTOR_LABEL = 'Another member';
export const otherActorLabel = () => tr('otherActor');

/** A MindsHub person's name (or email) once known, else `fallback`
    ("Another member" unless given): the owner on a "Shared by …" line. */
export function ownerDisplayName(person, fallback = otherActorLabel()) {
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
export function actorLabel(actor) {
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
export function sharedResourceAttribution(resource) {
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
