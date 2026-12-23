import { useCallback, useEffect, useState } from 'react';
import {
  FACTORY_SESSION_SKILLS_PATH, FACTORY_SKILL_DEPENDENCIES_PATH, SKILL_DEPENDENCIES_MARKER, SKILL_LAYERS, WORK_KINDS, isOneOf,
  type FactorySessionSkills, type FactorySkillPreview, type FlowAgent, type WorkKind, type StartHarness,
} from '../../../../shared/factory-contract';
import { refusedSkill } from '../../../../shared/factory-launch';
import type { RefusedSkill } from '../../../../shared/factory-contract';
import { builtinSkillName } from '../../lib/skillAdaptContract';
import { flowFor } from '../flow';
import { underBase } from '../contractRoute';
import { FactoryReadFailed, readFactoryRoute } from '../factoryRead';
import { servesFactoryApiMarker } from '../factoryVersion';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';
import { readFactoryVersion, useFactoryVersion } from '../useFactoryVersion';

function list<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(parse);
}
const nullableText = (value: unknown) => value === null ? null : text(value);

function string(value: unknown): string {
  if (typeof value !== 'string') throw new MalformedBody();
  return value;
}

function pin(value: unknown) {
  const s = record(value);
  return { name: text(s.name), layer: oneOf(SKILL_LAYERS, s.layer), source_name: string(s.source_name), replaced: list(s.replaced, layer => oneOf(SKILL_LAYERS, layer)) };
}

/* A warning as the sidecar sent it, whose code a newer sidecar can have added. */
interface SentSkillWarning {
  readonly code: string;
  readonly name: string;
  readonly parent: string | null;
  readonly reason?: string | null;
}

/* The preview as this build reads it: the contract's, with each warning whose code it doesn't know kept apart, so
   that one never fails the read. */
export interface SkillPreview extends FactorySkillPreview {
  readonly unknown_warnings?: readonly SentSkillWarning[];
}

type SkillWarning = FactorySkillPreview['warnings'][number];

const SKILL_WARNING_CODES = [
  'skill_disabled', 'skill_depth', 'skill_entry_budget', 'skill_catalog_budget', 'skill_step_invalid', 'skill_stop_reserved',
  'skill_step_reserved', 'skill_steps_unused',
] as const satisfies readonly SkillWarning['code'][];

function isKnownWarning(warning: SentSkillWarning): warning is SkillWarning {
  return isOneOf(SKILL_WARNING_CODES, warning.code);
}

export function parseSkillPreview(value: unknown): SkillPreview {
  const data = record(value);
  const refusal = data.refusal === null ? null : record(data.refusal);
  const revision = data.warning_revision;
  if (revision != null && (typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision))) throw new MalformedBody();
  const warnings = list(data.warnings, (value): SentSkillWarning => {
    const warning = record(value);
    return { code: text(warning.code), name: text(warning.name), parent: nullableText(warning.parent),
      ...(warning.reason != null && { reason: text(warning.reason) }) };
  });
  const unknown = warnings.filter(warning => !isKnownWarning(warning));
  return {
    ...(revision !== undefined && { warning_revision: revision }),
    roots: list(data.roots, text),
    skills: list(data.skills, node => ({ ...pin(node), version: nullableText(record(node).version), requires: list(record(node).requires, text) })),
    warnings: warnings.filter(isKnownWarning),
    ...(unknown.length > 0 && { unknown_warnings: unknown }),
    refusal: refusal && { code: oneOf(['skill_missing', 'skill_cycle'] as const, refusal.code),
      name: text(refusal.name), chain: list(refusal.chain, text) },
  };
}

/* The codes of StepsError in cowork-server's cowork/factory/stage_steps.py: why a skill's step declaration can't be
   used. A launch's warning carries one as its `reason`, and a refused save as its detail's `type`. */
