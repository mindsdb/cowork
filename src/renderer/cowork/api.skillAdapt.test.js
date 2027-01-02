import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../platform/host', () => ({
  host: { getApiOrigin: () => 'http://127.0.0.1:26866', getAccessToken: vi.fn(async () => null), isWeb: false },
}));

import { adaptSkill, fetchSkillUpdate, keepMySkill, resetSkill } from './api';
import { ADAPT_THIN_HEADER } from './lib/skillAdaptContract';

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

const ROUTE = 'http://127.0.0.1:26866/api/v1/skills/cowork-factory%3Akickoff-ticket';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('adapting a Factory built-in', () => {
  it('POSTs the form and the body to the adapt route, encoding a prefixed label', async () => {
    const declarative = `${ADAPT_THIN_HEADER}\n\n- Skip the plan review.`;
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes({ label: 'kickoff-ticket' }));

    const saved = await adaptSkill('cowork-factory:kickoff-ticket', { form: 'thin', declarative });

    expect(saved).toEqual({ label: 'kickoff-ticket' });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(`${ROUTE}/adapt`);
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ form: 'thin', declarative });
  });

  it("surfaces the server's refusal of a thin body without its first line", async () => {
    const refusal = 'A thin adaptation starts with its first line.';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes({ detail: refusal }, 422));

    const err = await adaptSkill('kickoff-ticket', { form: 'thin', declarative: '- Skip it.' }).catch((e) => e);

    expect(err.message).toBe(refusal);
    expect(err.status).toBe(422);
  });

  it("names the code of a refusal the route sends only in X-MindsHub-Error-Code, beside the body's sentence", async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ detail: 'The clone is gone.' }), {
      status: 409, headers: { 'Content-Type': 'application/json', 'X-MindsHub-Error-Code': 'team_skill_unavailable' },
    }));

    const err = await adaptSkill('deploy-check', { form: 'copy', declarative: 'Run.', teamItemId: 'src_1:deploy-check/SKILL.md' })
      .catch((e) => e);

    expect(err.message).toBe('The clone is gone.');
    expect([err.status, err.code, err.header_code]).toEqual([409, null, 'team_skill_unavailable']);
  });

  it("keeps the body's own code apart from the header's", async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ detail: { message: 'No.', code: 'body_code' } }), {
      status: 409, headers: { 'Content-Type': 'application/json', 'X-MindsHub-Error-Code': 'header_code' },
    }));

    const err = await adaptSkill('deploy-check', { form: 'copy', declarative: 'Run.' }).catch((e) => e);

    expect([err.code, err.header_code]).toEqual(['body_code', 'header_code']);
  });

  it('forwards only the named Factory references and preserves an explicit empty or inherited value', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes({ label: 'kickoff-ticket' }));
    await adaptSkill('kickoff-ticket', { form: 'copy', declarative: 'Build.', factoryAgents: null, factoryRequires: '', factorySteps: 'design: Design (stop)',
      factoryStepsStartWork: 'risks: Risks', factoryStepsBuild: null, factoryStepsReview: '', metadata: { 'cowork.builtin': 'feature' } });
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ form: 'copy', declarative: 'Build.', factoryAgents: null, factoryRequires: '', factorySteps: 'design: Design (stop)',
      factoryStepsStartWork: 'risks: Risks', factoryStepsBuild: null, factoryStepsReview: '' });
  });

  it.each([
    ['resetSkill', resetSkill, 'reset'],
    ['keepMySkill', keepMySkill, 'keep-mine'],
  ])('%s POSTs to the skill\'s %s route', async (_name, write, route) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes({ label: 'kickoff-ticket' }));

    await write('cowork-factory:kickoff-ticket');

    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(`${ROUTE}/${route}`);
    expect(options.method).toBe('POST');
  });

  it('reads the update from the skill\'s update route', async () => {
    const answer = { diff: null, current: 'Run the tests twice.' };
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonRes(answer));

    expect(await fetchSkillUpdate('cowork-factory:kickoff-ticket')).toEqual(answer);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe(`${ROUTE}/update`);
    expect(options.method).toBeUndefined();
  });
});
