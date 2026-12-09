import { MODEL_ROUTER_ID, isModelLocked, latestAliasIds, orderByFamily, unavailableModelFields } from './modelCatalog';
import type { CoveringTier, ModelDisabledReason } from './modelCatalog';


export interface ModelPickerSource {
  id: string;
  name: string;
}

export interface ModelPickerMeta {
  modelProviders?: Record<string, string>;
  modelFamilies?: Record<string, string>;
  modelEnabled?: Record<string, boolean>;
  /** Why MindsHub lists a model as unavailable, id → reason. Only rows with
   * `modelEnabled[id] === false` carry one; absent on older servers. */
  modelDisabledReasons?: Record<string, ModelDisabledReason>;
  /** The cheapest plan whose allowance covers each model (ENG-4186); absent on
   * older servers and while the plans gate is off. */
  modelCoveredByTier?: Record<string, CoveringTier>;
  /** Per-model reasoning effort levels the gateway advertises: id → { efforts, default }. */
  modelEfforts?: Record<string, { efforts: string[]; default?: string }>;
  onRefresh?: () => Promise<unknown> | unknown;
  /** The MindsHub list is empty while App re-fetches it; the composer's model pill reads "Loading models". */
  modelsLoading?: boolean;
  /** App's re-fetches have run their backoff without a list; the pill reads "Couldn't load models". */
  modelsUnavailable?: boolean;
  /** Re-fetches only the MindsHub listing, for a click on either pill above. */
  onRetryModels?: () => Promise<unknown> | unknown;
}

export interface ModelPickerOption {
  value: string;
  label: string;
  tag?: string;
  /** Muted text after the name, on the row only; the trigger and search see `label`. */
  note?: string;
  provider?: string;
  disabled?: boolean;
  /** The wallet or the spent allowance closes this row; ModelSelect adds "Add credits". */
  locked?: boolean;
  /** An org admin's model rule or zero data retention closes this row; no credits action applies. */
  restricted?: boolean;
  /** Zero data retention is what closes this row. */
  zdr?: boolean;
  /** A spending budget is used up; no credits action applies. */
  budgetReached?: boolean;
  /** The plan does not cover this model; ModelSelect adds "Upgrade". */
  tierLocked?: boolean;
  /** Locked because a plan window is spent. */
  windowLocked?: boolean;
  /** The paid tier that covers a tier-locked model, when known. */
  requiredTier?: 'plus' | 'pro';
  /** The cheapest plan covering this model, when known. */
  coveredByTier?: CoveringTier;
  /** Row tooltip. */
  title?: string;
}

/** Keep a configured/current model usable while a live catalog is empty or no
 * longer advertises that exact version. The caller supplies the best label it
 * has; every picker then feeds the same source shape into the canonical adapter. */
export function withModelPickerFallback(
  models: ModelPickerSource[] = [],
  id = '',
  name = id,
): ModelPickerSource[] {
  const list = (models || []).filter(Boolean);
  if (!id || list.some((model) => model.id === id)) return list;
  return [{ id, name: name || id }, ...list];
}

/**
 * Build the canonical model rows consumed by ModelSelect.
 *
 * Both Cowork and Code use this function so display names, provider groups,
 * moving-version tags, and wallet state cannot drift between workspaces.
 * ModelSelect owns the visual treatment and grouping; this helper only adapts
 * the settings catalog into its option contract.
 */
export function buildModelPickerOptions(
  models: ModelPickerSource[] = [],
  modelMeta: ModelPickerMeta = {},
): ModelPickerOption[] {
  const {
    modelProviders = {}, modelFamilies = {}, modelEnabled = {}, modelDisabledReasons = {},
    modelCoveredByTier = {},
  } = modelMeta || {};
  const list = (models || []).filter(Boolean);
  const ids = list.map((model) => model.id);
  const byId = new Map(list.map((model) => [model.id, model]));
  const ordered = orderByFamily(ids, modelFamilies)
    .map((id: string) => byId.get(id))
    .filter((model: ModelPickerSource | undefined): model is ModelPickerSource => Boolean(model));
  const latest = latestAliasIds(ids, modelFamilies);

  return ordered.map((model: ModelPickerSource) => {
    return {
      value: model.id,
      label: model.name,
      /* Availability is the only row tag built here: "Needs credits" for the
         wallet or the allowance (ModelSelect swaps it for the plan that
         includes the model on Free, and adds the plan tag on Plus and Pro), "Restricted" for an admin's model rule,
         "Zero data retention" for ZDR, "Budget reached" for the org's spent budget, from
         the helper the Settings builder shares. Version state is a muted note,
         not a pill: pills on most rows pushed long names into an ellipsis. */
      ...unavailableModelFields(modelEnabled, modelDisabledReasons, model.id, modelCoveredByTier),
      ...(modelCoveredByTier?.[model.id] ? { coveredByTier: modelCoveredByTier[model.id] } : {}),
      ...(latest.has(model.id) ? { note: 'latest' } : {}),
      ...(modelProviders[model.id] ? { provider: modelProviders[model.id] } : {}),
    };
  });
}

/**
 * The models an operator's picker offers (see lib/modelPicker): the catalog's models, less each
 * one it lists as not enabled. The operator's server lists a model it routes but doesn't let users
 * pick as `enabled: false`, so the picker leaves it out rather than show it locked.
 */
export function offeredModels<T extends ModelPickerSource>(
  models: T[] = [],
  modelEnabled: Record<string, boolean> = {},
): T[] {
  return (models || []).filter((model) => model && !isModelLocked(modelEnabled, model.id));
}

/**
 * The model a question sends under an operator's picker. A model the picker doesn't offer, such as
 * the one a reopened conversation was saved on before the operator removed it, becomes
 * MODEL_ROUTER_ID: the operator's own model, which api.js sends as no model at all. No model stays
 * no model.
 */
export function offeredModelId(
  modelId: string | null | undefined,
  offered: ModelPickerSource[],
): string | null {
  if (!modelId || modelId === MODEL_ROUTER_ID) return modelId || null;
  return offered.some((model) => model.id === modelId) ? modelId : MODEL_ROUTER_ID;
}
