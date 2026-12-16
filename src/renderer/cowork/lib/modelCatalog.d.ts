/**
 * Why MindsHub lists a model as unavailable: the gateway's own reason words, as
 * the renderer holds them. cowork-server relays any non-empty `disabled_reason`
 * string; `knownModelDisabledReasons` keeps only these and drops any other
 * value, so a row with an unknown reason reads as having none ("Needs credits").
 */
export type ModelDisabledReason =
  | 'model_restricted'
  | 'zdr_restricted'
  | 'budget_exceeded'
  | 'wallet_empty'
  | 'included_allowance_exhausted'
  | 'model_not_in_tier'
  | 'window_allowance_exhausted';

/** The cheapest plan whose allowance covers a model (ENG-4186). */
export type CoveringTier = 'free' | 'plus' | 'pro';

/** Picker-row fields for a model that cannot run (see unavailableModelFields). */
export interface UnavailableModelFields {
  disabled?: true;
  locked?: true;
  restricted?: true;
  zdr?: true;
  budgetReached?: true;
  /** The plan does not cover this model; ModelSelect adds "Upgrade". */
  tierLocked?: true;
  /** The paid tier that covers a tier-locked model, when the catalog says. */
  requiredTier?: 'plus' | 'pro';
  /** Locked because a plan window is spent (window_allowance_exhausted). */
  windowLocked?: true;
  tag?: string;
  title?: string;
}

/** The company that trains a model: the picker's icon identity. */
export interface ModelMaker {
  key: string;
  name: string;
  /** Matches the maker in a normalised id and label; absent on `OTHER_MAKER`. */
  test?: RegExp;
}

/** A heading the picker lists models under. */
export interface ModelSection {
  key: string;
  name: string;
  /** The makers the section collects; absent on `OTHER_SECTION`. */
  makers?: string[];
}

/** What sectioning reads off a picker option. */
export interface ModelSectionOption {
  value?: string;
  label?: string;
  /** MindsHub's serving-vendor field; decides the section. */
  provider?: string;
  /** Explicit maker key; skips the inference. */
  maker?: string;
}

export const OTHER_MAKER: ModelMaker;
export const MODEL_ROUTER_ID: 'model-router';
export const MODEL_ROUTER_LABEL: 'Model Router';
export const OPERATOR_DEFAULT_LABEL: 'Operator default';
/** The Model Router row; `name` and `desc` follow the viewer's language. */
export const MODEL_ROUTER: { id: 'model-router'; readonly name: string; readonly desc: string };
export const OTHER_SECTION: ModelSection;
export const MINDSHUB_AIR_MODEL_ID: 'mindshub_air';
/** MindsHub's own models, by id. */
export const MINDSHUB_MODEL_IDS: Set<string>;
/** The picker section an option belongs under; Other when unrecognised. */
export function modelSection(option: ModelSectionOption | null | undefined): ModelSection;
/** The maker inferred from a model's id and label; `OTHER_MAKER` when unknown. */
export function modelMaker(id: string | null | undefined, label?: string | null): ModelMaker;
/** Flat options grouped into sections in display order, option order kept. */
export function groupModelOptions<T extends ModelSectionOption>(
  options: ReadonlyArray<T | null | undefined> | null | undefined,
): Array<{ key: string; name: string; items: T[] }>;
export const AUTO_MODEL_ID: 'auto';
/** Where router ids come from: cowork-server's `routerModels`, else `auto` on `mindshub`. */
export interface RouterModelMeta {
  routerModels?: string[];
  modelProviders?: Record<string, string>;
}
export function isRouterModel(id: string, meta?: RouterModelMeta): boolean;
export function isClaudeCodeModel(id: string | null | undefined, meta?: RouterModelMeta): boolean;
export function withoutRouterModels(ids: string[], meta?: RouterModelMeta): string[];
export function withoutRouterModelEntries<T extends { id: string }>(models: T[], meta?: RouterModelMeta): T[];
export function routerModelsFirst(ids: string[], meta?: RouterModelMeta): string[];
export function routerModelFields(): { maker: 'mindshub'; info: string; description: string };
export const MODEL_RESTRICTED_REASON: 'model_restricted';
export const RESTRICTED_MODEL_TITLE: string;
export const ZDR_RESTRICTED_REASON: 'zdr_restricted';
export function zdrRestrictedModelTitle(): string;
export function restrictedModelTitle(): string;
export function modelRouterLabel(): string;
export function operatorDefaultLabel(): string;
export const BUDGET_EXCEEDED_REASON: 'budget_exceeded';
export const MODEL_NOT_IN_TIER_REASON: 'model_not_in_tier';
export const WINDOW_ALLOWANCE_EXHAUSTED_REASON: 'window_allowance_exhausted';
/** Narrows cowork-server's `modelCoveredByTier` relay to known tiers. */
export function knownModelCoveredByTier(raw: unknown): Record<string, CoveringTier>;
export function isModelNotInTier(
  modelEnabled: Record<string, boolean> | undefined,
  modelDisabledReasons: Record<string, ModelDisabledReason> | undefined,
  id: string,
): boolean;
export function budgetReachedModelTitle(): string;

/**
 * Narrows cowork-server's `modelDisabledReasons` relay to the entries whose
 * reason is a `ModelDisabledReason`. Any other value, and any input that is not
 * a plain object, is dropped.
 */
export function knownModelDisabledReasons(raw: unknown): Record<string, ModelDisabledReason>;
export function isFrozenAlias(id: string, families?: Record<string, string>): boolean;
export function isModelLocked(modelEnabled: Record<string, boolean> | undefined, id: string): boolean;
export function isModelRestricted(
  modelEnabled: Record<string, boolean> | undefined,
  modelDisabledReasons: Record<string, ModelDisabledReason> | undefined,
  id: string,
): boolean;
export function isModelZdrRestricted(
  modelEnabled: Record<string, boolean> | undefined,
  modelDisabledReasons: Record<string, ModelDisabledReason> | undefined,
  id: string,
): boolean;
export function isModelBudgetReached(
  modelEnabled: Record<string, boolean> | undefined,
  modelDisabledReasons: Record<string, ModelDisabledReason> | undefined,
  id: string,
): boolean;
export function unavailableModelFields(
  modelEnabled: Record<string, boolean> | undefined,
  modelDisabledReasons: Record<string, ModelDisabledReason> | undefined,
  id: string,
  modelCoveredByTier?: Record<string, CoveringTier> | null,
): UnavailableModelFields;
export function orderByFamily(ids: string[], families?: Record<string, string>): string[];
export function latestAliasIds(ids: string[], families?: Record<string, string>): Set<string>;
