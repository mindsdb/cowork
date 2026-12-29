/*
 * The stages of each kind of work, with the skill and the steps each one
 * runs, and the person's changes to them. Every answer is the whole list
 * again, because a change to one kind changes how many kinds share a skill.
 */
import {
  FACTORY_KIND_STAGES_PATH, FLOW_AGENTS, KIND_LOCKS, SKILL_LAYERS, STAGE_LOCKS, STAGE_SKILL_STATES, WORK_KINDS,
  type FactoryKindStages, type FlowAgent, type KindStage, type KindStages, type KindStageStep, type KindStageWrite,
  type KindVersion, type StageSkill, type WorkKind,
} from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { readRefusalObject } from '../../lib/httpRefusal';
import { FactoryReadFailed, factoryRouteUrl } from '../factoryRead';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

function list<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(parse);
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new MalformedBody();
  return value;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new MalformedBody();
  return value;
}

function optional<T>(value: unknown, parse: (item: unknown) => T): T | null {
  return value === null ? null : parse(value);
}

function stageSkill(value: unknown): StageSkill {
  const skill = record(value);
  return {
    name: text(skill.name), state: oneOf(STAGE_SKILL_STATES, skill.state),
    layer: optional(skill.layer, layer => oneOf(SKILL_LAYERS, layer)), source_name: optional(skill.source_name, text),
    replaced: list(skill.replaced, layer => oneOf(SKILL_LAYERS, layer)),
  };
}

function step(value: unknown): KindStageStep {
  const body = record(value);
  return { id: text(body.id), label: optional(body.label, text), kind: oneOf(['work', 'stop'] as const, body.kind) };
}

function stage(value: unknown): KindStage {
  const body = record(value);
  return {
    flow_agent: oneOf(FLOW_AGENTS, body.flow_agent), skill: stageSkill(body.skill), factory_skill: text(body.factory_skill),
    steps: list(body.steps, step), slots: list(body.slots, count),
    rename_steps: list(body.rename_steps, text), remove_steps: list(body.remove_steps, text),
    steps_from_kind: flag(body.steps_from_kind), steps_are_mine: flag(body.steps_are_mine),
    steps_below: oneOf(['stage_skill', 'team'] as const, body.steps_below), shared_kinds: count(body.shared_kinds),
    steps_invalid: flag(body.steps_invalid), steps_lock: optional(body.steps_lock, lock => oneOf(STAGE_LOCKS, lock)),
    skill_lock: optional(body.skill_lock, lock => oneOf(['managed'] as const, lock)),
    send_back_to: optional(body.send_back_to, agent => oneOf(FLOW_AGENTS, agent)),
  };
}

function version(value: unknown): KindVersion {
  const body = record(value);
  return {
    form: oneOf(['thin', 'copy'] as const, body.form), has_text: flag(body.has_text),
    applies: oneOf(['yes', 'off', 'other_projects', 'managed'] as const, body.applies),
  };
}

function kindStages(value: unknown): KindStages {
  const body = record(value);
  return {
    work_kind: oneOf(WORK_KINDS, body.work_kind), skill: stageSkill(body.skill), version: optional(body.version, version),
    lock: optional(body.lock, lock => oneOf(KIND_LOCKS, lock)), stages: list(body.stages, stage),
  };
}

export function parseKindStages(value: unknown): FactoryKindStages {
  const body = record(value);
  return { project_id: optional(body.project_id, text), kinds: list(body.kinds, kindStages) };
}

/* The refusal's code: the body's string detail, as every refusal of these
   routes sends it. */
async function refusal(response: Response): Promise<FactoryReadFailed> {
  const detail = readRefusalObject(await response.text().catch(() => ''))?.detail;
  return new FactoryReadFailed(String(response.status), response.status, typeof detail === 'string' ? detail : null);
}

async function request(path: string, projectId: string | null, init: RequestInit): Promise<FactoryKindStages> {
  const target = factoryRouteUrl(FACTORY_KIND_STAGES_PATH + path);
  if (projectId) target.searchParams.set('project_id', projectId);
  const response = await authFetch(target.href, init);
  if (!response.ok) throw await refusal(response);
  return parseKindStages(await response.json());
}

export function readKindStages(projectId: string | null, signal: AbortSignal): Promise<FactoryKindStages> {
  return request('', projectId, { signal });
}

export function saveKindStage(projectId: string | null, kind: WorkKind, agent: FlowAgent, write: KindStageWrite): Promise<FactoryKindStages> {
  return request(`/${kind}/${agent}`, projectId, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(write),
  });
}

/* Brings back Factory's picks of the row for `projectId`, and deletes the
   person's version of the kind's skill in every Project. */
export function resetKindStages(projectId: string | null, kind: WorkKind): Promise<FactoryKindStages> {
  return request(`/${kind}/reset`, projectId, { method: 'POST' });
}
