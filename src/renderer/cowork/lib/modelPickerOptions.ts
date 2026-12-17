import {
  MODEL_ROUTER_ID, isModelLocked, isModelZdrRestricted, isRouterModel, latestAliasIds, orderByFamily,
  routerModelFields, routerModelsFirst, unavailableModelFields,
} from './modelCatalog';
import type { CoveringTier, ModelDisabledReason } from './modelCatalog';
import { effortLabel, effortLevelsFor, resolveEffort } from '../code/reasoning';
import { offersBilling } from './billingLinks';
import i18n from '../../lib/i18n';


export interface ModelPickerSource {
  id: string;
  name: string;
}

export interface ModelPickerMeta {
  modelProviders?: Record<string, string>;
  /** Router model ids (MindsHub's `auto`); absent on older servers. */
  routerModels?: string[];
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
  /** Settings → Model Router → Planning model: what a send on Model Router runs. */
  planningModel?: string;
  /** The planning role's provider type ('minds-cloud' for MindsHub). */
  planningProvider?: string;
  /** False when `planningModel` is the role's start model, not a stored pick. */
  planningModelStored?: boolean;
  /** The effort saved beside the planning model; the server applies it to a send that names none. */
  planningReasoningEffort?: string;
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
  /** The row's accessible description. */
  description?: string;
  /** Explains the row: an info icon after the label, with this as its tooltip. */
  info?: string;
  /** Icon identity, over inference from the id and label. */
  maker?: string;
  /** What the row stands for right now (Model Router: the model it will run):
      shown on the closed pill in place of the label, and beside it on the row. */
  detail?: string;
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
    modelCoveredByTier = {}, routerModels,
  } = modelMeta || {};
  const routerMeta = { routerModels, modelProviders };
  const list = (models || []).filter(Boolean);
  const ids = list.map((model) => model.id);
  const byId = new Map(list.map((model) => [model.id, model]));
  // A router model leads, so it lists first in the MindsHub section.
  const ordered = routerModelsFirst(orderByFamily(ids, modelFamilies), routerMeta)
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
      ...(isRouterModel(model.id, routerMeta) ? routerModelFields() : {}),
    };
  });
}

