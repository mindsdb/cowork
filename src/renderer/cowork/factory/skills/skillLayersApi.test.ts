import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import type { SkillSourceUpdate } from '../../../../shared/factory-contract';
import { FactoryReadFailed } from '../factoryRead';
import { MalformedBody } from '../health/parseHelpers';
import {
  AUTH_ANSWER, AUTH_PROJECT_ID, BILLING_ANSWER, BUILT_IN, LAYERS, TEAM, TEAM_UNAVAILABLE, YOURS, layersFor,
} from './skillLayerFixtures';
import { parseSkillLayers, parseSkillSourceUpdate, readSkillLayers, readSkillSourceUpdate } from './skillLayersApi';

vi.mock('../../api', () => ({ BASE: '/api/v1', authFetch: vi.fn() }));

const signal = new AbortController().signal;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const UPDATE: SkillSourceUpdate = {
  source_id: 'src/3f9a 1c2e', name: 'factory-skills', applied_revision: '9f1c2ab4d7e0', available_revision: '0b7d6e5f4a3c',
  patch: 'diff --git a/skills/kickoff-ticket/SKILL.md b/skills/kickoff-ticket/SKILL.md\n', truncated: false,
};

beforeEach(() => vi.mocked(authFetch).mockReset());

describe('readSkillLayers', () => {
  it("reads every Project's layers with no project_id, and takes each state the sidecar answers", async () => {
    vi.mocked(authFetch).mockResolvedValue(json(LAYERS));
    await expect(readSkillLayers(null, signal)).resolves.toEqual(LAYERS);
    expect(vi.mocked(authFetch).mock.calls[0][0]).toBe('/api/v1/factory/skill-layers');
  });

  it("reads one Project's layers by its id", async () => {
    vi.mocked(authFetch).mockResolvedValue(json(layersFor(AUTH_ANSWER)));
    await expect(readSkillLayers(AUTH_PROJECT_ID, signal)).resolves.toEqual(layersFor(AUTH_ANSWER));
    expect(vi.mocked(authFetch).mock.calls[0][0]).toBe(`/api/v1/factory/skill-layers?project_id=${AUTH_PROJECT_ID}`);
  });

  it.each([
    ['another Project', layersFor(BILLING_ANSWER)],
    ['two Projects', LAYERS],
    ['no Project', { ...LAYERS, projects: [] }],
  ])("refuses an answer for one Project that names %s, so no label shows another Project's layers", (_label, body) => {
    expect(() => parseSkillLayers(body, AUTH_PROJECT_ID)).toThrow(MalformedBody);
  });

  it.each([[404], [403], [500]])('throws FactoryReadFailed on a %i', async (status) => {
    vi.mocked(authFetch).mockResolvedValue(json({ detail: status === 404 ? 'project_not_found' : 'nope' }, status));
    const read = readSkillLayers(AUTH_PROJECT_ID, signal);
    await expect(read).rejects.toBeInstanceOf(FactoryReadFailed);
    await expect(read).rejects.toThrow(String(status));
  });

  const withSkill = (state: unknown) => ({ ...LAYERS, default: { ...LAYERS.default, skills: { ...LAYERS.default.skills, feature: state } } });
  const withAnswer = (answer: unknown) => ({ ...LAYERS, projects: [answer] });
  const kindsWithoutFeature = Object.fromEntries(Object.entries(LAYERS.kinds).filter(([kind]) => kind !== 'feature'));
  it.each([
    ['a layer this build doesn\'t know', withSkill({ ...YOURS, layer: 'org' })],
    ['a state this build doesn\'t know', withSkill({ ...YOURS, state: 'stale' })],
    ['a replaced layer this build doesn\'t know', withSkill({ ...YOURS, replaced: ['org', 'built_in'] })],
    ['replaced that is no list', withSkill({ ...YOURS, replaced: 'built_in' })],
    ['a version that is no string', withSkill({ ...BUILT_IN, version: 3 })],
    ['a team winner with no source id', withSkill({ ...TEAM, source_id: null })],
    ['a team winner with no source name', withSkill({ ...TEAM, source_name: null })],
    ['a winner of another layer that names a source', withSkill({ ...YOURS, source_id: 'src_1', source_name: 'factory-skills' })],
    ['a team skill that can\'t be read and names no source', withSkill({ ...TEAM_UNAVAILABLE, source_name: null })],
    ['a skill of another layer that can\'t be read and names a source', withSkill({ state: 'unavailable', layer: 'yours', source_name: 'x' })],
    ['a kinds map that lacks a kind', { ...LAYERS, kinds: kindsWithoutFeature }],
    ['a kinds map with a kind this build doesn\'t know', { ...LAYERS, kinds: { ...LAYERS.kinds, research: 'research' } }],
    ['an agents map with an empty slug', { ...LAYERS, agents: { ...LAYERS.agents, build: '' } }],
    ['a default that names a Project', { ...LAYERS, default: { ...LAYERS.default, project_id: AUTH_PROJECT_ID } }],
    ['a Project with no id', withAnswer({ ...AUTH_ANSWER, project_id: null })],
    ['a Project with no name', withAnswer({ ...AUTH_ANSWER, project_name: null })],
    ['an error this build doesn\'t know', withAnswer({ ...AUTH_ANSWER, error: 'catalog_gone', skills: {} })],
    ['an error beside skills', withAnswer({ ...AUTH_ANSWER, error: 'team_sources_unreadable' })],
    ['skills that are no map', withAnswer({ ...AUTH_ANSWER, skills: [] })],
    ['projects that are no list', { ...LAYERS, projects: AUTH_ANSWER }],
  ])('refuses an answer with %s', (_label, body) => {
    expect(() => parseSkillLayers(body, null)).toThrow(MalformedBody);
  });

  it('keeps a slug the JSON spells __proto__ as an entry of its own', () => {
    const body = JSON.parse(JSON.stringify(LAYERS).replace('"feature":{"state"', '"__proto__":{"state"'));
    const answer = parseSkillLayers(body, null).default;
    expect(Object.getPrototypeOf(answer.skills)).toBe(Object.prototype);
    expect(Object.hasOwn(answer.skills, '__proto__')).toBe(true);
  });
});

