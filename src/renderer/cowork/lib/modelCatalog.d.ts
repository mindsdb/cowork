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

export const MODEL_ROUTER_ID: 'model-router';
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
export function routerModelFields(): { maker: 'mindshub'; title: string; description: string };
export const MODEL_RESTRICTED_REASON: 'model_restricted';
export const RESTRICTED_MODEL_TITLE: string;
export const ZDR_RESTRICTED_REASON: 'zdr_restricted';
export const ZDR_RESTRICTED_MODEL_TITLE: string;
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
export const BUDGET_REACHED_MODEL_TITLE: string;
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