const STEPS_ERROR_CODES = ['id', 'label', 'marker', 'repeated', 'too_long', 'too_many', 'one_line', 'order', 'reserved'] as const;
const STEPS_REFUSAL_PREFIX = 'stage_steps_';

/* The factorySkills key of the sentence for a StepsError code, or null for a code this build doesn't know. */
export function stepsReasonKey(code: string | null | undefined): string | null {
  return isOneOf(STEPS_ERROR_CODES, code) ? 'dependencies.stepsReasons.' + code : null;
}

/* The same for the `type` of a refused save's 422 detail. */
export function refusedStepsReasonKey(type: unknown): string | null {
  return typeof type === 'string' && type.startsWith(STEPS_REFUSAL_PREFIX) ? stepsReasonKey(type.slice(STEPS_REFUSAL_PREFIX.length)) : null;
}

/* The built-in skills whose steps no agent reads: each kind of work's own skill, which only picks the agents, and the
   skills of the Debug, PR review and Answer agents, whose steps are Factory's alone. PR review's shares its kind's
   name. KIND_SKILLS and AGENT_SKILLS in cowork-server's cowork/factory/starter_skills.py name them. */
const SKILLS_WITHOUT_STEPS: ReadonlySet<string> = new Set([
  ...WORK_KINDS.map(kind => kind.replaceAll('_', '-')), 'find-and-fix', 'answer-question',
]);

/* Whether the skill `label` can declare stage steps. A skill of any other name can, since the skill of a kind of work
   can give it to Plan, Build or Review. */
export function takesStageSteps(label: string): boolean {
  return !SKILLS_WITHOUT_STEPS.has(builtinSkillName(label.trim()));
}

const STAGE_STEPS_KEY = 'cowork.steps';

/* The step declaration in a SKILL.md's frontmatter, read as the sidecar reads it: from `metadata`, else from the top
   level, with an empty value as an empty declaration. Null when the file declares none, or when its frontmatter is no
   YAML, which the sidecar refuses to copy. A repeated key takes its last value, as it does there. */
export async function declaredStageSteps(markdown: string): Promise<string | null> {
  const closing = markdown.startsWith('---\n') ? markdown.indexOf('\n---', 4) : -1;
  if (closing < 0) return null;
  const { load } = await import('js-yaml');
  try {
    const fields = record(load(markdown.slice(4, closing), { json: true }));
    const metadata = fields.metadata == null ? {} : record(fields.metadata);
    const declared = Object.hasOwn(metadata, STAGE_STEPS_KEY) ? metadata[STAGE_STEPS_KEY] : fields[STAGE_STEPS_KEY];
    return declared === undefined ? null : String(declared ?? '').trim();
  } catch {
    return null;
  }
}

function parseSessionSkills(value: unknown): FactorySessionSkills {
  return { skills: list(record(value).skills, value => ({ ...pin(value), version: string(record(value).version) })) };
}

export function useSkillDependenciesSupported(enabled = true) {
  const { result } = useFactoryVersion({ enabled });
  return enabled && servesFactoryApiMarker(result, SKILL_DEPENDENCIES_MARKER);
}

type Read<T> = { status: 'unsupported' | 'loading' } | { status: 'failed'; unavailable?: RefusedSkill | null } | { status: 'ready'; value: T };

/* A read belongs to its exact Project, kind, agent and harness, or to its pinned session.
   A late answer from a previous selection must never allow this launch or label another session. */