describe('readSkillSourceUpdate', () => {
  it("reads a source's update, its id encoded as one path segment", async () => {
    vi.mocked(authFetch).mockResolvedValue(json(UPDATE));
    await expect(readSkillSourceUpdate(UPDATE.source_id, signal)).resolves.toEqual({ kind: 'update', update: UPDATE });
    expect(vi.mocked(authFetch).mock.calls[0][0]).toBe('/api/v1/factory/skill-sources/src%2F3f9a%201c2e/update');
  });

  it("reads a cut diff, and an empty one when there's no update", () => {
    expect(parseSkillSourceUpdate({ ...UPDATE, truncated: true }, UPDATE.source_id).truncated).toBe(true);
    const current = { ...UPDATE, available_revision: UPDATE.applied_revision, patch: '' };
    expect(parseSkillSourceUpdate(current, UPDATE.source_id)).toEqual(current);
  });

  it.each([
    [404, 'skill_source_not_found', 'skill_source_not_found'],
    [409, 'skill_source_unavailable', 'skill_source_unavailable'],
    [409, 'team_sources_unreadable', 'team_sources_unreadable'],
  ])('answers a %i %s as that refusal', async (status, detail, refusal) => {
    vi.mocked(authFetch).mockResolvedValue(json({ detail }, status));
    await expect(readSkillSourceUpdate(UPDATE.source_id, signal)).resolves.toEqual({ kind: 'refused', refusal });
  });

  it.each([
    ['a 409 that names another reason', json({ detail: 'go_used' }, 409)],
    ['a 409 that names no reason', new Response('conflict', { status: 409 })],
    ['a 500', json({ detail: 'skill_source_unavailable' }, 500)],
  ])('rejects %s', async (_label, response) => {
    vi.mocked(authFetch).mockResolvedValue(response);
    await expect(readSkillSourceUpdate(UPDATE.source_id, signal)).rejects.toBeInstanceOf(FactoryReadFailed);
  });

  it.each([
    ['another source', { ...UPDATE, source_id: 'src_other' }],
    ['no applied revision', { ...UPDATE, applied_revision: '' }],
    ['no available revision', { ...UPDATE, available_revision: null }],
    ['a patch that is no string', { ...UPDATE, patch: null }],
    ['a cut flag that is no boolean', { ...UPDATE, truncated: 'no' }],
    ['no name', { ...UPDATE, name: undefined }],
  ])('rejects an answer about %s', async (_label, body) => {
    vi.mocked(authFetch).mockResolvedValue(json(body));
    await expect(readSkillSourceUpdate(UPDATE.source_id, signal)).rejects.toBeInstanceOf(MalformedBody);
  });
});
