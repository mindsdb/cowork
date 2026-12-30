// Hand-written types for settingsTransform.js, same pattern as App.d.ts.
// Every export of the module is declared; declare new ones here.

export interface ProviderModel {
  id: string;
  label: string;
}

/** Derive a human-readable label from a model id (pure, family-aware). */
export function modelLabel(id: string | null | undefined): string;

/**
 * Map a provider's runtime model-id list (from the backend-overlaid
 * `recommendedModels` settings map) to `{id, label}` dropdown options.
 * `modelLabels` is MindsHub's display name per id; ids missing from it fall
 * back to the derived label.
 */
export function recommendedModelOptions(
  recommendedModels: Record<string, string[]> | null | undefined,
  providerType: string,
  modelLabels?: Record<string, string> | null,
): ProviderModel[];

export function providerValueToType(value: string | null | undefined): string;

import type { CoveringTier, UnavailableModelFields } from './modelCatalog';

/** The flat camelCase settings blob the UI holds. */
export type CoworkSettings = Record<string, unknown>;

/** Server snake_case → client camelCase. */
export const SETTINGS_KEY_MAP: Record<string, string>;
/** Client camelCase → server snake_case. */
export const CLIENT_TO_SERVER: Record<string, string>;

export function providerTypeToServerValue(value: string | null | undefined): string;

export type SettingsRole = 'planning' | 'coding' | 'router';

/** The model a role actually runs on, from the flat settings the server resolves from; '' when unset. */
export function effectiveRoleModel(settings: CoworkSettings | null | undefined, role: SettingsRole | string): string;

/** The planning model a send on Model Router runs: the stored pick, else the server's default for the role. */
export function routerPlanningModel(settings: CoworkSettings | null | undefined): string;

/** The provider type a role runs on; `'minds-cloud'` when unset. */
export function effectiveRoleProvider(settings: CoworkSettings | null | undefined, role: SettingsRole | string): string;

/** Empty placeholders the backend overlay fills at runtime. */
export const STATIC_SETTINGS: {
  providerTypes: string[];
  providerTypeLabels: Record<string, string>;
  /** Per-provider model id lists. */
  recommendedModels: Record<string, string[]>;
  /** Per-provider default models: [planning, coding, router]. */
  recommendedPair: Record<string, string[]>;
  imageModels: string[];
  videoModels: string[];
  videoModelDefault: string;
  audioModels: string[];
  musicModels: string[];
  musicModelDefault: string;
  videoAvailability: VideoAvailability | null;
  audioAvailability: {
    available: boolean;
    reason: string | null;
    message?: string;
    models?: { music?: string; sound_effects?: string; voiceover?: string };
    voice?: { id: string; name: string } | null;
  } | null;
  imageModelDefault: string;
};

/** The image role's compiled default. */
export const IMAGE_MODEL_FALLBACK: string;

/** The catalog label when MindsHub publishes one, else the id-derived label. */
export function displayModelLabel(
  id: string | null | undefined,
  modelLabels?: Record<string, string> | null,
): string;

/**
 * The subset of settings keys to apply from `/settings/recommended-models`,
 * or null when the response is unusable. `keepOrder` keeps the held order of
 * each model list.
 */
export function mergeRecommendedModels(
  prev: CoworkSettings | null | undefined,
  rec: Record<string, unknown> | null | undefined,
  opts?: { keepOrder?: boolean },
): CoworkSettings | null;

/** The server's `routing` report: which gate decides turns now. */
export type RoutingReport = {
  mode?: string;
  routerProvider?: string;
  zdr?: boolean;
  zdrState?: string;
  [key: string]: unknown;
};

/** The server's `gate` report: which model the per-turn route gate runs on. */
export type GateReport = {
  provider?: string;
  model?: string;
  followsRouterPick?: boolean;
  [key: string]: unknown;
};

/** Whether Settings shows the "Routing and summarization model" row. */
export function showRouterRoleRow(routing: RoutingReport | null | undefined, gate?: GateReport | null): boolean;

/** Whether Settings shows the "Fast answers with Jev" switch. */
export function showJevSwitch(routing: RoutingReport | null | undefined, codingProviderType?: string | null): boolean;

/** Whether zero data retention keeps Jev off, whatever the switch says. */
export function jevOffForZdr(routing: RoutingReport | null | undefined): boolean;

/** Whether Jev is off only because the server couldn't read ZDR. */
export function zdrUnknown(routing: RoutingReport | null | undefined): boolean;

/** The "Use Jev for classification" switch: whether it shows, is usable, and is on. */
export function jevClassifySwitch(
  settings: CoworkSettings | null | undefined,
  codingProviderType?: string | null,
  zdr?: boolean,
): { shown: boolean; available: boolean; zdr: boolean; checked: boolean };

/** Subtitle for the router role's Settings row. */
export function routerRoleSubtitle(
  gate: GateReport | null | undefined,
  opts?: { rowProviderType?: string; providerTypeLabels?: Record<string, string> },
): string;

/**
 * The model id a role's picker treats as current: `fallbackModel` when the
 * provider was repointed or the stored model is not one the current provider
 * lists (and it takes no free-text id), else `storedModel`.
 */
export function resolveRoleModel(
  providerWasRepointed: boolean,
  storedModel: string,
  modelList: string[] | null | undefined,
  allowOther: boolean,
  fallbackModel: string,
): string;

/** The model the Image model picker shows as current. */
export function resolveImageModel(
  stored: string | null | undefined,
  opts?: { catalogDefault?: string },
): string;

