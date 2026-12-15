import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ BASE: 'http://127.0.0.1:26866/api/v1', authFetch: api.authFetch }));
const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));

import { FACTORY_MODEL_MENU_PATH } from '../../../../shared/factory-contract';
import { useModelMenuSync } from './modelMenuSync';

const URL = 'http://127.0.0.1:26866/api/v1/factory/model-menu';
const CATALOG = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }, { id: 'gpt-sol-6-1', name: 'GPT Sol 6.1' },
];

/* Every level Claude Code's effort menu offers, which the window knows for
   its own Opus 5.5 and Sonnet 5.5 defaults and aliases while the catalog
   lists no levels for them. */
const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];
const HAIKU = { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' };

/* The bodies each PUT sent to the menu's route. */
const puts = () => api.authFetch.mock.calls.filter(([url, init]) => url === URL && init?.method === 'PUT')
  .map(([, init]) => JSON.parse(String(init.body)));

beforeEach(() => {
  api.authFetch.mockReset();
  api.authFetch.mockResolvedValue({ ok: true, status: 204 });
  host.supportsHostedClaude.mockReturnValue(true);
});

describe('the model menu sync', () => {
  it('pins the route the sidecar serves', () => {
    expect(FACTORY_MODEL_MENU_PATH).toBe('/api/v1/factory/model-menu');
  });

  /* The ids are the ones the Start box's Claude Code menu lists: the newest
     model of each family, never another maker's model. */
  it("sends the default harness and the menu's models when the catalog loads", async () => {
    renderHook(() => useModelMenuSync({ enabled: true, models: CATALOG, streamOpens: 1 }));
    await vi.waitFor(() => expect(puts()).toEqual([{ harness: 'claude_code', models: [
      { id: 'claude-opus-5-5', efforts: ALL }, { id: 'claude-sonnet-5-5', efforts: ALL },
    ] }]));
  });

  /* The levels are the ones the Start box's effort menu offers for each
     model, from the catalog the coordinator's suggestion maps with. */
  it("sends each model's own levels, and none for a model whose levels the window doesn't know", async () => {
    const meta = { modelEfforts: {
      'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, 'claude-sonnet-5-5': { efforts: ['low', 'medium', 'high'] },
    } };
    const view = renderHook((props: { modelMeta: typeof meta }) => useModelMenuSync({ enabled: true, models: [...CATALOG, HAIKU], streamOpens: 1, ...props }),
      { initialProps: { modelMeta: meta } });
    await vi.waitFor(() => expect(puts()).toEqual([{ harness: 'claude_code', models: [
      { id: 'claude-opus-5-5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'claude-sonnet-5-5', efforts: ['low', 'medium', 'high'] },
      { id: 'claude-haiku-5-5', efforts: [] },
    ] }]));
    /* The catalog's levels for a model changed, so the menu goes again. */
    view.rerender({ modelMeta: { modelEfforts: { ...meta.modelEfforts, 'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh'] } } } });
    await vi.waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1].models[0]).toEqual({ id: 'claude-opus-5-5', efforts: ['low', 'medium', 'high', 'xhigh'] });
  });

  it('sends the menu again when the catalog changes and when the stream opens again, and not on a render that changes neither', async () => {
    const view = renderHook((props: { models: typeof CATALOG; streamOpens: number }) => useModelMenuSync({ enabled: true, ...props }),
      { initialProps: { models: CATALOG, streamOpens: 1 } });
    await vi.waitFor(() => expect(puts()).toHaveLength(1));
    view.rerender({ models: [...CATALOG], streamOpens: 1 });
    view.rerender({ models: [...CATALOG, HAIKU], streamOpens: 1 });
    await vi.waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1]).toEqual({ harness: 'claude_code', models: [
      { id: 'claude-opus-5-5', efforts: ALL }, { id: 'claude-sonnet-5-5', efforts: ALL }, { id: 'claude-haiku-5-5', efforts: [] },
    ] });
    /* The stream opened on a sidecar that may have restarted. */
    view.rerender({ models: [...CATALOG, HAIKU], streamOpens: 2 });
    await vi.waitFor(() => expect(puts()).toHaveLength(3));
    expect(puts()[2]).toEqual(puts()[1]);
  });

  it("sends Claude Code's own aliases while the catalog holds no Claude model, as the menu lists them", async () => {
    renderHook(() => useModelMenuSync({ enabled: true, models: [], streamOpens: 1 }));
    await vi.waitFor(() => expect(puts()).toEqual([{ harness: 'claude_code', models: [
      { id: 'opus', efforts: ALL }, { id: 'sonnet', efforts: ALL }, { id: 'haiku', efforts: [] },
    ] }]));
  });

  it.each([
    ['Factory is off', false, true],
    ['the shell runs no Claude Code tab', true, false],
  ])('sends nothing while %s', async (_label, enabled, hosted) => {
    host.supportsHostedClaude.mockReturnValue(hosted);
    renderHook(() => useModelMenuSync({ enabled, models: CATALOG, streamOpens: 1 }));
    await new Promise(resolve => { setTimeout(resolve, 0); });
    expect(puts()).toEqual([]);
  });
});
