import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ BASE: 'http://127.0.0.1:26866/api/v1', authFetch: api.authFetch }));
vi.mock('./startRequest', () => ({ readStartPrefill: vi.fn() }));
const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));

import { FACTORY_MODEL_MENU_PATH } from '../../../../shared/factory-contract';
import { MODEL_MENU_PUT_TIMEOUT_MS, useModelMenuSync } from './modelMenuSync';
import { readStartPrefill } from './startRequest';
import { useStartPrefill } from './useStartPrefill';

const URL = 'http://127.0.0.1:26866/api/v1/factory/model-menu';
const CATALOG = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }, { id: 'gpt-sol-6-1', name: 'GPT Sol 6.1' },
];

/* Claude's effort levels before the catalog supplies a model's own. */
const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];
const HAIKU = { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' };

/* The bodies each PUT sent to the menu's route. */
const puts = () => api.authFetch.mock.calls.filter(([url, init]) => url === URL && init?.method === 'PUT')
  .map(([, init]) => JSON.parse(String(init.body)));

beforeEach(() => {
  vi.mocked(readStartPrefill).mockReset();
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

  it('refreshes a mounted Start only after the sidecar stores the menu', async () => {
    const pick = { harness: 'claude_code', launch_mode: 'mindshub', effort: 'high', ultracode: false, mode: 'manual' } as const;
    vi.mocked(readStartPrefill)
      .mockResolvedValueOnce({ prefill_source: 'kind_of_work_table', prefill: { ...pick, model: 'opus' } })
      .mockResolvedValueOnce({ prefill_source: 'kind_of_work_table', prefill: { ...pick, model: 'claude-opus-5-7' } });
    const start = renderHook(() => useStartPrefill('alpha', 'feature', undefined));
    await waitFor(() => expect(start.result.current.opening?.prefill.model).toBe('opus'));
    api.authFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const models = [{ id: 'claude-opus-5-7', name: 'Claude Opus 5.7' }];
    const sync = renderHook((streamOpens: number) => useModelMenuSync({ enabled: true, models, streamOpens }), { initialProps: 1 });
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(readStartPrefill).toHaveBeenCalledOnce();
    sync.rerender(2);
    await waitFor(() => expect(start.result.current.opening?.prefill.model).toBe('claude-opus-5-7'));
    expect(readStartPrefill).toHaveBeenCalledTimes(2);
  });

  it('leaves a Codex opening alone when the Claude menu is stored again on reconnect', async () => {
    vi.mocked(readStartPrefill).mockResolvedValue({
      prefill_source: 'kind_of_work_table',
      prefill: { harness: 'codex_tab', launch_mode: null, model: 'gpt-6.1-sol', effort: 'high', ultracode: false, mode: 'manual' },
    });
    const start = renderHook(() => useStartPrefill('alpha', 'feature', undefined));
    await waitFor(() => expect(start.result.current.opening?.prefill.harness).toBe('codex_tab'));
    const sync = renderHook((streamOpens: number) => useModelMenuSync({ enabled: true, models: CATALOG, streamOpens }), { initialProps: 1 });
    await waitFor(() => expect(puts()).toHaveLength(1));
    sync.rerender(2);
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(readStartPrefill).toHaveBeenCalledOnce();
  });

  it('sends only the newest available MindsHub version, even with a separate planning provider', async () => {
    const hub = [
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-opus-5-7', name: 'Claude Opus 5.7' },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'claude-fable-5-2', name: 'Claude Fable 5.2' },
    ];
    const models = [{ id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6' }, ...hub];
    const modelMeta = { engineCatalog: { defaultModel: 'opus', models: hub }, modelEnabled: { 'claude-fable-5-2': false },
      modelEfforts: { 'claude-sonnet-5-5': { efforts: [] } } };
    renderHook(() => useModelMenuSync({ enabled: true, models, modelMeta, streamOpens: 1 }));
    await vi.waitFor(() => expect(puts()).toEqual([{ harness: 'claude_code', models: [
      { id: 'claude-opus-5-7', efforts: ALL }, { id: 'claude-sonnet-5-5', efforts: [] },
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

  /* The sidecar keeps the menu of the PUT it stores last. A slow first PUT
     answers after a later one would, so each PUT waits for the one before it
     to answer, and the later menu always wins. */
  it('sends each menu only after the PUT before it answered, so the later menu is the one the sidecar keeps', async () => {
    let kept: unknown = null;
    const held: (() => void)[] = [];
    api.authFetch.mockImplementation((_url: string, init: RequestInit) => new Promise(resolve => {
      held.push(() => {
        kept = JSON.parse(String(init.body));
        resolve({ ok: true, status: 204 });
      });
    }));
    /* The sidecar answers the PUTs it holds, the newest first. */
    const answerHeld = () => { for (const answer of held.splice(0).reverse()) answer(); };
    const view = renderHook((props: { models: typeof CATALOG }) => useModelMenuSync({ enabled: true, streamOpens: 1, ...props }),
      { initialProps: { models: CATALOG } });
    await vi.waitFor(() => expect(puts()).toHaveLength(1));
    view.rerender({ models: [...CATALOG, HAIKU] });
    await new Promise(resolve => { setTimeout(resolve, 0); });
    answerHeld();
    await vi.waitFor(() => expect(puts()).toHaveLength(2));
    answerHeld();
    await vi.waitFor(() => expect(kept).toEqual(puts()[1]));
    expect(puts()[1].models).toContainEqual({ id: 'claude-haiku-5-5', efforts: [] });
  });

  /* A PUT the sidecar never answers gives up in time, so it never holds the
     later menus behind it. */
  it('sends the next menu once a PUT the sidecar never answers gives up', async () => {
    vi.useFakeTimers();
    try {
      api.authFetch.mockImplementationOnce((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }));
      const view = renderHook((props: { models: typeof CATALOG }) => useModelMenuSync({ enabled: true, streamOpens: 1, ...props }),
        { initialProps: { models: CATALOG } });
      await vi.advanceTimersByTimeAsync(0);
      expect(puts()).toHaveLength(1);
      view.rerender({ models: [...CATALOG, HAIKU] });
      await vi.advanceTimersByTimeAsync(MODEL_MENU_PUT_TIMEOUT_MS - 1);
      expect(puts()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(puts()).toHaveLength(2);
      expect(puts()[1].models).toContainEqual({ id: 'claude-haiku-5-5', efforts: [] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('tries a menu the sidecar refused again, and stops once it is stored', async () => {
    vi.useFakeTimers();
    try {
      api.authFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
      renderHook(() => useModelMenuSync({ enabled: true, models: CATALOG, streamOpens: 1 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(api.authFetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(api.authFetch).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(api.authFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends an empty MindsHub menu when the catalog has no Claude models', async () => {
    renderHook(() => useModelMenuSync({ enabled: true, models: [], streamOpens: 1 }));
    await vi.waitFor(() => expect(puts()).toEqual([{ harness: 'claude_code', models: [] }]));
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
