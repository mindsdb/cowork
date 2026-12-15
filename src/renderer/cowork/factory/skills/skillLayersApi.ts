/*
 * The Factory's two skill layer reads on the sidecar (cowork-server's
 * cowork/factory/skill_layer_routes.py): which layer each Factory skill
 * comes from, for a new Project and for each Project, and what a team Git
 * skill source's fetched update changes. Both are GETs through
 * readFactoryRoute's bound. Each answer is checked field by field against
 * the contract: a field out of shape, or a layer or state this build
 * doesn't know, throws MalformedBody.
 */
import {
  FACTORY_SKILL_LAYERS_PATH, FLOW_AGENTS, SKILL_LAYER_STATES, SKILL_LAYERS, TEAM_SOURCES_UNREADABLE, WORK_KINDS,
  skillSourceUpdatePath,
  type FactorySkillLayers, type SkillLayerAnswer, type SkillLayerState, type SkillSourceUpdate,
  type SkillSourceUpdateRefusal,
} from '../../../../shared/factory-contract';
import { underBase } from '../contractRoute';
import { FactoryReadFailed, readFactoryRoute } from '../factoryRead';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

const SKILL_LAYERS_ROUTE = underBase(FACTORY_SKILL_LAYERS_PATH);

/* Any string, the empty one included. */
function string(value: unknown): string {
  if (typeof value !== 'string') throw new MalformedBody();
  return value;
}

function nullableString(value: unknown): string | null {
  return value === null ? null : string(value);
}

/* A map whose keys are exactly `keys`, each to a non-empty string, such as
   each kind of work's skill slug. */
function slugMap<K extends string>(keys: readonly K[], value: unknown): Record<K, string> {
  const body = record(value);
  if (Object.keys(body).length !== keys.length) throw new MalformedBody();
  const entries = keys.map((key) => {
    if (!Object.hasOwn(body, key)) throw new MalformedBody();
    return [key, text(body[key])] as const;
  });
  /* Every key of `keys` is in `entries`, checked above. */
  return Object.fromEntries(entries) as Record<K, string>;
}

/* One name's state. A team skill names its source and a skill of any other
   layer names none, as the sidecar's LayerCandidate and SkillUnavailable
   require, so a body that breaks that is out of shape. */
function layerState(value: unknown): SkillLayerState {
  const body = record(value);
  const layer = oneOf(SKILL_LAYERS, body.layer);
  if (oneOf(SKILL_LAYER_STATES, body.state) === 'unavailable') {
    if (layer === 'team') return { state: 'unavailable', layer, source_name: string(body.source_name) };
    if (body.source_name !== null) throw new MalformedBody();
    return { state: 'unavailable', layer, source_name: null };
  }
  if (!Array.isArray(body.replaced)) throw new MalformedBody();
  const fields = {
    state: 'resolved',
    version: nullableString(body.version),
    replaced: body.replaced.map((entry: unknown) => oneOf(SKILL_LAYERS, entry)),
  } as const;
  if (layer === 'team') return { ...fields, layer, source_id: text(body.source_id), source_name: string(body.source_name) };
  if (body.source_id !== null || body.source_name !== null) throw new MalformedBody();
  return { ...fields, layer, source_id: null, source_name: null };
}

/* One Project's answer, or with `isDefault` the answer a new Project gets,
   which names no Project. An answer whose team sources can't be read holds
   no skills. */
function layerAnswer(value: unknown, isDefault: boolean): SkillLayerAnswer {
  const body = record(value);
  if (isDefault && (body.project_id !== null || body.project_name !== null)) throw new MalformedBody();
  const error = body.error === null ? null : oneOf([TEAM_SOURCES_UNREADABLE], body.error);
  const skills = Object.fromEntries(Object.entries(record(body.skills)).map(([slug, state]) => [slug, layerState(state)]));
  if (error !== null && Object.keys(skills).length > 0) throw new MalformedBody();
  return {
    project_id: isDefault ? null : text(body.project_id),
    project_name: isDefault ? null : string(body.project_name),
    error,
    skills,
  };
}

