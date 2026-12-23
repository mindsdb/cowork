import { useMemo } from 'react';
import { DEFAULT_CODING_AGENT_MODEL } from '../../code/defaults';
import type { ModelPickerMeta, ModelPickerSource } from '../../lib/modelPickerOptions';
import type { StartCatalog } from './StartPicks';

interface FactoryCatalogSource {
  /** The planning provider's models, as Cowork's composer lists them. */
  models: ModelPickerSource[];
  /** MindsHub's models. The same array as `models` when MindsHub plans. */
  mindsModels: ModelPickerSource[];
  modelMeta: ModelPickerMeta;
  /** The coding agent's model in Settings; empty for the default. */
  codingAgentModel: string | null | undefined;
  mindsCatalog: 'live' | 'stored' | undefined;
}

/* The models every Factory picker lists, with what it reads about them. Each
   value stays the same object until its source changes: an engine agent's
   composer is memoized on the picks built from them, so a new object on each
   App render would draw it again. */
export function useFactoryCatalog({ models, mindsModels, modelMeta, codingAgentModel, mindsCatalog }: FactoryCatalogSource): Required<StartCatalog> {
  const factoryModels = useMemo(() => models === mindsModels ? models : [...models, ...mindsModels], [models, mindsModels]);
  const factoryModelMeta = useMemo(() => ({
    ...modelMeta,
    engineCatalog: { defaultModel: codingAgentModel || DEFAULT_CODING_AGENT_MODEL, models: mindsModels, source: mindsCatalog },
  }), [modelMeta, codingAgentModel, mindsModels, mindsCatalog]);
  return { models: factoryModels, modelMeta: factoryModelMeta };
}