/** Router rows and the rest, so callers can put Model Router after Auto. */
export function splitRouterOptions<T extends { value: string }>(
  options: T[],
  modelMeta: ModelPickerMeta = {},
): [T[], T[]] {
  const meta = { routerModels: modelMeta?.routerModels, modelProviders: modelMeta?.modelProviders };
  const routers = options.filter((option) => isRouterModel(option.value, meta));
  return [routers, options.filter((option) => !routers.includes(option))];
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

/** What MindsHub says about each model, as settings hold it. */
export interface ModelAvailability {
  modelEnabled?: Record<string, boolean>;
  modelDisabledReasons?: Record<string, ModelDisabledReason>;
}

/** Whether zero data retention now rules out the pick `modelId`. */
export function zdrBlockedPick(modelId: string | null | undefined, { modelEnabled = {}, modelDisabledReasons = {} }: ModelAvailability): boolean {
  return Boolean(modelId) && isModelZdrRestricted(modelEnabled, modelDisabledReasons, modelId as string);
}

/**
 * What a composer shows for its pick: Model Router (`router`) while ZDR rules the pick out, as the
 * send does, so the picker matches what's sent. The pick itself is kept, and shows again once ZDR is off.
 */
export function shownModelPick<T extends { id: string }, R>(picked: T | null | undefined, availability: ModelAvailability, router: R): T | R | null | undefined {
  return picked && zdrBlockedPick(picked.id, availability) ? router : picked;
}

/**
 * The model a question sends. A pick zero data retention now rules out becomes MODEL_ROUTER_ID,
 * so a pinned model isn't refused again once settings report it blocked; otherwise the operator's
 * picker decides (offeredModelId), and with no picker the pick goes as it is.
 */
export function sendableModelPick(
  modelId: string | null | undefined,
  { pickerMode, models = [], ...availability }: ModelAvailability & { pickerMode: string; models?: ModelPickerSource[] },
): string | null {
  if (zdrBlockedPick(modelId, availability)) return MODEL_ROUTER_ID;
  return pickerMode === 'off' ? (modelId ?? null) : offeredModelId(modelId, offeredModels(models, availability.modelEnabled));
}


/* The chat model the server falls back to: the first one the availability
   map marks enabled, in the map's order (the gateway's ranking). Only chat
   models count; the map also carries image models. Router models never
   serve as a fallback, so they're skipped. */
function firstRunnableModel(
  list: ModelPickerSource[],
  modelMeta: ModelPickerMeta = {},
): ModelPickerSource | null {
  const byId = new Map(list.map((model) => [model.id, model]));
  const routerMeta = { routerModels: modelMeta.routerModels, modelProviders: modelMeta.modelProviders };
  for (const [id, enabled] of Object.entries(modelMeta.modelEnabled || {})) {
    if (enabled === true && byId.has(id) && !isRouterModel(id, routerMeta)) return byId.get(id) as ModelPickerSource;
  }
  return null;
}

interface RouterRun {
  id: string;
  name: string;
  /** Why the planning model can't run as it is; `tag` is empty when it can. */
  lock: { tag?: string; locked?: boolean; budgetReached?: boolean; restricted?: boolean; unserved?: boolean };
  /** The model that answers instead, when there is one. */
  fallback: ModelPickerSource | null;
}

/* The planning model as the server would run it. Null when none is known or
   the catalog hasn't loaded. */
function routerRun(models: ModelPickerSource[] = [], modelMeta: ModelPickerMeta = {}): RouterRun | null {
  const stored = modelMeta?.planningModel;
  const list = (models || []).filter(Boolean);
  // Before the catalog loads, a raw id would flash in place of the name.
  if (!stored || list.length === 0) return null;
  // Login-era pins carry a retired "latest:" prefix; the server probes them bare.
  const id = stored.replace(/^latest:/, '');
  const name = list.find((model) => model.id === id)?.name || id;
  const enabledMap = modelMeta.modelEnabled || {};
  // On MindsHub the server treats an id missing from a non-empty availability
  // map as not served (a stale or foreign pin) and answers with another model.
  const notServed = modelMeta.planningProvider === 'minds-cloud'
    && Object.keys(enabledMap).length > 0 && !(id in enabledMap);
  // The availability map and the server's fallback are MindsHub's alone: a
  // model on one's own key runs, or fails, as itself.
  const onOwnKey = !!modelMeta.planningProvider && modelMeta.planningProvider !== 'minds-cloud';
  const lock: RouterRun['lock'] = onOwnKey ? {}
    : notServed
      ? { tag: i18n.t('picker.unavailable', { ns: 'models' }), unserved: true }
      : unavailableModelFields(enabledMap, modelMeta.modelDisabledReasons, id, modelMeta.modelCoveredByTier);
  // The server doesn't refuse a Model Router send on a model that can't run:
  // it answers with the first model in the availability map that can
  // (cowork-server `_resolved_model`, wallet_aware).
  return { id, name, lock, fallback: lock.tag ? firstRunnableModel(list, modelMeta) : null };
}

/**
 * The id of the model a send on Model Router runs: the planning model, or the
 * one that answers in its place. Null when nothing can run, or it isn't known yet.
 */
export function modelRouterModelId(models: ModelPickerSource[] = [], modelMeta: ModelPickerMeta = {}): string | null {
  const run = routerRun(models, modelMeta);
  if (!run) return null;
  return run.lock.tag ? run.fallback?.id ?? null : run.id;
}

/** Model Router's line, and whether it warns: the Settings model can't run
    as it is (another model answers, or none can). */
export interface ModelRouterStatus {
  text: string;
  warning: boolean;
}

/** The line's text alone. */
export function modelRouterDetail(
  models: ModelPickerSource[] = [],
  modelMeta: ModelPickerMeta = {},
  pickedEffort: string | null = null,
  requestDefault: string | null = null,
): string | null {
  return modelRouterStatus(models, modelMeta, pickedEffort, requestDefault)?.text ?? null;
}

/**
 * What a send on Model Router will run, for the line on its pill: the
 * planning model and the effort the server applies to it ("GPT-6 Astra ·
 * Medium"). When that model can't run, the model that answers instead and
 * why ("MindsHub Air · GPT-6 Astra needs credits"), or, with nothing left
 * that can run, the model and why ("GPT-6 Astra · Needs credits"). So the
 * pill never shows a model as ready when it isn't. A custom id typed for
 * one's own provider shows as its id; on MindsHub, an id the availability
 * map doesn't list can't run, as the server treats it. Null when no planning
 * model is known or the catalog hasn't loaded.
 */
export function modelRouterStatus(
  models: ModelPickerSource[] = [],
  modelMeta: ModelPickerMeta = {},
  pickedEffort: string | null = null,
  requestDefault: string | null = null,
): ModelRouterStatus | null {
  const run = routerRun(models, modelMeta);
  if (!run) return null;
  const { id, name, lock, fallback } = run;
  if (lock.tag) {
    // The mobile app names no purchase, as on the picker row.
    const unbillable = !offersBilling() && (lock.locked || lock.budgetReached);
    if (fallback) {
      const reason = lock.restricted ? 'restricted'
        : (unbillable || lock.unserved) ? 'unavailable'
        : lock.budgetReached ? 'budget'
        : 'credits';
      return {
        text: i18n.t('messages.modelCatalog.modelRouter.fallback', {
          ns: 'projects', running: fallback.name, model: name, reason,
        }),
        warning: true,
      };
    }
    const tag = unbillable ? i18n.t('picker.unavailable', { ns: 'models' }) : lock.tag;
    return { text: `${name} · ${tag}`, warning: true };
  }
  const levels = effortLevelsFor(id, modelMeta.modelEfforts);
  // A task's own effort pick still goes out under Model Router, and the server
  // applies it over Settings. A surface whose server sets its own level when
  // none is sent (`requestDefault`: the quick edit's "medium", else the
  // model's default) does the same. Otherwise the saved effort, which belongs
  // to the stored pick: the server applies it only while that pick is the
  // model running, else the model's own default.
  const unpicked = requestDefault && levels
    ? (levels.levels.includes(requestDefault) ? requestDefault : levels.modelDefault)
    : null;
  const saved = modelMeta.planningModelStored === false ? null : modelMeta.planningReasoningEffort;
  const effort = levels ? resolveEffort(pickedEffort || unpicked, saved, levels) : null;
  return { text: effort ? `${name} · ${effortLabel(effort)}` : name, warning: false };
}
