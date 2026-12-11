import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

const api = vi.hoisted(() => ({ cloudApi: { fetchDatasourceCapabilities: vi.fn() } }));
vi.mock('../api', () => api);
vi.mock('../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, host: { ...actual.host, isElectron: true, isWeb: false, onMindsHubAuthChanged: vi.fn() } };
});

import { cloudRunsConnector, getCloudSnapshot, refreshCloud, resetCloudForTests, showsCloud } from './cloudAvailability';

const refusal = (status, code) => Object.assign(new Error('x'), { status, code });

beforeEach(() => resetCloudForTests({ state: 'unknown', capabilities: null }));
afterEach(() => vi.clearAllMocks());

describe('cloud availability (ENG-4938)', () => {
  it('is ready with the capabilities when the probe answers', async () => {
    const caps = { manifestVersion: 1, datasources: { postgres: { methods: { 'host-port': { available: true } } } } };
    api.cloudApi.fetchDatasourceCapabilities.mockResolvedValue(caps);
    await refreshCloud();
    expect(getCloudSnapshot()).toEqual({ state: 'ready', capabilities: caps });
  });

  it.each([
    [refusal(404, 'cloud_unavailable'), 'unavailable'],
    [refusal(409, 'cloud_sign_in_required'), 'signedOut'],
    [refusal(502, null), 'unreachable'],
  ])('reads %s as %s', async (err, state) => {
    api.cloudApi.fetchDatasourceCapabilities.mockRejectedValue(err);
    await refreshCloud();
    expect(getCloudSnapshot().state).toBe(state);
  });

  it('asks once while a probe is in flight', async () => {
    api.cloudApi.fetchDatasourceCapabilities.mockResolvedValue({ datasources: {} });
    await Promise.all([refreshCloud(), refreshCloud()]);
    expect(api.cloudApi.fetchDatasourceCapabilities).toHaveBeenCalledTimes(1);
  });

  it('draws cloud sections for sign-in and can\'t-reach, not for no cloud', () => {
    expect(showsCloud('ready')).toBe(true);
    expect(showsCloud('signedOut')).toBe(true);
    expect(showsCloud('unreachable')).toBe(true);
    expect(showsCloud('unavailable')).toBe(false);
    expect(showsCloud('unknown')).toBe(false);
  });

  it('runs a connector only when some method is available, failing closed', () => {
    const caps = { datasources: { postgres: { methods: { a: { available: false }, b: { available: true } } }, mysql: { methods: { a: { available: false } } } } };
    expect(cloudRunsConnector(caps, 'postgres')).toBe(true);
    expect(cloudRunsConnector(caps, 'mysql')).toBe(false);
    expect(cloudRunsConnector(caps, 'oracle')).toBe(false);
    expect(cloudRunsConnector(null, 'postgres')).toBe(false);
  });
});
