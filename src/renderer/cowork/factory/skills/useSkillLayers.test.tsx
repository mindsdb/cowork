import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { AUTH_ANSWER, AUTH_PROJECT_ID, BILLING_ANSWER, BILLING_PROJECT_ID, LAYERS, TEAM, layersFor } from './skillLayerFixtures';
import { useSkillLayers } from './useSkillLayers';

/* authFetch stands in for the transport, so the real version store, the
   real read and its parser run under the hook. */
vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1', SHORT_REQUEST_TIMEOUT_MS: 10_000 }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
/* A sidecar's version body: its markers and a digest of the right shape. */
const markers = (...names: string[]) => json({ factory_api_version: '0123456789ab', factory_api_markers: names });
const SERVES_LAYERS = ['factory-api-110', 'skill-layers'];

interface Routes {
  version?: () => Promise<Response>;
  layers?: (url: URL) => Promise<Response>;
}

/* Answers the version route and the skill layers route; any other request fails the test. */
function serve(routes: Routes = {}) {
  vi.mocked(authFetch).mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/v1/factory/version') {
      return routes.version ? routes.version() : markers(...SERVES_LAYERS);
    }
    if (url.pathname === '/api/v1/factory/skill-layers') {
      if (routes.layers) return routes.layers(url);
      const projectId = url.searchParams.get('project_id');
      return json(projectId === null ? LAYERS : layersFor(projectId === AUTH_PROJECT_ID ? AUTH_ANSWER : BILLING_ANSWER));
    }
    throw new Error('unexpected request ' + url.href);
  });
}

function layerReads(): string[] {
  return vi.mocked(authFetch).mock.calls.map(([input]) => new URL(String(input)))
    .filter((url) => url.pathname === '/api/v1/factory/skill-layers').map((url) => url.search);
}

beforeEach(() => { resetFactoryVersionStoreForTests(); });
afterEach(() => { vi.resetAllMocks(); });

it("reads every Project's layers once the Factory lists the skill-layers marker", async () => {
  serve();
  const hook = renderHook(() => useSkillLayers({ projectId: null, enabled: true }));
  await waitFor(() => expect(hook.result.current.load).toEqual({ status: 'ready', layers: LAYERS }));
  expect(layerReads()).toEqual(['']);
});

it('waits as loading while the version read runs, and reads the layers only after it', async () => {
  let answer: (response: Response) => void = () => {};
  serve({ version: () => new Promise((resolve) => { answer = resolve; }) });
  const hook = renderHook(() => useSkillLayers({ projectId: AUTH_PROJECT_ID, enabled: true }));
  expect(hook.result.current.load).toEqual({ status: 'loading' });
  expect(layerReads()).toEqual([]);
  act(() => answer(markers(...SERVES_LAYERS)));
  await waitFor(() => expect(hook.result.current.load).toEqual({ status: 'ready', layers: layersFor(AUTH_ANSWER) }));
  expect(layerReads()).toEqual([`?project_id=${AUTH_PROJECT_ID}`]);
});

it.each([
  ['no Factory routes', () => json({ detail: 'Not Found' }, 404)],
  ['no skill-layers marker', () => markers('factory-api-110')],
  ['an integer Factory API version, from before markers', () => json({ factory_api_version: 110 })],
  ['a failed version read', () => json({ detail: 'starting' }, 503)],
])('answers unavailable on a sidecar with %s, and never reads the layers', async (_label, version) => {
  serve({ version: async () => version() });
  const hook = renderHook(() => useSkillLayers({ projectId: null, enabled: true }));
  await waitFor(() => expect(hook.result.current.load).toEqual({ status: 'unavailable' }));
  expect(layerReads()).toEqual([]);
});

it('reads nothing and answers unavailable while not enabled', () => {
  serve();
  const hook = renderHook(() => useSkillLayers({ projectId: null, enabled: false }));
  expect(hook.result.current.load).toEqual({ status: 'unavailable' });
  expect(authFetch).not.toHaveBeenCalled();
});

it.each([
  ['a 404 for a Project the person doesn\'t see', () => json({ detail: 'project_not_found' }, 404)],
  ['the 403 of an org-mode sidecar', () => json({ detail: 'Forbidden' }, 403)],
  ['a 500', () => json({ detail: 'boom' }, 500)],
  ['a body out of shape', () => json({ ...LAYERS, default: null })],
  ['a request that fails', () => Promise.reject(new TypeError('Failed to fetch'))],
])('answers unavailable on %s', async (_label, layers) => {
  serve({ layers: async () => layers() });
  const hook = renderHook(() => useSkillLayers({ projectId: AUTH_PROJECT_ID, enabled: true }));
  await waitFor(() => expect(hook.result.current.load).toEqual({ status: 'unavailable' }));
});

it("reads again for a new Project and never shows the last Project's answer", async () => {
  let answerBilling: (response: Response) => void = () => {};
  serve({
    layers: async (url) => (url.searchParams.get('project_id') === AUTH_PROJECT_ID
      ? json(layersFor(AUTH_ANSWER))
      : new Promise((resolve) => { answerBilling = resolve; })),
  });
  const hook = renderHook(({ projectId }) => useSkillLayers({ projectId, enabled: true }), { initialProps: { projectId: AUTH_PROJECT_ID } });
  await waitFor(() => expect(hook.result.current.load.status).toBe('ready'));
  hook.rerender({ projectId: BILLING_PROJECT_ID });
  expect(hook.result.current.load).toEqual({ status: 'loading' });
  act(() => answerBilling(json(layersFor(BILLING_ANSWER))));
  await waitFor(() => expect(hook.result.current.load).toEqual({ status: 'ready', layers: layersFor(BILLING_ANSWER) }));
  expect(layerReads()).toEqual([`?project_id=${AUTH_PROJECT_ID}`, `?project_id=${BILLING_PROJECT_ID}`]);
});

it('reads again on reload and shows the new answer, as after a save changes a layer', async () => {
  const saved = layersFor({ ...AUTH_ANSWER, skills: { ...AUTH_ANSWER.skills, feature: TEAM } });
  const answers = [layersFor(AUTH_ANSWER), saved];
  serve({ layers: async () => json(answers.shift()) });
  const hook = renderHook(() => useSkillLayers({ projectId: AUTH_PROJECT_ID, enabled: true }));
  await waitFor(() => expect(hook.result.current.load).toEqual({ status: 'ready', layers: layersFor(AUTH_ANSWER) }));
  const { reload } = hook.result.current;
  act(() => reload());
  await waitFor(() => expect(hook.result.current.load).toEqual({ status: 'ready', layers: saved }));
  expect(hook.result.current.reload).toBe(reload);
  expect(layerReads()).toHaveLength(2);
});

it('keeps the answer it holds when a read on reload fails', async () => {
  const answers = [() => json(layersFor(AUTH_ANSWER)), () => json({ detail: 'boom' }, 500)];
  serve({ layers: async () => answers.shift()!() });
  const hook = renderHook(() => useSkillLayers({ projectId: AUTH_PROJECT_ID, enabled: true }));
  await waitFor(() => expect(hook.result.current.load.status).toBe('ready'));
  act(() => hook.result.current.reload());
  await waitFor(() => expect(layerReads()).toHaveLength(2));
  await act(async () => {});
  expect(hook.result.current.load).toEqual({ status: 'ready', layers: layersFor(AUTH_ANSWER) });
});