function useSkillRead<T>(route: string | null, readNow: (signal: AbortSignal) => Promise<T>, refreshOnFocus: boolean, revision: number | string = 0) {
  const { result: version } = useFactoryVersion({ enabled: route !== null });
  const supported = route !== null && servesFactoryApiMarker(version, SKILL_DEPENDENCIES_MARKER);
  const [state, setState] = useState<{ route: string; revision: number | string; read: Read<T> } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => setAttempt(n => n + 1), []);
  useEffect(() => {
    if (!supported || !refreshOnFocus) return;
    window.addEventListener('focus', reload);
    window.addEventListener('anton:projects-changed', reload);
    return () => {
      window.removeEventListener('focus', reload);
      window.removeEventListener('anton:projects-changed', reload);
    };
  }, [supported, refreshOnFocus, reload]);
  useEffect(() => {
    if (!route || !supported) return;
    const controller = new AbortController();
    readNow(controller.signal).then(value => {
      if (!controller.signal.aborted) setState({ route, revision, read: { status: 'ready', value } });
    }, (error: unknown) => {
      const unavailable = error instanceof FactoryReadFailed && error.detail === 'skill_unavailable'
        ? { unavailable: error.headers && refusedSkill(error.headers) } : {};
      if (!controller.signal.aborted) setState({ route, revision, read: { status: 'failed', ...unavailable } });
    });
    return () => controller.abort();
  }, [route, supported, readNow, attempt, revision]);
  const read: Read<T> = route !== null && version === null ? { status: 'loading' }
    : !supported ? { status: 'unsupported' }
    : state && state.route === route && state.revision === revision ? state.read : { status: 'loading' };
  return { read, reload, readNow, supported };
}

async function readRoute<T>(route: string, parse: (value: unknown) => T, signal: AbortSignal) {
  const response = await readFactoryRoute(route, signal);
  if (response.kind === 'missing') throw new FactoryReadFailed('404');
  return parse(response.body);
}

function previewRoute(projectId: string | null, kind: WorkKind | null, agent: FlowAgent, harness: StartHarness | 'anton') {
  const params = new URLSearchParams({ flow_agent: agent, harness });
  if (projectId) params.set('project_id', projectId);
  if (kind) params.set('work_kind', kind);
  return underBase(FACTORY_SKILL_DEPENDENCIES_PATH) + '?' + params;
}

export function useSkillPreview(enabled: boolean, projectId: string | null, kind: WorkKind | null, agent: FlowAgent,
  harness: StartHarness | 'anton', revision = 0) {
  const route = previewRoute(projectId, kind, agent, harness);
  const read = useCallback((signal: AbortSignal) => readRoute(route, parseSkillPreview, signal), [route]);
  return useSkillRead(enabled ? route : null, read, true, revision);
}

/* Whether the sidecar serves skill dependencies, for a Start that no card
   sends, such as Auto's (useSkillDependenciesSupported). */
export async function skillDependenciesServed(): Promise<boolean> {
  return servesFactoryApiMarker(await readFactoryVersion(), SKILL_DEPENDENCIES_MARKER);
}

/* One read of the skill preview a Start's card reads (useSkillPreview), for
   a Start that no card sends. It throws where the card's read fails. */
export function readSkillPreview(projectId: string | null, kind: WorkKind | null, agent: FlowAgent, harness: StartHarness | 'anton',
  signal: AbortSignal = new AbortController().signal): Promise<SkillPreview> {
  return readRoute(previewRoute(projectId, kind, agent, harness), parseSkillPreview, signal);
}

export function useKindSkillTree(projectId: string | null, kind: WorkKind, revision: number) {
  const read = useCallback((signal: AbortSignal) => Promise.all(flowFor(kind).map(async agent => ({
    agent, preview: await readRoute(previewRoute(projectId, kind, agent, 'claude_code'), parseSkillPreview, signal),
  }))), [projectId, kind]);
  return useSkillRead(JSON.stringify([projectId, kind]), read, true, revision);
}

export function usePinnedSkills(sessionId: string, ended: boolean, launchSeq?: number) {
  const route = underBase(FACTORY_SESSION_SKILLS_PATH).replace('{session_id}', encodeURIComponent(sessionId));
  const read = useCallback((signal: AbortSignal) => readRoute(route, parseSessionSkills, signal), [route]);
  return useSkillRead(route, read, false, JSON.stringify([ended, launchSeq]));
}
