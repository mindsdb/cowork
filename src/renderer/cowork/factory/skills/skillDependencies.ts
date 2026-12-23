import { useCallback, useEffect, useState } from 'react';
import {
  FACTORY_SESSION_SKILLS_PATH, FACTORY_SKILL_DEPENDENCIES_PATH, SKILL_DEPENDENCIES_MARKER, SKILL_LAYERS,
  type FactorySessionSkills, type FactorySkillPreview, type FlowAgent, type WorkKind, type StartHarness,
} from '../../../../shared/factory-contract';
import { refusedSkill } from '../../../../shared/factory-launch';
import type { RefusedSkill } from '../../../../shared/factory-contract';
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

export function parseSkillPreview(value: unknown): FactorySkillPreview {
  const data = record(value);
  const refusal = data.refusal === null ? null : record(data.refusal);
  const revision = data.warning_revision;
  if (revision != null && (typeof revision !== 'string' || !/^[0-9a-f]{64}$/.test(revision))) throw new MalformedBody();
  return {
    ...(revision !== undefined && { warning_revision: revision }),
    roots: list(data.roots, text),
    skills: list(data.skills, node => ({ ...pin(node), version: nullableText(record(node).version), requires: list(record(node).requires, text) })),
    warnings: list(data.warnings, value => {
      const warning = record(value);
      return { code: oneOf(['skill_disabled', 'skill_depth', 'skill_entry_budget', 'skill_catalog_budget', 'skill_step_invalid', 'skill_step_reserved'] as const, warning.code),
        name: text(warning.name), parent: nullableText(warning.parent) };
    }),
    refusal: refusal && { code: oneOf(['skill_missing', 'skill_cycle'] as const, refusal.code),
      name: text(refusal.name), chain: list(refusal.chain, text) },
  };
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
  signal: AbortSignal = new AbortController().signal): Promise<FactorySkillPreview> {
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