/* The answer to a read for `projectId`, or with null for every Project. An
   answer for one Project that names another, or more than one, is out of
   shape, so no label ever shows another Project's layers. */
export function parseSkillLayers(value: unknown, projectId: string | null): FactorySkillLayers {
  const body = record(value);
  if (!Array.isArray(body.projects)) throw new MalformedBody();
  const projects = body.projects.map((entry: unknown) => layerAnswer(entry, false));
  if (projectId !== null && (projects.length !== 1 || projects[0].project_id !== projectId)) throw new MalformedBody();
  /* The kinds and agents must match this build's exactly, on purpose: a
     sidecar with another set is another version, and the skill-layers marker
     (servesFactoryApiMarker) keeps a mismatched pair from reading at all. */
  return {
    kinds: slugMap(WORK_KINDS, body.kinds),
    agents: slugMap(FLOW_AGENTS, body.agents),
    default: layerAnswer(body.default, true),
    projects,
  };
}

/* Each Factory skill's layer for a new Project, and for `projectId` alone or,
   with null, for every Project the person sees. A 404, which names a Project
   the person doesn't see or a sidecar without the route, throws
   FactoryReadFailed('404'), as every other refusal does, such as the 403 of
   an org-mode sidecar. */
export async function readSkillLayers(projectId: string | null, signal: AbortSignal): Promise<FactorySkillLayers> {
  const route = projectId === null ? SKILL_LAYERS_ROUTE : SKILL_LAYERS_ROUTE + '?project_id=' + encodeURIComponent(projectId);
  const read = await readFactoryRoute(route, signal);
  if (read.kind === 'missing') throw new FactoryReadFailed('404');
  return parseSkillLayers(read.body, projectId);
}

/* An update read's answer for `sourceId`. An answer about another source is
   out of shape. */
export function parseSkillSourceUpdate(value: unknown, sourceId: string): SkillSourceUpdate {
  const body = record(value);
  if (body.source_id !== sourceId || typeof body.truncated !== 'boolean') throw new MalformedBody();
  return {
    source_id: sourceId,
    name: string(body.name),
    applied_revision: text(body.applied_revision),
    available_revision: text(body.available_revision),
    patch: string(body.patch),
    truncated: body.truncated,
  };
}

/* The update read's outcome: the source's update, or the refusal the sidecar
   named, so a caller can say what to fix. */
export type SkillSourceUpdateRead =
  | { readonly kind: 'update'; readonly update: SkillSourceUpdate }
  | { readonly kind: 'refused'; readonly refusal: SkillSourceUpdateRefusal };

/* The reason a 409 names, when it is one of the update read's two. */
function conflictRefusal(error: unknown): SkillSourceUpdateRefusal | null {
  if (!(error instanceof FactoryReadFailed) || error.message !== '409') return null;
  if (error.detail === 'skill_source_unavailable' || error.detail === TEAM_SOURCES_UNREADABLE) return error.detail;
  return null;
}

/* What a team source's fetched revision changes from the one its Projects
   read. Callers read it only on a sidecar whose Factory API serves the
   route, so a 404 is skill_source_not_found. A 409 that names neither of its
   reasons, any other refusal, a failed request and a body out of shape
   reject. */
export async function readSkillSourceUpdate(sourceId: string, signal: AbortSignal): Promise<SkillSourceUpdateRead> {
  try {
    const read = await readFactoryRoute(underBase(skillSourceUpdatePath(sourceId)), signal);
    if (read.kind === 'missing') return { kind: 'refused', refusal: 'skill_source_not_found' };
    return { kind: 'update', update: parseSkillSourceUpdate(read.body, sourceId) };
  } catch (error) {
    const refusal = conflictRefusal(error);
    if (refusal) return { kind: 'refused', refusal };
    throw error;
  }
}