/**
 * The controlled select value and mode for a model picker. `selectValue` is
 * `'__custom__'` in free-text mode, `'__stale__'` for a pin the provider does
 * not list, else the stored model.
 */
export function resolveModelPickerValue(
  curModel: string,
  modelList: string[] | null | undefined,
  allowOther: boolean,
  forceCustom?: boolean,
): { savedIsCustom: boolean; showStalePin: boolean; inputMode: boolean; selectValue: string };

/** One row of the Agent-Models picker. */
export interface SettingsModelOption extends Omit<UnavailableModelFields, 'disabled'> {
  /** A model id, `'__stale__'` or `'__custom__'`. */
  value: string;
  label: string;
  disabled?: boolean;
  /** Keeps the special entries out of the provider groups. */
  pin?: 'top' | 'bottom';
  coveredByTier?: CoveringTier;
  /** The "latest" note on a moving alias. */
  note?: string;
  provider?: string;
}

/** The option list for a model picker; pairs with `resolveModelPickerValue`. */
export function buildModelOptions(
  curModel: string,
  modelList: string[] | null | undefined,
  allowOther: boolean,
  showStalePin: boolean,
  modelEnabled?: Record<string, boolean>,
  modelLabels?: Record<string, string>,
  meta?: {
    modelProviders?: Record<string, string>;
    modelFamilies?: Record<string, string>;
    modelDisabledReasons?: Record<string, string>;
    modelCoveredByTier?: Record<string, string>;
  } | null,
): SettingsModelOption[];

/** One row of the server's `GET /settings/` answer. */
export interface SettingRow {
  key: string;
  value?: unknown;
  /** The server's default for the setting, when it serves one. */
  default?: unknown;
  is_set?: boolean;
  is_sensitive?: boolean;
  [key: string]: unknown;
}

/** Transform the server's setting rows into the flat camelCase settings blob. */
export function transformSettingsRows(rows: Iterable<SettingRow>): CoworkSettings;

/**
 * The part of `patch` the server acknowledged (`serverKeys`), as it enters
 * shared state: credentials keep the read-side mask.
 */
export function committedSettingsPatch(patch: CoworkSettings, serverKeys: Iterable<string>): CoworkSettings;

/** The server-key → value pairs of `patch` that differ from the last-fetched snapshot. */
export function diffSettingsForWrite(patch: CoworkSettings, lastFetched: CoworkSettings): Record<string, string>;

export interface BudgetSpec {
  min: number;
  max: number;
  /** The default a cleared field resets to. */
  fallback: number;
  /** The input shows and accepts the stored value divided by this. */
  unitDivisor?: number;
  /** What "no limit" switched off restores when `fallback` is itself the max. */
  restoreFallback?: number;
}

export const BUDGET_FIELDS: {
  maxToolRounds: BudgetSpec;
  maxContinuations: BudgetSpec;
  maxTurnTokens: BudgetSpec;
};

/** Natural-units value → what the input displays; non-numeric fragments pass through. */
export function toDisplayUnits(v: string | number | null | undefined, spec: BudgetSpec): string;

/** What the input holds → natural units to store. An empty or non-numeric value comes back as given. */
export function toNaturalUnits<T extends string | number | null | undefined>(raw: T, spec: BudgetSpec): T | string;

/** Comma-group a number for display: 50000 → "50,000". */
export function formatCount(n: number | string | null | undefined): string;

/** Clamp one budget value into its range, as a string. Empty or unparseable input reverts to the fallback. */
export function clampBudgetValue(raw: string | number | null | undefined, spec: BudgetSpec): string;

/** Whether a budget is pinned to the top of its range. */
export function isBudgetUnlimited(
  value: string | number | null | undefined,
  spec: { max?: number | null } | null | undefined,
): boolean;

/** The number to put back when "no limit" is switched off. */
export function resolveBudgetRestore(
  remembered: string | number | null | undefined,
  saved: string | number | null | undefined,
  spec: BudgetSpec,
): string;

/** The spec a budget field edits with: `fallback` is the server's served default when it sends one. */
export function budgetSpec(key: string, budgetDefaults?: Record<string, unknown> | null): BudgetSpec;

/** `settings` with present budget keys clamped into range and empty or unparseable drafts dropped. */
export function clampBudgets<T extends CoworkSettings | null | undefined>(settings: T): T;

/** The API key setting a provider card type syncs to; null for unknown types. */
export function providerTypeToKeyField(type: string | null | undefined): string | null;

export interface VideoProfile {
  duration: number;
  ratio: string;
  resolution: string;
  moderation: string;
}
export function resolveVideoModel(
  stored: string | null | undefined,
  opts?: { catalogDefault?: string; models?: string[] },
): string;
export const VIDEO_DURATION_MIN: number;
export const VIDEO_DURATION_MAX: number;
export const VIDEO_RATIOS: string[];
export const VIDEO_RESOLUTIONS: string[];
export const VIDEO_MODERATION: string[];
export const VIDEO_PROFILE_DEFAULTS: Readonly<VideoProfile>;
export function normalizeVideoProfile(raw: unknown): VideoProfile;
export function videoProfileOf(settings: Record<string, unknown> | null | undefined): VideoProfile;
export interface VideoAvailability {
  available: boolean;
  reason: string | null;
  message?: string;
  model: string | null;
  profile?: Partial<VideoProfile>;
  choices?: unknown;
}
