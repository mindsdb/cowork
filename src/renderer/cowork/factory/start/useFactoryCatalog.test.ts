import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useFactoryCatalog } from './useFactoryCatalog';

const hub = [{ id: 'gpt', name: 'GPT' }];
const own = [{ id: 'local', name: 'Local' }];
const source = { models: own, mindsModels: hub, modelMeta: { modelProviders: { gpt: 'openai' } }, codingAgentModel: 'gpt-sol-6-1', mindsCatalog: 'live' as const };

it("lists the planning provider's models, then MindsHub's, with the engine's catalog beside the picker's metadata", () => {
  const { result } = renderHook(() => useFactoryCatalog(source));
  expect(result.current).toEqual({
    models: [...own, ...hub],
    modelMeta: { modelProviders: { gpt: 'openai' }, engineCatalog: { defaultModel: 'gpt-sol-6-1', models: hub, source: 'live' } },
  });
});

it('lists MindsHub once when it plans, and falls back to the default engine model', () => {
  const { result } = renderHook(() => useFactoryCatalog({ ...source, models: hub, codingAgentModel: '' }));
  expect(result.current.models).toBe(hub);
  expect(result.current.modelMeta.engineCatalog?.defaultModel).toBe('gpt');
});

it('keeps the same objects from render to render until a source changes', () => {
  const { result, rerender } = renderHook(props => useFactoryCatalog(props), { initialProps: source });
  const { models, modelMeta } = result.current;
  rerender({ ...source });
  expect(result.current.models).toBe(models);
  expect(result.current.modelMeta).toBe(modelMeta);
  rerender({ ...source, codingAgentModel: 'gpt' });
  expect(result.current.models).toBe(models);
  expect(result.current.modelMeta).not.toBe(modelMeta);
});
